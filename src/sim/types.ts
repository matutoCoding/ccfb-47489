/** 领域类型：木板 / 模具 / 树脂配方 / 浇筑计划 / 工单 / 仿真结果 */

export interface Point {
  x: number;
  y: number;
}

/** 木板上手工标注的裂缝（折线，归一化 0~1 坐标） */
export interface Crack {
  id: string;
  points: Point[];
  /** 裂缝平均宽度 mm */
  widthMm: number;
}

/** 木板边缘轮廓（闭合多边形，归一化 0~1） */
export interface BoardEdge {
  points: Point[];
}

export interface WoodBoard {
  id: string;
  name: string;
  species: string;
  /** 实拍照片（dataURL，可空：为空时用程序生成的木纹占位图） */
  photoDataUrl: string | null;
  /** 实际尺寸 mm */
  lengthMm: number;
  widthMm: number;
  thicknessMm: number;
  edge: BoardEdge;
  cracks: Crack[];
  createdAt: number;
  notes: string;
}

export interface MoldConfig {
  id: string;
  name: string;
  lengthMm: number;
  widthMm: number;
  /** 型腔深度 mm */
  depthMm: number;
  /** 封边方式 */
  sealing: '硅胶条' | '热熔胶' | '蜡封' | '胶带';
  /** 封边宽度 mm（影响边缘散热） */
  sealWidthMm: number;
  /** 底板材料，决定底部散热 */
  baseMaterial: '木板' | '亚克力' | '铝板';
  /** 环境温度 ℃ */
  ambientTempC: number;
}

/** 树脂放热曲线控制点：固化度 α ∈ [0,1] → 放热速率（W/kg，归一化到单位质量） */
export interface ExothermPoint {
  alpha: number;
  /** 单位质量放热速率 W/kg */
  rateWkg: number;
}

export interface ResinRecipe {
  id: string;
  name: string;
  /** 胶 A:固化剂 B 体积比 */
  mixRatio: string;
  /** 混合粘度 mPa·s（cP） */
  viscosityCp: number;
  /** 密度 kg/L */
  densityKgPerL: number;
  /** 总反应热 J/g */
  totalHeatJg: number;
  /** 放热曲线控制点（按 alpha 升序） */
  exothermCurve: ExothermPoint[];
  /** 固化动力学：凝胶时间基准（25℃、1cm 厚，分钟） */
  gelTimeMin: number;
  /** 活化温度参数 K（Arrhenius），越大温度对固化速度影响越弱 */
  arrheniusTempK: number;
  /** 比热容 J/(kg·K) */
  specificHeat: number;
  /** 导热系数 W/(m·K) */
  thermalConductivity: number;
  /** 颜料名称 */
  pigmentName: string;
  /** 颜料浓度 %（质量分数） */
  pigmentConcentrationPct: number;
  /** 颜料基色 0xRRGGBB */
  pigmentColor: number;
  /** 蓝色渐变目标色（深→浅用基色与白色混合） */
  gradientTargetColor: number;
  /** 气泡初始含量 %（体积分数） */
  initialBubblePct: number;
  /** 消泡剂效率 0~1 */
  defoamerEfficiency: number;
  createdAt: number;
  notes: string;
}

/** 单层浇筑参数 */
export interface PourLayer {
  /** 单层厚度 mm */
  thicknessMm: number;
  /** 与上一层的间隔时间 min */
  intervalMin: number;
}

export interface PourPlan {
  id: string;
  name: string;
  boardId: string;
  moldId: string;
  recipeId: string;
  layers: PourLayer[];
  /** 复现种子（同配方+同种子 → 完全一致的结果） */
  seed: number;
  createdAt: number;
  notes: string;
}

export type WorkOrderStatus = '计划中' | '浇筑中' | '固化中' | '打磨中' | '已完成';

export interface MaterialUsage {
  name: string;
  amount: number;
  unit: string;
  unitCost: number;
}

export interface WorkOrder {
  id: string;
  code: string;
  planId: string;
  customer: string;
  status: WorkOrderStatus;
  materials: MaterialUsage[];
  /** 工时 min */
  laborMinutes: number;
  /** 打磨抛光工时 min */
  polishingMinutes: number;
  createdAt: number;
  finishedAt: number | null;
  notes: string;
}

/** 仿真运行产出的统计（确定性，可复现） */
export interface SimSummary {
  peakTempC: number;
  peakAlpha: number;
  /** 达到峰值的仿真时间 min */
  peakTimeMin: number;
  /** 超温（>阈值）面积占比 % */
  overheatAreaPct: number;
  /** 最终残余气泡占比 %（相对初始） */
  residualBubblePct: number;
  /** 最终平均固化度 */
  finalAlpha: number;
  /** 完全固化耗时 min */
  cureTimeMin: number;
  /** 树脂总体积 L */
  resinVolumeL: number;
}

export interface TemperatureSample {
  tMin: number;
  tempC: number;
  alpha: number;
}

export interface SimResult {
  id: string;
  planId: string;
  /** 结果指纹：配方/计划/种子哈希，相同指纹结果必然一致 */
  fingerprint: string;
  summary: SimSummary;
  /** 中心点温-时曲线 */
  thermalHistory: TemperatureSample[];
  /** 峰值时刻的温度场（Float32，行优先 W×H，℃） */
  peakTempField: Float32Array;
  gridW: number;
  gridH: number;
  ranAt: number;
  backend: 'webgpu' | 'cpu';
}

export interface AppData {
  boards: WoodBoard[];
  molds: MoldConfig[];
  recipes: ResinRecipe[];
  plans: PourPlan[];
  orders: WorkOrder[];
  results: SimResult[];
}
