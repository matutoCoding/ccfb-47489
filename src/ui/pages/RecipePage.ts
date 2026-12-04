/** 树脂配方页：粘度、放热曲线编辑、颜料、固化动力学与气泡参数 */
import { clear, colorInput, fmt, h, labeledField, numInput, textInput } from '../dom';
import { store } from '../store';
import { interpCurve, shapeFunction } from '../../sim/physics';
import type { ExothermPoint, ResinRecipe } from '../../sim/types';

export class RecipePage {
  el = h('div');
  private selectedId: string | null;

  constructor() {
    this.selectedId = store.data.recipes[0]?.id ?? null;
  }

  private get recipe(): ResinRecipe | undefined {
    return store.data.recipes.find((r) => r.id === this.selectedId);
  }

  render(): void {
    clear(this.el);
    this.el.append(h('div', { class: 'page-head' },
      h('div', {}, h('h1', {}, '树脂配方'), h('p', {}, '放热曲线与固化动力学决定峰值温度；粘度与消泡剂决定气泡残余')),
    ));
    const body = h('div', { class: 'grid-2' });
    body.append(this.list(), this.editor());
    this.el.append(body);
  }

  private list(): HTMLElement {
    const card = h('div', { class: 'card' }, h('h2', {}, '配方清单'));
    for (const r of store.data.recipes) {
      card.append(h('div', { class: 'list-row' },
        h('div', { class: 'grow' },
          h('div', {}, r.name),
          h('div', { class: 'small muted' }, `粘度 ${r.viscosityCp}cP · 凝胶 ${r.gelTimeMin}min · 总热 ${r.totalHeatJg}J/g`),
        ),
        h('button', { class: r.id === this.selectedId ? 'primary' : '', onClick: () => { this.selectedId = r.id; this.render(); } }, '打开'),
        h('button', { class: 'danger', onClick: () => { store.deleteRecipe(r.id); this.render(); } }, '删除'),
      ));
    }
    card.append(h('button', { onClick: () => this.add() }, '+ 新增配方'));
    return card;
  }

  private add(): void {
    const id = `recipe_${Date.now().toString(36)}`;
    const now = Date.now();
    store.upsertRecipe({
      id, name: '自定义环氧', mixRatio: '2:1', viscosityCp: 650, densityKgPerL: 1.1,
      totalHeatJg: 380,
      exothermCurve: [
        { alpha: 0, rateWkg: 8 }, { alpha: 0.2, rateWkg: 50 }, { alpha: 0.4, rateWkg: 75 },
        { alpha: 0.6, rateWkg: 45 }, { alpha: 0.8, rateWkg: 20 }, { alpha: 1, rateWkg: 0 },
      ],
      gelTimeMin: 55, arrheniusTempK: 6500, specificHeat: 1600, thermalConductivity: 0.2,
      pigmentName: '蓝色浆', pigmentConcentrationPct: 3, pigmentColor: 0x1e6fd6,
      gradientTargetColor: 0x9fd2f5, initialBubblePct: 4, defoamerEfficiency: 0.6,
      createdAt: now, notes: '',
    });
    this.selectedId = id;
    this.render();
  }

  private editor(): HTMLElement {
    const card = h('div', { class: 'card' });
    const r = this.recipe;
    if (!r) return card.append(h('div', { class: 'empty' }, '请选择配方')), card;

    card.append(h('h2', {}, r.name));
    card.append(h('div', { class: 'grid-3' },
      labeledField('配方名称', textInput(r.name, (v) => this.patch({ name: v }))),
      labeledField('混合比例 A:B', textInput(r.mixRatio, (v) => this.patch({ mixRatio: v }))),
      labeledField('混合粘度 mPa·s(cP)', numInput(r.viscosityCp, (v) => this.patch({ viscosityCp: v }), 10, 10)),
      labeledField('密度 kg/L', numInput(r.densityKgPerL, (v) => this.patch({ densityKgPerL: v }), 0.01, 0.5, 2)),
      labeledField('比热容 J/(kg·K)', numInput(r.specificHeat, (v) => this.patch({ specificHeat: v }), 10, 500)),
      labeledField('导热系数 W/(m·K)', numInput(r.thermalConductivity, (v) => this.patch({ thermalConductivity: v }), 0.01, 0.05, 1)),
      labeledField('总反应热 J/g', numInput(r.totalHeatJg, (v) => this.patch({ totalHeatJg: v }), 5, 50, 800)),
      labeledField('凝胶时间 min(25℃,1cm)', numInput(r.gelTimeMin, (v) => this.patch({ gelTimeMin: v }), 1, 3, 240)),
      labeledField('Arrhenius 温度参数 K', numInput(r.arrheniusTempK, (v) => this.patch({ arrheniusTempK: v }), 50, 2000, 12000)),
      labeledField('颜料名称', textInput(r.pigmentName, (v) => this.patch({ pigmentName: v }))),
      labeledField('颜料浓度 %（质量）', numInput(r.pigmentConcentrationPct, (v) => this.patch({ pigmentConcentrationPct: v }), 0.1, 0, 15)),
      labeledField('基色', colorInput(r.pigmentColor, (v) => this.patch({ pigmentColor: v }))),
      labeledField('渐变目标色', colorInput(r.gradientTargetColor, (v) => this.patch({ gradientTargetColor: v }))),
      labeledField('初始气泡含量 %（体积）', numInput(r.initialBubblePct, (v) => this.patch({ initialBubblePct: v }), 0.1, 0, 20)),
      labeledField('消泡剂效率 0~1', numInput(r.defoamerEfficiency, (v) => this.patch({ defoamerEfficiency: Math.min(1, Math.max(0, v)) }), 0.05, 0, 1)),
    ));

    card.append(this.curveEditor(r));
    return card;
  }

  /** 放热曲线表格 + 归一化形函数预览 */
  private curveEditor(r: ResinRecipe): HTMLElement {
    const wrap = h('div', { style: 'margin-top:16px' }, h('h2', {}, '放热曲线（固化度 α → 放热速率 W/kg）'));
    const table = h('table');
    table.append(h('thead', {}, h('tr', {}, h('th', {}, 'α 固化度'), h('th', {}, '放热速率 W/kg'), h('th', {}, '操作'))));
    const tbody = h('tbody');
    r.exothermCurve.forEach((pt, idx) => {
      tbody.append(h('tr', {},
        h('td', { class: 'mono' }, fmt(pt.alpha, 2)),
        h('td', {}, (() => {
          const inp = h('input', { type: 'number', value: String(pt.rateWkg) }) as HTMLInputElement;
          inp.addEventListener('change', () => {
            const curve = r.exothermCurve.map((p, i) => i === idx ? { ...p, rateWkg: parseFloat(inp.value) || 0 } : p);
            this.patch({ exothermCurve: curve });
          });
          return inp;
        })()),
        h('td', {}, h('button', {
          class: 'danger ghost',
          onClick: () => this.patch({ exothermCurve: r.exothermCurve.filter((_, i) => i !== idx) }),
        }, '删点')),
      ));
    });
    table.append(tbody);
    wrap.append(table);
    wrap.append(h('div', { class: 'btn-row', style: 'margin-top:10px' },
      h('button', {
        onClick: () => {
          const maxA = Math.max(...r.exothermCurve.map((p) => p.alpha));
          const pt: ExothermPoint = { alpha: Math.min(1, maxA + 0.1), rateWkg: 20 };
          this.patch({ exothermCurve: [...r.exothermCurve, pt].sort((a, b) => a.alpha - b.alpha) });
        },
      }, '+ 增加控制点'),
      h('span', { class: 'small muted' }, '仿真引擎会将曲线归一化为 ∫φ=1 的形函数，与固化动力学耦合'),
    ));

    const canvas = h('canvas', { style: 'margin-top:12px' }) as HTMLCanvasElement;
    canvas.width = 520;
    canvas.height = 200;
    const ctx = canvas.getContext('2d')!;
    this.drawCurve(ctx, r);
    wrap.append(canvas);
    return wrap;
  }

  private drawCurve(ctx: CanvasRenderingContext2D, r: ResinRecipe): void {
    const W2 = 520;
    const H2 = 200;
    ctx.fillStyle = '#0f1317';
    ctx.fillRect(0, 0, W2, H2);
    const maxRate = Math.max(10, ...r.exothermCurve.map((p) => p.rateWkg));
    const px = (a: number) => 34 + a * (W2 - 54);
    const py = (v: number) => H2 - 26 - (v / maxRate) * (H2 - 46);
    ctx.strokeStyle = '#333d49';
    ctx.strokeStyle = '#333d49';
    for (let g = 0; g <= 4; g++) {
      const y = py((maxRate * g) / 4);
      ctx.beginPath(); ctx.moveTo(34, y); ctx.lineTo(W2 - 20, y); ctx.stroke();
      ctx.fillStyle = '#6b7787';
      ctx.fillText(String(Math.round((maxRate * g) / 4)), 4, y + 4);
    }
    // 原始放热速率（黄）
    ctx.strokeStyle = '#ffb020';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i <= 100; i++) {
      const a = i / 100;
      const v = interpCurve(r.exothermCurve, a);
      if (i === 0) ctx.moveTo(px(a), py(v));
      else ctx.lineTo(px(a), py(v));
    }
    ctx.stroke();
    // 归一化形函数（青，缩放显示）
    const phi = shapeFunction(r.exothermCurve);
    const maxPhi = Math.max(...phi);
    ctx.strokeStyle = '#37e0a4';
    ctx.beginPath();
    phi.forEach((v, i) => {
      const a = i / (phi.length - 1);
      const y = H2 - 26 - (v / maxPhi) * (H2 - 46);
      if (i === 0) ctx.moveTo(px(a), y);
      else ctx.lineTo(px(a), y);
    });
    ctx.stroke();
    ctx.fillStyle = '#94a3b2';
    ctx.fillText('α 固化度 →', W2 - 90, H2 - 8);
    ctx.fillStyle = '#ffb020';
    ctx.fillText('— 放热速率 W/kg', 44, 16);
    ctx.fillStyle = '#37e0a4';
    ctx.fillText('— 归一化形函数 φ(α)', 200, 16);
  }

  private patch(p: Partial<ResinRecipe>): void {
    const r = this.recipe;
    if (!r) return;
    store.upsertRecipe({ ...r, ...p });
    this.render();
  }
}
