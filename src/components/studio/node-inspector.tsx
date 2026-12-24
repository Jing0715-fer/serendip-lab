'use client';

// node-inspector.tsx — 证据卡片详情抽屉：定向深挖 / 质疑复核 / 同源重复提示 / 可点击引用 / 关系网
import { useEffect, useMemo, useState } from 'react';
import {
  BookOpenText,
  Check,
  CopyCheck,
  ExternalLink,
  FileDown,
  GitFork,
  GitMerge,
  Link2,
  Loader2,
  Microscope,
  Pencil,
  Plus,
  Scale,
  Send,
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
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { useStudio, selectInspectorNode, isAgentWorking, fmtTime } from '@/store/studio';
import { EDGE_RELATION_LABEL, NODE_KIND_LABEL, type BoardNode, type EdgeRelation } from '@/lib/types';
import { resolveCitationUrl, citationLabel, extractInlineCitations } from '@/lib/citation';
import { findSiblingDuplicates } from '@/lib/dedup';
import {
  buildHypothesisExecutiveSummary,
  downloadHypothesisFocusedBriefMarkdown,
  traceCausalChain,
} from '@/lib/causal-chain';
import { buildBriefHtml, downloadBriefHtml } from '@/lib/brief-html';
import { LinkedText } from './linked-text';
import { StructureMetaCard } from './structure-meta-card';

const REL_STYLE: Record<EdgeRelation, string> = {
  supports: 'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300',
  contradicts: 'border-stone-500 bg-stone-200 text-stone-800 dark:border-stone-600 dark:bg-stone-700 dark:text-stone-200',
  relates: 'border-stone-300 bg-stone-100 text-stone-600 dark:border-stone-600 dark:bg-stone-800 dark:text-stone-300',
  derives: 'border-amber-400 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300',
  answers: 'border-emerald-400 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300',
};

type ActionMode = 'dig' | 'challenge' | null;

function buildNodeActionPrompt(mode: 'dig' | 'challenge', node: BoardNode): string {
  const kindLabel = NODE_KIND_LABEL[node.kind];
  const refPart = node.sourceRef ? `（来源：${node.sourceRef}）` : '';
  const excerpt = (node.content || '').trim().slice(0, 220);

  if (mode === 'dig') {
    return `【定向深挖】请围绕证据墙中的[${kindLabel}]卡片「${node.title}」${refPart}深入排查：补充更直接的原始实验证据、关键定量参数（如条件/对照/电导/突变体或结构分辨率）、以及最新独立验证文献；若已有同源 PMID 卡片请优先补充合并而非重复建卡。\n卡片摘要：${excerpt}`;
  }
  return `【质疑复核】请对证据墙中的[${kindLabel}]卡片「${node.title}」${refPart}进行严格质疑与交叉复核：专门检索相反结论、阴性结果、实验体系局限或方法学混杂因素，核查原文献是否真正支持该论断，并给出修正后的置信度与矛盾连线。\n卡片摘要：${excerpt}`;
}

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

  const [actionMode, setActionMode] = useState<ActionMode>(null);
  const [promptText, setPromptText] = useState('');
  const [stepBudget, setStepBudget] = useState<24 | 40>(24);
  const [submitting, setSubmitting] = useState(false);
  const [mergingLabel, setMergingLabel] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editStatus, setEditStatus] = useState<BoardNode['status']>('new');
  const [editConfidence, setEditConfidence] = useState<string>('');
  const [editTags, setEditTags] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [addingEdge, setAddingEdge] = useState(false);
  const [edgeDir, setEdgeDir] = useState<'out' | 'in'>('out');
  const [edgeRel, setEdgeRel] = useState<EdgeRelation>('supports');
  const [edgeTargetId, setEdgeTargetId] = useState('');
  const [edgeFilter, setEdgeFilter] = useState('');
  const [edgeLabel, setEdgeLabel] = useState('');
  const [savingEdge, setSavingEdge] = useState(false);

  // 切换卡片时重置动作面板、编辑态与连线表单
  useEffect(() => {
    setActionMode(null);
    setPromptText('');
    setSubmitting(false);
    setEditing(false);
    setAddingEdge(false);
    setEdgeTargetId('');
    setEdgeFilter('');
    setEdgeLabel('');
  }, [node?.id]);

  function startEditing() {
    if (!node) return;
    setEditTitle(node.title);
    setEditContent(node.content || '');
    setEditStatus(node.status);
    setEditConfidence(node.confidence != null ? String(Math.round(node.confidence * 100)) : '');
    setEditTags((node.tags || []).join(', '));
    setEditing(true);
    setActionMode(null);
  }

  async function saveEdit() {
    if (!node || !editTitle.trim()) {
      toast.error('标题不能为空');
      return;
    }
    setSavingEdit(true);
    try {
      const confNum = editConfidence.trim() === '' ? null : Math.min(100, Math.max(0, Number(editConfidence))) / 100;
      await updateNode(node.id, {
        title: editTitle.trim(),
        content: editContent.trim(),
        status: editStatus,
        confidence: confNum !== null && Number.isFinite(confNum) ? confNum : null,
        tags: editTags.trim() ? editTags.split(/[,，、\s]+/).filter(Boolean).slice(0, 8) : [],
      });
      setEditing(false);
      toast.success('已保存卡片修改');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSavingEdit(false);
    }
  }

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
  const titleOf = (id: string) => nodes.find((n) => n.id === id)?.title ?? id;
  const outgoing = edges.filter((e) => e.source === node.id);
  const incoming = edges.filter((e) => e.target === node.id);
  const citationUrl = resolveCitationUrl(node.sourceRef, node.sourceUrl);
  const inlineCitations = extractInlineCitations(
    `${node.content ?? ''}\n${node.detail ?? ''}`,
    citationUrl
  );
  const isUnverifiedRef = node.tags.includes('unverified-ref');
  const isCitedEvidence = (node.kind === 'evidence' || node.kind === 'source') && Boolean(node.sourceRef || citationUrl);
  const visibleTags = node.tags.filter((t) => t !== 'unverified-ref');

  function openAction(mode: 'dig' | 'challenge') {
    if (!node) return;
    if (actionMode === mode) {
      setActionMode(null);
      return;
    }
    setActionMode(mode);
    setPromptText(buildNodeActionPrompt(mode, node));
  }

  async function submitAction() {
    const trimmed = promptText.trim();
    if (!trimmed || !session) return;
    setSubmitting(true);
    try {
      if (working) {
        await sendChat(trimmed);
        toast.success(
          actionMode === 'dig'
            ? '已向运行中的侦探插入「定向深挖」指令'
            : '已向运行中的侦探插入「质疑复核」指令'
        );
      } else {
        await startResearch({
          focus: trimmed,
          maxSteps: stepBudget,
          maxMinutes: stepBudget === 24 ? 8 : 15,
        });
        toast.success(
          actionMode === 'dig'
            ? '已针对该卡片启动「定向深挖」调查'
            : '已针对该卡片启动「质疑复核」调查'
        );
      }
      setActionMode(null);
      openInspector(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '派发指令失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Sheet open onOpenChange={(v) => !v && openInspector(null)}>
      <SheetContent side="right" className="studio-scroll w-[min(92vw,440px)] overflow-y-auto border-stone-300 bg-[#f7f4ee] p-0 dark:border-stone-700 dark:bg-[#171411]">
        <SheetHeader className="space-y-2 border-b border-stone-300/70 px-4 py-3 dark:border-stone-800">
          <div className="flex items-center gap-1.5 pr-8">
            <Badge variant="outline" className="border-amber-800/40 bg-amber-100 text-[11px] text-amber-900">
              {NODE_KIND_LABEL[node.kind]}
            </Badge>
            <span className="text-[10.5px] text-stone-400">钉上于 {fmtTime(node.createdAt)}</span>
            <div className="ml-auto flex items-center gap-0.5">
              <Button
                size="icon"
                variant="ghost"
                className="h-7 w-7"
                onClick={() => (editing ? setEditing(false) : startEditing())}
                title="编辑卡片内容、状态与置信度"
              >
                <Pencil size={13.5} className={cn(editing ? 'text-amber-700' : 'text-stone-400')} />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="h-7 w-7"
                onClick={() => void toggleStar(node.id, !node.starred)}
                title={node.starred ? '取消星标' : '星标这条线索'}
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
                  onClick={() => openAction('dig')}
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
                  onClick={() => openAction('challenge')}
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
                    downloadBriefHtml(html, `专题简报-${node.title.slice(0, 36)}`);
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
          {/* 内联派发确认区 */}
          {actionMode && (
            <div
              className={cn(
                'space-y-2.5 rounded-xl border p-3 shadow-xs',
                actionMode === 'dig'
                  ? 'border-amber-700/40 bg-[#fff9ec] dark:border-amber-700/50 dark:bg-amber-950/30'
                  : 'border-red-700/35 bg-[#fff5f5] dark:border-red-800/50 dark:bg-red-950/25'
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-semibold text-stone-800 dark:text-stone-100">
                  {actionMode === 'dig' ? '定向深挖指令' : '质疑复核指令'}
                  <span className="ml-1.5 font-normal text-stone-500">
                    （{working ? '实时插入当前调查' : '启动新一轮聚焦排查'}）
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setActionMode(null)}
                  className="text-stone-400 hover:text-stone-700"
                  title="收起"
                >
                  <X size={13} />
                </button>
              </div>
              <Textarea
                value={promptText}
                onChange={(e) => setPromptText(e.target.value)}
                rows={4}
                className="studio-scroll border-stone-300/90 bg-white/90 text-[12px] leading-relaxed dark:border-stone-700 dark:bg-stone-900/80"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                {!working ? (
                  <div className="flex items-center gap-1">
                    {([24, 40] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setStepBudget(st)}
                        className={cn(
                          'rounded-md border px-2 py-0.5 text-[11px] transition-colors',
                          stepBudget === st
                            ? 'border-amber-700 bg-amber-100 font-medium text-amber-950 dark:bg-amber-900/60 dark:text-amber-200'
                            : 'border-stone-300 bg-white/70 text-stone-500 dark:border-stone-700 dark:bg-stone-800'
                        )}
                      >
                        {st === 24 ? '快速 24 步' : '标准 40 步'}
                      </button>
                    ))}
                  </div>
                ) : (
                  <span className="text-[11px] text-stone-500">侦探将在下个检查点纳入</span>
                )}
                <Button
                  size="sm"
                  disabled={submitting || !promptText.trim()}
                  onClick={() => void submitAction()}
                  className={cn(
                    'h-7 gap-1.5 text-[12px] text-white',
                    actionMode === 'dig'
                      ? 'bg-[#9a4419] hover:bg-[#823814]'
                      : 'bg-red-700 hover:bg-red-800'
                  )}
                >
                  {submitting ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
                  {working ? '立即插入指令' : '派出侦探'}
                </Button>
              </div>
            </div>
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
                        [{NODE_KIND_LABEL[sib.kind]}] {sib.title}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* P6 单卡内联编辑表单 */}
          {editing ? (
            <div className="space-y-2.5 rounded-xl border border-amber-600/40 bg-white/90 p-3 dark:border-amber-700/50 dark:bg-stone-900/80">
              <div className="text-[11px] font-semibold text-amber-900 dark:text-amber-300">编辑卡片</div>
              <Input
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                placeholder="卡片标题"
                className="h-8 border-stone-300 bg-white text-[12.5px] dark:border-stone-700 dark:bg-stone-800"
              />
              <Textarea
                value={editContent}
                onChange={(e) => setEditContent(e.target.value)}
                rows={4}
                placeholder="核心摘要与出处"
                className="studio-scroll border-stone-300 bg-white text-[12px] leading-relaxed dark:border-stone-700 dark:bg-stone-800"
              />
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1 text-[11px] text-stone-500">
                  <span>状态</span>
                  <select
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as BoardNode['status'])}
                    className="h-8 w-full rounded-md border border-stone-300 bg-white px-2 text-[12px] text-stone-800 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
                  >
                    <option value="new">新线索 (new)</option>
                    <option value="strong">强证据 (strong)</option>
                    <option value="weak">弱证据 (weak)</option>
                    <option value="contradicted">被证伪/矛盾 (contradicted)</option>
                  </select>
                </label>
                <label className="space-y-1 text-[11px] text-stone-500">
                  <span>置信度 (0–100%)</span>
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    value={editConfidence}
                    onChange={(e) => setEditConfidence(e.target.value)}
                    placeholder="留空不设"
                    className="h-8 border-stone-300 bg-white text-[12px] dark:border-stone-700 dark:bg-stone-800"
                  />
                </label>
              </div>
              <Input
                value={editTags}
                onChange={(e) => setEditTags(e.target.value)}
                placeholder="标签（逗号分隔）"
                className="h-8 border-stone-300 bg-white text-[12px] dark:border-stone-700 dark:bg-stone-800"
              />
              <div className="flex justify-end gap-1.5 pt-1">
                <Button size="sm" variant="ghost" className="h-7 px-2.5 text-[11.5px]" onClick={() => setEditing(false)}>
                  取消
                </Button>
                <Button
                  size="sm"
                  disabled={savingEdit}
                  onClick={() => void saveEdit()}
                  className="h-7 gap-1 bg-gradient-to-b from-[#a3450f] to-[#8a380c] px-3 text-[11.5px] text-amber-50"
                >
                  {savingEdit ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
                  保存修改
                </Button>
              </div>
            </div>
          ) : (
            /* 内容（行内 PMID / PMC / DOI / UniProt / PDB 自动可点击直达） */
            <div className="whitespace-pre-wrap rounded-xl border border-stone-300/70 bg-[#fdfaf1] p-3 leading-relaxed text-stone-700 dark:border-stone-700 dark:bg-stone-800/70 dark:text-stone-200">
              {node.content ? <LinkedText text={node.content} /> : '（无详细内容）'}
            </div>
          )}

          {/* 详细说明（agent 生成的深度解读） */}
          {node.detail && node.detail.trim() && (
            <div className="rounded-xl border border-amber-700/25 bg-[#fbf5e4] p-3 dark:border-amber-600/25 dark:bg-amber-950/25">
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-amber-800 dark:text-amber-300">
                <BookOpenText size={12} aria-hidden="true" />
                侦探解读
              </div>
              <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-stone-700 dark:text-stone-200">
                <LinkedText text={node.detail} />
              </p>
            </div>
          )}

          {/* PDB / EMDB / AlphaFold 结构关键元数据摘要与一键 Mol* 3D 预览 */}
          <StructureMetaCard node={node} />

          {/* 引用（主来源 + 文内识别到的全部直达链接） */}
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
                  {node.sourceRef || citationUrl ? '文献引用' : '文内证据直达'}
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
                  title={`打开原文：${citationUrl}`}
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

          {/* 元信息 */}
          <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-stone-500 dark:text-stone-400">
            {node.sourceUrl && citationUrl && (
              <a
                href={citationUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1 rounded-full border border-stone-300 px-2 py-0.5 text-[11px] text-emerald-800 underline-offset-2 hover:underline dark:border-stone-600 dark:text-emerald-400"
              >
                原文链接 <ExternalLink size={10} />
              </a>
            )}
            {node.confidence != null && (
              <span className="flex items-center gap-1.5">
                置信度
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
                {node.status === 'strong' ? '证据扎实' : node.status === 'weak' ? '证据偏弱' : '存在矛盾'}
              </Badge>
            )}
          </div>

          {/* 标签 */}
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

          {/* 关系网（P7：支持手动新增与删除关系边） */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-stone-500 dark:text-stone-400">
                <Link2 size={11} />
                线索关系网（{outgoing.length + incoming.length}）
              </div>
              {nodes.length > 1 && (
                <button
                  type="button"
                  onClick={() => setAddingEdge((v) => !v)}
                  className="inline-flex items-center gap-0.5 rounded-md border border-stone-300/80 bg-white/80 px-2 py-0.5 text-[11px] text-stone-600 transition-colors hover:border-amber-600/60 hover:text-amber-900 dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-300"
                >
                  <Plus size={11} />
                  {addingEdge ? '收起' : '添加关系'}
                </button>
              )}
            </div>

            {addingEdge && (() => {
              const q = edgeFilter.trim().toLowerCase();
              const candidates = nodes.filter(
                (n) => n.id !== node.id && (!q || `${n.title} ${n.sourceRef ?? ''}`.toLowerCase().includes(q))
              );
              return (
                <div className="space-y-2 rounded-xl border border-amber-600/35 bg-white/90 p-2.5 dark:border-amber-700/40 dark:bg-stone-900/75">
                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      value={edgeDir}
                      onChange={(e) => setEdgeDir(e.target.value as 'out' | 'in')}
                      className="h-7.5 rounded-md border border-stone-300 bg-white px-2 text-[11.5px] text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
                    >
                      <option value="out">本卡 → 目标卡</option>
                      <option value="in">来源卡 → 本卡</option>
                    </select>
                    <select
                      value={edgeRel}
                      onChange={(e) => setEdgeRel(e.target.value as EdgeRelation)}
                      className="h-7.5 rounded-md border border-stone-300 bg-white px-2 text-[11.5px] text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
                    >
                      {(['supports', 'contradicts', 'derives', 'answers', 'relates'] as EdgeRelation[]).map((r) => (
                        <option key={r} value={r}>
                          {EDGE_RELATION_LABEL[r]}
                        </option>
                      ))}
                    </select>
                  </div>
                  {nodes.length > 10 && (
                    <Input
                      value={edgeFilter}
                      onChange={(e) => setEdgeFilter(e.target.value)}
                      placeholder="筛选目标卡片标题或 PMID…"
                      className="h-7.5 border-stone-300 bg-white text-[11.5px] dark:border-stone-700 dark:bg-stone-800"
                    />
                  )}
                  <select
                    value={edgeTargetId}
                    onChange={(e) => setEdgeTargetId(e.target.value)}
                    className="h-8 w-full rounded-md border border-stone-300 bg-white px-2 text-[11.5px] text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
                  >
                    <option value="">选择要关联的卡片（共 {candidates.length} 张）…</option>
                    {candidates.map((c) => (
                      <option key={c.id} value={c.id}>
                        [{NODE_KIND_LABEL[c.kind]}] {c.title}
                      </option>
                    ))}
                  </select>
                  <div className="flex items-center gap-1.5">
                    <Input
                      value={edgeLabel}
                      onChange={(e) => setEdgeLabel(e.target.value)}
                      placeholder="关系说明（可选）"
                      className="h-7.5 flex-1 border-stone-300 bg-white text-[11.5px] dark:border-stone-700 dark:bg-stone-800"
                    />
                    <Button
                      size="sm"
                      disabled={savingEdge || !edgeTargetId}
                      onClick={async () => {
                        if (!edgeTargetId) return;
                        setSavingEdge(true);
                        try {
                          const src = edgeDir === 'out' ? node.id : edgeTargetId;
                          const tgt = edgeDir === 'out' ? edgeTargetId : node.id;
                          await createEdge({
                            source: src,
                            target: tgt,
                            relation: edgeRel,
                            label: edgeLabel.trim() || undefined,
                          });
                          setEdgeTargetId('');
                          setEdgeLabel('');
                          setAddingEdge(false);
                          toast.success('已建立关系连线');
                        } catch (e) {
                          toast.error(e instanceof Error ? e.message : '建立关系失败');
                        } finally {
                          setSavingEdge(false);
                        }
                      }}
                      className="h-7.5 bg-gradient-to-b from-[#a3450f] to-[#8a380c] px-2.5 text-[11.5px] text-amber-50"
                    >
                      {savingEdge ? <Loader2 size={11} className="animate-spin" /> : '连线'}
                    </Button>
                  </div>
                </div>
              );
            })()}

            {(outgoing.length > 0 || incoming.length > 0) ? (
              <div className="space-y-1.5">
                {outgoing.map((e) => (
                  <div
                    key={e.id}
                    className="group flex w-full items-center gap-1.5 rounded-lg border border-stone-200 bg-white/60 px-2.5 py-1.5 text-[12px] transition-colors hover:border-stone-400 dark:border-stone-700 dark:bg-stone-800/50 dark:hover:border-stone-500"
                  >
                    <button
                      type="button"
                      onClick={() => openInspector(e.target)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <span className={cn('shrink-0 rounded border px-1.5 py-0.5 text-[10px]', REL_STYLE[e.relation])}>
                        {EDGE_RELATION_LABEL[e.relation]}
                      </span>
                      <span className="truncate text-stone-700 dark:text-stone-200">{titleOf(e.target)}</span>
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await deleteEdge(e.id);
                          toast.success('已删除该关系边');
                        } catch (err) {
                          toast.error(err instanceof Error ? err.message : '删除失败');
                        }
                      }}
                      className="shrink-0 rounded p-0.5 text-stone-400 opacity-60 transition-opacity hover:bg-red-50 hover:text-red-600 group-hover:opacity-100 dark:hover:bg-red-950/40"
                      title="删除这条关系边"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
                {incoming.map((e) => (
                  <div
                    key={e.id}
                    className="group flex w-full items-center gap-1.5 rounded-lg border border-stone-200 bg-white/60 px-2.5 py-1.5 text-[12px] transition-colors hover:border-stone-400 dark:border-stone-700 dark:bg-stone-800/50 dark:hover:border-stone-500"
                  >
                    <button
                      type="button"
                      onClick={() => openInspector(e.source)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <span className={cn('shrink-0 rounded border px-1.5 py-0.5 text-[10px]', REL_STYLE[e.relation])}>
                        {EDGE_RELATION_LABEL[e.relation]}
                      </span>
                      <span className="truncate text-stone-500 dark:text-stone-400">← {titleOf(e.source)}</span>
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await deleteEdge(e.id);
                          toast.success('已删除该关系边');
                        } catch (err) {
                          toast.error(err instanceof Error ? err.message : '删除失败');
                        }
                      }}
                      className="shrink-0 rounded p-0.5 text-stone-400 opacity-60 transition-opacity hover:bg-red-50 hover:text-red-600 group-hover:opacity-100 dark:hover:bg-red-950/40"
                      title="删除这条关系边"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              !addingEdge && (
                <div className="rounded-lg border border-dashed border-stone-300/80 px-2.5 py-2 text-[11.5px] text-stone-400 dark:border-stone-700">
                  暂无连线，点击右上角「添加关系」可手动关联其他证据卡片
                </div>
              )
            )}
          </div>

          {node.pinnedBy === 'user' && (
            <div className="flex items-center gap-1.5 text-[11px] text-stone-400">
              <X size={10} /> 该线索由你手动钉上，Agent 会将其纳入调查上下文
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
