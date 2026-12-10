import React, {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Lock } from 'lucide-react';
import type {
  Book,
  Highlight,
  PdfColorMode,
  PdfViewMode,
  TocItem,
} from '../types';
import type { AppleThemePalette } from '../themePresets';
import { getHighlightColorSpec } from '../utils/noteHelpers';
import {
  formatPdfHighlightCfi,
  mergePdfHighlightRects,
  parsePdfHighlightCfi,
  type PdfRect,
} from '../utils/pdfLocator';
import {
  detectPageCropInsets,
  getManualCropInsets,
  hasCropInsets,
  ZERO_CROP_INSETS,
  type PdfCropInsets,
} from '../utils/pdfMarginCrop';
import {
  openPdfDocument,
  type OpenedPdfHandle,
  type PdfDocumentProxy,
  type PdfJsModule,
  type PdfPageProxy,
} from '../utils/pdfTransport';

export interface PdfTextSelectionEvent {
  anchorX: number;
  aboveAnchorX: number;
  belowAnchorX: number;
  selTop: number;
  selBottom: number;
  pointerY: number;
  text: string;
  pageIndex: number;
  cfi: string;
}

export interface PdfHighlightClickEvent {
  highlightId: string;
  anchorX: number;
  aboveAnchorX: number;
  belowAnchorX: number;
  selTop: number;
  selBottom: number;
  pointerY: number;
}

export interface PdfClientSearchHit {
  chapterIndex: number;
  title: string;
  pageNumber: number;
  snippet: string;
}

export interface PdfReaderStageHandle {
  goToPage: (pageIndex: number, yRatio?: number, behavior?: ScrollBehavior) => void;
  nextPage: () => void;
  prevPage: () => void;
  scrollByDelta: (deltaY: number) => void;
  highlightSearchTerm: (pageIndex: number, query: string) => void;
  clearSearchHighlight: () => void;
  searchDocument: (
    query: string,
    range: { fromChapter?: number; toChapter?: number } | undefined,
    signal: AbortSignal,
    onPartial?: (hits: PdfClientSearchHit[]) => void
  ) => Promise<PdfClientSearchHit[]>;
  getPageExcerpt: (pageIndex: number) => Promise<string>;
}

interface PdfReaderStageProps {
  book: Book;
  palette: AppleThemePalette;
  viewMode: PdfViewMode;
  zoom: number;
  marginCrop: 'off' | 'auto' | 'custom';
  cropPercent: number;
  separateCover: boolean;
  rotation: number;
  colorMode: PdfColorMode;
  showThumbnails: boolean;
  viewportWidth: number;
  highlights: Highlight[];
  flashingCfi: string | null;
  initialPageIndex: number;
  initialYRatio: number;
  openAttempt: number;
  onDocumentReady: (info: {
    pageCount: number;
    outline: TocItem[];
    pageLabels: string[] | null;
    scannedLikely: boolean;
  }) => void;
  onDocumentStateChange: (state: 'loading' | 'ready' | 'error', errorMessage?: string) => void;
  onLocationChange: (loc: {
    pageIndex: number;
    yRatio: number;
    percent: number;
  }) => void;
  onSelectText: (sel: PdfTextSelectionEvent) => void;
  onClickHighlight: (hit: PdfHighlightClickEvent) => void;
  onInternalLink: (target: { pageIndex: number; yRatio: number }) => void;
  onStageTap: (relX: number) => void;
  onClearFloatingUi: () => void;
  onZoomChange: (nextZoom: number) => void;
}

interface PageBaseDims {
  width: number;
  height: number;
}

interface PdfLinkHotspot {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
  url?: string;
  dest?: string | unknown[];
  title?: string;
}

const IS_IOS_LIKE =
  typeof navigator !== 'undefined' &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

function clampPage(idx: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(total - 1, Math.floor(idx)));
}

function normalizeRotation(rot: number): number {
  const n = ((Math.round(rot / 90) * 90) % 360 + 360) % 360;
  return n;
}

function isSafeExternalUrl(raw?: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const u = new URL(raw, window.location.origin);
    if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:') {
      return u.toString();
    }
  } catch {
    // ignore invalid URLs
  }
  return null;
}

async function resolveDestTarget(
  doc: PdfDocumentProxy,
  dest: string | unknown[] | null | undefined
): Promise<{ pageIndex: number; yRatio: number } | null> {
  if (!dest) return null;
  try {
    const resolved = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(resolved) || resolved.length === 0) return null;
    const ref = resolved[0];
    let pageIndex = -1;
    if (typeof ref === 'number') {
      pageIndex = ref;
    } else if (ref && typeof ref === 'object') {
      pageIndex = await doc.getPageIndex(ref as never);
    }
    if (pageIndex < 0 || pageIndex >= doc.numPages) return null;

    let yRatio = 0;
    const fitType = (resolved[1] as { name?: string } | undefined)?.name;
    let pdfTop: number | null = null;
    if (fitType === 'XYZ' && typeof resolved[3] === 'number') {
      pdfTop = resolved[3];
    } else if ((fitType === 'FitH' || fitType === 'FitBH') && typeof resolved[2] === 'number') {
      pdfTop = resolved[2];
    }
    if (pdfTop !== null && Number.isFinite(pdfTop)) {
      try {
        const page = await doc.getPage(pageIndex + 1);
        const vp = page.getViewport({ scale: 1 });
        const [, vy] = vp.convertToViewportPoint(0, pdfTop);
        if (vp.height > 0 && Number.isFinite(vy)) {
          yRatio = Math.max(0, Math.min(0.95, vy / vp.height));
        }
      } catch {
        // fallback to top of page
      }
    }
    return { pageIndex, yRatio };
  } catch {
    return null;
  }
}

async function extractClientOutline(doc: PdfDocumentProxy): Promise<TocItem[]> {
  try {
    const outline = await doc.getOutline();
    if (!Array.isArray(outline) || outline.length === 0) return [];
    const items: TocItem[] = [];
    const walk = async (nodes: typeof outline, depth: number) => {
      for (const node of nodes) {
        if (items.length >= 2000) return;
        const title = (node.title ?? '').replace(/\s+/g, ' ').trim();
        let pageIndex = -1;
        let yRatio = 0;
        if (node.dest) {
          const resolved = await resolveDestTarget(doc, node.dest);
          if (resolved) {
            pageIndex = resolved.pageIndex;
            yRatio = resolved.yRatio;
          }
        }
        if (title && pageIndex >= 0) {
          items.push({
            index: pageIndex,
            title,
            depth,
            href: `pdf:p=${pageIndex};y=${yRatio.toFixed(4)}`,
            kind: depth === 0 ? 'chapter' : 'chapter',
          });
        }
        if (Array.isArray(node.items) && node.items.length > 0) {
          await walk(node.items, Math.min(depth + 1, 5));
        }
      }
    };
    await walk(outline, 0);
    return items;
  } catch {
    return [];
  }
}

function getSquigglySvgDataUri(strokeColor: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="4" viewBox="0 0 8 4"><path d="M0 3 Q2 0 4 3 T8 3" fill="none" stroke="${strokeColor}" stroke-width="1.35" stroke-linecap="round"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

const PDF_SPREAD_GAP = 16;

function computeSpreadIndices(
  pageIndex: number,
  pageCount: number,
  viewMode: PdfViewMode,
  separateCover: boolean,
  viewportWidth: number
): number[] {
  if (pageCount <= 0) return [0];
  const clamped = clampPage(pageIndex, pageCount);
  if (viewMode !== 'dual' || viewportWidth < 960) return [clamped];
  if (separateCover && clamped === 0) return [0];
  const start = separateCover
    ? clamped % 2 === 1
      ? clamped
      : clamped - 1
    : clamped - (clamped % 2);
  const safeStart = Math.max(0, start);
  const pair = [safeStart];
  if (safeStart + 1 < pageCount) pair.push(safeStart + 1);
  return pair;
}

interface PdfPageSlotProps {
  doc: PdfDocumentProxy;
  pdfjs: PdfJsModule;
  pageIndex: number;
  pageLabel?: string;
  baseDims: PageBaseDims;
  cropInsets: PdfCropInsets;
  croppedW: number;
  croppedH: number;
  fullW: number;
  fullH: number;
  fullScale: number;
  renderScale: number;
  rotation: number;
  colorMode: PdfColorMode;
  palette: AppleThemePalette;
  isMobileBudget: boolean;
  shouldRender: boolean;
  highlights: Highlight[];
  flashingCfi: string | null;
  searchQuery: string | null;
  onBaseDims: (pageIndex: number, dims: PageBaseDims) => void;
  onDetectedCrop?: (pageIndex: number, crop: PdfCropInsets) => void;
  wantAutoCrop: boolean;
  onSelectText: (sel: PdfTextSelectionEvent) => void;
  onClickHighlight: (hit: PdfHighlightClickEvent) => void;
  onInternalLink: (target: { pageIndex: number; yRatio: number }) => void;
}

const PdfPageSlot = React.memo(function PdfPageSlot({
  doc,
  pdfjs,
  pageIndex,
  pageLabel,
  baseDims,
  cropInsets,
  croppedW,
  croppedH,
  fullW,
  fullH,
  fullScale,
  renderScale,
  rotation,
  colorMode,
  palette,
  isMobileBudget,
  shouldRender,
  highlights,
  flashingCfi,
  searchQuery,
  onBaseDims,
  onDetectedCrop,
  wantAutoCrop,
  onSelectText,
  onClickHighlight,
  onInternalLink,
}: PdfPageSlotProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [rendered, setRendered] = useState(false);
  const [links, setLinks] = useState<PdfLinkHotspot[]>([]);
  const [textLayerVersion, setTextLayerVersion] = useState(0);
  const lastDimsKeyRef = useRef<string>('');
  const autoCroppedKeyRef = useRef<string>('');

  // Render canvas, TextLayer, and link hotspots when active
  useEffect(() => {
    if (!shouldRender) {
      setRendered(false);
      setLinks([]);
      const cv = canvasRef.current;
      if (cv) {
        cv.width = 0;
        cv.height = 0;
      }
      if (textLayerRef.current) {
        textLayerRef.current.innerHTML = '';
      }
      return;
    }

    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<unknown> } | null = null;
    let textLayerInstance: { cancel: () => void; render: () => Promise<unknown> } | null = null;
    let pageProxy: PdfPageProxy | null = null;

    const run = async () => {
      try {
        pageProxy = await doc.getPage(pageIndex + 1);
        if (cancelled) return;

        const effectiveRot = (pageProxy.rotate + rotation) % 360;
        const unitVp = pageProxy.getViewport({ scale: 1, rotation: effectiveRot });
        const dimsKey = `${Math.round(unitVp.width)}x${Math.round(unitVp.height)}@${effectiveRot}`;
        if (dimsKey !== lastDimsKeyRef.current) {
          lastDimsKeyRef.current = dimsKey;
          if (
            Math.abs(unitVp.width - baseDims.width) > 1 ||
            Math.abs(unitVp.height - baseDims.height) > 1
          ) {
            onBaseDims(pageIndex, { width: unitVp.width, height: unitVp.height });
          }
        }

        // Auto margin crop detection if requested and not yet cached for this rotation
        const cropKey = `${pageIndex}@${rotation}`;
        if (wantAutoCrop && onDetectedCrop && autoCroppedKeyRef.current !== cropKey) {
          autoCroppedKeyRef.current = cropKey;
          void detectPageCropInsets(pageProxy, rotation).then((insets) => {
            if (!cancelled) onDetectedCrop(pageIndex, insets);
          });
        }

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        // Pixel budget guardrail for HiDPI & iOS WebKit
        const rawDpr = Math.min(window.devicePixelRatio || 1, isMobileBudget ? 2 : 2.5);
        const targetCssW = Math.max(1, unitVp.width * renderScale);
        const targetCssH = Math.max(1, unitVp.height * renderScale);
        const maxPixels = isMobileBudget ? 4_000_000 : 12_000_000;
        const rawPixels = targetCssW * rawDpr * (targetCssH * rawDpr);
        const dprScale =
          rawPixels > maxPixels ? rawDpr * Math.sqrt(maxPixels / rawPixels) : rawDpr;

        const backingW = Math.max(1, Math.floor(targetCssW * dprScale));
        const backingH = Math.max(1, Math.floor(targetCssH * dprScale));
        canvas.width = backingW;
        canvas.height = backingH;

        const vp = pageProxy.getViewport({ scale: renderScale, rotation: effectiveRot });
        const transform = dprScale !== 1 ? [dprScale, 0, 0, dprScale, 0, 0] : undefined;

        renderTask = pageProxy.render({
          canvas,
          viewport: vp,
          transform,
        });
        await renderTask.promise;
        if (cancelled) return;
        setRendered(true);

        // TextLayer for crisp selectable text + search hits
        const textDiv = textLayerRef.current;
        if (textDiv && !cancelled) {
          textDiv.innerHTML = '';
          const textContentSource = pageProxy.streamTextContent({
            includeMarkedContent: false,
          });
          textLayerInstance = new pdfjs.TextLayer({
            textContentSource,
            container: textDiv,
            viewport: vp,
          });
          await textLayerInstance.render();
          if (!cancelled) {
            setTextLayerVersion((v) => v + 1);
          }
        }

        // Safe link annotations (internal destinations + http/https/mailto)
        const annots = await pageProxy.getAnnotations({ intent: 'display' });
        if (!cancelled && Array.isArray(annots)) {
          const hotspots: PdfLinkHotspot[] = [];
          const vp1 = unitVp;
          for (let i = 0; i < annots.length; i++) {
            const ann = annots[i];
            if (!ann || ann.subtype !== 'Link' || !Array.isArray(ann.rect) || ann.rect.length !== 4) {
              continue;
            }
            const rect = vp1.convertToViewportRectangle(ann.rect);
            const x1 = Math.min(rect[0], rect[2]);
            const x2 = Math.max(rect[0], rect[2]);
            const y1 = Math.min(rect[1], rect[3]);
            const y2 = Math.max(rect[1], rect[3]);
            const safeUrl = isSafeExternalUrl(ann.url || ann.unsafeUrl);
            if (!safeUrl && !ann.dest) continue;
            hotspots.push({
              id: `${pageIndex}-${i}`,
              left: (x1 / vp1.width) * 100,
              top: (y1 / vp1.height) * 100,
              width: ((x2 - x1) / vp1.width) * 100,
              height: ((y2 - y1) / vp1.height) * 100,
              url: safeUrl ?? undefined,
              dest: ann.dest,
              title: safeUrl ?? '跳转至页内目标',
            });
          }
          setLinks(hotspots);
        }
      } catch (err) {
        const name = (err as { name?: string })?.name;
        if (name !== 'RenderingCancelledException' && name !== 'AbortException' && !cancelled) {
          // keep graceful fallback
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        // ignore
      }
      try {
        textLayerInstance?.cancel();
      } catch {
        // ignore
      }
    };
  }, [
    doc,
    pdfjs,
    pageIndex,
    renderScale,
    rotation,
    shouldRender,
    isMobileBudget,
    wantAutoCrop,
    onBaseDims,
    onDetectedCrop,
    baseDims.width,
    baseDims.height,
  ]);

  // Apply search term highlighting inside TextLayer spans
  useEffect(() => {
    const textDiv = textLayerRef.current;
    if (!textDiv) return;
    // Remove previous search highlights
    const prev = textDiv.querySelectorAll('.pdf-search-span');
    prev.forEach((el) => el.classList.remove('pdf-search-span', 'is-primary'));

    const q = searchQuery?.trim().toLowerCase();
    if (!q || q.length === 0) return;

    const spans = Array.from(textDiv.querySelectorAll<HTMLSpanElement>('span'));
    let firstMatch: HTMLSpanElement | null = null;

    // Pass 1: single-span matches
    for (const sp of spans) {
      const txt = (sp.textContent ?? '').toLowerCase();
      if (txt && txt.includes(q)) {
        sp.classList.add('pdf-search-span');
        if (!firstMatch) {
          firstMatch = sp;
          sp.classList.add('is-primary');
        }
      }
    }

    // Pass 2: cross-span matches (common in CJK PDFs where characters are split across spans)
    if (!firstMatch && spans.length > 0) {
      let combined = '';
      const boundaries: Array<{ span: HTMLSpanElement; start: number; end: number }> = [];
      for (const sp of spans) {
        const txt = sp.textContent ?? '';
        const start = combined.length;
        combined += txt;
        boundaries.push({ span: sp, start, end: combined.length });
      }
      const lowerCombined = combined.toLowerCase();
      let from = 0;
      let hitCount = 0;
      while (from < lowerCombined.length && hitCount < 24) {
        const idx = lowerCombined.indexOf(q, from);
        if (idx === -1) break;
        const end = idx + q.length;
        for (const b of boundaries) {
          if (b.end > idx && b.start < end) {
            b.span.classList.add('pdf-search-span');
            if (!firstMatch) {
              firstMatch = b.span;
              b.span.classList.add('is-primary');
            }
          }
        }
        from = end;
        hitCount++;
      }
    }

    if (firstMatch) {
      firstMatch.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [searchQuery, textLayerVersion]);

  const handleMouseUp = useCallback(
    (e: React.MouseEvent) => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
      const text = sel.toString().replace(/\s+/g, ' ').trim();
      if (!text) return;

      const textDiv = textLayerRef.current;
      const inner = innerRef.current;
      if (!textDiv || !inner) return;

      const range = sel.getRangeAt(0);
      if (!textDiv.contains(range.commonAncestorContainer)) return;

      const innerRect = inner.getBoundingClientRect();
      if (innerRect.width <= 0 || innerRect.height <= 0) return;

      const clientRects = Array.from(range.getClientRects()).filter(
        (r) => r.width >= 1.5 && r.height >= 2
      );
      if (clientRects.length === 0) return;

      const normRects: PdfRect[] = clientRects.map((r) => ({
        x1: (r.left - innerRect.left) / innerRect.width,
        y1: (r.top - innerRect.top) / innerRect.height,
        x2: (r.right - innerRect.left) / innerRect.width,
        y2: (r.bottom - innerRect.top) / innerRect.height,
      }));
      const merged = mergePdfHighlightRects(normRects);
      if (merged.length === 0) return;

      const bounding = range.getBoundingClientRect();
      const firstRect = clientRects[0];
      const lastRect = clientRects[clientRects.length - 1];
      const cfi = formatPdfHighlightCfi(pageIndex, merged);

      onSelectText({
        anchorX: bounding.left + bounding.width / 2,
        aboveAnchorX: firstRect.left + firstRect.width / 2,
        belowAnchorX: lastRect.left + lastRect.width / 2,
        selTop: bounding.top,
        selBottom: bounding.bottom,
        pointerY: e.clientY,
        text,
        pageIndex,
        cfi,
      });
    },
    [pageIndex, onSelectText]
  );

  // Resolve highlights that belong to this page
  const pageHighlights = useMemo(() => {
    const out: Array<{ hl: Highlight; rects: PdfRect[] }> = [];
    for (const hl of highlights) {
      const parsed = parsePdfHighlightCfi(hl.cfi);
      if (parsed && parsed.pageIndex === pageIndex) {
        out.push({ hl, rects: parsed.rects });
      }
    }
    return out;
  }, [highlights, pageIndex]);

  const handleTextLayerClick = useCallback(
    (e: React.MouseEvent) => {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
      if (pageHighlights.length === 0) return;
      const inner = innerRef.current;
      if (!inner) return;
      const innerRect = inner.getBoundingClientRect();
      if (innerRect.width <= 0 || innerRect.height <= 0) return;
      const nx = (e.clientX - innerRect.left) / innerRect.width;
      const ny = (e.clientY - innerRect.top) / innerRect.height;

      for (let i = pageHighlights.length - 1; i >= 0; i--) {
        const { hl, rects } = pageHighlights[i];
        for (const r of rects) {
          if (nx >= r.x1 - 0.004 && nx <= r.x2 + 0.004 && ny >= r.y1 - 0.006 && ny <= r.y2 + 0.006) {
            e.stopPropagation();
            const topPx = innerRect.top + r.y1 * innerRect.height;
            const bottomPx = innerRect.top + r.y2 * innerRect.height;
            const centerX = innerRect.left + ((r.x1 + r.x2) / 2) * innerRect.width;
            onClickHighlight({
              highlightId: hl.id,
              anchorX: centerX,
              aboveAnchorX: centerX,
              belowAnchorX: centerX,
              selTop: topPx,
              selBottom: bottomPx,
              pointerY: e.clientY,
            });
            return;
          }
        }
      }
    },
    [pageHighlights, onClickHighlight]
  );

  const filterClass =
    colorMode === 'dark-invert'
      ? 'is-dark-invert'
      : colorMode === 'tint'
        ? 'is-tint'
        : 'is-original';

  return (
    <div
      className="pdf-page-frame"
      data-pdf-page={pageIndex}
      style={{
        width: croppedW,
        height: croppedH,
        background:
          colorMode === 'dark-invert'
            ? '#161618'
            : colorMode === 'tint'
              ? palette.isDark
                ? '#c8c2b6'
                : palette.bg
              : '#ffffff',
      }}
    >
      <div
        ref={innerRef}
        className="pdf-page-inner"
        style={
          {
            width: fullW,
            height: fullH,
            left: -cropInsets.left * fullW,
            top: -cropInsets.top * fullH,
            '--scale-factor': fullScale,
            '--user-unit': 1,
            '--total-scale-factor': fullScale,
            '--scale-round-x': '1px',
            '--scale-round-y': '1px',
          } as React.CSSProperties
        }
      >
        {/* Layer 1: Canvas inside isolated color-filter wrapper */}
        <div className={`pdf-canvas-filter-wrap ${filterClass}`}>
          <canvas
            ref={canvasRef}
            className={`pdf-page-canvas ${rendered ? 'is-ready' : ''}`}
          />
          {!rendered && (
            <div className="pdf-page-placeholder" aria-hidden="true">
              <span>{pageLabel ? `P.${pageLabel}` : `第 ${pageIndex + 1} 页`}</span>
            </div>
          )}
        </div>

        {/* Layer 2: Highlights (OUTSIDE color filter so highlight colors stay crisp & true) */}
        {pageHighlights.length > 0 && (
          <div
            className={`pdf-highlight-layer ${palette.isDark && colorMode === 'dark-invert' ? 'is-dark-surface' : ''}`}
          >
            {pageHighlights.map(({ hl, rects }) => {
              const spec = getHighlightColorSpec(hl.color);
              const isFlashing = Boolean(flashingCfi && hl.cfi === flashingCfi);
              const isDarkSurface = palette.isDark && colorMode === 'dark-invert';
              const bgColor = isDarkSurface ? spec.overlayDark : spec.overlayLight;
              const strokeColor = isDarkSurface ? spec.strokeDark : spec.strokeLight;

              return rects.map((r, rIdx) => {
                const style: React.CSSProperties = {
                  left: `${r.x1 * 100}%`,
                  top: `${r.y1 * 100}%`,
                  width: `${(r.x2 - r.x1) * 100}%`,
                  height: `${(r.y2 - r.y1) * 100}%`,
                };
                if (hl.style === 'underline') {
                  style.borderBottom = `2px solid ${strokeColor}`;
                } else if (hl.style === 'squiggly') {
                  style.backgroundImage = getSquigglySvgDataUri(strokeColor);
                  style.backgroundRepeat = 'repeat-x';
                  style.backgroundPosition = 'left bottom';
                  style.backgroundSize = '8px 4px';
                } else {
                  style.backgroundColor = bgColor;
                }

                return (
                  <div
                    key={`${hl.id}-${rIdx}`}
                    className={`pdf-hl-rect is-${hl.style} ${isFlashing ? 'is-flashing' : ''}`}
                    style={style}
                    aria-hidden="true"
                  />
                );
              });
            })}
          </div>
        )}

        {/* Layer 3: TextLayer (selectable text & search match highlights) */}
        <div
          ref={textLayerRef}
          className="textLayer pdf-text-layer"
          onMouseUp={handleMouseUp}
          onClick={handleTextLayerClick}
          onTouchEnd={() => {
            // Mobile touch selection settles slightly after touchend
            window.setTimeout(() => {
              const sel = window.getSelection();
              if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
              const text = sel.toString().replace(/\s+/g, ' ').trim();
              if (!text) return;
              const textDiv = textLayerRef.current;
              const inner = innerRef.current;
              if (!textDiv || !inner) return;
              const range = sel.getRangeAt(0);
              if (!textDiv.contains(range.commonAncestorContainer)) return;
              const innerRect = inner.getBoundingClientRect();
              if (innerRect.width <= 0 || innerRect.height <= 0) return;
              const clientRects = Array.from(range.getClientRects()).filter(
                (r) => r.width >= 1.5 && r.height >= 2
              );
              if (clientRects.length === 0) return;
              const normRects: PdfRect[] = clientRects.map((r) => ({
                x1: (r.left - innerRect.left) / innerRect.width,
                y1: (r.top - innerRect.top) / innerRect.height,
                x2: (r.right - innerRect.left) / innerRect.width,
                y2: (r.bottom - innerRect.top) / innerRect.height,
              }));
              const merged = mergePdfHighlightRects(normRects);
              if (merged.length === 0) return;
              const bounding = range.getBoundingClientRect();
              onSelectText({
                anchorX: bounding.left + bounding.width / 2,
                aboveAnchorX: bounding.left + bounding.width / 2,
                belowAnchorX: bounding.left + bounding.width / 2,
                selTop: bounding.top,
                selBottom: bounding.bottom,
                pointerY: bounding.top,
                text,
                pageIndex,
                cfi: formatPdfHighlightCfi(pageIndex, merged),
              });
            }, 60);
          }}
        />

        {/* Layer 4: Safe interactive link hotspots (internal dest + external URL) */}
        {links.length > 0 && (
          <div className="pdf-link-layer">
            {links.map((lk) =>
              lk.url ? (
                <a
                  key={lk.id}
                  href={lk.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="pdf-link-hotspot"
                  title={lk.title}
                  style={{
                    left: `${lk.left}%`,
                    top: `${lk.top}%`,
                    width: `${lk.width}%`,
                    height: `${lk.height}%`,
                  }}
                  onClick={(ev) => ev.stopPropagation()}
                />
              ) : (
                <button
                  key={lk.id}
                  type="button"
                  className="pdf-link-hotspot"
                  title={lk.title}
                  style={{
                    left: `${lk.left}%`,
                    top: `${lk.top}%`,
                    width: `${lk.width}%`,
                    height: `${lk.height}%`,
                  }}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    if (!lk.dest) return;
                    void resolveDestTarget(doc, lk.dest).then((target) => {
                      if (target) onInternalLink(target);
                    });
                  }}
                />
              )
            )}
          </div>
        )}
      </div>
    </div>
  );
});

interface PdfThumbnailItemProps {
  doc: PdfDocumentProxy;
  pageIndex: number;
  label: string;
  active: boolean;
  rotation: number;
  onSelect: (pageIndex: number) => void;
}

const PdfThumbnailItem = React.memo(function PdfThumbnailItem({
  doc,
  pageIndex,
  label,
  active,
  rotation,
  onSelect,
}: PdfThumbnailItemProps) {
  const itemRef = useRef<HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = itemRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisible(true);
        }
      },
      { rootMargin: '160px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<unknown> } | null = null;

    const run = async () => {
      try {
        const page = await doc.getPage(pageIndex + 1);
        if (cancelled) return;
        const rot = (page.rotate + rotation) % 360;
        const base = page.getViewport({ scale: 1, rotation: rot });
        const targetH = 74;
        const scale = Math.min(0.45, targetH / Math.max(1, base.height));
        const vp = page.getViewport({ scale, rotation: rot });
        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        canvas.width = Math.max(1, Math.round(vp.width * dpr));
        canvas.height = Math.max(1, Math.round(vp.height * dpr));
        canvas.style.width = `${Math.round(vp.width)}px`;
        canvas.style.height = `${Math.round(vp.height)}px`;
        const transform = dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined;
        task = page.render({ canvas, viewport: vp, transform });
        await task.promise;
      } catch {
        // ignore cancellation
      }
    };
    void run();

    return () => {
      cancelled = true;
      try {
        task?.cancel();
      } catch {
        // ignore
      }
    };
  }, [doc, pageIndex, rotation, visible]);

  return (
    <button
      ref={itemRef}
      type="button"
      className={`pdf-thumb-item ${active ? 'active' : ''}`}
      data-thumb-page={pageIndex}
      onClick={(ev) => {
        ev.stopPropagation();
        onSelect(pageIndex);
      }}
      title={`跳转至第 ${pageIndex + 1} 页`}
    >
      <div className="pdf-thumb-canvas-wrap">
        <canvas ref={canvasRef} className="pdf-thumb-canvas" />
      </div>
      <span className="pdf-thumb-label">{label}</span>
    </button>
  );
});

export const PdfReaderStage = forwardRef<PdfReaderStageHandle, PdfReaderStageProps>(
  function PdfReaderStage(props, ref) {
    const {
      book,
      palette,
      viewMode,
      zoom,
      marginCrop,
      cropPercent,
      separateCover,
      rotation,
      colorMode,
      showThumbnails,
      viewportWidth,
      highlights,
      flashingCfi,
      initialPageIndex,
      initialYRatio,
      openAttempt,
      onDocumentReady,
      onDocumentStateChange,
      onLocationChange,
      onSelectText,
      onClickHighlight,
      onInternalLink,
      onStageTap,
      onClearFloatingUi,
      onZoomChange,
    } = props;

    const scrollRef = useRef<HTMLDivElement | null>(null);
    const thumbBarRef = useRef<HTMLDivElement | null>(null);

    const [stageSize, setStageSize] = useState<{ w: number; h: number; outerW: number }>(() => ({
      w: Math.max(240, viewportWidth - 48),
      h: Math.max(240, (typeof window !== 'undefined' ? window.innerHeight : 720) - 80),
      outerW: Math.max(320, viewportWidth),
    }));

    const [docHandle, setDocHandle] = useState<OpenedPdfHandle | null>(null);
    const docRef = useRef<PdfDocumentProxy | null>(null);
    const [pageCount, setPageCount] = useState<number>(Math.max(0, book.pageCount));
    const [pageLabels, setPageLabels] = useState<string[] | null>(null);
    const [currentPage, setCurrentPage] = useState<number>(Math.max(0, initialPageIndex));
    const currentPageRef = useRef(currentPage);
    currentPageRef.current = currentPage;

    const [visibleRange, setVisibleRange] = useState<[number, number]>([
      Math.max(0, initialPageIndex - 2),
      Math.max(0, initialPageIndex + 2),
    ]);

    // Debounced render zoom for buttery CSS scaling during rapid pinch / wheel / +/- clicks
    const [renderZoom, setRenderZoom] = useState<number>(zoom);
    useEffect(() => {
      if (renderZoom === zoom) return;
      const t = window.setTimeout(() => setRenderZoom(zoom), 140);
      return () => window.clearTimeout(t);
    }, [zoom, renderZoom]);

    const normalizedRot = normalizeRotation(rotation);

    // Base uncropped page dimensions (in PDF pt at scale=1 for current rotation)
    const [defaultDims, setDefaultDims] = useState<PageBaseDims>({ width: 595, height: 842 });
    const [pageDimsMap, setPageDimsMap] = useState<Record<number, PageBaseDims>>({});

    // Auto margin crop cache per rotation: keyed by page index + parity fallback ('odd'/'even')
    const [autoCropMap, setAutoCropMap] = useState<Record<number, PdfCropInsets>>({});
    const autoCropParityRef = useRef<{ odd?: PdfCropInsets; even?: PdfCropInsets }>({});

    // Search highlight state
    const [searchHighlight, setSearchHighlight] = useState<{ pageIndex: number; query: string } | null>(null);

    // Password modal state
    const [passwordPrompt, setPasswordPrompt] = useState<{
      reason: number;
      callback: (pw: string) => void;
    } | null>(null);
    const [passwordInput, setPasswordInput] = useState('');

    const isFitMode = viewMode === 'fit-page' || viewMode === 'dual';
    const isFitContained = isFitMode && zoom <= 100 && !passwordPrompt;
    const thumbnailsVisible = Boolean(showThumbnails && docHandle?.doc && pageCount > 0);

    // Refs for callbacks to avoid tearing down PDF document on prop churn
    const onDocumentReadyRef = useRef(onDocumentReady);
    onDocumentReadyRef.current = onDocumentReady;
    const onDocumentStateChangeRef = useRef(onDocumentStateChange);
    onDocumentStateChangeRef.current = onDocumentStateChange;
    const onLocationChangeRef = useRef(onLocationChange);
    onLocationChangeRef.current = onLocationChange;

    const isMobileBudget = IS_IOS_LIKE || viewportWidth < 768;

    // Measure the actual scroll-stage content box (excluding CSS padding and scrollbars)
    const measureStage = useCallback(() => {
      const el = scrollRef.current;
      if (!el) return;
      const style = window.getComputedStyle(el);
      const padL = parseFloat(style.paddingLeft) || 0;
      const padR = parseFloat(style.paddingRight) || 0;
      const padT = parseFloat(style.paddingTop) || 0;
      const padB = parseFloat(style.paddingBottom) || 0;
      const rawW = el.clientWidth || el.getBoundingClientRect().width;
      const rawH = el.clientHeight || el.getBoundingClientRect().height;
      if (rawW <= 0 || rawH <= 0) return;
      const nextW = Math.max(1, Math.floor(rawW - padL - padR));
      const nextH = Math.max(1, Math.floor(rawH - padT - padB));
      const nextOuterW = Math.max(1, Math.floor(rawW));
      setStageSize((prev) =>
        prev.w !== nextW || prev.h !== nextH || prev.outerW !== nextOuterW
          ? { w: nextW, h: nextH, outerW: nextOuterW }
          : prev
      );
    }, []);

    useLayoutEffect(() => {
      measureStage();
    }, [measureStage, viewMode, thumbnailsVisible, isFitContained]);

    useEffect(() => {
      const el = scrollRef.current;
      if (!el) return;
      const ro = new ResizeObserver(measureStage);
      ro.observe(el);
      return () => ro.disconnect();
    }, [measureStage]);

    // Reset auto-crop & per-page dims when rotation changes
    useEffect(() => {
      setPageDimsMap({});
      setAutoCropMap({});
      autoCropParityRef.current = {};
      const doc = docRef.current;
      if (!doc) return;
      let cancelled = false;
      void doc
        .getPage(Math.min(doc.numPages, Math.max(1, currentPageRef.current + 1)))
        .then((pg) => {
          if (cancelled) return;
          const vp = pg.getViewport({ scale: 1, rotation: (pg.rotate + normalizedRot) % 360 });
          setDefaultDims({ width: vp.width, height: vp.height });
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }, [normalizedRot]);

    // Open PDF document with Range transport + lifecycle cleanup
    const initialAppliedRef = useRef(false);
    useEffect(() => {
      let cancelled = false;
      const ctrl = new AbortController();
      let opened: OpenedPdfHandle | null = null;
      initialAppliedRef.current = false;

      setDocHandle(null);
      docRef.current = null;
      setPageDimsMap({});
      setAutoCropMap({});
      autoCropParityRef.current = {};
      setPasswordPrompt(null);
      setPasswordInput('');
      setSearchHighlight(null);
      onDocumentStateChangeRef.current('loading');

      const load = async () => {
        try {
          opened = await openPdfDocument(book, {
            signal: ctrl.signal,
            onPassword: (updatePassword, reason) => {
              if (cancelled) return;
              onDocumentStateChangeRef.current('ready');
              setPasswordPrompt({ reason, callback: updatePassword });
            },
          });
          if (cancelled) {
            await opened.destroy();
            return;
          }

          setPasswordPrompt(null);
          docRef.current = opened.doc;
          const total = opened.doc.numPages;
          setPageCount(total);

          const startIdx = clampPage(initialPageIndex, total);
          setCurrentPage(startIdx);
          setVisibleRange([Math.max(0, startIdx - 2), Math.min(total - 1, startIdx + 2)]);

          // Measure first target page to anchor accurate layout before mount
          try {
            const samplePg = await opened.doc.getPage(startIdx + 1);
            if (!cancelled) {
              const vp = samplePg.getViewport({
                scale: 1,
                rotation: (samplePg.rotate + normalizedRot) % 360,
              });
              setDefaultDims({ width: vp.width, height: vp.height });
              setPageDimsMap({ [startIdx]: { width: vp.width, height: vp.height } });
            }
          } catch {
            // fallback to A4
          }

          if (cancelled) return;
          setDocHandle(opened);
          onDocumentStateChangeRef.current('ready');

          // Async non-blocking metadata enrichment: page labels, client outline fallback, scanned check
          const [labels, outline, scannedLikely] = await Promise.all([
            opened.doc.getPageLabels().catch(() => null),
            !book.toc || book.toc.length === 0
              ? extractClientOutline(opened.doc)
              : Promise.resolve<TocItem[]>([]),
            (async () => {
              try {
                const probePages = Math.min(3, total);
                let chars = 0;
                for (let p = 1; p <= probePages; p++) {
                  const pg = await opened!.doc.getPage(p);
                  const tc = await pg.getTextContent();
                  for (const item of tc.items) {
                    if ('str' in item && item.str) {
                      chars += item.str.trim().length;
                    }
                  }
                  if (chars >= 40) return false;
                }
                return chars < 40;
              } catch {
                return false;
              }
            })(),
          ]);

          if (!cancelled) {
            setPageLabels(labels);
            onDocumentReadyRef.current({
              pageCount: total,
              outline,
              pageLabels: labels,
              scannedLikely,
            });
          }
        } catch (err) {
          if (cancelled || ctrl.signal.aborted) return;
          const msg =
            err instanceof Error && err.message
              ? err.message
              : 'PDF 文档打开失败，请检查文件是否完整或重试。';
          onDocumentStateChangeRef.current('error', msg);
        }
      };

      void load();

      return () => {
        cancelled = true;
        ctrl.abort();
        docRef.current = null;
        if (opened) {
          void opened.destroy();
        }
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [book.id, book.epubUrl, book.localFile, openAttempt]);

    const handleBaseDims = useCallback((pageIdx: number, dims: PageBaseDims) => {
      setPageDimsMap((prev) => {
        const cur = prev[pageIdx];
        if (cur && Math.abs(cur.width - dims.width) < 1 && Math.abs(cur.height - dims.height) < 1) {
          return prev;
        }
        return { ...prev, [pageIdx]: dims };
      });
    }, []);

    const handleDetectedCrop = useCallback((pageIdx: number, insets: PdfCropInsets) => {
      if (pageIdx > 0 && hasCropInsets(insets)) {
        if (pageIdx % 2 === 1) autoCropParityRef.current.odd = insets;
        else autoCropParityRef.current.even = insets;
      }
      setAutoCropMap((prev) => ({ ...prev, [pageIdx]: insets }));
    }, []);

    const resolvePageCrop = useCallback(
      (pageIdx: number): PdfCropInsets => {
        if (marginCrop === 'off') return ZERO_CROP_INSETS;
        if (marginCrop === 'custom') return getManualCropInsets(cropPercent);
        if (autoCropMap[pageIdx]) return autoCropMap[pageIdx];
        // For cover page 0, keep uncropped until measured; for body pages use parity cache
        if (pageIdx === 0) return ZERO_CROP_INSETS;
        return (
          (pageIdx % 2 === 1 ? autoCropParityRef.current.odd : autoCropParityRef.current.even) ??
          ZERO_CROP_INSETS
        );
      },
      [marginCrop, cropPercent, autoCropMap]
    );

    const spreadIndices = useMemo(
      () => computeSpreadIndices(currentPage, pageCount, viewMode, separateCover, viewportWidth),
      [currentPage, pageCount, viewMode, separateCover, viewportWidth]
    );

    const computePageGeometry = useCallback(
      (pageIdx: number, zoomPct: number) => {
        const base = pageDimsMap[pageIdx] ?? defaultDims;
        const crop = resolvePageCrop(pageIdx);
        const visW = Math.max(0.45, 1 - crop.left - crop.right);
        const visH = Math.max(0.45, 1 - crop.top - crop.bottom);
        const croppedBaseW = base.width * visW;
        const croppedBaseH = base.height * visH;

        const availW = Math.max(1, stageSize.w);
        const availH = Math.max(1, stageSize.h);
        const zoomFactor = Math.max(0.5, Math.min(3.0, zoomPct / 100));
        const isTwoUp = viewMode === 'dual' && spreadIndices.length > 1;

        let maxFitW = availW;
        const maxFitH = availH;
        let targetScale: number;
        if (isTwoUp) {
          maxFitW = Math.max(1, Math.floor((availW - PDF_SPREAD_GAP) / 2));
          const fitScale = Math.min(maxFitW / croppedBaseW, maxFitH / croppedBaseH);
          targetScale = fitScale * zoomFactor;
        } else if (isFitMode) {
          const fitScale = Math.min(maxFitW / croppedBaseW, maxFitH / croppedBaseH);
          targetScale = fitScale * zoomFactor;
        } else {
          // 'scroll' and 'fit-width'
          const idealW = Math.min(availW, stageSize.outerW >= 1200 ? 960 : availW);
          targetScale = (idealW / croppedBaseW) * zoomFactor;
        }

        const fullScale = Math.max(0.05, Math.min(6, targetScale));
        const fullW = Math.max(1, Math.floor(base.width * fullScale));
        const fullH = Math.max(1, Math.floor(base.height * fullScale));
        let croppedW = Math.max(1, Math.floor(fullW * visW));
        let croppedH = Math.max(1, Math.floor(fullH * visH));

        if (isFitMode && zoomFactor <= 1) {
          croppedW = Math.min(croppedW, maxFitW);
          croppedH = Math.min(croppedH, maxFitH);
        }

        return { base, crop, fullScale, fullW, fullH, croppedW, croppedH };
      },
      [pageDimsMap, defaultDims, resolvePageCrop, stageSize, viewMode, isFitMode, spreadIndices.length]
    );

    // Pre-warm next page proxy in paginated modes for crisp turns
    useEffect(() => {
      const doc = docHandle?.doc;
      if (!doc || viewMode === 'scroll') return;
      const nextIdx = spreadIndices[spreadIndices.length - 1] + 1;
      if (nextIdx < doc.numPages) {
        void doc.getPage(nextIdx + 1).catch(() => {});
      }
    }, [docHandle, viewMode, spreadIndices]);

    const emitLocation = useCallback(
      (pageIdx: number, yRatio: number) => {
        if (pageCount <= 0) return;
        const clampedIdx = clampPage(pageIdx, pageCount);
        const safeY = Math.max(0, Math.min(1, yRatio));
        const rawPct =
          pageCount === 1
            ? Math.max(1, Math.round(safeY * 100))
            : ((clampedIdx + Math.min(0.99, safeY)) / pageCount) * 100;
        const percent = Math.max(0, Math.min(100, Math.round(rawPct)));
        onLocationChangeRef.current({
          pageIndex: clampedIdx,
          yRatio: safeY,
          percent,
        });
      },
      [pageCount]
    );

    const scrollToPageInScrollMode = useCallback(
      (pageIdx: number, yRatio = 0, behavior: ScrollBehavior = 'auto') => {
        const container = scrollRef.current;
        if (!container) return;
        const target = container.querySelector<HTMLElement>(`[data-pdf-page="${pageIdx}"]`);
        if (!target) return;
        const top = Math.max(0, target.offsetTop - 16 + target.offsetHeight * Math.max(0, Math.min(0.95, yRatio)));
        container.scrollTo({ top, behavior });
      },
      []
    );

    const goToPageInternal = useCallback(
      (pageIdx: number, yRatio = 0, behavior: ScrollBehavior = 'auto') => {
        if (pageCount <= 0) return;
        const clamped = clampPage(pageIdx, pageCount);
        const safeY = Math.max(0, Math.min(0.98, yRatio));
        setCurrentPage(clamped);
        const buffer = isMobileBudget ? 1 : 2;
        setVisibleRange([Math.max(0, clamped - buffer), Math.min(pageCount - 1, clamped + buffer)]);

        if (viewMode === 'scroll') {
          window.requestAnimationFrame(() => {
            scrollToPageInScrollMode(clamped, safeY, behavior);
          });
        } else if (scrollRef.current) {
          const el = scrollRef.current;
          window.requestAnimationFrame(() => {
            if (safeY > 0.02) {
              const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
              el.scrollTop = Math.round(maxScroll * safeY);
            } else {
              el.scrollTop = 0;
            }
          });
        }
        emitLocation(clamped, safeY);
      },
      [pageCount, isMobileBudget, viewMode, scrollToPageInScrollMode, emitLocation]
    );

    // Apply initial page + yRatio once document mounts
    useEffect(() => {
      if (!docHandle || pageCount <= 0 || initialAppliedRef.current) return;
      initialAppliedRef.current = true;
      const startIdx = clampPage(initialPageIndex, pageCount);
      if (viewMode === 'scroll' && (startIdx > 0 || initialYRatio > 0.01)) {
        window.requestAnimationFrame(() => {
          scrollToPageInScrollMode(startIdx, initialYRatio, 'auto');
        });
      }
      emitLocation(startIdx, initialYRatio);
    }, [docHandle, pageCount, initialPageIndex, initialYRatio, viewMode, scrollToPageInScrollMode, emitLocation]);

    // When switching into scroll mode, jump scroll position to currentPage
    const prevViewModeRef = useRef<PdfViewMode>(viewMode);
    useEffect(() => {
      if (prevViewModeRef.current !== viewMode) {
        prevViewModeRef.current = viewMode;
        if (viewMode === 'scroll') {
          window.requestAnimationFrame(() => {
            scrollToPageInScrollMode(currentPageRef.current, 0, 'auto');
          });
        } else if (scrollRef.current) {
          scrollRef.current.scrollTop = 0;
          scrollRef.current.scrollLeft = 0;
        }
      }
    }, [viewMode, scrollToPageInScrollMode]);

    // Clear any residual scroll offset once fit-page / dual fits completely inside the viewport
    useEffect(() => {
      if (isFitContained && scrollRef.current) {
        scrollRef.current.scrollTop = 0;
        scrollRef.current.scrollLeft = 0;
      }
    }, [isFitContained, currentPage]);

    // Scroll tracking in 'scroll' mode: virtualized visible range + active page + yRatio
    const scrollRafRef = useRef<number | null>(null);
    const handleScroll = useCallback(() => {
      if (viewMode !== 'scroll') return;
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const container = scrollRef.current;
        if (!container || pageCount <= 0) return;

        const scrollTop = container.scrollTop;
        const viewH = container.clientHeight;
        const viewBottom = scrollTop + viewH;
        const anchorY = scrollTop + Math.min(viewH * 0.25, 140);

        const nodes = container.querySelectorAll<HTMLElement>('[data-pdf-page]');
        let firstVis = pageCount - 1;
        let lastVis = 0;
        let activeIdx = currentPageRef.current;
        let activeYRatio = 0;
        let bestDist = Infinity;

        nodes.forEach((node) => {
          const idx = Number(node.dataset.pdfPage);
          if (!Number.isFinite(idx)) return;
          const top = node.offsetTop;
          const h = Math.max(1, node.offsetHeight);
          const bottom = top + h;
          if (bottom >= scrollTop - viewH * 0.5 && top <= viewBottom + viewH * 0.5) {
            if (idx < firstVis) firstVis = idx;
            if (idx > lastVis) lastVis = idx;
          }
          if (anchorY >= top && anchorY <= bottom) {
            bestDist = 0;
            activeIdx = idx;
            activeYRatio = Math.max(0, Math.min(1, (anchorY - top) / h));
          } else {
            const dist = Math.min(Math.abs(anchorY - top), Math.abs(anchorY - bottom));
            if (dist < bestDist) {
              bestDist = dist;
              activeIdx = idx;
              activeYRatio = anchorY < top ? 0 : 0.95;
            }
          }
        });

        if (firstVis <= lastVis) {
          const buf = isMobileBudget ? 1 : 2;
          const nextMin = Math.max(0, firstVis - buf);
          const nextMax = Math.min(pageCount - 1, lastVis + buf);
          setVisibleRange((prev) =>
            prev[0] === nextMin && prev[1] === nextMax ? prev : [nextMin, nextMax]
          );
        }

        if (activeIdx !== currentPageRef.current) {
          setCurrentPage(activeIdx);
        }
        emitLocation(activeIdx, activeYRatio);
      });
    }, [viewMode, pageCount, isMobileBudget, emitLocation]);

    useEffect(() => {
      return () => {
        if (scrollRafRef.current !== null) {
          window.cancelAnimationFrame(scrollRafRef.current);
        }
      };
    }, []);

    // Keep active thumbnail visible in strip
    useEffect(() => {
      if (!showThumbnails || !thumbBarRef.current) return;
      const activeBtn = thumbBarRef.current.querySelector<HTMLElement>(
        `[data-thumb-page="${currentPage}"]`
      );
      activeBtn?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    }, [showThumbnails, currentPage]);

    // Turn page helpers
    const nextPageInternal = useCallback(() => {
      if (pageCount <= 0) return;
      if (viewMode === 'scroll') {
        const el = scrollRef.current;
        if (el) {
          el.scrollBy({ top: Math.round(el.clientHeight * 0.85), behavior: 'smooth' });
        }
        return;
      }
      const nextIdx = spreadIndices[spreadIndices.length - 1] + 1;
      if (nextIdx < pageCount) {
        goToPageInternal(nextIdx, 0);
      }
    }, [pageCount, viewMode, spreadIndices, goToPageInternal]);

    const prevPageInternal = useCallback(() => {
      if (pageCount <= 0) return;
      if (viewMode === 'scroll') {
        const el = scrollRef.current;
        if (el) {
          el.scrollBy({ top: -Math.round(el.clientHeight * 0.85), behavior: 'smooth' });
        }
        return;
      }
      const prevIdx = spreadIndices[0] - 1;
      if (prevIdx >= 0) {
        goToPageInternal(prevIdx, 0);
      }
    }, [pageCount, viewMode, spreadIndices, goToPageInternal]);

    // Wheel zoom (Ctrl/Meta + wheel) & gentle edge page-turn in paginated modes
    const wheelCooldownRef = useRef<number>(0);
    const zoomRef = useRef(zoom);
    zoomRef.current = zoom;
    useEffect(() => {
      const el = scrollRef.current;
      if (!el) return;
      const onWheel = (e: WheelEvent) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          const step = e.deltaY < 0 ? 10 : -10;
          const next = Math.max(50, Math.min(300, Math.round((zoomRef.current + step) / 5) * 5));
          if (next !== zoomRef.current) onZoomChange(next);
          return;
        }
        if (viewMode === 'scroll') return;

        if (isFitContained) {
          e.preventDefault();
        }
        // Horizontal swipe or vertical edge page turn in fit-page / dual
        const absX = Math.abs(e.deltaX);
        const absY = Math.abs(e.deltaY);
        const now = performance.now();
        if (now - wheelCooldownRef.current < 320) return;

        if (absX > absY && absX > 28) {
          e.preventDefault();
          wheelCooldownRef.current = now;
          if (e.deltaX > 0) nextPageInternal();
          else prevPageInternal();
          return;
        }

        if ((viewMode === 'fit-page' || viewMode === 'dual') && absY > 24) {
          const atTop = isFitContained || el.scrollTop <= 2;
          const atBottom = isFitContained || el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
          if (e.deltaY > 0 && atBottom) {
            e.preventDefault();
            wheelCooldownRef.current = now;
            nextPageInternal();
          } else if (e.deltaY < 0 && atTop) {
            e.preventDefault();
            wheelCooldownRef.current = now;
            prevPageInternal();
          }
        }
      };
      el.addEventListener('wheel', onWheel, { passive: false });
      return () => el.removeEventListener('wheel', onWheel);
    }, [viewMode, isFitContained, onZoomChange, nextPageInternal, prevPageInternal]);

    // Touch pinch-to-zoom & double-tap smart zoom
    const pinchRef = useRef<{ dist: number; startZoom: number } | null>(null);
    const lastTapRef = useRef<number>(0);
    const handleTouchStart = useCallback((e: React.TouchEvent) => {
      if (e.touches.length === 2) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        pinchRef.current = { dist: Math.hypot(dx, dy), startZoom: zoomRef.current };
      } else {
        pinchRef.current = null;
      }
    }, []);

    const handleTouchMove = useCallback(
      (e: React.TouchEvent) => {
        if (e.touches.length === 2 && pinchRef.current && pinchRef.current.dist > 10) {
          const dx = e.touches[0].clientX - e.touches[1].clientX;
          const dy = e.touches[0].clientY - e.touches[1].clientY;
          const ratio = Math.hypot(dx, dy) / pinchRef.current.dist;
          const next = Math.max(
            50,
            Math.min(300, Math.round((pinchRef.current.startZoom * ratio) / 5) * 5)
          );
          if (next !== zoomRef.current) onZoomChange(next);
        }
      },
      [onZoomChange]
    );

    const handleTouchEnd = useCallback(
      (e: React.TouchEvent) => {
        if (e.touches.length < 2) pinchRef.current = null;
        if (e.touches.length === 0 && e.changedTouches.length === 1) {
          const sel = window.getSelection()?.toString() ?? '';
          if (sel.trim().length > 0) return;
          const now = performance.now();
          if (now - lastTapRef.current < 280) {
            lastTapRef.current = 0;
            onZoomChange(zoomRef.current > 115 ? 100 : 150);
          } else {
            lastTapRef.current = now;
          }
        }
      },
      [onZoomChange]
    );

    // Imperative handle for ReaderView
    useImperativeHandle(
      ref,
      () => ({
        goToPage: (pageIdx: number, yRatio = 0, behavior: ScrollBehavior = 'auto') => {
          goToPageInternal(pageIdx, yRatio, behavior);
        },
        nextPage: nextPageInternal,
        prevPage: prevPageInternal,
        scrollByDelta: (deltaY: number) => {
          scrollRef.current?.scrollBy({ top: deltaY, behavior: 'smooth' });
        },
        highlightSearchTerm: (pageIndex: number, query: string) => {
          setSearchHighlight({ pageIndex, query });
        },
        clearSearchHighlight: () => {
          setSearchHighlight(null);
        },
        searchDocument: async (query, range, signal, onPartial) => {
          const doc = docRef.current;
          const q = query.trim();
          if (!doc || !q) return [];
          const lowerQ = q.toLowerCase();
          const from = Math.max(0, range?.fromChapter ?? 0);
          const to = Math.min(doc.numPages - 1, range?.toChapter ?? doc.numPages - 1);
          const collected: PdfClientSearchHit[] = [];

          for (let p = from; p <= to; p++) {
            if (signal.aborted) break;
            try {
              const page = await doc.getPage(p + 1);
              if (signal.aborted) break;
              const tc = await page.getTextContent();
              let text = '';
              for (const item of tc.items) {
                if ('str' in item && item.str) {
                  text += item.str;
                  if ('hasEOL' in item && item.hasEOL) text += ' ';
                }
              }
              const cleaned = text.replace(/\s+/g, ' ').trim();
              if (!cleaned) continue;
              const lower = cleaned.toLowerCase();
              const idx = lower.indexOf(lowerQ);
              if (idx !== -1) {
                const start = Math.max(0, idx - 28);
                const end = Math.min(cleaned.length, idx + q.length + 48);
                const snippet =
                  (start > 0 ? '…' : '') +
                  cleaned.slice(start, end).trim() +
                  (end < cleaned.length ? '…' : '');
                collected.push({
                  chapterIndex: p,
                  title: pageLabels?.[p] ? `第 ${pageLabels[p]} 页` : `第 ${p + 1} 页`,
                  pageNumber: p + 1,
                  snippet,
                });
                if (onPartial && (collected.length <= 8 || collected.length % 5 === 0)) {
                  onPartial([...collected]);
                }
                if (collected.length >= 60) break;
              }
            } catch {
              // skip unreadable page
            }
            // Yield every 8 pages to keep UI responsive
            if ((p - from) % 8 === 7) {
              await new Promise((r) => window.setTimeout(r, 0));
            }
          }
          return collected;
        },
        getPageExcerpt: async (pageIdx: number) => {
          const doc = docRef.current;
          if (!doc || pageIdx < 0 || pageIdx >= doc.numPages) return '';
          try {
            const page = await doc.getPage(pageIdx + 1);
            const tc = await page.getTextContent();
            let text = '';
            for (const item of tc.items) {
              if ('str' in item && item.str) {
                text += item.str;
                if (text.length >= 120) break;
              }
            }
            return text.replace(/\s+/g, ' ').trim().slice(0, 72);
          } catch {
            return '';
          }
        },
      }),
      [goToPageInternal, nextPageInternal, prevPageInternal, pageLabels]
    );

    const handleStageClick = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        const sel = window.getSelection()?.toString() ?? '';
        if (sel.trim().length > 0) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('a, button, input, .pdf-thumb-strip, .pdf-password-card')) return;
        if (searchHighlight) setSearchHighlight(null);
        onClearFloatingUi();
        const rect = e.currentTarget.getBoundingClientRect();
        const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
        onStageTap(relX);
      },
      [onClearFloatingUi, onStageTap, searchHighlight]
    );

    const doc = docHandle?.doc ?? null;
    const pdfjs = docHandle?.pdfjs ?? null;

    // Pages list for scroll mode vs paginated mode
    const allPageIndices = useMemo(() => {
      if (viewMode !== 'scroll' || pageCount <= 0) return [];
      const arr = new Array<number>(pageCount);
      for (let i = 0; i < pageCount; i++) arr[i] = i;
      return arr;
    }, [viewMode, pageCount]);

    const activeSet = useMemo(() => {
      if (viewMode === 'scroll') return new Set([currentPage]);
      return new Set(spreadIndices);
    }, [viewMode, currentPage, spreadIndices]);

    return (
      <div className="pdf-reader-root">
        <div
          ref={scrollRef}
          className={[
            'pdf-scroll-stage',
            `is-mode-${viewMode}`,
            isFitContained ? 'is-fit-contained' : '',
            thumbnailsVisible ? 'has-thumbnails' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          onScroll={handleScroll}
          onClick={handleStageClick}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
        >
          {passwordPrompt ? (
            <div
              className="pdf-password-card"
              style={{
                background: palette.cardBg,
                color: palette.fg,
                borderColor: palette.border,
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="pdf-password-icon">
                <Lock size={20} />
              </div>
              <h3>此 PDF 受密码保护</h3>
              <p>
                {passwordPrompt.reason === 2
                  ? '密码不正确，请重新输入打开密码。'
                  : '请输入文档打开密码以继续阅读。'}
              </p>
              <form
                className="pdf-password-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const cb = passwordPrompt.callback;
                  const pw = passwordInput;
                  setPasswordInput('');
                  cb(pw);
                }}
              >
                <input
                  type="password"
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="输入 PDF 密码…"
                  autoFocus
                />
                <button type="submit" className="btn btn-primary">
                  解锁阅读
                </button>
              </form>
            </div>
          ) : doc && pdfjs ? (
            viewMode === 'scroll' ? (
              <div className="pdf-continuous-column">
                {allPageIndices.map((idx) => {
                  const geom = computePageGeometry(idx, zoom);
                  const renderGeom =
                    renderZoom === zoom ? geom : computePageGeometry(idx, renderZoom);
                  const shouldRender = idx >= visibleRange[0] && idx <= visibleRange[1];
                  return (
                    <PdfPageSlot
                      key={idx}
                      doc={doc}
                      pdfjs={pdfjs}
                      pageIndex={idx}
                      pageLabel={pageLabels?.[idx]}
                      baseDims={geom.base}
                      cropInsets={geom.crop}
                      croppedW={geom.croppedW}
                      croppedH={geom.croppedH}
                      fullW={geom.fullW}
                      fullH={geom.fullH}
                      fullScale={geom.fullScale}
                      renderScale={renderGeom.fullScale}
                      rotation={normalizedRot}
                      colorMode={colorMode}
                      palette={palette}
                      isMobileBudget={isMobileBudget}
                      shouldRender={shouldRender}
                      highlights={highlights}
                      flashingCfi={flashingCfi}
                      searchQuery={
                        searchHighlight && searchHighlight.pageIndex === idx
                          ? searchHighlight.query
                          : null
                      }
                      onBaseDims={handleBaseDims}
                      onDetectedCrop={handleDetectedCrop}
                      wantAutoCrop={marginCrop === 'auto'}
                      onSelectText={onSelectText}
                      onClickHighlight={onClickHighlight}
                      onInternalLink={onInternalLink}
                    />
                  );
                })}
              </div>
            ) : (
              <div className={`pdf-spread-row ${spreadIndices.length > 1 ? 'is-dual' : ''}`}>
                {spreadIndices.map((idx) => {
                  const geom = computePageGeometry(idx, zoom);
                  const renderGeom =
                    renderZoom === zoom ? geom : computePageGeometry(idx, renderZoom);
                  return (
                    <PdfPageSlot
                      key={idx}
                      doc={doc}
                      pdfjs={pdfjs}
                      pageIndex={idx}
                      pageLabel={pageLabels?.[idx]}
                      baseDims={geom.base}
                      cropInsets={geom.crop}
                      croppedW={geom.croppedW}
                      croppedH={geom.croppedH}
                      fullW={geom.fullW}
                      fullH={geom.fullH}
                      fullScale={geom.fullScale}
                      renderScale={renderGeom.fullScale}
                      rotation={normalizedRot}
                      colorMode={colorMode}
                      palette={palette}
                      isMobileBudget={isMobileBudget}
                      shouldRender
                      highlights={highlights}
                      flashingCfi={flashingCfi}
                      searchQuery={
                        searchHighlight && searchHighlight.pageIndex === idx
                          ? searchHighlight.query
                          : null
                      }
                      onBaseDims={handleBaseDims}
                      onDetectedCrop={handleDetectedCrop}
                      wantAutoCrop={marginCrop === 'auto'}
                      onSelectText={onSelectText}
                      onClickHighlight={onClickHighlight}
                      onInternalLink={onInternalLink}
                    />
                  );
                })}
              </div>
            )
          ) : null}
        </div>

        {/* Toggleable bottom thumbnail strip */}
        {showThumbnails && doc && pageCount > 0 && (
          <div
            ref={thumbBarRef}
            className="pdf-thumb-strip"
            style={{
              background: palette.surface,
              borderColor: palette.border,
              color: palette.fg,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {Array.from({ length: pageCount }, (_, i) => (
              <PdfThumbnailItem
                key={i}
                doc={doc}
                pageIndex={i}
                label={pageLabels?.[i] || String(i + 1)}
                active={activeSet.has(i)}
                rotation={normalizedRot}
                onSelect={(p) => goToPageInternal(p, 0, 'smooth')}
              />
            ))}
          </div>
        )}
      </div>
    );
  }
);
