/**
 * WebGPU 仿真引擎。
 * 与 CPU 参考实现共享同一组参数与公式；固定输入（含 seed）下输出可复现。
 * 若浏览器不支持 WebGPU，调用方回退到 runCpuSimulation。
 */
import { buildDomain } from './domain';
import {
  DT_S,
  bottomU,
  edgeU,
  finalMetrics,
  runCpuSimulation,
  shapeFunction,
  type CpuSimOutput,
  type FieldState,
  type GridDomain,
  type SimParams,
  type SimSnapshot,
} from './physics';
import { SIM_WGSL } from './shaders';
import type { MoldConfig, ResinRecipe, SimResult, TemperatureSample, WoodBoard } from './types';

export interface EngineRunOptions {
  onProgress?: (pct: number, tMin: number) => void;
  snapshotEverySteps?: number;
  forceCpu?: boolean;
}

const UNIFORM_SLOTS = 28; // vec2(2) + seed/step(2) + 21 f32 + 2 填充 = 112 字节（16 对齐）
const READBACK_EVERY = 100; // 回读步为 20 的倍数，兼顾温时曲线精度与 GPU 回读开销

export class GpuEngine {
  constructor(private device: GPUDevice) {}

  static async create(): Promise<GpuEngine | null> {
    if (!('gpu' in navigator) || !navigator.gpu) return null;
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) return null;
      const device = await adapter.requestDevice();
      device.lost.then((info) => console.warn('WebGPU device lost:', info.message));
      return new GpuEngine(device);
    } catch (err) {
      console.warn('WebGPU 初始化失败，回退 CPU：', err);
      return null;
    }
  }

  get backend(): 'webgpu' {
    return 'webgpu';
  }

  async run(params: SimParams, opts: EngineRunOptions = {}): Promise<CpuSimOutput> {
    const { domain: d, recipe, mold, layerThicknessMm, pourTimesS, seed } = params;
    const device = this.device;
    const n = d.w * d.h;
    const phi = shapeFunction(recipe.exothermCurve);

    const texDesc: GPUTextureDescriptor = {
      size: [d.w, d.h],
      format: 'rgba32float',
      usage:
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC,
    };
    let fieldA = device.createTexture(texDesc);
    let fieldB = device.createTexture(texDesc);
    let thickA = device.createTexture(texDesc);
    let thickB = device.createTexture(texDesc);
    const staticTex = device.createTexture(texDesc);

    const staticData = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      staticData[i * 4] = d.mask[i];
      staticData[i * 4 + 1] = d.edge[i];
      staticData[i * 4 + 2] = d.across[i];
      staticData[i * 4 + 3] = d.along[i];
    }
    const initField = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) initField[i * 4] = mold.ambientTempC;
    const initThick = new Float32Array(n * 4);
    const rowBytes = d.w * 16;
    // copyTextureToBuffer 要求 bytesPerRow 为 256 的倍数；回读缓冲单独用填充行宽
    const readRowBytes = Math.ceil(rowBytes / 256) * 256;
    device.queue.writeTexture({ texture: fieldA }, initField as BufferSource, { bytesPerRow: rowBytes, rowsPerImage: d.h }, [d.w, d.h]);
    device.queue.writeTexture({ texture: thickA }, initThick as BufferSource, { bytesPerRow: rowBytes, rowsPerImage: d.h }, [d.w, d.h]);
    device.queue.writeTexture({ texture: staticTex }, staticData as BufferSource, { bytesPerRow: rowBytes, rowsPerImage: d.h }, [d.w, d.h]);

    const uniformBuf = device.createBuffer({ size: UNIFORM_SLOTS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const phiBuf = device.createBuffer({ size: 21 * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(phiBuf, 0, phi as BufferSource);

    const module = device.createShaderModule({ code: SIM_WGSL });
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
    const bindGroupFor = (fIn: GPUTexture, fOut: GPUTexture, tIn: GPUTexture, tOut: GPUTexture) =>
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformBuf } },
          { binding: 1, resource: fIn.createView() },
          { binding: 2, resource: fOut.createView() },
          { binding: 3, resource: staticTex.createView() },
          { binding: 4, resource: tIn.createView() },
          { binding: 5, resource: tOut.createView() },
          { binding: 6, resource: { buffer: phiBuf } },
        ],
      });

    const base = {
      rho: recipe.densityKgPerL * 1000,
      cp: recipe.specificHeat,
      kcond: recipe.thermalConductivity,
      H: recipe.totalHeatJg * 1000,
      dx: d.cellMm / 1000,
      uFace: 8 + bottomU(mold),
      uEdge: edgeU(mold),
      k25: 0.55 / recipe.gelTimeMin / 0.62,
      arrK: recipe.arrheniusTempK,
      visc: recipe.viscosityCp,
      defoamK: recipe.defoamerEfficiency * 0.06,
      pDiff: (1.2e-4 * (500 / Math.max(50, recipe.viscosityCp)) * DT_S) / (d.cellMm * d.cellMm),
      gelAlpha: 0.55,
      pigmentStrength: recipe.pigmentConcentrationPct / 8,
      initialBubble: recipe.initialBubblePct / 100,
    };

    const readBuf = device.createBuffer({ size: readRowBytes * d.h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const totalSteps = Math.ceil((params.maxSimMinutes * 60) / DT_S);
    const thermalHistory: TemperatureSample[] = [];
    const snapshots: SimSnapshot[] = [];
    let peakTempC = mold.ambientTempC;
    let peakTimeMin = 0;
    let peakAlpha = 0;
    let cureTimeMin = params.maxSimMinutes;
    let cured = false;
    const center = Math.floor(d.h / 2) * d.w + Math.floor(d.w / 2);

    const writeUniformFor = (step: number) => {
      const tS = step * DT_S;
      const layerIdx = pourTimesS.indexOf(tS);
      const pourActive = layerIdx >= 0 ? 1 : 0;
      const pourX = layerIdx >= 0 ? 0.2 + 0.6 * ((layerIdx * 0.37) % 1) : 0;
      const u = new Float32Array(UNIFORM_SLOTS);
      const u32 = new Uint32Array(u.buffer);
      // 布局与 WGSL Params 严格对应：dims(0,1) seed(2) step(3)，随后 21 个 f32(4..24)，2 填充(25,26)
      u.set([
        d.w, d.h, 0, 0,
        DT_S, mold.ambientTempC,
        base.rho, base.cp, base.kcond, base.H,
        base.dx, base.uFace, base.uEdge, base.k25,
        base.arrK, base.visc, base.defoamK, base.pDiff,
        base.gelAlpha,
        pourActive ? layerThicknessMm[layerIdx] : 0,
        pourActive, mold.ambientTempC,
        pourX, base.pigmentStrength, base.initialBubble,
        0, 0,
      ]);
      u32[2] = seed >>> 0;
      u32[3] = step >>> 0;
      device.queue.writeBuffer(uniformBuf, 0, u as BufferSource);
    };

    /** 把含填充行宽的回读数据按逻辑网格解出紧凑 Float32Array */
    const unpack = (raw: ArrayBuffer): Float32Array => {
      const src = new Float32Array(raw);
      const out = new Float32Array(n * 4);
      const padFloats = readRowBytes / 4;
      for (let y = 0; y < d.h; y++) {
        const srcOff = y * padFloats;
        const dstOff = y * d.w * 4;
        out.set(src.subarray(srcOff, srcOff + d.w * 4), dstOff);
      }
      return out;
    };

    const readback = async (step: number): Promise<Float32Array> => {
      const enc = device.createCommandEncoder();
      enc.copyTextureToBuffer(
        { texture: fieldA },
        { buffer: readBuf, bytesPerRow: readRowBytes, rowsPerImage: d.h },
        [d.w, d.h],
      );
      device.queue.submit([enc.finish()]);
      await readBuf.mapAsync(GPUMapMode.READ);
      const view = unpack(readBuf.getMappedRange().slice(0));
      readBuf.unmap();
      const tMin = (step * DT_S) / 60;
      const tc = view[center * 4];
      if (tc > peakTempC) {
        peakTempC = tc;
        peakTimeMin = tMin;
        peakAlpha = view[center * 4 + 1];
      }
      // 每次回读都记录中心点温-时曲线（回读步已对齐到 20 的倍数）
      thermalHistory.push({ tMin, tempC: tc, alpha: view[center * 4 + 1] });
      if (!cured) {
        let sum = 0;
        let cnt = 0;
        for (let i = 0; i < n; i++) if (d.mask[i]) { sum += view[i * 4 + 1]; cnt++; }
        if (cnt > 0 && sum / cnt >= 0.9) {
          cureTimeMin = tMin;
          cured = true;
        }
      }
      // 每次回读都存一帧快照（回读本身按批次节流，快照数量即批次数）
      snapshots.push(extractSnapshot(view, d, tMin));
      return view;
    };

    for (let step = 0; step < totalSteps; step++) {
      writeUniformFor(step);
      const enc = device.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroupFor(fieldA, fieldB, thickA, thickB));
      pass.dispatchWorkgroups(Math.ceil(d.w / 8), Math.ceil(d.h / 8));
      pass.end();
      device.queue.submit([enc.finish()]);
      [fieldA, fieldB] = [fieldB, fieldA];
      [thickA, thickB] = [thickB, thickA];

      const last = step === totalSteps - 1;
      // 在 step=200,400…（20 的倍数）回读，与 CPU 温-时曲线采样对齐
      if (last || (step > 0 && step % READBACK_EVERY === 0)) {
        await readback(step);
        opts.onProgress?.(step / totalSteps, (step * DT_S) / 60);
      }
    }

    // 终场回读（fieldA 为最新）
    const finalEnc = device.createCommandEncoder();
    finalEnc.copyTextureToBuffer(
      { texture: fieldA },
      { buffer: readBuf, bytesPerRow: readRowBytes, rowsPerImage: d.h },
      [d.w, d.h],
    );
    device.queue.submit([finalEnc.finish()]);
    await readBuf.mapAsync(GPUMapMode.READ);
    const finalView = unpack(readBuf.getMappedRange().slice(0));
    readBuf.unmap();

    const state: FieldState = {
      temp: new Float32Array(n),
      alpha: new Float32Array(n),
      bubble: new Float32Array(n),
      pigment: new Float32Array(n),
      thickness: new Float32Array(n),
      yellowDose: new Float32Array(n),
    };
    const peakField = new Float32Array(n);
    let over = 0;
    let resin = 0;
    for (let i = 0; i < n; i++) {
      state.temp[i] = finalView[i * 4];
      state.alpha[i] = finalView[i * 4 + 1];
      state.bubble[i] = finalView[i * 4 + 2];
      state.pigment[i] = finalView[i * 4 + 3];
      peakField[i] = finalView[i * 4];
      if (d.mask[i]) {
        resin++;
        if (peakField[i] > params.overtempLimitC) over++;
      }
    }

    const thickRead = device.createBuffer({ size: readRowBytes * d.h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const te = device.createCommandEncoder();
    te.copyTextureToBuffer({ texture: thickA }, { buffer: thickRead, bytesPerRow: readRowBytes, rowsPerImage: d.h }, [d.w, d.h]);
    device.queue.submit([te.finish()]);
    await thickRead.mapAsync(GPUMapMode.READ);
    const rawThick = thickRead.getMappedRange().slice(0);
    thickRead.unmap();
    const srcT = new Float32Array(rawThick);
    const padT = readRowBytes / 4;
    let volMm3 = 0;
    for (let y = 0; y < d.h; y++) {
      for (let x = 0; x < d.w; x++) {
        const i = y * d.w + x;
        state.thickness[i] = srcT[y * padT + x * 4];
        if (d.mask[i]) volMm3 += state.thickness[i] * d.cellMm * d.cellMm;
      }
    }

    fieldA.destroy();
    fieldB.destroy();
    thickA.destroy();
    thickB.destroy();
    staticTex.destroy();
    uniformBuf.destroy();
    phiBuf.destroy();
    readBuf.destroy();
    thickRead.destroy();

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
      particles: [],
      resinVolumeL: volMm3 / 1e6,
    };
  }
}

function extractSnapshot(view: Float32Array, d: GridDomain, tMin: number): SimSnapshot {
  const n = d.w * d.h;
  const temp = new Float32Array(n);
  const bubble = new Float32Array(n);
  const pigment = new Float32Array(n);
  const alpha = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    temp[i] = view[i * 4];
    alpha[i] = view[i * 4 + 1];
    bubble[i] = view[i * 4 + 2];
    pigment[i] = view[i * 4 + 3];
  }
  return { tMin, w: d.w, h: d.h, temp, bubble, pigment, alpha, particles: [] };
}

export interface BuiltSimulation {
  params: SimParams;
  domain: GridDomain;
}

/** 由分层间隔计算浇筑时刻（秒）：首层 t=0，第 i 层累积第 i 层的 intervalMin，并对齐 DT_S */
export function buildPourTimesS(intervalMin: number[]): number[] {
  const times = [0];
  let acc = 0;
  for (let i = 1; i < intervalMin.length; i++) {
    acc += (intervalMin[i] ?? intervalMin[intervalMin.length - 1] ?? 30) * 60;
    times.push(Math.round(acc / DT_S) * DT_S);
  }
  return times;
}

export function buildSimulation(
  board: WoodBoard,
  mold: MoldConfig,
  recipe: ResinRecipe,
  layerThicknessMm: number[],
  intervalMin: number[],
  seed: number,
  overtempLimitC = 60,
  maxSimMinutes = 1440,
): BuiltSimulation {
  const domain = buildDomain(board, mold);
  // 第 0 层恒在 t=0；第 i 层(i≥1)浇筑时刻 = 第 i 层 intervalMin 累积，对齐 DT_S 网格
  const pourTimesS = buildPourTimesS(intervalMin);
  const params: SimParams = {
    domain,
    recipe,
    mold,
    layerThicknessMm,
    pourTimesS,
    seed,
    overtempLimitC,
    maxSimMinutes,
  };
  return { params, domain };
}

/** 统一入口：优先 GPU，失败回退 CPU；输出结构一致 */
export async function runSimulation(
  board: WoodBoard,
  mold: MoldConfig,
  recipe: ResinRecipe,
  layerThicknessMm: number[],
  intervalMin: number[],
  seed: number,
  opts: EngineRunOptions = {},
): Promise<{ out: CpuSimOutput; domain: GridDomain; backend: 'webgpu' | 'cpu'; params: SimParams }> {
  const built = buildSimulation(board, mold, recipe, layerThicknessMm, intervalMin, seed);
  if (!opts.forceCpu) {
    const engine = await GpuEngine.create();
    if (engine) {
      const out = await engine.run(built.params, opts);
      return { out, domain: built.domain, backend: 'webgpu', params: built.params };
    }
  }
  const out = runCpuSimulation(built.params, opts);
  return { out, domain: built.domain, backend: 'cpu', params: built.params };
}

export function toSimResult(
  planId: string,
  fingerprint: string,
  out: CpuSimOutput,
  domain: GridDomain,
  backend: 'webgpu' | 'cpu',
  recipe: ResinRecipe,
): SimResult {
  const metrics = finalMetrics(out, domain, recipe.initialBubblePct);
  return {
    id: `sim_${fingerprint.slice(0, 10)}`,
    planId,
    fingerprint,
    summary: {
      peakTempC: out.peakTempC,
      peakAlpha: out.peakAlpha,
      peakTimeMin: out.peakTimeMin,
      overheatAreaPct: out.overheatAreaPct,
      residualBubblePct: metrics.residualBubblePct,
      finalAlpha: metrics.finalAlpha,
      cureTimeMin: out.cureTimeMin,
      resinVolumeL: out.resinVolumeL,
    },
    thermalHistory: out.thermalHistory,
    peakTempField: out.peakField,
    gridW: domain.w,
    gridH: domain.h,
    ranAt: Date.now(),
    backend,
  };
}
