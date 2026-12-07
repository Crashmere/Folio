import type {
  Book,
  BookFormat,
  Bookmark,
  BookNote,
  BookNoteCreatePayload,
  BookNotePatchPayload,
  Chapter,
  DailyStat,
  Highlight,
  HighlightColor,
  HighlightPatchPayload,
  HighlightStyle,
  ShelfStatus,
  VisibilityScope,
} from './types';

const API_BASE = '/folio/api';
const CHUNK_SIZE = 16 * 1024 * 1024; // 16 MiB (<= 32 MiB server limit)
const SUPPORTED_FORMATS = new Set<BookFormat>(['epub', 'pdf', 'mobi', 'azw3', 'txt', 'md']);

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

function scoped(path: string, scope: VisibilityScope): string {
  return `${path}${path.includes('?') ? '&' : '?'}scope=${scope}`;
}

export interface LibraryPayload {
  books: Book[];
  bookmarks: Bookmark[];
  highlights: Highlight[];
  bookNotes: BookNote[];
  dailyStats: DailyStat[];
  annualGoal: number;
}

export type LibraryFetchResult =
  | { notModified: true; etag: string | null }
  | { notModified: false; payload: LibraryPayload; etag: string | null };

async function requestJSON<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof FormData) && !(init.body instanceof Blob)
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let message = `请求失败 (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data?.error) message = data.error;
    } catch {
      // Ignore non-JSON error bodies
    }
    throw new ApiError(message, res.status);
  }
  return (await res.json()) as T;
}

export async function fetchLibrary(
  scope: VisibilityScope = 'normal',
  opts?: { etag?: string | null; signal?: AbortSignal }
): Promise<LibraryFetchResult> {
  const headers: Record<string, string> = {};
  if (opts?.etag) headers['If-None-Match'] = opts.etag;
  const res = await fetch(`${API_BASE}${scoped('/library', scope)}`, {
    credentials: 'same-origin',
    signal: opts?.signal,
    headers,
  });
  if (res.status === 304) {
    return { notModified: true, etag: res.headers.get('ETag') ?? opts?.etag ?? null };
  }
  if (!res.ok) {
    let message = `请求失败 (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data?.error) message = data.error;
    } catch {
      // Ignore non-JSON error bodies
    }
    throw new ApiError(message, res.status);
  }
  return {
    notModified: false,
    payload: (await res.json()) as LibraryPayload,
    etag: res.headers.get('ETag'),
  };
}

export async function fetchBook(
  bookId: string,
  scope: VisibilityScope = 'normal',
  signal?: AbortSignal
): Promise<Book> {
  const data = await requestJSON<{ book: Book }>(scoped(`/books/${encodeURIComponent(bookId)}`, scope), { signal });
  return data.book;
}

export async function fetchBookChapters(bookId: string): Promise<Chapter[]> {
  const data = await requestJSON<{ chapters: Chapter[] }>(`/books/${encodeURIComponent(bookId)}/chapters`);
  return data.chapters ?? [];
}

export interface EpubInitPayload {
  entries: Record<string, number>;
  inlineText: Record<string, string>;
  encrypted: string[];
}

export function fetchEpubInit(
  bookId: string,
  version?: string,
  chapter?: number,
  signal?: AbortSignal
): Promise<EpubInitPayload> {
  const params = new URLSearchParams();
  if (version) params.set('v', version);
  if (typeof chapter === 'number' && Number.isFinite(chapter) && chapter >= 0) {
    params.set('chapter', String(Math.floor(chapter)));
  }
  const qs = params.toString();
  return requestJSON<EpubInitPayload>(
    `/books/${encodeURIComponent(bookId)}/epub/init${qs ? `?${qs}` : ''}`,
    { signal }
  );
}

export function getEpubEntryUrl(bookId: string, entryPath: string, version?: string): string {
  const encodedPath = entryPath
    .replace(/^\/+/, '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const qs = version ? `?v=${encodeURIComponent(version)}` : '';
  return `${API_BASE}/books/${encodeURIComponent(bookId)}/epub/entry/${encodedPath}${qs}`;
}

export interface BookSearchMatch {
  chapterIndex: number;
  chapterTitle: string;
  snippet: string;
}

export interface BookSearchScope {
  fromChapter?: number;
  toChapter?: number;
}

export async function searchBookApi(
  bookId: string,
  query: string,
  signal?: AbortSignal,
  range?: BookSearchScope
): Promise<BookSearchMatch[]> {
  const q = query.trim();
  if (!q) return [];
  const params = new URLSearchParams({ q });
  if (typeof range?.fromChapter === 'number' && Number.isFinite(range.fromChapter) && range.fromChapter >= 0) {
    params.set('fromChapter', String(Math.floor(range.fromChapter)));
  }
  if (typeof range?.toChapter === 'number' && Number.isFinite(range.toChapter) && range.toChapter >= 0) {
    params.set('toChapter', String(Math.floor(range.toChapter)));
  }
  const data = await requestJSON<{ matches: BookSearchMatch[] }>(
    `/books/${encodeURIComponent(bookId)}/search?${params.toString()}`,
    { signal }
  );
  return data.matches ?? [];
}

export async function reindexBookTocApi(
  bookId: string,
  scope: VisibilityScope = 'normal'
): Promise<Book> {
  const data = await requestJSON<{ book: Book }>(
    scoped(`/books/${encodeURIComponent(bookId)}/reindex-toc`, scope),
    { method: 'POST' }
  );
  return data.book;
}

export interface BookUpdatePayload {
  title?: string;
  author?: string;
  series?: string | null;
  seriesIndex?: number | null;
  publisher?: string | null;
  publishedDate?: string | null;
  description?: string;
  tags?: string[];
  shelfStatus?: ShelfStatus;
  hidden?: boolean;
}

export async function patchBookApi(
  bookId: string,
  patch: BookUpdatePayload,
  scope: VisibilityScope = 'normal'
): Promise<Book> {
  const data = await requestJSON<{ book: Book }>(scoped(`/books/${encodeURIComponent(bookId)}`, scope), {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return data.book;
}

export async function uploadBookCoverApi(
  bookId: string,
  file: File,
  scope: VisibilityScope = 'normal'
): Promise<Book> {
  const form = new FormData();
  form.append('cover', file);
  const data = await requestJSON<{ book: Book }>(scoped(`/books/${encodeURIComponent(bookId)}/cover`, scope), {
    method: 'POST',
    body: form,
  });
  return data.book;
}

export async function trashBookApi(bookId: string, scope: VisibilityScope = 'normal'): Promise<Book> {
  const data = await requestJSON<{ book: Book }>(scoped(`/books/${encodeURIComponent(bookId)}`, scope), {
    method: 'DELETE',
  });
  return data.book;
}

export async function restoreBookApi(bookId: string, scope: VisibilityScope = 'normal'): Promise<Book> {
  const data = await requestJSON<{ book: Book }>(scoped(`/books/${encodeURIComponent(bookId)}/restore`, scope), {
    method: 'POST',
  });
  return data.book;
}

export async function purgeBookApi(bookId: string, scope: VisibilityScope = 'normal'): Promise<void> {
  await requestJSON<{ purged: number }>(scoped('/books/purge', scope), {
    method: 'POST',
    body: JSON.stringify({ ids: [bookId] }),
  });
}

export function getBookDownloadUrl(bookId: string): string {
  return `${API_BASE}/books/${encodeURIComponent(bookId)}/download`;
}

export async function saveProgressApi(
  bookId: string,
  payload: {
    chapterIndex: number;
    chapterTitle?: string;
    percent: number;
    cfi?: string;
    deviceLabel?: string;
  }
): Promise<Book> {
  const data = await requestJSON<{ book: Book }>(`/books/${encodeURIComponent(bookId)}/progress`, {
    method: 'PUT',
    body: JSON.stringify({
      locator: payload.cfi ?? '',
      cfi: payload.cfi ?? '',
      chapterIndex: payload.chapterIndex,
      chapterTitle: payload.chapterTitle ?? '',
      percent: payload.percent,
      deviceLabel: payload.deviceLabel ?? detectDeviceLabel(),
      updatedAt: new Date().toISOString(),
    }),
  });
  return data.book;
}

export async function addBookmarkApi(
  bookId: string,
  payload: {
    chapterIndex: number;
    chapterTitle: string;
    excerpt: string;
    percent: number;
    pageNumber?: number;
    sectionPage?: number;
    cfi?: string;
  }
): Promise<Bookmark> {
  const data = await requestJSON<{ bookmark: Bookmark }>(`/books/${encodeURIComponent(bookId)}/bookmarks`, {
    method: 'POST',
    body: JSON.stringify({
      locator: payload.cfi ?? '',
      cfi: payload.cfi ?? '',
      chapterIndex: payload.chapterIndex,
      chapterTitle: payload.chapterTitle,
      excerpt: payload.excerpt,
      percent: payload.percent,
      pageNumber: payload.pageNumber,
      sectionPage: payload.sectionPage,
    }),
  });
  return data.bookmark;
}

export async function deleteBookmarkApi(bookId: string, bookmarkId: string): Promise<void> {
  await requestJSON<{ ok: boolean }>(
    `/books/${encodeURIComponent(bookId)}/bookmarks/${encodeURIComponent(bookmarkId)}`,
    { method: 'DELETE' }
  );
}

export async function saveHighlightApi(
  bookId: string,
  payload: {
    chapterIndex: number;
    pageNumber: number;
    percent?: number;
    text: string;
    color: HighlightColor;
    style?: HighlightStyle;
    note?: string;
    tags?: string[];
    pinned?: boolean;
    chapterTitle: string;
    cfi?: string;
  }
): Promise<Highlight> {
  const data = await requestJSON<{ highlight: Highlight }>(`/books/${encodeURIComponent(bookId)}/highlights`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return data.highlight;
}

export async function updateHighlightApi(
  bookId: string,
  highlightId: string,
  patch: HighlightPatchPayload
): Promise<Highlight> {
  const data = await requestJSON<{ highlight: Highlight }>(
    `/books/${encodeURIComponent(bookId)}/highlights/${encodeURIComponent(highlightId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }
  );
  return data.highlight;
}

export async function deleteHighlightApi(bookId: string, highlightId: string): Promise<void> {
  await requestJSON<{ ok: boolean }>(
    `/books/${encodeURIComponent(bookId)}/highlights/${encodeURIComponent(highlightId)}`,
    { method: 'DELETE' }
  );
}

export async function createBookNoteApi(
  bookId: string,
  payload: BookNoteCreatePayload
): Promise<BookNote> {
  const data = await requestJSON<{ note: BookNote }>(`/books/${encodeURIComponent(bookId)}/notes`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return data.note;
}

export async function updateBookNoteApi(
  bookId: string,
  noteId: string,
  patch: BookNotePatchPayload
): Promise<BookNote> {
  const data = await requestJSON<{ note: BookNote }>(
    `/books/${encodeURIComponent(bookId)}/notes/${encodeURIComponent(noteId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }
  );
  return data.note;
}

export async function deleteBookNoteApi(bookId: string, noteId: string): Promise<void> {
  await requestJSON<{ ok: boolean }>(
    `/books/${encodeURIComponent(bookId)}/notes/${encodeURIComponent(noteId)}`,
    { method: 'DELETE' }
  );
}

export async function recordReadingSessionApi(
  payload: {
    id: string;
    bookId: string;
    startedAt: string;
    endedAt: string;
    activeSeconds: number;
    completed?: boolean;
  },
  scope: VisibilityScope = 'normal'
): Promise<DailyStat[]> {
  const data = await requestJSON<{ ok: boolean; dailyStats?: DailyStat[] }>(
    scoped('/stats/sessions', scope),
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
  return data.dailyStats ?? [];
}

export async function saveAnnualGoalApi(annualGoal: number): Promise<number> {
  const data = await requestJSON<{ annualGoal: number }>('/settings/goal', {
    method: 'PUT',
    body: JSON.stringify({ annualGoal }),
  });
  return data.annualGoal;
}

async function computeFileSHA256(file: File): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('当前页面无法校验文件，请通过 HTTPS 或本机地址打开 Folio 后重试。');
  }
  const buf = await file.arrayBuffer();
  const digest = await subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function uploadBookChunked(
  file: File,
  scope: VisibilityScope,
  onProgress: (stage: 'hashing' | 'uploading' | 'indexing', progress: number) => void
): Promise<{ book: Book; duplicate: boolean; existingHidden?: boolean; trashed?: boolean }> {
  const dot = file.name.lastIndexOf('.');
  const format = file.name.slice(dot + 1).toLowerCase() as BookFormat;
  if (dot < 0 || !SUPPORTED_FORMATS.has(format)) {
    throw new Error('不支持此格式，请选择 EPUB、PDF、MOBI、AZW3、TXT 或 MD 文件。');
  }
  if (file.size === 0) {
    throw new Error('文件为空，请选择有内容的文件。');
  }

  onProgress('hashing', 10);
  const sha256 = await computeFileSHA256(file);
  onProgress('uploading', 20);

  const init = await requestJSON<{
    duplicate: boolean;
    book?: Book;
    existingHidden?: boolean;
    trashed?: boolean;
    upload?: { id: string; uploadedOffset: number; totalSize: number };
  }>(scoped('/uploads', scope), {
    method: 'POST',
    body: JSON.stringify({
      sha256,
      filename: file.name,
      totalSize: file.size,
      scope,
    }),
  });

  if (init.duplicate && init.book) {
    return {
      book: init.book,
      duplicate: true,
      existingHidden: init.existingHidden ?? init.book.hidden,
      trashed: init.trashed ?? Boolean(init.book.trashedAt),
    };
  }
  if (!init.upload) {
    throw new Error('初始化上传失败');
  }

  let offset = init.upload.uploadedOffset;
  const uploadId = init.upload.id;

  while (offset < file.size) {
    const end = Math.min(file.size, offset + CHUNK_SIZE);
    const chunk = file.slice(offset, end);
    const res = await fetch(`${API_BASE}/uploads/${encodeURIComponent(uploadId)}`, {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Upload-Offset': String(offset),
      },
      body: chunk,
    });
    if (!res.ok) {
      let msg = `分片上传失败 (${res.status})`;
      try {
        const errData = (await res.json()) as { error?: string };
        if (errData?.error) msg = errData.error;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }
    const body = (await res.json()) as { upload: { uploadedOffset: number } };
    offset = body.upload.uploadedOffset;
    const pct = 20 + Math.round((offset / file.size) * 65);
    onProgress('uploading', Math.min(85, pct));
  }

  onProgress('indexing', 90);
  const done = await requestJSON<{
    book: Book;
    duplicate: boolean;
    existingHidden?: boolean;
    trashed?: boolean;
  }>(
    `/uploads/${encodeURIComponent(uploadId)}/complete`,
    { method: 'POST' }
  );
  return {
    book: done.book,
    duplicate: done.duplicate,
    existingHidden: done.existingHidden ?? done.book.hidden,
    trashed: done.trashed ?? Boolean(done.book.trashedAt),
  };
}

function detectDeviceLabel(): string {
  const ua = navigator.userAgent;
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Macintosh|Mac OS/i.test(ua)) return 'Mac';
  if (/Android/i.test(ua)) return 'Android';
  if (/Windows/i.test(ua)) return 'Windows';
  return 'Browser';
}
