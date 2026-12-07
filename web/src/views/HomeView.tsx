import React from 'react';
import { BookOpen, Clock, Flame } from 'lucide-react';
import { Book, DailyStat } from '../types';
import { BookCover } from '../components/BookCover';
import { formatDuration } from '../utils/format';
import { formatPrecisePercent } from '../utils/tocTree';

interface HomeViewProps {
  books: Book[];
  stats: DailyStat[];
  isHiddenMode?: boolean;
  onOpenReader: (bookId: string) => void;
  onOpenDetail: (bookId: string) => void;
  onNavigateLibrary: () => void;
  onNavigateStats: () => void;
}

export const HomeView: React.FC<HomeViewProps> = ({
  books,
  stats,
  isHiddenMode = false,
  onOpenReader,
  onOpenDetail,
  onNavigateLibrary,
  onNavigateStats,
}) => {
  const activeBooks = books.filter((b) => !b.trashedAt);
  const readingBooks = activeBooks
    .filter((b) => b.shelfStatus === 'reading')
    .sort((a, b) => (b.lastReadAt ?? '').localeCompare(a.lastReadAt ?? ''));

  const recentBooks = [...activeBooks]
    .sort((a, b) => b.addedAt.localeCompare(a.addedAt))
    .slice(0, 6);

  const todayMins = stats[stats.length - 1]?.minutes ?? 0;
  const weekMins = stats.reduce((acc, s) => acc + s.minutes, 0);
  const finishedCount = activeBooks.filter((b) => b.shelfStatus === 'finished').length;

  return (
    <div className="page-container">
      {/* Compact Reading Summary Strip */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: 12,
          marginBottom: 28,
        }}
      >
        <button className="stat-card" style={{ textAlign: 'left' }} onClick={onNavigateStats}>
          <div className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Clock size={13} /> 今日阅读
          </div>
          <div className="stat-value" style={{ fontSize: 22 }}>{todayMins} 分钟</div>
        </button>
        <button className="stat-card" style={{ textAlign: 'left' }} onClick={onNavigateStats}>
          <div className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Flame size={13} /> 近 7 天累计
          </div>
          <div className="stat-value" style={{ fontSize: 22 }}>{formatDuration(weekMins * 60)}</div>
        </button>
        <button className="stat-card" style={{ textAlign: 'left' }} onClick={onNavigateLibrary}>
          <div className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <BookOpen size={13} /> 藏书 / 已读完
          </div>
          <div className="stat-value" style={{ fontSize: 22 }}>
            {activeBooks.length} <span style={{ fontSize: 14, fontWeight: 400, color: 'var(--ui-text-secondary)' }}>本 · 已读 {finishedCount}</span>
          </div>
        </button>
      </div>

      {/* Continue Reading Stream */}
      <div className="section-header">
        <h2 className="section-title">继续阅读</h2>
        <button className="section-link" onClick={onNavigateLibrary}>
          查看全部藏书 →
        </button>
      </div>

      {readingBooks.length === 0 ? (
        <div
          style={{
            padding: 32,
            background: 'var(--ui-surface)',
            border: '1px solid var(--ui-border)',
            borderRadius: 12,
            color: 'var(--ui-text-secondary)',
            marginBottom: 32,
            fontSize: 14,
          }}
        >
          {isHiddenMode
            ? activeBooks.length === 0
              ? '隐藏模式暂无书籍，可通过右上角导入或从书籍详情页将藏书移入隐藏模式。'
              : '隐藏模式暂无在读书籍，可从下方最近入库挑选一本开始阅读。'
            : '暂无在读书籍，可从下方最近入库挑选一本开始阅读。'}
        </div>
      ) : (
        <div className="continue-row">
          {readingBooks.map((book) => {
            const chapter =
              book.currentChapterTitle ||
              book.chapters[book.currentChapterIndex]?.title ||
              book.toc?.find((t) => t.index === book.currentChapterIndex)?.title ||
              '准备阅读';
            const chapterLine =
              book.currentVolumeTitle && book.currentVolumeTitle !== chapter
                ? `${book.currentVolumeTitle} · ${chapter}`
                : chapter;
            const pctLabel = formatPrecisePercent(
              book.progressExact,
              book.progressPercent,
              book.wordCount
            );
            const barWidth =
              book.progressExact != null && book.progressExact > 0
                ? Math.min(100, book.progressExact)
                : book.progressPercent;
            return (
              <div key={book.id} className="continue-card">
                <button
                  style={{ width: 72, height: 108, borderRadius: 6, overflow: 'hidden', flexShrink: 0 }}
                  onClick={() => onOpenReader(book.id)}
                >
                  <BookCover book={book} showBadge={false} showProgress={false} />
                </button>
                <div className="continue-meta">
                  <div>
                    <button
                      style={{ textAlign: 'left', width: '100%' }}
                      onClick={() => onOpenDetail(book.id)}
                    >
                      <div className="continue-title">{book.title}</div>
                      <div className="continue-author">{book.author}</div>
                    </button>
                    <div className="continue-chapter" title={chapterLine}>{chapterLine}</div>
                  </div>
                  <div>
                    <div className="progress-track" style={{ marginBottom: 8 }}>
                      <div className="progress-fill" style={{ width: `${barWidth}%` }} />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                      <span style={{ color: 'var(--ui-text-secondary)' }}>
                        已读 {pctLabel}
                        {book.currentVolumeTitle && book.currentVolumePercent != null
                          ? ` · 本卷 ${book.currentVolumePercent}%`
                          : ` · ${formatDuration(book.readingSeconds)}`}
                      </span>
                      <button
                        style={{ color: 'var(--ui-accent)', fontWeight: 600 }}
                        onClick={() => onOpenReader(book.id)}
                      >
                        续读
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Recently Added */}
      <div className="section-header">
        <h2 className="section-title">最近入库</h2>
      </div>
      {recentBooks.length === 0 ? (
        <div
          style={{
            padding: 32,
            background: 'var(--ui-surface)',
            border: '1px solid var(--ui-border)',
            borderRadius: 12,
            color: 'var(--ui-text-secondary)',
            fontSize: 14,
          }}
        >
          {isHiddenMode ? '隐藏模式暂无藏书。' : '书库暂无藏书，点击右上角导入电子书。'}
        </div>
      ) : (
        <div className="book-grid">
          {recentBooks.map((book) => (
            <button key={book.id} className="book-card" onClick={() => onOpenDetail(book.id)}>
              <div className="book-cover-wrap">
                <BookCover book={book} />
              </div>
              <div className="book-card-title">{book.title}</div>
              <div className="book-card-author">{book.author}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
