'use client';

// narrative-tab.tsx — 案情综述（结案陈词 markdown）+ 轮次演化时间线与结论 Diff（P5）
import { useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertCircle,
  CheckCircle2,
  Circle,
  Compass,
  GitCompareArrows,
  Loader2,
  RefreshCw,
  ScrollText,
  Sparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { isAgentWorking, useStudio } from '@/store/studio';
import { linkifyMarkdownCitations } from '@/lib/citation';
import { evaluateNarrativeSync } from '@/lib/narrative-sync';
import { EvolutionView } from './evolution-view';

export function NarrativeTab() {
  const session = useStudio((s) => s.session);
  const nodes = useStudio((s) => s.nodes);
  const edges = useStudio((s) => s.edges);
  const narrative = useStudio((s) => s.narrative);
  const narrativeSnapshot = useStudio((s) => s.narrativeSnapshot);
  const narrativeBusy = useStudio((s) => s.narrativeBusy);
  const refreshNarrative = useStudio((s) => s.refreshNarrative);
  const plan = useStudio((s) => s.plan);
  const messages = useStudio((s) => s.messages);
  const directions = useStudio((s) => s.directions);
  const directionsBusy = useStudio((s) => s.directionsBusy);
  const setWorkspaceTab = useStudio((s) => s.setWorkspaceTab);
  const generateDirections = useStudio((s) => s.generateDirections);
  const [viewMode, setViewMode] = useState<'brief' | 'evolution'>('brief');

  const working = isAgentWorking(session?.status);
  const roundCount = useMemo(
    () => messages.filter((m) => m.kind === 'synthesis' && m.content.trim().length > 0).length,
    [messages]
  );
  const sync = useMemo(
    () => evaluateNarrativeSync(narrative, narrativeSnapshot, nodes, edges, messages),
    [narrative, narrativeSnapshot, nodes, edges, messages]
  );

  return (
    <div className="studio-scroll h-full overflow-y-auto bg-[#f7f4ee] px-4 py-4 dark:bg-[#171411] sm:px-6">
      {/* 顶部模式切换：案情综述 vs 轮次演化与结论 Diff */}
      <div className="mx-auto mb-4 flex max-w-[860px] flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-xl border border-stone-300/80 bg-white/70 p-0.5 dark:border-stone-700 dark:bg-stone-900/60">
          <button
            type="button"
            onClick={() => setViewMode('brief')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors',
              viewMode === 'brief'
                ? 'bg-[#a3450f] text-amber-50 shadow-xs'
                : 'text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-stone-100'
            )}
          >
            <ScrollText size={13} />
            案情综述
          </button>
          <button
            type="button"
            onClick={() => setViewMode('evolution')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors',
              viewMode === 'evolution'
                ? 'bg-[#a3450f] text-amber-50 shadow-xs'
                : 'text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-stone-100'
            )}
          >
            <GitCompareArrows size={13} />
            演化时间线 & 结论 Diff
            {roundCount > 0 && (
              <span
                className={cn(
                  'rounded-full px-1.5 text-[10px] font-semibold tabular-nums',
                  viewMode === 'evolution'
                    ? 'bg-amber-50/20 text-amber-50'
                    : 'bg-amber-700/15 text-amber-900 dark:text-amber-300'
                )}
              >
                {roundCount} 轮
              </span>
            )}
          </button>
        </div>

        {nodes.length > 0 && viewMode === 'brief' && (
          <Button
            size="sm"
            variant="outline"
            disabled={narrativeBusy || working}
            onClick={() => void refreshNarrative()}
            className={cn(
              'h-8 gap-1.5 text-[12px]',
              sync.hasUnsyncedChanges
                ? 'border-amber-600 bg-amber-600 text-amber-50 hover:bg-amber-700 hover:text-amber-50'
                : 'border-stone-300/90 bg-white/80 text-stone-700 hover:bg-white dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200'
            )}
            title={working ? 'Agent 正在运行中，请稍候再刷新报告' : '仅基于当前证据墙重新综合案情综述，不重跑外部文献检索'}
          >
            {narrativeBusy ? <Loader2 size={12.5} className="animate-spin" /> : <RefreshCw size={12.5} />}
            {narrativeBusy ? '正在刷新报告…' : sync.missingReport ? '一键生成报告' : '仅刷新报告'}
          </Button>
        )}
      </div>

      {/* 证据墙未同步变更提示条 */}
      {viewMode === 'brief' && sync.hasUnsyncedChanges && (
        <div className="mx-auto mb-4 flex max-w-[860px] flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber-400/80 bg-amber-50/95 px-3.5 py-2.5 text-[12px] shadow-xs dark:border-amber-700/70 dark:bg-amber-950/40">
          <div className="flex min-w-0 items-start gap-2 text-amber-950 dark:text-amber-200">
            <AlertCircle size={15} className="mt-0.5 shrink-0 text-amber-700 dark:text-amber-400" />
            <div className="min-w-0">
              <div className="font-semibold">
                {sync.missingReport
                  ? '证据墙已有卡片，尚未生成案情综述'
                  : '检测到证据墙相对当前报告有未同步变更'}
              </div>
              {sync.summaryParts.length > 0 && (
                <div className="mt-0.5 text-[11.5px] text-amber-800/90 dark:text-amber-300/90">
                  {sync.summaryParts.join(' · ')}（仅刷新报告将直接按最新证据墙重算结论，不重跑文献检索）
                </div>
              )}
            </div>
          </div>
          <Button
            size="sm"
            disabled={narrativeBusy || working}
            onClick={() => void refreshNarrative()}
            className="h-7 shrink-0 gap-1.5 bg-[#a3450f] text-[11.5px] text-amber-50 hover:bg-[#8a380c]"
          >
            {narrativeBusy ? <Loader2 size={11.5} className="animate-spin" /> : <RefreshCw size={11.5} />}
            {narrativeBusy ? '刷新中…' : sync.missingReport ? '一键生成报告' : '一键仅刷新报告'}
          </Button>
        </div>
      )}

      {viewMode === 'evolution' ? (
        <EvolutionView />
      ) : (
        <>
      {/* 调查计划 */}
      {plan && plan.tasks.length > 0 && (
        <section className="mb-5 rounded-2xl border border-stone-300/70 bg-white/60 p-4 shadow-sm dark:border-stone-700 dark:bg-stone-800/50">
          <div className="mb-1 flex items-center gap-2">
            <span className="text-[11px] font-semibold tracking-wider text-stone-500 dark:text-stone-400">
              调查计划 · 第 {plan.round} 轮
            </span>
          </div>
          <div className="mb-3 font-display text-[14px] font-bold leading-snug text-stone-800 dark:text-stone-100">
            {plan.focusQuestion}
          </div>
          <div className="space-y-1.5">
            {plan.tasks.map((t) => (
              <div
                key={t.id}
                className={cn(
                  'flex items-start gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px]',
                  t.done ? 'bg-emerald-50/70 text-stone-500 dark:bg-emerald-950/20 dark:text-stone-400' : 'bg-white/70 text-stone-700 dark:bg-stone-800/60 dark:text-stone-200'
                )}
              >
                {t.done ? (
                  <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-emerald-600" />
                ) : (
                  <Circle size={14} className="mt-0.5 shrink-0 text-stone-400" />
                )}
                <div className="min-w-0 flex-1">
                  <div className={cn('leading-snug', t.done && 'line-through decoration-stone-400/60')}>{t.goal}</div>
                  {t.done && t.summary && (
                    <div className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-stone-400">{t.summary}</div>
                  )}
                </div>
              </div>
            ))}
          </div>
          {plan.hypotheses.length > 0 && (
            <div className="mt-3 border-t border-stone-200/70 pt-2.5 dark:border-stone-700/60">
              <div className="mb-1 text-[11px] font-semibold tracking-wider text-stone-500 dark:text-stone-400">在办假说</div>
              <ul className="space-y-1 text-[12px] leading-relaxed text-stone-600 dark:text-stone-300">
                {plan.hypotheses.map((h, i) => (
                  <li key={i} className="flex gap-1.5">
                    <span className="shrink-0 font-semibold text-[#a3450f] dark:text-amber-500">H{i + 1}</span>
                    <span>{h.title}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {/* 案情综述（自动将正文中的 PMID / PMC / DOI / UniProt / PDB 转为新标签直达链接） */}
      <section>
        {narrative ? (
          <article className="case-brief mx-auto max-w-[720px]">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={{
                a: ({ node: _node, ...props }) => (
                  <a
                    {...props}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium text-emerald-800 underline decoration-emerald-700/45 underline-offset-2 hover:text-emerald-950 dark:text-emerald-300 dark:hover:text-emerald-200"
                  />
                ),
              }}
            >
              {linkifyMarkdownCitations(narrative)}
            </ReactMarkdown>
          </article>
        ) : (
          <div className="flex flex-col items-center gap-3 py-16 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-full border-2 border-dashed border-stone-300 text-stone-300 dark:border-stone-700">
              <ScrollText size={22} />
            </div>
            <div className="font-display text-[15px] font-bold text-stone-600 dark:text-stone-300">尚无案情综述</div>
            <p className="max-w-[340px] text-[12.5px] leading-relaxed text-stone-400">
              进入自主调查后，Serendip 会定期把碎片化的证据梳理成有逻辑的叙事——像侦探的结案陈词一样，从迷雾讲到证据链，再讲到值得深挖的问题。
            </p>
          </div>
        )}
      </section>

      {/* 深研方向 CTA：有综述但还没有方向时引导 */}
      {narrative && !directions && (
        <div className="mx-auto mt-6 mb-4 flex max-w-[720px] flex-col items-start gap-2 rounded-2xl border border-amber-700/25 bg-gradient-to-r from-[#fdf3d7]/90 to-[#faecc8]/60 p-4 shadow-sm sm:flex-row sm:items-center dark:border-amber-600/25 dark:from-amber-950/40 dark:to-amber-900/20">
          <Compass size={20} className="shrink-0 text-[#a3450f] dark:text-amber-500" />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold text-stone-800 dark:text-stone-100">这些证据通向哪条研究路线？</div>
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-stone-500 dark:text-stone-400">
              让 Serendip 从证据链提炼 3-4 个值得深入研究的方向，每个附完整研究计划。
            </p>
          </div>
          <Button
            size="sm"
            onClick={() => {
              setWorkspaceTab('directions');
              void generateDirections();
            }}
            disabled={directionsBusy}
            className="shrink-0 gap-1.5 bg-gradient-to-b from-[#a3450f] to-[#8a380c] text-[12.5px] text-amber-50 hover:from-[#8f3c0c]"
          >
            <Sparkles size={12} />
            提炼深研方向
          </Button>
        </div>
      )}
        </>
      )}
    </div>
  );
}
