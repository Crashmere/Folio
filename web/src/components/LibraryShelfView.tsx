import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Edit3, LayoutGrid, Rows3 } from 'lucide-react';
import type { Book } from '../types';
import type { LibraryScope } from '../navigation';
import type { LibraryViewModel, LibraryWorkItem } from '../utils/libraryWorks';
import { BookCover } from './BookCover';
import { formatWordCount } from '../utils/format';
import { shortSeriesVolumeTitle } from '../utils/series';

interface LibraryShelfViewProps {
  vm: LibraryViewModel;
  scope: LibraryScope;
  focusedSeries: string | null;
  onOpenDetail: (bookId: string) => void;
  onOpenReader: (bookId: string) => void;
  onManageSeries: (seriesName: string) => void;
}

export const LibraryShelfView: React.FC<LibraryShelfViewProps> = ({
  vm,
  scope,
  focusedSeries,
  onOpenDetail,
  onOpenReader,
  onManageSeries,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(1040);
  const [inspectedBookId, setInspectedBookId] = useState<string | null>(null);
  const [mobileSelectedBookId, setMobileSelectedBookId] = useState<string | null>(null);
  const [flippedClusters, setFlippedClusters] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setContainerWidth(el.clientWidth || 1040);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // When navigating directly to a series in bookshelf mode, scroll to it and focus its next volume
  useEffect(() => {
    if (!focusedSeries) return;
    const group = vm.seriesGroups.find((g) => g.name === focusedSeries);
    if (group) {
      setInspectedBookId(group.nextToRead.id);
    }
    const timer = window.setTimeout(() => {
      const target = containerRef.current?.querySelector<HTMLElement>(
        `[data-shelf-series="${CSS.escape(focusedSeries)}"]`
      );
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [focusedSeries, vm.seriesGroups]);

  const isMobile = containerWidth < 600;

  const defaultInspected = useMemo<Book | null>(() => {
    if (scope === 'flat') return vm.flatBooks[0] ?? null;
    const first = vm.works[0];
    if (!first) return null;
    return first.kind === 'series' ? first.nextToRead : first.book;
  }, [scope, vm.flatBooks, vm.works]);

  const inspected = useMemo<Book | null>(() => {
    if (inspectedBookId) {
      const hit = vm.activeBooks.find((b) => b.id === inspectedBookId);
      if (hit) return hit;
    }
    return defaultInspected;
  }, [inspectedBookId, vm.activeBooks, defaultInspected]);

  const toggleFlip = (seriesName: string) => {
    setFlippedClusters((prev) => ({ ...prev, [seriesName]: !prev[seriesName] }));
  };

  const handleSpineClick = (book: Book) => {
    if (isMobile && mobileSelectedBookId !== book.id) {
      setInspectedBookId(book.id);
      setMobileSelectedBookId(book.id);
      return;
    }
    setMobileSelectedBookId(null);
    onOpenDetail(book.id);
  };

  const renderInspectorBar = () => {
    if (!inspected) return null;
    const pct = inspected.shelfStatus === 'finished' ? 100 : Math.round(inspected.progressPercent);
    return (
      <div className="shelf-inspector-bar">
        <div className="shelf-inspector-left">
          <div className="shelf-inspector-thumb">
            <BookCover book={inspected} compact showBadge={false} showProgress={false} />
          </div>
          <div className="shelf-inspector-meta">
            <div className="shelf-inspector-title">
              {inspected.series ? (
                <span className="shelf-inspector-tag is-series">
                  [{inspected.series}
                  {inspected.seriesIndex != null ? ` #${inspected.seriesIndex}` : ''}]
                </span>
              ) : (
                <span className="shelf-inspector-tag">[单本]</span>
              )}
              <span>{inspected.title}</span>
            </div>
            <div className="shelf-inspector-sub">
              {inspected.author}
              {inspected.wordCount > 0 ? ` · ${formatWordCount(inspected.wordCount)}` : ''}
              {' · '}
              {pct >= 100 ? '已读完' : pct > 0 ? `已读 ${pct}%` : '未读'}
            </div>
            {isMobile && (
              <div className="shelf-mobile-tip">再次轻点该书脊进入详情，或点右侧按钮</div>
            )}
          </div>
        </div>
        <div className="shelf-inspector-actions">
          {inspected.series && (
            <button
              type="button"
              className="btn btn-secondary btn-sm shelf-inspector-manage-btn"
              onClick={() => onManageSeries(inspected.series!)}
              title={`管理「${inspected.series}」系列`}
            >
              <Edit3 size={13} />
              <span className="hide-xs">管理</span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => onOpenDetail(inspected.id)}
          >
            详情
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => onOpenReader(inspected.id)}
          >
            <BookOpen size={13} /> 阅读
          </button>
        </div>
      </div>
    );
  };

  // Flat single-book bookshelf mode (scope === 'flat')
  if (scope === 'flat') {
    if (vm.flatBooks.length === 0) {
      return <div className="lib-empty-box">当前筛选条件下没有匹配的书籍。</div>;
    }
    const perRow = Math.max(2, Math.floor((containerWidth - 36) / (isMobile ? 116 : 132)));
    const rows: Book[][] = [];
    for (let i = 0; i < vm.flatBooks.length; i += perRow) {
      rows.push(vm.flatBooks.slice(i, i + perRow));
    }

    return (
      <div ref={containerRef} className="shelf-root view-stage">
        {renderInspectorBar()}
        <div className="bookcase-wrap">
          {rows.map((row, rowIdx) => (
            <div key={rowIdx} className="shelf-ledge-row">
              <div className="shelf-items-line is-flat">
                {row.map((book) => {
                  const pct = book.shelfStatus === 'finished' ? 100 : Math.round(book.progressPercent);
                  return (
                    <button
                      key={book.id}
                      type="button"
                      className="shelf-solo-stand"
                      onMouseEnter={() => setInspectedBookId(book.id)}
                      onClick={() => onOpenDetail(book.id)}
                    >
                      <span className="shelf-solo-badge">
                        {book.series && book.seriesIndex != null ? `#${book.seriesIndex}` : '单本'} ·{' '}
                        {pct >= 100 ? '已读' : pct > 0 ? `${pct}%` : '未读'}
                      </span>
                      <div className="shelf-solo-cover">
                        <BookCover book={book} showBadge={false} showProgress={false} />
                      </div>
                    </button>
                  );
                })}
              </div>
              <div className="shelf-plank" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (vm.works.length === 0) {
    return <div className="lib-empty-box">当前筛选条件下没有匹配的作品。</div>;
  }

  // Pack series clusters & standalone face-out books into visual shelf rows
  const maxUnits = isMobile ? 10 : Math.max(14, Math.floor((containerWidth - 36) / 36));
  const rows: LibraryWorkItem[][] = [];
  let currentRow: LibraryWorkItem[] = [];
  let used = 0;

  for (const w of vm.works) {
    const isFlipped = w.kind === 'series' && Boolean(flippedClusters[w.name]);
    const weight =
      w.kind === 'solo' ? 4.3 : isFlipped ? maxUnits : Math.min(maxUnits, w.books.length + 2.4);
    if (currentRow.length > 0 && used + weight > maxUnits) {
      rows.push(currentRow);
      currentRow = [];
      used = 0;
    }
    currentRow.push(w);
    used += weight;
  }
  if (currentRow.length > 0) rows.push(currentRow);

  return (
    <div ref={containerRef} className="shelf-root view-stage">
      {renderInspectorBar()}
      <div className="bookcase-wrap">
        {rows.map((row, rowIdx) => (
          <div key={rowIdx} className="shelf-ledge-row">
            <div className="shelf-items-line">
              {row.map((item) => {
                if (item.kind === 'solo') {
                  const b = item.book;
                  const pct = b.shelfStatus === 'finished' ? 100 : Math.round(b.progressPercent);
                  return (
                    <button
                      key={b.id}
                      type="button"
                      className="shelf-solo-stand"
                      onMouseEnter={() => setInspectedBookId(b.id)}
                      onClick={() => onOpenDetail(b.id)}
                    >
                      <span className="shelf-solo-badge">
                        单本 · {pct >= 100 ? '已读' : pct > 0 ? `${pct}%` : '未读'}
                      </span>
                      <div className="shelf-solo-cover">
                        <BookCover book={b} showProgress={false} />
                      </div>
                    </button>
                  );
                }

                const flipped = Boolean(flippedClusters[item.name]);
                const isFocused = focusedSeries === item.name;
                return (
                  <div
                    key={item.id}
                    data-shelf-series={item.name}
                    className={`spine-cluster ${isFocused ? 'is-focused' : ''}`}
                  >
                    <div className="spine-cluster-header">
                      <div className="spine-cluster-name">
                        <span>{item.name}</span>
                        <span className="spine-cluster-count">
                          {item.isPartialHit
                            ? `命中 ${item.totalCount}/${item.fullCount} 卷`
                            : `${item.fullCount} 卷`}
                          {item.finishedCount > 0 ? ` · 完 ${item.finishedCount}` : ''}
                        </span>
                      </div>
                      <div className="spine-cluster-tools">
                        <button
                          type="button"
                          className="spine-tool-link"
                          onClick={() => onManageSeries(item.name)}
                          title={`管理「${item.name}」系列`}
                        >
                          <Edit3 size={11} /> 管理
                        </button>
                        <button
                          type="button"
                          className="spine-tool-link"
                          onClick={() => toggleFlip(item.name)}
                        >
                          {flipped ? (
                            <>
                              <Rows3 size={11} /> 收成书脊
                            </>
                          ) : (
                            <>
                              <LayoutGrid size={11} /> 摊开封面
                            </>
                          )}
                        </button>
                      </div>
                    </div>

                    {flipped ? (
                      <div className="spine-flipped-strip">
                        {item.books.map((b) => (
                          <button
                            key={b.id}
                            type="button"
                            className="spine-flipped-card"
                            onMouseEnter={() => setInspectedBookId(b.id)}
                            onClick={() => onOpenDetail(b.id)}
                          >
                            <div className="spine-flipped-cover">
                              <BookCover book={b} showBadge={false} showProgress={false} />
                              {b.seriesIndex != null && (
                                <span className="drawer-vol-pill">#{b.seriesIndex}</span>
                              )}
                            </div>
                            <div className="spine-flipped-title">{shortSeriesVolumeTitle(b)}</div>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="spine-rack">
                        {item.books.map((b) => {
                          const [bg, accent, fg] = b.coverPalette ?? ['#2f5d50', '#88c9b7', '#faf9f6'];
                          const pct = b.shelfStatus === 'finished' ? 100 : Math.round(b.progressPercent);
                          const isSelected = isMobile && mobileSelectedBookId === b.id;
                          return (
                            <button
                              key={b.id}
                              type="button"
                              className={`book-spine ${isSelected ? 'is-selected' : ''}`}
                              style={{
                                background: `linear-gradient(90deg, color-mix(in srgb, ${bg} 86%, #000) 0%, ${bg} 45%, color-mix(in srgb, ${bg} 82%, #000) 100%)`,
                                color: fg,
                              }}
                              onMouseEnter={() => setInspectedBookId(b.id)}
                              onClick={() => handleSpineClick(b)}
                              title={b.title}
                            >
                              <span className="spine-band" style={{ background: accent }} />
                              <span className="spine-num">
                                {b.seriesIndex != null ? String(b.seriesIndex).padStart(2, '0') : '·'}
                              </span>
                              <span className="spine-title-vert">{shortSeriesVolumeTitle(b)}</span>
                              <span className="spine-prog-dot">
                                <span style={{ width: `${pct}%` }} />
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="shelf-plank" />
          </div>
        ))}
      </div>
    </div>
  );
};
