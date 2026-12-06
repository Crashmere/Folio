import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, Bookmark as BookmarkIcon, Check, Download, Edit3, ImagePlus, Layers, Trash2 } from 'lucide-react';
import { Book, Bookmark, ReadingLocation, ShelfStatus, TocItem } from '../types';
import { BookCover } from '../components/BookCover';
import { getBookDownloadUrl } from '../api';
import { formatBytes, formatDuration, formatWordCount, shelfStatusLabel } from '../utils/format';
import { getCachedBookToc, loadBookToc } from '../utils/foliateAdapter';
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

interface BookDetailViewProps {
  book: Book;
  allBooks: Book[];
  bookmarks: Bookmark[];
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
}

export const BookDetailView: React.FC<BookDetailViewProps> = ({
  book,
  allBooks,
  bookmarks,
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
  const [activeTab, setActiveTab] = useState<'toc' | 'bookmarks' | 'file'>('toc');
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

  const [tocBucket, setTocBucket] = useState(() => Math.max(0, Math.floor(Math.max(0, activeTocPos) / 100)));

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
    setTocItems([]);
    setTocLoading(true);
    setTocError(false);
    void loadBookToc(book)
      .then((items) => {
        if (cancelled) return;
        setTocItems(items);
        setTocLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn('Could not load book TOC for detail view', err);
        setTocError(true);
        setTocLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [book.id, book.sha256, book.epubUrl, book.localFile, book.format, book.chapters, book.toc]);

  useEffect(() => {
    setTocBucket(Math.max(0, Math.floor(Math.max(0, activeTocPos) / 100)));
  }, [book.id, tocItems.length]);

  const hasNestedToc = useMemo(() => tocItems.some((item) => (item.depth ?? 0) > 0), [tocItems]);
  const bucketCount = Math.ceil(tocItems.length / 100);
  const safeBucket = Math.max(0, Math.min(Math.max(0, bucketCount - 1), tocBucket));
  const visibleChapters =
    tocItems.length > 100
      ? tocItems.slice(safeBucket * 100, (safeBucket + 1) * 100)
      : tocItems;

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
                <h1 className="detail-title">{book.title}</h1>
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
                  {book.publisher ? ` · ${book.publisher}` : ''}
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
      <div className="segmented" style={{ marginBottom: 16 }}>
        <button className={activeTab === 'toc' ? 'active' : ''} onClick={() => setActiveTab('toc')}>
          目录大纲{tocItems.length > 0 ? ` (${tocItems.length})` : ''}
        </button>
        <button className={activeTab === 'bookmarks' ? 'active' : ''} onClick={() => setActiveTab('bookmarks')}>
          书签 ({bookmarks.length})
        </button>
        <button className={activeTab === 'file' ? 'active' : ''} onClick={() => setActiveTab('file')}>
          原件与索引信息
        </button>
      </div>

      <div
        style={{
          background: 'var(--ui-surface)',
          border: '1px solid var(--ui-border)',
          borderRadius: 12,
          padding: 16,
        }}
      >
        {activeTab === 'toc' && (
          <div>
            {tocLoading && (
              <div style={{ color: 'var(--ui-text-secondary)', fontSize: 13 }}>正在解析目录大纲...</div>
            )}
            {!tocLoading && tocItems.length === 0 && (
              <div style={{ color: 'var(--ui-text-secondary)', fontSize: 13 }}>
                {tocError ? '目录解析失败，可在阅读器中查看。' : '本书暂无可解析的目录大纲。'}
              </div>
            )}
            {tocItems.length > 100 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginBottom: 12 }}>
                <select
                  value={safeBucket}
                  onChange={(e) => setTocBucket(Number(e.target.value))}
                  style={{
                    padding: '5px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--ui-border)',
                    background: 'var(--ui-surface)',
                    fontSize: 13,
                  }}
                >
                  {Array.from({ length: bucketCount }, (_, i) => {
                    const start = i * 100 + 1;
                    const end = Math.min(tocItems.length, (i + 1) * 100);
                    return (
                      <option key={i} value={i}>
                        第 {start} – {end} 项
                      </option>
                    );
                  })}
                </select>
                {activeTocPos >= 0 && (
                  <button
                    className="btn btn-secondary"
                    onClick={() => setTocBucket(Math.floor(activeTocPos / 100))}
                  >
                    定位当前阅读位置
                  </button>
                )}
              </div>
            )}
            {visibleChapters.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 440, overflowY: 'auto' }}>
                {visibleChapters.map((ch, idx) => {
                  const globalPos = (tocItems.length > 100 ? safeBucket * 100 : 0) + idx;
                  const isActive = globalPos === activeTocPos && book.progressPercent > 0;
                  const depth = Math.min(3, ch.depth ?? 0);
                  return (
                    <button
                      key={`${ch.index}-${ch.href ?? globalPos}`}
                      className={`nav-item ${isActive ? 'active' : ''}`}
                      style={{
                        paddingLeft: 10 + depth * 18,
                        fontWeight: isActive ? 600 : hasNestedToc && depth === 0 ? 500 : 400,
                      }}
                      onClick={() => onOpenReader({ chapterIndex: ch.index, href: ch.href })}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {ch.title}
                      </span>
                      <span style={{ fontSize: 12, color: 'var(--ui-text-secondary)', flexShrink: 0 }}>
                        点击跳转
                      </span>
                    </button>
                  );
                })}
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
                {formatWordCount(book.wordCount)} · {tocItems.length > 0 ? `${tocItems.length.toLocaleString()} 项` : '—'} · {formatBytes(book.fileSizeBytes)}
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
    </div>
  );
};
