/** 模具页：型腔尺寸、封边、底板散热、环境温度 */
import { clear, h, labeledField, numInput, selectInput, toast } from '../dom';
import { store } from '../store';
import { edgeU } from '../../sim/physics';
import type { MoldConfig } from '../../sim/types';

const SEALINGS = ['硅胶条', '热熔胶', '蜡封', '胶带'] as const;
const BASES = ['木板', '亚克力', '铝板'] as const;

export class MoldPage {
  el = h('div');
  private selectedId: string | null;

  constructor() {
    this.selectedId = store.data.molds[0]?.id ?? null;
  }

  private get mold(): MoldConfig | undefined {
    return store.data.molds.find((m) => m.id === this.selectedId);
  }

  render(): void {
    clear(this.el);
    this.el.append(
      h('div', { class: 'page-head' },
        h('div', {}, h('h1', {}, '模具配置'), h('p', {}, '封边与底板决定边缘/底部散热，直接影响放热峰值与超温区域')),
      ),
    );
    const body = h('div', { class: 'grid-2' });
    body.append(this.list(), this.editor());
    this.el.append(body);
  }

  private list(): HTMLElement {
    const card = h('div', { class: 'card' }, h('h2', {}, '模具清单'));
    for (const m of store.data.molds) {
      card.append(h('div', { class: 'list-row' },
        h('div', { class: 'grow' },
          h('div', {}, m.name),
          h('div', { class: 'small muted' }, `${m.lengthMm}×${m.widthMm}×${m.depthMm}mm · ${m.sealing} · ${m.baseMaterial}`),
        ),
        h('button', { class: m.id === this.selectedId ? 'primary' : '', onClick: () => { this.selectedId = m.id; this.render(); } }, '打开'),
        h('button', { class: 'danger', onClick: () => { store.deleteMold(m.id); this.render(); } }, '删除'),
      ));
    }
    card.append(h('button', {
      onClick: () => {
        const id = `mold_${Date.now().toString(36)}`;
        store.upsertMold({
          id, name: '新模具', lengthMm: 1600, widthMm: 760, depthMm: 50,
          sealing: '硅胶条', sealWidthMm: 8, baseMaterial: '木板', ambientTempC: 25,
        });
        this.selectedId = id;
        this.render();
      },
    }, '+ 新增模具'));
    return card;
  }

  private editor(): HTMLElement {
    const card = h('div', { class: 'card' });
    const m = this.mold;
    if (!m) return card.append(h('div', { class: 'empty' }, '请选择模具')), card;

    card.append(h('h2', {}, m.name));
    card.append(h('div', { class: 'grid-3' },
      labeledField('模具名称', (() => { const i = document.createElement('input'); i.value = m.name; i.addEventListener('change', () => this.patch({ name: i.value })); return i; })()),
      labeledField('长度 mm', numInput(m.lengthMm, (v) => this.patch({ lengthMm: v }), 10, 200)),
      labeledField('宽度 mm', numInput(m.widthMm, (v) => this.patch({ widthMm: v }), 10, 200)),
      labeledField('型腔深度 mm', numInput(m.depthMm, (v) => this.patch({ depthMm: v }), 1, 10)),
      labeledField('封边方式', selectInput(m.sealing, SEALINGS, (v) => this.patch({ sealing: v }))),
      labeledField('封边宽度 mm', numInput(m.sealWidthMm, (v) => this.patch({ sealWidthMm: v }), 1, 2, 40)),
      labeledField('底板材料', selectInput(m.baseMaterial, BASES, (v) => this.patch({ baseMaterial: v }))),
      labeledField('环境温度 ℃', numInput(m.ambientTempC, (v) => this.patch({ ambientTempC: v }), 0.5, 5, 45)),
    ));

    const u = edgeU(m);
    const baseHint: Record<string, string> = {
      铝板: '等效换热 16 W/(m²·K)，散热最强，峰值最低',
      亚克力: '等效换热 6 W/(m²·K)，中等散热',
      木板: '等效换热 3.2 W/(m²·K)，保温明显，厚浇要警惕蓄热',
    };
    card.append(h('div', { class: 'card', style: 'background:var(--panel-2);margin-top:14px' },
      h('h2', {}, '散热预估'),
      h('div', { class: 'small muted', style: 'line-height:1.9' },
        `封边等效换热系数 U_edge ≈ ${u.toFixed(2)} W/(m²·K)（${m.sealing} + 封边宽 ${m.sealWidthMm}mm）`,
        h('br'),
        baseHint[m.baseMaterial],
        h('br'),
        '环境温度每升高 10℃，固化速度按 Arrhenius 明显加快，放热峰值到来更早、更高。',
      ),
    ));
    return card;
  }

  private patch(p: Partial<MoldConfig>): void {
    const m = this.mold;
    if (!m) return;
    store.upsertMold({ ...m, ...p });
    toast('模具参数已保存', 'ok');
    this.render();
  }
}
