import React from 'react';
import { CheckCircle2, CopyCheck, FileUp, Loader2, X } from 'lucide-react';
import { UploadTask, VisibilityScope } from '../types';
import { formatBytes } from '../utils/format';

interface UploadQueueProps {
  tasks: UploadTask[];
  scope: VisibilityScope;
  onDismiss: (id: string) => void;
  onOpenBook: (bookId: string, existingHidden?: boolean, trashed?: boolean) => void;
}

export const UploadQueue: React.FC<UploadQueueProps> = ({ tasks, scope, onDismiss, onOpenBook }) => {
  const scopedTasks = tasks.filter((t) => t.scope === scope);
  if (scopedTasks.length === 0) return null;

  return (
    <div className="upload-queue">
      <div
        style={{
          padding: '10px 14px',
          borderBottom: '1px solid var(--ui-border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: 13,
          fontWeight: 600,
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span className={`mode-dot ${scope === 'hidden' ? 'hidden' : ''}`} />
          <FileUp size={15} /> {scope === 'hidden' ? '导入到隐藏模式' : '导入队列'} ({scopedTasks.length})
        </span>
      </div>
      <div style={{ maxHeight: 240, overflowY: 'auto' }}>
        {scopedTasks.map((t) => (
          <div
            key={t.id}
            style={{
              padding: '10px 14px',
              borderBottom: '1px solid var(--ui-border)',
              fontSize: 12,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span
                style={{
                  fontWeight: 500,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {t.filename}
              </span>
              {(t.stage === 'done' || t.stage === 'duplicate' || t.stage === 'error') && (
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 22, height: 22, flexShrink: 0 }}
                  aria-label={`关闭 ${t.filename} 的导入记录`}
                  onClick={() => onDismiss(t.id)}
                >
                  <X size={13} />
                </button>
              )}
            </div>
            <div style={{ color: 'var(--ui-text-secondary)', margin: '4px 0 6px', display: 'flex', justifyContent: 'space-between' }}>
              <span>{formatBytes(t.sizeBytes)}</span>
              <span>
                {t.stage === 'queued' && <span>排队等待</span>}
                {(t.stage === 'hashing' || t.stage === 'uploading' || t.stage === 'indexing') && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Loader2 size={11} className="spin-icon" />
                    {t.stage === 'hashing' ? '校验文件内容' : t.stage === 'uploading' ? '分片上传中' : '解析与入库'}
                  </span>
                )}
                {t.stage === 'done' && (
                  <span style={{ color: 'var(--ui-accent)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <CheckCircle2 size={12} /> 已入库
                  </span>
                )}
                {t.stage === 'duplicate' && (
                  <span style={{ color: 'var(--ui-accent)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <CopyCheck size={12} /> 相同原件已存在
                  </span>
                )}
                {t.stage === 'error' && <span style={{ color: 'var(--ui-danger)' }}>导入失败</span>}
              </span>
            </div>
            {(t.stage === 'hashing' || t.stage === 'uploading' || t.stage === 'indexing') && (
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${t.progress}%` }} />
              </div>
            )}
            {t.stage === 'duplicate' && (
              <div style={{ color: 'var(--ui-text-secondary)', marginTop: 2, fontSize: 11.5 }}>
                保留已有书籍信息
                {t.existingHidden !== undefined ? ` · ${t.existingHidden ? '位于隐藏模式' : '位于普通模式'}` : ''}
                {t.trashed ? ' · 已在回收站，不会自动恢复' : ''}
              </div>
            )}
            {(t.stage === 'done' || t.stage === 'duplicate') && t.bookId && (
              <button
                style={{ marginTop: 4, color: 'var(--ui-accent)', fontWeight: 500, fontSize: 12 }}
                onClick={() => onOpenBook(t.bookId!, t.existingHidden ?? t.scope === 'hidden', t.trashed)}
              >
                {t.trashed ? '查看回收站书籍 →' : t.stage === 'duplicate' ? '查看已有书籍 →' : '立即查看详情 →'}
              </button>
            )}
            {t.stage === 'error' && t.error && (
              <div role="alert" style={{ marginTop: 4, color: 'var(--ui-danger)', overflowWrap: 'anywhere' }}>
                {t.error}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
