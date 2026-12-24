'use client';

// 红绳边 · v4 —— 真实侦探墙「图钉对图钉」垂坠红绳 + 同列外绕走廊 + 悬停/选中按需显标 + 暗色高对比度变量
import { memo, type CSSProperties } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  useInternalNode,
  type Edge,
  type EdgeProps,
} from '@xyflow/react';
import type { EdgeRelation } from '@/lib/types';
import { useEdgeFocusMask } from './board-focus-store';

export type StringEdgeData = {
  relation: EdgeRelation;
  label?: string | null;
  /** 错峰参数 (-1 ~ 1)，让同一图钉引出的多根红绳自然分层不重叠 */
  spreadOffset?: number;
  /** 是否强制显示全部连线标签 */
  showAllLabels?: boolean;
  /** 焦点连线模式：未悬停/选中时全局边退为极淡丝线，避免大图连线蜘蛛网 */
  focusEdgesOnly?: boolean;
  /** 类型/搜索筛选未命中时淡化 */
  dimmed?: boolean;
};
export type EvidenceFlowEdge = Edge<StringEdgeData>;

/** 五种关系 → 绳子颜色 / 粗细 / 虚线节奏（图例与边共用同一份真源） */
export const STRING_STYLE: Record<
  EdgeRelation,
  { color: string; width: number; dash?: string; ring?: boolean }
> = {
  supports: { color: 'var(--string-supports)', width: 2.1, ring: true },
  contradicts: { color: 'var(--string-contradicts)', width: 2.0, dash: '7 4' },
  relates: { color: 'var(--string-relates)', width: 1.75 },
  derives: { color: 'var(--string-derives)', width: 1.85, dash: '2 5' },
  answers: { color: 'var(--string-answers)', width: 2.1 },
};

type Box = { x: number; y: number; w: number; h: number };
type Pt = { x: number; y: number };

function nodeBox(internal: ReturnType<typeof useInternalNode>): Box | null {
  if (!internal) return null;
  const pos = internal.internals.positionAbsolute;
  const w = internal.measured?.width ?? 224;
  const h = internal.measured?.height ?? 138;
  return { x: pos.x, y: pos.y, w, h };
}

/** 真实图钉坐标：位于卡片顶部中央边缘（与 .ev-pin top: -4px 对齐） */
function pinAnchor(box: Box): Pt {
  return { x: box.x + box.w / 2, y: box.y + 1 };
}

/** 图钉对图钉的自然绳索曲线：跨列垂坠弧 + 同列侧边走廊外绕 */
function pinRopePath(
  a: Pt,
  b: Pt,
  spreadOffset: number
): { d: string; mx: number; my: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const span = Math.hypot(dx, dy);

  // 同列或近似垂直连接：向侧边走廊轻柔外绕，避免红绳径直穿过卡片正文
  if (Math.abs(dx) < 90) {
    const dir = spreadOffset >= 0 ? 1 : -1;
    const bow = Math.min(130, Math.max(54, Math.abs(dy) * 0.24)) + Math.abs(spreadOffset) * 26;
    const cx = (a.x + b.x) / 2 + dir * bow;
    const cy = (a.y + b.y) / 2;
    const d = `M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}`;
    const mx = 0.25 * a.x + 0.5 * cx + 0.25 * b.x;
    const my = 0.25 * a.y + 0.5 * cy + 0.25 * b.y;
    return { d, mx, my };
  }

  // 跨列连接：模拟红绳自重轻微垂坠（长跨度适度下垂，带微小错峰避免重影）
  const baseSag = Math.min(46, Math.max(14, span * 0.085));
  const sag = baseSag + spreadOffset * 14;
  const cx = (a.x + b.x) / 2;
  const cy = (a.y + b.y) / 2 + sag;
  const d = `M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}`;
  const mx = 0.25 * a.x + 0.5 * cx + 0.25 * b.x;
  const my = 0.25 * a.y + 0.5 * cy + 0.25 * b.y;
  return { d, mx, my };
}

const StringEdge = memo(function StringEdge({
  id,
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  data,
  selected,
}: EdgeProps<EvidenceFlowEdge>) {
  const style = STRING_STYLE[data?.relation ?? 'relates'];
  const srcNode = useInternalNode(source);
  const tgtNode = useInternalNode(target);

  // O(1) 位掩码订阅（替代原本每条边 O(N) 遍历 s.nodes 的瓶颈）
  const focusMask = useEdgeFocusMask(source, target);
  const hoverHit = (focusMask & 1) !== 0;
  const hoverOther = (focusMask & 2) !== 0;
  const selHit = (focusMask & 4) !== 0;
  const selOther = (focusMask & 8) !== 0;
  const compact = (focusMask & 16) !== 0;

  const dimmed = data?.dimmed === true;
  const isHighlighted = Boolean(selected || selHit || hoverHit);
  const isGhost = Boolean(dimmed || selOther || hoverOther);

  const srcBox = nodeBox(srcNode);
  const tgtBox = nodeBox(tgtNode);
  const a: Pt = srcBox ? pinAnchor(srcBox) : { x: sourceX, y: sourceY };
  const b: Pt = tgtBox ? pinAnchor(tgtBox) : { x: targetX, y: targetY };

  const { d: path, mx, my } = pinRopePath(a, b, data?.spreadOffset ?? 0);
  const label = data?.label ?? null;

  const quietNonFocus = data?.focusEdgesOnly === true && !isHighlighted;
  // 焦点连线模式下：非焦点边退为 0.05/0.03 极淡底纹，悬停/选中立即高亮至 0.98；全量模式下保持 0.56 柔和通透
  const opacity = isHighlighted
    ? 0.98
    : quietNonFocus
      ? isGhost
        ? 0.03
        : 0.05
      : isGhost
        ? 0.08
        : 0.56;
  const width = isHighlighted ? style.width + 0.85 : style.width;
  const shouldShowLabel = Boolean(
    label && (isHighlighted || (data?.showAllLabels && !isGhost && !quietNonFocus))
  );

  return (
    <>
      {!isGhost && !compact && !quietNonFocus && (
        <path
          d={path}
          fill="none"
          stroke="rgba(52,32,10,.16)"
          strokeWidth={width + 1.1}
          strokeLinecap="round"
          transform="translate(0, 1.5)"
          opacity={opacity}
          pointerEvents="none"
          vectorEffect="non-scaling-stroke"
        />
      )}

      <BaseEdge
        id={id}
        path={path}
        interactionWidth={14}
        style={{
          stroke: style.color,
          strokeWidth: width,
          strokeDasharray: style.dash,
          strokeLinecap: 'round',
          opacity,
          vectorEffect: 'non-scaling-stroke',
          transition: compact ? undefined : 'opacity 0.16s ease, stroke-width 0.16s ease',
        } as CSSProperties}
      />

      {isHighlighted && (
        <>
          <circle cx={a.x} cy={a.y} r={3.6} fill="none" stroke={style.color} strokeWidth={1.6} />
          <circle cx={b.x} cy={b.y} r={3.6} fill="none" stroke={style.color} strokeWidth={1.6} />
        </>
      )}

      {shouldShowLabel && (
        <EdgeLabelRenderer>
          <div
            className="ev-edge-tag nodrag nopan"
            style={{
              transform: `translate(-50%, -50%) translate(${mx}px, ${my}px)`,
            }}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});

export const edgeTypes = {
  string: StringEdge,
} as const;
