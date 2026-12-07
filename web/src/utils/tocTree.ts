import type { TocItem, TocItemKind } from '../types';

export interface TocNode {
  pos: number;
  item: TocItem;
  depth: number;
  kind: TocItemKind;
  parentPos: number;
  volumePos: number; // enclosing primary VolumeInfo.pos, or -1 if standalone front/back
  children: TocNode[];
  isParent: boolean;
  leafCount: number;
  wordCount: number;
  startSpine: number;
  endSpine: number;
  hasOwnOpener: boolean;
}

export interface VolumeInfo {
  pos: number;
  ordinal: number; // 1-based
  title: string;
  shortLabel: string;
  subtitle: string;
  depth: number;
  startPos: number;
  endPos: number; // inclusive
  startSpine: number;
  endSpine: number;
  openerSpine: number;
  openerHref?: string;
  hasOwnOpener: boolean;
  chapterCount: number;
  wordCount: number;
  coverEntry?: string;
  leafPositions: number[];
}

export interface TocTreeModel {
  items: TocItem[];
  nodes: TocNode[];
  roots: TocNode[];
  volumes: VolumeInfo[];
  volumeByPos: Map<number, VolumeInfo>;
  hasVolumes: boolean;
  hasNested: boolean;
  totalChapters: number;
  unwrappedRootPos: number;
}

export interface VolumeProgress {
  status: 'unread' | 'reading' | 'finished';
  percent: number;
  readChapters: number;
  totalChapters: number;
  remainingChapters: number;
}

export interface VisibleTocRow {
  node: TocNode;
  volume?: VolumeInfo;
  expanded: boolean;
}

const FRONTMATTER_RE =
  /^(?:封面|封底|扉页|书名页|版权(?:页|信息|声明)?|目录|总目录|制作说明|编校说明|出版说明|内容简介|内容介绍|简介|作者简介|献词|序|序言|自序|前言|楔子|引子|导读|cover|title\s*page|copyright|contents|table\s+of\s+contents|preface|foreword|prologue)$/i;

const VOL_SPLIT_RE =
  /^(第\s*[0-9０-９零〇一二两三四五六七八九十百千壹贰叁肆伍陆柒捌玖拾]+\s*[卷部册辑季篇]|(?:正文|外传|番外|前传|后传|序|终)卷|卷\s*[0-9０-９零〇一二两三四五六七八九十百千壹贰叁肆伍陆柒捌玖拾]+|(?:vol(?:ume)?\.?|book|part)\s*(?:\d+|[ivxlcdm]+)|[^·•\s]{1,10}分卷[·•・][0-9零〇一二两三四五六七八九十百千壹贰叁肆伍陆柒捌玖拾]+)(?:[\s·•・\-—:：]+(.*))?$/i;

export function parseVolumeTitle(raw: string, fallbackOrdinal?: number): { shortLabel: string; subtitle: string } {
  const title = raw.trim();
  const m = title.match(VOL_SPLIT_RE);
  if (m) {
    let short = m[1].replace(/\s+/g, '').trim();
    const sub = (m[2] ?? '').replace(/^[·•・\-—:：\s]+/, '').trim();
    // Condense verbose prefix like "万古神帝分卷·陆" -> "分卷·陆"
    const fenjuanIdx = short.indexOf('分卷');
    if (fenjuanIdx > 0) {
      short = short.slice(fenjuanIdx);
    }
    return { shortLabel: short, subtitle: sub };
  }
  const parenMatch = title.match(/^(.+?)([（(][上中下终全\d一二三四五六七八九十]+[）)])$/);
  if (parenMatch) {
    return { shortLabel: parenMatch[2].replace(/[（）()]/g, '') + '部', subtitle: title };
  }
  return {
    shortLabel: fallbackOrdinal != null ? `第 ${fallbackOrdinal} 卷` : title.slice(0, 8),
    subtitle: title,
  };
}

export function buildTocTree(rawItems: TocItem[]): TocTreeModel {
  const items = rawItems ?? [];
  const n = items.length;
  if (n === 0) {
    return {
      items: [],
      nodes: [],
      roots: [],
      volumes: [],
      volumeByPos: new Map(),
      hasVolumes: false,
      hasNested: false,
      totalChapters: 0,
      unwrappedRootPos: -1,
    };
  }

  const nodes: TocNode[] = new Array(n);
  const roots: TocNode[] = [];
  const stack: TocNode[] = [];
  let hasNested = false;

  for (let i = 0; i < n; i++) {
    const it = items[i];
    const depth = Math.max(0, it.depth ?? 0);
    if (depth > 0) hasNested = true;
    const isParent = i + 1 < n && (items[i + 1].depth ?? 0) > depth;
    const kind: TocItemKind =
      it.kind ??
      (isParent
        ? 'volume'
        : depth === 0 && i < 4 && FRONTMATTER_RE.test(it.title.trim())
          ? 'frontmatter'
          : 'chapter');

    while (stack.length > 0 && stack[stack.length - 1].depth >= depth) {
      stack.pop();
    }
    const parent = stack.length > 0 ? stack[stack.length - 1] : null;
    const node: TocNode = {
      pos: i,
      item: it,
      depth,
      kind,
      parentPos: parent ? parent.pos : -1,
      volumePos: -1,
      children: [],
      isParent,
      leafCount: isParent ? 0 : 1,
      wordCount: it.wordCount ?? 0,
      startSpine: it.index,
      endSpine: it.index,
      hasOwnOpener: false,
    };
    nodes[i] = node;
    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push(node);
  }

  // Bottom-up pass: compute leafCount, spine ranges, wordCount, hasOwnOpener
  for (let i = n - 1; i >= 0; i--) {
    const node = nodes[i];
    if (!node.isParent) continue;
    let leaves = 0;
    let words = 0;
    let minSp = Number.POSITIVE_INFINITY;
    let maxSp = -1;
    let firstChildSpine = -1;

    const visitSubtree = (cur: TocNode) => {
      for (const ch of cur.children) {
        if (firstChildSpine < 0 && ch.item.index >= 0) {
          firstChildSpine = ch.item.index;
        }
        if (ch.isParent) {
          visitSubtree(ch);
        } else {
          leaves++;
          words += ch.wordCount;
          if (ch.item.index >= 0) {
            if (ch.item.index < minSp) minSp = ch.item.index;
            if (ch.item.index > maxSp) maxSp = ch.item.index;
          }
        }
      }
    };
    visitSubtree(node);

    node.leafCount = node.item.chapterCount ?? leaves;
    if (node.wordCount <= 0 && words > 0) {
      node.wordCount = words;
    }
    if (minSp !== Number.POSITIVE_INFINITY) {
      node.startSpine = minSp;
      node.endSpine = maxSp;
    }
    node.hasOwnOpener =
      node.item.index >= 0 && firstChildSpine >= 0 && node.item.index !== firstChildSpine;
  }

  // Determine primary volumes (handling single-root wrapper like 《灯海寻尸》)
  const depth0Parents = roots.filter((r) => r.isParent);
  let primaryVolNodes: TocNode[] = [];
  let unwrappedRootPos = -1;

  if (depth0Parents.length >= 2) {
    primaryVolNodes = depth0Parents;
  } else if (depth0Parents.length === 1) {
    const childParents = depth0Parents[0].children.filter((c) => c.isParent);
    if (childParents.length >= 2) {
      primaryVolNodes = childParents;
      unwrappedRootPos = depth0Parents[0].pos;
    }
  }

  const volumes: VolumeInfo[] = [];
  const volumeByPos = new Map<number, VolumeInfo>();

  if (primaryVolNodes.length >= 2) {
    for (let vIdx = 0; vIdx < primaryVolNodes.length; vIdx++) {
      const vn = primaryVolNodes[vIdx];
      let endPos = vn.pos;
      const leafPositions: number[] = [];

      const markSubtree = (cur: TocNode) => {
        cur.volumePos = vn.pos;
        if (cur.pos > endPos) endPos = cur.pos;
        if (!cur.isParent) {
          leafPositions.push(cur.pos);
        }
        for (const ch of cur.children) {
          markSubtree(ch);
        }
      };
      markSubtree(vn);

      const { shortLabel, subtitle } = parseVolumeTitle(vn.item.title, vIdx + 1);
      const info: VolumeInfo = {
        pos: vn.pos,
        ordinal: vIdx + 1,
        title: vn.item.title,
        shortLabel,
        subtitle,
        depth: vn.depth,
        startPos: vn.pos,
        endPos,
        startSpine: vn.startSpine,
        endSpine: vn.endSpine,
        openerSpine: vn.item.index,
        openerHref: vn.item.href,
        hasOwnOpener: vn.hasOwnOpener,
        chapterCount: leafPositions.length || vn.leafCount,
        wordCount: vn.wordCount,
        coverEntry: vn.item.coverEntry,
        leafPositions,
      };
      volumes.push(info);
      volumeByPos.set(vn.pos, info);
    }
  }

  const hasVolumes = volumes.length >= 2;

  // Compute canonical leaf chapter count (excluding frontmatter when book has volumes)
  let totalChapters = 0;
  for (let i = 0; i < n; i++) {
    const nd = nodes[i];
    if (nd.isParent) continue;
    if (hasVolumes && nd.kind === 'frontmatter') continue;
    totalChapters++;
  }
  if (totalChapters === 0) totalChapters = n;

  return {
    items,
    nodes,
    roots,
    volumes,
    volumeByPos,
    hasVolumes,
    hasNested,
    totalChapters,
    unwrappedRootPos,
  };
}

/**
 * Matches the current reading position cleanly even with:
 * - Volume & first chapter sharing a spine index (e.g. 《三体Ⅲ》)
 * - Dedicated volume opener XHTML spine (e.g. 《斗破苍穹》 vol01.xhtml)
 * - Non-monotonic spine indices at TOC start (e.g. 《沙海》, 《重启》, 《藏海花》)
 */
export function findActiveTocPos(
  model: TocTreeModel,
  chapterIndex: number,
  currentHref?: string,
  currentTitle?: string
): number {
  const { nodes } = model;
  const n = nodes.length;
  if (n === 0) return -1;

  const normHref = (h?: string) => (h ? h.trim().replace(/^\/+/, '') : '');
  const targetHref = normHref(currentHref);
  if (targetHref) {
    // Prefer leaf node on exact href match
    let fallbackParent = -1;
    for (let i = 0; i < n; i++) {
      const h = normHref(nodes[i].item.href);
      if (h === targetHref) {
        if (!nodes[i].isParent) return i;
        if (fallbackParent < 0) fallbackParent = i;
      }
    }
    if (fallbackParent >= 0) return fallbackParent;
  }

  const trimmedTitle = (currentTitle ?? '').trim();
  if (trimmedTitle) {
    let fallbackParent = -1;
    for (let i = 0; i < n; i++) {
      if (nodes[i].item.index === chapterIndex && nodes[i].item.title.trim() === trimmedTitle) {
        if (!nodes[i].isParent) return i;
        if (fallbackParent < 0) fallbackParent = i;
      }
    }
    if (fallbackParent >= 0) return fallbackParent;
  }

  // Exact spine index match: prefer leaf node over parent volume node
  let parentMatch = -1;
  for (let i = 0; i < n; i++) {
    if (nodes[i].item.index === chapterIndex) {
      if (!nodes[i].isParent) return i;
      if (parentMatch < 0) parentMatch = i;
    }
  }
  if (parentMatch >= 0) return parentMatch;

  // Fallback for unindexed interstitial spines: full scan (NO early break!) to survive non-monotonic frontmatter
  let bestPos = -1;
  let bestSpine = -1;
  let bestIsLeaf = false;
  for (let i = 0; i < n; i++) {
    const sp = nodes[i].item.index;
    if (sp < 0 || sp > chapterIndex) continue;
    const isLeaf = !nodes[i].isParent;
    if (sp > bestSpine || (sp === bestSpine && isLeaf && !bestIsLeaf)) {
      bestSpine = sp;
      bestPos = i;
      bestIsLeaf = isLeaf;
    }
  }
  return bestPos >= 0 ? bestPos : 0;
}

export function getAncestorPositions(model: TocTreeModel, pos: number): number[] {
  const ancestors: number[] = [];
  let cur = model.nodes[pos];
  while (cur && cur.parentPos >= 0) {
    ancestors.push(cur.parentPos);
    cur = model.nodes[cur.parentPos];
  }
  return ancestors;
}

export function findVolumeForPos(model: TocTreeModel, pos: number): VolumeInfo | null {
  if (!model.hasVolumes || pos < 0 || pos >= model.nodes.length) return null;
  const volPos = model.nodes[pos].volumePos;
  return volPos >= 0 ? (model.volumeByPos.get(volPos) ?? null) : null;
}

export function findVolumeForSpine(model: TocTreeModel, spineIndex: number): VolumeInfo | null {
  if (!model.hasVolumes || spineIndex < 0) return null;
  // Direct spine range match first
  for (const vol of model.volumes) {
    const minSp = vol.hasOwnOpener ? Math.min(vol.openerSpine, vol.startSpine) : vol.startSpine;
    if (spineIndex >= minSp && spineIndex <= vol.endSpine) {
      return vol;
    }
  }
  // Fallback via active pos resolution
  const pos = findActiveTocPos(model, spineIndex);
  return findVolumeForPos(model, pos);
}

export function computeVolumeProgress(
  vol: VolumeInfo,
  activePos: number,
  progressPercent: number,
  shelfStatus?: string
): VolumeProgress {
  const total = Math.max(1, vol.leafPositions.length || vol.chapterCount);
  if (shelfStatus === 'finished' || progressPercent >= 100) {
    return {
      status: 'finished',
      percent: 100,
      readChapters: total,
      totalChapters: total,
      remainingChapters: 0,
    };
  }
  if (progressPercent <= 0 || activePos < 0) {
    return {
      status: 'unread',
      percent: 0,
      readChapters: 0,
      totalChapters: total,
      remainingChapters: total,
    };
  }
  if (activePos > vol.endPos) {
    return {
      status: 'finished',
      percent: 100,
      readChapters: total,
      totalChapters: total,
      remainingChapters: 0,
    };
  }
  if (activePos < vol.startPos) {
    return {
      status: 'unread',
      percent: 0,
      readChapters: 0,
      totalChapters: total,
      remainingChapters: total,
    };
  }
  // Inside this volume
  let read = 0;
  for (const lp of vol.leafPositions) {
    if (lp <= activePos) read++;
    else break;
  }
  const pct =
    read === 0
      ? 1
      : Math.max(1, Math.min(99, Math.round((read / total) * 100)));
  return {
    status: 'reading',
    percent: pct,
    readChapters: read,
    totalChapters: total,
    remainingChapters: Math.max(0, total - read),
  };
}

export function flattenVisibleTree(
  model: TocTreeModel,
  expandedSet: Set<number>,
  reverseOrder = false
): VisibleTocRow[] {
  const out: VisibleTocRow[] = [];

  const visit = (list: TocNode[]) => {
    const ordered = reverseOrder ? [...list].reverse() : list;
    for (const node of ordered) {
      const expanded = node.isParent && expandedSet.has(node.pos);
      out.push({
        node,
        volume: model.volumeByPos.get(node.pos),
        expanded,
      });
      if (expanded && node.children.length > 0) {
        visit(node.children);
      }
    }
  };

  visit(model.roots);
  return out;
}

const CHAPTER_NUM_RE = /第\s*0*(\d+)\s*[章节回集]|^0*(\d+)(?:[\s.、·\-—:：]|$)/;

/** Finds a chapter matching a typed integer (e.g. "888" -> 第888章, or 888th leaf chapter). */
export function findChapterByNumber(model: TocTreeModel, targetNum: number): TocNode | null {
  if (!Number.isFinite(targetNum) || targetNum < 1) return null;
  const num = Math.floor(targetNum);

  // 1. Prefer exact chapter number parsed from title
  for (const node of model.nodes) {
    if (node.isParent) continue;
    const m = node.item.title.trim().match(CHAPTER_NUM_RE);
    if (!m) continue;
    const parsed = Number(m[1] ?? m[2]);
    if (parsed === num) return node;
  }

  // 2. Fallback to Nth non-frontmatter leaf chapter
  let count = 0;
  for (const node of model.nodes) {
    if (node.isParent) continue;
    if (model.hasVolumes && node.kind === 'frontmatter') continue;
    count++;
    if (count === num) return node;
  }
  return null;
}

export function formatPrecisePercent(
  progressExact: number | undefined,
  progressPercent: number,
  wordCount: number,
  totalPages?: number
): string {
  const isLong = wordCount >= 500_000 || (totalPages ?? 0) >= 1000;
  const raw = typeof progressExact === 'number' && progressExact > 0 ? progressExact : progressPercent;
  if (raw <= 0) return '0%';
  if (raw >= 99.95 || progressPercent >= 100) return '100%';
  if (isLong) {
    return `${raw.toFixed(1)}%`;
  }
  return `${Math.round(raw)}%`;
}

export function formatBookStructureLabel(
  volumeCount?: number,
  chapterCount?: number,
  fallbackTocCount?: number
): string {
  const vc = volumeCount ?? 0;
  const cc = chapterCount || fallbackTocCount || 0;
  if (vc >= 2 && cc > 0) {
    return `${vc} 卷 · ${cc.toLocaleString()} 章`;
  }
  if (cc > 0) {
    return `${cc.toLocaleString()} 章`;
  }
  return '';
}
