/** 木板页：列表、照片导入、裂缝与边缘手绘标注 */
import { drawBoardAnnotation } from '../render';
import { clear, fmt, h, labeledField, numInput, textInput, toast } from '../dom';
import { store } from '../store';
import type { Crack, Point, WoodBoard } from '../../sim/types';

const W = 560;
const H = 320;

export class BoardPage {
  el = h('div');
  private selectedId: string | null = null;
  private mode: 'edge' | 'crack' | null = null;
  private draft: Point[] = [];
  private crackWidth = 6;

  constructor() {
    this.selectedId = store.data.boards[0]?.id ?? null;
  }

  private get board(): WoodBoard | undefined {
    return store.data.boards.find((b) => b.id === this.selectedId);
  }

  render(): void {
    clear(this.el);
    const head = h('div', { class: 'page-head' },
      h('div', {}, h('h1', {}, '木板库'), h('p', {}, `共 ${store.data.boards.length} 块大板 · 照片与裂缝/边缘标注随 IndexedDB 保存`)),
      h('div', { class: 'btn-row' },
        h('button', { class: 'danger', onClick: () => void store.resetAll().then(() => toast('已重置为出厂测试数据', 'ok')) }, '重置测试数据'),
      ),
    );
    this.el.append(head);

    const body = h('div', { class: 'grid-2' });
    body.append(this.renderList(), this.renderEditor());
    this.el.append(body);
  }

  private renderList(): HTMLElement {
    const card = h('div', { class: 'card' }, h('h2', {}, '大板清单（测试 8 块）'));
    for (const b of store.data.boards) {
      const row = h('div', { class: 'list-row' },
        h('div', { class: 'grow' },
          h('div', {}, b.name),
          h('div', { class: 'small muted' }, `${b.lengthMm}×${b.widthMm}×${b.thicknessMm}mm · 裂缝 ${b.cracks.length} 条`),
        ),
        h('button', { class: b.id === this.selectedId ? 'primary' : '', onClick: () => { this.selectedId = b.id; this.mode = null; this.render(); } }, '打开'),
        h('button', { class: 'danger', onClick: () => this.remove(b.id) }, '删除'),
      );
      card.append(row);
    }
    card.append(h('button', { onClick: () => this.addBoard() }, '+ 新增大板'));
    return card;
  }

  private addBoard(): void {
    const id = `board_${Date.now().toString(36)}`;
    const nb: WoodBoard = {
      id,
      name: `新大板 ${store.data.boards.length + 1}`,
      species: '胡桃木',
      photoDataUrl: null,
      lengthMm: 1600,
      widthMm: 720,
      thicknessMm: 45,
      edge: { points: [{ x: 0, y: 0.2 }, { x: 1, y: 0.25 }, { x: 1, y: 0.45 }, { x: 0, y: 0.4 }] },
      cracks: [],
      createdAt: Date.now(),
      notes: '',
    };
    store.upsertBoard(nb);
    this.selectedId = id;
    this.render();
  }

  private remove(id: string): void {
    store.deleteBoard(id);
    if (this.selectedId === id) this.selectedId = store.data.boards[0]?.id ?? null;
    this.render();
  }

  private renderEditor(): HTMLElement {
    const card = h('div', { class: 'card' });
    const b = this.board;
    if (!b) {
      card.append(h('div', { class: 'empty' }, '请选择或新增大板'));
      return card;
    }
    card.append(h('h2', {}, b.name));

    // 基本属性
    const props = h('div', { class: 'grid-3' },
      labeledField('名称', textInput(b.name, (v) => this.patch({ name: v }))),
      labeledField('木种', textInput(b.species, (v) => this.patch({ species: v }))),
      labeledField('长度 mm', numInput(b.lengthMm, (v) => this.patch({ lengthMm: v }), 10, 100)),
      labeledField('宽度 mm', numInput(b.widthMm, (v) => this.patch({ widthMm: v }), 10, 100)),
      labeledField('厚度 mm', numInput(b.thicknessMm, (v) => this.patch({ thicknessMm: v }), 1, 5)),
      labeledField('备注', textInput(b.notes, (v) => this.patch({ notes: v }))),
    );
    card.append(props);

    // 照片导入
    const file = h('input', { type: 'file', accept: 'image/*' }) as HTMLInputElement;
    file.addEventListener('change', () => {
      const f = file.files?.[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        this.patch({ photoDataUrl: String(reader.result) });
        toast('照片已导入并保存', 'ok');
      };
      reader.readAsDataURL(f);
    });
    card.append(h('div', { class: 'field', style: 'margin:12px 0' }, h('span', { class: 'field-label' }, '导入实拍照片'), file));

    // 标注画布
    const canvas = h('canvas') as HTMLCanvasElement;
    const redraw = () => {
      const cur = this.board;
      if (cur) drawBoardAnnotation(canvas, cur);
      if (this.draft.length) {
        const ctx = canvas.getContext('2d')!;
        ctx.strokeStyle = '#ffd24a';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        this.draft.forEach((p, i) => {
          const x = p.x * W;
          const y = p.y * H;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.setLineDash([]);
      }
    };
    canvas.addEventListener('click', (e) => {
      if (!this.mode) return;
      const rect = canvas.getBoundingClientRect();
      const p: Point = {
        x: (e.clientX - rect.left) / rect.width,
        y: (e.clientY - rect.top) / rect.height,
      };
      this.draft.push(p);
      redraw();
    });
    // 等图片加载完成后再画
    setTimeout(redraw, 60);
    card.append(h('div', { class: 'canvas-wrap' }, canvas));

    const widthInput = numInput(this.crackWidth, (v) => { this.crackWidth = v; }, 0.5, 0.5);
    const btnRow = h('div', { class: 'btn-row', style: 'margin-top:10px' },
      h('button', { class: this.mode === 'edge' ? 'primary' : '', onClick: () => { this.mode = 'edge'; this.draft = []; redraw(); } }, '画河流边缘'),
      h('button', { class: this.mode === 'crack' ? 'primary' : '', onClick: () => { this.mode = 'crack'; this.draft = []; redraw(); } }, '画裂缝'),
      labeledField('裂缝宽度 mm', widthInput),
      h('button', {
        onClick: () => {
          if (this.draft.length < 2) return toast('至少点两个点', 'warn');
          this.commitDraft();
          this.draft = [];
          this.mode = null;
          this.render();
        },
      }, '✔ 完成标注'),
      h('button', { class: 'ghost', onClick: () => { this.draft = []; this.mode = null; redraw(); } }, '取消'),
    );
    card.append(h('div', { class: 'draw-hint' }, '操作：选择模式后在照片上逐点点击，绿色为木板靠河边缘（闭合多边形），红色为裂缝折线'), btnRow);

    // 现有裂缝管理
    const crackList = h('div', { style: 'margin-top:14px' }, h('h2', {}, `已标注裂缝（${b.cracks.length}）`));
    b.cracks.forEach((c, idx) => {
      crackList.append(h('div', { class: 'list-row' },
        h('div', { class: 'grow small' }, `裂缝 ${idx + 1} · ${c.points.length} 个点 · 宽 ${fmt(c.widthMm, 1)}mm`),
        h('button', { class: 'danger', onClick: () => this.patch({ cracks: b.cracks.filter((x) => x.id !== c.id) }) }, '移除'),
      ));
    });
    card.append(crackList);
    return card;
  }

  private commitDraft(): void {
    const b = this.board;
    if (!b) return;
    if (this.mode === 'edge') {
      this.patch({ edge: { points: this.draft.map((p) => ({ ...p })) } });
      toast('边缘已更新', 'ok');
    } else if (this.mode === 'crack') {
      const crack: Crack = {
        id: `crack_${Date.now().toString(36)}`,
        points: this.draft.map((p) => ({ ...p })),
        widthMm: this.crackWidth,
      };
      this.patch({ cracks: [...b.cracks, crack] });
      toast('裂缝已添加', 'ok');
    }
  }

  private patch(p: Partial<WoodBoard>): void {
    const b = this.board;
    if (!b) return;
    store.upsertBoard({ ...b, ...p });
    this.render();
  }
}
