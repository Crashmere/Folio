export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatWordCount(words: number): string {
  if (words < 10_000) return `${words} 字`;
  return `${(words / 10_000).toFixed(words >= 100_000 ? 0 : 1)} 万字`;
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return '不足 1 分钟';
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `${mins} 分钟`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs} 小时 ${rem} 分` : `${hrs} 小时`;
}

export function shelfStatusLabel(status: string): string {
  switch (status) {
    case 'reading':
      return '在读';
    case 'unread':
      return '想读';
    case 'finished':
      return '已读';
    case 'archived':
      return '搁置';
    default:
      return status;
  }
}
