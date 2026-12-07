declare module '*/vendor/foliate-js/view.js' {
  export class FoliateView extends HTMLElement {
    book: any;
    renderer: HTMLElement & {
      page?: number;
      pages?: number;
      scrolled?: boolean;
      size?: number;
      viewSize?: number;
      start?: number;
      end?: number;
      heads?: HTMLElement[];
      feet?: HTMLElement[];
      setStyles?: (css: string) => void;
      goTo?: (target: any) => Promise<void>;
      prev?: (distance?: number) => Promise<void>;
      next?: (distance?: number) => Promise<void>;
      prevSection?: () => Promise<void>;
      nextSection?: () => Promise<void>;
      swipeStart?: () => boolean;
      swipeMove?: (deltaX: number) => void;
      swipeEnd?: (velocityX: number) => void;
      getContents?: () => Array<{ index: number; doc: Document }>;
      destroy?: () => void;
    };
    lastLocation?: {
      section?: { current: number; total: number };
      cfi?: string;
      range?: Range;
    } | null;
    open(book: any): Promise<void>;
    close(): void;
    init(opts: { lastLocation?: any; showTextStart?: boolean }): Promise<void>;
    goTo(target: any): Promise<any>;
    goToFraction(frac: number): Promise<void>;
    prev(distance?: number): Promise<void>;
    next(distance?: number): Promise<void>;
    goLeft(): Promise<void>;
    goRight(): Promise<void>;
    getCFI(index: number, range?: Range): string;
    addAnnotation(annotation: { value: string; color: string }): Promise<unknown>;
    deleteAnnotation(annotation: { value: string }): Promise<unknown>;
    resolveNavigation(target: any): { index: number; anchor?: any };
    search(opts: { query: string; index?: number; wholeWords?: boolean; matchCase?: boolean }): AsyncGenerator<any, void, unknown>;
    clearSearch?: () => void;
  }
  export function makeBook(file: File | Blob | string): Promise<any>;
}

declare module '*/vendor/foliate-js/epub.js' {
  export class EPUB {
    constructor(loader: {
      loadText: (href: string) => Promise<string | null> | string | null;
      loadBlob: (href: string) => Promise<Blob | null> | Blob | null;
      getSize: (href: string) => number;
      sha1?: (str: string) => Promise<Uint8Array>;
      getDirectURL?: (href: string) => string | null;
    });
    init(): Promise<any>;
  }
}

declare module '*/vendor/foliate-js/paginator.js' {}

declare module '*/vendor/foliate-js/overlayer.js' {
  export class Overlayer {
    static highlight(rects: Iterable<DOMRect>, options?: { color?: string }): SVGElement;
    static underline(rects: Iterable<DOMRect>, options?: { color?: string; writingMode?: string }): SVGElement;
  }
}
