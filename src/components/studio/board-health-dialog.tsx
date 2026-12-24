'use client';

// board-health-dialog.tsx — 证据墙「一键体检」：缺失出处 / 孤立节点 / 异常边 / 重复引用 / PubMed&CrossRef 撤稿预警与元数据补全
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertTriangle,
  CheckCircle2,
  CopyCheck,
  Crosshair,
  FileWarning,
  Link2Off,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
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
import { agentApi } from '@/lib/agent-api';
import { useStudio } from '@/store/studio';
import { NODE_KIND_LABEL, type BoardHealthReport, type NodeKind } from '@/lib/types';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onFocusNode?: (nodeId: string) => void;
};

type HealthTab = 'retractions' | 'enrichments' | 'missing' | 'structure';

const EDGE_REASON_LABEL: Record<string, string> = {
  self_loop: '自环边',
  dangling_endpoint: '悬空端点边',
  duplicate_edge: '重复关系边',
};

function scoreTone(score: number): string {
  if (score >= 85) return 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300';
  if (score >= 65) return 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300';
  return 'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300';
}

export function BoardHealthDialog({ open, onOpenChange, onFocusNode }: Props) {
  const session = useStudio((s) => s.session);
  const openInspector = useStudio((s) => s.openInspector);
  const loadSession = useStudio((s) => s.loadSession);

  const [loading, setLoading] = useState(false);
  const [fixing, setFixing] = useState(false);
  const [report, setReport] = useState<BoardHealthReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<HealthTab>('retractions');

  const runCheck = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setError(null);
    try {
      const res = await agentApi.runBoardHealthCheck(session.id, { checkRemote: true });
      setReport(res);
      if (res.retractionAlerts.length > 0) setActiveTab('retractions');
      else if (res.enrichments.length > 0) setActiveTab('enrichments');
      else if (res.missingSourceNodes.length > 0) setActiveTab('missing');
      else setActiveTab('structure');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    if (!open || !session) return;
    void runCheck();
  }, [open, session?.id, runCheck]);

  const jumpToNode = (nodeId: string) => {
    openInspector(nodeId);
    onFocusNode?.(nodeId);
    onOpenChange(false);
  };

  const handleEnrichAll = async () => {
    if (!session || !report || report.enrichments.length === 0 || fixing) return;
    setFixing(true);
    try {
      const res = await agentApi.applyBoardHealthFixes(session.id, {
        enrichments: report.enrichments.map((e) => ({
          nodeId: e.nodeId,
          patchDetailAppend: e.patchDetailAppend,
          addTags: e.addTags,
        })),
      });
      toast.success(`已为 ${res.updatedCount} 张卡片补全期刊、年份或结构元数据`);
      await loadSession(session.id);
      await runCheck();
    } catch (e) {
      toast.error(`元数据补全失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setFixing(false);
    }
  };

  const handleMarkRetracted = async (nodeIds: string[]) => {
    if (!session || nodeIds.length === 0 || fixing) return;
    setFixing(true);
    try {
      const res = await agentApi.applyBoardHealthFixes(session.id, {
        markRetractedNodeIds: nodeIds,
      });
      toast.success(`已将 ${res.updatedCount} 张涉及撤稿/勘误的卡片标红并打上「撤稿预警」标签`);
      await loadSession(session.id);
      await runCheck();
    } catch (e) {
      toast.error(`标记失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setFixing(false);
    }
  };

  const handleCleanInvalidEdges = async () => {
    if (!session || !report || report.invalidEdges.length === 0 || fixing) return;
    setFixing(true);
    try {
      const res = await agentApi.applyBoardHealthFixes(session.id, {
        removeEdgeIds: report.invalidEdges.map((e) => e.edgeId),
      });
      toast.success(`已清理 ${res.removedEdgeCount} 条无效/重复关系边`);
      await loadSession(session.id);
      await runCheck();
    } catch (e) {
      toast.error(`清理失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setFixing(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] max-w-4xl flex-col gap-3 border-stone-300 bg-[#fdfaf1] p-5 dark:border-stone-700 dark:bg-[#191613]">
        <DialogHeader className="space-y-1">
          <DialogTitle className="flex flex-wrap items-center gap-2 text-[16px] text-stone-900 dark:text-stone-100">
            <ShieldCheck size={18} className="text-emerald-700 dark:text-emerald-400" />
            <span>证据墙一键体检 · 引用核验与撤稿/元数据审计</span>
            {report && (
              <Badge variant="outline" className={`ml-1 font-mono text-[12px] font-semibold ${scoreTone(report.score)}`}>
                健康度 {report.score} / 100
              </Badge>
            )}
          </DialogTitle>
          <DialogDescription className="text-[12.5px] text-stone-500 dark:text-stone-400">
            批量检查缺失出处、孤立节点、无效/重复连线与重复 PMID，并实时回查 PubMed / CrossRef / RCSB PDB 识别撤稿与可补全元数据。
          </DialogDescription>
        </DialogHeader>

        {/* 顶部操作与 KPI 概览 */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-4">
            <button
              type="button"
              onClick={() => setActiveTab('retractions')}
              className={`rounded-lg border px-3 py-2 text-left transition ${
                activeTab === 'retractions'
                  ? 'border-red-400 bg-red-50/80 dark:border-red-800 dark:bg-red-950/40'
                  : 'border-stone-200 bg-white/80 hover:border-stone-300 dark:border-stone-800 dark:bg-stone-900/60'
              }`}
            >
              <div className="text-[11px] text-stone-500">撤稿 / 勘误预警</div>
              <div className={`text-[18px] font-bold tabular-nums ${(report?.counts.retractionAlerts ?? 0) > 0 ? 'text-red-700 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                {report?.counts.retractionAlerts ?? '—'}
              </div>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('enrichments')}
              className={`rounded-lg border px-3 py-2 text-left transition ${
                activeTab === 'enrichments'
                  ? 'border-indigo-400 bg-indigo-50/80 dark:border-indigo-800 dark:bg-indigo-950/40'
                  : 'border-stone-200 bg-white/80 hover:border-stone-300 dark:border-stone-800 dark:bg-stone-900/60'
              }`}
            >
              <div className="text-[11px] text-stone-500">可补全元数据</div>
              <div className="text-[18px] font-bold tabular-nums text-indigo-700 dark:text-indigo-400">
                {report?.counts.enrichableNodes ?? '—'}
              </div>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('missing')}
              className={`rounded-lg border px-3 py-2 text-left transition ${
                activeTab === 'missing'
                  ? 'border-amber-400 bg-amber-50/80 dark:border-amber-800 dark:bg-amber-950/40'
                  : 'border-stone-200 bg-white/80 hover:border-stone-300 dark:border-stone-800 dark:bg-stone-900/60'
              }`}
            >
              <div className="text-[11px] text-stone-500">缺失出处结论卡</div>
              <div className="text-[18px] font-bold tabular-nums text-amber-800 dark:text-amber-300">
                {report?.counts.missingSource ?? '—'}
              </div>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('structure')}
              className={`rounded-lg border px-3 py-2 text-left transition ${
                activeTab === 'structure'
                  ? 'border-stone-500 bg-stone-100/90 dark:border-stone-600 dark:bg-stone-800/80'
                  : 'border-stone-200 bg-white/80 hover:border-stone-300 dark:border-stone-800 dark:bg-stone-900/60'
              }`}
            >
              <div className="text-[11px] text-stone-500">异常边 / 重复 / 孤立</div>
              <div className="text-[18px] font-bold tabular-nums text-stone-800 dark:text-stone-100">
                {report
                  ? report.counts.invalidEdges + report.counts.duplicateGroups + report.counts.orphanNodes
                  : '—'}
              </div>
            </button>
          </div>

          <Button
            size="sm"
            variant="outline"
            className="h-9 gap-1.5 border-stone-300 text-[12.5px]"
            onClick={() => void runCheck()}
            disabled={loading || fixing}
          >
            {loading ? <Loader2 size={13.5} className="animate-spin" /> : <RefreshCw size={13.5} />}
            <span>{loading ? '体检中…' : '重新体检'}</span>
          </Button>
        </div>

        {(error || (report && report.warnings.length > 0)) && (
          <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50/90 px-3 py-2 text-[12px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <div>
              {error && <div>{error}</div>}
              {report?.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          </div>
        )}

        {/* 主体诊断列表 */}
        <div className="min-h-[260px] flex-1 space-y-2.5 overflow-y-auto pr-1">
          {loading && !report && (
            <div className="flex h-52 flex-col items-center justify-center gap-2 text-stone-500">
              <Loader2 size={22} className="animate-spin text-emerald-700" />
              <div className="text-[13px]">正在检查证据墙拓扑并向 PubMed / CrossRef / RCSB 核验引用…</div>
            </div>
          )}

          {/* Tab 1: 撤稿 / 勘误预警 */}
          {report && activeTab === 'retractions' && (
            report.retractionAlerts.length === 0 ? (
              <div className="flex h-44 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-emerald-300 bg-emerald-50/30 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/20 dark:text-emerald-300">
                <CheckCircle2 size={24} />
                <div className="text-[13.5px] font-medium">未检测到撤稿或勘误预警</div>
                <div className="text-[12px] opacity-80">已核查当前案卷中的 PubMed PMID 与 CrossRef DOI 引用</div>
              </div>
            ) : (
              <div className="space-y-2">
                {report.retractionAlerts.map((alert) => (
                  <div
                    key={alert.refKey}
                    className="rounded-lg border border-red-300 bg-red-50/70 p-3 dark:border-red-900 dark:bg-red-950/30"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <ShieldAlert size={15} className="text-red-700 dark:text-red-400" />
                        <Badge className="bg-red-700 text-[10.5px] text-white">
                          {alert.severity === 'retracted' ? '已撤稿' : '勘误 / 关注'}
                        </Badge>
                        <span className="font-mono text-[11.5px] font-semibold text-red-900 dark:text-red-200">
                          {alert.refKey}
                        </span>
                        {(alert.journal || alert.year) && (
                          <span className="text-[11.5px] text-red-800/80 dark:text-red-300/80">
                            · {[alert.journal, alert.year].filter(Boolean).join(', ')}
                          </span>
                        )}
                      </div>
                      <Button
                        size="sm"
                        className="h-7 gap-1 bg-red-700 px-2.5 text-[11.5px] text-white hover:bg-red-800"
                        disabled={fixing}
                        onClick={() => void handleMarkRetracted(alert.nodeIds)}
                      >
                        <ShieldAlert size={12} />
                        <span>标红涉及卡片 ({alert.nodeIds.length})</span>
                      </Button>
                    </div>
                    <div className="mt-1 text-[12.5px] font-medium text-stone-900 dark:text-stone-100">
                      {alert.title || alert.reason}
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-red-800 dark:text-red-300">{alert.reason}</div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {alert.nodeIds.map((nid) => (
                        <button
                          key={nid}
                          type="button"
                          onClick={() => jumpToNode(nid)}
                          className="inline-flex items-center gap-1 rounded border border-red-300 bg-white px-2 py-0.5 text-[11px] text-red-900 hover:bg-red-100 dark:border-red-800 dark:bg-stone-900 dark:text-red-200"
                        >
                          <Crosshair size={10.5} />
                          <span>定位卡片</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )
          )}

          {/* Tab 2: 可补全元数据 */}
          {report && activeTab === 'enrichments' && (
            report.enrichments.length === 0 ? (
              <div className="flex h-44 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-stone-300 text-stone-500 dark:border-stone-700">
                <Sparkles size={22} className="opacity-50" />
                <div className="text-[13.5px] font-medium text-stone-700 dark:text-stone-300">
                  所有已核验卡片的期刊、年份与结构元数据均已完整
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between rounded-md bg-indigo-50/80 px-3 py-2 text-[12px] text-indigo-900 dark:bg-indigo-950/30 dark:text-indigo-200">
                  <span>共发现 <strong>{report.enrichments.length}</strong> 条可一键补全的期刊、发表年份或 PDB 分辨率元数据</span>
                  <Button
                    size="sm"
                    className="h-7 gap-1 bg-indigo-700 px-2.5 text-[11.5px] text-white hover:bg-indigo-800"
                    disabled={fixing}
                    onClick={() => void handleEnrichAll()}
                  >
                    {fixing ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                    <span>一键补全全部元数据</span>
                  </Button>
                </div>

                {report.enrichments.map((item) => (
                  <div
                    key={`${item.nodeId}:${item.refKey}`}
                    className="flex items-start justify-between gap-3 rounded-lg border border-stone-200 bg-white/90 p-2.5 dark:border-stone-800 dark:bg-stone-900/70"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10.5px] text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
                          {item.refKey}
                        </span>
                        <span className="truncate text-[12.5px] font-medium text-stone-900 dark:text-stone-100">
                          {item.nodeTitle}
                        </span>
                      </div>
                      <div className="text-[11.5px] text-emerald-700 dark:text-emerald-400">
                        + {item.summary}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 shrink-0 gap-1 px-2 text-[11px]"
                      onClick={() => jumpToNode(item.nodeId)}
                    >
                      <Crosshair size={11} />
                      <span>定位</span>
                    </Button>
                  </div>
                ))}
              </div>
            )
          )}

          {/* Tab 3: 缺失出处结论卡 */}
          {report && activeTab === 'missing' && (
            report.missingSourceNodes.length === 0 ? (
              <div className="flex h-44 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-emerald-300 bg-emerald-50/30 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/20 dark:text-emerald-300">
                <CheckCircle2 size={24} />
                <div className="text-[13.5px] font-medium">所有证据/文献/洞见卡片均已包含出处或标准编号</div>
              </div>
            ) : (
              <div className="space-y-1.5">
                {report.missingSourceNodes.map((n) => (
                  <div
                    key={n.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-white/90 px-3 py-2 dark:border-amber-900/60 dark:bg-stone-900/70"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <FileWarning size={14} className="shrink-0 text-amber-700" />
                      <Badge variant="outline" className="shrink-0 text-[10.5px]">
                        {NODE_KIND_LABEL[n.kind as NodeKind] || n.kind}
                      </Badge>
                      <span className="truncate text-[12.5px] text-stone-800 dark:text-stone-100">{n.title}</span>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 shrink-0 gap-1 px-2 text-[11px]"
                      onClick={() => jumpToNode(n.id)}
                    >
                      <Crosshair size={11} />
                      <span>定位补录</span>
                    </Button>
                  </div>
                ))}
              </div>
            )
          )}

          {/* Tab 4: 异常边 / 重复引用 / 孤立节点 */}
          {report && activeTab === 'structure' && (
            <div className="space-y-3">
              {/* 异常边 */}
              <div className="rounded-lg border border-stone-200 bg-white/85 p-3 dark:border-stone-800 dark:bg-stone-900/70">
                <div className="mb-2 flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-stone-800 dark:text-stone-100">
                    <Link2Off size={14} className="text-red-600" />
                    <span>无效 / 重复关系边 ({report.invalidEdges.length})</span>
                  </div>
                  {report.invalidEdges.length > 0 && (
                    <Button
                      size="sm"
                      variant="destructive"
                      className="h-7 gap-1 px-2.5 text-[11.5px]"
                      disabled={fixing}
                      onClick={() => void handleCleanInvalidEdges()}
                    >
                      <Trash2 size={12} />
                      <span>一键清理异常边</span>
                    </Button>
                  )}
                </div>
                {report.invalidEdges.length === 0 ? (
                  <div className="text-[12px] text-stone-500">所有关系边均有效，无自环、悬空或重复连线。</div>
                ) : (
                  <div className="space-y-1 text-[11.5px] text-stone-600 dark:text-stone-300">
                    {report.invalidEdges.map((e) => (
                      <div key={e.edgeId} className="flex items-center justify-between rounded bg-stone-100/80 px-2 py-1 dark:bg-stone-800/60">
                        <span className="font-mono">{e.source.slice(0, 8)} → {e.target.slice(0, 8)} ({e.relation})</span>
                        <Badge variant="outline" className="text-[10px] text-red-700">
                          {EDGE_REASON_LABEL[e.reason] || e.reason}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 重复 PMID/DOI */}
              <div className="rounded-lg border border-stone-200 bg-white/85 p-3 dark:border-stone-800 dark:bg-stone-900/70">
                <div className="mb-2 flex items-center gap-1.5 text-[12.5px] font-semibold text-stone-800 dark:text-stone-100">
                  <CopyCheck size={14} className="text-amber-700" />
                  <span>重复文献引用组 ({report.duplicateGroups.length})</span>
                </div>
                {report.duplicateGroups.length === 0 ? (
                  <div className="text-[12px] text-stone-500">未发现重复引用同一 PMID/DOI 的卡片。</div>
                ) : (
                  <div className="space-y-1.5">
                    {report.duplicateGroups.map((g) => (
                      <div key={g.refKey} className="rounded bg-stone-100/80 p-2 text-[12px] dark:bg-stone-800/60">
                        <div className="font-mono text-[11px] font-semibold text-amber-900 dark:text-amber-300">
                          {g.refKey}（{g.nodeIds.length} 张卡片）
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {g.nodeIds.map((nid, idx) => (
                            <button
                              key={nid}
                              type="button"
                              onClick={() => jumpToNode(nid)}
                              className="inline-flex items-center gap-1 rounded border border-stone-300 bg-white px-2 py-0.5 text-[11px] hover:border-amber-400 dark:border-stone-700 dark:bg-stone-900"
                            >
                              <Crosshair size={10} />
                              <span className="max-w-[200px] truncate">{g.titles[idx] || nid}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 孤立节点 */}
              <div className="rounded-lg border border-stone-200 bg-white/85 p-3 dark:border-stone-800 dark:bg-stone-900/70">
                <div className="mb-2 text-[12.5px] font-semibold text-stone-800 dark:text-stone-100">
                  未连线的孤立卡片 ({report.orphanNodes.length})
                </div>
                {report.orphanNodes.length === 0 ? (
                  <div className="text-[12px] text-stone-500">所有卡片均已接入逻辑网络。</div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {report.orphanNodes.map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => jumpToNode(n.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-stone-300 bg-white px-2 py-1 text-[11.5px] hover:border-amber-400 dark:border-stone-700 dark:bg-stone-900"
                      >
                        <Crosshair size={11} className="text-stone-400" />
                        <span className="max-w-[220px] truncate">{n.title}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
