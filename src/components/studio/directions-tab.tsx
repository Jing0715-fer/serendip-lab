'use client';

// directions-tab.tsx — 深研方向 + 可执行实验设计矩阵（P4）
// 从证据链提炼值得深入研究的方向 + 可勾选实验验证矩阵 + 一键回填证据墙 + 一键发起定向深挖。
import { Fragment, useState } from 'react';
import {
  CheckCircle2,
  CircleDashed,
  ClipboardCopy,
  ClipboardList,
  Clock,
  Compass,
  ExternalLink,
  FlaskConical,
  Link2,
  Loader2,
  Microscope,
  PlusCircle,
  Presentation,
  RefreshCw,
  Send,
  Sparkles,
  Table2,
  Target,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { citationLabel, resolveCitationUrl } from '@/lib/citation';
import { downloadExperimentSopMarkdown, downloadLabMeetingMarpMarkdown } from '@/lib/lab-export';
import { useStudio, isAgentWorking } from '@/store/studio';
import { fmt, localeOf, useI18n, useT } from '@/lib/i18n';
import type { EdgeRelation, ExperimentDesignRow, ExperimentVerifyStatus, ResearchDirection } from '@/lib/types';

const VERIFY_STATUS_ORDER: ExperimentVerifyStatus[] = ['pending', 'running', 'confirmed', 'falsified'];

const VERIFY_STATUS_META: Record<
  ExperimentVerifyStatus,
  {
    label: string;
    activeClass: string;
    badgeClass: string;
    relation: EdgeRelation;
    relationLabel: string;
    nodeStatus: 'new' | 'strong' | 'contradicted';
    confidence: number;
  }
> = {
  pending: {
    label: '待验证',
    activeClass: 'border-stone-400 bg-stone-200/80 text-stone-800 dark:border-stone-500 dark:bg-stone-700 dark:text-stone-100',
    badgeClass: 'bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300',
    relation: 'relates',
    relationLabel: '关联',
    nodeStatus: 'new',
    confidence: 0.45,
  },
  running: {
    label: '进行中',
    activeClass: 'border-sky-500/60 bg-sky-100 text-sky-900 dark:border-sky-500/60 dark:bg-sky-950/70 dark:text-sky-200',
    badgeClass: 'bg-sky-100/80 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300',
    relation: 'relates',
    relationLabel: '关联',
    nodeStatus: 'new',
    confidence: 0.6,
  },
  confirmed: {
    label: '已证实',
    activeClass: 'border-emerald-600/60 bg-emerald-100 text-emerald-900 dark:border-emerald-500/60 dark:bg-emerald-950/70 dark:text-emerald-200',
    badgeClass: 'bg-emerald-100/80 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
    relation: 'supports',
    relationLabel: '支持',
    nodeStatus: 'strong',
    confidence: 0.9,
  },
  falsified: {
    label: '已证伪',
    activeClass: 'border-red-600/60 bg-red-100 text-red-900 dark:border-red-500/60 dark:bg-red-950/70 dark:text-red-200',
    badgeClass: 'bg-red-100/80 text-red-800 dark:bg-red-950/60 dark:text-red-300',
    relation: 'contradicts',
    relationLabel: '反驳',
    nodeStatus: 'contradicted',
    confidence: 0.85,
  },
};

function StatusIcon({ status, size = 10 }: { status: ExperimentVerifyStatus; size?: number }) {
  if (status === 'confirmed') return <CheckCircle2 size={size} className="shrink-0" />;
  if (status === 'falsified') return <XCircle size={size} className="shrink-0" />;
  if (status === 'running') return <Clock size={size} className="shrink-0" />;
  return <CircleDashed size={size} className="shrink-0" />;
}

function ScoreDots({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-[10px] text-stone-500 dark:text-stone-400">{label}</span>
      <div className="flex gap-0.5">
        {Array.from({ length: 5 }).map((_, i) => (
          <span key={i} className={cn('h-1.5 w-3 rounded-sm', i < value ? tone : 'bg-stone-200 dark:bg-stone-700')} />
        ))}
      </div>
    </div>
  );
}

function buildMatrixRows(d: ResearchDirection): { rows: ExperimentDesignRow[]; inferred: boolean } {
  if (d.plan?.experimentMatrix && d.plan.experimentMatrix.length > 0) {
    return { rows: d.plan.experimentMatrix, inferred: false };
  }
  // 兼容旧案件历史方向：从关键问题/方法/预期产出/风险自动组装结构化视图
  const qs = d.plan?.keyQuestions ?? [];
  if (!qs.length) return { rows: [], inferred: true };
  const methodsText = (d.plan?.methods ?? []).slice(0, 3).join(' / ') || '结合文献与实验体系设计';
  const rows: ExperimentDesignRow[] = qs.slice(0, 3).map((q, idx) => ({
    hypothesis: q,
    assay: d.plan?.approach?.[idx]?.detail || methodsText,
    controls: '阳性对照 + 阴性/载体对照 + 排除混杂因素对照（重新生成方向可获完整对照细化）',
    readout: idx === 0 && d.plan?.expectedOutcome ? d.plan.expectedOutcome : '定量功能/结构读出指标',
    falsification: d.plan?.risks || '关键指标无显著差异或被混杂对照解释即证伪',
  }));
  return { rows, inferred: true };
}

function matrixToMarkdown(title: string, rows: ExperimentDesignRow[]): string {
  const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n+/g, ' ');
  const header = `### ${title} — 实验设计矩阵\n\n| 验证状态 | 待验证假说 | 实验体系与处理 | 核心对照 | 定量读出 | 证伪判据 / 止损线 | 实测结果摘要 |\n|---|---|---|---|---|---|---|`;
  const body = rows
    .map((r) => {
      const st = VERIFY_STATUS_META[r.verifyStatus ?? 'pending'].label;
      return `| ${st} | ${esc(r.hypothesis)} | ${esc(r.assay)} | ${esc(r.controls)} | ${esc(r.readout)} | ${esc(r.falsification)} | ${esc(r.resultNote ?? '—')} |`;
    })
    .join('\n');
  return `${header}\n${body}`;
}

function DirectionCard({ d, rank, directionIndex }: { d: ResearchDirection; rank: number; directionIndex: number }) {
  const nodes = useStudio((s) => s.nodes);
  const session = useStudio((s) => s.session);
  const openInspector = useStudio((s) => s.openInspector);
  const startResearch = useStudio((s) => s.startResearch);
  const sendChat = useStudio((s) => s.sendChat);
  const addNote = useStudio((s) => s.addNote);
  const updateExperimentRow = useStudio((s) => s.updateExperimentRow);
  const t = useT();
  const [launching, setLaunching] = useState(false);
  const [backfillIdx, setBackfillIdx] = useState<number | null>(null);
  const [draftStatus, setDraftStatus] = useState<ExperimentVerifyStatus>('confirmed');
  const [draftNote, setDraftNote] = useState('');
  const [draftAnchorId, setDraftAnchorId] = useState<string>('');
  const [submittingRow, setSubmittingRow] = useState<number | null>(null);

  const working = isAgentWorking(session?.status);
  const refNodes = d.evidenceRefs
    .map((ref) => nodes.find((n) => n.title === ref || n.title.includes(ref) || ref.includes(n.title)))
    .filter((n): n is NonNullable<typeof n> => Boolean(n));
  const { rows: matrixRows, inferred: matrixInferred } = buildMatrixRows(d);

  const statusCounts = matrixRows.reduce(
    (acc, r) => {
      const st = r.verifyStatus ?? 'pending';
      acc[st] += 1;
      return acc;
    },
    { pending: 0, running: 0, confirmed: 0, falsified: 0 } as Record<ExperimentVerifyStatus, number>
  );

  async function handleStatusToggle(rowIndex: number, nextStatus: ExperimentVerifyStatus) {
    if (!session) return;
    await updateExperimentRow({
      directionIndex,
      rowIndex,
      verifyStatus: nextStatus,
      fallbackRows: matrixInferred ? matrixRows : undefined,
    });
  }

  function openBackfillForm(rowIndex: number, row: ExperimentDesignRow) {
    if (backfillIdx === rowIndex) {
      setBackfillIdx(null);
      return;
    }
    const cur = row.verifyStatus ?? 'pending';
    setDraftStatus(cur === 'pending' ? 'confirmed' : cur);
    setDraftNote(row.resultNote ?? '');
    setDraftAnchorId(refNodes[0]?.id ?? '');
    setBackfillIdx(rowIndex);
  }

  async function handleSaveNoteOnly(rowIndex: number) {
    if (!session || submittingRow !== null) return;
    setSubmittingRow(rowIndex);
    try {
      await updateExperimentRow({
        directionIndex,
        rowIndex,
        verifyStatus: draftStatus,
        resultNote: draftNote,
        fallbackRows: matrixInferred ? matrixRows : undefined,
      });
      setBackfillIdx(null);
      toast.success('已保存实验状态与结果备注');
    } finally {
      setSubmittingRow(null);
    }
  }

  async function handlePushToBoard(rowIndex: number, row: ExperimentDesignRow) {
    if (!session || submittingRow !== null) return;
    const meta = VERIFY_STATUS_META[draftStatus];
    const summaryText =
      draftNote.trim() || `针对假说「${row.hypothesis}」完成实验验证，当前判定：${meta.label}。定量读出：${row.readout}`;
    setSubmittingRow(rowIndex);
    try {
      const created = await addNote({
        kind: 'evidence',
        title: `[实验${meta.label}] ${row.hypothesis.slice(0, 42)}`,
        content: summaryText,
        detail: [
          `深研方向：${d.title}`,
          `验证状态：${meta.label}`,
          `待验证假说：${row.hypothesis}`,
          `实验体系与处理：${row.assay}`,
          `核心对照：${row.controls}`,
          `定量读出：${row.readout}`,
          `证伪判据：${row.falsification}`,
          draftNote.trim() ? `实测结果记录：${draftNote.trim()}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        sourceRef: `实验验证 · ${d.title.slice(0, 24)}`,
        confidence: meta.confidence,
        status: meta.nodeStatus,
        tags: ['实验验证', meta.label, d.title.slice(0, 16)],
        linkToNodeId: draftAnchorId || undefined,
        linkRelation: draftAnchorId ? meta.relation : undefined,
        linkLabel: draftAnchorId ? `实验${meta.label}` : undefined,
      });
      await updateExperimentRow({
        directionIndex,
        rowIndex,
        verifyStatus: draftStatus,
        resultNote: summaryText,
        linkedNodeId: created?.id,
        fallbackRows: matrixInferred ? matrixRows : undefined,
      });
      setBackfillIdx(null);
      toast.success(
        draftAnchorId
          ? `已将实验结果回填为证据墙新卡片，并建立「${meta.relationLabel}」关联`
          : '已将实验结果回填为证据墙新卡片'
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '回填证据墙失败');
    } finally {
      setSubmittingRow(null);
    }
  }

  async function launchDirectionResearch() {
    if (!session || launching) return;
    setLaunching(true);
    const focusPrompt = `【方向定向深挖】围绕深研方向「${d.title}」展开下一轮验证调查。研究目标：${d.plan?.objective || d.why}。优先核查其实验设计矩阵中的关键对照、临床/结构/互作证据与潜在证伪点。`;
    try {
      if (working) {
        await sendChat(focusPrompt);
        toast.success('已将该方向作为优先指令插入当前调查队列');
      } else {
        await startResearch({ focus: focusPrompt, maxSteps: 24, maxMinutes: 10 });
        toast.success(`已围绕「${d.title}」启动新一轮定向调查`);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '启动失败');
    } finally {
      setLaunching(false);
    }
  }

  return (
    <article className="relative rounded-2xl border border-stone-300/70 bg-white/70 p-4 shadow-sm transition-shadow hover:shadow-md dark:border-stone-700 dark:bg-stone-800/50">
      {/* 头部：编号 + 评分 + 一键定向深挖 */}
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-gradient-to-b from-[#a3450f] to-[#8a380c] text-[12px] font-bold tabular-nums text-amber-50">
          {rank}
        </span>
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          <ScoreDots label={t('dir.novelty')} value={d.scores.novelty} tone="bg-[#b45309]" />
          <ScoreDots label={t('dir.feasibility')} value={d.scores.feasibility} tone="bg-emerald-600" />
          <ScoreDots label={t('dir.impact')} value={d.scores.impact} tone="bg-[#b91c1c]" />
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={launching || !session}
          onClick={() => void launchDirectionResearch()}
          className="ml-auto h-7 gap-1 border-amber-700/40 bg-amber-50/80 px-2.5 text-[11px] font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-600/50 dark:bg-amber-950/40 dark:text-amber-200"
          title="基于该方向直接发起新一轮定向验证调查"
        >
          {launching ? <Loader2 size={11} className="animate-spin" /> : <Microscope size={11} />}
          {working ? '插入当前调查' : '以此方向深挖'}
        </Button>
      </div>
      <h3 className="mb-1.5 font-display text-[15px] font-bold leading-snug text-stone-800 dark:text-stone-100">{d.title}</h3>
      {d.why && (
        <p className="mb-3 text-[12.5px] leading-relaxed text-stone-600 dark:text-stone-300">{d.why}</p>
      )}

      {/* 证据链锚点 */}
      {refNodes.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-1.5 border-t border-stone-200/70 pt-2 dark:border-stone-700/60">
          <Link2 size={11} className="text-stone-400" />
          <span className="text-[10.5px] text-stone-400">{t('dir.anchors')}</span>
          {refNodes.map((n) => (
            <button
              key={n.id}
              onClick={() => openInspector(n.id)}
              className="max-w-[170px] truncate rounded-full border border-stone-300 px-2 py-0.5 text-[10.5px] text-stone-600 underline-offset-2 hover:border-amber-700/40 hover:text-amber-800 dark:border-stone-600 dark:text-stone-300 dark:hover:text-amber-400"
            >
              {n.title}
            </button>
          ))}
        </div>
      )}

      {/* 研究计划 */}
      {d.plan && (
        <div className="space-y-3 rounded-xl border border-amber-800/15 bg-[#faf5ea]/80 p-3 dark:border-amber-500/15 dark:bg-amber-950/15">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-[#8a380c] dark:text-amber-400">
            <Target size={11} /> {t('dir.plan')}
          </div>

          {d.plan.objective && (
            <div>
              <div className="mb-0.5 text-[10.5px] font-semibold text-stone-500 dark:text-stone-400">{t('dir.objective')}</div>
              <p className="text-[12.5px] font-medium leading-relaxed text-stone-800 dark:text-stone-100">{d.plan.objective}</p>
            </div>
          )}

          {d.plan.keyQuestions.length > 0 && (
            <div>
              <div className="mb-1 text-[10.5px] font-semibold text-stone-500 dark:text-stone-400">{t('dir.keyQuestions')}</div>
              <ul className="space-y-1">
                {d.plan.keyQuestions.map((q, i) => (
                  <li key={i} className="flex gap-1.5 text-[12px] leading-relaxed text-stone-700 dark:text-stone-200">
                    <span className="shrink-0 font-semibold text-[#a3450f] dark:text-amber-500">Q{i + 1}</span>
                    <span>{q}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {d.plan.approach.length > 0 && (
            <div>
              <div className="mb-1.5 text-[10.5px] font-semibold text-stone-500 dark:text-stone-400">{t('dir.approach')}</div>
              <ol className="relative space-y-2.5 border-l-2 border-dashed border-amber-800/25 pl-4 dark:border-amber-500/25">
                {d.plan.approach.map((s, i) => (
                  <li key={i} className="relative">
                    <span className="absolute -left-[21px] top-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full border border-[#a3450f]/50 bg-[#fdf3d7] text-[8px] font-bold text-[#8a380c] dark:border-amber-500/50 dark:bg-amber-950 dark:text-amber-300">
                      {i + 1}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[12px] font-semibold text-stone-800 dark:text-stone-100">{s.step}</span>
                      {s.duration && (
                        <Badge variant="outline" className="h-4 px-1.5 text-[9.5px] font-normal text-stone-500 dark:border-stone-600 dark:text-stone-400">
                          {s.duration}
                        </Badge>
                      )}
                    </div>
                    {s.detail && <p className="mt-0.5 text-[11.5px] leading-relaxed text-stone-600 dark:text-stone-300">{s.detail}</p>}
                  </li>
                ))}
              </ol>
            </div>
          )}

          {d.plan.methods.length > 0 && (
            <div>
              <div className="mb-1 text-[10.5px] font-semibold text-stone-500 dark:text-stone-400">{t('dir.methods')}</div>
              <div className="flex flex-wrap gap-1.5">
                {d.plan.methods.map((m, i) => (
                  <span
                    key={i}
                    className="rounded-full border border-stone-300/80 bg-white/70 px-2 py-0.5 text-[10.5px] text-stone-600 dark:border-stone-600 dark:bg-stone-800/70 dark:text-stone-300"
                  >
                    {m}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* P4：可执行实验设计矩阵（支持验证状态勾选追踪 + 一键回填证据墙） */}
          {matrixRows.length > 0 && (
            <div className="rounded-xl border border-stone-300/80 bg-white/85 p-2.5 dark:border-stone-700 dark:bg-stone-900/70">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-stone-800 dark:text-stone-100">
                  <Table2 size={12} className="text-[#a3450f] dark:text-amber-400" />
                  可执行实验设计矩阵
                  <div className="flex flex-wrap items-center gap-1 font-normal">
                    {VERIFY_STATUS_ORDER.map((st) => {
                      const cnt = statusCounts[st];
                      if (cnt === 0) return null;
                      return (
                        <span
                          key={st}
                          className={cn('inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[9.5px]', VERIFY_STATUS_META[st].badgeClass)}
                        >
                          <StatusIcon status={st} size={9} />
                          {VERIFY_STATUS_META[st].label} {cnt}
                        </span>
                      );
                    })}
                  </div>
                  {matrixInferred && (
                    <span className="rounded bg-stone-200/80 px-1.5 py-0.5 text-[9.5px] font-normal text-stone-500 dark:bg-stone-800 dark:text-stone-400">
                      兼容视图
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(matrixToMarkdown(d.title, matrixRows))
                      .then(() => toast.success('已复制 Markdown 实验设计矩阵'))
                      .catch(() => toast.error('复制失败'));
                  }}
                  className="inline-flex items-center gap-1 rounded border border-stone-300/80 bg-stone-50 px-1.5 py-0.5 text-[10px] text-stone-600 hover:border-amber-600/50 hover:text-amber-900 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300"
                >
                  <ClipboardCopy size={10} />
                  复制 Markdown
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[11px] leading-relaxed">
                  <thead>
                    <tr className="border-b border-stone-300/80 bg-stone-100/80 text-stone-600 dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-300">
                      <th className="min-w-[148px] px-2 py-1.5 font-semibold">验证状态与回填</th>
                      <th className="min-w-[130px] px-2 py-1.5 font-semibold">待验证假说</th>
                      <th className="min-w-[125px] px-2 py-1.5 font-semibold">实验体系与处理</th>
                      <th className="min-w-[125px] px-2 py-1.5 font-semibold">核心对照</th>
                      <th className="min-w-[115px] px-2 py-1.5 font-semibold">定量读出</th>
                      <th className="min-w-[125px] px-2 py-1.5 font-semibold text-red-800 dark:text-red-300">证伪判据 / 止损线</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-200/80 dark:divide-stone-800">
                    {matrixRows.map((row, idx) => {
                      const curStatus: ExperimentVerifyStatus = row.verifyStatus ?? 'pending';
                      const linkedNode = row.linkedNodeId ? nodes.find((n) => n.id === row.linkedNodeId) : undefined;
                      const isBackfillOpen = backfillIdx === idx;
                      return (
                        <Fragment key={idx}>
                          <tr
                            className={cn(
                              'align-top transition-colors hover:bg-amber-50/40 dark:hover:bg-amber-950/15',
                              curStatus === 'confirmed' && 'bg-emerald-50/35 dark:bg-emerald-950/10',
                              curStatus === 'falsified' && 'bg-red-50/35 dark:bg-red-950/10'
                            )}
                          >
                            <td className="px-2 py-1.5">
                              <div className="grid grid-cols-2 gap-1">
                                {VERIFY_STATUS_ORDER.map((st) => {
                                  const active = curStatus === st;
                                  return (
                                    <button
                                      key={st}
                                      type="button"
                                      onClick={() => void handleStatusToggle(idx, st)}
                                      className={cn(
                                        'inline-flex items-center justify-center gap-0.5 rounded border px-1.5 py-0.5 text-[10px] transition-colors',
                                        active
                                          ? cn('font-semibold shadow-xs', VERIFY_STATUS_META[st].activeClass)
                                          : 'border-stone-200/90 bg-white/70 text-stone-500 hover:border-stone-300 hover:text-stone-700 dark:border-stone-700 dark:bg-stone-800/60 dark:text-stone-400 dark:hover:text-stone-200'
                                      )}
                                    >
                                      <StatusIcon status={st} size={9} />
                                      {VERIFY_STATUS_META[st].label}
                                    </button>
                                  );
                                })}
                              </div>
                              {row.resultNote && (
                                <p
                                  className="mt-1.5 line-clamp-2 rounded bg-stone-100/80 px-1.5 py-1 text-[10px] leading-snug text-stone-600 dark:bg-stone-800/80 dark:text-stone-300"
                                  title={row.resultNote}
                                >
                                  {row.resultNote}
                                </p>
                              )}
                              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                                {linkedNode ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => openInspector(linkedNode.id)}
                                      className="inline-flex items-center gap-1 rounded border border-emerald-600/40 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 hover:bg-emerald-100 dark:border-emerald-500/40 dark:bg-emerald-950/50 dark:text-emerald-300"
                                      title={`查看已回填卡片：${linkedNode.title}`}
                                    >
                                      <CheckCircle2 size={9} />
                                      查看回填卡
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => openBackfillForm(idx, row)}
                                      className="inline-flex items-center gap-0.5 rounded border border-stone-300/80 bg-white px-1.5 py-0.5 text-[10px] text-stone-600 hover:border-amber-600/50 hover:text-amber-800 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300"
                                      title="补充结果或再次回填新卡片"
                                    >
                                      <PlusCircle size={9} />
                                      再回填
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => openBackfillForm(idx, row)}
                                    className={cn(
                                      'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors',
                                      isBackfillOpen
                                        ? 'border-amber-600 bg-amber-100 text-amber-900 dark:border-amber-500 dark:bg-amber-950/60 dark:text-amber-200'
                                        : 'border-amber-700/35 bg-amber-50/80 text-amber-900 hover:bg-amber-100 dark:border-amber-600/40 dark:bg-amber-950/35 dark:text-amber-200'
                                    )}
                                  >
                                    <PlusCircle size={10} />
                                    回填证据墙
                                  </button>
                                )}
                              </div>
                            </td>
                            <td className="px-2 py-1.5 font-medium text-stone-800 dark:text-stone-100">{row.hypothesis}</td>
                            <td className="px-2 py-1.5 text-stone-700 dark:text-stone-200">{row.assay}</td>
                            <td className="px-2 py-1.5 text-stone-700 dark:text-stone-200">{row.controls}</td>
                            <td className="px-2 py-1.5 text-emerald-900 dark:text-emerald-300">{row.readout}</td>
                            <td className="px-2 py-1.5 text-red-900/90 dark:text-red-300/90">{row.falsification}</td>
                          </tr>
                          {isBackfillOpen && (
                            <tr className="bg-amber-50/70 dark:bg-amber-950/25">
                              <td colSpan={6} className="px-3 py-2.5">
                                <div className="space-y-2 rounded-lg border border-amber-700/25 bg-white/90 p-2.5 dark:border-amber-600/30 dark:bg-stone-900/90">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-900 dark:text-amber-300">
                                      <FlaskConical size={12} />
                                      记录实验验证结果并回填至证据墙
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1">
                                      {VERIFY_STATUS_ORDER.map((st) => (
                                        <button
                                          key={st}
                                          type="button"
                                          onClick={() => setDraftStatus(st)}
                                          className={cn(
                                            'inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-[10px]',
                                            draftStatus === st
                                              ? cn('font-semibold', VERIFY_STATUS_META[st].activeClass)
                                              : 'border-stone-200 bg-stone-50 text-stone-500 hover:text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-400'
                                          )}
                                        >
                                          <StatusIcon status={st} size={9} />
                                          {VERIFY_STATUS_META[st].label}
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                  <textarea
                                    rows={2}
                                    value={draftNote}
                                    onChange={(e) => setDraftNote(e.target.value)}
                                    placeholder="填写实测结果摘要（如样本量、IC50/分辨率/折叠变化、阳性与阴性对照表现或反常现象）…"
                                    className="w-full rounded-md border border-stone-300 bg-white px-2 py-1.5 text-[11.5px] text-stone-800 outline-none focus:border-amber-600 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-100"
                                  />
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <label className="flex items-center gap-1.5 text-[10.5px] text-stone-600 dark:text-stone-300">
                                      <span>连边锚点：</span>
                                      <select
                                        value={draftAnchorId}
                                        onChange={(e) => setDraftAnchorId(e.target.value)}
                                        className="max-w-[210px] rounded border border-stone-300 bg-white px-1.5 py-0.5 text-[10.5px] text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
                                      >
                                        <option value="">不自动连边</option>
                                        {refNodes.map((n) => (
                                          <option key={n.id} value={n.id}>
                                            {n.title}
                                          </option>
                                        ))}
                                      </select>
                                      {draftAnchorId && (
                                        <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[9.5px] text-stone-500 dark:bg-stone-800 dark:text-stone-400">
                                          关系：{VERIFY_STATUS_META[draftStatus].relationLabel}
                                        </span>
                                      )}
                                    </label>
                                    <div className="flex items-center gap-1.5">
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        onClick={() => setBackfillIdx(null)}
                                        className="h-6 px-2 text-[10.5px]"
                                      >
                                        取消
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        disabled={submittingRow !== null}
                                        onClick={() => void handleSaveNoteOnly(idx)}
                                        className="h-6 px-2 text-[10.5px]"
                                      >
                                        仅保存备注
                                      </Button>
                                      <Button
                                        size="sm"
                                        disabled={submittingRow !== null}
                                        onClick={() => void handlePushToBoard(idx, row)}
                                        className="h-6 gap-1 bg-gradient-to-b from-[#a3450f] to-[#8a380c] px-2.5 text-[10.5px] text-amber-50 hover:from-[#8f3c0c]"
                                      >
                                        {submittingRow === idx ? <Loader2 size={10} className="animate-spin" /> : <Send size={10} />}
                                        生成证据墙新卡片
                                      </Button>
                                    </div>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {d.plan.expectedOutcome && (
            <div className="rounded-lg border border-emerald-700/20 bg-emerald-50/60 px-2.5 py-2 dark:border-emerald-700/30 dark:bg-emerald-950/20">
              <div className="mb-0.5 flex items-center gap-1 text-[10.5px] font-semibold text-emerald-800 dark:text-emerald-400">
                <FlaskConical size={10} /> {t('dir.outcome')}
              </div>
              <p className="text-[12px] leading-relaxed text-emerald-900 dark:text-emerald-200">{d.plan.expectedOutcome}</p>
            </div>
          )}

          {d.plan.risks && (
            <div>
              <div className="mb-0.5 text-[10.5px] font-semibold text-stone-500 dark:text-stone-400">{t('dir.risks')}</div>
              <p className="text-[11.5px] leading-relaxed text-stone-600 dark:text-stone-300">{d.plan.risks}</p>
            </div>
          )}
        </div>
      )}

      {/* 文献（可点击打开原文） */}
      {d.literature.length > 0 && (
        <div className="mt-3 border-t border-stone-200/70 pt-2.5 dark:border-stone-700/60">
          <div className="mb-1.5 text-[10.5px] font-semibold text-stone-500 dark:text-stone-400">{t('dir.literature')}</div>
          <ul className="space-y-1.5">
            {d.literature.map((l, i) => {
              const url = resolveCitationUrl(l.ref, null);
              return (
                <li key={i} className="flex items-start gap-1.5 text-[11.5px] leading-relaxed">
                  {url ? (
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-w-0 items-center gap-1 rounded border border-stone-300/70 bg-white/60 px-1.5 py-0.5 font-mono text-[10.5px] text-emerald-800 underline-offset-2 hover:border-emerald-600/50 hover:text-emerald-700 hover:underline dark:border-stone-600 dark:bg-stone-800/60 dark:text-emerald-400"
                    >
                      <span className="truncate">{citationLabel(l.ref)}</span>
                      <ExternalLink size={9} className="shrink-0" />
                    </a>
                  ) : (
                    <span className="rounded border border-stone-300/70 bg-white/60 px-1.5 py-0.5 font-mono text-[10.5px] text-stone-500 dark:border-stone-600 dark:bg-stone-800/60 dark:text-stone-400">
                      {citationLabel(l.ref)}
                    </span>
                  )}
                  {l.note && <span className="min-w-0 flex-1 text-stone-500 dark:text-stone-400">{l.note}</span>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </article>
  );
}

export function DirectionsTab() {
  const session = useStudio((s) => s.session);
  const nodes = useStudio((s) => s.nodes);
  const edges = useStudio((s) => s.edges);
  const narrative = useStudio((s) => s.narrative);
  const directions = useStudio((s) => s.directions);
  const directionsBusy = useStudio((s) => s.directionsBusy);
  const nodeCount = nodes.length;
  const generate = useStudio((s) => s.generateDirections);
  const t = useT();
  const lang = useI18n((s) => s.lang);

  // 生成中：审阅动画
  if (directionsBusy && !directions) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
        <div className="relative flex h-16 w-16 items-center justify-center rounded-full border-2 border-dashed border-[#a3450f]/40">
          <Compass size={26} className="animate-pulse text-[#a3450f] dark:text-amber-500" />
          <span className="absolute inset-0 animate-ping rounded-full border border-[#a3450f]/20" />
        </div>
        <div className="font-display text-[15px] font-bold text-stone-600 dark:text-stone-300">{t('dir.busyTitle')}</div>
        <p className="max-w-[360px] text-[12.5px] leading-relaxed text-stone-400">
          {t('dir.busyBody')}
        </p>
        <Loader2 size={16} className="animate-spin text-stone-400" />
      </div>
    );
  }

  // 空态
  if (!directions) {
    const tooFew = nodeCount < 3;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-full border-2 border-dashed border-stone-300 text-stone-300 dark:border-stone-700">
          <Compass size={22} />
        </div>
        <div className="font-display text-[15px] font-bold text-stone-600 dark:text-stone-300">{t('dir.emptyTitle')}</div>
        <p className="max-w-[380px] text-[12.5px] leading-relaxed text-stone-400">
          {t('dir.emptyBody')}
        </p>
        <Button
          onClick={() => void generate()}
          disabled={tooFew}
          className="mt-1 gap-1.5 bg-gradient-to-b from-[#a3450f] to-[#8a380c] text-[13px] text-amber-50 hover:from-[#8f3c0c]"
        >
          <Sparkles size={13} />
          {tooFew ? fmt(t('dir.tooFew'), { n: nodeCount }) : t('dir.emptyButton')}
        </Button>
        {tooFew && (
          <p className="max-w-[300px] text-[10.5px] leading-relaxed text-stone-400">{t('dir.tooFewHint')}</p>
        )}
      </div>
    );
  }

  // 结果
  return (
    <div className="studio-scroll h-full overflow-y-auto bg-[#f7f4ee] px-4 py-4 dark:bg-[#171411] sm:px-6">
      <div className="mx-auto max-w-[720px]">
        <div className="mb-4 rounded-2xl border border-amber-700/25 bg-gradient-to-b from-[#fdf3d7]/90 to-[#faecc8]/70 p-3.5 shadow-sm dark:border-amber-600/25 dark:from-amber-950/40 dark:to-amber-900/20">
          <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-[#8a380c] dark:text-amber-400">
            <Compass size={12} /> {t('dir.resultHeader')}
            <span className="ml-auto font-normal text-stone-500 dark:text-stone-400">
              {new Date(directions.generatedAt).toLocaleString(localeOf(lang), { hour12: false })}
            </span>
          </div>
          {directions.summary && (
            <p className="text-[12.5px] leading-relaxed text-stone-700 dark:text-stone-200">{directions.summary}</p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void generate()}
              disabled={directionsBusy}
              className="h-7 gap-1 border-amber-700/30 bg-white/60 text-[11.5px] text-stone-700 hover:bg-white dark:border-amber-600/30 dark:bg-stone-800/60 dark:text-stone-200"
            >
              {directionsBusy ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
              {t('dir.regenerate')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const res = downloadExperimentSopMarkdown({
                  sessionTitle: session?.title || 'Serendip调查',
                  directions,
                  onlyActionable: true,
                });
                toast.success(
                  res.includedAllFallback
                    ? `所有实验已结项，已导出全量 ${res.totalCount} 项实验记录单 (.md)`
                    : `已导出 ${res.actionableCount} 项待执行/进行中实验记录单 (SOP .md)`
                );
              }}
              className="h-7 gap-1 border-emerald-700/30 bg-white/75 text-[11.5px] text-emerald-900 hover:bg-emerald-50 dark:border-emerald-600/35 dark:bg-stone-800/70 dark:text-emerald-200"
              title="汇总所有方向中待验证/进行中的实验条目，导出带对照、读出、止损线与记录栏的 SOP Markdown"
            >
              <ClipboardList size={11.5} />
              导出实验记录单 (SOP)
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                downloadLabMeetingMarpMarkdown({
                  sessionTitle: session?.title || 'Serendip调查',
                  nodes,
                  edges,
                  narrative,
                  directions,
                });
                toast.success('已导出组会汇报提纲 (.marp.md)');
              }}
              className="h-7 gap-1 border-amber-700/30 bg-white/75 text-[11.5px] text-amber-950 hover:bg-amber-50 dark:border-amber-600/35 dark:bg-stone-800/70 dark:text-amber-200"
              title="导出含核心问题、证据链、矛盾簇与实验计划的 16:9 Marp 组会汇报提纲"
            >
              <Presentation size={11.5} />
              导出组会提纲 (Marp)
            </Button>
          </div>
        </div>

        <div className="mb-1 text-[11px] font-semibold tracking-wider text-stone-500 dark:text-stone-400">
          {t('dir.disclaimer')}
        </div>
        <div className="grid gap-3 pb-6">
          {directions.directions.map((d, i) => (
            <DirectionCard key={i} d={d} rank={i + 1} directionIndex={i} />
          ))}
        </div>
      </div>
    </div>
  );
}
