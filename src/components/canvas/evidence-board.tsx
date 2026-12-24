'use client';

// 证据墙画布 · ReactFlow 完整封装（v3：严格防重叠 + 图钉系绳 + 悬停聚焦 + 交互图例 + 证据等级小地图）

import '@xyflow/react/dist/style.css';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  Controls,
  MiniMap,
  useReactFlow,
  useStore,
  type NodeChange,
} from '@xyflow/react';
import { toast } from 'sonner';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  EDGE_RELATION_LABEL,
  NODE_KIND_LABEL,
  useI18n,
  useT,
} from '@/lib/i18n';
import type {
  BoardEdge,
  BoardNode,
  EdgeRelation,
  EvidenceLevel,
  NodeKind,
} from '@/lib/types';

import { KIND_COLOR, EVIDENCE_LEVEL_COLOR, nodeTypes, type BoardNodeData, type EvidenceFlowNode } from './board-nodes';
import { edgeTypes, STRING_STYLE, type EvidenceFlowEdge } from './string-edge';
import { computeBoardLayout, hasOverlapOrCramped, layoutBoard, resolveCollisions, type BoardLayoutMode } from './board-layout';
import { BoardFocusContext, BoardFocusStore } from './board-focus-store';
import { nodeMatchesSearch } from './node-search';

export { nodeMatchesSearch } from './node-search';

export type EvidenceBoardProps = {
  nodes: BoardNode[];
  edges: BoardEdge[];
  liveIds?: string[];
  activeKind?: NodeKind | null;
  onActiveKindChange?: (kind: NodeKind | null) => void;
  highlightIds?: Set<string> | null;
  forceAutoLayout?: boolean;
  layoutMode?: BoardLayoutMode;
  focusEdgesOnly?: boolean;
  hiddenEdgeRelations?: Set<EdgeRelation>;
  onToggleEdgeRelation?: (relation: EdgeRelation) => void;
  showAllLabels?: boolean;
  relayoutTick?: number;
  focusNodeId?: string | null;
  focusTick?: number;
  selectMode?: boolean;
  selectedIds?: Set<string>;
  onToggleSelect?: (nodeId: string) => void;
  onBoxSelect?: (nodeIds: string[]) => void;
  activeTags?: string[];
  onTagClick?: (tag: string) => void;
  onNodeClick?: (node: BoardNode) => void;
  onPositionsChange?: (positions: { id: string; x: number; y: number }[]) => void;
  /** 递增触发一次「一键整理」：全部卡片按语义分列重新排布（带动画） */
  organizeSignal?: number;
  /** 卡片搜索词（Task 17）：非空时未命中卡压暗去饱和、命中卡加琥珀光晕；命中判定与工具条计数共用 */
  search?: string;
  /** 隐藏的卡片类型集合（空/未传 = 全部显示）；连线随端点自动隐藏 */
  hiddenKinds?: ReadonlySet<NodeKind>;
  /** 隐藏的证据等级集合（Task 20）：仅作用于带等级的 evidence 卡，允许全部隐藏 */
  hiddenLevels?: ReadonlySet<EvidenceLevel>;
  className?: string;
};

/* ---------------- 图例（左上角，水合安全可折叠 + 点击按类型/连线聚焦） ---------------- */

function useViewportAtLeast(px: number): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const mq = window.matchMedia(`(min-width: ${px}px)`);
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    },
    [px]
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(`(min-width: ${px}px)`).matches,
    () => true
  );
}

function BoardLegend({
  activeKind,
  onSelectKind,
  hiddenEdgeRelations,
  onToggleEdgeRelation,
}: {
  activeKind: NodeKind | null;
  onSelectKind?: (kind: NodeKind | null) => void;
  hiddenEdgeRelations?: Set<EdgeRelation>;
  onToggleEdgeRelation?: (relation: EdgeRelation) => void;
}) {
  const wide = useViewportAtLeast(1024);
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? wide;
  const hasHiddenRel = (hiddenEdgeRelations?.size ?? 0) > 0;
  const t = useT();
  const lang = useI18n((s) => s.lang);

  return (
    <aside className="ev-legend" aria-label={t('canvas.legend')}>
      <button type="button" className="ev-legend__toggle" onClick={() => setUserOpen(!open)}>
        <span className="ev-legend__pin" aria-hidden="true" />
        <span className="ev-legend__title">{t('canvas.legend')}</span>
        {(activeKind || hasHiddenRel) && (
          <span className="ml-0.5 rounded bg-amber-700/15 px-1 py-0.5 text-[9px] tracking-normal text-amber-900">
            已筛选
          </span>
        )}
        {open ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
      </button>

      {open && (
        <div className="ev-legend__body">
          <ul className="ev-legend__list">
            {(Object.keys(NODE_KIND_LABEL) as NodeKind[]).map((kind) => {
              const isSelected = activeKind === kind;
              const label = NODE_KIND_LABEL[kind][lang];
              return (
                <li key={kind}>
                  <button
                    type="button"
                    onClick={() => onSelectKind?.(isSelected ? null : kind)}
                    className={cn(
                      'flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left transition-colors hover:bg-amber-900/10',
                      isSelected && 'bg-amber-800/15 font-semibold text-amber-950'
                    )}
                    title={`点击仅高亮「${label}」`}
                  >
                    <span className="ev-swatch" style={{ background: KIND_COLOR[kind] }} />
                    <span>{label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="ev-legend__rule" aria-hidden="true" />
          <ul className="ev-legend__list">
            {(Object.keys(EDGE_RELATION_LABEL) as EdgeRelation[]).map((rel) => {
              const s = STRING_STYLE[rel];
              const hidden = hiddenEdgeRelations?.has(rel) ?? false;
              const label = EDGE_RELATION_LABEL[rel][lang];
              return (
                <li key={rel}>
                  <button
                    type="button"
                    onClick={() => onToggleEdgeRelation?.(rel)}
                    className={cn(
                      'flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left transition-colors hover:bg-amber-900/10',
                      hidden && 'opacity-40 line-through'
                    )}
                    title={hidden ? `点击恢复显示「${label}」连线` : `点击隐藏「${label}」连线`}
                  >
                    <svg width="20" height="6" viewBox="0 0 20 6" aria-hidden="true">
                      <line
                        x1="1"
                        y1="3"
                        x2="19"
                        y2="3"
                        stroke={s.color}
                        strokeWidth={s.width}
                        strokeDasharray={s.dash ?? '0'}
                        strokeLinecap="round"
                      />
                    </svg>
                    <span>{label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </aside>
  );
}

/* 视口自动适配：节点增长、一键重排或从大纲跳转定位时平滑聚焦 */
function BoardViewportController({
  count,
  relayoutTick,
  focusNodeId,
  focusTick,
}: {
  count: number;
  relayoutTick: number;
  focusNodeId?: string | null;
  focusTick?: number;
}) {
  const { fitView } = useReactFlow();
  const prevCount = useRef(count);
  const prevTick = useRef(relayoutTick);
  const prevFocusTick = useRef(0);

  useEffect(() => {
    if (count > prevCount.current) {
      const t = setTimeout(() => {
        void fitView({ padding: 0.12, duration: 480, maxZoom: 1.05 });
      }, 300);
      prevCount.current = count;
      return () => clearTimeout(t);
    }
    prevCount.current = count;
  }, [count, fitView]);

  useEffect(() => {
    if (relayoutTick !== prevTick.current) {
      prevTick.current = relayoutTick;
      const t = setTimeout(() => {
        void fitView({ padding: 0.1, duration: 420, maxZoom: 1.05 });
      }, 60);
      return () => clearTimeout(t);
    }
  }, [relayoutTick, fitView]);

  useEffect(() => {
    if (!focusNodeId || !focusTick || focusTick === prevFocusTick.current) return;
    prevFocusTick.current = focusTick;
    const t = setTimeout(() => {
      void fitView({ nodes: [{ id: focusNodeId }], padding: 0.45, duration: 460, maxZoom: 1.15 });
    }, 120);
    return () => clearTimeout(t);
  }, [focusNodeId, focusTick, fitView]);

  return null;
}

type FlowSelectionBridgeApi = {
  hitTestRect: (p1: { x: number; y: number }, p2: { x: number; y: number }) => string[];
};

function FlowSelectionBridge({ apiRef }: { apiRef: React.MutableRefObject<FlowSelectionBridgeApi | null> }) {
  const { screenToFlowPosition, getNodes } = useReactFlow<EvidenceFlowNode>();

  useEffect(() => {
    apiRef.current = {
      hitTestRect: (p1, p2) => {
        const f1 = screenToFlowPosition(p1);
        const f2 = screenToFlowPosition(p2);
        const minX = Math.min(f1.x, f2.x);
        const minY = Math.min(f1.y, f2.y);
        const maxX = Math.max(f1.x, f2.x);
        const maxY = Math.max(f1.y, f2.y);
        const hits: string[] = [];
        for (const n of getNodes()) {
          const w = n.measured?.width ?? 248;
          const h = n.measured?.height ?? 150;
          const nx1 = n.position.x;
          const ny1 = n.position.y;
          const nx2 = nx1 + w;
          const ny2 = ny1 + h;
          if (nx1 <= maxX && nx2 >= minX && ny1 <= maxY && ny2 >= minY) {
            hits.push(n.id);
          }
        }
        return hits;
      },
    };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef, screenToFlowPosition, getNodes]);

  return null;
}

/** 单点订阅选中节点 ID 并同步到 BoardFocusStore，替代每条边各自 O(N) 遍历 s.nodes */
function BoardSelectionSync({ store }: { store: BoardFocusStore }) {
  const selectedKey = useStore((s) => {
    let key = '';
    for (const n of s.nodes) {
      if (n.selected) key += (key ? ',' : '') + n.id;
    }
    return key;
  });

  useEffect(() => {
    store.setSelectedNodeIds(selectedKey ? selectedKey.split(',') : []);
  }, [selectedKey, store]);

  return null;
}

/* ---------------- 主组件 ---------------- */

export function EvidenceBoard(props: EvidenceBoardProps) {
  return (
    <ReactFlowProvider>
      <EvidenceBoardInner {...props} />
    </ReactFlowProvider>
  );
}

function EvidenceBoardInner({
  nodes,
  edges,
  liveIds,
  activeKind = null,
  onActiveKindChange,
  highlightIds = null,
  forceAutoLayout = false,
  layoutMode = 'grid',
  focusEdgesOnly = false,
  hiddenEdgeRelations,
  onToggleEdgeRelation,
  showAllLabels = false,
  relayoutTick = 0,
  focusNodeId = null,
  focusTick = 0,
  selectMode = false,
  selectedIds,
  onToggleSelect,
  onBoxSelect,
  activeTags,
  onTagClick,
  onNodeClick,
  onPositionsChange,
  organizeSignal,
  search,
  hiddenKinds,
  hiddenLevels,
  className,
}: EvidenceBoardProps) {
  const t = useT();
  const focusStore = useMemo(() => new BoardFocusStore(), []);
  useEffect(() => () => focusStore.dispose(), [focusStore]);
  const [shiftHeld, setShiftHeld] = useState(false);
  const [marquee, setMarquee] = useState<{
    startX: number;
    startY: number;
    curX: number;
    curY: number;
    startClientX: number;
    startClientY: number;
    curClientX: number;
    curClientY: number;
  } | null>(null);
  const boardRef = useRef<HTMLDivElement | null>(null);
  const bridgeRef = useRef<FlowSelectionBridgeApi | null>(null);

  useEffect(() => {
    if (!selectMode) {
      setShiftHeld(false);
      setMarquee(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') setShiftHeld(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') setShiftHeld(false);
    };
    const onBlur = () => setShiftHeld(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [selectMode]);

  useEffect(() => {
    if (!marquee) return;
    const onMove = (e: PointerEvent) => {
      const rect = boardRef.current?.getBoundingClientRect();
      if (!rect) return;
      setMarquee((prev) =>
        prev
          ? {
              ...prev,
              curX: e.clientX - rect.left,
              curY: e.clientY - rect.top,
              curClientX: e.clientX,
              curClientY: e.clientY,
            }
          : null
      );
    };
    const onUp = (e: PointerEvent) => {
      const dx = Math.abs(e.clientX - marquee.startClientX);
      const dy = Math.abs(e.clientY - marquee.startClientY);
      if ((dx > 6 || dy > 6) && bridgeRef.current) {
        const hitIds = bridgeRef.current.hitTestRect(
          { x: marquee.startClientX, y: marquee.startClientY },
          { x: e.clientX, y: e.clientY }
        );
        if (hitIds.length > 0) {
          onBoxSelect?.(hitIds);
        }
      }
      setMarquee(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [marquee, onBoxSelect]);

  const handleBoardPointerDownCapture = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!selectMode || !e.shiftKey || e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('.ev-legend, .ev-controls, .ev-minimap')) return;
      const rect = boardRef.current?.getBoundingClientRect();
      if (!rect) return;
      e.preventDefault();
      e.stopPropagation();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      setMarquee({
        startX: x,
        startY: y,
        curX: x,
        curY: y,
        startClientX: e.clientX,
        startClientY: e.clientY,
        curClientX: e.clientX,
        curClientY: e.clientY,
      });
    },
    [selectMode]
  );

  // 仅在缺失坐标或需要自动修复时才执行 dagre/分层布局，避免日常更新白算 O(N log N) 排版
  const isLargeBoard = nodes.length >= 35;
  const hasMissingPosition = useMemo(() => nodes.some((n) => !n.position), [nodes]);
  const needsAutoRepair = useMemo(() => forceAutoLayout || hasOverlapOrCramped(nodes), [forceAutoLayout, nodes]);
  const layout = useMemo(
    () => (needsAutoRepair || hasMissingPosition ? computeBoardLayout(nodes, edges, layoutMode) : {}),
    [needsAutoRepair, hasMissingPosition, nodes, edges, layoutMode]
  );
  const liveSet = useMemo(() => new Set(liveIds ?? []), [liveIds]);
  const activeTagSet = useMemo(() => (activeTags?.length ? new Set(activeTags) : null), [activeTags]);

  // 邻接表：悬停卡片时高亮自身及其直连卡片，其余轻度退让（同步到外置 focusStore，零全图重渲染）
  const neighborMap = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const e of edges) {
      if (!map.has(e.source)) map.set(e.source, new Set());
      if (!map.has(e.target)) map.set(e.target, new Set());
      map.get(e.source)!.add(e.target);
      map.get(e.target)!.add(e.source);
    }
    return map;
  }, [edges]);

  useEffect(() => {
    focusStore.syncBoardMeta(neighborMap, selectMode, isLargeBoard);
  }, [focusStore, neighborMap, selectMode, isLargeBoard]);

  const matchedIds = useMemo(() => {
    if (highlightIds && highlightIds.size > 0) return highlightIds;
    if (!activeKind) return null;
    return new Set(nodes.filter((n) => n.kind === activeKind).map((n) => n.id));
  }, [nodes, activeKind, highlightIds]);

  // 搜索（Task 17）：命中卡 is-hit 高亮，未命中 is-dimmed 压暗（不隐藏，保留空间布局）
  const q = (search ?? '').trim();
  const matchOf = useCallback((n: BoardNode) => nodeMatchesSearch(n, q), [q]);

  // 类型 / 等级筛选：被隐藏类型的卡片 hidden；带隐藏等级的 evidence 卡 hidden；连线端点任一隐藏则连线隐藏
  const hiddenIdSet = useMemo(() => {
    const s = new Set<string>();
    if (hiddenKinds && hiddenKinds.size > 0) {
      for (const n of nodes) if (hiddenKinds.has(n.kind)) s.add(n.id);
    }
    if (hiddenLevels && hiddenLevels.size > 0) {
      for (const n of nodes) {
        if (n.kind === 'evidence' && n.level && hiddenLevels.has(n.level)) s.add(n.id);
      }
    }
    return s;
  }, [nodes, hiddenKinds, hiddenLevels]);

  const rfNodes = useMemo<EvidenceFlowNode[]>(
    () =>
      nodes.map((n) => {
        const searchHit = q ? matchOf(n) : false;
        const filterDimmed = (matchedIds ? !matchedIds.has(n.id) : false) || (q ? !searchHit : false);
        return {
          id: n.id,
          type: n.kind,
          hidden: hiddenIdSet.has(n.id),
          position:
            needsAutoRepair || !n.position
              ? (layout[n.id] ?? { x: 0, y: 0 })
              : n.position,
          data: {
            ...n,
            live: liveSet.has(n.id),
            dimmed: filterDimmed,
            hit: searchHit,
            selectMode,
            multiSelected: selectMode && (selectedIds?.has(n.id) ?? false),
            activeTagSet,
            onTagClick,
          },
        };
      }),
    [nodes, layout, needsAutoRepair, liveSet, matchedIds, hiddenIdSet, q, matchOf, selectMode, selectedIds, activeTagSet, onTagClick]
  );

  const rfEdges = useMemo<EvidenceFlowEdge[]>(() => {
    const visibleEdges = hiddenEdgeRelations?.size
      ? edges.filter((e) => !hiddenEdgeRelations.has(e.relation))
      : edges;
    const outCount = new Map<string, number>();
    const outSeen = new Map<string, number>();
    for (const e of visibleEdges) {
      outCount.set(e.source, (outCount.get(e.source) ?? 0) + 1);
    }

    const nodeById = new Map(nodes.map((n) => [n.id, n] as const));
    const hitOf = (id: string): boolean => {
      if (!q) return true;
      const n = nodeById.get(id);
      return n ? matchOf(n) : false;
    };

    return visibleEdges.map((e) => {
      const idx = outSeen.get(e.source) ?? 0;
      outSeen.set(e.source, idx + 1);
      const total = outCount.get(e.source) ?? 1;
      const spreadOffset = total <= 1 ? 0 : (idx / (total - 1)) * 2 - 1;

      const bothHit = hitOf(e.source) && hitOf(e.target);
      const dimmed =
        (matchedIds ? !matchedIds.has(e.source) && !matchedIds.has(e.target) : false) || !bothHit;

      return {
        id: e.id,
        source: e.source,
        target: e.target,
        type: 'string',
        hidden: hiddenIdSet.has(e.source) || hiddenIdSet.has(e.target),
        data: {
          relation: e.relation,
          label: e.label,
          spreadOffset,
          showAllLabels,
          focusEdgesOnly,
          dimmed,
        },
      };
    });
  }, [edges, nodes, hiddenEdgeRelations, matchedIds, hiddenIdSet, q, matchOf, showAllLabels, focusEdgesOnly]);

  const [flowNodes, setFlowNodes] = useState<EvidenceFlowNode[]>(rfNodes);
  const flowNodesRef = useRef<EvidenceFlowNode[]>(flowNodes);
  flowNodesRef.current = flowNodes;

  const rafRef = useRef(0);
  const organizingRef = useRef(false);
  const fitTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(
    () => () => {
      cancelAnimationFrame(rafRef.current);
      if (fitTimerRef.current) clearTimeout(fitTimerRef.current);
    },
    []
  );

  useEffect(() => {
    setFlowNodes((prev) => {
      if (organizingRef.current) return prev;
      if (prev.length === 0) return rfNodes;
      const prevMap = new Map(prev.map((n) => [n.id, n]));
      let changed = prev.length !== rfNodes.length;
      const nextList = rfNodes.map((next, idx) => {
        const old = prevMap.get(next.id);
        if (!old) {
          changed = true;
          return next;
        }
        const od = old.data;
        const nd = next.data;
        const same =
          old.type === next.type &&
          old.hidden === next.hidden &&
          old.position.x === next.position.x &&
          old.position.y === next.position.y &&
          od.createdAt === nd.createdAt &&
          od.title === nd.title &&
          od.content === nd.content &&
          od.level === nd.level &&
          od.starred === nd.starred &&
          od.status === nd.status &&
          od.confidence === nd.confidence &&
          od.sourceRef === nd.sourceRef &&
          od.sourceUrl === nd.sourceUrl &&
          od.tags === nd.tags &&
          od.live === nd.live &&
          od.dimmed === nd.dimmed &&
          od.hit === nd.hit &&
          od.selectMode === nd.selectMode &&
          od.multiSelected === nd.multiSelected &&
          od.activeTagSet === nd.activeTagSet &&
          od.onTagClick === nd.onTagClick;
        if (same) {
          if (!changed && prev[idx] !== old) changed = true;
          return old;
        }
        changed = true;
        return {
          ...old,
          type: next.type,
          hidden: next.hidden,
          position: next.position,
          data: next.data,
        };
      });
      return changed ? nextList : prev;
    });
  }, [rfNodes]);

  // 触发一键排版（网格多列 / 因果分层）：忽略旧坐标，重新计算位置并持久化
  const lastTickRef = useRef(relayoutTick);
  useEffect(() => {
    if (relayoutTick === lastTickRef.current) return;
    lastTickRef.current = relayoutTick;
    const fresh = computeBoardLayout(nodes, edges, layoutMode);
    const updated = nodes.map((n) => ({
      id: n.id,
      x: fresh[n.id]?.x ?? 0,
      y: fresh[n.id]?.y ?? 0,
    }));
    setFlowNodes((prev) =>
      prev.map((fn) => ({
        ...fn,
        position: fresh[fn.id] ?? fn.position,
      }))
    );
    onPositionsChange?.(updated);
  }, [relayoutTick, nodes, edges, layoutMode, onPositionsChange]);

  const handleNodesChange = useCallback((changes: NodeChange<EvidenceFlowNode>[]) => {
    setFlowNodes((nds) => applyNodeChanges(changes, nds));
  }, []);

  const handleNodeClick = useCallback(
    (_: React.MouseEvent, node: EvidenceFlowNode) => {
      if (selectMode) {
        onToggleSelect?.(node.id);
        return;
      }
      const {
        live: _live,
        dimmed: _dimmed,
        selectMode: _selectMode,
        multiSelected: _multiSelected,
        activeTagSet: _activeTagSet,
        onTagClick: _onTagClick,
        ...boardNode
      } = node.data;
      onNodeClick?.(boardNode);
    },
    [selectMode, onToggleSelect, onNodeClick]
  );

  const handleNodeMouseEnter = useCallback(
    (_: React.MouseEvent, node: EvidenceFlowNode) => {
      focusStore.setHoveredNodeId(node.id);
    },
    [focusStore]
  );

  const handleNodeMouseLeave = useCallback(() => {
    focusStore.setHoveredNodeId(null);
  }, [focusStore]);

  // 拖拽松手后自动推开碰撞卡片，确保画布始终零重叠（通过 ref 稳定回调引用，避免拖拽每帧重建）
  const handleNodeDragStop = useCallback(
    (_: unknown, draggedNode: EvidenceFlowNode) => {
      const raw = flowNodesRef.current.map((n) => ({ id: n.id, x: n.position.x, y: n.position.y }));
      const resolved = resolveCollisions(raw, draggedNode.id);
      const posMap = new Map(resolved.map((p) => [p.id, p]));
      setFlowNodes((prev) =>
        prev.map((fn) => {
          const p = posMap.get(fn.id);
          return p ? { ...fn, position: { x: p.x, y: p.y } } : fn;
        })
      );
      onPositionsChange?.(resolved);
    },
    [onPositionsChange]
  );

  const { fitView } = useReactFlow();

  const runOrganize = useCallback(() => {
    if (nodes.length === 0) return;
    // 打断上一场动画，从当前位置接着整
    cancelAnimationFrame(rafRef.current);
    organizingRef.current = true;
    const target = layoutBoard(nodes, edges);
    const snapshot = new Map(flowNodes.map((n) => [n.id, n.position]));

    const DURATION = 620;
    const t0 = performance.now();
    const easeOutCubic = (p: number) => 1 - Math.pow(1 - p, 3);

    const step = (ts: number) => {
      const p = Math.min(1, (ts - t0) / DURATION);
      const e = easeOutCubic(p);
      setFlowNodes((prev) =>
        prev.map((n) => {
          const to = target[n.id];
          const from = snapshot.get(n.id) ?? n.position;
          if (!to) return n;
          return {
            ...n,
            position: { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e },
          };
        })
      );
      if (p < 1) {
        rafRef.current = requestAnimationFrame(step);
        return;
      }
      // 完成：烘焙最终位置（乐观更新 + 落库）并拉回全景
      rafRef.current = 0;
      organizingRef.current = false;
      onPositionsChange?.(
        nodes.map((n) => {
          const to = target[n.id] ?? n.position ?? { x: 0, y: 0 };
          return { id: n.id, x: to.x, y: to.y };
        })
      );
      fitTimerRef.current = setTimeout(() => void fitView({ padding: 0.18, duration: 650, maxZoom: 1 }), 80);
      toast.success(t('canvas.organized'));
    };
    rafRef.current = requestAnimationFrame(step);
  }, [nodes, edges, flowNodes, onPositionsChange, fitView, t]);

  // 触发器走 ref，避免 organizeSignal 每次递增都重建回调依赖
  const runOrganizeRef = useRef(runOrganize);
  useEffect(() => {
    runOrganizeRef.current = runOrganize;
  });
  useEffect(() => {
    if (organizeSignal != null && organizeSignal > 0) runOrganizeRef.current();
  }, [organizeSignal]);

  return (
    <BoardFocusContext.Provider value={focusStore}>
      <div className={cn('corkboard-frame', className)}>
        <div
          ref={boardRef}
          onPointerDownCapture={handleBoardPointerDownCapture}
          className={cn(
            'corkboard',
            isLargeBoard && 'is-large-board',
            selectMode && shiftHeld && 'cursor-crosshair select-none'
          )}
        >
        <ReactFlow<EvidenceFlowNode, EvidenceFlowEdge>
          nodes={flowNodes}
          edges={rfEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={handleNodesChange}
          onNodeClick={handleNodeClick}
          onNodeMouseEnter={handleNodeMouseEnter}
          onNodeMouseLeave={handleNodeMouseLeave}
          onNodeDragStop={handleNodeDragStop}
          nodesConnectable={false}
          deleteKeyCode={null}
          selectionKeyCode={null}
          onlyRenderVisibleElements
          fitView
          fitViewOptions={{ padding: 0.12, maxZoom: 1.05 }}
          minZoom={0.2}
          maxZoom={1.75}
          proOptions={{ hideAttribution: true }}
        >
          {nodes.length < 60 && (
            <MiniMap
              className="ev-minimap"
              nodeColor={(n) => {
                const d = n.data as BoardNodeData | undefined;
                if (d?.kind === 'evidence' && d.level) return EVIDENCE_LEVEL_COLOR[d.level];
                return KIND_COLOR[d?.kind ?? 'question'];
              }}
              nodeStrokeColor="rgba(90,62,28,.45)"
              maskColor="rgba(70,48,22,.2)"
              maskStrokeColor="rgba(70,48,22,.5)"
              nodeBorderRadius={3}
              pannable
              zoomable
            />
          )}
          <Controls className="ev-controls" showInteractive={false} position="bottom-left" />
          <BoardViewportController
            count={nodes.length}
            relayoutTick={relayoutTick}
            focusNodeId={focusNodeId}
            focusTick={focusTick}
          />
          <FlowSelectionBridge apiRef={bridgeRef} />
          <BoardSelectionSync store={focusStore} />
        </ReactFlow>

        {/* Shift+拖拽框选套索遮罩 */}
        {marquee && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute z-30 rounded-md border-2 border-dashed border-[#9a4419] bg-[#9a4419]/15 dark:border-amber-400 dark:bg-amber-400/15"
            style={{
              left: Math.min(marquee.startX, marquee.curX),
              top: Math.min(marquee.startY, marquee.curY),
              width: Math.abs(marquee.curX - marquee.startX),
              height: Math.abs(marquee.curY - marquee.startY),
            }}
          />
        )}

        <BoardLegend
          activeKind={activeKind}
          onSelectKind={onActiveKindChange}
          hiddenEdgeRelations={hiddenEdgeRelations}
          onToggleEdgeRelation={onToggleEdgeRelation}
        />

        {/* 装饰：右下角落款橡皮章（非交互） */}
        <div className="ev-case-stamp" aria-hidden="true">
          <span className="ev-case-stamp__line1">SERENDIP LAB</span>
          <span className="ev-case-stamp__line2">{t('canvas.stamp')}</span>
        </div>
      </div>
    </div>
    </BoardFocusContext.Provider>
  );
}
