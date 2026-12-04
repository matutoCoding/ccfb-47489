/** 轻量响应式 store：订阅/发布 + IndexedDB 自动持久化 */
import { clearData, loadData, saveData } from '../sim/db';
import {
  makeSampleBoards,
  makeSampleMolds,
  makeSampleOrder,
  makeSamplePlan,
  makeSampleRecipes,
} from '../sim/sampleData';
import type {
  AppData,
  MoldConfig,
  PourPlan,
  ResinRecipe,
  SimResult,
  WoodBoard,
  WorkOrder,
} from '../sim/types';

type Listener = () => void;

function emptyData(): AppData {
  const boards = makeSampleBoards();
  const molds = makeSampleMolds();
  const recipes = makeSampleRecipes();
  const plan = makeSamplePlan(boards, molds, recipes);
  const order = makeSampleOrder(plan.id);
  return { boards, molds, recipes, plans: [plan], orders: [order], results: [] };
}

class Store {
  data: AppData = emptyData();
  private listeners = new Set<Listener>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  loaded = false;

  async init(): Promise<void> {
    const stored = await loadData();
    if (stored && stored.boards?.length) {
      this.data = stored;
    } else {
      this.data = emptyData();
      await this.persist();
    }
    this.loaded = true;
    this.emit();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    this.listeners.forEach((fn) => fn());
  }

  /** 变更后调用：同步通知 UI，防抖写库 */
  update(mutator: (d: AppData) => void): void {
    mutator(this.data);
    this.emit();
    void this.persist();
  }

  private async persist(): Promise<void> {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      void saveData(this.data).catch((e) => console.error('IndexedDB 保存失败', e));
    }, 250);
  }

  async resetAll(): Promise<void> {
    await clearData();
    this.data = emptyData();
    await saveData(this.data);
    this.emit();
  }

  // —— 选择器 ——
  board(id: string): WoodBoard | undefined {
    return this.data.boards.find((b) => b.id === id);
  }
  mold(id: string): MoldConfig | undefined {
    return this.data.molds.find((m) => m.id === id);
  }
  recipe(id: string): ResinRecipe | undefined {
    return this.data.recipes.find((r) => r.id === id);
  }
  plan(id: string): PourPlan | undefined {
    return this.data.plans.find((p) => p.id === id);
  }
  resultOf(planId: string): SimResult | undefined {
    return this.data.results.find((r) => r.planId === planId);
  }
  ordersOf(planId: string): WorkOrder[] {
    return this.data.orders.filter((o) => o.planId === planId);
  }

  upsertBoard(b: WoodBoard): void {
    this.update((d) => {
      const i = d.boards.findIndex((x) => x.id === b.id);
      if (i >= 0) d.boards[i] = b;
      else d.boards.push(b);
    });
  }
  deleteBoard(id: string): void {
    this.update((d) => {
      d.boards = d.boards.filter((b) => b.id !== id);
    });
  }
  upsertMold(m: MoldConfig): void {
    this.update((d) => {
      const i = d.molds.findIndex((x) => x.id === m.id);
      if (i >= 0) d.molds[i] = m;
      else d.molds.push(m);
    });
  }
  deleteMold(id: string): void {
    this.update((d) => {
      d.molds = d.molds.filter((m) => m.id !== id);
    });
  }
  upsertRecipe(r: ResinRecipe): void {
    this.update((d) => {
      const i = d.recipes.findIndex((x) => x.id === r.id);
      if (i >= 0) d.recipes[i] = r;
      else d.recipes.push(r);
    });
  }
  deleteRecipe(id: string): void {
    this.update((d) => {
      d.recipes = d.recipes.filter((r) => r.id !== id);
    });
  }
  upsertPlan(p: PourPlan): void {
    this.update((d) => {
      const i = d.plans.findIndex((x) => x.id === p.id);
      if (i >= 0) d.plans[i] = p;
      else d.plans.push(p);
    });
  }
  deletePlan(id: string): void {
    this.update((d) => {
      d.plans = d.plans.filter((p) => p.id !== id);
      d.results = d.results.filter((r) => r.planId !== id);
    });
  }
  upsertOrder(o: WorkOrder): void {
    this.update((d) => {
      const i = d.orders.findIndex((x) => x.id === o.id);
      if (i >= 0) d.orders[i] = o;
      else d.orders.push(o);
    });
  }
  deleteOrder(id: string): void {
    this.update((d) => {
      d.orders = d.orders.filter((o) => o.id !== id);
    });
  }
  setResult(r: SimResult): void {
    this.update((d) => {
      const i = d.results.findIndex((x) => x.fingerprint === r.fingerprint);
      if (i >= 0) d.results[i] = r;
      else d.results.push(r);
    });
  }
}

export const store = new Store();
