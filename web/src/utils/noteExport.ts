import type { Book, BookNote, Highlight, HighlightColor } from '../types';
import { buildTocTree } from './tocTree';
import {
  compareHighlightsByLocation,
  formatIsoDateShort,
  getHighlightColorSpec,
  groupBookAnnotationsByChapter,
} from './noteHelpers';

export type NotesExportFormat = 'markdown' | 'txt' | 'json';

export interface NotesExportOptions {
  format: NotesExportFormat;
  includeFrontmatter: boolean;
  includeMeta: boolean;
  includeBookSummary: boolean;
  groupByChapter: boolean;
  onlyWithNote: boolean;
  onlyPinned: boolean;
  colors: HighlightColor[]; // empty means all colors
  includeTimestamps: boolean;
  includeTags: boolean;
  includeLinks: boolean;
}

export const DEFAULT_EXPORT_OPTIONS: NotesExportOptions = {
  format: 'markdown',
  includeFrontmatter: true,
  includeMeta: true,
  includeBookSummary: true,
  groupByChapter: true,
  onlyWithNote: false,
  onlyPinned: false,
  colors: [],
  includeTimestamps: true,
  includeTags: true,
  includeLinks: true,
};

export interface BookExportBundle {
  book: Book;
  highlights: Highlight[];
  bookNotes: BookNote[];
}

function filterBundle(bundle: BookExportBundle, opts: NotesExportOptions): BookExportBundle {
  const colorSet = opts.colors.length > 0 ? new Set(opts.colors) : null;
  const highlights = bundle.highlights.filter((hl) => {
    if (opts.onlyWithNote && !hl.note?.trim()) return false;
    if (opts.onlyPinned && !hl.pinned) return false;
    if (colorSet && !colorSet.has(hl.color)) return false;
    return true;
  });
  const bookNotes = bundle.bookNotes.filter((note) => {
    if (note.kind === 'book' && !opts.includeBookSummary) return false;
    if (opts.onlyPinned && !note.pinned) return false;
    return true;
  });
  return { book: bundle.book, highlights, bookNotes };
}

function bookDetailLink(bookId: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/folio/books/${bookId}?tab=notes`;
}

function formatHighlightMetaLine(hl: Highlight, opts: NotesExportOptions): string {
  const parts: string[] = [];
  const colorLabel = getHighlightColorSpec(hl.color).label;
  if (hl.pinned) parts.push('精选');
  parts.push(colorLabel);
  if (hl.percent && hl.percent > 0) parts.push(`${hl.percent.toFixed(1)}%`);
  else if (hl.pageNumber > 0) parts.push(`P.${hl.pageNumber}`);
  if (opts.includeTags && hl.tags.length > 0) {
    parts.push(hl.tags.map((t) => `#${t}`).join(' '));
  }
  if (opts.includeTimestamps) {
    const dt = formatIsoDateShort(hl.updatedAt || hl.createdAt);
    if (dt) parts.push(dt);
  }
  return parts.join(' · ');
}

function renderSingleBookMarkdown(bundle: BookExportBundle, opts: NotesExportOptions, multiBook: boolean): string {
  const { book, highlights, bookNotes } = bundle;
  const lines: string[] = [];
  const today = formatIsoDateShort(new Date().toISOString());

  if (!multiBook && opts.includeFrontmatter) {
    const allTags = Array.from(
      new Set([
        ...book.tags,
        ...highlights.flatMap((h) => h.tags),
        ...bookNotes.flatMap((n) => n.tags),
      ])
    );
    lines.push('---');
    lines.push(`title: "${book.title.replace(/"/g, '\\"')}"`);
    lines.push(`author: "${book.author.replace(/"/g, '\\"')}"`);
    if (book.series) lines.push(`series: "${book.series.replace(/"/g, '\\"')}"`);
    lines.push(`exported_at: ${today}`);
    if (allTags.length > 0) {
      lines.push(`tags: [${allTags.map((t) => `"${t.replace(/"/g, '\\"')}"`).join(', ')}]`);
    }
    lines.push('---');
    lines.push('');
  }

  const h1 = multiBook ? '##' : '#';
  const h2 = multiBook ? '###' : '##';
  const h3 = multiBook ? '####' : '###';

  lines.push(`${h1} ${book.title}`);
  if (opts.includeMeta) {
    const metaParts = [book.author];
    if (book.series) metaParts.push(book.series);
    metaParts.push(`${highlights.length} 条划线`);
    if (bookNotes.length > 0) metaParts.push(`${bookNotes.length} 条自由笔记`);
    if (opts.includeLinks) metaParts.push(`[在 Folio 查看](${bookDetailLink(book.id)})`);
    lines.push('');
    lines.push(`*${metaParts.join(' · ')}*`);
  }

  const summaryNotes = bookNotes.filter((n) => n.kind === 'book');
  const chapterNotes = bookNotes.filter((n) => n.kind !== 'book');

  if (opts.includeBookSummary && summaryNotes.length > 0) {
    lines.push('');
    lines.push(`${h2} 整书总结`);
    for (const sn of summaryNotes) {
      lines.push('');
      if (sn.title) lines.push(`${h3} ${sn.title}`);
      lines.push(sn.content.trim());
      const meta: string[] = [];
      if (opts.includeTags && sn.tags.length > 0) meta.push(sn.tags.map((t) => `#${t}`).join(' '));
      if (opts.includeTimestamps) meta.push(formatIsoDateShort(sn.updatedAt || sn.createdAt));
      if (meta.length > 0) {
        lines.push('');
        lines.push(`*${meta.join(' · ')}*`);
      }
    }
  }

  if (highlights.length === 0 && chapterNotes.length === 0) {
    return lines.join('\n').trim();
  }

  const tocTree = book.toc?.length ? buildTocTree(book.toc) : null;

  if (opts.groupByChapter) {
    const groups = groupBookAnnotationsByChapter(highlights, chapterNotes, tocTree);
    let lastVolTitle = '';
    for (const grp of groups) {
      if (grp.volume && grp.volume.title !== lastVolTitle) {
        lastVolTitle = grp.volume.title;
        lines.push('');
        lines.push(`${h2} ${grp.volume.title}`);
      }
      lines.push('');
      lines.push(`${grp.volume ? h3 : h2} ${grp.chapterTitle}`);
      for (const entry of grp.entries) {
        lines.push('');
        if (entry.entryType === 'note') {
          const n = entry.item;
          if (n.title) lines.push(`**${n.title}**`);
          lines.push(n.content.trim());
          const meta: string[] = ['章节随笔'];
          if (opts.includeTags && n.tags.length > 0) meta.push(n.tags.map((t) => `#${t}`).join(' '));
          if (opts.includeTimestamps) meta.push(formatIsoDateShort(n.updatedAt || n.createdAt));
          lines.push(`*${meta.join(' · ')}*`);
        } else {
          const hl = entry.item;
          for (const ql of hl.text.trim().split('\n')) {
            lines.push(`> ${ql}`);
          }
          if (hl.note?.trim()) {
            lines.push('');
            lines.push(hl.note.trim());
          }
          const meta = formatHighlightMetaLine(hl, opts);
          if (meta) {
            lines.push('');
            lines.push(`*${meta}*`);
          }
        }
      }
    }
  } else {
    const sortedHl = [...highlights].sort(compareHighlightsByLocation);
    for (const hl of sortedHl) {
      lines.push('');
      for (const ql of hl.text.trim().split('\n')) {
        lines.push(`> ${ql}`);
      }
      if (hl.note?.trim()) {
        lines.push('');
        lines.push(hl.note.trim());
      }
      const meta = [hl.chapterTitle, formatHighlightMetaLine(hl, opts)].filter(Boolean).join(' · ');
      if (meta) {
        lines.push('');
        lines.push(`*${meta}*`);
      }
    }
    for (const n of chapterNotes) {
      lines.push('');
      if (n.title) lines.push(`**${n.title}**`);
      lines.push(n.content.trim());
      const meta = [n.chapterTitle, '章节随笔', opts.includeTimestamps ? formatIsoDateShort(n.updatedAt || n.createdAt) : '']
        .filter(Boolean)
        .join(' · ');
      if (meta) lines.push(`*${meta}*`);
    }
  }

  return lines.join('\n').trim();
}

function renderSingleBookTxt(bundle: BookExportBundle, opts: NotesExportOptions): string {
  const { book, highlights, bookNotes } = bundle;
  const lines: string[] = [];
  lines.push(`《${book.title}》 — ${book.author}`);
  if (opts.includeMeta) {
    lines.push(`共 ${highlights.length} 条划线，${bookNotes.length} 条自由笔记`);
  }
  lines.push('========================================');

  const summaryNotes = bookNotes.filter((n) => n.kind === 'book');
  const chapterNotes = bookNotes.filter((n) => n.kind !== 'book');

  if (opts.includeBookSummary && summaryNotes.length > 0) {
    lines.push('');
    lines.push('【整书总结】');
    for (const sn of summaryNotes) {
      if (sn.title) lines.push(sn.title);
      lines.push(sn.content.trim());
      lines.push('');
    }
  }

  const tocTree = book.toc?.length ? buildTocTree(book.toc) : null;
  const groups = groupBookAnnotationsByChapter(highlights, chapterNotes, tocTree);
  for (const grp of groups) {
    lines.push('');
    lines.push(`[${grp.volume ? `${grp.volume.shortLabel} · ` : ''}${grp.chapterTitle}]`);
    for (const entry of grp.entries) {
      lines.push('');
      if (entry.entryType === 'note') {
        const n = entry.item;
        lines.push(`· ${n.title ? `${n.title}：` : ''}${n.content.trim()}`);
      } else {
        const hl = entry.item;
        lines.push(`「${hl.text.trim()}」`);
        if (hl.note?.trim()) {
          lines.push(`笔记：${hl.note.trim()}`);
        }
        const meta = formatHighlightMetaLine(hl, opts);
        if (meta) lines.push(`(${meta})`);
      }
    }
  }

  return lines.join('\n').trim();
}

export interface ExportResult {
  content: string;
  filename: string;
  mimeType: string;
  totalHighlights: number;
  totalBookNotes: number;
  bookCount: number;
}

export function buildNotesExport(bundles: BookExportBundle[], opts: NotesExportOptions): ExportResult {
  const filtered = bundles
    .map((b) => filterBundle(b, opts))
    .filter((b) => b.highlights.length > 0 || b.bookNotes.length > 0);

  const totalHighlights = filtered.reduce((acc, b) => acc + b.highlights.length, 0);
  const totalBookNotes = filtered.reduce((acc, b) => acc + b.bookNotes.length, 0);
  const today = formatIsoDateShort(new Date().toISOString());
  const singleBook = filtered.length === 1 ? filtered[0].book : bundles.length === 1 ? bundles[0].book : null;
  const baseName = singleBook
    ? `${singleBook.title.replace(/[\\/:*?"<>|]/g, '_')}-读书笔记`
    : `Folio-读书笔记-${today}`;

  if (opts.format === 'json') {
    const payload = {
      exportedAt: new Date().toISOString(),
      source: 'Folio',
      books: filtered.map(({ book, highlights, bookNotes }) => ({
        id: book.id,
        title: book.title,
        author: book.author,
        series: book.series || undefined,
        tags: book.tags,
        highlights: [...highlights].sort(compareHighlightsByLocation),
        bookNotes,
      })),
    };
    return {
      content: JSON.stringify(payload, null, 2),
      filename: `${baseName}.json`,
      mimeType: 'application/json;charset=utf-8',
      totalHighlights,
      totalBookNotes,
      bookCount: filtered.length,
    };
  }

  if (opts.format === 'txt') {
    const content = filtered.map((b) => renderSingleBookTxt(b, opts)).join('\n\n\n');
    return {
      content: content || '当前筛选条件下没有可导出的读书笔记。',
      filename: `${baseName}.txt`,
      mimeType: 'text/plain;charset=utf-8',
      totalHighlights,
      totalBookNotes,
      bookCount: filtered.length,
    };
  }

  const multiBook = filtered.length > 1;
  const sections: string[] = [];
  if (multiBook) {
    sections.push(`# Folio 读书笔记汇总\n\n*导出日期：${today} · 共 ${filtered.length} 本书 · ${totalHighlights} 条划线 · ${totalBookNotes} 条自由笔记*`);
  }
  for (const b of filtered) {
    sections.push(renderSingleBookMarkdown(b, opts, multiBook));
  }
  return {
    content: sections.join('\n\n---\n\n') || '当前筛选条件下没有可导出的读书笔记。',
    filename: `${baseName}.md`,
    mimeType: 'text/markdown;charset=utf-8',
    totalHighlights,
    totalBookNotes,
    bookCount: filtered.length,
  };
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function downloadExportFile(result: Pick<ExportResult, 'content' | 'filename' | 'mimeType'>): void {
  const blob = new Blob([result.content], { type: result.mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = result.filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
