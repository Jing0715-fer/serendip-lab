// 证据墙自动布局（v3：严格防重叠 + 语义分层均衡多列 + 旧布局重叠自动检测 + 拖拽防重叠推开）

import dagre from '@dagrejs/dagre';
import type { BoardEdge, BoardNode, NodeKind } from '@/lib/types';

export type NodePosition = { x: number; y: number };
export type BoardLayoutMode = 'grid' | 'causal';

/** 语义分层（横向多列）：question → hypothesis → gap → evidence → insight → source → topic */
const RANK_ORDER: NodeKind[] = ['question', 'hypothesis', 'gap', 'evidence', 'insight', 'source', 'topic'];

/** 因果分层（自上而下 5 层）：问题 → 假说/洞见/缺口 → 证据 → 文献源 → 深研课题 */
const CAUSAL_TIERS: NodeKind[][] = [
  ['question'],
  ['hypothesis', 'insight', 'gap'],
  ['evidence'],
  ['source'],
  ['topic'],
];

// 卡片实际渲染宽 224px、最大高 138px；留出充足走廊空间供图钉红绳穿行且绝不重叠
export const CARD_W = 224;
export const CARD_H = 140;
const ROW_GAP = 56;
const QUESTION_ROW_GAP = 140; // 核心问题单列排布时的纵向大间距，避免多条连线在问题卡之间缠绕
const SUBCOL_GAP = 80;
const RANK_GAP = 156;
const QUESTION_RANK_GAP = 260; // 核心问题列与右侧假说/证据列之间的宽连线走廊
const MAX_ROWS_PER_COL = 5;

export function layoutBoard(
  nodes: BoardNode[],
  edges: BoardEdge[]
): Record<string, NodePosition> {
  const positions: Record<string, NodePosition> = {};
  if (nodes.length === 0) return positions;

  // 1) dagre 拓扑顺序：同层内按关联度排序，减少连线交叉
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'LR', nodesep: ROW_GAP, ranksep: RANK_GAP, marginx: 0, marginy: 0 });
  g.setDefaultEdgeLabel(() => ({}));

  const ids = new Set(nodes.map((n) => n.id));
  for (const n of nodes) g.setNode(n.id, { width: CARD_W, height: CARD_H });
  for (const e of edges) {
    if (ids.has(e.source) && ids.has(e.target) && e.source !== e.target) {
      g.setEdge(e.source, e.target);
    }
  }
  dagre.layout(g);

  // 2) 按语义 kind 分桶，只保留非空桶
  const buckets = new Map<NodeKind, BoardNode[]>();
  for (const n of nodes) {
    const list = buckets.get(n.kind);
    if (list) list.push(n);
    else buckets.set(n.kind, [n]);
  }

  const subColPitch = CARD_W + SUBCOL_GAP;

  let cursorX = 0;
  let lastRankGap = RANK_GAP;

  for (const kind of RANK_ORDER) {
    const group = buckets.get(kind);
    if (!group || group.length === 0) continue;

    const ordered = [...group].sort((a, b) => {
      const ya = (g.node(a.id) as { y?: number } | undefined)?.y ?? 0;
      const yb = (g.node(b.id) as { y?: number } | undefined)?.y ?? 0;
      return ya - yb;
    });

    const isQuestion = kind === 'question';
    const rowGap = isQuestion ? QUESTION_ROW_GAP : ROW_GAP;
    const rowPitch = CARD_H + rowGap;

    // 核心问题始终并列成单列纵向展开并拉大间距，避免折列挤在一起导致连线缠绕；其他类型超长列均匀折为多子列
    const subCols = isQuestion ? 1 : Math.max(1, Math.ceil(ordered.length / MAX_ROWS_PER_COL));
    const rowsPerCol = Math.ceil(ordered.length / subCols);

    for (let c = 0; c < subCols; c++) {
      const slice = ordered.slice(c * rowsPerCol, (c + 1) * rowsPerCol);
      const colHeight = slice.length * CARD_H + Math.max(0, slice.length - 1) * rowGap;
      const startY = -colHeight / 2;
      const x = cursorX + c * subColPitch;
      slice.forEach((n, r) => {
        positions[n.id] = { x, y: startY + r * rowPitch };
      });
    }

    const groupWidth = subCols * CARD_W + Math.max(0, subCols - 1) * SUBCOL_GAP;
    const rankGap = isQuestion ? QUESTION_RANK_GAP : RANK_GAP;
    cursorX += groupWidth + rankGap;
    lastRankGap = rankGap;
  }

  // 整体水平居中于 x=0
  const totalWidth = Math.max(0, cursorX - lastRankGap);
  const shiftX = -totalWidth / 2;
  for (const id of Object.keys(positions)) {
    positions[id] = {
      x: Math.round(positions[id].x + shiftX),
      y: Math.round(positions[id].y),
    };
  }

  return positions;
}

/**
 * 一键因果分层排布（自上而下：问题 → 假说/洞见/缺口 → 证据 → 文献源）
 * 层内按上游相连节点的水平重心（barycenter）排序，大幅减少连线交叉，超宽层自动均匀折行并零重叠。
 */
export function layoutCausalHierarchy(
  nodes: BoardNode[],
  edges: BoardEdge[]
): Record<string, NodePosition> {
  const positions: Record<string, NodePosition> = {};
  if (nodes.length === 0) return positions;

  const colGap = 60;
  const subRowGap = 44;
  const tierGap = 128;
  const colPitch = CARD_W + colGap;
  const rowPitch = CARD_H + subRowGap;

  // 无向邻接表 + 连接度 + 是否参与矛盾
  const adj = new Map<string, Set<string>>();
  const contradictSet = new Set<string>();
  for (const n of nodes) {
    adj.set(n.id, new Set());
    if (n.status === 'contradicted') contradictSet.add(n.id);
  }
  for (const e of edges) {
    if (adj.has(e.source) && adj.has(e.target) && e.source !== e.target) {
      adj.get(e.source)!.add(e.target);
      adj.get(e.target)!.add(e.source);
      if (e.relation === 'contradicts') {
        contradictSet.add(e.source);
        contradictSet.add(e.target);
      }
    }
  }

  const kindPriority: Record<NodeKind, number> = {
    question: 0,
    hypothesis: 1,
    insight: 2,
    gap: 3,
    evidence: 4,
    source: 5,
    topic: 6,
  };

  const placedX = new Map<string, number>();
  let cursorY = 0;

  for (const tierKinds of CAUSAL_TIERS) {
    const tierSet = new Set<NodeKind>(tierKinds);
    const group = nodes.filter((n) => tierSet.has(n.kind));
    if (group.length === 0) continue;

    // 按已排布上游节点的水平重心排序，减少跨层交叉；无上游连接时按类型、矛盾状态与连接度稳定排序
    const ordered = [...group].sort((a, b) => {
      const bary = (id: string): number | null => {
        const neighbors = adj.get(id);
        if (!neighbors || neighbors.size === 0) return null;
        let sum = 0;
        let cnt = 0;
        for (const nb of neighbors) {
          const x = placedX.get(nb);
          if (x !== undefined) {
            sum += x;
            cnt++;
          }
        }
        return cnt > 0 ? sum / cnt : null;
      };
      const ba = bary(a.id);
      const bb = bary(b.id);
      if (ba !== null && bb !== null && Math.abs(ba - bb) > 1) return ba - bb;
      if (ba !== null && bb === null) return -1;
      if (ba === null && bb !== null) return 1;
      if (kindPriority[a.kind] !== kindPriority[b.kind]) return kindPriority[a.kind] - kindPriority[b.kind];
      const ca = contradictSet.has(a.id) ? 1 : 0;
      const cb = contradictSet.has(b.id) ? 1 : 0;
      if (ca !== cb) return ca - cb;
      const degDiff = (adj.get(b.id)?.size ?? 0) - (adj.get(a.id)?.size ?? 0);
      if (degDiff !== 0) return degDiff;
      return (b.confidence ?? 0) - (a.confidence ?? 0);
    });

    const isQuestionTier = tierKinds.length === 1 && tierKinds[0] === 'question';
    const tierColGap = isQuestionTier ? 110 : colGap;
    const tierColPitch = CARD_W + tierColGap;
    const maxCols = isQuestionTier
      ? ordered.length
      : ordered.length <= 5
        ? ordered.length
        : Math.min(6, Math.max(4, Math.ceil(Math.sqrt(ordered.length * 1.8))));
    const subRows = Math.ceil(ordered.length / maxCols);
    const colsPerRow = Math.ceil(ordered.length / subRows);

    for (let r = 0; r < subRows; r++) {
      const slice = ordered.slice(r * colsPerRow, (r + 1) * colsPerRow);
      const rowWidth = slice.length * CARD_W + Math.max(0, slice.length - 1) * tierColGap;
      const startX = -rowWidth / 2;
      const y = cursorY + r * rowPitch;
      slice.forEach((n, c) => {
        const x = startX + c * tierColPitch;
        positions[n.id] = { x: Math.round(x), y: Math.round(y) };
        placedX.set(n.id, x);
      });
    }

    const tierHeight = subRows * CARD_H + Math.max(0, subRows - 1) * subRowGap;
    const currentTierGap = isQuestionTier ? 168 : tierGap;
    cursorY += tierHeight + currentTierGap;
  }

  // 整体垂直居中于 y=0
  const totalHeight = Math.max(0, cursorY - tierGap);
  const shiftY = -totalHeight / 2;
  for (const id of Object.keys(positions)) {
    positions[id] = {
      x: positions[id].x,
      y: Math.round(positions[id].y + shiftY),
    };
  }

  return positions;
}

export function computeBoardLayout(
  nodes: BoardNode[],
  edges: BoardEdge[],
  mode: BoardLayoutMode = 'grid'
): Record<string, NodePosition> {
  return mode === 'causal' ? layoutCausalHierarchy(nodes, edges) : layoutBoard(nodes, edges);
}

/**
 * 检测已有坐标是否存在卡片重叠或极端瘦长高塔（用于自动修复旧版本存下的拥挤布局）
 */
export function hasOverlapOrCramped(nodes: BoardNode[]): boolean {
  const positioned = nodes.filter((n) => n.position != null);
  if (positioned.length < 2) return false;

  const minDX = CARD_W + 14;
  const minDY = CARD_H + 14;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  // 空间网格哈希：单元格尺寸等于最小间距，任意重叠卡片必位于同一格或 8 邻域格，复杂度 O(N)
  const grid = new Map<string, NodePosition>();
  for (let i = 0; i < positioned.length; i++) {
    const a = positioned[i].position!;
    if (a.x < minX) minX = a.x;
    if (a.x > maxX) maxX = a.x;
    if (a.y < minY) minY = a.y;
    if (a.y > maxY) maxY = a.y;

    const cx = Math.floor(a.x / minDX);
    const cy = Math.floor(a.y / minDY);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const b = grid.get(`${cx + dx},${cy + dy}`);
        if (b && Math.abs(a.x - b.x) < minDX && Math.abs(a.y - b.y) < minDY) {
          return true;
        }
      }
    }
    grid.set(`${cx},${cy}`, a);
  }

  // 检测旧版「核心问题折成多列错位」或「单列核心问题纵向间距过挤」，自动触发一次重排
  const qPos = positioned.filter((n) => n.kind === 'question').map((n) => n.position!);
  if (qPos.length >= 2) {
    const qXs = qPos.map((p) => p.x);
    const qYs = qPos.map((p) => p.y).sort((a, b) => a - b);
    const qSpanX = Math.max(...qXs) - Math.min(...qXs);
    const qSpanY = qYs[qYs.length - 1] - qYs[0];
    // 既不在同一列（qSpanX > 40）也不在同一横排（qSpanY > 40）→ 旧版 3+2 错位折列
    if (qSpanX > 40 && qSpanY > 40) {
      return true;
    }
    // 处于同一竖列但相邻间距 < 90px → 旧版拥挤排布
    if (qSpanX <= 40) {
      for (let i = 1; i < qYs.length; i++) {
        if (qYs[i] - qYs[i - 1] < CARD_H + 90) return true;
      }
    }
  }

  // 若节点数 >= 10 且纵横比超过 2.2（细长高塔），也视为需要自动均衡排版
  const spanW = Math.max(CARD_W, maxX - minX + CARD_W);
  const spanH = Math.max(CARD_H, maxY - minY + CARD_H);
  if (positioned.length >= 10 && spanH / spanW > 2.2) {
    return true;
  }
  return false;
}

/**
 * 拖拽松手后防重叠微调：仅推开与被拖节点发生碰撞的最小位移，保持其余卡片稳定
 */
export function resolveCollisions(
  items: { id: string; x: number; y: number }[],
  pinnedId?: string
): { id: string; x: number; y: number }[] {
  const result = items.map((p) => ({ ...p }));
  const minDX = CARD_W + 20;
  const minDY = CARD_H + 20;

  for (let pass = 0; pass < 4; pass++) {
    let moved = false;
    for (let i = 0; i < result.length; i++) {
      for (let j = i + 1; j < result.length; j++) {
        const a = result[i];
        const b = result[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const overlapX = minDX - Math.abs(dx);
        const overlapY = minDY - Math.abs(dy);
        if (overlapX > 0 && overlapY > 0) {
          moved = true;
          const pushX = overlapX < overlapY;
          const sign = pushX ? (dx >= 0 ? 1 : -1) : (dy >= 0 ? 1 : -1);
          const dist = pushX ? overlapX : overlapY;

          if (a.id === pinnedId) {
            if (pushX) b.x = Math.round(b.x + sign * dist);
            else b.y = Math.round(b.y + sign * dist);
          } else if (b.id === pinnedId) {
            if (pushX) a.x = Math.round(a.x - sign * dist);
            else a.y = Math.round(a.y - sign * dist);
          } else {
            const half = dist / 2;
            if (pushX) {
              a.x = Math.round(a.x - sign * half);
              b.x = Math.round(b.x + sign * half);
            } else {
              a.y = Math.round(a.y - sign * half);
              b.y = Math.round(b.y + sign * half);
            }
          }
        }
      }
    }
    if (!moved) break;
  }

  return result;
}
