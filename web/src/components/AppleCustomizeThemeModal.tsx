import React, { useEffect, useMemo, useState } from 'react';
import {
  AppleFontId,
  ColumnSetting,
  CustomFontScope,
  ReaderSettings,
  ThemeTypographyConfig,
} from '../types';
import {
  APPLE_BOOK_THEMES,
  APPLE_FONTS,
  APPLE_FONT_MAP,
  resolveAppleTheme,
} from '../themePresets';
import {
  IconBackChevron,
  IconBookFont,
  IconFontScope,
  IconLetterSpacing,
  IconLineHeight,
  IconPageMargin,
  IconQuoteFont,
  IconUpDownChevrons,
  IconWordSpacing,
} from './AppleBooksIcons';

interface AppleCustomizeThemeModalProps {
  settings: ReaderSettings;
  sampleExcerpt: string;
  onCancel: () => void;
  onSave: (config: ThemeTypographyConfig, isReset?: boolean) => void;
}

const AppleSwitch: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  darkAccent?: boolean;
  isDarkTheme: boolean;
  ariaLabel: string;
}> = ({ checked, onChange, darkAccent = false, isDarkTheme, ariaLabel }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    className={`ab-switch ${checked ? 'checked' : ''} ${darkAccent ? 'dark-accent' : ''} ${isDarkTheme ? 'theme-dark' : ''}`}
    onClick={() => onChange(!checked)}
  >
    <span className="ab-switch-thumb" />
  </button>
);

const AppleRangeSlider: React.FC<{
  value: number;
  min: number;
  max: number;
  step: number;
  disabled?: boolean;
  isDarkTheme: boolean;
  onChange: (val: number) => void;
}> = ({ value, min, max, step, disabled, isDarkTheme, onChange }) => {
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
  return (
    <div className={`ab-slider-wrap ${disabled ? 'disabled' : ''} ${isDarkTheme ? 'theme-dark' : ''}`}>
      <div className="ab-slider-track">
        <div className="ab-slider-fill" style={{ width: `${pct}%` }} />
      </div>
      <input
        type="range"
        className="ab-slider-input"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
};

const BOOK_PREVIEW_SERIF = '"Songti SC", "STSong", "Noto Serif SC", Georgia, serif';
const BOOK_PREVIEW_SPECIAL = '"Kaiti SC", "STKaiti", "BiauKai", serif';

export const AppleCustomizeThemeModal: React.FC<AppleCustomizeThemeModalProps> = ({
  settings,
  sampleExcerpt,
  onCancel,
  onSave,
}) => {
  const palette = resolveAppleTheme(settings.theme, settings.darkAppearance);
  const themePreset = APPLE_BOOK_THEMES[settings.theme] ?? APPLE_BOOK_THEMES.paper;

  const [subView, setSubView] = useState<'main' | 'font' | 'quote-font'>('main');
  const [subViewDir, setSubViewDir] = useState<'none' | 'forward' | 'back'>('none');
  const [draft, setDraft] = useState<ThemeTypographyConfig>({
    followBookFont: settings.followBookFont ?? true,
    customFontScope: settings.customFontScope ?? 'body',
    fontFamily: settings.fontFamily,
    quoteFontEnabled: settings.quoteFontEnabled ?? false,
    quoteFontFamily: settings.quoteFontFamily ?? 'kaiti',
    boldText: settings.boldText,
    customLayoutEnabled: settings.customLayoutEnabled,
    lineHeight: settings.lineHeight,
    letterSpacing: settings.letterSpacing,
    wordSpacing: settings.wordSpacing,
    marginPercent: settings.marginPercent,
    columns: settings.columns,
    justifyText: settings.justifyText,
    scrollMode: settings.scrollMode,
  });

  const [wasReset, setWasReset] = useState(false);

  const patchDraft = (patch: Partial<ThemeTypographyConfig>) => {
    setWasReset(false);
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const handleReset = () => {
    setDraft({ ...themePreset.defaults });
    setWasReset(true);
  };

  const openFontPicker = () => {
    setSubViewDir('forward');
    setSubView('font');
  };

  const openQuoteFontPicker = () => {
    setSubViewDir('forward');
    setSubView('quote-font');
  };

  const closeFontPicker = () => {
    setSubViewDir('back');
    setSubView('main');
  };

  useEffect(() => {
    if (subView === 'main') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.repeat) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      setSubViewDir('back');
      setSubView('main');
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [subView]);

  const previewFont = APPLE_FONT_MAP[draft.fontFamily] ?? APPLE_FONT_MAP.pingfang;
  const previewQuoteFont = APPLE_FONT_MAP[draft.quoteFontFamily] ?? APPLE_FONT_MAP.kaiti;
  const effLineHeight = draft.customLayoutEnabled ? draft.lineHeight : themePreset.defaults.lineHeight;
  const effLetterSpacing = draft.customLayoutEnabled ? draft.letterSpacing : themePreset.defaults.letterSpacing;
  const effWordSpacing = draft.customLayoutEnabled ? draft.wordSpacing : themePreset.defaults.wordSpacing;
  const effMargin = draft.customLayoutEnabled ? draft.marginPercent : themePreset.defaults.marginPercent;

  const previewBodyFont = draft.followBookFont ? BOOK_PREVIEW_SERIF : previewFont.cssFamily;
  const previewSpecialFont = draft.followBookFont
    ? BOOK_PREVIEW_SPECIAL
    : draft.quoteFontEnabled
      ? previewQuoteFont.cssFamily
      : draft.customFontScope === 'all'
        ? previewFont.cssFamily
        : BOOK_PREVIEW_SPECIAL;

  const previewBadgeLabel = draft.followBookFont
    ? '原书字体'
    : draft.quoteFontEnabled
      ? `${previewFont.label} · 对话${previewQuoteFont.label}`
      : `${previewFont.label} · ${draft.customFontScope === 'body' ? '仅正文' : '应用全文'}`;

  const scopeHint = draft.quoteFontEnabled
    ? draft.customFontScope === 'body'
      ? `保留特殊 span，引号对话使用${previewQuoteFont.label}`
      : `统一全书字体，引号对话单独使用${previewQuoteFont.label}`
    : draft.customFontScope === 'body'
      ? '保留对话、引用、span 等特殊字体'
      : '覆盖全书标题、正文与所有特殊字体';

  const previewSegments = useMemo(() => {
    const parts = sampleExcerpt
      .split(/(“[^”]{1,120}”|「[^」]{1,120}」|『[^』]{1,120}』)/g)
      .filter(Boolean);
    return parts.map((text, idx) => ({
      key: idx,
      text,
      isSpecial:
        (text.startsWith('“') && text.endsWith('”')) ||
        (text.startsWith('「') && text.endsWith('」')) ||
        (text.startsWith('『') && text.endsWith('』')),
    }));
  }, [sampleExcerpt]);

  const previewPaddingX = useMemo(() => {
    const base = 24;
    return Math.max(10, Math.min(44, Math.round(base + effMargin * 0.7)));
  }, [effMargin]);

  const isFontSubView = subView === 'font' || subView === 'quote-font';
  const activePickerFontId = subView === 'quote-font' ? draft.quoteFontFamily : draft.fontFamily;

  return (
    <div
      className="ab-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        className={`ab-customize-modal ${palette.isDark ? 'theme-dark' : ''}`}
        style={{
          background: palette.modalBg,
          color: palette.fg,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div className="ab-customize-header">
          {isFontSubView ? (
            <button
              type="button"
              className="ab-circle-action"
              onClick={closeFontPicker}
              title="返回"
            >
              <IconBackChevron size={16} />
            </button>
          ) : (
            <button
              type="button"
              className="ab-circle-action"
              onClick={onCancel}
              title="取消"
              aria-label="取消"
            >
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                <path d="M3.2 3.2L10.8 10.8M10.8 3.2L3.2 10.8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
              </svg>
            </button>
          )}

          <div className="ab-customize-title">
            {subView === 'font' ? '字体' : subView === 'quote-font' ? '对话字体' : '自定义主题'}
          </div>

          <button
            type="button"
            className="ab-circle-confirm"
            onClick={() => onSave(draft, wasReset)}
            title="完成"
            aria-label="完成"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <path d="M3.4 8.3L6.6 11.4L12.8 4.6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>

        {/* Live Preview Stage (exactly like macOS Apple Books) */}
        <div
          className="ab-customize-preview"
          style={{
            background: palette.bg,
            color: palette.fg,
            paddingLeft: previewPaddingX,
            paddingRight: previewPaddingX,
            fontFamily: previewBodyFont,
            fontWeight: draft.boldText ? 600 : 400,
          }}
        >
          <div className="ab-customize-preview-top">
            <div className="ab-customize-preview-glyph">
              <span className="big">大</span>
              <span className="small">小</span>
            </div>
            <span
              key={previewBadgeLabel}
              className={`ab-preview-font-pill ${draft.followBookFont ? 'is-book' : 'is-custom'}`}
              style={{ color: palette.muted }}
            >
              <span className="ab-preview-pill-dot" aria-hidden="true" />
              <span>{previewBadgeLabel}</span>
            </span>
          </div>
          <div
            className="ab-customize-preview-body"
            style={{
              lineHeight: effLineHeight,
              letterSpacing: `${(effLetterSpacing / 100).toFixed(3)}em`,
              wordSpacing: `${(effWordSpacing / 100).toFixed(3)}em`,
              textAlign: draft.justifyText ? 'justify' : 'left',
              columnCount: draft.columns === 2 ? 2 : 1,
              columnGap: draft.columns === 2 ? 22 : 0,
            }}
          >
            <span
              key={`${draft.followBookFont}-${draft.fontFamily}-${draft.customFontScope}-${draft.quoteFontEnabled}-${draft.quoteFontFamily}`}
              className="ab-preview-text-swap"
            >
              {previewSegments.map((seg) =>
                seg.isSpecial ? (
                  <span key={seg.key} style={{ fontFamily: previewSpecialFont }}>
                    {seg.text}
                  </span>
                ) : (
                  <React.Fragment key={seg.key}>{seg.text}</React.Fragment>
                )
              )}
            </span>
          </div>
        </div>

        {/* Scrollable Grouped Settings */}
        <div className="ab-customize-body">
          {isFontSubView ? (
            <div className="ab-subview-pane ab-subview-forward">
              <div className="ab-settings-card" style={{ background: palette.cardBg }}>
                {APPLE_FONTS.map((font, i) => {
                  const selected = activePickerFontId === font.id;
                  return (
                    <React.Fragment key={font.id}>
                      {i > 0 && <div className="ab-row-divider" />}
                      <button
                        type="button"
                        className="ab-settings-row clickable"
                        onClick={() => {
                          if (subView === 'quote-font') {
                            patchDraft({
                              quoteFontFamily: font.id as AppleFontId,
                              quoteFontEnabled: true,
                              followBookFont: false,
                            });
                          } else {
                            patchDraft({ fontFamily: font.id as AppleFontId, followBookFont: false });
                          }
                          closeFontPicker();
                        }}
                      >
                        <span
                          className="ab-row-label"
                          style={{ fontFamily: font.cssFamily, fontSize: 15 }}
                        >
                          {font.label}
                          <span className="ab-font-sub">{font.previewSample.split(' · ')[1] ?? ''}</span>
                        </span>
                        {selected && (
                          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                            <path d="M3.2 8.2L6.5 11.4L12.8 4.6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        )}
                      </button>
                    </React.Fragment>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className={`ab-subview-pane ${subViewDir === 'back' ? 'ab-subview-back' : ''}`}>
              <div className="ab-section-heading" style={{ color: palette.muted }}>
                文本
              </div>
              <div className="ab-settings-card" style={{ background: palette.cardBg }}>
                {/* 跟随原书字体（默认开启） */}
                <div className="ab-settings-row">
                  <span className="ab-row-left">
                    <span className="ab-row-glyph-icon">
                      <IconBookFont size={17} />
                    </span>
                    <span className="ab-row-label">跟随原书字体</span>
                  </span>
                  <AppleSwitch
                    checked={draft.followBookFont}
                    onChange={(v) => patchDraft({ followBookFont: v })}
                    darkAccent
                    isDarkTheme={palette.isDark}
                    ariaLabel="跟随原书字体"
                  />
                </div>

                {/* 关闭「跟随原书字体」后平滑展开：自定义字体 + 应用范围 + 全局引号对话特殊字体 */}
                <div
                  className={`ab-font-custom-drawer ${!draft.followBookFont ? 'open' : ''}`}
                  aria-hidden={draft.followBookFont}
                >
                  <div className="ab-font-custom-drawer-inner">
                    <div className="ab-row-divider" />

                    <button
                      type="button"
                      className="ab-settings-row clickable"
                      disabled={draft.followBookFont}
                      onClick={openFontPicker}
                    >
                      <span className="ab-row-left">
                        <span className="ab-row-glyph-daxiao">
                          <span className="b">大</span>
                          <span className="s">小</span>
                        </span>
                        <span className="ab-row-label">字体</span>
                      </span>
                      <span className="ab-row-value" style={{ color: palette.muted }}>
                        <span style={{ fontFamily: previewFont.cssFamily }}>{previewFont.label}</span>
                        <svg width="13" height="13" viewBox="0 0 14 14" fill="none" style={{ opacity: 0.55 }}>
                          <path d="M5.2 3.2L9 7L5.2 10.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </span>
                    </button>

                    <div className="ab-row-divider" />

                    <div className="ab-settings-row ab-scope-row">
                      <span className="ab-row-left ab-row-left-scope">
                        <span className="ab-row-glyph-icon">
                          <IconFontScope size={17} />
                        </span>
                        <span className="ab-row-stack">
                          <span className="ab-row-label">应用范围</span>
                          <span
                            key={scopeHint}
                            className="ab-row-hint"
                            style={{ color: palette.muted }}
                          >
                            {scopeHint}
                          </span>
                        </span>
                      </span>

                      <div
                        className={`ab-segmented-control ${palette.isDark ? 'theme-dark' : ''}`}
                        role="radiogroup"
                        aria-label="自定义字体应用范围"
                      >
                        <span
                          className={`ab-segmented-thumb ${draft.customFontScope === 'all' ? 'at-right' : ''}`}
                          aria-hidden="true"
                        />
                        {(
                          [
                            { id: 'body', label: '仅正文' },
                            { id: 'all', label: '应用全文' },
                          ] as { id: CustomFontScope; label: string }[]
                        ).map((opt) => {
                          const active = draft.customFontScope === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              disabled={draft.followBookFont}
                              className={`ab-segmented-btn ${active ? 'active' : ''}`}
                              onClick={() => patchDraft({ customFontScope: opt.id })}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="ab-row-divider" />

                    {/* 全局引号对话特殊字体开关 */}
                    <div className="ab-settings-row ab-scope-row">
                      <span className="ab-row-left ab-row-left-scope">
                        <span className="ab-row-glyph-icon">
                          <IconQuoteFont size={17} />
                        </span>
                        <span className="ab-row-stack">
                          <span className="ab-row-label">引号对话特殊字体</span>
                          <span className="ab-row-hint" style={{ color: palette.muted }}>
                            全局识别 “…” 「…」 对话并应用专属字体
                          </span>
                        </span>
                      </span>
                      <AppleSwitch
                        checked={draft.quoteFontEnabled}
                        onChange={(v) => patchDraft({ quoteFontEnabled: v })}
                        darkAccent
                        isDarkTheme={palette.isDark}
                        ariaLabel="引号对话特殊字体"
                      />
                    </div>

                    {/* 开启「引号对话特殊字体」后平滑展开：对话字体选择器 */}
                    <div
                      className={`ab-quote-font-drawer ${!draft.followBookFont && draft.quoteFontEnabled ? 'open' : ''}`}
                      aria-hidden={draft.followBookFont || !draft.quoteFontEnabled}
                    >
                      <div className="ab-quote-font-drawer-inner">
                        <div className="ab-row-divider ab-row-divider-nested" />
                        <button
                          type="button"
                          className="ab-settings-row clickable ab-nested-row"
                          disabled={draft.followBookFont || !draft.quoteFontEnabled}
                          onClick={openQuoteFontPicker}
                        >
                          <span className="ab-row-left">
                            <span className="ab-nested-accent-bar" aria-hidden="true" />
                            <span className="ab-row-label">对话字体</span>
                          </span>
                          <span className="ab-row-value" style={{ color: palette.muted }}>
                            <span style={{ fontFamily: previewQuoteFont.cssFamily }}>
                              {previewQuoteFont.label}
                            </span>
                            <svg width="13" height="13" viewBox="0 0 14 14" fill="none" style={{ opacity: 0.55 }}>
                              <path d="M5.2 3.2L9 7L5.2 10.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="ab-row-divider" />

                <div className="ab-settings-row">
                  <span className="ab-row-left">
                    <span className="ab-row-glyph-bold">B</span>
                    <span className="ab-row-label">粗体文本</span>
                  </span>
                  <AppleSwitch
                    checked={draft.boldText}
                    onChange={(v) => patchDraft({ boldText: v })}
                    isDarkTheme={palette.isDark}
                    ariaLabel="粗体文本"
                  />
                </div>
              </div>

              <div className="ab-section-heading" style={{ color: palette.muted }}>
                无障碍与布局选项
              </div>
              <div className="ab-settings-card" style={{ background: palette.cardBg }}>
                <div className="ab-settings-row">
                  <span className="ab-row-label">自定义</span>
                  <AppleSwitch
                    checked={draft.customLayoutEnabled}
                    onChange={(v) => patchDraft({ customLayoutEnabled: v })}
                    darkAccent
                    isDarkTheme={palette.isDark}
                    ariaLabel="自定义排版"
                  />
                </div>

                <div className="ab-row-divider" />

                {/* 行间距 */}
                <div className="ab-slider-row">
                  <div className="ab-slider-label" style={{ color: palette.muted }}>行间距</div>
                  <div className="ab-slider-control">
                    <span className="ab-slider-icon"><IconLineHeight size={18} /></span>
                    <AppleRangeSlider
                      min={1.0}
                      max={2.2}
                      step={0.05}
                      value={draft.lineHeight}
                      disabled={!draft.customLayoutEnabled}
                      isDarkTheme={palette.isDark}
                      onChange={(v) => patchDraft({ lineHeight: Number(v.toFixed(2)) })}
                    />
                    <span className="ab-slider-val" style={{ color: palette.muted }}>
                      {draft.lineHeight.toFixed(2)}
                    </span>
                  </div>
                </div>

                <div className="ab-row-divider" />

                {/* 字符间距 */}
                <div className="ab-slider-row">
                  <div className="ab-slider-label" style={{ color: palette.muted }}>字符间距</div>
                  <div className="ab-slider-control">
                    <span className="ab-slider-icon"><IconLetterSpacing size={20} /></span>
                    <AppleRangeSlider
                      min={-6}
                      max={20}
                      step={1}
                      value={draft.letterSpacing}
                      disabled={!draft.customLayoutEnabled}
                      isDarkTheme={palette.isDark}
                      onChange={(v) => patchDraft({ letterSpacing: v })}
                    />
                    <span className="ab-slider-val" style={{ color: palette.muted }}>
                      {draft.letterSpacing}%
                    </span>
                  </div>
                </div>

                <div className="ab-row-divider" />

                {/* 词间距 */}
                <div className="ab-slider-row">
                  <div className="ab-slider-label" style={{ color: palette.muted }}>词间距</div>
                  <div className="ab-slider-control">
                    <span className="ab-slider-icon"><IconWordSpacing size={18} /></span>
                    <AppleRangeSlider
                      min={-10}
                      max={30}
                      step={1}
                      value={draft.wordSpacing}
                      disabled={!draft.customLayoutEnabled}
                      isDarkTheme={palette.isDark}
                      onChange={(v) => patchDraft({ wordSpacing: v })}
                    />
                    <span className="ab-slider-val" style={{ color: palette.muted }}>
                      {draft.wordSpacing}%
                    </span>
                  </div>
                </div>

                <div className="ab-row-divider" />

                {/* 页边空白 */}
                <div className="ab-slider-row">
                  <div className="ab-slider-label" style={{ color: palette.muted }}>页边空白</div>
                  <div className="ab-slider-control">
                    <span className="ab-slider-icon"><IconPageMargin size={18} /></span>
                    <AppleRangeSlider
                      min={-15}
                      max={25}
                      step={1}
                      value={draft.marginPercent}
                      disabled={!draft.customLayoutEnabled}
                      isDarkTheme={palette.isDark}
                      onChange={(v) => patchDraft({ marginPercent: v })}
                    />
                    <span className="ab-slider-val" style={{ color: palette.muted }}>
                      {draft.marginPercent}%
                    </span>
                  </div>
                </div>
              </div>

              <div className="ab-settings-card" style={{ background: palette.cardBg, marginTop: 12 }}>
                <div className="ab-settings-row">
                  <span className="ab-row-label">列</span>
                  <div className={`ab-select-wrap ${palette.isDark ? 'theme-dark' : ''}`}>
                    <select
                      className="ab-select"
                      aria-label="列"
                      value={String(draft.columns)}
                      onChange={(e) => {
                        const raw = e.target.value;
                        const next: ColumnSetting = raw === 'auto' ? 'auto' : raw === '2' ? 2 : 1;
                        patchDraft({ columns: next, scrollMode: false });
                      }}
                    >
                      <option value="auto">自动</option>
                      <option value="1">1</option>
                      <option value="2">2</option>
                    </select>
                    <IconUpDownChevrons size={12} className="ab-select-caret" />
                  </div>
                </div>

                <div className="ab-row-divider" />

                <div className="ab-settings-row">
                  <span className="ab-row-label">使文本两端对齐</span>
                  <AppleSwitch
                    checked={draft.justifyText}
                    onChange={(v) => patchDraft({ justifyText: v })}
                    isDarkTheme={palette.isDark}
                    ariaLabel="使文本两端对齐"
                  />
                </div>

                <div className="ab-row-divider" />

                <div className="ab-settings-row">
                  <span className="ab-row-label">滚动视图</span>
                  <AppleSwitch
                    checked={draft.scrollMode}
                    onChange={(v) => patchDraft({ scrollMode: v })}
                    isDarkTheme={palette.isDark}
                    ariaLabel="滚动视图"
                  />
                </div>
              </div>

              {/* Bottom Red Reset Theme Card */}
              <div className="ab-settings-card" style={{ background: palette.cardBg, marginTop: 12 }}>
                <button
                  type="button"
                  className="ab-reset-theme-btn"
                  onClick={handleReset}
                >
                  还原主题
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
