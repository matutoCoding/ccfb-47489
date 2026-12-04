/** 测试夹具：不依赖 DOM 的木板/模具/配方 */
import type { MoldConfig, ResinRecipe, WoodBoard } from '../src/sim/types';

export function fixtureBoard(): WoodBoard {
  // 两块板夹住中间河流：左板占 x∈[0,0.35]，右板占 x∈[0.65,1]
  return {
    id: 'board_test',
    name: '测试板',
    species: '胡桃木',
    photoDataUrl: null,
    lengthMm: 1600,
    widthMm: 800,
    thicknessMm: 45,
    edge: {
      // 闭合多边形：左半板（点在归一化坐标）
      points: [
        { x: 0, y: 0.05 },
        { x: 0.35, y: 0.08 },
        { x: 0.35, y: 0.92 },
        { x: 0, y: 0.95 },
      ],
    },
    cracks: [],
    createdAt: 0,
    notes: '',
  };
}

export function fixtureMold(ambient = 25): MoldConfig {
  return {
    id: 'mold_test',
    name: '测试模具',
    lengthMm: 1600,
    widthMm: 800,
    depthMm: 50,
    sealing: '硅胶条',
    sealWidthMm: 8,
    baseMaterial: '木板',
    ambientTempC: ambient,
  };
}

export function fixtureRecipe(over: Partial<ResinRecipe> = {}): ResinRecipe {
  return {
    id: 'recipe_test',
    name: '测试环氧',
    mixRatio: '2:1',
    viscosityCp: 650,
    densityKgPerL: 1.1,
    totalHeatJg: 380,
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
    gelTimeMin: 180,
    arrheniusTempK: 3400,
    specificHeat: 1600,
    thermalConductivity: 0.2,
    pigmentName: '蓝',
    pigmentConcentrationPct: 3,
    pigmentColor: 0x1e6fd6,
    gradientTargetColor: 0x9fd2f5,
    initialBubblePct: 4,
    defoamerEfficiency: 0.6,
    createdAt: 0,
    notes: '',
    ...over,
  };
}
