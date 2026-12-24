'use client';

// batch-link-popover.tsx — 证据墙多选模式批量建立关系边浮层（支持/反驳/衍生/关联）
import { ArrowLeftRight, Link2, Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { NODE_KIND_LABEL, type BoardNode, type EdgeRelation } from '@/lib/types';

export type BatchLinkMode = 'to_target' | 'from_source' | 'chain' | 'pairwise';

export const BATCH_LINK_RELATIONS: { value: EdgeRelation; label: string; activeCls: string }[] = [
  { value: 'supports', label: '支持', activeCls: 'border-emerald-700 bg-emerald-700 text-emerald-50' },
  { value: 'contradicts', label: '反驳', activeCls: 'border-rose-700 bg-rose-700 text-rose-50' },
  { value: 'derives', label: '衍生', activeCls: 'border-indigo-700 bg-indigo-700 text-indigo-50' },
  { value: 'relates', label: '关联', activeCls: 'border-amber-700 bg-amber-700 text-amber-50' },
];

export type BatchLinkPopoverProps = {
  selectedNodes: BoardNode[];
  relation: EdgeRelation;
  onRelationChange: (r: EdgeRelation) => void;
  effectiveMode: BatchLinkMode;
  onModeChange: (m: BatchLinkMode) => void;
  onFlipDirection: () => void;
  effectiveAnchorId: string;
  onAnchorChange: (id: string) => void;
  label: string;
  onLabelChange: (v: string) => void;
  toCreateCount: number;
  duplicateCount: number;
  busy: boolean;
  onSubmit: () => void;
  onClose: () => void;
};

export function BatchLinkPopover({
  selectedNodes,
  relation,
  onRelationChange,
  effectiveMode,
  onModeChange,
  onFlipDirection,
  effectiveAnchorId,
  onAnchorChange,
  label,
  onLabelChange,
  toCreateCount,
  duplicateCount,
  busy,
  onSubmit,
  onClose,
}: BatchLinkPopoverProps) {
  return (
    <div className="absolute bottom-full left-1/2 mb-2 w-[min(560px,94vw)] -translate-x-1/2 rounded-xl border border-stone-300/95 bg-[#fcfaf5]/98 p-3 text-[11.5px] shadow-2xl backdrop-blur-md dark:border-stone-700 dark:bg-[#1e1a16]/98">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-stone-800 dark:text-stone-100">
          <Link2 size={13} className="text-[#9a4419] dark:text-amber-400" />
          <span>批量建立关系边（已选 {selectedNodes.length} 张）</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-0.5 text-stone-500 hover:bg-stone-200/80 hover:text-stone-900 dark:text-stone-400 dark:hover:bg-stone-800"
          title="关闭批量连线面板"
        >
          <X size={13} />
        </button>
      </div>

      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <span className="text-[11px] text-stone-500 dark:text-stone-400">关系：</span>
          {BATCH_LINK_RELATIONS.map((rel) => (
            <button
              key={rel.value}
              type="button"
              onClick={() => onRelationChange(rel.value)}
              className={cn(
                'rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors',
                relation === rel.value
                  ? rel.activeCls
                  : 'border-stone-300/80 bg-white/85 text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-900/70 dark:text-stone-300'
              )}
            >
              {rel.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1">
          <span className="text-[11px] text-stone-500 dark:text-stone-400">方式：</span>
          {([
            { id: 'to_target', label: '汇入目标卡', show: true },
            { id: 'from_source', label: '自源卡发出', show: true },
            { id: 'chain', label: '顺序串联', show: selectedNodes.length >= 3 },
            { id: 'pairwise', label: '两两关联', show: selectedNodes.length >= 3 && selectedNodes.length <= 10 },
          ] as const)
            .filter((m) => m.show)
            .map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => onModeChange(m.id)}
                className={cn(
                  'rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium transition-colors',
                  effectiveMode === m.id
                    ? 'border-[#9a4419] bg-[#9a4419]/12 text-[#9a4419] dark:border-amber-500/70 dark:bg-amber-950/50 dark:text-amber-200'
                    : 'border-stone-300/80 bg-white/80 text-stone-600 hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-900/60 dark:text-stone-300'
                )}
              >
                {m.label}
              </button>
            ))}
        </div>
      </div>

      {(effectiveMode === 'to_target' || effectiveMode === 'from_source') && (
        <div className="mb-2 flex items-center gap-1.5">
          <span className="shrink-0 text-[11px] text-stone-600 dark:text-stone-300">
            {effectiveMode === 'to_target' ? '目标卡片（其余 → 此卡）：' : '源头卡片（此卡 → 其余）：'}
          </span>
          <select
            value={effectiveAnchorId}
            onChange={(e) => onAnchorChange(e.target.value)}
            className="h-7 min-w-0 flex-1 rounded-md border border-stone-300/90 bg-white/90 px-2 text-[11.5px] text-stone-800 outline-none focus:border-amber-600/80 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100"
          >
            {selectedNodes.map((n) => (
              <option key={n.id} value={n.id}>
                [{NODE_KIND_LABEL[n.kind]}] {n.title}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={onFlipDirection}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-stone-300/80 bg-white/85 px-2 text-[11px] text-stone-600 hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300"
            title="反转连线方向"
          >
            <ArrowLeftRight size={11.5} />
            反转
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <input
          type="text"
          value={label}
          onChange={(e) => onLabelChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onSubmit();
            }
          }}
          maxLength={40}
          placeholder="连线标签说明（可选，最多 40 字）…"
          className="h-7 min-w-[160px] flex-1 rounded-md border border-stone-300/90 bg-white/90 px-2 text-[11.5px] text-stone-800 outline-none placeholder:text-stone-400 focus:border-amber-600/80 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100"
        />
        <span className="text-[11px] tabular-nums text-stone-500 dark:text-stone-400">
          {toCreateCount > 0
            ? `将新建 ${toCreateCount} 条${duplicateCount > 0 ? `（跳过 ${duplicateCount} 条已存在）` : ''}`
            : `所选 ${duplicateCount} 条关系均已存在`}
        </span>
        <Button
          size="sm"
          disabled={busy || toCreateCount === 0}
          onClick={onSubmit}
          className="h-7 gap-1 bg-[#9a4419] px-2.5 text-[11.5px] text-amber-50 hover:bg-[#823814]"
        >
          {busy ? <Loader2 size={11.5} className="animate-spin" /> : <Link2 size={11.5} />}
          确认连线
        </Button>
      </div>
    </div>
  );
}
