import React, { useMemo, useState } from 'react';
import { Check, Copy, Download, Share2, X } from 'lucide-react';
import type { HighlightColor } from '../types';
import {
  buildNotesExport,
  copyTextToClipboard,
  DEFAULT_EXPORT_OPTIONS,
  downloadExportFile,
  type BookExportBundle,
  type NotesExportFormat,
  type NotesExportOptions,
} from '../utils/noteExport';
import { HIGHLIGHT_COLORS } from '../utils/noteHelpers';
import { useEscapeHandler } from '../utils/useEscapeHandler';

interface NotesExportModalProps {
  title: string;
  bundles: BookExportBundle[];
  onClose: () => void;
  onNotify?: (msg: string) => void;
}

export const NotesExportModal: React.FC<NotesExportModalProps> = ({
  title,
  bundles,
  onClose,
  onNotify,
}) => {
  const [options, setOptions] = useState<NotesExportOptions>(DEFAULT_EXPORT_OPTIONS);
  const [copied, setCopied] = useState(false);

  useEscapeHandler(onClose, true, 75);

  const result = useMemo(() => buildNotesExport(bundles, options), [bundles, options]);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const toggleColor = (color: HighlightColor) => {
    setOptions((prev) => {
      const exists = prev.colors.includes(color);
      return {
        ...prev,
        colors: exists ? prev.colors.filter((c) => c !== color) : [...prev.colors, color],
      };
    });
  };

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(result.content);
    if (ok) {
      setCopied(true);
      onNotify?.('已复制笔记到剪贴板');
      window.setTimeout(() => setCopied(false), 1800);
    } else {
      onNotify?.('复制失败，请手动选中预览内容复制');
    }
  };

  const handleDownload = () => {
    downloadExportFile(result);
    onNotify?.(`已导出 ${result.filename}`);
  };

  const handleShare = async () => {
    if (!canShare) return;
    try {
      const file = new File([result.content], result.filename, { type: result.mimeType });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ title, files: [file] });
      } else {
        await navigator.share({ title, text: result.content });
      }
    } catch {
      // User cancelled system share sheet
    }
  };

  return (
    <div
      className="notes-export-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div className="notes-export-modal" onClick={(e) => e.stopPropagation()}>
        <div className="notes-export-head">
          <div>
            <h3 className="notes-export-title">{title}</h3>
            <div className="notes-export-sub">
              匹配 {result.bookCount} 本书 · {result.totalHighlights} 条划线 · {result.totalBookNotes} 条自由笔记
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="关闭导出窗口"
          >
            <X size={17} />
          </button>
        </div>

        <div className="notes-export-body">
          <div className="notes-export-controls">
            <div className="notes-export-section">
              <div className="notes-export-label">导出格式</div>
              <div className="segmented notes-export-format-seg">
                {(
                  [
                    ['markdown', 'Markdown'],
                    ['txt', '纯文本'],
                    ['json', 'JSON'],
                  ] as [NotesExportFormat, string][]
                ).map(([fmt, label]) => (
                  <button
                    key={fmt}
                    type="button"
                    className={options.format === fmt ? 'active' : ''}
                    onClick={() => setOptions((prev) => ({ ...prev, format: fmt }))}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="notes-export-section">
              <div className="notes-export-label">筛选条件</div>
              <label className="notes-export-check">
                <input
                  type="checkbox"
                  checked={options.onlyWithNote}
                  onChange={(e) => setOptions((p) => ({ ...p, onlyWithNote: e.target.checked }))}
                />
                <span>仅导出带批注的划线</span>
              </label>
              <label className="notes-export-check">
                <input
                  type="checkbox"
                  checked={options.onlyPinned}
                  onChange={(e) => setOptions((p) => ({ ...p, onlyPinned: e.target.checked }))}
                />
                <span>仅导出星标精选</span>
              </label>

              <div className="notes-export-colors">
                <button
                  type="button"
                  className={`notes-export-color-all ${options.colors.length === 0 ? 'active' : ''}`}
                  onClick={() => setOptions((p) => ({ ...p, colors: [] }))}
                >
                  全色
                </button>
                {HIGHLIGHT_COLORS.map((c) => {
                  const active = options.colors.includes(c.id);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      className={`note-color-dot ${active ? 'active' : ''}`}
                      style={{ background: c.swatch }}
                      title={c.label}
                      aria-label={`按${c.label}筛选`}
                      onClick={() => toggleColor(c.id)}
                    >
                      {active && <Check size={11} strokeWidth={3} color="#1D1D1F" />}
                    </button>
                  );
                })}
              </div>
            </div>

            {options.format !== 'json' && (
              <div className="notes-export-section">
                <div className="notes-export-label">排版内容</div>
                <label className="notes-export-check">
                  <input
                    type="checkbox"
                    checked={options.includeBookSummary}
                    onChange={(e) => setOptions((p) => ({ ...p, includeBookSummary: e.target.checked }))}
                  />
                  <span>包含整书总结 / 读后感</span>
                </label>
                <label className="notes-export-check">
                  <input
                    type="checkbox"
                    checked={options.groupByChapter}
                    onChange={(e) => setOptions((p) => ({ ...p, groupByChapter: e.target.checked }))}
                  />
                  <span>按分卷与章节分组</span>
                </label>
                <label className="notes-export-check">
                  <input
                    type="checkbox"
                    checked={options.includeMeta}
                    onChange={(e) => setOptions((p) => ({ ...p, includeMeta: e.target.checked }))}
                  />
                  <span>包含书目信息头</span>
                </label>
                {options.format === 'markdown' && bundles.length === 1 && (
                  <label className="notes-export-check">
                    <input
                      type="checkbox"
                      checked={options.includeFrontmatter}
                      onChange={(e) => setOptions((p) => ({ ...p, includeFrontmatter: e.target.checked }))}
                    />
                    <span>附加 YAML Frontmatter</span>
                  </label>
                )}
                <label className="notes-export-check">
                  <input
                    type="checkbox"
                    checked={options.includeTags}
                    onChange={(e) => setOptions((p) => ({ ...p, includeTags: e.target.checked }))}
                  />
                  <span>包含笔记标签</span>
                </label>
                <label className="notes-export-check">
                  <input
                    type="checkbox"
                    checked={options.includeTimestamps}
                    onChange={(e) => setOptions((p) => ({ ...p, includeTimestamps: e.target.checked }))}
                  />
                  <span>包含日期与位置信息</span>
                </label>
                {options.format === 'markdown' && (
                  <label className="notes-export-check">
                    <input
                      type="checkbox"
                      checked={options.includeLinks}
                      onChange={(e) => setOptions((p) => ({ ...p, includeLinks: e.target.checked }))}
                    />
                    <span>附带 Folio 回跳链接</span>
                  </label>
                )}
              </div>
            )}
          </div>

          <div className="notes-export-preview-wrap">
            <div className="notes-export-preview-head">
              <span>实时预览</span>
              <span>{result.filename} · {result.content.length.toLocaleString()} 字</span>
            </div>
            <pre className="notes-export-preview">{result.content}</pre>
          </div>
        </div>

        <div className="notes-export-foot">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            关闭
          </button>
          <div className="notes-export-foot-actions">
            {canShare && (
              <button type="button" className="btn btn-secondary" onClick={() => void handleShare()}>
                <Share2 size={14} /> 分享
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={() => void handleCopy()}>
              {copied ? <Check size={14} /> : <Copy size={14} />}
              {copied ? '已复制' : '一键复制'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={result.totalHighlights === 0 && result.totalBookNotes === 0}
              onClick={handleDownload}
            >
              <Download size={14} /> 下载文件
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
