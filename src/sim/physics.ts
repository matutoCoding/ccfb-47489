/**
 * 树脂固化物理核心（CPU 参考实现，与 WGSL 实现数学完全一致）。
 *
 * 模型：
 *  - 固化动力学 dα/dt = k(T)·φ(α)，Arrhenius 温度依赖，φ 由放热曲线归一化得到
 *  - 放热：单位面积产热 ρ·h·H·dα/dt（H 为单位质量总反应热）
 *  - 平面热扩散 + 顶/面对流散热 + 封边边缘散热（显式欧拉，稳定时间步内）
 *  - 气泡：Stokes 上浮 v= g·d²·ρ/(18η)，凝胶后流动性 (1-α)^3 衰减，消泡剂一级衰减
 *  - 颜料：随粘度变化的扩散 + 向目标渐变的缓慢弛豫，凝胶冻结
 *
 * 所有随机量由注入的 Rng 决定；固定输入下逐 bit 可复现。
 */
import type { ExothermPoint, MoldConfig, ResinRecipe } from './types';

export const CELL_MM = 8; // 网格像素边长 mm
export const DT_S = 8; // 热模拟时间步 s（dx=8mm 树脂扩散稳定上限约 130s）
export const OVERTEMP_DEFAULT_C = 60; // 环氧超温黄变门槛
const GEL_ALPHA = 0.55; // 凝胶点：流动/气泡运动冻结

/** 线性插值放热曲线 */
export function interpCurve(points: ExothermPoint[], alpha: number): number {
  if (points.length === 0) return 1;
  if (alpha <= points[0].alpha) return points[0].rateWkg;
  const last = points[points.length - 1];
  if (alpha >= last.alpha) return last.rateWkg;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (alpha <= b.alpha) {
      const t = (alpha - a.alpha) / Math.max(1e-9, b.alpha - a.alpha);
      return a.rateWkg + (b.rateWkg - a.rateWkg) * t;
    }
  }
  return last.rateWkg;
}

/** 把放热曲线归一化成形函数 φ(α)，使 ∫₀¹φ dα = 1（梯形法，21 个采样点） */
export function shapeFunction(points: ExothermPoint[]): Float32Array {
  const N = 21;
  const raw = new Float32Array(N);
  let integral = 0;
  for (let i = 0; i < N; i++) {
    raw[i] = Math.max(0, interpCurve(points, i / (N - 1)));
  }
  for (let i = 1; i < N; i++) integral += 0.5 * (raw[i - 1] + raw[i]) / (N - 1);
  const phi = new Float32Array(N);
  const s = integral > 1e-12 ? integral : 1;
  for (let i = 0; i < N; i++) phi[i] = raw[i] / s;
  return phi;
}

export function samplePhi(phi: Float32Array, alpha: number): number {
  const x = Math.min(0.99999, Math.max(0, alpha)) * (phi.length - 1);
  const i = Math.floor(x);
  const t = x - i;
  const j = Math.min(i + 1, phi.length - 1);
  return phi[i] * (1 - t) + phi[j] * t;
}

/**
 * 固化速率 min⁻¹（n 级自催化动力学）：dα/dt = k25·Arrhenius·φ(α)·(1-α)^n。
 * - k25 标定：25℃ 等温下凝胶点(α=0.55)在 gelTimeMin 到达；
 * - n≈2.2 让反应后期扩散控制、自然减速，产热平缓，符合深浇环氧数小时固化；
 * - Arrhenius 用温和活化能（默认 Ea/R≈3000K），升温仍加速但不致数值/物理热失控。
 */
export function cureRate(alpha: number, tempC: number, recipe: ResinRecipe, phi: Float32Array): number {
  if (alpha >= 0.999) return 0;
  const n = 1.7;
  const k25 = 0.55 / recipe.gelTimeMin / 0.62;
  const tK = tempC + 273.15;
  const arr = Math.exp(recipe.arrheniusTempK * (1 / 298.15 - 1 / tK));
  return k25 * arr * samplePhi(phi, alpha) * Math.pow(1 - alpha, n);
}

/** 底板等效换热系数 W/(m²·K) */
export function bottomU(mold: MoldConfig): number {
  switch (mold.baseMaterial) {
    case '铝板':
      return 16;
    case '亚克力':
      return 6;
    case '木板':
    default:
      return 3.2;
  }
}

/** 封边边缘等效换热系数 W/(m²·K)，封边越宽/隔热越好损失越低 */
export function edgeU(mold: MoldConfig): number {
  const base = mold.sealing === '硅胶条' ? 4 : mold.sealing === '蜡封' ? 5 : mold.sealing === '热熔胶' ? 7 : 9;
  return base * Math.max(0.35, 1 - mold.sealWidthMm / 40);
}

export interface GridDomain {
  w: number;
  h: number;
  /** 网格边长 mm（生产 8，测试可放大以提速） */
  cellMm: number;
  /** 1=树脂区（河流+裂缝），0=木板/模外 */
  mask: Uint8Array;
  /** 1=靠模壁的边界树脂格 */
  edge: Uint8Array;
  /** 每格累计树脂厚度 mm（分层浇筑过程中增长） */
  thickness: Float32Array;
  /** 每格到河流中心线的横向归一化位置 0~1（用于渐变） */
  across: Float32Array;
  /** 沿长度方向归一化 0~1 */
  along: Float32Array;
}

export interface SimParams {
  domain: GridDomain;
  recipe: ResinRecipe;
  mold: MoldConfig;
  layerThicknessMm: number[];
  /** 各层开始浇筑的仿真时刻 s */
  pourTimesS: number[];
  seed: number;
  overtempLimitC: number;
  maxSimMinutes: number;
}

export interface BubbleParticle {
  x: number; // 归一化横向位置（截面视图用）
  z: number; // 当前高度 mm
  r: number; // 半径 mm
  layer: number;
  alive: boolean;
}

export interface FieldState {
  temp: Float32Array;
  alpha: Float32Array;
  bubble: Float32Array; // 残余气泡体积分数
  pigment: Float32Array; // 颜料浓度 0~1
  thickness: Float32Array;
  yellowDose: Float32Array; // 热黄变累积剂量
}

export interface SimSnapshot {
  tMin: number;
  w: number;
  h: number;
  temp: Float32Array;
  bubble: Float32Array;
  pigment: Float32Array;
  alpha: Float32Array;
  particles: BubbleParticle[];
}

export interface CpuSimOutput {
  state: FieldState;
  phi: Float32Array;
  thermalHistory: { tMin: number; tempC: number; alpha: number }[];
  peakTempC: number;
  peakTimeMin: number;
  peakAlpha: number;
  peakField: Float32Array;
  overheatAreaPct: number;
  cureTimeMin: number;
  snapshots: SimSnapshot[];
  particles: BubbleParticle[];
  resinVolumeL: number;
}

const TOP_U = 8; // 顶面自然对流 W/(m²·K)

/** Stokes 终端上浮速度 mm/min */
export function riseSpeedMmMin(radiusMm: number, viscosityCp: number): number {
  const d = radiusMm * 2e-3; // m
  const eta = Math.max(1e-3, viscosityCp / 1000); // Pa·s
  const v = (9.81 * d * d * 1100) / (18 * eta); // m/s
  return v * 60 * 1000; // mm/min
}

export function createFieldState(d: GridDomain, ambientC: number): FieldState {
  const n = d.w * d.h;
  return {
    temp: new Float32Array(n).fill(ambientC),
    alpha: new Float32Array(n),
    bubble: new Float32Array(n),
    pigment: new Float32Array(n),
    thickness: new Float32Array(n),
    yellowDose: new Float32Array(n),
  };
}

/** 一次浇筑：激活对应层的格子，注入气泡与颜料 */
export function applyPour(
  state: FieldState,
  d: GridDomain,
  recipe: ResinRecipe,
  ambientC: number,
  layerIndex: number,
  layerThicknessMm: number,
  rng: () => number,
): BubbleParticle[] {
  const particles: BubbleParticle[] = [];
  const pourX = 0.2 + 0.6 * ((layerIndex * 0.37) % 1); // 各层浇点沿中心线错开（确定性）
  for (let i = 0; i < d.mask.length; i++) {
    if (!d.mask[i]) continue;
    const prev = state.thickness[i];
    state.thickness[i] = prev + layerThicknessMm;
    // 新层卷入气泡：初始含量 × 随机折减
    const entrained = (recipe.initialBubblePct / 100) * (0.7 + 0.6 * rng());
    const oldVol = prev;
    const newVol = layerThicknessMm;
    state.bubble[i] = (state.bubble[i] * oldVol + entrained * newVol) / (oldVol + newVol);
    // 新胶按环境温度、零固化度与旧层做厚度加权混合
    state.temp[i] = (state.temp[i] * oldVol + ambientC * newVol) / (oldVol + newVol);
    state.alpha[i] = (state.alpha[i] * oldVol) / (oldVol + newVol);
    // 颜料从浇点扩散注入
    const inject = Math.exp(-Math.abs(d.along[i] - pourX) * 6) * 0.9;
    state.pigment[i] = Math.max(state.pigment[i], inject * (recipe.pigmentConcentrationPct / 8));
  }
  // 离散气泡（截面动画）
  const count = 46;
  for (let k = 0; k < count; k++) {
    const r = 0.08 + rng() * 0.22;
    particles.push({
      x: rng(),
      z: rng() * layerThicknessMm,
      r,
      layer: layerIndex,
      alive: true,
    });
  }
  return particles;
}

/**
 * 单步热-固化-气泡-颜料推进。
 * 时间单位：内部秒；固化速率换算 /60。
 */
export function stepThermal(
  state: FieldState,
  d: GridDomain,
  recipe: ResinRecipe,
  mold: MoldConfig,
  phi: Float32Array,
  dtS: number,
): void {
  const { w, h, mask, edge } = d;
  const n = w * h;
  const nextT = new Float32Array(n);
  const nextA = new Float32Array(n);
  const dx = d.cellMm / 1000; // m
  const rho = recipe.densityKgPerL * 1000; // kg/m³
  const cp = recipe.specificHeat;
  const k = recipe.thermalConductivity;
  const H = recipe.totalHeatJg * 1000; // J/kg
  const uBot = bottomU(mold);
  const uEdge = edgeU(mold);
  const uFace = TOP_U + uBot;
  const dtMin = dtS / 60;
  const diffusivity = k / (rho * cp); // m²/s
  const viscNow = recipe.viscosityCp;
  const defoamK = recipe.defoamerEfficiency * 0.06; // /min
  const pigmentD = 1.2e-4 * (500 / Math.max(50, viscNow)); // mm²/s 量级的视觉扩散
  const pDiff = (pigmentD * dtS) / (d.cellMm * d.cellMm);

  // 内部导热冷却：1D 平板中心（最差热点）首阶特征值，等效换热 k_int=(π²/4)·k/h。
  // 薄层内部近等温、热阻可忽略；厚层中心蓄热，散热时间常数 τ=ρcp·h²/((π²/4)k)。
  // 与表面对流 uFace 并联后做牛顿冷却（指数解，无条件稳定，杜绝显式热失控）。
  const uInternal = (hm: number) => ((Math.PI * Math.PI) / 4) * (k / hm);
  const uEffective = (hm: number) => uFace + uInternal(hm);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i] || state.thickness[i] <= 0) continue;
      const T = state.temp[i];
      const a = state.alpha[i];
      const hm = state.thickness[i] / 1000; // m

      // —— 邻域热扩散（非树脂/未浇邻居按同温绝热边界，与 WGSL 一致） ——
      const il = x > 0 && mask[i - 1] && state.thickness[i - 1] > 0 ? state.temp[i - 1] : T;
      const ir = x < w - 1 && mask[i + 1] && state.thickness[i + 1] > 0 ? state.temp[i + 1] : T;
      const iu = y > 0 && mask[i - w] && state.thickness[i - w] > 0 ? state.temp[i - w] : T;
      const idv = y < h - 1 && mask[i + w] && state.thickness[i + w] > 0 ? state.temp[i + w] : T;
      const lap = il + ir + iu + idv - 4 * T;

      // —— 固化-放热耦合子循环 ——
      // 面/底散热用牛顿冷却指数解（无条件稳定，杜绝显式热失控）；
      // 平面热扩散与封边散热按子步线性叠加（扩散项本身满足稳定条件）。
      const uEff = uEffective(hm);
      const beta = uEff / (rho * cp * hm); // 面散热时间常数倒数 /s
      const betaEdge = edge[i] ? uEdge / (rho * cp * hm * dx) : 0; // /s
      let a2 = a;
      let t2 = T;
      let remainingMin = dtMin;
      let subSteps = 0;
      while (remainingMin > 1e-9 && subSteps < 128) {
        const rate = cureRate(a2, t2, recipe, phi); // /min
        const dTau = Math.min(remainingMin, 0.02 / Math.max(rate, 1e-9));
        const dAlpha = rate * dTau;
        const dTauS = dTau * 60;
        const ambient = mold.ambientTempC;
        // 牛顿指数冷却（面+封边合并时间常数）
        const decay = Math.exp(-(beta + betaEdge) * dTauS);
        const gen = (H / cp) * dAlpha;
        const diffStep = (diffusivity * dTauS) / (dx * dx) * lap;
        t2 = ambient + (t2 - ambient) * decay + gen + diffStep;
        t2 = Math.max(ambient - 2, Math.min(180, t2));
        a2 = Math.min(0.9995, a2 + dAlpha);
        remainingMin -= dTau;
        subSteps++;
      }
      nextA[i] = a2;
      nextT[i] = t2;

      // —— 黄变剂量：超温部分按时间累积 ——
      if (t2 > 50) state.yellowDose[i] += ((t2 - 50) / 60) * dtMin;

      // —— 气泡：上浮排出 + 消泡，凝胶冻结 ——
      const mobility = Math.pow(Math.max(0, 1 - a2), 3);
      const vRise = riseSpeedMmMin(0.15, viscNow) / Math.max(4, state.thickness[i]); // /min
      const db = (vRise + defoamK) * mobility * dtMin;
      state.bubble[i] = Math.max(0, state.bubble[i] * (1 - db));

      // —— 颜料：扩散 + 向目标渐变弛豫，凝胶冻结；未浇筑邻居按自身浓度（无梯度） ——
      if (a2 < GEL_ALPHA) {
        const cl = x > 0 && mask[i - 1] && state.thickness[i - 1] > 0 ? state.pigment[i - 1] : state.pigment[i];
        const cr = x < w - 1 && mask[i + 1] && state.thickness[i + 1] > 0 ? state.pigment[i + 1] : state.pigment[i];
        const cu = y > 0 && mask[i - w] && state.thickness[i - w] > 0 ? state.pigment[i - w] : state.pigment[i];
        const cd = y < h - 1 && mask[i + w] && state.thickness[i + w] > 0 ? state.pigment[i + w] : state.pigment[i];
        const lapP = cl + cr + cu + cd - 4 * state.pigment[i];
        const target = d.across[i]; // 横向 0→1 线性渐变目标
        let c = state.pigment[i] + pDiff * lapP + (target - state.pigment[i]) * (dtMin / 40);
        state.pigment[i] = Math.max(0, Math.min(1.5, c));
      }
    }
  }
  state.temp.set(nextT);
  state.alpha.set(nextA);
}

/** 离散气泡粒子推进（截面可视化） */
export function stepParticles(
  particles: BubbleParticle[],
  state: FieldState,
  d: GridDomain,
  recipe: ResinRecipe,
  dtMin: number,
): void {
  for (const p of particles) {
    if (!p.alive) continue;
    // 取该层所在格的固化度近似（中心行）
    const cy = Math.floor(d.h / 2);
    const cx = Math.min(d.w - 1, Math.max(0, Math.floor(p.x * d.w)));
    const a = state.alpha[cy * d.w + cx] || 0;
    const mobility = Math.pow(Math.max(0, 1 - a), 3);
    if (mobility <= 0.01) {
      p.alive = false;
      continue;
    }
    const v = riseSpeedMmMin(p.r, recipe.viscosityCp) * mobility;
    p.z += v * dtMin;
    const hLocal = state.thickness[cy * d.w + cx] || 20;
    if (p.z >= hLocal) p.alive = false; // 浮出消泡
  }
}

export interface RunOptions {
  snapshotEverySteps?: number;
  onProgress?: (pct: number, tMin: number) => void;
}

/** 完整 CPU 仿真 */
export function runCpuSimulation(params: SimParams, opts: RunOptions = {}): CpuSimOutput {
  const { domain: d, recipe, mold, layerThicknessMm, pourTimesS, seed } = params;
  const phi = shapeFunction(recipe.exothermCurve);
  const state = createFieldState(d, mold.ambientTempC);
  const thermalHistory: CpuSimOutput['thermalHistory'] = [];
  const snapshots: SimSnapshot[] = [];
  const allParticles: BubbleParticle[] = [];

  // 确定性 RNG（与 WGSL PCG32 同种子口径）
  let s = seed >>> 0;
  const rng = () => {
    s = (Math.imul(s, 747796405) + 2891336453) >>> 0;
    const x = (((s >>> ((s >>> 28) + 4)) ^ s) * 277803737) >>> 0;
    return ((x >>> 22) ^ (x >>> ((x >>> 27) + 12))) / 4294967296;
  };

  const totalSteps = Math.ceil((params.maxSimMinutes * 60) / DT_S);
  let peakTempC = mold.ambientTempC;
  let peakTimeMin = 0;
  let peakAlpha = 0;
  let cureTimeMin = params.maxSimMinutes;
  let cured = false;
  const snapEvery = opts.snapshotEverySteps ?? 24;
  const center = Math.floor(d.h / 2) * d.w + Math.floor(d.w / 2);

  for (let step = 0; step < totalSteps; step++) {
    const tS = step * DT_S;
    // 浇筑事件
    for (let li = 0; li < pourTimesS.length; li++) {
      if (tS === pourTimesS[li]) {
        const born = applyPour(state, d, recipe, mold.ambientTempC, li, layerThicknessMm[li], rng);
        allParticles.push(...born);
      }
    }
    stepThermal(state, d, recipe, mold, phi, DT_S);
    stepParticles(allParticles, state, d, recipe, DT_S / 60);

    const tMin = tS / 60;
    const tc = state.temp[center];
    if (tc > peakTempC) {
      peakTempC = tc;
      peakTimeMin = tMin;
      peakAlpha = state.alpha[center];
    }
    if (!cured) {
      let sum = 0;
      let cnt = 0;
      for (let i = 0; i < d.mask.length; i++) if (d.mask[i] && state.thickness[i] > 0) { sum += state.alpha[i]; cnt++; }
      if (cnt > 0 && sum / cnt >= 0.9) {
        cureTimeMin = tMin;
        cured = true;
      }
    }
    if (step % 20 === 0) thermalHistory.push({ tMin, tempC: tc, alpha: state.alpha[center] });
    if (step % snapEvery === 0) {
      snapshots.push({
        tMin,
        w: d.w,
        h: d.h,
        temp: Float32Array.from(state.temp),
        bubble: Float32Array.from(state.bubble),
        pigment: Float32Array.from(state.pigment),
        alpha: Float32Array.from(state.alpha),
        particles: allParticles.filter((p) => p.alive).map((p) => ({ ...p })),
      });
    }
    opts.onProgress?.(step / totalSteps, tMin);
  }

  // 峰值场与超温面积
  const peakField = Float32Array.from(state.temp);
  let over = 0;
  let resin = 0;
  let bubbleSum = 0;
  let alphaSum = 0;
  let volMm3 = 0;
  for (let i = 0; i < d.mask.length; i++) {
    if (d.mask[i] && state.thickness[i] > 0) {
      resin++;
      if (peakField[i] > params.overtempLimitC) over++;
      bubbleSum += state.bubble[i];
      alphaSum += state.alpha[i];
      volMm3 += state.thickness[i] * d.cellMm * d.cellMm;
    }
  }
  return {
    state,
    phi,
    thermalHistory,
    peakTempC,
    peakTimeMin,
    peakAlpha,
    peakField,
    overheatAreaPct: resin ? (over / resin) * 100 : 0,
    cureTimeMin,
    snapshots,
    particles: allParticles,
    resinVolumeL: volMm3 / 1e6,
  };
}

/** 从终场计算汇总指标 */
export function finalMetrics(out: CpuSimOutput, d: GridDomain, initialBubblePct: number) {
  let bubbleSum = 0;
  let alphaSum = 0;
  let cnt = 0;
  for (let i = 0; i < d.mask.length; i++) {
    if (d.mask[i] && out.state.thickness[i] > 0) {
      bubbleSum += out.state.bubble[i];
      alphaSum += out.state.alpha[i];
      cnt++;
    }
  }
  const meanResidual = cnt ? bubbleSum / cnt : 0;
  return {
    residualBubblePct: initialBubblePct > 0 ? (meanResidual / (initialBubblePct / 100)) * 100 : 0,
    finalAlpha: cnt ? alphaSum / cnt : 0,
  };
}
