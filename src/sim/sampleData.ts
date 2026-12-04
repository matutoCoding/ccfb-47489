/** 程序化测试数据：8 块木板（含木纹 dataURL）、模具、树脂配方、示例计划与工单 */
import { hashStringToSeed, Rng } from './rng';
import type {
  Crack,
  MoldConfig,
  Point,
  PourPlan,
  ResinRecipe,
  WoodBoard,
  WorkOrder,
} from './types';

/** 生成确定性木纹照片 dataURL（无需外部素材） */
export function makeWoodTexture(seed: number, baseHue: number): string {
  const W = 480;
  const H = 300;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const rng = new Rng(seed, 7);
  const img = ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const grain =
        Math.sin(x * 0.05 + Math.sin(y * 0.03) * 3) * 12 +
        Math.sin(x * 0.17 + y * 0.01) * 6 +
        rng.gaussian() * 4;
      const knot = Math.sin(Math.hypot(x - W * 0.7, y - H * 0.4) * 0.08) * 10;
      const light = 38 + grain + knot;
      const i = (y * W + x) * 4;
      img.data[i] = Math.max(20, Math.min(120, light + baseHue * 0.4));
      img.data[i + 1] = Math.max(12, Math.min(80, light * 0.62));
      img.data[i + 2] = Math.max(6, Math.min(50, light * 0.34));
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/jpeg', 0.82);
}

function riverEdge(seed: number, side: 1 | -1, lengthMm: number, widthMm: number): Point[] {
  const rng = new Rng(seed, side === 1 ? 11 : 12);
  const pts: Point[] = [];
  const base = side === 1 ? 0.34 : 0.66;
  const N = 9;
  for (let i = 0; i <= N; i++) {
    const x = i / N;
    const y = base + side * (0.04 * Math.sin(i * 1.3 + seed) + rng.range(-0.025, 0.025));
    pts.push({ x, y: Math.min(0.95, Math.max(0.05, y)) });
  }
  void lengthMm;
  void widthMm;
  return pts;
}

function boardPolygon(seed: number): Point[] {
  // 左半板（河流左岸到模具左边），闭合多边形
  const inner = riverEdge(seed, 1, 0, 0);
  const poly: Point[] = [...inner];
  poly.push({ x: 1, y: 0.06 }, { x: 1, y: 0.02 }, { x: 0, y: 0.02 }, { x: 0, y: inner[0].y });
  return poly;
}

function makeCracks(seed: number): Crack[] {
  const rng = new Rng(seed, 21);
  const cracks: Crack[] = [];
  const cnt = 1 + (seed % 2);
  for (let c = 0; c < cnt; c++) {
    const pts: Point[] = [];
    let x = 0.15 + rng.uniform() * 0.2;
    let y = 0.2 + rng.uniform() * 0.6;
    const seg = 4;
    for (let i = 0; i <= seg; i++) {
      pts.push({ x: x + i * 0.05, y: y + Math.sin(i + seed) * 0.03 + rng.range(-0.02, 0.02) });
    }
    cracks.push({
      id: `crack_${seed}_${c}`,
      points: pts,
      widthMm: 3 + rng.range(2, 9),
    });
  }
  return cracks;
}

const SPECIES = ['北美黑胡桃', '白橡木', '黑胡桃', '枫木', '樱桃木', '柚木', '榆木', '榉木'];
const SIZES: Array<[number, number, number]> = [
  [1600, 720, 45],
  [1800, 800, 50],
  [1400, 650, 40],
  [2000, 900, 55],
  [1500, 700, 42],
  [1700, 760, 48],
  [1300, 600, 38],
  [1900, 850, 52],
];

export function makeSampleBoards(): WoodBoard[] {
  return SPECIES.map((species, i) => {
    const seed = 101 + i * 37;
    const [lengthMm, widthMm, thicknessMm] = SIZES[i];
    return {
      id: `board_${i + 1}`,
      name: `${species}大板 ${i + 1}号`,
      species,
      photoDataUrl: makeWoodTexture(seed, 28 + (i % 3) * 8),
      lengthMm,
      widthMm,
      thicknessMm,
      edge: { points: boardPolygon(seed) },
      cracks: makeCracks(seed),
      createdAt: Date.now() - (8 - i) * 86400000,
      notes: i % 2 === 0 ? '自然边，含水率 8.2%，已打磨至 180 目' : '烘干料，局部矿物线，适合深色树脂',
    };
  });
}

export function makeSampleMolds(): MoldConfig[] {
  return [
    {
      id: 'mold_1',
      name: '标准长条模具 1800×820',
      lengthMm: 1800,
      widthMm: 820,
      depthMm: 55,
      sealing: '硅胶条',
      sealWidthMm: 8,
      baseMaterial: '木板',
      ambientTempC: 25,
    },
    {
      id: 'mold_2',
      name: '大板模具 2000×920',
      lengthMm: 2000,
      widthMm: 920,
      depthMm: 60,
      sealing: '热熔胶',
      sealWidthMm: 12,
      baseMaterial: '亚克力',
      ambientTempC: 24,
    },
    {
      id: 'mold_3',
      name: '散热铝板模具 1500×720',
      lengthMm: 1500,
      widthMm: 720,
      depthMm: 50,
      sealing: '蜡封',
      sealWidthMm: 6,
      baseMaterial: '铝板',
      ambientTempC: 26,
    },
    {
      id: 'mold_4',
      name: '小桌模具 1300×620',
      lengthMm: 1300,
      widthMm: 620,
      depthMm: 45,
      sealing: '胶带',
      sealWidthMm: 18,
      baseMaterial: '木板',
      ambientTempC: 23,
    },
  ];
}

/** 三种典型环氧：慢干低峰 / 通用 / 快干高峰 */
export function makeSampleRecipes(): ResinRecipe[] {
  const now = Date.now();
  const mk = (r: Partial<ResinRecipe> & Pick<ResinRecipe, 'id' | 'name' | 'gelTimeMin' | 'totalHeatJg'>): ResinRecipe => ({
    mixRatio: '2:1',
    viscosityCp: 650,
    densityKgPerL: 1.1,
    specificHeat: 1600,
    thermalConductivity: 0.2,
    arrheniusTempK: 3200,
    exothermCurve: [
      { alpha: 0, rateWkg: 12 },
      { alpha: 0.1, rateWkg: 22 },
      { alpha: 0.25, rateWkg: 30 },
      { alpha: 0.45, rateWkg: 32 },
      { alpha: 0.65, rateWkg: 28 },
      { alpha: 0.82, rateWkg: 18 },
      { alpha: 0.95, rateWkg: 7 },
      { alpha: 1, rateWkg: 0 },
    ],
    pigmentName: '蓝色浆',
    pigmentConcentrationPct: 3,
    pigmentColor: 0x1e6fd6,
    gradientTargetColor: 0x9fd2f5,
    initialBubblePct: 4,
    defoamerEfficiency: 0.6,
    createdAt: now,
    notes: '',
    ...r,
  });
  return [
    mk({
      id: 'recipe_slow',
      name: '慢干深浇环氧（低放热）',
      gelTimeMin: 300,
      totalHeatJg: 300,
      viscosityCp: 480,
      arrheniusTempK: 3000,
      notes: '适合 30mm 以上单层深浇，产热平缓峰值低，可操作时间长',
    }),
    mk({
      id: 'recipe_std',
      name: '通用河流桌环氧',
      gelTimeMin: 180,
      totalHeatJg: 350,
      viscosityCp: 650,
      arrheniusTempK: 3400,
      pigmentConcentrationPct: 3.5,
      notes: '15~25mm 分层浇筑主力配方，蓝色渐变成熟，峰值温和',
    }),
    mk({
      id: 'recipe_fast',
      name: '快干面涂环氧（高放热）',
      gelTimeMin: 70,
      totalHeatJg: 420,
      viscosityCp: 820,
      arrheniusTempK: 4200,
      initialBubblePct: 5.5,
      defoamerEfficiency: 0.35,
      pigmentConcentrationPct: 2,
      notes: '只适合 10mm 内薄层，厚浇产热集中、极易超温黄变开裂',
    }),
  ];
}

export function makeSamplePlan(boards: WoodBoard[], molds: MoldConfig[], recipes: ResinRecipe[]): PourPlan {
  const b = boards[0];
  return {
    id: 'plan_demo',
    name: '黑胡桃蓝河餐桌-演示方案',
    boardId: b.id,
    moldId: molds[0].id,
    recipeId: recipes[1].id,
    layers: [
      { thicknessMm: 15, intervalMin: 0 },
      { thicknessMm: 15, intervalMin: 40 },
      { thicknessMm: 15, intervalMin: 45 },
    ],
    seed: hashStringToSeed('plan_demo'),
    createdAt: Date.now(),
    notes: '三层 15mm 浇筑，逐层放气；同种子可完全复现',
  };
}

export function makeSampleOrder(planId: string): WorkOrder {
  return {
    id: 'order_demo',
    code: 'WO-20261205-01',
    planId,
    customer: '沐光家具定制',
    status: '计划中',
    materials: [
      { name: '通用河流桌环氧 A胶', amount: 6.2, unit: 'kg', unitCost: 78 },
      { name: '固化剂 B', amount: 3.1, unit: 'kg', unitCost: 78 },
      { name: '蓝色浆', amount: 0.28, unit: 'kg', unitCost: 120 },
      { name: '消泡剂', amount: 0.05, unit: 'kg', unitCost: 90 },
      { name: '硅胶封边条', amount: 5.4, unit: 'm', unitCost: 6 },
    ],
    laborMinutes: 260,
    polishingMinutes: 180,
    createdAt: Date.now(),
    finishedAt: null,
    notes: '客户要求先确认蓝色渐变效果再开工',
  };
}
