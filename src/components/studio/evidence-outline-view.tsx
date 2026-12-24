'use client';

// evidence-outline-view.tsx — 证据墙「表格大纲」视图：因果层级/类型分组、多维排序、行内筛选、多选联动与一键画布定位
import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Layers,
  ListFilter,
  LocateFixed,
  ShieldAlert,
  Star,
  Table2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { resolveCitationUrl } from '@/lib/citation';
import { NODE_KIND_LABEL, type BoardEdge, type BoardNode, type NodeKind } from '@/lib/types';

export type EvidenceViewMode = 'canvas' | 'outline';

type GroupMode = 'tier' | 'kind' | 'flat';
type SortKey = 'default' | 'confidence' | 'degree' | 'contradicts' | 'createdAt' | 'title';
type SortDir = 'desc' | 'asc';

export type EvidenceOutlineViewProps = {
  nodes: BoardNode[];
  edges: BoardEdge[];
  activeKind: NodeKind | null;
  highlightIds?: Set<string> | null;
  selectMode: boolean;
  selectedIds: Set<string>;
  activeTags: string[];
  onToggleSelect: (nodeId: string) => void;
  onSelectBatch: (nodeIds: string[], selected: boolean) => void;
  onToggleTag: (tag: string) => void;
  onOpenInspector: (nodeId: string) => void;
  onLocateOnCanvas: (nodeId: string) => void;
  onToggleStar?: (node: BoardNode) => void;
};

type OutlineGroup = {
  id: string;
  label: string;
  subtitle: string;
  dotColor: string;
  nodes: BoardNode[];
};

const KIND_STYLE: Record<NodeKind, { dot: string; badge: string }> = {
  question: {
    dot: '#9a4419',
    badge: 'bg-orange-100/90 text-orange-950 border-orange-300/80 dark:bg-orange-950/50 dark:text-orange-200 dark:border-orange-800/70',
  },
  hypothesis: {
    dot: '#7c3aed',
    badge: 'bg-violet-100/90 text-violet-950 border-violet-300/80 dark:bg-violet-950/50 dark:text-violet-200 dark:border-violet-800/70',
  },
  insight: {
    dot: '#b45309',
    badge: 'bg-amber-100/90 text-amber-950 border-amber-300/80 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-800/70',
  },
  evidence: {
    dot: '#0f766e',
    badge: 'bg-teal-100/90 text-teal-950 border-teal-300/80 dark:bg-teal-950/50 dark:text-teal-200 dark:border-teal-800/70',
  },
  source: {
    dot: '#2563eb',
    badge: 'bg-blue-100/90 text-blue-950 border-blue-300/80 dark:bg-blue-950/50 dark:text-blue-200 dark:border-blue-800/70',
  },
  gap: {
    dot: '#be123c',
    badge: 'bg-rose-100/90 text-rose-950 border-rose-300/80 dark:bg-rose-950/50 dark:text-rose-200 dark:border-rose-800/70',
  },
  topic: {
    dot: '#a3450f',
    badge: 'bg-amber-100/90 text-amber-950 border-amber-400/80 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-700/70',
  },
};

const CAUSAL_TIERS: { id: string; label: string; subtitle: string; dotColor: string; kinds: NodeKind[] }[] = [
  {
    id: 'tier-question',
    label: 'L1 核心问题 & 待解缺口',
    subtitle: '驱动调查的核心疑问与待填补空白',
    dotColor: '#9a4419',
    kinds: ['question', 'gap'],
  },
  {
    id: 'tier-hypothesis',
    label: 'L2 假说、洞见 & 深研课题',
    subtitle: '机制推演、核心假说、综合洞见与待探索课题',
    dotColor: '#7c3aed',
    kinds: ['hypothesis', 'insight', 'topic'],
  },
  {
    id: 'tier-evidence',
    label: 'L3 实验与文献证据',
    subtitle: '支持或反驳假说的实证发现',
    dotColor: '#0f766e',
    kinds: ['evidence'],
  },
  {
    id: 'tier-source',
    label: 'L4 原始文献源',
    subtitle: '论文、数据库与结构条目来源',
    dotColor: '#2563eb',
    kinds: ['source'],
  },
];

const KIND_ORDER: NodeKind[] = ['question', 'gap', 'hypothesis', 'insight', 'topic', 'evidence', 'source'];

function formatConfidence(c: number | null): { text: string; cls: string } {
  if (c == null || Number.isNaN(c)) {
    return { text: '—', cls: 'text-stone-400 dark:text-stone-500' };
  }
  const pct = c <= 1 ? Math.round(c * 100) : Math.round(c);
  if (pct >= 80) {
    return {
      text: `${pct}%`,
      cls: 'bg-emerald-100/90 text-emerald-900 border-emerald-300/70 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/60',
    };
  }
  if (pct >= 55) {
    return {
      text: `${pct}%`,
      cls: 'bg-amber-100/90 text-amber-900 border-amber-300/70 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/60',
    };
  }
  return {
    text: `${pct}%`,
    cls: 'bg-rose-100/90 text-rose-900 border-rose-300/70 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800/60',
  };
}

export function EvidenceOutlineView({
  nodes,
  edges,
  activeKind,
  highlightIds,
  selectMode,
  selectedIds,
  activeTags,
  onToggleSelect,
  onSelectBatch,
  onToggleTag,
  onOpenInspector,
  onLocateOnCanvas,
  onToggleStar,
}: EvidenceOutlineViewProps) {
  const [groupMode, setGroupMode] = useState<GroupMode>('tier');
  const [sortKey, setSortKey] = useState<SortKey>('default');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [citedOnly, setCitedOnly] = useState(false);
  const [contradictedOnly, setContradictedOnly] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const sectionRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const activeTagSet = useMemo(() => new Set(activeTags), [activeTags]);

  // 预计算每个节点的出度、入度、总关联数与反驳边数
  const edgeStats = useMemo(() => {
    const map = new Map<string, { inCount: number; outCount: number; total: number; contradicts: number }>();
    const ensure = (id: string) => {
      let s = map.get(id);
      if (!s) {
        s = { inCount: 0, outCount: 0, total: 0, contradicts: 0 };
        map.set(id, s);
      }
      return s;
    };
    for (const e of edges) {
      const src = ensure(e.source);
      const tgt = ensure(e.target);
      src.outCount++;
      src.total++;
      tgt.inCount++;
      tgt.total++;
      if (e.relation === 'contradicts') {
        src.contradicts++;
        tgt.contradicts++;
      }
    }
    return map;
  }, [edges]);

  // 叠加类型高亮与大纲内快捷筛选
  const visibleNodes = useMemo(() => {
    return nodes.filter((n) => {
      if (activeKind && n.kind !== activeKind) return false;
      if (citedOnly && !(n.sourceRef || n.sourceUrl)) return false;
      if (contradictedOnly) {
        const c = edgeStats.get(n.id)?.contradicts ?? 0;
        if (c === 0 && n.status !== 'contradicted') return false;
      }
      return true;
    });
  }, [nodes, activeKind, citedOnly, contradictedOnly, edgeStats]);

  // 排序比较器
  const sortNodes = useMemo(() => {
    const dir = sortDir === 'asc' ? 1 : -1;
    return (list: BoardNode[]) => {
      const copy = [...list];
      copy.sort((a, b) => {
        if (sortKey === 'confidence') {
          const ca = a.confidence ?? -1;
          const cb = b.confidence ?? -1;
          if (ca !== cb) return (ca - cb) * dir;
        } else if (sortKey === 'degree') {
          const da = edgeStats.get(a.id)?.total ?? 0;
          const db = edgeStats.get(b.id)?.total ?? 0;
          if (da !== db) return (da - db) * dir;
        } else if (sortKey === 'contradicts') {
          const xa = (edgeStats.get(a.id)?.contradicts ?? 0) + (a.status === 'contradicted' ? 0.5 : 0);
          const xb = (edgeStats.get(b.id)?.contradicts ?? 0) + (b.status === 'contradicted' ? 0.5 : 0);
          if (xa !== xb) return (xa - xb) * dir;
        } else if (sortKey === 'createdAt') {
          if (a.createdAt !== b.createdAt) return (a.createdAt - b.createdAt) * dir;
        } else if (sortKey === 'title') {
          const cmp = a.title.localeCompare(b.title, 'zh-CN');
          if (cmp !== 0) return cmp * dir;
        } else {
          // default: 高亮 > 星标 > 反驳 > 关联度 > 置信度
          const ha = highlightIds?.has(a.id) ? 1 : 0;
          const hb = highlightIds?.has(b.id) ? 1 : 0;
          if (ha !== hb) return hb - ha;
          if (a.starred !== b.starred) return a.starred ? -1 : 1;
          const da = edgeStats.get(a.id)?.total ?? 0;
          const db = edgeStats.get(b.id)?.total ?? 0;
          if (da !== db) return db - da;
          const ca = a.confidence ?? -1;
          const cb = b.confidence ?? -1;
          if (ca !== cb) return cb - ca;
        }
        return b.createdAt - a.createdAt;
      });
      return copy;
    };
  }, [sortKey, sortDir, edgeStats, highlightIds]);

  // 构建分组
  const groups = useMemo<OutlineGroup[]>(() => {
    if (groupMode === 'flat') {
      return [
        {
          id: 'flat-all',
          label: '全部卡片',
          subtitle: '按当前排序条件平铺展示',
          dotColor: '#78716c',
          nodes: sortNodes(visibleNodes),
        },
      ];
    }
    if (groupMode === 'kind') {
      const byKind = new Map<NodeKind, BoardNode[]>();
      for (const n of visibleNodes) {
        const arr = byKind.get(n.kind) ?? [];
        arr.push(n);
        byKind.set(n.kind, arr);
      }
      return KIND_ORDER.filter((k) => (byKind.get(k)?.length ?? 0) > 0).map((k) => ({
        id: `kind-${k}`,
        label: NODE_KIND_LABEL[k],
        subtitle: '',
        dotColor: KIND_STYLE[k].dot,
        nodes: sortNodes(byKind.get(k)!),
      }));
    }
    // tier mode
    return CAUSAL_TIERS.map((tier) => {
      const kindSet = new Set(tier.kinds);
      const matched = visibleNodes.filter((n) => kindSet.has(n.kind));
      return {
        id: tier.id,
        label: tier.label,
        subtitle: tier.subtitle,
        dotColor: tier.dotColor,
        nodes: sortNodes(matched),
      };
    }).filter((g) => g.nodes.length > 0);
  }, [groupMode, visibleNodes, sortNodes]);

  function handleToggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'title' ? 'asc' : 'desc');
    }
  }

  function handleJumpToGroup(groupId: string) {
    setCollapsed((prev) => ({ ...prev, [groupId]: false }));
    requestAnimationFrame(() => {
      sectionRefs.current[groupId]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  const allCollapsed = groups.length > 0 && groups.every((g) => collapsed[g.id]);

  function handleToggleCollapseAll() {
    if (allCollapsed) {
      setCollapsed({});
    } else {
      const next: Record<string, boolean> = {};
      for (const g of groups) next[g.id] = true;
      setCollapsed(next);
    }
  }

  function SortIndicator({ column }: { column: SortKey }) {
    if (sortKey !== column) return <ArrowUpDown size={11} className="opacity-35" />;
    return sortDir === 'desc' ? (
      <ArrowDown size={11} className="text-[#9a4419] dark:text-amber-400" />
    ) : (
      <ArrowUp size={11} className="text-[#9a4419] dark:text-amber-400" />
    );
  }

  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-xl border border-stone-300/80 bg-[#fbf8f2] shadow-inner dark:border-stone-800 dark:bg-[#191613]">
      {/* 顶部大纲控制条：分组方式 + 排序 + 行内快捷过滤 + 快速跳转 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-300/70 bg-[#f4efe5]/95 px-3 py-2 dark:border-stone-800 dark:bg-[#1e1a16]">
        <div className="flex flex-wrap items-center gap-2">
          {/* 分组切换 */}
          <div className="inline-flex items-center rounded-md border border-stone-300/90 bg-white/85 p-0.5 text-[11px] dark:border-stone-700 dark:bg-stone-900/70">
            <button
              type="button"
              onClick={() => setGroupMode('tier')}
              className={cn(
                'inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors',
                groupMode === 'tier'
                  ? 'bg-[#9a4419] text-amber-50'
                  : 'text-stone-600 hover:text-stone-900 dark:text-stone-300'
              )}
              title="按「问题/缺口 → 假说/洞见 → 实验证据 → 文献源」因果层级分组"
            >
              <Layers size={11} />
              因果层级
            </button>
            <button
              type="button"
              onClick={() => setGroupMode('kind')}
              className={cn(
                'inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors',
                groupMode === 'kind'
                  ? 'bg-[#9a4419] text-amber-50'
                  : 'text-stone-600 hover:text-stone-900 dark:text-stone-300'
              )}
              title="按 6 种卡片类型分别分组"
            >
              <ListFilter size={11} />
              按类型
            </button>
            <button
              type="button"
              onClick={() => setGroupMode('flat')}
              className={cn(
                'inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors',
                groupMode === 'flat'
                  ? 'bg-[#9a4419] text-amber-50'
                  : 'text-stone-600 hover:text-stone-900 dark:text-stone-300'
              )}
              title="不分组，跨全表直接按置信度/关联度排序"
            >
              <Table2 size={11} />
              平铺
            </button>
          </div>

          {/* 快捷过滤 */}
          <button
            type="button"
            onClick={() => setCitedOnly((v) => !v)}
            className={cn(
              'rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors',
              citedOnly
                ? 'border-blue-700 bg-blue-700 text-blue-50'
                : 'border-stone-300/90 bg-white/80 text-stone-600 hover:bg-white dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-300'
            )}
          >
            仅看有引文
          </button>
          <button
            type="button"
            onClick={() => setContradictedOnly((v) => !v)}
            className={cn(
              'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors',
              contradictedOnly
                ? 'border-rose-700 bg-rose-700 text-rose-50'
                : 'border-stone-300/90 bg-white/80 text-stone-600 hover:bg-white dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-300'
            )}
          >
            <AlertTriangle size={11} />
            仅看含反驳
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* 排序下拉 */}
          <label className="flex items-center gap-1.5 text-[11px] text-stone-500 dark:text-stone-400">
            <span>排序</span>
            <select
              value={sortKey}
              onChange={(e) => {
                const next = e.target.value as SortKey;
                setSortKey(next);
                setSortDir(next === 'title' ? 'asc' : 'desc');
              }}
              className="h-6 rounded border border-stone-300/90 bg-white px-1.5 text-[11px] font-medium text-stone-700 outline-none focus:border-amber-600 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200"
            >
              <option value="default">默认权重（星标/关联）</option>
              <option value="confidence">置信度</option>
              <option value="degree">关联边数</option>
              <option value="contradicts">反驳线索数</option>
              <option value="createdAt">创建时间</option>
              <option value="title">标题 A–Z</option>
            </select>
          </label>
          {sortKey !== 'default' && (
            <button
              type="button"
              onClick={() => setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
              className="inline-flex h-6 items-center gap-0.5 rounded border border-stone-300/90 bg-white px-1.5 text-[11px] text-stone-600 hover:text-stone-900 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300"
              title="切换升序 / 降序"
            >
              {sortDir === 'desc' ? <ArrowDown size={11} /> : <ArrowUp size={11} />}
              {sortDir === 'desc' ? '降序' : '升序'}
            </button>
          )}
          {groupMode !== 'flat' && groups.length > 1 && (
            <button
              type="button"
              onClick={handleToggleCollapseAll}
              className="h-6 rounded border border-stone-300/90 bg-white px-2 text-[11px] text-stone-600 hover:bg-stone-50 hover:text-stone-900 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300"
            >
              {allCollapsed ? '展开全部' : '折叠全部'}
            </button>
          )}
        </div>
      </div>

      {/* 快速层级锚点跳转条 */}
      {groupMode !== 'flat' && groups.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-stone-200/80 bg-[#f8f4ec]/80 px-3 py-1.5 text-[11px] dark:border-stone-800/80 dark:bg-[#1a1714]">
          <span className="text-[10.5px] font-medium text-stone-400">快速定位：</span>
          {groups.map((g) => (
            <button
              key={g.id}
              type="button"
              onClick={() => handleJumpToGroup(g.id)}
              className="inline-flex items-center gap-1.5 rounded-full border border-stone-300/70 bg-white/90 px-2.5 py-0.5 text-stone-700 transition-colors hover:border-[#9a4419]/60 hover:bg-amber-50/70 hover:text-[#9a4419] dark:border-stone-700 dark:bg-stone-900/70 dark:text-stone-300 dark:hover:border-amber-600/60 dark:hover:text-amber-300"
            >
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: g.dotColor }} />
              <span>{g.label}</span>
              <span className="rounded-full bg-stone-200/80 px-1.5 text-[10px] font-semibold tabular-nums text-stone-600 dark:bg-stone-800 dark:text-stone-300">
                {g.nodes.length}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* 主滚动表格区 */}
      <div className="studio-scroll min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {visibleNodes.length === 0 ? (
          <div className="flex h-full min-h-[220px] flex-col items-center justify-center gap-2 text-center text-stone-500 dark:text-stone-400">
            <p className="text-[13px] font-medium">当前大纲筛选条件下暂无匹配卡片</p>
            {(citedOnly || contradictedOnly) && (
              <button
                type="button"
                onClick={() => {
                  setCitedOnly(false);
                  setContradictedOnly(false);
                }}
                className="rounded-md border border-stone-300 bg-white px-2.5 py-1 text-[11.5px] text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
              >
                清除大纲内筛选
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-4 pb-16">
            {groups.map((group) => {
              const isCollapsed = Boolean(collapsed[group.id]);
              const groupIds = group.nodes.map((n) => n.id);
              const selectedInGroup = selectMode
                ? groupIds.filter((id) => selectedIds.has(id)).length
                : 0;
              const allInGroupSelected = selectMode && groupIds.length > 0 && selectedInGroup === groupIds.length;
              const confVals = group.nodes
                .map((n) => n.confidence)
                .filter((c): c is number => c != null && !Number.isNaN(c));
              const avgConf =
                confVals.length > 0
                  ? Math.round(
                      (confVals.reduce((acc, v) => acc + (v <= 1 ? v * 100 : v), 0) / confVals.length)
                    )
                  : null;

              return (
                <div
                  key={group.id}
                  ref={(el) => {
                    sectionRefs.current[group.id] = el;
                  }}
                  className="overflow-hidden rounded-lg border border-stone-300/75 bg-white/90 shadow-xs dark:border-stone-800 dark:bg-stone-900/65"
                >
                  {/* 分组标题栏 */}
                  {groupMode !== 'flat' && (
                    <div className="flex items-center justify-between gap-2 border-b border-stone-200/80 bg-[#f6f1e7]/90 px-3 py-2 dark:border-stone-800 dark:bg-stone-900/90">
                      <button
                        type="button"
                        onClick={() => setCollapsed((p) => ({ ...p, [group.id]: !isCollapsed }))}
                        className="flex min-w-0 items-center gap-2 text-left"
                      >
                        {isCollapsed ? (
                          <ChevronRight size={14} className="shrink-0 text-stone-500" />
                        ) : (
                          <ChevronDown size={14} className="shrink-0 text-stone-500" />
                        )}
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: group.dotColor }} />
                        <span className="text-[12.5px] font-semibold text-stone-800 dark:text-stone-100">
                          {group.label}
                        </span>
                        <span className="rounded-full bg-stone-200/85 px-1.5 py-0.5 text-[10.5px] font-semibold tabular-nums text-stone-700 dark:bg-stone-800 dark:text-stone-300">
                          {group.nodes.length}
                        </span>
                        {group.subtitle && (
                          <span className="hidden truncate text-[11px] text-stone-500 md:inline dark:text-stone-400">
                            · {group.subtitle}
                          </span>
                        )}
                      </button>

                      <div className="flex shrink-0 items-center gap-2 text-[11px] text-stone-500 dark:text-stone-400">
                        {avgConf != null && (
                          <span className="hidden tabular-nums sm:inline">均置信 {avgConf}%</span>
                        )}
                        {selectMode && (
                          <button
                            type="button"
                            onClick={() => onSelectBatch(groupIds, !allInGroupSelected)}
                            className={cn(
                              'rounded border px-2 py-0.5 text-[10.5px] font-medium transition-colors',
                              allInGroupSelected
                                ? 'border-[#9a4419] bg-[#9a4419] text-amber-50'
                                : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200'
                            )}
                          >
                            {allInGroupSelected ? '取消全选本组' : `全选本组 (${groupIds.length})`}
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* 表格内容 */}
                  {!isCollapsed && (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-[12px]">
                        <thead>
                          <tr className="border-b border-stone-200/80 bg-stone-50/80 text-[11px] font-medium text-stone-500 dark:border-stone-800 dark:bg-stone-900/40 dark:text-stone-400">
                            {selectMode && <th className="w-8 px-2.5 py-1.5 text-center">选</th>}
                            <th className="min-w-[280px] px-3 py-1.5">
                              <button
                                type="button"
                                onClick={() => handleToggleSort('title')}
                                className="inline-flex items-center gap-1 hover:text-stone-800 dark:hover:text-stone-200"
                              >
                                卡片标题与摘要
                                <SortIndicator column="title" />
                              </button>
                            </th>
                            <th className="w-[82px] px-2.5 py-1.5 text-center">
                              <button
                                type="button"
                                onClick={() => handleToggleSort('confidence')}
                                className="inline-flex items-center gap-1 hover:text-stone-800 dark:hover:text-stone-200"
                              >
                                置信度
                                <SortIndicator column="confidence" />
                              </button>
                            </th>
                            <th className="w-[110px] px-2.5 py-1.5 text-center">
                              <button
                                type="button"
                                onClick={() => handleToggleSort('degree')}
                                className="inline-flex items-center gap-1 hover:text-stone-800 dark:hover:text-stone-200"
                              >
                                关联/反驳
                                <SortIndicator column="degree" />
                              </button>
                            </th>
                            <th className="w-[180px] px-2.5 py-1.5">出处 / 引文</th>
                            <th className="w-[84px] px-2.5 py-1.5 text-right">定位</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-200/70 dark:divide-stone-800/70">
                          {group.nodes.map((node) => {
                            const isSelected = selectMode && selectedIds.has(node.id);
                            const isHighlighted = Boolean(highlightIds?.has(node.id));
                            const st = edgeStats.get(node.id) ?? { inCount: 0, outCount: 0, total: 0, contradicts: 0 };
                            const conf = formatConfidence(node.confidence);
                            const citationUrl = resolveCitationUrl(node.sourceRef, node.sourceUrl);
                            const isUnverified = Array.isArray(node.tags) && node.tags.includes('unverified-ref');
                            const visibleTags = (node.tags || []).filter((t) => t !== 'unverified-ref');

                            return (
                              <tr
                                key={node.id}
                                onClick={() => {
                                  if (selectMode) onToggleSelect(node.id);
                                  else onOpenInspector(node.id);
                                }}
                                className={cn(
                                  'group cursor-pointer transition-colors hover:bg-amber-50/60 dark:hover:bg-stone-800/60',
                                  isSelected && 'bg-amber-100/70 dark:bg-amber-950/35',
                                  !isSelected && isHighlighted && 'bg-rose-50/70 dark:bg-rose-950/25'
                                )}
                              >
                                {selectMode && (
                                  <td className="px-2.5 py-2 text-center align-top">
                                    <input
                                      type="checkbox"
                                      checked={isSelected}
                                      onChange={() => onToggleSelect(node.id)}
                                      onClick={(e) => e.stopPropagation()}
                                      className="mt-0.5 h-3.5 w-3.5 cursor-pointer accent-[#9a4419]"
                                    />
                                  </td>
                                )}

                                {/* 卡片标题、类型徽章、星标、摘要与标签 */}
                                <td className="px-3 py-2 align-top">
                                  <div className="flex items-start gap-1.5">
                                    <span
                                      className={cn(
                                        'mt-0.5 shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium',
                                        KIND_STYLE[node.kind].badge
                                      )}
                                    >
                                      {NODE_KIND_LABEL[node.kind]}
                                    </span>
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1.5">
                                        <span className="font-medium text-stone-800 group-hover:text-[#9a4419] dark:text-stone-100 dark:group-hover:text-amber-300">
                                          {node.title}
                                        </span>
                                        {onToggleStar ? (
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              onToggleStar(node);
                                            }}
                                            className={cn(
                                              'shrink-0 rounded p-0.5 transition-opacity',
                                              node.starred
                                                ? 'text-amber-500 opacity-100'
                                                : 'text-stone-300 opacity-0 hover:text-amber-500 group-hover:opacity-100 dark:text-stone-600'
                                            )}
                                            title={node.starred ? '取消星标' : '加星收藏'}
                                          >
                                            <Star size={12} className={node.starred ? 'fill-current' : ''} />
                                          </button>
                                        ) : (
                                          node.starred && (
                                            <Star size={12} className="shrink-0 fill-amber-500 text-amber-500" />
                                          )
                                        )}
                                      </div>
                                      {node.content && (
                                        <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-relaxed text-stone-500 dark:text-stone-400">
                                          {node.content}
                                        </p>
                                      )}
                                      {visibleTags.length > 0 && (
                                        <div className="mt-1 flex flex-wrap items-center gap-1">
                                          {visibleTags.slice(0, 4).map((t) => {
                                            const active = activeTagSet.has(t);
                                            return (
                                              <button
                                                key={t}
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  onToggleTag(t);
                                                }}
                                                className={cn(
                                                  'rounded px-1.5 py-0.5 text-[10px] transition-colors',
                                                  active
                                                    ? 'bg-emerald-700 text-emerald-50'
                                                    : 'bg-stone-100 text-stone-600 hover:bg-emerald-100 hover:text-emerald-900 dark:bg-stone-800 dark:text-stone-300'
                                                )}
                                              >
                                                #{t}
                                              </button>
                                            );
                                          })}
                                          {visibleTags.length > 4 && (
                                            <span className="text-[10px] text-stone-400">
                                              +{visibleTags.length - 4}
                                            </span>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                </td>

                                {/* 置信度 */}
                                <td className="px-2.5 py-2 text-center align-top">
                                  {conf.text === '—' ? (
                                    <span className="text-[11px] text-stone-400">—</span>
                                  ) : (
                                    <span
                                      className={cn(
                                        'inline-block rounded-full border px-2 py-0.5 text-[10.5px] font-semibold tabular-nums',
                                        conf.cls
                                      )}
                                    >
                                      {conf.text}
                                    </span>
                                  )}
                                </td>

                                {/* 关联边 / 反驳边 */}
                                <td className="px-2.5 py-2 text-center align-top">
                                  <div className="flex flex-col items-center gap-1">
                                    <span
                                      className="text-[11px] tabular-nums text-stone-600 dark:text-stone-300"
                                      title={`入边 ${st.inCount} 条 · 出边 ${st.outCount} 条`}
                                    >
                                      {st.total > 0 ? `${st.total} 条线索` : '孤立'}
                                    </span>
                                    {(st.contradicts > 0 || node.status === 'contradicted') && (
                                      <span className="inline-flex items-center gap-0.5 rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800 dark:bg-rose-950/60 dark:text-rose-300">
                                        <AlertTriangle size={9.5} />
                                        {st.contradicts > 0 ? `${st.contradicts} 反驳` : '存在争议'}
                                      </span>
                                    )}
                                  </div>
                                </td>

                                {/* 出处 / 引文 */}
                                <td className="px-2.5 py-2 align-top">
                                  <div className="flex flex-col gap-1">
                                    {citationUrl ? (
                                      <a
                                        href={citationUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={(e) => e.stopPropagation()}
                                        className="inline-flex max-w-[165px] items-center gap-1 truncate font-mono text-[11px] text-emerald-700 hover:underline dark:text-emerald-400"
                                        title={node.sourceRef || citationUrl}
                                      >
                                        <span className="truncate">{node.sourceRef || '查看原文'}</span>
                                        <ExternalLink size={10} className="shrink-0" />
                                      </a>
                                    ) : node.sourceRef ? (
                                      <span className="max-w-[165px] truncate font-mono text-[11px] text-stone-500">
                                        {node.sourceRef}
                                      </span>
                                    ) : (
                                      <span className="text-[11px] text-stone-400">—</span>
                                    )}
                                    {isUnverified && (
                                      <span className="inline-flex w-fit items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-900 dark:bg-amber-950/60 dark:text-amber-300">
                                        <ShieldAlert size={9.5} />
                                        待核实
                                      </span>
                                    )}
                                  </div>
                                </td>

                                {/* 快速定位到画布 */}
                                <td className="px-2.5 py-2 text-right align-top">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onLocateOnCanvas(node.id);
                                    }}
                                    className="inline-flex items-center gap-1 rounded border border-stone-300/80 bg-white px-2 py-1 text-[11px] font-medium text-stone-700 transition-colors hover:border-[#9a4419]/70 hover:bg-amber-50 hover:text-[#9a4419] dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200 dark:hover:border-amber-500/70 dark:hover:text-amber-300"
                                    title="切换回画布视图并平滑居中定位此卡片"
                                  >
                                    <LocateFixed size={11.5} />
                                    画布
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
