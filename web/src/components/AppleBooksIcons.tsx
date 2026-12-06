import React from 'react';

interface IconProps {
  size?: number;
  className?: string;
  color?: string;
}

/** 1. Left pill: 目录 (SF list.bullet) */
export const IconTocList: React.FC<IconProps> = ({ size = 18, color = 'currentColor', className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <circle cx="3.6" cy="5.5" r="1.15" fill={color} />
    <circle cx="3.6" cy="10" r="1.15" fill={color} />
    <circle cx="3.6" cy="14.5" r="1.15" fill={color} />
    <path
      d="M7 5.5h9.6M7 10h9.6M7 14.5h9.6"
      stroke={color}
      strokeWidth="1.55"
      strokeLinecap="round"
    />
  </svg>
);

/** 2. Left pill: 书签列表 (exact macOS Books landscape rectangle + top-right bookmark tab) */
export const IconBookmarksList: React.FC<IconProps> = ({ size = 18, color = 'currentColor', className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <rect x="2.2" y="3.8" width="15.6" height="12.4" rx="2.4" stroke={color} strokeWidth="1.45" />
    <path
      d="M12.2 4.2h3.1v5.6l-1.55-1.25L12.2 9.8V4.2Z"
      fill={color}
    />
  </svg>
);

/** 3. Left pill: 高亮标记和笔记 (exact macOS Books card with solid header strip + 2 lines) */
export const IconHighlightsNotes: React.FC<IconProps> = ({ size = 18, color = 'currentColor', className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <rect x="2.8" y="3.5" width="14.4" height="13" rx="2.5" stroke={color} strokeWidth="1.45" />
    <path
      d="M3.2 5.9C3.2 4.7 4.1 3.9 5.3 3.9h9.4c1.2 0 2.1.8 2.1 2v1.2H3.2V5.9Z"
      fill={color}
    />
    <path
      d="M6.2 10.2h7.6M6.2 13.1h5.1"
      stroke={color}
      strokeWidth="1.35"
      strokeLinecap="round"
    />
  </svg>
);

/** 4. Right pill: 搜索 (SF magnifyingglass) */
export const IconSearch: React.FC<IconProps> = ({ size = 17, color = 'currentColor', className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <circle cx="8.9" cy="8.9" r="5.6" stroke={color} strokeWidth="1.65" />
    <path d="M13.1 13.1L17.1 17.1" stroke={color} strokeWidth="1.75" strokeLinecap="round" />
  </svg>
);

/** 5. Standalone circular pill: 书签 (SF bookmark / bookmark.fill) */
export const IconBookmarkRibbon: React.FC<IconProps & { filled?: boolean }> = ({
  size = 17,
  color = 'currentColor',
  filled = false,
  className,
}) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <path
      d="M5.4 3.4C5.4 2.75 5.92 2.25 6.56 2.25h6.88c.64 0 1.16.5 1.16 1.15v13.75c0 .45-.52.71-.88.43L10 14.65l-3.72 2.93c-.36.28-.88.02-.88-.43V3.4Z"
      fill={filled ? color : 'none'}
      stroke={color}
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
  </svg>
);

/** 6. Theme popover top-right button: 外观切换 (SF circle.lefthalf.filled) */
export const IconAppearanceToggle: React.FC<IconProps & { active?: boolean }> = ({
  size = 18,
  color = 'currentColor',
  active = false,
  className,
}) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <circle cx="10" cy="10" r="7.2" stroke={color} strokeWidth="1.6" />
    <path
      d={
        active
          ? 'M10 2.8A7.2 7.2 0 0 1 10 17.2V2.8Z'
          : 'M10 2.8A7.2 7.2 0 0 0 10 17.2V2.8Z'
      }
      fill={color}
    />
  </svg>
);

/** 7. Theme popover bottom button: 自定义 (SF gearshape) */
export const IconGearApple: React.FC<IconProps> = ({ size = 16, color = 'currentColor', className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <circle cx="10" cy="10" r="2.7" stroke={color} strokeWidth="1.5" />
    <path
      d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M15.3 4.7l-1.4 1.4M6.1 13.9l-1.4 1.4"
      stroke={color}
      strokeWidth="1.65"
      strokeLinecap="round"
    />
    <circle cx="10" cy="10" r="5.3" stroke={color} strokeWidth="1.45" />
  </svg>
);

/** 8. Customize modal: 行间距 icon */
export const IconLineHeight: React.FC<IconProps> = ({ size = 18, color = 'currentColor', className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <path d="M4.5 5v10M2.8 6.8L4.5 5l1.7 1.8M2.8 13.2L4.5 15l1.7-1.8" stroke={color} strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M8.8 6h8.2M8.8 10h8.2M8.8 14h8.2" stroke={color} strokeWidth="1.45" strokeLinecap="round" />
  </svg>
);

/** 9. Customize modal: 字符间距 icon (甲乙丙 + ↔) */
export const IconLetterSpacing: React.FC<IconProps> = ({ size = 20, color = 'currentColor', className }) => (
  <svg width={size} height={size} viewBox="0 0 24 20" fill="none" className={className} aria-hidden="true">
    <text
      x="12"
      y="10.5"
      textAnchor="middle"
      fill={color}
      fontSize="7.4"
      fontWeight="600"
      fontFamily="-apple-system, 'PingFang SC', sans-serif"
    >
      甲乙丙
    </text>
    <path d="M3 15.2h18M4.8 13.5L3 15.2l1.8 1.7M19.2 13.5L21 15.2l-1.8 1.7" stroke={color} strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** 10. Customize modal: 词间距 icon */
export const IconWordSpacing: React.FC<IconProps> = ({ size = 18, color = 'currentColor', className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <path d="M2.6 7.5h4.2M13.2 7.5h4.2" stroke={color} strokeWidth="1.5" strokeLinecap="round" />
    <path d="M5.5 12.8h9M7.2 11.2L5.5 12.8l1.7 1.6M12.8 11.2l1.7 1.6-1.7 1.6" stroke={color} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** 11. Customize modal: 页边空白 icon */
export const IconPageMargin: React.FC<IconProps> = ({ size = 18, color = 'currentColor', className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <rect x="2.6" y="3.8" width="14.8" height="12.4" rx="2.2" stroke={color} strokeWidth="1.4" />
    <rect x="5.4" y="6.2" width="9.2" height="7.6" rx="1" fill={color} opacity="0.28" />
  </svg>
);

/** 12. Footer bottom-left: 跳转返回 icon (solid circle + white counter-clockwise arrow) */
export const IconJumpBack: React.FC<IconProps> = ({ size = 15, color = 'currentColor', className }) => (
  <svg width={size} height={size} viewBox="0 0 18 18" fill="none" className={className} aria-hidden="true">
    <circle cx="9" cy="9" r="8" fill={color} />
    <path
      d="M7.6 6.4L5.3 8.4l2.3 2M5.7 8.4h4.4a2.4 2.4 0 1 1 0 4.8H8.6"
      stroke="var(--ab-jump-arrow, #FFFFFF)"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** 13. Side edge tall slender chevron (< / >) */
export const IconPageChevron: React.FC<{ dir: 'left' | 'right'; className?: string }> = ({ dir, className }) => (
  <svg width="16" height="30" viewBox="0 0 16 30" fill="none" className={className} aria-hidden="true">
    <path
      d={dir === 'left' ? 'M11.5 5.5L4.5 15L11.5 24.5' : 'M4.5 5.5L11.5 15L4.5 24.5'}
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** 14. Back to library chevron */
export const IconBackChevron: React.FC<IconProps> = ({ size = 17, color = 'currentColor', className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <path d="M12.4 4.5L6.9 10l5.5 5.5" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** 15. macOS pop-up select up/down chevron */
export const IconUpDownChevrons: React.FC<IconProps> = ({ size = 12, color = 'currentColor', className }) => (
  <svg width={size} height={size} viewBox="0 0 14 14" fill="none" className={className} aria-hidden="true">
    <path d="M4.2 5.4L7 2.8l2.8 2.6M4.2 8.6L7 11.2l2.8-2.6" stroke={color} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** 16. Customize modal: 跟随原书字体 (SF book.pages / open book typography) */
export const IconBookFont: React.FC<IconProps> = ({ size = 17, color = 'currentColor', className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <path
      d="M10 5.3c-1.5-1.15-3.95-1.5-6.25-1.05-.55.1-.95.58-.95 1.15v9.25c0 .65.58 1.15 1.22 1.04 2.1-.38 4.25-.05 5.98 1.06 1.73-1.11 3.88-1.44 5.98-1.06.64.11 1.22-.39 1.22-1.04V5.4c0-.57-.4-1.05-.95-1.15-2.3-.45-4.75-.1-6.25 1.05Z"
      stroke={color}
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    <path d="M10 5.4v11.1" stroke={color} strokeWidth="1.3" strokeLinecap="round" />
    <path d="M5.2 7.8h2.6M5.2 10.6h2.6M12.2 7.8h2.6M12.2 10.6h2.2" stroke={color} strokeWidth="1.25" strokeLinecap="round" opacity="0.72" />
  </svg>
);

/** 17. Customize modal: 自定义字体应用范围 (paragraph lines with highlighted inline span) */
export const IconFontScope: React.FC<IconProps> = ({ size = 17, color = 'currentColor', className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <path d="M3.2 5.4h13.6" stroke={color} strokeWidth="1.45" strokeLinecap="round" />
    <path d="M3.2 10h5.4" stroke={color} strokeWidth="1.45" strokeLinecap="round" />
    <rect x="10.4" y="8.3" width="6.4" height="3.4" rx="1.4" fill={color} opacity="0.28" stroke={color} strokeWidth="1.25" />
    <path d="M3.2 14.6h10.8" stroke={color} strokeWidth="1.45" strokeLinecap="round" />
  </svg>
);

/** 18. Customize modal: 引号对话特殊字体 (SF quote.opening typographic double quote) */
export const IconQuoteFont: React.FC<IconProps> = ({ size = 17, color = 'currentColor', className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <path
      d="M8.6 6.2c-2.35 1.15-3.9 3.05-3.9 5.5 0 1.45.95 2.45 2.25 2.45 1.2 0 2.05-.9 2.05-2.05 0-1.15-.85-1.95-1.95-1.95-.25 0-.5.04-.72.12.28-1.22 1.18-2.32 2.75-3.05l-.48-1.02Z"
      fill={color}
    />
    <path
      d="M15.1 6.2c-2.35 1.15-3.9 3.05-3.9 5.5 0 1.45.95 2.45 2.25 2.45 1.2 0 2.05-.9 2.05-2.05 0-1.15-.85-1.95-1.95-1.95-.25 0-.5.04-.72.12.28-1.22 1.18-2.32 2.75-3.05l-.48-1.02Z"
      fill={color}
    />
  </svg>
);

/** 19. TOC popover header: 定位当前章节 (SF scope / crosshair) */
export const IconLocateTarget: React.FC<IconProps> = ({ size = 15, color = 'currentColor', className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <circle cx="10" cy="10" r="5.5" stroke={color} strokeWidth="1.5" />
    <circle cx="10" cy="10" r="1.8" fill={color} />
    <path d="M10 2.2v2.4M10 15.4v2.4M2.2 10h2.4M15.4 10h2.4" stroke={color} strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);
