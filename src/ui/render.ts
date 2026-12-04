/** Canvas 渲染：温度场、气泡场、颜料渐变、木纹照片标注、成品透光预览 */
import type { GridDomain } from '../sim/physics';
import type { SimSnapshot } from '../sim/physics';
import type { WoodBoard } from '../sim/types';

export function hexToRgb(hex: number): [number, number, number] {
  return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
}

function mix(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** 蓝→青→黄→红 的温度色带 */
export function tempColor(tempC: number, ambient: number, limit: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, (tempC - ambient) / Math.max(1, limit - ambient + 25)));
  if (t < 0.33) return mix([30, 80, 180], [40, 190, 200], t / 0.33);
  if (t < 0.7) return mix([40, 190, 200], [240, 210, 60], (t - 0.33) / 0.37);
  return mix([240, 210, 60], [220, 50, 40], (t - 0.7) / 0.3);
}

export interface FieldRenderOptions {
  mode: 'temp' | 'bubble' | 'pigment' | 'alpha';
  ambientC: number;
  overtempLimitC: number;
  pigmentColor: number;
  gradientColor: number;
}

export function drawField(
  canvas: HTMLCanvasElement,
  domain: GridDomain,
  snap: Pick<SimSnapshot, 'temp' | 'bubble' | 'pigment' | 'alpha'>,
  opt: FieldRenderOptions,
): void {
  const ctx = canvas.getContext('2d')!;
  canvas.width = domain.w * 4;
  canvas.height = domain.h * 4;
  const scale = 4;
  const img = ctx.createImageData(canvas.width, canvas.height);
  const base = hexToRgb(opt.pigmentColor);
  const target = hexToRgb(opt.gradientColor);
  for (let y = 0; y < domain.h; y++) {
    for (let x = 0; x < domain.w; x++) {
      const i = y * domain.w + x;
      let rgba: [number, number, number, number];
      if (!domain.mask[i]) {
        rgba = [74, 56, 40, 255]; // 木板底色
      } else {
        if (opt.mode === 'temp') {
          const [r, g, b] = tempColor(snap.temp[i], opt.ambientC, opt.overtempLimitC);
          const hot = snap.temp[i] > opt.overtempLimitC;
          rgba = [hot ? 255 : r, hot ? 40 : g, hot ? 30 : b, 255];
        } else if (opt.mode === 'bubble') {
          const v = Math.min(1, snap.bubble[i] * 12);
          rgba = [200 + 55 * v, 220 + 35 * v, 235, 255];
          if (v > 0.4) rgba = [255, 255, 255, 255];
        } else if (opt.mode === 'pigment') {
          const t = Math.min(1, Math.max(0, domain.across[i] * 0.7 + snap.pigment[i] * 0.5));
          const [r, g, b] = mix(base, target, t);
          const depth = 0.85 + 0.15 * Math.sin(x * 0.5 + y * 0.3);
          rgba = [r * depth, g * depth, b * depth, 255];
        } else {
          const a = snap.alpha[i];
          rgba = [60 + 120 * a, 120 + 100 * a, 170 - 60 * a, 255];
        }
      }
      for (let sy = 0; sy < scale; sy++) {
        for (let sx = 0; sx < scale; sx++) {
          const px = (y * scale + sy) * canvas.width + (x * scale + sx);
          img.data[px * 4] = rgba[0];
          img.data[px * 4 + 1] = rgba[1];
          img.data[px * 4 + 2] = rgba[2];
          img.data[px * 4 + 3] = rgba[3];
        }
      }
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** 木板照片 + 裂缝/边缘标注（异步等照片解码，未加载时先画底色与标注） */
export function drawBoardAnnotation(canvas: HTMLCanvasElement, board: WoodBoard): void {
  const W = 560;
  const H = 320;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  const drawOverlay = () => {
    // 边缘多边形
    ctx.strokeStyle = '#37e0a4';
    ctx.lineWidth = 2;
    ctx.beginPath();
    board.edge.points.forEach((p, i) => {
      const x = p.x * W;
      const y = p.y * H;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.stroke();
    // 裂缝
    board.cracks.forEach((c) => {
      ctx.strokeStyle = '#ff5d5d';
      ctx.lineWidth = Math.max(2, c.widthMm / 3);
      ctx.beginPath();
      c.points.forEach((p, i) => {
        const x = p.x * W;
        const y = p.y * H;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    });
  };

  ctx.fillStyle = '#5a3d26';
  ctx.fillRect(0, 0, W, H);
  if (board.photoDataUrl) {
    const img = new Image();
    img.onload = () => {
      ctx.drawImage(img, 0, 0, W, H);
      drawOverlay();
    };
    img.src = board.photoDataUrl;
  }
  drawOverlay();
}

/** 成品预览：打磨抛光后的透光蓝色渐变（背光感） */
export function drawFinishPreview(
  canvas: HTMLCanvasElement,
  domain: GridDomain,
  pigment: Float32Array,
  alpha: Float32Array,
  bubble: Float32Array,
  yellowDose: Float32Array,
  pigmentColor: number,
  gradientColor: number,
  polished: boolean,
): void {
  const ctx = canvas.getContext('2d')!;
  canvas.width = domain.w * 4;
  canvas.height = domain.h * 4;
  const scale = 4;
  const img = ctx.createImageData(canvas.width, canvas.height);
  const base = hexToRgb(pigmentColor);
  const target = hexToRgb(gradientColor);
  for (let y = 0; y < domain.h; y++) {
    for (let x = 0; x < domain.w; x++) {
      const i = y * domain.w + x;
      let rgba: [number, number, number, number];
      if (!domain.mask[i]) {
        const grain = 90 + 26 * Math.sin(x * 0.9) + 14 * Math.sin(x * 0.23 + y * 0.4);
        rgba = [grain + 34, grain * 0.72, grain * 0.45, 255];
      } else {
        const t = Math.min(1, Math.max(0, domain.across[i] * 0.75 + pigment[i] * 0.45));
        const [r, g, b] = mix(base, target, t);
        // 透光：背光从中心向边缘衰减
        const glow = 0.75 + 0.35 * (1 - Math.abs(domain.across[i] - 0.5));
        // 残余气泡造成雾白
        const haze = Math.min(0.6, bubble[i] * 18);
        // 热黄变
        const yellow = Math.min(0.55, yellowDose[i] * 0.05);
        // 抛光提升通透
        const clarity = polished ? 1.08 : 0.86;
        const cure = Math.min(1, alpha[i] + 0.15);
        rgba = [
          Math.min(255, r * glow * clarity * cure + haze * 220 + yellow * 180),
          Math.min(255, g * glow * clarity * cure + haze * 225 + yellow * 150),
          Math.min(255, b * glow * clarity * cure + haze * 235 - yellow * 60),
          255,
        ];
      }
      for (let sy = 0; sy < scale; sy++) {
        for (let sx = 0; sx < scale; sx++) {
          const px = (y * scale + sy) * canvas.width + (x * scale + sx);
          img.data[px * 4] = rgba[0];
          img.data[px * 4 + 1] = rgba[1];
          img.data[px * 4 + 2] = rgba[2];
          img.data[px * 4 + 3] = rgba[3];
        }
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  if (polished) {
    // 抛光高光带
    const grad = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
    grad.addColorStop(0, 'rgba(255,255,255,0.18)');
    grad.addColorStop(0.4, 'rgba(255,255,255,0.02)');
    grad.addColorStop(1, 'rgba(255,255,255,0.12)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
}

export function gridPhysicalSize(domain: GridDomain): { widthMm: number; heightMm: number } {
  return { widthMm: domain.w * domain.cellMm, heightMm: domain.h * domain.cellMm };
}
