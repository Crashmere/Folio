import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Edit3,
  FolderPlus,
  Layers,
  LayoutGrid,
  Library as LibraryIcon,
  List,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import type { Book, BookFormat, ShelfStatus } from '../types';
import type { LibraryScope, LibrarySortBy, LibraryViewMode } from '../navigation';
import { BookCover } from '../components/BookCover';
import { SeriesReadingProgress, SoloReadingProgress } from '../components/LibraryProgress';
import { LibraryShelfView } from '../components/LibraryShelfView';
import { LibraryListView } from '../components/LibraryListView';
import {
  SeriesDissolveModal,
  SeriesManagePanel,
  SeriesPickerModal,
  SeriesPickerModalState,
  SeriesSheetModal,
} from '../components/SeriesManagePanel';
import { buildLibraryViewModel, LibrarySeriesWork } from '../utils/libraryWorks';
import { formatBytes, formatWordCount, shelfStatusLabel } from '../utils/format';
import { formatSeriesBadge, formatSeriesIndex } from '../utils/series';
import { useEscapeHandler } from '../utils/useEscapeHandler';

interface LibraryViewProps {
  books: Book[];
  isTrashView: boolean;
  isHiddenMode?: boolean;
  viewMode: LibraryViewMode;
  onChangeViewMode: (mode: LibraryViewMode) => void;
  scope: LibraryScope;
  onChangeScope: (scope: LibraryScope) => void;
  statusFilter: ShelfStatus | 'all';
  onChangeStatusFilter: (s: ShelfStatus | 'all') => void;
  formatFilter: BookFormat | 'all';
  onChangeFormatFilter: (f: BookFormat | 'all') => void;
  selectedSeries: string | null;
  onChangeSeriesFilter: (series: string | null) => void;
  onOpenSeries: (seriesName: string) => void;
  selectedTag: string | null;
  onClearTag: () => void;
  searchQuery: string;
  onClearSearch: () => void;
  sortBy: LibrarySortBy;
  onChangeSort: (s: LibrarySortBy) => void;
  onOpenDetail: (bookId: string) => void;
  onOpenReader: (bookId: string) => void;
  onOpenTrash?: () => void;
  onRestoreBook: (bookId: string) => void;
  onPurgeBook: (bookId: string) => void;
  onBatchUpdateBooks: (updates: Array<{ id: string; patch: Partial<Book> }>, toast?: string) => void;
}

const SCOPE_OPTIONS: Array<{ value: LibraryScope; label: string }> = [
  { value: 'works', label: '全部作品' },
  { value: 'series', label: '仅合集' },
  { value: 'solo', label: '仅单本' },
  { value: 'flat', label: '全部单册' },
];

export const LibraryView: React.FC<LibraryViewProps> = ({
  books,
  isTrashView,
  isHiddenMode = false,
  viewMode,
  onChangeViewMode,
  scope,
  onChangeScope,
  statusFilter,
  onChangeStatusFilter,
  formatFilter,
  onChangeFormatFilter,
  selectedSeries,
  onChangeSeriesFilter,
  onOpenSeries,
  selectedTag,
  onClearTag,
  searchQuery,
  onClearSearch,
  sortBy,
  onChangeSort,
  onOpenDetail,
  onOpenReader,
  onOpenTrash,
  onRestoreBook,
  onPurgeBook,
  onBatchUpdateBooks,
}) => {
  const [pendingPurge, setPendingPurge] = useState<Book | null>(null);
  const purgeDialogRef = useRef<HTMLDialogElement>(null);

  // Grid inline drawer & management states
  const [openDrawerSeries, setOpenDrawerSeries] = useState<string | null>(selectedSeries);
  const [drawerManageMode, setDrawerManageMode] = useState(false);
  const [drawerShowAllVols, setDrawerShowAllVols] = useState(false);

  // Sheet modal (mobile Grid & desktop/mobile Shelf/List management)
  const [sheetSeries, setSheetSeries] = useState<string | null>(null);
  const [sheetManageMode, setSheetManageMode] = useState(false);

  // Create series / Add books / Dissolve modals
  const [pickerModal, setPickerModal] = useState<SeriesPickerModalState | null>(null);
  const [pendingDissolve, setPendingDissolve] = useState<string | null>(null);

  // Responsive grid columns measurement for exact inline drawer placement
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [gridCols, setGridCols] = useState(5);
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 639px)');
    const onChange = () => setIsMobileViewport(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const el = gridRef.current;
    if (!el || viewMode !== 'grid' || isTrashView) return;
    const measure = () => {
      const style = window.getComputedStyle(el);
      const cols = style.gridTemplateColumns.split(' ').filter(Boolean).length;
      if (cols >= 1) setGridCols(cols);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewMode, isTrashView, scope, books.length]);

  useEffect(() => {
    if (pendingPurge) purgeDialogRef.current?.showModal();
  }, [pendingPurge]);

  useEscapeHandler(() => {
    purgeDialogRef.current?.close();
    setPendingPurge(null);
  }, pendingPurge !== null, 60);

  useEscapeHandler(() => {
    setDrawerManageMode(false);
  }, openDrawerSeries !== null && drawerManageMode, 40);

  useEscapeHandler(() => {
    setOpenDrawerSeries(null);
    setDrawerManageMode(false);
    if (selectedSeries) onChangeSeriesFilter(null);
  }, openDrawerSeries !== null && !drawerManageMode, 30);

  // Sync incoming selectedSeries URL/navigation jump into active view
  useEffect(() => {
    if (!selectedSeries) return;
    if (viewMode === 'grid') {
      if (isMobileViewport) {
        setSheetSeries(selectedSeries);
        setSheetManageMode(false);
        setOpenDrawerSeries(null);
      } else {
        setOpenDrawerSeries(selectedSeries);
        setDrawerManageMode(false);
        setDrawerShowAllVols(false);
        const timer = window.setTimeout(() => {
          const target =
            document.getElementById('folio-inline-series-drawer') ??
            gridRef.current?.querySelector<HTMLElement>(
              `[data-series-card="${CSS.escape(selectedSeries)}"]`
            );
          target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 70);
        return () => window.clearTimeout(timer);
      }
    }
  }, [selectedSeries, viewMode, isMobileViewport]);

  const vm = useMemo(
    () =>
      buildLibraryViewModel({
        books,
        searchQuery: isTrashView ? '' : searchQuery,
        selectedTag: isTrashView ? null : selectedTag,
        statusFilter: isTrashView ? 'all' : statusFilter,
        formatFilter: isTrashView ? 'all' : formatFilter,
        scope: isTrashView ? 'flat' : scope,
        sortBy,
      }),
    [books, isTrashView, searchQuery, selectedTag, statusFilter, formatFilter, scope, sortBy]
  );

  // Clear drawer/sheet if the series was dissolved or emptied
  useEffect(() => {
    const names = new Set(vm.seriesGroups.map((g) => g.name));
    if (openDrawerSeries && !names.has(openDrawerSeries)) {
      setOpenDrawerSeries(null);
      setDrawerManageMode(false);
    }
    if (sheetSeries && !books.some((b) => !b.trashedAt && b.series === sheetSeries)) {
      setSheetSeries(null);
      setSheetManageMode(false);
    }
  }, [vm.seriesGroups, openDrawerSeries, sheetSeries, books]);

  const trashedBooks = useMemo(
    () =>
      books
        .filter((b) => Boolean(b.trashedAt))
        .sort((a, b) => (b.trashedAt ?? b.addedAt).localeCompare(a.trashedAt ?? a.addedAt)),
    [books]
  );

  const handleToggleSlipcase = (seriesName: string) => {
    if (isMobileViewport) {
      setSheetSeries(seriesName);
      setSheetManageMode(false);
      return;
    }
    if (openDrawerSeries === seriesName) {
      setOpenDrawerSeries(null);
      setDrawerManageMode(false);
      if (selectedSeries) onChangeSeriesFilter(null);
    } else {
      setOpenDrawerSeries(seriesName);
      setDrawerManageMode(false);
      setDrawerShowAllVols(false);
      if (selectedSeries && selectedSeries !== seriesName) {
        onChangeSeriesFilter(seriesName);
      }
    }
  };

  const handleCloseDrawer = () => {
    setOpenDrawerSeries(null);
    setDrawerManageMode(false);
    if (selectedSeries) onChangeSeriesFilter(null);
  };

  const handleOpenSeriesSheetManage = (seriesName: string) => {
    setSheetSeries(seriesName);
    setSheetManageMode(true);
  };

  const handleSeriesRenamed = (oldName: string, newName: string) => {
    if (openDrawerSeries === oldName) setOpenDrawerSeries(newName);
    if (sheetSeries === oldName) setSheetSeries(newName);
    if (selectedSeries === oldName) onChangeSeriesFilter(newName);
  };

  const handleSeriesDissolved = (seriesName: string) => {
    if (openDrawerSeries === seriesName) {
      setOpenDrawerSeries(null);
      setDrawerManageMode(false);
    }
    if (sheetSeries === seriesName) {
      setSheetSeries(null);
      setSheetManageMode(false);
    }
    if (selectedSeries === seriesName) onChangeSeriesFilter(null);
  };

  const renderFlatGrid = (list: Book[]) => {
    if (list.length === 0) {
      return <div className="lib-empty-box">当前筛选条件下没有匹配的书籍。</div>;
    }
    return (
      <div className="scheme-a-grid view-stage">
        {list.map((book) => (
          <div key={book.id} className="card-solo">
            <button
              type="button"
              className="solo-cover-frame"
              onClick={() => onOpenDetail(book.id)}
              title="查看详情"
            >
              <BookCover book={book} showProgress={false} />
              {book.series && book.seriesIndex != null && (
                <span className="drawer-vol-pill">#{book.seriesIndex}</span>
              )}
            </button>
            <button
              type="button"
              className="card-solo-meta-btn"
              onClick={() => onOpenReader(book.id)}
            >
              <div className="card-title">{book.title}</div>
              <div className="card-sub">{book.author}</div>
            </button>
            {book.series ? (
              <button
                type="button"
                className="series-capsule-btn"
                onClick={() => onOpenSeries(book.series!)}
                title={`定位到「${book.series}」系列合集`}
              >
                <Layers size={11} />
                <span>{formatSeriesBadge(book.series, book.seriesIndex)}</span>
              </button>
            ) : (
              <div className="card-foot-hint is-muted">
                单本{book.wordCount > 0 ? ` · ${formatWordCount(book.wordCount)}` : ''}
              </div>
            )}
            <SoloReadingProgress book={book} variant="card" />
          </div>
        ))}
      </div>
    );
  };

  const renderGridWorks = () => {
    if (vm.works.length === 0) {
      return <div className="lib-empty-box">当前筛选条件下没有匹配的作品。</div>;
    }

    let openIdx = -1;
    let openGroup: LibrarySeriesWork | null = null;
    if (!isMobileViewport && openDrawerSeries) {
      openIdx = vm.works.findIndex((w) => w.kind === 'series' && w.name === openDrawerSeries);
      if (openIdx >= 0) openGroup = vm.works[openIdx] as LibrarySeriesWork;
    }

    const cols = Math.max(1, gridCols);
    const drawerInsertAfter =
      openIdx >= 0 ? Math.min(vm.works.length - 1, Math.floor(openIdx / cols) * cols + cols - 1) : -1;
    const openCol = openIdx >= 0 ? openIdx % cols : 0;
    const caretPercent = ((openCol + 0.5) / cols) * 100;

    return (
      <div ref={gridRef} className="scheme-a-grid view-stage">
        {vm.works.map((item, idx) => {
          const cardNode =
            item.kind === 'solo' ? (
              <div key={item.id} className="card-solo">
                <button
                  type="button"
                  className="solo-cover-frame"
                  onClick={() => onOpenDetail(item.book.id)}
                  title="查看详情"
                >
                  <BookCover book={item.book} showProgress={false} />
                </button>
                <button
                  type="button"
                  className="card-solo-meta-btn"
                  onClick={() => onOpenReader(item.book.id)}
                >
                  <div className="card-title">{item.book.title}</div>
                  <div className="card-sub">{item.book.author}</div>
                </button>
                <div className="card-foot-hint is-muted">
                  单本{item.book.wordCount > 0 ? ` · ${formatWordCount(item.book.wordCount)}` : ''}
                </div>
                <SoloReadingProgress book={item.book} variant="card" />
              </div>
            ) : (
              (() => {
                const isOpen = !isMobileViewport && openDrawerSeries === item.name;
                const front = item.nextToRead;
                const pool = item.allSeriesBooks;
                const back1 = pool.find((x) => x.id !== front.id) ?? front;
                const back2 = pool.find((x) => x.id !== front.id && x.id !== back1.id) ?? back1;
                const countLabel = item.isPartialHit
                  ? `命中 ${item.totalCount}/${item.fullCount} 卷`
                  : `${item.fullCount} 卷`;
                const nextIdxLabel = formatSeriesIndex(front.seriesIndex) || '#1';

                return (
                  <button
                    key={item.id}
                    type="button"
                    data-series-card={item.name}
                    className={`card-slipcase ${isOpen ? 'is-open' : ''}`}
                    onClick={() => handleToggleSlipcase(item.name)}
                  >
                    <div className="slipcase-stage">
                      <div className="slip-layer slip-layer-2">
                        <BookCover book={back2} compact showBadge={false} showProgress={false} />
                      </div>
                      <div className="slip-layer slip-layer-1">
                        <BookCover book={back1} compact showBadge={false} showProgress={false} />
                      </div>
                      <div className="slip-layer slip-layer-0">
                        <BookCover book={front} showBadge={false} showProgress={false} />
                        <span className="slipcase-count-pill">{countLabel}</span>
                      </div>
                    </div>
                    <div className="card-title">{item.name}</div>
                    <div className="card-sub">{item.author}</div>
                    <div className="card-foot-hint">
                      {isOpen ? '▾ 已在下方展开' : `▸ 下一卷 ${nextIdxLabel} · 点此展开`}
                    </div>
                    <SeriesReadingProgress group={item} variant="card" />
                  </button>
                );
              })()
            );

          if (idx !== drawerInsertAfter || !openGroup) return cardNode;

          const next = openGroup.nextToRead;
          const nextIdxLabel = formatSeriesIndex(next.seriesIndex) || '#1';
          const ctaLabel =
            next.progressPercent > 0 && next.shelfStatus !== 'finished'
              ? `继续阅读 ${nextIdxLabel} (${Math.round(next.progressPercent)}%)`
              : `开始阅读 ${nextIdxLabel}`;
          const displayBooks =
            openGroup.isPartialHit && !drawerShowAllVols ? openGroup.books : openGroup.allSeriesBooks;

          return (
            <React.Fragment key={`${item.id}-with-drawer`}>
              {cardNode}
              <div id="folio-inline-series-drawer" className="inline-drawer-row">
                <div className="drawer-caret" style={{ left: `${caretPercent.toFixed(2)}%` }} />
                <div className="drawer-head">
                  <div className="drawer-head-info">
                    <div className="drawer-title">
                      <span>{openGroup.name}</span>
                      <span className="drawer-count-chip">
                        共 {openGroup.fullCount} 卷
                        {openGroup.totalWords > 0 ? ` · ${formatWordCount(openGroup.totalWords)}` : ''}
                      </span>
                      {openGroup.isPartialHit && (
                        <span className="ul-hit-chip">
                          命中 {openGroup.totalCount}/{openGroup.fullCount} 卷
                        </span>
                      )}
                    </div>
                    <div className="drawer-meta">
                      {openGroup.author} · 已读完 {openGroup.finishedCount}/{openGroup.fullCount} 卷 · 综合进度{' '}
                      {openGroup.avgProgress}%
                      {openGroup.isPartialHit && (
                        <>
                          {' · '}
                          <button
                            type="button"
                            className="drawer-inline-link"
                            onClick={() => setDrawerShowAllVols((v) => !v)}
                          >
                            {drawerShowAllVols
                              ? '仅看命中卷'
                              : `展开全部 ${openGroup.fullCount} 卷`}
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="drawer-actions">
                    {!drawerManageMode && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => onOpenReader(next.id)}
                      >
                        <BookOpen size={14} /> {ctaLabel}
                      </button>
                    )}
                    <button
                      type="button"
                      className={`btn btn-sm ${drawerManageMode ? 'btn-primary' : 'btn-secondary'}`}
                      onClick={() => setDrawerManageMode((m) => !m)}
                    >
                      {drawerManageMode ? (
                        <>
                          <Check size={14} /> 完成管理
                        </>
                      ) : (
                        <>
                          <Edit3 size={13} /> 管理系列
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      className="icon-btn series-close-btn"
                      onClick={handleCloseDrawer}
                      title="收起 (Esc)"
                      aria-label="收起书槽"
                    >
                      <X size={16} />
                    </button>
                  </div>
                </div>

                {drawerManageMode ? (
                  <SeriesManagePanel
                    seriesName={openGroup.name}
                    allBooks={books}
                    onOpenDetail={onOpenDetail}
                    onRequestAddBooks={(name) => setPickerModal({ mode: 'add', seriesName: name })}
                    onRequestDissolve={(name) => setPendingDissolve(name)}
                    onSeriesRenamed={handleSeriesRenamed}
                    onBatchUpdateBooks={onBatchUpdateBooks}
                  />
                ) : (
                  <div className="drawer-vols-grid">
                    {displayBooks.map((b) => {
                      const isNext = b.id === next.id;
                      const isHit = openGroup.isPartialHit && openGroup.matchedIds.has(b.id);
                      const isDim = openGroup.isPartialHit && !openGroup.matchedIds.has(b.id);
                      const pct = b.shelfStatus === 'finished' ? 100 : Math.round(b.progressPercent);
                      return (
                        <button
                          key={b.id}
                          type="button"
                          className={`drawer-vol-card ${isNext ? 'is-next' : ''} ${isHit ? 'is-hit' : ''} ${isDim ? 'is-dim' : ''}`}
                          onClick={() => onOpenDetail(b.id)}
                        >
                          <div className="drawer-vol-cover">
                            <BookCover book={b} showBadge={false} showProgress={false} />
                            {b.seriesIndex != null && (
                              <span className="drawer-vol-pill">#{b.seriesIndex}</span>
                            )}
                          </div>
                          <div className="drawer-vol-title">{b.title}</div>
                          <div className="drawer-vol-sub">
                            {pct >= 100 ? '✓ 已读完' : pct > 0 ? `在读 ${pct}%` : '未读'}
                            {b.wordCount > 0 ? ` · ${formatWordCount(b.wordCount)}` : ''}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </React.Fragment>
          );
        })}
      </div>
    );
  };

  // Trash View
  if (isTrashView) {
    return (
      <div className="page-container">
        <div className="section-header">
          <h2 className="section-title">
            回收站
            <span className="library-heading-count">({trashedBooks.length} 本)</span>
          </h2>
        </div>

        {trashedBooks.length === 0 ? (
          <div className="lib-empty-box">{isHiddenMode ? '隐藏模式回收站为空。' : '回收站为空。'}</div>
        ) : (
          <div className="book-list">
            {trashedBooks.map((b) => (
              <div key={b.id} className="trash-book-row">
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                  <div style={{ width: 32, height: 48, borderRadius: 4, overflow: 'hidden', flexShrink: 0 }}>
                    <BookCover book={b} compact />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div className="trash-book-title">{b.title}</div>
                    <div style={{ fontSize: 12, color: 'var(--ui-text-secondary)' }}>
                      {b.author} · {b.format.toUpperCase()} · {formatBytes(b.fileSizeBytes)}
                    </div>
                  </div>
                </div>
                <div className="trash-book-actions">
                  <button className="btn btn-secondary" onClick={() => onRestoreBook(b.id)}>
                    <RotateCcw size={14} /> 恢复
                  </button>
                  <button className="btn btn-danger" onClick={() => setPendingPurge(b)}>
                    <Trash2 size={14} /> 永久删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {pendingPurge && (
          <dialog
            ref={purgeDialogRef}
            className="trash-confirm"
            aria-labelledby="trash-confirm-title"
            aria-describedby="trash-confirm-description"
            onClose={() => setPendingPurge(null)}
          >
            <h3 id="trash-confirm-title" className="section-title">永久删除书籍？</h3>
            <p id="trash-confirm-description">《{pendingPurge.title}》将从书库永久删除，无法恢复。</p>
            <div className="trash-book-actions">
              <button className="btn btn-secondary" onClick={() => purgeDialogRef.current?.close()}>
                取消
              </button>
              <button
                className="btn btn-danger"
                onClick={() => {
                  purgeDialogRef.current?.close();
                  onPurgeBook(pendingPurge.id);
                }}
              >
                确认删除
              </button>
            </div>
          </dialog>
        )}
      </div>
    );
  }

  const headingTitle = selectedTag ? `标签：#${selectedTag}` : '全部藏书';
  const headingCount =
    scope === 'flat'
      ? `(${vm.flatBooks.length} 册平铺)`
      : `(${vm.works.length} 部作品 · 共 ${vm.flatBooks.length} 册)`;

  return (
    <div className="page-container">
      <div className="section-header library-unified-header">
        <div className="library-title-group">
          <h2 className="section-title">
            {headingTitle}
            <span className="library-heading-count">{headingCount}</span>
          </h2>
          {selectedTag && (
            <button type="button" className="section-link" onClick={onClearTag}>
              清除标签筛选
            </button>
          )}
        </div>

        <div className="library-header-actions">
          <div className="segmented library-scope-switch" role="tablist" aria-label="显示范围">
            {SCOPE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={scope === opt.value ? 'active' : ''}
                onClick={() => {
                  setOpenDrawerSeries(null);
                  setDrawerManageMode(false);
                  onChangeScope(opt.value);
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setPickerModal({ mode: 'create' })}
          >
            <FolderPlus size={14} /> 新建系列
          </button>

          {onOpenTrash && (
            <button type="button" className="btn btn-secondary btn-sm library-trash-link" onClick={onOpenTrash}>
              <Trash2 size={14} /> 回收站
            </button>
          )}
        </div>
      </div>

      <div className="filter-bar">
        <div className="pill-group">
          {(['all', 'reading', 'unread', 'finished', 'archived'] as const).map((s) => (
            <button
              key={s}
              type="button"
              className={`filter-pill ${statusFilter === s ? 'active' : ''}`}
              onClick={() => onChangeStatusFilter(s)}
            >
              {s === 'all' ? '全部状态' : shelfStatusLabel(s)}
            </button>
          ))}
        </div>

        <div className="library-filter-right">
          <select
            className="library-select"
            value={formatFilter}
            onChange={(e) => onChangeFormatFilter(e.target.value as BookFormat | 'all')}
            aria-label="按格式筛选"
          >
            <option value="all">全部格式</option>
            <option value="epub">EPUB</option>
            <option value="pdf">PDF</option>
            <option value="mobi">MOBI</option>
            <option value="azw3">AZW3</option>
            <option value="txt">TXT</option>
            <option value="md">Markdown</option>
          </select>

          <select
            className="library-select"
            value={sortBy}
            onChange={(e) => onChangeSort(e.target.value as LibrarySortBy)}
            aria-label="排序方式"
          >
            <option value="recent">最近活跃</option>
            <option value="added">最近入库</option>
            <option value="volume">体量 / 卷数</option>
            <option value="title">书名排序</option>
          </select>

          <div className="segmented" role="tablist" aria-label="视图切换">
            <button
              type="button"
              className={viewMode === 'grid' ? 'active' : ''}
              onClick={() => onChangeViewMode('grid')}
              title="网格视图（函套叠册 × 行间书槽）"
            >
              <LayoutGrid size={14} /> 网格
            </button>
            <button
              type="button"
              className={viewMode === 'shelf' ? 'active' : ''}
              onClick={() => {
                setOpenDrawerSeries(null);
                setDrawerManageMode(false);
                onChangeViewMode('shelf');
              }}
              title="书架视图（实体书脊 × 封面展台）"
            >
              <LibraryIcon size={14} /> 书架
            </button>
            <button
              type="button"
              className={viewMode === 'list' ? 'active' : ''}
              onClick={() => {
                setOpenDrawerSeries(null);
                setDrawerManageMode(false);
                onChangeViewMode('list');
              }}
              title="列表视图（合集折叠分组 / 单册平铺）"
            >
              <List size={14} /> 列表
            </button>
          </div>
        </div>
      </div>

      {vm.penetratedBooks && scope !== 'flat' && (
        <div className="search-penetrate-note">
          <span>
            已自动穿透合集，直出匹配的 {vm.penetratedBooks.length} 册单卷（点击所属系列胶囊可定位到整套合集）
          </span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClearSearch}>
            退出搜索
          </button>
        </div>
      )}

      {books.filter((b) => !b.trashedAt).length === 0 ? (
        <div className="lib-empty-box">
          {isHiddenMode
            ? '隐藏模式暂无藏书，可拖拽或点击右上角导入，或在普通模式的书籍详情页将书籍设为隐藏。'
            : '书库暂无藏书，拖拽电子书到窗口或点击右上角导入。'}
        </div>
      ) : vm.penetratedBooks && scope !== 'flat' ? (
        viewMode === 'list' ? (
          <LibraryListView
            vm={vm}
            scope={scope}
            focusedSeries={selectedSeries}
            onOpenDetail={onOpenDetail}
            onOpenReader={onOpenReader}
            onJumpToSeries={onOpenSeries}
            onManageSeries={handleOpenSeriesSheetManage}
          />
        ) : (
          renderFlatGrid(vm.penetratedBooks)
        )
      ) : viewMode === 'grid' ? (
        scope === 'flat' ? (
          renderFlatGrid(vm.flatBooks)
        ) : (
          renderGridWorks()
        )
      ) : viewMode === 'shelf' ? (
        <LibraryShelfView
          vm={vm}
          scope={scope}
          focusedSeries={selectedSeries}
          onOpenDetail={onOpenDetail}
          onOpenReader={onOpenReader}
          onManageSeries={handleOpenSeriesSheetManage}
        />
      ) : (
        <LibraryListView
          vm={vm}
          scope={scope}
          focusedSeries={selectedSeries}
          onOpenDetail={onOpenDetail}
          onOpenReader={onOpenReader}
          onJumpToSeries={onOpenSeries}
          onManageSeries={handleOpenSeriesSheetManage}
        />
      )}

      <SeriesSheetModal
        seriesName={sheetSeries}
        manageMode={sheetManageMode}
        allBooks={books}
        onClose={() => {
          setSheetSeries(null);
          setSheetManageMode(false);
          if (isMobileViewport && selectedSeries) onChangeSeriesFilter(null);
        }}
        onToggleManage={() => setSheetManageMode((m) => !m)}
        onOpenDetail={onOpenDetail}
        onOpenReader={onOpenReader}
        onRequestAddBooks={(name) => setPickerModal({ mode: 'add', seriesName: name })}
        onRequestDissolve={(name) => setPendingDissolve(name)}
        onSeriesRenamed={handleSeriesRenamed}
        onBatchUpdateBooks={onBatchUpdateBooks}
      />

      <SeriesPickerModal
        modal={pickerModal}
        allBooks={books}
        onClose={() => setPickerModal(null)}
        onSubmitted={(seriesName) => {
          if (pickerModal?.mode === 'create') {
            onOpenSeries(seriesName);
          }
        }}
        onBatchUpdateBooks={onBatchUpdateBooks}
      />

      <SeriesDissolveModal
        seriesName={pendingDissolve}
        allBooks={books}
        onClose={() => setPendingDissolve(null)}
        onDissolved={handleSeriesDissolved}
        onBatchUpdateBooks={onBatchUpdateBooks}
      />
    </div>
  );
};
