import { assert, test, report } from './harness';
import { hashStringToSeed, Rng } from '../src/sim/rng';
import { cureRate, interpCurve, riseSpeedMmMin, shapeFunction, samplePhi } from '../src/sim/physics';
import { fixtureRecipe } from './fixtures';

test('PCG32 同种子序列完全一致（可复现基础）', () => {
  const a = new Rng(12345);
  const b = new Rng(12345);
  const sa = Array.from({ length: 1000 }, () => a.next());
  const sb = Array.from({ length: 1000 }, () => b.next());
  assert.deepEqual(sa, sb);
});

test('不同种子序列不同，且 uniform 落在 [0,1)', () => {
  const a = new Rng(1);
  const b = new Rng(2);
  assert.notDeepEqual(Array.from({ length: 20 }, () => a.next()), Array.from({ length: 20 }, () => b.next()));
  const r = new Rng(7);
  for (let i = 0; i < 10000; i++) {
    const u = r.uniform();
    assert.ok(u >= 0 && u < 1);
  }
});

test('gaussian 均值接近 0，标准差接近 1', () => {
  const r = new Rng(99);
  const n = 20000;
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const g = r.gaussian();
    sum += g;
    sq += g * g;
  }
  const mean = sum / n;
  const std = Math.sqrt(sq / n - mean * mean);
  assert.ok(Math.abs(mean) < 0.05, `mean=${mean}`);
  assert.ok(Math.abs(std - 1) < 0.08, `std=${std}`);
});

test('hashStringToSeed 稳定且为 uint32', () => {
  assert.equal(hashStringToSeed('plan_demo'), hashStringToSeed('plan_demo'));
  assert.ok(hashStringToSeed('abc') >= 0 && hashStringToSeed('abc') <= 0xffffffff);
});

test('放热曲线插值与形函数归一化（∫φ≈1）', () => {
  const r = fixtureRecipe();
  assert.equal(interpCurve(r.exothermCurve, 0), 12);
  assert.ok(interpCurve(r.exothermCurve, 0.5) > 20);
  const phi = shapeFunction(r.exothermCurve);
  let integral = 0;
  for (let i = 1; i < phi.length; i++) integral += 0.5 * (phi[i - 1] + phi[i]) / (phi.length - 1);
  assert.ok(Math.abs(integral - 1) < 1e-6, `integral=${integral}`);
  assert.equal(samplePhi(phi, 0), phi[0]);
});

test('固化速率：升温加速、固化度升高后趋零', () => {
  const r = fixtureRecipe();
  const phi = shapeFunction(r.exothermCurve);
  const at25 = cureRate(0.3, 25, r, phi);
  const at45 = cureRate(0.3, 45, r, phi);
  assert.ok(at45 > at25, `25℃=${at25}, 45℃=${at45}`);
  assert.equal(cureRate(0.999, 40, r, phi), 0);
});

test('Stokes 上浮速度：小气泡慢、粘度大气泡慢', () => {
  const v = riseSpeedMmMin(0.15, 650);
  assert.ok(v > 0);
  const big = riseSpeedMmMin(0.3, 650);
  const visc = riseSpeedMmMin(0.15, 2000);
  assert.ok(big > v * 3.5, '半径加倍速度约 4 倍');
  assert.ok(visc < v, '高粘度更慢');
});

report();
