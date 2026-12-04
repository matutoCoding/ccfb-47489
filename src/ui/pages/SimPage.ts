/** 浇筑仿真页：分层计划、GPU/CPU 运行、快照回放、超温标红、温-时曲线、复现校验 */
import { buildSimulation } from '../../sim/gpuEngine';
import { runSimulation, toSimResult } from '../../sim/gpuEngine';
import { GpuEngine } from '../../sim/gpuEngine';
import { type CpuSimOutput, type GridDomain } from '../../sim/physics';
import { planFingerprint } from '../../sim/fingerprint';
import { hashStringToSeed } from '../../sim/rng';
import { clear, fmt, fmtMin, h, labeledField, numInput, toast } from '../dom';
import { drawField } from '../render';
import { store } from '../store';
import type { PourPlan, SimResult } from '../../sim/types';

type ViewMode = 'temp' | 'bubble' | 'pigment' | 'alpha';

interface RunCache {
  out: CpuSimOutput;
  domain: GridDomain;
  backend: 'webgpu' | 'cpu';
  fingerprint: string;
}

export class SimPage {
  el = h('div');
  private selectedPlanId: string | null;
  private cache: RunCache | null = null;
  private snapIdx = 0;
  private viewMode: ViewMode = 'temp';
  private running = false;
  private overtempLimit = 60;
  private maxMinutes = 1440;

  constructor() {
    this.selectedPlanId = store.data.plans[0]?.id ?? null;
  }

  private get plan(): PourPlan | undefined {
    return store.data.plans.find((p) => p.id === this.selectedPlanId);
  }

  render(): void {
    clear(this.el);
    this.el.append(h('div', { class: 'page-head' },
      h('div', {}, h('h1', {}, '浇筑仿真'), h('p', {}, 'WebGPU 计算着色器驱动；同配方+同种子结果完全可复现，超温区域标红')),
    ));
    if (!store.data.boards.length || !store.data.recipes.length || !store.data.molds.length) {
      this.el.append(h('div', { class: 'empty' }, '请先在其他页面准备木板、模具与配方'));
      return;
    }
    const body = h('div', { class: 'grid-2' });
    body.append(this.controls(), this.viewer());
    this.el.append(body);
  }

  private controls(): HTMLElement {
    const card = h('div', { class: 'card' }, h('h2', {}, '仿真方案'));
    const plan = this.plan;
    if (!plan) {
      card.append(h('div', { class: 'empty' }, '暂无浇筑方案，请先在下方创建'));
      this.appendPlanCreator(card);
      return card;
    }
    const board = store.board(plan.boardId);
    const mold = store.mold(plan.moldId);
    const recipe = store.recipe(plan.recipeId);

    const planSel = h('select') as HTMLSelectElement;
    for (const p of store.data.plans) planSel.append(h('option', { value: p.id, selected: p.id === plan.id }, p.name));
    planSel.addEventListener('change', () => {
      this.selectedPlanId = planSel.value;
      this.cache = null;
      this.render();
    });
    card.append(h('div', { class: 'field' }, h('span', { class: 'field-label' }, '选择方案'), planSel));

    card.append(h('div', { class: 'small muted', style: 'margin:10px 0;line-height:1.8' },
      `木板：${board?.name ?? '—'}`, h('br'),
      `模具：${mold?.name ?? '—'}`, h('br'),
      `配方：${recipe?.name ?? '—'}`, h('br'),
      `复现种子：`, h('span', { class: 'mono' }, String(plan.seed)),
    ));

    // 分层编辑
    const layerBox = h('div', {}, h('h2', {}, `分层浇筑（${plan.layers.length} 层）`));
    plan.layers.forEach((layer, i) => {
      layerBox.append(h('div', { class: 'list-row' },
        h('div', { class: 'grow small' }, `第 ${i + 1} 层`),
        labeledField('厚度 mm', numInput(layer.thicknessMm, (v) => this.patchLayer(i, { thicknessMm: v }), 1, 2)),
        labeledField(i === 0 ? '首浇延迟 min' : '层间间隔 min', numInput(layer.intervalMin, (v) => this.patchLayer(i, { intervalMin: v }), 1, 0)),
        h('button', { class: 'danger ghost', onClick: () => this.removeLayer(i) }, '删'),
      ));
    });
    layerBox.append(h('div', { class: 'btn-row' },
      h('button', { onClick: () => this.addLayer() }, '+ 加一层'),
      h('span', { class: 'small muted' }, `总厚度 ${fmt(plan.layers.reduce((s, l) => s + l.thicknessMm, 0), 1)}mm`),
    ));
    card.append(layerBox);

    card.append(h('div', { class: 'grid-2', style: 'margin-top:14px' },
      labeledField('超温报警阈值 ℃', numInput(this.overtempLimit, (v) => { this.overtempLimit = v; this.render(); }, 1, 30, 120)),
      labeledField('仿真时长 min', numInput(this.maxMinutes, (v) => { this.maxMinutes = v; this.render(); }, 10, 60, 2880)),
    ));

    const seedInput = h('input', { type: 'text', value: String(plan.seed) }) as HTMLInputElement;
    card.append(h('div', { class: 'btn-row', style: 'margin-top:14px' },
      h('button', { class: 'primary', disabled: this.running, onClick: () => void this.run(false) }, this.running ? '仿真中…' : '▶ 运行仿真（WebGPU 优先）'),
      h('button', { disabled: this.running, onClick: () => void this.run(true) }, '用 CPU 引擎跑'),
      h('button', { class: 'ghost', onClick: () => { seedInput.value = String((Math.random() * 1e9) | 0); } }, '随机种子'),
    ));
    card.append(h('div', { class: 'field', style: 'margin-top:10px' }, h('span', { class: 'field-label' }, '种子（相同输入+相同种子=逐帧一致）'), seedInput));
    const applySeed = h('button', { onClick: () => { store.upsertPlan({ ...plan, seed: parseInt(seedInput.value, 10) >>> 0 || 1 }); this.cache = null; toast('种子已更新', 'ok'); } }, '应用种子');
    card.append(applySeed);

    this.appendPlanCreator(card);
    const existing = store.resultOf(plan.id);
    if (existing) card.append(this.reproBox(plan, existing));
    return card;
  }

  private appendPlanCreator(card: HTMLElement): void {
    const p = this.plan;
    card.append(h('div', { class: 'card', style: 'background:var(--panel-2);margin-top:16px' },
      h('h2', {}, '新建方案'),
      h('div', { class: 'btn-row' },
        h('button', {
          onClick: () => {
            const id = `plan_${Date.now().toString(36)}`;
            const np: PourPlan = {
              id, name: `方案 ${store.data.plans.length + 1}`,
              boardId: store.data.boards[0].id, moldId: store.data.molds[0].id, recipeId: store.data.recipes[0].id,
              layers: [{ thicknessMm: 15, intervalMin: 0 }, { thicknessMm: 15, intervalMin: 40 }],
              seed: hashStringToSeed(id), createdAt: Date.now(), notes: '',
            };
            store.upsertPlan(np);
            this.selectedPlanId = id;
            this.cache = null;
            this.render();
          },
        }, '+ 创建浇筑方案'),
        p ? h('button', { class: 'danger', onClick: () => { store.deletePlan(p.id); this.selectedPlanId = store.data.plans[0]?.id ?? null; this.cache = null; this.render(); } }, '删除当前方案') : null,
      ),
    ));
  }

  private reproBox(plan: PourPlan, existing: SimResult): HTMLElement {
    const recipe = store.recipe(plan.recipeId)!;
    const mold = store.mold(plan.moldId)!;
    const board = store.board(plan.boardId)!;
    const fp = planFingerprint(plan, recipe, mold, board, this.overtempLimit);
    const match = fp === existing.fingerprint;
    return h('div', { class: `card`, style: 'background:var(--panel-2);margin-top:14px' },
      h('h2', {}, '复现校验'),
      h('div', { class: 'small', style: 'line-height:1.9' },
        `当前输入指纹：`, h('span', { class: 'mono' }, fp), h('br'),
        `已存结果指纹：`, h('span', { class: 'mono' }, existing.fingerprint), h('br'),
        match ? '✔ 输入未变化，运行将得到完全一致的结果' : '⚠ 输入已变化，旧结果对应的是上一版参数，请重新运行',
      ),
      h('span', { class: `tag ${match ? 'ok' : 'warn'}` }, match ? '可复现' : '参数已漂移'),
    );
  }

  private viewer(): HTMLElement {
    const card = h('div', { class: 'card' }, h('h2', {}, '仿真视图'));
    if (!this.cache) {
      const old = this.plan ? store.resultOf(this.plan.id) : undefined;
      if (old) {
        card.append(h('div', { class: 'small muted' }, '已有历史结果（摘要），重新运行可看动态回放'));
        card.append(this.summaryTable(old));
      } else {
        card.append(h('div', { class: 'empty' }, '配置好方案后点击“运行仿真”。网格物理尺寸 8mm/格，时间步 8s。'));
      }
      return card;
    }
    const { out, domain, backend } = this.cache;
    const recipe = store.recipe(this.plan!.recipeId)!;
    const mold = store.mold(this.plan!.moldId)!;

    // 视图切换
    const tabs = h('div', { class: 'tabs' });
    const modes: Array<[ViewMode, string]> = [['temp', '温度场（超温标红）'], ['bubble', '气泡分布'], ['pigment', '颜料渐变'], ['alpha', '固化度']];
    for (const [m, label] of modes) {
      tabs.append(h('button', { class: this.viewMode === m ? 'active' : '', onClick: () => { this.viewMode = m; this.render(); } }, label));
    }
    card.append(tabs);

    const canvas = h('canvas') as HTMLCanvasElement;
    const snap = out.snapshots[Math.min(this.snapIdx, out.snapshots.length - 1)];
    drawField(canvas, domain, snap, {
      mode: this.viewMode,
      ambientC: mold.ambientTempC,
      overtempLimitC: this.overtempLimit,
      pigmentColor: recipe.pigmentColor,
      gradientColor: recipe.gradientTargetColor,
    });
    card.append(h('div', { class: 'canvas-wrap' }, canvas));
    card.append(h('div', { class: 'legend' },
      h('span', {}, h('i', { style: 'background:#1e50b4' }), '低温'),
      h('span', {}, h('i', { style: 'background:#28bec8' }), '升温'),
      h('span', {}, h('i', { style: 'background:#f0d23c' }), '接近阈值'),
      h('span', {}, h('i', { style: 'background:#ff281e' }), `超温 >${this.overtempLimit}℃`),
      h('span', { class: 'tag' }, `引擎：${backend === 'webgpu' ? 'WebGPU 计算管线' : 'CPU 回退'}`),
    ));

    // 时间轴
    const slider = h('input', { type: 'range', min: '0', max: String(out.snapshots.length - 1), value: String(this.snapIdx) }) as HTMLInputElement;
    slider.style.marginTop = '12px';
    slider.addEventListener('input', () => { this.snapIdx = parseInt(slider.value, 10); this.render(); });
    card.append(h('div', { class: 'field' },
      h('span', { class: 'field-label' }, `仿真时刻：${fmtMin(snap.tMin)}（快照 ${this.snapIdx + 1}/${out.snapshots.length}）`),
      slider,
    ));

    // 统计卡
    const result = store.resultOf(this.plan!.id);
    if (result) card.append(this.summaryTable(result));
    card.append(this.thermalChart(out));
    return card;
  }

  private summaryTable(r: SimResult): HTMLElement {
    const s = r.summary;
    const peakHot = s.peakTempC > this.overtempLimit;
    return h('div', { class: 'grid-4', style: 'margin-top:14px' },
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '峰值温度'), h('div', { class: `v ${peakHot ? 'danger' : 'ok'}` }, `${fmt(s.peakTempC)}℃`), h('div', { class: 'sub' }, `${fmtMin(s.peakTimeMin)} 出现`)),
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '超温面积占比'), h('div', { class: `v ${s.overheatAreaPct > 5 ? 'danger' : s.overheatAreaPct > 0 ? 'warn' : 'ok'}` }, `${fmt(s.overheatAreaPct)}%`)),
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '残余气泡'), h('div', { class: `v ${s.residualBubblePct > 25 ? 'warn' : 'ok'}` }, `${fmt(s.residualBubblePct)}%`), h('div', { class: 'sub' }, '相对初始含量')),
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '固化完成耗时'), h('div', { class: 'v' }, fmtMin(s.cureTimeMin)), h('div', { class: 'sub' }, `平均固化度 ${fmt(s.finalAlpha * 100, 1)}%`)),
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '树脂用量'), h('div', { class: 'v' }, `${fmt(s.resinVolumeL, 2)}L`), h('div', { class: 'sub' }, `网格 ${r.gridW}×${r.gridH}`)),
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '峰值时固化度 α'), h('div', { class: 'v' }, fmt(s.peakAlpha, 2))),
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '计算引擎'), h('div', { class: 'v', style: 'font-size:16px' }, r.backend === 'webgpu' ? 'WebGPU' : 'CPU')),
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '结果指纹'), h('div', { class: 'v mono', style: 'font-size:13px' }, r.fingerprint.slice(0, 10))),
    );
  }

  private thermalChart(out: CpuSimOutput): HTMLElement {
    const canvas = h('canvas') as HTMLCanvasElement;
    canvas.width = 560;
    canvas.height = 220;
    const ctx = canvas.getContext('2d')!;
    const W2 = 560;
    const H2 = 220;
    ctx.fillStyle = '#0f1317';
    ctx.fillRect(0, 0, W2, H2);
    const hist = out.thermalHistory;
    if (hist.length < 2) return h('div');
    const maxT = Math.max(...hist.map((p) => p.tempC), this.overtempLimit + 5);
    const minT = Math.min(...hist.map((p) => p.tempC));
    const maxTime = hist[hist.length - 1].tMin;
    const px = (t: number) => 40 + (t / maxTime) * (W2 - 60);
    const py = (v: number) => H2 - 30 - ((v - minT) / Math.max(1, maxT - minT)) * (H2 - 50);
    ctx.strokeStyle = '#333d49';
    for (let g = 0; g <= 4; g++) {
      const v = minT + ((maxT - minT) * g) / 4;
      const y = py(v);
      ctx.beginPath(); ctx.moveTo(40, y); ctx.lineTo(W2 - 20, y); ctx.stroke();
      ctx.fillStyle = '#6b7787';
      ctx.fillText(`${v.toFixed(0)}℃`, 6, y + 4);
    }
    // 阈值线
    ctx.strokeStyle = '#ff5d5d';
    ctx.setLineDash([6, 4]);
    ctx.beginPath(); ctx.moveTo(40, py(this.overtempLimit)); ctx.lineTo(W2 - 20, py(this.overtempLimit)); ctx.stroke();
    ctx.setLineDash([]);
    // 温度曲线
    ctx.strokeStyle = '#4aa8ff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    hist.forEach((p, i) => i === 0 ? ctx.moveTo(px(p.tMin), py(p.tempC)) : ctx.lineTo(px(p.tMin), py(p.tempC)));
    ctx.stroke();
    // 固化度
    ctx.strokeStyle = '#37e0a4';
    ctx.beginPath();
    hist.forEach((p, i) => i === 0 ? ctx.moveTo(px(p.tMin), py(minT + p.alpha * (maxT - minT))) : ctx.lineTo(px(p.tMin), py(minT + p.alpha * (maxT - minT))));
    ctx.stroke();
    ctx.fillStyle = '#4aa8ff';
    ctx.fillText('— 中心点温度', 46, 16);
    ctx.fillStyle = '#37e0a4';
    ctx.fillText('— 固化度 α', 160, 16);
    ctx.fillStyle = '#ff5d5d';
    ctx.fillText(`- - 超温阈值 ${this.overtempLimit}℃`, 260, 16);
    ctx.fillStyle = '#94a3b2';
    ctx.fillText('时间 min →', W2 - 90, H2 - 10);
    return h('div', { style: 'margin-top:14px' }, h('h2', {}, '中心点温-时曲线 / 固化度'), canvas);
  }

  private patchLayer(i: number, p: Partial<PourPlan['layers'][number]>): void {
    const plan = this.plan;
    if (!plan) return;
    const layers = plan.layers.map((l, idx) => idx === i ? { ...l, ...p } : l);
    store.upsertPlan({ ...plan, layers });
    this.cache = null;
    this.render();
  }

  private addLayer(): void {
    const plan = this.plan;
    if (!plan) return;
    store.upsertPlan({ ...plan, layers: [...plan.layers, { thicknessMm: 10, intervalMin: 40 }] });
    this.cache = null;
    this.render();
  }

  private removeLayer(i: number): void {
    const plan = this.plan;
    if (!plan || plan.layers.length <= 1) return;
    store.upsertPlan({ ...plan, layers: plan.layers.filter((_, idx) => idx !== i) });
    this.cache = null;
    this.render();
  }

  private async run(forceCpu: boolean): Promise<void> {
    const plan = this.plan;
    if (!plan) return;
    const board = store.board(plan.boardId);
    const mold = store.mold(plan.moldId);
    const recipe = store.recipe(plan.recipeId);
    if (!board || !mold || !recipe) {
      toast('方案引用的木板/模具/配方缺失', 'warn');
      return;
    }
    if (!forceCpu) {
      const eng = await GpuEngine.create();
      if (!eng) toast('当前浏览器不支持 WebGPU，自动改用 CPU 引擎', 'warn');
    }
    this.running = true;
    this.render();
    try {
      const thickness = plan.layers.map((l) => l.thicknessMm);
      const intervals = plan.layers.map((l) => l.intervalMin);
      const t0 = performance.now();
      const { out, domain, backend } = await runSimulation(
        board, mold, recipe, thickness, intervals, plan.seed,
        { forceCpu, snapshotEverySteps: 24, onProgress: () => undefined },
      );
      const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
      const fingerprint = planFingerprint(plan, recipe, mold, board, this.overtempLimit);
      const result = toSimResult(plan.id, fingerprint, out, domain, backend, recipe);
      store.setResult(result);
      this.cache = { out, domain, backend, fingerprint };
      this.snapIdx = out.snapshots.length - 1;
      this.running = false;
      this.render();
      toast(`仿真完成（${backend}，${elapsed}s），峰值 ${fmt(result.summary.peakTempC)}℃`, result.summary.peakTempC > this.overtempLimit ? 'warn' : 'ok');
    } catch (err) {
      this.running = false;
      this.render();
      console.error(err);
      toast(`仿真失败：${(err as Error).message}`, 'warn');
    }
  }
}

// 供厚度扫描复用
export function previewBuild(plan: PourPlan) {
  const board = store.board(plan.boardId)!;
  const mold = store.mold(plan.moldId)!;
  const recipe = store.recipe(plan.recipeId)!;
  return buildSimulation(
    board, mold, recipe,
    plan.layers.map((l) => l.thicknessMm),
    plan.layers.map((l) => l.intervalMin),
    plan.seed, 60, 1440,
  );
}
