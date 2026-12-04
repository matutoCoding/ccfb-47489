import { assert, test, report } from './harness';
import { buildDomain, pointInPolygon } from '../src/sim/domain';
import { runCpuSimulation, finalMetrics, type SimParams } from '../src/sim/physics';
import { planFingerprint } from '../src/sim/fingerprint';
import { fixtureBoard, fixtureMold, fixtureRecipe } from './fixtures';
import type { MoldConfig, PourPlan } from '../src/sim/types';

function smallMold(over: Partial<MoldConfig> = {}): MoldConfig {
  return { ...fixtureMold(), lengthMm: 400, widthMm: 240, ...over };
}

const TEST_CELL_MM = 32; // 粗网格：13×8=104 格，测试提速约 16 倍

function makeParams(layerMm: number[], seed = 42, over: Partial<SimParams> = {}): SimParams {
  const board = fixtureBoard();
  const mold = smallMold();
  const recipe = fixtureRecipe();
  const domain = buildDomain(board, mold, TEST_CELL_MM);
  const interval = layerMm.map((_, i) => (i === 0 ? 0 : 40));
  const pourTimesS: number[] = [];
  let acc = 0;
  interval.forEach((m) => {
    pourTimesS.push(acc);
    acc += m * 60;
  });
  return {
    domain,
    recipe,
    mold,
    layerThicknessMm: layerMm,
    pourTimesS,
    seed,
    overtempLimitC: 60,
    maxSimMinutes: 1440,
    ...over,
  };
}

test('几何域：河流区为树脂、木板区被排除，且存在封边格', () => {
  const board = fixtureBoard();
  const mold = smallMold();
  const d = buildDomain(board, mold, TEST_CELL_MM);
  assert.ok(pointInPolygon({ x: 0.1, y: 0.5 }, board.edge.points));
  assert.ok(!pointInPolygon({ x: 0.5, y: 0.5 }, board.edge.points));
  let resin = 0;
  let wood = 0;
  let edge = 0;
  for (let i = 0; i < d.mask.length; i++) {
    if (d.mask[i]) resin++;
    else wood++;
    if (d.edge[i]) edge++;
  }
  assert.ok(resin > 30 && wood > 15, `resin=${resin}, wood=${wood}`);
  assert.ok(edge > 0);
  // 河流中部 across 渐变坐标在 0~1 之间
  const mid = Math.floor(d.h / 2) * d.w + Math.floor(d.w / 2);
  assert.ok(d.across[mid] >= 0 && d.across[mid] <= 1);
});

test('同配方+同种子两次运行结果逐 bit 一致（核心可复现性）', () => {
  const p1 = makeParams([15, 15, 15], 42);
  const p2 = makeParams([15, 15, 15], 42);
  const a = runCpuSimulation(p1);
  const b = runCpuSimulation(p2);
  assert.equal(a.peakTempC, b.peakTempC);
  assert.equal(a.peakTimeMin, b.peakTimeMin);
  assert.equal(a.thermalHistory.length, b.thermalHistory.length);
  for (let i = 0; i < a.thermalHistory.length; i++) {
    assert.equal(a.thermalHistory[i].tempC, b.thermalHistory[i].tempC);
    assert.equal(a.thermalHistory[i].alpha, b.thermalHistory[i].alpha);
  }
  for (let i = 0; i < a.state.temp.length; i++) {
    assert.equal(a.state.temp[i], b.state.temp[i], `temp[${i}]`);
    assert.equal(a.state.alpha[i], b.state.alpha[i], `alpha[${i}]`);
    assert.equal(a.state.bubble[i], b.state.bubble[i], `bubble[${i}]`);
  }
});

test('换种子改变气泡随机场，但温度物理场保持一致（随机性只作用于气泡卷入）', () => {
  const a = runCpuSimulation(makeParams([15], 1));
  const b = runCpuSimulation(makeParams([15], 2));
  // 峰值由确定性热-固化物理决定，与种子无关
  assert.equal(a.peakTempC, b.peakTempC);
  // 早期快照里气泡尚未排尽，随机场差异可见
  const earlyA = a.snapshots[1]?.bubble;
  const earlyB = b.snapshots[1]?.bubble;
  assert.ok(earlyA && earlyB, '应存在早期快照');
  let bubbleDiff = 0;
  for (let i = 0; i < earlyA.length; i++) {
    if (Math.abs(earlyA[i] - earlyB[i]) > 1e-9) bubbleDiff++;
  }
  assert.ok(bubbleDiff > 0, '不同种子应产生不同的早期气泡场');
  const b2 = runCpuSimulation(makeParams([15], 2));
  assert.equal(b.peakTempC, b2.peakTempC);
});

test('放热峰值随单层厚度单调上升，且都在物理合理区间', () => {
  const thicknesses = [5, 10, 20, 30, 40];
  const peaks = thicknesses.map((th) => runCpuSimulation(makeParams([th])).peakTempC);
  for (let i = 1; i < peaks.length; i++) {
    assert.ok(peaks[i] >= peaks[i - 1] - 1e-9, `厚度 ${thicknesses[i - 1]}→${thicknesses[i]}mm 峰值反降: ${peaks}`);
  }
  // 厚层比薄层显著更热（散热比表面积效应）
  assert.ok(peaks[peaks.length - 1] - peaks[0] > 4, `峰差过小: ${peaks}`);
  for (const p of peaks) {
    assert.ok(p > 24 && p < 180, `越界峰值 ${p}`);
  }
});

test('环境温度越高，峰值越高、到峰越早', () => {
  const cool = runCpuSimulation(makeParams([20], 42, { mold: smallMold({ ambientTempC: 18 }) }));
  const hot = runCpuSimulation(makeParams([20], 42, { mold: smallMold({ ambientTempC: 32 }) }));
  assert.ok(hot.peakTempC > cool.peakTempC, `${hot.peakTempC} vs ${cool.peakTempC}`);
  assert.ok(hot.peakTimeMin <= cool.peakTimeMin);
});

test('气泡随时间排出，消泡剂越强残余越少；凝胶后仍有残余', () => {
  const base = runCpuSimulation(makeParams([15]));
  const m0 = finalMetrics(base, makeParams([15]).domain, 4);
  assert.ok(m0.residualBubblePct < 100 && m0.residualBubblePct >= 0);
  const strong = fixtureRecipe({ defoamerEfficiency: 0.95, initialBubblePct: 8 });
  const weak = fixtureRecipe({ defoamerEfficiency: 0.05, initialBubblePct: 8 });
  const pStrong = makeParams([15], 42, { recipe: strong });
  const pWeak = makeParams([15], 42, { recipe: weak });
  const rStrong = finalMetrics(runCpuSimulation(pStrong), pStrong.domain, 8);
  const rWeak = finalMetrics(runCpuSimulation(pWeak), pWeak.domain, 8);
  assert.ok(rStrong.residualBubblePct < rWeak.residualBubblePct, `${rStrong.residualBubblePct} vs ${rWeak.residualBubblePct}`);
});

test('薄层 1440 分钟内达到工程固化度(α≥0.88)', () => {
  const thin = runCpuSimulation(makeParams([8]));
  const m = finalMetrics(thin, makeParams([8]).domain, 4);
  assert.ok(m.finalAlpha >= 0.88, `finalAlpha=${m.finalAlpha}`);
});

test('指纹稳定且对参数变化敏感', () => {
  const board = fixtureBoard();
  const mold = smallMold();
  const recipe = fixtureRecipe();
  const plan: PourPlan = {
    id: 'p', name: 'p', boardId: board.id, moldId: mold.id, recipeId: recipe.id,
    layers: [{ thicknessMm: 15, intervalMin: 0 }], seed: 42, createdAt: 0, notes: '',
  };
  const fp1 = planFingerprint(plan, recipe, mold, board, 60);
  const fp2 = planFingerprint(plan, recipe, mold, board, 60);
  assert.equal(fp1, fp2);
  const changed = { ...recipe, totalHeatJg: 500 };
  assert.notEqual(fp1, planFingerprint(plan, changed, mold, board, 60));
  const reLayered = { ...plan, layers: [{ thicknessMm: 25, intervalMin: 0 }] };
  assert.notEqual(fp1, planFingerprint(reLayered, recipe, mold, board, 60));
  const reSeed = { ...plan, seed: 43 };
  assert.notEqual(fp1, planFingerprint(reSeed, recipe, mold, board, 60));
});

report();