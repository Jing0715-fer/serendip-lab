'use client';

// literature-watch-dialog.tsx — 案卷「一键追新」：检索近 N 天 PubMed & bioRxiv 新文献，按已有 PMID/DOI 去重并支持一键/批量入墙
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertCircle,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  Pin,
  Radar,
  RefreshCw,
  Search,
  Sparkles,
  Square,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { agentApi } from '@/lib/agent-api';
import { useStudio } from '@/store/studio';
import type { LiteratureWatchResult, NodeKind, WatchCandidate } from '@/lib/types';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

const DAY_OPTIONS = [
  { days: 7, label: '近 7 天' },
  { days: 30, label: '近 30 天' },
  { days: 90, label: '近 90 天' },
];

export function LiteratureWatchDialog({ open, onOpenChange }: Props) {
  const session = useStudio((s) => s.session);
  const nodes = useStudio((s) => s.nodes);
  const addNote = useStudio((s) => s.addNote);

  const [queryInput, setQueryInput] = useState('');
  const [days, setDays] = useState(30);
  const [includePubmed, setIncludePubmed] = useState(true);
  const [includeBiorxiv, setIncludeBiorxiv] = useState(true);
  const [pinKind, setPinKind] = useState<NodeKind>('source');
  const [linkTargetId, setLinkTargetId] = useState<string>('');

  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<LiteratureWatchResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(new Set());
  const [pinningId, setPinningId] = useState<string | null>(null);
  const [batchPinning, setBatchPinning] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  const anchorNodes = useMemo(
    () =>
      nodes
        .filter((n) => n.kind === 'question' || n.kind === 'hypothesis' || n.kind === 'gap')
        .slice(0, 18),
    [nodes]
  );

  const runScan = useCallback(
    async (opts?: { customQuery?: string; customDays?: number; pubmed?: boolean; biorxiv?: boolean }) => {
      if (!session) return;
      setLoading(true);
      setError(null);
      try {
        const res = await agentApi.scanRecentLiterature(session.id, {
          query: opts?.customQuery !== undefined ? opts.customQuery : queryInput.trim() || undefined,
          days: opts?.customDays ?? days,
          includePubmed: opts?.pubmed ?? includePubmed,
          includeBiorxiv: opts?.biorxiv ?? includeBiorxiv,
        });
        setResult(res);
        if (opts?.customQuery === undefined && !queryInput.trim() && res.query) {
          setQueryInput(res.query);
        }
        setSelectedIds(new Set());
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
      } finally {
        setLoading(false);
      }
    },
    [session, queryInput, days, includePubmed, includeBiorxiv]
  );

  // 打开弹窗或切换案卷时自动用案卷关键词执行一次近 30 天追新扫描
  useEffect(() => {
    if (!open || !session) return;
    if (result && result.sessionId === session.id) return;
    setQueryInput('');
    setPinnedIds(new Set());
    setSelectedIds(new Set());
    setExpandedIds(new Set());
    void runScan({ customQuery: '', customDays: 30, pubmed: true, biorxiv: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, session?.id]);

  const pinCandidate = async (item: WatchCandidate): Promise<boolean> => {
    if (!session) return false;
    const isPreprint = item.source === 'biorxiv';
    const shortTitle = item.title.length > 58 ? `${item.title.slice(0, 57)}…` : item.title;
    const metaLine = [
      item.firstAuthor ? `${item.firstAuthor} et al.` : '',
      item.journal,
      item.publishedDate,
      item.sourceRef,
    ]
      .filter(Boolean)
      .join(' · ');
    const summaryBody = item.abstract
      ? `${metaLine}\n${item.abstract.slice(0, 280)}${item.abstract.length > 280 ? '…' : ''}`
      : `${metaLine}\n（待精读全文）`;

    await addNote({
      kind: pinKind,
      title: shortTitle,
      content: summaryBody.slice(0, 400),
      detail: item.abstract ? `[追新入墙 · ${metaLine}]\n\n${item.abstract.slice(0, 1100)}` : undefined,
      sourceRef: item.sourceRef || undefined,
      sourceUrl: item.url || undefined,
      confidence: isPreprint ? 0.65 : 0.8,
      status: 'new',
      tags: ['追新', isPreprint ? 'bioRxiv预印本' : 'PubMed新文献'],
      linkToNodeId: linkTargetId || undefined,
      linkRelation: linkTargetId ? 'relates' : undefined,
      linkLabel: linkTargetId ? '追新线索' : undefined,
    });
    return true;
  };

  const handlePinOne = async (item: WatchCandidate) => {
    if (pinnedIds.has(item.id) || pinningId) return;
    setPinningId(item.id);
    try {
      await pinCandidate(item);
      setPinnedIds((prev) => new Set(prev).add(item.id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
      toast.success(`已钉上证据墙：${item.sourceRef || item.title.slice(0, 28)}`);
    } catch (e) {
      toast.error(`入墙失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setPinningId(null);
    }
  };

  const handleBatchPin = async () => {
    if (!result || selectedIds.size === 0 || batchPinning) return;
    const targets = result.items.filter((x) => selectedIds.has(x.id) && !pinnedIds.has(x.id));
    if (targets.length === 0) return;

    setBatchPinning(true);
    let okCount = 0;
    const newlyPinned = new Set(pinnedIds);
    for (const item of targets) {
      try {
        await pinCandidate(item);
        newlyPinned.add(item.id);
        okCount++;
      } catch {
        // 单条失败不阻塞其余入墙
      }
    }
    setPinnedIds(newlyPinned);
    setSelectedIds(new Set());
    setBatchPinning(false);
    if (okCount > 0) {
      toast.success(`已批量将 ${okCount} 篇新文献钉上证据墙`);
    } else {
      toast.error('批量入墙失败，请重试');
    }
  };

  const unpinnedItems = useMemo(
    () => (result?.items || []).filter((x) => !pinnedIds.has(x.id)),
    [result, pinnedIds]
  );

  const allUnpinnedSelected =
    unpinnedItems.length > 0 && unpinnedItems.every((x) => selectedIds.has(x.id));

  const toggleSelectAll = () => {
    if (allUnpinnedSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(unpinnedItems.map((x) => x.id)));
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const appendKeyword = (kw: string) => {
    setQueryInput((prev) => {
      const t = prev.trim();
      if (!t) return kw;
      if (t.toLowerCase().includes(kw.toLowerCase())) return t;
      return `${t} ${kw}`;
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[86vh] max-w-4xl flex-col gap-3 border-stone-300 bg-[#fdfaf1] p-5 dark:border-stone-700 dark:bg-[#191613]">
        <DialogHeader className="space-y-1">
          <DialogTitle className="flex items-center gap-2 text-[16px] text-stone-900 dark:text-stone-100">
            <Radar size={18} className="text-amber-700 dark:text-amber-400" />
            <span>案卷一键追新 · 近期文献增量雷达</span>
            {result && (
              <Badge variant="outline" className="ml-1 border-amber-300 bg-amber-50 text-[11px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                {result.fromDate} ~ {result.toDate}
              </Badge>
            )}
          </DialogTitle>
          <DialogDescription className="text-[12.5px] text-stone-500 dark:text-stone-400">
            基于当前案卷自动提取关键词检索最新 PubMed 与 bioRxiv/medRxiv 预印本，自动按案卷已有 PMID/DOI 去重，支持逐条或批量一键入墙。
          </DialogDescription>
        </DialogHeader>

        {/* 检索式与时间窗口控制区 */}
        <div className="space-y-2 rounded-lg border border-stone-300/80 bg-white/80 p-3 dark:border-stone-800 dark:bg-stone-900/60">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[240px] flex-1">
              <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-stone-400" />
              <Input
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !loading) void runScan();
                }}
                placeholder="输入英文检索词（留空则自动按案卷关键词提取）"
                className="h-8 bg-white pl-8 text-[12.5px] dark:bg-stone-950"
              />
            </div>

            <div className="flex items-center rounded-md border border-stone-200 bg-stone-100/80 p-0.5 dark:border-stone-700 dark:bg-stone-800/80">
              {DAY_OPTIONS.map((opt) => (
                <button
                  key={opt.days}
                  type="button"
                  onClick={() => {
                    setDays(opt.days);
                    void runScan({ customDays: opt.days });
                  }}
                  className={`rounded px-2 py-1 text-[11.5px] transition ${
                    days === opt.days
                      ? 'bg-white font-medium text-amber-900 shadow-xs dark:bg-stone-900 dark:text-amber-300'
                      : 'text-stone-600 hover:text-stone-900 dark:text-stone-400 dark:hover:text-stone-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <Button
              size="sm"
              className="h-8 gap-1.5 bg-amber-800 text-[12.5px] text-amber-50 hover:bg-amber-900"
              onClick={() => void runScan()}
              disabled={loading || (!includePubmed && !includeBiorxiv)}
            >
              {loading ? <Loader2 size={13.5} className="animate-spin" /> : <RefreshCw size={13.5} />}
              <span>{loading ? '扫描中…' : '重新扫描'}</span>
            </Button>
          </div>

          {/* 数据源开关 + 自动提取关键词 Chips */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setIncludePubmed((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 transition ${
                  includePubmed
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                    : 'border-stone-200 bg-stone-100 text-stone-400 dark:border-stone-700 dark:bg-stone-800'
                }`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${includePubmed ? 'bg-emerald-500' : 'bg-stone-400'}`} />
                PubMed
              </button>
              <button
                type="button"
                onClick={() => setIncludeBiorxiv((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 transition ${
                  includeBiorxiv
                    ? 'border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-300'
                    : 'border-stone-200 bg-stone-100 text-stone-400 dark:border-stone-700 dark:bg-stone-800'
                }`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${includeBiorxiv ? 'bg-violet-500' : 'bg-stone-400'}`} />
                bioRxiv / medRxiv
              </button>

              {result && result.suggestedKeywords.length > 0 && (
                <>
                  <span className="ml-1 inline-flex items-center gap-1 text-stone-400">
                    <Sparkles size={11} />
                    案卷词：
                  </span>
                  {result.suggestedKeywords.slice(0, 6).map((kw) => (
                    <button
                      key={kw}
                      type="button"
                      onClick={() => appendKeyword(kw)}
                      title="点击追加到检索式"
                      className="rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[11px] text-stone-600 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-900 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300"
                    >
                      + {kw}
                    </button>
                  ))}
                </>
              )}
            </div>
          </div>
        </div>

        {/* 统计栏 + 批量入墙配置 */}
        {result && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-stone-100/90 px-3 py-2 text-[12px] dark:bg-stone-900/80">
            <div className="flex flex-wrap items-center gap-2 text-stone-600 dark:text-stone-300">
              <span>
                PubMed <strong className="text-emerald-700 dark:text-emerald-400">{result.stats.pubmedRaw}</strong>
              </span>
              <span className="text-stone-300 dark:text-stone-700">·</span>
              <span>
                bioRxiv <strong className="text-violet-700 dark:text-violet-400">{result.stats.biorxivRaw}</strong>
              </span>
              <span className="text-stone-300 dark:text-stone-700">·</span>
              <span title={`当前案卷已登记 ${result.stats.existingRefCount} 条 PMID/DOI`}>
                已去重 <strong className="text-stone-800 dark:text-stone-100">{result.stats.skippedExisting}</strong>
              </span>
              <span className="text-stone-300 dark:text-stone-700">·</span>
              <span>
                待审新文献 <strong className="text-amber-800 dark:text-amber-300">{result.stats.newCount}</strong> 篇
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1 text-[11.5px] text-stone-500">
                <span>入墙类型</span>
                <select
                  value={pinKind}
                  onChange={(e) => setPinKind(e.target.value as NodeKind)}
                  className="h-7 rounded border border-stone-300 bg-white px-1.5 text-[11.5px] text-stone-800 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-200"
                >
                  <option value="source">文献源 (source)</option>
                  <option value="evidence">证据 (evidence)</option>
                </select>
              </label>

              {anchorNodes.length > 0 && (
                <label className="flex items-center gap-1 text-[11.5px] text-stone-500">
                  <span>连线至</span>
                  <select
                    value={linkTargetId}
                    onChange={(e) => setLinkTargetId(e.target.value)}
                    className="h-7 max-w-[160px] truncate rounded border border-stone-300 bg-white px-1.5 text-[11.5px] text-stone-800 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-200"
                  >
                    <option value="">不自动连线</option>
                    {anchorNodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.title.slice(0, 26)}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {unpinnedItems.length > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 border-stone-300 px-2 text-[11.5px]"
                  onClick={toggleSelectAll}
                >
                  {allUnpinnedSelected ? <CheckSquare size={12.5} /> : <Square size={12.5} />}
                  <span>{allUnpinnedSelected ? '取消全选' : '全选'}</span>
                </Button>
              )}

              {selectedIds.size > 0 && (
                <Button
                  size="sm"
                  className="h-7 gap-1 bg-emerald-700 px-2.5 text-[11.5px] text-white hover:bg-emerald-800"
                  onClick={() => void handleBatchPin()}
                  disabled={batchPinning}
                >
                  {batchPinning ? <Loader2 size={12.5} className="animate-spin" /> : <Pin size={12.5} />}
                  <span>批量入墙 ({selectedIds.size})</span>
                </Button>
              )}
            </div>
          </div>
        )}

        {/* 警告或报错 */}
        {(error || (result && result.warnings.length > 0)) && (
          <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50/90 px-3 py-2 text-[12px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            <AlertCircle size={15} className="mt-0.5 shrink-0" />
            <div className="space-y-0.5">
              {error && <div>{error}</div>}
              {result?.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          </div>
        )}

        {/* 待审文献列表 */}
        <div className="min-h-[240px] flex-1 space-y-2 overflow-y-auto pr-1">
          {loading && !result && (
            <div className="flex h-52 flex-col items-center justify-center gap-2 text-stone-500">
              <Loader2 size={22} className="animate-spin text-amber-700" />
              <div className="text-[13px]">正在扫描近 {days} 天 PubMed 与 bioRxiv 最新文献并比对案卷去重…</div>
            </div>
          )}

          {!loading && result && result.items.length === 0 && (
            <div className="flex h-48 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-stone-300 text-center text-stone-500 dark:border-stone-700">
              <Radar size={24} className="opacity-40" />
              <div className="text-[13.5px] font-medium text-stone-700 dark:text-stone-300">
                近 {result.days} 天暂无未收录的新文献
              </div>
              <div className="text-[12px]">
                可尝试切换到「近 90 天」或精简检索词后再扫描
              </div>
            </div>
          )}

          {result?.items.map((item) => {
            const isPinned = pinnedIds.has(item.id);
            const isSelected = selectedIds.has(item.id);
            const isExpanded = expandedIds.has(item.id);
            const isPreprint = item.source === 'biorxiv';

            return (
              <div
                key={item.id}
                className={`rounded-lg border p-3 transition ${
                  isPinned
                    ? 'border-emerald-300/80 bg-emerald-50/40 dark:border-emerald-900 dark:bg-emerald-950/20'
                    : isSelected
                      ? 'border-amber-400 bg-amber-50/50 dark:border-amber-700 dark:bg-amber-950/20'
                      : 'border-stone-200 bg-white/90 hover:border-stone-300 dark:border-stone-800 dark:bg-stone-900/70'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <button
                    type="button"
                    disabled={isPinned}
                    onClick={() => toggleSelect(item.id)}
                    className="mt-0.5 shrink-0 text-stone-400 hover:text-amber-700 disabled:opacity-40"
                    title={isPinned ? '已入墙' : '勾选用于批量入墙'}
                  >
                    {isPinned ? (
                      <Check size={16} className="text-emerald-600" />
                    ) : isSelected ? (
                      <CheckSquare size={16} className="text-amber-700" />
                    ) : (
                      <Square size={16} />
                    )}
                  </button>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant="outline"
                        className={`px-1.5 py-0 text-[10.5px] ${
                          isPreprint
                            ? 'border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-300'
                            : 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                        }`}
                      >
                        {isPreprint ? item.journal || 'bioRxiv' : 'PubMed'}
                      </Badge>
                      {item.publishedDate && (
                        <span className="text-[11px] tabular-nums text-stone-500">{item.publishedDate}</span>
                      )}
                      {!isPreprint && item.journal && (
                        <span className="truncate text-[11px] text-stone-500">· {item.journal}</span>
                      )}
                      {item.firstAuthor && (
                        <span className="truncate text-[11px] text-stone-500">· {item.firstAuthor} et al.</span>
                      )}
                      {item.sourceRef && (
                        item.url ? (
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[10.5px] text-amber-900 hover:bg-amber-100 dark:bg-stone-800 dark:text-amber-300"
                          >
                            <span>{item.sourceRef}</span>
                            <ExternalLink size={10} />
                          </a>
                        ) : (
                          <span className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[10.5px] text-stone-600 dark:bg-stone-800 dark:text-stone-300">
                            {item.sourceRef}
                          </span>
                        )
                      )}
                    </div>

                    <div className="text-[13.5px] font-medium leading-snug text-stone-900 dark:text-stone-100">
                      {item.title}
                    </div>

                    {item.abstract && (
                      <div>
                        <p
                          className={`text-[12px] leading-relaxed text-stone-600 dark:text-stone-300 ${
                            isExpanded ? '' : 'line-clamp-2'
                          }`}
                        >
                          {item.abstract}
                        </p>
                        {item.abstract.length > 180 && (
                          <button
                            type="button"
                            onClick={() => toggleExpand(item.id)}
                            className="mt-0.5 inline-flex items-center gap-0.5 text-[11px] text-amber-800 hover:underline dark:text-amber-400"
                          >
                            {isExpanded ? (
                              <>
                                收起摘要 <ChevronUp size={11} />
                              </>
                            ) : (
                              <>
                                展开摘要 <ChevronDown size={11} />
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="shrink-0">
                    <Button
                      size="sm"
                      variant={isPinned ? 'outline' : 'default'}
                      disabled={isPinned || pinningId === item.id || batchPinning}
                      onClick={() => void handlePinOne(item)}
                      className={
                        isPinned
                          ? 'h-7 gap-1 border-emerald-300 bg-emerald-50 px-2.5 text-[11.5px] text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                          : 'h-7 gap-1 bg-amber-800 px-2.5 text-[11.5px] text-amber-50 hover:bg-amber-900'
                      }
                    >
                      {pinningId === item.id ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : isPinned ? (
                        <Check size={12} />
                      ) : (
                        <Pin size={12} />
                      )}
                      <span>{isPinned ? '已入墙' : '一键入墙'}</span>
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
