import type { Book } from '../types';

declare const __PDFJS_VERSION__: string | undefined;

export type PdfJsModule = typeof import('pdfjs-dist');
export type PdfDocumentProxy = import('pdfjs-dist').PDFDocumentProxy;
export type PdfPageProxy = import('pdfjs-dist').PDFPageProxy;
export type PdfDocumentLoadingTask = import('pdfjs-dist').PDFDocumentLoadingTask;

const PDFJS_VERSION = typeof __PDFJS_VERSION__ === 'string' && __PDFJS_VERSION__ ? __PDFJS_VERSION__ : '5.5.207';
export const PDFJS_ASSET_BASE = `/folio/pdfjs/${PDFJS_VERSION}/`;

const RANGE_THRESHOLD_BYTES = 2 * 1024 * 1024;
const RANGE_CHUNK_SIZE = 256 * 1024;

let pdfjsPromise: Promise<PdfJsModule> | null = null;

export async function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist').then((mod) => {
      if (mod.GlobalWorkerOptions) {
        mod.GlobalWorkerOptions.workerSrc = `${PDFJS_ASSET_BASE}pdf.worker.min.mjs`;
      }
      return mod;
    });
  }
  return pdfjsPromise;
}

function createRangeTransport(
  pdfjs: PdfJsModule,
  url: string,
  length: number
) {
  const controllers = new Set<AbortController>();
  const inflight = new Set<string>();
  let fullBufferCache: Promise<Uint8Array> | null = null;
  let aborted = false;

  class FolioPdfRangeTransport extends pdfjs.PDFDataRangeTransport {
    constructor() {
      super(length, null);
    }

    override requestDataRange(begin: number, end: number): void {
      if (aborted) return;
      const safeBegin = Math.max(0, Math.min(begin, length));
      const safeEnd = Math.max(safeBegin, Math.min(end, length));
      if (safeEnd <= safeBegin) {
        this.onDataRange(safeBegin, new Uint8Array(0));
        return;
      }
      const key = `${safeBegin}-${safeEnd}`;
      if (inflight.has(key)) return;
      inflight.add(key);

      const ctrl = new AbortController();
      controllers.add(ctrl);

      const finish = () => {
        inflight.delete(key);
        controllers.delete(ctrl);
      };

      const fetchFullFallback = async (): Promise<Uint8Array> => {
        if (!fullBufferCache) {
          fullBufferCache = fetch(url, {
            credentials: 'same-origin',
            signal: ctrl.signal,
          }).then(async (r) => {
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            return new Uint8Array(await r.arrayBuffer());
          });
        }
        const buf = await fullBufferCache;
        return buf.subarray(safeBegin, Math.min(safeEnd, buf.byteLength));
      };

      fetch(url, {
        headers: {
          Range: `bytes=${safeBegin}-${safeEnd - 1}`,
        },
        credentials: 'same-origin',
        signal: ctrl.signal,
      })
        .then(async (res) => {
          if (aborted) return;
          if (res.status === 206) {
            const buf = new Uint8Array(await res.arrayBuffer());
            if (!aborted) this.onDataRange(safeBegin, buf);
            return;
          }
          if (res.status === 200) {
            const full = new Uint8Array(await res.arrayBuffer());
            fullBufferCache = Promise.resolve(full);
            if (!aborted) {
              this.onDataRange(safeBegin, full.subarray(safeBegin, Math.min(safeEnd, full.byteLength)));
            }
            return;
          }
          throw new Error(`HTTP ${res.status}`);
        })
        .catch(async (err) => {
          if (aborted || (err as Error)?.name === 'AbortError') return;
          try {
            const slice = await fetchFullFallback();
            if (!aborted) this.onDataRange(safeBegin, slice);
          } catch {
            // Transport error will surface via PDF loading task rejection
          }
        })
        .finally(finish);
    }

    override abort(): void {
      aborted = true;
      for (const c of controllers) {
        try {
          c.abort();
        } catch {
          // ignore
        }
      }
      controllers.clear();
      inflight.clear();
    }
  }

  return new FolioPdfRangeTransport();
}

export interface OpenPdfOptions {
  password?: string;
  onPassword?: (updatePassword: (pw: string) => void, reason: number) => void;
  onProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
}

export interface OpenedPdfHandle {
  pdfjs: PdfJsModule;
  doc: PdfDocumentProxy;
  loadingTask: PdfDocumentLoadingTask;
  destroy: () => Promise<void>;
}

function commonDocParams() {
  return {
    cMapUrl: `${PDFJS_ASSET_BASE}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${PDFJS_ASSET_BASE}standard_fonts/`,
    wasmUrl: `${PDFJS_ASSET_BASE}wasm/`,
    iccUrl: `${PDFJS_ASSET_BASE}iccs/`,
    useSystemFonts: true,
    isEvalSupported: false,
    enableXfa: false,
  };
}

async function probeRemoteLength(url: string, signal?: AbortSignal): Promise<{ length: number; supportsRange: boolean }> {
  try {
    const res = await fetch(url, { method: 'HEAD', credentials: 'same-origin', signal });
    if (!res.ok) return { length: 0, supportsRange: false };
    const len = Number.parseInt(res.headers.get('content-length') ?? '0', 10);
    const accept = (res.headers.get('accept-ranges') ?? '').toLowerCase();
    return {
      length: Number.isFinite(len) && len > 0 ? len : 0,
      supportsRange: accept.includes('bytes'),
    };
  } catch {
    return { length: 0, supportsRange: false };
  }
}

export async function openPdfDocument(
  book: Pick<Book, 'localFile' | 'epubUrl' | 'fileSizeBytes'>,
  options: OpenPdfOptions = {}
): Promise<OpenedPdfHandle> {
  const pdfjs = await loadPdfJs();
  const baseParams = {
    ...commonDocParams(),
    ...(options.password ? { password: options.password } : {}),
  };

  let loadingTask: PdfDocumentLoadingTask;

  if (book.localFile) {
    const ab = await book.localFile.arrayBuffer();
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    loadingTask = pdfjs.getDocument({
      ...baseParams,
      data: new Uint8Array(ab),
    });
  } else if (book.epubUrl) {
    let totalLen = book.fileSizeBytes > 0 ? book.fileSizeBytes : 0;
    let useRange = totalLen > RANGE_THRESHOLD_BYTES;

    if (totalLen <= 0) {
      const probed = await probeRemoteLength(book.epubUrl, options.signal);
      totalLen = probed.length;
      useRange = probed.supportsRange && totalLen > RANGE_THRESHOLD_BYTES;
    }

    if (useRange && totalLen > RANGE_THRESHOLD_BYTES) {
      const range = createRangeTransport(pdfjs, book.epubUrl, totalLen);
      loadingTask = pdfjs.getDocument({
        ...baseParams,
        range,
        length: totalLen,
        rangeChunkSize: RANGE_CHUNK_SIZE,
        disableAutoFetch: true,
        disableStream: true,
      });
    } else {
      const res = await fetch(book.epubUrl, {
        credentials: 'same-origin',
        signal: options.signal,
      });
      if (!res.ok) {
        throw new Error(`无法加载 PDF 原件（HTTP ${res.status}）`);
      }
      const ab = await res.arrayBuffer();
      if (options.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      loadingTask = pdfjs.getDocument({
        ...baseParams,
        data: new Uint8Array(ab),
      });
    }
  } else {
    throw new Error('缺少可读取的 PDF 原件地址');
  }

  if (options.onPassword) {
    loadingTask.onPassword = options.onPassword;
  }
  if (options.onProgress) {
    loadingTask.onProgress = ({ loaded, total }: { loaded: number; total: number }) => {
      options.onProgress?.(loaded, total);
    };
  }

  const onAbort = () => {
    void loadingTask.destroy().catch(() => {});
  };
  options.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const doc = await loadingTask.promise;
    return {
      pdfjs,
      doc,
      loadingTask,
      destroy: async () => {
        options.signal?.removeEventListener('abort', onAbort);
        try {
          await doc.destroy();
        } catch {
          // ignore
        }
        try {
          await loadingTask.destroy();
        } catch {
          // ignore
        }
      },
    };
  } catch (err) {
    options.signal?.removeEventListener('abort', onAbort);
    try {
      await loadingTask.destroy();
    } catch {
      // ignore
    }
    throw err;
  }
}
