/** 极简 DOM 组件基类与工具函数，无框架依赖 */

export type VChild = Node | string | number | null | undefined | false;

type ElProps<K extends keyof HTMLElementTagNameMap> = Partial<Omit<HTMLElementTagNameMap[K], 'style'>> & {
  class?: string;
  style?: string | Partial<CSSStyleDeclaration>;
  dataset?: Record<string, string>;
} & {
  [Ev in `on${string}`]?: EventListener;
};

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: ElProps<K> = {},
  ...children: VChild[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null) continue;
    if (k === 'dataset' && v && typeof v === 'object') {
      Object.assign(el.dataset, v);
    } else if (k === 'class') {
      el.className = String(v);
    } else if (k === 'style' && typeof v === 'string') {
      el.setAttribute('style', v);
    } else if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else {
      (el as unknown as Record<string, unknown>)[k] = v;
    }
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export abstract class Component {
  readonly el: HTMLElement;
  protected constructor(tag = 'div', cls = '') {
    this.el = document.createElement(tag);
    if (cls) this.el.className = cls;
  }
  abstract render(): void;
  destroy(): void {
    this.el.remove();
  }
}

export function clear(el: HTMLElement): void {
  el.replaceChildren();
}

export function labeledField(label: string, input: HTMLElement, hint = ''): HTMLElement {
  const wrap = h('label', { class: 'field' });
  wrap.append(h('span', { class: 'field-label' }, label), input);
  if (hint) wrap.append(h('small', { class: 'field-hint' }, hint));
  return wrap;
}

export function numInput(value: number, onChange: (v: number) => void, step = 1, min?: number, max?: number): HTMLInputElement {
  const input = h('input', { type: 'number', step: String(step), value: String(value) }) as HTMLInputElement;
  if (min !== undefined) input.min = String(min);
  if (max !== undefined) input.max = String(max);
  input.addEventListener('change', () => {
    const v = parseFloat(input.value);
    if (!Number.isNaN(v)) onChange(v);
  });
  return input;
}

export function textInput(value: string, onChange: (v: string) => void): HTMLInputElement {
  const input = h('input', { type: 'text', value }) as HTMLInputElement;
  input.addEventListener('change', () => onChange(input.value));
  return input;
}

export function selectInput<T extends string>(
  value: T,
  options: readonly T[],
  onChange: (v: T) => void,
): HTMLSelectElement {
  const sel = h('select') as HTMLSelectElement;
  for (const o of options) sel.append(h('option', { value: o, selected: o === value }, o));
  sel.addEventListener('change', () => onChange(sel.value as T));
  return sel;
}

export function colorInput(value: number, onChange: (v: number) => void): HTMLInputElement {
  const input = h('input', { type: 'color' }) as HTMLInputElement;
  input.value = '#' + value.toString(16).padStart(6, '0');
  input.addEventListener('change', () => onChange(parseInt(input.value.slice(1), 16)));
  return input;
}

export function toast(msg: string, kind: 'info' | 'warn' | 'ok' = 'info'): void {
  const t = h('div', { class: `toast toast-${kind}` }, msg);
  document.body.append(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 300);
  }, 3200);
}

export function fmt(n: number, digits = 1): string {
  return Number.isFinite(n) ? n.toFixed(digits) : '—';
}

export function fmtMin(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return h > 0 ? `${h}小时${m}分` : `${m}分钟`;
}
