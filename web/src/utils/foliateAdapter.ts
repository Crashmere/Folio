import { Book, Chapter, Highlight, ReaderSettings, TocItem } from '../types';
import { APPLE_BOOK_THEMES, APPLE_FONT_MAP, resolveAppleTheme } from '../themePresets';
import { makeBook } from '../vendor/foliate-js/view.js';
import { normalizeSeriesName, parseSeriesIndexInput } from './series';

export interface ExtractedBookMetadata {
  title?: string;
  author?: string;
  publisher?: string;
  publishedDate?: string;
  description?: string;
  series?: string;
  seriesIndex?: number;
  coverUrl?: string;
  toc?: TocItem[];
}

function pickLocalizedText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const picked = pickLocalizedText(item);
      if (picked) return picked;
    }
    return undefined;
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if ('name' in obj) {
      const fromName = pickLocalizedText(obj.name);
      if (fromName) return fromName;
    }
    const entries = Object.entries(obj);
    const zh = entries.find(([lang]) => lang.toLowerCase().startsWith('zh'));
    if (zh) {
      const picked = pickLocalizedText(zh[1]);
      if (picked) return picked;
    }
    const en = entries.find(([lang]) => lang.toLowerCase().startsWith('en'));
    if (en) {
      const picked = pickLocalizedText(en[1]);
      if (picked) return picked;
    }
    for (const [, v] of entries) {
      const picked = pickLocalizedText(v);
      if (picked) return picked;
    }
  }
  return undefined;
}

function pickContributorList(value: unknown): string | undefined {
  if (value == null) return undefined;
  const list = Array.isArray(value) ? value : [value];
  const names = list
    .map((item) => pickLocalizedText(item))
    .filter((name): name is string => Boolean(name));
  if (names.length === 0) return undefined;
  return Array.from(new Set(names)).join(' · ');
}

function stripMetadataHtml(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractSeriesFromMetadata(belongsTo: unknown): { series?: string; seriesIndex?: number } {
  if (!belongsTo || typeof belongsTo !== 'object') return {};
  const obj = belongsTo as Record<string, unknown>;
  const raw = obj.series ?? obj.collection;
  if (!raw) return {};
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (!first) return {};
  if (typeof first === 'string') {
    return { series: normalizeSeriesName(first) };
  }
  if (typeof first === 'object') {
    const rec = first as Record<string, unknown>;
    const series = normalizeSeriesName(pickLocalizedText(rec.name ?? rec));
    const seriesIndex = parseSeriesIndexInput(rec.position as string | number | undefined);
    return { series, seriesIndex };
  }
  return {};
}

export async function extractFoliateMetadata(file: File): Promise<ExtractedBookMetadata> {
  const parsed = await makeBook(file);
  try {
    const meta = (parsed?.metadata ?? {}) as Record<string, unknown>;
    const title = pickLocalizedText(meta.title);
    const author = pickContributorList(meta.author);
    const publisher = pickContributorList(meta.publisher);
    const publishedDate = pickLocalizedText(meta.published)?.slice(0, 10);
    const rawDesc = pickLocalizedText(meta.description);
    const description = rawDesc ? stripMetadataHtml(rawDesc) : undefined;
    const { series, seriesIndex } = extractSeriesFromMetadata(meta.belongsTo);
    const toc = flattenFoliateToc(parsed);

    let coverUrl: string | undefined;
    try {
      const coverBlob = await parsed?.getCover?.();
      if (coverBlob instanceof Blob && coverBlob.size > 0) {
        coverUrl = URL.createObjectURL(coverBlob);
      }
    } catch {
      // Cover extraction is optional
    }

    return {
      title,
      author,
      publisher,
      publishedDate,
      description,
      series,
      seriesIndex,
      coverUrl,
      toc: toc.length > 0 ? toc : undefined,
    };
  } finally {
    try {
      parsed?.destroy?.();
    } catch {
      // Ignore cleanup errors
    }
  }
}

const resolvedTocCache = new Map<string, TocItem[]>();
const pendingTocCache = new Map<string, Promise<TocItem[]>>();

function tocCacheKey(book: Pick<Book, 'id' | 'sha256' | 'epubUrl'>): string {
  return `${book.id}:${book.sha256 || book.epubUrl || ''}`;
}

export function flattenFoliateToc(foliateBook: any): TocItem[] {
  const flat: TocItem[] = [];
  const walk = (items: any[], depth = 0) => {
    for (const item of items) {
      if (!item) continue;
      let idx = flat.length;
      if (item.href && typeof foliateBook?.resolveHref === 'function') {
        try {
          const nav = foliateBook.resolveHref(item.href);
          if (typeof nav?.index === 'number' && nav.index >= 0) idx = nav.index;
        } catch {
          // Ignore malformed hrefs in book TOC
        }
      }
      const label = String(item.label ?? '').trim();
      if (label) {
        flat.push({
          index: idx,
          title: label,
          href: item.href,
          depth,
        });
      }
      if (Array.isArray(item.subitems) && item.subitems.length > 0) {
        walk(item.subitems, depth + 1);
      }
    }
  };

  if (Array.isArray(foliateBook?.toc) && foliateBook.toc.length > 0) {
    walk(foliateBook.toc, 0);
  }
  if (flat.length === 0) {
    const secLen = foliateBook?.sections?.length ?? 0;
    for (let i = 0; i < secLen; i++) {
      flat.push({ index: i, title: `第 ${i + 1} 节`, depth: 0 });
    }
  }
  return flat;
}

export function cacheBookToc(book: Pick<Book, 'id' | 'sha256' | 'epubUrl'>, toc: TocItem[]): void {
  if (toc.length > 0) {
    resolvedTocCache.set(tocCacheKey(book), toc);
  }
}

export function getCachedBookToc(book: Book): TocItem[] | null {
  if (book.chapters.length > 0) {
    return book.chapters.map((ch) => ({ index: ch.index, title: ch.title, depth: 0 }));
  }
  if (book.toc && book.toc.length > 0) {
    return book.toc;
  }
  return resolvedTocCache.get(tocCacheKey(book)) ?? null;
}

export async function loadBookToc(book: Book): Promise<TocItem[]> {
  const cached = getCachedBookToc(book);
  if (cached) return cached;

  const source = book.localFile ?? book.epubUrl;
  if (!source || book.format === 'pdf') return [];

  const key = tocCacheKey(book);
  const inFlight = pendingTocCache.get(key);
  if (inFlight) return inFlight;

  const task = (async () => {
    const parsed = await makeBook(source);
    try {
      const toc = flattenFoliateToc(parsed);
      resolvedTocCache.set(key, toc);
      return toc;
    } finally {
      try {
        parsed?.destroy?.();
      } catch {
        // Ignore cleanup errors
      }
    }
  })();

  pendingTocCache.set(key, task);
  try {
    return await task;
  } finally {
    pendingTocCache.delete(key);
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderChapterHtml(ch: Chapter): string {
  const paragraphsHtml = ch.paragraphs
    .map((p, idx) => {
      let body = escapeHtml(p);
      if (ch.footnote) {
        const marker = `[${ch.footnote.id}]`;
        if (p.includes(marker)) {
          body = body.replace(
            escapeHtml(marker),
            `<button type="button" class="folio-footnote-btn" data-footnote-id="${escapeHtml(ch.footnote.id)}">注${escapeHtml(ch.footnote.id)}</button>`
          );
        }
      }
      return `<p data-p-idx="${idx}">${body}</p>`;
    })
    .join('\n');

  const illustrationHtml = ch.illustration
    ? `<button type="button" class="folio-illustration-card" data-illustration="1">
        <div class="folio-ill-title">${escapeHtml(ch.illustration.caption)}</div>
        <div class="folio-ill-sub">${escapeHtml(ch.illustration.subtitle)}</div>
      </button>`
    : '';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(ch.title)}</title>
</head>
<body>
  <article class="folio-chapter" data-chapter-index="${ch.index}">
    <h2 id="ch-${ch.index}">${escapeHtml(ch.title)}</h2>
    ${paragraphsHtml}
    ${illustrationHtml}
  </article>
</body>
</html>`;
}

export function buildFoliateBook(book: Book) {
  const blobUrls = new Map<number, string>();
  const htmlCache = new Map<number, string>();

  const getHtml = (ch: Chapter) => {
    let html = htmlCache.get(ch.index);
    if (!html) {
      html = renderChapterHtml(ch);
      htmlCache.set(ch.index, html);
    }
    return html;
  };

  const sections = book.chapters.map((ch) => ({
    id: `section-${ch.index}`,
    linear: 'yes',
    size: Math.max(512, ch.paragraphs.reduce((acc, p) => acc + p.length * 3, 256)),
    load: () => {
      const existing = blobUrls.get(ch.index);
      if (existing) return existing;
      const html = getHtml(ch);
      const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
      blobUrls.set(ch.index, url);
      return url;
    },
    unload: () => {
      const url = blobUrls.get(ch.index);
      if (url) {
        URL.revokeObjectURL(url);
        blobUrls.delete(ch.index);
      }
    },
    createDocument: () => {
      const parser = new DOMParser();
      return parser.parseFromString(getHtml(ch), 'text/html');
    },
  }));

  const toc = book.chapters.map((ch) => ({
    label: ch.title,
    href: `section-${ch.index}`,
  }));

  return {
    metadata: {
      title: book.title,
      author: book.author,
      language: 'zh-CN',
    },
    dir: 'ltr' as const,
    sections,
    toc,
    splitTOCHref: (href: string) => {
      const [id, frag] = href.split('#');
      return [id, frag];
    },
    getTOCFragment: (doc: Document, id: string) =>
      id ? doc.getElementById(id) : doc.body,
    resolveHref: (href: string) => {
      const [id, frag] = href.split('#');
      const index = sections.findIndex((s) => s.id === id);
      return {
        index: index >= 0 ? index : 0,
        anchor: (doc: Document) => (frag ? doc.getElementById(frag) : doc.body),
      };
    },
    destroy: () => {
      for (const url of blobUrls.values()) {
        URL.revokeObjectURL(url);
      }
      blobUrls.clear();
      htmlCache.clear();
    },
  };
}

/** Apply persisted chapter highlights directly into a loaded foliate iframe Document */
export function applyHighlightsToDocument(doc: Document, chapterHighlights: Highlight[]) {
  // Unwrap previous marks first
  const existing = doc.querySelectorAll('mark.ab-hl');
  existing.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parent.normalize();
  });

  if (!chapterHighlights.length) return;

  for (const hl of chapterHighlights) {
    const needle = hl.text.trim();
    if (!needle) continue;
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let node: Text | null;
    while ((node = walker.nextNode() as Text | null)) {
      if (!node.nodeValue) continue;
      const idx = node.nodeValue.indexOf(needle);
      if (idx === -1) continue;
      if (node.parentElement?.closest('mark.ab-hl, button')) continue;
      const range = doc.createRange();
      range.setStart(node, idx);
      range.setEnd(node, idx + needle.length);
      const mark = doc.createElement('mark');
      mark.className = `ab-hl ab-hl-${hl.color}`;
      mark.dataset.highlightId = hl.id;
      try {
        range.surroundContents(mark);
      } catch {
        // Ignore cross-node edge cases
      }
      break;
    }
  }
}

const QUOTE_PAIRS: Record<string, string> = {
  '“': '”',
  '「': '」',
  '『': '』',
};

const QUOTE_BLOCK_SELECTOR =
  'p, div, blockquote, li, dd, dt, td, th, h1, h2, h3, h4, h5, h6, section, article, figcaption';

const QUOTE_SKIP_SELECTOR =
  'script, style, noscript, svg, code, pre, kbd, samp, button, [data-folio-quote]';

/**
 * Idempotently wrap quoted dialogue (“…”, 「…», 『…』) in `<span class="folio-quote" data-folio-quote="1">`.
 * `epubcfi.js` skips `[data-folio-quote]` via `NodeFilter.FILTER_SKIP`, so CFIs, bookmarks,
 * and Overlayer highlights remain 100% invariant.
 */
export function decorateQuotedDialogue(doc: Document): void {
  if (!doc?.body || doc.documentElement?.dataset.folioQuotesTagged === '1') return;
  doc.documentElement.dataset.folioQuotesTagged = '1';

  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const blockGroups: { block: Element; nodes: Text[] }[] = [];
  let currentGroup: { block: Element; nodes: Text[] } | null = null;

  let textNode: Text | null;
  while ((textNode = walker.nextNode() as Text | null)) {
    const val = textNode.nodeValue;
    if (!val) continue;
    const parentEl = textNode.parentElement;
    if (!parentEl || parentEl.closest(QUOTE_SKIP_SELECTOR)) continue;
    const block = parentEl.closest(QUOTE_BLOCK_SELECTOR) ?? doc.body;
    if (!currentGroup || currentGroup.block !== block) {
      currentGroup = { block, nodes: [] };
      blockGroups.push(currentGroup);
    }
    currentGroup.nodes.push(textNode);
  }

  for (const group of blockGroups) {
    // Quick skip when the block contains none of the opening quote chars
    const fullText = group.nodes.map((n) => n.nodeValue ?? '').join('');
    if (!/[“「『]/.test(fullText)) continue;

    // Precompute remaining characters so we can tell if an opening quote closes in this block
    let globalOffset = 0;
    let activeClose: string | null = null;

    for (const node of group.nodes) {
      const str = node.nodeValue ?? '';
      const nodeStart = globalOffset;
      globalOffset += str.length;
      if (!str) continue;

      const segments: { text: string; quoted: boolean }[] = [];
      let pos = 0;
      let hasQuoted = false;

      while (pos < str.length) {
        if (activeClose) {
          const closeIdx = str.indexOf(activeClose, pos);
          if (closeIdx !== -1) {
            segments.push({ text: str.slice(pos, closeIdx + 1), quoted: true });
            hasQuoted = true;
            activeClose = null;
            pos = closeIdx + 1;
          } else {
            segments.push({ text: str.slice(pos), quoted: true });
            hasQuoted = true;
            pos = str.length;
          }
        } else {
          let openIdx = -1;
          let openChar = '';
          for (let i = pos; i < str.length; i++) {
            const ch = str[i];
            if (QUOTE_PAIRS[ch]) {
              openIdx = i;
              openChar = ch;
              break;
            }
          }
          if (openIdx === -1) {
            segments.push({ text: str.slice(pos), quoted: false });
            pos = str.length;
          } else {
            const expectedClose = QUOTE_PAIRS[openChar];
            const absIdx = nodeStart + openIdx;
            const closesInBlock = fullText.indexOf(expectedClose, absIdx + 1) !== -1;
            const beforeTrim = fullText.slice(0, absIdx).trimEnd();
            const isMultiParaDialogueStart =
              beforeTrim.length === 0 || /[：:]$/.test(beforeTrim);

            if (!closesInBlock && !isMultiParaDialogueStart) {
              // Stray unclosed quote mid-sentence: leave as plain text
              segments.push({ text: str.slice(pos, openIdx + 1), quoted: false });
              pos = openIdx + 1;
            } else {
              if (openIdx > pos) {
                segments.push({ text: str.slice(pos, openIdx), quoted: false });
              }
              activeClose = expectedClose;
              const closeIdx = str.indexOf(expectedClose, openIdx + 1);
              if (closeIdx !== -1) {
                segments.push({ text: str.slice(openIdx, closeIdx + 1), quoted: true });
                hasQuoted = true;
                activeClose = null;
                pos = closeIdx + 1;
              } else {
                segments.push({ text: str.slice(openIdx), quoted: true });
                hasQuoted = true;
                pos = str.length;
              }
            }
          }
        }
      }

      if (!hasQuoted || !node.parentNode) continue;

      const frag = doc.createDocumentFragment();
      for (const seg of segments) {
        if (!seg.text) continue;
        if (seg.quoted) {
          const span = doc.createElement('span');
          span.className = 'folio-quote';
          span.setAttribute('data-folio-quote', '1');
          span.textContent = seg.text;
          frag.appendChild(span);
        } else {
          frag.appendChild(doc.createTextNode(seg.text));
        }
      }
      node.parentNode.replaceChild(frag, node);
    }
  }
}

export function buildFoliateCSS(settings: ReaderSettings): string {
  const palette = resolveAppleTheme(settings.theme, settings.darkAppearance);
  const themeDefaults = APPLE_BOOK_THEMES[settings.theme]?.defaults ?? APPLE_BOOK_THEMES.paper.defaults;
  const followBookFont = settings.followBookFont ?? true;
  const customFontScope = settings.customFontScope ?? 'body';
  const quoteFontEnabled = settings.quoteFontEnabled ?? false;
  const fontSpec = APPLE_FONT_MAP[settings.fontFamily] ?? APPLE_FONT_MAP.pingfang;
  const quoteFontSpec = APPLE_FONT_MAP[settings.quoteFontFamily] ?? APPLE_FONT_MAP.kaiti;
  const baseFontSpec = followBookFont
    ? (APPLE_FONT_MAP[themeDefaults.fontFamily] ?? APPLE_FONT_MAP.pingfang)
    : fontSpec;

  const effLineHeight = settings.customLayoutEnabled ? settings.lineHeight : themeDefaults.lineHeight;
  const effLetterSpacing = settings.customLayoutEnabled ? settings.letterSpacing : themeDefaults.letterSpacing;
  const effWordSpacing = settings.customLayoutEnabled ? settings.wordSpacing : themeDefaults.wordSpacing;
  const fontWeight = settings.boldText ? 600 : 400;
  const headingBorder = palette.isDark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.12)';
  const headingColor = palette.isDark ? 'rgba(255,255,255,0.72)' : 'rgba(29,29,31,0.74)';

  const customFontOverrideCSS = followBookFont
    ? ''
    : customFontScope === 'all'
      ? `
    html,
    body,
    body *:not(svg):not(svg *) {
      font-family: ${fontSpec.cssFamily} !important;
    }`
      : `
    html,
    body,
    li,
    dd,
    dt {
      font-family: ${fontSpec.cssFamily} !important;
    }
    p:not([class*="script"]):not([class*="xchar"]):not([class*="poem"]):not([class*="quote"]):not([class*="letter"]):not([class*="kai"]):not([class*="kaiti"]):not([class*="block"]):not([class*="epi"]):not([class*="note"]):not([class*="introduce"]):not([class*="lk"]):not([class*="ref"]):not(blockquote p):not([class*="blockquote"] p):not([class*="quote"] p):not([class*="poem"] p):not([class*="letter"] p) {
      font-family: ${fontSpec.cssFamily} !important;
    }`;

  const quoteFontOverrideCSS =
    !followBookFont && quoteFontEnabled
      ? `
    html body span.folio-quote[data-folio-quote="1"],
    html body span.folio-quote[data-folio-quote="1"] * {
      font-family: ${quoteFontSpec.cssFamily} !important;
    }`
      : '';

  return `
    html {
      color-scheme: ${palette.isDark ? 'dark' : 'light'};
      background: ${palette.bg} !important;
      color: ${palette.fg} !important;
      font-family: ${baseFontSpec.cssFamily};
      font-size: ${settings.fontSize}px;
      font-weight: ${fontWeight};
      line-height: ${effLineHeight};
      letter-spacing: ${(effLetterSpacing / 100).toFixed(3)}em;
      word-spacing: ${(effWordSpacing / 100).toFixed(3)}em;
      -webkit-font-smoothing: antialiased;
      text-rendering: optimizeLegibility;
      overscroll-behavior-x: none;
    }
    body {
      margin: 0;
      padding: 0;
      background: transparent !important;
      color: ${palette.fg} !important;
      overscroll-behavior-x: none;
    }${customFontOverrideCSS}${quoteFontOverrideCSS}
    ::selection {
      background: ${palette.isDark ? 'rgba(130, 175, 255, 0.32)' : 'rgba(0, 0, 0, 0.14)'};
    }
    h2 {
      font-size: 1.24em;
      font-weight: ${settings.boldText ? 700 : 500};
      line-height: 1.4;
      margin: 0 0 1.05em 0;
      padding-bottom: 0.45em;
      border-bottom: 1px solid ${headingBorder};
      color: ${headingColor};
      break-after: avoid;
      letter-spacing: 0.01em;
    }
    p {
      margin-top: 0;
      margin-bottom: ${settings.paragraphGap}em;
      text-align: ${settings.justifyText ? 'justify' : 'left'};
      text-indent: ${settings.firstLineIndent ? '2em' : '0'};
      hanging-punctuation: allow-end last;
      line-break: strict;
      orphans: 2;
      widows: 2;
    }
    p:has(> img:only-child),
    p:has(> svg:only-child),
    p:has(> a:only-child > img:only-child),
    p[class*="center"] {
      text-indent: 0;
    }
    mark.ab-hl {
      color: inherit;
      border-radius: 3px;
      padding: 0.05em 0.06em;
      cursor: pointer;
    }
    mark.ab-hl-yellow { background: ${palette.isDark ? 'rgba(255, 214, 10, 0.32)' : 'rgba(255, 224, 102, 0.52)'}; }
    mark.ab-hl-green  { background: ${palette.isDark ? 'rgba(52, 199, 89, 0.30)' : 'rgba(134, 239, 172, 0.48)'}; }
    mark.ab-hl-blue   { background: ${palette.isDark ? 'rgba(10, 132, 255, 0.34)' : 'rgba(147, 197, 253, 0.50)'}; }
    mark.ab-hl-pink   { background: ${palette.isDark ? 'rgba(255, 55, 95, 0.32)' : 'rgba(249, 168, 212, 0.50)'}; }
    mark.ab-hl-purple { background: ${palette.isDark ? 'rgba(191, 90, 242, 0.32)' : 'rgba(216, 180, 254, 0.50)'}; }
    mark.ab-hl-underline {
      background: transparent;
      border-bottom: 2px solid #FF3B30;
      border-radius: 0;
      padding-bottom: 1px;
    }
    .folio-footnote-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 0.70em;
      vertical-align: super;
      padding: 1px 6px;
      margin: 0 2px;
      border-radius: 999px;
      border: none;
      background: ${palette.isDark ? 'rgba(255,255,255,0.18)' : 'rgba(29,29,31,0.82)'};
      color: #ffffff;
      font-weight: 600;
      cursor: pointer;
    }
    .folio-illustration-card {
      display: block;
      width: 100%;
      padding: 14px 16px;
      margin-top: 14px;
      border-radius: 12px;
      border: 1px solid ${palette.border};
      background: ${palette.surface};
      color: ${palette.fg};
      text-align: left;
      cursor: pointer;
      break-inside: avoid;
    }
    .folio-ill-title {
      font-size: 12px;
      font-weight: 600;
      color: ${palette.fg};
      margin-bottom: 4px;
    }
    .folio-ill-sub {
      font-size: 12px;
      color: ${palette.muted};
    }
  `;
}
