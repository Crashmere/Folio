import type { PdfColorMode, PdfViewMode, ReaderSettings } from '../types';

export interface PdfRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PdfPageLocator {
  pageIndex: number;
  yRatio: number;
}

export interface PdfHighlightAnchor {
  pageIndex: number;
  rects: PdfRect[];
}

export interface BookPdfPrefs {
  viewMode?: PdfViewMode;
  zoom?: number;
  marginCrop?: 'off' | 'auto' | 'custom';
  cropPercent?: number;
  separateCover?: boolean;
  rotation?: number;
  colorMode?: PdfColorMode;
  showThumbnails?: boolean;
}

const PDF_LOCATOR_RE = /^pdf:p=(\d+)(?:;y=([0-9.]+))?$/;
const PDF_HIGHLIGHT_RE = /^pdf:p=(\d+);r=(.+)$/;
const BOOK_PREFS_PREFIX = 'folio.pdfPrefs.';

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function fmt4(v: number): string {
  return clamp01(v).toFixed(4).replace(/\.?0+$/, (m) => (m.startsWith('.') ? '' : m)) || '0';
}

export function isPdfLocator(str?: string | null): boolean {
  return typeof str === 'string' && str.startsWith('pdf:p=');
}

export function formatPdfLocator(pageIndex: number, yRatio = 0): string {
  const p = Math.max(0, Math.floor(pageIndex));
  const y = clamp01(yRatio);
  return `pdf:p=${p};y=${y.toFixed(4)}`;
}

export function parsePdfLocator(locator?: string | null): PdfPageLocator | null {
  if (!locator) return null;
  const trimmed = locator.trim();
  const hl = parsePdfHighlightCfi(trimmed);
  if (hl) {
    const first = hl.rects[0];
    return { pageIndex: hl.pageIndex, yRatio: first ? clamp01(first.y1) : 0 };
  }
  const m = PDF_LOCATOR_RE.exec(trimmed);
  if (!m) return null;
  const pageIndex = Number.parseInt(m[1], 10);
  if (!Number.isFinite(pageIndex) || pageIndex < 0) return null;
  const yRatio = m[2] != null ? clamp01(Number.parseFloat(m[2])) : 0;
  return { pageIndex, yRatio };
}

export function mergePdfHighlightRects(rawRects: PdfRect[]): PdfRect[] {
  const normalized: PdfRect[] = [];
  for (const r of rawRects) {
    const x1 = clamp01(Math.min(r.x1, r.x2));
    const x2 = clamp01(Math.max(r.x1, r.x2));
    const y1 = clamp01(Math.min(r.y1, r.y2));
    const y2 = clamp01(Math.max(r.y1, r.y2));
    if (x2 - x1 < 0.0015 || y2 - y1 < 0.0015) continue;
    normalized.push({ x1, y1, x2, y2 });
  }
  if (normalized.length <= 1) return normalized;

  // Sort roughly top-to-bottom then left-to-right.
  normalized.sort((a, b) => {
    const midA = (a.y1 + a.y2) / 2;
    const midB = (b.y1 + b.y2) / 2;
    const minH = Math.min(a.y2 - a.y1, b.y2 - b.y1);
    if (Math.abs(midA - midB) > minH * 0.45) {
      return a.y1 - b.y1;
    }
    return a.x1 - b.x1;
  });

  const merged: PdfRect[] = [];
  for (const cur of normalized) {
    const prev = merged[merged.length - 1];
    if (!prev) {
      merged.push({ ...cur });
      continue;
    }
    const overlapY = Math.min(prev.y2, cur.y2) - Math.max(prev.y1, cur.y1);
    const minH = Math.min(prev.y2 - prev.y1, cur.y2 - cur.y1);
    const sameLine = minH > 0 && overlapY / minH >= 0.52;
    const horizGap = cur.x1 - prev.x2;
    if (sameLine && horizGap <= 0.018 && cur.x2 >= prev.x1 - 0.005) {
      prev.x1 = Math.min(prev.x1, cur.x1);
      prev.y1 = Math.min(prev.y1, cur.y1);
      prev.x2 = Math.max(prev.x2, cur.x2);
      prev.y2 = Math.max(prev.y2, cur.y2);
    } else {
      merged.push({ ...cur });
    }
  }
  return merged.slice(0, 64);
}

export function formatPdfHighlightCfi(pageIndex: number, rects: PdfRect[]): string {
  const p = Math.max(0, Math.floor(pageIndex));
  const merged = mergePdfHighlightRects(rects);
  if (merged.length === 0) {
    return formatPdfLocator(p, 0);
  }
  const encoded = merged
    .map((r) => `${fmt4(r.x1)},${fmt4(r.y1)},${fmt4(r.x2)},${fmt4(r.y2)}`)
    .join('|');
  return `pdf:p=${p};r=${encoded}`;
}

export function parsePdfHighlightCfi(cfi?: string | null): PdfHighlightAnchor | null {
  if (!cfi) return null;
  const m = PDF_HIGHLIGHT_RE.exec(cfi.trim());
  if (!m) return null;
  const pageIndex = Number.parseInt(m[1], 10);
  if (!Number.isFinite(pageIndex) || pageIndex < 0) return null;
  const parts = m[2].split('|');
  const rects: PdfRect[] = [];
  for (const part of parts) {
    const nums = part.split(',').map((s) => Number.parseFloat(s));
    if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n))) continue;
    const x1 = clamp01(Math.min(nums[0], nums[2]));
    const x2 = clamp01(Math.max(nums[0], nums[2]));
    const y1 = clamp01(Math.min(nums[1], nums[3]));
    const y2 = clamp01(Math.max(nums[1], nums[3]));
    if (x2 - x1 > 0 && y2 - y1 > 0) {
      rects.push({ x1, y1, x2, y2 });
    }
  }
  if (rects.length === 0) return null;
  return { pageIndex, rects };
}

export function comparePdfLocators(a?: string, b?: string): number | null {
  if (!isPdfLocator(a) && !isPdfLocator(b)) return null;
  const pa = parsePdfHighlightCfi(a);
  const pb = parsePdfHighlightCfi(b);
  const la = pa
    ? { pageIndex: pa.pageIndex, y: pa.rects[0]?.y1 ?? 0, x: pa.rects[0]?.x1 ?? 0 }
    : (() => {
        const loc = parsePdfLocator(a);
        return loc ? { pageIndex: loc.pageIndex, y: loc.yRatio, x: 0 } : null;
      })();
  const lb = pb
    ? { pageIndex: pb.pageIndex, y: pb.rects[0]?.y1 ?? 0, x: pb.rects[0]?.x1 ?? 0 }
    : (() => {
        const loc = parsePdfLocator(b);
        return loc ? { pageIndex: loc.pageIndex, y: loc.yRatio, x: 0 } : null;
      })();
  if (!la || !lb) return null;
  if (la.pageIndex !== lb.pageIndex) return la.pageIndex - lb.pageIndex;
  if (Math.abs(la.y - lb.y) > 0.004) return la.y - lb.y;
  if (Math.abs(la.x - lb.x) > 0.004) return la.x - lb.x;
  return 0;
}

export function resolvePdfColorMode(
  settings: Pick<ReaderSettings, 'pdfColorMode' | 'pdfInvertDark'>,
  paletteIsDark: boolean
): PdfColorMode {
  if (settings.pdfColorMode === 'original' || settings.pdfColorMode === 'tint' || settings.pdfColorMode === 'dark-invert') {
    if (settings.pdfColorMode === 'dark-invert' && !paletteIsDark) {
      return 'original';
    }
    return settings.pdfColorMode;
  }
  if (paletteIsDark && settings.pdfInvertDark) {
    return 'dark-invert';
  }
  return 'original';
}

export function loadBookPdfPrefs(bookId: string): BookPdfPrefs {
  try {
    const raw = window.localStorage.getItem(`${BOOK_PREFS_PREFIX}${bookId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as BookPdfPrefs;
  } catch {
    return {};
  }
}

export function saveBookPdfPrefs(bookId: string, patch: BookPdfPrefs): void {
  try {
    const cur = loadBookPdfPrefs(bookId);
    const merged: BookPdfPrefs = { ...cur, ...patch };
    window.localStorage.setItem(`${BOOK_PREFS_PREFIX}${bookId}`, JSON.stringify(merged));
  } catch {
    // ignore storage quota failures
  }
}
