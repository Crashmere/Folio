import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  BookText,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  Edit3,
  FilePlus2,
  PanelRight,
  PanelRightClose,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Book,
  BookNote,
  BookNoteCreatePayload,
  BookNotePatchPayload,
  Highlight,
  HighlightColor,
  HighlightPatchPayload,
} from '../types';
import { findVolumeForSpine, type TocTreeModel, type VolumeInfo } from '../utils/tocTree';
import {
  formatNoteRelativeDate,
  formatSingleHighlightMarkdown,
  getHighlightColorSpec,
  groupBookAnnotationsByChapter,
  HIGHLIGHT_COLORS,
  noteTimestamp,
} from '../utils/noteHelpers';
import { NoteMarkdown } from '../utils/noteMarkdown';
import { copyTextToClipboard } from '../utils/noteExport';
import { NoteEditorForm } from './NoteEditorForm';

type PanelFilterKind = 'all' | 'annotated' | 'free' | 'pinned';
type PanelSortMode = 'location' | 'recent';

interface ReaderNotesPanelProps {
  book: Book;
  tocTree: TocTreeModel;
  activeVolume: VolumeInfo | null;
  currentChapterIndex: number;
  currentChapterTitle: string;
  highlights: Highlight[];
  bookNotes: BookNote[];
  suggestedTags: string[];
  docked: boolean;
  canDock: boolean;
  onToggleDock: () => void;
  onClose: () => void;
  onJumpToHighlight: (hl: Highlight) => void;
  onJumpToChapter: (chapterIndex: number) => void;
  onUpdateHighlight: (id: string, patch: HighlightPatchPayload) => void;
  onDeleteHighlight: (id: string) => void;
  onCreateBookNote: (payload: BookNoteCreatePayload) => void;
  onUpdateBookNote: (id: string, patch: BookNotePatchPayload) => void;
  onDeleteBookNote: (id: string) => void;
  onOpenExport: () => void;
  onNotify?: (msg: string) => void;
}

export const ReaderNotesPanel: React.FC<ReaderNotesPanelProps> = ({
  book,
  tocTree,
  activeVolume,
  currentChapterIndex,
  currentChapterTitle,
  highlights,
  bookNotes,
  suggestedTags,
  docked,
  canDock,
  onToggleDock,
  onClose,
  onJumpToHighlight,
  onJumpToChapter,
  onUpdateHighlight,
  onDeleteHighlight,
  onCreateBookNote,
  onUpdateBookNote,
  onDeleteBookNote,
  onOpenExport,
  onNotify,
}) => {
  const [scope, setScope] = useState<'all' | 'volume'>('all');
  const [filterKind, setFilterKind] = useState<PanelFilterKind>('all');
  const [filterColor, setFilterColor] = useState<HighlightColor | null>(null);
  const [filterTag, setFilterTag] = useState<string | null>(null);
  const [sortMode, setSortMode] = useState<PanelSortMode>('location');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [editingSummary, setEditingSummary] = useState(false);
  const [creatingChapterNote, setCreatingChapterNote] = useState(false);
  const [editingHighlightId, setEditingHighlightId] = useState<string | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [expandedQuotes, setExpandedQuotes] = useState<Set<string>>(() => new Set());
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const bookSummaryNote = useMemo(
    () => bookNotes.find((n) => n.kind === 'book') ?? null,
    [bookNotes]
  );
  const chapterNotes = useMemo(
    () => bookNotes.filter((n) => n.kind !== 'book'),
    [bookNotes]
  );

  const totalCount = highlights.length + bookNotes.length;
  const listTotalCount = highlights.length + chapterNotes.length;

  const filteredHighlights = useMemo(() => {
    if (filterKind === 'free') return [];
    const q = searchQuery.trim().toLowerCase();
    return highlights.filter((hl) => {
      if (scope === 'volume' && activeVolume) {
        if (findVolumeForSpine(tocTree, hl.chapterIndex)?.pos !== activeVolume.pos) return false;
      }
      if (filterKind === 'annotated' && !hl.note?.trim()) return false;
      if (filterKind === 'pinned' && !hl.pinned) return false;
      if (filterColor && hl.color !== filterColor) return false;
      if (filterTag && !hl.tags.includes(filterTag)) return false;
      if (q) {
        const hay = `${hl.text}\n${hl.note ?? ''}\n${hl.chapterTitle}\n${hl.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [highlights, scope, activeVolume, tocTree, filterKind, filterColor, filterTag, searchQuery]);

  const filteredChapterNotes = useMemo(() => {
    if (filterKind === 'annotated' || filterColor) return [];
    const q = searchQuery.trim().toLowerCase();
    return chapterNotes.filter((note) => {
      if (scope === 'volume' && activeVolume) {
        if (findVolumeForSpine(tocTree, note.chapterIndex)?.pos !== activeVolume.pos) return false;
      }
      if (filterKind === 'pinned' && !note.pinned) return false;
      if (filterTag && !note.tags.includes(filterTag)) return false;
      if (q) {
        const hay = `${note.title ?? ''}\n${note.content}\n${note.chapterTitle ?? ''}\n${note.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [chapterNotes, scope, activeVolume, tocTree, filterKind, filterColor, filterTag, searchQuery]);

  const chapterGroups = useMemo(
    () => groupBookAnnotationsByChapter(filteredHighlights, filteredChapterNotes, tocTree),
    [filteredHighlights, filteredChapterNotes, tocTree]
  );

  const recentFeed = useMemo(() => {
    const items: Array<
      | { entryType: 'highlight'; item: Highlight; ts: string }
      | { entryType: 'note'; item: BookNote; ts: string }
    > = [
      ...filteredHighlights.map((item) => ({
        entryType: 'highlight' as const,
        item,
        ts: noteTimestamp(item),
      })),
      ...filteredChapterNotes.map((item) => ({
        entryType: 'note' as const,
        item,
        ts: noteTimestamp(item),
      })),
    ];
    items.sort((a, b) => b.ts.localeCompare(a.ts));
    return items;
  }, [filteredHighlights, filteredChapterNotes]);

  const toggleQuoteExpand = (id: string) => {
    setExpandedQuotes((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderHighlightCard = (hl: Highlight, showChapterMeta: boolean) => {
    const colorSpec = getHighlightColorSpec(hl.color);
    const isEditing = editingHighlightId === hl.id;
    const isLong = hl.text.length > 130;
    const expanded = expandedQuotes.has(hl.id);
    const hlVol = showChapterMeta && tocTree.hasVolumes ? findVolumeForSpine(tocTree, hl.chapterIndex) : null;

    return (
      <div
        key={hl.id}
        className={`ab-note-item ${hl.pinned ? 'is-pinned' : ''}`}
        onClick={() => {
          if (!isEditing) onJumpToHighlight(hl);
        }}
      >
        {showChapterMeta && (
          <div className="ab-note-head">
            <span className="ab-note-ch">
              {hlVol && scope === 'all' ? `${hlVol.shortLabel} · ` : ''}
              {hl.chapterTitle || `第 ${hl.chapterIndex + 1} 节`}
            </span>
            <span className="ab-note-page">
              {hl.percent && hl.percent > 0 ? `${hl.percent.toFixed(1)}%` : `P.${hl.pageNumber}`}
            </span>
          </div>
        )}

        <div
          className={`ab-note-quote ${!expanded && isLong ? 'is-clamped' : ''} ${
            hl.style === 'underline' ? 'is-style-underline' : hl.style === 'squiggly' ? 'is-style-squiggly' : ''
          }`}
          style={{ borderLeftColor: colorSpec.stripe }}
        >
          {hl.text}
        </div>
        {isLong && (
          <button
            type="button"
            className="ab-note-expand-btn"
            onClick={(e) => {
              e.stopPropagation();
              toggleQuoteExpand(hl.id);
            }}
          >
            {expanded ? '收起原文' : '展开全文'}
          </button>
        )}

        {isEditing ? (
          <div style={{ marginTop: 8 }}>
            <NoteEditorForm
              mode="highlight"
              compact
              allowEmptyContent
              initialContent={hl.note ?? ''}
              initialColor={hl.color}
              initialStyle={hl.style}
              initialTags={hl.tags}
              initialPinned={Boolean(hl.pinned)}
              suggestedTags={suggestedTags}
              onSubmit={(vals) => {
                onUpdateHighlight(hl.id, {
                  note: vals.content,
                  color: vals.color,
                  style: vals.style,
                  tags: vals.tags,
                  pinned: vals.pinned,
                });
                setEditingHighlightId(null);
              }}
              onCancel={() => setEditingHighlightId(null)}
            />
          </div>
        ) : (
          <>
            {hl.note && <NoteMarkdown text={hl.note} className="ab-note-body" />}
            {hl.tags.length > 0 && (
              <div className="ab-note-tags" onClick={(e) => e.stopPropagation()}>
                {hl.tags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className={`note-tag-chip ${filterTag === tag ? 'active' : ''}`}
                    onClick={() => setFilterTag((cur) => (cur === tag ? null : tag))}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            )}
            <div className="ab-note-actions" onClick={(e) => e.stopPropagation()}>
              <span className="ab-note-meta-left">
                {formatNoteRelativeDate(noteTimestamp(hl))}
                {!showChapterMeta && hl.percent && hl.percent > 0 ? ` · ${hl.percent.toFixed(1)}%` : ''}
              </span>
              <div className="ab-note-action-btns">
                <button
                  type="button"
                  className={hl.pinned ? 'is-pinned' : ''}
                  title={hl.pinned ? '取消精选' : '星标精选'}
                  onClick={() => onUpdateHighlight(hl.id, { pinned: !hl.pinned })}
                >
                  <Star size={12} fill={hl.pinned ? 'currentColor' : 'none'} />
                </button>
                <button
                  type="button"
                  title="复制为 Markdown"
                  onClick={() => {
                    void copyTextToClipboard(formatSingleHighlightMarkdown(hl, book)).then((ok) => {
                      if (ok) onNotify?.('已复制划线与笔记');
                    });
                  }}
                >
                  <Copy size={12} />
                </button>
                <button
                  type="button"
                  title={hl.note ? '编辑笔记' : '添加笔记'}
                  onClick={() => {
                    setEditingNoteId(null);
                    setEditingHighlightId(hl.id);
                  }}
                >
                  <Edit3 size={12} />
                </button>
                <button
                  type="button"
                  className="danger"
                  title="删除"
                  onClick={() => onDeleteHighlight(hl.id)}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    );
  };

  const renderChapterNoteCard = (note: BookNote, showChapterMeta: boolean) => {
    const isEditing = editingNoteId === note.id;
    const vol = showChapterMeta && tocTree.hasVolumes ? findVolumeForSpine(tocTree, note.chapterIndex) : null;
    return (
      <div
        key={note.id}
        className={`ab-note-item ab-free-note-item ${note.pinned ? 'is-pinned' : ''}`}
        onClick={() => {
          if (!isEditing) onJumpToChapter(note.chapterIndex);
        }}
      >
        <div className="ab-note-head">
          <span className="ab-note-ch">
            <span className="ab-free-note-badge">随笔</span>
            {showChapterMeta && (
              <>
                {vol && scope === 'all' ? `${vol.shortLabel} · ` : ''}
                {note.chapterTitle || `第 ${note.chapterIndex + 1} 节`}
              </>
            )}
          </span>
          {note.pinned && <Star size={11} fill="currentColor" color="#EAB308" />}
        </div>

        {isEditing ? (
          <div style={{ marginTop: 6 }}>
            <NoteEditorForm
              mode="book-note"
              compact
              initialTitle={note.title ?? ''}
              initialContent={note.content}
              initialTags={note.tags}
              initialPinned={Boolean(note.pinned)}
              suggestedTags={suggestedTags}
              onSubmit={(vals) => {
                onUpdateBookNote(note.id, {
                  title: vals.title ?? '',
                  content: vals.content,
                  tags: vals.tags,
                  pinned: vals.pinned,
                });
                setEditingNoteId(null);
              }}
              onCancel={() => setEditingNoteId(null)}
            />
          </div>
        ) : (
          <>
            {note.title && <div className="ab-free-note-title">{note.title}</div>}
            <NoteMarkdown text={note.content} className="ab-note-body" />
            {note.tags.length > 0 && (
              <div className="ab-note-tags" onClick={(e) => e.stopPropagation()}>
                {note.tags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className={`note-tag-chip ${filterTag === tag ? 'active' : ''}`}
                    onClick={() => setFilterTag((cur) => (cur === tag ? null : tag))}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            )}
            <div className="ab-note-actions" onClick={(e) => e.stopPropagation()}>
              <span className="ab-note-meta-left">{formatNoteRelativeDate(noteTimestamp(note))}</span>
              <div className="ab-note-action-btns">
                <button
                  type="button"
                  className={note.pinned ? 'is-pinned' : ''}
                  title={note.pinned ? '取消精选' : '星标精选'}
                  onClick={() => onUpdateBookNote(note.id, { pinned: !note.pinned })}
                >
                  <Star size={12} fill={note.pinned ? 'currentColor' : 'none'} />
                </button>
                <button
                  type="button"
                  title="编辑随笔"
                  onClick={() => {
                    setEditingHighlightId(null);
                    setEditingNoteId(note.id);
                  }}
                >
                  <Edit3 size={12} />
                </button>
                <button
                  type="button"
                  className="danger"
                  title="删除"
                  onClick={() => onDeleteBookNote(note.id)}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    );
  };

  const hasResults = sortMode === 'location' ? chapterGroups.length > 0 : recentFeed.length > 0;

  return (
    <div className={`ab-notes-panel-inner ${docked ? 'is-docked' : ''}`}>
      {/* Header */}
      <div className="ab-popover-header ab-notes-panel-header">
        <div className="ab-notes-header-title">
          <span>笔记与划线</span>
          {totalCount > 0 && <span className="ab-notes-count">{totalCount}</span>}
        </div>
        <div className="ab-notes-header-tools">
          <button
            type="button"
            className={`ab-toc-icon-btn ${searchOpen || searchQuery ? 'is-active' : ''}`}
            title="搜索本书笔记"
            aria-label="搜索本书笔记"
            onClick={() => setSearchOpen((v) => !v)}
          >
            <Search size={13} />
          </button>
          <button
            type="button"
            className={`ab-toc-icon-btn ${creatingChapterNote ? 'is-active' : ''}`}
            title="写本章随笔"
            aria-label="写本章随笔"
            onClick={() => {
              setCreatingChapterNote((v) => {
                const next = !v;
                if (next) {
                  scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
                }
                return next;
              });
            }}
          >
            <FilePlus2 size={13} />
          </button>
          {totalCount > 0 && (
            <button
              type="button"
              className="ab-toc-icon-btn"
              title="导出本书笔记"
              aria-label="导出本书笔记"
              onClick={onOpenExport}
            >
              <Download size={13} />
            </button>
          )}
          {canDock && (
            <button
              type="button"
              className={`ab-toc-icon-btn ${docked ? 'is-active' : ''}`}
              title={docked ? '切回浮层模式' : '固定为右侧伴读栏'}
              aria-label={docked ? '切回浮层模式' : '固定为右侧伴读栏'}
              onClick={onToggleDock}
            >
              {docked ? <PanelRightClose size={13} /> : <PanelRight size={13} />}
            </button>
          )}
          {docked && (
            <button
              type="button"
              className="ab-toc-icon-btn"
              title="关闭伴读栏"
              aria-label="关闭伴读栏"
              onClick={onClose}
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Search bar */}
      {(searchOpen || searchQuery) && (
        <div className="ab-toc-filter-wrap">
          <Search size={13} className="ab-search-ico" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜摘录、批注或标签…"
            autoFocus={searchOpen}
          />
          {searchQuery && (
            <button
              type="button"
              className="ab-search-clear"
              onClick={() => setSearchQuery('')}
              aria-label="清空搜索"
            >
              ×
            </button>
          )}
        </div>
      )}

      {/* Filter & Sort toolbar */}
      {listTotalCount > 0 && (
        <div className="ab-notes-toolbar">
          <div className="ab-notes-filter-row">
            {tocTree.hasVolumes && activeVolume && (
              <div className="ab-mini-seg">
                <button
                  type="button"
                  className={scope === 'all' ? 'active' : ''}
                  onClick={() => setScope('all')}
                >
                  全部
                </button>
                <button
                  type="button"
                  className={scope === 'volume' ? 'active' : ''}
                  onClick={() => setScope('volume')}
                >
                  本卷
                </button>
              </div>
            )}

            <div className="ab-notes-kind-pills">
              {(
                [
                  ['all', '全部'],
                  ['annotated', '批注'],
                  ['free', '随笔'],
                  ['pinned', '精选'],
                ] as [PanelFilterKind, string][]
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  className={`ab-search-scope-pill ${filterKind === k ? 'active' : ''}`}
                  onClick={() => setFilterKind(k)}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="ab-notes-sort-btn"
              title={sortMode === 'location' ? '当前按书内先后顺序，点击切换按最近时间' : '当前按最近时间，点击切换按书内顺序'}
              onClick={() => setSortMode((m) => (m === 'location' ? 'recent' : 'location'))}
            >
              <ArrowUpDown size={11} />
              <span>{sortMode === 'location' ? '位置' : '最新'}</span>
            </button>
          </div>

          <div className="ab-notes-color-bar">
            <button
              type="button"
              className={`ab-color-filter-all ${filterColor === null ? 'active' : ''}`}
              onClick={() => setFilterColor(null)}
            >
              全色
            </button>
            {HIGHLIGHT_COLORS.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`ab-color-filter-dot ${filterColor === c.id ? 'active' : ''}`}
                style={{ background: c.swatch }}
                title={`按${c.label}筛选`}
                onClick={() => setFilterColor((cur) => (cur === c.id ? null : c.id))}
              />
            ))}
            {filterTag && (
              <button
                type="button"
                className="note-tag-chip active"
                style={{ marginLeft: 'auto' }}
                onClick={() => setFilterTag(null)}
              >
                #{filterTag} ×
              </button>
            )}
          </div>
        </div>
      )}

      {/* Unified scrollable body: Book Summary + Chapter Composer + Notes list */}
      <div className="ab-popover-scroll ab-notes-scroll" ref={scrollRef}>
        {/* Collapsible Book Summary strip */}
        <div className={`ab-book-summary-strip ${summaryExpanded ? 'is-expanded' : ''}`}>
          <button
            type="button"
            className="ab-book-summary-toggle"
            onClick={() => {
              if (!bookSummaryNote && !summaryExpanded) {
                setSummaryExpanded(true);
                setEditingSummary(true);
              } else {
                setSummaryExpanded((v) => !v);
              }
            }}
          >
            <span className="ab-book-summary-toggle-left">
              {summaryExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <BookText size={13} />
              <span>整书总结 / 读后感</span>
            </span>
            <span className="ab-book-summary-hint">
              {bookSummaryNote ? (summaryExpanded ? '收起' : '查看') : '+ 撰写'}
            </span>
          </button>

          {summaryExpanded && (
            <div className="ab-book-summary-body">
              {editingSummary ? (
                <NoteEditorForm
                  mode="book-note"
                  compact
                  rows={6}
                  initialTitle={bookSummaryNote?.title ?? ''}
                  initialContent={bookSummaryNote?.content ?? ''}
                  initialTags={bookSummaryNote?.tags ?? []}
                  initialPinned={Boolean(bookSummaryNote?.pinned)}
                  titlePlaceholder="总结标题（可选，如 读后感）"
                  placeholder="记录全书脉络、核心观点或完读感想（支持 Markdown）…"
                  suggestedTags={suggestedTags}
                  onSubmit={(vals) => {
                    if (bookSummaryNote) {
                      onUpdateBookNote(bookSummaryNote.id, {
                        title: vals.title ?? '',
                        content: vals.content,
                        tags: vals.tags,
                        pinned: vals.pinned,
                      });
                    } else {
                      onCreateBookNote({
                        kind: 'book',
                        title: vals.title,
                        content: vals.content,
                        tags: vals.tags,
                        pinned: vals.pinned,
                      });
                    }
                    setEditingSummary(false);
                  }}
                  onCancel={() => {
                    setEditingSummary(false);
                    if (!bookSummaryNote) setSummaryExpanded(false);
                  }}
                />
              ) : bookSummaryNote ? (
                <div>
                  {bookSummaryNote.title && (
                    <div className="ab-free-note-title">{bookSummaryNote.title}</div>
                  )}
                  <NoteMarkdown text={bookSummaryNote.content} className="ab-note-body" />
                  {bookSummaryNote.tags.length > 0 && (
                    <div className="ab-note-tags">
                      {bookSummaryNote.tags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          className={`note-tag-chip ${filterTag === tag ? 'active' : ''}`}
                          onClick={() => setFilterTag((cur) => (cur === tag ? null : tag))}
                        >
                          #{tag}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="ab-note-actions">
                    <span className="ab-note-meta-left">
                      {formatNoteRelativeDate(bookSummaryNote.updatedAt)}
                    </span>
                    <div className="ab-note-action-btns">
                      <button
                        type="button"
                        className={bookSummaryNote.pinned ? 'is-pinned' : ''}
                        title={bookSummaryNote.pinned ? '取消精选' : '星标精选'}
                        onClick={() =>
                          onUpdateBookNote(bookSummaryNote.id, { pinned: !bookSummaryNote.pinned })
                        }
                      >
                        <Star size={12} fill={bookSummaryNote.pinned ? 'currentColor' : 'none'} />
                      </button>
                      <button
                        type="button"
                        title="复制总结内容"
                        onClick={() => {
                          const md = bookSummaryNote.title
                            ? `### ${bookSummaryNote.title}\n\n${bookSummaryNote.content}`
                            : bookSummaryNote.content;
                          void copyTextToClipboard(md).then((ok) => {
                            if (ok) onNotify?.('已复制整书总结');
                          });
                        }}
                      >
                        <Copy size={12} />
                      </button>
                      <button type="button" onClick={() => setEditingSummary(true)} title="编辑">
                        <Edit3 size={12} />
                      </button>
                      <button
                        type="button"
                        className="danger"
                        onClick={() => onDeleteBookNote(bookSummaryNote.id)}
                        title="删除"
                      >
                        <Trash2 size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setSummaryExpanded(false)}
                        title="收起整书总结"
                      >
                        <ChevronUp size={13} />
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </div>

        {/* Inline Chapter Note Composer */}
        {creatingChapterNote && (
          <div className="ab-notes-composer-box">
            <div className="ab-notes-composer-label">
              写本章随笔 · {currentChapterTitle || `第 ${currentChapterIndex + 1} 节`}
            </div>
            <NoteEditorForm
              mode="book-note"
              compact
              rows={5}
              titlePlaceholder="随笔标题（可选）"
              placeholder="记下当前章节的想法、疑问或人物关系…"
              suggestedTags={suggestedTags}
              onSubmit={(vals) => {
                onCreateBookNote({
                  kind: 'chapter',
                  chapterIndex: currentChapterIndex,
                  chapterTitle: currentChapterTitle || `第 ${currentChapterIndex + 1} 节`,
                  title: vals.title,
                  content: vals.content,
                  tags: vals.tags,
                  pinned: vals.pinned,
                });
                setCreatingChapterNote(false);
              }}
              onCancel={() => setCreatingChapterNote(false)}
            />
          </div>
        )}

        {!hasResults ? (
          listTotalCount === 0 && bookSummaryNote ? (
            <div className="ab-notes-subtle-hint">
              尚无正文划线或章节随笔，选中文字即可高亮批注，或点上方「+」写本章随笔。
            </div>
          ) : (
            <div className="ab-empty-popover">
              <div className="ab-empty-title">
                {listTotalCount === 0 ? '尚无划线或笔记' : '当前筛选无匹配项'}
              </div>
              <div className="ab-empty-sub">
                {listTotalCount === 0
                  ? '在正文中选中任意文字即可高亮或记笔记，也可点上方「+」直接写本章随笔。'
                  : '尝试切换筛选条件或清空搜索关键词。'}
              </div>
            </div>
          )
        ) : sortMode === 'location' ? (
          <div className="ab-notes-grouped">
            {chapterGroups.map((grp) => (
              <div key={grp.chapterIndex} className="ab-notes-ch-group">
                <div className="ab-notes-ch-header">
                  <span className="ab-notes-ch-title">
                    {grp.volume && scope === 'all' ? `${grp.volume.shortLabel} · ` : ''}
                    {grp.chapterTitle}
                  </span>
                  <span className="ab-notes-ch-count">{grp.entries.length}</span>
                </div>
                <div className="ab-notes-list">
                  {grp.entries.map((entry) =>
                    entry.entryType === 'highlight'
                      ? renderHighlightCard(entry.item, false)
                      : renderChapterNoteCard(entry.item, false)
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="ab-notes-list">
            {recentFeed.map((entry) =>
              entry.entryType === 'highlight'
                ? renderHighlightCard(entry.item, true)
                : renderChapterNoteCard(entry.item, true)
            )}
          </div>
        )}
      </div>
    </div>
  );
};
