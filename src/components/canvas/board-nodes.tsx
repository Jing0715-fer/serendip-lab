'use client';

// 证据墙七种卡片节点 + nodeTypes 映射（React.memo 降渲染开销 + 证据等级徽章 + 深研课题卡）

import { memo, type CSSProperties } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { motion } from 'framer-motion';
import {
  Check,
  CircleHelp,
  FileQuestion,
  FlaskConical,
  Lightbulb,
  Microscope,
  Newspaper,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Star,
  Telescope,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { resolveCitationUrl } from '@/lib/citation';
import { EVIDENCE_LEVEL_LABEL, fmt, NODE_KIND_LABEL, useI18n, useT } from '@/lib/i18n';
import { useStudio } from '@/store/studio';
import type { BoardNode, EvidenceLevel, NodeKind } from '@/lib/types';
import { useNodeHoverDimmed } from './board-focus-store';

/** 节点 data：把 BoardNode 整体塞进 React Flow 的 data，外加 live / dimmed / hit / 多选 / 标签筛选标记 */
export type BoardNodeData = BoardNode & {
  live?: boolean;
  dimmed?: boolean;
  hit?: boolean;
  selectMode?: boolean;
  multiSelected?: boolean;
  activeTagSet?: Set<string> | null;
  onTagClick?: (tag: string) => void;
};
export type EvidenceFlowNode = Node<BoardNodeData>;

/** id → 稳定微旋转（-1.4° ~ 1.4°），保留手钉纸感同时保持文字锐利易读 */
function tiltOf(id: string): number {
  let h = 7;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return ((Math.abs(h) % 29) / 10) - 1.4;
}

const KIND_ICON: Record<NodeKind, LucideIcon> = {
  question: CircleHelp,
  hypothesis: Lightbulb,
  evidence: Microscope,
  insight: Sparkles,
  source: Newspaper,
  gap: FileQuestion,
  topic: Telescope,
};

const PIN_CLASS: Record<NodeKind, string> = {
  question: 'ev-pin--red',
  hypothesis: 'ev-pin--copper',
  evidence: 'ev-pin--darkred',
  insight: 'ev-pin--brass',
  source: 'ev-pin--gray',
  gap: 'ev-pin--brass',
  topic: 'ev-pin--gold',
};

/** 七种卡片的主题色（MiniMap 与图例共用）；topic 用重琥珀，在软木板上最醒目 */
export const KIND_COLOR: Record<NodeKind, string> = {
  question: '#f4d57a',
  hypothesis: '#bce2cf',
  evidence: '#fffdf7',
  insight: '#f7c89c',
  source: '#ece9e1',
  gap: '#fffbf0',
  topic: '#d97706',
};

export const EVIDENCE_LEVEL_COLOR: Record<EvidenceLevel, string> = {
  user: '#8b5cf6',
  rct: '#10b981',
  cohort: '#14b8a6',
  animal: '#f59e0b',
  invitro: '#f97316',
  computational: '#78716c',
};

function areCardPropsEqual(
  prev: Readonly<NodeProps<EvidenceFlowNode>>,
  next: Readonly<NodeProps<EvidenceFlowNode>>
): boolean {
  if (prev.id !== next.id || prev.selected !== next.selected) return false;
  const a = prev.data;
  const b = next.data;
  if (a === b) return true;
  return (
    a.kind === b.kind &&
    a.title === b.title &&
    a.content === b.content &&
    a.sourceRef === b.sourceRef &&
    a.sourceUrl === b.sourceUrl &&
    a.confidence === b.confidence &&
    a.level === b.level &&
    a.starred === b.starred &&
    a.status === b.status &&
    a.tags === b.tags &&
    a.live === b.live &&
    a.dimmed === b.dimmed &&
    a.hit === b.hit &&
    a.selectMode === b.selectMode &&
    a.multiSelected === b.multiSelected &&
    a.activeTagSet === b.activeTagSet &&
    a.onTagClick === b.onTagClick
  );
}

const CardBase = memo(function CardBase({ id, data, selected }: NodeProps<EvidenceFlowNode>) {
  const hoverDimmed = useNodeHoverDimmed(id);
  const kind: NodeKind = data.kind;
  const lang = useI18n((s) => s.lang);
  const t = NODE_KIND_LABEL[kind][lang];
  const Icon = KIND_ICON[kind];
  const tilt = tiltOf(id);
  const live = data.live === true;
  const dimmed = data.dimmed === true || hoverDimmed;
  const selectMode = data.selectMode === true;
  const multiSelected = data.multiSelected === true;
  const rawTags = Array.isArray(data.tags) ? data.tags.map((tag) => tag.trim()).filter(Boolean) : [];
  const isUnverifiedRef = rawTags.includes('unverified-ref');
  const visibleTags = rawTags.filter((tag) => tag !== 'unverified-ref');
  const activeTagSet = data.activeTagSet ?? null;
  const isCitedEvidence = (kind === 'evidence' || kind === 'source') && Boolean(data.sourceRef);
  const sourceHref = resolveCitationUrl(data.sourceRef, data.sourceUrl);
  const hasMeta = Boolean((data.level && kind === 'evidence') || data.sourceRef || data.confidence != null || data.starred);

  const card = (
    <article
      style={{ '--tilt': `${tilt.toFixed(2)}deg` } as CSSProperties}
      className={cn(
        'ev-card',
        `ev-card--${kind}`,
        selected && !selectMode && 'is-selected',
        live && 'is-live',
        dimmed && 'is-dimmed',
        data.hit && 'is-hit',
        selectMode && 'cursor-pointer',
        multiSelected && 'ring-2 ring-[#9a4419] ring-offset-2 ring-offset-[#d9c7ad] shadow-md dark:ring-amber-400 dark:ring-offset-stone-900'
      )}
    >
      {/* 多选复选框角标（左上角，避开居中图钉与右上待查角标） */}
      {selectMode && (
        <span
          aria-hidden="true"
          className={cn(
            'absolute left-1.5 top-1.5 z-20 flex h-5 w-5 items-center justify-center rounded-md border shadow-xs transition-colors',
            multiSelected
              ? 'border-[#9a4419] bg-[#9a4419] text-amber-50 dark:border-amber-400 dark:bg-amber-500 dark:text-stone-950'
              : 'border-stone-400/90 bg-white/90 text-transparent dark:border-stone-500 dark:bg-stone-900/90'
          )}
        >
          <Check size={12} strokeWidth={3} />
        </span>
      )}

      {/* 图钉：顶部中央 */}
      <span className={cn('ev-pin', PIN_CLASS[kind])} aria-hidden="true" />

      {/* 把手：隐形锚点 */}
      <Handle type="target" position={Position.Left} className="ev-handle" />
      <Handle type="source" position={Position.Right} className="ev-handle" />

      {/* 底纹水印：右下角淡图标 */}
      <Icon className="ev-card__watermark" aria-hidden="true" />

      <div className="ev-card__inner">
        <header className="ev-card__head">
          <Icon className="ev-card__glyph" size={13} strokeWidth={2.2} aria-hidden="true" />
          <h4 className="ev-card__title">{data.title}</h4>
        </header>
        <p className="ev-card__body">{data.content}</p>
      </div>

      {visibleTags.length > 0 && (
        <div className="relative z-10 flex flex-wrap items-center gap-1 px-2.5 pb-1.5 pt-0.5">
          {visibleTags.slice(0, 3).map((tag) => {
            const isActive = activeTagSet?.has(tag) ?? false;
            return (
              <button
                key={tag}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  data.onTagClick?.(tag);
                }}
                className={cn(
                  'nodrag nopan max-w-[96px] truncate rounded-full border px-1.5 py-[1px] text-[9.5px] font-medium leading-tight transition-colors',
                  isActive
                    ? 'border-emerald-700 bg-emerald-700 text-emerald-50 shadow-2xs'
                    : 'border-stone-400/50 bg-white/75 text-stone-700 hover:border-emerald-600/70 hover:bg-emerald-50/90 hover:text-emerald-900 dark:border-stone-600/70 dark:bg-stone-900/60 dark:text-stone-300'
                )}
                title={isActive ? `点击取消筛选标签 #${tag}` : `点击按标签 #${tag} 筛选证据墙`}
              >
                #{tag}
              </button>
            );
          })}
          {visibleTags.length > 3 && (
            <span
              className="rounded-full bg-stone-500/15 px-1.5 py-[1px] text-[9.5px] font-medium text-stone-600 dark:text-stone-300"
              title={visibleTags.slice(3).map((tag) => `#${tag}`).join('、')}
            >
              +{visibleTags.length - 3}
            </span>
          )}
        </div>
      )}

      {hasMeta && (
        <footer className="ev-card__meta">
          {data.level && kind === 'evidence' && (
            <span className={`ev-level ev-level--${data.level}`} title={EVIDENCE_LEVEL_LABEL[data.level][lang]}>
              {EVIDENCE_LEVEL_LABEL[data.level][lang]}
            </span>
          )}
          {data.sourceRef ? (
            sourceHref ? (
              <a
                href={sourceHref}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className={cn(
                  'ev-chip nodrag nopan inline-flex items-center gap-1 transition-colors hover:border-emerald-700/60 hover:bg-white hover:text-emerald-900',
                  isUnverifiedRef && 'border-amber-500/60 bg-amber-100/80 text-amber-900 dark:bg-amber-950/60 dark:text-amber-300'
                )}
                title={`点击直达原文：${sourceHref}${isUnverifiedRef ? '（引用待核实）' : ''}`}
              >
                {isUnverifiedRef ? (
                  <ShieldAlert size={10} className="shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
                ) : isCitedEvidence ? (
                  <ShieldCheck size={10} className="shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                ) : null}
                <span className="max-w-[118px] truncate underline decoration-current/35 underline-offset-1">{data.sourceRef}</span>
              </a>
            ) : (
              <span
                className={cn(
                  'ev-chip inline-flex items-center gap-1',
                  isUnverifiedRef && 'border-amber-500/60 bg-amber-100/80 text-amber-900 dark:bg-amber-950/60 dark:text-amber-300'
                )}
                title={isUnverifiedRef ? '引用待核实（未在本会话检索结果中查证）' : '已核验来源'}
              >
                {isUnverifiedRef ? (
                  <ShieldAlert size={10} className="shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
                ) : isCitedEvidence ? (
                  <ShieldCheck size={10} className="shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                ) : null}
                <span className="max-w-[118px] truncate">{data.sourceRef}</span>
              </span>
            )
          ) : null}
          {data.confidence != null ? (
            <span className="ev-conf">置信 {data.confidence.toFixed(2)}</span>
          ) : null}
          {data.starred ? (
            <span className="ev-star ml-auto" title="星标">
              <Star size={11} strokeWidth={0} fill="currentColor" aria-hidden="true" />
            </span>
          ) : null}
        </footer>
      )}

      {/* 待查角标（gap 专属） */}
      {kind === 'gap' && <span className="ev-gap-flag">{t}</span>}
    </article>
  );

  // 仅对 live 新钉卡片启用 framer-motion spring 动画，其余静态节点直接原生 div 渲染以提升 60fps 拖拽流畅度
  if (live) {
    return (
      <motion.div
        className="ev-node"
        initial={{ scale: 0.72, rotate: -6, opacity: 0, y: -12 }}
        animate={{ scale: 1, rotate: 0, opacity: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 280, damping: 18, mass: 0.85 }}
      >
        {card}
      </motion.div>
    );
  }

  return <div className="ev-node">{card}</div>;
}, areCardPropsEqual);

/* 深研课题卡（Task 14）：引擎的最终产出，视觉权重最高。
 * 金箔质感 + 琥珀光晕 + 望远镜图钉 + 评分 chips（tags 承载）+ 推荐徽标（starred），
 * 卡面更宽更醒目；tags 由后端写入（新颖/可行/影响评分）。 */
export function TopicNode({ id, data, selected }: NodeProps<EvidenceFlowNode>) {
  const lang = useI18n((s) => s.lang);
  const t = useT();
  const exploration = useStudio((s) => s.explorations[id] ?? null);
  const exploreBusy = useStudio((s) => s.exploreBusy[id] ?? null);
  const openExplore = useStudio((s) => s.openExplore);
  const kindLabel = NODE_KIND_LABEL.topic[lang];
  const Icon = KIND_ICON.topic;
  const tilt = tiltOf(id);
  const live = data.live === true;
  const tags = (data.tags ?? []).filter(Boolean).slice(0, 3);
  const detail = data.detail?.trim() ?? '';
  const recommended = data.starred === true;

  return (
    <motion.div
      className="ev-node"
      initial={live ? { scale: 0.6, rotate: -9, opacity: 0, y: -14 } : false}
      animate={{ scale: 1, rotate: 0, opacity: 1, y: 0 }}
      transition={
        live
          ? { type: 'spring', stiffness: 260, damping: 15, mass: 0.9 }
          : { duration: 0 }
      }
    >
      <article
        style={{ '--tilt': `${tilt.toFixed(2)}deg` } as CSSProperties}
        className={cn(
          'ev-card',
          'ev-card--topic',
          selected && 'is-selected',
          live && 'is-live',
          data.dimmed && 'is-dimmed',
          data.hit && 'is-hit'
        )}
      >
        {/* 金色大图钉 */}
        <span className={cn('ev-pin', PIN_CLASS.topic)} aria-hidden="true" />

        <Handle type="target" position={Position.Left} className="ev-handle" />
        <Handle type="source" position={Position.Right} className="ev-handle" />

        {/* 底纹水印：望远镜 */}
        <Icon className="ev-card__watermark" aria-hidden="true" />

        <div className="ev-card__inner">
          <header className="ev-card__head">
            <Icon className="ev-card__glyph" size={13} strokeWidth={2.2} aria-hidden="true" />
            <h4 className="ev-card__title ev-topic-title">{data.title}</h4>
            <span className="ev-kind-chip ev-kind-chip--topic">{kindLabel}</span>
          </header>
          <p className="ev-card__body ev-topic-body">{data.content}</p>

          {detail && (
            <p className="ev-card__detail">
              <span className="ev-card__detail-mark" aria-hidden="true">❝</span>
              {detail}
            </p>
          )}

          {/* 评分 chips（后端写入 tags：新颖 n / 可行 n / 影响 n） */}
          {tags.length > 0 && (
            <div className="ev-card__tags ev-topic-tags">
              {tags.map((tag) => (
                <span key={tag} className="ev-tag ev-tag--topic">
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* 推荐深挖徽标（starred 由后端在 recommended=true 时置位） */}
        {recommended && (
          <span className="ev-topic-ribbon" title={t('topic.recommended')}>
            <Star size={10} strokeWidth={0} fill="currentColor" aria-hidden="true" />
            {t('topic.recommended')}
          </span>
        )}

        {/* 探索方案入口（Task 16）：生成具体方案 → 反馈结果 → 继续推导闭环 */}
        <div className="ev-topic-explore">
          <button
            type="button"
            title={t('topic.exploreOpen')}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              openExplore(id);
            }}
            className="ev-topic-explore-btn"
          >
            {exploreBusy ? (
              <span className="ev-explore-spin" aria-hidden="true">⏳</span>
            ) : (
              <FlaskConical size={10} strokeWidth={2.4} aria-hidden="true" />
            )}
            {exploration && exploration.rounds.length > 0
              ? fmt(t('topic.exploreRounds'), { n: exploration.rounds.length })
              : t('topic.explore')}
          </button>
        </div>
      </article>
    </motion.div>
  );
}

/** 模块级常量：避免每次渲染重建导致 React Flow 报错 */
export const nodeTypes = {
  question: CardBase,
  hypothesis: CardBase,
  evidence: CardBase,
  insight: CardBase,
  source: CardBase,
  gap: CardBase,
  topic: TopicNode,
} as const;
