// Generates the PWA icons (public/icons/*.png) from the favicon.svg geometry. No dependencies:
// a tiny supersampled rasteriser + PNG encoder (zlib). Run: `npm run gen:icons`.
import { deflateSync, crc32 } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BG = [11, 11, 15];
const AMBER = [232, 163, 61];
const WHITE = [242, 242, 245];

const HEX = [[32, 12], [47, 20.7], [47, 38], [32, 46.7], [17, 38], [17, 20.7]];

const distSeg = (px, py, [ax, ay], [bx, by]) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};
const inHexStroke = (x, y) => HEX.some((a, i) => distSeg(x, y, a, HEX[(i + 1) % HEX.length]) <= 2);
const inDot = (x, y) => Math.hypot(x - 32, y - 29.3) <= 4.5;
const inRoundRect = (x, y, x0, y0, w, h, r) => {
  const cx = Math.min(Math.max(x, x0 + r), x0 + w - r);
  const cy = Math.min(Math.max(y, y0 + r), y0 + h - r);
  return x >= x0 && x <= x0 + w && y >= y0 && y <= y0 + h && Math.hypot(x - cx, y - cy) <= r;
};

/** kind: 'any' (rounded tile, transparent corners) | 'full' (opaque full bleed: maskable / apple-touch). */
function render(size, kind, markScale) {
  const SS = 4;
  const buf = Buffer.alloc(size * size * 4);
  const unit = 64 / size;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = (px + (sx + 0.5) / SS) * unit;
          const y = (py + (sy + 0.5) / SS) * unit;
          let col = null, alpha = 0;
          if (kind === 'full' || inRoundRect(x, y, 0, 0, 64, 64, 14)) { col = BG; alpha = 1; }
          // mark, scaled about the centre
          const mx = (x - 32) / markScale + 32, my = (y - 32) / markScale + 32;
          if (inHexStroke(mx, my) || inDot(mx, my)) { col = AMBER; alpha = 1; }
          else if (inRoundRect(mx, my, 22, 51, 20, 3.5, 1.75)) {
            col = col ? col.map((c, i) => Math.round(c * 0.15 + WHITE[i] * 0.85)) : WHITE; alpha = col === WHITE ? 0.85 : 1;
          }
          if (col) { r += col[0] * alpha; g += col[1] * alpha; b += col[2] * alpha; a += alpha; }
        }
      }
      const n = SS * SS, o = (py * size + px) * 4;
      buf[o] = a ? Math.round(r / a) : 0;
      buf[o + 1] = a ? Math.round(g / a) : 0;
      buf[o + 2] = a ? Math.round(b / a) : 0;
      buf[o + 3] = Math.round((a / n) * 255);
    }
  }
  return buf;
}

function png(size, rgba) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const out = join(import.meta.dirname, '..', 'public', 'icons');
mkdirSync(out, { recursive: true });
const icons = [
  ['icon-192.png', 192, 'any', 1],
  ['icon-512.png', 512, 'any', 1],
  ['icon-maskable-512.png', 512, 'full', 0.88], // keeps the mark inside the 80 % safe zone
  ['apple-touch-icon.png', 180, 'full', 0.95],
];
for (const [name, size, kind, scale] of icons) {
  writeFileSync(join(out, name), png(size, render(size, kind, scale)));
  console.log('wrote', name);
}
