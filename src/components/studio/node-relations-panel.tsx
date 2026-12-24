'use client';

// node-relations-panel.tsx — 证据卡片上下游线索关系网面板（查看、新增、删除关系边）
import { useEffect, useState } from 'react';
import { Link2, Loader2, Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  EDGE_RELATION_LABEL,
  NODE_KIND_LABEL,
  type BoardEdge,
  type BoardNode,
  type EdgeRelation,
} from '@/lib/types';

const REL_STYLE: Record<EdgeRelation, string> = {
  supports: 'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300',
  contradicts: 'border-stone-500 bg-stone-200 text-stone-800 dark:border-stone-600 dark:bg-stone-700 dark:text-stone-200',
  relates: 'border-stone-300 bg-stone-100 text-stone-600 dark:border-stone-600 dark:bg-stone-800 dark:text-stone-300',
  derives: 'border-amber-400 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300',
  answers: 'border-emerald-400 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300',
};

export function NodeRelationsPanel({
  node,
  nodes,
  edges,
  onInspectNode,
  onCreateEdge,
  onDeleteEdge,
}: {
  node: BoardNode;
  nodes: BoardNode[];
  edges: BoardEdge[];
  onInspectNode: (nodeId: string) => void;
  onCreateEdge: (input: { source: string; target: string; relation: EdgeRelation; label?: string }) => Promise<unknown>;
  onDeleteEdge: (edgeId: string) => Promise<unknown>;
}) {
  const [addingEdge, setAddingEdge] = useState(false);
  const [edgeDir, setEdgeDir] = useState<'out' | 'in'>('out');
  const [edgeRel, setEdgeRel] = useState<EdgeRelation>('supports');
  const [edgeTargetId, setEdgeTargetId] = useState('');
  const [edgeFilter, setEdgeFilter] = useState('');
  const [edgeLabel, setEdgeLabel] = useState('');
  const [savingEdge, setSavingEdge] = useState(false);

  useEffect(() => {
    setAddingEdge(false);
    setEdgeTargetId('');
    setEdgeFilter('');
    setEdgeLabel('');
  }, [node.id]);

  const titleOf = (id: string) => nodes.find((n) => n.id === id)?.title ?? id;
  const outgoing = edges.filter((e) => e.source === node.id);
  const incoming = edges.filter((e) => e.target === node.id);

  const q = edgeFilter.trim().toLowerCase();
  const candidates = nodes.filter(
    (n) => n.id !== node.id && (!q || `${n.title} ${n.sourceRef ?? ''}`.toLowerCase().includes(q))
  );

  async function handleCreateEdge() {
    if (!edgeTargetId) return;
    setSavingEdge(true);
    try {
      const src = edgeDir === 'out' ? node.id : edgeTargetId;
      const tgt = edgeDir === 'out' ? edgeTargetId : node.id;
      await onCreateEdge({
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
  }

  async function handleDeleteEdge(edgeId: string) {
    try {
      await onDeleteEdge(edgeId);
      toast.success('已删除该关系边');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    }
  }

  return (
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

      {addingEdge && (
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
              onClick={() => void handleCreateEdge()}
              className="h-7.5 bg-gradient-to-b from-[#a3450f] to-[#8a380c] px-2.5 text-[11.5px] text-amber-50"
            >
              {savingEdge ? <Loader2 size={11} className="animate-spin" /> : '连线'}
            </Button>
          </div>
        </div>
      )}

      {outgoing.length > 0 || incoming.length > 0 ? (
        <div className="space-y-1.5">
          {outgoing.map((e) => (
            <div
              key={e.id}
              className="group flex w-full items-center gap-1.5 rounded-lg border border-stone-200 bg-white/60 px-2.5 py-1.5 text-[12px] transition-colors hover:border-stone-400 dark:border-stone-700 dark:bg-stone-800/50 dark:hover:border-stone-500"
            >
              <button
                type="button"
                onClick={() => onInspectNode(e.target)}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                <span className={cn('shrink-0 rounded border px-1.5 py-0.5 text-[10px]', REL_STYLE[e.relation])}>
                  {EDGE_RELATION_LABEL[e.relation]}
                </span>
                <span className="truncate text-stone-700 dark:text-stone-200">{titleOf(e.target)}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteEdge(e.id)}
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
                onClick={() => onInspectNode(e.source)}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                <span className={cn('shrink-0 rounded border px-1.5 py-0.5 text-[10px]', REL_STYLE[e.relation])}>
                  {EDGE_RELATION_LABEL[e.relation]}
                </span>
                <span className="truncate text-stone-500 dark:text-stone-400">← {titleOf(e.source)}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteEdge(e.id)}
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
  );
}
