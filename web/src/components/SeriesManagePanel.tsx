import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Check,
  Edit3,
  Hash,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { Book } from '../types';
import { BookCover } from './BookCover';
import { bookMatchesQuery } from '../utils/bookSearch';
import { formatWordCount } from '../utils/format';
import {
  compareSeriesBooks,
  formatSeriesIndex,
  getAllSeriesNames,
  getNextSeriesIndex,
  normalizeSeriesName,
  parseSeriesIndexInput,
  pickNextVolumeToRead,
} from '../utils/series';
import { useEscapeHandler } from '../utils/useEscapeHandler';

export interface SeriesManagePanelProps {
  seriesName: string;
  allBooks: Book[];
  onOpenDetail: (bookId: string) => void;
  onRequestAddBooks: (seriesName: string) => void;
  onRequestDissolve: (seriesName: string) => void;
  onSeriesRenamed?: (oldName: string, newName: string) => void;
  onBatchUpdateBooks: (updates: Array<{ id: string; patch: Partial<Book> }>, toast?: string) => void;
}

export const SeriesManagePanel: React.FC<SeriesManagePanelProps> = ({
  seriesName,
  allBooks,
  onOpenDetail,
  onRequestAddBooks,
  onRequestDissolve,
  onSeriesRenamed,
  onBatchUpdateBooks,
}) => {
  const seriesBooks = useMemo(
    () =>
      allBooks
        .filter((b) => !b.trashedAt && normalizeSeriesName(b.series) === seriesName)
        .sort(compareSeriesBooks),
    [allBooks, seriesName]
  );

  const existingSeriesSet = useMemo(() => new Set(getAllSeriesNames(allBooks)), [allBooks]);

  const [renameInput, setRenameInput] = useState(seriesName);
  const [indexDrafts, setIndexDrafts] = useState<Record<string, string>>({});
  const skipCommitRef = useRef(false);

  useEffect(() => {
    setRenameInput(seriesName);
    skipCommitRef.current = false;
  }, [seriesName]);

  useEffect(() => {
    const next: Record<string, string> = {};
    for (const b of seriesBooks) {
      next[b.id] = b.seriesIndex != null ? String(b.seriesIndex) : '';
    }
    setIndexDrafts(next);
  }, [seriesBooks]);

  const normalizedDraft = normalizeSeriesName(renameInput);
  const isRenameDirty = Boolean(normalizedDraft && normalizedDraft !== seriesName);
  const isMergingTarget = Boolean(isRenameDirty && normalizedDraft && existingSeriesSet.has(normalizedDraft));

  const handleRenameSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!normalizedDraft || normalizedDraft === seriesName || seriesBooks.length === 0) return;
    if (isMergingTarget) {
      const startIndex = getNextSeriesIndex(allBooks, normalizedDraft);
      onBatchUpdateBooks(
        seriesBooks.map((b, i) => ({
          id: b.id,
          patch: { series: normalizedDraft, seriesIndex: startIndex + i },
        })),
        `已将「${seriesName}」合并到「${normalizedDraft}」`
      );
    } else {
      onBatchUpdateBooks(
        seriesBooks.map((b) => ({
          id: b.id,
          patch: { series: normalizedDraft },
        })),
        `已将系列重命名为「${normalizedDraft}」`
      );
    }
    onSeriesRenamed?.(seriesName, normalizedDraft);
  };

  const handleRenumberSequential = () => {
    if (seriesBooks.length === 0) return;
    onBatchUpdateBooks(
      seriesBooks.map((b, idx) => ({
        id: b.id,
        patch: { seriesIndex: idx + 1 },
      })),
      `已按当前顺序重新编号（#1 ~ #${seriesBooks.length}）`
    );
  };

  const handleMoveVolume = (idx: number, delta: -1 | 1) => {
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= seriesBooks.length) return;
    const curr = seriesBooks[idx];
    const other = seriesBooks[targetIdx];

    if (
      curr.seriesIndex != null &&
      other.seriesIndex != null &&
      curr.seriesIndex !== other.seriesIndex
    ) {
      onBatchUpdateBooks([
        { id: curr.id, patch: { seriesIndex: other.seriesIndex } },
        { id: other.id, patch: { seriesIndex: curr.seriesIndex } },
      ]);
      return;
    }

    const reordered = [...seriesBooks];
    [reordered[idx], reordered[targetIdx]] = [reordered[targetIdx], reordered[idx]];
    onBatchUpdateBooks(
      reordered.map((b, i) => ({
        id: b.id,
        patch: { seriesIndex: i + 1 },
      }))
    );
  };

  const handleCommitIndex = (book: Book) => {
    if (skipCommitRef.current) return;
    const raw = indexDrafts[book.id] ?? '';
    const parsed = parseSeriesIndexInput(raw);
    if (parsed === book.seriesIndex) return;
    onBatchUpdateBooks([{ id: book.id, patch: { seriesIndex: parsed } }], '已更新卷号');
  };

  const handleRemoveVolume = (book: Book) => {
    onBatchUpdateBooks(
      [{ id: book.id, patch: { series: undefined, seriesIndex: undefined } }],
      `已将《${book.title}》移出系列`
    );
  };

  return (
    <div className="sm-panel">
      {/* Polished 2-Zone Management Card */}
      <div className="sm-toolbar-card">
        {/* Zone 1: Series Name & Rename / Merge */}
        <form className="sm-rename-row" onSubmit={handleRenameSubmit}>
          <label className="sm-field-label" htmlFor={`sm-rename-${seriesName}`}>
            系列名称
          </label>
          <div className="sm-rename-control">
            <input
              id={`sm-rename-${seriesName}`}
              className="sm-name-input"
              value={renameInput}
              onChange={(e) => setRenameInput(e.target.value)}
              placeholder="输入系列名称（输入已有名称可合并）"
            />
            <button
              type="submit"
              className={`btn btn-sm ${isMergingTarget ? 'btn-primary' : 'btn-secondary'}`}
              disabled={!isRenameDirty}
            >
              {isMergingTarget ? `合并到「${normalizedDraft}」` : '保存名称'}
            </button>
          </div>
          {isMergingTarget && (
            <div className="sm-merge-hint">
              已存在同名系列「{normalizedDraft}」，提交后将把当前 {seriesBooks.length} 卷追加合并进去。
            </div>
          )}
        </form>

        {/* Zone 2: Constructive tools left / Destructive action isolated right */}
        <div className="sm-actions-row">
          <div className="sm-actions-group">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => onRequestAddBooks(seriesName)}
            >
              <Plus size={13} /> 添加书籍
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleRenumberSequential}
              disabled={seriesBooks.length === 0}
              title="按当前排列顺序重新编号为 #1, #2, ..."
            >
              <Hash size={13} /> 重排 1..{seriesBooks.length}
            </button>
          </div>
          <button
            type="button"
            className="btn btn-sm sm-dissolve-btn"
            onClick={() => onRequestDissolve(seriesName)}
          >
            <Trash2 size={13} /> 解散系列
          </button>
        </div>
      </div>

      {/* Volume Ordering List */}
      <div className="sm-vol-list">
        {seriesBooks.map((book, idx) => (
          <div key={book.id} className="sm-vol-row">
            <div className="sm-vol-index-col">
              <span className="sm-hash">#</span>
              <input
                type="text"
                inputMode="decimal"
                className="sm-index-input"
                value={indexDrafts[book.id] ?? ''}
                aria-label={`《${book.title}》卷号`}
                title="卷号（支持小数，如 1、2、2.5）"
                onChange={(e) =>
                  setIndexDrafts((prev) => ({ ...prev, [book.id]: e.target.value }))
                }
                onBlur={() => handleCommitIndex(book)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    (e.currentTarget as HTMLInputElement).blur();
                  }
                }}
              />
            </div>

            <button
              type="button"
              className="sm-vol-book"
              onClick={() => onOpenDetail(book.id)}
              title="查看书籍详情"
            >
              <div className="sm-vol-thumb">
                <BookCover book={book} compact showBadge={false} showProgress={false} />
              </div>
              <div className="sm-vol-info">
                <div className="sm-vol-title">{book.title}</div>
                <div className="sm-vol-sub">
                  {book.author}
                  {book.wordCount > 0 ? ` · ${formatWordCount(book.wordCount)}` : ''}
                  {book.shelfStatus === 'finished'
                    ? ' · 已读完'
                    : book.progressPercent > 0
                      ? ` · 在读 ${book.progressPercent}%`
                      : ''}
                </div>
              </div>
            </button>

            <div className="sm-vol-ops">
              <div className="sm-stepper" role="group" aria-label="调整卷次顺序">
                <button
                  type="button"
                  className="sm-stepper-btn"
                  disabled={idx === 0}
                  onClick={() => handleMoveVolume(idx, -1)}
                  title="上移一卷"
                  aria-label="上移一卷"
                >
                  <ArrowUp size={13} />
                </button>
                <button
                  type="button"
                  className="sm-stepper-btn"
                  disabled={idx === seriesBooks.length - 1}
                  onClick={() => handleMoveVolume(idx, 1)}
                  title="下移一卷"
                  aria-label="下移一卷"
                >
                  <ArrowDown size={13} />
                </button>
              </div>
              <button
                type="button"
                className="sm-remove-btn"
                onClick={() => handleRemoveVolume(book)}
                title="移出此系列（不会删除书籍）"
              >
                移出
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

/* =================== SERIES SHEET MODAL (Mobile Grid / Shelf / List) =================== */
export interface SeriesSheetModalProps {
  seriesName: string | null;
  manageMode: boolean;
  allBooks: Book[];
  onClose: () => void;
  onToggleManage: () => void;
  onOpenDetail: (bookId: string) => void;
  onOpenReader: (bookId: string) => void;
  onRequestAddBooks: (seriesName: string) => void;
  onRequestDissolve: (seriesName: string) => void;
  onSeriesRenamed: (oldName: string, newName: string) => void;
  onBatchUpdateBooks: (updates: Array<{ id: string; patch: Partial<Book> }>, toast?: string) => void;
}

export const SeriesSheetModal: React.FC<SeriesSheetModalProps> = ({
  seriesName,
  manageMode,
  allBooks,
  onClose,
  onToggleManage,
  onOpenDetail,
  onOpenReader,
  onRequestAddBooks,
  onRequestDissolve,
  onSeriesRenamed,
  onBatchUpdateBooks,
}) => {
  const seriesBooks = useMemo(
    () =>
      seriesName
        ? allBooks
            .filter((b) => !b.trashedAt && normalizeSeriesName(b.series) === seriesName)
            .sort(compareSeriesBooks)
        : [],
    [allBooks, seriesName]
  );

  useEscapeHandler(onClose, seriesName !== null, 50);

  if (!seriesName || seriesBooks.length === 0) return null;

  const totalWords = seriesBooks.reduce((sum, b) => sum + (b.wordCount || 0), 0);
  const finishedCount = seriesBooks.filter(
    (b) => b.shelfStatus === 'finished' || b.progressPercent >= 100
  ).length;
  const next = pickNextVolumeToRead(seriesBooks);
  const nextIdx = formatSeriesIndex(next.seriesIndex);
  const ctaLabel =
    next.progressPercent > 0 && next.shelfStatus !== 'finished'
      ? `继续阅读 ${nextIdx || next.title} (${next.progressPercent}%)`
      : `开始阅读 ${nextIdx || '#1'}`;

  return createPortal(
    <div
      className="series-sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="series-sheet-panel" role="dialog" aria-modal="true" aria-label={seriesName}>
        <div className="series-sheet-header">
          <div className="series-sheet-heading">
            <h3 className="series-sheet-title">{seriesName}</h3>
            <div className="series-sheet-meta">
              共 {seriesBooks.length} 卷
              {totalWords > 0 ? ` · ${formatWordCount(totalWords)}` : ''} · 已读完 {finishedCount}/{seriesBooks.length} 卷
            </div>
          </div>
          <div className="series-sheet-header-actions">
            <button
              type="button"
              className={`btn btn-sm ${manageMode ? 'btn-primary' : 'btn-secondary'}`}
              onClick={onToggleManage}
            >
              {manageMode ? (
                <>
                  <Check size={13} /> 完成管理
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
              onClick={onClose}
              title="关闭 (Esc)"
              aria-label="关闭"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="series-sheet-body">
          {manageMode ? (
            <SeriesManagePanel
              seriesName={seriesName}
              allBooks={allBooks}
              onOpenDetail={(id) => {
                onClose();
                onOpenDetail(id);
              }}
              onRequestAddBooks={onRequestAddBooks}
              onRequestDissolve={onRequestDissolve}
              onSeriesRenamed={onSeriesRenamed}
              onBatchUpdateBooks={onBatchUpdateBooks}
            />
          ) : (
            <>
              <div className="series-sheet-cta-row">
                <button
                  type="button"
                  className="btn btn-primary series-sheet-cta"
                  onClick={() => {
                    onClose();
                    onOpenReader(next.id);
                  }}
                >
                  <BookOpen size={15} /> {ctaLabel}
                </button>
              </div>
              <div className="drawer-vols-grid is-sheet">
                {seriesBooks.map((b) => {
                  const pct = b.shelfStatus === 'finished' ? 100 : Math.round(b.progressPercent);
                  const isNext = b.id === next.id;
                  return (
                    <button
                      key={b.id}
                      type="button"
                      className={`drawer-vol-card ${isNext ? 'is-next' : ''}`}
                      onClick={() => {
                        onClose();
                        onOpenDetail(b.id);
                      }}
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
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};

/* =================== CREATE SERIES / ADD BOOKS PICKER MODAL =================== */
export type SeriesPickerModalState =
  | { mode: 'create' }
  | { mode: 'add'; seriesName: string };

interface SeriesPickerModalProps {
  modal: SeriesPickerModalState | null;
  allBooks: Book[];
  onClose: () => void;
  onSubmitted: (seriesName: string) => void;
  onBatchUpdateBooks: (updates: Array<{ id: string; patch: Partial<Book> }>, toast?: string) => void;
}

export const SeriesPickerModal: React.FC<SeriesPickerModalProps> = ({
  modal,
  allBooks,
  onClose,
  onSubmitted,
  onBatchUpdateBooks,
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [seriesNameDraft, setSeriesNameDraft] = useState('');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  useEffect(() => {
    if (modal) {
      setSeriesNameDraft(modal.mode === 'add' ? modal.seriesName : '');
      setSearch('');
      setSelectedIds([]);
    }
  }, [modal]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (modal && !dialog.open) dialog.showModal();
    if (!modal && dialog.open) dialog.close();
  }, [modal]);

  useEscapeHandler(onClose, modal !== null, 60);

  const activeBooks = useMemo(() => allBooks.filter((b) => !b.trashedAt), [allBooks]);
  const existingSeriesSet = useMemo(() => new Set(getAllSeriesNames(allBooks)), [allBooks]);

  const normalizedName = normalizeSeriesName(
    modal?.mode === 'add' ? modal.seriesName : seriesNameDraft
  );
  const targetExists =
    modal?.mode === 'create' && Boolean(normalizedName && existingSeriesSet.has(normalizedName));

  const candidates = useMemo(() => {
    if (!modal) return [];
    return activeBooks
      .filter((b) => modal.mode !== 'add' || normalizeSeriesName(b.series) !== modal.seriesName)
      .filter(bookMatchesQuery(search))
      .sort((a, b) => {
        const aHas = a.series ? 1 : 0;
        const bHas = b.series ? 1 : 0;
        if (aHas !== bHas) return aHas - bHas;
        return a.title.localeCompare(b.title, 'zh-CN');
      });
  }, [activeBooks, modal, search]);

  const startIndex = useMemo(
    () => (normalizedName ? getNextSeriesIndex(allBooks, normalizedName) : 1),
    [allBooks, normalizedName]
  );

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSubmit = () => {
    if (!modal || !normalizedName || selectedIds.length === 0) return;
    const start = getNextSeriesIndex(allBooks, normalizedName);
    const updates = selectedIds.map((id, offset) => ({
      id,
      patch: { series: normalizedName, seriesIndex: start + offset },
    }));
    const isAdd = modal.mode === 'add' || targetExists;
    onBatchUpdateBooks(
      updates,
      isAdd
        ? `已将 ${updates.length} 本书加入「${normalizedName}」`
        : `已创建系列「${normalizedName}」（${updates.length} 卷）`
    );
    onClose();
    onSubmitted(normalizedName);
  };

  return (
    <dialog
      ref={dialogRef}
      className="series-modal"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      {modal && (
        <div className="series-modal-inner">
          <div className="series-modal-header">
            <div>
              <h3 className="series-modal-title">
                {modal.mode === 'create' ? '新建系列合集' : `添加书籍到「${modal.seriesName}」`}
              </h3>
              <p className="series-modal-sub">
                {modal.mode === 'create'
                  ? `按勾选顺序自动分配卷号（从 #${startIndex} 开始），创建后可随时微调顺序。`
                  : `所选书籍将追加到该系列末尾（从 #${startIndex} 开始）。`}
              </p>
            </div>
            <button
              type="button"
              className="icon-btn series-close-btn"
              onClick={onClose}
              aria-label="关闭"
            >
              <X size={16} />
            </button>
          </div>

          {modal.mode === 'create' && (
            <div className="series-modal-field">
              <label className="series-modal-label" htmlFor="new-series-name-input">
                系列名称
              </label>
              <input
                id="new-series-name-input"
                className="sm-name-input"
                value={seriesNameDraft}
                onChange={(e) => setSeriesNameDraft(e.target.value)}
                placeholder="例如：中土世界、三体三部曲、科幻经典..."
                autoFocus
              />
              {targetExists && (
                <div className="series-modal-hint">
                  已存在同名系列「{normalizedName}」，所选书籍将直接追加到该系列中。
                </div>
              )}
            </div>
          )}

          <div className="series-picker-search">
            <Search size={14} color="var(--ui-text-secondary)" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="筛选：书名（可用拼音）、作者或系列"
            />
          </div>

          <div className="series-picker-list">
            {candidates.length === 0 ? (
              <div className="series-picker-empty">没有符合条件的可选书籍。</div>
            ) : (
              candidates.map((book) => {
                const selIdx = selectedIds.indexOf(book.id);
                const checked = selIdx >= 0;
                return (
                  <button
                    key={book.id}
                    type="button"
                    className={`series-picker-item ${checked ? 'selected' : ''}`}
                    onClick={() => toggleSelect(book.id)}
                  >
                    <span className={`series-picker-check ${checked ? 'checked' : ''}`}>
                      {checked ? `#${startIndex + selIdx}` : ''}
                    </span>
                    <div className="series-picker-thumb">
                      <BookCover book={book} compact showBadge={false} showProgress={false} />
                    </div>
                    <div className="series-picker-info">
                      <div className="series-picker-title">{book.title}</div>
                      <div className="series-picker-sub">
                        {book.author}
                        {book.series ? ` · 当前属于：${book.series}${formatSeriesIndex(book.seriesIndex) ? ` ${formatSeriesIndex(book.seriesIndex)}` : ''}` : ' · 单本'}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          <div className="series-modal-footer">
            <span className="series-modal-count">已选 {selectedIds.length} 本</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn btn-secondary" onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!normalizedName || selectedIds.length === 0}
                onClick={handleSubmit}
              >
                {modal.mode === 'create' && !targetExists
                  ? `创建系列 (${selectedIds.length})`
                  : `加入系列 (${selectedIds.length})`}
              </button>
            </div>
          </div>
        </div>
      )}
    </dialog>
  );
};

/* =================== DISSOLVE SERIES CONFIRMATION MODAL =================== */
interface SeriesDissolveModalProps {
  seriesName: string | null;
  allBooks: Book[];
  onClose: () => void;
  onDissolved: (seriesName: string) => void;
  onBatchUpdateBooks: (updates: Array<{ id: string; patch: Partial<Book> }>, toast?: string) => void;
}

export const SeriesDissolveModal: React.FC<SeriesDissolveModalProps> = ({
  seriesName,
  allBooks,
  onClose,
  onDissolved,
  onBatchUpdateBooks,
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);

  const seriesBooks = useMemo(
    () =>
      seriesName
        ? allBooks.filter((b) => !b.trashedAt && normalizeSeriesName(b.series) === seriesName)
        : [],
    [allBooks, seriesName]
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (seriesName && !dialog.open) dialog.showModal();
    if (!seriesName && dialog.open) dialog.close();
  }, [seriesName]);

  useEscapeHandler(onClose, seriesName !== null, 60);

  const handleConfirm = () => {
    if (!seriesName) return;
    onBatchUpdateBooks(
      seriesBooks.map((b) => ({
        id: b.id,
        patch: { series: undefined, seriesIndex: undefined },
      })),
      `已解散系列「${seriesName}」（藏书已保留）`
    );
    onClose();
    onDissolved(seriesName);
  };

  return (
    <dialog
      ref={dialogRef}
      className="trash-confirm"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      {seriesName && (
        <>
          <h3 className="section-title">解散系列「{seriesName}」？</h3>
          <p>
            将取消这 {seriesBooks.length} 本书的系列归属和卷号，不会删除书库中的任何电子书或阅读进度。
          </p>
          <div className="trash-book-actions">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              取消
            </button>
            <button type="button" className="btn btn-danger" onClick={handleConfirm}>
              确认解散
            </button>
          </div>
        </>
      )}
    </dialog>
  );
};
