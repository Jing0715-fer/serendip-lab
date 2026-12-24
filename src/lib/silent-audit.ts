// silent-audit.ts — 零 LLM、零网络开销的证据墙静默结构自检（驱动工具栏按需异常胶囊）与问题泳道冲突归属
import { traceCausalChain, type CausalChainResult } from './causal-chain';
import type { BoardEdge, BoardNode } from './types';

export type QuestionSwimlaneSummary = {
  question: BoardNode;
  chain: CausalChainResult | null;
  count: number;
  conflictCount: number;
};

/**
 * 计算核心问题泳道列表及其子图冲突信号计数（lane.conflictCount）：
 * 仅当证据墙存在 >= 2 个核心问题节点时返回泳道。
 */
export function computeQuestionSwimlanes(
  nodes: BoardNode[],
  edges: BoardEdge[],
  opts?: { maxDepth?: number }
): QuestionSwimlaneSummary[] {
  const qNodes = nodes.filter((n) => n.kind === 'question');
  if (qNodes.length < 2) return [];
  const maxDepth = opts?.maxDepth ?? 4;
  return qNodes.map((q) => {
    const chain = traceCausalChain(q.id, nodes, edges, { maxDepth });
    const conflictCount = chain
      ? chain.chainEdges.filter((e) => e.relation === 'contradicts').length +
        chain.chainNodes.filter((n) => n.status === 'contradicted').length
      : 0;
    return {
      question: q,
      chain,
      count: chain ? chain.stats.totalNodes : 1,
      conflictCount,
    };
  });
}

export type SilentBoardPulse = {
  score: number;
  totalIssues: number;
  missingSourceCount: number;
  orphanCount: number;
  invalidEdgeCount: number;
  dupGroupsCount: number;
  unverifiedCount: number;
  needsAttention: boolean;
  summaryLabel: string;
  topIssueHint: string;
};

/**
 * 纯本地计算当前证据墙的结构健康脉冲：
 * 仅在发现真实异常且健康分 < 95 时将 needsAttention 置为 true，
 * 驱动工具栏按需浮现 1 枚紧凑异常胶囊，日常保持零打扰。
 */
export function computeSilentBoardPulse(
  nodes: BoardNode[],
  edges: BoardEdge[],
  opts: { dupGroupsCount?: number; unverifiedCount?: number } = {}
): SilentBoardPulse {
  const dupGroupsCount = Math.max(0, opts.dupGroupsCount ?? 0);
  const unverifiedCount = Math.max(0, opts.unverifiedCount ?? 0);

  if (nodes.length === 0) {
    return {
      score: 100,
      totalIssues: 0,
      missingSourceCount: 0,
      orphanCount: 0,
      invalidEdgeCount: 0,
      dupGroupsCount: 0,
      unverifiedCount: 0,
      needsAttention: false,
      summaryLabel: '健康 100 分',
      topIssueHint: '',
    };
  }

  const nodeIds = new Set(nodes.map((n) => n.id));
  const degree = new Map<string, number>();

  let invalidEdgeCount = 0;
  const seenEdgeKeys = new Set<string>();
  for (const e of edges) {
    if (e.source === e.target || !nodeIds.has(e.source) || !nodeIds.has(e.target)) {
      invalidEdgeCount++;
      continue;
    }
    const key = `${e.source}->${e.target}:${e.relation}`;
    if (seenEdgeKeys.has(key)) {
      invalidEdgeCount++;
      continue;
    }
    seenEdgeKeys.add(key);
    degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
    degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
  }

  let missingSourceCount = 0;
  let orphanCount = 0;
  for (const n of nodes) {
    if (
      (n.kind === 'evidence' || n.kind === 'source') &&
      !n.sourceRef?.trim() &&
      !n.sourceUrl?.trim()
    ) {
      missingSourceCount++;
    }
    if (nodes.length >= 4 && (degree.get(n.id) ?? 0) === 0) {
      orphanCount++;
    }
  }

  const penalty =
    Math.min(20, missingSourceCount * 4) +
    Math.min(16, orphanCount * 2) +
    Math.min(20, invalidEdgeCount * 4) +
    Math.min(15, dupGroupsCount * 3) +
    Math.min(16, unverifiedCount * 2);

  const score = Math.max(0, 100 - penalty);
  const totalIssues =
    missingSourceCount + orphanCount + invalidEdgeCount + dupGroupsCount + unverifiedCount;

  const hints: string[] = [];
  if (invalidEdgeCount > 0) hints.push(`${invalidEdgeCount} 条异常边`);
  if (dupGroupsCount > 0) hints.push(`${dupGroupsCount} 组同源重复`);
  if (unverifiedCount > 0) hints.push(`${unverifiedCount} 条待查引文`);
  if (missingSourceCount > 0) hints.push(`${missingSourceCount} 张缺来源`);
  if (orphanCount > 0) hints.push(`${orphanCount} 张孤立卡`);

  const needsAttention = totalIssues > 0 && score < 95;
  const summaryLabel = needsAttention
    ? `体检 ${score}分 · ${totalIssues}项`
    : `健康 ${score}分`;

  return {
    score,
    totalIssues,
    missingSourceCount,
    orphanCount,
    invalidEdgeCount,
    dupGroupsCount,
    unverifiedCount,
    needsAttention,
    summaryLabel,
    topIssueHint: hints.slice(0, 3).join(' · '),
  };
}
