/** 几何：木板轮廓/裂缝 → 仿真网格域（河流树脂区、封边、渐变坐标） */
import { CELL_MM, type GridDomain } from './physics';
import type { Crack, MoldConfig, Point, WoodBoard } from './types';
export function pointInPolygon(p: Point, poly: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distToSegment(px: number, py: number, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - a.x) * dx + (py - a.y) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const qx = a.x + t * dx;
  const qy = a.y + t * dy;
  return Math.hypot(px - qx, py - qy);
}

function distToCrack(nx: number, ny: number, crack: Crack, mold: MoldConfig): number {
  // 归一化距离 → mm（按长度方向换算）
  let best = Infinity;
  for (let i = 1; i < crack.points.length; i++) {
    const d = distToSegment(nx, ny, crack.points[i - 1], crack.points[i]);
    best = Math.min(best, d * mold.lengthMm);
  }
  return best;
}

export function buildDomain(board: WoodBoard, mold: MoldConfig, cellMm = CELL_MM): GridDomain {
  const w = Math.max(8, Math.round(mold.lengthMm / cellMm));
  const h = Math.max(8, Math.round(mold.widthMm / cellMm));
  const n = w * h;
  const mask = new Uint8Array(n);
  const edge = new Uint8Array(n);
  const thickness = new Float32Array(n);
  const across = new Float32Array(n);
  const along = new Float32Array(n);
  const wood = new Uint8Array(n);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x + 0.5) / w;
      const ny = (y + 0.5) / h;
      const i = y * w + x;
      along[i] = nx;
      const isWood = pointInPolygon({ x: nx, y: ny }, board.edge.points);
      wood[i] = isWood ? 1 : 0;
      let inCrack = false;
      for (const c of board.cracks) {
        if (distToCrack(nx, ny, c, mold) <= c.widthMm / 2 + cellMm / 2) {
          inCrack = true;
          break;
        }
      }
      if (!isWood || inCrack) mask[i] = 1;
    }
  }

  // 每行找木质两岸，计算河流横向渐变坐标 0(左岸)→1(右岸)
  for (let y = 0; y < h; y++) {
    let left = -1;
    let right = -1;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (mask[i] && !wood[i]) {
        if (left < 0) left = x;
        right = x;
      }
    }
    const span = Math.max(1, right - left);
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (mask[i]) across[i] = left >= 0 ? (x - left) / span : 0.5;
    }
  }

  // 封边：树脂格邻接木板或模壁
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      const nb = [
        x > 0 ? mask[i - 1] && wood[i - 1] : true,
        x < w - 1 ? mask[i + 1] && wood[i + 1] : true,
        y > 0 ? mask[i - w] && wood[i - w] : true,
        y < h - 1 ? mask[i + w] && wood[i + w] : true,
      ];
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || nb.some(Boolean)) edge[i] = 1;
    }
  }

  return { w, h, cellMm, mask, edge, thickness, across, along };
}

/** 河流树脂区面积 mm² */
export function resinAreaMm2(d: GridDomain): number {
  let cells = 0;
  for (const m of d.mask) if (m) cells++;
  return cells * d.cellMm * d.cellMm;
}
