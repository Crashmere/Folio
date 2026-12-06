import type { Book, BookFormat, ShelfStatus } from '../types';
import type { LibraryScope, LibrarySortBy } from '../navigation';
import { bookMatchesQuery } from './bookSearch';
import { compareSeriesBooks, normalizeSeriesName, pickNextVolumeToRead } from './series';

export interface LibrarySeriesWork {
  kind: 'series';
  id: string;
  name: string;
  author: string;
  books: Book[];
  allSeriesBooks: Book[];
  matchedIds: Set<string>;
  isPartialHit: boolean;
  totalCount: number;
  fullCount: number;
  finishedCount: number;
  readingCount: number;
  avgProgress: number;
  nextToRead: Book;
  totalWords: number;
  totalBytes: number;
  formats: BookFormat[];
  latestActiveAt: string;
  latestAddedAt: string;
}

export interface LibrarySoloWork {
  kind: 'solo';
  id: string;
  name: string;
  book: Book;
  totalCount: 1;
  totalWords: number;
  totalBytes: number;
  latestActiveAt: string;
  latestAddedAt: string;
}

export type LibraryWorkItem = LibrarySeriesWork | LibrarySoloWork;

export interface LibraryViewModel {
  activeBooks: Book[];
  works: LibraryWorkItem[];
  seriesGroups: LibrarySeriesWork[];
  soloItems: LibrarySoloWork[];
  flatBooks: Book[];
  penetratedBooks: Book[] | null;
  globalWorkCount: number;
  globalSeriesCount: number;
  globalBookCount: number;
}

export function countLibraryWorks(books: Book[]): { workCount: number; seriesCount: number; bookCount: number } {
  const seriesSet = new Set<string>();
  let soloCount = 0;
  let bookCount = 0;
  for (const b of books) {
    if (b.trashedAt) continue;
    bookCount += 1;
    const s = normalizeSeriesName(b.series);
    if (s) seriesSet.add(s);
    else soloCount += 1;
  }
  return {
    workCount: seriesSet.size + soloCount,
    seriesCount: seriesSet.size,
    bookCount,
  };
}

export interface BuildLibraryViewModelParams {
  books: Book[];
  searchQuery: string;
  selectedTag: string | null;
  statusFilter: ShelfStatus | 'all';
  formatFilter: BookFormat | 'all';
  scope: LibraryScope;
  sortBy: LibrarySortBy;
}

export function buildLibraryViewModel({
  books,
  searchQuery,
  selectedTag,
  statusFilter,
  formatFilter,
  scope,
  sortBy,
}: BuildLibraryViewModelParams): LibraryViewModel {
  const activeBooks = books.filter((b) => !b.trashedAt);
  const q = searchQuery.trim();
  const qLower = q.toLowerCase();
  const matchesQuery = bookMatchesQuery(q);

  // Build full series index across all active books so partial-hit counts & progress stay accurate
  const fullSeriesMap = new Map<string, Book[]>();
  for (const b of activeBooks) {
    const s = normalizeSeriesName(b.series);
    if (!s) continue;
    const list = fullSeriesMap.get(s) ?? [];
    list.push(b);
    fullSeriesMap.set(s, list);
  }
  for (const list of fullSeriesMap.values()) {
    list.sort(compareSeriesBooks);
  }

  // Base filters (status, format, tag)
  const baseFiltered = activeBooks.filter((b) => {
    if (statusFilter !== 'all' && b.shelfStatus !== statusFilter) return false;
    if (formatFilter !== 'all' && b.format !== formatFilter) return false;
    if (selectedTag && !b.tags.includes(selectedTag)) return false;
    return true;
  });

  const queryMatched = q ? baseFiltered.filter(matchesQuery) : baseFiltered;

  // Search penetration: if query targets specific volume(s) inside a series rather than the whole series,
  // penetrate directly to flat matching volumes with clickable series capsules.
  let penetratedBooks: Book[] | null = null;
  if (q && queryMatched.length > 0 && scope !== 'series' && scope !== 'flat') {
    const baseCountBySeries = new Map<string, number>();
    for (const b of baseFiltered) {
      const s = normalizeSeriesName(b.series);
      if (s) baseCountBySeries.set(s, (baseCountBySeries.get(s) ?? 0) + 1);
    }
    const hitCountBySeries = new Map<string, number>();
    for (const b of queryMatched) {
      const s = normalizeSeriesName(b.series);
      if (s) hitCountBySeries.set(s, (hitCountBySeries.get(s) ?? 0) + 1);
    }

    const anyPartialSeriesHit = queryMatched.some((b) => {
      const s = normalizeSeriesName(b.series);
      if (!s) return false;
      if (s.toLowerCase().includes(qLower)) return false;
      const totalInSeries = baseCountBySeries.get(s) ?? 0;
      const hitInSeries = hitCountBySeries.get(s) ?? 0;
      return totalInSeries > 1 && hitInSeries < totalInSeries;
    });

    if (anyPartialSeriesHit) {
      penetratedBooks = [...queryMatched].sort((a, b) => {
        if (sortBy === 'title') return a.title.localeCompare(b.title, 'zh-CN');
        if (sortBy === 'added') return b.addedAt.localeCompare(a.addedAt);
        if (sortBy === 'volume') return (b.wordCount || 0) - (a.wordCount || 0);
        return (b.lastReadAt ?? b.addedAt).localeCompare(a.lastReadAt ?? a.addedAt);
      });
    }
  }

  // Group filtered books into series & solos
  const matchedSeriesMap = new Map<string, Book[]>();
  const solos: Book[] = [];
  for (const b of queryMatched) {
    const s = normalizeSeriesName(b.series);
    if (s) {
      const list = matchedSeriesMap.get(s) ?? [];
      list.push(b);
      matchedSeriesMap.set(s, list);
    } else {
      solos.push(b);
    }
  }

  const seriesGroups: LibrarySeriesWork[] = [];
  for (const [name, matchedList] of matchedSeriesMap.entries()) {
    const allSeriesBooks = fullSeriesMap.get(name) ?? matchedList;
    const matchedSorted = [...matchedList].sort(compareSeriesBooks);
    const matchedIds = new Set(matchedSorted.map((x) => x.id));
    const fullCount = allSeriesBooks.length;
    const finishedCount = allSeriesBooks.filter(
      (x) => x.shelfStatus === 'finished' || x.progressPercent >= 100
    ).length;
    const readingCount = allSeriesBooks.filter((x) => x.shelfStatus === 'reading').length;
    const avgProgress = Math.round(
      allSeriesBooks.reduce(
        (sum, x) => sum + (x.shelfStatus === 'finished' ? 100 : x.progressPercent),
        0
      ) / fullCount
    );
    const totalWords = allSeriesBooks.reduce((sum, x) => sum + (x.wordCount || 0), 0);
    const totalBytes = allSeriesBooks.reduce((sum, x) => sum + (x.fileSizeBytes || 0), 0);
    const formats = Array.from(new Set(allSeriesBooks.map((x) => x.format)));
    const latestActiveAt = allSeriesBooks.reduce((latest, x) => {
      const ts = x.lastReadAt ?? x.addedAt;
      return ts > latest ? ts : latest;
    }, '');
    const latestAddedAt = allSeriesBooks.reduce(
      (latest, x) => (x.addedAt > latest ? x.addedAt : latest),
      ''
    );

    const isPartialHit = matchedSorted.length < fullCount;
    const nextToRead = isPartialHit
      ? pickNextVolumeToRead(matchedSorted)
      : pickNextVolumeToRead(allSeriesBooks);

    seriesGroups.push({
      kind: 'series',
      id: `series:${name}`,
      name,
      author: allSeriesBooks[0]?.author ?? '',
      books: matchedSorted,
      allSeriesBooks,
      matchedIds,
      isPartialHit,
      totalCount: matchedSorted.length,
      fullCount,
      finishedCount,
      readingCount,
      avgProgress,
      nextToRead,
      totalWords,
      totalBytes,
      formats,
      latestActiveAt,
      latestAddedAt,
    });
  }

  const soloItems: LibrarySoloWork[] = solos.map((b) => ({
    kind: 'solo',
    id: b.id,
    name: b.title,
    book: b,
    totalCount: 1,
    totalWords: b.wordCount || 0,
    totalBytes: b.fileSizeBytes || 0,
    latestActiveAt: b.lastReadAt ?? b.addedAt,
    latestAddedAt: b.addedAt,
  }));

  let works: LibraryWorkItem[];
  if (scope === 'series') works = seriesGroups;
  else if (scope === 'solo') works = soloItems;
  else works = [...seriesGroups, ...soloItems];

  works.sort((a, b) => {
    if (sortBy === 'title') return a.name.localeCompare(b.name, 'zh-CN');
    if (sortBy === 'added') return b.latestAddedAt.localeCompare(a.latestAddedAt);
    if (sortBy === 'volume') {
      if (b.totalCount !== a.totalCount) return b.totalCount - a.totalCount;
      return b.totalWords - a.totalWords;
    }
    const activeCmp = b.latestActiveAt.localeCompare(a.latestActiveAt);
    if (activeCmp !== 0) return activeCmp;
    return a.name.localeCompare(b.name, 'zh-CN');
  });

  const flatBooks = [...queryMatched].sort((a, b) => {
    if (sortBy === 'title') return a.title.localeCompare(b.title, 'zh-CN');
    if (sortBy === 'added') return b.addedAt.localeCompare(a.addedAt);
    if (sortBy === 'volume') return (b.wordCount || 0) - (a.wordCount || 0);
    return (b.lastReadAt ?? b.addedAt).localeCompare(a.lastReadAt ?? a.addedAt);
  });

  const globalCounts = countLibraryWorks(books);

  return {
    activeBooks,
    works,
    seriesGroups,
    soloItems,
    flatBooks,
    penetratedBooks,
    globalWorkCount: globalCounts.workCount,
    globalSeriesCount: globalCounts.seriesCount,
    globalBookCount: globalCounts.bookCount,
  };
}
