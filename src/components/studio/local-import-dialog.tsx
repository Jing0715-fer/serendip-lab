'use client';

// local-import-dialog.tsx — 本地 PDF / CSV / TSV / 文本实验数据上传解析弹窗，支持待审候选卡片一键入墙与批量入墙
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckSquare,
  Dna,
  FileSpreadsheet,
  FileText,
  FileUp,
  GitCompareArrows,
  Loader2,
  Pin,
  ShieldAlert,
  Sparkles,
  Square,
  Table2,
  Tag,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { agentApi } from '@/lib/agent-api';
import { useStudio } from '@/store/studio';
import {
  NODE_KIND_LABEL,
  type LocalImportCandidate,
  type LocalImportParseResult,
  type LocalImportReconciliationVerdict,
  type NodeKind,
} from '@/lib/types';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string;
  initialFile?: File | null;
  onConsumeInitialFile?: () => void;
};

const ACCEPT_EXTENSIONS = '.pdf,.csv,.tsv,.txt,.md';

const KIND_BADGE_STYLE: Record<NodeKind, string> = {
  question: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200',
  hypothesis: 'border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-950/60 dark:text-violet-200',
  evidence: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200',
  insight: 'border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200',
  source: 'border-stone-300 bg-stone-100 text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200',
  gap: 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200',
  topic: 'border-amber-400 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200',
};

const VERDICT_META: Record<
  LocalImportReconciliationVerdict,
  { label: string; badge: string }
> = {
  supports: {
    label: '支持假说',
    badge: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200',
  },
  contradicts: {
    label: '反驳假说',
    badge: 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200',
  },
  control_check: {
    label: '对照/内标核查',
    badge: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200',
  },
  inconclusive: {
    label: '待复核关联',
    badge: 'border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200',
  },
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function LocalImportDialog({
  open,
  onOpenChange,
  sessionId,
  initialFile,
  onConsumeInitialFile,
}: Props) {
  const nodes = useStudio((s) => s.nodes);
  const addNote = useStudio((s) => s.addNote);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [useLlm, setUseLlm] = useState(true);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [result, setResult] = useState<LocalImportParseResult | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(new Set());
  const [pinningId, setPinningId] = useState<string | null>(null);
  const [batchPinning, setBatchPinning] = useState(false);
  const [linkTargetId, setLinkTargetId] = useState<string>('');

  const anchorNodes = useMemo(
    () =>
      nodes
        .filter((n) => n.kind === 'question' || n.kind === 'hypothesis' || n.kind === 'insight')
        .slice(0, 24),
    [nodes]
  );

  // 当从画布直接拖入文件打开弹窗时，自动开始解析
  useEffect(() => {
    if (!open || !initialFile) return;
    setSelectedFile(initialFile);
    onConsumeInitialFile?.();
    void runParse(initialFile, useLlm);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialFile]);

  const runParse = async (file: File, enableLlm: boolean) => {
    setParsing(true);
    setParseError(null);
    setResult(null);
    setSelectedIds(new Set());
    setPinnedIds(new Set());
    try {
      const parsed = await agentApi.parseLocalFile(sessionId, file, {
        useLlm: enableLlm,
        maxCards: 6,
      });
      setResult(parsed);
      setSelectedIds(new Set(parsed.candidates.map((c) => c.id)));
      if (parsed.candidates.length === 0) {
        toast.info('已完成解析，但未提取出有效候选卡片');
      } else {
        toast.success(`已从 ${parsed.filename} 提取 ${parsed.candidates.length} 张待审卡片`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : '解析失败';
      setParseError(msg);
      toast.error(msg);
    } finally {
      setParsing(false);
    }
  };

  const handleFileChosen = (file: File | null | undefined) => {
    if (!file) return;
    setSelectedFile(file);
    void runParse(file, useLlm);
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (!result) return;
    const unpinned = result.candidates.filter((c) => !pinnedIds.has(c.id));
    if (unpinned.length === 0) return;
    const allSelected = unpinned.every((c) => selectedIds.has(c.id));
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(unpinned.map((c) => c.id)));
    }
  };

  const pinCandidate = async (candidate: LocalImportCandidate): Promise<boolean> => {
    const effectiveTargetId = linkTargetId || candidate.suggestedLink?.targetNodeId || undefined;
    const effectiveRelation = linkTargetId
      ? candidate.kind === 'hypothesis'
        ? 'relates'
        : 'supports'
      : candidate.suggestedLink?.relation;
    const effectiveLabel = linkTargetId
      ? `本地导入 · ${result?.filename || '文件'}`
      : candidate.suggestedLink
        ? `湿实验对账 · ${VERDICT_META[candidate.suggestedLink.verdict].label}`
        : undefined;

    const mergedTags = Array.from(
      new Set([...(candidate.tags || []), ...(candidate.residues || []).slice(0, 3)])
    ).slice(0, 8);

    await addNote({
      kind: candidate.kind,
      title: candidate.title,
      content: candidate.content,
      detail: candidate.detail || undefined,
      sourceRef: candidate.sourceRef || undefined,
      confidence: candidate.confidence,
      status: 'new',
      tags: mergedTags,
      linkToNodeId: effectiveTargetId,
      linkRelation: effectiveTargetId ? effectiveRelation : undefined,
      linkLabel: effectiveTargetId ? effectiveLabel : undefined,
    });
    return true;
  };

  const handlePinSingle = async (candidate: LocalImportCandidate) => {
    if (pinnedIds.has(candidate.id) || pinningId) return;
    setPinningId(candidate.id);
    try {
      await pinCandidate(candidate);
      setPinnedIds((prev) => new Set(prev).add(candidate.id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(candidate.id);
        return next;
      });
      toast.success(`已入墙：${candidate.title}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '入墙失败');
    } finally {
      setPinningId(null);
    }
  };

  const handlePinSelected = async () => {
    if (!result || batchPinning) return;
    const targets = result.candidates.filter(
      (c) => selectedIds.has(c.id) && !pinnedIds.has(c.id)
    );
    if (targets.length === 0) return;
    setBatchPinning(true);
    let okCount = 0;
    const newlyPinned = new Set<string>();
    try {
      for (const candidate of targets) {
        await pinCandidate(candidate);
        okCount++;
        newlyPinned.add(candidate.id);
      }
      setPinnedIds((prev) => new Set([...prev, ...newlyPinned]));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of newlyPinned) next.delete(id);
        return next;
      });
      toast.success(`已批量钉上 ${okCount} 张证据卡片`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : `批量入墙中断（已成功 ${okCount} 张）`);
    } finally {
      setBatchPinning(false);
    }
  };

  const unpinnedCount = result
    ? result.candidates.filter((c) => !pinnedIds.has(c.id)).length
    : 0;
  const selectedUnpinnedCount = result
    ? result.candidates.filter((c) => selectedIds.has(c.id) && !pinnedIds.has(c.id)).length
    : 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] max-w-3xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b border-stone-200/80 px-5 py-3.5 dark:border-stone-800">
          <DialogTitle className="flex items-center gap-2 text-[15px] font-semibold">
            <FileUp size={16} className="text-emerald-600 dark:text-emerald-400" />
            本地 PDF / CSV / TSV 实验数据导入解析
          </DialogTitle>
        </DialogHeader>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* 上传/拖拽区 + 解析模式开关 */}
          <div className="space-y-2.5">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                const file = e.dataTransfer.files?.[0];
                if (file) handleFileChosen(file);
              }}
              onClick={() => fileInputRef.current?.click()}
              className={cn(
                'flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-5 text-center transition-colors',
                dragActive
                  ? 'border-emerald-500 bg-emerald-50/70 dark:border-emerald-500 dark:bg-emerald-950/40'
                  : 'border-stone-300/90 bg-stone-50/60 hover:border-emerald-400 hover:bg-emerald-50/30 dark:border-stone-700 dark:bg-stone-900/50 dark:hover:border-emerald-700'
              )}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPT_EXTENSIONS}
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleFileChosen(file);
                  e.target.value = '';
                }}
              />
              <div className="mb-1.5 flex items-center gap-2 text-stone-600 dark:text-stone-300">
                <FileText size={18} className="text-rose-500" />
                <FileSpreadsheet size={18} className="text-emerald-600" />
              </div>
              <p className="text-[13px] font-medium text-stone-800 dark:text-stone-100">
                {selectedFile
                  ? `已选择：${selectedFile.name} (${formatBytes(selectedFile.size)})`
                  : '点击选择文件，或将 PDF / CSV / TSV / TXT 拖拽到此处'}
              </p>
              <p className="mt-1 text-[11.5px] text-stone-500 dark:text-stone-400">
                自动提取核心发现、定量指标（IC50/Kd/分辨率/p值等）与 PDB / UniProt / PMID / DOI 编号，最大 15 MB
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-stone-600 dark:text-stone-300">
                <input
                  type="checkbox"
                  checked={useLlm}
                  onChange={(e) => setUseLlm(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-stone-300 accent-emerald-600"
                />
                <Sparkles size={12.5} className="text-amber-500" />
                启用 AI 深度提炼（关闭则纯本地规则毫秒级提取）
              </label>

              {selectedFile && !parsing && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-[12px]"
                  onClick={() => void runParse(selectedFile, useLlm)}
                >
                  重新解析
                </Button>
              )}
            </div>
          </div>

          {/* 解析中状态 */}
          {parsing && (
            <div className="flex items-center justify-center gap-2 rounded-lg border border-stone-200 bg-stone-50/70 py-8 text-[13px] text-stone-600 dark:border-stone-800 dark:bg-stone-900/50 dark:text-stone-300">
              <Loader2 size={16} className="animate-spin text-emerald-600" />
              正在解析 {selectedFile?.name} 并提炼证据卡片…
            </div>
          )}

          {/* 错误提示 */}
          {parseError && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50/80 px-3.5 py-2.5 text-[12.5px] text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/50 dark:text-rose-200">
              <AlertTriangle size={15} className="mt-0.5 shrink-0" />
              <span>{parseError}</span>
            </div>
          )}

          {/* 解析结果总览 */}
          {result && !parsing && (
            <div className="space-y-4">
              {/* 警告信息 */}
              {result.warnings.length > 0 && (
                <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-[12px] text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200">
                  {result.warnings.map((w, i) => (
                    <div key={i} className="flex items-start gap-1.5">
                      <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* 元数据摘要 & 识别到的实体/数值 */}
              <div className="rounded-lg border border-stone-200/90 bg-stone-50/50 p-3 dark:border-stone-800 dark:bg-stone-900/40">
                <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-stone-600 dark:text-stone-300">
                  <span className="rounded bg-stone-200/80 px-1.5 py-0.5 font-mono text-[11px] uppercase dark:bg-stone-800">
                    {result.fileKind}
                  </span>
                  <span>{formatBytes(result.sizeBytes)}</span>
                  <span>·</span>
                  <span>
                    提取模式：{result.extractionMode === 'llm' ? 'AI 深度结构化' : '本地规则引擎'}
                  </span>
                  {result.tableSummary && (
                    <>
                      <span>·</span>
                      <span>
                        {result.tableSummary.rowCount} 行 × {result.tableSummary.colCount} 列
                      </span>
                    </>
                  )}
                </div>

                {(result.detectedEntities.length > 0 ||
                  result.detectedMetrics.length > 0 ||
                  (result.detectedResidues && result.detectedResidues.length > 0)) && (
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {result.detectedEntities.slice(0, 12).map((ent) => (
                      <span
                        key={ent}
                        className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 font-mono text-[10.5px] text-sky-800 dark:border-sky-900 dark:bg-sky-950/60 dark:text-sky-200"
                      >
                        <Tag size={10} />
                        {ent}
                      </span>
                    ))}
                    {(result.detectedResidues || []).slice(0, 10).map((res) => (
                      <span
                        key={res}
                        className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 font-mono text-[10.5px] font-medium text-amber-800 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200"
                      >
                        <Dna size={10} />
                        {res}
                      </span>
                    ))}
                    {result.detectedMetrics.slice(0, 8).map((m, idx) => (
                      <span
                        key={`${m}-${idx}`}
                        className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-[10.5px] text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200"
                      >
                        {m}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* 湿实验假说对账建议区（只读建议，绝不自动覆写原假说状态） */}
              {result.reconciliations && result.reconciliations.length > 0 && (
                <div className="rounded-lg border border-violet-200/90 bg-violet-50/45 p-3 dark:border-violet-900/70 dark:bg-violet-950/25">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[12px] font-semibold text-violet-900 dark:text-violet-200">
                      <GitCompareArrows size={13.5} />
                      <span>湿实验假说对账建议（{result.reconciliations.length} 条匹配）</span>
                    </div>
                    <span className="inline-flex items-center gap-1 text-[10.5px] text-stone-500 dark:text-stone-400">
                      <ShieldAlert size={11} className="text-amber-600" />
                      仅作待审连边建议，不自动改写原假说状态
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {result.reconciliations.slice(0, 5).map((rec) => {
                      const vm = VERDICT_META[rec.verdict];
                      return (
                        <div
                          key={`${rec.candidateId}-${rec.hypothesisId}`}
                          className="rounded-md border border-violet-200/70 bg-white/85 px-2.5 py-1.5 text-[11.5px] dark:border-violet-900/50 dark:bg-stone-900/70"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className={cn('rounded border px-1.5 py-0.5 text-[10px] font-medium', vm.badge)}>
                              {vm.label}
                            </span>
                            <span className="font-medium text-stone-800 dark:text-stone-100">
                              → {rec.hypothesisTitle}
                            </span>
                            {rec.matchedResidues.length > 0 && (
                              <span className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] text-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
                                {rec.matchedResidues.join(', ')}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-[11px] text-stone-600 dark:text-stone-400">
                            {rec.rationale}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* CSV/TSV 数值列统计摘要表 */}
              {result.tableSummary && result.tableSummary.numericColumns.length > 0 && (
                <div className="overflow-hidden rounded-lg border border-stone-200/90 dark:border-stone-800">
                  <div className="flex items-center gap-1.5 border-b border-stone-200/80 bg-stone-100/70 px-3 py-1.5 text-[11.5px] font-medium text-stone-700 dark:border-stone-800 dark:bg-stone-900/70 dark:text-stone-200">
                    <Table2 size={13} />
                    数值列统计摘要（前 {Math.min(result.tableSummary.numericColumns.length, 8)} 列）
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[11.5px]">
                      <thead className="bg-stone-50/70 text-stone-500 dark:bg-stone-900/40 dark:text-stone-400">
                        <tr>
                          <th className="px-3 py-1.5 font-medium">列名</th>
                          <th className="px-2 py-1.5 text-right font-medium">样本数</th>
                          <th className="px-2 py-1.5 text-right font-medium">最小值</th>
                          <th className="px-2 py-1.5 text-right font-medium">中位数</th>
                          <th className="px-2 py-1.5 text-right font-medium">均值</th>
                          <th className="px-3 py-1.5 text-right font-medium">最大值</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100 font-mono text-[11px] dark:divide-stone-800/80">
                        {result.tableSummary.numericColumns.slice(0, 8).map((col) => (
                          <tr key={col.name} className="hover:bg-stone-50/70 dark:hover:bg-stone-900/40">
                            <td className="px-3 py-1.5 font-sans font-medium text-stone-800 dark:text-stone-200">
                              {col.name}
                            </td>
                            <td className="px-2 py-1.5 text-right text-stone-600 dark:text-stone-300">
                              {col.count}
                            </td>
                            <td className="px-2 py-1.5 text-right">{col.min}</td>
                            <td className="px-2 py-1.5 text-right">{col.median}</td>
                            <td className="px-2 py-1.5 text-right text-emerald-700 dark:text-emerald-300">
                              {col.mean}
                            </td>
                            <td className="px-3 py-1.5 text-right">{col.max}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* 待审卡片操作条 */}
              {result.candidates.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={toggleSelectAll}
                        className="inline-flex items-center gap-1.5 text-[12px] font-medium text-stone-700 hover:text-stone-950 dark:text-stone-200"
                      >
                        {unpinnedCount > 0 && selectedUnpinnedCount === unpinnedCount ? (
                          <CheckSquare size={14} className="text-emerald-600" />
                        ) : (
                          <Square size={14} className="text-stone-400" />
                        )}
                        待审卡片（{result.candidates.length}）
                      </button>
                    </div>

                    {anchorNodes.length > 0 && (
                      <div className="flex items-center gap-1.5 text-[11.5px] text-stone-600 dark:text-stone-300">
                        <span>入墙时自动关联：</span>
                        <select
                          value={linkTargetId}
                          onChange={(e) => setLinkTargetId(e.target.value)}
                          className="max-w-[220px] truncate rounded-md border border-stone-300 bg-white px-2 py-1 text-[11.5px] text-stone-800 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100"
                        >
                          <option value="">优先按对账建议连边</option>
                          {anchorNodes.map((n) => (
                            <option key={n.id} value={n.id}>
                              [{NODE_KIND_LABEL[n.kind]}] {n.title}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>

                  {/* 候选卡片列表 */}
                  <div className="space-y-2">
                    {result.candidates.map((c) => {
                      const isPinned = pinnedIds.has(c.id);
                      const isSelected = selectedIds.has(c.id);
                      const isPinning = pinningId === c.id;
                      return (
                        <div
                          key={c.id}
                          className={cn(
                            'rounded-xl border p-3 transition-colors',
                            isPinned
                              ? 'border-emerald-200/80 bg-emerald-50/40 opacity-75 dark:border-emerald-900/60 dark:bg-emerald-950/20'
                              : isSelected
                                ? 'border-emerald-400/80 bg-white shadow-xs dark:border-emerald-700 dark:bg-stone-900'
                                : 'border-stone-200/90 bg-white/80 dark:border-stone-800 dark:bg-stone-900/60'
                          )}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex min-w-0 flex-1 items-start gap-2.5">
                              <button
                                type="button"
                                disabled={isPinned}
                                onClick={() => toggleSelect(c.id)}
                                className="mt-0.5 shrink-0 text-stone-400 hover:text-emerald-600 disabled:opacity-40"
                              >
                                {isSelected && !isPinned ? (
                                  <CheckSquare size={15} className="text-emerald-600" />
                                ) : (
                                  <Square size={15} />
                                )}
                              </button>
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className={cn(
                                      'rounded border px-1.5 py-0.5 text-[10.5px] font-medium',
                                      KIND_BADGE_STYLE[c.kind]
                                    )}
                                  >
                                    {NODE_KIND_LABEL[c.kind]}
                                  </span>
                                  <span className="text-[13px] font-semibold text-stone-900 dark:text-stone-100">
                                    {c.title}
                                  </span>
                                  <span className="font-mono text-[10.5px] text-stone-400">
                                    置信度 {Math.round(c.confidence * 100)}%
                                  </span>
                                </div>
                                <p className="mt-1 text-[12.5px] leading-relaxed text-stone-700 dark:text-stone-300">
                                  {c.content}
                                </p>
                                {c.suggestedLink && !linkTargetId && (
                                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 rounded-md border border-violet-200/80 bg-violet-50/60 px-2 py-1 text-[11px] dark:border-violet-900/60 dark:bg-violet-950/30">
                                    <span
                                      className={cn(
                                        'rounded border px-1.5 py-0.5 text-[10px] font-medium',
                                        VERDICT_META[c.suggestedLink.verdict].badge
                                      )}
                                    >
                                      {VERDICT_META[c.suggestedLink.verdict].label}
                                    </span>
                                    <span className="truncate font-medium text-violet-900 dark:text-violet-200">
                                      入墙自动连边 → {c.suggestedLink.targetTitle}
                                    </span>
                                  </div>
                                )}
                                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                  {c.sourceRef && (
                                    <span className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[10.5px] text-stone-600 dark:bg-stone-800 dark:text-stone-300">
                                      {c.sourceRef}
                                    </span>
                                  )}
                                  {(c.residues || []).slice(0, 5).map((r) => (
                                    <span
                                      key={r}
                                      className="inline-flex items-center gap-0.5 rounded bg-amber-50 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-200"
                                    >
                                      <Dna size={9.5} />
                                      {r}
                                    </span>
                                  ))}
                                  {c.metrics.slice(0, 4).map((m, idx) => (
                                    <span
                                      key={`${m}-${idx}`}
                                      className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[10.5px] text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                    >
                                      {m}
                                    </span>
                                  ))}
                                  {c.tags.slice(0, 4).map((t) => (
                                    <span
                                      key={t}
                                      className="rounded bg-stone-100/80 px-1.5 py-0.5 text-[10.5px] text-stone-500 dark:bg-stone-800/80 dark:text-stone-400"
                                    >
                                      #{t}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            </div>

                            <Button
                              size="sm"
                              variant={isPinned ? 'ghost' : 'outline'}
                              disabled={isPinned || isPinning || batchPinning}
                              onClick={() => void handlePinSingle(c)}
                              className={cn(
                                'h-7 shrink-0 gap-1 text-[11.5px]',
                                isPinned
                                  ? 'text-emerald-700 dark:text-emerald-300'
                                  : 'border-emerald-300 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                              )}
                            >
                              {isPinning ? (
                                <Loader2 size={12} className="animate-spin" />
                              ) : isPinned ? (
                                <Check size={12} />
                              ) : (
                                <Pin size={12} />
                              )}
                              {isPinned ? '已入墙' : '一键入墙'}
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div className="flex items-center justify-between border-t border-stone-200/80 bg-stone-50/70 px-5 py-3 dark:border-stone-800 dark:bg-stone-900/60">
          <span className="text-[11.5px] text-stone-500 dark:text-stone-400">
            提示：也可直接把本地 PDF / CSV / TSV 拖到证据墙画布上触发解析
          </span>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              className="h-8 text-[12px]"
              onClick={() => onOpenChange(false)}
            >
              <X size={13} className="mr-1" />
              关闭
            </Button>
            {result && unpinnedCount > 0 && (
              <Button
                size="sm"
                disabled={selectedUnpinnedCount === 0 || batchPinning}
                onClick={() => void handlePinSelected()}
                className="h-8 gap-1.5 bg-emerald-700 text-[12px] text-white hover:bg-emerald-800"
              >
                {batchPinning ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Pin size={13} />
                )}
                批量入墙（{selectedUnpinnedCount}）
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
