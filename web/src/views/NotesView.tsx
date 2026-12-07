import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  BookText,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Edit3,
  FilePlus2,
  Highlighter,
  RefreshCw,
  Search,
  Sparkles,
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
  ReadingLocation,
} from '../types';
import type { NotesViewMode } from '../navigation';
import { BookCover } from '../components/BookCover';
import { NoteEditorForm } from '../components/NoteEditorForm';
import {
  collectAllNoteTags,
  formatNoteRelativeDate,
  formatSingleHighlightMarkdown,
  getHighlightColorSpec,
  groupBookAnnotationsByChapter,
  HIGHLIGHT_COLORS,
  noteTimestamp,
} from '../utils/noteHelpers';
import { NoteMarkdown } from '../utils/noteMarkdown';
import { copyTextToClipboard, type BookExportBundle } from '../utils/noteExport';
import { buildTocTree } from '../utils/tocTree';
import { getCachedBookToc } from '../utils/foliateAdapter';

interface NotesViewProps {
  books: Book[];
  highlights: Highlight[];
  bookNotes: BookNote[];
  initialView?: NotesViewMode;
  initialBookId?: string;
  initialTag?: string;
  initialQuery?: string;
  onSyncRoute?: (params: { view?: NotesViewMode; bookId?: string; tag?: string; q?: string }) => void;
  onOpenBook: (bookId: string) => void;
  onOpenReader: (bookId: string, location?: ReadingLocation) => void;
  onUpdateHighlight: (bookId: string, id: string, patch: HighlightPatchPayload) => void;
  onDeleteHighlight: (bookId: string, id: string) => void;
  onCreateBookNote: (bookId: string, payload: BookNoteCreatePayload) => void;
  onUpdateBookNote: (bookId: string, id: string, patch: BookNotePatchPayload) => void;
  onDeleteBookNote: (bookId: string, id: string) => void;
  onOpenExport: (title: string, bundles: BookExportBundle[]) => void;
  onNotify?: (msg: string) => void;
}

type HubFilterKind = 'all' | 'annotated' | 'free' | 'pinned';
type BookListSort = 'recent' | 'count';

export const NotesView: React.FC<NotesViewProps> = ({
  books,
  highlights,
  bookNotes,
  initialView = 'books',
  initialBookId,
  initialTag,
  initialQuery = '',
  onSyncRoute,
  onOpenBook,
  onOpenReader,
  onUpdateHighlight,
  onDeleteHighlight,
  onCreateBookNote,
  onUpdateBookNote,
  onDeleteBookNote,
  onOpenExport,
  onNotify,
}) => {
  const [viewMode, setViewMode] = useState<NotesViewMode>(initialView);
  const [selectedBookId, setSelectedBookId] = useState<string | null>(initialBookId ?? null);
  const [query, setQuery] = useState(initialQuery);
  const [kindFilter, setKindFilter] = useState<HubFilterKind>('all');
  const [colorFilter, setColorFilter] = useState<HighlightColor | null>(null);
  const [tagFilter, setTagFilter] = useState<string | null>(initialTag ?? null);
  const [bookSort, setBookSort] = useState<BookListSort>('recent');

  const [reviewCollapsed, setReviewCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('folio.notesReviewCollapsed') === '1';
    } catch {
      return false;
    }
  });
  const [reviewSeed, setReviewSeed] = useState<number>(() => Math.floor(Math.random() * 10000));

  const [editingHlId, setEditingHlId] = useState<string | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingSummaryBookId, setEditingSummaryBookId] = useState<string | null>(null);
  const [creatingNoteBookId, setCreatingNoteBookId] = useState<string | null>(null);

  useEffect(() => {
    setViewMode(initialView);
  }, [initialView]);

  useEffect(() => {
    if (initialBookId !== undefined) setSelectedBookId(initialBookId || null);
  }, [initialBookId]);

  useEffect(() => {
    if (initialTag !== undefined) setTagFilter(initialTag || null);
  }, [initialTag]);

  const bookMap = useMemo(() => new Map(books.map((b) => [b.id, b])), [books]);

  // Only consider notes/highlights belonging to visible (non-trashed, current-scope) books
  const scopedHighlights = useMemo(
    () => highlights.filter((h) => bookMap.has(h.bookId)),
    [highlights, bookMap]
  );
  const scopedBookNotes = useMemo(
    () => bookNotes.filter((n) => bookMap.has(n.bookId)),
    [bookNotes, bookMap]
  );

  const allTagsWithCounts = useMemo(
    () => collectAllNoteTags(scopedHighlights, scopedBookNotes),
    [scopedHighlights, scopedBookNotes]
  );
  const suggestedTags = useMemo(() => allTagsWithCounts.map((t) => t.tag), [allTagsWithCounts]);

  // Global stats
  const stats = useMemo(() => {
    const bookIds = new Set<string>();
    let pinnedCount = 0;
    for (const h of scopedHighlights) {
      bookIds.add(h.bookId);
      if (h.pinned) pinnedCount++;
    }
    for (const n of scopedBookNotes) {
      bookIds.add(n.bookId);
      if (n.pinned) pinnedCount++;
    }
    return {
      booksCount: bookIds.size,
      highlightsCount: scopedHighlights.length,
      freeNotesCount: scopedBookNotes.length,
      pinnedCount,
    };
  }, [scopedHighlights, scopedBookNotes]);

  // Serendipitous Review candidate pool (prefer pinned + annotated, fallback to all highlights)
  const reviewPool = useMemo(() => {
    const preferred = scopedHighlights.filter((h) => h.pinned || Boolean(h.note?.trim()));
    return preferred.length > 0 ? preferred : scopedHighlights;
  }, [scopedHighlights]);

  const reviewItem = useMemo(() => {
    if (reviewPool.length === 0) return null;
    const idx = Math.abs(reviewSeed) % reviewPool.length;
    const hl = reviewPool[idx];
    const book = bookMap.get(hl.bookId);
    if (!book) return null;
    return { hl, book };
  }, [reviewPool, reviewSeed, bookMap]);

  const toggleReviewCollapsed = () => {
    setReviewCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('folio.notesReviewCollapsed', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

  // Apply search & facet filters
  const filteredHighlights = useMemo(() => {
    if (kindFilter === 'free') return [];
    const q = query.trim().toLowerCase();
    return scopedHighlights.filter((hl) => {
      if (kindFilter === 'annotated' && !hl.note?.trim()) return false;
      if (kindFilter === 'pinned' && !hl.pinned) return false;
      if (colorFilter && hl.color !== colorFilter) return false;
      if (tagFilter && !hl.tags.includes(tagFilter)) return false;
      if (q) {
        const b = bookMap.get(hl.bookId);
        const hay = `${hl.text}\n${hl.note ?? ''}\n${hl.chapterTitle}\n${hl.tags.join(' ')}\n${b?.title ?? ''}\n${b?.author ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [scopedHighlights, kindFilter, colorFilter, tagFilter, query, bookMap]);

  const filteredBookNotes = useMemo(() => {
    if (kindFilter === 'annotated' || colorFilter) return [];
    const q = query.trim().toLowerCase();
    return scopedBookNotes.filter((note) => {
      if (kindFilter === 'pinned' && !note.pinned) return false;
      if (tagFilter && !note.tags.includes(tagFilter)) return false;
      if (q) {
        const b = bookMap.get(note.bookId);
        const hay = `${note.title ?? ''}\n${note.content}\n${note.chapterTitle ?? ''}\n${note.tags.join(' ')}\n${b?.title ?? ''}\n${b?.author ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [scopedBookNotes, kindFilter, colorFilter, tagFilter, query, bookMap]);

  // Group filtered items by book for dual-pane archive
  const annotatedBooks = useMemo(() => {
    const map = new Map<
      string,
      {
        book: Book;
        highlights: Highlight[];
        bookNotes: BookNote[];
        latestTs: string;
        totalCount: number;
      }
    >();
    const ensure = (bookId: string) => {
      let entry = map.get(bookId);
      if (!entry) {
        const b = bookMap.get(bookId);
        if (!b) return null;
        entry = { book: b, highlights: [], bookNotes: [], latestTs: '', totalCount: 0 };
        map.set(bookId, entry);
      }
      return entry;
    };
    for (const h of filteredHighlights) {
      const entry = ensure(h.bookId);
      if (!entry) continue;
      entry.highlights.push(h);
      entry.totalCount++;
      const ts = noteTimestamp(h);
      if (ts > entry.latestTs) entry.latestTs = ts;
    }
    for (const n of filteredBookNotes) {
      const entry = ensure(n.bookId);
      if (!entry) continue;
      entry.bookNotes.push(n);
      entry.totalCount++;
      const ts = noteTimestamp(n);
      if (ts > entry.latestTs) entry.latestTs = ts;
    }
    const list = Array.from(map.values());
    list.sort((a, b) => {
      if (bookSort === 'count' && b.totalCount !== a.totalCount) {
        return b.totalCount - a.totalCount;
      }
      return b.latestTs.localeCompare(a.latestTs);
    });
    return list;
  }, [filteredHighlights, filteredBookNotes, bookMap, bookSort]);

  const activeBookArchive = useMemo(() => {
    if (annotatedBooks.length === 0) return null;
    if (selectedBookId) {
      const found = annotatedBooks.find((x) => x.book.id === selectedBookId);
      if (found) return found;
    }
    return annotatedBooks[0];
  }, [annotatedBooks, selectedBookId]);

  const activeBookTocTree = useMemo(() => {
    if (!activeBookArchive) return undefined;
    const cached = getCachedBookToc(activeBookArchive.book);
    if (cached && cached.length > 0) return buildTocTree(cached);
    if (activeBookArchive.book.toc && activeBookArchive.book.toc.length > 0) {
      return buildTocTree(activeBookArchive.book.toc);
    }
    return undefined;
  }, [activeBookArchive]);

  const activeBookSummary = useMemo(
    () => activeBookArchive?.bookNotes.find((n) => n.kind === 'book') ?? null,
    [activeBookArchive]
  );

  const activeBookGroups = useMemo(() => {
    if (!activeBookArchive) return [];
    const chNotes = activeBookArchive.bookNotes.filter((n) => n.kind !== 'book');
    return groupBookAnnotationsByChapter(activeBookArchive.highlights, chNotes, activeBookTocTree);
  }, [activeBookArchive, activeBookTocTree]);

  // Unified chronological stream across all books
  const streamFeed = useMemo(() => {
    const items: Array<
      | { entryType: 'highlight'; book: Book; item: Highlight; ts: string }
      | { entryType: 'note'; book: Book; item: BookNote; ts: string }
    > = [];
    for (const h of filteredHighlights) {
      const book = bookMap.get(h.bookId);
      if (book) items.push({ entryType: 'highlight', book, item: h, ts: noteTimestamp(h) });
    }
    for (const n of filteredBookNotes) {
      const book = bookMap.get(n.bookId);
      if (book) items.push({ entryType: 'note', book, item: n, ts: noteTimestamp(n) });
    }
    items.sort((a, b) => b.ts.localeCompare(a.ts));
    return items;
  }, [filteredHighlights, filteredBookNotes, bookMap]);

  const switchViewMode = (mode: NotesViewMode) => {
    setViewMode(mode);
    onSyncRoute?.({
      view: mode,
      bookId: mode === 'books' ? (selectedBookId ?? undefined) : undefined,
      tag: tagFilter ?? undefined,
      q: query.trim() || undefined,
    });
  };

  const selectArchiveBook = (bookId: string) => {
    setSelectedBookId(bookId);
    setEditingSummaryBookId(null);
    setCreatingNoteBookId(null);
    onSyncRoute?.({
      view: 'books',
      bookId,
      tag: tagFilter ?? undefined,
      q: query.trim() || undefined,
    });
  };

  const toggleTagFilter = (tag: string | null) => {
    const next = tagFilter === tag ? null : tag;
    setTagFilter(next);
    onSyncRoute?.({
      view: viewMode,
      bookId: viewMode === 'books' ? (selectedBookId ?? undefined) : undefined,
      tag: next ?? undefined,
      q: query.trim() || undefined,
    });
  };

  const handleExportAllFiltered = () => {
    const bundles: BookExportBundle[] = annotatedBooks.map((entry) => ({
      book: entry.book,
      highlights: entry.highlights,
      bookNotes: entry.bookNotes,
    }));
    onOpenExport(
      bundles.length === 1 ? `导出《${bundles[0].book.title}》笔记` : `批量导出 ${bundles.length} 本书笔记`,
      bundles
    );
  };

  const handleExportSingleBook = (entry: (typeof annotatedBooks)[number]) => {
    onOpenExport(`导出《${entry.book.title}》笔记`, [
      {
        book: entry.book,
        highlights: entry.highlights,
        bookNotes: entry.bookNotes,
      },
    ]);
  };

  const renderHighlightCard = (book: Book, hl: Highlight, showBookHeader: boolean) => {
    const spec = getHighlightColorSpec(hl.color);
    const isEditing = editingHlId === hl.id;
    return (
      <article key={hl.id} className={`detail-note-card ${hl.pinned ? 'is-pinned' : ''}`}>
        {showBookHeader && (
          <div className="notes-stream-book-head">
            <button
              type="button"
              className="notes-stream-book-link"
              onClick={() => onOpenBook(book.id)}
            >
              <span className="notes-stream-book-title">《{book.title}》</span>
              <span className="notes-stream-book-author">{book.author}</span>
            </button>
          </div>
        )}
        <div className="detail-note-card-head">
          <div className="detail-note-card-loc">
            {showBookHeader && (
              <span className="detail-note-ch-name">{hl.chapterTitle || `第 ${hl.chapterIndex + 1} 节`}</span>
            )}
            {hl.style !== 'highlight' && (
              <span className="detail-note-style-pill">
                {hl.style === 'underline' ? '下划线' : '波浪线'}
              </span>
            )}
            <span className="detail-note-meta-muted">
              {hl.percent && hl.percent > 0 ? `${hl.percent.toFixed(1)}%` : `P.${hl.pageNumber}`}
              {' · '}
              {formatNoteRelativeDate(noteTimestamp(hl))}
            </span>
          </div>
          <div className="detail-note-card-actions">
            <button
              type="button"
              className="detail-note-act-btn"
              onClick={() => onOpenReader(book.id, { chapterIndex: hl.chapterIndex, cfi: hl.cfi })}
              title="回到原文位置"
            >
              <BookOpen size={12} /> 原文
            </button>
            <button
              type="button"
              className={`detail-note-act-btn ${hl.pinned ? 'is-pinned' : ''}`}
              onClick={() => onUpdateHighlight(book.id, hl.id, { pinned: !hl.pinned })}
              title={hl.pinned ? '取消精选' : '星标精选'}
            >
              <Star size={12} fill={hl.pinned ? 'currentColor' : 'none'} />
            </button>
            <button
              type="button"
              className="detail-note-act-btn"
              onClick={() => {
                void copyTextToClipboard(formatSingleHighlightMarkdown(hl, book)).then((ok) => {
                  if (ok) onNotify?.('已复制划线与笔记');
                });
              }}
              title="复制 Markdown"
            >
              <Copy size={12} />
            </button>
            <button
              type="button"
              className="detail-note-act-btn"
              onClick={() => {
                setEditingNoteId(null);
                setEditingHlId(hl.id);
              }}
              title="编辑"
            >
              <Edit3 size={12} />
            </button>
            <button
              type="button"
              className="detail-note-act-btn is-danger"
              onClick={() => onDeleteHighlight(book.id, hl.id)}
              title="删除"
            >
              <Trash2 size={12} />
            </button>
          </div>
        </div>

        <blockquote className="detail-note-quote" style={{ borderLeftColor: spec.stripe }}>
          {hl.text}
        </blockquote>

        {isEditing ? (
          <div style={{ marginTop: 10 }}>
            <NoteEditorForm
              mode="highlight"
              allowEmptyContent
              initialContent={hl.note ?? ''}
              initialColor={hl.color}
              initialStyle={hl.style}
              initialTags={hl.tags}
              initialPinned={Boolean(hl.pinned)}
              suggestedTags={suggestedTags}
              onSubmit={(vals) => {
                onUpdateHighlight(book.id, hl.id, {
                  note: vals.content,
                  color: vals.color,
                  style: vals.style,
                  tags: vals.tags,
                  pinned: vals.pinned,
                });
                setEditingHlId(null);
              }}
              onCancel={() => setEditingHlId(null)}
            />
          </div>
        ) : (
          <>
            {hl.note && <NoteMarkdown text={hl.note} className="detail-note-md" />}
            {hl.tags.length > 0 && (
              <div className="detail-note-tags">
                {hl.tags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className={`note-tag-chip ${tagFilter === tag ? 'active' : ''}`}
                    onClick={() => toggleTagFilter(tag)}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </article>
    );
  };

  const renderFreeNoteCard = (book: Book, note: BookNote, showBookHeader: boolean) => {
    const isEditing = editingNoteId === note.id;
    return (
      <article key={note.id} className={`detail-note-card is-free-note ${note.pinned ? 'is-pinned' : ''}`}>
        {showBookHeader && (
          <div className="notes-stream-book-head">
            <button
              type="button"
              className="notes-stream-book-link"
              onClick={() => onOpenBook(book.id)}
            >
              <span className="notes-stream-book-title">《{book.title}》</span>
              <span className="notes-stream-book-author">{book.author}</span>
            </button>
          </div>
        )}
        <div className="detail-note-card-head">
          <div className="detail-note-card-loc">
            <span className="ab-free-note-badge">
              {note.kind === 'book' ? '整书总结' : '章节随笔'}
            </span>
            {note.kind !== 'book' && note.chapterTitle && (
              <span className="detail-note-ch-name">{note.chapterTitle}</span>
            )}
            <span className="detail-note-meta-muted">
              {formatNoteRelativeDate(noteTimestamp(note))}
            </span>
          </div>
          <div className="detail-note-card-actions">
            <button
              type="button"
              className="detail-note-act-btn"
              onClick={() =>
                onOpenReader(
                  book.id,
                  note.kind === 'book' ? undefined : { chapterIndex: note.chapterIndex }
                )
              }
              title="前往阅读"
            >
              <BookOpen size={12} /> {note.kind === 'book' ? '阅读' : '本章'}
            </button>
            <button
              type="button"
              className={`detail-note-act-btn ${note.pinned ? 'is-pinned' : ''}`}
              onClick={() => onUpdateBookNote(book.id, note.id, { pinned: !note.pinned })}
              title={note.pinned ? '取消精选' : '星标精选'}
            >
              <Star size={12} fill={note.pinned ? 'currentColor' : 'none'} />
            </button>
            <button
              type="button"
              className="detail-note-act-btn"
              onClick={() => {
                setEditingHlId(null);
                setEditingNoteId(note.id);
              }}
              title="编辑"
            >
              <Edit3 size={12} />
            </button>
            <button
              type="button"
              className="detail-note-act-btn is-danger"
              onClick={() => onDeleteBookNote(book.id, note.id)}
              title="删除"
            >
              <Trash2 size={12} />
            </button>
          </div>
        </div>

        {isEditing ? (
          <div style={{ marginTop: 10 }}>
            <NoteEditorForm
              mode="book-note"
              initialTitle={note.title ?? ''}
              initialContent={note.content}
              initialTags={note.tags}
              initialPinned={Boolean(note.pinned)}
              suggestedTags={suggestedTags}
              onSubmit={(vals) => {
                onUpdateBookNote(book.id, note.id, {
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
            {note.title && <div className="detail-free-note-title">{note.title}</div>}
            <NoteMarkdown text={note.content} className="detail-note-md" />
            {note.tags.length > 0 && (
              <div className="detail-note-tags">
                {note.tags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className={`note-tag-chip ${tagFilter === tag ? 'active' : ''}`}
                    onClick={() => toggleTagFilter(tag)}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </article>
    );
  };

  const hasAnyNotesInLibrary = stats.highlightsCount + stats.freeNotesCount > 0;

  return (
    <div className="page-container notes-hub-page">
      {/* Header */}
      <div className="notes-hub-header">
        <div>
          <h1 className="page-title">读书笔记</h1>
          <p className="notes-hub-stats">
            {hasAnyNotesInLibrary
              ? `${stats.booksCount} 本书 · ${stats.highlightsCount} 条划线 · ${stats.freeNotesCount} 条自由笔记${
                  stats.pinnedCount > 0 ? ` · ${stats.pinnedCount} 条精选` : ''
                }`
              : '沉淀每一句触动与阅读思考，支持按书归档、标签检索与 Markdown 导出。'}
          </p>
        </div>

        <div className="notes-hub-header-actions">
          <div className="segmented">
            <button
              type="button"
              className={viewMode === 'books' ? 'active' : ''}
              onClick={() => switchViewMode('books')}
            >
              按书归档
            </button>
            <button
              type="button"
              className={viewMode === 'stream' ? 'active' : ''}
              onClick={() => switchViewMode('stream')}
            >
              全部笔记
            </button>
          </div>

          {annotatedBooks.length > 0 && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleExportAllFiltered}
            >
              <Download size={14} /> 导出笔记
            </button>
          )}
        </div>
      </div>

      {/* Whisper-quiet Serendipitous Review card */}
      {reviewItem && (
        <section className={`notes-review-card ${reviewCollapsed ? 'is-collapsed' : ''}`}>
          <div className="notes-review-head">
            <button
              type="button"
              className="notes-review-title-btn"
              onClick={toggleReviewCollapsed}
            >
              <Sparkles size={14} color="var(--ui-accent)" />
              <span>温故拾遗</span>
              <span className="notes-review-book-pill">《{reviewItem.book.title}》</span>
              {reviewCollapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
            </button>
            {!reviewCollapsed && (
              <div className="notes-review-tools">
                {reviewPool.length > 1 && (
                  <button
                    type="button"
                    className="detail-note-act-btn"
                    onClick={() =>
                      setReviewSeed((s) => s + 1 + Math.floor(Math.random() * Math.max(1, reviewPool.length - 1)))
                    }
                  >
                    <RefreshCw size={12} /> 换一条
                  </button>
                )}
                <button
                  type="button"
                  className="detail-note-act-btn"
                  onClick={() =>
                    onOpenReader(reviewItem.book.id, {
                      chapterIndex: reviewItem.hl.chapterIndex,
                      cfi: reviewItem.hl.cfi,
                    })
                  }
                >
                  <BookOpen size={12} /> 回到原文
                </button>
              </div>
            )}
          </div>
          {!reviewCollapsed && (
            <div className="notes-review-body">
              <blockquote
                className="notes-review-quote"
                style={{ borderLeftColor: getHighlightColorSpec(reviewItem.hl.color).stripe }}
              >
                {reviewItem.hl.text}
              </blockquote>
              {reviewItem.hl.note && (
                <NoteMarkdown text={reviewItem.hl.note} className="notes-review-note" />
              )}
            </div>
          )}
        </section>
      )}

      {/* Search & Multi-Facet Filter Bar */}
      {hasAnyNotesInLibrary && (
        <div className="notes-hub-filter-bar">
          <div className="notes-hub-filter-row">
            <div className="detail-toc-search notes-hub-search">
              <Search size={14} className="detail-toc-search-ico" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="跨书搜索摘录、批注、书名或标签…"
                aria-label="跨书搜索读书笔记"
              />
              {query && (
                <button
                  type="button"
                  className="detail-toc-search-clear"
                  onClick={() => setQuery('')}
                  aria-label="清空搜索"
                >
                  <X size={12} />
                </button>
              )}
            </div>

            <div className="pill-group">
              {(
                [
                  ['all', '全部'],
                  ['annotated', '仅批注'],
                  ['free', '随笔与总结'],
                  ['pinned', '星标精选'],
                ] as [HubFilterKind, string][]
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  className={`filter-pill ${kindFilter === k ? 'active' : ''}`}
                  onClick={() => setKindFilter(k)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="detail-notes-colors">
              <button
                type="button"
                className={`notes-export-color-all ${colorFilter === null ? 'active' : ''}`}
                onClick={() => setColorFilter(null)}
              >
                全色
              </button>
              {HIGHLIGHT_COLORS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`note-color-dot ${colorFilter === c.id ? 'active' : ''}`}
                  style={{ background: c.swatch }}
                  title={`按${c.label}筛选`}
                  onClick={() => setColorFilter((cur) => (cur === c.id ? null : c.id))}
                >
                  {colorFilter === c.id && <Check size={10} strokeWidth={3} color="#1D1D1F" />}
                </button>
              ))}
            </div>
          </div>

          {allTagsWithCounts.length > 0 && (
            <div className="notes-hub-tag-strip">
              <button
                type="button"
                className={`note-tag-chip ${tagFilter === null ? 'active' : ''}`}
                onClick={() => toggleTagFilter(null)}
              >
                全部标签
              </button>
              {allTagsWithCounts.slice(0, 24).map(({ tag, count }) => (
                <button
                  key={tag}
                  type="button"
                  className={`note-tag-chip ${tagFilter === tag ? 'active' : ''}`}
                  onClick={() => toggleTagFilter(tag)}
                >
                  #{tag} <span className="note-tag-count">{count}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Main Content */}
      {!hasAnyNotesInLibrary ? (
        <div className="notes-hub-empty">
          <div className="notes-hub-empty-icon">
            <Highlighter size={26} />
          </div>
          <h3>还没有任何划线或读书笔记</h3>
          <p>打开任意 EPUB / MOBI / AZW3 / TXT / MD 书籍，选中文字即可高亮或记批注，也可以在书籍详情页写下整书读后感。</p>
        </div>
      ) : annotatedBooks.length === 0 ? (
        <div className="notes-hub-empty">
          <h3>当前筛选条件没有匹配项</h3>
          <p>试试调整关键词、颜色或标签筛选。</p>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ marginTop: 12 }}
            onClick={() => {
              setQuery('');
              setKindFilter('all');
              setColorFilter(null);
              toggleTagFilter(null);
            }}
          >
            重置所有筛选
          </button>
        </div>
      ) : viewMode === 'books' && activeBookArchive ? (
        <div className="notes-dual-pane">
          {/* Left Book List */}
          <aside className="notes-book-list-pane">
            <div className="notes-book-list-head">
              <span>已记笔记书籍 ({annotatedBooks.length})</span>
              <div className="notes-book-sort-seg">
                <button
                  type="button"
                  className={bookSort === 'recent' ? 'active' : ''}
                  onClick={() => setBookSort('recent')}
                >
                  最近
                </button>
                <button
                  type="button"
                  className={bookSort === 'count' ? 'active' : ''}
                  onClick={() => setBookSort('count')}
                >
                  最多
                </button>
              </div>
            </div>

            <div className="notes-book-list">
              {annotatedBooks.map((entry) => {
                const isSelected = entry.book.id === activeBookArchive.book.id;
                return (
                  <button
                    key={entry.book.id}
                    type="button"
                    className={`notes-book-row ${isSelected ? 'active' : ''}`}
                    onClick={() => selectArchiveBook(entry.book.id)}
                  >
                    <div className="notes-book-row-cover">
                      <BookCover book={entry.book} compact showProgress={false} />
                    </div>
                    <div className="notes-book-row-info">
                      <div className="notes-book-row-title">{entry.book.title}</div>
                      <div className="notes-book-row-author">{entry.book.author}</div>
                      <div className="notes-book-row-meta">
                        <span>{entry.highlights.length} 划线</span>
                        {entry.bookNotes.length > 0 && <span>· {entry.bookNotes.length} 笔记</span>}
                        <span>· {formatNoteRelativeDate(entry.latestTs)}</span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right Selected Book Detail */}
          <div className="notes-book-detail-pane">
            <div className="notes-selected-book-banner">
              <div className="notes-selected-book-left">
                <button
                  type="button"
                  className="notes-selected-cover-btn"
                  onClick={() => onOpenBook(activeBookArchive.book.id)}
                >
                  <BookCover book={activeBookArchive.book} compact showProgress={false} />
                </button>
                <div className="notes-selected-meta">
                  <button
                    type="button"
                    className="notes-selected-title"
                    onClick={() => onOpenBook(activeBookArchive.book.id)}
                  >
                    {activeBookArchive.book.title}
                  </button>
                  <div className="notes-selected-sub">
                    {activeBookArchive.book.author} · {activeBookArchive.highlights.length} 条划线 ·{' '}
                    {activeBookArchive.bookNotes.length} 条自由笔记
                  </div>
                </div>
              </div>

              <div className="notes-selected-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ padding: '6px 10px', fontSize: 12.5 }}
                  onClick={() => onOpenReader(activeBookArchive.book.id)}
                >
                  <BookOpen size={13} /> 继续阅读
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ padding: '6px 10px', fontSize: 12.5 }}
                  onClick={() =>
                    setCreatingNoteBookId((cur) =>
                      cur === activeBookArchive.book.id ? null : activeBookArchive.book.id
                    )
                  }
                >
                  <FilePlus2 size={13} /> 写笔记
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ padding: '6px 10px', fontSize: 12.5 }}
                  onClick={() => handleExportSingleBook(activeBookArchive)}
                >
                  <Download size={13} /> 导出本书
                </button>
              </div>
            </div>

            {/* Book Summary Card inside Archive */}
            <div className="detail-summary-card">
              <div className="detail-summary-head">
                <div className="detail-summary-title-group">
                  <BookText size={15} color="var(--ui-accent)" />
                  <span>整书总结 / 读后感</span>
                </div>
                {editingSummaryBookId !== activeBookArchive.book.id && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ padding: '4px 10px', fontSize: 12 }}
                    onClick={() => setEditingSummaryBookId(activeBookArchive.book.id)}
                  >
                    <Edit3 size={12} /> {activeBookSummary ? '编辑' : '撰写总结'}
                  </button>
                )}
              </div>
              {editingSummaryBookId === activeBookArchive.book.id ? (
                <div style={{ marginTop: 10 }}>
                  <NoteEditorForm
                    mode="book-note"
                    initialTitle={activeBookSummary?.title ?? ''}
                    initialContent={activeBookSummary?.content ?? ''}
                    initialTags={activeBookSummary?.tags ?? []}
                    initialPinned={Boolean(activeBookSummary?.pinned)}
                    titlePlaceholder="总结标题（可选）"
                    placeholder="写下整本书的阅读总结或书评…"
                    suggestedTags={suggestedTags}
                    onSubmit={(vals) => {
                      if (activeBookSummary) {
                        onUpdateBookNote(activeBookArchive.book.id, activeBookSummary.id, {
                          title: vals.title ?? '',
                          content: vals.content,
                          tags: vals.tags,
                          pinned: vals.pinned,
                        });
                      } else {
                        onCreateBookNote(activeBookArchive.book.id, {
                          kind: 'book',
                          title: vals.title,
                          content: vals.content,
                          tags: vals.tags,
                          pinned: vals.pinned,
                        });
                      }
                      setEditingSummaryBookId(null);
                    }}
                    onCancel={() => setEditingSummaryBookId(null)}
                  />
                </div>
              ) : activeBookSummary ? (
                <div className="detail-summary-body">
                  {activeBookSummary.title && (
                    <div className="detail-summary-note-title">{activeBookSummary.title}</div>
                  )}
                  <NoteMarkdown text={activeBookSummary.content} />
                </div>
              ) : (
                <p className="detail-summary-placeholder">
                  暂无整书总结，点击右上角「撰写总结」开始记录。
                </p>
              )}
            </div>

            {creatingNoteBookId === activeBookArchive.book.id && (
              <div className="detail-note-composer">
                <div className="detail-note-composer-head">
                  <span>为《{activeBookArchive.book.title}》写章节随笔</span>
                </div>
                <NoteEditorForm
                  mode="book-note"
                  titlePlaceholder="随笔标题（可选）"
                  placeholder="记下你的想法（支持 Markdown）…"
                  suggestedTags={suggestedTags}
                  onSubmit={(vals) => {
                    onCreateBookNote(activeBookArchive.book.id, {
                      kind: 'chapter',
                      chapterIndex: activeBookArchive.book.currentChapterIndex || 0,
                      chapterTitle:
                        activeBookArchive.book.currentChapterTitle ||
                        `第 ${(activeBookArchive.book.currentChapterIndex || 0) + 1} 节`,
                      title: vals.title,
                      content: vals.content,
                      tags: vals.tags,
                      pinned: vals.pinned,
                    });
                    setCreatingNoteBookId(null);
                  }}
                  onCancel={() => setCreatingNoteBookId(null)}
                />
              </div>
            )}

            {/* Chapter-grouped annotations */}
            <div className="detail-notes-groups">
              {activeBookGroups.map((grp) => (
                <div key={grp.chapterIndex} className="detail-notes-ch-section">
                  <div className="detail-notes-ch-heading">
                    <span>
                      {grp.volume && (
                        <span className="detail-toc-vol-tag" style={{ marginRight: 6 }}>
                          {grp.volume.shortLabel}
                        </span>
                      )}
                      {grp.chapterTitle}
                    </span>
                    <span className="detail-notes-ch-count">{grp.entries.length} 条</span>
                  </div>
                  <div className="detail-notes-card-list">
                    {grp.entries.map((entry) =>
                      entry.entryType === 'highlight'
                        ? renderHighlightCard(activeBookArchive.book, entry.item, false)
                        : renderFreeNoteCard(activeBookArchive.book, entry.item, false)
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        /* Stream Mode */
        <div className="notes-stream-list">
          {streamFeed.map((entry) =>
            entry.entryType === 'highlight'
              ? renderHighlightCard(entry.book, entry.item, true)
              : renderFreeNoteCard(entry.book, entry.item, true)
          )}
        </div>
      )}
    </div>
  );
};
