import React, { useState } from 'react';
import { Book, DailyStat } from '../types';
import { BookCover } from '../components/BookCover';
import { formatDuration, shelfStatusLabel } from '../utils/format';
import { useEscapeHandler } from '../utils/useEscapeHandler';

interface StatsViewProps {
  books: Book[];
  stats: DailyStat[];
  annualGoal: number;
  onChangeAnnualGoal: (goal: number) => void;
  selectedDate?: string;
  onSelectDate: (date?: string) => void;
  onOpenDetail: (bookId: string) => void;
  onFilterByStatus: (status: Book['shelfStatus']) => void;
}

export const StatsView: React.FC<StatsViewProps> = ({
  books,
  stats,
  annualGoal,
  onChangeAnnualGoal,
  selectedDate,
  onSelectDate,
  onOpenDetail,
  onFilterByStatus,
}) => {
  const [goalDraft, setGoalDraft] = useState<string | null>(null);
  const selectedDay = stats.find((day) => day.date === selectedDate);

  useEscapeHandler(() => {
    setGoalDraft(null);
  }, goalDraft !== null, 40);

  useEscapeHandler(() => {
    onSelectDate();
  }, Boolean(selectedDay), 30);

  const activeBooks = books.filter((b) => !b.trashedAt);
  const finishedBooks = activeBooks.filter((b) => b.shelfStatus === 'finished');
  const totalSeconds = activeBooks.reduce((s, b) => s + b.readingSeconds, 0);
  const weekMinutes = stats.reduce((s, d) => s + d.minutes, 0);
  const maxMins = Math.max(...stats.map((d) => d.minutes), 30);

  const topReadBooks = [...activeBooks]
    .filter((b) => b.readingSeconds > 0)
    .sort((a, b) => b.readingSeconds - a.readingSeconds);

  return (
    <div className="page-container">
      <div className="section-header">
        <h2 className="section-title">阅读统计</h2>
      </div>

      <div className="stats-grid">
        <div className="stat-card">
          <div className="stat-label">今日阅读</div>
          <div className="stat-value">{stats[stats.length - 1]?.minutes ?? 0} 分钟</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">近 7 天累计</div>
          <div className="stat-value">{formatDuration(weekMinutes * 60)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">书库累计阅读</div>
          <div className="stat-value">{formatDuration(totalSeconds)}</div>
        </div>
        <form
          className="stat-card"
          onSubmit={(e) => {
            e.preventDefault();
            if (goalDraft === null) return;
            const goal = Number(goalDraft);
            if (!Number.isInteger(goal) || goal < 1 || goal > 365) return;
            onChangeAnnualGoal(goal);
            setGoalDraft(null);
          }}
        >
          <div className="stat-label" style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span>年度阅读目标</span>
            {goalDraft === null ? (
              <button
                type="button"
                style={{ color: 'var(--ui-accent)', fontSize: 12 }}
                onClick={(e) => {
                  e.preventDefault();
                  setGoalDraft(String(annualGoal));
                }}
              >
                调整
              </button>
            ) : (
              <button type="submit" style={{ color: 'var(--ui-accent)', fontSize: 12 }}>完成</button>
            )}
          </div>
          {goalDraft !== null ? (
            <input
              type="number"
              min={1}
              max={365}
              required
              aria-label="年度阅读目标"
              value={goalDraft}
              onChange={(e) => setGoalDraft(e.target.value)}
              autoFocus
              className="edit-field"
              style={{ marginTop: 4, width: 100 }}
            />
          ) : (
            <>
              <div className="stat-value">
                {finishedBooks.length} <span style={{ fontSize: 15, fontWeight: 400, color: 'var(--ui-text-secondary)' }}>/ {annualGoal} 本</span>
              </div>
              <div className="progress-track" style={{ marginTop: 8 }}>
                <div className="progress-fill" style={{ width: `${Math.min(100, (finishedBooks.length / annualGoal) * 100)}%` }} />
              </div>
            </>
          )}
        </form>
      </div>

      {/* Bar chart with click drill-down */}
      <div className="chart-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontWeight: 600, fontSize: 15 }}>近 7 天阅读时长（点击柱条查看当日阅读书目）</span>
          {selectedDay && (
            <button style={{ fontSize: 12, color: 'var(--ui-accent)' }} onClick={() => onSelectDate()}>
              清除选中
            </button>
          )}
        </div>
        <div className="bar-chart">
          {stats.map((d) => {
            const pct = Math.max(8, Math.round((d.minutes / maxMins) * 100));
            const isSel = selectedDay?.date === d.date;
            return (
              <button
                key={d.date}
                className={`bar-col ${isSel ? 'active' : ''}`}
                onClick={() => onSelectDate(isSel ? undefined : d.date)}
              >
                <span style={{ fontSize: 11, color: 'var(--ui-text-secondary)' }}>{d.minutes}m</span>
                <div className="bar-stick" style={{ height: `${pct}%` }} />
                <span style={{ fontSize: 12, color: 'var(--ui-text-secondary)' }}>{d.label}</span>
              </button>
            );
          })}
        </div>

        {selectedDay && (
          <div
            key={selectedDay.date}
            className="view-stage"
            style={{
              marginTop: 16,
              paddingTop: 14,
              borderTop: '1px solid var(--ui-border)',
              display: 'flex',
              flexWrap: 'wrap',
              gap: 10,
              alignItems: 'center',
              fontSize: 13,
            }}
          >
            <span style={{ color: 'var(--ui-text-secondary)' }}>
              {selectedDay.date} 共阅读 {selectedDay.minutes} 分钟：
            </span>
            {selectedDay.bookIds.map((bid) => {
              const bk = books.find((x) => x.id === bid);
              if (!bk) return null;
              return (
                <button
                  key={bid}
                  className="tag-pill active"
                  onClick={() => onOpenDetail(bid)}
                >
                  {bk.title}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Status distribution & Book ranking */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 20 }}>
        <div className="chart-card" style={{ marginBottom: 0 }}>
          <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 14 }}>藏书状态分布（点击筛选书库）</div>
          {(['reading', 'finished', 'unread', 'archived'] as const).map((status) => {
            const count = activeBooks.filter((b) => b.shelfStatus === status).length;
            const pct = activeBooks.length ? Math.round((count / activeBooks.length) * 100) : 0;
            return (
              <button
                key={status}
                style={{ width: '100%', textAlign: 'left', marginBottom: 12 }}
                onClick={() => onFilterByStatus(status)}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 4 }}>
                  <span>{shelfStatusLabel(status)}</span>
                  <span style={{ color: 'var(--ui-text-secondary)' }}>{count} 本 ({pct}%)</span>
                </div>
                <div className="progress-track" style={{ height: 6 }}>
                  <div className="progress-fill" style={{ width: `${pct}%` }} />
                </div>
              </button>
            );
          })}
        </div>

        <div className="chart-card" style={{ marginBottom: 0 }}>
          <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 14 }}>单书阅读时长排行</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {topReadBooks.map((b) => (
              <button
                key={b.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  textAlign: 'left',
                  padding: '6px 8px',
                  borderRadius: 8,
                }}
                onClick={() => onOpenDetail(b.id)}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <div style={{ width: 26, height: 38, borderRadius: 4, overflow: 'hidden', flexShrink: 0 }}>
                    <BookCover book={b} compact />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {b.title}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--ui-text-secondary)' }}>
                      {b.shelfStatus === 'finished' ? '100%' : `${b.progressPercent}%`}
                    </div>
                  </div>
                </div>
                <span style={{ fontSize: 12, color: 'var(--ui-text-secondary)', flexShrink: 0 }}>
                  {formatDuration(b.readingSeconds)}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
