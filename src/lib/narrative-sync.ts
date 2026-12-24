// narrative-sync.ts — 证据墙与案情综述（调查报告）的未同步变更检测
import type { BoardEdge, BoardNode, ChatMessage, NarrativeSnapshot } from '@/lib/types';

/** 与后端 db.ts 完全一致的确定性证据墙指纹 */
export function computeBoardDigest(nodes: BoardNode[], edges: BoardEdge[]): string {
  let h = 2166136261 >>> 0;
  const mix = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
  };
  const sortedNodes = [...nodes].sort((a, b) => a.id.localeCompare(b.id));
  for (const n of sortedNodes) {
    mix(
      `${n.id}|${n.kind}|${n.title}|${n.content}|${n.status}|${n.confidence ?? ''}|${n.starred ? 1 : 0}|${n.sourceRef ?? ''}|${(n.tags || []).slice().sort().join(',')}\n`
    );
  }
  mix('--EDGES--\n');
  const sortedEdges = [...edges].sort((a, b) =>
    `${a.source}|${a.target}|${a.relation}`.localeCompare(`${b.source}|${b.target}|${b.relation}`)
  );
  for (const e of sortedEdges) {
    mix(`${e.source}>${e.target}:${e.relation}:${e.label ?? ''}\n`);
  }
  return `${sortedNodes.length}:${sortedEdges.length}:${h.toString(16)}`;
}

export type NarrativeSyncStatus = {
  /** 是否存在尚未同步到案情综述的变更 */
  hasUnsyncedChanges: boolean;
  /** 尚无案情综述但证据墙已有卡片 */
  missingReport: boolean;
  addedCount: number;
  removedCount: number;
  edgeDelta: number;
  contentEdited: boolean;
  /** 可直接展示的简明变更摘要 */
  summaryParts: string[];
  lastSyncedAt: number | null;
};

export function evaluateNarrativeSync(
  narrative: string,
  snapshot: NarrativeSnapshot | null,
  nodes: BoardNode[],
  edges: BoardEdge[],
  messages: ChatMessage[]
): NarrativeSyncStatus {
  const hasNarrative = narrative.trim().length > 0;
  if (!hasNarrative) {
    return {
      hasUnsyncedChanges: nodes.length > 0,
      missingReport: nodes.length > 0,
      addedCount: nodes.length,
      removedCount: 0,
      edgeDelta: edges.length,
      contentEdited: false,
      summaryParts: nodes.length > 0 ? [`证据墙已有 ${nodes.length} 张卡片`] : [],
      lastSyncedAt: null,
    };
  }

  // 优先基于后端保存的精确快照做集合与指纹比对
  if (snapshot) {
    const prevSet = new Set(snapshot.nodeIds);
    const curSet = new Set(nodes.map((n) => n.id));
    let addedCount = 0;
    for (const id of curSet) {
      if (!prevSet.has(id)) addedCount++;
    }
    let removedCount = 0;
    for (const id of prevSet) {
      if (!curSet.has(id)) removedCount++;
    }
    const edgeDelta = edges.length - snapshot.edgeCount;
    const currentDigest = computeBoardDigest(nodes, edges);
    const digestChanged = currentDigest !== snapshot.boardDigest;
    const contentEdited = digestChanged && addedCount === 0 && removedCount === 0 && edgeDelta === 0;

    const summaryParts: string[] = [];
    if (addedCount > 0) summaryParts.push(`新增 ${addedCount} 张卡片`);
    if (removedCount > 0) summaryParts.push(`移除 ${removedCount} 张卡片`);
    if (edgeDelta > 0) summaryParts.push(`新增 ${edgeDelta} 条关系`);
    else if (edgeDelta < 0) summaryParts.push(`移除 ${Math.abs(edgeDelta)} 条关系`);
    if (contentEdited || (digestChanged && summaryParts.length === 0)) {
      summaryParts.push('卡片内容、星标或状态已修订');
    }

    return {
      hasUnsyncedChanges: digestChanged,
      missingReport: false,
      addedCount,
      removedCount,
      edgeDelta,
      contentEdited,
      summaryParts,
      lastSyncedAt: snapshot.updatedAt || null,
    };
  }

  // 兼容旧历史案卷（尚无 snapshot）：回退到最近一次 synthesis 消息的时间戳
  let lastSynthAt: number | null = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].kind === 'synthesis') {
      lastSynthAt = messages[i].createdAt;
      break;
    }
  }
  if (lastSynthAt != null) {
    const addedCount = nodes.filter((n) => n.createdAt > lastSynthAt! + 1500).length;
    return {
      hasUnsyncedChanges: addedCount > 0,
      missingReport: false,
      addedCount,
      removedCount: 0,
      edgeDelta: 0,
      contentEdited: false,
      summaryParts: addedCount > 0 ? [`上次生成报告后新增 ${addedCount} 张卡片`] : [],
      lastSyncedAt: lastSynthAt,
    };
  }

  return {
    hasUnsyncedChanges: false,
    missingReport: false,
    addedCount: 0,
    removedCount: 0,
    edgeDelta: 0,
    contentEdited: false,
    summaryParts: [],
    lastSyncedAt: null,
  };
}
