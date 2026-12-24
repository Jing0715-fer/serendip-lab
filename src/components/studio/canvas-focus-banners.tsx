'use client';

// canvas-focus-banners.tsx — 证据墙聚焦子栏集合：核心问题泳道 / 矛盾子图聚焦 / 单假说因果链 / 同源引用去重面板
import { AlertTriangle, CopyCheck, ExternalLink, FileDown, Flame, GitFork, GitMerge, Loader2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { NODE_KIND_LABEL, type BoardNode, type SessionFull } from '@/lib/types';
import type { ConflictCluster, DuplicateCitationGroup } from '@/lib/dedup';
import {
  buildHypothesisExecutiveSummary,
  downloadHypothesisFocusedBriefMarkdown,
  type CausalChainResult,
} from '@/lib/causal-chain';
import { buildBriefHtml, downloadBriefHtml } from '@/lib/brief-html';

export type QuestionSwimlaneItem = {
  question: BoardNode;
  chain: CausalChainResult | null;
  count: number;
  conflictCount: number;
};

export function QuestionSwimlaneBar({
  lanes,
  activeQuestionId,
  hiddenEdgeRelationsCount,
  onSelectQuestion,
  onRestoreHiddenEdges,
}: {
  lanes: QuestionSwimlaneItem[];
  activeQuestionId: string | null;
  hiddenEdgeRelationsCount: number;
  onSelectQuestion: (id: string | null) => void;
  onRestoreHiddenEdges: () => void;
}) {
  if (lanes.length < 2) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-amber-300/60 bg-[#fdf8ed]/95 px-3 py-1.5 text-[11.5px] dark:border-amber-900/50 dark:bg-[#1c1813]/95">
      <span className="shrink-0 font-semibold text-amber-900/85 dark:text-amber-300/90">
        问题泳道
      </span>
      <button
        type="button"
        onClick={() => onSelectQuestion(null)}
        className={cn(
          'rounded-full border px-2 py-0.5 text-[11px] transition-colors',
          activeQuestionId === null
            ? 'border-amber-700 bg-amber-700 font-medium text-amber-50'
            : 'border-amber-300/80 bg-white/85 text-amber-950 hover:bg-amber-100/80 dark:border-amber-800/70 dark:bg-stone-900/70 dark:text-amber-200'
        )}
      >
        全部问题 ({lanes.length})
      </button>
      {lanes.map((lane, idx) => {
        const active = activeQuestionId === lane.question.id;
        return (
          <button
            key={lane.question.id}
            type="button"
            onClick={() => onSelectQuestion(active ? null : lane.question.id)}
            className={cn(
              'inline-flex max-w-[230px] items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors',
              active
                ? 'border-amber-700 bg-amber-700 font-medium text-amber-50 shadow-2xs'
                : 'border-amber-300/80 bg-white/85 text-stone-800 hover:border-amber-500 hover:bg-amber-50 dark:border-amber-800/70 dark:bg-stone-900/70 dark:text-stone-200'
            )}
            title={`${lane.question.title}（关联 ${lane.count} 张卡片${lane.conflictCount > 0 ? ` · 含 ${lane.conflictCount} 处冲突信号` : ''}）`}
          >
            <span
              className={cn(
                'shrink-0 font-mono text-[10px] font-bold',
                active ? 'text-amber-100' : 'text-amber-700 dark:text-amber-400'
              )}
            >
              Q{idx + 1}
            </span>
            <span className="truncate">{lane.question.title}</span>
            <span
              className={cn(
                'shrink-0 rounded-full px-1 text-[9.5px] tabular-nums',
                active
                  ? 'bg-amber-50/20 text-amber-50'
                  : 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300'
              )}
            >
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
      {hiddenEdgeRelationsCount > 0 && (
        <button
          type="button"
          onClick={onRestoreHiddenEdges}
          className="ml-auto rounded-full border border-stone-300 bg-white/80 px-2 py-0.5 text-[10.5px] text-stone-600 hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300"
        >
          恢复隐藏的 {hiddenEdgeRelationsCount} 类连线
        </button>
      )}
    </div>
  );
}

export function ConflictFocusBanner({
  clusters,
  contradictEdgeCount,
  coreCount,
  conflictStrictCore,
  activeConflictClusterId,
  hasSession,
  batchBusy,
  onToggleStrictCore,
  onSelectCluster,
  onArbitrateCluster,
  onClose,
}: {
  clusters: ConflictCluster[];
  contradictEdgeCount: number;
  coreCount: number;
  conflictStrictCore: boolean;
  activeConflictClusterId: string | null;
  hasSession: boolean;
  batchBusy: boolean;
  onToggleStrictCore: () => void;
  onSelectCluster: (clusterId: string | null) => void;
  onArbitrateCluster: (cluster: ConflictCluster) => void;
  onClose: () => void;
}) {
  const targetCluster =
    (activeConflictClusterId && clusters.find((c) => c.id === activeConflictClusterId)) ||
    clusters[0];

  return (
    <div className="border-b border-rose-300/80 bg-rose-50/90 px-3.5 py-2 text-[11.5px] shadow-xs dark:border-rose-900/70 dark:bg-rose-950/35">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-rose-950 dark:text-rose-200">
          <AlertTriangle size={13} className="shrink-0 text-rose-700 dark:text-rose-400" />
          <span className="font-semibold">矛盾子图聚焦</span>
          <span className="text-rose-800/80 dark:text-rose-300/80">
            {clusters.length} 组冲突簇 · {contradictEdgeCount} 条反驳线索 · {coreCount} 张核心争议卡
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleStrictCore}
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
          {targetCluster && hasSession && (
            <button
              type="button"
              disabled={batchBusy}
              onClick={() => onArbitrateCluster(targetCluster)}
              className="inline-flex items-center gap-1 rounded border border-rose-600/60 bg-rose-600 px-2 py-0.5 text-[10.5px] font-medium text-rose-50 hover:bg-rose-700 disabled:opacity-50"
              title={`围绕「${targetCluster.title}」发起红队仲裁调查，厘清分歧边界条件`}
            >
              {batchBusy ? <Loader2 size={10} className="animate-spin" /> : <Flame size={10} />}
              红队仲裁{activeConflictClusterId ? '此冲突' : '首要冲突'}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded p-0.5 text-rose-700/70 hover:bg-rose-200/70 hover:text-rose-950 dark:text-rose-300 dark:hover:bg-rose-900/50"
            title="退出矛盾子图聚焦"
          >
            <X size={13} />
          </button>
        </div>
      </div>
      {clusters.length > 0 && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => onSelectCluster(null)}
            className={cn(
              'rounded-full border px-2 py-0.5 text-[10.5px] transition-colors',
              activeConflictClusterId === null
                ? 'border-rose-700 bg-rose-700 font-medium text-rose-50'
                : 'border-rose-300/80 bg-white/80 text-rose-900 hover:bg-rose-100 dark:border-rose-800/70 dark:bg-stone-900/60 dark:text-rose-200'
            )}
          >
            全部矛盾 ({coreCount})
          </button>
          {clusters.map((c, idx) => {
            const active = activeConflictClusterId === c.id;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onSelectCluster(active ? null : c.id)}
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
                <span
                  className={cn(
                    'shrink-0 text-[9.5px] tabular-nums',
                    active ? 'text-rose-100' : 'text-rose-600 dark:text-rose-400'
                  )}
                >
                  {c.coreIds.length}卡/{c.contradictEdges}反
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function CausalChainBanner({
  causalChain,
  session,
  depth,
  isolate,
  onDepthChange,
  onToggleIsolate,
  onClose,
}: {
  causalChain: CausalChainResult;
  session: SessionFull | null;
  depth: number;
  isolate: boolean;
  onDepthChange: (depth: number) => void;
  onToggleIsolate: () => void;
  onClose: () => void;
}) {
  return (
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
                onClick={() => onDepthChange(d)}
                className={cn(
                  'rounded px-1.5 py-0.5 transition-colors',
                  depth === d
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
            onClick={onToggleIsolate}
            className={cn(
              'rounded border px-2 py-0.5 text-[10.5px] font-medium transition-colors',
              isolate
                ? 'border-indigo-700 bg-indigo-700 text-white'
                : 'border-indigo-300 bg-white/80 text-indigo-900 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-stone-900/70 dark:text-indigo-200'
            )}
            title="切换「全图柔化高亮」或「仅显示本假说因果子图」"
          >
            {isolate ? '当前：仅看本链子图' : '当前：全图高亮柔化'}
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
                  downloadBriefHtml(`专题简报-${causalChain.anchor.title.slice(0, 36)}`, html);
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
            onClick={onClose}
            className="rounded p-0.5 text-indigo-700/70 hover:bg-indigo-200/70 hover:text-indigo-950 dark:text-indigo-300 dark:hover:bg-indigo-900/50"
            title="退出单假说因果链追踪"
          >
            <X size={13} />
          </button>
        </div>
      </div>
    </div>
  );
}

export function DuplicateCitationPanel({
  dupGroups,
  duplicateNodeCount,
  activeDupKey,
  mergingKey,
  onSelectDupKey,
  onMergeAll,
  onMergeGroup,
  onInspectNode,
  onClose,
}: {
  dupGroups: DuplicateCitationGroup[];
  duplicateNodeCount: number;
  activeDupKey: string | null;
  mergingKey: string | null;
  onSelectDupKey: (key: string | null) => void;
  onMergeAll: () => void;
  onMergeGroup: (group: DuplicateCitationGroup) => void;
  onInspectNode: (groupKey: string, nodeId: string) => void;
  onClose: () => void;
}) {
  return (
    <div className="border-b border-amber-300/80 bg-[#fff9ec] px-3.5 py-2.5 text-[12px] shadow-xs dark:border-amber-800/60 dark:bg-[#231b11]">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-amber-950 dark:text-amber-200">
          <CopyCheck size={14} className="text-amber-700 dark:text-amber-400" />
          <span className="font-semibold">
            检测到 {dupGroups.length} 篇文献被多张卡片重复引用（涉及 {duplicateNodeCount} 张卡片）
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
            onClick={onMergeAll}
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
            onClick={() => onSelectDupKey(activeDupKey === '__all__' ? null : '__all__')}
          >
            {activeDupKey === '__all__' ? '取消全部高亮' : '高亮全部重复卡'}
          </Button>
          {activeDupKey && activeDupKey !== '__all__' && (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px] text-stone-600"
              onClick={() => onSelectDupKey(null)}
            >
              清除高亮
            </Button>
          )}
          <Button
            size="icon"
            variant="ghost"
            className="h-6 w-6 text-stone-500"
            onClick={onClose}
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
                  onClick={() => onSelectDupKey(selected ? null : g.key)}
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
                  onClick={() => onMergeGroup(g)}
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
                    onClick={() => onInspectNode(g.key, n.id)}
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
  );
}
