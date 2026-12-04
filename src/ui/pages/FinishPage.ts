/** 成品预览页：打磨/抛光前后的透光与蓝色渐变，附厚度-峰值关系扫描 */
import { buildDomain } from '../../sim/domain';
import { runCpuSimulation, type CpuSimOutput } from '../../sim/physics';
import { buildPourTimesS } from '../../sim/gpuEngine';
import { clear, fmt, h, toast } from '../dom';
import { drawFinishPreview } from '../render';
import { store } from '../store';
import type { PourPlan } from '../../sim/types';

interface CachedRun {
  out: CpuSimOutput;
  planId: string;
}

export class FinishPage {
  el = h('div');
  private selectedPlanId: string | null;
  private cache: CachedRun | null = null;
  private polished = true;
  private busy = false;

  constructor() {
    this.selectedPlanId = store.data.plans[0]?.id ?? null;
  }

  private get plan(): PourPlan | undefined {
    return store.data.plans.find((p) => p.id === this.selectedPlanId);
  }

  render(): void {
    clear(this.el);
    this.el.append(h('div', { class: 'page-head' },
      h('div', {}, h('h1', {}, '成品预览'), h('p', {}, '打磨抛光后的透光感、蓝色渐变与气泡雾白/热黄变效果（CPU 终场渲染，结果可复现）')),
    ));
    const plan = this.plan;
    if (!plan) {
      this.el.append(h('div', { class: 'empty' }, '请先创建浇筑方案'));
      return;
    }
    const card = h('div', { class: 'card' });
    const sel = h('select') as HTMLSelectElement;
    for (const p of store.data.plans) sel.append(h('option', { value: p.id, selected: p.id === plan.id }, p.name));
    sel.addEventListener('change', () => { this.selectedPlanId = sel.value; this.cache = null; this.render(); });
    card.append(h('div', { class: 'field' }, h('span', { class: 'field-label' }, '选择方案'), sel));

    card.append(h('div', { class: 'btn-row', style: 'margin:14px 0' },
      h('button', { class: 'primary', disabled: this.busy, onClick: () => void this.run() }, this.busy ? '渲染中…' : '渲染成品（确定性 CPU 终场）'),
      h('button', { class: this.polished ? 'primary' : '', onClick: () => { this.polished = true; this.render(); } }, '抛光后'),
      h('button', { class: !this.polished ? 'primary' : '', onClick: () => { this.polished = false; this.render(); } }, '打磨中（未抛光）'),
    ));

    if (this.cache && this.cache.planId === plan.id) {
      this.drawCanvases(card, plan);
    } else {
      card.append(h('div', { class: 'empty' }, '点击渲染：同一配方+种子下，每次渲染结果一致'));
    }
    this.el.append(card);
    this.el.append(this.thicknessScan(plan));
  }

  private drawCanvases(card: HTMLElement, plan: PourPlan): void {
    const board = store.board(plan.boardId)!;
    const mold = store.mold(plan.moldId)!;
    const recipe = store.recipe(plan.recipeId)!;
    const domain = buildDomain(board, mold);
    const { out } = this.cache!;
    const canvas = h('canvas') as HTMLCanvasElement;
    drawFinishPreview(
      canvas, domain,
      out.state.pigment, out.state.alpha, out.state.bubble, out.state.yellowDose,
      recipe.pigmentColor, recipe.gradientTargetColor, this.polished,
    );
    card.append(h('h2', {}, this.polished ? '抛光成品（高光通透）' : '打磨阶段（哑光雾面）'));
    card.append(h('div', { class: 'canvas-wrap' }, canvas));

    // 截面：厚度方向的气泡残余
    const section = h('canvas') as HTMLCanvasElement;
    this.drawSection(section, out, domain, recipe.pigmentColor, recipe.gradientTargetColor);
    card.append(h('h2', { style: 'margin-top:16px' }, '河流截面（层间结合与气泡）'), section);
  }

  private drawSection(canvas: HTMLCanvasElement, out: CpuSimOutput, domain: ReturnType<typeof buildDomain>, c1: number, c2: number): void {
    canvas.width = 560;
    canvas.height = 200;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#0f1317';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const row = Math.floor(domain.h / 2);
    const totalH = out.state.thickness[row * domain.w + Math.floor(domain.w / 2)] || 30;
    const left = 40;
    const right = canvas.width - 40;
    const top = 30;
    const bottom = canvas.height - 40;
    const scale = (bottom - top) / Math.max(10, totalH);
    const r1 = [(c1 >> 16) & 255, (c1 >> 8) & 255, c1 & 255];
    const r2 = [(c2 >> 16) & 255, (c2 >> 8) & 255, c2 & 255];
    for (let x = 0; x < domain.w; x++) {
      const i = row * domain.w + x;
      if (!domain.mask[i]) continue;
      const th = out.state.thickness[i];
      const t = domain.across[i];
      const col = [r1[0] + (r2[0] - r1[0]) * t, r1[1] + (r2[1] - r1[1]) * t, r1[2] + (r2[2] - r1[2]) * t];
      const haze = Math.min(0.7, out.state.bubble[i] * 20);
      ctx.fillStyle = `rgb(${Math.min(255, col[0] + haze * 200)},${Math.min(255, col[1] + haze * 200)},${Math.min(255, col[2] + haze * 200)})`;
      const px = left + (x / domain.w) * (right - left);
      ctx.fillRect(px, bottom - th * scale, (right - left) / domain.w + 1, th * scale);
    }
    ctx.strokeStyle = '#94a3b2';
    ctx.strokeRect(left, top, right - left, bottom - top);
    ctx.fillStyle = '#94a3b2';
    ctx.fillText(`总厚度 ${fmt(totalH, 1)}mm`, left, 18);
    ctx.fillText('两岸木板', 6, bottom - 10);
  }

  /** 厚度→峰值扫描：验证峰值随单层厚度合理上升 */
  private thicknessScan(plan: PourPlan): HTMLElement {
    const card = h('div', { class: 'card' }, h('h2', {}, '单层厚度 → 放热峰值扫描（同配方可复现验证）'));
    const canvas = h('canvas') as HTMLCanvasElement;
    canvas.width = 600;
    canvas.height = 260;
    card.append(h('div', { class: 'small muted', style: 'margin-bottom:8px' }, '物理规律：厚度越大，比表面积越小、散热越差，绝热温升 H/cp 不变但热量蓄积使峰值单调升高。'));
    card.append(h('div', { class: 'canvas-wrap' }, canvas));
    card.append(h('button', {
      style: 'margin-top:10px',
      onClick: () => void this.runScan(plan, canvas),
    }, '运行厚度扫描（8/12/16/20/25/30/40mm）'));
    return card;
  }

  private async runScan(plan: PourPlan, canvas: HTMLCanvasElement): Promise<void> {
    const board = store.board(plan.boardId)!;
    const mold = store.mold(plan.moldId)!;
    const recipe = store.recipe(plan.recipeId)!;
    const thicknesses = [8, 12, 16, 20, 25, 30, 40];
    const pts: Array<{ h: number; peak: number }> = [];
    for (const th of thicknesses) {
      const built = buildDomain(board, mold);
      const out = runCpuSimulation({
        domain: built, recipe, mold,
        layerThicknessMm: [th], pourTimesS: [0],
        seed: plan.seed, overtempLimitC: 60, maxSimMinutes: 1440,
      });
      pts.push({ h: th, peak: out.peakTempC });
      await new Promise((r) => setTimeout(r, 0));
    }
    const ctx = canvas.getContext('2d')!;
    const W2 = 600;
    const H2 = 260;
    ctx.fillStyle = '#0f1317';
    ctx.fillRect(0, 0, W2, H2);
    const maxP = Math.max(...pts.map((p) => p.peak), 65);
    const minP = Math.min(...pts.map((p) => p.peak)) - 3;
    const px = (h: number) => 50 + ((h - 6) / 38) * (W2 - 90);
    const py = (v: number) => H2 - 40 - ((v - minP) / (maxP - minP)) * (H2 - 70);
    ctx.strokeStyle = '#333d49';
    for (let g = 0; g <= 4; g++) {
      const v = minP + ((maxP - minP) * g) / 4;
      const y = py(v);
      ctx.beginPath(); ctx.moveTo(50, y); ctx.lineTo(W2 - 24, y); ctx.stroke();
      ctx.fillStyle = '#6b7787';
      ctx.fillText(`${v.toFixed(0)}℃`, 8, y + 4);
    }
    ctx.strokeStyle = '#ff5d5d';
    ctx.setLineDash([6, 4]);
    ctx.beginPath(); ctx.moveTo(50, py(60)); ctx.lineTo(W2 - 24, py(60)); ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = '#37e0a4';
    ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach((p, i) => i === 0 ? ctx.moveTo(px(p.h), py(p.peak)) : ctx.lineTo(px(p.h), py(p.peak)));
    ctx.stroke();
    ctx.fillStyle = '#37e0a4';
    for (const p of pts) {
      ctx.beginPath();
      ctx.arc(px(p.h), py(p.peak), 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e7ecf2';
      ctx.fillText(`${p.h}mm/${p.peak.toFixed(0)}℃`, px(p.h) - 16, py(p.peak) - 8);
      ctx.fillStyle = '#37e0a4';
    }
    ctx.fillStyle = '#94a3b2';
    ctx.fillText('单层厚度 mm →', W2 - 120, H2 - 12);
    const monotonic = pts.every((p, i) => i === 0 || p.peak >= pts[i - 1].peak - 0.5);
    toast(monotonic ? '扫描完成：峰值随厚度单调上升，物理规律合理' : '扫描完成：峰值未严格单调，请检查参数', monotonic ? 'ok' : 'warn');
  }

  private async run(): Promise<void> {
    const plan = this.plan;
    if (!plan) return;
    const board = store.board(plan.boardId);
    const mold = store.mold(plan.moldId);
    const recipe = store.recipe(plan.recipeId);
    if (!board || !mold || !recipe) return toast('引用数据缺失', 'warn');
    this.busy = true;
    this.render();
    await new Promise((r) => setTimeout(r, 30));
    const domain = buildDomain(board, mold);
    const out = runCpuSimulation({
      domain, recipe, mold,
      layerThicknessMm: plan.layers.map((l) => l.thicknessMm),
      pourTimesS: buildPourTimesS(plan.layers.map((l) => l.intervalMin)),
      seed: plan.seed, overtempLimitC: 60, maxSimMinutes: 1440,
    });
    this.cache = { out, planId: plan.id };
    this.busy = false;
    this.render();
    toast('成品渲染完成', 'ok');
  }
}
