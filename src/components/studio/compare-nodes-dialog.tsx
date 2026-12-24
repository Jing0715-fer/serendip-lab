'use client';

// compare-nodes-dialog.tsx — 证据墙多选卡片横向对比矩阵（2–6 张卡片结构化对比 + 一键复制/导出 Markdown）
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Check,
  Columns3,
  Copy,
  Download,
  ExternalLink,
  GitCompareArrows,
  Star,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { resolveCitationUrl } from '@/lib/citation';
import {
  EDGE_RELATION_LABEL,
  NODE_KIND_LABEL,
  type BoardEdge,
  type BoardNode,
} from '@/lib/types';

const STATUS_META: Record<BoardNode['status'], { label: string; cls: string }> = {
  strong: {
    label: '强证据',
    cls: 'border-emerald-500/50 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300',
  },
  new: {
    label: '待验证',
    cls: 'border-stone-300 bg-stone-100 text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300',
  },
  weak: {
    label: '弱证据',
    cls: 'border-amber-400/70 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300',
  },
  contradicted: {
    label: '存在反证',
    cls: 'border-rose-400/80 bg-rose-50 text-rose-800 dark:border-rose-700 dark:bg-rose-950/50 dark:text-rose-300',
  },
};

function extractKeyMetrics(node: BoardNode): string[] {
  const text = `${node.title} ${node.content} ${node.detail ?? ''} ${node.sourceRef ?? ''}`;
  const found = new Set<string>();
  const patterns: RegExp[] = [
    /\b\d+(?:\.\d+)?\s*(?:Å|A\b(?=\s*resolution)|nm|μm|um)\b/gi,
    /\b(?:IC50|EC50|Kd|Ki|Km)\s*[=:~≈<>≤≥]?\s*\d+(?:\.\d+)?\s*(?:pM|nM|μM|uM|mM)\b/gi,
    /\bp\s*[<≤=]\s*0?\.\d+(?:e-?\d+)?/gi,
    /\bn\s*=\s*\d[\d,]*/gi,
    /\b(?:PDB[:\s]?[1-9][A-Z0-9]{3}|EMD-\d{4,6}|AF-[A-Z0-9]{6,10}|NCT\d{8}|CHEMBL\d+)\b/gi,
    /\b(?:cryo-EM|X-ray|NMR|AlphaFold|MD simulation|SPR|ITC|FRET|RNA-seq|scRNA-seq|CRISPR)\b/gi,
  ];
  for (const re of patterns) {
    const matches = text.match(re);
    if (!matches) continue;
    for (const m of matches) {
      const cleaned = m.trim().replace(/\s+/g, ' ');
      if (cleaned) found.add(cleaned);
      if (found.size >= 6) return Array.from(found);
    }
  }
  return Array.from(found);
}

function escapeMdCell(text: string): string {
  return text
    .replace(/\|/g, '\\|')
    .replace(/\r?\n+/g, ' ')
    .trim();
}

type Props = {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  nodes: BoardNode[];
  allNodes: BoardNode[];
  edges: BoardEdge[];
  sessionTitle?: string;
  onInspectNode?: (nodeId: string) => void;
};

export function CompareNodesDialog({
  open,
  onOpenChange,
  nodes,
  allNodes,
  edges,
  sessionTitle,
  onInspectNode,
}: Props) {
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());
  const [includeDetail, setIncludeDetail] = useState(true);
  const [copied, setCopied] = useState(false);

  const visibleNodes = useMemo(() => {
    const filtered = nodes.filter((n) => !hiddenIds.has(n.id));
    return filtered.slice(0, 6);
  }, [nodes, hiddenIds]);

  const truncatedCount = Math.max(0, nodes.filter((n) => !hiddenIds.has(n.id)).length - 6);

  const allNodeById = useMemo(() => new Map(allNodes.map((n) => [n.id, n])), [allNodes]);
  const visibleIdSet = useMemo(() => new Set(visibleNodes.map((n) => n.id)), [visibleNodes]);

  // 对比卡片之间的直接连线
  const interEdges = useMemo(
    () => edges.filter((e) => visibleIdSet.has(e.source) && visibleIdSet.has(e.target)),
    [edges, visibleIdSet]
  );

  // 每张卡片的指标与网络关系摘要
  const nodeMeta = useMemo(() => {
    const map = new Map<
      string,
      {
        url: string | null;
        metrics: string[];
        supportsIn: number;
        contradictsIn: number;
        outgoingCount: number;
        incomingCount: number;
        directPeers: string[];
        isUnverified: boolean;
      }
    >();

    for (const n of visibleNodes) {
      const url = resolveCitationUrl(n.sourceRef, n.sourceUrl);
      const metrics = extractKeyMetrics(n);
      let supportsIn = 0;
      let contradictsIn = 0;
      let outgoingCount = 0;
      let incomingCount = 0;
      const directPeers: string[] = [];

      for (const e of edges) {
        if (e.source === n.id) {
          outgoingCount++;
          if (visibleIdSet.has(e.target)) {
            const peer = allNodeById.get(e.target);
            directPeers.push(`→ ${EDGE_RELATION_LABEL[e.relation]}「${peer?.title.slice(0, 18) ?? e.target}」`);
          }
        } else if (e.target === n.id) {
          incomingCount++;
          if (e.relation === 'supports') supportsIn++;
          if (e.relation === 'contradicts') contradictsIn++;
          if (visibleIdSet.has(e.source)) {
            const peer = allNodeById.get(e.source);
            directPeers.push(`← 被「${peer?.title.slice(0, 18) ?? e.source}」${EDGE_RELATION_LABEL[e.relation]}`);
          }
        }
      }

      map.set(n.id, {
        url,
        metrics,
        supportsIn,
        contradictsIn,
        outgoingCount,
        incomingCount,
        directPeers,
        isUnverified: Array.isArray(n.tags) && n.tags.includes('unverified-ref'),
      });
    }
    return map;
  }, [allNodeById, edges, visibleIdSet, visibleNodes]);

  const markdownTable = useMemo(() => {
    if (visibleNodes.length < 2) return '';
    const header = `| 对比维度 | ${visibleNodes
      .map((n, idx) => escapeMdCell(`#${idx + 1} [${NODE_KIND_LABEL[n.kind]}] ${n.title}`))
      .join(' | ')} |`;
    const sep = `| :--- | ${visibleNodes.map(() => ':---').join(' | ')} |`;

    const rows: string[] = [];
    rows.push(
      `| **状态 / 置信度** | ${visibleNodes
        .map((n) => {
          const st = STATUS_META[n.status]?.label ?? n.status;
          const conf = typeof n.confidence === 'number' ? `${Math.round(n.confidence * 100)}%` : '—';
          return escapeMdCell(`${st} · 置信度 ${conf}${n.starred ? ' · ★星标' : ''}`);
        })
        .join(' | ')} |`
    );

    rows.push(
      `| **来源与引文** | ${visibleNodes
        .map((n) => {
          const m = nodeMeta.get(n.id);
          const ref = n.sourceRef || (m?.url ? '原文链接' : '—');
          const cell = m?.url ? `[${ref}](${m.url})` : ref;
          return escapeMdCell(`${cell}${m?.isUnverified ? ' (待核实)' : ''}`);
        })
        .join(' | ')} |`
    );

    rows.push(
      `| **核心结论** | ${visibleNodes.map((n) => escapeMdCell(n.content || '—')).join(' | ')} |`
    );

    rows.push(
      `| **关键指标 / 实体** | ${visibleNodes
        .map((n) => {
          const m = nodeMeta.get(n.id);
          return escapeMdCell(m?.metrics.length ? m.metrics.join('、') : '—');
        })
        .join(' | ')} |`
    );

    rows.push(
      `| **证据网关联** | ${visibleNodes
        .map((n) => {
          const m = nodeMeta.get(n.id);
          if (!m) return '—';
          const base = `支持入边 ${m.supportsIn} / 反证入边 ${m.contradictsIn}（共 ${m.incomingCount} 入 ${m.outgoingCount} 出）`;
          const peers = m.directPeers.length ? `；卡间：${m.directPeers.join('；')}` : '';
          return escapeMdCell(base + peers);
        })
        .join(' | ')} |`
    );

    rows.push(
      `| **标签** | ${visibleNodes
        .map((n) => escapeMdCell(n.tags?.length ? n.tags.map((t) => `#${t}`).join(' ') : '—'))
        .join(' | ')} |`
    );

    if (includeDetail) {
      rows.push(
        `| **深度解读 / 局限** | ${visibleNodes
          .map((n) => escapeMdCell(n.detail ? n.detail.slice(0, 360) : '—'))
          .join(' | ')} |`
      );
    }

    const titleLine = sessionTitle
      ? `### ${sessionTitle} — 证据卡片横向对比（${visibleNodes.length} 张）\n\n`
      : `### 证据卡片横向对比（${visibleNodes.length} 张）\n\n`;
    return `${titleLine}${header}\n${sep}\n${rows.join('\n')}\n`;
  }, [includeDetail, nodeMeta, sessionTitle, visibleNodes]);

  async function handleCopyMarkdown() {
    if (!markdownTable) return;
    try {
      await navigator.clipboard.writeText(markdownTable);
      setCopied(true);
      toast.success(`已复制 ${visibleNodes.length} 张卡片的 Markdown 对比表`);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('复制失败，请检查浏览器剪贴板权限');
    }
  }

  function handleDownloadMarkdown() {
    if (!markdownTable) return;
    const blob = new Blob([markdownTable], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeName = (sessionTitle || 'serendip-compare').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
    a.download = `${safeName}-对比矩阵-${visibleNodes.length}卡.md`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('已下载 Markdown 对比表');
  }

  function handleOpenChange(next: boolean) {
    if (!next) {
      setHiddenIds(new Set());
      setCopied(false);
    }
    onOpenChange(next);
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[88vh] w-[96vw] max-w-[1380px] flex-col gap-3 overflow-hidden border-stone-300 bg-[#fbf8f2] p-4 sm:max-w-[1380px] dark:border-stone-700 dark:bg-[#191613]">
        <DialogHeader className="shrink-0 border-b border-stone-200/80 pb-2.5 dark:border-stone-800">
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <DialogTitle className="flex items-center gap-2 font-display text-[16px] text-stone-900 dark:text-stone-100">
              <Columns3 size={17} className="text-[#9a4419] dark:text-amber-400" />
              <span>证据卡片横向对比矩阵</span>
              <span className="rounded-full bg-[#9a4419]/12 px-2 py-0.5 text-[11px] font-semibold text-[#9a4419] dark:bg-amber-900/40 dark:text-amber-200">
                {visibleNodes.length} 张卡片
              </span>
            </DialogTitle>
            <div className="flex items-center gap-2 text-[11.5px]">
              <label className="flex cursor-pointer items-center gap-1.5 text-stone-600 dark:text-stone-300">
                <input
                  type="checkbox"
                  checked={includeDetail}
                  onChange={(e) => setIncludeDetail(e.target.checked)}
                  className="accent-[#9a4419]"
                />
                包含深度解读行
              </label>
              {hiddenIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => setHiddenIds(new Set())}
                  className="rounded border border-stone-300 bg-white px-2 py-0.5 text-[11px] text-stone-600 hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300"
                >
                  恢复已移除列 ({hiddenIds.size})
                </button>
              )}
            </div>
          </div>
          {truncatedCount > 0 && (
            <p className="mt-1 text-[11.5px] text-amber-800 dark:text-amber-300">
              横向对比最多同时展示 6 张卡片，当前已自动展示前 6 张（其余 {truncatedCount} 张已省略）。
            </p>
          )}
        </DialogHeader>

        {/* 卡间直接关系摘要条 */}
        {interEdges.length > 0 && (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 rounded-lg border border-amber-300/70 bg-amber-50/75 px-3 py-1.5 text-[11.5px] text-amber-950 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
            <span className="inline-flex items-center gap-1 font-semibold">
              <GitCompareArrows size={13} className="text-[#9a4419] dark:text-amber-400" />
              卡间已有关系 ({interEdges.length})：
            </span>
            {interEdges.map((e) => {
              const src = allNodeById.get(e.source);
              const tgt = allNodeById.get(e.target);
              const isContra = e.relation === 'contradicts';
              return (
                <span
                  key={e.id}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]',
                    isContra
                      ? 'border-rose-400/80 bg-rose-50 text-rose-800 dark:border-rose-700 dark:bg-rose-950/50 dark:text-rose-200'
                      : 'border-stone-300/80 bg-white/85 text-stone-700 dark:border-stone-700 dark:bg-stone-900/70 dark:text-stone-200'
                  )}
                >
                  <span className="max-w-[110px] truncate">{src?.title ?? e.source}</span>
                  <span className="font-semibold">
                    --{EDGE_RELATION_LABEL[e.relation]}
                    {e.label ? `(${e.label})` : ''}→
                  </span>
                  <span className="max-w-[110px] truncate">{tgt?.title ?? e.target}</span>
                </span>
              );
            })}
          </div>
        )}

        {/* 横向对比表主体 */}
        <div className="studio-scroll min-h-0 flex-1 overflow-auto rounded-lg border border-stone-300/80 bg-white/90 dark:border-stone-700/80 dark:bg-stone-900/60">
          {visibleNodes.length < 2 ? (
            <div className="flex h-48 items-center justify-center text-[13px] text-stone-500">
              请至少保留 2 张卡片进行横向对比
            </div>
          ) : (
            <table className="w-full min-w-[720px] border-collapse text-left text-[12px]">
              <thead className="sticky top-0 z-10 bg-[#f3ede2] dark:bg-[#231e19]">
                <tr>
                  <th className="w-[124px] border-b border-r border-stone-300/80 px-3 py-2.5 text-[11.5px] font-semibold text-stone-700 dark:border-stone-700 dark:text-stone-200">
                    对比维度
                  </th>
                  {visibleNodes.map((n, idx) => (
                    <th
                      key={n.id}
                      className="min-w-[200px] border-b border-r border-stone-300/70 px-3 py-2.5 align-top last:border-r-0 dark:border-stone-700"
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="rounded bg-stone-800/10 px-1.5 py-0.5 text-[10px] font-semibold text-stone-700 dark:bg-stone-200/15 dark:text-stone-200">
                            #{idx + 1} · {NODE_KIND_LABEL[n.kind]}
                          </span>
                          {n.starred && <Star size={11.5} className="fill-amber-500 text-amber-600" />}
                        </div>
                        {visibleNodes.length > 2 && (
                          <button
                            type="button"
                            onClick={() =>
                              setHiddenIds((prev) => {
                                const next = new Set(prev);
                                next.add(n.id);
                                return next;
                              })
                            }
                            className="rounded p-0.5 text-stone-400 hover:bg-stone-200/80 hover:text-stone-800 dark:hover:bg-stone-800 dark:hover:text-stone-200"
                            title="从本次对比中移除该列"
                          >
                            <X size={12} />
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onInspectNode?.(n.id);
                          onOpenChange(false);
                        }}
                        className="mt-1.5 line-clamp-2 text-left text-[12.5px] font-semibold leading-snug text-stone-900 hover:text-[#9a4419] hover:underline dark:text-stone-100 dark:hover:text-amber-300"
                        title={`点击打开右侧详情：${n.title}`}
                      >
                        {n.title}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-200/80 dark:divide-stone-800">
                {/* 状态与置信度 */}
                <tr>
                  <td className="border-r border-stone-200/80 bg-[#faf6ee]/70 px-3 py-2 font-medium text-stone-700 dark:border-stone-800 dark:bg-[#1e1a16]/60 dark:text-stone-300">
                    状态与置信度
                  </td>
                  {visibleNodes.map((n) => {
                    const st = STATUS_META[n.status] ?? STATUS_META.new;
                    const pct = typeof n.confidence === 'number' ? Math.round(n.confidence * 100) : null;
                    return (
                      <td
                        key={n.id}
                        className="border-r border-stone-200/70 px-3 py-2 align-top last:border-r-0 dark:border-stone-800"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={cn('rounded-full border px-2 py-0.5 text-[10.5px] font-medium', st.cls)}>
                            {st.label}
                          </span>
                          <span className="text-[11px] text-stone-500 dark:text-stone-400">
                            {n.pinnedBy === 'user' ? '手动录入' : 'AI 侦探'}
                          </span>
                        </div>
                        {pct !== null && (
                          <div className="mt-1.5 flex items-center gap-2">
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-stone-200 dark:bg-stone-800">
                              <div
                                className={cn(
                                  'h-full rounded-full',
                                  pct >= 75 ? 'bg-emerald-600' : pct >= 45 ? 'bg-amber-500' : 'bg-rose-500'
                                )}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="text-[11px] font-semibold tabular-nums text-stone-700 dark:text-stone-300">
                              {pct}%
                            </span>
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>

                {/* 来源与引文 */}
                <tr>
                  <td className="border-r border-stone-200/80 bg-[#faf6ee]/70 px-3 py-2 font-medium text-stone-700 dark:border-stone-800 dark:bg-[#1e1a16]/60 dark:text-stone-300">
                    来源与引文
                  </td>
                  {visibleNodes.map((n) => {
                    const m = nodeMeta.get(n.id);
                    return (
                      <td
                        key={n.id}
                        className="border-r border-stone-200/70 px-3 py-2 align-top last:border-r-0 dark:border-stone-800"
                      >
                        {m?.url ? (
                          <a
                            href={m.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 break-all font-mono text-[11px] text-emerald-800 hover:underline dark:text-emerald-400"
                          >
                            <span>{n.sourceRef || m.url}</span>
                            <ExternalLink size={11} className="shrink-0" />
                          </a>
                        ) : (
                          <span className="font-mono text-[11px] text-stone-500">{n.sourceRef || '—'}</span>
                        )}
                        {m?.isUnverified && (
                          <div className="mt-1 inline-flex items-center gap-1 rounded bg-amber-100/80 px-1.5 py-0.5 text-[10px] font-medium text-amber-900 dark:bg-amber-950/60 dark:text-amber-300">
                            <AlertTriangle size={10} />
                            待核实引文
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>

                {/* 核心结论 */}
                <tr>
                  <td className="border-r border-stone-200/80 bg-[#faf6ee]/70 px-3 py-2 font-medium text-stone-700 dark:border-stone-800 dark:bg-[#1e1a16]/60 dark:text-stone-300">
                    核心结论
                  </td>
                  {visibleNodes.map((n) => (
                    <td
                      key={n.id}
                      className="border-r border-stone-200/70 px-3 py-2 align-top leading-relaxed text-stone-800 last:border-r-0 dark:border-stone-800 dark:text-stone-200"
                    >
                      {n.content || '—'}
                    </td>
                  ))}
                </tr>

                {/* 关键定量与结构指标 */}
                <tr>
                  <td className="border-r border-stone-200/80 bg-[#faf6ee]/70 px-3 py-2 font-medium text-stone-700 dark:border-stone-800 dark:bg-[#1e1a16]/60 dark:text-stone-300">
                    关键指标 / 实体
                  </td>
                  {visibleNodes.map((n) => {
                    const m = nodeMeta.get(n.id);
                    return (
                      <td
                        key={n.id}
                        className="border-r border-stone-200/70 px-3 py-2 align-top last:border-r-0 dark:border-stone-800"
                      >
                        {m?.metrics.length ? (
                          <div className="flex flex-wrap gap-1">
                            {m.metrics.map((item) => (
                              <span
                                key={item}
                                className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10.5px] text-indigo-900 dark:bg-indigo-950/50 dark:text-indigo-200"
                              >
                                {item}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-stone-400">—</span>
                        )}
                      </td>
                    );
                  })}
                </tr>

                {/* 证据网关联 */}
                <tr>
                  <td className="border-r border-stone-200/80 bg-[#faf6ee]/70 px-3 py-2 font-medium text-stone-700 dark:border-stone-800 dark:bg-[#1e1a16]/60 dark:text-stone-300">
                    证据网关联
                  </td>
                  {visibleNodes.map((n) => {
                    const m = nodeMeta.get(n.id);
                    return (
                      <td
                        key={n.id}
                        className="border-r border-stone-200/70 px-3 py-2 align-top text-[11px] last:border-r-0 dark:border-stone-800"
                      >
                        {m ? (
                          <div className="space-y-1">
                            <div className="flex flex-wrap gap-1.5 tabular-nums">
                              <span className="text-emerald-700 dark:text-emerald-400">支持 +{m.supportsIn}</span>
                              <span className="text-rose-700 dark:text-rose-400">反证 {m.contradictsIn}</span>
                              <span className="text-stone-500">
                                ({m.incomingCount}入/{m.outgoingCount}出)
                              </span>
                            </div>
                            {m.directPeers.length > 0 && (
                              <div className="space-y-0.5 text-[10.5px] text-stone-600 dark:text-stone-300">
                                {m.directPeers.slice(0, 4).map((p, i) => (
                                  <div key={i} className="truncate" title={p}>
                                    {p}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                    );
                  })}
                </tr>

                {/* 标签 */}
                <tr>
                  <td className="border-r border-stone-200/80 bg-[#faf6ee]/70 px-3 py-2 font-medium text-stone-700 dark:border-stone-800 dark:bg-[#1e1a16]/60 dark:text-stone-300">
                    自定义标签
                  </td>
                  {visibleNodes.map((n) => (
                    <td
                      key={n.id}
                      className="border-r border-stone-200/70 px-3 py-2 align-top last:border-r-0 dark:border-stone-800"
                    >
                      {n.tags?.length ? (
                        <div className="flex flex-wrap gap-1">
                          {n.tags.map((t) => (
                            <span
                              key={t}
                              className="rounded-full border border-stone-300/80 bg-stone-100/80 px-1.5 py-0.5 text-[10px] text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300"
                            >
                              #{t}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-stone-400">—</span>
                      )}
                    </td>
                  ))}
                </tr>

                {/* 深度解读 */}
                {includeDetail && (
                  <tr>
                    <td className="border-r border-stone-200/80 bg-[#faf6ee]/70 px-3 py-2 font-medium text-stone-700 dark:border-stone-800 dark:bg-[#1e1a16]/60 dark:text-stone-300">
                      深度解读 / 局限
                    </td>
                    {visibleNodes.map((n) => (
                      <td
                        key={n.id}
                        className="border-r border-stone-200/70 px-3 py-2 align-top text-[11.5px] leading-relaxed text-stone-600 last:border-r-0 dark:border-stone-800 dark:text-stone-300"
                      >
                        {n.detail ? (
                          <div className="max-h-[180px] overflow-y-auto whitespace-pre-wrap pr-1">{n.detail}</div>
                        ) : (
                          <span className="text-stone-400">—</span>
                        )}
                      </td>
                    ))}
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>

        <DialogFooter className="shrink-0 flex-row items-center justify-between gap-2 border-t border-stone-200/80 pt-2.5 sm:justify-between dark:border-stone-800">
          <span className="text-[11px] text-stone-500 dark:text-stone-400">
            提示：点击表头任意卡片标题可直达右侧详情抽屉；复制的 Markdown 可直接粘贴至论文笔记或 Notion/Obsidian。
          </span>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={visibleNodes.length < 2}
              onClick={handleDownloadMarkdown}
              className="h-8 gap-1.5 border-stone-300 bg-white text-[12px] text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
            >
              <Download size={13} />
              下载 .md
            </Button>
            <Button
              size="sm"
              disabled={visibleNodes.length < 2}
              onClick={() => void handleCopyMarkdown()}
              className="h-8 gap-1.5 bg-[#9a4419] text-[12px] text-amber-50 hover:bg-[#823814]"
            >
              {copied ? <Check size={13} /> : <Copy size={13} />}
              {copied ? '已复制 Markdown' : '复制 Markdown'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
