/** 工单页：用料、工时、成本与状态流转 */
import { clear, fmt, fmtMin, h, labeledField, numInput, selectInput, textInput, toast } from '../dom';
import { store } from '../store';
import type { MaterialUsage, WorkOrder, WorkOrderStatus } from '../../sim/types';

const STATUSES: WorkOrderStatus[] = ['计划中', '浇筑中', '固化中', '打磨中', '已完成'];

export class OrderPage {
  el = h('div');
  private selectedId: string | null;

  constructor() {
    this.selectedId = store.data.orders[0]?.id ?? null;
  }

  private get order(): WorkOrder | undefined {
    return store.data.orders.find((o) => o.id === this.selectedId);
  }

  render(): void {
    clear(this.el);
    this.el.append(h('div', { class: 'page-head' },
      h('div', {}, h('h1', {}, '生产工单'), h('p', {}, '记录每单用料与工时，成本自动汇总；数据保存在 IndexedDB')),
    ));
    const body = h('div', { class: 'grid-2' });
    body.append(this.list(), this.editor());
    this.el.append(body);
  }

  private list(): HTMLElement {
    const card = h('div', { class: 'card' }, h('h2', {}, '工单清单'));
    if (!store.data.orders.length) card.append(h('div', { class: 'empty' }, '还没有工单'));
    for (const o of store.data.orders) {
      const plan = store.plan(o.planId);
      const cost = this.totalCost(o);
      card.append(h('div', { class: 'list-row' },
        h('div', { class: 'grow' },
          h('div', {}, `${o.code} · ${o.customer}`),
          h('div', { class: 'small muted' }, `${plan?.name ?? '方案已删除'} · 物料 ¥${fmt(cost, 0)}`),
        ),
        h('span', { class: `tag ${o.status === '已完成' ? 'ok' : 'warn'}` }, o.status),
        h('button', { class: o.id === this.selectedId ? 'primary' : '', onClick: () => { this.selectedId = o.id; this.render(); } }, '打开'),
      ));
    }
    card.append(h('button', { style: 'margin-top:8px', onClick: () => this.create() }, '+ 新建工单'));
    return card;
  }

  private create(): void {
    const plan = store.data.plans[0];
    if (!plan) return toast('请先创建浇筑方案', 'warn');
    const id = `order_${Date.now().toString(36)}`;
    const code = `WO-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${String(store.data.orders.length + 1).padStart(2, '0')}`;
    const o: WorkOrder = {
      id, code, planId: plan.id, customer: '新客户', status: '计划中',
      materials: [{ name: '环氧树脂（A+B）', amount: 0, unit: 'kg', unitCost: 78 }],
      laborMinutes: 0, polishingMinutes: 0, createdAt: Date.now(), finishedAt: null, notes: '',
    };
    store.upsertOrder(o);
    this.selectedId = id;
    this.render();
  }

  private totalCost(o: WorkOrder): number {
    return o.materials.reduce((s, m) => s + m.amount * m.unitCost, 0);
  }

  private editor(): HTMLElement {
    const card = h('div', { class: 'card' });
    const o = this.order;
    if (!o) return card.append(h('div', { class: 'empty' }, '请选择工单')), card;
    const plan = store.plan(o.planId);

    card.append(h('h2', {}, o.code));
    card.append(h('div', { class: 'grid-3' },
      labeledField('客户', textInput(o.customer, (v) => this.patch({ customer: v }))),
      labeledField('关联方案', (() => {
        const sel = h('select') as HTMLSelectElement;
        for (const p of store.data.plans) sel.append(h('option', { value: p.id, selected: p.id === o.planId }, p.name));
        sel.addEventListener('change', () => this.patch({ planId: sel.value }));
        return sel;
      })()),
      labeledField('状态', selectInput(o.status, STATUSES, (v) => this.patch({ status: v, finishedAt: v === '已完成' ? Date.now() : null }))),
      labeledField('浇筑/制模工时 min', numInput(o.laborMinutes, (v) => this.patch({ laborMinutes: v }), 5, 0)),
      labeledField('打磨抛光工时 min', numInput(o.polishingMinutes, (v) => this.patch({ polishingMinutes: v }), 5, 0)),
      labeledField('备注', textInput(o.notes, (v) => this.patch({ notes: v }))),
    ));

    // 从仿真结果带入树脂用量
    const sim = store.resultOf(o.planId);
    if (sim) {
      card.append(h('div', { class: 'small muted', style: 'margin:10px 0' },
        `仿真预估树脂用量 ${fmt(sim.summary.resinVolumeL, 2)}L`,
        h('button', {
          class: 'ghost', style: 'margin-left:10px',
          onClick: () => {
            const recipe = store.recipe(plan!.recipeId);
            const kg = sim.summary.resinVolumeL * (recipe?.densityKgPerL ?? 1.1);
            const mats = o.materials.filter((m) => m.name !== '环氧树脂（A+B）');
            mats.push({ name: '环氧树脂（A+B）', amount: Number(kg.toFixed(2)), unit: 'kg', unitCost: 78 });
            this.patch({ materials: mats });
          },
        }, '带入工单'),
      ));
    }

    // 材料表
    card.append(h('h2', { style: 'margin-top:16px' }, '用料清单'));
    const table = h('table');
    table.append(h('thead', {}, h('tr', {},
      h('th', {}, '材料'), h('th', {}, '数量'), h('th', {}, '单位'), h('th', {}, '单价 ¥'), h('th', {}, '小计'), h('th', {}, ''),
    )));
    const tbody = h('tbody');
    o.materials.forEach((m, idx) => {
      const edit = (p: Partial<MaterialUsage>) => {
        const materials = o.materials.map((x, i) => i === idx ? { ...x, ...p } : x);
        this.patch({ materials });
      };
      tbody.append(h('tr', {},
        h('td', {}, (() => { const i = h('input', { value: m.name }) as HTMLInputElement; i.addEventListener('change', () => edit({ name: i.value })); return i; })()),
        h('td', {}, (() => { const i = h('input', { type: 'number', value: String(m.amount) }) as HTMLInputElement; i.addEventListener('change', () => edit({ amount: parseFloat(i.value) || 0 })); return i; })()),
        h('td', {}, (() => { const i = h('input', { value: m.unit, style: 'width:70px' }) as HTMLInputElement; i.addEventListener('change', () => edit({ unit: i.value })); return i; })()),
        h('td', {}, (() => { const i = h('input', { type: 'number', value: String(m.unitCost) }) as HTMLInputElement; i.addEventListener('change', () => edit({ unitCost: parseFloat(i.value) || 0 })); return i; })()),
        h('td', { class: 'mono' }, `¥${fmt(m.amount * m.unitCost, 1)}`),
        h('td', {}, h('button', { class: 'danger ghost', onClick: () => this.patch({ materials: o.materials.filter((_, i) => i !== idx) }) }, '删')),
      ));
    });
    table.append(tbody);
    card.append(table);
    card.append(h('button', {
      style: 'margin-top:10px',
      onClick: () => this.patch({ materials: [...o.materials, { name: '新材料', amount: 1, unit: '件', unitCost: 10 }] }),
    }, '+ 增加材料'));

    // 汇总
    const materialCost = this.totalCost(o);
    const laborCost = (o.laborMinutes + o.polishingMinutes) / 60 * 60; // 工时 60元/小时
    card.append(h('div', { class: 'grid-4', style: 'margin-top:18px' },
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '物料成本'), h('div', { class: 'v' }, `¥${fmt(materialCost, 0)}`)),
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '工时合计'), h('div', { class: 'v', style: 'font-size:18px' }, fmtMin(o.laborMinutes + o.polishingMinutes))),
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '工时成本（60元/h）'), h('div', { class: 'v' }, `¥${fmt(laborCost, 0)}`)),
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '总成本'), h('div', { class: 'v ok' }, `¥${fmt(materialCost + laborCost, 0)}`)),
    ));
    card.append(h('button', { class: 'danger', style: 'margin-top:16px', onClick: () => { store.deleteOrder(o.id); this.selectedId = store.data.orders[0]?.id ?? null; this.render(); } }, '删除工单'));
    return card;
  }

  private patch(p: Partial<WorkOrder>): void {
    const o = this.order;
    if (!o) return;
    store.upsertOrder({ ...o, ...p });
    this.render();
  }
}
