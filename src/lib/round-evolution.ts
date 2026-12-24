// round-evolution.ts — 按轮次聚合证据演化时间线与结论文本 Diff（P5）
import type { ActivityEvent, BoardEdge, BoardNode, ChatMessage } from './types';

export type RoundSnapshot = {
  index: number;
  label: string;
  ts: number;
  startTs: number;
  synthesis: string;
  isOngoing?: boolean;
  newNodes: BoardNode[];
  counts: {
    total: number;
    evidence: number;
    hypothesis: number;
    insight: number;
    gap: number;
    other: number;
  };
  cumulativeNodes: number;
  contradictedNodes: BoardNode[];
  strongNodes: BoardNode[];
  avgConfidence: number | null;
  criticEvents: ActivityEvent[];
};

export type DiffSegment = {
  type: 'same' | 'added' | 'removed';
  text: string;
};

/** 将中文/英文长段按句号/分号/换行切分为语义分句 */
function splitClauses(text: string): string[] {
  const cleaned = text.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];
  const raw = cleaned
    .split(/(?<=[。！？；\n])|(?<=\.\s)/)
    .map((s) => s.trim())
    .filter(Boolean);
  return raw;
}

function normClause(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\s，,。；;：:！？!?（）()「」【】[\]""''`\-—]+/g, '');
}

/** 轻量 LCS 分句级 Diff（零依赖，适合科研结论对比） */
export function computeConclusionDiff(prevText: string, nextText: string): DiffSegment[] {
  const a = splitClauses(prevText);
  const b = splitClauses(nextText);
  if (!a.length && !b.length) return [];
  if (!a.length) return b.map((text) => ({ type: 'added', text }));
  if (!b.length) return a.map((text) => ({ type: 'removed', text }));

  const aNorm = a.map(normClause);
  const bNorm = b.map(normClause);
  const m = a.length;
  const n = b.length;

  // DP 表求 LCS
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (aNorm[i] && aNorm[i] === bNorm[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const out: DiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (aNorm[i] && aNorm[i] === bNorm[j]) {
      out.push({ type: 'same', text: b[j] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: 'removed', text: a[i] });
      i++;
    } else {
      out.push({ type: 'added', text: b[j] });
      j++;
    }
  }
  while (i < m) out.push({ type: 'removed', text: a[i++] });
  while (j < n) out.push({ type: 'added', text: b[j++] });
  return out;
}

export function buildRoundTimeline(
  messages: ChatMessage[],
  nodes: BoardNode[],
  edges: BoardEdge[],
  activity: ActivityEvent[]
): RoundSnapshot[] {
  const synthMsgs = [...messages]
    .filter((m) => m.kind === 'synthesis' && m.content.trim().length > 0)
    .sort((a, b) => a.createdAt - b.createdAt);

  const sortedNodes = [...nodes].sort((a, b) => a.createdAt - b.createdAt);
  const contradictedTargetIds = new Set<string>();
  for (const e of edges) {
    if (e.relation === 'contradicts') {
      contradictedTargetIds.add(e.target);
      contradictedTargetIds.add(e.source);
    }
  }

  const criticAll = activity.filter(
    (ev) => ev.type === 'notice' && /Critic|独立审稿人/i.test(ev.summary)
  );

  // 若尚无 synthesis 消息但已有节点，归为单个「当前进展」轮次
  if (synthMsgs.length === 0) {
    if (sortedNodes.length === 0) return [];
    const confs = sortedNodes.map((n) => n.confidence).filter((c): c is number => typeof c === 'number');
    return [
      {
        index: 1,
        label: '第 1 轮（进行中）',
        ts: sortedNodes[sortedNodes.length - 1].createdAt,
        startTs: sortedNodes[0].createdAt,
        synthesis: '本轮尚未生成阶段性综合结论。',
        isOngoing: true,
        newNodes: sortedNodes,
        counts: countKinds(sortedNodes),
        cumulativeNodes: sortedNodes.length,
        contradictedNodes: sortedNodes.filter(
          (n) => n.status === 'contradicted' || contradictedTargetIds.has(n.id)
        ),
        strongNodes: sortedNodes.filter(
          (n) => n.status === 'strong' || (typeof n.confidence === 'number' && n.confidence >= 0.85)
        ),
        avgConfidence: confs.length ? confs.reduce((s, v) => s + v, 0) / confs.length : null,
        criticEvents: criticAll,
      },
    ];
  }

  const rounds: RoundSnapshot[] = [];
  let prevTs = 0;
  let cumulative = 0;

  synthMsgs.forEach((msg, idx) => {
    const endTs = msg.createdAt + 1500; // 1.5s 容差，避免综合同时落库的节点漏计
    const bucket = sortedNodes.filter((n) => n.createdAt > prevTs && n.createdAt <= endTs);
    cumulative += bucket.length;
    const confs = bucket.map((n) => n.confidence).filter((c): c is number => typeof c === 'number');
    const critics = criticAll.filter((ev) => ev.ts > prevTs && ev.ts <= endTs);

    rounds.push({
      index: idx + 1,
      label: `第 ${idx + 1} 轮`,
      ts: msg.createdAt,
      startTs: prevTs,
      synthesis: msg.content.trim(),
      newNodes: bucket,
      counts: countKinds(bucket),
      cumulativeNodes: cumulative,
      contradictedNodes: bucket.filter(
        (n) => n.status === 'contradicted' || contradictedTargetIds.has(n.id)
      ),
      strongNodes: bucket.filter(
        (n) => n.status === 'strong' || (typeof n.confidence === 'number' && n.confidence >= 0.85)
      ),
      avgConfidence: confs.length ? confs.reduce((s, v) => s + v, 0) / confs.length : null,
      criticEvents: critics,
    });
    prevTs = endTs;
  });

  // 最新一轮综合之后又新增的节点（例如用户手动拖入 PDF 或新一轮调查进行中）
  const tailNodes = sortedNodes.filter((n) => n.createdAt > prevTs);
  if (tailNodes.length > 0) {
    cumulative += tailNodes.length;
    const confs = tailNodes.map((n) => n.confidence).filter((c): c is number => typeof c === 'number');
    rounds.push({
      index: rounds.length + 1,
      label: `第 ${rounds.length + 1} 轮（后续新增）`,
      ts: tailNodes[tailNodes.length - 1].createdAt,
      startTs: prevTs,
      synthesis: '最新一轮综合之后新增的证据/线索，尚未触发新一轮综合结案。',
      isOngoing: true,
      newNodes: tailNodes,
      counts: countKinds(tailNodes),
      cumulativeNodes: cumulative,
      contradictedNodes: tailNodes.filter(
        (n) => n.status === 'contradicted' || contradictedTargetIds.has(n.id)
      ),
      strongNodes: tailNodes.filter(
        (n) => n.status === 'strong' || (typeof n.confidence === 'number' && n.confidence >= 0.85)
      ),
      avgConfidence: confs.length ? confs.reduce((s, v) => s + v, 0) / confs.length : null,
      criticEvents: criticAll.filter((ev) => ev.ts > prevTs),
    });
  }

  return rounds;
}

function countKinds(list: BoardNode[]) {
  let evidence = 0;
  let hypothesis = 0;
  let insight = 0;
  let gap = 0;
  let other = 0;
  for (const n of list) {
    if (n.kind === 'evidence') evidence++;
    else if (n.kind === 'hypothesis') hypothesis++;
    else if (n.kind === 'insight') insight++;
    else if (n.kind === 'gap') gap++;
    else other++;
  }
  return { total: list.length, evidence, hypothesis, insight, gap, other };
}
