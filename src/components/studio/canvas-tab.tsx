'use client';

// canvas-tab.tsx — 证据墙标签页：视图筛选、证据等级筛选、聚焦子栏、布局切换、批量操作与弹层编排
import { useCallback, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { MapPin, Microscope, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useStudio } from '@/store/studio';
import { EVIDENCE_LEVEL_LABEL, useI18n, useT } from '@/lib/i18n';
import { NODE_KIND_LABEL, type EdgeRelation, type EvidenceLevel, type NodeKind } from '@/lib/types';
import { EVIDENCE_LEVEL_COLOR } from '@/components/canvas/board-nodes';
import { resolveCitationUrl } from '@/lib/citation';
import {
  findDuplicateCitations,
  selectBackboneSubgraph,
  selectContradictionSubgraph,
  type ConflictCluster,
  type DuplicateCitationGroup,
} from '@/lib/dedup';
import { computeQuestionSwimlanes, computeSilentBoardPulse } from '@/lib/silent-audit';
import { traceCausalChain } from '@/lib/causal-chain';
import type { BoardLayoutMode } from '@/components/canvas/board-layout';
import { resolveCitationMetaBatch, useCanvasBatch } from '@/hooks/use-canvas-batch';
import { BatchActionBar } from './batch-action-bar';
import { CanvasDialogs } from './canvas-dialogs';
import {
  CausalChainBanner,
  ConflictFocusBanner,
  DuplicateCitationPanel,
  QuestionSwimlaneBar,
  type QuestionSwimlaneItem,
} from './canvas-focus-banners';
import { CanvasToolbar } from './canvas-toolbar';
import { EvidenceOutlineView, type EvidenceViewMode } from './evidence-outline-view';
import { TagFilterBar } from './tag-filter-bar';

const EvidenceBoard = dynamic(
  () => import('@/components/canvas/evidence-board').then((m) => m.EvidenceBoard),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full w-full items-center justify-center bg-[#d9c7ad]">
        <div className="flex flex-col items-center gap-2 text-stone-600">
          <MapPin size={22} className="animate-bounce" />
          <span className="text-[12px] tracking-wider"><CanvasLoadingText /></span>
        </div>
      </div>
    ),
  }
);

function CanvasLoadingText() {
  const t = useT();
  return <>{t('canvas.loading')}</>;
}

/** 证据等级筛选 chip（Task 20）：等级色点 + 等级名，仅作用于带等级的 evidence 卡 */
function LevelChip({
  level,
  hidden,
  onToggle,
}: {
  level: EvidenceLevel;
  hidden: boolean;
  onToggle: () => void;
}) {
  const lang = useI18n((s) => s.lang);
  const t = useT();
  return (
    <button
      type="button"
      onClick={onToggle}
      title={t('canvas.levelFilterHint')}
      aria-pressed={!hidden}
      className={cn(
        'flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2 text-[10.5px] font-medium transition-all',
        hidden
          ? 'border-dashed border-stone-300/70 bg-transparent text-stone-400 opacity-55 dark:border-stone-600/70 dark:text-stone-500'
          : 'border-stone-400/70 bg-white/80 text-stone-700 shadow-sm hover:border-[#a3450f]/50 dark:border-stone-500/70 dark:bg-stone-800/80 dark:text-stone-200 dark:hover:border-amber-500/50'
      )}
    >
      <span
        className="h-2 w-2 rounded-full border border-stone-500/30"
        style={{ background: hidden ? 'transparent' : EVIDENCE_LEVEL_COLOR[level] }}
        aria-hidden="true"
      />
      {EVIDENCE_LEVEL_LABEL[level][lang]}
    </button>
  );
}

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
  const extendBudget = useStudio((s) => s.extendBudget);
  const t = useT();

  const [verifyingRefs, setVerifyingRefs] = useState(false);
  const [activeKind, setActiveKind] = useState<NodeKind | null>(null);
  const [hiddenLevels, setHiddenLevels] = useState<ReadonlySet<EvidenceLevel>>(() => new Set());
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

  const presentLevels = useMemo(() => {
    const seen = new Set<EvidenceLevel>();
    for (const n of nodes) {
      if (n.kind === 'evidence' && n.level) seen.add(n.level);
    }
    return (Object.keys(EVIDENCE_LEVEL_LABEL) as EvidenceLevel[]).filter((l) => seen.has(l));
  }, [nodes]);

  function toggleLevel(l: EvidenceLevel) {
    setHiddenLevels((prev) => {
      const next = new Set(prev);
      if (next.has(l)) next.delete(l);
      else next.add(l);
      return next;
    });
  }

  const backbone = useMemo(() => selectBackboneSubgraph(nodes, edges), [nodes, edges]);
  const conflicts = useMemo(() => selectContradictionSubgraph(nodes, edges), [nodes, edges]);
  const causalChain = useMemo(
    () => (causalChainAnchorId ? traceCausalChain(causalChainAnchorId, nodes, edges, { maxDepth: causalChainDepth }) : null),
    [causalChainAnchorId, nodes, edges, causalChainDepth]
  );

  const questionSwimlanes = useMemo<QuestionSwimlaneItem[]>(
    () => computeQuestionSwimlanes(nodes, edges, { maxDepth: 4 }),
    [nodes, edges]
  );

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
        const tag = raw.trim();
        if (!tag) continue;
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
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
  const hasSubFilter = Boolean(
    trimmedSearch || starredOnly || unverifiedOnly || validActiveTags.length > 0 || hiddenLevels.size > 0
  );
  const isFilteredView = Boolean(
    (causalChain && causalChainIsolate) || activeQuestionLane || backboneOnly || contradictionsOnly || hasSubFilter
  );

  const { displayNodes, displayEdges } = useMemo(() => {
    if (!hasSubFilter) return { displayNodes: baseNodes, displayEdges: baseEdges };
    const matched = baseNodes.filter((n) => {
      if (starredOnly && !n.starred) return false;
      if (unverifiedOnly && !(Array.isArray(n.tags) && n.tags.includes('unverified-ref'))) return false;
      if (hiddenLevels.size > 0 && n.kind === 'evidence' && n.level && hiddenLevels.has(n.level)) return false;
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
  }, [baseNodes, baseEdges, hasSubFilter, starredOnly, unverifiedOnly, hiddenLevels, validActiveTags, tagMatchMode, trimmedSearch]);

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
    if (causalChain && !causalChainIsolate) return causalChain.chainNodeIds;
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
  }, [
    causalChain,
    causalChainIsolate,
    activeDupKey,
    dupGroups,
    duplicateNodeIds,
    contradictionsOnly,
    activeConflictClusterId,
    conflicts.clusters,
    conflictStrictCore,
  ]);

  const kindCounts = useMemo(() => {
    const map: Partial<Record<NodeKind, number>> = {};
    for (const n of displayNodes) map[n.kind] = (map[n.kind] ?? 0) + 1;
    return map;
  }, [displayNodes]);

  const onSyncActiveTagsRename = useCallback((fromTag: string, toTag: string) => {
    setActiveTags((prev) =>
      prev.includes(fromTag) ? Array.from(new Set(prev.map((t) => (t === fromTag ? toTag : t)))) : prev
    );
  }, []);

  const onSyncActiveTagsDelete = useCallback((tag: string) => {
    setActiveTags((prev) => prev.filter((t) => t !== tag));
  }, []);

  const batch = useCanvasBatch({
    session,
    nodes,
    edges,
    displayNodes,
    activeKind,
    dialogsOpen: knowledgeOpen || compareOpen,
    onSyncActiveTagsRename,
    onSyncActiveTagsDelete,
  });

  const handleLocateOnCanvas = useCallback(
    (nodeId: string) => {
      setViewMode('canvas');
      setFocusNodeId(nodeId);
      setFocusTick((t) => t + 1);
      openInspector(nodeId);
    },
    [openInspector]
  );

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
      const meta = await resolveCitationMetaBatch(Array.from(uniqueUrls));
      const verifiedIds: string[] = [];
      for (const n of unverifiedNodes) {
        const u = urlByNode.get(n.id);
        if (u && meta[u]?.title) verifiedIds.push(n.id);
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

  async function handleMergeAllDups() {
    if (
      !confirm(
        `确认一键合并全部 ${dupGroups.length} 组（共涉及 ${duplicateNodeIds.size} 张）同源重复卡片？每组将优先保留星标或高置信度卡为主卡，所有上下游关系自动保留并去重。`
      )
    ) {
      return;
    }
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
  }

  async function handleMergeDupGroup(group: DuplicateCitationGroup) {
    setMergingKey(group.key);
    try {
      const res = await mergeNodes(group.nodes.map((n) => n.id));
      if (res) {
        if (activeDupKey === group.key) setActiveDupKey(null);
        toast.success(`已合并 ${group.nodes.length} 张同源卡片 → 「${res.mergedNode.title}」`);
      }
    } catch (e) {
      toast.error(`合并失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setMergingKey(null);
    }
  }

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
    if (!session || batch.batchBusy) return;
    const clusterNodes = nodes.filter((n) => cluster.coreIds.includes(n.id));
    const summary = clusterNodes
      .slice(0, 6)
      .map((n, i) => `${i + 1}. [${NODE_KIND_LABEL[n.kind]}] ${n.title}${n.sourceRef ? ` (${n.sourceRef})` : ''}`)
      .join('；');
    const focus = `【矛盾簇红队仲裁】针对当前争议焦点「${cluster.title}」涉及的 ${cluster.coreIds.length} 张核心争议卡片（${cluster.contradictEdges} 条反驳线索）：${summary}。请专门检索第三方独立复现、方法学差异、样本/物种/构象条件差异，厘清正反结论分歧的边界条件并给出可验证的裁决依据。`;
    batch.setBatchBusy(true);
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
      batch.setBatchBusy(false);
    }
  }

  function handleToggleStarredOnly() {
    setStarredOnly((prev) => {
      setActiveDupKey(null);
      setRelayoutTick((t) => t + 1);
      return !prev;
    });
  }

  function handleToggleUnverifiedOnly() {
    setUnverifiedOnly((prev) => {
      setActiveDupKey(null);
      setRelayoutTick((t) => t + 1);
      return !prev;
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

  const effectiveFocusEdgesOnly = focusEdgesOnlyOverride ?? displayEdges.length >= 40;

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
    setHiddenLevels(new Set());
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
        selectMode={batch.selectMode}
        selectedCount={batch.validSelectedIds.size}
        onToggleSelectMode={batch.toggleSelectMode}
        silentPulse={silentPulse}
        onOpenHealthCheck={() => setHealthOpen(true)}
        onOpenKnowledge={() => setKnowledgeOpen(true)}
        onOpenLocalImport={() => setLocalImportOpen(true)}
        onOpenAddClue={() => setAddClue(true)}
      />

      {/* 证据等级筛选条（Task 20）：当墙上存在定级 evidence 卡时出现 */}
      {presentLevels.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-stone-300/50 bg-[#f7f4ee]/60 px-3 py-1 dark:border-stone-800/60 dark:bg-[#171411]/60">
          <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wider text-stone-400">
            {t('canvas.levelLabel')}
          </span>
          {presentLevels.map((l) => (
            <LevelChip key={l} level={l} hidden={hiddenLevels.has(l)} onToggle={() => toggleLevel(l)} />
          ))}
          {hiddenLevels.size > 0 && (
            <button
              type="button"
              onClick={() => setHiddenLevels(new Set())}
              title={t('canvas.filterReset')}
              aria-label={t('canvas.filterReset')}
              className="flex h-6 shrink-0 items-center gap-1 rounded-full border border-[#a3450f]/40 bg-[#fdf3d7]/70 px-2 text-[10.5px] font-medium text-[#8a380c] transition-colors hover:bg-[#fdf3d7] dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-300 dark:hover:bg-amber-950/70"
            >
              <RotateCcw size={10} />
              <span className="hidden sm:inline">{t('canvas.filterReset')}</span>
            </button>
          )}
        </div>
      )}

      <QuestionSwimlaneBar
        lanes={questionSwimlanes}
        activeQuestionId={activeQuestionId}
        hiddenEdgeRelationsCount={hiddenEdgeRelations.size}
        onSelectQuestion={(id) => {
          setActiveQuestionId(id);
          setRelayoutTick((t) => t + 1);
        }}
        onRestoreHiddenEdges={() => setHiddenEdgeRelations(new Set())}
      />

      {(tagPanelOpen || validActiveTags.length > 0) && tagStats.length > 0 && (
        <TagFilterBar
          tagStats={tagStats}
          activeTags={validActiveTags}
          tagManageMode={tagManageMode}
          tagMatchMode={tagMatchMode}
          batchBusy={batch.batchBusy}
          onToggleTag={handleToggleTag}
          onRenameTagGlobal={(tag) => void batch.handleRenameTagGlobal(tag)}
          onDeleteTagGlobal={(tag) => void batch.handleDeleteTagGlobal(tag)}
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

      {contradictionsOnly && conflicts.coreCount > 0 && (
        <ConflictFocusBanner
          clusters={conflicts.clusters}
          contradictEdgeCount={conflicts.contradictEdgeCount}
          coreCount={conflicts.coreCount}
          conflictStrictCore={conflictStrictCore}
          activeConflictClusterId={activeConflictClusterId}
          hasSession={Boolean(session)}
          batchBusy={batch.batchBusy}
          onToggleStrictCore={() => {
            setConflictStrictCore((v) => !v);
            setRelayoutTick((t) => t + 1);
          }}
          onSelectCluster={setActiveConflictClusterId}
          onArbitrateCluster={(cluster) => void handleArbitrateConflictCluster(cluster)}
          onClose={handleToggleContradictions}
        />
      )}

      {causalChain && (
        <CausalChainBanner
          causalChain={causalChain}
          session={session}
          depth={causalChainDepth}
          isolate={causalChainIsolate}
          onDepthChange={setCausalChainDepth}
          onToggleIsolate={() => {
            setCausalChainIsolate((v) => !v);
            setRelayoutTick((t) => t + 1);
          }}
          onClose={() => {
            setCausalChainAnchorId(null);
            setCausalChainIsolate(false);
          }}
        />
      )}

      {dedupPanelOpen && dupGroups.length > 0 && (
        <DuplicateCitationPanel
          dupGroups={dupGroups}
          duplicateNodeCount={duplicateNodeIds.size}
          activeDupKey={activeDupKey}
          mergingKey={mergingKey}
          onSelectDupKey={setActiveDupKey}
          onMergeAll={() => void handleMergeAllDups()}
          onMergeGroup={(g) => void handleMergeDupGroup(g)}
          onInspectNode={(groupKey, nodeId) => {
            setActiveDupKey(groupKey);
            openInspector(nodeId);
          }}
          onClose={() => setDedupPanelOpen(false)}
        />
      )}

      {/* 画布主区域（支持直接拖入本地 PDF / CSV / TSV / TXT / MD 文件解析入墙） */}
      <div
        className="relative flex-1 min-h-0 p-2.5"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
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
                <Microscope size={24} className="text-[#8a6f45]" />
              </div>
              <div className="font-display text-[16px] font-bold text-[#5e4626] dark:text-[#d5be98]">
                {t('canvas.emptyTitle')}
              </div>
              <p className="max-w-[380px] text-[12.5px] leading-relaxed text-[#7c633f] dark:text-[#a89370]">
                {t('canvas.emptyBody')}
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
            selectMode={batch.selectMode}
            selectedIds={batch.validSelectedIds}
            activeTags={validActiveTags}
            onToggleSelect={batch.handleToggleSelect}
            onSelectBatch={batch.handleSelectBatch}
            onToggleTag={handleToggleTag}
            onOpenInspector={(id) => openInspector(id)}
            onLocateOnCanvas={handleLocateOnCanvas}
            onToggleStar={(n) => void batch.handleToggleStarSingle(n)}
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
            selectMode={batch.selectMode}
            selectedIds={batch.validSelectedIds}
            onToggleSelect={batch.handleToggleSelect}
            onBoxSelect={batch.handleBoxSelect}
            activeTags={validActiveTags}
            onTagClick={handleToggleTag}
            onNodeClick={(n) => openInspector(n.id)}
            onPositionsChange={(positions) => {
              if (!isFilteredView) saveLayout(positions);
            }}
            search={searchQuery}
            hiddenLevels={hiddenLevels}
          />
        )}

        {batch.selectMode && nodes.length > 0 && (
          <BatchActionBar
            selectedCount={batch.validSelectedIds.size}
            displayNodesCount={displayNodes.length}
            selectedNodes={batch.selectedNodesList}
            hasSession={Boolean(session)}
            batchBusy={batch.batchBusy}
            batchTagInput={batch.batchTagInput}
            onBatchTagInputChange={batch.setBatchTagInput}
            onSelectAllVisible={batch.handleSelectAllVisible}
            onInvertSelection={batch.handleInvertSelection}
            onClearSelection={batch.clearSelection}
            onBatchStar={(starred) => void batch.handleBatchStar(starred)}
            onBatchAddTags={() => void batch.handleBatchAddTags()}
            onBatchRemoveTags={() => void batch.handleBatchRemoveTags()}
            onDeepDiveSelected={() => void batch.handleDeepDiveSelected()}
            onCriticSelected={() => void batch.handleCriticSelected()}
            onOpenCompare={() => {
              batch.setBatchLinkOpen(false);
              setCompareOpen(true);
            }}
            batchLinkOpen={batch.batchLinkOpen}
            onToggleBatchLink={() => batch.setBatchLinkOpen((v) => !v)}
            onCloseBatchLink={() => batch.setBatchLinkOpen(false)}
            batchLinkRelation={batch.batchLinkRelation}
            onBatchLinkRelationChange={batch.setBatchLinkRelation}
            effectiveLinkMode={batch.effectiveLinkMode}
            onBatchLinkModeChange={batch.setBatchLinkMode}
            onFlipLinkDirection={() =>
              batch.setBatchLinkMode((m) => (m === 'to_target' ? 'from_source' : 'to_target'))
            }
            effectiveAnchorId={batch.effectiveAnchorId}
            onAnchorChange={batch.setBatchLinkAnchorId}
            batchLinkLabel={batch.batchLinkLabel}
            onBatchLinkLabelChange={batch.setBatchLinkLabel}
            plannedCreateCount={batch.plannedBatchEdges.toCreate.length}
            plannedDuplicateCount={batch.plannedBatchEdges.duplicateCount}
            onSubmitBatchEdges={() => void batch.handleBatchCreateEdges()}
            onBatchMerge={() => void batch.handleBatchMerge()}
            onExportBrief={() => void batch.handleExportSelectedBrief()}
            onExportCitations={(fmt) => void batch.handleExportSelectedCitations(fmt)}
            onBatchDelete={() => void batch.handleBatchDelete()}
            onExitSelectMode={batch.toggleSelectMode}
          />
        )}
      </div>

      <CanvasDialogs
        session={session}
        nodes={nodes}
        edges={edges}
        selectedNodesList={batch.selectedNodesList}
        compareOpen={compareOpen}
        onCompareOpenChange={setCompareOpen}
        knowledgeOpen={knowledgeOpen}
        onKnowledgeOpenChange={setKnowledgeOpen}
        localImportOpen={localImportOpen}
        onLocalImportOpenChange={setLocalImportOpen}
        droppedImportFile={droppedImportFile}
        onConsumeDroppedFile={() => setDroppedImportFile(null)}
        healthOpen={healthOpen}
        onHealthOpenChange={setHealthOpen}
        onInspectNode={(id) => openInspector(id)}
        onFocusNode={handleLocateOnCanvas}
      />
    </div>
  );
}
