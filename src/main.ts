import './ui/styles.css';
import { h } from './ui/dom';
import { store } from './ui/store';
import { BoardPage } from './ui/pages/BoardPage';
import { MoldPage } from './ui/pages/MoldPage';
import { RecipePage } from './ui/pages/RecipePage';
import { SimPage } from './ui/pages/SimPage';
import { FinishPage } from './ui/pages/FinishPage';
import { OrderPage } from './ui/pages/OrderPage';
import { GpuEngine } from './sim/gpuEngine';

type Route = 'board' | 'mold' | 'recipe' | 'sim' | 'finish' | 'order';

const NAV: Array<{ id: Route; label: string; ico: string }> = [
  { id: 'board', label: '木板', ico: '🪵' },
  { id: 'mold', label: '模具', ico: '🧊' },
  { id: 'recipe', label: '树脂配方', ico: '🧪' },
  { id: 'sim', label: '浇筑仿真', ico: '🌊' },
  { id: 'finish', label: '成品预览', ico: '✨' },
  { id: 'order', label: '工单', ico: '📋' },
];

class App {
  private main = document.createElement('main');
  private current: Route = 'sim';
  private page: { render: () => void; el: HTMLElement } | null = null;
  private gpuAvailable: boolean | null = null;

  async init(): Promise<void> {
    await store.init();
    const engine = await GpuEngine.create();
    this.gpuAvailable = engine !== null;

    const sidebar = h('aside', { class: 'sidebar' });
    sidebar.append(h('div', { class: 'brand' }, '树脂河流桌', h('small', {}, '浇筑仿真工坊 · TS + WebGPU')));
    for (const item of NAV) {
      const nav = h('div', {
        class: `nav-item ${item.id === this.current ? 'active' : ''}`,
        dataset: { route: item.id },
        onClick: () => this.go(item.id),
      }, h('span', { class: 'ico' }, item.ico), h('span', {}, item.label));
      sidebar.append(nav);
    }
    sidebar.append(h('div', { class: 'side-foot' },
      h('div', {}, this.gpuAvailable ? '🟢 WebGPU 可用' : '🟡 仅 CPU 引擎'),
      h('div', { style: 'margin-top:6px' }, '数据存储：IndexedDB（本地浏览器）'),
    ));

    const app = document.getElementById('app')!;
    app.append(sidebar, this.main);
    this.go('sim');
  }

  private go(route: Route): void {
    this.current = route;
    document.querySelectorAll<HTMLElement>('.nav-item').forEach((n) => {
      n.classList.toggle('active', n.dataset.route === route);
    });
    this.main.replaceChildren();
    switch (route) {
      case 'board': this.page = new BoardPage(); break;
      case 'mold': this.page = new MoldPage(); break;
      case 'recipe': this.page = new RecipePage(); break;
      case 'sim': this.page = new SimPage(); break;
      case 'finish': this.page = new FinishPage(); break;
      case 'order': this.page = new OrderPage(); break;
    }
    this.page.render();
    this.main.append(this.page.el);
  }
}

const app = new App();
void app.init();
