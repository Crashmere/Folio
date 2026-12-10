import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpDown,
  Check,
  ChevronRight,
  Copy,
  Edit3,
  FileText,
  Layers,
  PanelBottom,
  RotateCw,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  Book,
  Bookmark,
  BookNote,
  BookNoteCreatePayload,
  BookNotePatchPayload,
  Highlight,
  HighlightColor,
  HighlightPatchPayload,
  HighlightStyle,
  PdfColorMode,
  PdfViewMode,
  ReadingLocation,
  ReaderSettings,
  ReaderThemeId,
  ThemeTypographyConfig,
  TocItem,
} from '../types';
import {
  APPLE_BOOK_THEMES,
  APPLE_THEME_ORDER,
  resolveAppleTheme,
} from '../themePresets';
import {
  buildFoliateBook,
  buildFoliateCSS,
  cacheBookToc,
  createRemoteEpubBook,
  decorateQuotedDialogue,
  flattenFoliateToc,
  getCachedBookToc,
  loadBookToc,
  mergeTocEnrichment,
  preloadReaderModules,
  resolvePrefetchChapter,
} from '../utils/foliateAdapter';
import {
  buildTocTree,
  computeVolumeProgress,
  findActiveTocPos,
  findChapterByNumber,
  findVolumeForPos,
  findVolumeForSpine,
  flattenVisibleTree,
  formatPrecisePercent,
  getAncestorPositions,
  type VolumeInfo,
} from '../utils/tocTree';
import { searchBookApi, type BookSearchScope } from '../api';
import { createPaginatedWheelController } from '../utils/wheelController';
import { FoliateView } from '../vendor/foliate-js/view.js';
import { Overlayer } from '../vendor/foliate-js/overlayer.js';
import {
  PdfReaderStage,
  type PdfReaderStageHandle,
} from '../components/PdfReaderStage';
import {
  formatPdfLocator,
  loadBookPdfPrefs,
  parsePdfLocator,
  resolvePdfColorMode,
  saveBookPdfPrefs,
  type BookPdfPrefs,
} from '../utils/pdfLocator';
import '../vendor/foliate-js/view.js';
import {
  IconAppearanceToggle,
  IconBackChevron,
  IconBookmarkRibbon,
  IconBookmarksList,
  IconGearApple,
  IconHighlightsNotes,
  IconJumpBack,
  IconLocateTarget,
  IconPageChevron,
  IconSearch,
  IconTocList,
} from '../components/AppleBooksIcons';
import { AppleCustomizeThemeModal } from '../components/AppleCustomizeThemeModal';
import { NoteEditorForm } from '../components/NoteEditorForm';
import { ReaderNotesPanel } from '../components/ReaderNotesPanel';
import {
  formatSingleHighlightMarkdown,
  getHighlightColorSpec,
  HIGHLIGHT_COLORS,
  HIGHLIGHT_STYLES,
} from '../utils/noteHelpers';
import { NoteMarkdown } from '../utils/noteMarkdown';
import { copyTextToClipboard } from '../utils/noteExport';

interface ReaderViewProps {
  book: Book;
  initialLocation?: ReadingLocation;
  nextSeriesBook?: Book;
  bookmarks: Bookmark[];
  highlights: Highlight[];
  bookNotes: BookNote[];
  allNoteTags: string[];
  settings: ReaderSettings;
  onUpdateSettings: (patch: Partial<ReaderSettings>) => void;
  onUpdateProgress: (
    chapterIndex: number,
    progressPercent: number,
    cfi?: string,
    chapterTitle?: string,
    extra?: { progressExact?: number; volumeTitle?: string; volumePercent?: number }
  ) => void;
  onAddBookmark: (
    chapterIndex: number,
    excerpt: string,
    percent: number,
    pageNumber?: number,
    sectionPage?: number,
    chapterTitle?: string,
    cfi?: string
  ) => void;
  onDeleteBookmark: (id: string) => void;
  onAddHighlight: (
    chapterIndex: number,
    pageNumber: number,
    text: string,
    color: HighlightColor,
    note?: string,
    chapterTitle?: string,
    cfi?: string,
    style?: HighlightStyle,
    percent?: number,
    tags?: string[],
    pinned?: boolean
  ) => void;
  onUpdateHighlight: (id: string, patch: HighlightPatchPayload) => void;
  onDeleteHighlight: (id: string) => void;
  onCreateBookNote: (payload: BookNoteCreatePayload) => void;
  onUpdateBookNote: (id: string, patch: BookNotePatchPayload) => void;
  onDeleteBookNote: (id: string) => void;
  onOpenExport: () => void;
  onNotify?: (msg: string) => void;
  onOpenNextBook?: (bookId: string) => void;
  onExit: () => void;
  onIframeKeyDown?: (e: KeyboardEvent) => void;
}

type ActivePopover = 'none' | 'toc' | 'bookmarks' | 'notes' | 'theme' | 'search';

interface JumpHistoryEntry extends ReadingLocation {
  pageNumber: number;
}

type JumpTarget = ReadingLocation & { href?: string; anchor?: number };

interface SelectionMenuState {
  anchorX: number;
  aboveAnchorX: number;
  belowAnchorX: number;
  selTop: number;
  selBottom: number;
  pointerY: number;
  text: string;
  chapterIndex: number;
  pageNumber: number;
  cfi: string;
  showNoteInput: boolean;
  draftColor: HighlightColor;
  draftStyle: HighlightStyle;
}

interface ActiveAnnotationBubble {
  highlightId: string;
  anchorX: number;
  aboveAnchorX: number;
  belowAnchorX: number;
  selTop: number;
  selBottom: number;
  pointerY: number;
  editing: boolean;
}

interface SelectionBarPos {
  left: number;
  top: number;
  placement: 'above' | 'below';
  caretLeft: number;
  showCaret: boolean;
}

interface ScreenBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function computeSelectionAnchor(
  range: Range,
  iframeRect: DOMRect,
  hostRect: DOMRect | null,
  mouseClientX: number,
  mouseClientY: number
): Pick<SelectionMenuState, 'anchorX' | 'aboveAnchorX' | 'belowAnchorX' | 'selTop' | 'selBottom' | 'pointerY'> | null {
  const visLeft = Math.max(0, hostRect ? hostRect.left : 0);
  const visRight = Math.min(window.innerWidth, hostRect ? hostRect.right : window.innerWidth);
  const visTop = Math.max(0, hostRect ? hostRect.top : 0);
  const visBottom = Math.min(window.innerHeight, hostRect ? hostRect.bottom : window.innerHeight);

  const toVisibleBox = (r: DOMRect): ScreenBox | null => {
    if (r.width < 0.5 || r.height < 0.5) return null;
    const left = iframeRect.left + r.left;
    const right = iframeRect.left + r.right;
    const top = iframeRect.top + r.top;
    const bottom = iframeRect.top + r.bottom;
    if (right <= visLeft || left >= visRight || bottom <= visTop || top >= visBottom) {
      return null;
    }
    return {
      left: Math.max(visLeft, left),
      right: Math.min(visRight, right),
      top: Math.max(visTop, top),
      bottom: Math.min(visBottom, bottom),
    };
  };

  let boxes = Array.from(range.getClientRects())
    .map(toVisibleBox)
    .filter((b): b is ScreenBox => b !== null);

  if (boxes.length === 0) {
    const fallback = toVisibleBox(range.getBoundingClientRect());
    if (!fallback) return null;
    boxes = [fallback];
  }

  const pointerX = iframeRect.left + mouseClientX;
  const pointerY = iframeRect.top + mouseClientY;

  // Group boxes into horizontal column clusters so cross-column selections anchor to the pointer's column
  const sortedByLeft = [...boxes].sort((a, b) => a.left - b.left);
  const clusters: Array<{ boxes: ScreenBox[]; minLeft: number; maxRight: number; minTop: number; maxBottom: number }> = [];
  for (const box of sortedByLeft) {
    const prev = clusters[clusters.length - 1];
    if (prev && box.left <= prev.maxRight + 24) {
      prev.boxes.push(box);
      prev.maxRight = Math.max(prev.maxRight, box.right);
      prev.minTop = Math.min(prev.minTop, box.top);
      prev.maxBottom = Math.max(prev.maxBottom, box.bottom);
    } else {
      clusters.push({
        boxes: [box],
        minLeft: box.left,
        maxRight: box.right,
        minTop: box.top,
        maxBottom: box.bottom,
      });
    }
  }

  let activeCluster = clusters[0];
  if (clusters.length > 1) {
    const containing = clusters.find((c) => pointerX >= c.minLeft - 16 && pointerX <= c.maxRight + 16);
    if (containing) {
      activeCluster = containing;
    } else {
      let bestDist = Infinity;
      for (const c of clusters) {
        const cx = (c.minLeft + c.maxRight) / 2;
        const cy = (c.minTop + c.maxBottom) / 2;
        const dist = Math.hypot(pointerX - cx, pointerY - cy);
        if (dist < bestDist) {
          bestDist = dist;
          activeCluster = c;
        }
      }
    }
  }

  const activeBoxes = activeCluster.boxes;
  const selTop = activeCluster.minTop;
  const selBottom = activeCluster.maxBottom;
  const anchorX = (activeCluster.minLeft + activeCluster.maxRight) / 2;

  const topLineBoxes = activeBoxes.filter((b) => b.top <= selTop + 10);
  const aboveAnchorX =
    topLineBoxes.length > 0
      ? (Math.min(...topLineBoxes.map((b) => b.left)) + Math.max(...topLineBoxes.map((b) => b.right))) / 2
      : anchorX;

  const bottomLineBoxes = activeBoxes.filter((b) => b.bottom >= selBottom - 10);
  const belowAnchorX =
    bottomLineBoxes.length > 0
      ? (Math.min(...bottomLineBoxes.map((b) => b.left)) + Math.max(...bottomLineBoxes.map((b) => b.right))) / 2
      : anchorX;

  return {
    anchorX,
    aboveAnchorX,
    belowAnchorX,
    selTop,
    selBottom,
    pointerY,
  };
}

interface BookmarkContextMenu {
  id: string;
  x: number;
  y: number;
}

interface ActiveFootnote {
  label: string;
  text: string;
  html?: string;
  hasMedia?: boolean;
  blobUrls?: string[];
  href?: string;
}

interface FootnoteLightboxImage {
  src: string;
  alt?: string;
}

const FOOTNOTE_INLINE_SELECTOR = 'a, span, sup, sub, em, strong, i, b, small, big';
const FOOTNOTE_MARKER_RE = /^(?:\[\d+\]|\(\d+\)|（\d+）|〔\d+〕|[①-⑳㉑-㉟㊱-㊿]|注\d*|\*+)$/;

function getAnchorTypes(a: Element): Set<string> {
  const nsType = a.getAttributeNS?.('http://www.idpf.org/2007/ops', 'type') ?? '';
  const plainType = a.getAttribute('type') ?? '';
  return new Set(`${nsType} ${plainType}`.toLowerCase().split(/\s+/).filter(Boolean));
}

function isFootnoteBacklink(a: HTMLAnchorElement): boolean {
  const types = getAnchorTypes(a);
  const roles = new Set((a.getAttribute('role') ?? '').toLowerCase().split(/\s+/).filter(Boolean));
  if (types.has('backlink') || roles.has('doc-backlink')) return true;
  if (a.closest('aside, li[class*="footnote"], li[class*="endnote"], p.note, p.footnote')) return true;

  const p = a.closest('p');
  if (p) {
    try {
      const beforeRange = p.ownerDocument.createRange();
      beforeRange.setStart(p, 0);
      beforeRange.setEndBefore(a);
      if (beforeRange.toString().trim().length === 0) {
        const aLen = (a.textContent ?? '').trim().length;
        const pLen = (p.textContent ?? '').trim().length;
        if (aLen > 0 && pLen - aLen >= 4) return true;
      }
    } catch {
      // Ignore range errors on detached nodes
    }
  }
  return false;
}

function isFootnoteReference(a: HTMLAnchorElement, href: string): boolean {
  if (!href.includes('#')) return false;
  if (isFootnoteBacklink(a)) return false;

  const types = getAnchorTypes(a);
  const roles = new Set((a.getAttribute('role') ?? '').toLowerCase().split(/\s+/).filter(Boolean));
  if (
    types.has('noteref') ||
    types.has('glossref') ||
    types.has('biblioref') ||
    roles.has('doc-noteref') ||
    roles.has('doc-glossref') ||
    roles.has('doc-biblioref')
  ) {
    return true;
  }
  if (a.querySelector('img.duokan-footnote, img[class*="footnote"], img[class*="noteref"]')) {
    return true;
  }

  const label = (a.textContent ?? '').trim();
  if (!label || label.length > 12) return false;
  if (FOOTNOTE_MARKER_RE.test(label)) return true;

  const isSup = a.matches('sup') || Boolean(a.querySelector('sup')) || Boolean(a.closest('sup'));
  return isSup && label.length <= 8;
}

const FOOTNOTE_SAFE_HTML_TAGS = new Set([
  'div', 'p', 'span', 'br', 'hr',
  'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'sub', 'sup', 'small', 'mark', 'code', 'pre',
  'blockquote', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'figure', 'figcaption',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
  'ruby', 'rt', 'rp',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'img', 'a',
]);

const FOOTNOTE_SAFE_SVG_TAGS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'defs', 'symbol', 'use', 'image', 'clippath', 'mask',
  'lineargradient', 'radialgradient', 'stop', 'title', 'desc',
]);

const FOOTNOTE_SAFE_SVG_ATTRS = new Set([
  'viewbox', 'width', 'height', 'preserveaspectratio', 'xmlns',
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'stroke-dasharray', 'stroke-opacity', 'opacity', 'transform',
  'd', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'points', 'offset',
  'stop-color', 'stop-opacity', 'text-anchor', 'font-size', 'font-weight', 'font-family',
  'clip-path', 'mask', 'id', 'href', 'xlink:href',
]);

const FOOTNOTE_DROP_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'link', 'meta', 'foreignobject',
]);

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

function isSafeFootnoteMediaUrl(url: string): boolean {
  const trimmed = url.trim();
  return /^(?:blob:|data:image\/|https?:\/\/)/i.test(trimmed);
}

function guessImageMimeFromPath(path: string): string | undefined {
  const lower = path.split(/[?#]/)[0].toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.avif')) return 'image/avif';
  return undefined;
}

function resolveFootnoteContainer(
  targetDoc: Document,
  anchorFn: (doc: Document) => Element | Range | null | undefined
): Element | null {
  const raw = anchorFn(targetDoc);
  let el: Element | null =
    raw instanceof Element
      ? raw
      : raw && 'startContainer' in raw
        ? (raw.startContainer.nodeType === 1
            ? (raw.startContainer as Element)
            : raw.startContainer.parentElement)
        : null;
  if (!el) return null;

  const target = el;
  if (target.matches('aside, li, dd, figure, img, svg, table')) {
    return target;
  }

  const semanticBox = target.closest(
    'aside, li, dd, figure, [role="doc-footnote"], [role="doc-endnote"], [role="doc-rearnote"]'
  );
  if (
    semanticBox &&
    semanticBox !== targetDoc.body &&
    (semanticBox.textContent ?? '').trim().length <= 2400 &&
    semanticBox.querySelectorAll('p[id], div[id], li[id], aside[id]').length <= 1
  ) {
    return semanticBox;
  }

  while (el && el.matches(FOOTNOTE_INLINE_SELECTOR)) {
    const parent: Element | null = el.parentElement;
    if (!parent || parent === targetDoc.body) break;
    el = parent;
  }
  if (!el || el === targetDoc.body) {
    const sibling = target.nextElementSibling;
    if (sibling && !sibling.matches(FOOTNOTE_INLINE_SELECTOR)) el = sibling;
    else return null;
  }

  // If the anchor landed on a paragraph inside a dedicated footnote wrapper, include the wrapper (e.g. text + figure)
  const parent = el.parentElement;
  if (
    parent &&
    parent !== targetDoc.body &&
    (parent.matches('aside, li, dd, figure') ||
      /(?:footnote|endnote|rearnote|duokan-footnote-item|note-content|note-body)/i.test(
        `${parent.className ?? ''} ${parent.getAttribute('epub:type') ?? ''}`
      )) &&
    (parent.textContent ?? '').trim().length <= 2400
  ) {
    return parent;
  }

  // Collect immediately following media-only sibling (common pattern: <p id="fn1">[1] 图注</p><figure><img></figure>)
  const next = el.nextElementSibling;
  if (
    next &&
    !next.id &&
    (next.matches('figure, img, svg') ||
      (next.matches('p, div') &&
        Boolean(next.querySelector('img, svg')) &&
        (next.textContent ?? '').trim().length <= 160))
  ) {
    const wrapper = targetDoc.createElement('div');
    wrapper.appendChild(el.cloneNode(true));
    wrapper.appendChild(next.cloneNode(true));
    return wrapper;
  }

  return el;
}

function isRedundantBacklinkElement(el: Element): boolean {
  if (el.tagName.toLowerCase() !== 'a') return false;
  const types = getAnchorTypes(el);
  const roles = new Set((el.getAttribute('role') ?? '').toLowerCase().split(/\s+/).filter(Boolean));
  if (types.has('backlink') || roles.has('doc-backlink')) return true;
  const txt = (el.textContent ?? '').trim();
  if (/^[↩↵↑⬆▲▴↺⤾]+$/.test(txt)) return true;
  return false;
}

function stripLeadingMarkerFromDom(root: HTMLElement, markerLabel: string): void {
  const cleanMarker = markerLabel.trim();
  if (!cleanMarker) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const raw = node.nodeValue ?? '';
    const trimmedStart = raw.replace(/^\s+/, '');
    if (!trimmedStart) continue;
    if (trimmedStart.startsWith(cleanMarker)) {
      const rest = trimmedStart.slice(cleanMarker.length).replace(/^[\s:：、.．-]+/, '');
      node.nodeValue = rest;
    }
    break;
  }
}

async function resolveFootnoteMediaUrls(
  root: Element,
  view: FoliateView,
  targetSection: any
): Promise<{ blobUrls: string[]; unresolvedCount: number }> {
  const blobUrls: string[] = [];
  let unresolvedCount = 0;
  const mediaEls: Element[] = [];
  const rootTag = root.tagName.toLowerCase();
  if (rootTag === 'img' || rootTag === 'image') mediaEls.push(root);
  mediaEls.push(...Array.from(root.querySelectorAll('img, image')));

  for (const mediaEl of mediaEls) {
    const isSvgImage = mediaEl.tagName.toLowerCase() === 'image';
    const rawUrl = isSvgImage
      ? mediaEl.getAttribute('href') || mediaEl.getAttributeNS(XLINK_NS, 'href') || mediaEl.getAttribute('xlink:href')
      : mediaEl.getAttribute('src');
    if (!rawUrl) continue;
    const trimmed = rawUrl.trim();
    if (!trimmed || isSafeFootnoteMediaUrl(trimmed)) continue;

    let resolvedUrl: string | null = null;
    try {
      const resolvedPath = (targetSection?.resolveHref?.(trimmed) ?? trimmed).split('#')[0];
      const decodedPath = decodeURI(resolvedPath);
      const book = view.book;
      if (typeof book?.getDirectURL === 'function') {
        const direct =
          book.getDirectURL(decodedPath) ||
          (decodedPath !== resolvedPath ? book.getDirectURL(resolvedPath) : null);
        if (direct && isSafeFootnoteMediaUrl(direct)) {
          resolvedUrl = direct;
        }
      }
      if (!resolvedUrl && typeof book?.loadBlob === 'function') {
        const rawBlob =
          (await book.loadBlob(decodedPath).catch(() => null)) ??
          (decodedPath !== resolvedPath ? await book.loadBlob(resolvedPath).catch(() => null) : null);
        if (rawBlob) {
          const manifestItem = book?.resources?.getItemByHref?.(decodedPath) ?? book?.resources?.getItemByHref?.(resolvedPath);
          const mime = rawBlob.type || manifestItem?.mediaType || guessImageMimeFromPath(decodedPath);
          const typedBlob = mime && rawBlob.type !== mime ? new Blob([rawBlob], { type: mime }) : rawBlob;
          resolvedUrl = URL.createObjectURL(typedBlob);
          blobUrls.push(resolvedUrl);
        }
      }
    } catch {
      // Fallback handled by caller via targetSection.load()
    }

    if (resolvedUrl) {
      if (isSvgImage) {
        mediaEl.setAttribute('href', resolvedUrl);
        mediaEl.removeAttribute('xlink:href');
      } else {
        mediaEl.setAttribute('src', resolvedUrl);
      }
    } else {
      unresolvedCount++;
    }
  }

  return { blobUrls, unresolvedCount };
}

function sanitizeFootnoteNode(node: Node, inSvg: boolean): Node | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return document.createTextNode(node.nodeValue ?? '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;

  const srcEl = node as Element;
  const tag = srcEl.tagName.toLowerCase();
  if (FOOTNOTE_DROP_TAGS.has(tag)) return null;
  if (!inSvg && isRedundantBacklinkElement(srcEl)) return null;

  const enteringSvg = inSvg || tag === 'svg';
  if (enteringSvg) {
    if (!FOOTNOTE_SAFE_SVG_TAGS.has(tag)) return null;
    const svgEl = document.createElementNS(SVG_NS, srcEl.localName || tag);
    for (const attr of Array.from(srcEl.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || name === 'style') continue;
      if (!FOOTNOTE_SAFE_SVG_ATTRS.has(name)) continue;
      if (name === 'href' || name === 'xlink:href') {
        const val = attr.value.trim();
        if (!val.startsWith('#') && !isSafeFootnoteMediaUrl(val)) continue;
        svgEl.setAttribute('href', val);
        continue;
      }
      svgEl.setAttribute(attr.name, attr.value);
    }
    for (const child of Array.from(srcEl.childNodes)) {
      const cleanChild = sanitizeFootnoteNode(child, true);
      if (cleanChild) svgEl.appendChild(cleanChild);
    }
    return svgEl;
  }

  if (tag === 'img') {
    const src = srcEl.getAttribute('src')?.trim() ?? '';
    if (!isSafeFootnoteMediaUrl(src)) return null;
    const img = document.createElement('img');
    img.src = src;
    const alt = srcEl.getAttribute('alt')?.trim();
    if (alt) img.alt = alt;
    const title = srcEl.getAttribute('title')?.trim();
    if (title) img.title = title;
    img.loading = 'eager';
    return img;
  }

  // Convert links to spans inside popup so clicks never navigate away from the reader
  const outTag = tag === 'a' ? 'span' : /^h[1-6]$/.test(tag) ? 'p' : FOOTNOTE_SAFE_HTML_TAGS.has(tag) ? tag : 'span';
  const outEl = document.createElement(outTag);
  if (/^h[1-6]$/.test(tag)) {
    outEl.className = 'ab-fn-heading';
  }
  if (outTag === 'td' || outTag === 'th') {
    const colspan = srcEl.getAttribute('colspan');
    const rowspan = srcEl.getAttribute('rowspan');
    if (colspan && /^\d+$/.test(colspan)) outEl.setAttribute('colspan', colspan);
    if (rowspan && /^\d+$/.test(rowspan)) outEl.setAttribute('rowspan', rowspan);
  }
  for (const child of Array.from(srcEl.childNodes)) {
    const cleanChild = sanitizeFootnoteNode(child, false);
    if (cleanChild) outEl.appendChild(cleanChild);
  }
  return outEl;
}

function buildSanitizedFootnote(
  containerEl: Element,
  markerLabel: string
): { html: string; text: string; hasMedia: boolean } | null {
  const root = document.createElement('div');
  const tag = containerEl.tagName.toLowerCase();
  if (tag === 'img' || tag === 'svg' || tag === 'figure' || tag === 'table') {
    const clean = sanitizeFootnoteNode(containerEl, false);
    if (clean) root.appendChild(clean);
  } else {
    for (const child of Array.from(containerEl.childNodes)) {
      const clean = sanitizeFootnoteNode(child, false);
      if (clean) root.appendChild(clean);
    }
  }
  stripLeadingMarkerFromDom(root, markerLabel);

  // Drop empty paragraphs/spans left over after stripping backlink markers
  for (const el of Array.from(root.querySelectorAll('p, div, span'))) {
    if (!el.querySelector('img, svg, br, hr, table') && !(el.textContent ?? '').trim()) {
      el.remove();
    }
  }

  const hasMedia = Boolean(root.querySelector('img, svg'));
  const text = (root.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (!hasMedia && !text) return null;
  if (text.length > 2400) return null;

  return {
    html: root.innerHTML,
    text,
    hasMedia,
  };
}

async function extractFootnotePayload(
  view: FoliateView,
  sectionIndex: number,
  targetSection: any,
  anchorFn: (doc: Document) => Element | Range | null | undefined,
  markerLabel: string
): Promise<{ html: string; text: string; hasMedia: boolean; blobUrls: string[] } | null> {
  // Fast path: reuse already-loaded live document when the footnote lives in a mounted section
  const liveContent = view.renderer?.getContents?.()?.find((c) => c.index === sectionIndex);
  if (liveContent?.doc) {
    const liveContainer = resolveFootnoteContainer(liveContent.doc, anchorFn);
    if (liveContainer) {
      const cloned = liveContainer.cloneNode(true) as Element;
      const { blobUrls } = await resolveFootnoteMediaUrls(cloned, view, targetSection);
      const built = buildSanitizedFootnote(cloned, markerLabel);
      if (built) return { ...built, blobUrls };
      blobUrls.forEach((u) => URL.revokeObjectURL(u));
    }
  }

  // Cross-section path: parse raw document and resolve only the media referenced by this footnote
  if (typeof targetSection?.createDocument === 'function') {
    const rawDoc: Document = await targetSection.createDocument();
    const rawContainer = resolveFootnoteContainer(rawDoc, anchorFn);
    if (rawContainer) {
      const cloned = rawContainer.cloneNode(true) as Element;
      const { blobUrls, unresolvedCount } = await resolveFootnoteMediaUrls(cloned, view, targetSection);
      if (unresolvedCount === 0) {
        const built = buildSanitizedFootnote(cloned, markerLabel);
        if (built) return { ...built, blobUrls };
        blobUrls.forEach((u) => URL.revokeObjectURL(u));
        return null;
      }
      // Fallback for formats without book.loadBlob (e.g. MOBI/AZW3): use section.load() with replaced resource URLs
      blobUrls.forEach((u) => URL.revokeObjectURL(u));
    }
  }

  if (typeof targetSection?.load === 'function') {
    const sectionUrl = await targetSection.load();
    if (typeof sectionUrl === 'string') {
      const resp = await fetch(sectionUrl);
      const htmlStr = await resp.text();
      const mime = resp.headers.get('content-type')?.includes('xml') ? 'application/xhtml+xml' : 'text/html';
      let parsed = new DOMParser().parseFromString(htmlStr, mime);
      if (parsed.querySelector('parsererror')) {
        parsed = new DOMParser().parseFromString(htmlStr, 'text/html');
      }
      const loadedContainer = resolveFootnoteContainer(parsed, anchorFn);
      if (loadedContainer) {
        const built = buildSanitizedFootnote(loadedContainer, markerLabel);
        if (built) return { ...built, blobUrls: [] };
      }
    }
  }

  return null;
}

function drawStyledAnnotation(
  rects: DOMRectList | DOMRect[],
  options: {
    color?: HighlightColor | string;
    style?: HighlightStyle;
    hasNote?: boolean;
    flash?: boolean;
    isDark?: boolean;
    bg?: string;
    writingMode?: string;
  } = {}
): SVGGElement {
  const g = document.createElementNS(SVG_NS, 'g');
  const spec = getHighlightColorSpec(options.color);
  const style: HighlightStyle = options.style ?? 'highlight';
  const isDark = Boolean(options.isDark);
  const strokeColor = isDark ? spec.strokeDark : spec.strokeLight;

  if (style === 'underline') {
    const base = Overlayer.underline(rects, {
      color: strokeColor,
      width: 2,
      writingMode: options.writingMode,
    });
    g.append(base);
  } else if (style === 'squiggly') {
    const base = Overlayer.squiggly(rects, {
      color: strokeColor,
      width: 1.75,
      writingMode: options.writingMode,
    });
    g.append(base);
  } else {
    const base = Overlayer.highlight(rects, {
      color: isDark ? spec.overlayDark : spec.overlayLight,
    });
    base.style.opacity = isDark ? '0.36' : '0.42';
    g.append(base);
  }

  if (options.hasNote && rects.length > 0) {
    let lastRect: DOMRect | null = null;
    for (let i = rects.length - 1; i >= 0; i--) {
      if (rects[i].width > 1 && rects[i].height > 1) {
        lastRect = rects[i];
        break;
      }
    }
    if (lastRect) {
      const dot = document.createElementNS(SVG_NS, 'circle');
      dot.setAttribute('cx', String(lastRect.right + 1));
      dot.setAttribute('cy', String(Math.max(4, lastRect.top + 3)));
      dot.setAttribute('r', '3.3');
      dot.setAttribute('fill', strokeColor);
      dot.setAttribute('stroke', options.bg ?? (isDark ? '#1C1C1E' : '#FFFFFF'));
      dot.setAttribute('stroke-width', '1.4');
      g.append(dot);
    }
  }

  if (options.flash) {
    const outline = Overlayer.outline(rects, {
      color: isDark ? 'rgba(232, 134, 92, 0.85)' : 'rgba(198, 90, 46, 0.78)',
      width: 2.2,
      radius: 4,
    });
    g.append(outline);
  }

  return g;
}

function clampSection(index: number, count: number): number {
  return Math.max(0, Math.min(count - 1, index));
}

function readingPositionCfi(view: FoliateView | null): string | undefined {
  const location = view?.lastLocation;
  if (!view || !location) return undefined;
  if (!location.range || !location.section) return location.cfi;
  const range = location.range;
  const doc = range.startContainer.ownerDocument;
  const frame = doc?.defaultView?.frameElement?.getBoundingClientRect();
  if (doc && frame && !view.renderer.scrolled) {
    // A paragraph at the column boundary may reflow onto the previous page.
    const topInset = Math.min(80, window.innerHeight * 0.12);
    for (const rect of range.getClientRects()) {
      const left = Math.max(rect.left, -frame.left);
      const right = Math.min(rect.right, window.innerWidth - frame.left);
      const top = Math.max(rect.top, Math.max(0, -frame.top) + topInset);
      const bottom = Math.min(rect.bottom, window.innerHeight - frame.top);
      if (right - left < 2 || bottom - top < 2) continue;
      const x = (left + right) / 2;
      const y = (top + bottom) / 2;
      const caret = doc.caretPositionFromPoint?.(x, y);
      const fallback = caret ? null : doc.caretRangeFromPoint?.(x, y);
      const node = caret?.offsetNode ?? fallback?.startContainer;
      const offset = caret?.offset ?? fallback?.startOffset;
      if (node?.nodeType !== Node.TEXT_NODE || offset == null || !range.isPointInRange(node, offset)) continue;
      const point = doc.createRange();
      point.setStart(node, offset);
      point.collapse(true);
      return view.getCFI(location.section.current, point);
    }
  }
  const point = range.cloneRange();
  point.collapse(true);
  return view.getCFI(location.section.current, point);
}

async function moveToLocation(view: FoliateView, target: JumpTarget) {
  const { renderer } = view;
  const { chapterIndex, cfi, href, anchor, sectionPage } = target;
  const locator = cfi ?? href;
  if (locator && view.resolveNavigation(locator)) {
    await view.goTo(locator);
    return;
  }
  if (anchor != null && renderer.goTo) {
    await renderer.goTo({ index: chapterIndex, anchor });
    return;
  }
  await view.goTo(chapterIndex);
  if (!sectionPage || sectionPage <= 1 || view.lastLocation?.section?.current !== chapterIndex) return;
  if (renderer.scrolled && renderer.size && renderer.viewSize) {
    await renderer.goTo?.({ index: chapterIndex, anchor: Math.min(1, (sectionPage - 1) * renderer.size / renderer.viewSize) });
  } else if (renderer.pages && renderer.pages > 3) {
    await renderer.goTo?.({ index: chapterIndex, anchor: Math.min(1, (sectionPage - 1) / (renderer.pages - 3)) });
  }
}

function formatRelativeDate(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return '今天';
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return '昨天';
  }
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export const ReaderView: React.FC<ReaderViewProps> = ({
  book,
  initialLocation,
  nextSeriesBook,
  bookmarks,
  highlights,
  bookNotes,
  allNoteTags,
  settings,
  onUpdateSettings,
  onUpdateProgress,
  onAddBookmark,
  onDeleteBookmark,
  onAddHighlight,
  onUpdateHighlight,
  onDeleteHighlight,
  onCreateBookNote,
  onUpdateBookNote,
  onDeleteBookNote,
  onOpenExport,
  onNotify,
  onOpenNextBook,
  onExit,
  onIframeKeyDown,
}) => {
  const palette = resolveAppleTheme(settings.theme, settings.darkAppearance);
  const isPdf = book.format === 'pdf';
  const [bookPdfPrefs, setBookPdfPrefs] = useState<BookPdfPrefs>(() =>
    isPdf ? loadBookPdfPrefs(book.id) : {}
  );
  useEffect(() => {
    setBookPdfPrefs(isPdf ? loadBookPdfPrefs(book.id) : {});
  }, [book.id, isPdf]);

  const effectivePdfViewMode: PdfViewMode =
    bookPdfPrefs.viewMode ?? settings.pdfViewMode ?? 'scroll';
  const effectivePdfZoom = bookPdfPrefs.zoom ?? settings.pdfZoom ?? 100;
  const effectivePdfMarginCrop = bookPdfPrefs.marginCrop ?? settings.pdfMarginCrop ?? 'off';
  const effectivePdfCropPercent = bookPdfPrefs.cropPercent ?? settings.pdfCropPercent ?? 8;
  const effectivePdfSeparateCover = bookPdfPrefs.separateCover ?? settings.pdfSeparateCover ?? true;
  const effectivePdfRotation = bookPdfPrefs.rotation ?? settings.pdfRotation ?? 0;
  const effectivePdfColorMode: PdfColorMode =
    bookPdfPrefs.colorMode !== undefined
      ? bookPdfPrefs.colorMode === 'dark-invert' && !palette.isDark
        ? 'original'
        : bookPdfPrefs.colorMode
      : resolvePdfColorMode(settings, palette.isDark);
  const effectivePdfShowThumbnails =
    bookPdfPrefs.showThumbnails ?? settings.pdfShowThumbnails ?? false;

  const updatePdfPref = useCallback(
    (patch: BookPdfPrefs) => {
      setBookPdfPrefs((prev) => {
        const next = { ...prev, ...patch };
        saveBookPdfPrefs(book.id, patch);
        return next;
      });
      const settingsPatch: Partial<ReaderSettings> = {};
      if (patch.viewMode !== undefined) settingsPatch.pdfViewMode = patch.viewMode;
      if (patch.zoom !== undefined) settingsPatch.pdfZoom = patch.zoom;
      if (patch.marginCrop !== undefined) settingsPatch.pdfMarginCrop = patch.marginCrop;
      if (patch.cropPercent !== undefined) settingsPatch.pdfCropPercent = patch.cropPercent;
      if (patch.separateCover !== undefined) settingsPatch.pdfSeparateCover = patch.separateCover;
      if (patch.rotation !== undefined) settingsPatch.pdfRotation = patch.rotation;
      if (patch.colorMode !== undefined) {
        settingsPatch.pdfColorMode = patch.colorMode;
        settingsPatch.pdfInvertDark = patch.colorMode === 'dark-invert';
      }
      if (patch.showThumbnails !== undefined) settingsPatch.pdfShowThumbnails = patch.showThumbnails;
      if (Object.keys(settingsPatch).length > 0) {
        onUpdateSettings(settingsPatch);
      }
    },
    [book.id, onUpdateSettings]
  );

  const isScrollMode = isPdf ? effectivePdfViewMode === 'scroll' : settings.scrollMode;
  const usesFileSource = !isPdf && book.format !== 'txt' && book.format !== 'md' && Boolean(book.localFile || book.epubUrl);
  const initialLocationRef = useRef(initialLocation);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const onIframeKeyDownRef = useRef(onIframeKeyDown);
  onIframeKeyDownRef.current = onIframeKeyDown;

  const initialPdfLoc = useMemo(() => {
    if (!isPdf) return null;
    const fromLoc =
      parsePdfLocator(initialLocation?.cfi) ??
      parsePdfLocator(initialLocation?.href) ??
      parsePdfLocator(book.lastCfi);
    const maxPages = Math.max(1, book.pageCount || book.chapters.length || 1);
    const pageIndex = clampSection(
      fromLoc?.pageIndex ?? initialLocation?.chapterIndex ?? book.currentChapterIndex,
      maxPages
    );
    return { pageIndex, yRatio: fromLoc?.yRatio ?? 0 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id, isPdf]);

  const [pdfPageCount, setPdfPageCount] = useState<number>(() =>
    Math.max(1, book.pageCount || book.chapters.length || 1)
  );
  const [pdfPageLabels, setPdfPageLabels] = useState<string[] | null>(null);
  const [pdfScannedLikely, setPdfScannedLikely] = useState(false);
  const [pdfErrorMessage, setPdfErrorMessage] = useState<string | null>(null);
  const pdfYRatioRef = useRef<number>(initialPdfLoc?.yRatio ?? 0);
  const pdfProgressTimerRef = useRef<number | null>(null);

  const [chapterIndex, setChapterIndex] = useState(
    () => (isPdf ? (initialPdfLoc?.pageIndex ?? 0) : book.currentChapterIndex)
  );
  const [sectionPage, setSectionPage] = useState(1);
  const [sectionTotalPages, setSectionTotalPages] = useState(1);
  const [locationCfi, setLocationCfi] = useState<string | undefined>(() =>
    isPdf && initialPdfLoc ? formatPdfLocator(initialPdfLoc.pageIndex, initialPdfLoc.yRatio) : undefined
  );
  const [locationCfiPos, setLocationCfiPos] = useState<{ chapterIndex: number; sectionPage: number } | null>(null);
  const [openAttempt, setOpenAttempt] = useState(0);
  const [openState, setOpenState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [bookPercent, setBookPercent] = useState(
    Math.max(
      1,
      book.progressPercent ||
        Math.round(
          (((isPdf ? initialPdfLoc?.pageIndex ?? 0 : book.currentChapterIndex) + 1) /
            Math.max(1, isPdf ? book.pageCount || book.chapters.length : book.chapters.length)) *
            100
        )
    )
  );
  const [bookExactPercent, setBookExactPercent] = useState<number>(
    book.progressExact ?? book.progressPercent ?? 0
  );

  // Chrome & overlay states
  const [chromeVisible, setChromeVisible] = useState(true);
  const [activePopover, setActivePopover] = useState<ActivePopover>('none');
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [searchScope, setSearchScope] = useState<'all' | 'read' | 'current-vol' | 'pick-vol'>('all');
  const [searchPickVolPos, setSearchPickVolPos] = useState<number | null>(null);
  const [bookmarksScope, setBookmarksScope] = useState<'all' | 'volume'>('all');
  const [bookmarkMenu, setBookmarkMenu] = useState<BookmarkContextMenu | null>(null);
  const [selectionMenu, setSelectionMenu] = useState<SelectionMenuState | null>(null);
  const [selectionBarPos, setSelectionBarPos] = useState<SelectionBarPos | null>(null);
  const selectionBarRef = useRef<HTMLDivElement | null>(null);
  const [activeAnnotation, setActiveAnnotation] = useState<ActiveAnnotationBubble | null>(null);
  const [annotationBubblePos, setAnnotationBubblePos] = useState<SelectionBarPos | null>(null);
  const annotationBubbleRef = useRef<HTMLDivElement | null>(null);
  const [notesDocked, setNotesDocked] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('folio.notesDocked') === '1';
    } catch {
      return false;
    }
  });
  const [notesDockVisible, setNotesDockVisible] = useState<boolean>(false);
  const [notesDockWidth, setNotesDockWidth] = useState<number>(() => {
    try {
      const n = Number(window.localStorage.getItem('folio.notesDockWidth'));
      if (Number.isFinite(n) && n >= 300 && n <= 460) return Math.round(n);
    } catch {
      // ignore
    }
    return 340;
  });
  const [dockResizing, setDockResizing] = useState(false);
  const [bookmarkPopAnim, setBookmarkPopAnim] = useState(false);

  // Jump-back history stack (bottom-left ↶ page badge)
  const [jumpStack, setJumpStack] = useState<JumpHistoryEntry[]>([]);

  // Scrubber hover / drag state — default to Current Volume ('volume') for multi-volume books
  const [scrubberScope, setScrubberScope] = useState<'volume' | 'book'>('volume');
  const [footerMetricMode, setFooterMetricMode] = useState<'chapter' | 'volume' | 'book'>('chapter');
  const [runningTitleMode, setRunningTitleMode] = useState<'book' | 'chapter'>(() => {
    try {
      return window.localStorage.getItem('folio.runningTitleMode') === 'chapter' ? 'chapter' : 'book';
    } catch {
      return 'book';
    }
  });
  const [scrubberDragPage, setScrubberDragPage] = useState<number | null>(null);
  const scrubberPointerRef = useRef<{ x: number; atCurrentPage: boolean } | null>(null);
  const tocScrollTopRef = useRef(0);
  const [tocVirtualAnchor, setTocVirtualAnchor] = useState(0);
  const [tocViewportHeight, setTocViewportHeight] = useState(440);
  const [tocLocating, setTocLocating] = useState(false);
  const [tocLocateSeq, setTocLocateSeq] = useState(0);
  const [tocActiveOffscreen, setTocActiveOffscreen] = useState(false);
  const [tocLocateTrigger, setTocLocateTrigger] = useState(0);
  const pendingTocLocateRef = useRef<'open' | 'manual' | null>(null);
  const pendingJumpVolPosRef = useRef<number | null>(null);
  const pendingCollapseScrollTopRef = useRef<number | null>(null);
  const [tocExpanded, setTocExpanded] = useState<Set<number>>(() => {
    try {
      const raw = window.localStorage.getItem(`folio.tocExpanded.${book.id}`);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) return new Set(arr.filter((v) => typeof v === 'number'));
      }
    } catch {
      // ignore
    }
    return new Set<number>();
  });
  const [tocOverviewMode, setTocOverviewMode] = useState(false);
  const [tocReversed, setTocReversed] = useState(false);
  const [tocFilter, setTocFilter] = useState('');
  const [volumeMilestoneMsg, setVolumeMilestoneMsg] = useState<string | null>(null);
  const [nextBookDismissed, setNextBookDismissed] = useState(false);

  // Footnote & illustration modal (kept for EPUB rich content)
  const [activeFootnote, setActiveFootnote] = useState<ActiveFootnote | null>(null);
  const [footnoteLightbox, setFootnoteLightbox] = useState<FootnoteLightboxImage | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  // Release any on-demand blob URLs created for cross-section footnote images
  useEffect(() => {
    setFootnoteLightbox(null);
    const urls = activeFootnote?.blobUrls;
    return () => {
      urls?.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [activeFootnote]);
  const [isExiting, setIsExiting] = useState(false);

  // Real EPUB state (populated when opening a real .epub via foliate-js)
  const [realToc, setRealToc] = useState<TocItem[]>([]);
  const [sectionCount, setSectionCount] = useState<number>(usesFileSource ? 1 : Math.max(1, book.chapters.length));
  const [sectionSizes, setSectionSizes] = useState<number[]>([]);
  const [calibratedBpp, setCalibratedBpp] = useState<number | null>(null);
  const [knownSectionPages, setKnownSectionPages] = useState<Record<number, number>>({});
  const [currentTocTitle, setCurrentTocTitle] = useState<string>('');
  const [currentTocHref, setCurrentTocHref] = useState<string>('');
  const [liveExcerpt, setLiveExcerpt] = useState<string>('');
  const [epubSearchResults, setEpubSearchResults] = useState<
    Array<{ chapterIndex: number; title: string; pageNumber: number; snippet: string; cfi?: string }>
  >([]);
  const [isSearchingEpub, setIsSearchingEpub] = useState(false);

  // Responsive viewport width & actual reading stage width (shrinks cleanly when notes dock is pinned)
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [stageWidth, setStageWidth] = useState(() => window.innerWidth);
  const readingMainRef = useRef<HTMLDivElement | null>(null);
  const stageWidthRef = useRef(stageWidth);
  stageWidthRef.current = stageWidth;

  const canDockNotes = viewportWidth >= 1120;
  const isNotesDockOpen = canDockNotes && notesDocked && notesDockVisible;

  const foliateHostRef = useRef<HTMLDivElement | null>(null);
  const foliateViewRef = useRef<FoliateView | null>(null);
  const pdfStageRef = useRef<PdfReaderStageHandle | null>(null);
  const tocListRef = useRef<HTMLDivElement | null>(null);
  const tocScrollAnimRef = useRef<number | null>(null);
  const tocLocateStartTimerRef = useRef<number | null>(null);
  const tocLocateEndTimerRef = useRef<number | null>(null);
  const milestoneTimerRef = useRef<number | null>(null);
  const prevVolumeRef = useRef<VolumeInfo | null>(null);
  const suppressMilestoneRef = useRef<boolean>(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const hideChromeTimerRef = useRef<number | null>(null);
  const lastEscTimeRef = useRef<number>(0);
  const flashTimerRef = useRef<number | null>(null);
  const [flashingCfi, setFlashingCfi] = useState<string | null>(null);
  const flashingCfiRef = useRef<string | null>(null);
  flashingCfiRef.current = flashingCfi;

  const chapter = book.chapters[chapterIndex] ?? book.chapters[0];
  const highlightsRef = useRef(highlights);
  highlightsRef.current = highlights;
  const drawnAnnotationsBySectionRef = useRef(new Map<number, Map<string, string>>());
  const cfiSectionCacheRef = useRef(new Map<string, number>());

  const resolveHighlightSection = useCallback((view: FoliateView, highlight: Highlight): number => {
    const cfi = highlight.cfi;
    if (!cfi) return highlight.chapterIndex;
    const cached = cfiSectionCacheRef.current.get(cfi);
    if (cached !== undefined) return cached;
    try {
      const resolved = view.resolveNavigation?.(cfi) as { index?: number; then?: unknown } | undefined;
      if (resolved && typeof resolved.then !== 'function' && typeof resolved.index === 'number' && resolved.index >= 0) {
        cfiSectionCacheRef.current.set(cfi, resolved.index);
        return resolved.index;
      }
    } catch {
      // Fall back to stored chapterIndex
    }
    return highlight.chapterIndex;
  }, []);

  const syncAnnotations = useCallback((view: FoliateView, reloadedSection?: number) => {
    const themePal = resolveAppleTheme(settingsRef.current.theme, settingsRef.current.darkAppearance);
    const isDark = themePal.isDark;
    const bg = themePal.bg;

    const loadedContents = view.renderer?.getContents?.() ?? [];
    const loadedSections = new Set<number>();
    for (const entry of loadedContents) {
      if (typeof entry.index === 'number' && entry.overlayer) {
        loadedSections.add(entry.index);
      }
    }

    const drawnBySection = drawnAnnotationsBySectionRef.current;
    for (const secIdx of Array.from(drawnBySection.keys())) {
      if (!loadedSections.has(secIdx)) drawnBySection.delete(secIdx);
    }
    if (reloadedSection !== undefined) {
      drawnBySection.delete(reloadedSection);
    }

    const targetSections =
      reloadedSection !== undefined
        ? loadedSections.has(reloadedSection)
          ? new Set<number>([reloadedSection])
          : new Set<number>()
        : loadedSections;

    if (targetSections.size === 0) return;

    const desiredBySection = new Map<
      number,
      Array<{ highlight: Highlight; hasNote: boolean; flash: boolean; sig: string }>
    >();
    for (const secIdx of targetSections) {
      desiredBySection.set(secIdx, []);
    }

    for (const highlight of highlightsRef.current) {
      if (!highlight.cfi) continue;
      const secIdx = resolveHighlightSection(view, highlight);
      const bucket = desiredBySection.get(secIdx);
      if (!bucket) continue;
      const hasNote = Boolean(highlight.note?.trim());
      const flash = flashingCfiRef.current === highlight.cfi;
      const sig = `${highlight.color}|${highlight.style ?? 'highlight'}|${hasNote ? '1' : '0'}|${isDark ? '1' : '0'}|${bg}|${flash ? '1' : '0'}`;
      bucket.push({ highlight, hasNote, flash, sig });
    }

    for (const [secIdx, items] of desiredBySection) {
      const prevMap = drawnBySection.get(secIdx) ?? new Map<string, string>();
      const nextMap = new Map<string, string>();
      for (const { highlight, hasNote, flash, sig } of items) {
        const cfi = highlight.cfi!;
        nextMap.set(cfi, sig);
        if (prevMap.get(cfi) !== sig) {
          void view
            .addAnnotation({
              value: cfi,
              color: highlight.color,
              style: highlight.style ?? 'highlight',
              hasNote,
              flash,
            })
            .catch(console.error);
        }
      }
      for (const value of prevMap.keys()) {
        if (!nextMap.has(value)) {
          void view.deleteAnnotation({ value }).catch(console.error);
        }
      }
      drawnBySection.set(secIdx, nextMap);
    }
  }, [resolveHighlightSection]);

  const effectiveToc = useMemo<TocItem[]>(() => {
    if (realToc.length > 0) return realToc;
    if (book.toc && book.toc.length > 0) return book.toc;
    const cached = getCachedBookToc(book);
    if (cached && cached.length > 0) return cached;
    return book.chapters.map((ch) => ({ index: ch.index, title: ch.title, depth: 0 }));
  }, [realToc, book, book.toc, book.chapters]);

  const tocTree = useMemo(() => buildTocTree(effectiveToc), [effectiveToc]);
  const tocTreeRef = useRef(tocTree);
  tocTreeRef.current = tocTree;

  // Exact single active TOC position (handles shared volume/chapter spines & non-monotonic frontmatter)
  const activeTocPos = useMemo(
    () => findActiveTocPos(tocTree, chapterIndex, currentTocHref, currentTocTitle),
    [tocTree, chapterIndex, currentTocHref, currentTocTitle]
  );

  const activeVolume = useMemo(
    () => findVolumeForPos(tocTree, activeTocPos),
    [tocTree, activeTocPos]
  );

  // Persist expanded volume state per book
  useEffect(() => {
    try {
      window.localStorage.setItem(
        `folio.tocExpanded.${book.id}`,
        JSON.stringify(Array.from(tocExpanded))
      );
    } catch {
      // ignore
    }
  }, [book.id, tocExpanded]);

  // Persist running title mode
  const toggleRunningTitleMode = useCallback(() => {
    setRunningTitleMode((prev) => {
      const next = prev === 'book' ? 'chapter' : 'book';
      try {
        window.localStorage.setItem('folio.runningTitleMode', next);
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  // Trigger a whisper-quiet 3.2s milestone pill when sequentially reading across a volume boundary
  useEffect(() => {
    if (openState !== 'ready' || !tocTree.hasVolumes) return;
    const prev = prevVolumeRef.current;
    if (prev && activeVolume && activeVolume.pos !== prev.pos) {
      if (!suppressMilestoneRef.current && activeVolume.ordinal === prev.ordinal + 1) {
        setVolumeMilestoneMsg(`已读完「${prev.title}」 · 进入「${activeVolume.title}」`);
        if (milestoneTimerRef.current) window.clearTimeout(milestoneTimerRef.current);
        milestoneTimerRef.current = window.setTimeout(() => {
          setVolumeMilestoneMsg(null);
          milestoneTimerRef.current = null;
        }, 3200);
      }
    }
    suppressMilestoneRef.current = false;
    prevVolumeRef.current = activeVolume;
  }, [openState, tocTree.hasVolumes, activeVolume]);

  useEffect(
    () => () => {
      if (milestoneTimerRef.current) window.clearTimeout(milestoneTimerRef.current);
    },
    []
  );

  const totalSections = Math.max(
    1,
    isPdf ? pdfPageCount : usesFileSource ? sectionCount : book.chapters.length
  );

  // Reset cached per-chapter page counts & density when layout/typography/stage changes
  const layoutKey = `${book.id}|${settings.fontSize}|${settings.columns}|${settings.marginPercent}|${settings.customLayoutEnabled}|${settings.lineHeight}|${settings.followBookFont}|${settings.customFontScope}|${settings.fontFamily}|${settings.quoteFontEnabled}|${settings.quoteFontFamily}|${Math.round(stageWidth / 8)}`;
  useEffect(() => {
    setKnownSectionPages({});
    setCalibratedBpp(null);
  }, [layoutKey]);

  // Remember actual rendered page count for each visited chapter & calibrate density once per layout
  useEffect(() => {
    if (isPdf || sectionTotalPages < 1) return;
    setKnownSectionPages((prev) =>
      prev[chapterIndex] === sectionTotalPages ? prev : { ...prev, [chapterIndex]: sectionTotalPages }
    );
    if (calibratedBpp === null && sectionSizes.length > 0) {
      const secBytes = sectionSizes[chapterIndex] ?? 0;
      if (sectionTotalPages >= 3 && secBytes > 0) {
        const bpp = Math.max(900, Math.min(8000, Math.round(secBytes / sectionTotalPages)));
        setCalibratedBpp(bpp);
      }
    }
  }, [isPdf, sectionSizes, chapterIndex, sectionTotalPages, calibratedBpp]);

  // Compute deterministic book-wide page mapping weighted by real EPUB section byte sizes
  const pageMetrics = useMemo(() => {
    const chapters = book.chapters;
    if (isPdf) {
      const total = Math.max(1, pdfPageCount);
      const chapterStarts = new Array<number>(total);
      const chapterLens = new Array<number>(total);
      for (let i = 0; i < total; i++) {
        chapterStarts[i] = i + 1;
        chapterLens[i] = 1;
      }
      return {
        chapterStarts,
        chapterLens,
        totalPages: total,
      };
    }

    const effBpp = calibratedBpp ?? 2200;

    if (usesFileSource) {
      const count = Math.max(1, sectionCount);
      const chapterStarts: number[] = [];
      const chapterLens: number[] = [];
      let cursor = 1;
      if (sectionSizes.length === count) {
        for (let i = 0; i < count; i++) {
          chapterStarts.push(cursor);
          const known = knownSectionPages[i];
          const len =
            known != null
              ? known
              : i === chapterIndex && sectionTotalPages >= 1
                ? sectionTotalPages
                : sectionSizes[i] <= 0
                  ? 1
                  : Math.max(1, Math.round(sectionSizes[i] / effBpp));
          chapterLens.push(len);
          cursor += len;
        }
      } else {
        const targetTotal = Math.max(count, book.pageCount || count * 4);
        for (let i = 0; i < count; i++) {
          const start = Math.max(1, Math.round((i / count) * targetTotal) + 1);
          const nextStart = Math.max(start + 1, Math.round(((i + 1) / count) * targetTotal) + 1);
          chapterStarts.push(start);
          chapterLens.push(Math.max(1, nextStart - start));
        }
        cursor = Math.max(targetTotal, count) + 1;
      }
      return {
        chapterStarts,
        chapterLens,
        totalPages: Math.max(count, cursor - 1),
      };
    }

    const rawWeights = chapters.map((ch) =>
      Math.max(180, ch.paragraphs.reduce((acc, p) => acc + p.length, 0))
    );
    const totalWeight = rawWeights.reduce((a, b) => a + b, 0);
    const targetTotal = Math.max(
      chapters.length,
      book.pageCount || Math.round(totalWeight / 380)
    );

    const chapterStarts: number[] = [];
    const chapterLens: number[] = [];
    let cursor = 1;
    for (let i = 0; i < chapters.length; i++) {
      chapterStarts.push(cursor);
      const known = knownSectionPages[i];
      const len =
        known != null
          ? known
          : i === chapterIndex && sectionTotalPages >= 1
            ? sectionTotalPages
            : Math.max(1, Math.round((rawWeights[i] / Math.max(1, totalWeight)) * targetTotal));
      chapterLens.push(len);
      cursor += len;
    }
    return {
      chapterStarts,
      chapterLens,
      totalPages: Math.max(cursor - 1, chapters.length),
    };
  }, [book.chapters, book.pageCount, isPdf, pdfPageCount, usesFileSource, sectionCount, sectionSizes, calibratedBpp, knownSectionPages, chapterIndex, sectionTotalPages]);

  const currentBookPage = useMemo(() => {
    if (isPdf) return chapterIndex + 1;
    const start = pageMetrics.chapterStarts[chapterIndex] ?? 1;
    const estLen = pageMetrics.chapterLens[chapterIndex] ?? 1;
    const clampedPage = Math.max(1, Math.min(estLen, sectionPage));
    return Math.min(pageMetrics.totalPages, start + (clampedPage - 1));
  }, [isPdf, chapterIndex, pageMetrics, sectionPage]);

  const remainingInChapter = Math.max(0, sectionTotalPages - sectionPage);

  // Sync window width & observe reading main container width for docked sidebar reflow
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const el = readingMainRef.current;
    if (!el || typeof ResizeObserver === 'undefined') {
      setStageWidth(viewportWidth);
      return;
    }
    const update = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 120) setStageWidth((prev) => (Math.abs(prev - w) >= 2 ? w : prev));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewportWidth, isNotesDockOpen]);

  useEffect(() => {
    try {
      window.localStorage.setItem('folio.notesDocked', notesDocked ? '1' : '0');
    } catch {
      // ignore
    }
  }, [notesDocked]);

  useEffect(() => {
    try {
      window.localStorage.setItem('folio.notesDockWidth', String(notesDockWidth));
    } catch {
      // ignore
    }
  }, [notesDockWidth]);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    };
  }, []);

  // Close active annotation bubble if its highlight was deleted
  useEffect(() => {
    if (!activeAnnotation) return;
    if (!highlights.some((h) => h.id === activeAnnotation.highlightId)) {
      setActiveAnnotation(null);
    }
  }, [activeAnnotation, highlights]);

  // Keep chrome visible while any popover/modal/menu is open
  const hasAnyOverlay =
    activePopover !== 'none' ||
    customizeOpen ||
    Boolean(selectionMenu) ||
    Boolean(activeAnnotation) ||
    Boolean(bookmarkMenu);
  const hasAnyOverlayRef = useRef(hasAnyOverlay);
  hasAnyOverlayRef.current = hasAnyOverlay;

  // Auto-hide chrome smoothly like macOS Apple Books
  const cursorInChromeZoneRef = useRef(false);
  const scheduleChromeAutoHide = useCallback(() => {
    if (hideChromeTimerRef.current) window.clearTimeout(hideChromeTimerRef.current);
    if (hasAnyOverlayRef.current) return;
    hideChromeTimerRef.current = window.setTimeout(() => {
      if (!cursorInChromeZoneRef.current && !hasAnyOverlayRef.current) {
        setChromeVisible(false);
      }
    }, 3200);
  }, []);

  const revealChrome = useCallback(
    (persist = false) => {
      if (hideChromeTimerRef.current) window.clearTimeout(hideChromeTimerRef.current);
      setChromeVisible(true);
      if (!persist && !hasAnyOverlayRef.current) {
        scheduleChromeAutoHide();
      }
    },
    [scheduleChromeAutoHide]
  );

  useEffect(() => {
    if (hasAnyOverlay) {
      if (hideChromeTimerRef.current) window.clearTimeout(hideChromeTimerRef.current);
      setChromeVisible(true);
    } else {
      scheduleChromeAutoHide();
    }
  }, [hasAnyOverlay, scheduleChromeAutoHide]);

  useEffect(() => {
    return () => {
      if (hideChromeTimerRef.current) window.clearTimeout(hideChromeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const view = foliateViewRef.current;
    if (view && openState === 'ready') syncAnnotations(view);
  }, [highlights, palette.isDark, palette.bg, flashingCfi, openState, syncAnnotations]);

  const triggerHighlightFlash = useCallback((cfi?: string) => {
    if (!cfi) return;
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    setFlashingCfi(cfi);
    flashTimerRef.current = window.setTimeout(() => {
      setFlashingCfi(null);
      flashTimerRef.current = null;
    }, 1150);
  }, []);

  const resolvePdfPageTitle = useCallback(
    (pageIdx: number): string => {
      if (effectiveToc.length > 0) {
        let best: TocItem | null = null;
        for (const t of effectiveToc) {
          if (t.index <= pageIdx && (!best || t.index >= best.index)) {
            best = t;
          }
        }
        if (best?.title) return best.title;
      }
      const lbl = pdfPageLabels?.[pageIdx];
      return lbl ? `第 ${lbl} 页` : `第 ${pageIdx + 1} 页`;
    },
    [effectiveToc, pdfPageLabels]
  );

  // Clean up pending debounced PDF progress timer on unmount
  useEffect(() => {
    return () => {
      if (pdfProgressTimerRef.current) {
        window.clearTimeout(pdfProgressTimerRef.current);
        pdfProgressTimerRef.current = null;
      }
    };
  }, []);

  // Load server-indexed TOC for PDFs when opened directly from library list
  useEffect(() => {
    if (!isPdf || book.localFile) return;
    const cached = getCachedBookToc(book);
    if (cached && cached.length > 0) {
      setRealToc(cached);
      return;
    }
    const ctrl = new AbortController();
    void loadBookToc(book, book.hidden ? 'hidden' : 'normal', ctrl.signal)
      .then((items) => {
        if (!ctrl.signal.aborted && items.length > 0) {
          setRealToc(items);
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [isPdf, book]);

  const jumpToLocation = useCallback(
    (target: JumpTarget, recordJump = false) => {
      const clamped = clampSection(target.chapterIndex, totalSections);
      const view = foliateViewRef.current;
      if (!isPdf && (!view?.renderer || openState !== 'ready')) return;
      const destination = { ...target, chapterIndex: clamped };
      const isDifferent =
        clamped !== chapterIndex ||
        (target.cfi ? target.cfi !== locationCfi : Boolean(target.href) || (target.sectionPage ?? 1) !== sectionPage);
      if (recordJump && isDifferent) {
        suppressMilestoneRef.current = true;
        setJumpStack((prev) => [
          ...prev.slice(-7),
          {
            chapterIndex,
            sectionPage,
            pageNumber: currentBookPage,
            cfi: locationCfi,
          },
        ]);
      }

      if (isPdf) {
        const parsed = parsePdfLocator(target.cfi) ?? parsePdfLocator(target.href);
        const yRatio = parsed ? parsed.yRatio : 0;
        const targetPage = parsed ? clampSection(parsed.pageIndex, totalSections) : clamped;
        const locStr = formatPdfLocator(targetPage, yRatio);
        pdfYRatioRef.current = yRatio;
        setChapterIndex(targetPage);
        setLocationCfi(locStr);
        const exactPct = Math.min(100, Math.max(0, ((targetPage + 1) / totalSections) * 100));
        const pct = Math.max(1, Math.round(exactPct));
        setBookPercent(pct);
        setBookExactPercent(exactPct);
        pdfStageRef.current?.goToPage(targetPage, yRatio, 'auto');
        if (pdfProgressTimerRef.current) {
          window.clearTimeout(pdfProgressTimerRef.current);
          pdfProgressTimerRef.current = null;
        }
        onUpdateProgress(targetPage, pct, locStr, resolvePdfPageTitle(targetPage), {
          progressExact: exactPct,
        });
      } else if (view) {
        void moveToLocation(view, destination).catch(console.error);
      }
    },
    [
      totalSections,
      chapterIndex,
      sectionPage,
      locationCfi,
      currentBookPage,
      isPdf,
      openState,
      onUpdateProgress,
      resolvePdfPageTitle,
    ]
  );

  const jumpToChapter = useCallback(
    (chapterIndex: number, recordJump = false, href?: string) => jumpToLocation({ chapterIndex, href }, recordJump),
    [jumpToLocation]
  );

  const handleJumpBack = useCallback(() => {
    const last = jumpStack[jumpStack.length - 1];
    if (!last) return;
    setJumpStack((prev) => prev.slice(0, -1));
    jumpToLocation(last);
  }, [jumpStack, jumpToLocation]);

  const turnNextPage = useCallback(() => {
    setSelectionMenu(null);
    setActiveAnnotation(null);
    if (isPdf) {
      if (openState === 'ready') pdfStageRef.current?.nextPage();
      return;
    }
    if (openState === 'ready') void foliateViewRef.current?.next();
  }, [isPdf, openState]);

  const turnPrevPage = useCallback(() => {
    setSelectionMenu(null);
    setActiveAnnotation(null);
    if (isPdf) {
      if (openState === 'ready') pdfStageRef.current?.prevPage();
      return;
    }
    if (openState === 'ready') void foliateViewRef.current?.prev();
  }, [isPdf, openState]);

  const toggleCurrentBookmark = useCallback(() => {
    if (openState !== 'ready') return;
    if (isPdf) {
      const targetPage = chapterIndex;
      const locStr = formatPdfLocator(targetPage, pdfYRatioRef.current);
      const resolvedTitle = resolvePdfPageTitle(targetPage);
      const pageLbl = pdfPageLabels?.[targetPage]
        ? `第 ${pdfPageLabels[targetPage]} 页`
        : `第 ${targetPage + 1} 页`;
      const pct = bookPercent;
      setBookmarkPopAnim(true);
      window.setTimeout(() => setBookmarkPopAnim(false), 320);
      void (pdfStageRef.current?.getPageExcerpt(targetPage) ?? Promise.resolve('')).then((snippet) => {
        const excerpt = snippet || `${pageLbl} · ${resolvedTitle}`;
        onAddBookmark(targetPage, excerpt, pct, targetPage + 1, 1, resolvedTitle, locStr);
      });
      return;
    }
    const ch = book.chapters[chapterIndex];
    const resolvedTitle =
      currentTocTitle ||
      effectiveToc.find((t) => t.index === chapterIndex)?.title ||
      ch?.title ||
      book.title;
    const excerpt =
      liveExcerpt ||
      ch?.paragraphs[0]?.slice(0, 64) ||
      resolvedTitle;
    onAddBookmark(chapterIndex, excerpt, bookPercent, currentBookPage, sectionPage, resolvedTitle, locationCfi);
    setBookmarkPopAnim(true);
    window.setTimeout(() => setBookmarkPopAnim(false), 320);
  }, [
    isPdf,
    book.chapters,
    book.title,
    chapterIndex,
    currentTocTitle,
    effectiveToc,
    liveExcerpt,
    bookPercent,
    currentBookPage,
    sectionPage,
    locationCfi,
    openState,
    onAddBookmark,
    pdfPageLabels,
    resolvePdfPageTitle,
  ]);

  const isBookmarkedHere = useMemo(() => {
    if (isPdf) {
      return bookmarks.some((b) => b.chapterIndex === chapterIndex);
    }
    const freshCfi =
      locationCfi &&
      locationCfiPos &&
      locationCfiPos.chapterIndex === chapterIndex &&
      locationCfiPos.sectionPage === sectionPage
        ? locationCfi
        : undefined;
    return bookmarks.some(
      (b) =>
        b.chapterIndex === chapterIndex &&
        (b.cfi && freshCfi ? b.cfi === freshCfi : b.sectionPage == null || b.sectionPage === sectionPage)
    );
  }, [isPdf, bookmarks, chapterIndex, sectionPage, locationCfi, locationCfiPos]);

  const handleExit = useCallback(() => {
    setIsExiting(true);
    window.setTimeout(onExit, 180);
  }, [onExit]);

  // Refs for iframe & wheel-gestures listeners
  const handlersRef = useRef({
    next: turnNextPage,
    prev: turnPrevPage,
    jumpToChapter,
    toggleBookmark: toggleCurrentBookmark,
    exit: handleExit,
    onUpdateProgress,
    revealChrome,
    isScrollMode,
    activePopover,
    customizeOpen,
    selectionMenu,
    activeAnnotation,
    bookmarkMenu,
    activeFootnote,
    footnoteLightbox,
    lightboxOpen,
    chapterIndex,
    sectionPage,
    locationCfi,
    currentBookPage,
    bookExactPercent,
    totalSections,
    bookChapters: book.chapters,
    pdfZoom: effectivePdfZoom,
    pdfRotation: effectivePdfRotation,
    pdfViewMode: effectivePdfViewMode,
    updatePdfPref,
  });

  useEffect(() => {
    handlersRef.current = {
      next: turnNextPage,
      prev: turnPrevPage,
      jumpToChapter,
      toggleBookmark: toggleCurrentBookmark,
      exit: handleExit,
      onUpdateProgress,
      revealChrome,
      isScrollMode,
      activePopover,
      customizeOpen,
      selectionMenu,
      activeAnnotation,
      bookmarkMenu,
      activeFootnote,
      footnoteLightbox,
      lightboxOpen,
      chapterIndex,
      sectionPage,
      locationCfi,
      currentBookPage,
      bookExactPercent,
      totalSections,
      bookChapters: book.chapters,
      pdfZoom: effectivePdfZoom,
      pdfRotation: effectivePdfRotation,
      pdfViewMode: effectivePdfViewMode,
      updatePdfPref,
    };
  }, [
    turnNextPage,
    turnPrevPage,
    jumpToChapter,
    toggleCurrentBookmark,
    handleExit,
    onUpdateProgress,
    revealChrome,
    isScrollMode,
    activePopover,
    customizeOpen,
    selectionMenu,
    activeAnnotation,
    bookmarkMenu,
    activeFootnote,
    footnoteLightbox,
    lightboxOpen,
    chapterIndex,
    sectionPage,
    locationCfi,
    currentBookPage,
    bookExactPercent,
    totalSections,
    book.chapters,
    effectivePdfZoom,
    effectivePdfRotation,
    effectivePdfViewMode,
    updatePdfPref,
  ]);

  // Shared keyboard handler (window + foliate iframe)
  const handleSharedKeyDown = useCallback(
    (e: KeyboardEvent) => {
      const h = handlersRef.current;
      if (e.defaultPrevented) return;
      const hasModifier = e.ctrlKey || e.metaKey || e.altKey;

      const target = e.target as HTMLElement | null;
      const isEditing = Boolean(
        target &&
        (target.isContentEditable ||
          (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) &&
            (target as HTMLInputElement).type !== 'range'))
      );

      // Allow non-editing Backquote (· / `) and Space even if Chinese IME reports keyCode 229
      const isBackquoteKey =
        !hasModifier &&
        !e.shiftKey &&
        (e.key === '·' || e.key === '`' || e.code === 'Backquote');
      const isSpaceKey =
        !hasModifier &&
        (e.key === ' ' || e.key === 'Spacebar' || e.code === 'Space');

      if (!isBackquoteKey && !(!isEditing && isSpaceKey) && (e.isComposing || e.keyCode === 229)) return;

      // Global Tab blocking rule
      if (e.key === 'Tab' && !hasModifier) {
        e.preventDefault();
        return;
      }

      if (e.key === 'Escape' && !hasModifier) {
        e.preventDefault();
        if (e.repeat) return;
        if (h.bookmarkMenu) {
          lastEscTimeRef.current = 0;
          setBookmarkMenu(null);
          return;
        }
        if (h.selectionMenu) {
          lastEscTimeRef.current = 0;
          setSelectionMenu(null);
          return;
        }
        if (h.activeAnnotation) {
          lastEscTimeRef.current = 0;
          setActiveAnnotation(null);
          return;
        }
        if (h.customizeOpen) {
          lastEscTimeRef.current = 0;
          setCustomizeOpen(false);
          return;
        }
        if (h.footnoteLightbox) {
          lastEscTimeRef.current = 0;
          setFootnoteLightbox(null);
          return;
        }
        if (h.lightboxOpen) {
          lastEscTimeRef.current = 0;
          setLightboxOpen(false);
          return;
        }
        if (h.activeFootnote) {
          lastEscTimeRef.current = 0;
          setActiveFootnote(null);
          return;
        }
        if (h.activePopover !== 'none') {
          lastEscTimeRef.current = 0;
          setActivePopover('none');
          return;
        }
        const now = Date.now();
        if (now - lastEscTimeRef.current <= 380) {
          lastEscTimeRef.current = 0;
          h.exit();
          return;
        }
        lastEscTimeRef.current = now;
        setChromeVisible((v) => !v);
        return;
      }

      // Cmd/Ctrl+F opens Apple Books Search popover
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f' && !h.customizeOpen) {
        e.preventDefault();
        setActivePopover('search');
        window.setTimeout(() => searchInputRef.current?.focus(), 40);
        return;
      }

      if (isEditing) return;

      // `e` opens/closes Customize Theme modal (or PDF theme popover)
      if (!hasModifier && !e.shiftKey && (e.key.toLowerCase() === 'e' || e.code === 'KeyE')) {
        e.preventDefault();
        if (e.repeat) return;
        setBookmarkMenu(null);
        setSelectionMenu(null);
        if (isPdf) {
          setChromeVisible(true);
          setActivePopover((cur) => (cur === 'theme' ? 'none' : 'theme'));
        } else {
          setActivePopover('none');
          setCustomizeOpen((v) => !v);
        }
        return;
      }

      if (h.customizeOpen || h.lightboxOpen || h.footnoteLightbox) return;

      // `·` / `` ` `` (Backquote) opens/closes Table of Contents popover
      if (isBackquoteKey) {
        e.preventDefault();
        if (e.repeat) return;
        setBookmarkMenu(null);
        setSelectionMenu(null);
        setActiveAnnotation(null);
        setActivePopover((cur) => (cur === 'toc' ? 'none' : 'toc'));
        return;
      }

      if ((!hasModifier && e.key.toLowerCase() === 'b') ||
          ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'd')) {
        e.preventDefault();
        h.toggleBookmark();
        return;
      }

      if (hasModifier) return;

      if (e.key === '/') {
        e.preventDefault();
        setActivePopover('search');
        window.setTimeout(() => searchInputRef.current?.focus(), 40);
        return;
      }

      if (e.key === '[' || e.key === '【' || e.code === 'BracketLeft') {
        e.preventDefault();
        if (h.chapterIndex > 0) h.jumpToChapter(h.chapterIndex - 1, false);
        return;
      }
      if (e.key === ']' || e.key === '】' || e.code === 'BracketRight') {
        e.preventDefault();
        if (h.chapterIndex < h.totalSections - 1) h.jumpToChapter(h.chapterIndex + 1, false);
        return;
      }

      if (isPdf) {
        if (e.key === '+' || e.key === '=') {
          e.preventDefault();
          h.updatePdfPref({ zoom: Math.min(300, h.pdfZoom + 15) });
          return;
        }
        if (e.key === '-' || e.key === '_') {
          e.preventDefault();
          h.updatePdfPref({ zoom: Math.max(50, h.pdfZoom - 15) });
          return;
        }
        if (e.key === '0') {
          e.preventDefault();
          h.updatePdfPref({ zoom: 100 });
          return;
        }
        if (e.key.toLowerCase() === 'r' || e.code === 'KeyR') {
          e.preventDefault();
          h.updatePdfPref({ rotation: (h.pdfRotation + 90) % 360 });
          return;
        }
        if (
          (h.pdfViewMode === 'scroll' || h.pdfViewMode === 'fit-width') &&
          (e.key === 'ArrowDown' || e.key === 'ArrowUp')
        ) {
          e.preventDefault();
          pdfStageRef.current?.scrollByDelta(e.key === 'ArrowDown' ? 148 : -148);
          return;
        }
      }

      const renderer = foliateViewRef.current?.renderer;
      if (renderer?.scrolled && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault();
        if (e.key === 'ArrowRight') void renderer.nextSection?.();
        else void renderer.prevSection?.();
        return;
      }
      if (renderer?.scrolled && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        if (e.key === 'ArrowDown') void renderer.next?.(128);
        else void renderer.prev?.(128);
        return;
      }

      if (e.key === 'ArrowRight' || e.key === 'PageDown' || (isSpaceKey && !e.shiftKey)) {
        e.preventDefault();
        h.next();
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || (isSpaceKey && e.shiftKey)) {
        e.preventDefault();
        h.prev();
      } else if (e.key === 'Home') {
        e.preventDefault();
        if (isPdf) h.jumpToChapter(0, true);
        else foliateViewRef.current?.goTo(h.chapterIndex);
      } else if (e.key === 'End') {
        e.preventDefault();
        if (isPdf) h.jumpToChapter(Math.max(0, h.totalSections - 1), true);
        else foliateViewRef.current?.renderer?.goTo?.({ index: h.chapterIndex, anchor: 1 });
      }
    },
    [isPdf]
  );

  const handleSharedKeyUp = useCallback((e: KeyboardEvent) => {
    const h = handlersRef.current;
    if (h.customizeOpen || h.lightboxOpen || h.footnoteLightbox) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key !== ' ' && e.key !== 'Spacebar' && e.code !== 'Space') return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.isContentEditable ||
        (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) &&
          (target as HTMLInputElement).type !== 'range'))
    ) {
      return;
    }
    if (target?.closest?.('button')) {
      e.preventDefault();
    }
  }, []);

  useEffect(() => {
    window.addEventListener('keydown', handleSharedKeyDown);
    window.addEventListener('keyup', handleSharedKeyUp);
    return () => {
      window.removeEventListener('keydown', handleSharedKeyDown);
      window.removeEventListener('keyup', handleSharedKeyUp);
    };
  }, [handleSharedKeyDown, handleSharedKeyUp]);

  // Helper: compute foliate-paginator attributes matching Apple Books geometry
  const applyFoliateLayout = useCallback((r: FoliateView['renderer'], cfg: ReaderSettings, width: number) => {
    if (!r) return;
    const themeDefaults = APPLE_BOOK_THEMES[cfg.theme]?.defaults ?? APPLE_BOOK_THEMES.paper.defaults;
    const effMarginPct = cfg.customLayoutEnabled ? cfg.marginPercent : themeDefaults.marginPercent;

    const colCount =
      cfg.columns === 1
        ? 1
        : cfg.columns === 2
          ? width < 640
            ? 1
            : 2
          : width >= 1120
            ? 2
            : 1;

    // Default: fill full page width like Apple Books; `页边空白` inside 自定义 controls custom margins
    const gapPct =
      colCount === 2
        ? Math.max(3.2, Math.min(15, 5.2 + effMarginPct * 0.28))
        : Math.max(3.5, Math.min(20, 6.0 + effMarginPct * 0.36));

    const marginScale = effMarginPct > 0 ? Math.max(0.4, 1 - effMarginPct * 0.012) : 1;
    const maxInline =
      colCount === 2
        ? Math.max(220, Math.floor((width * marginScale) / 2) - 4)
        : Math.max(240, Math.floor(width * marginScale));

    const verticalMargin = width < 640 ? 44 : 52;

    r.setAttribute('flow', cfg.scrollMode ? 'scrolled' : 'paginated');
    r.setAttribute('max-column-count', String(colCount));
    r.setAttribute('max-column-count-portrait', String(colCount));
    r.setAttribute('gap', `${gapPct.toFixed(1)}%`);
    r.setAttribute('margin', `${verticalMargin}px`);
    r.setAttribute('max-inline-size', `${maxInline}px`);

    // Use native Apple Books sheet-slide animation instead of generic horizontal scroll
    r.removeAttribute('animated');
    if (cfg.pageTurnAnimation === 'slide' && !cfg.scrollMode) {
      r.setAttribute('apple-sheet-turn', '');
    } else {
      r.removeAttribute('apple-sheet-turn');
    }

    r.setStyles?.(buildFoliateCSS(cfg));
  }, []);

  // Mount & configure `<foliate-view>` for all reflowable formats
  useEffect(() => {
    const host = foliateHostRef.current;
    if (isPdf || !host) return;

    const foliateBook = usesFileSource ? null : buildFoliateBook(book);
    const view = document.createElement('foliate-view') as FoliateView;
    let cancelled = false;
    let openSettled = false;
    let disposed = false;
    const disposeBook = () => {
      if (disposed || !openSettled) return;
      disposed = true;
      try {
        view.close();
      } catch (error) {
        console.warn('Could not close the reader renderer', error);
      }
      try {
        (view.book ?? foliateBook)?.destroy?.();
      } catch (error) {
        console.warn('Could not release the reader book', error);
      }
    };
    setOpenState('loading');
    drawnAnnotationsBySectionRef.current.clear();
    cfiSectionCacheRef.current.clear();
    setLocationCfiPos(null);
    view.style.display = 'block';
    view.style.width = '100%';
    view.style.height = '100%';
    host.replaceChildren(view);
    foliateViewRef.current = view;

    const docCleanups = new Map<Document, () => void>();
    const sectionExcerpts = new Map<number, string>();
    const wheelCtrl = createPaginatedWheelController({
      onNext: () => handlersRef.current.next(),
      onPrev: () => handlersRef.current.prev(),
      shouldIgnore: (event) =>
        event.ctrlKey || event.metaKey || event.altKey ||
        Boolean(view.renderer?.scrolled) ||
        handlersRef.current.activePopover !== 'none' ||
        handlersRef.current.customizeOpen,
      interactiveSwipe: {
        isEnabled: () =>
          !view.renderer?.scrolled &&
          Boolean(view.renderer?.swipeStart) &&
          view.renderer.hasAttribute('apple-sheet-turn'),
        onStart: () => {
          setSelectionMenu(null);
          setBookmarkMenu(null);
          return Boolean(view.renderer?.swipeStart?.());
        },
        onMove: (deltaX) => {
          view.renderer?.swipeMove?.(deltaX);
        },
        onEnd: (velocityX) => {
          view.renderer?.swipeEnd?.(velocityX);
        },
      },
    });
    wheelCtrl.observe(host);

    const onUnload = (e: Event) => {
      const { doc, index } = (e as CustomEvent<{ doc?: Document; index?: number }>).detail ?? {};
      if (typeof index === 'number') {
        drawnAnnotationsBySectionRef.current.delete(index);
      }
      if (!doc) return;
      docCleanups.get(doc)?.();
      docCleanups.delete(doc);
    };

    let prefetchTimer: number | null = null;

    const onRelocate = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!detail) return;
      const secIdx = detail.section?.current ?? handlersRef.current.chapterIndex;
      const fraction = Number.isFinite(detail.fraction) ? detail.fraction : 0;
      const exactPct = Math.max(0.1, Math.min(100, Math.round(fraction * 1000) / 10));
      const pct = Math.max(1, Math.min(100, Math.round(fraction * 100)));
      const cfi = readingPositionCfi(view);
      const tocTitle = detail.tocItem?.label ? String(detail.tocItem.label).trim() : '';
      const tocHref = detail.tocItem?.href ? String(detail.tocItem.href).trim() : '';
      setChapterIndex(secIdx);
      setBookPercent(pct);
      setBookExactPercent(exactPct);
      setLocationCfi(cfi);
      setCurrentTocTitle(tocTitle);
      setCurrentTocHref(tocHref);
      const cachedExcerpt = sectionExcerpts.get(secIdx);
      if (cachedExcerpt) setLiveExcerpt(cachedExcerpt);

      const renderer = view.renderer;
      let resolvedSecPage: number | null = null;
      if (renderer?.scrolled && renderer.size && renderer.viewSize) {
        const total = Math.max(1, Math.ceil(renderer.viewSize / renderer.size));
        const page = (renderer.end ?? 0) >= renderer.viewSize - 2
          ? total
          : Math.min(total, Math.floor((renderer.start ?? 0) / renderer.size) + 1);
        resolvedSecPage = page;
        setSectionTotalPages(total);
        setSectionPage(page);
      } else if (renderer && typeof renderer.pages === 'number' && renderer.pages > 0) {
        const total = Math.max(1, renderer.pages - 2);
        resolvedSecPage = Math.max(1, Math.min(total, renderer.page ?? 1));
      }
      setLocationCfiPos(
        cfi && resolvedSecPage != null ? { chapterIndex: secIdx, sectionPage: resolvedSecPage } : null
      );

      const curTree = tocTreeRef.current;
      let volTitle: string | undefined;
      let volPct: number | undefined;
      if (curTree.hasVolumes) {
        const pos = findActiveTocPos(curTree, secIdx, tocHref, tocTitle);
        const vol = findVolumeForPos(curTree, pos);
        if (vol) {
          volTitle = vol.title;
          volPct = computeVolumeProgress(vol, pos, pct).percent;
        }
      }
      handlersRef.current.onUpdateProgress(secIdx, pct, cfi, tocTitle || undefined, {
        progressExact: exactPct,
        volumeTitle: volTitle,
        volumePercent: volPct,
      });

      // Quietly prefetch adjacent chapters after current chapter media settles.
      if (prefetchTimer !== null) window.clearTimeout(prefetchTimer);
      prefetchTimer = window.setTimeout(() => {
        prefetchTimer = null;
        if (cancelled) return;
        view.book?.prefetchSection?.(secIdx + 1);
        if (secIdx > 0) view.book?.prefetchSection?.(secIdx - 1);
      }, 350);
    };

    const onDrawAnnotation = (e: Event) => {
      const { annotation, doc, draw } = (e as CustomEvent).detail;
      const writingMode = doc.defaultView?.getComputedStyle(doc.documentElement).writingMode;
      const themePal = resolveAppleTheme(settingsRef.current.theme, settingsRef.current.darkAppearance);
      if (annotation.color === 'underline' && !annotation.style) {
        draw(drawStyledAnnotation, {
          color: 'red',
          style: 'underline',
          hasNote: Boolean(annotation.hasNote),
          flash: Boolean(annotation.flash),
          isDark: themePal.isDark,
          bg: themePal.bg,
          writingMode,
        });
      } else {
        draw(drawStyledAnnotation, {
          color: annotation.color ?? 'yellow',
          style: (annotation.style as HighlightStyle | undefined) ?? 'highlight',
          hasNote: Boolean(annotation.hasNote),
          flash: Boolean(annotation.flash),
          isDark: themePal.isDark,
          bg: themePal.bg,
          writingMode,
        });
      }
    };

    const onShowAnnotation = (e: Event) => {
      const { value, range } = (e as CustomEvent<{ value?: string; index?: number; range?: Range }>).detail ?? {};
      if (!value || !range) return;
      const hl = highlightsRef.current.find((h) => h.cfi === value);
      if (!hl) return;
      const doc = range.startContainer?.ownerDocument;
      const iframeEl = doc?.defaultView?.frameElement as HTMLElement | null;
      const iRect = iframeEl?.getBoundingClientRect();
      if (!iRect) return;
      const rRect = range.getBoundingClientRect();
      const anchor = computeSelectionAnchor(
        range,
        iRect,
        host.getBoundingClientRect(),
        rRect.left + rRect.width / 2,
        rRect.top + rRect.height / 2
      );
      if (!anchor) return;
      setSelectionMenu(null);
      setBookmarkMenu(null);
      setActiveAnnotation({
        highlightId: hl.id,
        ...anchor,
        editing: false,
      });
    };

    const onCreateOverlay = (e: Event) => {
      const { index } = (e as CustomEvent<{ index: number }>).detail;
      syncAnnotations(view, index);
    };

    const onLoad = (e: Event) => {
      const { doc, index } = (e as CustomEvent).detail as { doc: Document; index: number };
      if (!doc) return;

      // Tag quoted dialogue spans once at load time (before paginator computes #anchor)
      // so toggling quote typography later is pure CSS with zero page jump and invariant CFIs.
      decorateQuotedDialogue(doc);

      const rawText = (doc.body?.innerText ?? '').replace(/\s+/g, ' ').trim();
      let excerpt = rawText.slice(0, 120);
      if (!/[“「『]/.test(excerpt)) {
        const quotedPara = Array.from(doc.querySelectorAll('p'))
          .map((p) => (p.textContent ?? '').replace(/\s+/g, ' ').trim())
          .find((t) => /[“「『][^”」』]{2,}/.test(t));
        if (quotedPara) excerpt = quotedPara.slice(0, 120);
      }
      sectionExcerpts.set(index, excerpt);
      if (
        !view.renderer?.scrolled ||
        index === handlersRef.current.chapterIndex ||
        !sectionExcerpts.has(handlersRef.current.chapterIndex)
      ) {
        setLiveExcerpt(excerpt);
      }

      // Observe trackpad/wheel gestures and input events per loaded chapter document
      docCleanups.get(doc)?.();
      const unobserveThisDoc = wheelCtrl.observe(doc);
      const docAbort = new AbortController();
      const { signal } = docAbort;
      docCleanups.set(doc, () => {
        unobserveThisDoc();
        docAbort.abort();
      });

      // Forward keyboard shortcuts from inside iframe
      doc.addEventListener(
        'keydown',
        (ev: KeyboardEvent) => {
          onIframeKeyDownRef.current?.(ev);
        },
        { capture: true, signal }
      );
      doc.addEventListener('keydown', handleSharedKeyDown, { signal });
      doc.addEventListener('keyup', handleSharedKeyUp, { signal });

      // Reveal Apple Books floating pills when cursor moves near top/bottom/edges inside iframe
      doc.addEventListener('mousemove', (ev: MouseEvent) => {
        if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
        const iframeEl = doc.defaultView?.frameElement as HTMLElement | null;
        const rect = iframeEl?.getBoundingClientRect();
        const globalY = rect ? rect.top + ev.clientY : ev.clientY;
        const globalX = rect ? rect.left + ev.clientX : ev.clientX;
        const inZone =
          globalY < 76 ||
          globalY > window.innerHeight - 72 ||
          globalX < 64 ||
          globalX > window.innerWidth - 64;
        cursorInChromeZoneRef.current = inZone;
        if (inZone) {
          handlersRef.current.revealChrome(false);
        }
      }, { signal });

      // Text selection -> Apple Books highlight popover (desktop mouseup + mobile touchend / selectionchange)
      let selChangeTimer: number | null = null;
      const inspectSelection = (mouseX?: number, mouseY?: number) => {
        if (cancelled) return;
        if (handlersRef.current.selectionMenu?.showNoteInput) return;
        const sel = doc.getSelection();
        const text = sel?.toString().trim() ?? '';
        if (!text || text.length < 2 || !sel || sel.rangeCount === 0) {
          setSelectionMenu((prev) => (prev?.showNoteInput ? prev : null));
          return;
        }
        const range = sel.getRangeAt(0);
        const iframeEl = doc.defaultView?.frameElement as HTMLElement | null;
        const iRect = iframeEl?.getBoundingClientRect();
        if (!iRect) return;

        const rBox = range.getBoundingClientRect();
        const anchor = computeSelectionAnchor(
          range,
          iRect,
          host.getBoundingClientRect(),
          mouseX ?? (rBox.left + rBox.width / 2),
          mouseY ?? (rBox.top + rBox.height / 2)
        );
        if (!anchor) return;

        const cfi = view.getCFI(index, range);
        setActiveAnnotation(null);
        setSelectionMenu({
          ...anchor,
          text,
          chapterIndex: index,
          pageNumber: handlersRef.current.currentBookPage,
          cfi,
          showNoteInput: false,
          draftColor: 'yellow',
          draftStyle: 'highlight',
        });
      };

      doc.addEventListener('mouseup', (ev: MouseEvent) => {
        const mouseX = ev.clientX;
        const mouseY = ev.clientY;
        window.setTimeout(() => inspectSelection(mouseX, mouseY), 12);
      }, { signal });

      doc.addEventListener('touchend', () => {
        window.setTimeout(() => inspectSelection(), 120);
      }, { signal });

      doc.addEventListener('selectionchange', () => {
        if (!window.matchMedia('(pointer: coarse)').matches) return;
        if (selChangeTimer !== null) window.clearTimeout(selChangeTimer);
        selChangeTimer = window.setTimeout(() => {
          selChangeTimer = null;
          inspectSelection();
        }, 200);
      }, { signal });

      signal.addEventListener('abort', () => {
        if (selChangeTimer !== null) window.clearTimeout(selChangeTimer);
      });

      // Selection-safe click zones + footnote / illustration inside iframe
      doc.addEventListener('click', (ev: MouseEvent) => {
        const target = ev.target as HTMLElement | null;
        if (!target) return;

        const fnBtn = target.closest<HTMLElement>('.folio-footnote-btn');
        if (fnBtn) {
          ev.stopPropagation();
          const ch = handlersRef.current.bookChapters[index];
          if (ch?.footnote) {
            setActiveFootnote({ label: `注释 [${ch.footnote.id}]`, text: ch.footnote.text });
          }
          return;
        }

        // Let foliate-js view #handleLinks handle internal/external <a> links cleanly
        // without colliding with left/right page-turn zones or toggling reader chrome
        const linkEl = target.closest<HTMLAnchorElement>('a[href]');
        if (linkEl) {
          return;
        }

        // Inline Duokan footnote icon without wrapping <a> (e.g. Sherlock Holmes)
        const dkNoteImg = target.closest<HTMLImageElement>('img.duokan-footnote[alt]');
        if (dkNoteImg) {
          const noteText = dkNoteImg.getAttribute('alt')?.trim() ?? '';
          if (noteText.length > 2 && !/^note\d*$/i.test(noteText)) {
            ev.stopPropagation();
            setActiveFootnote({ label: '注释', text: noteText });
            return;
          }
        }

        const illBtn = target.closest<HTMLElement>('.folio-illustration-card');
        if (illBtn) {
          ev.stopPropagation();
          setLightboxOpen(true);
          return;
        }

        const sel = doc.getSelection()?.toString() ?? '';
        if (sel.trim().length > 0) return;

        // Pre-check Overlayer hitTest BEFORE page-turn/chrome-toggle because our click listener
        // registers earlier than view.js #createOverlayer's click listener that emits show-annotation.
        const contentEntry = view.renderer?.getContents?.()?.find((c) => c.doc === doc);
        const hit = contentEntry?.overlayer?.hitTest?.(ev);
        if (hit && hit[0] && highlightsRef.current.some((h) => h.cfi === hit[0])) {
          return;
        }

        // Close popovers/menus first on tap
        if (handlersRef.current.selectionMenu) {
          setSelectionMenu(null);
          return;
        }
        if (handlersRef.current.activeAnnotation) {
          setActiveAnnotation(null);
          return;
        }
        if (handlersRef.current.bookmarkMenu) {
          setBookmarkMenu(null);
          return;
        }
        if (handlersRef.current.activePopover !== 'none') {
          setActivePopover('none');
          return;
        }
        if (handlersRef.current.activeFootnote) {
          setActiveFootnote(null);
          return;
        }

        if (view.renderer?.scrolled) {
          setChromeVisible((v) => !v);
          return;
        }

        const hostRect = host.getBoundingClientRect();
        const iframeEl = doc.defaultView?.frameElement as HTMLElement | null;
        const iframeRect = iframeEl?.getBoundingClientRect();
        const globalX = iframeRect ? iframeRect.left + ev.clientX : ev.clientX;
        const relX = (globalX - hostRect.left) / Math.max(1, hostRect.width);

        if (relX < 0.22) handlersRef.current.prev();
        else if (relX > 0.78) handlersRef.current.next();
        else setChromeVisible((v) => !v);
      }, { signal });
    };

    const onPageSync = (e: Event) => {
      const detail = (e as CustomEvent<{ index: number; page: number; totalPages: number }>).detail;
      if (!detail) return;
      if (typeof detail.index === 'number' && detail.index >= 0) {
        setChapterIndex(detail.index);
      }
      setSectionTotalPages(detail.totalPages);
      setSectionPage(detail.page);
    };

    const recordLinkJump = (targetHref: string) => {
      const h = handlersRef.current;
      const resolved = view.resolveNavigation?.(targetHref);
      const targetIndex = typeof resolved?.index === 'number' ? resolved.index : -1;
      setJumpStack((prev) => {
        const top = prev[prev.length - 1];
        if (top && targetIndex >= 0 && top.chapterIndex === targetIndex) {
          return prev.slice(0, -1);
        }
        return [
          ...prev.slice(-7),
          {
            chapterIndex: h.chapterIndex,
            sectionPage: h.sectionPage,
            pageNumber: h.currentBookPage,
            cfi: h.locationCfi,
          },
        ];
      });
    };

    const onLink = (e: Event) => {
      const detail = (e as CustomEvent<{ a: HTMLAnchorElement; href: string }>).detail;
      if (!detail?.a || !detail?.href) return;
      const { a, href } = detail;

      if (isFootnoteReference(a, href)) {
        const resolved = view.resolveNavigation?.(href);
        const targetIndex = typeof resolved?.index === 'number' ? resolved.index : -1;
        const targetSection = targetIndex >= 0 ? view.book?.sections?.[targetIndex] : null;
        if (targetSection && typeof resolved?.anchor === 'function') {
          e.preventDefault();
          const rawLabel = (a.textContent ?? '').trim();
          const label = rawLabel && rawLabel.length <= 12 ? `注释 ${rawLabel}` : '注释';
          void extractFootnotePayload(view, targetIndex, targetSection, resolved.anchor, rawLabel)
            .then((payload) => {
              if (cancelled) {
                payload?.blobUrls.forEach((u) => URL.revokeObjectURL(u));
                return;
              }
              if (payload) {
                setActiveFootnote({
                  label,
                  text: payload.text,
                  html: payload.html,
                  hasMedia: payload.hasMedia,
                  blobUrls: payload.blobUrls,
                  href,
                });
              } else {
                recordLinkJump(href);
                void view.goTo(href);
              }
            })
            .catch(() => {
              if (cancelled) return;
              recordLinkJump(href);
              void view.goTo(href);
            });
          return;
        }
      }

      setActiveFootnote(null);
      recordLinkJump(href);
    };

    view.addEventListener('relocate', onRelocate);
    view.addEventListener('load', onLoad);
    view.addEventListener('link', onLink);
    view.addEventListener('draw-annotation', onDrawAnnotation);
    view.addEventListener('show-annotation', onShowAnnotation);
    view.addEventListener('create-overlay', onCreateOverlay);

    (async () => {
      let source: any = usesFileSource ? book.localFile ?? book.epubUrl : foliateBook;
      if (!source) throw new Error('Missing reading source');

      // Stream server-backed EPUBs on demand (metadata + target chapter in one init bundle, assets via immutable entry URLs).
      const isRemoteEpub = usesFileSource && book.format === 'epub' && !book.localFile && Boolean(book.epubUrl);
      if (isRemoteEpub) {
        const explicitCh = initialLocationRef.current?.chapterIndex;
        const targetChapter =
          typeof explicitCh === 'number' && explicitCh >= 0
            ? explicitCh
            : resolvePrefetchChapter(book);
        const [remoteBook] = await Promise.all([
          createRemoteEpubBook(book, targetChapter),
          preloadReaderModules().catch(() => {}),
        ]);
        if (cancelled) {
          remoteBook?.destroy?.();
          return;
        }
        source = remoteBook;
      }

      try {
        await view.open(source);
      } finally {
        openSettled = true;
        if (cancelled) disposeBook();
      }
      if (cancelled) return;
      view.renderer?.addEventListener('page-sync', onPageSync);
      view.renderer?.addEventListener('unload', onUnload);
      const secLen = view.book.sections?.length ?? 0;
      if (secLen === 0) throw new Error('Book has no readable sections');

      // Extract real TOC, spine count, and section byte sizes when opening a real EPUB/MOBI/AZW3
      if (usesFileSource) {
        setSectionCount(secLen);
        const sizes = (view.book.sections ?? []).map((s: any) =>
          s?.linear !== 'no' && typeof s?.size === 'number' && s.size > 0 ? s.size : 0
        );
        setSectionSizes(sizes);

        const serverToc = (book.toc && book.toc.length > 0 ? book.toc : getCachedBookToc(book)) ?? undefined;
        const parsedToc = mergeTocEnrichment(flattenFoliateToc(view.book), serverToc);
        cacheBookToc(book, parsedToc);
        setRealToc(parsedToc);
      } else {
        setRealToc([]);
        setSectionCount(Math.max(1, book.chapters.length));
      }

      applyFoliateLayout(view.renderer, settingsRef.current, stageWidthRef.current);
      const explicit = initialLocationRef.current;
      if (explicit) {
        await moveToLocation(view, { ...explicit, chapterIndex: clampSection(explicit.chapterIndex, secLen) });
      } else {
        const resume = book.lastCfi && view.resolveNavigation(book.lastCfi)
          ? book.lastCfi
          : book.currentChapterIndex > 0
            ? clampSection(book.currentChapterIndex, secLen)
            : book.progressPercent > 0
              ? { fraction: Math.min(0.99, Math.max(0.01, book.progressPercent / 100)) }
              : undefined;
        await view.init({ lastLocation: resume, showTextStart: resume == null });
      }
      if (cancelled) return;
      if (!view.lastLocation) throw new Error('Could not display the first section');
      setOpenState('ready');
    })().catch((error: unknown) => {
      if (cancelled) return;
      console.error(error);
      setOpenState('error');
    });

    return () => {
      cancelled = true;
      if (prefetchTimer !== null) window.clearTimeout(prefetchTimer);
      for (const cleanup of docCleanups.values()) cleanup();
      docCleanups.clear();
      wheelCtrl.disconnect();
      view.removeEventListener('relocate', onRelocate);
      view.removeEventListener('load', onLoad);
      view.removeEventListener('link', onLink);
      view.removeEventListener('draw-annotation', onDrawAnnotation);
      view.removeEventListener('show-annotation', onShowAnnotation);
      view.removeEventListener('create-overlay', onCreateOverlay);
      view.renderer?.removeEventListener('page-sync', onPageSync);
      view.renderer?.removeEventListener('unload', onUnload);
      disposeBook();
      view.remove();
      foliateViewRef.current = null;
    };
  }, [book.id, book.epubUrl, book.localFile, isPdf, usesFileSource, openAttempt, handleSharedKeyDown, handleSharedKeyUp, applyFoliateLayout, syncAnnotations]);

  // Live-update FoliateView layout & typography without reloading book
  useEffect(() => {
    const view = foliateViewRef.current;
    if (!view?.renderer || isPdf) return;
    applyFoliateLayout(view.renderer, settings, stageWidth);
  }, [
    isPdf,
    settings,
    stageWidth,
    applyFoliateLayout,
  ]);

  const TOC_ROW_HEIGHT = 38;
  const TOC_LIST_PAD_TOP = 0;
  const TOC_VIRTUAL_THRESHOLD = 200;
  const TOC_VIRTUAL_BUCKET_ROWS = 4;
  const TOC_VIRTUAL_OVERSCAN = 12;

  const visibleTocRows = useMemo(
    () => flattenVisibleTree(tocTree, tocExpanded, tocReversed),
    [tocTree, tocExpanded, tocReversed]
  );

  const activeVisibleIdx = useMemo(
    () => visibleTocRows.findIndex((r) => r.node.pos === activeTocPos),
    [visibleTocRows, activeTocPos]
  );

  const tocFilterResult = useMemo(() => {
    const q = tocFilter.trim();
    if (!q) return null;
    const lower = q.toLowerCase();
    const numericMatch = /^\d+$/.test(q) ? findChapterByNumber(tocTree, Number(q)) : null;
    const matched = tocTree.nodes.filter((n) => n.item.title.toLowerCase().includes(lower));
    const ordered = tocReversed ? [...matched].reverse() : matched;
    return {
      query: q,
      numericMatch,
      total: ordered.length,
      items: ordered.slice(0, 120),
    };
  }, [tocFilter, tocTree, tocReversed]);

  type TocRenderBlock =
    | {
        type: 'flat';
        key: string;
        startIdx: number;
        rows: typeof visibleTocRows;
        rowCount: number;
      }
    | {
        type: 'volume';
        key: string;
        startIdx: number;
        headerRow: (typeof visibleTocRows)[number];
        childRows: typeof visibleTocRows;
        rowCount: number;
      };

  // Group expanded primary volumes into sticky sections so native CSS `position: sticky`
  // keeps volume headers pinned on the compositor thread with zero layout shift or flicker.
  const tocRenderBlocks = useMemo<TocRenderBlock[]>(() => {
    const blocks: TocRenderBlock[] = [];
    const total = visibleTocRows.length;
    if (!tocTree.hasVolumes) {
      if (total > 0) {
        blocks.push({
          type: 'flat',
          key: 'flat-0',
          startIdx: 0,
          rows: visibleTocRows,
          rowCount: total,
        });
      }
      return blocks;
    }

    let i = 0;
    while (i < total) {
      const row = visibleTocRows[i];
      if (row.volume && row.expanded) {
        const volPos = row.volume.pos;
        let j = i + 1;
        while (j < total && visibleTocRows[j].node.volumePos === volPos) {
          j++;
        }
        const childRows = visibleTocRows.slice(i + 1, j);
        if (childRows.length > 0) {
          blocks.push({
            type: 'volume',
            key: `vol-sec-${row.node.pos}`,
            startIdx: i,
            headerRow: row,
            childRows,
            rowCount: 1 + childRows.length,
          });
          i = j;
          continue;
        }
      }

      const flatStart = i;
      while (i < total) {
        const cur = visibleTocRows[i];
        if (
          cur.volume &&
          cur.expanded &&
          i + 1 < total &&
          visibleTocRows[i + 1].node.volumePos === cur.volume.pos
        ) {
          break;
        }
        i++;
      }
      const rows = visibleTocRows.slice(flatStart, i);
      blocks.push({
        type: 'flat',
        key: `flat-${flatStart}`,
        startIdx: flatStart,
        rows,
        rowCount: rows.length,
      });
    }
    return blocks;
  }, [visibleTocRows, tocTree.hasVolumes]);

  const syncTocVirtualAnchor = useCallback((scrollTop: number, rowCount: number) => {
    tocScrollTopRef.current = scrollTop;
    if (rowCount > TOC_VIRTUAL_THRESHOLD) {
      const nextBucket = Math.floor(Math.max(0, scrollTop) / (TOC_ROW_HEIGHT * TOC_VIRTUAL_BUCKET_ROWS));
      setTocVirtualAnchor((prev) => (prev === nextBucket ? prev : nextBucket));
    }
  }, []);

  const toggleTocNode = useCallback(
    (pos: number) => {
      const collapsing = tocExpanded.has(pos);
      if (collapsing) {
        const container = tocListRef.current;
        const rowIdx = visibleTocRows.findIndex((r) => r.node.pos === pos);
        if (container && rowIdx >= 0) {
          const headerTop = TOC_LIST_PAD_TOP + rowIdx * TOC_ROW_HEIGHT;
          if (container.scrollTop > headerTop) {
            pendingCollapseScrollTopRef.current = rowIdx === 0 ? 0 : headerTop;
          }
        }
      }
      setTocExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(pos)) next.delete(pos);
        else next.add(pos);
        return next;
      });
    },
    [tocExpanded, visibleTocRows]
  );

  const jumpTocToVolume = useCallback(
    (vol: VolumeInfo) => {
      pendingTocLocateRef.current = null;
      pendingJumpVolPosRef.current = vol.pos;
      setTocOverviewMode(false);
      setTocFilter('');
      const anc = getAncestorPositions(tocTree, vol.pos);
      setTocExpanded((prev) => {
        const next = new Set(prev);
        for (const a of anc) next.add(a);
        next.add(vol.pos);
        return next;
      });
      setTocLocateTrigger((n) => n + 1);
    },
    [tocTree]
  );

  const cancelTocLocateMotion = useCallback(() => {
    if (tocScrollAnimRef.current !== null) {
      window.cancelAnimationFrame(tocScrollAnimRef.current);
      tocScrollAnimRef.current = null;
    }
    if (tocLocateStartTimerRef.current !== null) {
      window.clearTimeout(tocLocateStartTimerRef.current);
      tocLocateStartTimerRef.current = null;
    }
    if (tocLocateEndTimerRef.current !== null) {
      window.clearTimeout(tocLocateEndTimerRef.current);
      tocLocateEndTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => cancelTocLocateMotion(), [cancelTocLocateMotion]);

  const updateTocOffscreenState = useCallback(
    (container: HTMLDivElement | null) => {
      if (!container || activeVisibleIdx < 0 || tocOverviewMode || tocFilter.trim()) {
        setTocActiveOffscreen(false);
        return;
      }
      const vh = container.clientHeight || 440;
      const top = container.scrollTop;
      const rowTop = TOC_LIST_PAD_TOP + activeVisibleIdx * TOC_ROW_HEIGHT;
      const rowBottom = rowTop + TOC_ROW_HEIGHT;
      const activeRow = visibleTocRows[activeVisibleIdx];
      const topOcclusion =
        tocTree.hasVolumes &&
        activeRow &&
        activeRow.node.volumePos >= 0 &&
        activeRow.node.pos !== activeRow.node.volumePos
          ? TOC_ROW_HEIGHT
          : 0;
      const offscreen = rowBottom < top + topOcclusion + 12 || rowTop > top + vh - 12;
      setTocActiveOffscreen((prev) => (prev === offscreen ? prev : offscreen));
    },
    [activeVisibleIdx, visibleTocRows, tocTree.hasVolumes, tocOverviewMode, tocFilter]
  );

  const runTocLocate = useCallback(
    (mode: 'open' | 'manual', overrideRows?: ReturnType<typeof flattenVisibleTree>) => {
      cancelTocLocateMotion();
      setTocLocating(false);

      const container = tocListRef.current;
      const rows = overrideRows ?? visibleTocRows;
      const targetIdx = rows.findIndex((r) => r.node.pos === activeTocPos);
      if (!container || targetIdx < 0) return;

      const vh = container.clientHeight || 440;
      setTocViewportHeight((prev) => (Math.abs(prev - vh) > 2 ? vh : prev));

      const isVirtual = rows.length > TOC_VIRTUAL_THRESHOLD;
      const targetRow = rows[targetIdx];
      const stickyOcclusion =
        tocTree.hasVolumes &&
        targetRow &&
        targetRow.node.volumePos >= 0 &&
        targetRow.node.pos !== targetRow.node.volumePos
          ? TOC_ROW_HEIGHT
          : 0;
      const rowTop = TOC_LIST_PAD_TOP + targetIdx * TOC_ROW_HEIGHT;
      const totalHeight = isVirtual
        ? TOC_LIST_PAD_TOP + 10 + rows.length * TOC_ROW_HEIGHT
        : Math.max(container.scrollHeight, TOC_LIST_PAD_TOP + 10 + rows.length * TOC_ROW_HEIGHT);
      const maxScroll = Math.max(0, totalHeight - vh);
      const visibleBand = Math.max(TOC_ROW_HEIGHT, vh - stickyOcclusion);
      const targetTop = Math.max(
        0,
        Math.min(maxScroll, rowTop - stickyOcclusion - visibleBand / 2 + TOC_ROW_HEIGHT / 2)
      );

      const reducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

      const scheduleSpotlight = (delayMs: number) => {
        tocLocateStartTimerRef.current = window.setTimeout(() => {
          tocLocateStartTimerRef.current = null;
          setTocLocating(true);
          setTocLocateSeq((s) => s + 1);
          setTocActiveOffscreen(false);
          tocLocateEndTimerRef.current = window.setTimeout(() => {
            tocLocateEndTimerRef.current = null;
            setTocLocating(false);
          }, reducedMotion ? 650 : 1300);
        }, Math.max(16, delayMs));
      };

      if (reducedMotion) {
        container.scrollTop = targetTop;
        syncTocVirtualAnchor(targetTop, rows.length);
        scheduleSpotlight(mode === 'open' ? 80 : 16);
        return;
      }

      let startTop: number;
      if (mode === 'open') {
        if (targetTop > 260) {
          startTop = Math.max(0, targetTop - 220);
          container.scrollTop = startTop;
          syncTocVirtualAnchor(startTop, rows.length);
        } else {
          startTop = 0;
          container.scrollTop = 0;
          syncTocVirtualAnchor(0, rows.length);
        }
      } else {
        const current = container.scrollTop;
        if (Math.abs(targetTop - current) > 520) {
          startTop = targetTop > current ? Math.max(0, targetTop - 320) : Math.min(maxScroll, targetTop + 320);
          container.scrollTop = startTop;
          syncTocVirtualAnchor(startTop, rows.length);
        } else {
          startTop = current;
        }
      }

      const delta = targetTop - startTop;
      if (Math.abs(delta) < 4) {
        container.scrollTop = targetTop;
        syncTocVirtualAnchor(targetTop, rows.length);
        scheduleSpotlight(mode === 'open' ? 120 : 20);
        return;
      }

      const duration = Math.min(380, Math.max(240, Math.round(Math.abs(delta) * 1.05)));
      const startedAt = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - startedAt) / duration);
        const eased = 1 - Math.pow(1 - t, 4);
        const nextTop = startTop + delta * eased;
        container.scrollTop = nextTop;
        syncTocVirtualAnchor(nextTop, rows.length);
        if (t < 1) {
          tocScrollAnimRef.current = window.requestAnimationFrame(step);
        } else {
          tocScrollAnimRef.current = null;
          setTocActiveOffscreen(false);
        }
      };
      tocScrollAnimRef.current = window.requestAnimationFrame(step);
      scheduleSpotlight(Math.max(130, Math.round(duration * 0.56)));
    },
    [activeTocPos, cancelTocLocateMotion, syncTocVirtualAnchor, tocTree.hasVolumes, visibleTocRows]
  );

  const handleManualTocLocate = useCallback(() => {
    pendingJumpVolPosRef.current = null;
    pendingTocLocateRef.current = 'manual';
    setTocOverviewMode(false);
    setTocFilter('');
    setTocLocateTrigger((n) => n + 1);
  }, []);

  // Reset / arm TOC auto-locate whenever the TOC popover opens or closes
  const hasEffectiveToc = effectiveToc.length > 0;
  useLayoutEffect(() => {
    if (activePopover !== 'toc') {
      pendingTocLocateRef.current = null;
      pendingJumpVolPosRef.current = null;
      pendingCollapseScrollTopRef.current = null;
      tocScrollTopRef.current = 0;
      setTocVirtualAnchor(0);
      setTocFilter('');
      cancelTocLocateMotion();
      setTocLocating(false);
      setTocActiveOffscreen(false);
      return;
    }
    pendingJumpVolPosRef.current = null;
    pendingTocLocateRef.current = 'open';
    setTocOverviewMode(false);
    setTocFilter('');
    setTocLocateTrigger((n) => n + 1);
  }, [activePopover, cancelTocLocateMotion]);

  // Keep collapsed sticky volume header anchored at the top of the scrollport after collapsing
  useLayoutEffect(() => {
    const targetTop = pendingCollapseScrollTopRef.current;
    if (targetTop === null || activePopover !== 'toc') return;
    pendingCollapseScrollTopRef.current = null;
    const container = tocListRef.current;
    if (!container) return;
    const clamped = Math.max(0, Math.min(Math.max(0, container.scrollHeight - container.clientHeight), targetTop));
    container.scrollTop = clamped;
    syncTocVirtualAnchor(clamped, visibleTocRows.length);
    updateTocOffscreenState(container);
  }, [tocExpanded, activePopover, visibleTocRows.length, syncTocVirtualAnchor, updateTocOffscreenState]);

  // Commit-synchronized TOC expansion & auto-locate (runs after expanded rows are mounted in the DOM)
  useLayoutEffect(() => {
    if (activePopover !== 'toc' || !hasEffectiveToc) return;

    if (pendingJumpVolPosRef.current !== null) {
      if (tocOverviewMode || tocFilter.trim()) return;
      const targetVolPos = pendingJumpVolPosRef.current;
      const targetRowIdx = visibleTocRows.findIndex((r) => r.node.pos === targetVolPos);
      const container = tocListRef.current;
      if (targetRowIdx < 0 || !container) return;
      pendingJumpVolPosRef.current = null;
      const targetTop = targetRowIdx === 0 ? 0 : TOC_LIST_PAD_TOP + targetRowIdx * TOC_ROW_HEIGHT;
      container.scrollTop = targetTop;
      syncTocVirtualAnchor(targetTop, visibleTocRows.length);
      updateTocOffscreenState(container);
      return;
    }

    const mode = pendingTocLocateRef.current;
    if (!mode) return;
    if (mode === 'open' && openState === 'loading') return;
    if (tocOverviewMode || tocFilter.trim()) return;

    const requiredPositions: number[] = [];
    if (tocTree.unwrappedRootPos >= 0) requiredPositions.push(tocTree.unwrappedRootPos);
    if (activeTocPos >= 0) {
      requiredPositions.push(...getAncestorPositions(tocTree, activeTocPos));
      if (tocTree.nodes[activeTocPos]?.isParent) requiredPositions.push(activeTocPos);
    } else if (tocTree.volumes.length > 0) {
      requiredPositions.push(tocTree.volumes[0].pos);
    }
    const missing = requiredPositions.filter((pos) => !tocExpanded.has(pos));
    if (missing.length > 0) {
      setTocExpanded((prev) => {
        const next = new Set(prev);
        for (const pos of missing) next.add(pos);
        return next;
      });
      return;
    }

    const container = tocListRef.current;
    if (!container) return;
    pendingTocLocateRef.current = null;
    runTocLocate(mode, visibleTocRows);
  }, [
    activePopover,
    hasEffectiveToc,
    openState,
    activeTocPos,
    tocTree,
    tocExpanded,
    tocReversed,
    visibleTocRows,
    tocOverviewMode,
    tocFilter,
    tocLocateTrigger,
    runTocLocate,
    syncTocVirtualAnchor,
    updateTocOffscreenState,
  ]);

  // Focus search input when search popover opens
  useEffect(() => {
    if (activePopover !== 'search') return;
    window.setTimeout(() => searchInputRef.current?.focus(), 30);
  }, [activePopover]);

  // Close bookmark context menu on outside click
  useEffect(() => {
    if (!bookmarkMenu) return;
    const close = () => setBookmarkMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [bookmarkMenu]);

  // Compute active search chapter bounds (defaults to 'all' per user preference)
  const effectiveSearchRange = useMemo<BookSearchScope | undefined>(() => {
    if (searchScope === 'all') return undefined;
    if (searchScope === 'read') {
      return { fromChapter: 0, toChapter: Math.max(0, chapterIndex) };
    }
    if (searchScope === 'current-vol' && activeVolume) {
      return {
        fromChapter: activeVolume.hasOwnOpener
          ? Math.min(activeVolume.openerSpine, activeVolume.startSpine)
          : activeVolume.startSpine,
        toChapter: activeVolume.endSpine,
      };
    }
    if (searchScope === 'pick-vol' && searchPickVolPos != null) {
      const vol = tocTree.volumeByPos.get(searchPickVolPos);
      if (vol) {
        return {
          fromChapter: vol.hasOwnOpener ? Math.min(vol.openerSpine, vol.startSpine) : vol.startSpine,
          toChapter: vol.endSpine,
        };
      }
    }
    return undefined;
  }, [searchScope, searchPickVolPos, chapterIndex, activeVolume, tocTree]);

  // Full-book search: use backend SQLite FTS5 for server-hosted books (instant, zero chapter downloads),
  // with PDF.js client-side streaming search fallback for local or not-yet-indexed PDFs,
  // and foliate-js view.search() only for unsaved local EPUB/MOBI files.
  useEffect(() => {
    const q = searchTerm.trim();
    if (!q || (!usesFileSource && !isPdf) || openState !== 'ready' || activePopover !== 'search') {
      setEpubSearchResults([]);
      setIsSearchingEpub(false);
      if (!q) {
        foliateViewRef.current?.clearSearch?.();
        pdfStageRef.current?.clearSearchHighlight();
      }
      return;
    }

    let cancelled = false;
    const abortCtrl = new AbortController();
    setIsSearchingEpub(true);
    setEpubSearchResults([]);

    if (isPdf) {
      const timer = window.setTimeout(async () => {
        try {
          let hits: Array<{ chapterIndex: number; title: string; pageNumber: number; snippet: string; cfi?: string }> = [];
          if (!book.localFile) {
            try {
              const matches = await searchBookApi(book.id, q, abortCtrl.signal, effectiveSearchRange);
              if (cancelled) return;
              hits = matches.map((m) => ({
                chapterIndex: m.chapterIndex,
                title: m.chapterTitle?.trim() || resolvePdfPageTitle(m.chapterIndex),
                pageNumber: m.chapterIndex + 1,
                snippet: m.snippet.trim(),
              }));
            } catch {
              // fall through to client search if backend fails or unindexed
            }
          }
          // Fall back to streaming PDF.js text search when local or backend index hasn't been populated yet
          if (!cancelled && hits.length === 0 && (book.localFile || book.wordCount === 0)) {
            const clientHits = await (pdfStageRef.current?.searchDocument(
              q,
              effectiveSearchRange,
              abortCtrl.signal,
              (partial) => {
                if (!cancelled) setEpubSearchResults(partial);
              }
            ) ?? Promise.resolve([]));
            if (!cancelled) hits = clientHits;
          }
          if (!cancelled) {
            setEpubSearchResults(hits);
            setIsSearchingEpub(false);
          }
        } catch {
          if (!cancelled) setIsSearchingEpub(false);
        }
      }, 180);
      return () => {
        cancelled = true;
        abortCtrl.abort();
        window.clearTimeout(timer);
      };
    }

    if (!book.localFile) {
      const timer = window.setTimeout(async () => {
        try {
          const matches = await searchBookApi(book.id, q, abortCtrl.signal, effectiveSearchRange);
          if (cancelled) return;
          setEpubSearchResults(
            matches.map((m) => ({
              chapterIndex: m.chapterIndex,
              title:
                m.chapterTitle?.trim() ||
                effectiveToc.find((t) => t.index === m.chapterIndex)?.title?.trim() ||
                `第 ${m.chapterIndex + 1} 节`,
              pageNumber: pageMetrics.chapterStarts[m.chapterIndex] ?? m.chapterIndex + 1,
              snippet: m.snippet.trim(),
            }))
          );
          setIsSearchingEpub(false);
        } catch {
          if (!cancelled) setIsSearchingEpub(false);
        }
      }, 180);
      return () => {
        cancelled = true;
        abortCtrl.abort();
        window.clearTimeout(timer);
      };
    }

    const view = foliateViewRef.current;
    if (!view?.search) {
      setIsSearchingEpub(false);
      return;
    }

    const inSearchRange = (idx: number) => {
      if (!effectiveSearchRange) return true;
      if (effectiveSearchRange.fromChapter != null && idx < effectiveSearchRange.fromChapter) return false;
      if (effectiveSearchRange.toChapter != null && idx > effectiveSearchRange.toChapter) return false;
      return true;
    };

    const timer = window.setTimeout(async () => {
      try {
        const collected: Array<{ chapterIndex: number; title: string; pageNumber: number; snippet: string; cfi?: string }> = [];
        for await (const item of view.search({ query: q })) {
          if (cancelled) break;
          if (!item || typeof item === 'string' || item === 'done') continue;
          if (item.cfi && item.excerpt) {
            const nav = view.resolveNavigation?.(item.cfi);
            const idx = typeof nav?.index === 'number' ? nav.index : 0;
            if (!inSearchRange(idx)) continue;
            const excerptText =
              typeof item.excerpt === 'string'
                ? item.excerpt
                : `${item.excerpt.pre ?? ''}${item.excerpt.match ?? q}${item.excerpt.post ?? ''}`;
            const tocLabel = effectiveToc.find((t) => t.index === idx)?.title ?? `第 ${idx + 1} 节`;
            collected.push({
              chapterIndex: idx,
              title: tocLabel.trim(),
              pageNumber: pageMetrics.chapterStarts[idx] ?? idx + 1,
              snippet: excerptText.trim(),
              cfi: item.cfi,
            });
            if (collected.length >= 60) break;
          } else if (Array.isArray(item.subitems)) {
            const tocLabel = item.label ? String(item.label).trim() : '搜索结果';
            for (const sub of item.subitems) {
              if (cancelled) break;
              const nav = sub.cfi ? view.resolveNavigation?.(sub.cfi) : null;
              const idx = typeof nav?.index === 'number' ? nav.index : 0;
              if (!inSearchRange(idx)) continue;
              const excerptText =
                typeof sub.excerpt === 'string'
                  ? sub.excerpt
                  : `${sub.excerpt?.pre ?? ''}${sub.excerpt?.match ?? q}${sub.excerpt?.post ?? ''}`;
              collected.push({
                chapterIndex: idx,
                title: tocLabel,
                pageNumber: pageMetrics.chapterStarts[idx] ?? idx + 1,
                snippet: excerptText.trim(),
                cfi: sub.cfi,
              });
              if (collected.length >= 60) break;
            }
          }
          if (!cancelled && collected.length > 0) {
            setEpubSearchResults([...collected]);
          }
          if (collected.length >= 60) break;
        }
        if (!cancelled) {
          setEpubSearchResults(collected);
          setIsSearchingEpub(false);
        }
      } catch {
        if (!cancelled) setIsSearchingEpub(false);
      }
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [book.id, book.localFile, book.wordCount, isPdf, searchTerm, effectiveSearchRange, usesFileSource, openState, activePopover, effectiveToc, pageMetrics.chapterStarts, resolvePdfPageTitle]);

  const jumpToSearchHit = useCallback(
    async (
      res: { chapterIndex: number; title: string; pageNumber: number; snippet: string; cfi?: string },
      query: string
    ) => {
      if (isPdf) {
        jumpToLocation({ chapterIndex: res.chapterIndex }, true);
        if (query) {
          pdfStageRef.current?.highlightSearchTerm(res.chapterIndex, query);
        }
        return;
      }
      if (res.cfi || !usesFileSource) {
        jumpToLocation(res, true);
        return;
      }
      const view = foliateViewRef.current;
      if (!view?.search || !query) {
        jumpToLocation({ chapterIndex: res.chapterIndex }, true);
        return;
      }
      try {
        const cleanSnippet = res.snippet.replace(/[…\s]+/g, '').toLowerCase();
        let bestCfi: string | undefined;
        let bestScore = -1;
        for await (const item of view.search({ query, index: res.chapterIndex })) {
          if (!item || typeof item === 'string' || item === 'done' || !item.cfi) continue;
          if (!bestCfi) bestCfi = item.cfi;
          const rawEx =
            typeof item.excerpt === 'string'
              ? item.excerpt
              : `${item.excerpt?.pre ?? ''}${item.excerpt?.match ?? query}${item.excerpt?.post ?? ''}`;
          const normEx = rawEx.replace(/\s+/g, '').toLowerCase();
          let score = 0;
          if (cleanSnippet.length >= 4 && normEx.includes(cleanSnippet.slice(0, Math.min(12, cleanSnippet.length)))) {
            score = 10;
          } else if (normEx.length >= 6 && cleanSnippet.includes(normEx.slice(0, Math.min(10, normEx.length)))) {
            score = 8;
          } else {
            const probe = cleanSnippet.slice(0, 8);
            if (probe && normEx.includes(probe)) score = 5;
          }
          if (score > bestScore) {
            bestScore = score;
            bestCfi = item.cfi;
          }
        }
        jumpToLocation(
          bestCfi ? { chapterIndex: res.chapterIndex, cfi: bestCfi } : { chapterIndex: res.chapterIndex },
          true
        );
      } catch {
        jumpToLocation({ chapterIndex: res.chapterIndex }, true);
      }
    },
    [isPdf, jumpToLocation, usesFileSource]
  );

  // Search matches across book chapters (fallback for TXT / MD)
  const searchResults = useMemo(() => {
    if (usesFileSource || isPdf) return epubSearchResults;
    const q = searchTerm.trim().toLowerCase();
    if (!q) return [];
    const out: Array<{ chapterIndex: number; title: string; pageNumber: number; snippet: string; cfi?: string }> = [];
    for (const ch of book.chapters) {
      if (effectiveSearchRange?.fromChapter != null && ch.index < effectiveSearchRange.fromChapter) continue;
      if (effectiveSearchRange?.toChapter != null && ch.index > effectiveSearchRange.toChapter) continue;
      for (const p of ch.paragraphs) {
        const idx = p.toLowerCase().indexOf(q);
        if (idx >= 0) {
          const start = Math.max(0, idx - 18);
          const end = Math.min(p.length, idx + q.length + 34);
          out.push({
            chapterIndex: ch.index,
            title: ch.title,
            pageNumber: pageMetrics.chapterStarts[ch.index] ?? ch.index + 1,
            snippet: `${start > 0 ? '…' : ''}${p.slice(start, end)}${end < p.length ? '…' : ''}`,
          });
          break;
        }
      }
      if (out.length >= 60) break;
    }
    return out;
  }, [usesFileSource, isPdf, epubSearchResults, book.chapters, searchTerm, effectiveSearchRange, pageMetrics.chapterStarts]);

  const groupedSearchResults = useMemo(() => {
    if (!tocTree.hasVolumes) {
      return [{ volTitle: '', items: searchResults }];
    }
    const groups: Array<{ volPos: number; volTitle: string; items: typeof searchResults }> = [];
    const map = new Map<number, { volPos: number; volTitle: string; items: typeof searchResults }>();
    for (const res of searchResults) {
      const vol = findVolumeForSpine(tocTree, res.chapterIndex);
      const key = vol ? vol.pos : -1;
      let grp = map.get(key);
      if (!grp) {
        grp = { volPos: key, volTitle: vol ? vol.title : '其他章节', items: [] };
        map.set(key, grp);
        groups.push(grp);
      }
      grp.items.push(res);
    }
    return groups;
  }, [tocTree, searchResults]);

  const filteredReaderBookmarks = useMemo(() => {
    if (bookmarksScope !== 'volume' || !activeVolume) return bookmarks;
    return bookmarks.filter((bm) => findVolumeForSpine(tocTree, bm.chapterIndex)?.pos === activeVolume.pos);
  }, [bookmarks, bookmarksScope, activeVolume, tocTree]);

  // Virtual window bounds for collapsible TOC trees (keeps 4,200+ chapters at 120fps with native sticky headers)
  const tocVirtualWindow = useMemo(() => {
    const total = visibleTocRows.length;
    if (total <= TOC_VIRTUAL_THRESHOLD) {
      return { virtualized: false, start: 0, end: total };
    }
    const anchorRow = tocVirtualAnchor * TOC_VIRTUAL_BUCKET_ROWS;
    const start = Math.max(0, anchorRow - TOC_VIRTUAL_OVERSCAN);
    const visibleCount = Math.ceil(tocViewportHeight / TOC_ROW_HEIGHT);
    const end = Math.min(total, anchorRow + TOC_VIRTUAL_BUCKET_ROWS + visibleCount + TOC_VIRTUAL_OVERSCAN);
    return { virtualized: true, start, end };
  }, [visibleTocRows.length, tocVirtualAnchor, tocViewportHeight]);

  const handleSelectTheme = (id: ReaderThemeId) => {
    const preset = APPLE_BOOK_THEMES[id];
    const savedCustom = settings.customizedThemes[id];
    const typo = savedCustom ? { ...preset.defaults, ...savedCustom } : preset.defaults;
    onUpdateSettings({
      theme: id,
      ...typo,
    });
  };

  const handleSaveCustomTheme = (config: ThemeTypographyConfig, isReset?: boolean) => {
    const nextMap = { ...settings.customizedThemes };
    if (isReset) {
      delete nextMap[settings.theme];
    } else {
      nextMap[settings.theme] = config;
    }
    onUpdateSettings({
      ...config,
      customizedThemes: nextMap,
    });
    setCustomizeOpen(false);
  };

  const computeFloatingBarPosition = useCallback(
    (
      anchor: {
        anchorX: number;
        aboveAnchorX: number;
        belowAnchorX: number;
        selTop: number;
        selBottom: number;
        pointerY: number;
      },
      el: HTMLElement | null,
      fallbackW: number,
      fallbackH: number
    ): SelectionBarPos => {
      const stageRect = readingMainRef.current?.getBoundingClientRect();
      const boundLeft = stageRect ? stageRect.left : 0;
      const boundRight = stageRect ? stageRect.right : window.innerWidth;
      const barWidth = el?.offsetWidth || fallbackW;
      const barHeight = el?.offsetHeight || fallbackH;
      const GAP = 10;
      const EDGE_PAD = 12;
      const topSafe = chromeVisible ? 60 : 16;
      const bottomSafe = 16;

      const canPlaceAbove = anchor.selTop - GAP - barHeight >= topSafe;
      const canPlaceBelow = anchor.selBottom + GAP + barHeight <= window.innerHeight - bottomSafe;

      let placement: 'above' | 'below' = 'above';
      let top: number;
      let targetX: number;
      let showCaret = true;

      if (canPlaceAbove) {
        placement = 'above';
        top = anchor.selTop - GAP - barHeight;
        targetX = anchor.aboveAnchorX;
      } else if (canPlaceBelow) {
        placement = 'below';
        top = anchor.selBottom + GAP;
        targetX = anchor.belowAnchorX;
      } else {
        placement = 'above';
        top = Math.max(
          topSafe,
          Math.min(window.innerHeight - barHeight - bottomSafe, anchor.pointerY - barHeight - 14)
        );
        targetX = anchor.anchorX;
        showCaret = false;
      }

      const minLeft = boundLeft + EDGE_PAD;
      const maxLeft = Math.max(minLeft, boundRight - barWidth - EDGE_PAD);
      const left = Math.max(minLeft, Math.min(maxLeft, Math.round(targetX - barWidth / 2)));
      const caretLeft = Math.max(18, Math.min(barWidth - 18, Math.round(targetX - left)));

      return {
        left,
        top: Math.round(top),
        placement,
        caretLeft,
        showCaret,
      };
    },
    [chromeVisible]
  );

  useLayoutEffect(() => {
    if (!selectionMenu) {
      setSelectionBarPos(null);
      return;
    }
    const el = selectionBarRef.current;
    if (!el) return;
    setSelectionBarPos(computeFloatingBarPosition(selectionMenu, el, 336, 44));
  }, [selectionMenu, chromeVisible, stageWidth, computeFloatingBarPosition]);

  const activeHighlightObj = useMemo(
    () => (activeAnnotation ? highlights.find((h) => h.id === activeAnnotation.highlightId) ?? null : null),
    [activeAnnotation, highlights]
  );

  useLayoutEffect(() => {
    if (!activeAnnotation || !activeHighlightObj) {
      setAnnotationBubblePos(null);
      return;
    }
    const el = annotationBubbleRef.current;
    if (!el) return;
    setAnnotationBubblePos(computeFloatingBarPosition(activeAnnotation, el, 316, 120));
  }, [activeAnnotation, activeHighlightObj, chromeVisible, stageWidth, computeFloatingBarPosition]);

  const handleApplyHighlight = (
    color: HighlightColor,
    options?: { style?: HighlightStyle; note?: string; tags?: string[]; pinned?: boolean }
  ) => {
    if (!selectionMenu) return;
    const chTitle = isPdf
      ? resolvePdfPageTitle(selectionMenu.chapterIndex)
      : currentTocTitle ||
        effectiveToc.find((t) => t.index === selectionMenu.chapterIndex)?.title ||
        book.chapters[selectionMenu.chapterIndex]?.title ||
        book.title;
    onAddHighlight(
      selectionMenu.chapterIndex,
      selectionMenu.pageNumber,
      selectionMenu.text,
      color,
      options?.note?.trim() || undefined,
      chTitle,
      selectionMenu.cfi,
      options?.style ?? selectionMenu.draftStyle ?? 'highlight',
      bookExactPercent || bookPercent,
      options?.tags ?? [],
      Boolean(options?.pinned)
    );
    const contents = foliateViewRef.current?.renderer?.getContents?.() ?? [];
    contents.forEach((c) => c.doc?.getSelection?.()?.removeAllRanges());
    window.getSelection()?.removeAllRanges();
    setSelectionMenu(null);
  };

  const togglePopover = (next: ActivePopover) => {
    setBookmarkMenu(null);
    setSelectionMenu(null);
    setActiveAnnotation(null);
    if (next === 'notes' && canDockNotes && notesDocked) {
      setActivePopover('none');
      setNotesDockVisible((v) => !v);
      return;
    }
    setActivePopover((cur) => (cur === next ? 'none' : next));
  };

  const handleToggleNotesDock = () => {
    if (!canDockNotes) return;
    if (isNotesDockOpen) {
      setNotesDocked(false);
      setNotesDockVisible(false);
      setActivePopover('notes');
    } else {
      setNotesDocked(true);
      setNotesDockVisible(true);
      setActivePopover('none');
    }
  };

  const handleStartDockResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDockResizing(true);
    const startX = e.clientX;
    const startW = notesDockWidth;
    const onMove = (ev: PointerEvent) => {
      const nextW = Math.max(300, Math.min(460, Math.round(startW + (startX - ev.clientX))));
      setNotesDockWidth(nextW);
    };
    const onUp = () => {
      setDockResizing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const effectiveScrubberScope: 'volume' | 'book' =
    tocTree.hasVolumes && activeVolume && !isPdf ? scrubberScope : 'book';

  const volumePageRange = useMemo(() => {
    if (!activeVolume) return null;
    const minSp = clampSection(
      activeVolume.hasOwnOpener ? Math.min(activeVolume.openerSpine, activeVolume.startSpine) : activeVolume.startSpine,
      totalSections
    );
    const maxSp = clampSection(activeVolume.endSpine, totalSections);
    const startPage = pageMetrics.chapterStarts[minSp] ?? 1;
    const endPage =
      (pageMetrics.chapterStarts[maxSp] ?? startPage) + (pageMetrics.chapterLens[maxSp] ?? 1) - 1;
    const totalPages = Math.max(1, endPage - startPage + 1);
    const currentPage = Math.max(1, Math.min(totalPages, currentBookPage - startPage + 1));
    return { startPage, endPage, totalPages, currentPage };
  }, [activeVolume, pageMetrics, totalSections, currentBookPage]);

  const volumeBoundaryTicks = useMemo(() => {
    if (!tocTree.hasVolumes || effectiveScrubberScope !== 'book' || pageMetrics.totalPages <= 1) {
      return [];
    }
    const denom = Math.max(1, pageMetrics.totalPages - 1);
    return tocTree.volumes.slice(1).map((vol) => {
      const sp = clampSection(
        vol.hasOwnOpener ? Math.min(vol.openerSpine, vol.startSpine) : vol.startSpine,
        totalSections
      );
      const startPage = pageMetrics.chapterStarts[sp] ?? 1;
      const pct = ((startPage - 1) / denom) * 100;
      return { pos: vol.pos, pct: Math.max(1, Math.min(99, pct)) };
    });
  }, [tocTree, effectiveScrubberScope, pageMetrics, totalSections]);

  const scrubberMin =
    effectiveScrubberScope === 'volume' && volumePageRange ? volumePageRange.startPage : 1;
  const scrubberMax =
    effectiveScrubberScope === 'volume' && volumePageRange
      ? volumePageRange.endPage
      : pageMetrics.totalPages;
  const scrubberPage = Math.max(
    scrubberMin,
    Math.min(scrubberMax, scrubberDragPage ?? currentBookPage)
  );
  const scrubberPercent =
    ((scrubberPage - scrubberMin) / Math.max(1, scrubberMax - scrubberMin)) * 100;

  const scrubberLocation = (page: number): JumpTarget => {
    let low = 0;
    let high = pageMetrics.chapterStarts.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (pageMetrics.chapterStarts[mid] > page) high = mid - 1;
      else low = mid;
    }
    const offset = page - (pageMetrics.chapterStarts[low] ?? 1);
    const length = pageMetrics.chapterLens[low] ?? 1;
    return {
      chapterIndex: low,
      sectionPage: offset + 1,
      anchor: offset / Math.max(1, length - 1),
    };
  };

  const commitScrubber = (page: number) => {
    if (page !== currentBookPage) jumpToLocation(scrubberLocation(page), true);
    setScrubberDragPage(null);
  };

  const previewChapter = scrubberDragPage == null ? null : scrubberLocation(scrubberDragPage).chapterIndex;
  const previewChapterNode =
    previewChapter !== null ? tocTree.nodes[findActiveTocPos(tocTree, previewChapter)] : null;
  const previewChapterTitle =
    previewChapter !== null
      ? previewChapterNode?.item.title ??
        effectiveToc.find((t) => t.index === previewChapter)?.title ??
        `第 ${previewChapter + 1} 节`
      : '';
  const previewVolume =
    previewChapter !== null && tocTree.hasVolumes ? findVolumeForSpine(tocTree, previewChapter) : null;

  const currentChapterDisplayTitle =
    currentTocTitle ||
    (activeTocPos >= 0 ? tocTree.nodes[activeTocPos]?.item.title : '') ||
    chapter?.title ||
    '';

  const activeVolProgress = useMemo(
    () =>
      activeVolume
        ? computeVolumeProgress(activeVolume, activeTocPos, bookPercent, book.shelfStatus)
        : null,
    [activeVolume, activeTocPos, bookPercent, book.shelfStatus]
  );

  const preciseBookPercentLabel = formatPrecisePercent(
    bookExactPercent,
    bookPercent,
    book.wordCount,
    pageMetrics.totalPages
  );

  const cycleFooterMetric = () => {
    if (isPdf || isScrollMode) return;
    setFooterMetricMode((cur) => {
      if (cur === 'chapter') return activeVolProgress ? 'volume' : 'book';
      if (cur === 'volume') return 'book';
      return 'chapter';
    });
  };

  const showNextSeriesCard =
    openState === 'ready' &&
    !isPdf &&
    !isScrollMode &&
    !nextBookDismissed &&
    Boolean(nextSeriesBook && onOpenNextBook) &&
    chapterIndex >= totalSections - 1 &&
    sectionPage >= sectionTotalPages;

  const runningTitleText =
    runningTitleMode === 'chapter' && currentChapterDisplayTitle
      ? activeVolume && activeVolume.title !== currentChapterDisplayTitle
        ? `${activeVolume.shortLabel} · ${currentChapterDisplayTitle}`
        : currentChapterDisplayTitle
      : book.title;

  const sampleExcerpt =
    liveExcerpt ||
    chapter?.paragraphs.slice(0, 2).join('') ||
    book.description ||
    '“两位，这边请。”萧炎二人刚刚落稳身子，一道身着甲胄的药族之人便是迅速走来，然后将两人引上了一头巨鸟背上。';

  return (
    <div
      className={`ab-reader-shell ${palette.isDark ? 'theme-dark' : 'theme-light'} ${isExiting ? 'exiting' : ''} ${
        isNotesDockOpen ? 'has-notes-dock' : ''
      } ${dockResizing ? 'is-dock-resizing' : ''}`}
      style={{
        background: palette.bg,
        color: palette.fg,
        ['--ab-bg' as string]: palette.bg,
        ['--ab-fg' as string]: palette.fg,
        ['--ab-muted' as string]: palette.muted,
        ['--ab-border' as string]: palette.border,
        ['--ab-jump-arrow' as string]: palette.isDark ? '#1C1C1E' : '#FFFFFF',
      }}
    >
      <div
        ref={readingMainRef}
        className="ab-reading-main"
        onMouseMove={(e) => {
          if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const inZone =
            e.clientY < 76 ||
            e.clientY > window.innerHeight - 72 ||
            e.clientX < rect.left + 64 ||
            e.clientX > rect.right - 64;
          cursorInChromeZoneRef.current = inZone;
          if (inZone) {
            revealChrome(false);
          }
        }}
      >
      {/* Always-present gentle running title (click to toggle book title vs current volume & chapter) */}
      <button
        type="button"
        className="ab-running-title"
        style={{ color: palette.muted }}
        onClick={(e) => {
          e.stopPropagation();
          toggleRunningTitleMode();
        }}
        title={runningTitleMode === 'book' ? '点击切换显示当前卷与章节' : '点击切换显示书名'}
      >
        {runningTitleText}
      </button>

      {/* Floating macOS Liquid Glass Top Controls */}
      <header className={`ab-floating-topbar ${chromeVisible ? 'visible' : 'hidden'}`}>
        {/* Left cluster: Back pill + 3-button glass pill (TOC / Bookmarks / Highlights & Notes) */}
        <div className="ab-topbar-left">
          <button
            type="button"
            className="ab-glass-circle"
            onClick={handleExit}
            title="返回书库"
            aria-label="返回书库"
          >
            <IconBackChevron size={16} />
          </button>

          <div className="ab-glass-pill ab-left-pill">
            <button
              type="button"
              className={`ab-pill-btn ${activePopover === 'toc' ? 'active' : ''}`}
              onClick={() => togglePopover('toc')}
              title="目录 (·)"
              aria-label="目录"
            >
              <IconTocList size={18} />
            </button>
            <button
              type="button"
              className={`ab-pill-btn ${activePopover === 'bookmarks' ? 'active' : ''}`}
              onClick={() => togglePopover('bookmarks')}
              title="书签"
              aria-label="书签"
            >
              <IconBookmarksList size={18} />
            </button>
            <button
              type="button"
              className={`ab-pill-btn ${activePopover === 'notes' || isNotesDockOpen ? 'active' : ''}`}
              onClick={() => togglePopover('notes')}
              title="高亮标记和笔记"
              aria-label="高亮标记和笔记"
            >
              <IconHighlightsNotes size={18} />
            </button>
          </div>
        </div>

        {/* Right cluster: 2-button glass pill (大小 / Search) + standalone Bookmark circular pill */}
        <div className="ab-topbar-right">
          <div className="ab-glass-pill ab-right-pill">
            <button
              type="button"
              className={`ab-pill-btn ab-daxiao-btn ${activePopover === 'theme' ? 'active' : ''}`}
              onClick={() => togglePopover('theme')}
              title={isPdf ? 'PDF 视图与主题' : '主题与设置'}
              aria-label="主题与设置"
            >
              <span className="ab-daxiao-text">
                <span className="ab-daxiao-big">大</span>
                <span className="ab-daxiao-small">小</span>
              </span>
            </button>
            <button
              type="button"
              className={`ab-pill-btn ${activePopover === 'search' ? 'active' : ''}`}
              onClick={() => togglePopover('search')}
              title="搜索 (⌘F)"
              aria-label="搜索"
            >
              <IconSearch size={17} />
            </button>
          </div>

          <button
            type="button"
            className={`ab-glass-circle ab-bookmark-btn ${isBookmarkedHere ? 'bookmarked' : ''} ${bookmarkPopAnim ? 'pop' : ''}`}
            onClick={toggleCurrentBookmark}
            title={isBookmarkedHere ? '移除书签' : '添加书签'}
            aria-label={isBookmarkedHere ? '移除书签' : '添加书签'}
          >
            <IconBookmarkRibbon
              size={17}
              filled={isBookmarkedHere}
              color={isBookmarkedHere ? '#FE2F33' : 'currentColor'}
            />
          </button>
        </div>
      </header>

      {/* Persistent floating Red Bookmark badge when toolbar is hidden & page is bookmarked (exact match to Apple Books!) */}
      {!chromeVisible && isBookmarkedHere && (
        <button
          type="button"
          className="ab-glass-circle ab-persistent-bookmark"
          onClick={toggleCurrentBookmark}
          title="已添加书签（点击移除）"
          aria-label="已添加书签"
        >
          <IconBookmarkRibbon size={17} filled color="#FE2F33" />
        </button>
      )}

      {/* Main Reading Stage */}
      <div className="ab-stage">
        {/* Left & Right slender Apple Books page-turn chevrons */}
        {openState === 'ready' && !isScrollMode && (chapterIndex > 0 || sectionPage > 1) && (
          <button
            type="button"
            className={`ab-edge-chevron left ${chromeVisible ? 'visible' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              turnPrevPage();
            }}
            title="上一页 (← / Shift+空格)"
            aria-label="上一页"
          >
            <IconPageChevron dir="left" />
          </button>
        )}

        {openState === 'ready' && !isScrollMode && (chapterIndex < totalSections - 1 || sectionPage < sectionTotalPages) && (
          <button
            type="button"
            className={`ab-edge-chevron right ${chromeVisible ? 'visible' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              turnNextPage();
            }}
            title="下一页 (→ / 空格)"
            aria-label="下一页"
          >
            <IconPageChevron dir="right" />
          </button>
        )}

        {isPdf ? (
          /* Dedicated PDF.js Reader Stage inside Apple Books chrome */
          <PdfReaderStage
            ref={pdfStageRef}
            book={book}
            palette={palette}
            viewMode={effectivePdfViewMode}
            zoom={effectivePdfZoom}
            marginCrop={effectivePdfMarginCrop}
            cropPercent={effectivePdfCropPercent}
            separateCover={effectivePdfSeparateCover}
            rotation={effectivePdfRotation}
            colorMode={effectivePdfColorMode}
            showThumbnails={effectivePdfShowThumbnails}
            viewportWidth={stageWidth}
            highlights={highlights}
            flashingCfi={flashingCfi}
            initialPageIndex={initialPdfLoc?.pageIndex ?? 0}
            initialYRatio={initialPdfLoc?.yRatio ?? 0}
            openAttempt={openAttempt}
            onDocumentReady={({ pageCount: count, outline, pageLabels, scannedLikely }) => {
              setPdfPageCount(Math.max(1, count));
              setPdfPageLabels(pageLabels);
              setPdfScannedLikely(scannedLikely);
              if (outline.length > 0 && (!book.toc || book.toc.length === 0)) {
                setRealToc(outline);
                cacheBookToc(book, outline, { enriched: false });
              }
            }}
            onDocumentStateChange={(state, errMsg) => {
              setOpenState(state);
              setPdfErrorMessage(errMsg ?? null);
            }}
            onLocationChange={({ pageIndex, yRatio, percent }) => {
              const locStr = formatPdfLocator(pageIndex, yRatio);
              pdfYRatioRef.current = yRatio;
              setChapterIndex(pageIndex);
              setLocationCfi(locStr);
              setBookPercent(Math.max(1, percent));
              const exactPct = Math.min(
                100,
                Math.max(0, ((pageIndex + Math.min(0.99, yRatio)) / Math.max(1, pdfPageCount)) * 100)
              );
              setBookExactPercent(exactPct);
              const title = resolvePdfPageTitle(pageIndex);
              setCurrentTocTitle(title);

              if (pdfProgressTimerRef.current) {
                window.clearTimeout(pdfProgressTimerRef.current);
              }
              pdfProgressTimerRef.current = window.setTimeout(() => {
                pdfProgressTimerRef.current = null;
                onUpdateProgress(pageIndex, Math.max(1, percent), locStr, title, {
                  progressExact: exactPct,
                });
              }, 550);
            }}
            onSelectText={(sel) => {
              setActiveAnnotation(null);
              setSelectionMenu({
                anchorX: sel.anchorX,
                aboveAnchorX: sel.aboveAnchorX,
                belowAnchorX: sel.belowAnchorX,
                selTop: sel.selTop,
                selBottom: sel.selBottom,
                pointerY: sel.pointerY,
                text: sel.text,
                chapterIndex: sel.pageIndex,
                pageNumber: sel.pageIndex + 1,
                cfi: sel.cfi,
                showNoteInput: false,
                draftColor: 'yellow',
                draftStyle: 'highlight',
              });
            }}
            onClickHighlight={(hit) => {
              setSelectionMenu(null);
              setActiveAnnotation({
                highlightId: hit.highlightId,
                anchorX: hit.anchorX,
                aboveAnchorX: hit.aboveAnchorX,
                belowAnchorX: hit.belowAnchorX,
                selTop: hit.selTop,
                selBottom: hit.selBottom,
                pointerY: hit.pointerY,
                editing: false,
              });
            }}
            onInternalLink={({ pageIndex, yRatio }) => {
              jumpToLocation(
                { chapterIndex: pageIndex, cfi: formatPdfLocator(pageIndex, yRatio) },
                true
              );
            }}
            onStageTap={(relX) => {
              if (activePopover !== 'none') {
                setActivePopover('none');
                return;
              }
              if (effectivePdfViewMode !== 'scroll') {
                if (relX < 0.2) {
                  turnPrevPage();
                  return;
                }
                if (relX > 0.8) {
                  turnNextPage();
                  return;
                }
              }
              setChromeVisible((v) => !v);
            }}
            onClearFloatingUi={() => {
              setSelectionMenu(null);
              setActiveAnnotation(null);
              setBookmarkMenu(null);
            }}
            onZoomChange={(nextZoom) => {
              updatePdfPref({ zoom: nextZoom });
            }}
          />
        ) : (
          /* Reflowable Engine powered by foliate-js + Apple Books Sheet-Slide animation */
          <div
            ref={foliateHostRef}
            className="foliate-host"
            style={{ width: '100%', height: '100%', position: 'relative' }}
          />
        )}

        {openState !== 'ready' && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'grid',
              placeContent: 'center',
              justifyItems: 'center',
              padding: 24,
              gap: 12,
              background: palette.bg,
              color: palette.fg,
              textAlign: 'center',
            }}
            role={openState === 'error' ? 'alert' : 'status'}
          >
            {openState === 'error' ? (
              <>
                <strong>无法打开电子书</strong>
                <span style={{ color: palette.muted }}>
                  {isPdf && pdfErrorMessage
                    ? pdfErrorMessage
                    : '请检查文件或网络，也可以返回书库后重新导入。'}
                </span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="btn btn-primary" onClick={() => setOpenAttempt((n) => n + 1)}>重试</button>
                  <button type="button" className="btn" onClick={handleExit}>返回书库</button>
                </div>
              </>
            ) : isPdf ? '正在加载 PDF 页面…' : '正在打开电子书…'}
          </div>
        )}
      </div>

      {/* Idle Footer: minimalist centered page number (exact match to Apple Books idle state) */}
      <div className={`ab-idle-footer ${chromeVisible || openState !== 'ready' ? 'hidden' : 'visible'}`} style={{ color: palette.muted }}>
        {effectiveScrubberScope === 'volume' && volumePageRange && activeVolume
          ? `${activeVolume.shortLabel} · ${volumePageRange.currentPage}`
          : currentBookPage}
      </div>

      {/* Subtle Cross-Volume Milestone Pill (auto-fades in 3.2s, never blocks turning pages) */}
      {volumeMilestoneMsg && (
        <div className="ab-vol-milestone" role="status" aria-live="polite">
          {volumeMilestoneMsg}
        </div>
      )}

      {/* Next-Book Handoff Card for cross-file series at the final page */}
      {showNextSeriesCard && nextSeriesBook && onOpenNextBook && (
        <div className="ab-next-book-card" onClick={(e) => e.stopPropagation()}>
          <div className="ab-next-book-info">
            <span className="ab-next-book-kicker">本册已读完</span>
            <span className="ab-next-book-title">下一册：《{nextSeriesBook.title}》</span>
          </div>
          <div className="ab-next-book-actions">
            <button
              type="button"
              className="ab-next-book-go"
              onClick={() => onOpenNextBook(nextSeriesBook.id)}
            >
              继续阅读 <ArrowRight size={13} />
            </button>
            <button
              type="button"
              className="ab-next-book-close"
              onClick={() => setNextBookDismissed(true)}
              aria-label="关闭提示"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Active Footer: Jump-back ↶ + [本卷/全书] | Page X/Y 页 | metric cycle + bottom pill scrubber */}
      <footer className={`ab-active-footer ${chromeVisible && openState === 'ready' ? 'visible' : 'hidden'}`}>
        <div className="ab-footer-row">
          <div className="ab-footer-left">
            {jumpStack.length > 0 && (
              <button
                type="button"
                className="ab-jump-back-btn"
                onClick={handleJumpBack}
                title="返回跳转前位置"
              >
                <IconJumpBack size={15} color={palette.fg} />
                <span>{jumpStack[jumpStack.length - 1].pageNumber}</span>
              </button>
            )}
            {tocTree.hasVolumes && activeVolume && !isPdf && (
              <button
                type="button"
                className={`ab-scrubber-scope-btn ${effectiveScrubberScope === 'volume' ? 'is-volume' : ''}`}
                onClick={() => {
                  setScrubberDragPage(null);
                  setScrubberScope((s) => (s === 'volume' ? 'book' : 'volume'));
                }}
                title={
                  effectiveScrubberScope === 'volume'
                    ? '当前进度条为本卷范围，点击切换全书'
                    : '当前进度条为全书范围，点击切换本卷'
                }
              >
                {effectiveScrubberScope === 'volume' ? '本卷' : '全书'}
              </button>
            )}
          </div>

          <div className="ab-footer-center" style={{ color: palette.muted }}>
            {previewChapter !== null
              ? effectiveScrubberScope === 'volume' && volumePageRange
                ? `${previewChapterTitle} · 本卷 ${Math.max(1, scrubberPage - volumePageRange.startPage + 1)}/${volumePageRange.totalPages} 页`
                : `${previewVolume && previewVolume.title !== previewChapterTitle ? `${previewVolume.shortLabel} · ` : ''}${previewChapterTitle} · ${scrubberPage}/${pageMetrics.totalPages} 页`
              : effectiveScrubberScope === 'volume' && volumePageRange && activeVolume
                ? `${activeVolume.shortLabel} · ${volumePageRange.currentPage}/${volumePageRange.totalPages} 页`
                : `${currentBookPage}/${pageMetrics.totalPages} 页`}
          </div>

          <div className="ab-footer-right" style={{ color: palette.muted }}>
            {isPdf ? (
              <div className="ab-pdf-footer-meta">
                <span>
                  {pdfPageLabels?.[chapterIndex] &&
                  pdfPageLabels[chapterIndex] !== String(chapterIndex + 1)
                    ? `P.${pdfPageLabels[chapterIndex]} · `
                    : ''}
                  {effectivePdfZoom}%
                </span>
                <button
                  type="button"
                  className={`ab-pdf-thumb-toggle ${effectivePdfShowThumbnails ? 'active' : ''}`}
                  onClick={() => updatePdfPref({ showThumbnails: !effectivePdfShowThumbnails })}
                  title={effectivePdfShowThumbnails ? '隐藏缩略图预览条' : '显示缩略图预览条'}
                  aria-label="切换缩略图预览条"
                >
                  <PanelBottom size={14} />
                </button>
              </div>
            ) : isScrollMode ? (
              `连续滚动 · ${preciseBookPercentLabel}`
            ) : (
              <button
                type="button"
                className="ab-footer-metric-btn"
                onClick={cycleFooterMetric}
                title="点击切换进度维度（本章 / 本卷 / 全书）"
              >
                {footerMetricMode === 'volume' && activeVolProgress
                  ? activeVolProgress.remainingChapters > 0
                    ? `本卷还剩${activeVolProgress.remainingChapters}章`
                    : '本卷最后一章'
                  : footerMetricMode === 'book'
                    ? `全书 ${preciseBookPercentLabel}`
                    : remainingInChapter > 0
                      ? `本章还剩${remainingInChapter}页`
                      : '本章最后一页'}
              </button>
            )}
          </div>
        </div>

        {/* Subtle bottom pill scrubber track (with volume boundary ticks in full-book scope) */}
        <div className="ab-scrubber-track">
          {volumeBoundaryTicks.length > 0 && (
            <div className="ab-scrubber-ticks" aria-hidden="true">
              {volumeBoundaryTicks.map((tk) => (
                <span
                  key={tk.pos}
                  className="ab-scrubber-vol-tick"
                  style={{ left: `${tk.pct}%` }}
                />
              ))}
            </div>
          )}
          <div
            className="ab-scrubber-pill"
            style={{
              left: `calc(${Math.max(0, Math.min(100, scrubberPercent))}% - 14px)`,
            }}
          />
          <input
            type="range"
            className="ab-scrubber-input"
            aria-label={effectiveScrubberScope === 'volume' ? '本卷阅读进度滑块' : '全书阅读进度滑块'}
            min={scrubberMin}
            max={scrubberMax}
            value={scrubberPage}
            disabled={scrubberMax <= scrubberMin}
            onPointerDown={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const currentX = rect.left + rect.width * scrubberPercent / 100;
              scrubberPointerRef.current = { x: e.clientX, atCurrentPage: Math.abs(e.clientX - currentX) <= 14 };
            }}
            onChange={(e) => {
              const page = Number(e.currentTarget.value);
              if (scrubberPointerRef.current) setScrubberDragPage(page);
              else commitScrubber(page);
            }}
            onPointerUp={(e) => {
              const start = scrubberPointerRef.current;
              scrubberPointerRef.current = null;
              if (!start) return;
              if (start.atCurrentPage && Math.abs(e.clientX - start.x) <= 4) setScrubberDragPage(null);
              else commitScrubber(Number(e.currentTarget.value));
            }}
            onPointerCancel={() => {
              scrubberPointerRef.current = null;
              setScrubberDragPage(null);
            }}
          />
        </div>
      </footer>

      {/* ==================== 5 APPLE BOOKS FLOATING LIQUID GLASS POPOVERS ==================== */}

      {/* 1. 目录 (Collapsible Volume Tree + Volume Overview + Search/Jump) */}
      {activePopover === 'toc' && (
        <div className="ab-popover ab-popover-left ab-popover-toc" onClick={(e) => e.stopPropagation()}>
          <div className="ab-popover-caret" style={{ left: 18 }} />
          <div className="ab-popover-header ab-popover-toc-header">
            <div className="ab-toc-header-left">
              {tocTree.hasVolumes && (
                <button
                  type="button"
                  className={`ab-toc-tool-btn ${tocOverviewMode ? 'is-active' : ''}`}
                  title={tocOverviewMode ? '返回目录树' : '查看分卷总览'}
                  aria-label={tocOverviewMode ? '返回目录树' : '分卷总览'}
                  onClick={() => {
                    setTocFilter('');
                    setTocOverviewMode((v) => !v);
                  }}
                >
                  <Layers size={13} />
                  <span>{tocOverviewMode ? '目录' : `${tocTree.volumes.length}卷`}</span>
                </button>
              )}
            </div>
            <span>{tocOverviewMode ? '分卷总览' : '目录'}</span>
            <div className="ab-toc-header-right">
              {!tocOverviewMode && effectiveToc.length > 1 && (
                <button
                  type="button"
                  className={`ab-toc-icon-btn ${tocReversed ? 'is-active' : ''}`}
                  title={tocReversed ? '当前倒序，点击恢复正序' : '倒序查看'}
                  aria-label="切换正倒序"
                  onClick={() => setTocReversed((r) => !r)}
                >
                  <ArrowUpDown size={13} />
                </button>
              )}
              {activeTocPos >= 0 && (
                <button
                  type="button"
                  className={`ab-toc-locate-btn ${tocActiveOffscreen ? 'is-offscreen' : ''}`}
                  title="定位当前章节"
                  aria-label="定位当前章节"
                  onClick={handleManualTocLocate}
                >
                  <IconLocateTarget size={14} />
                </button>
              )}
            </div>
          </div>

          {/* Compact Filter / Chapter-Number Quick Jump */}
          {!tocOverviewMode && effectiveToc.length > 12 && (
            <div className="ab-toc-filter-wrap">
              <IconSearch size={13} className="ab-search-ico" />
              <input
                value={tocFilter}
                onChange={(e) => setTocFilter(e.target.value)}
                placeholder="搜章节或输章号…"
                aria-label="筛选目录或输入章号"
              />
              {tocFilter && (
                <button
                  type="button"
                  className="ab-search-clear"
                  onClick={() => setTocFilter('')}
                  aria-label="清空目录筛选"
                >
                  ×
                </button>
              )}
            </div>
          )}

          {/* Mobile quick volume switcher strip */}
          {viewportWidth < 640 && tocTree.hasVolumes && !tocOverviewMode && !tocFilter.trim() && (
            <div className="ab-toc-vol-pills">
              {tocTree.volumes.map((vol) => {
                const isCur = activeVolume?.pos === vol.pos;
                return (
                  <button
                    key={vol.pos}
                    type="button"
                    className={`ab-toc-vol-pill ${isCur ? 'is-current' : ''}`}
                    onClick={() => jumpTocToVolume(vol)}
                  >
                    {vol.shortLabel}
                  </button>
                );
              })}
            </div>
          )}

          <div
            ref={tocListRef}
            className={`ab-popover-scroll ${tocLocating ? 'is-locating-list' : ''}`}
            onWheel={() => {
              if (tocScrollAnimRef.current !== null) {
                window.cancelAnimationFrame(tocScrollAnimRef.current);
                tocScrollAnimRef.current = null;
              }
            }}
            onPointerDown={() => {
              if (tocScrollAnimRef.current !== null) {
                window.cancelAnimationFrame(tocScrollAnimRef.current);
                tocScrollAnimRef.current = null;
              }
            }}
            onTouchStart={() => {
              if (tocScrollAnimRef.current !== null) {
                window.cancelAnimationFrame(tocScrollAnimRef.current);
                tocScrollAnimRef.current = null;
              }
            }}
            onScroll={(e) => {
              const el = e.currentTarget;
              syncTocVirtualAnchor(el.scrollTop, visibleTocRows.length);
              if (tocVirtualWindow.virtualized && Math.abs(el.clientHeight - tocViewportHeight) > 32) {
                setTocViewportHeight(el.clientHeight);
              }
              if (tocScrollAnimRef.current === null) {
                updateTocOffscreenState(el);
              }
            }}
          >
            {tocOverviewMode && tocTree.hasVolumes ? (
              <div className="ab-vol-overview-list">
                {tocTree.volumes.map((vol) => {
                  const vp = computeVolumeProgress(vol, activeTocPos, bookPercent, book.shelfStatus);
                  const isReading = vp.status === 'reading';
                  const isDone = vp.status === 'finished';
                  return (
                    <button
                      key={vol.pos}
                      type="button"
                      className={`ab-vol-overview-row ${isReading ? 'active' : ''}`}
                      onClick={() => jumpTocToVolume(vol)}
                    >
                      <div className="ab-vol-overview-top">
                        <span className="ab-vol-overview-title">{vol.title}</span>
                        <span className={`ab-vol-overview-state ${isDone ? 'is-done' : isReading ? 'is-reading' : ''}`}>
                          {isDone ? <><Check size={11} /> 已读</> : isReading ? `${vp.percent}%` : `${vol.chapterCount}章`}
                        </span>
                      </div>
                      <div className="ab-vol-overview-meta">
                        <span>{vol.chapterCount} 章</span>
                        <div className="ab-vol-overview-bar">
                          <div style={{ width: `${vp.percent}%` }} />
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : tocFilterResult ? (
              <div className="ab-toc-filter-list">
                {tocFilterResult.numericMatch && (
                  <button
                    type="button"
                    className="ab-toc-row ab-toc-quickjump-row"
                    onClick={() => {
                      const nd = tocFilterResult.numericMatch!;
                      jumpToChapter(nd.item.index, true, nd.item.href);
                      setActivePopover('none');
                    }}
                  >
                    <span className="ab-toc-title-wrap">
                      <span className="ab-toc-quickjump-tag">直达 #{tocFilterResult.query}</span>
                      <span className="ab-toc-title">{tocFilterResult.numericMatch.item.title}</span>
                    </span>
                    <span className="ab-toc-page">
                      {pageMetrics.chapterStarts[tocFilterResult.numericMatch.item.index] ??
                        tocFilterResult.numericMatch.item.index + 1}
                    </span>
                  </button>
                )}
                {tocFilterResult.items.length === 0 && !tocFilterResult.numericMatch ? (
                  <div className="ab-empty-popover" style={{ minHeight: 140 }}>
                    <div className="ab-empty-sub">未找到匹配「{tocFilterResult.query}」的章节</div>
                  </div>
                ) : (
                  tocFilterResult.items.map((nd) => {
                    const vol = tocTree.hasVolumes ? findVolumeForPos(tocTree, nd.pos) : null;
                    const active = nd.pos === activeTocPos;
                    return (
                      <button
                        key={nd.pos}
                        type="button"
                        className={`ab-toc-row ${active ? 'active' : ''}`}
                        onClick={() => {
                          jumpToChapter(nd.item.index, true, nd.item.href);
                          setActivePopover('none');
                        }}
                      >
                        <span className="ab-toc-title-wrap">
                          {vol && nd.pos !== vol.pos && (
                            <span className="ab-toc-vol-badge">{vol.shortLabel}</span>
                          )}
                          <span className="ab-toc-title">{nd.item.title}</span>
                        </span>
                        <span className="ab-toc-page">
                          {pageMetrics.chapterStarts[nd.item.index] ?? nd.item.index + 1}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            ) : (() => {
              const renderVisibleRow = (row: (typeof visibleTocRows)[number]) => {
                const { node, volume, expanded } = row;
                const active = node.pos === activeTocPos;
                const locating = active && tocLocating;
                const depthPad = Math.min(3, node.depth) * 14;

                if (node.isParent) {
                  const vp = volume
                    ? computeVolumeProgress(volume, activeTocPos, bookPercent, book.shelfStatus)
                    : null;
                  const containsCurrent =
                    activeVolume?.pos === node.pos ||
                    (activeTocPos >= 0 && getAncestorPositions(tocTree, activeTocPos).includes(node.pos));
                  return (
                    <div
                      key={`vol-${node.pos}`}
                      className={`ab-toc-row ab-toc-vol-row ${active ? 'active' : ''} ${
                        containsCurrent ? 'is-reading-vol' : ''
                      } ${locating ? 'is-locating' : ''}`}
                      style={{ paddingLeft: `${10 + depthPad}px` }}
                      onClick={() => toggleTocNode(node.pos)}
                    >
                      {active && (
                        <span key={`bar-${tocLocateSeq}`} className="ab-toc-active-bar" aria-hidden="true" />
                      )}
                      <span className="ab-toc-title-wrap">
                        <ChevronRight size={13} className={`ab-toc-chevron ${expanded ? 'open' : ''}`} />
                        <span className="ab-toc-title">{node.item.title}</span>
                      </span>
                      <span className="ab-toc-vol-meta">
                        {vp?.status === 'finished' ? (
                          <span className="ab-toc-vol-done" title="本卷已读完"><Check size={11} /></span>
                        ) : vp?.status === 'reading' ? (
                          <span className="ab-toc-vol-pct">{vp.percent}%</span>
                        ) : (
                          <span className="ab-toc-page">{node.leafCount}章</span>
                        )}
                        {node.hasOwnOpener && (
                          <button
                            type="button"
                            className="ab-toc-opener-btn"
                            title="进入卷扉页"
                            aria-label="进入卷扉页"
                            onClick={(e) => {
                              e.stopPropagation();
                              jumpToChapter(node.item.index, true, node.item.href);
                              setActivePopover('none');
                            }}
                          >
                            <FileText size={11} />
                          </button>
                        )}
                      </span>
                    </div>
                  );
                }

                return (
                  <button
                    key={`ch-${node.pos}`}
                    type="button"
                    className={`ab-toc-row ${active ? 'active' : ''} ${locating ? 'is-locating' : ''}`}
                    style={{ paddingLeft: `${11 + depthPad}px` }}
                    aria-current={active ? 'location' : undefined}
                    onClick={() => {
                      jumpToChapter(node.item.index, true, node.item.href);
                      setActivePopover('none');
                    }}
                  >
                    {active && (
                      <span
                        key={`bar-${tocLocateSeq}`}
                        className="ab-toc-active-bar"
                        aria-hidden="true"
                      />
                    )}
                    {locating && (
                      <span
                        key={`fx-${tocLocateSeq}`}
                        className="ab-toc-locate-clip"
                        aria-hidden="true"
                      >
                        <span className="ab-toc-locate-sweep" />
                      </span>
                    )}
                    <span className="ab-toc-title-wrap">
                      {active && (
                        <span
                          key={`dot-${tocLocateSeq}`}
                          className={`ab-toc-beacon ${locating ? 'is-pinging' : ''}`}
                          aria-hidden="true"
                        />
                      )}
                      <span className="ab-toc-title">{node.item.title}</span>
                    </span>
                    <span className="ab-toc-page">
                      {pageMetrics.chapterStarts[node.item.index] ?? node.item.index + 1}
                    </span>
                  </button>
                );
              };

              const renderBlock = (block: TocRenderBlock) => {
                const { virtualized, start: visStart, end: visEnd } = tocVirtualWindow;
                const blockEnd = block.startIdx + block.rowCount;
                if (virtualized && (blockEnd <= visStart || block.startIdx >= visEnd)) {
                  return (
                    <div
                      key={block.key}
                      style={{ height: `${block.rowCount * TOC_ROW_HEIGHT}px` }}
                      aria-hidden="true"
                    />
                  );
                }

                if (block.type === 'flat') {
                  if (!virtualized) {
                    return <React.Fragment key={block.key}>{block.rows.map(renderVisibleRow)}</React.Fragment>;
                  }
                  const localStart = Math.max(0, visStart - block.startIdx);
                  const localEnd = Math.min(block.rows.length, visEnd - block.startIdx);
                  return (
                    <div
                      key={block.key}
                      style={{ position: 'relative', height: `${block.rows.length * TOC_ROW_HEIGHT}px` }}
                    >
                      {localStart < localEnd && (
                        <div style={{ transform: `translateY(${localStart * TOC_ROW_HEIGHT}px)` }}>
                          {block.rows.slice(localStart, localEnd).map(renderVisibleRow)}
                        </div>
                      )}
                    </div>
                  );
                }

                // Expanded primary volume section with native CSS position: sticky header
                const childStartIdx = block.startIdx + 1;
                const localStart = virtualized ? Math.max(0, visStart - childStartIdx) : 0;
                const localEnd = virtualized
                  ? Math.min(block.childRows.length, visEnd - childStartIdx)
                  : block.childRows.length;

                return (
                  <div
                    key={block.key}
                    className="ab-toc-vol-section"
                    style={{ height: `${block.rowCount * TOC_ROW_HEIGHT}px` }}
                  >
                    <div className="ab-toc-sticky-header">{renderVisibleRow(block.headerRow)}</div>
                    {virtualized ? (
                      <div
                        className="ab-toc-vol-children"
                        style={{ position: 'relative', height: `${block.childRows.length * TOC_ROW_HEIGHT}px` }}
                      >
                        {localStart < localEnd && (
                          <div style={{ transform: `translateY(${localStart * TOC_ROW_HEIGHT}px)` }}>
                            {block.childRows.slice(localStart, localEnd).map(renderVisibleRow)}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="ab-toc-vol-children">{block.childRows.map(renderVisibleRow)}</div>
                    )}
                  </div>
                );
              };

              return tocRenderBlocks.map(renderBlock);
            })()}
          </div>
        </div>
      )}

      {/* 2. 书签 (Bookmarks Popover with optional current-volume filter & volume tags) */}
      {activePopover === 'bookmarks' && (
        <div className="ab-popover ab-popover-left ab-popover-bookmarks" onClick={(e) => e.stopPropagation()}>
          <div className="ab-popover-caret" style={{ left: 54 }} />
          <div className="ab-popover-header ab-popover-scoped-header">
            <span>书签</span>
            {tocTree.hasVolumes && activeVolume && bookmarks.length > 0 && (
              <div className="ab-mini-seg">
                <button
                  type="button"
                  className={bookmarksScope === 'all' ? 'active' : ''}
                  onClick={() => setBookmarksScope('all')}
                >
                  全部
                </button>
                <button
                  type="button"
                  className={bookmarksScope === 'volume' ? 'active' : ''}
                  onClick={() => setBookmarksScope('volume')}
                >
                  本卷
                </button>
              </div>
            )}
          </div>
          <div className="ab-popover-scroll">
            {filteredReaderBookmarks.length === 0 ? (
              <div className="ab-empty-popover">
                <div className="ab-empty-title">
                  {bookmarks.length === 0 ? '无书签' : '本卷无书签'}
                </div>
                <div className="ab-empty-sub">
                  {bookmarks.length === 0
                    ? '若要为页面添加书签，请点按工具栏中的书签图标。'
                    : '可切换至「全部」查看其他分卷的书签。'}
                </div>
              </div>
            ) : (
              <div className="ab-bookmark-list">
                {filteredReaderBookmarks.map((bm) => {
                  const bmVol = tocTree.hasVolumes ? findVolumeForSpine(tocTree, bm.chapterIndex) : null;
                  return (
                    <div
                      key={bm.id}
                      className={`ab-bookmark-row ${bookmarkMenu?.id === bm.id ? 'context-active' : ''}`}
                      onClick={() => {
                        jumpToLocation(bm, true);
                        setActivePopover('none');
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setBookmarkMenu({ id: bm.id, x: e.clientX, y: e.clientY });
                      }}
                    >
                      <div className="ab-bookmark-top">
                        <span className="ab-bookmark-title">
                          {bmVol && bookmarksScope === 'all' ? `${bmVol.shortLabel} · ` : ''}
                          {bm.chapterTitle || book.title}
                        </span>
                        <span className="ab-bookmark-page">
                          {bm.pageNumber ?? pageMetrics.chapterStarts[bm.chapterIndex] ?? bm.chapterIndex + 1}
                        </span>
                      </div>
                      <div className="ab-bookmark-meta">
                        <span>{formatRelativeDate(bm.createdAt)}</span>
                        {bm.excerpt && <span className="ab-bookmark-excerpt">{bm.excerpt}</span>}
                      </div>
                      <button
                        type="button"
                        className="ab-bookmark-more"
                        title="书签选项"
                        onClick={(e) => {
                          e.stopPropagation();
                          const r = e.currentTarget.getBoundingClientRect();
                          setBookmarkMenu({ id: bm.id, x: r.left - 36, y: r.bottom + 4 });
                        }}
                      >
                        ···
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Exact macOS Bookmark Context Menu (选择 / 删除) */}
      {bookmarkMenu && (
        <div
          className="ab-context-menu"
          style={{ left: bookmarkMenu.x, top: bookmarkMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="ab-context-item"
            onClick={() => {
              const target = bookmarks.find((b) => b.id === bookmarkMenu.id);
              if (target) jumpToLocation(target, true);
              setBookmarkMenu(null);
              setActivePopover('none');
            }}
          >
            选择
          </button>
          <button
            type="button"
            className="ab-context-item destructive"
            onClick={() => {
              onDeleteBookmark(bookmarkMenu.id);
              setBookmarkMenu(null);
            }}
          >
            删除
          </button>
        </div>
      )}

      {/* 3. 高亮标记和笔记 (Highlights & Notes Popover — shared ReaderNotesPanel) */}
      {activePopover === 'notes' && !isNotesDockOpen && (
        <div className="ab-popover ab-popover-left ab-popover-notes" onClick={(e) => e.stopPropagation()}>
          <div className="ab-popover-caret" style={{ left: 90 }} />
          <ReaderNotesPanel
            book={book}
            tocTree={tocTree}
            activeVolume={activeVolume}
            currentChapterIndex={chapterIndex}
            currentChapterTitle={currentChapterDisplayTitle}
            highlights={highlights}
            bookNotes={bookNotes}
            suggestedTags={allNoteTags}
            docked={false}
            canDock={canDockNotes}
            onToggleDock={handleToggleNotesDock}
            onClose={() => setActivePopover('none')}
            onJumpToHighlight={(hl) => {
              jumpToLocation(hl, true);
              triggerHighlightFlash(hl.cfi);
              setActivePopover('none');
            }}
            onJumpToChapter={(chIdx) => {
              jumpToChapter(chIdx, true);
              setActivePopover('none');
            }}
            onUpdateHighlight={onUpdateHighlight}
            onDeleteHighlight={onDeleteHighlight}
            onCreateBookNote={onCreateBookNote}
            onUpdateBookNote={onUpdateBookNote}
            onDeleteBookNote={onDeleteBookNote}
            onOpenExport={onOpenExport}
            onNotify={onNotify}
          />
        </div>
      )}

      {/* 4. 主题与设置 (Theme & Settings Popover — exact 1:1 recreation of theme_crop.png!) */}
      {activePopover === 'theme' && (
        <div className="ab-popover ab-popover-right ab-popover-theme" onClick={(e) => e.stopPropagation()}>
          <div className="ab-popover-caret" style={{ right: 97 }} />
          <div className="ab-popover-header">{isPdf ? 'PDF 视图与主题' : '主题与设置'}</div>

          <div className="ab-theme-content">
            {isPdf ? (
              <div className="ab-pdf-panel">
                <div className="ab-pdf-seg ab-pdf-seg-4">
                  {(
                    [
                      ['scroll', '连续滚动'],
                      ['fit-width', '适应宽度'],
                      ['fit-page', '适应单页'],
                      ['dual', '双页对开'],
                    ] as [PdfViewMode, string][]
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      className={effectivePdfViewMode === mode ? 'active' : ''}
                      onClick={() =>
                        updatePdfPref(
                          mode === 'fit-page' || mode === 'dual'
                            ? { viewMode: mode, zoom: 100 }
                            : { viewMode: mode }
                        )
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="ab-pdf-zoom-row">
                  <div className="ab-size-capsule" style={{ width: 156, height: 34 }}>
                    <button
                      type="button"
                      disabled={effectivePdfZoom <= 50}
                      onClick={() => updatePdfPref({ zoom: Math.max(50, effectivePdfZoom - 15) })}
                      title="缩小 (-)"
                    >
                      −
                    </button>
                    <span className="ab-size-divider" />
                    <button
                      type="button"
                      className="ab-pdf-zoom-reset"
                      onClick={() => updatePdfPref({ zoom: 100 })}
                      title="重置为 100% (0)"
                    >
                      {effectivePdfZoom}%
                    </button>
                    <span className="ab-size-divider" />
                    <button
                      type="button"
                      disabled={effectivePdfZoom >= 300}
                      onClick={() => updatePdfPref({ zoom: Math.min(300, effectivePdfZoom + 15) })}
                      title="放大 (+)"
                    >
                      +
                    </button>
                  </div>

                  <button
                    type="button"
                    className={`ab-pdf-icon-btn ${effectivePdfRotation !== 0 ? 'active' : ''}`}
                    onClick={() => updatePdfPref({ rotation: (effectivePdfRotation + 90) % 360 })}
                    title={`顺时针旋转 90° (R) · 当前 ${effectivePdfRotation}°`}
                    aria-label="旋转页面 90 度"
                  >
                    <RotateCw size={15} />
                  </button>

                  <button
                    type="button"
                    className={`ab-appearance-btn ${settings.darkAppearance ? 'active' : ''}`}
                    style={{ width: 34, height: 34 }}
                    onClick={() => onUpdateSettings({ darkAppearance: !settings.darkAppearance })}
                    title={settings.darkAppearance ? '切换浅色外观' : '切换深色外观'}
                    aria-label="切换深浅外观"
                  >
                    <IconAppearanceToggle size={17} active={settings.darkAppearance} />
                  </button>
                </div>

                <div className="ab-pdf-group">
                  <div className="ab-pdf-group-label">白边裁剪</div>
                  <div className="ab-pdf-seg">
                    {(
                      [
                        ['off', '关闭'],
                        ['auto', '自动去白边'],
                        ['custom', '手动'],
                      ] as ['off' | 'auto' | 'custom', string][]
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        className={effectivePdfMarginCrop === mode ? 'active' : ''}
                        onClick={() => updatePdfPref({ marginCrop: mode })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {effectivePdfMarginCrop === 'custom' && (
                    <div className="ab-pdf-slider-row">
                      <input
                        type="range"
                        min={2}
                        max={22}
                        step={1}
                        value={effectivePdfCropPercent}
                        onChange={(e) => updatePdfPref({ cropPercent: Number(e.target.value) })}
                        aria-label="手动裁剪比例"
                      />
                      <span>{effectivePdfCropPercent}%</span>
                    </div>
                  )}
                </div>

                <div className="ab-pdf-group">
                  <div className="ab-pdf-group-label">纸面色彩</div>
                  <div className="ab-pdf-seg">
                    {(
                      [
                        ['original', '原色'],
                        ['tint', '纸面融合'],
                        ['dark-invert', '夜间暗化'],
                      ] as [PdfColorMode, string][]
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        className={effectivePdfColorMode === mode ? 'active' : ''}
                        onClick={() => {
                          if (mode === 'dark-invert' && !palette.isDark) {
                            onUpdateSettings({ darkAppearance: true });
                          }
                          updatePdfPref({ colorMode: mode });
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="ab-pdf-swatches">
                  {APPLE_THEME_ORDER.map((id) => {
                    const preset = APPLE_BOOK_THEMES[id];
                    const selected = settings.theme === id;
                    const tileBg = settings.darkAppearance ? preset.dark.bg : preset.swatchBg;
                    const tileFg = settings.darkAppearance ? preset.dark.fg : preset.swatchFg;
                    return (
                      <button
                        key={id}
                        type="button"
                        className={`ab-pdf-swatch ${selected ? 'selected' : ''}`}
                        style={{ background: tileBg, color: tileFg }}
                        onClick={() => handleSelectTheme(id)}
                        title={preset.name}
                      >
                        {preset.name}
                      </button>
                    );
                  })}
                </div>

                {effectivePdfViewMode === 'dual' && (
                  <label className="ab-pdf-check">
                    <span>封面单页独立显示</span>
                    <input
                      type="checkbox"
                      checked={effectivePdfSeparateCover}
                      onChange={(e) => updatePdfPref({ separateCover: e.target.checked })}
                    />
                  </label>
                )}

                <label className="ab-pdf-check">
                  <span>底部缩略图预览条</span>
                  <input
                    type="checkbox"
                    checked={effectivePdfShowThumbnails}
                    onChange={(e) => updatePdfPref({ showThumbnails: e.target.checked })}
                  />
                </label>
              </div>
            ) : (
              <>
                {/* Row 1: [ 小 | 大 ] segmented capsule + [ ◐ ] dark appearance button */}
                <div className="ab-theme-top-controls">
                  <div className="ab-size-capsule">
                    <button
                      type="button"
                      className="ab-size-btn small"
                      disabled={settings.fontSize <= 14}
                      onClick={() => onUpdateSettings({ fontSize: Math.max(14, settings.fontSize - 1) })}
                      title="减小字号"
                    >
                      小
                    </button>
                    <span className="ab-size-divider" />
                    <button
                      type="button"
                      className="ab-size-btn large"
                      disabled={settings.fontSize >= 32}
                      onClick={() => onUpdateSettings({ fontSize: Math.min(32, settings.fontSize + 1) })}
                      title="增大字号"
                    >
                      大
                    </button>
                  </div>

                  <button
                    type="button"
                    className={`ab-appearance-btn ${settings.darkAppearance ? 'active' : ''}`}
                    onClick={() => onUpdateSettings({ darkAppearance: !settings.darkAppearance })}
                    title={settings.darkAppearance ? '切换浅色外观' : '切换深色外观'}
                    aria-label="切换深浅外观"
                  >
                    <IconAppearanceToggle size={19} active={settings.darkAppearance} />
                  </button>
                </div>

                {/* Row 2 & 3: Exact 3×2 Apple Books Theme Grid */}
                <div className="ab-theme-grid">
                  {APPLE_THEME_ORDER.map((id) => {
                    const preset = APPLE_BOOK_THEMES[id];
                    const selected = settings.theme === id;
                    const hasCustom = Boolean(settings.customizedThemes[id]);
                    const tileBg = settings.darkAppearance ? preset.dark.bg : preset.swatchBg;
                    const tileFg = settings.darkAppearance ? preset.dark.fg : preset.swatchFg;
                    return (
                      <button
                        key={id}
                        type="button"
                        className={`ab-theme-tile ${selected ? 'selected' : ''}`}
                        style={{
                          background: tileBg,
                          color: tileFg,
                        }}
                        onClick={() => handleSelectTheme(id)}
                      >
                        {hasCustom && <span className="ab-theme-star">*</span>}
                        <span
                          className="ab-theme-glyph"
                          style={{
                            fontWeight: preset.swatchBold ? 700 : 500,
                            fontFamily:
                              id === 'calm'
                                ? '"Songti SC", "STSong", serif'
                                : '"PingFang SC", -apple-system, sans-serif',
                          }}
                        >
                          <span className="b">大</span>
                          <span className="s">小</span>
                        </span>
                        <span className="ab-theme-name">{preset.name}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Row 4: Bottom full-width ⚙ 自定义 pill button */}
                <button
                  type="button"
                  className="ab-customize-trigger"
                  title="自定义 (E)"
                  onClick={() => {
                    setActivePopover('none');
                    setCustomizeOpen(true);
                  }}
                >
                  <IconGearApple size={16} />
                  <span>自定义</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* 5. 搜索 (Search Popover — default 全部, with 仅已读 / 当前卷 / 选卷 & volume grouping) */}
      {activePopover === 'search' && (
        <div className="ab-popover ab-popover-right ab-popover-search" onClick={(e) => e.stopPropagation()}>
          <div className="ab-popover-caret" style={{ right: 58 }} />
          <div className="ab-popover-header">搜索</div>
          <div className="ab-search-input-wrap">
            <IconSearch size={14} className="ab-search-ico" />
            <input
              ref={searchInputRef}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder={
                searchScope === 'read'
                  ? '搜索已读章节（防剧透）'
                  : searchScope === 'current-vol' && activeVolume
                    ? `搜索 ${activeVolume.shortLabel}`
                    : '搜索本书'
              }
            />
            {searchTerm && (
              <button type="button" className="ab-search-clear" onClick={() => setSearchTerm('')}>
                ×
              </button>
            )}
          </div>
          <div className="ab-search-scope-bar">
            <button
              type="button"
              className={`ab-search-scope-pill ${searchScope === 'all' ? 'active' : ''}`}
              onClick={() => setSearchScope('all')}
            >
              全部
            </button>
            <button
              type="button"
              className={`ab-search-scope-pill ${searchScope === 'read' ? 'active' : ''}`}
              onClick={() => setSearchScope('read')}
              title={isPdf ? '仅搜索已读页面' : '仅搜索已读章节，防止提前剧透'}
            >
              仅已读
            </button>
            {!isPdf && tocTree.hasVolumes && activeVolume && (
              <button
                type="button"
                className={`ab-search-scope-pill ${searchScope === 'current-vol' ? 'active' : ''}`}
                onClick={() => setSearchScope('current-vol')}
              >
                当前卷
              </button>
            )}
            {!isPdf && tocTree.hasVolumes && tocTree.volumes.length > 1 && (
              <select
                className={`ab-search-vol-select ${searchScope === 'pick-vol' ? 'active' : ''}`}
                aria-label="选择搜索分卷"
                value={searchScope === 'pick-vol' && searchPickVolPos !== null ? String(searchPickVolPos) : ''}
                onChange={(e) => {
                  const v = e.target.value;
                  if (!v) {
                    setSearchScope('all');
                    setSearchPickVolPos(null);
                  } else {
                    setSearchScope('pick-vol');
                    setSearchPickVolPos(Number(v));
                  }
                }}
              >
                <option value="">选卷</option>
                {tocTree.volumes.map((vol) => (
                  <option key={vol.pos} value={vol.pos}>
                    {vol.shortLabel}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="ab-popover-scroll">
            {!searchTerm.trim() ? (
              <div className="ab-empty-popover" style={{ minHeight: 150 }}>
                <div className="ab-empty-sub">
                  {isPdf && pdfScannedLikely
                    ? '此 PDF 似乎为纯图像扫描件（无内嵌文字层），暂不支持正文检索，可使用书签与笔记记录要点。'
                    : searchScope === 'read'
                      ? isPdf
                        ? '输入关键词，仅在已读页面内检索'
                        : '输入关键词，仅在已读章节内检索'
                      : searchScope === 'current-vol' && activeVolume
                        ? `输入关键词，在「${activeVolume.shortLabel}」内检索`
                        : '输入关键词搜索全书正文'}
                </div>
              </div>
            ) : isSearchingEpub && searchResults.length === 0 ? (
              <div className="ab-empty-popover" style={{ minHeight: 150 }}>
                <div className="ab-empty-sub">正在搜索…</div>
              </div>
            ) : searchResults.length === 0 ? (
              <div className="ab-empty-popover" style={{ minHeight: 150 }}>
                <div className="ab-empty-title">无结果</div>
                <div className="ab-empty-sub">
                  {isPdf && pdfScannedLikely
                    ? '未检测到文字层，扫描版 PDF 暂不支持关键词检索'
                    : searchScope === 'all'
                      ? `未找到“${searchTerm}”`
                      : `当前范围内未找到“${searchTerm}”，可切换「全部」重试`}
                </div>
              </div>
            ) : (
              <div className="ab-search-list">
                {groupedSearchResults.map((grp, grpIdx) => (
                  <div key={`${grp.volTitle || 'all'}-${grpIdx}`} className="ab-search-group">
                    {tocTree.hasVolumes && grp.volTitle && (
                      <div className="ab-search-vol-header">
                        <span>{grp.volTitle}</span>
                        <span>{grp.items.length} 条</span>
                      </div>
                    )}
                    {grp.items.map((res, idx) => (
                      <button
                        key={`${res.chapterIndex}-${idx}`}
                        type="button"
                        className="ab-search-row"
                        onClick={() => {
                          void jumpToSearchHit(res, searchTerm.trim());
                          setActivePopover('none');
                        }}
                      >
                        <div className="ab-search-row-head">
                          <span>{res.title}</span>
                          <span className="ab-toc-page">{res.pageNumber}</span>
                        </div>
                        <div className="ab-search-snippet">{res.snippet}</div>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Floating Apple Books Text-Selection Highlight Popover (6 colors × 3 styles + Markdown note + Copy + Search) */}
      {selectionMenu && (
        <div
          ref={selectionBarRef}
          className={`ab-selection-bar ${selectionBarPos?.placement === 'below' ? 'is-below' : 'is-above'} ${
            selectionMenu.showNoteInput ? 'is-note-mode' : ''
          }`}
          style={
            selectionBarPos
              ? { left: selectionBarPos.left, top: selectionBarPos.top }
              : {
                  left: Math.max(12, Math.min(window.innerWidth - 340, selectionMenu.aboveAnchorX - 168)),
                  top: Math.max(16, selectionMenu.selTop - 52),
                  visibility: 'hidden',
                }
          }
          onMouseDown={(e) => {
            const tag = (e.target as HTMLElement).tagName;
            if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
              e.preventDefault();
            }
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {selectionBarPos?.showCaret && (
            <span
              className="ab-selection-caret"
              style={{ left: selectionBarPos.caretLeft }}
              aria-hidden="true"
            />
          )}
          {selectionMenu.showNoteInput ? (
            <div className="ab-sel-note-editor">
              <NoteEditorForm
                mode="highlight"
                compact
                allowEmptyContent
                initialColor={selectionMenu.draftColor}
                initialStyle={selectionMenu.draftStyle}
                quotePreview={
                  selectionMenu.text.length > 96
                    ? `${selectionMenu.text.slice(0, 96)}…`
                    : selectionMenu.text
                }
                suggestedTags={allNoteTags}
                submitLabel="保存高亮"
                onSubmit={(vals) => {
                  handleApplyHighlight(vals.color ?? 'yellow', {
                    style: vals.style ?? 'highlight',
                    note: vals.content,
                    tags: vals.tags,
                    pinned: vals.pinned,
                  });
                }}
                onCancel={() => setSelectionMenu(null)}
              />
            </div>
          ) : (
            <div className="ab-sel-actions">
              <div className="ab-sel-colors">
                {HIGHLIGHT_COLORS.map((sw) => (
                  <button
                    key={sw.id}
                    type="button"
                    className="ab-hl-dot"
                    style={{ background: sw.swatch }}
                    title={`${sw.label}${selectionMenu.draftStyle === 'underline' ? '下划线' : selectionMenu.draftStyle === 'squiggly' ? '波浪线' : '高亮'}`}
                    aria-label={`${sw.label}高亮`}
                    onClick={() => handleApplyHighlight(sw.id, { style: selectionMenu.draftStyle })}
                  />
                ))}
              </div>
              <span className="ab-sel-sep" />
              <div className="ab-sel-styles" role="group" aria-label="标注样式">
                {HIGHLIGHT_STYLES.map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    className={`ab-hl-style-btn ${selectionMenu.draftStyle === st.id ? 'active' : ''}`}
                    title={st.label}
                    onClick={() =>
                      setSelectionMenu((s) => (s ? { ...s, draftStyle: st.id } : null))
                    }
                  >
                    {st.id === 'highlight' ? (
                      <span className="ab-style-glyph is-hl">A</span>
                    ) : st.id === 'underline' ? (
                      <span className="ab-style-glyph is-ul">U</span>
                    ) : (
                      <span className="ab-style-glyph is-sq">~</span>
                    )}
                  </button>
                ))}
              </div>
              <span className="ab-sel-sep" />
              <button
                type="button"
                className="ab-sel-text-btn"
                onClick={() => setSelectionMenu((s) => (s ? { ...s, showNoteInput: true } : null))}
              >
                记笔记
              </button>
              <button
                type="button"
                className="ab-sel-text-btn"
                onClick={() => {
                  void copyTextToClipboard(selectionMenu.text).then((ok) => {
                    if (ok) onNotify?.('已复制选中摘录');
                  });
                  setSelectionMenu(null);
                }}
              >
                复制
              </button>
              <button
                type="button"
                className="ab-sel-text-btn"
                title="在全书搜索此词"
                onClick={() => {
                  const q = selectionMenu.text.slice(0, 48);
                  setSelectionMenu(null);
                  setSearchTerm(q);
                  setActivePopover('search');
                }}
              >
                <Search size={12} />
              </button>
            </div>
          )}
        </div>
      )}

      {/* In-place Annotation Bubble on clicking existing highlight in text */}
      {activeAnnotation && activeHighlightObj && (
        <div
          ref={annotationBubbleRef}
          className={`ab-selection-bar ab-annotation-bubble ${
            annotationBubblePos?.placement === 'below' ? 'is-below' : 'is-above'
          }`}
          style={
            annotationBubblePos
              ? { left: annotationBubblePos.left, top: annotationBubblePos.top }
              : {
                  left: Math.max(12, Math.min(window.innerWidth - 332, activeAnnotation.aboveAnchorX - 160)),
                  top: Math.max(16, activeAnnotation.selTop - 120),
                  visibility: 'hidden',
                }
          }
          onClick={(e) => e.stopPropagation()}
        >
          {annotationBubblePos?.showCaret && (
            <span
              className="ab-selection-caret"
              style={{ left: annotationBubblePos.caretLeft }}
              aria-hidden="true"
            />
          )}

          {activeAnnotation.editing ? (
            <div className="ab-sel-note-editor">
              <NoteEditorForm
                mode="highlight"
                compact
                allowEmptyContent
                initialContent={activeHighlightObj.note ?? ''}
                initialColor={activeHighlightObj.color}
                initialStyle={activeHighlightObj.style}
                initialTags={activeHighlightObj.tags}
                initialPinned={Boolean(activeHighlightObj.pinned)}
                suggestedTags={allNoteTags}
                submitLabel="保存"
                onSubmit={(vals) => {
                  onUpdateHighlight(activeHighlightObj.id, {
                    note: vals.content,
                    color: vals.color,
                    style: vals.style,
                    tags: vals.tags,
                    pinned: vals.pinned,
                  });
                  setActiveAnnotation((prev) => (prev ? { ...prev, editing: false } : null));
                }}
                onCancel={() =>
                  setActiveAnnotation((prev) => (prev ? { ...prev, editing: false } : null))
                }
              />
            </div>
          ) : (
            <div className="ab-bubble-body">
              <div className="ab-bubble-toolbar">
                <div className="ab-sel-colors">
                  {HIGHLIGHT_COLORS.map((sw) => (
                    <button
                      key={sw.id}
                      type="button"
                      className={`ab-hl-dot ${activeHighlightObj.color === sw.id ? 'active' : ''}`}
                      style={{ background: sw.swatch }}
                      title={sw.label}
                      onClick={() => onUpdateHighlight(activeHighlightObj.id, { color: sw.id })}
                    />
                  ))}
                </div>
                <span className="ab-sel-sep" />
                <div className="ab-sel-styles">
                  {HIGHLIGHT_STYLES.map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      className={`ab-hl-style-btn ${activeHighlightObj.style === st.id ? 'active' : ''}`}
                      title={st.label}
                      onClick={() => onUpdateHighlight(activeHighlightObj.id, { style: st.id })}
                    >
                      {st.id === 'highlight' ? (
                        <span className="ab-style-glyph is-hl">A</span>
                      ) : st.id === 'underline' ? (
                        <span className="ab-style-glyph is-ul">U</span>
                      ) : (
                        <span className="ab-style-glyph is-sq">~</span>
                      )}
                    </button>
                  ))}
                </div>
                <span className="ab-sel-sep" />
                <div className="ab-bubble-actions">
                  <button
                    type="button"
                    className="ab-bubble-ico-btn"
                    title={
                      activeHighlightObj.note || activeHighlightObj.tags.length > 0
                        ? '编辑笔记与标签'
                        : '添加批注或标签'
                    }
                    aria-label={
                      activeHighlightObj.note || activeHighlightObj.tags.length > 0
                        ? '编辑笔记与标签'
                        : '添加批注或标签'
                    }
                    onClick={() =>
                      setActiveAnnotation((prev) => (prev ? { ...prev, editing: true } : null))
                    }
                  >
                    <Edit3 size={13} />
                  </button>
                  <button
                    type="button"
                    className={`ab-bubble-ico-btn ${activeHighlightObj.pinned ? 'is-pinned' : ''}`}
                    title={activeHighlightObj.pinned ? '取消精选' : '星标精选'}
                    onClick={() =>
                      onUpdateHighlight(activeHighlightObj.id, { pinned: !activeHighlightObj.pinned })
                    }
                  >
                    <Star size={13} fill={activeHighlightObj.pinned ? 'currentColor' : 'none'} />
                  </button>
                  <button
                    type="button"
                    className="ab-bubble-ico-btn"
                    title="复制摘录与笔记"
                    onClick={() => {
                      void copyTextToClipboard(
                        formatSingleHighlightMarkdown(activeHighlightObj, book)
                      ).then((ok) => {
                        if (ok) onNotify?.('已复制划线与笔记');
                      });
                    }}
                  >
                    <Copy size={13} />
                  </button>
                  <button
                    type="button"
                    className="ab-bubble-ico-btn is-danger"
                    title="删除划线"
                    onClick={() => {
                      onDeleteHighlight(activeHighlightObj.id);
                      setActiveAnnotation(null);
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>

              {(activeHighlightObj.note || activeHighlightObj.tags.length > 0) && (
                <div className="ab-bubble-note-preview">
                  {activeHighlightObj.note && (
                    <NoteMarkdown text={activeHighlightObj.note} className="ab-bubble-md" />
                  )}
                  {activeHighlightObj.tags.length > 0 && (
                    <div className="ab-bubble-tags">
                      {activeHighlightObj.tags.map((t) => (
                        <span key={t} className="note-tag-chip">
                          #{t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Apple Books Centered Customize Theme Modal */}
      {customizeOpen && (
        <AppleCustomizeThemeModal
          settings={settings}
          sampleExcerpt={sampleExcerpt}
          onCancel={() => setCustomizeOpen(false)}
          onSave={handleSaveCustomTheme}
        />
      )}

      {/* Footnote card */}
      {activeFootnote && (
        <div
          className={`ab-footnote-card ${activeFootnote.hasMedia ? 'has-media' : ''}`}
          style={{ background: palette.cardBg, color: palette.fg, borderColor: palette.border }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="ab-footnote-head">
            <strong style={{ fontSize: 12 }}>{activeFootnote.label}</strong>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              {activeFootnote.href && (
                <button
                  type="button"
                  onClick={() => {
                    const href = activeFootnote.href;
                    setActiveFootnote(null);
                    if (!href || !foliateViewRef.current) return;
                    const view = foliateViewRef.current;
                    setJumpStack((prev) => [
                      ...prev.slice(-7),
                      {
                        chapterIndex,
                        sectionPage,
                        pageNumber: currentBookPage,
                        cfi: locationCfi,
                      },
                    ]);
                    void view.goTo(href);
                  }}
                  style={{ fontSize: 11.5, color: palette.accent, opacity: 0.92, cursor: 'pointer' }}
                >
                  跳转至原处 →
                </button>
              )}
              <button
                type="button"
                onClick={() => setActiveFootnote(null)}
                style={{ fontSize: 14, opacity: 0.6, cursor: 'pointer' }}
                aria-label="关闭注释"
              >
                ×
              </button>
            </div>
          </div>
          {activeFootnote.html ? (
            <div
              className="ab-footnote-body"
              dangerouslySetInnerHTML={{ __html: activeFootnote.html }}
              onClick={(e) => {
                const target = e.target as HTMLElement | null;
                if (target?.tagName === 'IMG') {
                  const img = target as HTMLImageElement;
                  if (img.src) {
                    setFootnoteLightbox({ src: img.src, alt: img.alt || undefined });
                  }
                }
              }}
            />
          ) : (
            <div className="ab-footnote-body">{activeFootnote.text}</div>
          )}
        </div>
      )}

      {/* Footnote Image Lightbox */}
      {footnoteLightbox && (
        <div
          className="lightbox-backdrop ab-footnote-lightbox"
          onClick={() => setFootnoteLightbox(null)}
        >
          <div className="ab-footnote-lightbox-card" onClick={(e) => e.stopPropagation()}>
            <img src={footnoteLightbox.src} alt={footnoteLightbox.alt ?? '注释图片'} />
            <div className="ab-footnote-lightbox-bar">
              <span>{footnoteLightbox.alt || '按 Esc 或点击空白关闭'}</span>
              <button type="button" onClick={() => setFootnoteLightbox(null)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Illustration Lightbox */}
      {lightboxOpen && chapter?.illustration && (
        <div className="lightbox-backdrop" onClick={() => setLightboxOpen(false)}>
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 'min(720px, 100%)',
              borderRadius: 18,
              overflow: 'hidden',
              background: '#1C1C1E',
              color: '#F5F5F7',
              boxShadow: '0 24px 64px rgba(0,0,0,0.48)',
            }}
          >
            <div
              style={{
                height: 300,
                background: `linear-gradient(135deg, ${chapter.illustration.palette[0]}, ${chapter.illustration.palette[1]})`,
                display: 'grid',
                placeItems: 'center',
                padding: 28,
                textAlign: 'center',
              }}
            >
              <div>
                <div style={{ fontSize: 22, fontWeight: 600, marginBottom: 10 }}>
                  {chapter.illustration.caption}
                </div>
                <div style={{ fontSize: 14, opacity: 0.92 }}>{chapter.illustration.subtitle}</div>
              </div>
            </div>
            <div
              style={{
                padding: '12px 18px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: 12,
                color: '#A1A1A6',
              }}
            >
              <span>按 Esc 或点击空白关闭</span>
              <button type="button" onClick={() => setLightboxOpen(false)} style={{ color: '#FFFFFF', fontWeight: 500 }}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
      </div>

      {/* Wide-screen Docked Right Companion Notes Sidebar (zero overlap with reading canvas) */}
      {isNotesDockOpen && (
        <aside
          className="ab-notes-dock"
          style={{ width: notesDockWidth }}
          onClick={(e) => e.stopPropagation()}
        >
          <div
            className="ab-notes-dock-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整伴读笔记栏宽度"
            onPointerDown={handleStartDockResize}
          />
          <ReaderNotesPanel
            book={book}
            tocTree={tocTree}
            activeVolume={activeVolume}
            currentChapterIndex={chapterIndex}
            currentChapterTitle={currentChapterDisplayTitle}
            highlights={highlights}
            bookNotes={bookNotes}
            suggestedTags={allNoteTags}
            docked
            canDock={canDockNotes}
            onToggleDock={handleToggleNotesDock}
            onClose={() => setNotesDockVisible(false)}
            onJumpToHighlight={(hl) => {
              jumpToLocation(hl, true);
              triggerHighlightFlash(hl.cfi);
            }}
            onJumpToChapter={(chIdx) => {
              jumpToChapter(chIdx, true);
            }}
            onUpdateHighlight={onUpdateHighlight}
            onDeleteHighlight={onDeleteHighlight}
            onCreateBookNote={onCreateBookNote}
            onUpdateBookNote={onUpdateBookNote}
            onDeleteBookNote={onDeleteBookNote}
            onOpenExport={onOpenExport}
            onNotify={onNotify}
          />
        </aside>
      )}
    </div>
  );
};
