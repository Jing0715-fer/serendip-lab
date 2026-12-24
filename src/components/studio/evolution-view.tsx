'use client';

// evolution-view.tsx — P5 轮次演化时间线与结论 Diff 对比视图
import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  GitCompareArrows,
  History,
  Scale,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { useStudio, fmtTime } from '@/store/studio';
import { NODE_KIND_LABEL } from '@/lib/types';
import { buildRoundTimeline, computeConclusionDiff } from '@/lib/round-evolution';
import { LinkedText } from './linked-text';

export function EvolutionView() {
  const messages = useStudio((s) => s.messages);
  const nodes = useStudio((s) => s.nodes);
  const edges = useStudio((s) => s.edges);
  const activity = useStudio((s) => s.activity);
  const openInspector = useStudio((s) => s.openInspector);

  const rounds = useMemo(
    () => buildRoundTimeline(messages, nodes, edges, activity),
    [messages, nodes, edges, activity]
  );

  // 仅包含正式 synthesis 的轮次用于结论 Diff 对比
  const synthRounds = useMemo(() => rounds.filter((r) => !r.isOngoing), [rounds]);
  const defaultRight = synthRounds.length >= 1 ? synthRounds[synthRounds.length - 1].index : 1;
  const defaultLeft = synthRounds.length >= 2 ? synthRounds[synthRounds.length - 2].index : defaultRight;

  const [leftIdx, setLeftIdx] = useState<number>(defaultLeft);
  const [rightIdx, setRightIdx] = useState<number>(defaultRight);
  const [expandedRounds, setExpandedRounds] = useState<Record<number, boolean>>({});

  // 若切换了案件导致旧索引越界，回退到默认最新两轮
  const effectiveLeft = synthRounds.some((r) => r.index === leftIdx) ? leftIdx : defaultLeft;
  const effectiveRight = synthRounds.some((r) => r.index === rightIdx) ? rightIdx : defaultRight;

  const roundA = synthRounds.find((r) => r.index === effectiveLeft) ?? null;
  const roundB = synthRounds.find((r) => r.index === effectiveRight) ?? null;

  const diffSegments = useMemo(() => {
    if (!roundA || !roundB || roundA.index === roundB.index) return [];
    return computeConclusionDiff(roundA.synthesis, roundB.synthesis);
  }, [roundA, roundB]);

  // 统计 A -> B 之间新增的节点（不含 A 及以前，含 (A, B]）
  const betweenNodes = useMemo(() => {
    if (!roundA || !roundB || roundA.index === roundB.index) return [];
    const lo = Math.min(roundA.index, roundB.index);
    const hi = Math.max(roundA.index, roundB.index);
    return rounds
      .filter((r) => r.index > lo && r.index <= hi)
      .flatMap((r) => r.newNodes);
  }, [rounds, roundA, roundB]);

  if (rounds.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-full border-2 border-dashed border-stone-300 text-stone-300 dark:border-stone-700">
          <History size={22} />
        </div>
        <div className="font-display text-[15px] font-bold text-stone-600 dark:text-stone-300">尚无轮次演化记录</div>
        <p className="max-w-[340px] text-[12.5px] leading-relaxed text-stone-400">
          完成至少一轮调查综合后，这里会自动按轮次沉淀新增证据、假设修正与结论 Diff，方便复盘推理演化过程。
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[860px] space-y-5">
      {/* 1. 结论 Diff 对比卡片（当有 ≥2 轮正式综合时展示） */}
      {synthRounds.length >= 2 && roundA && roundB && (
        <section className="rounded-2xl border border-amber-700/25 bg-white/80 p-4 shadow-sm dark:border-amber-600/25 dark:bg-stone-900/60">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <GitCompareArrows size={15} className="text-[#a3450f] dark:text-amber-400" />
              <span className="font-display text-[14px] font-bold text-stone-800 dark:text-stone-100">
                跨轮次结论 Diff 对比
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
              <select
                value={effectiveLeft}
                onChange={(e) => setLeftIdx(Number(e.target.value))}
                className="h-7 rounded-md border border-stone-300 bg-[#fdfaf1] px-2 text-[11.5px] text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
              >
                {synthRounds.map((r) => (
                  <option key={r.index} value={r.index}>
                    {r.label}（{fmtTime(r.ts)}）
                  </option>
                ))}
              </select>
              <ArrowRight size={13} className="text-stone-400" />
              <select
                value={effectiveRight}
                onChange={(e) => setRightIdx(Number(e.target.value))}
                className="h-7 rounded-md border border-stone-300 bg-[#fdfaf1] px-2 text-[11.5px] text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
              >
                {synthRounds.map((r) => (
                  <option key={r.index} value={r.index}>
                    {r.label}（{fmtTime(r.ts)}）
                  </option>
                ))}
              </select>
            </div>
          </div>

          {effectiveLeft === effectiveRight ? (
            <div className="rounded-lg bg-stone-100/80 px-3 py-2 text-[12px] text-stone-500 dark:bg-stone-800/60 dark:text-stone-400">
              请选择两个不同的轮次以对比结论修正。
            </div>
          ) : (
            <>
              {/* 区间变化指标条 */}
              <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-stone-200/80 bg-[#faf5ea]/80 px-3 py-2 text-[11.5px] dark:border-stone-700/60 dark:bg-stone-800/40">
                <span className="font-medium text-stone-600 dark:text-stone-300">
                  区间净增：<strong className="text-stone-900 dark:text-stone-100">+{betweenNodes.length}</strong> 张卡片
                </span>
                <span className="text-stone-300 dark:text-stone-600">|</span>
                <span className="text-emerald-800 dark:text-emerald-300">
                  证据 +{betweenNodes.filter((n) => n.kind === 'evidence').length}
                </span>
                <span className="text-amber-800 dark:text-amber-300">
                  假说/洞见 +{betweenNodes.filter((n) => n.kind === 'hypothesis' || n.kind === 'insight').length}
                </span>
                <span className="text-red-700 dark:text-red-300">
                  空白/反证 +{betweenNodes.filter((n) => n.kind === 'gap' || n.status === 'contradicted').length}
                </span>
                <div className="ml-auto flex items-center gap-2 text-[10.5px]">
                  <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                    <span className="h-2 w-2 rounded-full bg-emerald-500" /> 新增/修正结论
                  </span>
                  <span className="inline-flex items-center gap-1 text-rose-700 dark:text-rose-400">
                    <span className="h-2 w-2 rounded-full bg-rose-400" /> 旧表述被替代
                  </span>
                </div>
              </div>

              {/* 分句级高亮 Diff */}
              <div className="space-y-1.5 rounded-xl border border-stone-200/80 bg-[#fdfaf1] p-3 text-[12.5px] leading-relaxed dark:border-stone-700/70 dark:bg-stone-950/50">
                {diffSegments.map((seg, i) => {
                  if (seg.type === 'added') {
                    return (
                      <div
                        key={i}
                        className="rounded-md border-l-2 border-emerald-600 bg-emerald-50/90 px-2.5 py-1 text-emerald-950 dark:border-emerald-500 dark:bg-emerald-950/40 dark:text-emerald-100"
                      >
                        <span className="mr-1.5 font-mono text-[11px] font-bold text-emerald-700 dark:text-emerald-400">+</span>
                        <LinkedText text={seg.text} />
                      </div>
                    );
                  }
                  if (seg.type === 'removed') {
                    return (
                      <div
                        key={i}
                        className="rounded-md border-l-2 border-rose-400 bg-rose-50/75 px-2.5 py-1 text-rose-900/80 line-through decoration-rose-400/70 dark:border-rose-600 dark:bg-rose-950/30 dark:text-rose-200/75"
                      >
                        <span className="mr-1.5 inline-block font-mono text-[11px] font-bold text-rose-600 no-underline dark:text-rose-400">−</span>
                        {seg.text}
                      </div>
                    );
                  }
                  return (
                    <div key={i} className="px-2.5 py-0.5 text-stone-600 dark:text-stone-400">
                      <LinkedText text={seg.text} />
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </section>
      )}

      {/* 2. 按轮次演化时间线 */}
      <section>
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2 text-[12px] font-semibold tracking-wider text-stone-600 dark:text-stone-300">
            <History size={14} className="text-[#a3450f] dark:text-amber-400" />
            逐轮演化时间线（共 {rounds.length} 轮 · 累计 {nodes.length} 张证据卡）
          </div>
        </div>

        <ol className="relative space-y-4 border-l-2 border-dashed border-amber-800/25 pl-5 dark:border-amber-500/25">
          {[...rounds].reverse().map((r) => {
            const expanded = Boolean(expandedRounds[r.index]);
            return (
              <li key={r.index} className="relative">
                <span
                  className={cn(
                    'absolute -left-[27px] top-3 flex h-5 w-5 items-center justify-center rounded-full border text-[10px] font-bold tabular-nums',
                    r.isOngoing
                      ? 'border-amber-500 bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300'
                      : 'border-[#a3450f] bg-gradient-to-b from-[#a3450f] to-[#8a380c] text-amber-50'
                  )}
                >
                  {r.index}
                </span>

                <div className="rounded-2xl border border-stone-300/70 bg-white/75 p-4 shadow-xs dark:border-stone-700 dark:bg-stone-800/50">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <span className="font-display text-[13.5px] font-bold text-stone-800 dark:text-stone-100">
                      {r.label}
                    </span>
                    <span className="text-[11px] tabular-nums text-stone-400">{fmtTime(r.ts)}</span>

                    <div className="ml-auto flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className="h-5 border-stone-300 bg-stone-50 px-1.5 text-[10px] font-normal text-stone-700 dark:border-stone-600 dark:bg-stone-800 dark:text-stone-200">
                        新增 +{r.counts.total} 卡（累计 {r.cumulativeNodes}）
                      </Badge>
                      {r.counts.evidence > 0 && (
                        <Badge variant="outline" className="h-5 border-emerald-400/60 bg-emerald-50/80 px-1.5 text-[10px] font-normal text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300">
                          证据 +{r.counts.evidence}
                        </Badge>
                      )}
                      {r.counts.hypothesis + r.counts.insight > 0 && (
                        <Badge variant="outline" className="h-5 border-amber-400/60 bg-amber-50/80 px-1.5 text-[10px] font-normal text-amber-800 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-300">
                          假说/洞见 +{r.counts.hypothesis + r.counts.insight}
                        </Badge>
                      )}
                      {r.contradictedNodes.length > 0 && (
                        <Badge variant="outline" className="h-5 gap-0.5 border-rose-400/60 bg-rose-50/80 px-1.5 text-[10px] font-normal text-rose-800 dark:border-rose-700 dark:bg-rose-950/30 dark:text-rose-300">
                          <AlertTriangle size={9} /> 反证/矛盾 {r.contradictedNodes.length}
                        </Badge>
                      )}
                      {r.avgConfidence !== null && (
                        <Badge variant="outline" className="h-5 gap-0.5 border-stone-300 px-1.5 text-[10px] font-normal text-stone-600 dark:border-stone-600 dark:text-stone-300">
                          <ShieldCheck size={9} className="text-emerald-600" /> 均置信 {Math.round(r.avgConfidence * 100)}%
                        </Badge>
                      )}
                    </div>
                  </div>

                  {/* 本轮结论汇报 */}
                  <div className="rounded-xl border border-stone-200/80 bg-[#fdfaf1] px-3 py-2.5 text-[12.5px] leading-relaxed text-stone-700 dark:border-stone-700/70 dark:bg-stone-900/60 dark:text-stone-200">
                    <LinkedText text={r.synthesis} />
                  </div>

                  {/* Critic 审稿记录（若有） */}
                  {r.criticEvents.length > 0 && (
                    <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-violet-300/60 bg-violet-50/60 px-2.5 py-1.5 text-[11.5px] text-violet-900 dark:border-violet-700/50 dark:bg-violet-950/25 dark:text-violet-200">
                      <Scale size={12} className="mt-0.5 shrink-0 text-violet-600 dark:text-violet-400" />
                      <div className="space-y-0.5">
                        {r.criticEvents.slice(-2).map((ev) => (
                          <div key={ev.id}>{ev.summary}</div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 可展开：本轮新增证据卡清单 */}
                  {r.newNodes.length > 0 && (
                    <div className="mt-2.5 border-t border-stone-200/70 pt-2 dark:border-stone-700/60">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedRounds((prev) => ({ ...prev, [r.index]: !prev[r.index] }))
                        }
                        className="inline-flex items-center gap-1 text-[11.5px] font-medium text-amber-800 hover:underline dark:text-amber-400"
                      >
                        {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                        {expanded ? '收起本轮新增卡片' : `查看本轮新增的 ${r.newNodes.length} 张卡片`}
                      </button>

                      {expanded && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {r.newNodes.map((n) => (
                            <button
                              key={n.id}
                              type="button"
                              onClick={() => openInspector(n.id)}
                              className={cn(
                                'inline-flex max-w-[260px] items-center gap-1 truncate rounded-lg border px-2 py-1 text-left text-[11px] transition-colors',
                                n.status === 'contradicted'
                                  ? 'border-rose-300 bg-rose-50/80 text-rose-900 hover:border-rose-500 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
                                  : 'border-stone-300/80 bg-white/80 text-stone-700 hover:border-amber-600/60 hover:bg-amber-50/60 dark:border-stone-700 dark:bg-stone-900/70 dark:text-stone-200'
                              )}
                              title={`点击查看详情：${n.title}`}
                            >
                              <span className="shrink-0 text-[10px] text-stone-400">[{NODE_KIND_LABEL[n.kind]}]</span>
                              <span className="truncate">{n.title}</span>
                              {n.status === 'strong' && <Sparkles size={10} className="shrink-0 text-emerald-600" />}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
