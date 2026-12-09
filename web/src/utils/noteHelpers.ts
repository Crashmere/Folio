import { compare as compareCfi } from '../vendor/foliate-js/epubcfi.js';
import type { Book, BookNote, Highlight, HighlightColor, HighlightStyle } from '../types';
import { comparePdfLocators } from './pdfLocator';
import { findVolumeForSpine, type TocTreeModel, type VolumeInfo } from './tocTree';

export interface HighlightColorSpec {
  id: HighlightColor;
  label: string;
  swatch: string;
  stripe: string;
  overlayLight: string;
  overlayDark: string;
  strokeLight: string;
  strokeDark: string;
}

export const HIGHLIGHT_COLORS: HighlightColorSpec[] = [
  {
    id: 'yellow',
    label: '暖黄',
    swatch: '#FDE047',
    stripe: '#EAB308',
    overlayLight: '#FDE047',
    overlayDark: '#FACC15',
    strokeLight: '#CA8A04',
    strokeDark: '#FACC15',
  },
  {
    id: 'green',
    label: '草绿',
    swatch: '#86EFAC',
    stripe: '#22C55E',
    overlayLight: '#86EFAC',
    overlayDark: '#4ADE80',
    strokeLight: '#16A34A',
    strokeDark: '#4ADE80',
  },
  {
    id: 'blue',
    label: '天蓝',
    swatch: '#93C5FD',
    stripe: '#3B82F6',
    overlayLight: '#93C5FD',
    overlayDark: '#60A5FA',
    strokeLight: '#2563EB',
    strokeDark: '#60A5FA',
  },
  {
    id: 'pink',
    label: '柔粉',
    swatch: '#F9A8D4',
    stripe: '#EC4899',
    overlayLight: '#F9A8D4',
    overlayDark: '#F472B6',
    strokeLight: '#DB2777',
    strokeDark: '#F472B6',
  },
  {
    id: 'purple',
    label: '丁香',
    swatch: '#D8B4FE',
    stripe: '#A855F7',
    overlayLight: '#D8B4FE',
    overlayDark: '#C084FC',
    strokeLight: '#9333EA',
    strokeDark: '#C084FC',
  },
  {
    id: 'red',
    label: '朱红',
    swatch: '#FCA5A5',
    stripe: '#EF4444',
    overlayLight: '#FCA5A5',
    overlayDark: '#F87171',
    strokeLight: '#E53935',
    strokeDark: '#FF5C5C',
  },
];

export const HIGHLIGHT_STYLES: Array<{ id: HighlightStyle; label: string; shortLabel: string }> = [
  { id: 'highlight', label: '底色高亮', shortLabel: '高亮' },
  { id: 'underline', label: '实线下划线', shortLabel: '直线' },
  { id: 'squiggly', label: '波浪线', shortLabel: '波浪' },
];

export function getHighlightColorSpec(color: string | undefined): HighlightColorSpec {
  if (color === 'underline') {
    return HIGHLIGHT_COLORS.find((c) => c.id === 'red') ?? HIGHLIGHT_COLORS[0];
  }
  return HIGHLIGHT_COLORS.find((c) => c.id === color) ?? HIGHLIGHT_COLORS[0];
}

export function normalizeHighlight(raw: Highlight): Highlight {
  const rawColor = raw.color as string;
  const isLegacyUnderline = rawColor === 'underline';
  const color: HighlightColor = isLegacyUnderline
    ? 'red'
    : (HIGHLIGHT_COLORS.some((c) => c.id === rawColor) ? (rawColor as HighlightColor) : 'yellow');
  const style: HighlightStyle =
    raw.style === 'highlight' || raw.style === 'underline' || raw.style === 'squiggly'
      ? raw.style
      : isLegacyUnderline
        ? 'underline'
        : 'highlight';
  return {
    ...raw,
    color,
    style,
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    pinned: Boolean(raw.pinned),
  };
}

export function normalizeBookNote(raw: BookNote): BookNote {
  return {
    ...raw,
    kind: raw.kind === 'book' ? 'book' : 'chapter',
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    pinned: Boolean(raw.pinned),
  };
}

export function parseTagsInput(raw: string): string[] {
  const parts = raw.split(/[,，\s]+/);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const clean = part.trim().replace(/^#+/, '').trim();
    if (!clean) continue;
    const clipped = Array.from(clean).slice(0, 32).join('');
    const key = clipped.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clipped);
    if (out.length >= 20) break;
  }
  return out;
}

export function compareHighlightsByLocation(a: Highlight, b: Highlight): number {
  if (a.chapterIndex !== b.chapterIndex) {
    return a.chapterIndex - b.chapterIndex;
  }
  if (a.cfi && b.cfi && a.cfi !== b.cfi) {
    const pdfCmp = comparePdfLocators(a.cfi, b.cfi);
    if (pdfCmp !== null) {
      if (pdfCmp !== 0) return pdfCmp;
    } else {
      try {
        const cmp = compareCfi(a.cfi, b.cfi);
        if (cmp !== 0) return cmp;
      } catch {
        // Fallback to page/timestamp below
      }
    }
  }
  if (a.pageNumber !== b.pageNumber) {
    return a.pageNumber - b.pageNumber;
  }
  return a.createdAt.localeCompare(b.createdAt);
}

export function noteTimestamp(item: Pick<Highlight | BookNote, 'createdAt' | 'updatedAt'>): string {
  return item.updatedAt || item.createdAt;
}

export function formatNoteRelativeDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `今天 ${hh}:${mm}`;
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
  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  }
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

export function formatIsoDateShort(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export type UnifiedChapterEntry =
  | { entryType: 'highlight'; item: Highlight }
  | { entryType: 'note'; item: BookNote };

export interface ChapterNoteGroup {
  chapterIndex: number;
  chapterTitle: string;
  volume: VolumeInfo | null;
  entries: UnifiedChapterEntry[];
}

export function groupBookAnnotationsByChapter(
  highlights: Highlight[],
  chapterNotes: BookNote[],
  tocTree?: TocTreeModel | null
): ChapterNoteGroup[] {
  const byChapter = new Map<number, { title: string; highlights: Highlight[]; notes: BookNote[] }>();

  for (const hl of highlights) {
    let bucket = byChapter.get(hl.chapterIndex);
    if (!bucket) {
      bucket = { title: hl.chapterTitle || `第 ${hl.chapterIndex + 1} 节`, highlights: [], notes: [] };
      byChapter.set(hl.chapterIndex, bucket);
    } else if (!bucket.title && hl.chapterTitle) {
      bucket.title = hl.chapterTitle;
    }
    bucket.highlights.push(hl);
  }

  for (const note of chapterNotes) {
    let bucket = byChapter.get(note.chapterIndex);
    if (!bucket) {
      bucket = { title: note.chapterTitle || `第 ${note.chapterIndex + 1} 节`, highlights: [], notes: [] };
      byChapter.set(note.chapterIndex, bucket);
    } else if (!bucket.title && note.chapterTitle) {
      bucket.title = note.chapterTitle;
    }
    bucket.notes.push(note);
  }

  const chapterIndices = Array.from(byChapter.keys()).sort((a, b) => a - b);
  return chapterIndices.map((chapterIndex) => {
    const bucket = byChapter.get(chapterIndex)!;
    const sortedNotes = [...bucket.notes].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const sortedHighlights = [...bucket.highlights].sort(compareHighlightsByLocation);
    const volume = tocTree?.hasVolumes ? findVolumeForSpine(tocTree, chapterIndex) : null;
    const entries: UnifiedChapterEntry[] = [
      ...sortedNotes.map((item): UnifiedChapterEntry => ({ entryType: 'note', item })),
      ...sortedHighlights.map((item): UnifiedChapterEntry => ({ entryType: 'highlight', item })),
    ];
    return {
      chapterIndex,
      chapterTitle: bucket.title,
      volume,
      entries,
    };
  });
}

export function formatSingleHighlightMarkdown(hl: Highlight, book?: Pick<Book, 'title' | 'author'>): string {
  const lines: string[] = [];
  const quoteLines = hl.text.trim().split('\n').map((l) => `> ${l}`);
  lines.push(...quoteLines);
  if (hl.note?.trim()) {
    lines.push('');
    lines.push(hl.note.trim());
  }
  const meta: string[] = [];
  if (book?.title) meta.push(`《${book.title}》`);
  if (hl.chapterTitle) meta.push(hl.chapterTitle);
  if (hl.percent && hl.percent > 0) meta.push(`${hl.percent.toFixed(1)}%`);
  if (hl.tags.length > 0) meta.push(hl.tags.map((t) => `#${t}`).join(' '));
  if (meta.length > 0) {
    lines.push('');
    lines.push(`— ${meta.join(' · ')}`);
  }
  return lines.join('\n');
}

export function collectAllNoteTags(highlights: Highlight[], bookNotes: BookNote[]): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const hl of highlights) {
    for (const tag of hl.tags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  for (const note of bookNotes) {
    for (const tag of note.tags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-Hans-CN'));
}
