import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BookOpen,
  Check,
  Edit3,
  FolderPlus,
  Hash,
  Layers,
  Library,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { Book } from '../types';
import { BookCover } from '../components/BookCover';
import {
  formatSeriesIndex,
  getNextSeriesIndex,
  groupBooksBySeries,
  normalizeSeriesName,
  parseSeriesIndexInput,
  SeriesGroup,
} from '../utils/series';
import { useEscapeHandler } from '../utils/useEscapeHandler';

interface SeriesViewProps {
  books: Book[];
  focusedSeries: string | null;
  onSelectFocusedSeries: (seriesName: string | null, replace?: boolean) => void;
  onOpenDetail: (bookId: string) => void;
  onOpenReader: (bookId: string) => void;
  onFilterInLibrary: (seriesName: string) => void;
  onBatchUpdateBooks: (updates: Array<{ id: string; patch: Partial<Book> }>, toast?: string) => void;
}

type PickerModalState =
  | { mode: 'create' }
  | { mode: 'add'; seriesName: string };

export const SeriesView: React.FC<SeriesViewProps> = ({
  books,
  focusedSeries,
  onSelectFocusedSeries,
  onOpenDetail,
  onOpenReader,
  onFilterInLibrary,
  onBatchUpdateBooks,
}) => {
  const activeBooks = useMemo(() => books.filter((b) => !b.trashedAt), [books]);
  const groups = useMemo(() => groupBooksBySeries(books), [books]);

  const [managingSeries, setManagingSeries] = useState<string | null>(null);
  const [renameInput, setRenameInput] = useState('');
  const [indexDrafts, setIndexDrafts] = useState<Record<string, string>>({});

  const [pickerModal, setPickerModal] = useState<PickerModalState | null>(null);
  const [pickerSeriesName, setPickerSeriesName] = useState('');
  const [pickerSearch, setPickerSearch] = useState('');
  const [pickerSelectedIds, setPickerSelectedIds] = useState<string[]>([]);

  const [pendingDissolve, setPendingDissolve] = useState<SeriesGroup | null>(null);

  const pickerDialogRef = useRef<HTMLDialogElement>(null);
  const dissolveDialogRef = useRef<HTMLDialogElement>(null);
  const skipIndexCommitRef = useRef(false);

  useEscapeHandler(() => {
    setPendingDissolve(null);
  }, pendingDissolve !== null, 60);

  useEscapeHandler(() => {
    setPickerModal(null);
  }, pickerModal !== null, 60);

  useEscapeHandler(() => {
    skipIndexCommitRef.current = true;
    setManagingSeries(null);
  }, managingSeries !== null, 40);

  useEscapeHandler(() => {
    onSelectFocusedSeries(null);
  }, focusedSeries !== null, 15);

  // Reset focusedSeries if that series no longer exists
  useEffect(() => {
    if (focusedSeries && !groups.some((g) => g.name === focusedSeries)) {
      onSelectFocusedSeries(null, true);
    }
  }, [focusedSeries, groups, onSelectFocusedSeries]);

  // Reset managingSeries if that series no longer exists
  useEffect(() => {
    if (managingSeries && !groups.some((g) => g.name === managingSeries)) {
      setManagingSeries(null);
    }
  }, [managingSeries, groups]);

  useEffect(() => {
    const dialog = pickerDialogRef.current;
    if (!dialog) return;
    if (pickerModal && !dialog.open) dialog.showModal();
    if (!pickerModal && dialog.open) dialog.close();
  }, [pickerModal]);

  useEffect(() => {
    const dialog = dissolveDialogRef.current;
    if (!dialog) return;
    if (pendingDissolve && !dialog.open) dialog.showModal();
    if (!pendingDissolve && dialog.open) dialog.close();
  }, [pendingDissolve]);

  const visibleGroups = useMemo(() => {
    if (!focusedSeries) return groups;
    const match = groups.filter((g) => g.name === focusedSeries);
    return match.length > 0 ? match : groups;
  }, [focusedSeries, groups]);

  const existingSeriesSet = useMemo(() => new Set(groups.map((g) => g.name)), [groups]);

  const openCreateModal = () => {
    setPickerSeriesName('');
    setPickerSearch('');
    setPickerSelectedIds([]);
    setPickerModal({ mode: 'create' });
  };

  const openAddBooksModal = (seriesName: string) => {
    setPickerSeriesName(seriesName);
    setPickerSearch('');
    setPickerSelectedIds([]);
    setPickerModal({ mode: 'add', seriesName });
  };

  const toggleManage = (group: SeriesGroup) => {
    if (managingSeries === group.name) {
      setManagingSeries(null);
      return;
    }
    skipIndexCommitRef.current = false;
    setManagingSeries(group.name);
    setRenameInput(group.name);
    const nextDrafts: Record<string, string> = {};
    for (const b of group.books) {
      nextDrafts[b.id] = b.seriesIndex != null ? String(b.seriesIndex) : '';
    }
    setIndexDrafts(nextDrafts);
  };

  const handleRenameSeries = (group: SeriesGroup) => {
    const target = normalizeSeriesName(renameInput);
    if (!target || target === group.name) return;
    const isMerging = existingSeriesSet.has(target);
    if (isMerging) {
      const startIndex = getNextSeriesIndex(books, target);
      onBatchUpdateBooks(
        group.books.map((b, i) => ({
          id: b.id,
          patch: { series: target, seriesIndex: startIndex + i },
        })),
        `已将「${group.name}」合并到「${target}」`
      );
    } else {
      onBatchUpdateBooks(
        group.books.map((b) => ({
          id: b.id,
          patch: { series: target },
        })),
        `已将系列重命名为「${target}」`
      );
    }
    if (focusedSeries === group.name) onSelectFocusedSeries(target, true);
    setManagingSeries(target);
    setRenameInput(target);
  };

  const handleRenumberSequential = (group: SeriesGroup) => {
    onBatchUpdateBooks(
      group.books.map((b, idx) => ({
        id: b.id,
        patch: { seriesIndex: idx + 1 },
      })),
      `已按当前顺序重新编号（#1 ~ #${group.books.length}）`
    );
    const nextDrafts: Record<string, string> = {};
    group.books.forEach((b, idx) => {
      nextDrafts[b.id] = String(idx + 1);
    });
    setIndexDrafts(nextDrafts);
  };

  const handleMoveVolume = (group: SeriesGroup, idx: number, delta: -1 | 1) => {
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= group.books.length) return;
    const curr = group.books[idx];
    const other = group.books[targetIdx];

    if (
      curr.seriesIndex != null &&
      other.seriesIndex != null &&
      curr.seriesIndex !== other.seriesIndex
    ) {
      onBatchUpdateBooks([
        { id: curr.id, patch: { seriesIndex: other.seriesIndex } },
        { id: other.id, patch: { seriesIndex: curr.seriesIndex } },
      ]);
      setIndexDrafts((prev) => ({
        ...prev,
        [curr.id]: String(other.seriesIndex),
        [other.id]: String(curr.seriesIndex),
      }));
      return;
    }

    const reordered = [...group.books];
    [reordered[idx], reordered[targetIdx]] = [reordered[targetIdx], reordered[idx]];
    onBatchUpdateBooks(
      reordered.map((b, i) => ({
        id: b.id,
        patch: { seriesIndex: i + 1 },
      }))
    );
    const nextDrafts: Record<string, string> = {};
    reordered.forEach((b, i) => {
      nextDrafts[b.id] = String(i + 1);
    });
    setIndexDrafts(nextDrafts);
  };

  const handleCommitVolumeIndex = (book: Book) => {
    if (skipIndexCommitRef.current) return;
    const raw = indexDrafts[book.id] ?? '';
    const parsed = parseSeriesIndexInput(raw);
    if (parsed === book.seriesIndex) return;
    onBatchUpdateBooks([{ id: book.id, patch: { seriesIndex: parsed } }], '已更新卷号');
  };

  const handleRemoveFromSeries = (book: Book) => {
    onBatchUpdateBooks(
      [{ id: book.id, patch: { series: undefined, seriesIndex: undefined } }],
      `已将《${book.title}》移出系列`
    );
  };

  const handleConfirmDissolve = () => {
    if (!pendingDissolve) return;
    const target = pendingDissolve;
    onBatchUpdateBooks(
      target.books.map((b) => ({
        id: b.id,
        patch: { series: undefined, seriesIndex: undefined },
      })),
      `已解散系列「${target.name}」（藏书已保留）`
    );
    if (focusedSeries === target.name) onSelectFocusedSeries(null, true);
    if (managingSeries === target.name) setManagingSeries(null);
    setPendingDissolve(null);
  };

  // Picker modal derived data
  const normalizedPickerName = normalizeSeriesName(
    pickerModal?.mode === 'add' ? pickerModal.seriesName : pickerSeriesName
  );
  const pickerTargetAlreadyExists =
    pickerModal?.mode === 'create' && Boolean(normalizedPickerName && existingSeriesSet.has(normalizedPickerName));

  const pickerCandidateBooks = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    return activeBooks
      .filter((b) => {
        if (pickerModal?.mode === 'add' && normalizeSeriesName(b.series) === pickerModal.seriesName) {
          return false;
        }
        if (!q) return true;
        return (
          b.title.toLowerCase().includes(q) ||
          b.author.toLowerCase().includes(q) ||
          (b.series ?? '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        // Unassigned books first, then alphabetically
        const aHas = a.series ? 1 : 0;
        const bHas = b.series ? 1 : 0;
        if (aHas !== bHas) return aHas - bHas;
        return a.title.localeCompare(b.title, 'zh-CN');
      });
  }, [activeBooks, pickerModal, pickerSearch]);

  const pickerStartIndex = useMemo(() => {
    if (!normalizedPickerName) return 1;
    return getNextSeriesIndex(books, normalizedPickerName);
  }, [books, normalizedPickerName]);

  const togglePickerSelection = (bookId: string) => {
    setPickerSelectedIds((prev) =>
      prev.includes(bookId) ? prev.filter((id) => id !== bookId) : [...prev, bookId]
    );
  };

  const handleSubmitPicker = () => {
    if (!pickerModal || !normalizedPickerName || pickerSelectedIds.length === 0) return;
    const startIdx = getNextSeriesIndex(books, normalizedPickerName);
    const updates = pickerSelectedIds.map((id, offset) => ({
      id,
      patch: {
        series: normalizedPickerName,
        seriesIndex: startIdx + offset,
      },
    }));
    const verb = pickerModal.mode === 'add' || pickerTargetAlreadyExists ? '加入' : '创建';
    onBatchUpdateBooks(
      updates,
      verb === '创建'
        ? `已创建系列「${normalizedPickerName}」（${updates.length} 卷）`
        : `已将 ${updates.length} 本书加入「${normalizedPickerName}」`
    );
    setPickerModal(null);
    if (focusedSeries && focusedSeries !== normalizedPickerName) {
      onSelectFocusedSeries(normalizedPickerName, true);
    }
  };

  return (
    <div className="page-container">
      <div className="section-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {focusedSeries && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ padding: '6px 10px' }}
              onClick={() => onSelectFocusedSeries(null)}
              title="返回全部系列（快捷键 Esc）"
            >
              <ArrowLeft size={14} /> 全部系列 <kbd className="kbd-hint">Esc</kbd>
            </button>
          )}
          <h2 className="section-title">
            {focusedSeries ? `系列：${focusedSeries}` : '系列合集'}
            <span style={{ fontSize: 13, fontWeight: 400, color: 'var(--ui-text-secondary)', marginLeft: 8 }}>
              ({focusedSeries ? `${visibleGroups[0]?.totalCount ?? 0} 卷` : `${groups.length} 个系列`})
            </span>
          </h2>
        </div>

        <button type="button" className="btn btn-primary" onClick={openCreateModal}>
          <Plus size={15} /> 新建系列
        </button>
      </div>

      {groups.length === 0 ? (
        <div className="series-empty-state">
          <div className="series-empty-icon">
            <Layers size={28} color="var(--ui-accent)" />
          </div>
          <h3>还没有建立系列合集</h3>
          <p>
            把同一系列的多册电子书归为一组，按卷号排序、跟踪合集整体进度并一键继续阅读当前卷。
            <br />
            导入带有 EPUB 系列元数据的图书时也会自动识别归组。
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={openCreateModal}
            disabled={activeBooks.length === 0}
          >
            <FolderPlus size={15} /> 创建第一个系列
          </button>
        </div>
      ) : (
        <div className="series-card-list">
          {visibleGroups.map((group) => {
            const isManaging = managingSeries === group.name;
            const fanBooks = group.books.slice(0, 3);
            const nextVolLabel = formatSeriesIndex(group.nextToRead.seriesIndex);
            const nextCtaLabel =
              group.nextToRead.progressPercent > 0 && group.nextToRead.progressPercent < 100
                ? `继续阅读 ${nextVolLabel || ''}`.trim()
                : group.finishedCount === group.totalCount
                  ? '重温首卷'
                  : `开始阅读 ${nextVolLabel || ''}`.trim();

            return (
              <section key={group.name} className="series-card">
                <div className="series-card-header">
                  <div className="series-card-identity">
                    <div
                      className="series-cover-stack"
                      data-count={fanBooks.length}
                      aria-hidden="true"
                    >
                      {fanBooks.map((b, i) => (
                        <div key={b.id} className={`series-stack-item stack-${i}`}>
                          <BookCover book={b} compact />
                        </div>
                      ))}
                    </div>

                    <div className="series-card-meta">
                      <div className="series-card-title-row">
                        <Layers size={16} color="var(--ui-accent)" />
                        <button
                          type="button"
                          className="series-card-title"
                          onClick={() =>
                            onSelectFocusedSeries(focusedSeries === group.name ? null : group.name)
                          }
                          title={focusedSeries === group.name ? '返回全部系列' : '仅查看此系列'}
                        >
                          {group.name}
                        </button>
                      </div>
                      <div className="series-card-stats">
                        共 {group.totalCount} 卷 · 已读完 {group.finishedCount}/{group.totalCount} 卷 · 综合进度{' '}
                        {group.avgProgress}%
                      </div>
                      <div className="series-progress-row">
                        <div className="progress-track">
                          <div className="progress-fill" style={{ width: `${group.avgProgress}%` }} />
                        </div>
                        <span className="series-next-hint">
                          下一卷：{nextVolLabel ? `${nextVolLabel} ` : ''}
                          {group.nextToRead.title}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="series-card-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => onOpenReader(group.nextToRead.id)}
                      title={`打开《${group.nextToRead.title}》`}
                    >
                      <BookOpen size={14} /> {nextCtaLabel}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => onFilterInLibrary(group.name)}
                      title="在全部藏书中筛选此系列"
                    >
                      <Library size={14} /> 藏书筛选
                    </button>
                    <button
                      type="button"
                      className={`btn ${isManaging ? 'btn-accent-soft' : 'btn-secondary'}`}
                      onClick={() => toggleManage(group)}
                    >
                      <Edit3 size={14} /> {isManaging ? '完成管理' : '管理系列'}
                    </button>
                  </div>
                </div>

                {isManaging ? (
                  <div className="series-manage-panel">
                    <div className="series-manage-toolbar">
                      <div className="series-rename-group">
                        <input
                          className="edit-field series-rename-input"
                          value={renameInput}
                          onChange={(e) => setRenameInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleRenameSeries(group);
                          }}
                          placeholder="系列名称"
                        />
                        <button
                          type="button"
                          className="btn btn-secondary"
                          disabled={!normalizeSeriesName(renameInput) || normalizeSeriesName(renameInput) === group.name}
                          onClick={() => handleRenameSeries(group)}
                        >
                          <Check size={14} />
                          {normalizeSeriesName(renameInput) &&
                          normalizeSeriesName(renameInput) !== group.name &&
                          existingSeriesSet.has(normalizeSeriesName(renameInput)!)
                            ? '合并到同名系列'
                            : '重命名'}
                        </button>
                      </div>

                      <div className="series-manage-tools">
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => openAddBooksModal(group.name)}
                        >
                          <Plus size={14} /> 添加书籍
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => handleRenumberSequential(group)}
                          title="按当前排列顺序重新编号为 #1, #2, ..."
                        >
                          <Hash size={14} /> 重排 1..{group.totalCount}
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          style={{ color: 'var(--ui-danger)' }}
                          onClick={() => setPendingDissolve(group)}
                        >
                          <Trash2 size={14} /> 解散系列
                        </button>
                      </div>
                    </div>

                    <div className="series-manage-list">
                      {group.books.map((book, idx) => (
                        <div key={book.id} className="series-manage-row">
                          <div className="series-manage-order">
                            <span className="series-hash-prefix">#</span>
                            <input
                              type="number"
                              min={0}
                              step="any"
                              className="edit-field series-index-input"
                              value={indexDrafts[book.id] ?? (book.seriesIndex != null ? String(book.seriesIndex) : '')}
                              onChange={(e) =>
                                setIndexDrafts((prev) => ({ ...prev, [book.id]: e.target.value }))
                              }
                              onBlur={() => handleCommitVolumeIndex(book)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  handleCommitVolumeIndex(book);
                                  (e.currentTarget as HTMLInputElement).blur();
                                }
                              }}
                              placeholder="-"
                              title="卷号（支持小数，如 1、2、2.5）"
                            />
                            <button
                              type="button"
                              className="icon-btn"
                              disabled={idx === 0}
                              onClick={() => handleMoveVolume(group, idx, -1)}
                              title="上移一卷"
                            >
                              <ArrowUp size={14} />
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              disabled={idx === group.books.length - 1}
                              onClick={() => handleMoveVolume(group, idx, 1)}
                              title="下移一卷"
                            >
                              <ArrowDown size={14} />
                            </button>
                          </div>

                          <button
                            type="button"
                            className="series-manage-book"
                            onClick={() => onOpenDetail(book.id)}
                          >
                            <div className="series-manage-thumb">
                              <BookCover book={book} compact />
                            </div>
                            <div className="series-manage-book-info">
                              <div className="series-manage-book-title">{book.title}</div>
                              <div className="series-manage-book-sub">
                                {book.author} · {book.format.toUpperCase()} · {book.progressPercent}%
                              </div>
                            </div>
                          </button>

                          <button
                            type="button"
                            className="btn btn-secondary series-remove-btn"
                            onClick={() => handleRemoveFromSeries(book)}
                            title="移出此系列（不会删除书籍）"
                          >
                            <X size={13} /> 移出
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="book-grid">
                    {group.books.map((book) => {
                      const idxLabel = formatSeriesIndex(book.seriesIndex);
                      const isNext = book.id === group.nextToRead.id && group.finishedCount < group.totalCount;
                      return (
                        <div key={book.id} className="book-card">
                          <button
                            type="button"
                            className="book-cover-wrap"
                            onClick={() => onOpenDetail(book.id)}
                            title="查看详情"
                          >
                            <BookCover book={book} />
                            {idxLabel && <span className="series-vol-badge">{idxLabel}</span>}
                          </button>
                          <button
                            type="button"
                            style={{ textAlign: 'left' }}
                            onClick={() => onOpenReader(book.id)}
                          >
                            <div className="book-card-title">{book.title}</div>
                            <div className="book-card-author">
                              {book.author} · {book.progressPercent}%
                              {isNext ? ' · 下一卷' : ''}
                            </div>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {/* Create Series / Add Books Modal */}
      <dialog
        ref={pickerDialogRef}
        className="series-modal"
        onClose={() => setPickerModal(null)}
        onClick={(e) => {
          if (e.target === pickerDialogRef.current) setPickerModal(null);
        }}
      >
        {pickerModal && (
          <div className="series-modal-inner">
            <div className="series-modal-header">
              <div>
                <h3 className="series-modal-title">
                  {pickerModal.mode === 'create'
                    ? '新建系列合集'
                    : `添加书籍到「${pickerModal.seriesName}」`}
                </h3>
                <p className="series-modal-sub">
                  按勾选顺序自动分配卷号（从 #{pickerStartIndex} 开始），创建后可随时微调顺序。
                </p>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setPickerModal(null)}
                title="关闭"
              >
                <X size={16} />
              </button>
            </div>

            {pickerModal.mode === 'create' && (
              <div className="series-modal-field">
                <label className="series-modal-label" htmlFor="new-series-name">
                  系列名称
                </label>
                <input
                  id="new-series-name"
                  className="edit-field"
                  value={pickerSeriesName}
                  onChange={(e) => setPickerSeriesName(e.target.value)}
                  placeholder="例如：中土世界、三体三部曲、科幻经典..."
                  autoFocus
                />
                {pickerTargetAlreadyExists && (
                  <div className="series-modal-hint">
                    已存在同名系列「{normalizedPickerName}」，所选书籍将追加到该系列末尾（从 #{pickerStartIndex} 开始）。
                  </div>
                )}
              </div>
            )}

            <div className="series-picker-search">
              <Search size={14} color="var(--ui-text-secondary)" />
              <input
                value={pickerSearch}
                onChange={(e) => setPickerSearch(e.target.value)}
                placeholder="筛选藏书（书名、作者或已有系列）..."
              />
            </div>

            <div className="series-picker-list">
              {pickerCandidateBooks.length === 0 ? (
                <div className="series-picker-empty">没有符合条件的可选书籍。</div>
              ) : (
                pickerCandidateBooks.map((book) => {
                  const selectedPos = pickerSelectedIds.indexOf(book.id);
                  const isSelected = selectedPos >= 0;
                  const assignedVol = isSelected ? pickerStartIndex + selectedPos : null;
                  return (
                    <button
                      key={book.id}
                      type="button"
                      className={`series-picker-item ${isSelected ? 'selected' : ''}`}
                      onClick={() => togglePickerSelection(book.id)}
                    >
                      <span className={`series-picker-check ${isSelected ? 'checked' : ''}`}>
                        {isSelected ? `#${assignedVol}` : ''}
                      </span>
                      <div className="series-picker-thumb">
                        <BookCover book={book} compact />
                      </div>
                      <div className="series-picker-info">
                        <div className="series-picker-title">{book.title}</div>
                        <div className="series-picker-sub">
                          {book.author} · {book.format.toUpperCase()}
                          {book.series ? ` · 当前属于：${book.series}` : ''}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            <div className="series-modal-footer">
              <span className="series-modal-count">已选 {pickerSelectedIds.length} 本</span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setPickerModal(null)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!normalizedPickerName || pickerSelectedIds.length === 0}
                  onClick={handleSubmitPicker}
                >
                  <Check size={14} />
                  {pickerModal.mode === 'add' || pickerTargetAlreadyExists
                    ? `加入系列 (${pickerSelectedIds.length})`
                    : `创建系列 (${pickerSelectedIds.length})`}
                </button>
              </div>
            </div>
          </div>
        )}
      </dialog>

      {/* Dissolve Series Confirmation Dialog */}
      <dialog
        ref={dissolveDialogRef}
        className="trash-confirm"
        aria-labelledby="dissolve-series-title"
        aria-describedby="dissolve-series-desc"
        onClose={() => setPendingDissolve(null)}
        onClick={(e) => {
          if (e.target === dissolveDialogRef.current) setPendingDissolve(null);
        }}
      >
        {pendingDissolve && (
          <>
            <h3 id="dissolve-series-title" className="section-title">
              解散系列「{pendingDissolve.name}」？
            </h3>
            <p id="dissolve-series-desc">
              将取消这 {pendingDissolve.totalCount} 本书的系列归属和卷号，不会删除书库中的任何电子书或阅读进度。
            </p>
            <div className="trash-book-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setPendingDissolve(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ color: 'var(--ui-danger)' }}
                onClick={handleConfirmDissolve}
              >
                确认解散
              </button>
            </div>
          </>
        )}
      </dialog>
    </div>
  );
};
