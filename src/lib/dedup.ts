// dedup.ts — 同 PMID / DOI 重复卡片检测与「仅看主干」筛选算法
import type { BoardEdge, BoardNode } from './types';
import { extractInlineCitations, resolveCitationUrl } from './citation';

export type DuplicateCitationGroup = {
  key: string;
  label: string;
  url: string;
  nodes: BoardNode[];
};

function canonicalCitationKey(url: string): { key: string; label: string } {
  let m = url.match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d{4,9})/i);
  if (m) return { key: `pmid:${m[1]}`, label: `PMID:${m[1]}` };

  m = url.match(/pmc\.ncbi\.nlm\.nih\.gov\/articles\/PMC(\d{4,9})/i);
  if (m) return { key: `pmc:${m[1]}`, label: `PMC${m[1]}` };

  m = url.match(/doi\.org\/(10\.\d{4,9}\/[^\s#?]+)/i);
  if (m) return { key: `doi:${m[1].toLowerCase()}`, label: `DOI:${m[1]}` };

  return { key: url.toLowerCase(), label: url };
}

/** 提取一张卡片的主文献引用键（优先 sourceRef/sourceUrl；若无则取正文首个 PMID/PMC/DOI） */
export function getNodePrimaryCitationKeys(node: BoardNode): { key: string; label: string; url: string }[] {
  const out: { key: string; label: string; url: string }[] = [];
  const seen = new Set<string>();

  const primaryUrl = resolveCitationUrl(node.sourceRef, node.sourceUrl);
  if (primaryUrl) {
    const c = canonicalCitationKey(primaryUrl);
    if (c.key.startsWith('pmid:') || c.key.startsWith('pmc:') || c.key.startsWith('doi:')) {
      seen.add(c.key);
      out.push({ ...c, url: primaryUrl });
    }
  }

  // 若是证据/文献源卡片且没有主 sourceRef，回退提取正文里唯一或首个 PMID/PMC/DOI
  if (out.length === 0 && (node.kind === 'evidence' || node.kind === 'source')) {
    const inline = extractInlineCitations(node.content ?? '');
    for (const item of inline.slice(0, 2)) {
      const c = canonicalCitationKey(item.url);
      if (
        (c.key.startsWith('pmid:') || c.key.startsWith('pmc:') || c.key.startsWith('doi:')) &&
        !seen.has(c.key)
      ) {
        seen.add(c.key);
        out.push({ ...c, url: item.url });
      }
    }
  }

  return out;
}

/** 找出所有被 ≥2 张卡片重复引用的同源 PMID / PMC / DOI 组 */
export function findDuplicateCitations(nodes: BoardNode[]): {
  groups: DuplicateCitationGroup[];
  duplicateNodeIds: Set<string>;
} {
  const map = new Map<string, DuplicateCitationGroup>();

  for (const n of nodes) {
    const keys = getNodePrimaryCitationKeys(n);
    for (const k of keys) {
      let g = map.get(k.key);
      if (!g) {
        g = { key: k.key, label: k.label, url: k.url, nodes: [] };
        map.set(k.key, g);
      }
      if (!g.nodes.some((x) => x.id === n.id)) {
        g.nodes.push(n);
      }
    }
  }

  const groups = Array.from(map.values())
    .filter((g) => g.nodes.length >= 2)
    .sort((a, b) => b.nodes.length - a.nodes.length || a.label.localeCompare(b.label));

  const duplicateNodeIds = new Set<string>();
  for (const g of groups) {
    for (const n of g.nodes) duplicateNodeIds.add(n.id);
  }

  return { groups, duplicateNodeIds };
}

/** 查找与指定卡片共享同一 PMID / PMC / DOI 的其他卡片 */
export function findSiblingDuplicates(
  node: BoardNode,
  allNodes: BoardNode[]
): { label: string; url: string; siblings: BoardNode[] }[] {
  const { groups } = findDuplicateCitations(allNodes);
  const hits: { label: string; url: string; siblings: BoardNode[] }[] = [];
  for (const g of groups) {
    if (g.nodes.some((n) => n.id === node.id)) {
      const siblings = g.nodes.filter((n) => n.id !== node.id);
      if (siblings.length > 0) {
        hits.push({ label: g.label, url: g.url, siblings });
      }
    }
  }
  return hits;
}

/**
 * 「仅看主干」筛选：保留核心问题、洞见、待查缺口、星标重点、核心假说与关键枢纽/矛盾证据，
 * 在 100+ 卡片的大案件中快速提炼主逻辑骨架。
 */
export function selectBackboneSubgraph(
  nodes: BoardNode[],
  edges: BoardEdge[]
): { nodes: BoardNode[]; edges: BoardEdge[] } {
  if (nodes.length <= 12) return { nodes, edges };

  const degree = new Map<string, number>();
  for (const e of edges) {
    degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
    degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
  }

  const keptIds = new Set<string>();
  for (const n of nodes) {
    const deg = degree.get(n.id) ?? 0;
    const conf = n.confidence ?? 0;
    const isCore =
      n.kind === 'question' ||
      n.kind === 'insight' ||
      n.kind === 'gap' ||
      n.starred ||
      n.status === 'contradicted' ||
      (n.kind === 'hypothesis' && (conf >= 0.7 || deg >= 2)) ||
      ((n.kind === 'evidence' || n.kind === 'source') && (deg >= 3 || conf >= 0.9));
    if (isCore) keptIds.add(n.id);
  }

  // 若筛选过于严格导致节点过少，补充按连接度排序的前若干节点
  if (keptIds.size < Math.min(10, nodes.length)) {
    const byDeg = [...nodes].sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0));
    for (const n of byDeg.slice(0, 12)) keptIds.add(n.id);
  }

  const backboneNodes = nodes.filter((n) => keptIds.has(n.id));
  const backboneEdges = edges.filter((e) => keptIds.has(e.source) && keptIds.has(e.target));
  return { nodes: backboneNodes, edges: backboneEdges };
}

export type ConflictCluster = {
  id: string;
  title: string;
  coreIds: string[];
  contextIds: string[];
  allIds: string[];
  contradictEdges: number;
  supportEdges: number;
};

/**
 * 筛选「矛盾子图聚焦」（P6/P9）：
 * 保留所有 status==='contradicted' 的节点、所有 contradicts 边两端的节点，
 * 按连通分量聚类为独立矛盾簇，并提供严格核心子图与 1-hop 上下文子图。
 */
export function selectContradictionSubgraph(
  nodes: BoardNode[],
  edges: BoardEdge[]
): {
  nodes: BoardNode[];
  edges: BoardEdge[];
  coreNodes: BoardNode[];
  coreEdges: BoardEdge[];
  coreCount: number;
  contradictEdgeCount: number;
  clusters: ConflictCluster[];
} {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const coreIds = new Set<string>();
  let contradictEdgeCount = 0;

  for (const n of nodes) {
    if (n.status === 'contradicted') coreIds.add(n.id);
  }
  for (const e of edges) {
    if (e.relation === 'contradicts' && byId.has(e.source) && byId.has(e.target)) {
      contradictEdgeCount++;
      coreIds.add(e.source);
      coreIds.add(e.target);
    }
  }
  if (coreIds.size === 0) {
    return {
      nodes: [],
      edges: [],
      coreNodes: [],
      coreEdges: [],
      coreCount: 0,
      contradictEdgeCount: 0,
      clusters: [],
    };
  }

  // 构建核心节点内部邻接表以划分连通矛盾簇
  const coreAdj = new Map<string, Set<string>>();
  for (const id of coreIds) coreAdj.set(id, new Set());
  for (const e of edges) {
    if (coreIds.has(e.source) && coreIds.has(e.target)) {
      coreAdj.get(e.source)!.add(e.target);
      coreAdj.get(e.target)!.add(e.source);
    }
  }

  // 全图无向邻接表，用于扩展每个簇的 1-hop 上下文
  const fullAdj = new Map<string, Set<string>>();
  for (const e of edges) {
    if (!byId.has(e.source) || !byId.has(e.target)) continue;
    if (!fullAdj.has(e.source)) fullAdj.set(e.source, new Set());
    if (!fullAdj.has(e.target)) fullAdj.set(e.target, new Set());
    fullAdj.get(e.source)!.add(e.target);
    fullAdj.get(e.target)!.add(e.source);
  }

  const visited = new Set<string>();
  const clusters: ConflictCluster[] = [];
  const keptIds = new Set<string>(coreIds);

  const kindRank: Record<BoardNode['kind'], number> = {
    hypothesis: 0,
    question: 1,
    insight: 2,
    topic: 3,
    evidence: 4,
    gap: 5,
    source: 6,
  };

  for (const startId of coreIds) {
    if (visited.has(startId)) continue;
    const compCore: string[] = [];
    const queue = [startId];
    visited.add(startId);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      compCore.push(cur);
      for (const nb of coreAdj.get(cur) ?? []) {
        if (!visited.has(nb)) {
          visited.add(nb);
          queue.push(nb);
        }
      }
    }

    const compCoreSet = new Set(compCore);
    const contextSet = new Set<string>();
    for (const cid of compCore) {
      for (const nb of fullAdj.get(cid) ?? []) {
        keptIds.add(nb);
        if (!compCoreSet.has(nb)) contextSet.add(nb);
      }
    }

    const allSet = new Set<string>([...compCore, ...contextSet]);
    let cEdges = 0;
    let sEdges = 0;
    for (const e of edges) {
      if (allSet.has(e.source) && allSet.has(e.target)) {
        if (e.relation === 'contradicts') cEdges++;
        else if (e.relation === 'supports') sEdges++;
      }
    }

    const anchorNode = compCore
      .map((id) => byId.get(id))
      .filter((n): n is BoardNode => Boolean(n))
      .sort((a, b) => {
        if (kindRank[a.kind] !== kindRank[b.kind]) return kindRank[a.kind] - kindRank[b.kind];
        return (b.confidence ?? 0) - (a.confidence ?? 0);
      })[0];

    clusters.push({
      id: `conflict_${compCore[0]}`,
      title: anchorNode?.title || '矛盾簇',
      coreIds: compCore,
      contextIds: Array.from(contextSet),
      allIds: Array.from(allSet),
      contradictEdges: cEdges,
      supportEdges: sEdges,
    });
  }

  clusters.sort((a, b) => b.contradictEdges - a.contradictEdges || b.coreIds.length - a.coreIds.length);

  return {
    nodes: nodes.filter((n) => keptIds.has(n.id)),
    edges: edges.filter((e) => keptIds.has(e.source) && keptIds.has(e.target)),
    coreNodes: nodes.filter((n) => coreIds.has(n.id)),
    coreEdges: edges.filter((e) => coreIds.has(e.source) && coreIds.has(e.target)),
    coreCount: coreIds.size,
    contradictEdgeCount,
    clusters,
  };
}
