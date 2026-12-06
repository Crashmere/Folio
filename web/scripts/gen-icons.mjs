// Generates Folio's favicon.svg, opaque 180x180 apple-touch-icon.png, and favicon.ico
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const publicDir = path.resolve(import.meta.dirname, '../public');
fs.mkdirSync(publicDir, { recursive: true });

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 180">
  <rect width="180" height="180" rx="36" fill="#2F5D50"/>
  <path d="M44 46c0-6.6 5.4-12 12-12h30c12 0 22 6 26 14 4-8 14-14 26-14h10c6.6 0 12 5.4 12 12v86c0 6.6-5.4 12-12 12h-10c-12 0-22 6-26 14-4-8-14-14-26-14H56c-6.6 0-12-5.4-12-12V46z" fill="#FCFBF8" fill-opacity="0.96"/>
  <path d="M90 50v94" stroke="#2F5D50" stroke-width="4.5" stroke-linecap="round"/>
  <path d="M58 64h20M58 80h20M58 96h16M102 64h20M102 80h20M102 96h14" stroke="#2F5D50" stroke-width="4" stroke-linecap="round" opacity="0.65"/>
</svg>
`;
fs.writeFileSync(path.join(publicDir, 'favicon.svg'), svg, 'utf8');

// Pure-JS PNG encoder for an opaque 180x180 icon (and 32x32 for ICO)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function renderIconRGBA(size) {
  const buf = Buffer.alloc(size * size * 4);
  const bg = [0x2f, 0x5d, 0x50, 0xff];
  const fg = [0xfc, 0xfb, 0xf8, 0xff];

  const setPx = (x, y, c) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    buf[i] = c[0];
    buf[i + 1] = c[1];
    buf[i + 2] = c[2];
    buf[i + 3] = c[3];
  };

  // Fill opaque background
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) setPx(x, y, bg);
  }

  // Draw clean open-book silhouette in center
  const padX = Math.round(size * 0.22);
  const padY = Math.round(size * 0.24);
  const w = size - padX * 2;
  const h = size - padY * 2;
  const midX = Math.floor(size / 2);
  const spineW = Math.max(2, Math.round(size * 0.03));

  for (let y = padY; y < padY + h; y++) {
    for (let x = padX; x < padX + w; x++) {
      if (Math.abs(x - midX) <= spineW) continue;
      // Subtle book-page notch at top/bottom center
      const distMid = Math.abs(x - midX);
      const notch = Math.max(0, Math.round((size * 0.04) * Math.max(0, 1 - distMid / (w * 0.25))));
      if (y < padY + notch || y > padY + h - notch) continue;
      setPx(x, y, fg);
    }
  }

  // Subtle horizontal text lines on left & right pages
  const lineH = Math.max(1, Math.round(size * 0.025));
  const lineStarts = [0.36, 0.47, 0.58];
  for (const frac of lineStarts) {
    const ly = Math.round(size * frac);
    for (let y = ly; y < ly + lineH; y++) {
      for (let x = padX + Math.round(w * 0.1); x < midX - Math.round(w * 0.12); x++) setPx(x, y, bg);
      for (let x = midX + Math.round(w * 0.12); x < padX + w - Math.round(w * 0.1); x++) setPx(x, y, bg);
    }
  }

  return buf;
}

function encodePNG(size, rgba) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    raw[y * (1 + size * 4)] = 0; // filter None
    rgba.copy(raw, y * (1 + size * 4) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const png180 = encodePNG(180, renderIconRGBA(180));
fs.writeFileSync(path.join(publicDir, 'apple-touch-icon.png'), png180);

// Wrap 32x32 PNG inside an ICO container
const png32 = encodePNG(32, renderIconRGBA(32));
const icoHeader = Buffer.alloc(6);
icoHeader.writeUInt16LE(0, 0);
icoHeader.writeUInt16LE(1, 2); // ICON
icoHeader.writeUInt16LE(1, 4); // 1 image
const icoEntry = Buffer.alloc(16);
icoEntry[0] = 32;
icoEntry[1] = 32;
icoEntry[2] = 0;
icoEntry[3] = 0;
icoEntry.writeUInt16LE(1, 4);
icoEntry.writeUInt16LE(32, 6);
icoEntry.writeUInt32LE(png32.length, 8);
icoEntry.writeUInt32LE(22, 12);
fs.writeFileSync(path.join(publicDir, 'favicon.ico'), Buffer.concat([icoHeader, icoEntry, png32]));

console.log('Generated favicon.svg, favicon.ico, and 180x180 apple-touch-icon.png');
