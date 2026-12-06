import React, { useEffect, useRef, useState } from 'react';
import { Check, Layers, LayoutGrid, List, RotateCcw, Trash2 } from 'lucide-react';
import { Book, BookFormat, ShelfStatus } from '../types';
import { BookCover } from '../components/BookCover';
import { formatBytes, formatDuration, shelfStatusLabel } from '../utils/format';
import { compareSeriesBooks, formatSeriesBadge, normalizeSeriesName } from '../utils/series';
import { useEscapeHandler } from '../utils/useEscapeHandler';

interface LibraryReadingProgressProps {
  book: Book;
  variant: 'card' | 'list';
}

const LibraryReadingProgress: React.FC<LibraryReadingProgressProps> = ({ book, variant }) => {
  const isFinished = book.shelfStatus === 'finished' || book.progressPercent >= 100;
  const percent = isFinished ? 100 : Math.max(0, Math.min(100, Math.round(book.progressPercent)));
  const stateClass = isFinished ? 'is-finished' : percent > 0 ? 'is-reading' : 'is-unread';
  const ariaLabel = isFinished ? '已读完' : percent > 0 ? `已读 ${percent}%` : '未读';

  return (
    <div className={`lib-progress lib-progress-${variant} ${stateClass}`} aria-label={ariaLabel}>
      <div className="lib-progress-track">
        {variant === 'list' && (
          <>
            <span className="lib-progress-tick" style={{ left: '25%' }} aria-hidden="true" />
            <span className="lib-progress-tick" style={{ left: '50%' }} aria-hidden="true" />
            <span className="lib-progress-tick" style={{ left: '75%' }} aria-hidden="true" />
          </>
        )}
        {percent > 0 && (
          <div className="lib-progress-fill" style={{ width: `${percent}%` }} />
        )}
      </div>
      <span className={variant === 'list' ? 'lib-progress-badge' : 'lib-progress-label'}>
        {isFinished ? (
          <>
            <Check size={10} strokeWidth={2.75} />
            已读
          </>
        ) : percent > 0 ? (
          `${percent}%`
        ) : (
          '未读'
        )}
      </span>
    </div>
  );
};

interface LibraryViewProps {
  books: Book[];
  isTrashView: boolean;
  viewMode: 'grid' | 'list';
  onChangeViewMode: (mode: 'grid' | 'list') => void;
  statusFilter: ShelfStatus | 'all';
  onChangeStatusFilter: (s: ShelfStatus | 'all') => void;
  formatFilter: BookFormat | 'all';
  onChangeFormatFilter: (f: BookFormat | 'all') => void;
  selectedSeries: string | null;
  seriesNames: string[];
  onChangeSeriesFilter: (series: string | null) => void;
  onOpenSeries: (seriesName: string) => void;
  selectedTag: string | null;
  onClearTag: () => void;
  searchQuery: string;
  sortBy: 'recent' | 'added' | 'title' | 'progress';
  onChangeSort: (s: 'recent' | 'added' | 'title' | 'progress') => void;
  onOpenDetail: (bookId: string) => void;
  onOpenReader: (bookId: string) => void;
  onOpenTrash?: () => void;
  onRestoreBook: (bookId: string) => void;
  onPurgeBook: (bookId: string) => void;
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  books,
  isTrashView,
  viewMode,
  onChangeViewMode,
  statusFilter,
  onChangeStatusFilter,
  formatFilter,
  onChangeFormatFilter,
  selectedSeries,
  seriesNames,
  onChangeSeriesFilter,
  onOpenSeries,
  selectedTag,
  onClearTag,
  searchQuery,
  sortBy,
  onChangeSort,
  onOpenDetail,
  onOpenReader,
  onOpenTrash,
  onRestoreBook,
  onPurgeBook,
}) => {
  const [pendingPurge, setPendingPurge] = useState<Book | null>(null);
  const purgeDialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (pendingPurge) purgeDialogRef.current?.showModal();
  }, [pendingPurge]);

  useEscapeHandler(() => {
    purgeDialogRef.current?.close();
    setPendingPurge(null);
  }, pendingPurge !== null, 60);

  const q = isTrashView ? '' : searchQuery.trim().toLowerCase();

  const filtered = books
    .filter((b) => (isTrashView ? Boolean(b.trashedAt) : !b.trashedAt))
    .filter((b) => isTrashView || statusFilter === 'all' || b.shelfStatus === statusFilter)
    .filter((b) => isTrashView || formatFilter === 'all' || b.format === formatFilter)
    .filter((b) => isTrashView || !selectedSeries || normalizeSeriesName(b.series) === selectedSeries)
    .filter((b) => isTrashView || !selectedTag || b.tags.includes(selectedTag))
    .filter(
      (b) =>
        !q ||
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q) ||
        (b.series ?? '').toLowerCase().includes(q)
    )
    .sort((a, b) => {
      if (selectedSeries && sortBy === 'recent') return compareSeriesBooks(a, b);
      if (sortBy === 'title') return a.title.localeCompare(b.title, 'zh-CN');
      if (sortBy === 'progress') return b.progressPercent - a.progressPercent;
      if (sortBy === 'added') return b.addedAt.localeCompare(a.addedAt);
      return (b.lastReadAt ?? b.addedAt).localeCompare(a.lastReadAt ?? a.addedAt);
    });

  const headingTitle = isTrashView
    ? '回收站'
    : selectedSeries && selectedTag
      ? `系列：${selectedSeries} · #${selectedTag}`
      : selectedSeries
        ? `系列：${selectedSeries}`
        : selectedTag
          ? `标签：#${selectedTag}`
          : '全部藏书';

  return (
    <div className="page-container">
      <div className="section-header">
        <h2 className="section-title">
          {headingTitle}
          <span style={{ fontSize: 13, fontWeight: 400, color: 'var(--ui-text-secondary)', marginLeft: 8 }}>
            ({filtered.length} 本)
          </span>
        </h2>
        {!isTrashView && (selectedTag || selectedSeries || onOpenTrash) && (
          <div className="library-header-actions">
            {selectedSeries && (
              <>
                <button className="section-link" onClick={() => onOpenSeries(selectedSeries)}>
                  管理此系列
                </button>
                <button className="section-link" onClick={() => onChangeSeriesFilter(null)}>
                  清除系列筛选
                </button>
              </>
            )}
            {selectedTag && (
              <button className="section-link" onClick={onClearTag}>
                清除标签筛选
              </button>
            )}
            {onOpenTrash && (
              <button className="btn btn-secondary library-trash-link" onClick={onOpenTrash}>
                <Trash2 size={14} /> 回收站
              </button>
            )}
          </div>
        )}
      </div>

      {!isTrashView && (
        <div className="filter-bar">
          <div className="pill-group">
            {(['all', 'reading', 'unread', 'finished', 'archived'] as const).map((s) => (
              <button
                key={s}
                className={`filter-pill ${statusFilter === s ? 'active' : ''}`}
                onClick={() => onChangeStatusFilter(s)}
              >
                {s === 'all' ? '全部状态' : shelfStatusLabel(s)}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {seriesNames.length > 0 && (
              <select
                value={selectedSeries ?? ''}
                onChange={(e) => onChangeSeriesFilter(e.target.value || null)}
                style={{
                  padding: '5px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--ui-border)',
                  background: 'var(--ui-surface)',
                  fontSize: 13,
                  maxWidth: 180,
                }}
                aria-label="按系列筛选"
              >
                <option value="">全部系列</option>
                {seriesNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            )}

            <select
              value={formatFilter}
              onChange={(e) => onChangeFormatFilter(e.target.value as BookFormat | 'all')}
              style={{
                padding: '5px 10px',
                borderRadius: 8,
                border: '1px solid var(--ui-border)',
                background: 'var(--ui-surface)',
                fontSize: 13,
              }}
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
              value={sortBy}
              onChange={(e) => onChangeSort(e.target.value as 'recent' | 'added' | 'title' | 'progress')}
              style={{
                padding: '5px 10px',
                borderRadius: 8,
                border: '1px solid var(--ui-border)',
                background: 'var(--ui-surface)',
                fontSize: 13,
              }}
            >
              <option value="recent">{selectedSeries ? '按卷号排序' : '最近阅读'}</option>
              <option value="added">最近入库</option>
              <option value="progress">阅读进度</option>
              <option value="title">书名排序</option>
            </select>

            <div className="segmented">
              <button className={viewMode === 'grid' ? 'active' : ''} onClick={() => onChangeViewMode('grid')}>
                <LayoutGrid size={14} /> 网格
              </button>
              <button className={viewMode === 'list' ? 'active' : ''} onClick={() => onChangeViewMode('list')}>
                <List size={14} /> 列表
              </button>
            </div>
          </div>
        </div>
      )}

      {filtered.length === 0 ? (
        <div
          style={{
            padding: 48,
            textAlign: 'center',
            background: 'var(--ui-surface)',
            border: '1px solid var(--ui-border)',
            borderRadius: 12,
            color: 'var(--ui-text-secondary)',
            fontSize: 14,
          }}
        >
          {isTrashView ? '回收站为空。' : '当前筛选条件下没有匹配的书籍。'}
        </div>
      ) : isTrashView ? (
        <div className="book-list">
          {filtered.map((b) => (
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
      ) : viewMode === 'grid' ? (
        <div key="grid" className="book-grid view-stage">
          {filtered.map((book) => (
            <div key={book.id} className="book-card">
              <button
                className="book-cover-wrap"
                onClick={() => onOpenDetail(book.id)}
                title="查看详情"
              >
                <BookCover book={book} showProgress={false} />
              </button>
              <button className="book-card-meta" onClick={() => onOpenReader(book.id)}>
                <div className="book-card-title">{book.title}</div>
                <div className="book-card-author">{book.author}</div>
                <LibraryReadingProgress book={book} variant="card" />
              </button>
              {book.series ? (
                <button
                  type="button"
                  className="book-card-series"
                  onClick={() => onOpenSeries(book.series!)}
                  title={`查看「${book.series}」系列合集`}
                >
                  <Layers size={11} />
                  <span>{formatSeriesBadge(book.series, book.seriesIndex)}</span>
                </button>
              ) : (
                <div className="book-card-series is-placeholder" aria-hidden="true">
                  <span>{'\u00A0'}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div key="list" className="book-list view-stage">
          <div className="book-list-row book-list-header">
            <span />
            <span>书名 / 系列</span>
            <span className="hide-mobile">作者</span>
            <span>格式</span>
            <span className="hide-mobile">大小</span>
            <span>阅读进度</span>
            <span className="hide-mobile">状态</span>
          </div>
          {filtered.map((book) => (
            <button key={book.id} className="book-list-row" onClick={() => onOpenDetail(book.id)}>
              <div style={{ width: 28, height: 42, borderRadius: 4, overflow: 'hidden' }}>
                <BookCover book={book} compact />
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {book.title}
                </div>
                {book.series && (
                  <div style={{ fontSize: 11, color: 'var(--ui-accent)', marginTop: 2 }}>
                    {formatSeriesBadge(book.series, book.seriesIndex)}
                  </div>
                )}
              </div>
              <span className="hide-mobile" style={{ color: 'var(--ui-text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{book.author}</span>
              <span style={{ textTransform: 'uppercase', fontSize: 11, fontWeight: 600 }}>{book.format}</span>
              <span className="hide-mobile" style={{ color: 'var(--ui-text-secondary)', whiteSpace: 'nowrap' }}>{formatBytes(book.fileSizeBytes)}</span>
              <LibraryReadingProgress book={book} variant="list" />
              <span className="hide-mobile book-list-status">
                {shelfStatusLabel(book.shelfStatus)}
                {book.readingSeconds > 0 ? ` · ${formatDuration(book.readingSeconds)}` : ''}
              </span>
            </button>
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
};
