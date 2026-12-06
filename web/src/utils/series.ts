import { Book } from '../types';

export interface SeriesGroup {
  name: string;
  books: Book[];
  totalCount: number;
  finishedCount: number;
  readingCount: number;
  avgProgress: number;
  nextToRead: Book;
  lastActivityAt: string;
}

export function normalizeSeriesName(raw?: string | null): string | undefined {
  const trimmed = (raw ?? '').trim().replace(/\s+/g, ' ');
  return trimmed || undefined;
}

export function parseSeriesIndexInput(raw: string | number | null | undefined): number | undefined {
  if (raw == null) return undefined;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.round(raw * 1000) / 1000 : undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return Math.round(parsed * 1000) / 1000;
}

export function formatSeriesIndex(index?: number): string {
  if (index == null || !Number.isFinite(index)) return '';
  return `#${index}`;
}

export function formatSeriesBadge(series: string, index?: number): string {
  const idx = formatSeriesIndex(index);
  return idx ? `${series} ${idx}` : series;
}

export function shortSeriesVolumeTitle(book: Book): string {
  const seriesName = normalizeSeriesName(book.series);
  if (!seriesName) return book.title;
  const colonIdx = Math.max(book.title.indexOf('：'), book.title.indexOf(':'));
  if (colonIdx > 0 && colonIdx < book.title.length - 1) {
    return book.title.slice(colonIdx + 1).trim();
  }
  let stripped = book.title.startsWith(seriesName) ? book.title.slice(seriesName.length) : book.title;
  stripped = stripped
    .replace(/^[\s·：:，,\-ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]+/, '')
    .replace(/^与/, '')
    .trim();
  return stripped || book.title;
}

export function compareSeriesBooks(a: Book, b: Book): number {
  const ai = a.seriesIndex != null && Number.isFinite(a.seriesIndex) ? a.seriesIndex : Number.POSITIVE_INFINITY;
  const bi = b.seriesIndex != null && Number.isFinite(b.seriesIndex) ? b.seriesIndex : Number.POSITIVE_INFINITY;
  if (ai !== bi) return ai - bi;
  const titleCmp = a.title.localeCompare(b.title, 'zh-CN');
  if (titleCmp !== 0) return titleCmp;
  return a.addedAt.localeCompare(b.addedAt);
}

export function pickNextVolumeToRead(sortedBooks: Book[]): Book {
  const inProgress = sortedBooks
    .filter((b) => b.shelfStatus !== 'finished' && b.progressPercent > 0 && b.progressPercent < 100)
    .sort((a, b) => (b.lastReadAt ?? b.addedAt).localeCompare(a.lastReadAt ?? a.addedAt));
  if (inProgress.length > 0) return inProgress[0];

  const firstUnfinished = sortedBooks.find((b) => b.shelfStatus !== 'finished' && b.progressPercent < 100);
  return firstUnfinished ?? sortedBooks[0];
}

export function groupBooksBySeries(books: Book[]): SeriesGroup[] {
  const map = new Map<string, Book[]>();
  for (const book of books) {
    if (book.trashedAt) continue;
    const name = normalizeSeriesName(book.series);
    if (!name) continue;
    const list = map.get(name) ?? [];
    list.push(book);
    map.set(name, list);
  }

  const groups: SeriesGroup[] = [];
  for (const [name, list] of map.entries()) {
    const sorted = [...list].sort(compareSeriesBooks);
    const totalCount = sorted.length;
    const finishedCount = sorted.filter((b) => b.shelfStatus === 'finished' || b.progressPercent >= 100).length;
    const readingCount = sorted.filter((b) => b.shelfStatus === 'reading').length;
    const avgProgress = Math.round(
      sorted.reduce((sum, b) => sum + (b.shelfStatus === 'finished' ? 100 : b.progressPercent), 0) / totalCount
    );
    const lastActivityAt = sorted.reduce(
      (latest, b) => {
        const ts = b.lastReadAt ?? b.addedAt;
        return ts > latest ? ts : latest;
      },
      ''
    );
    groups.push({
      name,
      books: sorted,
      totalCount,
      finishedCount,
      readingCount,
      avgProgress,
      nextToRead: pickNextVolumeToRead(sorted),
      lastActivityAt,
    });
  }

  return groups.sort((a, b) => {
    const activityCmp = b.lastActivityAt.localeCompare(a.lastActivityAt);
    if (activityCmp !== 0) return activityCmp;
    return a.name.localeCompare(b.name, 'zh-CN');
  });
}

export function getAllSeriesNames(books: Book[]): string[] {
  const set = new Set<string>();
  for (const b of books) {
    if (b.trashedAt) continue;
    const name = normalizeSeriesName(b.series);
    if (name) set.add(name);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

export function getSeriesPeers(books: Book[], seriesName?: string): Book[] {
  const name = normalizeSeriesName(seriesName);
  if (!name) return [];
  return books
    .filter((b) => !b.trashedAt && normalizeSeriesName(b.series) === name)
    .sort(compareSeriesBooks);
}

export function getNextSeriesIndex(books: Book[], seriesName: string, excludeBookId?: string): number {
  const name = normalizeSeriesName(seriesName);
  if (!name) return 1;
  let max = 0;
  let foundAny = false;
  for (const b of books) {
    if (b.trashedAt || b.id === excludeBookId) continue;
    if (normalizeSeriesName(b.series) !== name) continue;
    foundAny = true;
    if (b.seriesIndex != null && Number.isFinite(b.seriesIndex) && b.seriesIndex > max) {
      max = b.seriesIndex;
    }
  }
  if (!foundAny) return 1;
  return max > 0 ? Math.floor(max) + 1 : 1;
}

/**
 * Conservative fallback for extracting series name & volume index from single-volume filenames
 * when embedded EPUB/MOBI metadata has no series information.
 * Explicitly skips omnibus / multi-volume ranges like "1-5卷", "全集", "全七册".
 */
export function inferSeriesFromFilename(filename: string): { series?: string; seriesIndex?: number } {
  const stem = filename.replace(/\.[^.]+$/, '').trim();
  if (!stem) return {};
  if (/(?:全集|合集|全\s*[0-9一二三四五六七八九十两]+\s*[卷册部本]|(?:\d+|[一二三四五六七八九十]+)\s*[-~至到]\s*(?:\d+|[一二三四五六七八九十]+)\s*[卷册部本])/u.test(stem)) {
    return {};
  }

  const patterns: RegExp[] = [
    // e.g. "冰与火之歌 第2卷：列王的纷争" / "三体 第1部"
    /^(.{2,40}?)\s*[-·：:_\s]*第\s*(\d+(?:\.\d+)?)\s*[卷册部季辑](?:$|\s|[-·：:_(（])/u,
    // e.g. "Dune Vol. 2" / "The Witcher Book 3 - Blood of Elves" / "Series #2"
    /^(.{2,50}?)\s*[-·：:_\s]+(?:vol\.?|volume|book|part|#)\s*(\d+(?:\.\d+)?)(?:$|\s|[-·：:_(（])/i,
  ];

  for (const re of patterns) {
    const match = re.exec(stem);
    if (!match) continue;
    const series = normalizeSeriesName(match[1].replace(/[-·：:_（(]+$/, ''));
    const idx = parseSeriesIndexInput(match[2]);
    if (series && idx != null) {
      return { series, seriesIndex: idx };
    }
  }
  return {};
}
