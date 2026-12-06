import React from 'react';
import { Check } from 'lucide-react';
import type { Book } from '../types';
import type { LibrarySeriesWork } from '../utils/libraryWorks';

interface SoloProgressProps {
  book: Book;
  variant: 'card' | 'list';
}

export const SoloReadingProgress: React.FC<SoloProgressProps> = ({ book, variant }) => {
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
        {percent > 0 && <div className="lib-progress-fill" style={{ width: `${percent}%` }} />}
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

interface SeriesProgressProps {
  group: LibrarySeriesWork;
  variant: 'card' | 'list';
}

export const SeriesReadingProgress: React.FC<SeriesProgressProps> = ({ group, variant }) => {
  const books = group.allSeriesBooks;
  const isAllFinished = group.finishedCount === group.fullCount && group.fullCount > 0;
  const isActive = group.avgProgress > 0;
  const stateClass = isAllFinished ? 'is-finished' : isActive ? 'is-reading' : 'is-unread';
  const label = isAllFinished
    ? '已读完'
    : isActive
      ? `${group.finishedCount}/${group.fullCount} 卷`
      : `${group.fullCount} 卷`;

  const useSegments = books.length <= 10;

  return (
    <div
      className={`lib-progress lib-progress-${variant} lib-progress-series ${stateClass}`}
      aria-label={`系列进度 ${group.avgProgress}%`}
    >
      {useSegments ? (
        <div className="lib-progress-seg-track">
          {books.map((b) => {
            const pct = b.shelfStatus === 'finished' ? 100 : Math.max(0, Math.min(100, Math.round(b.progressPercent)));
            return (
              <div key={b.id} className="lib-seg" title={`${b.title} (${pct}%)`}>
                {pct > 0 && <div className="lib-seg-fill" style={{ width: `${pct}%` }} />}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="lib-progress-track">
          {group.avgProgress > 0 && (
            <div className="lib-progress-fill" style={{ width: `${group.avgProgress}%` }} />
          )}
        </div>
      )}
      <span className={variant === 'list' ? 'lib-progress-badge' : 'lib-progress-label'}>
        {isAllFinished && <Check size={10} strokeWidth={2.75} />}
        {label}
      </span>
    </div>
  );
};
