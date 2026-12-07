import type { BookFormat, ShelfStatus } from './types';

export type LibraryScope = 'works' | 'series' | 'solo' | 'flat';
export type LibraryViewMode = 'grid' | 'shelf' | 'list';
export type LibrarySortBy = 'recent' | 'added' | 'volume' | 'title';

export interface LibraryFilters {
  searchQuery: string;
  selectedTag: string | null;
  selectedSeries: string | null;
  scope: LibraryScope;
  statusFilter: ShelfStatus | 'all';
  formatFilter: BookFormat | 'all';
  sortBy: LibrarySortBy;
  viewMode: LibraryViewMode;
}

export type BookDetailTab = 'toc' | 'notes' | 'bookmarks' | 'file';
export type NotesViewMode = 'books' | 'stream';

export type Page =
  | { kind: 'home' }
  | { kind: 'library'; filters: LibraryFilters }
  | { kind: 'notes'; view?: NotesViewMode; bookId?: string; tag?: string; q?: string }
  | { kind: 'stats'; date?: string }
  | { kind: 'trash' }
  | { kind: 'book'; id: string; tab?: BookDetailTab };

const BASE = import.meta.env.BASE_URL;

export const DEFAULT_LIBRARY_FILTERS: LibraryFilters = {
  searchQuery: '',
  selectedTag: null,
  selectedSeries: null,
  scope: 'works',
  statusFilter: 'all',
  formatFilter: 'all',
  sortBy: 'recent',
  viewMode: 'grid',
};

function readChoice<T extends string>(value: string | null, choices: readonly T[], fallback: T): T {
  return choices.find((choice) => choice === value) ?? fallback;
}

export function readPage({ pathname, search }: Pick<Location, 'pathname' | 'search'>): Page {
  const path = pathname.startsWith(BASE) ? pathname.slice(BASE.length).replace(/\/$/, '') : '';
  const query = new URLSearchParams(search);
  switch (path) {
    case 'library':
      return {
        kind: 'library',
        filters: {
          searchQuery: query.get('q') ?? '',
          selectedTag: query.get('tag') || null,
          selectedSeries: query.get('series') || null,
          scope: readChoice(query.get('scope'), ['works', 'series', 'solo', 'flat'], 'works'),
          statusFilter: readChoice(query.get('status'), ['unread', 'reading', 'finished', 'archived'], 'all'),
          formatFilter: readChoice(query.get('format'), ['epub', 'pdf', 'mobi', 'azw3', 'txt', 'md'], 'all'),
          sortBy: readChoice(query.get('sort'), ['recent', 'added', 'volume', 'title'], 'recent'),
          viewMode: readChoice(query.get('view'), ['grid', 'shelf', 'list'], 'grid'),
        },
      };
    // Legacy /folio/series and /folio/series?name=xxx map seamlessly into Library
    case 'series': {
      const name = query.get('name') || null;
      return {
        kind: 'library',
        filters: {
          ...DEFAULT_LIBRARY_FILTERS,
          selectedSeries: name,
          scope: name ? 'works' : 'series',
        },
      };
    }
    case 'notes':
      return {
        kind: 'notes',
        view: readChoice<NotesViewMode>(query.get('view'), ['books', 'stream'], 'books'),
        bookId: query.get('book') || undefined,
        tag: query.get('tag') || undefined,
        q: query.get('q') || undefined,
      };
    case 'stats':
      return { kind: 'stats', date: query.get('date') || undefined };
    case 'trash':
      return { kind: 'trash' };
    default: {
      const id = /^books\/(b_[0-9a-f]{32})$/.exec(path)?.[1];
      const tab = readChoice<BookDetailTab>(query.get('tab'), ['notes', 'bookmarks', 'file'], 'toc');
      return id ? { kind: 'book', id, tab } : { kind: 'home' };
    }
  }
}

export function pageHref(page: Page): string {
  const query = new URLSearchParams();
  let path: string = page.kind;
  switch (page.kind) {
    case 'home':
      path = '';
      break;
    case 'library': {
      const filters = page.filters;
      if (filters.searchQuery) query.set('q', filters.searchQuery);
      if (filters.selectedTag) query.set('tag', filters.selectedTag);
      if (filters.selectedSeries) query.set('series', filters.selectedSeries);
      if (filters.scope !== 'works') query.set('scope', filters.scope);
      if (filters.statusFilter !== 'all') query.set('status', filters.statusFilter);
      if (filters.formatFilter !== 'all') query.set('format', filters.formatFilter);
      if (filters.sortBy !== 'recent') query.set('sort', filters.sortBy);
      if (filters.viewMode !== 'grid') query.set('view', filters.viewMode);
      break;
    }
    case 'notes':
      if (page.view && page.view !== 'books') query.set('view', page.view);
      if (page.bookId) query.set('book', page.bookId);
      if (page.tag) query.set('tag', page.tag);
      if (page.q) query.set('q', page.q);
      break;
    case 'stats':
      if (page.date) query.set('date', page.date);
      break;
    case 'book':
      path = `books/${page.id}`;
      if (page.tab && page.tab !== 'toc') query.set('tab', page.tab);
      break;
  }
  const search = query.toString();
  return `${BASE}${path}${search ? `?${search}` : ''}`;
}
