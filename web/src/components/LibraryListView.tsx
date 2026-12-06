import React, { useEffect, useRef, useState } from 'react';
import { ChevronRight, Edit3, Layers } from 'lucide-react';
import type { Book } from '../types';
import type { LibraryScope } from '../navigation';
import type { LibraryViewModel } from '../utils/libraryWorks';
import { BookCover } from './BookCover';
import { SeriesReadingProgress, SoloReadingProgress } from './LibraryProgress';
import { formatBytes, formatWordCount } from '../utils/format';
import { formatSeriesBadge, shortSeriesVolumeTitle } from '../utils/series';

interface LibraryListViewProps {
  vm: LibraryViewModel;
  scope: LibraryScope;
  focusedSeries: string | null;
  onOpenDetail: (bookId: string) => void;
  onOpenReader: (bookId: string) => void;
  onJumpToSeries: (seriesName: string) => void;
  onManageSeries: (seriesName: string) => void;
}

export const LibraryListView: React.FC<LibraryListViewProps> = ({
  vm,
  scope,
  focusedSeries,
  onOpenDetail,
  onOpenReader,
  onJumpToSeries,
  onManageSeries,
}) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [expandedSeries, setExpandedSeries] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!focusedSeries) return;
    setExpandedSeries((prev) => ({ ...prev, [focusedSeries]: true }));
    const timer = window.setTimeout(() => {
      const target = rootRef.current?.querySelector<HTMLElement>(
        `[data-list-series="${CSS.escape(focusedSeries)}"]`
      );
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [focusedSeries]);

  const toggleSeries = (name: string) => {
    setExpandedSeries((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  // Flat single-book table mode (scope === 'flat' OR search-penetrated)
  if (scope === 'flat' || vm.penetratedBooks) {
    const list = vm.penetratedBooks ?? vm.flatBooks;
    if (list.length === 0) {
      return <div className="lib-empty-box">当前筛选条件下没有匹配的书籍。</div>;
    }
    return (
      <div ref={rootRef} className="ul-wrap view-stage">
        <div className="ul-header-row">
          <span>书名 / 所属系列</span>
          <span className="hide-mobile">作者</span>
          <span className="hide-mobile">格式</span>
          <span className="hide-mobile">字数 / 大小</span>
          <span className="hide-mobile">阅读进度</span>
          <span style={{ textAlign: 'right' }}>操作</span>
        </div>
        {list.map((book) => (
          <div
            key={book.id}
            className="ul-row"
            onClick={() => onOpenDetail(book.id)}
          >
            <div className="ul-title-cell">
              <div className="ul-cover-single">
                <BookCover book={book} compact showBadge={false} showProgress={false} />
              </div>
              <div className="ul-name-block">
                <div className="ul-name-main">{book.title}</div>
                <div className="ul-name-meta">
                  {book.series ? (
                    <button
                      type="button"
                      className="ul-series-pill"
                      onClick={(e) => {
                        e.stopPropagation();
                        onJumpToSeries(book.series!);
                      }}
                      title={`查看「${book.series}」系列合集`}
                    >
                      <Layers size={11} />
                      <span>{formatSeriesBadge(book.series, book.seriesIndex)}</span>
                    </button>
                  ) : (
                    <span>
                      单本
                      {book.wordCount > 0 ? ` · ${formatWordCount(book.wordCount)}` : ''}
                      {` · ${formatBytes(book.fileSizeBytes)}`}
                    </span>
                  )}
                </div>
              </div>
            </div>
            <span className="ul-col-text hide-mobile">{book.author}</span>
            <span className="hide-mobile">
              <span className="ul-fmt-pill">{book.format}</span>
            </span>
            <span className="ul-col-text hide-mobile">
              {book.wordCount > 0 ? `${formatWordCount(book.wordCount)} · ` : ''}
              {formatBytes(book.fileSizeBytes)}
            </span>
            <div className="hide-mobile">
              <SoloReadingProgress book={book} variant="list" />
            </div>
            <div className="ul-actions-cell">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenReader(book.id);
                }}
              >
                阅读
              </button>
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (vm.works.length === 0) {
    return <div className="lib-empty-box">当前筛选条件下没有匹配的作品。</div>;
  }

  return (
    <div ref={rootRef} className="ul-wrap view-stage">
      <div className="ul-header-row">
        <span>作品 / 系列合集</span>
        <span className="hide-mobile">作者</span>
        <span className="hide-mobile">格式</span>
        <span className="hide-mobile">体量 / 大小</span>
        <span className="hide-mobile">综合进度</span>
        <span style={{ textAlign: 'right' }}>操作</span>
      </div>

      {vm.works.map((item) => {
        if (item.kind === 'solo') {
          const b = item.book;
          return (
            <div key={b.id} className="ul-row" onClick={() => onOpenDetail(b.id)}>
              <div className="ul-title-cell">
                <span className="ul-chevron is-spacer" aria-hidden="true" />
                <div className="ul-cover-single">
                  <BookCover book={b} compact showBadge={false} showProgress={false} />
                </div>
                <div className="ul-name-block">
                  <div className="ul-name-main">{b.title}</div>
                  <div className="ul-name-meta">
                    单本{b.wordCount > 0 ? ` · ${formatWordCount(b.wordCount)}` : ''} ·{' '}
                    {formatBytes(b.fileSizeBytes)}
                  </div>
                </div>
              </div>
              <span className="ul-col-text hide-mobile">{b.author}</span>
              <span className="hide-mobile">
                <span className="ul-fmt-pill">{b.format}</span>
              </span>
              <span className="ul-col-text hide-mobile">
                {b.wordCount > 0 ? `${formatWordCount(b.wordCount)} · ` : ''}
                {formatBytes(b.fileSizeBytes)}
              </span>
              <div className="hide-mobile">
                <SoloReadingProgress book={b} variant="list" />
              </div>
              <div className="ul-actions-cell">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenReader(b.id);
                  }}
                >
                  阅读
                </button>
              </div>
            </div>
          );
        }

        const isExpanded = Boolean(expandedSeries[item.name]);
        const front = item.nextToRead;
        const back = item.allSeriesBooks.find((x) => x.id !== front.id) ?? front;

        return (
          <React.Fragment key={item.id}>
            <div
              data-list-series={item.name}
              className={`ul-row is-series ${isExpanded ? 'is-expanded' : ''}`}
              onClick={() => toggleSeries(item.name)}
            >
              <div className="ul-title-cell">
                <span className="ul-chevron">
                  <ChevronRight size={14} />
                </span>
                <div className="ul-cover-stack">
                  <div className="ul-stack-back">
                    <BookCover book={back} compact showBadge={false} showProgress={false} />
                  </div>
                  <div className="ul-stack-front">
                    <BookCover book={front} compact showBadge={false} showProgress={false} />
                  </div>
                </div>
                <div className="ul-name-block">
                  <div className="ul-name-main">
                    <span className="ul-name-text">{item.name}</span>
                    <span className="ul-count-chip">{item.fullCount} 卷</span>
                    {item.isPartialHit && (
                      <span className="ul-hit-chip">
                        命中 {item.totalCount}/{item.fullCount}
                      </span>
                    )}
                  </div>
                  <div className="ul-name-meta">
                    已读完 {item.finishedCount}/{item.fullCount} 卷 · 下一卷{' '}
                    {front.seriesIndex != null ? `#${front.seriesIndex} ` : ''}《
                    {shortSeriesVolumeTitle(front)}》
                  </div>
                </div>
              </div>
              <span className="ul-col-text hide-mobile">{item.author}</span>
              <span className="hide-mobile">
                <span className="ul-fmt-pill">{item.formats.join('/')}</span>
              </span>
              <span className="ul-col-text hide-mobile">
                {item.totalWords > 0 ? `${formatWordCount(item.totalWords)} · ` : ''}
                {formatBytes(item.totalBytes)}
              </span>
              <div className="hide-mobile">
                <SeriesReadingProgress group={item} variant="list" />
              </div>
              <div className="ul-actions-cell">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm ul-manage-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    onManageSeries(item.name);
                  }}
                >
                  <Edit3 size={12} /> 管理
                </button>
              </div>
            </div>

            {isExpanded && (
              <div className="ul-children-box">
                {item.allSeriesBooks.map((b: Book) => {
                  const isHit = item.isPartialHit && item.matchedIds.has(b.id);
                  const isDim = item.isPartialHit && !item.matchedIds.has(b.id);
                  return (
                    <div
                      key={b.id}
                      className={`ul-sub-row ${isHit ? 'is-hit' : ''} ${isDim ? 'is-dim' : ''}`}
                      onClick={() => onOpenDetail(b.id)}
                    >
                      <div className="ul-title-cell">
                        <span className="ul-sub-vol">
                          {b.seriesIndex != null ? `#${b.seriesIndex}` : '·'}
                        </span>
                        <div className="ul-cover-single is-mini">
                          <BookCover book={b} compact showBadge={false} showProgress={false} />
                        </div>
                        <div className="ul-name-block">
                          <div className="ul-sub-title">{b.title}</div>
                        </div>
                      </div>
                      <span className="ul-col-text hide-mobile" style={{ fontSize: 12 }}>
                        {b.author}
                      </span>
                      <span className="hide-mobile">
                        <span className="ul-fmt-pill">{b.format}</span>
                      </span>
                      <span className="ul-col-text hide-mobile" style={{ fontSize: 12 }}>
                        {b.wordCount > 0 ? `${formatWordCount(b.wordCount)} · ` : ''}
                        {formatBytes(b.fileSizeBytes)}
                      </span>
                      <div className="hide-mobile">
                        <SoloReadingProgress book={b} variant="list" />
                      </div>
                      <div className="ul-actions-cell">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenReader(b.id);
                          }}
                        >
                          阅读
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
};
