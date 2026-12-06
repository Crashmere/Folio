import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  BookMarked,
  BookOpen,
  FileUp,
  Home,
  Layers,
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
  BookFormat,
  Bookmark,
  DailyStat,
  Highlight,
  HighlightColor,
  ReadingLocation,
  ReaderSettings,
  ShelfStatus,
  UploadTask,
} from './types';
import { DEFAULT_READER_SETTINGS } from './themePresets';
import {
  addBookmarkApi,
  BookUpdatePayload,
  deleteBookmarkApi,
  deleteHighlightApi,
  fetchBookChapters,
  fetchLibrary,
  patchBookApi,
  purgeBookApi,
  recordReadingSessionApi,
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
import { SeriesView } from './views/SeriesView';
import { StatsView } from './views/StatsView';
import { BookDetailView } from './views/BookDetailView';
import { ReaderView } from './views/ReaderView';
import { UploadQueue } from './components/UploadQueue';
import { getAllSeriesNames, normalizeSeriesName } from './utils/series';
import { useEscapeHandler } from './utils/useEscapeHandler';

type NavTab = 'home' | 'library' | 'series' | 'stats' | 'trash';

interface CatalogState {
  books: Book[];
  uploadTasks: UploadTask[];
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
  return payload;
}

function mergeServerBook(existing: Book | undefined, serverBook: Book): Book {
  return {
    ...serverBook,
    chapters: serverBook.chapters?.length ? serverBook.chapters : existing?.chapters ?? [],
  };
}

export const App: React.FC = () => {
  const [uiTheme, setUiTheme] = useState<'light' | 'dark'>(loadStoredUiTheme);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [navTab, setNavTab] = useState<NavTab>('home');
  const [detailBookStack, setDetailBookStack] = useState<string[]>([]);
  const detailBookId = detailBookStack[detailBookStack.length - 1] ?? null;
  const setDetailBookId = (id: string | null) => setDetailBookStack(id ? [id] : []);
  const [reader, setReader] = useState<{ bookId: string; location?: ReadingLocation } | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [{ books, uploadTasks }, setCatalog] = useState<CatalogState>({ books: [], uploadTasks: [] });
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [dailyStats, setDailyStats] = useState<DailyStat[]>([]);
  const [readerSettings, setReaderSettings] = useState<ReaderSettings>(loadStoredReaderSettings);
  const [annualGoal, setAnnualGoal] = useState(24);

  // Library filters
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [statusFilter, setStatusFilter] = useState<ShelfStatus | 'all'>('all');
  const [formatFilter, setFormatFilter] = useState<BookFormat | 'all'>('all');
  const [selectedSeries, setSelectedSeries] = useState<string | null>(null);
  const [focusedSeries, setFocusedSeries] = useState<string | null>(null);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'recent' | 'added' | 'title' | 'progress'>('recent');

  const [dragActive, setDragActive] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const nextImportId = useRef(0);
  const dragDepth = useRef(0);
  const dragIdleTimer = useRef<number | undefined>(undefined);

  // Debounced progress persistence
  const progressTimerRef = useRef<number | null>(null);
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

  const loadLibrary = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const payload = await fetchLibrary();
      setCatalog((prev) => ({
        ...prev,
        books: payload.books.map((serverBook) => {
          const existing = prev.books.find((b) => b.id === serverBook.id);
          return mergeServerBook(existing, serverBook);
        }),
      }));
      setBookmarks(payload.bookmarks ?? []);
      setHighlights(payload.highlights ?? []);
      setDailyStats(payload.dailyStats ?? []);
      if (payload.annualGoal > 0) setAnnualGoal(payload.annualGoal);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载书库失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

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

  // Global keyboard policy: block ordinary Tab / Shift+Tab focus traversal
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing) {
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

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
    void saveProgressApi(pending.bookId, {
      chapterIndex: pending.chapterIndex,
      chapterTitle: pending.chapterTitle,
      percent: pending.percent,
      cfi: pending.cfi,
    })
      .then((serverBook) => {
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

    void recordReadingSessionApi(payload)
      .then((stats) => {
        if (stats.length > 0) setDailyStats(stats);
      })
      .catch(() => {
        // Ignore transient failure
      });
  }, []);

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
  const allSeriesNames = getAllSeriesNames(books);

  useEffect(() => {
    if (selectedSeries && !allSeriesNames.includes(selectedSeries)) {
      setSelectedSeries(null);
    }
  }, [selectedSeries, allSeriesNames]);

  const openTrash = () => {
    setDetailBookId(null);
    setNavTab('trash');
  };

  const openSeries = (seriesName: string) => {
    setDetailBookId(null);
    setFocusedSeries(normalizeSeriesName(seriesName) ?? null);
    setNavTab('series');
  };

  const filterLibraryBySeries = (seriesName: string) => {
    setDetailBookId(null);
    setSelectedTag(null);
    setStatusFilter('all');
    setFormatFilter('all');
    setSelectedSeries(normalizeSeriesName(seriesName) ?? null);
    setNavTab('library');
  };

  const openBookDetail = (id: string) => {
    const book = books.find((b) => b.id === id);
    if (!book) return;
    setReader(null);
    if (book.trashedAt) {
      openTrash();
      return;
    }
    setDetailBookStack([id]);
  };

  const pushBookDetail = (id: string) => {
    const book = books.find((b) => b.id === id);
    if (!book) return;
    setReader(null);
    if (book.trashedAt) {
      openTrash();
      return;
    }
    setDetailBookStack((prev) => (prev[prev.length - 1] === id ? prev : [...prev, id]));
  };

  const popBookDetail = () => {
    setDetailBookStack((prev) => prev.slice(0, -1));
  };

  const openBookReader = (id: string, location?: ReadingLocation) => {
    const book = books.find((b) => b.id === id);
    if (!book) return;
    if ((book.format === 'txt' || book.format === 'md') && book.chapters.length === 0) {
      void fetchBookChapters(id)
        .then((chapters) => {
          setCatalog((prev) => ({
            ...prev,
            books: prev.books.map((b) => (b.id === id ? { ...b, chapters } : b)),
          }));
          setReader({ bookId: id, location });
        })
        .catch((err) => {
          showToast(err instanceof Error ? err.message : '加载正文失败');
        });
      return;
    }
    setReader({ bookId: id, location });
  };

  const updateBook = (id: string, patch: Partial<Book>, toast?: string) => {
    const payload = toBookUpdatePayload(patch);
    setCatalog((prev) => ({
      ...prev,
      books: prev.books.map((b) => (b.id === id ? { ...b, ...patch } : b)),
    }));
    if (Object.keys(payload).length === 0) {
      if (toast) showToast(toast);
      return;
    }
    void patchBookApi(id, payload)
      .then((serverBook) => {
        setCatalog((prev) => ({
          ...prev,
          books: prev.books.map((b) => (b.id === serverBook.id ? mergeServerBook(b, serverBook) : b)),
        }));
        if (toast) showToast(toast);
      })
      .catch((err) => {
        showToast(err instanceof Error ? err.message : '保存失败');
        void loadLibrary();
      });
  };

  const batchUpdateBooks = (updates: Array<{ id: string; patch: Partial<Book> }>, toast?: string) => {
    if (updates.length === 0) return;
    const patchMap = new Map(updates.map((u) => [u.id, u.patch]));
    setCatalog((prev) => ({
      ...prev,
      books: prev.books.map((b) => {
        const patch = patchMap.get(b.id);
        return patch ? { ...b, ...patch } : b;
      }),
    }));
    void Promise.all(updates.map(({ id, patch }) => patchBookApi(id, toBookUpdatePayload(patch))))
      .then((updatedBooks) => {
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
        showToast(err instanceof Error ? err.message : '批量更新失败');
        void loadLibrary();
      });
  };

  const uploadCover = (bookId: string, file: File) => {
    void uploadBookCoverApi(bookId, file)
      .then((serverBook) => {
        setCatalog((prev) => ({
          ...prev,
          books: prev.books.map((b) => (b.id === serverBook.id ? mergeServerBook(b, serverBook) : b)),
        }));
        showToast('封面已更新');
      })
      .catch((err) => {
        showToast(err instanceof Error ? err.message : '封面上传失败');
      });
  };

  const trashBook = (id: string) => {
    setDetailBookStack((prev) => prev.filter((item) => item !== id));
    setCatalog((prev) => ({
      ...prev,
      books: prev.books.map((b) => (b.id === id ? { ...b, trashedAt: new Date().toISOString() } : b)),
    }));
    void trashBookApi(id)
      .then((serverBook) => {
        setCatalog((prev) => ({
          ...prev,
          books: prev.books.map((b) => (b.id === serverBook.id ? mergeServerBook(b, serverBook) : b)),
        }));
        showToast('已移入回收站');
      })
      .catch((err) => {
        showToast(err instanceof Error ? err.message : '移入回收站失败');
        void loadLibrary();
      });
  };

  const restoreBook = (id: string) => {
    setCatalog((prev) => ({
      ...prev,
      books: prev.books.map((b) => (b.id === id ? { ...b, trashedAt: undefined } : b)),
    }));
    void restoreBookApi(id)
      .then((serverBook) => {
        setCatalog((prev) => ({
          ...prev,
          books: prev.books.map((b) => (b.id === serverBook.id ? mergeServerBook(b, serverBook) : b)),
        }));
        showToast('已从回收站恢复');
      })
      .catch((err) => {
        showToast(err instanceof Error ? err.message : '恢复失败');
        void loadLibrary();
      });
  };

  const purgeBook = (id: string) => {
    setDetailBookStack((prev) => prev.filter((item) => item !== id));
    void purgeBookApi(id)
      .then(() => {
        setCatalog((prev) => ({
          books: prev.books.filter((b) => b.id !== id),
          uploadTasks: prev.uploadTasks.filter((task) => task.bookId !== id),
        }));
        setBookmarks((prev) => prev.filter((bm) => bm.bookId !== id));
        setHighlights((prev) => prev.filter((hl) => hl.bookId !== id));
        showToast('已永久删除书籍记录');
      })
      .catch((err) => {
        showToast(err instanceof Error ? err.message : '永久删除失败');
      });
  };

  const updateAnnualGoal = (goal: number) => {
    setAnnualGoal(goal);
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

  const importFiles = (files: FileList) => {
    const batch = Array.from(files, (file) => ({
      file,
      task: {
        id: `up-${++nextImportId.current}`,
        filename: file.name,
        sizeBytes: file.size,
        progress: 10,
        stage: 'hashing',
      } satisfies UploadTask,
    }));
    setCatalog((prev) => ({ ...prev, uploadTasks: [...prev.uploadTasks, ...batch.map(({ task }) => task)] }));

    for (const { file, task } of batch) {
      void (async () => {
        try {
          const { book, duplicate } = await uploadBookChunked(file, (stage, progress) => {
            updateUploadTask(task.id, { stage, progress });
          });
          setCatalog((prev) => {
            const exists = prev.books.some((b) => b.id === book.id);
            return {
              books: exists
                ? prev.books.map((b) => (b.id === book.id ? mergeServerBook(b, book) : b))
                : [book, ...prev.books],
              uploadTasks: prev.uploadTasks.map((item) =>
                item.id === task.id
                  ? { ...item, progress: 100, stage: duplicate ? 'duplicate' : 'done', bookId: book.id }
                  : item
              ),
            };
          });
        } catch (error) {
          updateUploadTask(task.id, {
            progress: 0,
            stage: 'error',
            error: error instanceof Error ? error.message : '无法导入此文件，请重试。',
          });
        }
      })();
    }
  };

  const readerBook = reader ? books.find((b) => b.id === reader.bookId) : null;
  const detailBook = detailBookId ? books.find((b) => b.id === detailBookId) : null;

  const detailBackLabel =
    detailBookStack.length > 1
      ? '返回上一本'
      : navTab === 'home'
        ? '返回书房'
        : navTab === 'series'
          ? focusedSeries
            ? `返回「${focusedSeries}」`
            : '返回系列合集'
          : navTab === 'stats'
            ? '返回阅读统计'
            : '返回书库';

  // Esc Priority 25: blur/clear active topbar search box first
  useEscapeHandler(() => {
    const input = searchInputRef.current;
    if (!input || document.activeElement !== input) return false;
    if (searchQuery) setSearchQuery('');
    input.blur();
    return true;
  }, !readerBook, 25);

  // Esc Priority 20: step back out of BookDetailView (supports multi-level sibling stack)
  useEscapeHandler(() => {
    popBookDetail();
  }, !readerBook && Boolean(detailBook), 20);

  // Esc Priority 15: step back out of LibraryView search / tag / series sub-views
  useEscapeHandler(() => {
    if (searchQuery.trim()) {
      setSearchQuery('');
      return true;
    }
    if (selectedTag) {
      setSelectedTag(null);
      return true;
    }
    if (selectedSeries) {
      setSelectedSeries(null);
      return true;
    }
    return false;
  }, !readerBook && !detailBook && navTab === 'library' && Boolean(searchQuery.trim() || selectedTag || selectedSeries), 15);

  // Esc Priority 10: return from Trash sub-view to Library
  useEscapeHandler(() => {
    setNavTab('library');
  }, !readerBook && !detailBook && navTab === 'trash', 10);

  return (
    <div
      className="app-shell"
      onDragEnter={(e) => {
        if (readerBook || !e.dataTransfer.types.includes('Files')) return;
        dragDepth.current += 1;
        showDropOverlay();
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = readerBook ? 'none' : 'copy';
        if (!readerBook) showDropOverlay();
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) hideDropOverlay();
      }}
      onDrop={(e) => {
        const { files, types } = e.dataTransfer;
        if (!files.length && !types.includes('Files')) return;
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
          {!sidebarCollapsed && (
            <button
              className="brand-logo"
              onClick={() => {
                setDetailBookId(null);
                setNavTab('home');
              }}
            >
              <span className="brand-mark">
                <BookOpen size={16} />
              </span>
              <span>Folio</span>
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
            className={`nav-item ${navTab === 'home' && !detailBookId ? 'active' : ''}`}
            onClick={() => {
              setDetailBookId(null);
              setNavTab('home');
            }}
          >
            <span className="nav-item-left">
              <Home size={16} />
              {!sidebarCollapsed && <span>书房</span>}
            </span>
          </button>

          <button
            className={`nav-item ${navTab === 'library' && !detailBookId ? 'active' : ''}`}
            onClick={() => {
              setDetailBookId(null);
              setSelectedTag(null);
              setSelectedSeries(null);
              setStatusFilter('all');
              setNavTab('library');
            }}
          >
            <span className="nav-item-left">
              <Library size={16} />
              {!sidebarCollapsed && <span>全部藏书</span>}
            </span>
            {!sidebarCollapsed && <span className="nav-count">{activeBooks.length}</span>}
          </button>

          <button
            className={`nav-item ${navTab === 'series' && !detailBookId ? 'active' : ''}`}
            onClick={() => {
              setDetailBookId(null);
              setFocusedSeries(null);
              setNavTab('series');
            }}
          >
            <span className="nav-item-left">
              <Layers size={16} />
              {!sidebarCollapsed && <span>系列合集</span>}
            </span>
            {!sidebarCollapsed && allSeriesNames.length > 0 && (
              <span className="nav-count">{allSeriesNames.length}</span>
            )}
          </button>

          <button
            className={`nav-item ${navTab === 'stats' && !detailBookId ? 'active' : ''}`}
            onClick={() => {
              setDetailBookId(null);
              setNavTab('stats');
            }}
          >
            <span className="nav-item-left">
              <BarChart3 size={16} />
              {!sidebarCollapsed && <span>阅读统计</span>}
            </span>
          </button>

          <button
            className={`nav-item ${navTab === 'trash' && !detailBookId ? 'active' : ''}`}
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
                  className={`tag-pill ${selectedTag === tag && navTab === 'library' ? 'active' : ''}`}
                  onClick={() => {
                    setDetailBookId(null);
                    setSelectedTag(selectedTag === tag ? null : tag);
                    setNavTab('library');
                  }}
                >
                  #{tag}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="sidebar-footer">
          {!sidebarCollapsed && (
            <span style={{ fontSize: 12, color: 'var(--ui-text-secondary)' }}>界面主题</span>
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
                setSearchQuery(nextQuery);
                if (nextQuery.trim() && (navTab !== 'library' || detailBookId)) {
                  setDetailBookId(null);
                  setSelectedTag(null);
                  setSelectedSeries(null);
                  setStatusFilter('all');
                  setFormatFilter('all');
                  setNavTab('library');
                }
              }}
              placeholder="搜索书名、作者或系列..."
            />
          </div>
          <div className="topbar-actions">
            <button className="btn btn-primary" onClick={() => fileInputRef.current?.click()}>
              <FileUp size={15} /> 导入电子书
            </button>
          </div>
        </header>

        <div key={detailBook ? `detail-${detailBook.id}` : `tab-${navTab}`} className="view-stage">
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
          ) : detailBook ? (
            <BookDetailView
              book={detailBook}
              allBooks={books}
              bookmarks={bookmarks.filter((bm) => bm.bookId === detailBook.id)}
              backLabel={detailBackLabel}
              onBack={popBookDetail}
              onOpenBook={pushBookDetail}
              onOpenSeries={openSeries}
              onOpenReader={(location) => openBookReader(detailBook.id, location)}
              onUpdateBook={(id, patch) => updateBook(id, patch, '已保存更新')}
              onUploadCover={uploadCover}
              onTrashBook={trashBook}
            />
          ) : navTab === 'home' ? (
            <HomeView
              books={books}
              stats={dailyStats}
              onOpenReader={(id) => openBookReader(id)}
              onOpenDetail={openBookDetail}
              onNavigateLibrary={() => setNavTab('library')}
              onNavigateStats={() => setNavTab('stats')}
            />
          ) : navTab === 'series' ? (
            <SeriesView
              books={books}
              focusedSeries={focusedSeries}
              onSelectFocusedSeries={setFocusedSeries}
              onOpenDetail={openBookDetail}
              onOpenReader={(id) => openBookReader(id)}
              onFilterInLibrary={filterLibraryBySeries}
              onBatchUpdateBooks={batchUpdateBooks}
            />
          ) : navTab === 'stats' ? (
            <StatsView
              books={books}
              stats={dailyStats}
              annualGoal={annualGoal}
              onChangeAnnualGoal={updateAnnualGoal}
              onOpenDetail={openBookDetail}
              onFilterByStatus={(s) => {
                setStatusFilter(s);
                setNavTab('library');
              }}
            />
          ) : (
            <LibraryView
              books={books}
              isTrashView={navTab === 'trash'}
              viewMode={viewMode}
              onChangeViewMode={setViewMode}
              statusFilter={statusFilter}
              onChangeStatusFilter={setStatusFilter}
              formatFilter={formatFilter}
              onChangeFormatFilter={setFormatFilter}
              selectedSeries={selectedSeries}
              seriesNames={allSeriesNames}
              onChangeSeriesFilter={setSelectedSeries}
              onOpenSeries={openSeries}
              selectedTag={selectedTag}
              onClearTag={() => setSelectedTag(null)}
              searchQuery={searchQuery}
              sortBy={sortBy}
              onChangeSort={setSortBy}
              onOpenDetail={openBookDetail}
              onOpenReader={(id) => openBookReader(id)}
              onOpenTrash={openTrash}
              onRestoreBook={restoreBook}
              onPurgeBook={purgeBook}
            />
          )}
        </div>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav className="mobile-bottom-nav">
        <button
          style={{ color: navTab === 'home' && !detailBookId ? 'var(--ui-accent)' : 'var(--ui-text-secondary)', fontSize: 11, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}
          onClick={() => {
            setDetailBookId(null);
            setNavTab('home');
          }}
        >
          <Home size={18} /> 书房
        </button>
        <button
          style={{ color: navTab === 'library' && !detailBookId ? 'var(--ui-accent)' : 'var(--ui-text-secondary)', fontSize: 11, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}
          onClick={() => {
            setDetailBookId(null);
            setNavTab('library');
          }}
        >
          <BookMarked size={18} /> 藏书
        </button>
        <button
          style={{ color: navTab === 'series' && !detailBookId ? 'var(--ui-accent)' : 'var(--ui-text-secondary)', fontSize: 11, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}
          onClick={() => {
            setDetailBookId(null);
            setFocusedSeries(null);
            setNavTab('series');
          }}
        >
          <Layers size={18} /> 系列
        </button>
        <button
          style={{ color: navTab === 'stats' && !detailBookId ? 'var(--ui-accent)' : 'var(--ui-text-secondary)', fontSize: 11, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}
          onClick={() => {
            setDetailBookId(null);
            setNavTab('stats');
          }}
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
            <div style={{ fontSize: 18, fontWeight: 600 }}>松手导入电子书到 Folio</div>
            <div style={{ fontSize: 13, color: 'var(--ui-text-secondary)', marginTop: 4 }}>
              支持 EPUB / PDF / MOBI / AZW3 / TXT / MD（自动 SHA-256 去重）
            </div>
          </div>
        </div>
      )}

      {/* Upload Queue Card */}
      <UploadQueue
        tasks={uploadTasks}
        onDismiss={(id) =>
          setCatalog((prev) => ({
            ...prev,
            uploadTasks: prev.uploadTasks.filter((task) => task.id !== id),
          }))
        }
        onOpenBook={(bookId) => openBookDetail(bookId)}
      />

      {/* Fullscreen Reader Shell */}
      {readerBook && (
        <ReaderView
          key={readerBook.id}
          book={readerBook}
          initialLocation={reader?.location}
          bookmarks={bookmarks.filter((bm) => bm.bookId === readerBook.id)}
          highlights={highlights.filter((hl) => hl.bookId === readerBook.id)}
          settings={readerSettings}
          onUpdateSettings={(patch) => setReaderSettings((s) => ({ ...s, ...patch }))}
          onUpdateProgress={(chIdx, pct, cfi) => {
            const chapterTitle =
              readerBook.chapters[chIdx]?.title ||
              readerBook.toc?.find((t) => t.index === chIdx)?.title ||
              readerBook.currentChapterTitle ||
              '';
            const nowIso = new Date().toISOString();
            setCatalog((prev) => ({
              ...prev,
              books: prev.books.map((b) =>
                b.id === readerBook.id
                  ? {
                      ...b,
                      currentChapterIndex: chIdx,
                      currentChapterTitle: chapterTitle || b.currentChapterTitle,
                      progressPercent: pct,
                      ...(cfi !== undefined ? { lastCfi: cfi } : {}),
                      shelfStatus: pct >= 100 ? 'finished' : 'reading',
                      lastReadAt: nowIso,
                    }
                  : b
              ),
            }));
            pendingProgressRef.current = {
              bookId: readerBook.id,
              chapterIndex: chIdx,
              chapterTitle,
              percent: pct,
              cfi,
            };
            if (progressTimerRef.current) window.clearTimeout(progressTimerRef.current);
            progressTimerRef.current = window.setTimeout(flushPendingProgress, 900);
          }}
          onAddBookmark={(chIdx, excerpt, pct, pageNumber, sectionPage, chapterTitle, cfi) => {
            const existing = bookmarks.find(
              (b) =>
                b.bookId === readerBook.id &&
                b.chapterIndex === chIdx &&
                (b.cfi && cfi ? b.cfi === cfi : b.sectionPage == null || b.sectionPage === sectionPage)
            );
            if (existing) {
              setBookmarks((prev) => prev.filter((b) => b.id !== existing.id));
              void deleteBookmarkApi(readerBook.id, existing.id).catch(() => void loadLibrary());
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
                setBookmarks((prev) => [saved, ...prev.filter((b) => b.id !== saved.id)]);
              })
              .catch((err) => {
                showToast(err instanceof Error ? err.message : '添加书签失败');
              });
          }}
          onDeleteBookmark={(id) => {
            setBookmarks((prev) => prev.filter((b) => b.id !== id));
            void deleteBookmarkApi(readerBook.id, id).catch(() => void loadLibrary());
          }}
          onAddHighlight={(chIdx, pageNumber, text, color: HighlightColor, note, chapterTitle, cfi) => {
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
                setHighlights((prev) => [saved, ...prev.filter((h) => h.id !== saved.id)]);
              })
              .catch((err) => {
                showToast(err instanceof Error ? err.message : '保存划线失败');
              });
          }}
          onUpdateHighlightNote={(id, note) => {
            setHighlights((prev) => prev.map((h) => (h.id === id ? { ...h, note } : h)));
            void updateHighlightNoteApi(readerBook.id, id, note).catch(() => void loadLibrary());
          }}
          onDeleteHighlight={(id) => {
            setHighlights((prev) => prev.filter((h) => h.id !== id));
            void deleteHighlightApi(readerBook.id, id).catch(() => void loadLibrary());
          }}
          onExit={() => {
            flushPendingProgress();
            flushActiveSession(true);
            setReader(null);
          }}
        />
      )}

      {/* Subtle Toast Notification */}
      {toastMsg && (
        <div key={toastMsg} className="subtle-toast">
          {toastMsg}
        </div>
      )}
    </div>
  );
};
