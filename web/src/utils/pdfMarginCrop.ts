import type { PdfPageProxy } from './pdfTransport';

export interface PdfCropInsets {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const ZERO_CROP_INSETS: PdfCropInsets = {
  left: 0,
  top: 0,
  right: 0,
  bottom: 0,
};

export function getManualCropInsets(cropPercent: number): PdfCropInsets {
  const pct = Math.max(0, Math.min(24, Number.isFinite(cropPercent) ? cropPercent : 0));
  const horiz = pct / 100;
  const vert = Math.min(0.22, (pct * 0.85) / 100);
  return { left: horiz, top: vert, right: horiz, bottom: vert };
}

export function hasCropInsets(c?: PdfCropInsets | null): boolean {
  if (!c) return false;
  return c.left > 0.002 || c.top > 0.002 || c.right > 0.002 || c.bottom > 0.002;
}

/**
 * Compute normalized whitespace crop insets for a PDF page in display space
 * (matching the given extra rotation). Uses a lightweight ~220px offscreen
 * canvas scan with scanner-speck resistance and a 2% visual breathing margin.
 */
export async function detectPageCropInsets(
  page: PdfPageProxy,
  rotation: number
): Promise<PdfCropInsets> {
  const baseViewport = page.getViewport({ scale: 1, rotation: (page.rotate + rotation) % 360 });
  if (baseViewport.width <= 0 || baseViewport.height <= 0) {
    return ZERO_CROP_INSETS;
  }

  const targetW = 220;
  const scale = Math.min(1, targetW / baseViewport.width);
  const vp = page.getViewport({ scale, rotation: (page.rotate + rotation) % 360 });
  const w = Math.max(16, Math.round(vp.width));
  const h = Math.max(16, Math.round(vp.height));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return ZERO_CROP_INSETS;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  const task = page.render({
    canvas,
    viewport: vp,
    annotationMode: 0,
  });

  try {
    await task.promise;
    const img = ctx.getImageData(0, 0, w, h);
    const data = img.data;

    // Require at least 2 dark pixels (or 0.25% of scan line) to ignore 1px scan dust.
    const rowDarkThreshold = Math.max(2, Math.round(w * 0.003));
    const colDarkThreshold = Math.max(2, Math.round(h * 0.003));
    const lumCutoff = 244;

    const isDarkAt = (x: number, y: number): boolean => {
      const idx = (y * w + x) * 4;
      const a = data[idx + 3];
      if (a < 16) return false;
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      return lum < lumCutoff;
    };

    let minY = 0;
    let foundTop = false;
    for (let y = 0; y < h; y++) {
      let dark = 0;
      for (let x = 0; x < w; x++) {
        if (isDarkAt(x, y)) {
          dark++;
          if (dark >= rowDarkThreshold) {
            minY = y;
            foundTop = true;
            break;
          }
        }
      }
      if (foundTop) break;
    }
    if (!foundTop) return ZERO_CROP_INSETS;

    let maxY = h - 1;
    for (let y = h - 1; y >= minY; y--) {
      let dark = 0;
      for (let x = 0; x < w; x++) {
        if (isDarkAt(x, y)) {
          dark++;
          if (dark >= rowDarkThreshold) {
            maxY = y;
            break;
          }
        }
      }
      if (maxY !== h - 1 || dark >= rowDarkThreshold) {
        maxY = y;
        break;
      }
    }

    let minX = 0;
    for (let x = 0; x < w; x++) {
      let dark = 0;
      for (let y = minY; y <= maxY; y++) {
        if (isDarkAt(x, y)) {
          dark++;
          if (dark >= colDarkThreshold) {
            minX = x;
            break;
          }
        }
      }
      if (dark >= colDarkThreshold) {
        minX = x;
        break;
      }
    }

    let maxX = w - 1;
    for (let x = w - 1; x >= minX; x--) {
      let dark = 0;
      for (let y = minY; y <= maxY; y++) {
        if (isDarkAt(x, y)) {
          dark++;
          if (dark >= colDarkThreshold) {
            maxX = x;
            break;
          }
        }
      }
      if (dark >= colDarkThreshold) {
        maxX = x;
        break;
      }
    }

    const padX = 0.022;
    const padY = 0.02;
    const left = Math.max(0, Math.min(0.28, minX / w - padX));
    const right = Math.max(0, Math.min(0.28, (w - 1 - maxX) / w - padX));
    const top = Math.max(0, Math.min(0.26, minY / h - padY));
    const bottom = Math.max(0, Math.min(0.26, (h - 1 - maxY) / h - padY));

    // Guard against collapsing nearly-blank / sparse title pages.
    if (1 - left - right < 0.48 || 1 - top - bottom < 0.48) {
      return ZERO_CROP_INSETS;
    }
    return { left, top, right, bottom };
  } catch {
    return ZERO_CROP_INSETS;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
