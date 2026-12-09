import {
  AppleFontId,
  ReaderSettings,
  ReaderThemeId,
  ThemeTypographyConfig,
} from './types';

export interface AppleFontSpec {
  id: AppleFontId;
  label: string;
  previewSample: string;
  cssFamily: string;
}

export const APPLE_FONTS: AppleFontSpec[] = [
  {
    id: 'pingfang',
    label: '苹方',
    previewSample: '苹方 · PingFang SC',
    cssFamily: '"PingFang SC", -apple-system, BlinkMacSystemFont, "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  },
  {
    id: 'songti',
    label: '宋体',
    previewSample: '宋体 · Songti SC',
    cssFamily: '"Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", Georgia, serif',
  },
  {
    id: 'kaiti',
    label: '楷体',
    previewSample: '楷体 · Kaiti SC',
    cssFamily: '"Kaiti SC", "STKaiti", "BiauKai", "KaiTi", serif',
  },
  {
    id: 'heiti',
    label: '黑体',
    previewSample: '黑体 · Heiti SC',
    cssFamily: '"Heiti SC", "STHeiti", "PingFang SC", sans-serif',
  },
  {
    id: 'yuanti',
    label: '圆体',
    previewSample: '圆体 · Yuanti SC',
    cssFamily: '"Yuanti SC", "STYuanti", "PingFang SC", sans-serif',
  },
  {
    id: 'georgia',
    label: 'Georgia',
    previewSample: 'Georgia Serif',
    cssFamily: 'Georgia, "New York", "Songti SC", serif',
  },
];

export const APPLE_FONT_MAP: Record<AppleFontId, AppleFontSpec> = APPLE_FONTS.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<AppleFontId, AppleFontSpec>
);

export interface AppleThemePalette {
  bg: string;
  fg: string;
  muted: string;
  accent: string;
  surface: string;
  border: string;
  modalBg: string;
  cardBg: string;
  isDark: boolean;
}

export interface AppleThemePreset {
  id: ReaderThemeId;
  name: string;
  alwaysDark?: boolean;
  swatchBg: string;
  swatchFg: string;
  swatchBold?: boolean;
  swatchSerif?: boolean;
  defaults: ThemeTypographyConfig;
  light: AppleThemePalette;
  dark: AppleThemePalette;
}

export const APPLE_BOOK_THEMES: Record<ReaderThemeId, AppleThemePreset> = {
  original: {
    id: 'original',
    name: '原始',
    swatchBg: '#FDFDFD',
    swatchFg: '#1D1D1F',
    defaults: {
      followBookFont: true,
      customFontScope: 'body',
      fontFamily: 'pingfang',
      quoteFontEnabled: false,
      quoteFontFamily: 'kaiti',
      boldText: false,
      customLayoutEnabled: false,
      lineHeight: 1.5,
      letterSpacing: 0,
      wordSpacing: 0,
      marginPercent: 0,
      columns: 'auto',
      justifyText: false,
      scrollMode: false,
    },
    light: {
      bg: '#FFFFFF',
      fg: '#1D1D1F',
      muted: '#86868B',
      accent: '#1D1D1F',
      surface: '#F5F5F7',
      border: 'rgba(0, 0, 0, 0.08)',
      modalBg: '#F2F2F5',
      cardBg: '#FFFFFF',
      isDark: false,
    },
    dark: {
      bg: '#000000',
      fg: '#E5E5EA',
      muted: '#8E8E93',
      accent: '#FFFFFF',
      surface: '#1C1C1E',
      border: 'rgba(255, 255, 255, 0.12)',
      modalBg: '#1C1C1E',
      cardBg: '#2C2C2E',
      isDark: true,
    },
  },
  quiet: {
    id: 'quiet',
    name: '安静',
    alwaysDark: true,
    swatchBg: '#3F3F42',
    swatchFg: '#A8A8AE',
    defaults: {
      followBookFont: true,
      customFontScope: 'body',
      fontFamily: 'pingfang',
      quoteFontEnabled: false,
      quoteFontFamily: 'kaiti',
      boldText: false,
      customLayoutEnabled: false,
      lineHeight: 1.55,
      letterSpacing: 0,
      wordSpacing: 0,
      marginPercent: 0,
      columns: 'auto',
      justifyText: false,
      scrollMode: false,
    },
    light: {
      bg: '#3F3F42',
      fg: '#B8B8BE',
      muted: '#8A8A91',
      accent: '#D1D1D6',
      surface: '#4A4A4E',
      border: 'rgba(255, 255, 255, 0.10)',
      modalBg: '#323235',
      cardBg: '#3E3E42',
      isDark: true,
    },
    dark: {
      bg: '#2A2A2D',
      fg: '#AEAEB2',
      muted: '#7A7A80',
      accent: '#D1D1D6',
      surface: '#36363A',
      border: 'rgba(255, 255, 255, 0.10)',
      modalBg: '#242427',
      cardBg: '#323236',
      isDark: true,
    },
  },
  paper: {
    id: 'paper',
    name: '纸张',
    swatchBg: '#E8E8E8',
    swatchFg: '#1D1D1F',
    defaults: {
      followBookFont: true,
      customFontScope: 'body',
      fontFamily: 'pingfang',
      quoteFontEnabled: false,
      quoteFontFamily: 'kaiti',
      boldText: false,
      customLayoutEnabled: true,
      lineHeight: 1.45,
      letterSpacing: -2,
      wordSpacing: 0,
      marginPercent: 0,
      columns: 'auto',
      justifyText: false,
      scrollMode: false,
    },
    light: {
      bg: '#E8E8E8',
      fg: '#1D1D1F',
      muted: '#76767A',
      accent: '#1D1D1F',
      surface: '#F2F2F2',
      border: 'rgba(0, 0, 0, 0.08)',
      modalBg: '#EAEAEA',
      cardBg: '#F9F9F9',
      isDark: false,
    },
    dark: {
      bg: '#1C1C1E',
      fg: '#D1D1D6',
      muted: '#8E8E93',
      accent: '#F5F5F7',
      surface: '#2C2C2E',
      border: 'rgba(255, 255, 255, 0.11)',
      modalBg: '#232326',
      cardBg: '#2E2E32',
      isDark: true,
    },
  },
  bold: {
    id: 'bold',
    name: '粗体',
    swatchBg: '#FDFDFD',
    swatchFg: '#000000',
    swatchBold: true,
    defaults: {
      followBookFont: true,
      customFontScope: 'body',
      fontFamily: 'pingfang',
      quoteFontEnabled: false,
      quoteFontFamily: 'kaiti',
      boldText: true,
      customLayoutEnabled: false,
      lineHeight: 1.55,
      letterSpacing: 0,
      wordSpacing: 0,
      marginPercent: 0,
      columns: 'auto',
      justifyText: false,
      scrollMode: false,
    },
    light: {
      bg: '#FFFFFF',
      fg: '#000000',
      muted: '#75757A',
      accent: '#000000',
      surface: '#F4F4F6',
      border: 'rgba(0, 0, 0, 0.09)',
      modalBg: '#F2F2F4',
      cardBg: '#FFFFFF',
      isDark: false,
    },
    dark: {
      bg: '#000000',
      fg: '#FFFFFF',
      muted: '#98989D',
      accent: '#FFFFFF',
      surface: '#1C1C1E',
      border: 'rgba(255, 255, 255, 0.13)',
      modalBg: '#1C1C1E',
      cardBg: '#2C2C2E',
      isDark: true,
    },
  },
  calm: {
    id: 'calm',
    name: '平静',
    swatchBg: '#EDDDC0',
    swatchFg: '#2B2318',
    defaults: {
      followBookFont: true,
      customFontScope: 'body',
      fontFamily: 'songti',
      quoteFontEnabled: false,
      quoteFontFamily: 'kaiti',
      boldText: false,
      customLayoutEnabled: false,
      lineHeight: 1.55,
      letterSpacing: 0,
      wordSpacing: 0,
      marginPercent: 0,
      columns: 'auto',
      justifyText: false,
      scrollMode: false,
    },
    light: {
      bg: '#EDDDC0',
      fg: '#2B2318',
      muted: '#7D6E59',
      accent: '#2B2318',
      surface: '#E4D2B2',
      border: 'rgba(43, 35, 24, 0.10)',
      modalBg: '#EBD9B9',
      cardBg: '#F5EBD8',
      isDark: false,
    },
    dark: {
      bg: '#2A251F',
      fg: '#DDD0BC',
      muted: '#9E907C',
      accent: '#F0E5D3',
      surface: '#352F27',
      border: 'rgba(221, 208, 188, 0.12)',
      modalBg: '#26211B',
      cardBg: '#342E26',
      isDark: true,
    },
  },
  focus: {
    id: 'focus',
    name: '专注',
    swatchBg: '#FDFAEF',
    swatchFg: '#1E1B16',
    defaults: {
      followBookFont: true,
      customFontScope: 'body',
      fontFamily: 'pingfang',
      quoteFontEnabled: false,
      quoteFontFamily: 'kaiti',
      boldText: false,
      customLayoutEnabled: false,
      lineHeight: 1.6,
      letterSpacing: 0,
      wordSpacing: 0,
      marginPercent: 4,
      columns: 'auto',
      justifyText: false,
      scrollMode: false,
    },
    light: {
      bg: '#FDFAEF',
      fg: '#1E1B16',
      muted: '#827C70',
      accent: '#1E1B16',
      surface: '#F4F0E2',
      border: 'rgba(30, 27, 22, 0.08)',
      modalBg: '#F6F2E5',
      cardBg: '#FFFDF7',
      isDark: false,
    },
    dark: {
      bg: '#1C1B18',
      fg: '#E5E0D2',
      muted: '#948F82',
      accent: '#F5F1E6',
      surface: '#282622',
      border: 'rgba(229, 224, 210, 0.12)',
      modalBg: '#201F1C',
      cardBg: '#2C2A26',
      isDark: true,
    },
  },
};

export const APPLE_THEME_ORDER: ReaderThemeId[] = [
  'original',
  'quiet',
  'paper',
  'bold',
  'calm',
  'focus',
];

export function resolveAppleTheme(
  themeId: ReaderThemeId,
  darkAppearance: boolean
): AppleThemePalette {
  const preset = APPLE_BOOK_THEMES[themeId] ?? APPLE_BOOK_THEMES.paper;
  return darkAppearance ? preset.dark : preset.light;
}

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  theme: 'paper',
  darkAppearance: false,
  fontSize: 20,
  paragraphGap: 0.85,
  firstLineIndent: true,
  pageTurnAnimation: 'slide',
  ...APPLE_BOOK_THEMES.paper.defaults,
  customizedThemes: {},
  pdfViewMode: 'scroll',
  pdfMarginCrop: 'off',
  pdfCropPercent: 8,
  pdfZoom: 100,
  pdfSeparateCover: true,
  pdfInvertDark: false,
  pdfColorMode: 'original',
  pdfRotation: 0,
  pdfShowThumbnails: false,
};
