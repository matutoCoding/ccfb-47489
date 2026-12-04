/**
 * WGSL 计算着色器：与 physics.ts 的 CPU 参考实现逐公式对齐。
 * 数据布局：2D 存储纹理 RGBA32Float，通道含义
 *   fieldTex: r=温度℃  g=固化度α  b=气泡体积分数  a=颜料浓度
 *   staticTex: r=mask  g=edge  b=across  a=along
 *   thickTex:  r=累计厚度mm
 *   phiBuf:    固化形函数 φ(α) 21 点（紧密 f32 storage 数组）
 */

export const SIM_WGSL = /* wgsl */ `
struct Params {
  dims : vec2<u32>,
  seed : u32,
  step : u32,
  dtS : f32,
  ambientC : f32,
  rho : f32,
  cp : f32,
  kcond : f32,
  H : f32,
  dx : f32,
  uFace : f32,
  uEdge : f32,
  k25 : f32,
  arrK : f32,
  visc : f32,
  defoamK : f32,
  pDiff : f32,
  gelAlpha : f32,
  layerThickness : f32,
  pourActive : f32,
  ambientPour : f32,
  pourX : f32,
  pigmentStrength : f32,
  initialBubble : f32,
  _pad0 : f32,
  _pad1 : f32,
};

@group(0) @binding(0) var<uniform> P : Params;
@group(0) @binding(1) var fieldIn : texture_2d<f32>;
@group(0) @binding(2) var fieldOut : texture_storage_2d<rgba32float, write>;
@group(0) @binding(3) var staticTex : texture_2d<f32>;
@group(0) @binding(4) var thickIn : texture_2d<f32>;
@group(0) @binding(5) var thickOut : texture_storage_2d<rgba32float, write>;
@group(0) @binding(6) var<storage, read> phiBuf : array<f32>;

fn samplePhi(alpha : f32) -> f32 {
  let x = clamp(alpha, 0.0, 0.99999) * 20.0;
  let i = u32(x);
  let t = x - f32(i);
  let j = min(i + 1u, 20u);
  return phiBuf[i] * (1.0 - t) + phiBuf[j] * t;
}

fn cureRate(alpha : f32, tempC : f32) -> f32 {
  if (alpha >= 0.999) { return 0.0; }
  let tK = tempC + 273.15;
  let arr = exp(P.arrK * (1.0 / 298.15 - 1.0 / tK));
  // n=1.7 级动力学，与 CPU cureRate 完全一致
  return P.k25 * arr * samplePhi(alpha) * pow(1.0 - alpha, 1.7);
}

// PCG32 风格哈希，按格+步派生独立序列；固定 seed 下逐帧可复现
fn pcg(seed : u32, idx : u32) -> f32 {
  var st = seed ^ (idx * 747796405u) ^ (P.step * 2891336453u);
  st = st * 747796405u + 2891336453u;
  var w = ((st >> ((st >> 28u) + 4u)) ^ st) * 277803737u;
  w = (w >> 22u) ^ w;
  return f32(w) / 4294967296.0;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let dim = textureDimensions(fieldIn);
  let p0 = gid.xy;
  if (p0.x >= dim.x || p0.y >= dim.y) { return; }
  let stc = textureLoad(staticTex, vec2<i32>(p0), 0);
  let maskv = stc.r;
  if (maskv < 0.5) {
    textureStore(fieldOut, vec2<i32>(p0), vec4<f32>(P.ambientC, 0.0, 0.0, 0.0));
    textureStore(thickOut, vec2<i32>(p0), textureLoad(thickIn, vec2<i32>(p0), 0));
    return;
  }

  let f = textureLoad(fieldIn, vec2<i32>(p0), 0);
  let th = textureLoad(thickIn, vec2<i32>(p0), 0);
  var T = f.r;
  var a = f.g;
  var bub = f.b;
  var pig = f.a;
  var hm = th.r;

  // —— 浇筑事件：厚度增长，气泡卷入，温度/固化度厚度加权混合 ——
  if (P.pourActive > 0.5) {
    let oldVol = hm;
    let newVol = P.layerThickness;
    let rnd = pcg(P.seed, gid.y * dim.x + gid.x);
    let entrained = P.initialBubble * (0.7 + 0.6 * rnd);
    let tot = oldVol + newVol;
    bub = (bub * oldVol + entrained * newVol) / tot;
    T = (T * oldVol + P.ambientPour * newVol) / tot;
    a = (a * oldVol) / tot;
    hm = tot;
    let inject = exp(-abs(stc.a - P.pourX) * 6.0) * 0.9 * P.pigmentStrength;
    pig = max(pig, inject);
  }

  if (hm > 0.0) {
    let dtMin = P.dtS / 60.0;
    let hMeters = hm / 1000.0;
    // 邻域：非树脂或未浇筑的邻居按同温 T 处理（绝热），与 CPU stepThermal 完全一致
    let pi = vec2<i32>(p0);
    let cL = vec2<i32>(max(pi.x - 1, 0), pi.y);
    let cR = vec2<i32>(min(pi.x + 1, i32(dim.x) - 1), pi.y);
    let cU = vec2<i32>(pi.x, max(pi.y - 1, 0));
    let cD = vec2<i32>(pi.x, min(pi.y + 1, i32(dim.y) - 1));
    let fnL = textureLoad(staticTex, cL, 0).r * select(0.0, 1.0, textureLoad(thickIn, cL, 0).r > 0.0);
    let fnR = textureLoad(staticTex, cR, 0).r * select(0.0, 1.0, textureLoad(thickIn, cR, 0).r > 0.0);
    let fnU = textureLoad(staticTex, cU, 0).r * select(0.0, 1.0, textureLoad(thickIn, cU, 0).r > 0.0);
    let fnD = textureLoad(staticTex, cD, 0).r * select(0.0, 1.0, textureLoad(thickIn, cD, 0).r > 0.0);
    let tL = select(T, textureLoad(fieldIn, cL, 0).r, fnL > 0.5);
    let tR = select(T, textureLoad(fieldIn, cR, 0).r, fnR > 0.5);
    let tU = select(T, textureLoad(fieldIn, cU, 0).r, fnU > 0.5);
    let tD = select(T, textureLoad(fieldIn, cD, 0).r, fnD > 0.5);
    let lap = tL + tR + tU + tD - 4.0 * T;
    let diffusivity = P.kcond / (P.rho * P.cp);

    // 有效换热：表面对流 uFace + 1D 平板内部导热 (π²/4)·k/h，与 CPU uEffective 一致
    let uInt = (3.14159265 * 3.14159265 / 4.0) * P.kcond / hMeters;
    let uEff = P.uFace + uInt;
    let beta = uEff / (P.rho * P.cp * hMeters); // /s
    let betaEdge = select(0.0, P.uEdge / (P.rho * P.cp * hMeters * P.dx), stc.g > 0.5);

    // —— 固化-放热子循环：牛顿指数冷却（无条件稳定），与 CPU stepThermal 对齐 ——
    var a2 = a;
    var t2 = T;
    var remaining = dtMin;
    var guard = 0;
    while (remaining > 0.000001 && guard < 128) {
      let rate = cureRate(a2, t2);
      let dTau = min(remaining, 0.02 / max(rate, 0.000000001));
      let dAlpha = rate * dTau;
      let dTauS = dTau * 60.0;
      let decay = exp(-(beta + betaEdge) * dTauS);
      let gen = (P.H / P.cp) * dAlpha;
      let diffStep = (diffusivity * dTauS) / (P.dx * P.dx) * lap;
      t2 = P.ambientC + (t2 - P.ambientC) * decay + gen + diffStep;
      t2 = clamp(t2, P.ambientC - 2.0, 180.0);
      a2 = min(0.9995, a2 + dAlpha);
      remaining = remaining - dTau;
      guard = guard + 1;
    }
    T = t2;
    a = a2;

    // 气泡：Stokes 上浮（r=0.15mm 等效）+ 消泡，凝胶冻结；与 CPU riseSpeedMmMin 同系数
    let mobility = pow(max(0.0, 1.0 - a), 3.0);
    let eta = max(0.001, P.visc / 1000.0);
    let vRise = (3.2372 / eta) / max(4.0, hm);
    bub = max(0.0, bub * (1.0 - (vRise + P.defoamK) * mobility * dtMin));

    // 颜料：扩散 + 横向渐变弛豫，凝胶冻结；非树脂邻居按自身浓度（无梯度）
    if (a < P.gelAlpha) {
      let pL = select(pig, textureLoad(fieldIn, cL, 0).a, fnL > 0.5);
      let pR = select(pig, textureLoad(fieldIn, cR, 0).a, fnR > 0.5);
      let pU = select(pig, textureLoad(fieldIn, cU, 0).a, fnU > 0.5);
      let pD = select(pig, textureLoad(fieldIn, cD, 0).a, fnD > 0.5);
      let lapP = pL + pR + pU + pD - 4.0 * pig;
      pig = clamp(pig + P.pDiff * lapP + (stc.b - pig) * (dtMin / 40.0), 0.0, 1.5);
    }
  }

  textureStore(fieldOut, vec2<i32>(p0), vec4<f32>(T, a, bub, pig));
  textureStore(thickOut, vec2<i32>(p0), vec4<f32>(hm, 0.0, 0.0, 0.0));
}
`;
