export type BookFormat = 'epub' | 'pdf' | 'mobi' | 'azw3' | 'txt' | 'md';
export type ShelfStatus = 'unread' | 'reading' | 'finished' | 'archived';
export type VisibilityScope = 'normal' | 'hidden';

// Exact 6 Apple Books themes (macOS Tahoe / Sequoia)
export type ReaderThemeId = 'original' | 'quiet' | 'paper' | 'bold' | 'calm' | 'focus';
export type AppleFontId = 'pingfang' | 'songti' | 'kaiti' | 'heiti' | 'yuanti' | 'georgia';
export type CustomFontScope = 'body' | 'all';
export type ColumnSetting = 'auto' | 1 | 2;
export type PageTurnAnimation = 'slide' | 'none';
export type PdfViewMode = 'scroll' | 'fit-width' | 'fit-page' | 'dual';
export type PdfColorMode = 'original' | 'tint' | 'dark-invert';
export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple' | 'red';
export type HighlightStyle = 'highlight' | 'underline' | 'squiggly';
export type BookNoteKind = 'book' | 'chapter';

export interface Chapter {
  index: number;
  title: string;
  paragraphs: string[];
  footnote?: { id: string; text: string };
  illustration?: { caption: string; subtitle: string; palette: [string, string] };
}

export type TocItemKind = 'volume' | 'chapter' | 'frontmatter' | 'backmatter';

export interface TocItem {
  index: number;
  title: string;
  href?: string;
  depth?: number;
  kind?: TocItemKind;
  wordCount?: number;
  chapterCount?: number;
  coverEntry?: string;
}

export interface ReadingLocation {
  chapterIndex: number;
  sectionPage?: number;
  cfi?: string;
  href?: string;
}

export interface Bookmark extends ReadingLocation {
  id: string;
  bookId: string;
  chapterTitle: string;
  pageNumber?: number;
  percent: number;
  excerpt: string;
  createdAt: string;
}

export interface Highlight {
  id: string;
  bookId: string;
  chapterIndex: number;
  cfi?: string;
  chapterTitle: string;
  pageNumber: number;
  percent?: number;
  text: string;
  note?: string;
  color: HighlightColor;
  style: HighlightStyle;
  tags: string[];
  pinned?: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface HighlightPatchPayload {
  note?: string;
  color?: HighlightColor;
  style?: HighlightStyle;
  tags?: string[];
  pinned?: boolean;
}

export interface BookNote {
  id: string;
  bookId: string;
  kind: BookNoteKind;
  chapterIndex: number;
  chapterTitle?: string;
  title?: string;
  content: string;
  tags: string[];
  pinned?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BookNoteCreatePayload {
  kind: BookNoteKind;
  chapterIndex?: number;
  chapterTitle?: string;
  title?: string;
  content: string;
  tags?: string[];
  pinned?: boolean;
}

export interface BookNotePatchPayload {
  title?: string;
  content?: string;
  chapterIndex?: number;
  chapterTitle?: string;
  tags?: string[];
  pinned?: boolean;
}

export interface Book {
  id: string;
  sha256: string;
  format: BookFormat;
  originalFilename: string;
  fileSizeBytes: number;
  title: string;
  titlePinyin?: string;
  author: string;
  series?: string;
  seriesIndex?: number;
  publisher?: string;
  publishedDate?: string;
  description: string;
  tags: string[];
  shelfStatus: ShelfStatus;
  hidden: boolean;
  hasCustomCover: boolean;
  coverUrl?: string;
  epubUrl?: string;
  localFile?: File;
  coverPalette: [string, string, string]; // bg, accent, text
  pageCount: number;
  wordCount: number;
  progressPercent: number;
  progressExact?: number;
  currentChapterIndex: number;
  currentChapterTitle?: string;
  currentVolumeTitle?: string;
  currentVolumePercent?: number;
  lastCfi?: string;
  readingSeconds: number;
  lastReadAt?: string;
  addedAt: string;
  trashedAt?: string;
  chapters: Chapter[];
  volumeCount?: number;
  chapterCount?: number;
  tocCount?: number;
  toc?: TocItem[];
}

export interface ThemeTypographyConfig {
  followBookFont: boolean;          // 跟随原书字体（默认 true）
  customFontScope: CustomFontScope; // 'body' 仅正文（保留特殊字体） | 'all' 应用全文
  fontFamily: AppleFontId;
  quoteFontEnabled: boolean;        // 引号对话特殊字体（关闭跟随原书字体后全局生效，默认 false）
  quoteFontFamily: AppleFontId;     // 引号对话字体（默认 'kaiti'）
  boldText: boolean;
  customLayoutEnabled: boolean;
  lineHeight: number;       // 1.00 - 2.20
  letterSpacing: number;    // -6 to 20 (%)
  wordSpacing: number;      // -10 to 30 (%)
  marginPercent: number;    // -15 to 50 (%)
  columns: ColumnSetting;   // 'auto' | 1 | 2
  justifyText: boolean;     // 使文本两端对齐
  scrollMode: boolean;      // 连续滚动视图
}

export interface ReaderSettings extends ThemeTypographyConfig {
  theme: ReaderThemeId;
  darkAppearance: boolean;
  fontSize: number;         // 14 - 34
  paragraphGap: number;     // em
  firstLineIndent: boolean;
  pageTurnAnimation: PageTurnAnimation;
  customizedThemes: Partial<Record<ReaderThemeId, ThemeTypographyConfig>>;
  // PDF specific
  pdfViewMode: PdfViewMode;
  pdfMarginCrop: 'off' | 'auto' | 'custom';
  pdfCropPercent: number;
  pdfZoom: number;
  pdfSeparateCover: boolean;
  pdfInvertDark: boolean;
  pdfColorMode?: PdfColorMode;
  pdfRotation?: number;
  pdfShowThumbnails?: boolean;
}

export interface UploadTask {
  id: string;
  filename: string;
  sizeBytes: number;
  progress: number;
  stage: 'queued' | 'hashing' | 'uploading' | 'indexing' | 'done' | 'duplicate' | 'error';
  scope: VisibilityScope;
  bookId?: string;
  existingHidden?: boolean;
  trashed?: boolean;
  error?: string;
}

export interface DailyStat {
  date: string;
  label: string;
  minutes: number;
  bookIds: string[];
}
