import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  BookMarked,
  BookOpen,
  Eye,
  EyeOff,
  FileUp,
  Home,
  Library,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Sun,
  Trash2,
} from 'lucide-react';
import {
  Book,
  Bookmark,
  DailyStat,
  Highlight,
  HighlightColor,
  ReadingLocation,
  ReaderSettings,
  UploadTask,
  VisibilityScope,
} from './types';
import { DEFAULT_READER_SETTINGS } from './themePresets';
import {
  addBookmarkApi,
  BookUpdatePayload,
  deleteBookmarkApi,
  deleteHighlightApi,
  fetchBookChapters,
  fetchLibrary,
  LibraryPayload,
  patchBookApi,
  purgeBookApi,
  recordReadingSessionApi,
  reindexBookTocApi,
  restoreBookApi,
  saveAnnualGoalApi,
  saveHighlightApi,
  saveProgressApi,
  trashBookApi,
  updateHighlightNoteApi,
  uploadBookChunked,
  uploadBookCoverApi,
} from './api';
import { HomeView } from './views/HomeView';
import { LibraryView } from './views/LibraryView';
import { StatsView } from './views/StatsView';
import { BookDetailView } from './views/BookDetailView';
import { ReaderView } from './views/ReaderView';
import { UploadQueue } from './components/UploadQueue';
import { DEFAULT_LIBRARY_FILTERS, pageHref, readPage, type LibraryFilters, type Page } from './navigation';
import { getSeriesPeers, normalizeSeriesName } from './utils/series';
import { countLibraryWorks } from './utils/libraryWorks';
import { cancelBackgroundPrefetches, invalidateBookTocCache } from './utils/foliateAdapter';
import { useEscapeHandler } from './utils/useEscapeHandler';
import { useLongPress } from './utils/useLongPress';

interface CatalogState {
  books: Book[];
  uploadTasks: UploadTask[];
}

interface ScopeSnapshot extends LibraryPayload {
  etag: string | null;
}

const UI_THEME_STORAGE_KEY = 'folio.uiTheme';
const READER_SETTINGS_STORAGE_KEY = 'folio.readerSettings';

function loadStoredUiTheme(): 'light' | 'dark' {
  try {
    return window.localStorage.getItem(UI_THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function loadStoredReaderSettings(): ReaderSettings {
  try {
    const raw = window.localStorage.getItem(READER_SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_READER_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<ReaderSettings>;
    return { ...DEFAULT_READER_SETTINGS, ...parsed };
  } catch {
    return DEFAULT_READER_SETTINGS;
  }
}

function toBookUpdatePayload(patch: Partial<Book>): BookUpdatePayload {
  const payload: BookUpdatePayload = {};
  if ('title' in patch && patch.title !== undefined) payload.title = patch.title;
  if ('author' in patch && patch.author !== undefined) payload.author = patch.author;
  if ('series' in patch) payload.series = patch.series ? patch.series : null;
  if ('seriesIndex' in patch) payload.seriesIndex = patch.seriesIndex ?? null;
  if ('publisher' in patch) payload.publisher = patch.publisher ? patch.publisher : null;
  if ('publishedDate' in patch) payload.publishedDate = patch.publishedDate ? patch.publishedDate : null;
  if ('description' in patch && patch.description !== undefined) payload.description = patch.description;
  if ('tags' in patch && patch.tags !== undefined) payload.tags = patch.tags;
  if ('shelfStatus' in patch && patch.shelfStatus !== undefined) payload.shelfStatus = patch.shelfStatus;
  if ('hidden' in patch && patch.hidden !== undefined) payload.hidden = patch.hidden;
  return payload;
}

function mergeServerBook(existing: Book | undefined, serverBook: Book): Book {
  const isResetProgress =
    serverBook.progressPercent <= 0 && !serverBook.lastReadAt && !serverBook.lastCfi;
  return {
    ...serverBook,
    chapters: serverBook.chapters?.length ? serverBook.chapters : existing?.chapters ?? [],
    toc: serverBook.toc?.length ? serverBook.toc : existing?.toc,
    tocCount: serverBook.tocCount ?? serverBook.toc?.length ?? existing?.tocCount,
    volumeCount: serverBook.volumeCount ?? existing?.volumeCount,
    chapterCount: serverBook.chapterCount ?? existing?.chapterCount,
    progressExact: isResetProgress ? undefined : (serverBook.progressExact ?? existing?.progressExact),
    currentVolumeTitle: isResetProgress
      ? undefined
      : (serverBook.currentVolumeTitle ?? existing?.currentVolumeTitle),
    currentVolumePercent: isResetProgress
      ? undefined
      : (serverBook.currentVolumePercent ?? existing?.currentVolumePercent),
  };
}

function applyBookPatch(book: Book, patch: Partial<Book>): Book {
  const updated = { ...book, ...patch };
  if (updated.title !== book.title) updated.titlePinyin = undefined;
  if (patch.shelfStatus === 'unread') {
    updated.progressPercent = 0;
    updated.progressExact = undefined;
    updated.currentChapterIndex = 0;
    updated.currentChapterTitle = undefined;
    updated.currentVolumeTitle = undefined;
    updated.currentVolumePercent = undefined;
    updated.lastCfi = undefined;
    updated.lastReadAt = undefined;
  }
  return updated;
}

function readNavigation() {
  const back = window.history.state?.folioBookBack;
  return {
    page: readPage(window.location),
    bookBack: typeof back === 'string' ? back : null,
  };
}

function bookBackLabel(page: Page): string {
  switch (page.kind) {
    case 'home': return '返回书房';
    case 'stats': return '返回阅读统计';
    case 'trash': return '返回回收站';
    default: return '返回书库';
  }
}

export const App: React.FC = () => {
  const [uiTheme, setUiTheme] = useState<'light' | 'dark'>(loadStoredUiTheme);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [visibilityScope, setVisibilityScope] = useState<VisibilityScope>('normal');
  const currentScopeRef = useRef<VisibilityScope>('normal');
  currentScopeRef.current = visibilityScope;
  const scopeEpochRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const lastQTimeRef = useRef(0);

  const [{ page, bookBack }, setNavigation] = useState(readNavigation);
  const pageRef = useRef(page);
  pageRef.current = page;
  const [reader, setReader] = useState<{ bookId: string; location?: ReadingLocation } | null>(null);
  const readerRef = useRef(reader);
  readerRef.current = reader;
  const readerRequest = useRef(0);

  useEffect(() => {
    // Normalize legacy /folio/series URLs to canonical /folio/library without reload
    const canonical = pageHref(page);
    if (window.location.pathname + window.location.search !== canonical) {
      window.history.replaceState(window.history.state, '', canonical);
    }
    const onPopState = () => {
      readerRequest.current++;
      setReader(null);
      setNavigation(readNavigation());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = (next: Page, replace = false) => {
    const href = pageHref(next);
    if (href === window.location.pathname + window.location.search) return;
    const state = next.kind === 'book'
      ? { folioBookBack: replace ? bookBack : bookBackLabel(page) }
      : null;
    if (replace) window.history.replaceState(state, '', href);
    else window.history.pushState(state, '', href);
    readerRequest.current++;
    setReader(null);
    setNavigation(readNavigation());
  };

  const libraryFilters = page.kind === 'library' ? page.filters : DEFAULT_LIBRARY_FILTERS;
  const { searchQuery, selectedTag, selectedSeries } = libraryFilters;
  const openLibrary = (patch: Partial<LibraryFilters> = {}) =>
    navigate({ kind: 'library', filters: { ...DEFAULT_LIBRARY_FILTERS, ...patch } });
  const updateLibraryFilters = (patch: Partial<LibraryFilters>) =>
    navigate({ kind: 'library', filters: { ...libraryFilters, ...patch } }, true);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [{ books, uploadTasks }, setCatalog] = useState<CatalogState>({ books: [], uploadTasks: [] });
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [dailyStats, setDailyStats] = useState<DailyStat[]>([]);
  const [readerSettings, setReaderSettings] = useState<ReaderSettings>(loadStoredReaderSettings);
  const [annualGoal, setAnnualGoal] = useState(24);

  // In-memory per-scope snapshots (never persisted to storage/URL; cleared on refresh).
  const scopeCacheRef = useRef<Partial<Record<VisibilityScope, ScopeSnapshot>>>({});
  const scopeLoadedRef = useRef<Record<VisibilityScope, boolean>>({ normal: false, hidden: false });
  const liveStateRef = useRef({ books, bookmarks, highlights, dailyStats, annualGoal });
  liveStateRef.current = { books, bookmarks, highlights, dailyStats, annualGoal };

  const [dragActive, setDragActive] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const nextImportId = useRef(0);
  const pendingUploadsRef = useRef<Array<{ file: File; taskId: string; scope: VisibilityScope }>>([]);
  const activeUploadsRef = useRef(0);
  const dragDepth = useRef(0);
  const dragIdleTimer = useRef<number | undefined>(undefined);
  const internalDragRef = useRef(false);

  // Debounced progress persistence
  const progressTimerRef = useRef<number | null>(null);
  const progressSeqRef = useRef<Record<string, number>>({});
  const pendingProgressRef = useRef<{
    bookId: string;
    chapterIndex: number;
    chapterTitle?: string;
    percent: number;
    cfi?: string;
  } | null>(null);

  // Active reading session tracker
  const activeSessionRef = useRef<{
    id: string;
    bookId: string;
    startedAt: string;
    activeSeconds: number;
    lastFlushedSeconds: number;
  } | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 2400);
  }, []);

  const loadLibrary = useCallback(async (targetScope?: VisibilityScope, opts?: { silent?: boolean }) => {
    const scope = targetScope ?? currentScopeRef.current;
    const epoch = scopeEpochRef.current;
    const cached = scopeLoadedRef.current[scope] ? scopeCacheRef.current[scope] : undefined;
    const showSpinner = !opts?.silent && !cached;
    let ctrl: AbortController | null = null;
    if (!opts?.silent) {
      loadAbortRef.current?.abort();
      ctrl = new AbortController();
      loadAbortRef.current = ctrl;
    }
    if (showSpinner) {
      setLoading(true);
      setLoadError(null);
    }
    try {
      const result = await fetchLibrary(scope, { etag: cached?.etag, signal: ctrl?.signal });
      if (epoch !== scopeEpochRef.current) return;
      if (result.notModified) {
        if (cached) {
          cached.etag = result.etag;
        }
        scopeLoadedRef.current[scope] = true;
        return;
      }
      const { payload, etag } = result;
      const mergedBooks = payload.books.map((serverBook) => {
        const existing = liveStateRef.current.books.find((b) => b.id === serverBook.id);
        return mergeServerBook(existing, serverBook);
      });
      const nextBookmarks = payload.bookmarks ?? [];
      const nextHighlights = payload.highlights ?? [];
      const nextDailyStats = payload.dailyStats ?? [];
      const nextAnnualGoal = payload.annualGoal > 0 ? payload.annualGoal : liveStateRef.current.annualGoal;

      scopeCacheRef.current[scope] = {
        books: mergedBooks,
        bookmarks: nextBookmarks,
        highlights: nextHighlights,
        dailyStats: nextDailyStats,
        annualGoal: nextAnnualGoal,
        etag,
      };
      scopeLoadedRef.current[scope] = true;

      setCatalog((prev) => ({
        ...prev,
        books: payload.books.map((serverBook) => {
          const existing = prev.books.find((b) => b.id === serverBook.id);
          return mergeServerBook(existing, serverBook);
        }),
      }));
      setBookmarks(nextBookmarks);
      setHighlights(nextHighlights);
      setDailyStats(nextDailyStats);
      if (payload.annualGoal > 0) setAnnualGoal(payload.annualGoal);
    } catch (err) {
      if (ctrl?.signal.aborted || epoch !== scopeEpochRef.current) return;
      if (showSpinner) {
        setLoadError(err instanceof Error ? err.message : '加载书库失败');
      }
    } finally {
      if (showSpinner && epoch === scopeEpochRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadLibrary(visibilityScope);
  }, [visibilityScope, loadLibrary]);

  useEffect(() => () => loadAbortRef.current?.abort(), []);

  const hideDropOverlay = () => {
    window.clearTimeout(dragIdleTimer.current);
    dragIdleTimer.current = undefined;
    dragDepth.current = 0;
    setDragActive(false);
  };

  const showDropOverlay = () => {
    setDragActive(true);
    window.clearTimeout(dragIdleTimer.current);
    dragIdleTimer.current = window.setTimeout(hideDropOverlay, 1000);
  };

  const isExternalFileDrag = (dt: DataTransfer | null): boolean => {
    if (!dt || internalDragRef.current) return false;
    const types = Array.from(dt.types);
    if (!types.includes('Files')) return false;
    if (types.includes('text/html') || types.includes('text/uri-list')) return false;
    return true;
  };

  // Track drags initiated inside the page so dragging covers/links/text never triggers file import
  useEffect(() => {
    const onDragStart = () => {
      internalDragRef.current = true;
      hideDropOverlay();
    };
    const onDragEnd = () => {
      internalDragRef.current = false;
    };
    window.addEventListener('dragstart', onDragStart, true);
    window.addEventListener('dragend', onDragEnd, true);
    return () => {
      window.removeEventListener('dragstart', onDragStart, true);
      window.removeEventListener('dragend', onDragEnd, true);
    };
  }, []);

  const switchScopeRef = useRef<(nextScope?: VisibilityScope, targetPage?: Page) => void>(() => {});

  const handleSecretKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229 || e.repeat || e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }
    if (e.key.toLowerCase() === 'q') {
      const now = Date.now();
      if (now - lastQTimeRef.current <= 1500) {
        lastQTimeRef.current = 0;
        window.setTimeout(() => switchScopeRef.current(), 0);
      } else {
        lastQTimeRef.current = now;
      }
    } else {
      lastQTimeRef.current = 0;
    }
  }, []);

  // Global keyboard policy: block ordinary Tab / Shift+Tab focus traversal + double-q hidden mode toggle
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing) {
        e.preventDefault();
      }
      handleSecretKeyDown(e);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [handleSecretKeyDown]);

  useEffect(() => {
    document.documentElement.setAttribute('data-ui-theme', uiTheme);
    try {
      window.localStorage.setItem(UI_THEME_STORAGE_KEY, uiTheme);
    } catch {
      // Ignore storage errors
    }
  }, [uiTheme]);

  useEffect(() => {
    try {
      window.localStorage.setItem(READER_SETTINGS_STORAGE_KEY, JSON.stringify(readerSettings));
    } catch {
      // Ignore storage errors
    }
  }, [readerSettings]);

  const flushPendingProgress = useCallback(() => {
    if (progressTimerRef.current) {
      window.clearTimeout(progressTimerRef.current);
      progressTimerRef.current = null;
    }
    const pending = pendingProgressRef.current;
    if (!pending) return;
    pendingProgressRef.current = null;
    const epoch = scopeEpochRef.current;
    const seq = (progressSeqRef.current[pending.bookId] ?? 0) + 1;
    progressSeqRef.current[pending.bookId] = seq;
    void saveProgressApi(pending.bookId, {
      chapterIndex: pending.chapterIndex,
      chapterTitle: pending.chapterTitle,
      percent: pending.percent,
      cfi: pending.cfi,
    })
      .then((serverBook) => {
        if (epoch !== scopeEpochRef.current) return;
        if (progressSeqRef.current[pending.bookId] !== seq) return;
        setCatalog((prev) => ({
          ...prev,
          books: prev.books.map((b) => (b.id === serverBook.id ? mergeServerBook(b, serverBook) : b)),
        }));
      })
      .catch(() => {
        // Keep optimistic local progress on transient network failures
      });
  }, []);

  const flushActiveSession = useCallback((completed = false) => {
    const sess = activeSessionRef.current;
    if (!sess) return;
    if (sess.activeSeconds < 5) {
      if (completed) activeSessionRef.current = null;
      return;
    }
    const delta = sess.activeSeconds - sess.lastFlushedSeconds;
    if (!completed && delta < 15) return;

    const scope = currentScopeRef.current;
    const epoch = scopeEpochRef.current;
    const payload = {
      id: sess.id,
      bookId: sess.bookId,
      startedAt: sess.startedAt,
      endedAt: new Date().toISOString(),
      activeSeconds: sess.activeSeconds,
      completed,
    };
    sess.lastFlushedSeconds = sess.activeSeconds;
    if (completed) activeSessionRef.current = null;

    if (delta > 0) {
      setCatalog((prev) => ({
        ...prev,
        books: prev.books.map((b) =>
          b.id === payload.bookId ? { ...b, readingSeconds: b.readingSeconds + delta } : b
        ),
      }));
    }

    void recordReadingSessionApi(payload, scope)
      .then((stats) => {
        if (epoch !== scopeEpochRef.current) return;
        if (stats.length > 0) setDailyStats(stats);
      })
      .catch(() => {
        // Ignore transient failure
      });
  }, []);

  const switchScope = (nextScope?: VisibilityScope, targetPage?: Page) => {
    const prevScope = currentScopeRef.current;
    const target: VisibilityScope = nextScope ?? (prevScope === 'hidden' ? 'normal' : 'hidden');
    if (target === prevScope && !targetPage) return;

    const hadReader = Boolean(readerRef.current);
    if (hadReader) {
      flushPendingProgress();
      flushActiveSession(true);
      readerRequest.current++;
      setReader(null);
    }

    if (scopeLoadedRef.current[prevScope]) {
      const live = liveStateRef.current;
      scopeCacheRef.current[prevScope] = {
        books: live.books,
        bookmarks: live.bookmarks,
        highlights: live.highlights,
        dailyStats: live.dailyStats,
        annualGoal: live.annualGoal,
        // Force fresh ETag check on return if reader flushed progress/session.
        etag: hadReader ? null : (scopeCacheRef.current[prevScope]?.etag ?? null),
      };
    }

    cancelBackgroundPrefetches();
    loadAbortRef.current?.abort();
    scopeEpochRef.current += 1;
    currentScopeRef.current = target;
    setVisibilityScope(target);

    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToastMsg(null);
    setLoadError(null);

    const cached = scopeLoadedRef.current[target] ? scopeCacheRef.current[target] : undefined;
    if (cached) {
      setCatalog((prev) => ({ ...prev, books: cached.books }));
      setBookmarks(cached.bookmarks);
      setHighlights(cached.highlights);
      setDailyStats(cached.dailyStats);
      if (cached.annualGoal > 0) setAnnualGoal(cached.annualGoal);
      setLoading(false);
    } else {
      setCatalog((prev) => ({ ...prev, books: [] }));
      setBookmarks([]);
      setHighlights([]);
      setDailyStats([]);
      setLoading(true);
    }

    if (targetPage) {
      navigate(targetPage, pageRef.current.kind === 'book');
    } else {
      const cur = pageRef.current;
      if (cur.kind === 'book') {
        navigate({ kind: 'library', filters: DEFAULT_LIBRARY_FILTERS }, true);
      } else if (cur.kind === 'library') {
        navigate(
          {
            kind: 'library',
            filters: { ...DEFAULT_LIBRARY_FILTERS, viewMode: cur.filters.viewMode },
          },
          true
        );
      } else if (cur.kind === 'stats' && cur.date) {
        navigate({ kind: 'stats' }, true);
      }
    }
  };
  switchScopeRef.current = switchScope;

  const desktopBrandLongPress = useLongPress(
    () => navigate({ kind: 'home' }),
    () => switchScopeRef.current()
  );
  const collapsedBrandLongPress = useLongPress(
    () => navigate({ kind: 'home' }),
    () => switchScopeRef.current()
  );
  const mobileHomeLongPress = useLongPress(
    () => navigate({ kind: 'home' }),
    () => switchScopeRef.current()
  );

  // Track active reading duration while a book is open
  const activeReaderBookId = reader?.bookId ?? null;
  useEffect(() => {
    if (!activeReaderBookId) return;
    const sessionId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `ses-${crypto.randomUUID()}`
        : `ses-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    activeSessionRef.current = {
      id: sessionId,
      bookId: activeReaderBookId,
      startedAt: new Date().toISOString(),
      activeSeconds: 0,
      lastFlushedSeconds: 0,
    };

    const tick = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      const sess = activeSessionRef.current;
      if (!sess || sess.bookId !== activeReaderBookId) return;
      sess.activeSeconds += 5;
      if (sess.activeSeconds - sess.lastFlushedSeconds >= 30) {
        flushActiveSession(false);
      }
    }, 5000);

    const onVisibilityOrHide = () => {
      if (document.visibilityState === 'hidden') {
        flushPendingProgress();
        flushActiveSession(false);
      }
    };
    window.addEventListener('pagehide', onVisibilityOrHide);
    document.addEventListener('visibilitychange', onVisibilityOrHide);

    return () => {
      window.clearInterval(tick);
      window.removeEventListener('pagehide', onVisibilityOrHide);
      document.removeEventListener('visibilitychange', onVisibilityOrHide);
      flushPendingProgress();
      flushActiveSession(true);
    };
  }, [activeReaderBookId, flushActiveSession, flushPendingProgress]);

  useEffect(
    () => () => {
      window.clearTimeout(dragIdleTimer.current);
      window.clearTimeout(toastTimerRef.current ?? undefined);
      window.clearTimeout(progressTimerRef.current ?? undefined);
    },
    []
  );

  const activeBooks = books.filter((b) => !b.trashedAt);
  const trashedBooks = books.filter((b) => Boolean(b.trashedAt));
  const allTags = Array.from(new Set(activeBooks.flatMap((b) => b.tags)));
  const libraryCounts = countLibraryWorks(books);

  const openTrash = () => navigate({ kind: 'trash' });
  const openSeries = (name: string | null, replace = false) => {
    const normalized = normalizeSeriesName(name) ?? null;
    const preserveViewMode = page.kind === 'library' ? page.filters.viewMode : DEFAULT_LIBRARY_FILTERS.viewMode;
    navigate(
      {
        kind: 'library',
        filters: {
          ...DEFAULT_LIBRARY_FILTERS,
          viewMode: preserveViewMode,
          scope: normalized ? 'works' : 'series',
          selectedSeries: normalized,
        },
      },
      replace
    );
  };

  const openBookDetail = (id: string) => {
    const book = books.find((b) => b.id === id);
    if (!book) return;
    if (book.trashedAt) {
      openTrash();
      return;
    }
    if (page.kind !== 'book' || page.id !== id) {
      navigate({ kind: 'book', id }, page.kind === 'book');
    }
  };

  const backFromBook = () => {
    if (bookBack) window.history.back();
    else navigate({ kind: 'library', filters: DEFAULT_LIBRARY_FILTERS }, true);
  };

  const openBookReader = (id: string, location?: ReadingLocation) => {
    const book = books.find((b) => b.id === id);
    if (!book) return;
    const request = ++readerRequest.current;
    const epoch = scopeEpochRef.current;
    if ((book.format === 'txt' || book.format === 'md') && book.chapters.length === 0) {
      void fetchBookChapters(id)
        .then((chapters) => {
          if (request !== readerRequest.current || epoch !== scopeEpochRef.current) return;
          setCatalog((prev) => ({
            ...prev,
            books: prev.books.map((b) => (b.id === id ? { ...b, chapters } : b)),
          }));
          setReader({ bookId: id, location });
        })
        .catch((err) => {
          if (request === readerRequest.current && epoch === scopeEpochRef.current) {
            showToast(err instanceof Error ? err.message : '加载正文失败');
          }
        });
      return;
    }
    setReader({ bookId: id, location });
  };

  const updateBook = (id: string, patch: Partial<Book>, toast?: string) => {
    const scope = currentScopeRef.current;
    const epoch = scopeEpochRef.current;
    const payload = toBookUpdatePayload(patch);
    if (patch.shelfStatus === 'unread') {
      if (pendingProgressRef.current?.bookId === id) {
        if (progressTimerRef.current) {
          window.clearTimeout(progressTimerRef.current);
          progressTimerRef.current = null;
        }
        pendingProgressRef.current = null;
      }
      progressSeqRef.current[id] = (progressSeqRef.current[id] ?? 0) + 1;
    }
    const leavesScope =
      'hidden' in patch &&
      patch.hidden !== undefined &&
      patch.hidden !== (scope === 'hidden');
    const otherScope: VisibilityScope = scope === 'hidden' ? 'normal' : 'hidden';

    if (leavesScope) {
      if (pageRef.current.kind === 'book' && pageRef.current.id === id) {
        backFromBook();
      }
      const movedBook = liveStateRef.current.books.find((b) => b.id === id);
      const otherCache = scopeCacheRef.current[otherScope];
      if (otherCache) {
        otherCache.etag = null;
        if (movedBook && !otherCache.books.some((b) => b.id === id)) {
          otherCache.books = [applyBookPatch(movedBook, patch), ...otherCache.books];
        }
      }
      setCatalog((prev) => ({
        ...prev,
        books: prev.books.filter((b) => b.id !== id),
      }));
      setBookmarks((prev) => prev.filter((bm) => bm.bookId !== id));
      setHighlights((prev) => prev.filter((hl) => hl.bookId !== id));
    } else {
      setCatalog((prev) => ({
        ...prev,
        books: prev.books.map((b) => (b.id === id ? applyBookPatch(b, patch) : b)),
      }));
    }

    if (Object.keys(payload).length === 0) {
      if (toast) showToast(toast);
      return;
    }
    void patchBookApi(id, payload, scope)
      .then((serverBook) => {
        if (leavesScope) {
          const otherCache = scopeCacheRef.current[otherScope];
          if (otherCache) {
            otherCache.etag = null;
            otherCache.books = otherCache.books.some((b) => b.id === serverBook.id)
              ? otherCache.books.map((b) => (b.id === serverBook.id ? mergeServerBook(b, serverBook) : b))
              : [serverBook, ...otherCache.books];
          }
        }
        if (epoch !== scopeEpochRef.current) return;
        if (leavesScope) {
          showToast(patch.hidden ? '已移入隐藏模式' : '已恢复到普通模式');
          void loadLibrary(scope, { silent: true });
          return;
        }
        setCatalog((prev) => ({
          ...prev,
          books: prev.books.map((b) => (b.id === serverBook.id ? mergeServerBook(b, serverBook) : b)),
        }));
        if (toast) showToast(toast);
      })
      .catch((err) => {
        if (leavesScope) {
          const otherCache = scopeCacheRef.current[otherScope];
          if (otherCache) {
            otherCache.etag = null;
            otherCache.books = otherCache.books.filter((b) => b.id !== id);
          }
        }
        if (epoch !== scopeEpochRef.current) return;
        showToast(err instanceof Error ? err.message : '保存失败');
        void loadLibrary(scope, { silent: true });
      });
  };

  const batchUpdateBooks = (updates: Array<{ id: string; patch: Partial<Book> }>, toast?: string) => {
    if (updates.length === 0) return;
    const scope = currentScopeRef.current;
    const epoch = scopeEpochRef.current;
    const patchMap = new Map(updates.map((u) => [u.id, u.patch]));
    setCatalog((prev) => ({
      ...prev,
      books: prev.books.map((b) => {
        const patch = patchMap.get(b.id);
        return patch ? applyBookPatch(b, patch) : b;
      }),
    }));
    void Promise.all(updates.map(({ id, patch }) => patchBookApi(id, toBookUpdatePayload(patch), scope)))
      .then((updatedBooks) => {
        if (epoch !== scopeEpochRef.current) return;
        const serverMap = new Map(updatedBooks.map((b) => [b.id, b]));
        setCatalog((prev) => ({
          ...prev,
          books: prev.books.map((b) => {
            const serverBook = serverMap.get(b.id);
            return serverBook ? mergeServerBook(b, serverBook) : b;
          }),
        }));
        if (toast) showToast(toast);
      })
      .catch((err) => {
        if (epoch !== scopeEpochRef.current) return;
        showToast(err instanceof Error ? err.message : '批量更新失败');
        void loadLibrary(scope, { silent: true });
      });
  };

  const uploadCover = (bookId: string, file: File) => {
    const scope = currentScopeRef.current;
    const epoch = scopeEpochRef.current;
    void uploadBookCoverApi(bookId, file, scope)
      .then((serverBook) => {
        if (epoch !== scopeEpochRef.current) return;
        setCatalog((prev) => ({
          ...prev,
          books: prev.books.map((b) => (b.id === serverBook.id ? mergeServerBook(b, serverBook) : b)),
        }));
        showToast('封面已更新');
      })
      .catch((err) => {
        if (epoch !== scopeEpochRef.current) return;
        showToast(err instanceof Error ? err.message : '封面上传失败');
      });
  };

  const reindexBookToc = async (bookId: string): Promise<Book | null> => {
    const scope = currentScopeRef.current;
    const epoch = scopeEpochRef.current;
    try {
      const serverBook = await reindexBookTocApi(bookId, scope);
      if (epoch !== scopeEpochRef.current) return null;
      invalidateBookTocCache(serverBook);
      setCatalog((prev) => ({
        ...prev,
        books: prev.books.map((b) => (b.id === serverBook.id ? mergeServerBook(b, serverBook) : b)),
      }));
      const vols = serverBook.volumeCount ?? 0;
      const chs = serverBook.chapterCount ?? serverBook.tocCount ?? 0;
      showToast(
        vols > 0 ? `已刷新目录索引（${vols} 卷 · ${chs} 章）` : `已刷新目录索引（共 ${chs} 章）`
      );
      return serverBook;
    } catch (err) {
      if (epoch !== scopeEpochRef.current) return null;
      showToast(err instanceof Error ? err.message : '刷新目录索引失败');
      return null;
    }
  };

  const trashBook = (id: string) => {
    const scope = currentScopeRef.current;
    const epoch = scopeEpochRef.current;
    if (page.kind === 'book' && page.id === id) backFromBook();
    setCatalog((prev) => ({
      ...prev,
      books: prev.books.map((b) => (b.id === id ? { ...b, trashedAt: new Date().toISOString() } : b)),
    }));
    void trashBookApi(id, scope)
      .then((serverBook) => {
        if (epoch !== scopeEpochRef.current) return;
        setCatalog((prev) => ({
          ...prev,
          books: prev.books.map((b) => (b.id === serverBook.id ? mergeServerBook(b, serverBook) : b)),
        }));
        showToast('已移入回收站');
      })
      .catch((err) => {
        if (epoch !== scopeEpochRef.current) return;
        showToast(err instanceof Error ? err.message : '移入回收站失败');
        void loadLibrary(scope, { silent: true });
      });
  };

  const restoreBook = (id: string) => {
    const scope = currentScopeRef.current;
    const epoch = scopeEpochRef.current;
    setCatalog((prev) => ({
      ...prev,
      books: prev.books.map((b) => (b.id === id ? { ...b, trashedAt: undefined } : b)),
    }));
    void restoreBookApi(id, scope)
      .then((serverBook) => {
        if (epoch !== scopeEpochRef.current) return;
        setCatalog((prev) => ({
          ...prev,
          books: prev.books.map((b) => (b.id === serverBook.id ? mergeServerBook(b, serverBook) : b)),
        }));
        showToast('已从回收站恢复');
      })
      .catch((err) => {
        if (epoch !== scopeEpochRef.current) return;
        showToast(err instanceof Error ? err.message : '恢复失败');
        void loadLibrary(scope, { silent: true });
      });
  };

  const purgeBook = (id: string) => {
    const scope = currentScopeRef.current;
    const epoch = scopeEpochRef.current;
    void purgeBookApi(id, scope)
      .then(() => {
        if (epoch !== scopeEpochRef.current) return;
        setCatalog((prev) => ({
          books: prev.books.filter((b) => b.id !== id),
          uploadTasks: prev.uploadTasks.filter((task) => task.bookId !== id),
        }));
        setBookmarks((prev) => prev.filter((bm) => bm.bookId !== id));
        setHighlights((prev) => prev.filter((hl) => hl.bookId !== id));
        showToast('已永久删除书籍记录');
        void loadLibrary(scope, { silent: true });
      })
      .catch((err) => {
        if (epoch !== scopeEpochRef.current) return;
        showToast(err instanceof Error ? err.message : '永久删除失败');
      });
  };

  const updateAnnualGoal = (goal: number) => {
    setAnnualGoal(goal);
    for (const sc of ['normal', 'hidden'] as VisibilityScope[]) {
      const entry = scopeCacheRef.current[sc];
      if (entry) {
        entry.annualGoal = goal;
        entry.etag = null;
      }
    }
    void saveAnnualGoalApi(goal)
      .then((saved) => {
        setAnnualGoal(saved);
        showToast(`年度阅读目标已设为 ${saved} 本`);
      })
      .catch((err) => {
        showToast(err instanceof Error ? err.message : '保存目标失败');
      });
  };

  const updateUploadTask = (id: string, patch: Partial<UploadTask>) => {
    setCatalog((prev) => ({
      ...prev,
      uploadTasks: prev.uploadTasks.map((task) => (task.id === id ? { ...task, ...patch } : task)),
    }));
  };

  const drainUploadQueue = () => {
    const MAX_CONCURRENT_UPLOADS = 2;
    while (activeUploadsRef.current < MAX_CONCURRENT_UPLOADS && pendingUploadsRef.current.length > 0) {
      const next = pendingUploadsRef.current.shift()!;
      activeUploadsRef.current += 1;
      updateUploadTask(next.taskId, { stage: 'hashing', progress: 10 });
      void (async () => {
        try {
          const { book, duplicate, existingHidden, trashed } = await uploadBookChunked(
            next.file,
            next.scope,
            (stage, progress) => {
              updateUploadTask(next.taskId, { stage, progress });
            }
          );
          const bookHidden = existingHidden ?? book.hidden;
          const bookScope: VisibilityScope = bookHidden ? 'hidden' : 'normal';
          const isTrashed = Boolean(trashed ?? book.trashedAt);
          const bookInCurrentScope = bookScope === currentScopeRef.current;
          if (!bookInCurrentScope) {
            const targetCache = scopeCacheRef.current[bookScope];
            if (targetCache) {
              targetCache.etag = null;
              targetCache.books = targetCache.books.some((b) => b.id === book.id)
                ? targetCache.books.map((b) => (b.id === book.id ? mergeServerBook(b, book) : b))
                : [book, ...targetCache.books];
            }
          }
          setCatalog((prev) => {
            const nextTasks = prev.uploadTasks.map((item) =>
              item.id === next.taskId
                ? {
                    ...item,
                    progress: 100,
                    stage: (duplicate ? 'duplicate' : 'done') as UploadTask['stage'],
                    bookId: book.id,
                    existingHidden: bookHidden,
                    trashed: isTrashed,
                  }
                : item
            );
            if (!bookInCurrentScope) {
              return { ...prev, uploadTasks: nextTasks };
            }
            const exists = prev.books.some((b) => b.id === book.id);
            return {
              books: exists
                ? prev.books.map((b) => (b.id === book.id ? mergeServerBook(b, book) : b))
                : [book, ...prev.books],
              uploadTasks: nextTasks,
            };
          });
        } catch (error) {
          updateUploadTask(next.taskId, {
            progress: 0,
            stage: 'error',
            error: error instanceof Error ? error.message : '无法导入此文件，请重试。',
          });
        } finally {
          activeUploadsRef.current = Math.max(0, activeUploadsRef.current - 1);
          drainUploadQueue();
        }
      })();
    }
  };

  const importFiles = (files: FileList) => {
    const scope = currentScopeRef.current;
    const batch = Array.from(files, (file) => ({
      file,
      task: {
        id: `up-${++nextImportId.current}`,
        filename: file.name,
        sizeBytes: file.size,
        progress: 0,
        stage: 'queued',
        scope,
      } satisfies UploadTask,
    }));
    setCatalog((prev) => ({ ...prev, uploadTasks: [...prev.uploadTasks, ...batch.map(({ task }) => task)] }));
    pendingUploadsRef.current.push(...batch.map(({ file, task }) => ({ file, taskId: task.id, scope })));
    drainUploadQueue();
  };

  const openImportedBook = (bookId: string, existingHidden?: boolean, trashed?: boolean) => {
    const targetScope: VisibilityScope =
      existingHidden === undefined
        ? currentScopeRef.current
        : existingHidden
          ? 'hidden'
          : 'normal';
    if (targetScope !== currentScopeRef.current) {
      const targetPage: Page = trashed ? { kind: 'trash' } : { kind: 'book', id: bookId };
      switchScope(targetScope, targetPage);
      return;
    }
    if (trashed) {
      openTrash();
      return;
    }
    const existing = books.find((b) => b.id === bookId);
    if (existing) {
      openBookDetail(bookId);
    } else {
      navigate({ kind: 'book', id: bookId }, page.kind === 'book');
      void loadLibrary(targetScope, { silent: true });
    }
  };

  const readerBook = reader ? books.find((b) => b.id === reader.bookId) : null;
  const detailBook = page.kind === 'book' ? activeBooks.find((b) => b.id === page.id) : null;
  const detailBackLabel = bookBack ?? '返回书库';

  // Esc Priority 25: blur/clear active topbar search box first
  useEscapeHandler(() => {
    const input = searchInputRef.current;
    if (!input || document.activeElement !== input) return false;
    if (searchQuery) updateLibraryFilters({ searchQuery: '' });
    input.blur();
    return true;
  }, !readerBook, 25);

  // Esc Priority 20: return to the page that opened this book.
  useEscapeHandler(() => {
    backFromBook();
  }, !readerBook && page.kind === 'book', 20);

  // Esc Priority 15: step back out of LibraryView search / tag / series sub-views
  useEscapeHandler(() => {
    if (searchQuery.trim()) {
      updateLibraryFilters({ searchQuery: '' });
      return true;
    }
    if (selectedTag) {
      updateLibraryFilters({ selectedTag: null });
      return true;
    }
    if (selectedSeries) {
      updateLibraryFilters({ selectedSeries: null });
      return true;
    }
    return false;
  }, !readerBook && page.kind === 'library' && Boolean(searchQuery.trim() || selectedTag || selectedSeries), 15);

  // Esc Priority 10: return from Trash sub-view to Library
  useEscapeHandler(() => {
    openLibrary();
  }, !readerBook && page.kind === 'trash', 10);

  return (
    <div
      className="app-shell"
      onDragEnter={(e) => {
        if (readerBook || !isExternalFileDrag(e.dataTransfer)) return;
        dragDepth.current += 1;
        showDropOverlay();
      }}
      onDragOver={(e) => {
        if (!isExternalFileDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = readerBook ? 'none' : 'copy';
        if (!readerBook) showDropOverlay();
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) hideDropOverlay();
      }}
      onDrop={(e) => {
        if (!isExternalFileDrag(e.dataTransfer)) {
          hideDropOverlay();
          return;
        }
        const { files } = e.dataTransfer;
        e.preventDefault();
        hideDropOverlay();
        if (!readerBook && files.length) importFiles(files);
      }}
    >
      {/* Hidden file input for upload button */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".epub,.pdf,.mobi,.azw3,.txt,.md"
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            importFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* Desktop Left Sidebar */}
      <aside className={`sidebar ${sidebarCollapsed ? 'collapsed' : ''}`}>
        <div className="brand-row">
          {!sidebarCollapsed ? (
            <button
              type="button"
              className="brand-logo"
              draggable={false}
              {...desktopBrandLongPress}
            >
              <span className="brand-mark">
                <BookOpen size={16} />
              </span>
              <span>Folio</span>
            </button>
          ) : (
            <button
              type="button"
              className="brand-logo brand-logo-compact"
              draggable={false}
              aria-label="Folio 书房"
              {...collapsedBrandLongPress}
            >
              <span className="brand-mark">
                <BookOpen size={16} />
              </span>
            </button>
          )}
          <button
            className="icon-btn"
            onClick={() => setSidebarCollapsed((c) => !c)}
            title={sidebarCollapsed ? '展开侧栏' : '收起侧栏'}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          </button>
        </div>

        <nav className="nav-section">
          <button
            className={`nav-item ${page.kind === 'home' ? 'active' : ''}`}
            onClick={() => navigate({ kind: 'home' })}
          >
            <span className="nav-item-left">
              <Home size={16} />
              {!sidebarCollapsed && <span>书房</span>}
            </span>
          </button>

          <button
            className={`nav-item ${page.kind === 'library' ? 'active' : ''}`}
            onClick={() => openLibrary()}
          >
            <span className="nav-item-left">
              <Library size={16} />
              {!sidebarCollapsed && <span>全部藏书</span>}
            </span>
            {!sidebarCollapsed && (
              <span className="nav-count">
                {libraryCounts.workCount} 部 · {libraryCounts.bookCount} 册
              </span>
            )}
          </button>

          <button
            className={`nav-item ${page.kind === 'stats' ? 'active' : ''}`}
            onClick={() => navigate({ kind: 'stats' })}
          >
            <span className="nav-item-left">
              <BarChart3 size={16} />
              {!sidebarCollapsed && <span>阅读统计</span>}
            </span>
          </button>

          <button
            className={`nav-item ${page.kind === 'trash' ? 'active' : ''}`}
            onClick={openTrash}
          >
            <span className="nav-item-left">
              <Trash2 size={16} />
              {!sidebarCollapsed && <span>回收站</span>}
            </span>
            {!sidebarCollapsed && trashedBooks.length > 0 && (
              <span className="nav-count">{trashedBooks.length}</span>
            )}
          </button>
        </nav>

        {!sidebarCollapsed && allTags.length > 0 && (
          <div className="nav-section">
            <div className="nav-label">标签</div>
            <div className="tag-cloud">
              {allTags.map((tag) => (
                <button
                  key={tag}
                  className={`tag-pill ${selectedTag === tag ? 'active' : ''}`}
                  onClick={() => navigate({
                    kind: 'library',
                    filters: { ...libraryFilters, selectedTag: selectedTag === tag ? null : tag },
                  })}
                >
                  #{tag}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="sidebar-footer">
          {!sidebarCollapsed ? (
            <span className="sidebar-footer-label">
              <span className={`mode-dot ${visibilityScope === 'hidden' ? 'hidden' : ''}`} />
              <span>界面主题</span>
            </span>
          ) : (
            <span className={`mode-dot ${visibilityScope === 'hidden' ? 'hidden' : ''}`} />
          )}
          <button
            className="icon-btn"
            onClick={() => setUiTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            title="切换书库亮/暗主题"
          >
            {uiTheme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
          </button>
        </div>
      </aside>

      {/* Main Area */}
      <div className="main-area">
        <header className="topbar">
          <div className="search-box">
            <Search size={15} color="var(--ui-text-secondary)" />
            <input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(e) => {
                const nextQuery = e.target.value;
                if (page.kind === 'library') updateLibraryFilters({ searchQuery: nextQuery });
                else if (nextQuery) openLibrary({ searchQuery: nextQuery });
              }}
              placeholder="书名（可用拼音）、作者或系列"
            />
          </div>
          <div className="topbar-actions">
            <button className="btn btn-primary" onClick={() => fileInputRef.current?.click()}>
              <FileUp size={15} /> 导入电子书
            </button>
          </div>
        </header>

        {visibilityScope === 'hidden' && (
          <div className="hidden-banner" role="status">
            <span className="hidden-banner-label">
              <EyeOff size={14} /> 隐藏模式
            </span>
            <button
              type="button"
              className="hidden-banner-exit"
              onClick={() => switchScope('normal')}
            >
              <Eye size={13} /> 返回普通模式
            </button>
          </div>
        )}

        <div key={page.kind === 'book' ? `detail-${page.id}` : page.kind} className="view-stage">
          {loading ? (
            <div className="page-container" style={{ paddingTop: 72, textAlign: 'center', color: 'var(--ui-text-secondary)' }}>
              正在加载书库...
            </div>
          ) : loadError ? (
            <div className="page-container" style={{ paddingTop: 72, textAlign: 'center' }}>
              <div style={{ color: 'var(--ui-text-secondary)', marginBottom: 14 }}>{loadError}</div>
              <button className="btn btn-secondary" onClick={() => void loadLibrary()}>
                <RefreshCw size={14} /> 重试加载
              </button>
            </div>
          ) : page.kind === 'book' ? (
            detailBook ? (
              <BookDetailView
                book={detailBook}
                scope={visibilityScope}
                allBooks={books}
                bookmarks={bookmarks.filter((bm) => bm.bookId === detailBook.id)}
                activeTab={page.tab ?? 'toc'}
                onSelectTab={(tab) => navigate({ ...page, tab }, true)}
                backLabel={detailBackLabel}
                onBack={backFromBook}
                onOpenBook={openBookDetail}
                onOpenSeries={openSeries}
                onOpenReader={(location) => openBookReader(detailBook.id, location)}
                onUpdateBook={(id, patch, toast) => updateBook(id, patch, toast ?? '已保存更新')}
                onUploadCover={uploadCover}
                onReindexToc={reindexBookToc}
                onTrashBook={trashBook}
              />
            ) : (
              <div className="page-container">
                <p>书籍不存在或已移入回收站。</p>
                <button className="btn btn-secondary" onClick={backFromBook}>{detailBackLabel}</button>
              </div>
            )
          ) : page.kind === 'home' ? (
            <HomeView
              books={books}
              stats={dailyStats}
              isHiddenMode={visibilityScope === 'hidden'}
              onOpenReader={(id) => openBookReader(id)}
              onOpenDetail={openBookDetail}
              onNavigateLibrary={() => openLibrary()}
              onNavigateStats={() => navigate({ kind: 'stats' })}
            />
          ) : page.kind === 'stats' ? (
            <StatsView
              books={books}
              stats={dailyStats}
              annualGoal={annualGoal}
              onChangeAnnualGoal={updateAnnualGoal}
              onOpenDetail={openBookDetail}
              selectedDate={page.date}
              onSelectDate={(date) => navigate({ kind: 'stats', date }, true)}
              onFilterByStatus={(statusFilter) => openLibrary({ statusFilter })}
            />
          ) : (
            <LibraryView
              books={books}
              isTrashView={page.kind === 'trash'}
              isHiddenMode={visibilityScope === 'hidden'}
              {...libraryFilters}
              onChangeViewMode={(viewMode) => updateLibraryFilters({ viewMode })}
              onChangeScope={(scope) => updateLibraryFilters({ scope })}
              onChangeStatusFilter={(statusFilter) => updateLibraryFilters({ statusFilter })}
              onChangeFormatFilter={(formatFilter) => updateLibraryFilters({ formatFilter })}
              onChangeSeriesFilter={(selectedSeries) => updateLibraryFilters({ selectedSeries })}
              onOpenSeries={openSeries}
              onClearTag={() => updateLibraryFilters({ selectedTag: null })}
              onClearSearch={() => updateLibraryFilters({ searchQuery: '' })}
              onChangeSort={(sortBy) => updateLibraryFilters({ sortBy })}
              onOpenDetail={openBookDetail}
              onOpenReader={(id) => openBookReader(id)}
              onOpenTrash={openTrash}
              onRestoreBook={restoreBook}
              onPurgeBook={purgeBook}
              onBatchUpdateBooks={batchUpdateBooks}
            />
          )}
        </div>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav className="mobile-bottom-nav">
        <button
          type="button"
          className="mobile-home-trigger"
          draggable={false}
          style={{ color: page.kind === 'home' ? 'var(--ui-accent)' : 'var(--ui-text-secondary)', fontSize: 11, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}
          {...mobileHomeLongPress}
        >
          <Home size={18} /> 书房
        </button>
        <button
          style={{ color: page.kind === 'library' ? 'var(--ui-accent)' : 'var(--ui-text-secondary)', fontSize: 11, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}
          onClick={() => openLibrary()}
        >
          <BookMarked size={18} /> 藏书
        </button>
        <button
          style={{ color: page.kind === 'stats' ? 'var(--ui-accent)' : 'var(--ui-text-secondary)', fontSize: 11, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}
          onClick={() => navigate({ kind: 'stats' })}
        >
          <BarChart3 size={18} /> 统计
        </button>
        <button
          style={{ color: 'var(--ui-text-secondary)', fontSize: 11, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}
          onClick={() => fileInputRef.current?.click()}
        >
          <FileUp size={18} /> 导入
        </button>
      </nav>

      {/* Drag & Drop Overlay */}
      {dragActive && (
        <div className="drop-overlay">
          <div style={{ textAlign: 'center' }}>
            <FileUp size={36} color="var(--ui-accent)" style={{ marginBottom: 10 }} />
            <div style={{ fontSize: 18, fontWeight: 600 }}>
              {visibilityScope === 'hidden' ? '松手导入电子书到隐藏模式' : '松手导入电子书到 Folio'}
            </div>
            <div style={{ fontSize: 13, color: 'var(--ui-text-secondary)', marginTop: 4 }}>
              支持 EPUB / PDF / MOBI / AZW3 / TXT / MD（自动 SHA-256 去重）
            </div>
          </div>
        </div>
      )}

      {/* Upload Queue Card */}
      <UploadQueue
        tasks={uploadTasks}
        scope={visibilityScope}
        onDismiss={(id) =>
          setCatalog((prev) => ({
            ...prev,
            uploadTasks: prev.uploadTasks.filter((task) => task.id !== id),
          }))
        }
        onOpenBook={openImportedBook}
      />

      {/* Fullscreen Reader Shell */}
      {readerBook && (() => {
        const seriesPeers = readerBook.series ? getSeriesPeers(books, readerBook.series) : [];
        const peerIdx = seriesPeers.findIndex((b) => b.id === readerBook.id);
        const nextSeriesBook = peerIdx >= 0 && peerIdx + 1 < seriesPeers.length ? seriesPeers[peerIdx + 1] : undefined;
        return (
        <ReaderView
          key={readerBook.id}
          book={readerBook}
          initialLocation={reader?.location}
          nextSeriesBook={nextSeriesBook}
          onOpenNextBook={(nextId) => {
            flushPendingProgress();
            flushActiveSession(true);
            openBookReader(nextId);
          }}
          bookmarks={bookmarks.filter((bm) => bm.bookId === readerBook.id)}
          highlights={highlights.filter((hl) => hl.bookId === readerBook.id)}
          settings={readerSettings}
          onIframeKeyDown={handleSecretKeyDown}
          onUpdateSettings={(patch) => setReaderSettings((s) => ({ ...s, ...patch }))}
          onUpdateProgress={(chIdx, pct, cfi, liveChapterTitle, extra) => {
            const chapterTitle =
              liveChapterTitle ||
              readerBook.chapters[chIdx]?.title ||
              readerBook.toc?.find((t) => t.index === chIdx)?.title ||
              readerBook.currentChapterTitle ||
              '';
            const nowIso = new Date().toISOString();
            const exactPct = extra?.progressExact ?? pct;
            setCatalog((prev) => ({
              ...prev,
              books: prev.books.map((b) =>
                b.id === readerBook.id
                  ? {
                      ...b,
                      currentChapterIndex: chIdx,
                      currentChapterTitle: chapterTitle || b.currentChapterTitle,
                      progressPercent: pct,
                      progressExact: exactPct,
                      ...(extra?.volumeTitle !== undefined ? { currentVolumeTitle: extra.volumeTitle } : {}),
                      ...(extra?.volumePercent !== undefined ? { currentVolumePercent: extra.volumePercent } : {}),
                      ...(cfi !== undefined ? { lastCfi: cfi } : {}),
                      shelfStatus:
                        pct >= 100
                          ? 'finished'
                          : b.shelfStatus === 'unread' || (b.shelfStatus === 'finished' && pct < 98)
                            ? 'reading'
                            : b.shelfStatus,
                      lastReadAt: nowIso,
                    }
                  : b
              ),
            }));
            pendingProgressRef.current = {
              bookId: readerBook.id,
              chapterIndex: chIdx,
              chapterTitle,
              percent: exactPct,
              cfi,
            };
            if (progressTimerRef.current) window.clearTimeout(progressTimerRef.current);
            progressTimerRef.current = window.setTimeout(flushPendingProgress, 900);
          }}
          onAddBookmark={(chIdx, excerpt, pct, pageNumber, sectionPage, chapterTitle, cfi) => {
            const epoch = scopeEpochRef.current;
            const existing = bookmarks.find(
              (b) =>
                b.bookId === readerBook.id &&
                b.chapterIndex === chIdx &&
                (b.cfi && cfi ? b.cfi === cfi : b.sectionPage == null || b.sectionPage === sectionPage)
            );
            if (existing) {
              setBookmarks((prev) => prev.filter((b) => b.id !== existing.id));
              void deleteBookmarkApi(readerBook.id, existing.id).catch(() => {
                if (epoch === scopeEpochRef.current) void loadLibrary(undefined, { silent: true });
              });
              return;
            }
            const resolvedTitle =
              chapterTitle ||
              readerBook.chapters[chIdx]?.title ||
              readerBook.toc?.find((t) => t.index === chIdx)?.title ||
              readerBook.title;
            void addBookmarkApi(readerBook.id, {
              chapterIndex: chIdx,
              chapterTitle: resolvedTitle,
              excerpt,
              percent: pct,
              pageNumber,
              sectionPage,
              cfi,
            })
              .then((saved) => {
                if (epoch !== scopeEpochRef.current) return;
                setBookmarks((prev) => [saved, ...prev.filter((b) => b.id !== saved.id)]);
              })
              .catch((err) => {
                if (epoch !== scopeEpochRef.current) return;
                showToast(err instanceof Error ? err.message : '添加书签失败');
              });
          }}
          onDeleteBookmark={(id) => {
            const epoch = scopeEpochRef.current;
            setBookmarks((prev) => prev.filter((b) => b.id !== id));
            void deleteBookmarkApi(readerBook.id, id).catch(() => {
              if (epoch === scopeEpochRef.current) void loadLibrary(undefined, { silent: true });
            });
          }}
          onAddHighlight={(chIdx, pageNumber, text, color: HighlightColor, note, chapterTitle, cfi) => {
            const epoch = scopeEpochRef.current;
            const resolvedTitle =
              chapterTitle ||
              readerBook.chapters[chIdx]?.title ||
              readerBook.toc?.find((t) => t.index === chIdx)?.title ||
              readerBook.title;
            void saveHighlightApi(readerBook.id, {
              chapterIndex: chIdx,
              pageNumber,
              text,
              color,
              note,
              chapterTitle: resolvedTitle,
              cfi,
            })
              .then((saved) => {
                if (epoch !== scopeEpochRef.current) return;
                setHighlights((prev) => [saved, ...prev.filter((h) => h.id !== saved.id)]);
              })
              .catch((err) => {
                if (epoch !== scopeEpochRef.current) return;
                showToast(err instanceof Error ? err.message : '保存划线失败');
              });
          }}
          onUpdateHighlightNote={(id, note) => {
            const epoch = scopeEpochRef.current;
            setHighlights((prev) => prev.map((h) => (h.id === id ? { ...h, note } : h)));
            void updateHighlightNoteApi(readerBook.id, id, note).catch(() => {
              if (epoch === scopeEpochRef.current) void loadLibrary(undefined, { silent: true });
            });
          }}
          onDeleteHighlight={(id) => {
            const epoch = scopeEpochRef.current;
            setHighlights((prev) => prev.filter((h) => h.id !== id));
            void deleteHighlightApi(readerBook.id, id).catch(() => {
              if (epoch === scopeEpochRef.current) void loadLibrary(undefined, { silent: true });
            });
          }}
          onExit={() => {
            flushPendingProgress();
            flushActiveSession(true);
            setReader(null);
          }}
        />
        );
      })()}

      {/* Subtle Toast Notification */}
      {toastMsg && (
        <div key={toastMsg} className="subtle-toast">
          {toastMsg}
        </div>
      )}
    </div>
  );
};
