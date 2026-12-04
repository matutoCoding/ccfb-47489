/** 无头浏览器冒烟测试：用系统 Chrome 驱动真实页面（不随 npm test 运行） */
import { chromium } from 'playwright-core';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const URL = 'http://localhost:5180/';

const errors: string[] = [];
const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--enable-unsafe-webgpu', '--no-sandbox'],
});
const page = await browser.newPage();
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));

await page.goto(URL, { waitUntil: 'networkidle' });
await page.waitForTimeout(800);

// 1. 侧边导航 6 项
const navItems = await page.locator('.nav-item').count();
console.log('导航项数量:', navItems);
if (navItems !== 6) throw new Error('导航项应为 6，实际 ' + navItems);

// 2. WebGPU 状态
const gpuStatus = await page.locator('.side-foot').innerText();
console.log('引擎状态:', gpuStatus.replace(/\n/g, ' | '));

// 3. 木板页应有 8 块测试板（只数“大板清单”卡片里的行，排除编辑器内裂缝行）
await page.locator('.nav-item', { hasText: '木板' }).click();
await page.waitForTimeout(300);
const boardRows = await page.locator('.card', { hasText: '大板清单' }).locator('.list-row').count();
console.log('木板数量:', boardRows);
if (boardRows !== 8) throw new Error('应有 8 块测试木板，实际 ' + boardRows);

// 4. 浇筑仿真页：先跑默认（WebGPU），再强制 CPU 引擎，验证两条路径
await page.locator('.nav-item', { hasText: '浇筑仿真' }).click();
await page.waitForTimeout(300);
await page.getByRole('button', { name: /运行仿真/ }).click();
await page.waitForSelector('.stat', { timeout: 60000 });
await page.waitForTimeout(400);
let stats = await page.locator('.stat .v').allInnerTexts();
console.log('WebGPU 统计:', stats.slice(0, 5).join(' | '));
const gpuTag = await page.locator('.stat', { hasText: '计算引擎' }).innerText();
console.log('GPU 引擎标签:', gpuTag.replace(/\n/g, ' '));

await page.getByRole('button', { name: /用 CPU 引擎跑/ }).click();
await page.waitForTimeout(800);
await page.waitForSelector('.stat', { timeout: 60000 });

// 4b. GPU/CPU 同输入一致性（峰值差 <5%，固化时间差 <10%）
const parity = await page.evaluate(async () => {
  const mods = await Promise.all([import('/src/ui/store.ts'), import('/src/sim/gpuEngine.ts')]);
  const store = mods[0].store;
  const { runSimulation } = mods[1];
  const plan = store.data.plans[0];
  const board = store.board(plan.boardId);
  const mold = store.mold(plan.moldId);
  const recipe = store.recipe(plan.recipeId);
  const th = plan.layers.map((l) => l.thicknessMm);
  const iv = plan.layers.map((l) => l.intervalMin);
  const g = await runSimulation(board, mold, recipe, th, iv, plan.seed, { forceCpu: false });
  const c = await runSimulation(board, mold, recipe, th, iv, plan.seed, { forceCpu: true });
  const peakPct = (Math.abs(g.out.peakTempC - c.out.peakTempC) / c.out.peakTempC) * 100;
  const curePct = (Math.abs(g.out.cureTimeMin - c.out.cureTimeMin) / Math.max(1, c.out.cureTimeMin)) * 100;
  return {
    gpuPeak: +g.out.peakTempC.toFixed(2),
    cpuPeak: +c.out.peakTempC.toFixed(2),
    peakPct: +peakPct.toFixed(2),
    curePct: +curePct.toFixed(2),
    gpuBackend: g.backend,
  };
});
console.log('GPU/CPU 一致性:', JSON.stringify(parity));
if (parity.gpuBackend !== 'webgpu') throw new Error('WebGPU 后端未启用');
if (parity.peakPct > 5) throw new Error(`峰值偏差 ${parity.peakPct}% 超过 5% 容差`);
if (parity.curePct > 10) throw new Error(`固化时间偏差 ${parity.curePct}% 超过 10% 容差`);
stats = await page.locator('.stat .v').allInnerTexts();
console.log('CPU 统计:', stats.slice(0, 5).join(' | '));
const cpuTag = await page.locator('.stat', { hasText: '计算引擎' }).innerText();
if (!cpuTag.includes('CPU')) throw new Error('CPU 引擎结果未生效');
const peak = await page.locator('.stat').first().innerText();
if (!peak.includes('℃')) throw new Error('未产出峰值温度');

// 5. 切到气泡视图确认画布存在
await page.getByRole('button', { name: /气泡分布/ }).click();
await page.waitForTimeout(200);
const canvasCount = await page.locator('canvas').count();
console.log('画布数量:', canvasCount);
if (canvasCount < 1) throw new Error('仿真画布未渲染');

// 6. 工单页
await page.locator('.nav-item', { hasText: '工单' }).click();
await page.waitForTimeout(300);
const orderText = await page.locator('.card').first().innerText();
console.log('工单页含工单号:', orderText.includes('WO-'));

if (errors.length) {
  console.log('\n控制台错误:');
  errors.forEach((e) => console.log(' -', e));
  throw new Error('存在控制台错误');
}
console.log('\n✔ 浏览器冒烟测试全部通过');
await browser.close();
