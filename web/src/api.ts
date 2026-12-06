import type {
  Book,
  BookFormat,
  Bookmark,
  Chapter,
  DailyStat,
  Highlight,
  HighlightColor,
  ShelfStatus,
} from './types';

const API_BASE = '/folio/api';
const CHUNK_SIZE = 16 * 1024 * 1024; // 16 MiB (<= 32 MiB server limit)
const SUPPORTED_FORMATS = new Set<BookFormat>(['epub', 'pdf', 'mobi', 'azw3', 'txt', 'md']);

export interface LibraryPayload {
  books: Book[];
  bookmarks: Bookmark[];
  highlights: Highlight[];
  dailyStats: DailyStat[];
  annualGoal: number;
}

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
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export function fetchLibrary(): Promise<LibraryPayload> {
  return requestJSON<LibraryPayload>('/library');
}

export async function fetchBookChapters(bookId: string): Promise<Chapter[]> {
  const data = await requestJSON<{ chapters: Chapter[] }>(`/books/${encodeURIComponent(bookId)}/chapters`);
  return data.chapters ?? [];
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
}

export async function patchBookApi(bookId: string, patch: BookUpdatePayload): Promise<Book> {
  const data = await requestJSON<{ book: Book }>(`/books/${encodeURIComponent(bookId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return data.book;
}

export async function uploadBookCoverApi(bookId: string, file: File): Promise<Book> {
  const form = new FormData();
  form.append('cover', file);
  const data = await requestJSON<{ book: Book }>(`/books/${encodeURIComponent(bookId)}/cover`, {
    method: 'POST',
    body: form,
  });
  return data.book;
}

export async function trashBookApi(bookId: string): Promise<Book> {
  const data = await requestJSON<{ book: Book }>(`/books/${encodeURIComponent(bookId)}`, {
    method: 'DELETE',
  });
  return data.book;
}

export async function restoreBookApi(bookId: string): Promise<Book> {
  const data = await requestJSON<{ book: Book }>(`/books/${encodeURIComponent(bookId)}/restore`, {
    method: 'POST',
  });
  return data.book;
}

export async function purgeBookApi(bookId: string): Promise<void> {
  await requestJSON<{ purged: number }>('/books/purge', {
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
    text: string;
    color: HighlightColor;
    note?: string;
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

export async function updateHighlightNoteApi(
  bookId: string,
  highlightId: string,
  note: string
): Promise<Highlight> {
  const data = await requestJSON<{ highlight: Highlight }>(
    `/books/${encodeURIComponent(bookId)}/highlights/${encodeURIComponent(highlightId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ note }),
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

export async function recordReadingSessionApi(payload: {
  id: string;
  bookId: string;
  startedAt: string;
  endedAt: string;
  activeSeconds: number;
  completed?: boolean;
}): Promise<DailyStat[]> {
  const data = await requestJSON<{ ok: boolean; dailyStats?: DailyStat[] }>('/stats/sessions', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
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
  onProgress: (stage: 'hashing' | 'uploading' | 'indexing', progress: number) => void
): Promise<{ book: Book; duplicate: boolean }> {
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
    upload?: { id: string; uploadedOffset: number; totalSize: number };
  }>('/uploads', {
    method: 'POST',
    body: JSON.stringify({
      sha256,
      filename: file.name,
      totalSize: file.size,
    }),
  });

  if (init.duplicate && init.book) {
    return { book: init.book, duplicate: true };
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
  const done = await requestJSON<{ book: Book; duplicate: boolean }>(
    `/uploads/${encodeURIComponent(uploadId)}/complete`,
    { method: 'POST' }
  );
  return { book: done.book, duplicate: done.duplicate };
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
