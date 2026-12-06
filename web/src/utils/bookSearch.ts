import type { Book } from '../types';

// Match the server's titlePinyin units using Yuyan's per-unit prefixes.
function matchesTitlePinyin(spelling: string, query: string): boolean {
  if (query.length > spelling.length) return false;

  const units = spelling.split(' ').map((unit) => unit.split('/'));
  const failed = new Set<number>();
  const from = (unit: number, pos: number): boolean => {
    if (pos === query.length) return true;
    const key = unit * (query.length + 1) + pos;
    if (unit === units.length || failed.has(key)) return false;

    for (const reading of units[unit]) {
      let n = 0;
      while (n < reading.length && reading[n] === query[pos + n]) n++;
      for (; n > 0; n--) if (from(unit + 1, pos + n)) return true;
    }
    failed.add(key);
    return false;
  };
  return units.some((_, start) => from(start, 0));
}

export function bookMatchesQuery(query: string): (book: Book) => boolean {
  const q = query.trim().toLowerCase();
  if (!q) return () => true;

  const compact = q.replace(/[\s']+/g, '');
  const pinyin = /^[a-z0-9]+$/.test(compact) ? compact : '';
  return (book) =>
    book.title.toLowerCase().includes(q) ||
    book.author.toLowerCase().includes(q) ||
    (book.series ?? '').toLowerCase().includes(q) ||
    Boolean(pinyin && book.titlePinyin && matchesTitlePinyin(book.titlePinyin, pinyin));
}
