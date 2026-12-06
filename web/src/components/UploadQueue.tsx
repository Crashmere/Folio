import React from 'react';
import { CheckCircle2, CopyCheck, FileUp, Loader2, X } from 'lucide-react';
import { UploadTask } from '../types';
import { formatBytes } from '../utils/format';

interface UploadQueueProps {
  tasks: UploadTask[];
  onDismiss: (id: string) => void;
  onOpenBook: (bookId: string) => void;
}

export const UploadQueue: React.FC<UploadQueueProps> = ({ tasks, onDismiss, onOpenBook }) => {
  if (tasks.length === 0) return null;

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
          <FileUp size={15} /> 导入队列 ({tasks.length})
        </span>
      </div>
      <div style={{ maxHeight: 240, overflowY: 'auto' }}>
        {tasks.map((t) => (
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
                    <CopyCheck size={12} /> 已存在相同文件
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
            {(t.stage === 'done' || t.stage === 'duplicate') && t.bookId && (
              <button
                style={{ marginTop: 4, color: 'var(--ui-accent)', fontWeight: 500, fontSize: 12 }}
                onClick={() => onOpenBook(t.bookId!)}
              >
                立即查看详情 →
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
