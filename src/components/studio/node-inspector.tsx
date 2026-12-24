'use client';

// node-inspector.tsx — 证据卡片详情抽屉：整合编辑器、深挖/质疑指令、课题探索闭环、同源提示、引文、3D 结构卡与关系网
import { useEffect, useMemo, useState } from 'react';
import {
  BookOpenText,
  CopyCheck,
  ExternalLink,
  FileDown,
  FlaskConical,
  GitFork,
  GitMerge,
  Loader2,
  Microscope,
  Pencil,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { useStudio, selectInspectorNode, isAgentWorking, fmtTime } from '@/store/studio';
import { EVIDENCE_LEVEL_LABEL, NODE_KIND_LABEL, fmt, useI18n, useT } from '@/lib/i18n';
import { resolveCitationUrl, citationLabel, extractInlineCitations } from '@/lib/citation';
import { findSiblingDuplicates } from '@/lib/dedup';
import {
  buildHypothesisExecutiveSummary,
  downloadHypothesisFocusedBriefMarkdown,
  traceCausalChain,
} from '@/lib/causal-chain';
import { buildBriefHtml, downloadBriefHtml } from '@/lib/brief-html';
import { LinkedText } from './linked-text';
import { NodeActionPanel, type NodeActionMode } from './node-action-panel';
import { NodeInspectorEditor } from './node-inspector-editor';
import { NodeRelationsPanel } from './node-relations-panel';
import { StructureMetaCard } from './structure-meta-card';

export function NodeInspector() {
  const node = useStudio(selectInspectorNode);
  const session = useStudio((s) => s.session);
  const edges = useStudio((s) => s.edges);
  const nodes = useStudio((s) => s.nodes);
  const openInspector = useStudio((s) => s.openInspector);
  const causalChainAnchorId = useStudio((s) => s.causalChainAnchorId);
  const setCausalChainAnchorId = useStudio((s) => s.setCausalChainAnchorId);
  const setWorkspaceTab = useStudio((s) => s.setWorkspaceTab);
  const toggleStar = useStudio((s) => s.toggleStar);
  const sendChat = useStudio((s) => s.sendChat);
  const startResearch = useStudio((s) => s.startResearch);
  const mergeNodes = useStudio((s) => s.mergeNodes);
  const updateNode = useStudio((s) => s.updateNode);
  const deleteNode = useStudio((s) => s.deleteNode);
  const createEdge = useStudio((s) => s.createEdge);
  const deleteEdge = useStudio((s) => s.deleteEdge);
  const openExplore = useStudio((s) => s.openExplore);
  const exploration = useStudio((s) => (node ? s.explorations[node.id] ?? null : null));
  const t = useT();
  const lang = useI18n((s) => s.lang);

  const [actionMode, setActionMode] = useState<NodeActionMode | null>(null);
  const [mergingLabel, setMergingLabel] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    setActionMode(null);
    setEditing(false);
  }, [node?.id]);

  const siblingDups = useMemo(
    () => (node ? findSiblingDuplicates(node, nodes) : []),
    [node, nodes]
  );

  if (!node) {
    return (
      <Sheet open={false} onOpenChange={(v) => !v && openInspector(null)}>
        <SheetContent />
      </Sheet>
    );
  }

  const working = isAgentWorking(session?.status);
  const citationUrl = resolveCitationUrl(node.sourceRef, node.sourceUrl);
  const inlineCitations = extractInlineCitations(
    `${node.content ?? ''}\n${node.detail ?? ''}`,
    citationUrl
  );
  const isUnverifiedRef = node.tags.includes('unverified-ref');
  const isCitedEvidence = (node.kind === 'evidence' || node.kind === 'source') && Boolean(node.sourceRef || citationUrl);
  const visibleTags = node.tags.filter((t) => t !== 'unverified-ref');

  return (
    <Sheet open onOpenChange={(v) => !v && openInspector(null)}>
      <SheetContent side="right" className="studio-scroll w-[min(92vw,440px)] overflow-y-auto border-stone-300 bg-[#f7f4ee] p-0 dark:border-stone-700 dark:bg-[#171411]">
        <SheetHeader className="space-y-2 border-b border-stone-300/70 px-4 py-3 dark:border-stone-800">
          <div className="flex items-center gap-1.5 pr-8">
            <Badge variant="outline" className="border-amber-800/40 bg-amber-100 text-[11px] text-amber-900">
              {NODE_KIND_LABEL[node.kind][lang]}
            </Badge>
            <span className="text-[10.5px] text-stone-400">{fmt(t('ins.pinnedAt'), { time: fmtTime(node.createdAt) })}</span>
            <div className="ml-auto flex items-center gap-0.5">
              <Button
                size="icon"
                variant="ghost"
                className="h-7 w-7"
                onClick={() => {
                  setEditing((v) => !v);
                  setActionMode(null);
                }}
                title="编辑卡片内容、状态与置信度"
              >
                <Pencil size={13.5} className={cn(editing ? 'text-amber-700' : 'text-stone-400')} />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="h-7 w-7"
                onClick={() => void toggleStar(node.id, !node.starred)}
                title={node.starred ? t('ins.unstar') : t('ins.star')}
              >
                <Star size={14.5} className={cn(node.starred ? 'fill-amber-500 text-amber-500' : 'text-stone-400')} />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="h-7 w-7 text-stone-400 hover:text-red-700"
                onClick={async () => {
                  if (!confirm(`确认删除卡片「${node.title}」及其关联连线？`)) return;
                  try {
                    await deleteNode(node.id);
                    toast.success('已删除该卡片');
                  } catch (e) {
                    toast.error(e instanceof Error ? e.message : '删除失败');
                  }
                }}
                title="删除这张卡片"
              >
                <Trash2 size={13.5} />
              </Button>
            </div>
          </div>
          <SheetTitle className="text-left font-display text-[15px] leading-snug text-stone-800 dark:text-stone-100">
            {node.title}
          </SheetTitle>

          {/* 单卡快捷行动：定向深挖 / 质疑复核 + 因果链追踪 / 专题简报导出 */}
          {session && (
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setActionMode((m) => (m === 'dig' ? null : 'dig'))}
                  className={cn(
                    'h-7 flex-1 gap-1.5 text-[12px]',
                    actionMode === 'dig'
                      ? 'border-[#9a4419] bg-[#9a4419] text-amber-50 hover:bg-[#823814] hover:text-amber-50'
                      : 'border-amber-700/35 bg-amber-50/80 text-amber-950 hover:bg-amber-100 dark:border-amber-700/50 dark:bg-amber-950/30 dark:text-amber-200'
                  )}
                >
                  <Microscope size={13} />
                  定向深挖
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setActionMode((m) => (m === 'challenge' ? null : 'challenge'))}
                  className={cn(
                    'h-7 flex-1 gap-1.5 text-[12px]',
                    actionMode === 'challenge'
                      ? 'border-red-700 bg-red-700 text-red-50 hover:bg-red-800 hover:text-red-50'
                      : 'border-red-700/30 bg-red-50/70 text-red-900 hover:bg-red-100/80 dark:border-red-800/50 dark:bg-red-950/30 dark:text-red-200'
                  )}
                >
                  <Scale size={13} />
                  质疑复核
                </Button>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const isSame = causalChainAnchorId === node.id;
                    setCausalChainAnchorId(isSame ? null : node.id);
                    if (!isSame) {
                      setWorkspaceTab('canvas');
                      openInspector(null);
                      toast.success(`已开启因果链追踪：「${node.title.slice(0, 26)}」`);
                    }
                  }}
                  className={cn(
                    'h-7 flex-1 gap-1.5 text-[12px]',
                    causalChainAnchorId === node.id
                      ? 'border-indigo-700 bg-indigo-700 text-indigo-50 hover:bg-indigo-800 hover:text-indigo-50'
                      : 'border-indigo-400/50 bg-indigo-50/70 text-indigo-900 hover:bg-indigo-100/80 dark:border-indigo-800 dark:bg-indigo-950/30 dark:text-indigo-200'
                  )}
                  title="以当前卡片为锚点，双向 BFS 追踪并高亮所有上下游支持/反驳/缺口路径"
                >
                  <GitFork size={12.5} />
                  {causalChainAnchorId === node.id ? '退出因果链追踪' : '追踪因果链'}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const chain = traceCausalChain(node.id, nodes, edges, { maxDepth: 4 });
                    if (!chain) return;
                    const html = buildBriefHtml({
                      session: { ...session, title: `专题简报：${node.title}` },
                      nodes: chain.chainNodes,
                      edges: chain.chainEdges,
                      questions: [],
                      narrative: buildHypothesisExecutiveSummary(chain),
                    });
                    downloadBriefHtml(`专题简报-${node.title.slice(0, 36)}`, html);
                    toast.success(`已导出本假说专题 HTML 简报（含 ${chain.stats.totalNodes} 张关联卡）`);
                  }}
                  className="h-7 gap-1 border-stone-300 bg-white/80 px-2.5 text-[11.5px] text-stone-700 hover:bg-white dark:border-stone-700 dark:bg-stone-900/70 dark:text-stone-200"
                  title="仅导出与当前假说/卡片因果链相关的 1 页 HTML 专题汇报"
                >
                  <FileDown size={12.5} />
                  专题 HTML
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const chain = traceCausalChain(node.id, nodes, edges, { maxDepth: 4 });
                    if (!chain) return;
                    downloadHypothesisFocusedBriefMarkdown({
                      sessionTitle: session.title,
                      chain,
                    });
                    toast.success(`已导出专题 Markdown 简报（含 ${chain.stats.totalNodes} 张关联卡）`);
                  }}
                  className="h-7 gap-1 border-stone-300 bg-white/80 px-2 text-[11.5px] text-stone-700 hover:bg-white dark:border-stone-700 dark:bg-stone-900/70 dark:text-stone-200"
                  title="导出本假说因果链的 Markdown 专题文档"
                >
                  MD
                </Button>
              </div>
            </div>
          )}
        </SheetHeader>

        <div className="space-y-4 px-4 py-4 text-[13px]">
          {actionMode && session && (
            <NodeActionPanel
              mode={actionMode}
              node={node}
              working={working}
              onSubmitLive={sendChat}
              onStartResearch={startResearch}
              onClose={() => setActionMode(null)}
              onSubmitted={() => {
                setActionMode(null);
                openInspector(null);
              }}
            />
          )}

          {/* 同 PMID 重复卡片提示 */}
          {siblingDups.length > 0 && (
            <div className="space-y-1.5 rounded-xl border border-amber-400/70 bg-amber-50/80 p-2.5 dark:border-amber-700/60 dark:bg-amber-950/30">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-900 dark:text-amber-300">
                <CopyCheck size={12} />
                检测到同源重复卡片
              </div>
              {siblingDups.map((hit) => (
                <div key={hit.label} className="space-y-1 text-[11.5px]">
                  <div className="flex flex-wrap items-center justify-between gap-1.5 text-amber-900/90 dark:text-amber-200/90">
                    <span>
                      与本卡同引 <span className="font-mono font-semibold">{hit.label}</span> 的其他卡片（{hit.siblings.length}）：
                    </span>
                    <button
                      type="button"
                      disabled={mergingLabel !== null}
                      onClick={async () => {
                        setMergingLabel(hit.label);
                        try {
                          const ids = [node.id, ...hit.siblings.map((s) => s.id)];
                          const res = await mergeNodes(ids, node.id);
                          if (res) {
                            toast.success(`已合并 ${ids.length} 张同源卡片（保留本卡为主卡）`);
                          }
                        } catch (e) {
                          toast.error(`合并失败：${e instanceof Error ? e.message : String(e)}`);
                        } finally {
                          setMergingLabel(null);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded border border-emerald-600/50 bg-emerald-50/90 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-900 hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-200"
                      title="将同源卡片合并到当前卡片，自动重连去重全部关系"
                    >
                      {mergingLabel === hit.label ? <Loader2 size={10} className="animate-spin" /> : <GitMerge size={10} />}
                      合并到本卡
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {hit.siblings.map((sib) => (
                      <button
                        key={sib.id}
                        type="button"
                        onClick={() => openInspector(sib.id)}
                        className="max-w-full truncate rounded-md border border-amber-400/60 bg-white/85 px-2 py-0.5 text-left text-[11px] text-stone-700 transition-colors hover:border-amber-600 hover:bg-amber-100/70 dark:border-amber-700/50 dark:bg-stone-900/70 dark:text-stone-200"
                      >
                        [{NODE_KIND_LABEL[sib.kind][lang]}] {sib.title}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {editing ? (
            <NodeInspectorEditor
              node={node}
              onSave={async (patch) => {
                await updateNode(node.id, patch);
                setEditing(false);
              }}
              onCancel={() => setEditing(false)}
            />
          ) : (
            <div className="whitespace-pre-wrap rounded-xl border border-stone-300/70 bg-[#fdfaf1] p-3 leading-relaxed text-stone-700 dark:border-stone-700 dark:bg-stone-800/70 dark:text-stone-200">
              {node.content ? <LinkedText text={node.content} /> : t('ins.noContent')}
            </div>
          )}

          {/* 深度解读（agent 生成的深度解读） */}
          {node.detail && node.detail.trim() && (
            <div className="rounded-xl border border-amber-700/25 bg-[#fbf5e4] p-3 dark:border-amber-600/25 dark:bg-amber-950/25">
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-amber-800 dark:text-amber-300">
                <BookOpenText size={12} aria-hidden="true" />
                {t('ins.detail')}
              </div>
              <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-stone-700 dark:text-stone-200">
                <LinkedText text={node.detail} />
              </p>
            </div>
          )}

          {/* 深研课题卡：探索闭环入口（Task 16） */}
          {node.kind === 'topic' && (
            <button
              onClick={() => openExplore(node.id)}
              className="flex w-full items-center gap-2 rounded-xl border border-[#a3450f]/30 bg-gradient-to-b from-[#fdf3d7] to-[#f7e5b5] px-3 py-2.5 text-left shadow-sm transition-all hover:shadow-md dark:border-amber-600/30 dark:from-amber-950/40 dark:to-amber-900/25"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-b from-[#a3450f] to-[#8a380c] text-amber-50">
                <FlaskConical size={14} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[12.5px] font-semibold text-amber-900 dark:text-amber-200">
                  {exploration ? fmt(t('explore.badge'), { n: String(exploration.rounds.length + 1) }) : t('topic.explore')}
                </span>
                <span className="block truncate text-[11px] leading-relaxed text-amber-800/70 dark:text-amber-300/70">
                  {t('topic.exploreOpen')}
                </span>
              </span>
            </button>
          )}

          <StructureMetaCard node={node} />

          {(node.sourceRef || citationUrl || inlineCitations.length > 0) && (
            <div
              className={cn(
                'rounded-xl border p-2.5',
                isUnverifiedRef
                  ? 'border-amber-500/40 bg-amber-50/70 dark:border-amber-700/50 dark:bg-amber-950/25'
                  : 'border-emerald-700/20 bg-emerald-50/60 dark:border-emerald-700/30 dark:bg-emerald-950/20'
              )}
            >
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span
                  className={cn(
                    'text-[11px] font-semibold tracking-wider',
                    isUnverifiedRef ? 'text-amber-800 dark:text-amber-300' : 'text-emerald-800 dark:text-emerald-400'
                  )}
                >
                  {node.sourceRef || citationUrl ? t('ins.citation') : '文内证据直达'}
                </span>
                {isUnverifiedRef ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/60 bg-amber-100/80 px-2 py-0.5 text-[10px] font-medium text-amber-900 dark:border-amber-700 dark:bg-amber-900/50 dark:text-amber-200">
                    <ShieldAlert size={11} />
                    引用待核实
                  </span>
                ) : isCitedEvidence ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/60 bg-emerald-100/80 px-2 py-0.5 text-[10px] font-medium text-emerald-900 dark:border-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-200">
                    <ShieldCheck size={11} />
                    已核验来源
                  </span>
                ) : null}
              </div>

              {citationUrl ? (
                <a
                  href={citationUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group/cite flex items-center gap-1.5 rounded-lg border border-emerald-700/30 bg-white/85 px-2.5 py-1.5 font-mono text-[11.5px] text-emerald-900 transition-colors hover:border-emerald-600 hover:bg-white dark:border-emerald-700/40 dark:bg-stone-900/60 dark:text-emerald-300 dark:hover:bg-stone-900"
                  title={fmt(t('ins.openSource'), { url: citationUrl })}
                >
                  <span className="truncate">{node.sourceRef ? citationLabel(node.sourceRef) : citationUrl}</span>
                  <ExternalLink size={11} className="ml-auto shrink-0 opacity-60 transition-opacity group-hover/cite:opacity-100" aria-hidden="true" />
                </a>
              ) : (
                node.sourceRef && (
                  <div className="px-1 font-mono text-[11.5px] text-stone-600 dark:text-stone-300">
                    <LinkedText text={node.sourceRef} />
                  </div>
                )
              )}

              {inlineCitations.length > 0 && (
                <div className={cn('flex flex-wrap gap-1.5', (citationUrl || node.sourceRef) && 'mt-2 border-t border-emerald-700/15 pt-2')}>
                  {inlineCitations.map((c) => (
                    <a
                      key={c.url}
                      href={c.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={`打开原文：${c.url}`}
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-700/30 bg-white/85 px-2 py-1 font-mono text-[11px] font-medium text-emerald-900 transition-colors hover:border-emerald-600 hover:bg-white dark:border-emerald-700/40 dark:bg-stone-900/60 dark:text-emerald-300 dark:hover:bg-stone-900"
                    >
                      <span>{c.label}</span>
                      <ExternalLink size={10} className="shrink-0 opacity-70" aria-hidden="true" />
                    </a>
                  ))}
                </div>
              )}

              {isUnverifiedRef && (
                <p className="mt-1.5 text-[10.5px] leading-relaxed text-amber-800/90 dark:text-amber-300/90">
                  该引用未在本会话检索结果中核验到，系统已自动下调置信度，建议点击核查原文。
                </p>
              )}
            </div>
          )}

          {/* 元信息：等级徽章（Task 20，暗色底样式由 .dark .insp-meta 域接管） + 原文链接 + 置信度 + 状态 */}
          <div className="insp-meta flex flex-wrap items-center gap-2 text-[11.5px] text-stone-500 dark:text-stone-400">
            {node.level && (
              <span className={`ev-level ev-level--${node.level}`} title={EVIDENCE_LEVEL_LABEL[node.level][lang]}>
                {EVIDENCE_LEVEL_LABEL[node.level][lang]}
              </span>
            )}
            {node.sourceUrl && citationUrl && (
              <a
                href={citationUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1 rounded-full border border-stone-300 px-2 py-0.5 text-[11px] text-emerald-800 underline-offset-2 hover:underline dark:border-stone-600 dark:text-emerald-400"
              >
                {t('ins.sourceLink')} <ExternalLink size={10} />
              </a>
            )}
            {node.confidence != null && (
              <span className="flex items-center gap-1.5">
                {t('ins.confidence')}
                <span className="relative h-1.5 w-20 overflow-hidden rounded-full bg-stone-200 dark:bg-stone-700">
                  <span
                    className={cn(
                      'absolute inset-y-0 left-0 rounded-full',
                      node.confidence >= 0.75 ? 'bg-emerald-600' : node.confidence >= 0.5 ? 'bg-amber-600' : 'bg-stone-400'
                    )}
                    style={{ width: `${Math.round(node.confidence * 100)}%` }}
                  />
                </span>
                <span className="tabular-nums">{node.confidence.toFixed(2)}</span>
              </span>
            )}
            {node.status && node.status !== 'new' && (
              <Badge
                variant="outline"
                className={cn(
                  'text-[10px]',
                  node.status === 'strong' && 'border-emerald-400/60 text-emerald-700 dark:text-emerald-400',
                  node.status === 'weak' && 'border-amber-400/60 text-amber-700 dark:text-amber-400',
                  node.status === 'contradicted' && 'border-red-400/60 text-red-700 dark:text-red-400'
                )}
              >
                {node.status === 'strong' ? t('ins.statusStrong') : node.status === 'weak' ? t('ins.statusWeak') : t('ins.statusContradicted')}
              </Badge>
            )}
          </div>

          {visibleTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Tag size={11} className="text-stone-400" />
              {visibleTags.map((t) => (
                <Badge key={t} variant="secondary" className="rounded-full bg-stone-200/70 text-[10.5px] text-stone-600 dark:bg-stone-800 dark:text-stone-300">
                  {t}
                </Badge>
              ))}
            </div>
          )}

          <NodeRelationsPanel
            node={node}
            nodes={nodes}
            edges={edges}
            onInspectNode={openInspector}
            onCreateEdge={createEdge}
            onDeleteEdge={deleteEdge}
          />

          {node.pinnedBy === 'user' && (
            <div className="flex items-center gap-1.5 text-[11px] text-stone-400">
              <X size={10} /> {t('ins.userNote')}
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
