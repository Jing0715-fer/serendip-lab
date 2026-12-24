'use client';

// activity-tab.tsx — 活动日志：Agent 每一步思考与工具调用的全程记录
import { memo } from 'react';
import {
  Activity,
  BrainCircuit,
  CheckCircle2,
  ChevronRight,
  Scale,
  ShieldAlert,
  Wrench,
  XCircle,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useStudio, fmtTime, fmtElapsed } from '@/store/studio';
import type { ActivityEvent } from '@/lib/types';

const TOOL_LABEL: Record<string, string> = {
  pubmed_search: 'PubMed 检索',
  pubmed_fetch: 'PubMed 摘要精读',
  europepmc_search: 'Europe PMC 检索',
  preprint_search: 'bioRxiv/medRxiv 预印本检索',
  europepmc_fulltext: 'Europe PMC 全文精读',
  openalex_search: 'OpenAlex 检索',
  openalex_citations: 'OpenAlex 双向追引',
  uniprot_search: 'UniProt 蛋白查询',
  ncbi_gene: 'NCBI 基因查询',
  pdb_search: 'PDB 结构检索',
  taxonomy_search: 'Taxonomy 物种查询',
  clinvar_search: 'ClinVar 变异检索',
  clinicaltrials_search: 'ClinicalTrials 临床试验',
  alphafold_lookup: 'AlphaFold 结构置信度',
  string_interactions: 'STRING 蛋白互作网络',
  emdb_search: 'EMDB 电镜密度图检索',
  chembl_lookup: 'ChEMBL 靶点/小分子活性',
  web_search: 'Web 搜索',
  web_read: '网页精读',
  read_artifact: '回读完整输出',
  add_evidence: '钉上证据',
  link_evidence: '连接红绳',
  update_evidence: '更新证据',
  batch_graph_ops: '批量更新证据墙',
  note_gap: '记录空白',
  ask_user: '向用户提问',
  finish_task: '任务小结',
};

function isCriticEvent(ev: ActivityEvent): boolean {
  return ev.type === 'notice' && /Critic|独立审稿人/i.test(ev.summary);
}

function parseCriticVerdict(summary: string): { verdict: string; label: string; tone: string } | null {
  const m = summary.match(/Critic 审稿完成（([a-z_]+)/i);
  if (!m) return null;
  const v = m[1].toLowerCase();
  if (v === 'solid') {
    return {
      verdict: v,
      label: '证据链扎实',
      tone: 'border-emerald-400/60 bg-emerald-50/80 text-emerald-800 dark:border-emerald-700/60 dark:bg-emerald-950/30 dark:text-emerald-300',
    };
  }
  if (v === 'major_gaps' || v === 'weak') {
    return {
      verdict: v,
      label: '发现关键盲区',
      tone: 'border-red-400/60 bg-red-50/80 text-red-800 dark:border-red-700/60 dark:bg-red-950/30 dark:text-red-300',
    };
  }
  return {
    verdict: v,
    label: '需补充反证',
    tone: 'border-amber-400/60 bg-amber-50/80 text-amber-800 dark:border-amber-700/60 dark:bg-amber-950/30 dark:text-amber-300',
  };
}

const EventRow = memo(function EventRow({ ev }: { ev: ActivityEvent }) {
  const critic = isCriticEvent(ev);
  const unverifiedWarn = ev.type === 'notice' && ev.summary.includes('引用待核实');
  let icon;
  let tone = 'text-stone-500';
  if (critic) {
    icon = <Scale size={13} />;
    tone = ev.ok === false ? 'text-red-600' : 'text-violet-700 dark:text-violet-400';
  } else if (unverifiedWarn) {
    icon = <ShieldAlert size={13} />;
    tone = 'text-amber-700 dark:text-amber-400';
  } else {
    switch (ev.type) {
      case 'thought':
        icon = <BrainCircuit size={13} />;
        tone = 'text-stone-400';
        break;
      case 'tool_call':
        icon = <Wrench size={12} />;
        tone = 'text-amber-700 dark:text-amber-500';
        break;
      case 'tool_result':
        icon = ev.ok === false ? <XCircle size={13} /> : <CheckCircle2 size={13} />;
        tone = ev.ok === false ? 'text-red-600' : 'text-emerald-600';
        break;
      case 'phase':
        icon = <ChevronRight size={13} />;
        tone = 'text-[#a3450f]';
        break;
      default:
        icon = <Activity size={12} />;
    }
  }

  const toolLabel = ev.tool ? (TOOL_LABEL[ev.tool] ?? ev.tool) : null;

  return (
    <div className={cn('flex gap-2.5 py-1.5', critic && 'rounded-lg bg-violet-50/50 px-1.5 dark:bg-violet-950/20')}>
      <div className="flex w-12 shrink-0 flex-col items-end">
        <span className="text-[9.5px] tabular-nums text-stone-400">{fmtTime(ev.ts)}</span>
      </div>
      <div className={cn('mt-0.5 shrink-0', tone)}>{icon}</div>
      <div className="min-w-0 flex-1">
        {critic && (
          <span className="mb-0.5 inline-flex items-center rounded-full bg-violet-100/80 px-1.5 py-0.5 text-[10px] font-semibold text-violet-800 dark:bg-violet-950/60 dark:text-violet-300">
            Critic 审稿
          </span>
        )}
        {ev.type === 'tool_call' && toolLabel && (
          <span className="text-[12.5px] font-medium text-stone-700 dark:text-stone-200">{toolLabel}</span>
        )}
        {ev.type === 'tool_result' && toolLabel && (
          <span className="text-[12.5px] font-medium text-stone-700 dark:text-stone-200">
            {toolLabel}
            {ev.durationMs != null && (
              <span className="ml-1.5 text-[10px] tabular-nums text-stone-400">{fmtElapsed(ev.durationMs)}</span>
            )}
          </span>
        )}
        <p
          className={cn(
            'break-words text-[11.5px] leading-relaxed',
            ev.ok === false
              ? 'text-red-600/90'
              : critic
                ? 'text-stone-700 dark:text-stone-200'
                : unverifiedWarn
                  ? 'text-amber-800 dark:text-amber-300'
                  : 'text-stone-500 dark:text-stone-400'
          )}
        >
          {ev.summary}
        </p>
      </div>
    </div>
  );
});

export function ActivityTab() {
  const activity = useStudio((s) => s.activity);
  const stats = useStudio((s) => s.stats);
  const nodes = useStudio((s) => s.nodes);

  const list = [...activity].reverse(); // 最新在上
  const criticEvents = list.filter(isCriticEvent);
  const latestCriticDone = criticEvents.find((ev) => ev.summary.includes('Critic 审稿完成'));
  const latestCriticFollowup = criticEvents.find((ev) => ev.summary.includes('自动追加'));
  const criticVerdict = latestCriticDone ? parseCriticVerdict(latestCriticDone.summary) : null;

  const citedNodes = nodes.filter((n) => (n.kind === 'evidence' || n.kind === 'source') && (n.sourceRef || n.sourceUrl));
  const unverifiedCount = citedNodes.filter((n) => n.tags.includes('unverified-ref')).length;
  const verifiedCount = citedNodes.length - unverifiedCount;

  return (
    <div className="studio-scroll h-full overflow-y-auto bg-[#f7f4ee] px-4 py-4 dark:bg-[#171411] sm:px-6">
      <div className="mx-auto max-w-[720px]">
        {stats && (
          <div className="mb-4 grid grid-cols-2 gap-2 rounded-2xl border border-stone-300/70 bg-white/60 p-3 text-center dark:border-stone-700 dark:bg-stone-800/50 sm:grid-cols-5">
            {[
              { label: '调查步数', value: `${stats.stepsUsed}/${stats.maxSteps}` },
              { label: '工具调用', value: String(stats.toolCalls) },
              { label: 'LLM 推理', value: String(stats.llmCalls) },
              { label: '证据节点', value: String(stats.evidenceCount + stats.sourceCount) },
              {
                label: unverifiedCount > 0 ? `引用核验（${unverifiedCount}待核实）` : '已核验引用',
                value: `${verifiedCount}/${citedNodes.length}`,
              },
            ].map((s) => (
              <div key={s.label}>
                <div className="text-[16px] font-bold tabular-nums text-stone-800 dark:text-stone-100">{s.value}</div>
                <div className="text-[10.5px] text-stone-400">{s.label}</div>
              </div>
            ))}
          </div>
        )}

        {criticEvents.length > 0 && (
          <div className="mb-4 rounded-2xl border border-violet-300/70 bg-violet-50/60 p-3.5 dark:border-violet-800/60 dark:bg-violet-950/25">
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-violet-900 dark:text-violet-200">
                <Scale size={13} />
                Critic 独立审稿状态
              </div>
              {criticVerdict ? (
                <span className={cn('rounded-full border px-2 py-0.5 text-[10.5px] font-medium', criticVerdict.tone)}>
                  {criticVerdict.label}
                </span>
              ) : (
                <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[10.5px] font-medium text-violet-800 dark:bg-violet-900/50 dark:text-violet-300">
                  审稿进行中
                </span>
              )}
            </div>
            <p className="text-[12px] leading-relaxed text-stone-700 dark:text-stone-200">
              {(latestCriticDone ?? criticEvents[0]).summary}
            </p>
            {latestCriticFollowup && (
              <p className="mt-1 text-[11px] text-violet-800/90 dark:text-violet-300/90">
                {latestCriticFollowup.summary}
              </p>
            )}
          </div>
        )}

        {list.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-16 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-full border-2 border-dashed border-stone-300 text-stone-300 dark:border-stone-700">
              <Activity size={22} />
            </div>
            <div className="font-display text-[15px] font-bold text-stone-600 dark:text-stone-300">暂无活动记录</div>
            <p className="max-w-[340px] text-[12.5px] leading-relaxed text-stone-400">
              Agent 的每一步思考、每一次数据库检索、每一条证据落墙，都会在这里留下完整的时间线。
            </p>
          </div>
        ) : (
          <div className="divide-y divide-stone-200/70 rounded-2xl border border-stone-300/70 bg-white/50 px-3 py-2 dark:divide-stone-700/60 dark:border-stone-700 dark:bg-stone-800/40">
            {list.map((ev) => (
              <EventRow key={ev.id} ev={ev} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
