// causal-chain.ts — 单假说因果链追踪（双向 BFS 上下游论证路径聚焦）与单假说专题简报生成
import { EDGE_RELATION_LABEL, NODE_KIND_LABEL, type BoardEdge, type BoardNode } from './types';

export type CausalChainResult = {
  anchor: BoardNode;
  maxDepth: number;
  chainNodeIds: Set<string>;
  chainNodes: BoardNode[];
  chainEdges: BoardEdge[];
  distanceById: Record<string, number>;
  upstreamIds: Set<string>;
  downstreamIds: Set<string>;
  supportingNodes: BoardNode[];
  contradictingNodes: BoardNode[];
  gapNodes: BoardNode[];
  questionNodes: BoardNode[];
  relatedNodes: BoardNode[];
  stats: {
    totalNodes: number;
    totalEdges: number;
    supportEdges: number;
    contradictEdges: number;
    gapCount: number;
    maxHop: number;
  };
};

/**
 * 以指定节点（通常为 hypothesis / question / insight）为锚点，
 * 沿关系边执行双向 BFS（可配置 maxDepth，默认 4 跳），
 * 提取完整上下游论证路径，并按「支持 / 矛盾 / 待查缺口 / 关联问题 / 其他上下文」自动归类。
 */
export function traceCausalChain(
  anchorId: string,
  nodes: BoardNode[],
  edges: BoardEdge[],
  opts?: { maxDepth?: number }
): CausalChainResult | null {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const anchor = byId.get(anchorId);
  if (!anchor) return null;

  const maxDepth = Math.max(1, Math.min(opts?.maxDepth ?? 4, 8));

  // 构建有向邻接表（incoming = 上游证据，outgoing = 下游推论/回答）
  const incoming = new Map<string, BoardEdge[]>();
  const outgoing = new Map<string, BoardEdge[]>();
  for (const e of edges) {
    if (!byId.has(e.source) || !byId.has(e.target) || e.source === e.target) continue;
    const inList = incoming.get(e.target);
    if (inList) inList.push(e);
    else incoming.set(e.target, [e]);
    const outList = outgoing.get(e.source);
    if (outList) outList.push(e);
    else outgoing.set(e.source, [e]);
  }

  const distanceById: Record<string, number> = { [anchorId]: 0 };
  const upstreamIds = new Set<string>();
  const downstreamIds = new Set<string>();
  const directRelationRole = new Map<string, 'support' | 'contradict' | 'relate'>();

  const queue: Array<{ id: string; depth: number; dir: 'root' | 'up' | 'down' }> = [
    { id: anchorId, depth: 0, dir: 'root' },
  ];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.depth >= maxDepth) continue;

    // 1) 上游（指向 cur 的边：如 evidence --supports/contradicts--> hypothesis）
    if (cur.dir === 'root' || cur.dir === 'up') {
      for (const e of incoming.get(cur.id) || []) {
        const nextId = e.source;
        upstreamIds.add(nextId);
        if (cur.id === anchorId) {
          if (e.relation === 'contradicts') directRelationRole.set(nextId, 'contradict');
          else if (e.relation === 'supports' || e.relation === 'answers' || e.relation === 'derives') {
            if (directRelationRole.get(nextId) !== 'contradict') directRelationRole.set(nextId, 'support');
          } else if (!directRelationRole.has(nextId)) {
            directRelationRole.set(nextId, 'relate');
          }
        }
        if (distanceById[nextId] === undefined) {
          distanceById[nextId] = cur.depth + 1;
          queue.push({ id: nextId, depth: cur.depth + 1, dir: 'up' });
        }
      }
    }

    // 2) 下游（从 cur 出发的边：如 hypothesis --answers/derives/contradicts--> question/insight/gap）
    if (cur.dir === 'root' || cur.dir === 'down') {
      for (const e of outgoing.get(cur.id) || []) {
        const nextId = e.target;
        downstreamIds.add(nextId);
        if (cur.id === anchorId) {
          if (e.relation === 'contradicts') directRelationRole.set(nextId, 'contradict');
          else if (e.relation === 'supports' || e.relation === 'answers' || e.relation === 'derives') {
            if (directRelationRole.get(nextId) !== 'contradict') directRelationRole.set(nextId, 'support');
          } else if (!directRelationRole.has(nextId)) {
            directRelationRole.set(nextId, 'relate');
          }
        }
        if (distanceById[nextId] === undefined) {
          distanceById[nextId] = cur.depth + 1;
          queue.push({ id: nextId, depth: cur.depth + 1, dir: 'down' });
        }
      }
    }
  }

  const chainNodeIds = new Set(Object.keys(distanceById));
  const chainNodes = nodes
    .filter((n) => chainNodeIds.has(n.id))
    .sort((a, b) => (distanceById[a.id] ?? 99) - (distanceById[b.id] ?? 99));

  const chainEdges = edges.filter(
    (e) => chainNodeIds.has(e.source) && chainNodeIds.has(e.target) && e.source !== e.target
  );

  // 统计支持/矛盾边，并对链上非锚点节点分类
  const contradictNeighborIds = new Set<string>();
  const supportNeighborIds = new Set<string>();
  let supportEdges = 0;
  let contradictEdges = 0;
  for (const e of chainEdges) {
    if (e.relation === 'contradicts') {
      contradictEdges++;
      contradictNeighborIds.add(e.source);
      contradictNeighborIds.add(e.target);
    } else if (e.relation === 'supports' || e.relation === 'answers' || e.relation === 'derives') {
      supportEdges++;
      supportNeighborIds.add(e.source);
      supportNeighborIds.add(e.target);
    }
  }

  const supportingNodes: BoardNode[] = [];
  const contradictingNodes: BoardNode[] = [];
  const gapNodes: BoardNode[] = [];
  const questionNodes: BoardNode[] = [];
  const relatedNodes: BoardNode[] = [];

  for (const n of chainNodes) {
    if (n.id === anchorId) continue;
    if (n.kind === 'gap') {
      gapNodes.push(n);
    } else if (n.kind === 'question') {
      questionNodes.push(n);
    } else if (
      n.status === 'contradicted' ||
      directRelationRole.get(n.id) === 'contradict' ||
      contradictNeighborIds.has(n.id)
    ) {
      contradictingNodes.push(n);
    } else if (directRelationRole.get(n.id) === 'support' || supportNeighborIds.has(n.id)) {
      supportingNodes.push(n);
    } else {
      relatedNodes.push(n);
    }
  }

  const maxHop = Object.values(distanceById).reduce((m, v) => Math.max(m, v), 0);

  return {
    anchor,
    maxDepth,
    chainNodeIds,
    chainNodes,
    chainEdges,
    distanceById,
    upstreamIds,
    downstreamIds,
    supportingNodes,
    contradictingNodes,
    gapNodes,
    questionNodes,
    relatedNodes,
    stats: {
      totalNodes: chainNodes.length,
      totalEdges: chainEdges.length,
      supportEdges,
      contradictEdges,
      gapCount: gapNodes.length,
      maxHop,
    },
  };
}

/** 生成单假说专题汇报的精简概述文本（供 HTML 简报或 Markdown 头部使用） */
export function buildHypothesisExecutiveSummary(chain: CausalChainResult): string {
  const { anchor, supportingNodes, contradictingNodes, gapNodes, questionNodes, stats } = chain;
  const confStr = anchor.confidence != null ? `${Math.round(anchor.confidence * 100)}%` : '未标注';
  const lines: string[] = [
    `本专题简报聚焦【${NODE_KIND_LABEL[anchor.kind]}】「${anchor.title}」（当前置信度：${confStr}），沿证据网络双向追踪 ${stats.maxHop} 跳，共纳入 ${stats.totalNodes} 张关联卡片与 ${stats.totalEdges} 条逻辑边。`,
    '',
    `- **核心陈述**：${anchor.content}`,
    `- **论证格局**：正向支持证据 ${supportingNodes.length} 条 · 矛盾/反驳线索 ${contradictingNodes.length} 条 · 待验证缺口 ${gapNodes.length} 项${questionNodes.length > 0 ? ` · 关联研究问题 ${questionNodes.length} 项` : ''}。`,
  ];

  if (supportingNodes.length > 0) {
    lines.push('', '### 关键支撑证据');
    for (const n of supportingNodes.slice(0, 8)) {
      const ref = n.sourceRef ? `（${n.sourceRef}）` : '';
      lines.push(`- **${n.title}**${ref}：${n.content.slice(0, 180)}`);
    }
  }

  if (contradictingNodes.length > 0) {
    lines.push('', '### 矛盾与反驳线索');
    for (const n of contradictingNodes.slice(0, 6)) {
      const ref = n.sourceRef ? `（${n.sourceRef}）` : '';
      lines.push(`- **${n.title}**${ref}：${n.content.slice(0, 180)}`);
    }
  }

  if (gapNodes.length > 0) {
    lines.push('', '### 待验证缺口与下一步');
    for (const n of gapNodes.slice(0, 6)) {
      lines.push(`- **${n.title}**：${n.content.slice(0, 180)}`);
    }
  }

  return lines.join('\n');
}

/** 生成单假说专题 Markdown 简报（适合直接发送给导师/合作者或粘贴至飞书/Notion） */
export function buildHypothesisFocusedBriefMarkdown(opts: {
  sessionTitle: string;
  chain: CausalChainResult;
}): string {
  const { sessionTitle, chain } = opts;
  const { anchor, supportingNodes, contradictingNodes, gapNodes, questionNodes, relatedNodes, chainEdges, chainNodes } = chain;
  const byId = new Map(chainNodes.map((n) => [n.id, n]));
  const dateStr = new Date().toISOString().slice(0, 10);

  const fmtCard = (n: BoardNode) => {
    const meta: string[] = [NODE_KIND_LABEL[n.kind]];
    if (n.confidence != null) meta.push(`置信度 ${Math.round(n.confidence * 100)}%`);
    if (n.sourceRef) meta.push(n.sourceRef);
    const linkPart = n.sourceUrl ? ` ([原文](${n.sourceUrl}))` : '';
    return `- **${n.title}** · _${meta.join(' · ')}_${linkPart}\n  ${n.content.replace(/\n+/g, ' ')}`;
  };

  const sections: string[] = [
    `# 单假说专题论证简报：${anchor.title}`,
    '',
    `> 所属案卷：${sessionTitle} ｜ 导出日期：${dateStr} ｜ 锚点类型：${NODE_KIND_LABEL[anchor.kind]} ｜ 覆盖范围：${chain.stats.totalNodes} 张卡片 / ${chain.stats.totalEdges} 条逻辑边（最多 ${chain.stats.maxHop} 跳）`,
    '',
    '## 1. 核心假说 / 锚点陈述',
    '',
    `**${anchor.title}**`,
    '',
    anchor.content,
    ...(anchor.detail ? ['', `> 深度解读：${anchor.detail}`] : []),
  ];

  if (questionNodes.length > 0) {
    sections.push('', '## 2. 关联核心问题', '', ...questionNodes.map(fmtCard));
  }

  sections.push(
    '',
    `## ${questionNodes.length > 0 ? '3' : '2'}. 支撑证据链（${supportingNodes.length}）`,
    '',
    ...(supportingNodes.length > 0 ? supportingNodes.map(fmtCard) : ['- 暂无明确正向支持证据。'])
  );

  sections.push(
    '',
    `## ${questionNodes.length > 0 ? '4' : '3'}. 矛盾与反驳线索（${contradictingNodes.length}）`,
    '',
    ...(contradictingNodes.length > 0 ? contradictingNodes.map(fmtCard) : ['- 暂未发现直接矛盾或反驳证据。'])
  );

  sections.push(
    '',
    `## ${questionNodes.length > 0 ? '5' : '4'}. 待查缺口与验证建议（${gapNodes.length}）`,
    '',
    ...(gapNodes.length > 0 ? gapNodes.map(fmtCard) : ['- 暂无未解缺口记录。'])
  );

  if (relatedNodes.length > 0) {
    sections.push('', '## 补充上下文线索', '', ...relatedNodes.map(fmtCard));
  }

  if (chainEdges.length > 0) {
    sections.push('', '## 关键因果关系边', '');
    for (const e of chainEdges) {
      const s = byId.get(e.source)?.title ?? e.source;
      const t = byId.get(e.target)?.title ?? e.target;
      const rel = EDGE_RELATION_LABEL[e.relation] || e.relation;
      sections.push(`- ${s} **—[${rel}${e.label ? `: ${e.label}` : ''}]→** ${t}`);
    }
  }

  return sections.join('\n');
}

export function downloadHypothesisFocusedBriefMarkdown(opts: {
  sessionTitle: string;
  chain: CausalChainResult;
}): void {
  const md = buildHypothesisFocusedBriefMarkdown(opts);
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safe = opts.chain.anchor.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 42) || 'hypothesis';
  a.href = url;
  a.download = `Serendip专题简报-${safe}.md`;
  a.click();
  URL.revokeObjectURL(url);
}
