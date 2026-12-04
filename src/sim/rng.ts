/**
 * 确定性随机数（PCG32）。
 * CPU 与 WGSL 共用同一份算法与常量，保证同配方结果可复现、双引擎口径一致。
 */

export function hashStringToSeed(str: string): number {
  // FNV-1a 32bit
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export class Rng {
  private state: number;
  private readonly inc: number;

  constructor(seed: number, stream = 1) {
    this.state = 0;
    // 保证 inc 为奇数，stream 决定子序列
    this.inc = ((stream * 2 + 1) >>> 0) | 1;
    this.next();
    this.state = (this.state + (seed >>> 0)) >>> 0;
    this.next();
  }

  /** 返回 uint32（标准 PCG32 输出置换） */
  next(): number {
    const old = this.state >>> 0;
    this.state = (Math.imul(old, 747796405) + this.inc) >>> 0;
    const shifted = (old >>> ((old >>> 28) + 4)) ^ old;
    const word = Math.imul(shifted >>> 0, 277803737) >>> 0;
    return (word ^ (word >>> 22)) >>> 0;
  }

  /** [0,1) 均匀分布 */
  uniform(): number {
    return this.next() / 4294967296;
  }

  /** 均值 0 的正态分布（Box-Muller，消耗两个均匀数） */
  gaussian(): number {
    let u = 0;
    let v = 0;
    while (u === 0) u = this.uniform();
    while (v === 0) v = this.uniform();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /** [min,max) */
  range(min: number, max: number): number {
    return min + this.uniform() * (max - min);
  }

  /** 概率 p 命中 */
  chance(p: number): boolean {
    return this.uniform() < p;
  }
}
