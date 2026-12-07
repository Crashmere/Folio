import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUp,
  BookOpen,
  Bookmark as BookmarkIcon,
  Check,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Download,
  Edit3,
  Eye,
  EyeOff,
  ImagePlus,
  Layers,
  Trash2,
} from 'lucide-react';
import { Book, Bookmark, ReadingLocation, ShelfStatus, TocItem, VisibilityScope } from '../types';
import { BookCover } from '../components/BookCover';
import { getBookDownloadUrl } from '../api';
import { formatBytes, formatDuration, formatWordCount, shelfStatusLabel } from '../utils/format';
import { getCachedBookToc, loadBookToc, prefetchEpubInit } from '../utils/foliateAdapter';
import {
  formatSeriesBadge,
  formatSeriesIndex,
  getAllSeriesNames,
  getNextSeriesIndex,
  getSeriesPeers,
  normalizeSeriesName,
  parseSeriesIndexInput,
} from '../utils/series';
import { useEscapeHandler } from '../utils/useEscapeHandler';
import type { BookDetailTab } from '../navigation';

interface BookDetailViewProps {
  book: Book;
  scope: VisibilityScope;
  allBooks: Book[];
  bookmarks: Bookmark[];
  activeTab: BookDetailTab;
  onSelectTab: (tab: BookDetailTab) => void;
  backLabel?: string;
  onBack: () => void;
  onOpenBook: (bookId: string) => void;
  onOpenSeries: (seriesName: string) => void;
  onOpenReader: (location?: ReadingLocation) => void;
  onUpdateBook: (bookId: string, patch: Partial<Book>) => void;
  onUploadCover: (bookId: string, file: File) => void;
  onTrashBook: (bookId: string) => void;
}

interface MetadataDraft {
  title: string;
  author: string;
  series: string;
  seriesIndex: string;
  description: string;
  tags: string;
  hidden: boolean;
}

const TOC_BUCKET_SIZE = 100;

export const BookDetailView: React.FC<BookDetailViewProps> = ({
  book,
  scope,
  allBooks,
  bookmarks,
  activeTab,
  onSelectTab,
  backLabel = '返回书库',
  onBack,
  onOpenBook,
  onOpenSeries,
  onOpenReader,
  onUpdateBook,
  onUploadCover,
  onTrashBook,
}) => {
  const [draft, setDraft] = useState<MetadataDraft | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);
  const seriesListRef = useRef<HTMLDivElement | null>(null);
  const activeSeriesItemRef = useRef<HTMLButtonElement | null>(null);
  const detailSectionRef = useRef<HTMLElement | null>(null);
  const activeTocItemRef = useRef<HTMLButtonElement | null>(null);
  const locateTimerRef = useRef<number | null>(null);
  useEscapeHandler(() => {
    setDraft(null);
  }, draft !== null, 40);
  const existingSeriesNames = useMemo(() => getAllSeriesNames(allBooks), [allBooks]);
  const seriesPeers = useMemo(() => getSeriesPeers(allBooks, book.series), [allBooks, book.series]);
  const suggestedSeriesIndex = useMemo(() => {
    const name = normalizeSeriesName(draft?.series);
    if (!name) return undefined;
    return getNextSeriesIndex(allBooks, name, book.id);
  }, [allBooks, book.id, draft?.series]);
  const [tocItems, setTocItems] = useState<TocItem[]>(() => getCachedBookToc(book) ?? []);
  const [tocLoading, setTocLoading] = useState(
    () => getCachedBookToc(book) === null && book.format !== 'pdf' && Boolean(book.localFile ?? book.epubUrl)
  );
  const [tocError, setTocError] = useState(false);

  const activeTocPos = useMemo(() => {
    if (tocItems.length === 0) return -1;
    let best = -1;
    for (let i = 0; i < tocItems.length; i++) {
      if (tocItems[i].index <= book.currentChapterIndex) best = i;
      else if (best >= 0) break;
    }
    return best >= 0 ? best : 0;
  }, [tocItems, book.currentChapterIndex]);

  const [tocBucket, setTocBucket] = useState(() => Math.max(0, Math.floor(Math.max(0, activeTocPos) / TOC_BUCKET_SIZE)));
  const [pendingLocateActive, setPendingLocateActive] = useState(false);
  const [locatingActive, setLocatingActive] = useState(false);
  const [locatePulseSeq, setLocatePulseSeq] = useState(0);

  useEffect(() => {
    const cached = getCachedBookToc(book);
    if (cached) {
      setTocItems(cached);
      setTocLoading(false);
      setTocError(false);
      return;
    }
    if (book.format === 'pdf' || !(book.localFile ?? book.epubUrl)) {
      setTocItems([]);
      setTocLoading(false);
      setTocError(false);
      return;
    }

    let cancelled = false;
    const ctrl = new AbortController();
    setTocItems([]);
    setTocLoading(true);
    setTocError(false);
    void loadBookToc(book, scope, ctrl.signal)
      .then((items) => {
        if (cancelled) return;
        setTocItems(items);
        setTocLoading(false);
      })
      .catch((err) => {
        if (cancelled || ctrl.signal.aborted) return;
        console.warn('Could not load book TOC for detail view', err);
        setTocError(true);
        setTocLoading(false);
      });
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [book.id, book.sha256, book.epubUrl, book.localFile, book.format, book.chapters, book.toc, scope]);

  // Warm the EPUB init bundle and reader engine chunks once per book while inspecting the detail page.
  useEffect(() => {
    prefetchEpubInit(book);
    // Intentionally keyed to book identity/version so live progress updates while reading under the overlay do not re-prefetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id, book.sha256, book.format, book.epubUrl, book.localFile]);

  const displayTocCount = tocItems.length || book.tocCount || 0;

  useEffect(() => {
    setTocBucket(Math.max(0, Math.floor(Math.max(0, activeTocPos) / TOC_BUCKET_SIZE)));
  }, [book.id, tocItems.length]);

  const hasNestedToc = useMemo(() => tocItems.some((item) => (item.depth ?? 0) > 0), [tocItems]);
  const hasActiveToc = activeTocPos >= 0 && book.progressPercent > 0;
  const bucketCount = Math.ceil(tocItems.length / TOC_BUCKET_SIZE);
  const safeBucket = Math.max(0, Math.min(Math.max(0, bucketCount - 1), tocBucket));
  const visibleChapters =
    tocItems.length > TOC_BUCKET_SIZE
      ? tocItems.slice(safeBucket * TOC_BUCKET_SIZE, (safeBucket + 1) * TOC_BUCKET_SIZE)
      : tocItems;

  useEffect(
    () => () => {
      if (locateTimerRef.current) window.clearTimeout(locateTimerRef.current);
    },
    []
  );

  useEffect(() => {
    if (!pendingLocateActive || activeTab !== 'toc') return;
    const targetBucket = Math.floor(Math.max(0, activeTocPos) / TOC_BUCKET_SIZE);
    if (tocItems.length > TOC_BUCKET_SIZE && safeBucket !== targetBucket) return;
    const el = activeTocItemRef.current;
    setPendingLocateActive(false);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setLocatingActive(true);
    setLocatePulseSeq((n) => n + 1);
    if (locateTimerRef.current) window.clearTimeout(locateTimerRef.current);
    locateTimerRef.current = window.setTimeout(() => {
      setLocatingActive(false);
      locateTimerRef.current = null;
    }, 1400);
  }, [pendingLocateActive, activeTab, activeTocPos, safeBucket, tocItems.length]);

  const scrollToDetailSectionTop = () => {
    const section = detailSectionRef.current;
    if (!section) return;
    const topbarHeight =
      parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar-height')) || 60;
    const rect = section.getBoundingClientRect();
    if (rect.top < topbarHeight) {
      const targetY = Math.max(0, window.scrollY + rect.top - topbarHeight);
      window.scrollTo({ top: targetY, behavior: 'smooth' });
    }
  };

  const handleSelectTab = (tab: BookDetailTab) => {
    onSelectTab(tab);
    scrollToDetailSectionTop();
  };

  const handleChangeTocBucket = (nextBucket: number) => {
    const clamped = Math.max(0, Math.min(Math.max(0, bucketCount - 1), nextBucket));
    setTocBucket(clamped);
    scrollToDetailSectionTop();
  };

  const handleLocateCurrentToc = () => {
    if (!hasActiveToc) return;
    const targetBucket = Math.floor(activeTocPos / TOC_BUCKET_SIZE);
    if (targetBucket !== safeBucket) {
      setTocBucket(targetBucket);
    }
    setPendingLocateActive(true);
  };

  useEffect(() => {
    setDraft(null);
  }, [book.id]);

  useLayoutEffect(() => {
    const list = seriesListRef.current;
    const activeEl = activeSeriesItemRef.current;
    if (!list || !activeEl) return;
    const listRect = list.getBoundingClientRect();
    const itemRect = activeEl.getBoundingClientRect();
    if (listRect.width <= 0) return;
    const targetLeft =
      list.scrollLeft + (itemRect.left - listRect.left) - (listRect.width - itemRect.width) / 2;
    const maxScroll = Math.max(0, list.scrollWidth - list.clientWidth);
    list.scrollLeft = Math.max(0, Math.min(maxScroll, targetLeft));
  }, [book.id, book.series, book.seriesIndex, seriesPeers.length]);

  const handleEdit = () => {
    setDraft({
      title: book.title,
      author: book.author,
      series: book.series ?? '',
      seriesIndex: book.seriesIndex != null ? String(book.seriesIndex) : '',
      description: book.description,
      tags: book.tags.join(', '),
      hidden: book.hidden,
    });
  };

  const handleSave = () => {
    if (!draft) return;
    const normalizedSeries = normalizeSeriesName(draft.series);
    const parsedIndex = normalizedSeries ? parseSeriesIndexInput(draft.seriesIndex) : undefined;
    onUpdateBook(book.id, {
      title: draft.title.trim() || book.title,
      author: draft.author.trim() || book.author,
      series: normalizedSeries,
      seriesIndex: parsedIndex,
      description: draft.description.trim(),
      tags: draft.tags
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean),
      hidden: draft.hidden,
    });
    setDraft(null);
  };

  return (
    <div className="page-container">
      <button
        className="btn btn-secondary"
        style={{ marginBottom: 16 }}
        onClick={onBack}
        title={`${backLabel}（快捷键 Esc）`}
      >
        <ArrowLeft size={15} /> {backLabel} <kbd className="kbd-hint">Esc</kbd>
      </button>

      {/* Frosted Cover Hero */}
      <div className="detail-hero">
        <div
          className="detail-hero-bg"
          style={{
            background: `linear-gradient(135deg, ${book.coverPalette[0]} 0%, ${book.coverPalette[1]} 100%)`,
          }}
        />
        <div className="detail-hero-content">
          <div className="detail-cover">
            <div className="book-cover-wrap" style={{ marginBottom: 0 }}>
              <BookCover book={book} showProgress={false} />
            </div>
          </div>

          <div className="detail-info">
            {draft ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 580 }}>
                <input
                  className="edit-field"
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                  placeholder="书名"
                />
                <div className="detail-edit-series-row">
                  <input
                    className="edit-field"
                    value={draft.author}
                    onChange={(e) => setDraft({ ...draft, author: e.target.value })}
                    placeholder="作者"
                  />
                  <input
                    className="edit-field"
                    list="detail-series-suggestions"
                    value={draft.series}
                    onChange={(e) => {
                      const nextSeries = e.target.value;
                      setDraft({
                        ...draft,
                        series: nextSeries,
                        seriesIndex: nextSeries.trim() ? draft.seriesIndex : '',
                      });
                    }}
                    placeholder="系列名称（可选）"
                  />
                  <input
                    className="edit-field"
                    type="number"
                    min={0}
                    step="any"
                    disabled={!draft.series.trim()}
                    value={draft.seriesIndex}
                    onChange={(e) => setDraft({ ...draft, seriesIndex: e.target.value })}
                    placeholder={suggestedSeriesIndex ? `卷号（如 ${suggestedSeriesIndex}）` : '卷号'}
                    title="系列卷号（支持小数，如 1、2、2.5）"
                  />
                </div>
                {existingSeriesNames.length > 0 && (
                  <datalist id="detail-series-suggestions">
                    {existingSeriesNames.map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                )}
                <input
                  className="edit-field"
                  value={draft.tags}
                  onChange={(e) => setDraft({ ...draft, tags: e.target.value })}
                  placeholder="标签（逗号分隔）"
                />
                <textarea
                  className="edit-field"
                  rows={3}
                  value={draft.description}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  placeholder="简介"
                />
                <label className="detail-edit-checkbox">
                  <input
                    type="checkbox"
                    checked={draft.hidden}
                    onChange={(e) => setDraft({ ...draft, hidden: e.target.checked })}
                  />
                  <span>隐藏此书籍（仅在隐藏模式下可见）</span>
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="btn btn-primary" onClick={handleSave}>
                    <Check size={14} /> 保存元数据（不改原件）
                  </button>
                  <button className="btn btn-secondary" onClick={() => setDraft(null)}>
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <>
                <h1 className="detail-title">
                  {book.title}
                  {book.hidden && (
                    <span className="detail-hidden-badge">
                      <EyeOff size={12} /> 隐藏
                    </span>
                  )}
                </h1>
                <div className="detail-sub">
                  <span>{book.author}</span>
                  {book.series && (
                    <>
                      <span> · </span>
                      <button
                        type="button"
                        className="detail-series-chip"
                        onClick={() => onOpenSeries(book.series!)}
                        title={`查看「${book.series}」系列合集`}
                      >
                        <Layers size={12} />
                        <span>{formatSeriesBadge(book.series, book.seriesIndex)}</span>
                      </button>
                    </>
                  )}
                  {book.publisher && !/^folio\s*精排(?:典藏)?版$/i.test(book.publisher.trim())
                    ? ` · ${book.publisher.trim()}`
                    : ''}
                  {` · ${book.format.toUpperCase()} · ${formatWordCount(book.wordCount)} · ${formatBytes(book.fileSizeBytes)}`}
                </div>

                {/* Shelf Status Selector */}
                <div className="pill-group" style={{ marginBottom: 12 }}>
                  {(['reading', 'unread', 'finished', 'archived'] as ShelfStatus[]).map((s) => (
                    <button
                      key={s}
                      className={`filter-pill ${book.shelfStatus === s ? 'active' : ''}`}
                      onClick={() => onUpdateBook(book.id, { shelfStatus: s })}
                    >
                      {shelfStatusLabel(s)}
                    </button>
                  ))}
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
                  {book.tags.map((t) => (
                    <span key={t} className="tag-pill">#{t}</span>
                  ))}
                </div>

                <p className="detail-desc">{book.description || '暂无简介。'}</p>

                <div className="detail-actions">
                  <button className="btn btn-primary" onClick={() => onOpenReader()}>
                    <BookOpen size={15} />
                    {book.progressPercent > 0 ? `继续阅读 (${book.progressPercent}%)` : '开始阅读'}
                  </button>
                  <button className="btn btn-secondary" onClick={handleEdit}>
                    <Edit3 size={15} /> 编辑元数据
                  </button>
                  <input
                    ref={coverInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) {
                        onUploadCover(book.id, f);
                        e.target.value = '';
                      }
                    }}
                  />
                  <button
                    className="btn btn-secondary"
                    onClick={() => coverInputRef.current?.click()}
                  >
                    <ImagePlus size={15} /> 更换封面
                  </button>
                  <a
                    className="btn btn-secondary"
                    href={getBookDownloadUrl(book.id)}
                    download={book.originalFilename}
                  >
                    <Download size={15} /> 下载原件
                  </a>
                  <button
                    className="btn btn-secondary"
                    onClick={() => onUpdateBook(book.id, { hidden: !book.hidden })}
                  >
                    {book.hidden ? <><Eye size={15} /> 取消隐藏</> : <><EyeOff size={15} /> 隐藏书籍</>}
                  </button>
                  <button className="btn btn-secondary" style={{ color: 'var(--ui-danger)' }} onClick={() => onTrashBook(book.id)}>
                    <Trash2 size={15} /> 移入回收站
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Same-Series Volume Strip */}
      {book.series && seriesPeers.length > 1 && (
        <div className="detail-series-strip">
          <div className="detail-series-strip-header">
            <div className="detail-series-strip-title">
              <Layers size={15} color="var(--ui-accent)" />
              <span>同系列：{book.series}</span>
              <span className="detail-series-strip-meta">共 {seriesPeers.length} 卷</span>
            </div>
            <button className="section-link" onClick={() => onOpenSeries(book.series!)}>
              查看系列合集 →
            </button>
          </div>
          <div ref={seriesListRef} className="detail-series-list">
            {seriesPeers.map((peer) => {
              const isCurrent = peer.id === book.id;
              const idxLabel = formatSeriesIndex(peer.seriesIndex);
              return (
                <button
                  key={peer.id}
                  ref={isCurrent ? activeSeriesItemRef : undefined}
                  type="button"
                  className={`detail-series-item ${isCurrent ? 'active' : ''}`}
                  aria-current={isCurrent ? 'true' : undefined}
                  onClick={() => {
                    if (!isCurrent) onOpenBook(peer.id);
                  }}
                >
                  <div className="detail-series-thumb">
                    <BookCover book={peer} compact />
                  </div>
                  <div className="detail-series-item-info">
                    <div className="detail-series-item-top">
                      {idxLabel && <span className="detail-series-vol">{idxLabel}</span>}
                      {isCurrent && <span className="detail-series-current">当前</span>}
                    </div>
                    <div className="detail-series-item-title">{peer.title}</div>
                    <div className="detail-series-item-meta">
                      {peer.shelfStatus === 'finished' || peer.progressPercent >= 100
                        ? '已读完'
                        : peer.progressPercent > 0
                          ? `已读 ${peer.progressPercent}%`
                          : '未读'}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Bottom Tabs: TOC / Bookmarks / File Info */}
      <section ref={detailSectionRef} className="detail-bottom-section">
        <div className="detail-tabs-bar">
          <div className="segmented">
            <button className={activeTab === 'toc' ? 'active' : ''} onClick={() => handleSelectTab('toc')}>
              目录大纲{displayTocCount > 0 ? ` (${displayTocCount})` : ''}
            </button>
            <button className={activeTab === 'bookmarks' ? 'active' : ''} onClick={() => handleSelectTab('bookmarks')}>
              书签 ({bookmarks.length})
            </button>
            <button className={activeTab === 'file' ? 'active' : ''} onClick={() => handleSelectTab('file')}>
              原件与索引信息
            </button>
          </div>

          {activeTab === 'toc' && !tocLoading && tocItems.length > 0 && (
            <div className="detail-toc-controls">
              {tocItems.length > TOC_BUCKET_SIZE && (
                <div className="detail-toc-pager">
                  <button
                    type="button"
                    className="icon-btn detail-toc-pager-btn"
                    disabled={safeBucket <= 0}
                    onClick={() => handleChangeTocBucket(safeBucket - 1)}
                    title="上一组目录"
                    aria-label="上一组目录"
                  >
                    <ChevronLeft size={15} />
                  </button>
                  <select
                    className="detail-toc-select"
                    value={safeBucket}
                    onChange={(e) => handleChangeTocBucket(Number(e.target.value))}
                    aria-label="选择目录区间"
                  >
                    {Array.from({ length: bucketCount }, (_, i) => {
                      const start = i * TOC_BUCKET_SIZE + 1;
                      const end = Math.min(tocItems.length, (i + 1) * TOC_BUCKET_SIZE);
                      return (
                        <option key={i} value={i}>
                          第 {start} – {end} 章
                        </option>
                      );
                    })}
                  </select>
                  <button
                    type="button"
                    className="icon-btn detail-toc-pager-btn"
                    disabled={safeBucket >= bucketCount - 1}
                    onClick={() => handleChangeTocBucket(safeBucket + 1)}
                    title="下一组目录"
                    aria-label="下一组目录"
                  >
                    <ChevronRight size={15} />
                  </button>
                </div>
              )}
              {hasActiveToc && (
                <button
                  type="button"
                  className="btn btn-secondary detail-toc-locate-btn"
                  onClick={handleLocateCurrentToc}
                >
                  <Crosshair size={14} /> 定位当前位置
                </button>
              )}
            </div>
          )}
        </div>

        <div className={`detail-tab-panel ${activeTab === 'toc' ? 'is-toc' : ''}`}>
          {activeTab === 'toc' && (
            <div>
              {tocLoading && (
                <div className="detail-toc-empty">正在解析目录大纲...</div>
              )}
              {!tocLoading && tocItems.length === 0 && (
                <div className="detail-toc-empty">
                  {tocError ? '目录解析失败，可在阅读器中查看。' : '本书暂无可解析的目录大纲。'}
                </div>
              )}
              {visibleChapters.length > 0 && (
                <div className="detail-toc-list">
                  {visibleChapters.map((ch, idx) => {
                    const globalPos = (tocItems.length > TOC_BUCKET_SIZE ? safeBucket * TOC_BUCKET_SIZE : 0) + idx;
                    const isActive = globalPos === activeTocPos && book.progressPercent > 0;
                    const depth = Math.min(3, ch.depth ?? 0);
                    return (
                      <button
                        key={`${ch.index}-${ch.href ?? globalPos}`}
                        ref={isActive ? activeTocItemRef : undefined}
                        type="button"
                        className={`detail-toc-item depth-${depth} ${isActive ? 'active' : ''} ${hasNestedToc && depth === 0 ? 'is-section-head' : ''} ${isActive && locatingActive ? 'is-locating' : ''}`}
                        style={{ '--toc-depth': depth } as React.CSSProperties}
                        aria-current={isActive ? 'location' : undefined}
                        onClick={() => onOpenReader({ chapterIndex: ch.index, href: ch.href })}
                      >
                        <span className="detail-toc-title">{ch.title}</span>
                        {isActive ? (
                          <span key={`badge-${locatePulseSeq}`} className="detail-toc-badge">
                            当前阅读
                          </span>
                        ) : (
                          <span className="detail-toc-hint">点击跳转</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
              {tocItems.length > TOC_BUCKET_SIZE && (
                <div className="detail-toc-footer">
                  <span className="detail-toc-footer-meta">
                    第 {safeBucket * TOC_BUCKET_SIZE + 1} – {Math.min(tocItems.length, (safeBucket + 1) * TOC_BUCKET_SIZE)} 章，共 {tocItems.length.toLocaleString()} 章
                  </span>
                  <div className="detail-toc-footer-actions">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={safeBucket <= 0}
                      onClick={() => handleChangeTocBucket(safeBucket - 1)}
                    >
                      <ChevronLeft size={14} /> 上一组
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={safeBucket >= bucketCount - 1}
                      onClick={() => handleChangeTocBucket(safeBucket + 1)}
                    >
                      下一组 <ChevronRight size={14} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={scrollToDetailSectionTop}
                      title="回到目录顶部"
                    >
                      <ArrowUp size={14} /> 回到顶部
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'bookmarks' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {bookmarks.length === 0 ? (
                <div style={{ color: 'var(--ui-text-secondary)', fontSize: 13 }}>暂无书签，可在阅读器内点击书签图标添加。</div>
              ) : (
                bookmarks.map((bm) => (
                  <button
                    key={bm.id}
                    style={{
                      textAlign: 'left',
                      padding: 12,
                      borderRadius: 8,
                      border: '1px solid var(--ui-border)',
                    }}
                    onClick={() => onOpenReader({ chapterIndex: bm.chapterIndex, sectionPage: bm.sectionPage, cfi: bm.cfi })}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--ui-accent)', marginBottom: 4 }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <BookmarkIcon size={12} /> {bm.chapterTitle}
                      </span>
                      <span>{bm.percent}%</span>
                    </div>
                    <div style={{ fontSize: 13, lineHeight: 1.5 }}>{bm.excerpt}</div>
                  </button>
                ))
              )}
            </div>
          )}

          {activeTab === 'file' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14, fontSize: 13 }}>
              <div>
                <div style={{ color: 'var(--ui-text-secondary)', fontSize: 12 }}>原始文件名</div>
                <div style={{ fontWeight: 500, marginTop: 2 }}>{book.originalFilename}</div>
              </div>
              <div>
                <div style={{ color: 'var(--ui-text-secondary)', fontSize: 12 }}>体量 / 目录</div>
                <div style={{ fontWeight: 500, marginTop: 2 }}>
                  {formatWordCount(book.wordCount)} · {displayTocCount > 0 ? `${displayTocCount.toLocaleString()} 章` : '—'} · {formatBytes(book.fileSizeBytes)}
                </div>
              </div>
              <div>
                <div style={{ color: 'var(--ui-text-secondary)', fontSize: 12 }}>累计阅读时长</div>
                <div style={{ fontWeight: 500, marginTop: 2 }}>{book.readingSeconds > 0 ? formatDuration(book.readingSeconds) : '尚未开始'}</div>
              </div>
              <div>
                <div style={{ color: 'var(--ui-text-secondary)', fontSize: 12 }}>SHA-256 指纹</div>
                <div style={{ fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all', marginTop: 2 }}>{book.sha256}</div>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
