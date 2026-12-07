import React, { useMemo, useState } from 'react';
import { Check, Star, Tag, X } from 'lucide-react';
import type { HighlightColor, HighlightStyle } from '../types';
import { HIGHLIGHT_COLORS, HIGHLIGHT_STYLES, parseTagsInput } from '../utils/noteHelpers';

export interface NoteEditorValues {
  title?: string;
  content: string;
  color?: HighlightColor;
  style?: HighlightStyle;
  tags: string[];
  pinned: boolean;
}

interface NoteEditorFormProps {
  mode: 'highlight' | 'book-note';
  initialTitle?: string;
  initialContent?: string;
  initialColor?: HighlightColor;
  initialStyle?: HighlightStyle;
  initialTags?: string[];
  initialPinned?: boolean;
  quotePreview?: string;
  placeholder?: string;
  titlePlaceholder?: string;
  suggestedTags?: string[];
  allowEmptyContent?: boolean;
  compact?: boolean;
  rows?: number;
  submitLabel?: string;
  onSubmit: (values: NoteEditorValues) => void;
  onCancel: () => void;
}

export const NoteEditorForm: React.FC<NoteEditorFormProps> = ({
  mode,
  initialTitle = '',
  initialContent = '',
  initialColor = 'yellow',
  initialStyle = 'highlight',
  initialTags = [],
  initialPinned = false,
  quotePreview,
  placeholder = '写下你的想法（支持 Markdown：列表、**加粗**、> 引用）…',
  titlePlaceholder = '笔记标题（可选）',
  suggestedTags = [],
  allowEmptyContent = false,
  compact = false,
  rows,
  submitLabel = '保存',
  onSubmit,
  onCancel,
}) => {
  const [title, setTitle] = useState(initialTitle);
  const [content, setContent] = useState(initialContent);
  const [color, setColor] = useState<HighlightColor>(initialColor);
  const [style, setStyle] = useState<HighlightStyle>(initialStyle);
  const [tags, setTags] = useState<string[]>(initialTags);
  const [tagInput, setTagInput] = useState('');
  const [pinned, setPinned] = useState(initialPinned);

  const unusedSuggestions = useMemo(() => {
    const existing = new Set(tags.map((t) => t.toLowerCase()));
    const q = tagInput.trim().replace(/^#+/, '').toLowerCase();
    return suggestedTags
      .filter((t) => !existing.has(t.toLowerCase()) && (!q || t.toLowerCase().includes(q)))
      .slice(0, 6);
  }, [suggestedTags, tags, tagInput]);

  const commitTagInput = (raw: string) => {
    const added = parseTagsInput(raw);
    if (added.length === 0) return;
    setTags((prev) => {
      const seen = new Set(prev.map((t) => t.toLowerCase()));
      const next = [...prev];
      for (const t of added) {
        if (!seen.has(t.toLowerCase()) && next.length < 20) {
          seen.add(t.toLowerCase());
          next.push(t);
        }
      }
      return next;
    });
    setTagInput('');
  };

  const handleSave = () => {
    const finalTags = tagInput.trim()
      ? Array.from(new Set([...tags, ...parseTagsInput(tagInput)]))
      : tags;
    const trimmedContent = content.trim();
    if (!allowEmptyContent && !trimmedContent) return;
    onSubmit({
      title: mode === 'book-note' ? title.trim() : undefined,
      content: trimmedContent,
      color: mode === 'highlight' ? color : undefined,
      style: mode === 'highlight' ? style : undefined,
      tags: finalTags,
      pinned,
    });
  };

  const canSave = allowEmptyContent || content.trim().length > 0;

  return (
    <div
      className={`note-editor-form ${compact ? 'is-compact' : ''}`}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      {quotePreview && (
        <div
          className="note-editor-quote"
          style={{
            borderLeftColor: HIGHLIGHT_COLORS.find((c) => c.id === color)?.stripe ?? '#EAB308',
          }}
        >
          {quotePreview}
        </div>
      )}

      {mode === 'highlight' && (
        <div className="note-editor-appearance">
          <div className="note-color-row" role="group" aria-label="选择高亮颜色">
            {HIGHLIGHT_COLORS.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`note-color-dot ${color === c.id ? 'active' : ''}`}
                style={{ background: c.swatch }}
                title={c.label}
                aria-label={c.label}
                onClick={() => setColor(c.id)}
              >
                {color === c.id && <Check size={11} strokeWidth={3} color="#1D1D1F" />}
              </button>
            ))}
          </div>
          <div className="note-style-seg" role="group" aria-label="选择标注样式">
            {HIGHLIGHT_STYLES.map((st) => (
              <button
                key={st.id}
                type="button"
                className={style === st.id ? 'active' : ''}
                title={st.label}
                onClick={() => setStyle(st.id)}
              >
                {st.shortLabel}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`note-pin-btn ${pinned ? 'active' : ''}`}
            title={pinned ? '取消精选' : '标记精选'}
            aria-label={pinned ? '取消精选' : '标记精选'}
            onClick={() => setPinned((p) => !p)}
          >
            <Star size={13} fill={pinned ? 'currentColor' : 'none'} />
          </button>
        </div>
      )}

      {mode === 'book-note' && (
        <div className="note-editor-title-row">
          <input
            type="text"
            className="note-editor-title-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={titlePlaceholder}
          />
          <button
            type="button"
            className={`note-pin-btn ${pinned ? 'active' : ''}`}
            title={pinned ? '取消精选' : '标记精选'}
            aria-label={pinned ? '取消精选' : '标记精选'}
            onClick={() => setPinned((p) => !p)}
          >
            <Star size={13} fill={pinned ? 'currentColor' : 'none'} />
          </button>
        </div>
      )}

      <textarea
        className="note-editor-textarea"
        rows={rows ?? (compact ? 3 : 4)}
        value={content}
        autoFocus
        onChange={(e) => setContent(e.target.value)}
        placeholder={placeholder}
        onKeyDown={(e) => {
          if (
            (e.metaKey || e.ctrlKey) &&
            e.key === 'Enter' &&
            !e.nativeEvent.isComposing &&
            e.keyCode !== 229
          ) {
            e.preventDefault();
            handleSave();
          }
        }}
      />

      <div className="note-editor-tags-wrap">
        <div className="note-editor-tags-row">
          <Tag size={12} className="note-editor-tag-ico" />
          {tags.map((t) => (
            <span key={t} className="note-tag-chip is-editable">
              #{t}
              <button
                type="button"
                aria-label={`移除标签 ${t}`}
                onClick={() => setTags((prev) => prev.filter((x) => x !== t))}
              >
                <X size={10} />
              </button>
            </span>
          ))}
          <input
            type="text"
            className="note-tag-input"
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            placeholder={tags.length === 0 ? '添加标签，回车确认…' : '添加标签…'}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
                e.preventDefault();
                commitTagInput(tagInput);
              } else if (e.key === 'Backspace' && !tagInput && tags.length > 0) {
                setTags((prev) => prev.slice(0, -1));
              }
            }}
            onBlur={() => {
              if (tagInput.trim()) commitTagInput(tagInput);
            }}
          />
        </div>
        {unusedSuggestions.length > 0 && (
          <div className="note-tag-suggestions">
            {unusedSuggestions.map((sg) => (
              <button
                key={sg}
                type="button"
                className="note-tag-suggest-btn"
                onClick={() => commitTagInput(sg)}
              >
                +{sg}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="note-editor-footer">
        <span className="note-editor-hint">支持 Markdown · ⌘Enter 保存</span>
        <div className="note-editor-btns">
          <button type="button" className="note-btn-ghost" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="note-btn-primary"
            disabled={!canSave}
            onClick={handleSave}
          >
            {submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
