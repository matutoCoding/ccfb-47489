/** 结果指纹：把配方/计划/模具/木板几何/种子规范化后哈希。同指纹 ⇒ 同输入 ⇒ 同结果 */
import { hashStringToSeed } from './rng';
import type { MoldConfig, PourPlan, ResinRecipe, WoodBoard } from './types';

function stableStringify(obj: unknown): string {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(stableStringify).join(',')}]`;
  const keys = Object.keys(obj as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((obj as Record<string, unknown>)[k])}`).join(',')}}`;
}

export function planFingerprint(
  plan: PourPlan,
  recipe: ResinRecipe,
  mold: MoldConfig,
  board: WoodBoard,
  overtempLimitC: number,
): string {
  const payload = {
    seed: plan.seed,
    layers: plan.layers,
    recipe: {
      viscosityCp: recipe.viscosityCp,
      densityKgPerL: recipe.densityKgPerL,
      totalHeatJg: recipe.totalHeatJg,
      exothermCurve: recipe.exothermCurve,
      gelTimeMin: recipe.gelTimeMin,
      arrheniusTempK: recipe.arrheniusTempK,
      specificHeat: recipe.specificHeat,
      thermalConductivity: recipe.thermalConductivity,
      pigmentConcentrationPct: recipe.pigmentConcentrationPct,
      initialBubblePct: recipe.initialBubblePct,
      defoamerEfficiency: recipe.defoamerEfficiency,
    },
    mold: {
      lengthMm: mold.lengthMm,
      widthMm: mold.widthMm,
      depthMm: mold.depthMm,
      sealing: mold.sealing,
      sealWidthMm: mold.sealWidthMm,
      baseMaterial: mold.baseMaterial,
      ambientTempC: mold.ambientTempC,
    },
    board: {
      lengthMm: board.lengthMm,
      widthMm: board.widthMm,
      edge: board.edge.points,
      cracks: board.cracks.map((c) => ({ points: c.points, widthMm: c.widthMm })),
    },
    overtempLimitC,
    engineVersion: 3,
  };
  const h = hashStringToSeed(stableStringify(payload));
  return h.toString(16).padStart(8, '0');
}
