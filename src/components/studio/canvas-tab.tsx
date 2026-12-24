'use client';

// canvas-tab.tsx — 证据墙标签页：类型筛选 / 仅看主干 / 同 PMID 去重提示 / 连线标签 / 一键整理 / 添加线索
import { useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { AlertTriangle, CopyCheck, ExternalLink, FileDown, Flame, GitFork, GitMerge, Loader2, MapPin, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useStudio } from '@/store/studio';
import { NODE_KIND_LABEL, type EdgeRelation, type NodeKind } from '@/lib/types';
import { resolveCitationUrl } from '@/lib/citation';
import { findDuplicateCitations, selectBackboneSubgraph, selectContradictionSubgraph, type ConflictCluster } from '@/lib/dedup';
import { computeSilentBoardPulse } from '@/lib/silent-audit';
import {
  buildHypothesisExecutiveSummary,
  downloadHypothesisFocusedBriefMarkdown,
  traceCausalChain,
} from '@/lib/causal-chain';
import type { BoardLayoutMode } from '@/components/canvas/board-layout';
import {
  buildBriefHtml,
  collectBriefReferenceUrls,
  downloadBriefHtml,
  type BriefCitationMeta,
} from '@/lib/brief-html';
import { downloadBibtex, downloadRis } from '@/lib/citation-export';
import { AddClueDialog } from './add-clue-dialog';
import { BatchActionBar } from './batch-action-bar';
import { BoardHealthDialog } from './board-health-dialog';
import { BATCH_LINK_RELATIONS, type BatchLinkMode } from './batch-link-popover';
import { CanvasToolbar } from './canvas-toolbar';
import { CompareNodesDialog } from './compare-nodes-dialog';
import { EvidenceOutlineView, type EvidenceViewMode } from './evidence-outline-view';
import { KnowledgeImportDialog } from './knowledge-import-dialog';
import { LocalImportDialog } from './local-import-dialog';
import { NodeInspector } from './node-inspector';
import { TagFilterBar } from './tag-filter-bar';

const EvidenceBoard = dynamic(
  () => import('@/components/canvas/evidence-board').then((m) => m.EvidenceBoard),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full w-full items-center justify-center bg-[#d9c7ad]">
        <div className="flex flex-col items-center gap-2 text-stone-600">
          <MapPin size={22} className="animate-bounce" />
          <span className="text-[12px] tracking-wider">正在展开软木板…</span>
        </div>
      </div>
    ),
  }
);



export function CanvasTab() {
  const session = useStudio((s) => s.session);
  const nodes = useStudio((s) => s.nodes);
  const edges = useStudio((s) => s.edges);
  const liveIds = useStudio((s) => s.liveIds);
  const openInspector = useStudio((s) => s.openInspector);
  const causalChainAnchorId = useStudio((s) => s.causalChainAnchorId);
  const setCausalChainAnchorId = useStudio((s) => s.setCausalChainAnchorId);
  const saveLayout = useStudio((s) => s.saveLayout);
  const setAddClue = useStudio((s) => s.setAddClue);
  const mergeNodes = useStudio((s) => s.mergeNodes);
  const mergeBatch = useStudio((s) => s.mergeBatch);
  const batchNodes = useStudio((s) => s.batchNodes);
  const batchCreateEdges = useStudio((s) => s.batchCreateEdges);
  const extendBudget = useStudio((s) => s.extendBudget);
  const [verifyingRefs, setVerifyingRefs] = useState(false);

  const [activeKind, setActiveKind] = useState<NodeKind | null>(null);
  const [backboneOnly, setBackboneOnly] = useState(false);
  const [contradictionsOnly, setContradictionsOnly] = useState(false);
  const [conflictStrictCore, setConflictStrictCore] = useState(false);
  const [activeConflictClusterId, setActiveConflictClusterId] = useState<string | null>(null);
  const [starredOnly, setStarredOnly] = useState(false);
  const [unverifiedOnly, setUnverifiedOnly] = useState(false);
  const [tagPanelOpen, setTagPanelOpen] = useState(false);
  const [tagManageMode, setTagManageMode] = useState(false);
  const [activeTags, setActiveTags] = useState<string[]>([]);
  const [tagMatchMode, setTagMatchMode] = useState<'any' | 'all'>('any');
  const [viewMode, setViewMode] = useState<EvidenceViewMode>('canvas');
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeQuestionId, setActiveQuestionId] = useState<string | null>(null);
  const [focusEdgesOnlyOverride, setFocusEdgesOnlyOverride] = useState<boolean | null>(null);
  const [hiddenEdgeRelations, setHiddenEdgeRelations] = useState<Set<EdgeRelation>>(() => new Set());
  const [showAllLabels, setShowAllLabels] = useState(false);
  const [layoutMode, setLayoutMode] = useState<BoardLayoutMode>('grid');
  const [relayoutTick, setRelayoutTick] = useState(0);
  const [dedupPanelOpen, setDedupPanelOpen] = useState(false);
  const [activeDupKey, setActiveDupKey] = useState<string | null>(null);
  const [mergingKey, setMergingKey] = useState<string | null>(null);
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const [healthOpen, setHealthOpen] = useState(false);
  const [localImportOpen, setLocalImportOpen] = useState(false);
  const [droppedImportFile, setDroppedImportFile] = useState<File | null>(null);
  const [fileDragOver, setFileDragOver] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [causalChainDepth, setCausalChainDepth] = useState<number>(4);
  const [causalChainIsolate, setCausalChainIsolate] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchTagInput, setBatchTagInput] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchLinkOpen, setBatchLinkOpen] = useState(false);
  const [batchLinkRelation, setBatchLinkRelation] = useState<EdgeRelation>('supports');
  const [batchLinkMode, setBatchLinkMode] = useState<BatchLinkMode>('to_target');
  const [batchLinkAnchorId, setBatchLinkAnchorId] = useState('');
  const [batchLinkLabel, setBatchLinkLabel] = useState('');

  const backbone = useMemo(() => selectBackboneSubgraph(nodes, edges), [nodes, edges]);
  const conflicts = useMemo(() => selectContradictionSubgraph(nodes, edges), [nodes, edges]);
  const causalChain = useMemo(
    () => (causalChainAnchorId ? traceCausalChain(causalChainAnchorId, nodes, edges, { maxDepth: causalChainDepth }) : null),
    [causalChainAnchorId, nodes, edges, causalChainDepth]
  );
  const questionSwimlanes = useMemo(() => {
    const qNodes = nodes.filter((n) => n.kind === 'question');
    if (qNodes.length < 2) return [];
    return qNodes.map((q) => {
      const chain = traceCausalChain(q.id, nodes, edges, { maxDepth: 4 });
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
  }, [nodes, edges]);
  const activeQuestionLane = useMemo(
    () => (activeQuestionId ? questionSwimlanes.find((l) => l.question.id === activeQuestionId) ?? null : null),
    [activeQuestionId, questionSwimlanes]
  );

  const baseNodes = causalChain && causalChainIsolate
    ? causalChain.chainNodes
    : activeQuestionLane?.chain
      ? activeQuestionLane.chain.chainNodes
      : contradictionsOnly
        ? conflictStrictCore
          ? conflicts.coreNodes
          : conflicts.nodes
        : backboneOnly
          ? backbone.nodes
          : nodes;
  const baseEdges = causalChain && causalChainIsolate
    ? causalChain.chainEdges
    : activeQuestionLane?.chain
      ? activeQuestionLane.chain.chainEdges
      : contradictionsOnly
        ? conflictStrictCore
          ? conflicts.coreEdges
          : conflicts.edges
        : backboneOnly
          ? backbone.edges
          : edges;

  const starredCount = useMemo(() => baseNodes.filter((n) => n.starred).length, [baseNodes]);
  const unverifiedNodes = useMemo(
    () => nodes.filter((n) => Array.isArray(n.tags) && n.tags.includes('unverified-ref')),
    [nodes]
  );
  const unverifiedCountInBase = useMemo(
    () => baseNodes.filter((n) => Array.isArray(n.tags) && n.tags.includes('unverified-ref')).length,
    [baseNodes]
  );

  const tagStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of baseNodes) {
      for (const raw of n.tags || []) {
        const t = raw.trim();
        if (!t) continue;
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }, [baseNodes]);

  const validActiveTags = useMemo(() => {
    if (activeTags.length === 0) return activeTags;
    const available = new Set(tagStats.map((t) => t.tag));
    return activeTags.filter((t) => available.has(t));
  }, [activeTags, tagStats]);

  const trimmedSearch = searchQuery.trim().toLowerCase();
  const hasSubFilter = Boolean(trimmedSearch || starredOnly || unverifiedOnly || validActiveTags.length > 0);
  const isFilteredView = Boolean((causalChain && causalChainIsolate) || activeQuestionLane || backboneOnly || contradictionsOnly || hasSubFilter);

  const { displayNodes, displayEdges } = useMemo(() => {
    if (!hasSubFilter) return { displayNodes: baseNodes, displayEdges: baseEdges };
    const matched = baseNodes.filter((n) => {
      if (starredOnly && !n.starred) return false;
      if (unverifiedOnly && !(Array.isArray(n.tags) && n.tags.includes('unverified-ref'))) return false;
      if (validActiveTags.length > 0) {
        const nodeTagSet = new Set((n.tags || []).map((t) => t.trim()));
        const tagOk =
          tagMatchMode === 'all'
            ? validActiveTags.every((t) => nodeTagSet.has(t))
            : validActiveTags.some((t) => nodeTagSet.has(t));
        if (!tagOk) return false;
      }
      if (trimmedSearch) {
        const hay = `${n.title} ${n.content} ${n.sourceRef ?? ''} ${n.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(trimmedSearch)) return false;
      }
      return true;
    });
    const ids = new Set(matched.map((n) => n.id));
    return {
      displayNodes: matched,
      displayEdges: baseEdges.filter((e) => ids.has(e.source) && ids.has(e.target)),
    };
  }, [baseNodes, baseEdges, hasSubFilter, starredOnly, unverifiedOnly, validActiveTags, tagMatchMode, trimmedSearch]);

  const { groups: dupGroups, duplicateNodeIds } = useMemo(
    () => findDuplicateCitations(displayNodes),
    [displayNodes]
  );
  const silentPulse = useMemo(
    () =>
      computeSilentBoardPulse(nodes, edges, {
        dupGroupsCount: dupGroups.length,
        unverifiedCount: unverifiedNodes.length,
      }),
    [nodes, edges, dupGroups.length, unverifiedNodes.length]
  );

  const highlightIds = useMemo(() => {
    if (causalChain && !causalChainIsolate) {
      return causalChain.chainNodeIds;
    }
    if (activeDupKey) {
      if (activeDupKey === '__all__') return duplicateNodeIds;
      const g = dupGroups.find((x) => x.key === activeDupKey);
      return g ? new Set(g.nodes.map((n) => n.id)) : null;
    }
    if (contradictionsOnly && activeConflictClusterId) {
      const cluster = conflicts.clusters.find((c) => c.id === activeConflictClusterId);
      if (cluster) return new Set(conflictStrictCore ? cluster.coreIds : cluster.allIds);
    }
    return null;
  }, [causalChain, causalChainIsolate, activeDupKey, dupGroups, duplicateNodeIds, contradictionsOnly, activeConflictClusterId, conflicts.clusters, conflictStrictCore]);

  const kindCounts = useMemo(() => {
    const map: Partial<Record<NodeKind, number>> = {};
    for (const n of displayNodes) map[n.kind] = (map[n.kind] ?? 0) + 1;
    return map;
  }, [displayNodes]);

  const validSelectedIds = useMemo(() => {
    if (selectedIds.size === 0) return selectedIds;
    const existing = new Set(nodes.map((n) => n.id));
    const next = new Set<string>();
    for (const id of selectedIds) {
      if (existing.has(id)) next.add(id);
    }
    return next;
  }, [nodes, selectedIds]);

  const selectedNodesList = useMemo(() => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const list = [];
    for (const id of validSelectedIds) {
      const n = byId.get(id);
      if (n) list.push(n);
    }
    return list;
  }, [nodes, validSelectedIds]);

  const effectiveLinkMode: BatchLinkMode = useMemo(() => {
    if (selectedNodesList.length < 3 && (batchLinkMode === 'chain' || batchLinkMode === 'pairwise')) {
      return 'to_target';
    }
    if (selectedNodesList.length > 10 && batchLinkMode === 'pairwise') {
      return 'to_target';
    }
    return batchLinkMode;
  }, [batchLinkMode, selectedNodesList.length]);

  const effectiveAnchorId = useMemo(() => {
    if (selectedNodesList.length === 0) return '';
    if (batchLinkAnchorId && validSelectedIds.has(batchLinkAnchorId)) return batchLinkAnchorId;
    if (effectiveLinkMode === 'to_target') {
      if (selectedNodesList.length === 2) return selectedNodesList[1].id;
      const preferred = selectedNodesList.find(
        (n) => n.kind === 'hypothesis' || n.kind === 'question' || n.kind === 'insight'
      );
      return preferred?.id ?? selectedNodesList[selectedNodesList.length - 1].id;
    }
    return selectedNodesList[0].id;
  }, [batchLinkAnchorId, effectiveLinkMode, selectedNodesList, validSelectedIds]);

  const plannedBatchEdges = useMemo(() => {
    if (selectedNodesList.length < 2) return { toCreate: [] as { source: string; target: string; relation: EdgeRelation; label?: string }[], duplicateCount: 0 };
    const label = batchLinkLabel.trim().slice(0, 40) || undefined;
    const pairs: [string, string][] = [];
    if (effectiveLinkMode === 'to_target' && effectiveAnchorId) {
      for (const n of selectedNodesList) {
        if (n.id !== effectiveAnchorId) pairs.push([n.id, effectiveAnchorId]);
      }
    } else if (effectiveLinkMode === 'from_source' && effectiveAnchorId) {
      for (const n of selectedNodesList) {
        if (n.id !== effectiveAnchorId) pairs.push([effectiveAnchorId, n.id]);
      }
    } else if (effectiveLinkMode === 'chain') {
      for (let i = 0; i < selectedNodesList.length - 1; i++) {
        pairs.push([selectedNodesList[i].id, selectedNodesList[i + 1].id]);
      }
    } else if (effectiveLinkMode === 'pairwise') {
      for (let i = 0; i < selectedNodesList.length; i++) {
        for (let j = i + 1; j < selectedNodesList.length; j++) {
          pairs.push([selectedNodesList[i].id, selectedNodesList[j].id]);
        }
      }
    }
    const existingKeys = new Set(edges.map((e) => `${e.source}|${e.target}|${e.relation}`));
    const toCreate: { source: string; target: string; relation: EdgeRelation; label?: string }[] = [];
    let duplicateCount = 0;
    for (const [source, target] of pairs) {
      if (existingKeys.has(`${source}|${target}|${batchLinkRelation}`)) {
        duplicateCount++;
      } else {
        toCreate.push({ source, target, relation: batchLinkRelation, label });
      }
    }
    return { toCreate, duplicateCount };
  }, [batchLinkLabel, batchLinkRelation, edges, effectiveAnchorId, effectiveLinkMode, selectedNodesList]);

  function toggleSelectMode() {
    setSelectMode((prev) => {
      const next = !prev;
      if (next) {
        openInspector(null);
      } else {
        setSelectedIds(new Set());
        setBatchTagInput('');
        setBatchLinkOpen(false);
        setBatchLinkLabel('');
      }
      return next;
    });
  }

  const handleToggleSelect = useCallback((nodeId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }, []);

  const handleSelectBatch = useCallback((nodeIds: string[], selected: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of nodeIds) {
        if (selected) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);

  const handleLocateOnCanvas = useCallback(
    (nodeId: string) => {
      setViewMode('canvas');
      setFocusNodeId(nodeId);
      setFocusTick((t) => t + 1);
      openInspector(nodeId);
    },
    [openInspector]
  );

  const handleToggleStarSingle = useCallback(
    async (node: { id: string; starred: boolean }) => {
      if (batchBusy) return;
      setBatchBusy(true);
      try {
        await batchNodes([node.id], { action: 'star', starred: !node.starred });
      } catch (e) {
        toast.error(`切换星标失败：${e instanceof Error ? e.message : String(e)}`);
      } finally {
        setBatchBusy(false);
      }
    },
    [batchBusy, batchNodes]
  );

  const handleBoxSelect = useCallback((hitIds: string[]) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of hitIds) next.add(id);
      return next;
    });
    toast.success(`框选新增命中 ${hitIds.length} 张卡片`);
  }, []);

  function handleSelectAllVisible() {
    const target = activeKind ? displayNodes.filter((n) => n.kind === activeKind) : displayNodes;
    setSelectedIds(new Set(target.map((n) => n.id)));
  }

  function handleInvertSelection() {
    const target = activeKind ? displayNodes.filter((n) => n.kind === activeKind) : displayNodes;
    const next = new Set<string>();
    for (const n of target) {
      if (!validSelectedIds.has(n.id)) next.add(n.id);
    }
    setSelectedIds(next);
  }

  async function handleBatchStar(starred: boolean) {
    const ids = Array.from(validSelectedIds);
    if (!ids.length || batchBusy) return;
    setBatchBusy(true);
    try {
      const affected = await batchNodes(ids, { action: 'star', starred });
      toast.success(starred ? `已批量收藏 ${affected} 张卡片` : `已取消收藏 ${affected} 张卡片`);
    } catch (e) {
      toast.error(`批量收藏失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleBatchAddTags() {
    const ids = Array.from(validSelectedIds);
    const tags = batchTagInput
      .split(/[,，、\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (!ids.length || !tags.length || batchBusy) return;
    setBatchBusy(true);
    try {
      const affected = await batchNodes(ids, { action: 'add_tags', tags });
      setBatchTagInput('');
      toast.success(`已为 ${affected} 张卡片添加标签：${tags.join('、')}`);
    } catch (e) {
      toast.error(`批量打标签失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleBatchRemoveTags() {
    const ids = Array.from(validSelectedIds);
    const tags = batchTagInput
      .split(/[,，、\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (!ids.length || !tags.length || batchBusy) return;
    setBatchBusy(true);
    try {
      const affected = await batchNodes(ids, { action: 'remove_tags', tags });
      setBatchTagInput('');
      toast.success(affected > 0 ? `已从 ${affected} 张卡片移除标签：${tags.join('、')}` : '选中卡片不包含这些标签');
    } catch (e) {
      toast.error(`批量移除标签失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleRenameTagGlobal(fromTag: string) {
    if (batchBusy) return;
    const raw = window.prompt(`将标签「#${fromTag}」重命名为：`, fromTag);
    if (raw === null) return;
    const toTag = raw.trim().slice(0, 24);
    if (!toTag || toTag === fromTag) return;
    const targetIds = nodes
      .filter((n) => (n.tags || []).some((t) => t.trim() === fromTag))
      .map((n) => n.id);
    if (!targetIds.length) return;
    setBatchBusy(true);
    try {
      const affected = await batchNodes(targetIds, { action: 'rename_tag', fromTag, toTag });
      setActiveTags((prev) =>
        Array.from(new Set(prev.map((t) => (t === fromTag ? toTag : t))))
      );
      toast.success(`已将标签 #${fromTag} 重命名为 #${toTag}（更新 ${affected} 张卡片）`);
    } catch (e) {
      toast.error(`重命名标签失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleDeleteTagGlobal(tag: string) {
    if (batchBusy) return;
    const targetIds = nodes
      .filter((n) => (n.tags || []).some((t) => t.trim() === tag))
      .map((n) => n.id);
    if (!targetIds.length) return;
    if (!confirm(`确认从当前会话的 ${targetIds.length} 张卡片中永久删除标签「#${tag}」？`)) return;
    setBatchBusy(true);
    try {
      const affected = await batchNodes(targetIds, { action: 'remove_tags', tags: [tag] });
      setActiveTags((prev) => prev.filter((t) => t !== tag));
      toast.success(`已从 ${affected} 张卡片中删除标签 #${tag}`);
    } catch (e) {
      toast.error(`删除标签失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  }

  const handleBatchDelete = useCallback(async () => {
    const ids = Array.from(validSelectedIds);
    if (!ids.length || batchBusy) return;
    if (!confirm(`确认批量删除已选中的 ${ids.length} 张证据卡片及其关联连线？此操作不可撤销。`)) return;
    setBatchBusy(true);
    try {
      const affected = await batchNodes(ids, { action: 'delete' });
      setSelectedIds(new Set());
      toast.success(`已批量删除 ${affected} 张卡片`);
    } catch (e) {
      toast.error(`批量删除失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  }, [validSelectedIds, batchBusy, batchNodes]);

  async function handleBatchMerge() {
    const ids = Array.from(validSelectedIds);
    if (ids.length < 2 || batchBusy) return;
    if (!confirm(`确认将已选中的 ${ids.length} 张卡片合并为 1 张综合卡？系统将优先保留星标或高置信度卡为主卡，其余要点归入详情并自动重连去重全部上下游关系边。`)) return;
    setBatchBusy(true);
    try {
      const res = await mergeNodes(ids);
      if (res) {
        setSelectedIds(new Set([res.mergedNode.id]));
        toast.success(`已合并 ${ids.length} 张卡片 → 「${res.mergedNode.title}」（重连 ${res.rewiredEdges} 条关系）`);
      }
    } catch (e) {
      toast.error(`合并选中卡片失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  }

  async function resolveSelectedCitationMeta(urls: string[]): Promise<Record<string, BriefCitationMeta>> {
    if (urls.length === 0) return {};
    try {
      const r = await fetch('/api/citations/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls }),
      });
      if (!r.ok) return {};
      const data = (await r.json()) as { meta?: Record<string, BriefCitationMeta> };
      return data?.meta ?? {};
    } catch {
      return {};
    }
  }

  async function handleExportSelectedBrief() {
    if (!session || validSelectedIds.size === 0 || batchBusy) return;
    const selectedNodes = nodes.filter((n) => validSelectedIds.has(n.id));
    if (!selectedNodes.length) return;
    const selectedEdges = edges.filter(
      (e) => validSelectedIds.has(e.source) && validSelectedIds.has(e.target)
    );
    const briefTitle = `${session.title}（精选 ${selectedNodes.length} 卡）`;
    const baseInput = {
      session: { ...session, title: briefTitle },
      narrative: '',
      questions: [],
      nodes: selectedNodes,
      edges: selectedEdges,
      directions: null,
      stats: null,
    };
    setBatchBusy(true);
    try {
      const refUrls = collectBriefReferenceUrls(baseInput);
      const citationMeta = await resolveSelectedCitationMeta(refUrls);
      const html = buildBriefHtml({ ...baseInput, citationMeta });
      downloadBriefHtml(briefTitle, html);
      toast.success(`已导出精选 HTML 简报（${selectedNodes.length} 张卡片 · ${refUrls.length} 条引文）`);
    } catch (e) {
      toast.error(`导出精选简报失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleExportSelectedCitations(format: 'ris' | 'bibtex') {
    if (!session || validSelectedIds.size === 0 || batchBusy) return;
    const selectedNodes = nodes.filter((n) => validSelectedIds.has(n.id));
    if (!selectedNodes.length) return;
    const refUrls = collectBriefReferenceUrls({
      session,
      narrative: '',
      questions: [],
      nodes: selectedNodes,
      edges: [],
      directions: null,
      stats: null,
    });
    if (refUrls.length === 0) {
      toast.info('选中的卡片中暂未检测到可导出的文献引用（PMID / PMC / DOI / PDB / UniProt / EMDB / ChEMBL）');
      return;
    }
    setBatchBusy(true);
    try {
      const citationMeta = await resolveSelectedCitationMeta(refUrls);
      const title = `${session.title}-精选${selectedNodes.length}卡`;
      if (format === 'ris') {
        downloadRis(title, refUrls, citationMeta);
        toast.success(`已导出精选 EndNote 文献库（${refUrls.length} 条 .ris）`);
      } else {
        downloadBibtex(title, refUrls, citationMeta);
        toast.success(`已导出精选 BibTeX 文献库（${refUrls.length} 条 .bib）`);
      }
    } catch (e) {
      toast.error(`导出 ${format === 'ris' ? 'RIS' : 'BibTeX'} 失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleDeepDiveSelected() {
    if (!session || validSelectedIds.size === 0 || batchBusy) return;
    const selectedNodes = nodes.filter((n) => validSelectedIds.has(n.id));
    if (!selectedNodes.length) return;
    const items = selectedNodes
      .slice(0, 8)
      .map(
        (n, idx) =>
          `${idx + 1}. [${NODE_KIND_LABEL[n.kind]}] ${n.title}${n.sourceRef ? ` (${n.sourceRef})` : ''}：${n.content.slice(0, 56)}`
      );
    const focus = `请围绕以下 ${selectedNodes.length} 张重点卡片展开定向深挖，补齐关键缺失证据、核验争议并推进可执行验证方案：\n${items.join('\n')}`.slice(0, 1100);
    setBatchBusy(true);
    try {
      const res = await extendBudget({ addSteps: 20, addMinutes: 10, focus, strategy: 'deep_dive' });
      setSelectMode(false);
      setSelectedIds(new Set());
      setBatchLinkOpen(false);
      toast.success(
        res?.mode === 'extended_live'
          ? `已追加 +20 步并将选中的 ${selectedNodes.length} 张卡片注入当前调查焦点`
          : `已围绕选中的 ${selectedNodes.length} 张卡片发起定向深挖（+20 步）`
      );
    } catch (e) {
      toast.error(`发起定向深挖失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleCriticSelected() {
    if (!session || validSelectedIds.size === 0 || batchBusy) return;
    const selectedNodes = selectedNodesList.slice(0, 8);
    if (!selectedNodes.length) return;
    const items = selectedNodes.map(
      (n, idx) =>
        `${idx + 1}. [${NODE_KIND_LABEL[n.kind]}] ${n.title} (id=${n.id}${n.sourceRef ? `, ${n.sourceRef}` : ''})：${n.content.slice(0, 72)}`
    );
    const focus = [
      `【红队质疑复核（Critic Pass）】请切换至严格审稿人/红队视角，专门对以下 ${selectedNodesList.length} 张选定卡片开展反证检索与压力测试：`,
      ...items,
      '执行要求：',
      '1. 优先检索与上述结论相矛盾的反面文献、阴性/不可复现结果、物种差异、体外向体内外推局限、结构分辨率/构象伪影或统计效力不足；',
      '2. 将核实到的反证或关键局限沉淀为新的 evidence / gap 卡片（附真实可查的 PMID / DOI / PDB / NCT 等出处），并用 contradicts 关系边连接至被质疑卡片；',
      '3. 若某张假说或结论已被强反证削弱，明确标注其成立边界与需补做的关键对照实验。',
    ]
      .join('\n')
      .slice(0, 1150);
    setBatchBusy(true);
    try {
      const res = await extendBudget({ addSteps: 20, addMinutes: 10, focus, strategy: 'critic' });
      setSelectMode(false);
      setSelectedIds(new Set());
      setBatchLinkOpen(false);
      toast.success(
        res?.mode === 'extended_live'
          ? `已追加 +20 步并将选中的 ${selectedNodesList.length} 张卡片注入红队质疑复核（专查反证与局限）`
          : `已围绕选中的 ${selectedNodesList.length} 张卡片启动红队质疑复核（+20 步 · 专查反证与局限）`
      );
    } catch (e) {
      toast.error(`发起红队复核失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleBatchCreateEdges() {
    if (batchBusy || plannedBatchEdges.toCreate.length === 0) return;
    setBatchBusy(true);
    try {
      const res = await batchCreateEdges(plannedBatchEdges.toCreate);
      const relLabel = BATCH_LINK_RELATIONS.find((r) => r.value === batchLinkRelation)?.label ?? batchLinkRelation;
      if (res && res.count > 0) {
        toast.success(
          res.skipped > 0
            ? `已批量建立 ${res.count} 条「${relLabel}」关系边（跳过 ${res.skipped} 条已存在）`
            : `已批量建立 ${res.count} 条「${relLabel}」关系边`
        );
        setBatchLinkLabel('');
        setBatchLinkOpen(false);
      } else {
        toast.info('所选卡片之间对应的关系边均已存在');
      }
    } catch (e) {
      toast.error(`批量建立关系边失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleVerifyUnverifiedRefs() {
    if (verifyingRefs || unverifiedNodes.length === 0) return;
    setVerifyingRefs(true);
    try {
      const urlByNode = new Map<string, string>();
      const uniqueUrls = new Set<string>();
      for (const n of unverifiedNodes) {
        const u = resolveCitationUrl(n.sourceRef, n.sourceUrl);
        if (u) {
          urlByNode.set(n.id, u);
          uniqueUrls.add(u);
        }
      }
      const meta = await resolveSelectedCitationMeta(Array.from(uniqueUrls));
      const verifiedIds: string[] = [];
      for (const n of unverifiedNodes) {
        const u = urlByNode.get(n.id);
        if (u && meta[u]?.title) {
          verifiedIds.push(n.id);
        }
      }
      const remaining = unverifiedNodes.length - verifiedIds.length;
      if (verifiedIds.length > 0) {
        await batchNodes(verifiedIds, { action: 'remove_tags', tags: ['unverified-ref'] });
        if (remaining === 0) setUnverifiedOnly(false);
        toast.success(
          remaining > 0
            ? `已核验通过 ${verifiedIds.length} 张卡片（已移除待核实标记），仍有 ${remaining} 张未能自动查证`
            : `全部 ${verifiedIds.length} 张待核实引文卡片均已核验通过`
        );
      } else {
        toast.info(`未能自动查证这 ${unverifiedNodes.length} 张待核实卡片的文献记录，建议在右侧抽屉核对或质疑复核`);
      }
    } catch (e) {
      toast.error(`批量核验引文失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setVerifyingRefs(false);
    }
  }

  // 多选模式全局快捷键：Esc 退出多选，Delete/Backspace 批量删除选中卡片（输入框聚焦时自动忽略删除键）
  useEffect(() => {
    if (!selectMode || knowledgeOpen || compareOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const inInput =
        el?.tagName === 'INPUT' ||
        el?.tagName === 'TEXTAREA' ||
        el?.tagName === 'SELECT' ||
        el?.isContentEditable === true;

      if (e.key === 'Escape') {
        e.preventDefault();
        if (batchLinkOpen) {
          setBatchLinkOpen(false);
          return;
        }
        setSelectMode(false);
        setSelectedIds(new Set());
        setBatchTagInput('');
        setBatchLinkOpen(false);
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && !inInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (validSelectedIds.size > 0 && !batchBusy) {
          e.preventDefault();
          void handleBatchDelete();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectMode, knowledgeOpen, compareOpen, batchLinkOpen, validSelectedIds.size, batchBusy, handleBatchDelete]);

  function handleRelayout() {
    setLayoutMode('grid');
    setRelayoutTick((t) => t + 1);
    toast.success('已按防重叠均衡多列重新排布证据墙');
  }

  function handleCausalLayout() {
    setLayoutMode('causal');
    setRelayoutTick((t) => t + 1);
    toast.success(
      isFilteredView
        ? '已按「问题 → 假说/洞见 → 证据 → 文献源」因果层级排布当前视图'
        : '已按「问题 → 假说/洞见 → 证据 → 文献源」因果层级自动排布并保存坐标'
    );
  }

  function handleToggleBackbone() {
    setBackboneOnly((prev) => {
      const next = !prev;
      if (next) {
        setContradictionsOnly(false);
        setActiveConflictClusterId(null);
      }
      setActiveDupKey(null);
      setRelayoutTick((t) => t + 1);
      toast.success(
        next
          ? `已切换为「主干视图」（聚焦 ${backbone.nodes.length}/${nodes.length} 张核心卡片）`
          : `已恢复全部 ${nodes.length} 张证据卡片`
      );
      return next;
    });
  }

  function handleToggleContradictions() {
    setContradictionsOnly((prev) => {
      const next = !prev;
      if (next) setBackboneOnly(false);
      setActiveConflictClusterId(null);
      setActiveDupKey(null);
      setRelayoutTick((t) => t + 1);
      toast.success(
        next
          ? `已进入「矛盾子图聚焦」（${conflicts.clusters.length} 组冲突簇，${conflicts.coreCount} 张核心争议卡）`
          : `已恢复全部 ${nodes.length} 张证据卡片`
      );
      return next;
    });
  }

  async function handleArbitrateConflictCluster(cluster: ConflictCluster) {
    if (!session || batchBusy) return;
    const clusterNodes = nodes.filter((n) => cluster.coreIds.includes(n.id));
    const summary = clusterNodes
      .slice(0, 6)
      .map((n, i) => `${i + 1}. [${NODE_KIND_LABEL[n.kind]}] ${n.title}${n.sourceRef ? ` (${n.sourceRef})` : ''}`)
      .join('；');
    const focus = `【矛盾簇红队仲裁】针对当前争议焦点「${cluster.title}」涉及的 ${cluster.coreIds.length} 张核心争议卡片（${cluster.contradictEdges} 条反驳线索）：${summary}。请专门检索第三方独立复现、方法学差异、样本/物种/构象条件差异，厘清正反结论分歧的边界条件并给出可验证的裁决依据。`;
    setBatchBusy(true);
    try {
      const res = await extendBudget({ addSteps: 14, addMinutes: 6, focus: focus.slice(0, 1180), strategy: 'critic' });
      if (res?.mode === 'extended_live') {
        toast.success(`已将「${cluster.title}」矛盾仲裁指令插入当前运行队列`);
      } else if (res) {
        toast.success(`已围绕「${cluster.title}」启动红队矛盾仲裁调查`);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '启动矛盾仲裁失败');
    } finally {
      setBatchBusy(false);
    }
  }

  function handleToggleStarredOnly() {
    setStarredOnly((prev) => {
      const next = !prev;
      setActiveDupKey(null);
      setRelayoutTick((t) => t + 1);
      return next;
    });
  }

  function handleToggleUnverifiedOnly() {
    setUnverifiedOnly((prev) => {
      const next = !prev;
      setActiveDupKey(null);
      setRelayoutTick((t) => t + 1);
      return next;
    });
  }

  const handleToggleTag = useCallback((tag: string) => {
    setActiveTags((prev) => {
      const adding = !prev.includes(tag);
      if (adding) setTagPanelOpen(true);
      return adding ? [...prev, tag] : prev.filter((t) => t !== tag);
    });
    setActiveDupKey(null);
    setRelayoutTick((t) => t + 1);
  }, []);

  const effectiveFocusEdgesOnly = focusEdgesOnlyOverride ?? (displayEdges.length >= 40);

  const handleToggleEdgeRelation = useCallback((rel: EdgeRelation) => {
    setHiddenEdgeRelations((prev) => {
      const next = new Set(prev);
      if (next.has(rel)) next.delete(rel);
      else next.add(rel);
      return next;
    });
  }, []);

  function handleResetFilters() {
    setSearchQuery('');
    setStarredOnly(false);
    setUnverifiedOnly(false);
    setActiveTags([]);
    setActiveKind(null);
    setActiveDupKey(null);
    setActiveQuestionId(null);
    setHiddenEdgeRelations(new Set());
    setBackboneOnly(false);
    setContradictionsOnly(false);
    setConflictStrictCore(false);
    setActiveConflictClusterId(null);
    setRelayoutTick((t) => t + 1);
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 画布工具条 */}
      <CanvasToolbar
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        totalNodesCount={nodes.length}
        totalEdgesCount={edges.length}
        displayNodesCount={displayNodes.length}
        displayEdgesCount={displayEdges.length}
        hasSubFilter={hasSubFilter}
        contradictionsOnly={contradictionsOnly}
        backboneOnly={backboneOnly}
        onResetFilters={handleResetFilters}
        activeKind={activeKind}
        activeDupKey={activeDupKey}
        kindCounts={kindCounts}
        onSelectKind={(k) => {
          setActiveDupKey(null);
          setActiveKind(k);
        }}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        starredCount={starredCount}
        starredOnly={starredOnly}
        onToggleStarredOnly={handleToggleStarredOnly}
        tagStatsCount={tagStats.length}
        activeTagsCount={validActiveTags.length}
        tagPanelOpen={tagPanelOpen}
        onToggleTagPanel={() => setTagPanelOpen((v) => !v)}
        conflictsCoreCount={conflicts.coreCount}
        conflictsClusterCount={conflicts.clusters.length}
        onToggleContradictions={handleToggleContradictions}
        onToggleBackbone={handleToggleBackbone}
        dupGroupsCount={dupGroups.length}
        dedupPanelOpen={dedupPanelOpen}
        onToggleDedupPanel={() => setDedupPanelOpen((v) => !v)}
        unverifiedNodesCount={unverifiedNodes.length}
        unverifiedCountInBase={unverifiedCountInBase}
        unverifiedOnly={unverifiedOnly}
        onToggleUnverifiedOnly={handleToggleUnverifiedOnly}
        verifyingRefs={verifyingRefs}
        onVerifyUnverifiedRefs={() => void handleVerifyUnverifiedRefs()}
        focusEdgesOnly={effectiveFocusEdgesOnly}
        onToggleFocusEdgesOnly={() => setFocusEdgesOnlyOverride(!effectiveFocusEdgesOnly)}
        showAllLabels={showAllLabels}
        onToggleShowAllLabels={() => setShowAllLabels((v) => !v)}
        layoutMode={layoutMode}
        onRelayout={handleRelayout}
        onCausalLayout={handleCausalLayout}
        selectMode={selectMode}
        selectedCount={validSelectedIds.size}
        onToggleSelectMode={toggleSelectMode}
        silentPulse={silentPulse}
        onOpenHealthCheck={() => setHealthOpen(true)}
        onOpenKnowledge={() => setKnowledgeOpen(true)}
        onOpenLocalImport={() => setLocalImportOpen(true)}
        onOpenAddClue={() => setAddClue(true)}
      />

      {/* 核心问题泳道聚焦栏：一键切入单个核心问题的独立论证子画布，彻底消除跨问题连线交叉 */}
      {questionSwimlanes.length >= 2 && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-amber-300/60 bg-[#fdf8ed]/95 px-3 py-1.5 text-[11.5px] dark:border-amber-900/50 dark:bg-[#1c1813]/95">
          <span className="shrink-0 font-semibold text-amber-900/85 dark:text-amber-300/90">
            问题泳道
          </span>
          <button
            type="button"
            onClick={() => {
              setActiveQuestionId(null);
              setRelayoutTick((t) => t + 1);
            }}
            className={cn(
              'rounded-full border px-2 py-0.5 text-[11px] transition-colors',
              activeQuestionId === null
                ? 'border-amber-700 bg-amber-700 font-medium text-amber-50'
                : 'border-amber-300/80 bg-white/85 text-amber-950 hover:bg-amber-100/80 dark:border-amber-800/70 dark:bg-stone-900/70 dark:text-amber-200'
            )}
          >
            全部问题 ({questionSwimlanes.length})
          </button>
          {questionSwimlanes.map((lane, idx) => {
            const active = activeQuestionId === lane.question.id;
            return (
              <button
                key={lane.question.id}
                type="button"
                onClick={() => {
                  setActiveQuestionId(active ? null : lane.question.id);
                  setRelayoutTick((t) => t + 1);
                }}
                className={cn(
                  'inline-flex max-w-[230px] items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors',
                  active
                    ? 'border-amber-700 bg-amber-700 font-medium text-amber-50 shadow-2xs'
                    : 'border-amber-300/80 bg-white/85 text-stone-800 hover:border-amber-500 hover:bg-amber-50 dark:border-amber-800/70 dark:bg-stone-900/70 dark:text-stone-200'
                )}
                title={`${lane.question.title}（关联 ${lane.count} 张卡片${lane.conflictCount > 0 ? ` · 含 ${lane.conflictCount} 处冲突信号` : ''}）`}
              >
                <span className={cn('shrink-0 font-mono text-[10px] font-bold', active ? 'text-amber-100' : 'text-amber-700 dark:text-amber-400')}>
                  Q{idx + 1}
                </span>
                <span className="truncate">{lane.question.title}</span>
                <span className={cn('shrink-0 rounded-full px-1 text-[9.5px] tabular-nums', active ? 'bg-amber-50/20 text-amber-50' : 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300')}>
                  {lane.count}
                </span>
                {lane.conflictCount > 0 && (
                  <span
                    className={cn(
                      'inline-flex shrink-0 items-center gap-0.5 rounded-full px-1 text-[9.5px] font-semibold tabular-nums',
                      active
                        ? 'bg-rose-400/35 text-rose-50'
                        : 'bg-rose-100 text-rose-700 dark:bg-rose-950/80 dark:text-rose-300'
                    )}
                    title={`该核心问题子图包含 ${lane.conflictCount} 处反驳/争议信号`}
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
                    {lane.conflictCount}
                  </span>
                )}
              </button>
            );
          })}
          {hiddenEdgeRelations.size > 0 && (
            <button
              type="button"
              onClick={() => setHiddenEdgeRelations(new Set())}
              className="ml-auto rounded-full border border-stone-300 bg-white/80 px-2 py-0.5 text-[10.5px] text-stone-600 hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300"
            >
              恢复隐藏的 {hiddenEdgeRelations.size} 类连线
            </button>
          )}
        </div>
      )}

      {/* 标签快速筛选展开栏 */}
      {(tagPanelOpen || validActiveTags.length > 0) && tagStats.length > 0 && (
        <TagFilterBar
          tagStats={tagStats}
          activeTags={validActiveTags}
          tagManageMode={tagManageMode}
          tagMatchMode={tagMatchMode}
          batchBusy={batchBusy}
          onToggleTag={handleToggleTag}
          onRenameTagGlobal={(tag) => void handleRenameTagGlobal(tag)}
          onDeleteTagGlobal={(tag) => void handleDeleteTagGlobal(tag)}
          onToggleManageMode={() => setTagManageMode((v) => !v)}
          onToggleMatchMode={() => setTagMatchMode((m) => (m === 'any' ? 'all' : 'any'))}
          onClearTags={() => {
            setActiveTags([]);
            setRelayoutTick((t) => t + 1);
          }}
          onClose={() => {
            setTagManageMode(false);
            setTagPanelOpen(false);
          }}
        />
      )}

      {/* 矛盾子图聚焦控制条（按冲突簇定位 + 核心/上下文切换 + 红队仲裁） */}
      {contradictionsOnly && conflicts.coreCount > 0 && (
        <div className="border-b border-rose-300/80 bg-rose-50/90 px-3.5 py-2 text-[11.5px] shadow-xs dark:border-rose-900/70 dark:bg-rose-950/35">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 text-rose-950 dark:text-rose-200">
              <AlertTriangle size={13} className="shrink-0 text-rose-700 dark:text-rose-400" />
              <span className="font-semibold">矛盾子图聚焦</span>
              <span className="text-rose-800/80 dark:text-rose-300/80">
                {conflicts.clusters.length} 组冲突簇 · {conflicts.contradictEdgeCount} 条反驳线索 · {conflicts.coreCount} 张核心争议卡
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setConflictStrictCore((v) => !v);
                  setRelayoutTick((t) => t + 1);
                }}
                className={cn(
                  'rounded border px-2 py-0.5 text-[10.5px] font-medium transition-colors',
                  conflictStrictCore
                    ? 'border-rose-700 bg-rose-700 text-rose-50'
                    : 'border-rose-300 bg-white/80 text-rose-900 hover:bg-rose-100 dark:border-rose-800 dark:bg-stone-900/70 dark:text-rose-200'
                )}
                title="切换是否隐藏 1-hop 上下文节点，仅保留被证伪与反驳边直接相连的核心卡片"
              >
                {conflictStrictCore ? '当前：仅核心争议' : '当前：含 1-hop 上下文'}
              </button>
              {(() => {
                const targetCluster =
                  (activeConflictClusterId && conflicts.clusters.find((c) => c.id === activeConflictClusterId)) ||
                  conflicts.clusters[0];
                if (!targetCluster || !session) return null;
                return (
                  <button
                    type="button"
                    disabled={batchBusy}
                    onClick={() => void handleArbitrateConflictCluster(targetCluster)}
                    className="inline-flex items-center gap-1 rounded border border-rose-600/60 bg-rose-600 px-2 py-0.5 text-[10.5px] font-medium text-rose-50 hover:bg-rose-700 disabled:opacity-50"
                    title={`围绕「${targetCluster.title}」发起红队仲裁调查，厘清分歧边界条件`}
                  >
                    {batchBusy ? <Loader2 size={10} className="animate-spin" /> : <Flame size={10} />}
                    红队仲裁{activeConflictClusterId ? '此冲突' : '首要冲突'}
                  </button>
                );
              })()}
              <button
                type="button"
                onClick={handleToggleContradictions}
                className="rounded p-0.5 text-rose-700/70 hover:bg-rose-200/70 hover:text-rose-950 dark:text-rose-300 dark:hover:bg-rose-900/50"
                title="退出矛盾子图聚焦"
              >
                <X size={13} />
              </button>
            </div>
          </div>
          {conflicts.clusters.length > 0 && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActiveConflictClusterId(null)}
                className={cn(
                  'rounded-full border px-2 py-0.5 text-[10.5px] transition-colors',
                  activeConflictClusterId === null
                    ? 'border-rose-700 bg-rose-700 font-medium text-rose-50'
                    : 'border-rose-300/80 bg-white/80 text-rose-900 hover:bg-rose-100 dark:border-rose-800/70 dark:bg-stone-900/60 dark:text-rose-200'
                )}
              >
                全部矛盾 ({conflicts.coreCount})
              </button>
              {conflicts.clusters.map((c, idx) => {
                const active = activeConflictClusterId === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setActiveConflictClusterId(active ? null : c.id)}
                    className={cn(
                      'inline-flex max-w-[260px] items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] transition-colors',
                      active
                        ? 'border-rose-700 bg-rose-700 font-medium text-rose-50'
                        : 'border-rose-300/80 bg-white/80 text-rose-900 hover:bg-rose-100 dark:border-rose-800/70 dark:bg-stone-900/60 dark:text-rose-200'
                    )}
                    title={`${c.title}（${c.coreIds.length} 张核心卡，${c.contextIds.length} 张上下文卡，${c.contradictEdges} 条反驳边）`}
                  >
                    <span className="shrink-0 font-semibold">#{idx + 1}</span>
                    <span className="truncate">{c.title}</span>
                    <span className={cn('shrink-0 text-[9.5px] tabular-nums', active ? 'text-rose-100' : 'text-rose-600 dark:text-rose-400')}>
                      {c.coreIds.length}卡/{c.contradictEdges}反
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 单假说因果链追踪聚焦条 */}
      {causalChain && (
        <div className="border-b border-indigo-300/80 bg-indigo-50/90 px-3.5 py-2 text-[12px] shadow-xs dark:border-indigo-800/70 dark:bg-indigo-950/35">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-indigo-950 dark:text-indigo-200">
              <GitFork size={14} className="shrink-0 text-indigo-700 dark:text-indigo-400" />
              <span className="font-semibold">因果链追踪</span>
              <span className="max-w-[260px] truncate rounded bg-white/80 px-1.5 py-0.5 text-[11.5px] font-medium text-indigo-900 dark:bg-stone-900/70 dark:text-indigo-200">
                {causalChain.anchor.title}
              </span>
              <span className="text-[11px] text-indigo-800/85 dark:text-indigo-300/85">
                共 {causalChain.stats.totalNodes} 卡 · {causalChain.supportingNodes.length} 支持 · {causalChain.contradictingNodes.length} 矛盾 · {causalChain.gapNodes.length} 待查
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <div className="flex items-center rounded border border-indigo-300/80 bg-white/80 p-0.5 text-[10.5px] dark:border-indigo-800 dark:bg-stone-900/70">
                {([1, 2, 3, 4] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setCausalChainDepth(d)}
                    className={cn(
                      'rounded px-1.5 py-0.5 transition-colors',
                      causalChainDepth === d
                        ? 'bg-indigo-700 font-medium text-white'
                        : 'text-indigo-900 hover:bg-indigo-100 dark:text-indigo-200 dark:hover:bg-indigo-900/50'
                    )}
                  >
                    {d === 4 ? '全链' : `${d}跳`}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => {
                  setCausalChainIsolate((v) => !v);
                  setRelayoutTick((t) => t + 1);
                }}
                className={cn(
                  'rounded border px-2 py-0.5 text-[10.5px] font-medium transition-colors',
                  causalChainIsolate
                    ? 'border-indigo-700 bg-indigo-700 text-white'
                    : 'border-indigo-300 bg-white/80 text-indigo-900 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-stone-900/70 dark:text-indigo-200'
                )}
                title="切换「全图柔化高亮」或「仅显示本假说因果子图」"
              >
                {causalChainIsolate ? '当前：仅看本链子图' : '当前：全图高亮柔化'}
              </button>

              {session && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const html = buildBriefHtml({
                        session: { ...session, title: `专题简报：${causalChain.anchor.title}` },
                        nodes: causalChain.chainNodes,
                        edges: causalChain.chainEdges,
                        questions: [],
                        narrative: buildHypothesisExecutiveSummary(causalChain),
                      });
                      downloadBriefHtml(html, `专题简报-${causalChain.anchor.title.slice(0, 36)}`);
                      toast.success(`已导出本假说专题 HTML 简报（${causalChain.stats.totalNodes} 张关联卡）`);
                    }}
                    className="inline-flex items-center gap-1 rounded border border-indigo-600/60 bg-indigo-700 px-2 py-0.5 text-[10.5px] font-medium text-white hover:bg-indigo-800"
                  >
                    <FileDown size={10.5} />
                    专题 HTML
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      downloadHypothesisFocusedBriefMarkdown({
                        sessionTitle: session.title,
                        chain: causalChain,
                      });
                      toast.success(`已导出专题 Markdown 简报（${causalChain.stats.totalNodes} 张关联卡）`);
                    }}
                    className="rounded border border-indigo-300 bg-white/85 px-2 py-0.5 text-[10.5px] font-medium text-indigo-900 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-stone-900/70 dark:text-indigo-200"
                  >
                    MD
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => {
                  setCausalChainAnchorId(null);
                  setCausalChainIsolate(false);
                }}
                className="rounded p-0.5 text-indigo-700/70 hover:bg-indigo-200/70 hover:text-indigo-950 dark:text-indigo-300 dark:hover:bg-indigo-900/50"
                title="退出单假说因果链追踪"
              >
                <X size={13} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 同 PMID 去重提示展开面板 */}
      {dedupPanelOpen && dupGroups.length > 0 && (
        <div className="border-b border-amber-300/80 bg-[#fff9ec] px-3.5 py-2.5 text-[12px] shadow-xs dark:border-amber-800/60 dark:bg-[#231b11]">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-amber-950 dark:text-amber-200">
              <CopyCheck size={14} className="text-amber-700 dark:text-amber-400" />
              <span className="font-semibold">
                检测到 {dupGroups.length} 篇文献被多张卡片重复引用（涉及 {duplicateNodeIds.size} 张卡片）
              </span>
              <span className="hidden text-[11px] text-amber-800/80 sm:inline dark:text-amber-300/80">
                点击任意文献可在画布高亮定位全部同源卡片
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="outline"
                disabled={mergingKey !== null}
                className="h-6 gap-1 border-emerald-600/60 bg-emerald-50/90 px-2 text-[11px] font-medium text-emerald-900 hover:bg-emerald-100 dark:border-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-200"
                onClick={async () => {
                  if (!confirm(`确认一键合并全部 ${dupGroups.length} 组（共涉及 ${duplicateNodeIds.size} 张）同源重复卡片？每组将优先保留星标或高置信度卡为主卡，所有上下游关系自动保留并去重。`)) return;
                  setMergingKey('__all__');
                  try {
                    const groups = dupGroups
                      .map((g) => ({ nodeIds: g.nodes.map((n) => n.id) }))
                      .filter((g) => g.nodeIds.length >= 2);
                    const res = await mergeBatch(groups);
                    setActiveDupKey(null);
                    setDedupPanelOpen(false);
                    if (res) {
                      toast.success(
                        `已一键合并 ${res.mergedGroups} 组同源卡片（移除 ${res.totalRemoved} 张重复卡，重连 ${res.totalRewired} 条关系）`
                      );
                    }
                  } catch (e) {
                    toast.error(`一键合并失败：${e instanceof Error ? e.message : String(e)}`);
                  } finally {
                    setMergingKey(null);
                  }
                }}
              >
                {mergingKey === '__all__' ? <Loader2 size={11} className="animate-spin" /> : <GitMerge size={11} />}
                一键合并全部
              </Button>
              <Button
                size="sm"
                variant="outline"
                className={cn(
                  'h-6 px-2 text-[11px]',
                  activeDupKey === '__all__'
                    ? 'border-amber-700 bg-amber-700 text-amber-50 hover:bg-amber-800 hover:text-amber-50'
                    : 'border-amber-400/70 bg-white/80 text-amber-900'
                )}
                onClick={() => setActiveDupKey((k) => (k === '__all__' ? null : '__all__'))}
              >
                {activeDupKey === '__all__' ? '取消全部高亮' : '高亮全部重复卡'}
              </Button>
              {activeDupKey && activeDupKey !== '__all__' && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[11px] text-stone-600"
                  onClick={() => setActiveDupKey(null)}
                >
                  清除高亮
                </Button>
              )}
              <Button
                size="icon"
                variant="ghost"
                className="h-6 w-6 text-stone-500"
                onClick={() => setDedupPanelOpen(false)}
                title="收起去重面板"
              >
                <X size={13} />
              </Button>
            </div>
          </div>

          <div className="studio-scroll flex max-h-[150px] flex-wrap gap-2 overflow-y-auto pr-1">
            {dupGroups.map((g) => {
              const selected = activeDupKey === g.key;
              return (
                <div
                  key={g.key}
                  className={cn(
                    'flex max-w-full flex-col gap-1 rounded-lg border px-2.5 py-1.5 transition-colors',
                    selected
                      ? 'border-amber-700 bg-amber-100/90 dark:border-amber-500 dark:bg-amber-950/60'
                      : 'border-amber-300/80 bg-white/85 hover:border-amber-500 dark:border-amber-800/50 dark:bg-stone-900/70'
                  )}
                >
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setActiveDupKey(selected ? null : g.key)}
                      className="font-mono text-[11.5px] font-semibold text-amber-900 hover:underline dark:text-amber-300"
                    >
                      {g.label}
                    </button>
                    <span className="rounded-full bg-amber-700/15 px-1.5 text-[10px] font-semibold text-amber-900 dark:text-amber-200">
                      {g.nodes.length} 张
                    </span>
                    <button
                      type="button"
                      disabled={mergingKey !== null}
                      onClick={async () => {
                        setMergingKey(g.key);
                        try {
                          const res = await mergeNodes(g.nodes.map((n) => n.id));
                          if (res) {
                            if (activeDupKey === g.key) setActiveDupKey(null);
                            toast.success(`已合并 ${g.nodes.length} 张同源卡片 → 「${res.mergedNode.title}」`);
                          }
                        } catch (e) {
                          toast.error(`合并失败：${e instanceof Error ? e.message : String(e)}`);
                        } finally {
                          setMergingKey(null);
                        }
                      }}
                      className="ml-auto inline-flex items-center gap-0.5 rounded border border-emerald-600/50 bg-emerald-50/90 px-1.5 py-0.5 text-[10px] font-medium text-emerald-900 transition-colors hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-200"
                      title="合并该组同源重复卡片为单张综合卡，保留全部上下游连线"
                    >
                      {mergingKey === g.key ? <Loader2 size={10} className="animate-spin" /> : <GitMerge size={10} />}
                      合并
                    </button>
                    <a
                      href={g.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-emerald-700 hover:text-emerald-900 dark:text-emerald-400"
                      title={`打开原文：${g.url}`}
                    >
                      <ExternalLink size={11} />
                    </a>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {g.nodes.map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => {
                          setActiveDupKey(g.key);
                          openInspector(n.id);
                        }}
                        className="max-w-[180px] truncate rounded bg-stone-100 px-1.5 py-0.5 text-[10.5px] text-stone-700 transition-colors hover:bg-amber-200/70 hover:text-amber-950 dark:bg-stone-800 dark:text-stone-300"
                        title={`点击查看卡片：${n.title}`}
                      >
                        [{NODE_KIND_LABEL[n.kind]}] {n.title}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div
        className="relative min-h-0 flex-1 p-2 sm:p-2.5"
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types || []).includes('Files')) {
            e.preventDefault();
            if (!fileDragOver) setFileDragOver(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setFileDragOver(false);
          }
        }}
        onDrop={(e) => {
          const file = e.dataTransfer.files?.[0];
          setFileDragOver(false);
          if (!file) return;
          e.preventDefault();
          if (!/\.(pdf|csv|tsv|txt|md)$/i.test(file.name)) {
            toast.error('暂仅支持拖入 PDF / CSV / TSV / TXT / MD 文件');
            return;
          }
          setDroppedImportFile(file);
          setLocalImportOpen(true);
        }}
      >
        {fileDragOver && (
          <div className="pointer-events-none absolute inset-2.5 z-40 flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-emerald-500 bg-emerald-50/90 text-emerald-900 backdrop-blur-xs dark:border-emerald-400 dark:bg-emerald-950/85 dark:text-emerald-100">
            <p className="text-[15px] font-semibold">松手即可解析本地 PDF / CSV / TSV 文件</p>
            <p className="mt-1 text-[12px] opacity-80">自动提取核心发现、定量指标与实体编号，生成待审证据卡片</p>
          </div>
        )}
        {nodes.length === 0 ? (
          <div className="flex h-full w-full flex-col items-center justify-center rounded-xl border-2 border-dashed border-[#b09468]/80 bg-[#e6dac6]/60 dark:border-[#4d4030] dark:bg-[#241d15]/60">
            <div className="flex flex-col items-center gap-3 px-6 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-full border-2 border-dashed border-[#8a6f45] bg-white/40 text-2xl dark:bg-stone-900/40">
                🕵️
              </div>
              <div className="font-display text-[16px] font-bold text-[#5e4626] dark:text-[#d5be98]">
                证据墙空空如也
              </div>
              <p className="max-w-[360px] text-[12.5px] leading-relaxed text-[#7c633f] dark:text-[#a89370]">
                先在对谈室和 Serendip 聊聊你的好奇心；进入自主调查后，侦探检索到的文献证据、假说与洞见会被一张张钉到这里，并用红绳串起它们的关系。
              </p>
            </div>
          </div>
        ) : displayNodes.length === 0 ? (
          <div className="flex h-full w-full flex-col items-center justify-center rounded-xl border-2 border-dashed border-[#b09468]/80 bg-[#e6dac6]/60 dark:border-[#4d4030] dark:bg-[#241d15]/60">
            <div className="flex flex-col items-center gap-2.5 px-6 text-center">
              <div className="font-display text-[15px] font-bold text-[#5e4626] dark:text-[#d5be98]">
                当前筛选条件下没有匹配的卡片
              </div>
              <p className="max-w-[340px] text-[12px] text-[#7c633f] dark:text-[#a89370]">
                可尝试减少标签组合、关闭「仅看星标」或清空搜索词。
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={handleResetFilters}
                className="mt-1 h-7 border-[#9a4419]/60 bg-white/85 text-[12px] text-[#9a4419] hover:bg-amber-50"
              >
                重置全部筛选
              </Button>
            </div>
          </div>
        ) : viewMode === 'outline' ? (
          <EvidenceOutlineView
            nodes={displayNodes}
            edges={displayEdges}
            activeKind={activeKind}
            highlightIds={highlightIds}
            selectMode={selectMode}
            selectedIds={validSelectedIds}
            activeTags={validActiveTags}
            onToggleSelect={handleToggleSelect}
            onSelectBatch={handleSelectBatch}
            onToggleTag={handleToggleTag}
            onOpenInspector={(id) => openInspector(id)}
            onLocateOnCanvas={handleLocateOnCanvas}
            onToggleStar={(n) => void handleToggleStarSingle(n)}
          />
        ) : (
          <EvidenceBoard
            nodes={displayNodes}
            edges={displayEdges}
            liveIds={liveIds}
            activeKind={activeKind}
            onActiveKindChange={(k) => {
              setActiveDupKey(null);
              setActiveKind(k);
            }}
            highlightIds={highlightIds}
            forceAutoLayout={isFilteredView}
            layoutMode={layoutMode}
            focusEdgesOnly={effectiveFocusEdgesOnly}
            hiddenEdgeRelations={hiddenEdgeRelations}
            onToggleEdgeRelation={handleToggleEdgeRelation}
            showAllLabels={showAllLabels}
            relayoutTick={relayoutTick}
            focusNodeId={focusNodeId}
            focusTick={focusTick}
            selectMode={selectMode}
            selectedIds={validSelectedIds}
            onToggleSelect={handleToggleSelect}
            onBoxSelect={handleBoxSelect}
            activeTags={validActiveTags}
            onTagClick={handleToggleTag}
            onNodeClick={(n) => openInspector(n.id)}
            onPositionsChange={(positions) => {
              // 仅在全量视图下持久化坐标，避免筛选子图覆盖完整画布布局
              if (!isFilteredView) saveLayout(positions);
            }}
          />
        )}

        {/* 多选模式底部悬浮批量操作条 */}
        {selectMode && nodes.length > 0 && (
          <BatchActionBar
            selectedCount={validSelectedIds.size}
            displayNodesCount={displayNodes.length}
            selectedNodes={selectedNodesList}
            hasSession={Boolean(session)}
            batchBusy={batchBusy}
            batchTagInput={batchTagInput}
            onBatchTagInputChange={setBatchTagInput}
            onSelectAllVisible={handleSelectAllVisible}
            onInvertSelection={handleInvertSelection}
            onClearSelection={() => setSelectedIds(new Set())}
            onBatchStar={(starred) => void handleBatchStar(starred)}
            onBatchAddTags={() => void handleBatchAddTags()}
            onBatchRemoveTags={() => void handleBatchRemoveTags()}
            onDeepDiveSelected={() => void handleDeepDiveSelected()}
            onCriticSelected={() => void handleCriticSelected()}
            onOpenCompare={() => {
              setBatchLinkOpen(false);
              setCompareOpen(true);
            }}
            batchLinkOpen={batchLinkOpen}
            onToggleBatchLink={() => setBatchLinkOpen((v) => !v)}
            onCloseBatchLink={() => setBatchLinkOpen(false)}
            batchLinkRelation={batchLinkRelation}
            onBatchLinkRelationChange={setBatchLinkRelation}
            effectiveLinkMode={effectiveLinkMode}
            onBatchLinkModeChange={setBatchLinkMode}
            onFlipLinkDirection={() =>
              setBatchLinkMode((m) => (m === 'to_target' ? 'from_source' : 'to_target'))
            }
            effectiveAnchorId={effectiveAnchorId}
            onAnchorChange={setBatchLinkAnchorId}
            batchLinkLabel={batchLinkLabel}
            onBatchLinkLabelChange={setBatchLinkLabel}
            plannedCreateCount={plannedBatchEdges.toCreate.length}
            plannedDuplicateCount={plannedBatchEdges.duplicateCount}
            onSubmitBatchEdges={() => void handleBatchCreateEdges()}
            onBatchMerge={() => void handleBatchMerge()}
            onExportBrief={() => void handleExportSelectedBrief()}
            onExportCitations={(fmt) => void handleExportSelectedCitations(fmt)}
            onBatchDelete={() => void handleBatchDelete()}
            onExitSelectMode={toggleSelectMode}
          />
        )}
      </div>

      <AddClueDialog />
      <CompareNodesDialog
        open={compareOpen}
        onOpenChange={setCompareOpen}
        nodes={selectedNodesList}
        allNodes={nodes}
        edges={edges}
        sessionTitle={session?.title}
        onInspectNode={(id) => openInspector(id)}
      />
      <KnowledgeImportDialog open={knowledgeOpen} onOpenChange={setKnowledgeOpen} />
      {session && (
        <LocalImportDialog
          open={localImportOpen}
          onOpenChange={setLocalImportOpen}
          sessionId={session.id}
          initialFile={droppedImportFile}
          onConsumeInitialFile={() => setDroppedImportFile(null)}
        />
      )}
      <BoardHealthDialog
        open={healthOpen}
        onOpenChange={setHealthOpen}
        onFocusNode={(nodeId) => {
          setViewMode('canvas');
          setFocusNodeId(nodeId);
          setFocusTick((t) => t + 1);
          openInspector(nodeId);
        }}
      />
      <NodeInspector />
    </div>
  );
}
