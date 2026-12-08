import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUp,
  ArrowUpDown,
  BookOpen,
  BookText,
  Bookmark as BookmarkIcon,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Crosshair,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FilePlus2,
  FileText,
  ImagePlus,
  Layers,
  RefreshCw,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  Book,
  Bookmark,
  BookNote,
  BookNoteCreatePayload,
  BookNotePatchPayload,
  Highlight,
  HighlightColor,
  HighlightPatchPayload,
  ReadingLocation,
  ShelfStatus,
  TocItem,
  VisibilityScope,
} from '../types';
import { BookCover } from '../components/BookCover';
import { NoteEditorForm } from '../components/NoteEditorForm';
import { getBookDownloadUrl, getEpubEntryUrl } from '../api';
import { formatBytes, formatDuration, formatWordCount, shelfStatusLabel } from '../utils/format';
import {
  cacheBookToc,
  getCachedBookToc,
  hasEnrichedBookToc,
  loadBookToc,
  prefetchEpubInit,
} from '../utils/foliateAdapter';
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
import {
  buildTocTree,
  computeVolumeProgress,
  findActiveTocPos,
  findChapterByNumber,
  findVolumeForPos,
  findVolumeForSpine,
  formatBookStructureLabel,
  formatPrecisePercent,
  getAncestorPositions,
  type TocNode,
  type VolumeInfo,
} from '../utils/tocTree';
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
import type { BookDetailTab } from '../navigation';

interface BookDetailViewProps {
  book: Book;
  scope: VisibilityScope;
  allBooks: Book[];
  bookmarks: Bookmark[];
  highlights: Highlight[];
  bookNotes: BookNote[];
  allNoteTags: string[];
  activeTab: BookDetailTab;
  onSelectTab: (tab: BookDetailTab) => void;
  backLabel?: string;
  onBack: () => void;
  onOpenBook: (bookId: string) => void;
  onOpenSeries: (seriesName: string) => void;
  onOpenReader: (location?: ReadingLocation) => void;
  onUpdateBook: (bookId: string, patch: Partial<Book>, toast?: string) => void;
  onUploadCover: (bookId: string, file: File) => void;
  onReindexToc: (bookId: string) => Promise<Book | null>;
  onTrashBook: (bookId: string) => void;
  onUpdateHighlight: (id: string, patch: HighlightPatchPayload) => void;
  onDeleteHighlight: (id: string) => void;
  onCreateBookNote: (payload: BookNoteCreatePayload) => void;
  onUpdateBookNote: (id: string, patch: BookNotePatchPayload) => void;
  onDeleteBookNote: (id: string) => void;
  onOpenExport: () => void;
  onNotify?: (msg: string) => void;
}

interface MetadataDraft {
  title: string;
  author: string;
  series: string;
  seriesIndex: string;
  description: string;
  tags: string;
  hidden: boolean;
}

const TOC_BUCKET_SIZE = 100;
const VOL_SUB_BUCKET_SIZE = 100;

export const BookDetailView: React.FC<BookDetailViewProps> = ({
  book,
  scope,
  allBooks,
  bookmarks,
  highlights,
  bookNotes,
  allNoteTags,
  activeTab,
  onSelectTab,
  backLabel = '返回书库',
  onBack,
  onOpenBook,
  onOpenSeries,
  onOpenReader,
  onUpdateBook,
  onUploadCover,
  onReindexToc,
  onTrashBook,
  onUpdateHighlight,
  onDeleteHighlight,
  onCreateBookNote,
  onUpdateBookNote,
  onDeleteBookNote,
  onOpenExport,
  onNotify,
}) => {
  const [draft, setDraft] = useState<MetadataDraft | null>(null);
  const [confirmUnread, setConfirmUnread] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const coverInputRef = useRef<HTMLInputElement | null>(null);
  const unreadDialogRef = useRef<HTMLDialogElement | null>(null);
  const seriesListRef = useRef<HTMLDivElement | null>(null);
  const activeSeriesItemRef = useRef<HTMLButtonElement | null>(null);
  const volumeStripRef = useRef<HTMLDivElement | null>(null);
  const activeVolumeCardRef = useRef<HTMLButtonElement | null>(null);
  const detailSectionRef = useRef<HTMLElement | null>(null);
  const tabsBarRef = useRef<HTMLDivElement | null>(null);
  const activeTocItemRef = useRef<HTMLButtonElement | null>(null);
  const locateTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setConfirmUnread(false);
  }, [book.id]);

  useEffect(() => {
    const dialog = unreadDialogRef.current;
    if (!dialog) return;
    if (confirmUnread && !dialog.open) dialog.showModal();
    if (!confirmUnread && dialog.open) dialog.close();
  }, [confirmUnread]);

  useEscapeHandler(() => {
    setConfirmUnread(false);
  }, confirmUnread, 60);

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

  const [tocItems, setTocItems] = useState<TocItem[]>(() => getCachedBookToc(book) ?? []);
  const [tocLoading, setTocLoading] = useState(
    () => getCachedBookToc(book) === null && book.format !== 'pdf' && Boolean(book.localFile ?? book.epubUrl)
  );
  const [tocError, setTocError] = useState(false);

  const tocTree = useMemo(() => buildTocTree(tocItems), [tocItems]);

  const activeTocPos = useMemo(
    () => findActiveTocPos(tocTree, book.currentChapterIndex, undefined, book.currentChapterTitle),
    [tocTree, book.currentChapterIndex, book.currentChapterTitle]
  );

  const activeVolume = useMemo(
    () => (book.progressPercent > 0 ? findVolumeForPos(tocTree, activeTocPos) : null),
    [tocTree, activeTocPos, book.progressPercent]
  );

  const [tocBucket, setTocBucket] = useState(() =>
    Math.max(0, Math.floor(Math.max(0, activeTocPos) / TOC_BUCKET_SIZE))
  );
  const [tocQuery, setTocQuery] = useState('');
  const [tocReversed, setTocReversed] = useState(false);
  const [expandedNodes, setExpandedNodes] = useState<Set<number>>(() => new Set());
  const [volSubBuckets, setVolSubBuckets] = useState<Record<number, number>>({});
  const [pulsingVolPos, setPulsingVolPos] = useState<number | null>(null);
  const [pendingLocateActive, setPendingLocateActive] = useState(false);
  const [locatingActive, setLocatingActive] = useState(false);
  const [locatePulseSeq, setLocatePulseSeq] = useState(0);
  const [bookmarkScope, setBookmarkScope] = useState<'all' | 'volume'>('all');
  const [notesQuery, setNotesQuery] = useState('');
  const [notesKindFilter, setNotesKindFilter] = useState<'all' | 'annotated' | 'free' | 'pinned'>('all');
  const [notesColorFilter, setNotesColorFilter] = useState<HighlightColor | null>(null);
  const [notesTagFilter, setNotesTagFilter] = useState<string | null>(null);
  const [notesSort, setNotesSort] = useState<'location' | 'recent'>('location');
  const [editingSummary, setEditingSummary] = useState(false);
  const [creatingChapterNote, setCreatingChapterNote] = useState(false);
  const [newNoteChapterIdx, setNewNoteChapterIdx] = useState<number>(book.currentChapterIndex || 0);
  const [editingHlId, setEditingHlId] = useState<string | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);

  useEffect(() => {
    const cached = getCachedBookToc(book);
    if (cached) {
      setTocItems(cached);
      setTocLoading(false);
      setTocError(false);
      if (hasEnrichedBookToc(book)) {
        return;
      }
    }
    if (book.format === 'pdf' || !(book.localFile ?? book.epubUrl)) {
      if (!cached) setTocItems([]);
      setTocLoading(false);
      setTocError(false);
      return;
    }

    let cancelled = false;
    const ctrl = new AbortController();
    if (!cached) {
      setTocItems([]);
      setTocLoading(true);
    }
    setTocError(false);
    void loadBookToc(book, scope, ctrl.signal)
      .then((items) => {
        if (cancelled) return;
        setTocItems(items);
        setTocLoading(false);
      })
      .catch((err) => {
        if (cancelled || ctrl.signal.aborted) return;
        console.warn('Could not load book TOC for detail view', err);
        if (!cached) setTocError(true);
        setTocLoading(false);
      });
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [book.id, book.sha256, book.epubUrl, book.localFile, book.format, book.chapters.length, book.toc, scope]);

  // Warm the EPUB init bundle and reader engine chunks once per book while inspecting the detail page.
  useEffect(() => {
    prefetchEpubInit(book);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id, book.sha256, book.format, book.epubUrl, book.localFile]);

  // Initialize expanded volumes & intra-volume sub-buckets when book or TOC loads
  useEffect(() => {
    setTocQuery('');
    setTocReversed(false);
    setBookmarkScope('all');
    if (!tocTree.hasNested) {
      setExpandedNodes(new Set());
      setVolSubBuckets({});
      setTocBucket(Math.max(0, Math.floor(Math.max(0, activeTocPos) / TOC_BUCKET_SIZE)));
      return;
    }

    const nextExpanded = new Set<number>();
    if (tocTree.unwrappedRootPos >= 0) {
      nextExpanded.add(tocTree.unwrappedRootPos);
    }

    const initialSubBuckets: Record<number, number> = {};
    if (book.progressPercent > 0 && activeTocPos >= 0) {
      const ancestors = getAncestorPositions(tocTree, activeTocPos);
      for (const ap of ancestors) nextExpanded.add(ap);
      if (tocTree.nodes[activeTocPos]?.isParent) {
        nextExpanded.add(activeTocPos);
      }
      // Compute sub-bucket for direct parent if it has > 100 children
      const parentPos = tocTree.nodes[activeTocPos]?.parentPos ?? -1;
      if (parentPos >= 0) {
        const parentNode = tocTree.nodes[parentPos];
        if (parentNode && parentNode.children.length > VOL_SUB_BUCKET_SIZE) {
          const childIdx = parentNode.children.findIndex((c) => c.pos === activeTocPos);
          if (childIdx >= 0) {
            initialSubBuckets[parentPos] = Math.floor(childIdx / VOL_SUB_BUCKET_SIZE);
          }
        }
      }
    } else if (tocTree.volumes.length > 0) {
      nextExpanded.add(tocTree.volumes[0].pos);
    } else {
      const firstParent = tocTree.roots.find((r) => r.isParent);
      if (firstParent) nextExpanded.add(firstParent.pos);
    }

    setExpandedNodes(nextExpanded);
    setVolSubBuckets(initialSubBuckets);
  }, [book.id, tocItems.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const shortSha = book.sha256 ? book.sha256.slice(0, 12) : undefined;
  const effectiveVolumeCount = tocTree.hasVolumes ? tocTree.volumes.length : (book.volumeCount ?? 0);
  const effectiveChapterCount =
    tocItems.length > 0 ? tocTree.totalChapters : (book.chapterCount || book.tocCount || 0);
  const structureLabel = formatBookStructureLabel(
    effectiveVolumeCount,
    effectiveChapterCount,
    book.tocCount
  );
  const preciseProgressLabel = formatPrecisePercent(
    book.progressExact,
    book.progressPercent,
    book.wordCount
  );

  const hasActiveToc = activeTocPos >= 0 && book.progressPercent > 0;

  // Flat-mode pagination (only used for flat books with > 100 chapters)
  const orderedFlatToc = useMemo(
    () => (tocReversed ? [...tocTree.nodes].reverse() : tocTree.nodes),
    [tocTree.nodes, tocReversed]
  );
  const bucketCount = Math.ceil(orderedFlatToc.length / TOC_BUCKET_SIZE);
  const safeBucket = Math.max(0, Math.min(Math.max(0, bucketCount - 1), tocBucket));
  const visibleFlatNodes =
    orderedFlatToc.length > TOC_BUCKET_SIZE
      ? orderedFlatToc.slice(safeBucket * TOC_BUCKET_SIZE, (safeBucket + 1) * TOC_BUCKET_SIZE)
      : orderedFlatToc;

  // TOC filter & chapter-number quick jump
  const tocSearchResult = useMemo(() => {
    const q = tocQuery.trim();
    if (!q) return null;
    const lower = q.toLowerCase();
    const numericMatch = /^\d+$/.test(q) ? findChapterByNumber(tocTree, Number(q)) : null;
    const matches: TocNode[] = [];
    for (const node of tocTree.nodes) {
      if (node.item.title.toLowerCase().includes(lower)) {
        matches.push(node);
      }
    }
    const ordered = tocReversed ? [...matches].reverse() : matches;
    return {
      query: q,
      numericMatch,
      total: ordered.length,
      items: ordered.slice(0, 150),
    };
  }, [tocQuery, tocTree, tocReversed]);

  // All parent node positions (for expand/collapse all)
  const allParentPositions = useMemo(
    () => tocTree.nodes.filter((n) => n.isParent).map((n) => n.pos),
    [tocTree.nodes]
  );
  const allExpanded =
    allParentPositions.length > 0 && allParentPositions.every((pos) => expandedNodes.has(pos));

  // Finished volumes count for Volume Overview Strip summary
  const volumeProgressMap = useMemo(() => {
    const map = new Map<number, ReturnType<typeof computeVolumeProgress>>();
    for (const vol of tocTree.volumes) {
      map.set(vol.pos, computeVolumeProgress(vol, activeTocPos, book.progressPercent, book.shelfStatus));
    }
    return map;
  }, [tocTree.volumes, activeTocPos, book.progressPercent, book.shelfStatus]);

  const finishedVolumeCount = useMemo(() => {
    let count = 0;
    for (const vp of volumeProgressMap.values()) {
      if (vp.status === 'finished') count++;
    }
    return count;
  }, [volumeProgressMap]);

  // Bookmarks filtered by scope
  const filteredBookmarks = useMemo(() => {
    if (bookmarkScope !== 'volume' || !activeVolume) return bookmarks;
    return bookmarks.filter((bm) => {
      const vol = findVolumeForSpine(tocTree, bm.chapterIndex);
      return vol?.pos === activeVolume.pos;
    });
  }, [bookmarks, bookmarkScope, activeVolume, tocTree]);

  // Notes & highlights filtering / grouping for detail view
  const totalNotesCount = highlights.length + bookNotes.length;
  const bookSummaryNote = useMemo(
    () => bookNotes.find((n) => n.kind === 'book') ?? null,
    [bookNotes]
  );
  const chapterFreeNotes = useMemo(
    () => bookNotes.filter((n) => n.kind !== 'book'),
    [bookNotes]
  );

  const filteredDetailHighlights = useMemo(() => {
    if (notesKindFilter === 'free') return [];
    const q = notesQuery.trim().toLowerCase();
    return highlights.filter((hl) => {
      if (notesKindFilter === 'annotated' && !hl.note?.trim()) return false;
      if (notesKindFilter === 'pinned' && !hl.pinned) return false;
      if (notesColorFilter && hl.color !== notesColorFilter) return false;
      if (notesTagFilter && !hl.tags.includes(notesTagFilter)) return false;
      if (q) {
        const hay = `${hl.text}\n${hl.note ?? ''}\n${hl.chapterTitle}\n${hl.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [highlights, notesKindFilter, notesColorFilter, notesTagFilter, notesQuery]);

  const filteredDetailChapterNotes = useMemo(() => {
    if (notesKindFilter === 'annotated' || notesColorFilter) return [];
    const q = notesQuery.trim().toLowerCase();
    return chapterFreeNotes.filter((note) => {
      if (notesKindFilter === 'pinned' && !note.pinned) return false;
      if (notesTagFilter && !note.tags.includes(notesTagFilter)) return false;
      if (q) {
        const hay = `${note.title ?? ''}\n${note.content}\n${note.chapterTitle ?? ''}\n${note.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [chapterFreeNotes, notesKindFilter, notesColorFilter, notesTagFilter, notesQuery]);

  const detailNoteGroups = useMemo(
    () => groupBookAnnotationsByChapter(filteredDetailHighlights, filteredDetailChapterNotes, tocTree),
    [filteredDetailHighlights, filteredDetailChapterNotes, tocTree]
  );

  const detailRecentFeed = useMemo(() => {
    const list: Array<
      | { entryType: 'highlight'; item: Highlight; ts: string }
      | { entryType: 'note'; item: BookNote; ts: string }
    > = [
      ...filteredDetailHighlights.map((item) => ({
        entryType: 'highlight' as const,
        item,
        ts: noteTimestamp(item),
      })),
      ...filteredDetailChapterNotes.map((item) => ({
        entryType: 'note' as const,
        item,
        ts: noteTimestamp(item),
      })),
    ];
    list.sort((a, b) => b.ts.localeCompare(a.ts));
    return list;
  }, [filteredDetailHighlights, filteredDetailChapterNotes]);

  useEffect(() => {
    setNotesQuery('');
    setNotesKindFilter('all');
    setNotesColorFilter(null);
    setNotesTagFilter(null);
    setEditingSummary(false);
    setCreatingChapterNote(false);
    setEditingHlId(null);
    setEditingNoteId(null);
    setNewNoteChapterIdx(book.currentChapterIndex || 0);
  }, [book.id, book.currentChapterIndex]);

  useEffect(
    () => () => {
      if (locateTimerRef.current) window.clearTimeout(locateTimerRef.current);
    },
    []
  );

  useEffect(() => {
    if (!pendingLocateActive || activeTab !== 'toc') return;
    if (!tocTree.hasNested) {
      const flatPos = orderedFlatToc.findIndex((n) => n.pos === activeTocPos);
      const targetBucket = Math.floor(Math.max(0, flatPos) / TOC_BUCKET_SIZE);
      if (orderedFlatToc.length > TOC_BUCKET_SIZE && safeBucket !== targetBucket) return;
    }
    const el = activeTocItemRef.current;
    setPendingLocateActive(false);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setLocatingActive(true);
    setLocatePulseSeq((n) => n + 1);
    if (locateTimerRef.current) window.clearTimeout(locateTimerRef.current);
    locateTimerRef.current = window.setTimeout(() => {
      setLocatingActive(false);
      locateTimerRef.current = null;
    }, 1400);
  }, [pendingLocateActive, activeTab, activeTocPos, safeBucket, orderedFlatToc, tocTree.hasNested]);

  // Keep sticky volume headers aligned flush beneath .detail-tabs-bar (desktop) or .topbar (mobile)
  useLayoutEffect(() => {
    const section = detailSectionRef.current;
    const tabsBar = tabsBarRef.current;
    if (!section || !tabsBar) return;
    const topbar = document.querySelector<HTMLElement>('.topbar');
    const updateOffset = () => {
      const topbarH =
        topbar?.getBoundingClientRect().height ||
        parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar-height')) ||
        60;
      const isTabsSticky = getComputedStyle(tabsBar).position === 'sticky';
      const tabsH = isTabsSticky ? tabsBar.getBoundingClientRect().height : 0;
      section.style.setProperty('--detail-vol-sticky-top', `${Math.floor(topbarH + tabsH)}px`);
    };
    updateOffset();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateOffset) : null;
    ro?.observe(tabsBar);
    if (topbar) ro?.observe(topbar);
    window.addEventListener('resize', updateOffset);
    let cancelled = false;
    void document.fonts?.ready?.then(() => {
      if (!cancelled) updateOffset();
    });
    return () => {
      cancelled = true;
      ro?.disconnect();
      window.removeEventListener('resize', updateOffset);
    };
  }, [activeTab, tocLoading, tocItems.length, tocTree.hasNested]);

  // Center active volume card in horizontal volume overview strip
  useLayoutEffect(() => {
    const strip = volumeStripRef.current;
    const card = activeVolumeCardRef.current;
    if (!strip || !card) return;
    const stripRect = strip.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    if (stripRect.width <= 0) return;
    const targetLeft =
      strip.scrollLeft + (cardRect.left - stripRect.left) - (stripRect.width - cardRect.width) / 2;
    const maxScroll = Math.max(0, strip.scrollWidth - strip.clientWidth);
    strip.scrollLeft = Math.max(0, Math.min(maxScroll, targetLeft));
  }, [book.id, activeVolume?.pos, activeTab, tocTree.volumes.length]);

  const scrollToDetailSectionTop = () => {
    const section = detailSectionRef.current;
    if (!section) return;
    const topbarHeight =
      parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar-height')) || 60;
    const rect = section.getBoundingClientRect();
    if (rect.top < topbarHeight) {
      const targetY = Math.max(0, window.scrollY + rect.top - topbarHeight);
      window.scrollTo({ top: targetY, behavior: 'smooth' });
    }
  };

  const handleSelectTab = (tab: BookDetailTab) => {
    onSelectTab(tab);
    scrollToDetailSectionTop();
  };

  const handleChangeTocBucket = (nextBucket: number) => {
    const clamped = Math.max(0, Math.min(Math.max(0, bucketCount - 1), nextBucket));
    setTocBucket(clamped);
    scrollToDetailSectionTop();
  };

  const toggleNodeExpand = (pos: number) => {
    const collapsing = expandedNodes.has(pos);
    let stuckDelta = 0;
    if (collapsing) {
      const groupEl = detailSectionRef.current?.querySelector(`[data-vol-group-pos="${pos}"]`) as HTMLElement | null;
      if (groupEl) {
        const stickyTop =
          parseFloat(detailSectionRef.current?.style.getPropertyValue('--detail-vol-sticky-top') || '') || 112;
        const rect = groupEl.getBoundingClientRect();
        if (rect.top < stickyTop) {
          stuckDelta = rect.top - stickyTop - 8;
        }
      }
    }
    setExpandedNodes((prev) => {
      const next = new Set(prev);
      if (next.has(pos)) next.delete(pos);
      else next.add(pos);
      return next;
    });
    if (stuckDelta < 0) {
      window.requestAnimationFrame(() => {
        window.scrollBy({ top: stuckDelta, behavior: 'auto' });
      });
    }
  };

  const handleToggleExpandAll = () => {
    if (allExpanded) {
      const minimal = new Set<number>();
      if (tocTree.unwrappedRootPos >= 0) minimal.add(tocTree.unwrappedRootPos);
      setExpandedNodes(minimal);
    } else {
      setExpandedNodes(new Set(allParentPositions));
    }
  };

  const handleSelectVolumeCard = (vol: VolumeInfo) => {
    setTocQuery('');
    setExpandedNodes((prev) => {
      const next = new Set(prev);
      for (const anc of getAncestorPositions(tocTree, vol.pos)) next.add(anc);
      next.add(vol.pos);
      return next;
    });
    setPulsingVolPos(vol.pos);
    window.setTimeout(() => {
      const headerEl = detailSectionRef.current?.querySelector<HTMLElement>(
        `[data-vol-pos="${vol.pos}"]`
      );
      headerEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 30);
    window.setTimeout(() => {
      setPulsingVolPos((cur) => (cur === vol.pos ? null : cur));
    }, 1300);
  };

  const handleLocateCurrentToc = () => {
    if (!hasActiveToc) return;
    setTocQuery('');
    if (tocTree.hasNested) {
      const ancestors = getAncestorPositions(tocTree, activeTocPos);
      setExpandedNodes((prev) => {
        const next = new Set(prev);
        for (const ap of ancestors) next.add(ap);
        if (tocTree.nodes[activeTocPos]?.isParent) next.add(activeTocPos);
        return next;
      });
      const parentPos = tocTree.nodes[activeTocPos]?.parentPos ?? -1;
      if (parentPos >= 0) {
        const parentNode = tocTree.nodes[parentPos];
        if (parentNode && parentNode.children.length > VOL_SUB_BUCKET_SIZE) {
          const orderedChildren = tocReversed ? [...parentNode.children].reverse() : parentNode.children;
          const idx = orderedChildren.findIndex((c) => c.pos === activeTocPos);
          if (idx >= 0) {
            setVolSubBuckets((prev) => ({
              ...prev,
              [parentPos]: Math.floor(idx / VOL_SUB_BUCKET_SIZE),
            }));
          }
        }
      }
    } else {
      const flatPos = orderedFlatToc.findIndex((n) => n.pos === activeTocPos);
      const targetBucket = Math.floor(Math.max(0, flatPos) / TOC_BUCKET_SIZE);
      if (targetBucket !== safeBucket) {
        setTocBucket(targetBucket);
      }
    }
    setPendingLocateActive(true);
  };

  const handleReindexClick = async () => {
    if (reindexing) return;
    setReindexing(true);
    try {
      const updated = await onReindexToc(book.id);
      if (updated?.toc) {
        cacheBookToc(updated, updated.toc, { enriched: true });
        setTocItems(updated.toc);
        setTocError(false);
      }
    } finally {
      setReindexing(false);
    }
  };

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
      hidden: book.hidden,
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
      hidden: draft.hidden,
    });
    setDraft(null);
  };

  const hasSavedProgress =
    book.progressPercent > 0 ||
    Boolean(book.lastCfi) ||
    Boolean(book.lastReadAt) ||
    book.currentChapterIndex > 0;

  const handleSelectShelfStatus = (nextStatus: ShelfStatus) => {
    if (nextStatus === 'unread') {
      if (book.shelfStatus === 'unread' && !hasSavedProgress) return;
      if (hasSavedProgress) {
        setConfirmUnread(true);
        return;
      }
      onUpdateBook(book.id, { shelfStatus: 'unread' }, '已设为未读');
      return;
    }
    if (nextStatus === book.shelfStatus) return;
    onUpdateBook(book.id, { shelfStatus: nextStatus });
  };

  const handleConfirmResetUnread = () => {
    setConfirmUnread(false);
    onUpdateBook(book.id, { shelfStatus: 'unread' }, '已重置为未读');
  };

  const renderLeafRow = (node: TocNode, indentDepth: number, showVolumeTag = false) => {
    const isActive = node.pos === activeTocPos && book.progressPercent > 0;
    const clampedDepth = Math.min(3, Math.max(0, indentDepth));
    const vol = showVolumeTag ? findVolumeForPos(tocTree, node.pos) : null;
    return (
      <button
        key={`${node.item.index}-${node.item.href ?? node.pos}`}
        ref={isActive ? activeTocItemRef : undefined}
        type="button"
        className={`detail-toc-item depth-${clampedDepth} ${isActive ? 'active' : ''} ${
          isActive && locatingActive ? 'is-locating' : ''
        }`}
        style={{ '--toc-depth': clampedDepth } as React.CSSProperties}
        aria-current={isActive ? 'location' : undefined}
        onClick={() => onOpenReader({ chapterIndex: node.item.index, href: node.item.href })}
      >
        <span className="detail-toc-title-group">
          {vol && <span className="detail-toc-vol-tag">{vol.shortLabel}</span>}
          <span className="detail-toc-title">{node.item.title}</span>
        </span>
        <span className="detail-toc-right">
          {node.wordCount > 0 && (
            <span className="detail-toc-words">{formatWordCount(node.wordCount)}</span>
          )}
          {isActive ? (
            <span key={`badge-${locatePulseSeq}`} className="detail-toc-badge">
              当前阅读
            </span>
          ) : (
            <span className="detail-toc-hint">点击跳转</span>
          )}
        </span>
      </button>
    );
  };

  const renderTreeNode = (node: TocNode, displayDepth = 0): React.ReactNode => {
    if (!node.isParent) {
      return renderLeafRow(node, displayDepth);
    }

    const expanded = expandedNodes.has(node.pos);
    const vol = tocTree.volumeByPos.get(node.pos);
    const vp = vol ? volumeProgressMap.get(vol.pos) : undefined;
    const isActiveSelf = node.pos === activeTocPos && book.progressPercent > 0;
    const isReadingHere = vp?.status === 'reading';
    const isFinished = vp?.status === 'finished';
    const orderedChildren = tocReversed ? [...node.children].reverse() : node.children;

    // Intra-volume sub-pagination for giant single volumes (> 100 direct children)
    const needsSubPaging = orderedChildren.length > VOL_SUB_BUCKET_SIZE;
    const subBucketCount = needsSubPaging ? Math.ceil(orderedChildren.length / VOL_SUB_BUCKET_SIZE) : 1;
    const curSubBucket = Math.max(
      0,
      Math.min(subBucketCount - 1, volSubBuckets[node.pos] ?? 0)
    );
    const visibleChildren = needsSubPaging
      ? orderedChildren.slice(
          curSubBucket * VOL_SUB_BUCKET_SIZE,
          (curSubBucket + 1) * VOL_SUB_BUCKET_SIZE
        )
      : orderedChildren;

    return (
      <div
        key={`group-${node.pos}`}
        data-vol-group-pos={node.pos}
        className={`detail-vol-group depth-${Math.min(2, displayDepth)} ${
          isReadingHere ? 'is-reading' : ''
        } ${pulsingVolPos === node.pos ? 'is-pulsing' : ''}`}
      >
        <div
          data-vol-pos={node.pos}
          className={`detail-vol-header ${expanded ? 'is-expanded' : ''} ${
            isActiveSelf ? 'is-active-self' : ''
          }`}
        >
          <button
            ref={isActiveSelf ? activeTocItemRef : undefined}
            type="button"
            className="detail-vol-toggle"
            aria-expanded={expanded}
            onClick={() => toggleNodeExpand(node.pos)}
          >
            <ChevronRight size={15} className={`detail-vol-chevron ${expanded ? 'open' : ''}`} />
            <span className="detail-vol-title">{node.item.title}</span>
            {isFinished && (
              <span className="detail-vol-state is-done">
                <Check size={11} /> 已读
              </span>
            )}
            {isReadingHere && vp && (
              <span className="detail-vol-state is-reading">在读 {vp.percent}%</span>
            )}
          </button>

          <div className="detail-vol-header-right">
            <span className="detail-vol-stats">
              {node.leafCount.toLocaleString()} 章
              {node.wordCount > 0 ? ` · ${formatWordCount(node.wordCount)}` : ''}
            </span>
            {node.hasOwnOpener && (
              <button
                type="button"
                className="detail-vol-opener-btn"
                title="进入卷扉页"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenReader({ chapterIndex: node.item.index, href: node.item.href });
                }}
              >
                <FileText size={12} /> 卷扉页
              </button>
            )}
          </div>
        </div>

        {expanded && (
          <div className="detail-vol-children">
            {needsSubPaging && (
              <div className="detail-vol-subpager">
                {Array.from({ length: subBucketCount }, (_, bIdx) => {
                  const startNum = bIdx * VOL_SUB_BUCKET_SIZE + 1;
                  const endNum = Math.min(orderedChildren.length, (bIdx + 1) * VOL_SUB_BUCKET_SIZE);
                  const containsActive =
                    hasActiveToc &&
                    orderedChildren
                      .slice(bIdx * VOL_SUB_BUCKET_SIZE, (bIdx + 1) * VOL_SUB_BUCKET_SIZE)
                      .some((c) => c.pos === activeTocPos);
                  return (
                    <button
                      key={bIdx}
                      type="button"
                      className={`detail-vol-subpill ${curSubBucket === bIdx ? 'active' : ''} ${
                        containsActive ? 'has-current' : ''
                      }`}
                      onClick={() =>
                        setVolSubBuckets((prev) => ({ ...prev, [node.pos]: bIdx }))
                      }
                    >
                      {startNum}–{endNum}
                    </button>
                  );
                })}
              </div>
            )}
            {visibleChildren.map((child) => renderTreeNode(child, displayDepth + 1))}
          </div>
        )}
      </div>
    );
  };

  const orderedRoots = useMemo(
    () => (tocReversed ? [...tocTree.roots].reverse() : tocTree.roots),
    [tocTree.roots, tocReversed]
  );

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
                <label className="detail-edit-checkbox">
                  <input
                    type="checkbox"
                    checked={draft.hidden}
                    onChange={(e) => setDraft({ ...draft, hidden: e.target.checked })}
                  />
                  <span>隐藏此书籍（仅在隐藏模式下可见）</span>
                </label>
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
                <h1 className="detail-title">
                  {book.title}
                  {book.hidden && (
                    <span className="detail-hidden-badge">
                      <EyeOff size={12} /> 隐藏
                    </span>
                  )}
                </h1>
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
                  {book.publisher && !/^folio\s*精排(?:典藏)?版$/i.test(book.publisher.trim())
                    ? ` · ${book.publisher.trim()}`
                    : ''}
                  {` · ${book.format.toUpperCase()} · ${formatWordCount(book.wordCount)}`}
                  {structureLabel ? ` · ${structureLabel}` : ''}
                  {` · ${formatBytes(book.fileSizeBytes)}`}
                </div>

                {/* Shelf Status Selector */}
                <div className="pill-group" style={{ marginBottom: 12 }}>
                  {(['reading', 'unread', 'finished', 'archived'] as ShelfStatus[]).map((s) => (
                    <button
                      key={s}
                      className={`filter-pill ${book.shelfStatus === s ? 'active' : ''}`}
                      onClick={() => handleSelectShelfStatus(s)}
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
                    {book.progressPercent > 0
                      ? `继续阅读 (${preciseProgressLabel})`
                      : book.shelfStatus === 'finished'
                        ? '重新阅读'
                        : '开始阅读'}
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
                  <button
                    className="btn btn-secondary"
                    onClick={() => onUpdateBook(book.id, { hidden: !book.hidden })}
                  >
                    {book.hidden ? <><Eye size={15} /> 取消隐藏</> : <><EyeOff size={15} /> 隐藏书籍</>}
                  </button>
                  <button
                    className="btn btn-secondary"
                    style={{ color: 'var(--ui-danger)' }}
                    onClick={() => onTrashBook(book.id)}
                  >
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

      {/* Bottom Tabs: TOC / Notes / Bookmarks / File Info */}
      <section ref={detailSectionRef} className="detail-bottom-section">
        <div ref={tabsBarRef} className="detail-tabs-bar">
          <div className="segmented">
            <button className={activeTab === 'toc' ? 'active' : ''} onClick={() => handleSelectTab('toc')}>
              目录大纲{structureLabel ? ` (${structureLabel})` : ''}
            </button>
            {book.format !== 'pdf' && (
              <button className={activeTab === 'notes' ? 'active' : ''} onClick={() => handleSelectTab('notes')}>
                笔记与划线 ({totalNotesCount})
              </button>
            )}
            <button className={activeTab === 'bookmarks' ? 'active' : ''} onClick={() => handleSelectTab('bookmarks')}>
              书签 ({bookmarks.length})
            </button>
            <button className={activeTab === 'file' ? 'active' : ''} onClick={() => handleSelectTab('file')}>
              原件与索引信息
            </button>
          </div>

          {activeTab === 'toc' && !tocLoading && tocItems.length > 0 && (
            <div className="detail-toc-controls">
              <div className="detail-toc-search">
                <Search size={13} className="detail-toc-search-ico" />
                <input
                  value={tocQuery}
                  onChange={(e) => setTocQuery(e.target.value)}
                  placeholder="搜章节或输章号…"
                  aria-label="筛选目录或输入章号"
                />
                {tocQuery && (
                  <button
                    type="button"
                    className="detail-toc-search-clear"
                    onClick={() => setTocQuery('')}
                    aria-label="清除目录筛选"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>

              {!tocTree.hasNested && !tocQuery.trim() && orderedFlatToc.length > TOC_BUCKET_SIZE && (
                <div className="detail-toc-pager">
                  <button
                    type="button"
                    className="icon-btn detail-toc-pager-btn"
                    disabled={safeBucket <= 0}
                    onClick={() => handleChangeTocBucket(safeBucket - 1)}
                    title="上一组目录"
                    aria-label="上一组目录"
                  >
                    <ChevronLeft size={15} />
                  </button>
                  <select
                    className="detail-toc-select"
                    value={safeBucket}
                    onChange={(e) => handleChangeTocBucket(Number(e.target.value))}
                    aria-label="选择目录区间"
                  >
                    {Array.from({ length: bucketCount }, (_, i) => {
                      const start = i * TOC_BUCKET_SIZE + 1;
                      const end = Math.min(orderedFlatToc.length, (i + 1) * TOC_BUCKET_SIZE);
                      return (
                        <option key={i} value={i}>
                          第 {start} – {end} 章
                        </option>
                      );
                    })}
                  </select>
                  <button
                    type="button"
                    className="icon-btn detail-toc-pager-btn"
                    disabled={safeBucket >= bucketCount - 1}
                    onClick={() => handleChangeTocBucket(safeBucket + 1)}
                    title="下一组目录"
                    aria-label="下一组目录"
                  >
                    <ChevronRight size={15} />
                  </button>
                </div>
              )}

              <button
                type="button"
                className={`btn btn-secondary detail-toc-tool-btn ${tocReversed ? 'is-active' : ''}`}
                onClick={() => setTocReversed((r) => !r)}
                title={tocReversed ? '当前倒序，点击切换正序' : '切换倒序查看最新章节'}
              >
                <ArrowUpDown size={13} /> {tocReversed ? '倒序' : '正序'}
              </button>

              {tocTree.hasNested && !tocQuery.trim() && (
                <button
                  type="button"
                  className="btn btn-secondary detail-toc-tool-btn"
                  onClick={handleToggleExpandAll}
                  title={allExpanded ? '全部收起分卷' : '全部展开分卷'}
                >
                  {allExpanded ? <ChevronsDownUp size={13} /> : <ChevronsUpDown size={13} />}
                  {allExpanded ? '收起' : '展开'}
                </button>
              )}

              {hasActiveToc && (
                <button
                  type="button"
                  className="btn btn-secondary detail-toc-locate-btn"
                  onClick={handleLocateCurrentToc}
                >
                  <Crosshair size={14} /> 定位当前
                </button>
              )}
            </div>
          )}
        </div>

        {/* Volume Overview Horizontal Card Strip */}
        {activeTab === 'toc' && !tocLoading && tocTree.hasVolumes && (
          <div className="detail-vol-strip">
            <div className="detail-vol-strip-head">
              <div className="detail-vol-strip-title">
                <Layers size={14} color="var(--ui-accent)" />
                <span>分卷总览</span>
                <span className="detail-vol-strip-meta">
                  共 {tocTree.volumes.length} 卷 · {tocTree.totalChapters.toLocaleString()} 章
                  {book.progressPercent > 0 || book.shelfStatus === 'finished'
                    ? ` · 已读完 ${finishedVolumeCount}/${tocTree.volumes.length} 卷`
                    : ''}
                </span>
              </div>
              {activeVolume && (
                <button
                  type="button"
                  className="section-link"
                  onClick={() => handleSelectVolumeCard(activeVolume)}
                >
                  当前：{activeVolume.shortLabel} →
                </button>
              )}
            </div>
            <div ref={volumeStripRef} className="detail-vol-cards">
              {tocTree.volumes.map((vol) => {
                const vp = volumeProgressMap.get(vol.pos);
                const isReading = vp?.status === 'reading';
                const isDone = vp?.status === 'finished';
                return (
                  <button
                    key={vol.pos}
                    ref={isReading ? activeVolumeCardRef : undefined}
                    type="button"
                    className={`detail-vol-card ${isReading ? 'is-reading' : ''} ${
                      isDone ? 'is-done' : ''
                    }`}
                    onClick={() => handleSelectVolumeCard(vol)}
                  >
                    {vol.coverEntry ? (
                      <div className="detail-vol-card-cover">
                        <img
                          src={getEpubEntryUrl(book.id, vol.coverEntry, shortSha)}
                          alt=""
                          loading="lazy"
                        />
                      </div>
                    ) : (
                      <div
                        className="detail-vol-card-num"
                        style={{
                          background: `linear-gradient(145deg, ${book.coverPalette[0]}, ${book.coverPalette[1]})`,
                          color: book.coverPalette[2] || '#FAF9F6',
                        }}
                      >
                        <span>{String(vol.ordinal).padStart(2, '0')}</span>
                      </div>
                    )}
                    <div className="detail-vol-card-body">
                      <div className="detail-vol-card-top">
                        <span className="detail-vol-card-short">{vol.shortLabel}</span>
                        {isDone ? (
                          <span className="detail-vol-card-status is-done">
                            <Check size={10} /> 已读
                          </span>
                        ) : isReading && vp ? (
                          <span className="detail-vol-card-status is-reading">{vp.percent}%</span>
                        ) : (
                          <span className="detail-vol-card-status">未读</span>
                        )}
                      </div>
                      <div className="detail-vol-card-title">{vol.subtitle || vol.title}</div>
                      <div className="detail-vol-card-meta">
                        {vol.chapterCount} 章
                        {vol.wordCount > 0 ? ` · ${formatWordCount(vol.wordCount)}` : ''}
                      </div>
                      <div className="detail-vol-card-bar">
                        <div
                          className="detail-vol-card-bar-fill"
                          style={{ width: `${vp?.percent ?? 0}%` }}
                        />
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className={`detail-tab-panel ${activeTab === 'toc' ? 'is-toc' : ''}`}>
          {activeTab === 'toc' && (
            <div>
              {tocLoading && (
                <div className="detail-toc-empty">正在解析目录大纲...</div>
              )}
              {!tocLoading && tocItems.length === 0 && (
                <div className="detail-toc-empty">
                  {tocError ? '目录解析失败，可在阅读器中查看。' : '本书暂无可解析的目录大纲。'}
                </div>
              )}

              {/* Search / Chapter-Number Quick-Jump Results */}
              {!tocLoading && tocSearchResult && (
                <div className="detail-toc-list">
                  {tocSearchResult.numericMatch && (
                    <button
                      type="button"
                      className="detail-toc-item detail-toc-quickjump"
                      onClick={() =>
                        onOpenReader({
                          chapterIndex: tocSearchResult.numericMatch!.item.index,
                          href: tocSearchResult.numericMatch!.item.href,
                        })
                      }
                    >
                      <span className="detail-toc-title-group">
                        <span className="detail-toc-badge">直达第 {tocSearchResult.query} 章</span>
                        <span className="detail-toc-title">
                          {tocSearchResult.numericMatch.item.title}
                        </span>
                      </span>
                      <span className="detail-toc-hint" style={{ opacity: 0.85 }}>
                        立即阅读 →
                      </span>
                    </button>
                  )}
                  {tocSearchResult.items.length === 0 && !tocSearchResult.numericMatch ? (
                    <div className="detail-toc-empty">
                      未找到包含「{tocSearchResult.query}」的章节。
                    </div>
                  ) : (
                    <>
                      {tocSearchResult.items.map((node) => renderLeafRow(node, 0, tocTree.hasVolumes))}
                      {tocSearchResult.total > tocSearchResult.items.length && (
                        <div className="detail-toc-empty" style={{ textAlign: 'center' }}>
                          仅展示前 {tocSearchResult.items.length} 条，共命中 {tocSearchResult.total} 条，请进一步缩小关键词。
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* Collapsible Volume Tree */}
              {!tocLoading && !tocSearchResult && tocTree.hasNested && (
                <div className="detail-toc-tree">
                  {orderedRoots.map((root) => renderTreeNode(root, 0))}
                </div>
              )}

              {/* Flat TOC Mode (e.g. Harry Potter or unvolumed books) */}
              {!tocLoading && !tocSearchResult && !tocTree.hasNested && visibleFlatNodes.length > 0 && (
                <>
                  <div className="detail-toc-list">
                    {visibleFlatNodes.map((node) => renderLeafRow(node, 0, false))}
                  </div>
                  {orderedFlatToc.length > TOC_BUCKET_SIZE && (
                    <div className="detail-toc-footer">
                      <span className="detail-toc-footer-meta">
                        第 {safeBucket * TOC_BUCKET_SIZE + 1} –{' '}
                        {Math.min(orderedFlatToc.length, (safeBucket + 1) * TOC_BUCKET_SIZE)} 章，共{' '}
                        {orderedFlatToc.length.toLocaleString()} 章
                      </span>
                      <div className="detail-toc-footer-actions">
                        <button
                          type="button"
                          className="btn btn-secondary"
                          disabled={safeBucket <= 0}
                          onClick={() => handleChangeTocBucket(safeBucket - 1)}
                        >
                          <ChevronLeft size={14} /> 上一组
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          disabled={safeBucket >= bucketCount - 1}
                          onClick={() => handleChangeTocBucket(safeBucket + 1)}
                        >
                          下一组 <ChevronRight size={14} />
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={scrollToDetailSectionTop}
                          title="回到目录顶部"
                        >
                          <ArrowUp size={14} /> 回到顶部
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {activeTab === 'notes' && (
            <div className="detail-notes-wrap">
              {book.format === 'pdf' ? (
                <div style={{ color: 'var(--ui-text-secondary)', fontSize: 13 }}>
                  PDF 暂未开启划线与笔记功能，目前支持 EPUB、MOBI、AZW3、TXT 与 Markdown 书籍。
                </div>
              ) : (
                <>
                  {/* Book Summary / Review Card */}
                  <div className="detail-summary-card">
                    <div className="detail-summary-head">
                      <div className="detail-summary-title-group">
                        <BookText size={15} color="var(--ui-accent)" />
                        <span>整书总结 / 读后感</span>
                      </div>
                      {!editingSummary && (
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ padding: '4px 10px', fontSize: 12 }}
                            onClick={() => setEditingSummary(true)}
                          >
                            <Edit3 size={12} /> {bookSummaryNote ? '编辑' : '撰写总结'}
                          </button>
                          {bookSummaryNote && (
                            <button
                              type="button"
                              className="btn btn-secondary"
                              style={{ padding: '4px 8px', fontSize: 12, color: 'var(--ui-danger)' }}
                              onClick={() => onDeleteBookNote(bookSummaryNote.id)}
                              title="删除整书总结"
                            >
                              <Trash2 size={12} />
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {editingSummary ? (
                      <div style={{ marginTop: 10 }}>
                        <NoteEditorForm
                          mode="book-note"
                          initialTitle={bookSummaryNote?.title ?? ''}
                          initialContent={bookSummaryNote?.content ?? ''}
                          initialTags={bookSummaryNote?.tags ?? []}
                          initialPinned={Boolean(bookSummaryNote?.pinned)}
                          titlePlaceholder="总结标题（可选，如 全书脉络 / 读后感）"
                          placeholder="写下整本书的阅读感受、结构提炼或书评（支持 Markdown）…"
                          suggestedTags={allNoteTags}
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
                          onCancel={() => setEditingSummary(false)}
                        />
                      </div>
                    ) : bookSummaryNote ? (
                      <div className="detail-summary-body">
                        {bookSummaryNote.title && (
                          <div className="detail-summary-note-title">{bookSummaryNote.title}</div>
                        )}
                        <NoteMarkdown text={bookSummaryNote.content} />
                        {bookSummaryNote.tags.length > 0 && (
                          <div className="detail-note-tags" style={{ marginTop: 8 }}>
                            {bookSummaryNote.tags.map((t) => (
                              <span key={t} className="note-tag-chip">#{t}</span>
                            ))}
                          </div>
                        )}
                        <div className="detail-summary-meta">
                          更新于 {formatNoteRelativeDate(bookSummaryNote.updatedAt)}
                        </div>
                      </div>
                    ) : (
                      <p className="detail-summary-placeholder">
                        还没有整书总结。可以在阅读中途梳理框架，或在完读后写下一段书评。
                      </p>
                    )}
                  </div>

                  {/* Notes Toolbar */}
                  <div className="detail-notes-toolbar">
                    <div className="detail-notes-toolbar-left">
                      <div className="detail-toc-search" style={{ minWidth: 180 }}>
                        <Search size={13} className="detail-toc-search-ico" />
                        <input
                          value={notesQuery}
                          onChange={(e) => setNotesQuery(e.target.value)}
                          placeholder="搜摘录、批注或标签…"
                          aria-label="筛选本书笔记"
                        />
                        {notesQuery && (
                          <button
                            type="button"
                            className="detail-toc-search-clear"
                            onClick={() => setNotesQuery('')}
                            aria-label="清空笔记搜索"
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
                            ['free', '随笔'],
                            ['pinned', '星标精选'],
                          ] as const
                        ).map(([k, label]) => (
                          <button
                            key={k}
                            type="button"
                            className={`filter-pill ${notesKindFilter === k ? 'active' : ''}`}
                            onClick={() => setNotesKindFilter(k)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <div className="detail-notes-colors">
                        <button
                          type="button"
                          className={`notes-export-color-all ${notesColorFilter === null ? 'active' : ''}`}
                          onClick={() => setNotesColorFilter(null)}
                        >
                          全色
                        </button>
                        {HIGHLIGHT_COLORS.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            className={`note-color-dot ${notesColorFilter === c.id ? 'active' : ''}`}
                            style={{ background: c.swatch }}
                            title={`按${c.label}筛选`}
                            onClick={() => setNotesColorFilter((cur) => (cur === c.id ? null : c.id))}
                          >
                            {notesColorFilter === c.id && <Check size={10} strokeWidth={3} color="#1D1D1F" />}
                          </button>
                        ))}
                      </div>

                      {notesTagFilter && (
                        <button
                          type="button"
                          className="note-tag-chip active"
                          onClick={() => setNotesTagFilter(null)}
                        >
                          #{notesTagFilter} ×
                        </button>
                      )}
                    </div>

                    <div className="detail-notes-toolbar-right">
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ padding: '6px 10px', fontSize: 12.5 }}
                        onClick={() => setNotesSort((s) => (s === 'location' ? 'recent' : 'location'))}
                      >
                        <ArrowUpDown size={13} />
                        {notesSort === 'location' ? '按章节顺序' : '按最近更新'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ padding: '6px 10px', fontSize: 12.5 }}
                        onClick={() => setCreatingChapterNote((v) => !v)}
                      >
                        <FilePlus2 size={13} /> 写章节随笔
                      </button>
                      {totalNotesCount > 0 && (
                        <button
                          type="button"
                          className="btn btn-primary"
                          style={{ padding: '6px 12px', fontSize: 12.5 }}
                          onClick={onOpenExport}
                        >
                          <Download size={13} /> 导出笔记
                        </button>
                      )}
                    </div>
                  </div>

                  {/* New Chapter Note Composer */}
                  {creatingChapterNote && (
                    <div className="detail-note-composer">
                      <div className="detail-note-composer-head">
                        <span>新建章节随笔</span>
                        {tocItems.length > 0 && (
                          <select
                            className="detail-toc-select"
                            value={newNoteChapterIdx}
                            onChange={(e) => setNewNoteChapterIdx(Number(e.target.value))}
                            aria-label="选择关联章节"
                          >
                            {tocItems.slice(0, 300).map((t, i) => (
                              <option key={`${t.index}-${i}`} value={t.index}>
                                {t.title}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                      <NoteEditorForm
                        mode="book-note"
                        titlePlaceholder="随笔标题（可选）"
                        placeholder="写下针对该章节的想法或整理…"
                        suggestedTags={allNoteTags}
                        onSubmit={(vals) => {
                          const chTitle =
                            tocItems.find((t) => t.index === newNoteChapterIdx)?.title ||
                            book.chapters[newNoteChapterIdx]?.title ||
                            `第 ${newNoteChapterIdx + 1} 节`;
                          onCreateBookNote({
                            kind: 'chapter',
                            chapterIndex: newNoteChapterIdx,
                            chapterTitle: chTitle,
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

                  {/* Notes & Highlights Stream */}
                  {(() => {
                    const renderHlCard = (hl: Highlight, showChapterBadge: boolean) => {
                      const spec = getHighlightColorSpec(hl.color);
                      const isEditing = editingHlId === hl.id;
                      const vol = showChapterBadge && tocTree.hasVolumes ? findVolumeForSpine(tocTree, hl.chapterIndex) : null;
                      return (
                        <div key={hl.id} className={`detail-note-card ${hl.pinned ? 'is-pinned' : ''}`}>
                          <div className="detail-note-card-head">
                            <div className="detail-note-card-loc">
                              {showChapterBadge && (
                                <>
                                  {vol && <span className="detail-toc-vol-tag">{vol.shortLabel}</span>}
                                  <span className="detail-note-ch-name">{hl.chapterTitle || `第 ${hl.chapterIndex + 1} 节`}</span>
                                </>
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
                                onClick={() => onOpenReader({ chapterIndex: hl.chapterIndex, cfi: hl.cfi })}
                                title="跳转至阅读器原文位置"
                              >
                                <BookOpen size={12} /> 原文
                              </button>
                              <button
                                type="button"
                                className={`detail-note-act-btn ${hl.pinned ? 'is-pinned' : ''}`}
                                onClick={() => onUpdateHighlight(hl.id, { pinned: !hl.pinned })}
                                title={hl.pinned ? '取消精选' : '标记精选'}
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
                                onClick={() => onDeleteHighlight(hl.id)}
                                title="删除"
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </div>

                          <blockquote
                            className="detail-note-quote"
                            style={{ borderLeftColor: spec.stripe }}
                          >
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
                                suggestedTags={allNoteTags}
                                onSubmit={(vals) => {
                                  onUpdateHighlight(hl.id, {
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
                                      className={`note-tag-chip ${notesTagFilter === tag ? 'active' : ''}`}
                                      onClick={() => setNotesTagFilter((cur) => (cur === tag ? null : tag))}
                                    >
                                      #{tag}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      );
                    };

                    const renderChapterNote = (note: BookNote, showChapterBadge: boolean) => {
                      const isEditing = editingNoteId === note.id;
                      const vol = showChapterBadge && tocTree.hasVolumes ? findVolumeForSpine(tocTree, note.chapterIndex) : null;
                      return (
                        <div key={note.id} className={`detail-note-card is-free-note ${note.pinned ? 'is-pinned' : ''}`}>
                          <div className="detail-note-card-head">
                            <div className="detail-note-card-loc">
                              <span className="ab-free-note-badge">章节随笔</span>
                              {showChapterBadge && (
                                <>
                                  {vol && <span className="detail-toc-vol-tag">{vol.shortLabel}</span>}
                                  <span className="detail-note-ch-name">{note.chapterTitle || `第 ${note.chapterIndex + 1} 节`}</span>
                                </>
                              )}
                              <span className="detail-note-meta-muted">
                                {formatNoteRelativeDate(noteTimestamp(note))}
                              </span>
                            </div>
                            <div className="detail-note-card-actions">
                              <button
                                type="button"
                                className="detail-note-act-btn"
                                onClick={() => onOpenReader({ chapterIndex: note.chapterIndex })}
                                title="进入该章"
                              >
                                <BookOpen size={12} /> 本章
                              </button>
                              <button
                                type="button"
                                className={`detail-note-act-btn ${note.pinned ? 'is-pinned' : ''}`}
                                onClick={() => onUpdateBookNote(note.id, { pinned: !note.pinned })}
                                title={note.pinned ? '取消精选' : '标记精选'}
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
                                onClick={() => onDeleteBookNote(note.id)}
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
                                suggestedTags={allNoteTags}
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
                              {note.title && <div className="detail-free-note-title">{note.title}</div>}
                              <NoteMarkdown text={note.content} className="detail-note-md" />
                              {note.tags.length > 0 && (
                                <div className="detail-note-tags">
                                  {note.tags.map((tag) => (
                                    <button
                                      key={tag}
                                      type="button"
                                      className={`note-tag-chip ${notesTagFilter === tag ? 'active' : ''}`}
                                      onClick={() => setNotesTagFilter((cur) => (cur === tag ? null : tag))}
                                    >
                                      #{tag}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      );
                    };

                    const isEmpty =
                      notesSort === 'location'
                        ? detailNoteGroups.length === 0
                        : detailRecentFeed.length === 0;

                    if (isEmpty) {
                      return (
                        <div className="detail-notes-empty">
                          {highlights.length === 0 && chapterFreeNotes.length === 0
                            ? '本书还没有划线或章节随笔。进入阅读器选中文字即可高亮批注，或点击上方「写章节随笔」。'
                            : '当前筛选条件下没有匹配的笔记。'}
                        </div>
                      );
                    }

                    if (notesSort === 'location') {
                      return (
                        <div className="detail-notes-groups">
                          {detailNoteGroups.map((grp) => (
                            <div key={grp.chapterIndex} className="detail-notes-ch-section">
                              <div className="detail-notes-ch-heading">
                                <span>
                                  {grp.volume && <span className="detail-toc-vol-tag" style={{ marginRight: 6 }}>{grp.volume.shortLabel}</span>}
                                  {grp.chapterTitle}
                                </span>
                                <span className="detail-notes-ch-count">{grp.entries.length} 条</span>
                              </div>
                              <div className="detail-notes-card-list">
                                {grp.entries.map((entry) =>
                                  entry.entryType === 'highlight'
                                    ? renderHlCard(entry.item, false)
                                    : renderChapterNote(entry.item, false)
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      );
                    }

                    return (
                      <div className="detail-notes-card-list">
                        {detailRecentFeed.map((entry) =>
                          entry.entryType === 'highlight'
                            ? renderHlCard(entry.item, true)
                            : renderChapterNote(entry.item, true)
                        )}
                      </div>
                    );
                  })()}
                </>
              )}
            </div>
          )}

          {activeTab === 'bookmarks' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {tocTree.hasVolumes && activeVolume && bookmarks.length > 0 && (
                <div className="pill-group" style={{ marginBottom: 4 }}>
                  <button
                    type="button"
                    className={`filter-pill ${bookmarkScope === 'all' ? 'active' : ''}`}
                    onClick={() => setBookmarkScope('all')}
                  >
                    全部 ({bookmarks.length})
                  </button>
                  <button
                    type="button"
                    className={`filter-pill ${bookmarkScope === 'volume' ? 'active' : ''}`}
                    onClick={() => setBookmarkScope('volume')}
                  >
                    当前卷 · {activeVolume.shortLabel}
                  </button>
                </div>
              )}
              {filteredBookmarks.length === 0 ? (
                <div style={{ color: 'var(--ui-text-secondary)', fontSize: 13 }}>
                  {bookmarks.length === 0
                    ? '暂无书签，可在阅读器内点击书签图标添加。'
                    : '当前卷暂无书签。'}
                </div>
              ) : (
                filteredBookmarks.map((bm) => {
                  const vol = tocTree.hasVolumes ? findVolumeForSpine(tocTree, bm.chapterIndex) : null;
                  return (
                    <button
                      key={bm.id}
                      style={{
                        textAlign: 'left',
                        padding: 12,
                        borderRadius: 8,
                        border: '1px solid var(--ui-border)',
                      }}
                      onClick={() =>
                        onOpenReader({
                          chapterIndex: bm.chapterIndex,
                          sectionPage: bm.sectionPage,
                          cfi: bm.cfi,
                        })
                      }
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: 12,
                          color: 'var(--ui-accent)',
                          marginBottom: 4,
                          gap: 8,
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                          <BookmarkIcon size={12} style={{ flexShrink: 0 }} />
                          {vol && <span className="detail-toc-vol-tag">{vol.shortLabel}</span>}
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {bm.chapterTitle}
                          </span>
                        </span>
                        <span style={{ flexShrink: 0 }}>{bm.percent}%</span>
                      </div>
                      <div style={{ fontSize: 13, lineHeight: 1.5 }}>{bm.excerpt}</div>
                    </button>
                  );
                })
              )}
            </div>
          )}

          {activeTab === 'file' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14, fontSize: 13 }}>
                <div>
                  <div style={{ color: 'var(--ui-text-secondary)', fontSize: 12 }}>原始文件名</div>
                  <div style={{ fontWeight: 500, marginTop: 2 }}>{book.originalFilename}</div>
                </div>
                <div>
                  <div style={{ color: 'var(--ui-text-secondary)', fontSize: 12 }}>体量 / 结构</div>
                  <div style={{ fontWeight: 500, marginTop: 2 }}>
                    {formatWordCount(book.wordCount)}
                    {structureLabel ? ` · ${structureLabel}` : ''}
                    {` · ${formatBytes(book.fileSizeBytes)}`}
                  </div>
                </div>
                <div>
                  <div style={{ color: 'var(--ui-text-secondary)', fontSize: 12 }}>累计阅读时长</div>
                  <div style={{ fontWeight: 500, marginTop: 2 }}>
                    {book.readingSeconds > 0 ? formatDuration(book.readingSeconds) : '尚未开始'}
                  </div>
                </div>
                <div>
                  <div style={{ color: 'var(--ui-text-secondary)', fontSize: 12 }}>SHA-256 指纹</div>
                  <div style={{ fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all', marginTop: 2 }}>
                    {book.sha256}
                  </div>
                </div>
              </div>
              <div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={reindexing}
                  onClick={() => void handleReindexClick()}
                >
                  <RefreshCw size={14} className={reindexing ? 'spin' : ''} />
                  {reindexing ? '正在重解析目录…' : '重新解析目录与分卷统计'}
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      <dialog
        ref={unreadDialogRef}
        className="trash-confirm"
        aria-labelledby="reset-unread-title"
        aria-describedby="reset-unread-desc"
        onCancel={(e) => {
          e.preventDefault();
          setConfirmUnread(false);
        }}
        onClick={(e) => {
          if (e.target === unreadDialogRef.current) setConfirmUnread(false);
        }}
      >
        {confirmUnread && (
          <>
            <h3 id="reset-unread-title" className="section-title">重置为未读？</h3>
            <p id="reset-unread-desc">
              {book.progressPercent > 0
                ? `将清空《${book.title}》当前的阅读进度（${preciseProgressLabel}）和上次阅读位置；书签、划线批注与累计阅读时长会保留。`
                : `将清空《${book.title}》的上次阅读位置；书签、划线批注与累计阅读时长会保留。`}
            </p>
            <div className="trash-book-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setConfirmUnread(false)}>
                取消
              </button>
              <button type="button" className="btn btn-danger" onClick={handleConfirmResetUnread}>
                确认重置
              </button>
            </div>
          </>
        )}
      </dialog>
    </div>
  );
};
