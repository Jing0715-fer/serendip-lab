'use client';

// use-canvas-batch.ts — 封装证据墙多选态、批量星标/标签/连边/合并/导出/深挖/红队复核与快捷键
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useStudio } from '@/store/studio';
import { NODE_KIND_LABEL, type BoardEdge, type BoardNode, type EdgeRelation, type NodeKind, type SessionFull } from '@/lib/types';
import { buildBriefHtml, collectBriefReferenceUrls, downloadBriefHtml, type BriefCitationMeta } from '@/lib/brief-html';
import { downloadBibtex, downloadRis } from '@/lib/citation-export';
import { BATCH_LINK_RELATIONS, type BatchLinkMode } from '@/components/studio/batch-link-popover';

export async function resolveCitationMetaBatch(urls: string[]): Promise<Record<string, BriefCitationMeta>> {
  if (urls.length === 0) return {};
  try {
    const r = await fetch('/api/citations/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls }),
    });
    if (!r.ok) return {};
    const data = (await r.json()) as { meta?: Record<string, BriefCitationMeta> };
    return data?.meta ?? {};
  } catch {
    return {};
  }
}

export function useCanvasBatch({
  session,
  nodes,
  edges,
  displayNodes,
  activeKind,
  dialogsOpen,
  onSyncActiveTagsRename,
  onSyncActiveTagsDelete,
}: {
  session: SessionFull | null;
  nodes: BoardNode[];
  edges: BoardEdge[];
  displayNodes: BoardNode[];
  activeKind: NodeKind | null;
  dialogsOpen: boolean;
  onSyncActiveTagsRename: (fromTag: string, toTag: string) => void;
  onSyncActiveTagsDelete: (tag: string) => void;
}) {
  const openInspector = useStudio((s) => s.openInspector);
  const mergeNodes = useStudio((s) => s.mergeNodes);
  const batchNodes = useStudio((s) => s.batchNodes);
  const batchCreateEdges = useStudio((s) => s.batchCreateEdges);
  const extendBudget = useStudio((s) => s.extendBudget);

  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchTagInput, setBatchTagInput] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchLinkOpen, setBatchLinkOpen] = useState(false);
  const [batchLinkRelation, setBatchLinkRelation] = useState<EdgeRelation>('supports');
  const [batchLinkMode, setBatchLinkMode] = useState<BatchLinkMode>('to_target');
  const [batchLinkAnchorId, setBatchLinkAnchorId] = useState('');
  const [batchLinkLabel, setBatchLinkLabel] = useState('');

  const validSelectedIds = useMemo(() => {
    if (selectedIds.size === 0) return selectedIds;
    const existing = new Set(nodes.map((n) => n.id));
    const next = new Set<string>();
    for (const id of selectedIds) {
      if (existing.has(id)) next.add(id);
    }
    return next;
  }, [nodes, selectedIds]);

  const selectedNodesList = useMemo(() => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const list: BoardNode[] = [];
    for (const id of validSelectedIds) {
      const n = byId.get(id);
      if (n) list.push(n);
    }
    return list;
  }, [nodes, validSelectedIds]);

  const effectiveLinkMode: BatchLinkMode = useMemo(() => {
    if (selectedNodesList.length < 3 && (batchLinkMode === 'chain' || batchLinkMode === 'pairwise')) {
      return 'to_target';
    }
    if (selectedNodesList.length > 10 && batchLinkMode === 'pairwise') {
      return 'to_target';
    }
    return batchLinkMode;
  }, [batchLinkMode, selectedNodesList.length]);

  const effectiveAnchorId = useMemo(() => {
    if (selectedNodesList.length === 0) return '';
    if (batchLinkAnchorId && validSelectedIds.has(batchLinkAnchorId)) return batchLinkAnchorId;
    if (effectiveLinkMode === 'to_target') {
      if (selectedNodesList.length === 2) return selectedNodesList[1].id;
      const preferred = selectedNodesList.find(
        (n) => n.kind === 'hypothesis' || n.kind === 'question' || n.kind === 'insight'
      );
      return preferred?.id ?? selectedNodesList[selectedNodesList.length - 1].id;
    }
    return selectedNodesList[0].id;
  }, [batchLinkAnchorId, effectiveLinkMode, selectedNodesList, validSelectedIds]);

  const plannedBatchEdges = useMemo(() => {
    if (selectedNodesList.length < 2) {
      return {
        toCreate: [] as { source: string; target: string; relation: EdgeRelation; label?: string }[],
        duplicateCount: 0,
      };
    }
    const label = batchLinkLabel.trim().slice(0, 40) || undefined;
    const pairs: [string, string][] = [];
    if (effectiveLinkMode === 'to_target' && effectiveAnchorId) {
      for (const n of selectedNodesList) {
        if (n.id !== effectiveAnchorId) pairs.push([n.id, effectiveAnchorId]);
      }
    } else if (effectiveLinkMode === 'from_source' && effectiveAnchorId) {
      for (const n of selectedNodesList) {
        if (n.id !== effectiveAnchorId) pairs.push([effectiveAnchorId, n.id]);
      }
    } else if (effectiveLinkMode === 'chain') {
      for (let i = 0; i < selectedNodesList.length - 1; i++) {
        pairs.push([selectedNodesList[i].id, selectedNodesList[i + 1].id]);
      }
    } else if (effectiveLinkMode === 'pairwise') {
      for (let i = 0; i < selectedNodesList.length; i++) {
        for (let j = i + 1; j < selectedNodesList.length; j++) {
          pairs.push([selectedNodesList[i].id, selectedNodesList[j].id]);
        }
      }
    }
    const existingKeys = new Set(edges.map((e) => `${e.source}|${e.target}|${e.relation}`));
    const toCreate: { source: string; target: string; relation: EdgeRelation; label?: string }[] = [];
    let duplicateCount = 0;
    for (const [source, target] of pairs) {
      if (existingKeys.has(`${source}|${target}|${batchLinkRelation}`)) {
        duplicateCount++;
      } else {
        toCreate.push({ source, target, relation: batchLinkRelation, label });
      }
    }
    return { toCreate, duplicateCount };
  }, [batchLinkLabel, batchLinkRelation, edges, effectiveAnchorId, effectiveLinkMode, selectedNodesList]);

  const toggleSelectMode = useCallback(() => {
    setSelectMode((prev) => {
      const next = !prev;
      if (next) {
        openInspector(null);
      } else {
        setSelectedIds(new Set());
        setBatchTagInput('');
        setBatchLinkOpen(false);
        setBatchLinkLabel('');
      }
      return next;
    });
  }, [openInspector]);

  const handleToggleSelect = useCallback((nodeId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }, []);

  const handleSelectBatch = useCallback((nodeIds: string[], selected: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of nodeIds) {
        if (selected) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);

  const handleToggleStarSingle = useCallback(
    async (node: { id: string; starred: boolean }) => {
      if (batchBusy) return;
      setBatchBusy(true);
      try {
        await batchNodes([node.id], { action: 'star', starred: !node.starred });
      } catch (e) {
        toast.error(`切换星标失败：${e instanceof Error ? e.message : String(e)}`);
      } finally {
        setBatchBusy(false);
      }
    },
    [batchBusy, batchNodes]
  );

  const handleBoxSelect = useCallback((hitIds: string[]) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of hitIds) next.add(id);
      return next;
    });
    toast.success(`框选新增命中 ${hitIds.length} 张卡片`);
  }, []);

  const handleSelectAllVisible = () => {
    const target = activeKind ? displayNodes.filter((n) => n.kind === activeKind) : displayNodes;
    setSelectedIds(new Set(target.map((n) => n.id)));
  };

  const handleInvertSelection = () => {
    const target = activeKind ? displayNodes.filter((n) => n.kind === activeKind) : displayNodes;
    const next = new Set<string>();
    for (const n of target) {
      if (!validSelectedIds.has(n.id)) next.add(n.id);
    }
    setSelectedIds(next);
  };

  const handleBatchStar = async (starred: boolean) => {
    const ids = Array.from(validSelectedIds);
    if (!ids.length || batchBusy) return;
    setBatchBusy(true);
    try {
      const affected = await batchNodes(ids, { action: 'star', starred });
      toast.success(starred ? `已批量收藏 ${affected} 张卡片` : `已取消收藏 ${affected} 张卡片`);
    } catch (e) {
      toast.error(`批量收藏失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchAddTags = async () => {
    const ids = Array.from(validSelectedIds);
    const tags = batchTagInput
      .split(/[,，、\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (!ids.length || !tags.length || batchBusy) return;
    setBatchBusy(true);
    try {
      const affected = await batchNodes(ids, { action: 'add_tags', tags });
      setBatchTagInput('');
      toast.success(`已为 ${affected} 张卡片添加标签：${tags.join('、')}`);
    } catch (e) {
      toast.error(`批量打标签失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchRemoveTags = async () => {
    const ids = Array.from(validSelectedIds);
    const tags = batchTagInput
      .split(/[,，、\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (!ids.length || !tags.length || batchBusy) return;
    setBatchBusy(true);
    try {
      const affected = await batchNodes(ids, { action: 'remove_tags', tags });
      setBatchTagInput('');
      toast.success(affected > 0 ? `已从 ${affected} 张卡片移除标签：${tags.join('、')}` : '选中卡片不包含这些标签');
    } catch (e) {
      toast.error(`批量移除标签失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleRenameTagGlobal = async (fromTag: string) => {
    if (batchBusy) return;
    const raw = window.prompt(`将标签「#${fromTag}」重命名为：`, fromTag);
    if (raw === null) return;
    const toTag = raw.trim().slice(0, 24);
    if (!toTag || toTag === fromTag) return;
    const targetIds = nodes
      .filter((n) => (n.tags || []).some((t) => t.trim() === fromTag))
      .map((n) => n.id);
    if (!targetIds.length) return;
    setBatchBusy(true);
    try {
      const affected = await batchNodes(targetIds, { action: 'rename_tag', fromTag, toTag });
      onSyncActiveTagsRename(fromTag, toTag);
      toast.success(`已将标签 #${fromTag} 重命名为 #${toTag}（更新 ${affected} 张卡片）`);
    } catch (e) {
      toast.error(`重命名标签失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleDeleteTagGlobal = async (tag: string) => {
    if (batchBusy) return;
    const targetIds = nodes
      .filter((n) => (n.tags || []).some((t) => t.trim() === tag))
      .map((n) => n.id);
    if (!targetIds.length) return;
    if (!confirm(`确认从当前会话的 ${targetIds.length} 张卡片中永久删除标签「#${tag}」？`)) return;
    setBatchBusy(true);
    try {
      const affected = await batchNodes(targetIds, { action: 'remove_tags', tags: [tag] });
      onSyncActiveTagsDelete(tag);
      toast.success(`已从 ${affected} 张卡片中删除标签 #${tag}`);
    } catch (e) {
      toast.error(`删除标签失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchDelete = useCallback(async () => {
    const ids = Array.from(validSelectedIds);
    if (!ids.length || batchBusy) return;
    if (!confirm(`确认批量删除已选中的 ${ids.length} 张证据卡片及其关联连线？此操作不可撤销。`)) return;
    setBatchBusy(true);
    try {
      const affected = await batchNodes(ids, { action: 'delete' });
      setSelectedIds(new Set());
      toast.success(`已批量删除 ${affected} 张卡片`);
    } catch (e) {
      toast.error(`批量删除失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  }, [validSelectedIds, batchBusy, batchNodes]);

  const handleBatchMerge = async () => {
    const ids = Array.from(validSelectedIds);
    if (ids.length < 2 || batchBusy) return;
    if (!confirm(`确认将已选中的 ${ids.length} 张卡片合并为 1 张综合卡？系统将优先保留星标或高置信度卡为主卡，其余要点归入详情并自动重连去重全部上下游关系边。`)) return;
    setBatchBusy(true);
    try {
      const res = await mergeNodes(ids);
      if (res) {
        setSelectedIds(new Set([res.mergedNode.id]));
        toast.success(`已合并 ${ids.length} 张卡片 → 「${res.mergedNode.title}」（重连 ${res.rewiredEdges} 条关系）`);
      }
    } catch (e) {
      toast.error(`合并选中卡片失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleExportSelectedBrief = async () => {
    if (!session || validSelectedIds.size === 0 || batchBusy) return;
    const selectedNodes = nodes.filter((n) => validSelectedIds.has(n.id));
    if (!selectedNodes.length) return;
    const selectedEdges = edges.filter(
      (e) => validSelectedIds.has(e.source) && validSelectedIds.has(e.target)
    );
    const briefTitle = `${session.title}（精选 ${selectedNodes.length} 卡）`;
    const baseInput = {
      session: { ...session, title: briefTitle },
      narrative: '',
      questions: [],
      nodes: selectedNodes,
      edges: selectedEdges,
      directions: null,
      stats: null,
    };
    setBatchBusy(true);
    try {
      const refUrls = collectBriefReferenceUrls(baseInput);
      const citationMeta = await resolveCitationMetaBatch(refUrls);
      const html = buildBriefHtml({ ...baseInput, citationMeta });
      downloadBriefHtml(briefTitle, html);
      toast.success(`已导出精选 HTML 简报（${selectedNodes.length} 张卡片 · ${refUrls.length} 条引文）`);
    } catch (e) {
      toast.error(`导出精选简报失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleExportSelectedCitations = async (format: 'ris' | 'bibtex') => {
    if (!session || validSelectedIds.size === 0 || batchBusy) return;
    const selectedNodes = nodes.filter((n) => validSelectedIds.has(n.id));
    if (!selectedNodes.length) return;
    const refUrls = collectBriefReferenceUrls({
      session,
      narrative: '',
      questions: [],
      nodes: selectedNodes,
      edges: [],
      directions: null,
      stats: null,
    });
    if (refUrls.length === 0) {
      toast.info('选中的卡片中暂未检测到可导出的文献引用（PMID / PMC / DOI / PDB / UniProt / EMDB / ChEMBL）');
      return;
    }
    setBatchBusy(true);
    try {
      const citationMeta = await resolveCitationMetaBatch(refUrls);
      const title = `${session.title}-精选${selectedNodes.length}卡`;
      if (format === 'ris') {
        downloadRis(title, refUrls, citationMeta);
        toast.success(`已导出精选 EndNote 文献库（${refUrls.length} 条 .ris）`);
      } else {
        downloadBibtex(title, refUrls, citationMeta);
        toast.success(`已导出精选 BibTeX 文献库（${refUrls.length} 条 .bib）`);
      }
    } catch (e) {
      toast.error(`导出 ${format === 'ris' ? 'RIS' : 'BibTeX'} 失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleDeepDiveSelected = async () => {
    if (!session || validSelectedIds.size === 0 || batchBusy) return;
    const selectedNodes = nodes.filter((n) => validSelectedIds.has(n.id));
    if (!selectedNodes.length) return;
    const items = selectedNodes
      .slice(0, 8)
      .map(
        (n, idx) =>
          `${idx + 1}. [${NODE_KIND_LABEL[n.kind]}] ${n.title}${n.sourceRef ? ` (${n.sourceRef})` : ''}：${n.content.slice(0, 56)}`
      );
    const focus = `请围绕以下 ${selectedNodes.length} 张重点卡片展开定向深挖，补齐关键缺失证据、核验争议并推进可执行验证方案：\n${items.join('\n')}`.slice(0, 1100);
    setBatchBusy(true);
    try {
      const res = await extendBudget({ addSteps: 20, addMinutes: 10, focus, strategy: 'deep_dive' });
      setSelectMode(false);
      setSelectedIds(new Set());
      setBatchLinkOpen(false);
      toast.success(
        res?.mode === 'extended_live'
          ? `已追加 +20 步并将选中的 ${selectedNodes.length} 张卡片注入当前调查焦点`
          : `已围绕选中的 ${selectedNodes.length} 张卡片发起定向深挖（+20 步）`
      );
    } catch (e) {
      toast.error(`发起定向深挖失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleCriticSelected = async () => {
    if (!session || validSelectedIds.size === 0 || batchBusy) return;
    const selectedNodes = selectedNodesList.slice(0, 8);
    if (!selectedNodes.length) return;
    const items = selectedNodes.map(
      (n, idx) =>
        `${idx + 1}. [${NODE_KIND_LABEL[n.kind]}] ${n.title} (id=${n.id}${n.sourceRef ? `, ${n.sourceRef}` : ''})：${n.content.slice(0, 72)}`
    );
    const focus = [
      `【红队质疑复核（Critic Pass）】请切换至严格审稿人/红队视角，专门对以下 ${selectedNodesList.length} 张选定卡片开展反证检索与压力测试：`,
      ...items,
      '执行要求：',
      '1. 优先检索与上述结论相矛盾的反面文献、阴性/不可复现结果、物种差异、体外向体内外推局限、结构分辨率/构象伪影或统计效力不足；',
      '2. 将核实到的反证或关键局限沉淀为新的 evidence / gap 卡片（附真实可查的 PMID / DOI / PDB / NCT 等出处），并用 contradicts 关系边连接至被质疑卡片；',
      '3. 若某张假说或结论已被强反证削弱，明确标注其成立边界与需补做的关键对照实验。',
    ]
      .join('\n')
      .slice(0, 1150);
    setBatchBusy(true);
    try {
      const res = await extendBudget({ addSteps: 20, addMinutes: 10, focus, strategy: 'critic' });
      setSelectMode(false);
      setSelectedIds(new Set());
      setBatchLinkOpen(false);
      toast.success(
        res?.mode === 'extended_live'
          ? `已追加 +20 步并将选中的 ${selectedNodesList.length} 张卡片注入红队质疑复核（专查反证与局限）`
          : `已围绕选中的 ${selectedNodesList.length} 张卡片启动红队质疑复核（+20 步 · 专查反证与局限）`
      );
    } catch (e) {
      toast.error(`发起红队复核失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchCreateEdges = async () => {
    if (batchBusy || plannedBatchEdges.toCreate.length === 0) return;
    setBatchBusy(true);
    try {
      const res = await batchCreateEdges(plannedBatchEdges.toCreate);
      const relLabel = BATCH_LINK_RELATIONS.find((r) => r.value === batchLinkRelation)?.label ?? batchLinkRelation;
      if (res && res.count > 0) {
        toast.success(
          res.skipped > 0
            ? `已批量建立 ${res.count} 条「${relLabel}」关系边（跳过 ${res.skipped} 条已存在）`
            : `已批量建立 ${res.count} 条「${relLabel}」关系边`
        );
        setBatchLinkLabel('');
        setBatchLinkOpen(false);
      } else {
        toast.info('所选卡片之间对应的关系边均已存在');
      }
    } catch (e) {
      toast.error(`批量建立关系边失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBatchBusy(false);
    }
  };

  // 多选模式全局快捷键：Esc 退出多选，Delete/Backspace 批量删除选中卡片
  useEffect(() => {
    if (!selectMode || dialogsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const inInput =
        el?.tagName === 'INPUT' ||
        el?.tagName === 'TEXTAREA' ||
        el?.tagName === 'SELECT' ||
        el?.isContentEditable === true;

      if (e.key === 'Escape') {
        e.preventDefault();
        if (batchLinkOpen) {
          setBatchLinkOpen(false);
          return;
        }
        setSelectMode(false);
        setSelectedIds(new Set());
        setBatchTagInput('');
        setBatchLinkOpen(false);
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && !inInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (validSelectedIds.size > 0 && !batchBusy) {
          e.preventDefault();
          void handleBatchDelete();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectMode, dialogsOpen, batchLinkOpen, validSelectedIds.size, batchBusy, handleBatchDelete]);

  return {
    selectMode,
    validSelectedIds,
    selectedNodesList,
    batchBusy,
    setBatchBusy,
    batchTagInput,
    setBatchTagInput,
    batchLinkOpen,
    setBatchLinkOpen,
    batchLinkRelation,
    setBatchLinkRelation,
    effectiveLinkMode,
    setBatchLinkMode,
    effectiveAnchorId,
    setBatchLinkAnchorId,
    batchLinkLabel,
    setBatchLinkLabel,
    plannedBatchEdges,
    clearSelection: () => setSelectedIds(new Set()),
    toggleSelectMode,
    handleToggleSelect,
    handleSelectBatch,
    handleToggleStarSingle,
    handleBoxSelect,
    handleSelectAllVisible,
    handleInvertSelection,
    handleBatchStar,
    handleBatchAddTags,
    handleBatchRemoveTags,
    handleRenameTagGlobal,
    handleDeleteTagGlobal,
    handleBatchDelete,
    handleBatchMerge,
    handleExportSelectedBrief,
    handleExportSelectedCitations,
    handleDeepDiveSelected,
    handleCriticSelected,
    handleBatchCreateEdges,
  };
}
