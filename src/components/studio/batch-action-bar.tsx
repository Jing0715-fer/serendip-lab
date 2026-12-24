'use client';

// batch-action-bar.tsx — 证据墙多选模式底部悬浮批量操作条
import {
  BookMarked,
  CheckSquare,
  Columns3,
  Compass,
  FileText,
  Flame,
  GitMerge,
  Link2,
  Loader2,
  Star,
  StarOff,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { BoardNode, EdgeRelation } from '@/lib/types';
import { BatchLinkPopover, type BatchLinkMode } from './batch-link-popover';

export type BatchActionBarProps = {
  selectedCount: number;
  displayNodesCount: number;
  selectedNodes: BoardNode[];
  hasSession: boolean;
  batchBusy: boolean;
  batchTagInput: string;
  onBatchTagInputChange: (v: string) => void;
  onSelectAllVisible: () => void;
  onInvertSelection: () => void;
  onClearSelection: () => void;
  onBatchStar: (starred: boolean) => void;
  onBatchAddTags: () => void;
  onBatchRemoveTags: () => void;
  onDeepDiveSelected: () => void;
  onCriticSelected: () => void;
  onOpenCompare: () => void;
  batchLinkOpen: boolean;
  onToggleBatchLink: () => void;
  onCloseBatchLink: () => void;
  batchLinkRelation: EdgeRelation;
  onBatchLinkRelationChange: (r: EdgeRelation) => void;
  effectiveLinkMode: BatchLinkMode;
  onBatchLinkModeChange: (m: BatchLinkMode) => void;
  onFlipLinkDirection: () => void;
  effectiveAnchorId: string;
  onAnchorChange: (id: string) => void;
  batchLinkLabel: string;
  onBatchLinkLabelChange: (v: string) => void;
  plannedCreateCount: number;
  plannedDuplicateCount: number;
  onSubmitBatchEdges: () => void;
  onBatchMerge: () => void;
  onExportBrief: () => void;
  onExportCitations: (format: 'ris' | 'bibtex') => void;
  onBatchDelete: () => void;
  onExitSelectMode: () => void;
};

export function BatchActionBar({
  selectedCount,
  displayNodesCount,
  selectedNodes,
  hasSession,
  batchBusy,
  batchTagInput,
  onBatchTagInputChange,
  onSelectAllVisible,
  onInvertSelection,
  onClearSelection,
  onBatchStar,
  onBatchAddTags,
  onBatchRemoveTags,
  onDeepDiveSelected,
  onCriticSelected,
  onOpenCompare,
  batchLinkOpen,
  onToggleBatchLink,
  onCloseBatchLink,
  batchLinkRelation,
  onBatchLinkRelationChange,
  effectiveLinkMode,
  onBatchLinkModeChange,
  onFlipLinkDirection,
  effectiveAnchorId,
  onAnchorChange,
  batchLinkLabel,
  onBatchLinkLabelChange,
  plannedCreateCount,
  plannedDuplicateCount,
  onSubmitBatchEdges,
  onBatchMerge,
  onExportBrief,
  onExportCitations,
  onBatchDelete,
  onExitSelectMode,
}: BatchActionBarProps) {
  return (
    <div className="pointer-events-auto absolute bottom-4 left-1/2 z-30 flex max-w-[96%] -translate-x-1/2 flex-wrap items-center gap-1.5 rounded-xl border border-stone-300/90 bg-[#fcfaf5]/95 px-3 py-2 text-[12px] shadow-xl backdrop-blur-md dark:border-stone-700 dark:bg-[#1e1a16]/95">
      <span className="flex items-center gap-1 font-medium tabular-nums text-stone-800 dark:text-stone-100">
        <CheckSquare size={13.5} className="text-[#9a4419] dark:text-amber-400" />
        已选 <strong className="text-[#9a4419] dark:text-amber-300">{selectedCount}</strong>/{displayNodesCount}
      </span>

      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={onSelectAllVisible}
          className="rounded px-1.5 py-0.5 text-[11px] text-stone-600 transition-colors hover:bg-stone-200/80 hover:text-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
        >
          全选当前视图
        </button>
        <button
          type="button"
          onClick={onInvertSelection}
          className="rounded px-1.5 py-0.5 text-[11px] text-stone-600 transition-colors hover:bg-stone-200/80 hover:text-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
        >
          反选
        </button>
        {selectedCount > 0 && (
          <button
            type="button"
            onClick={onClearSelection}
            className="rounded px-1.5 py-0.5 text-[11px] text-stone-500 transition-colors hover:bg-stone-200/80 hover:text-stone-900 dark:text-stone-400 dark:hover:bg-stone-800"
          >
            清空
          </button>
        )}
      </div>

      <span className="mx-0.5 h-4 w-px bg-stone-300/80 dark:bg-stone-700" />

      <Button
        size="sm"
        variant="outline"
        disabled={selectedCount === 0 || batchBusy}
        onClick={() => onBatchStar(true)}
        className="h-7 gap-1 border-amber-400/80 bg-amber-50/90 px-2 text-[11.5px] text-amber-950 hover:bg-amber-100 dark:border-amber-700/70 dark:bg-amber-950/40 dark:text-amber-200"
        title="将选中卡片批量加入星标收藏"
      >
        <Star size={12} className="fill-amber-500 text-amber-600" />
        收藏
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={selectedCount === 0 || batchBusy}
        onClick={() => onBatchStar(false)}
        className="h-7 gap-1 border-stone-300/90 bg-white/85 px-2 text-[11.5px] text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200"
        title="取消选中卡片的星标收藏"
      >
        <StarOff size={12} />
        取消收藏
      </Button>

      <div className="flex items-center gap-1">
        <input
          type="text"
          value={batchTagInput}
          onChange={(e) => onBatchTagInputChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onBatchAddTags();
            }
          }}
          disabled={selectedCount === 0 || batchBusy}
          placeholder="输入标签(逗号分隔)…"
          className="h-7 w-[136px] rounded-md border border-stone-300/90 bg-white/90 px-2 text-[11.5px] text-stone-800 outline-none placeholder:text-stone-400 focus:border-amber-600/80 disabled:opacity-50 dark:border-stone-700 dark:bg-stone-900/90 dark:text-stone-100"
        />
        <Button
          size="sm"
          variant="outline"
          disabled={selectedCount === 0 || !batchTagInput.trim() || batchBusy}
          onClick={onBatchAddTags}
          className="h-7 gap-1 border-emerald-600/60 bg-emerald-50/90 px-2 text-[11.5px] text-emerald-900 hover:bg-emerald-100 dark:border-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-200"
          title="为选中卡片批量添加输入的标签"
        >
          {batchBusy ? <Loader2 size={11.5} className="animate-spin" /> : <Tag size={11.5} />}
          打标签
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={selectedCount === 0 || !batchTagInput.trim() || batchBusy}
          onClick={onBatchRemoveTags}
          className="h-7 gap-1 border-stone-300/90 bg-white/85 px-2 text-[11.5px] text-stone-700 hover:bg-rose-50 hover:text-rose-800 dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200"
          title="从选中卡片中批量移除输入的标签"
        >
          <X size={11.5} />
          移标签
        </Button>
      </div>

      <span className="mx-0.5 h-4 w-px bg-stone-300/80 dark:bg-stone-700" />

      {batchLinkOpen && selectedNodes.length >= 2 && (
        <BatchLinkPopover
          selectedNodes={selectedNodes}
          relation={batchLinkRelation}
          onRelationChange={onBatchLinkRelationChange}
          effectiveMode={effectiveLinkMode}
          onModeChange={onBatchLinkModeChange}
          onFlipDirection={onFlipLinkDirection}
          effectiveAnchorId={effectiveAnchorId}
          onAnchorChange={onAnchorChange}
          label={batchLinkLabel}
          onLabelChange={onBatchLinkLabelChange}
          toCreateCount={plannedCreateCount}
          duplicateCount={plannedDuplicateCount}
          busy={batchBusy}
          onSubmit={onSubmitBatchEdges}
          onClose={onCloseBatchLink}
        />
      )}

      <Button
        size="sm"
        variant="outline"
        disabled={selectedCount === 0 || batchBusy || !hasSession}
        onClick={onDeepDiveSelected}
        className="h-7 gap-1 border-[#9a4419]/70 bg-[#9a4419] px-2 text-[11.5px] text-amber-50 hover:bg-[#823814] hover:text-amber-50"
        title="围绕当前选中的卡片追加 +20 步预算发起新一轮定向深挖"
      >
        <Compass size={12} />
        围绕选中深挖
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={selectedCount === 0 || batchBusy || !hasSession}
        onClick={onCriticSelected}
        className="h-7 gap-1 border-rose-500/80 bg-rose-50/95 px-2 text-[11.5px] text-rose-900 hover:bg-rose-100 dark:border-rose-700/80 dark:bg-rose-950/50 dark:text-rose-200"
        title="红队质疑（Critic Pass）：围绕选中卡片专门检索反面证据、阴性结果与方法学局限，自动建立 contradicts 边与 gap 卡片"
      >
        <Flame size={12} className="text-rose-600 dark:text-rose-400" />
        红队复核
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={selectedCount < 2 || batchBusy}
        onClick={onOpenCompare}
        className="h-7 gap-1 border-amber-500/70 bg-amber-50/90 px-2 text-[11.5px] text-amber-950 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/45 dark:text-amber-200"
        title="弹出横向对比矩阵（2–6 张卡片），支持查看卡间关系并一键复制 Markdown 表格"
      >
        <Columns3 size={12} />
        对比选中
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={selectedCount < 2 || batchBusy}
        onClick={onToggleBatchLink}
        className={cn(
          'h-7 gap-1 px-2 text-[11.5px]',
          batchLinkOpen
            ? 'border-indigo-700 bg-indigo-700 text-indigo-50 hover:bg-indigo-800 hover:text-indigo-50'
            : 'border-indigo-500/60 bg-indigo-50/90 text-indigo-900 hover:bg-indigo-100 dark:border-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-200'
        )}
        title="为已选中的 2 张及以上卡片一键批量建立支持/反驳/衍生/关联关系边"
      >
        <Link2 size={12} />
        批量连线
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={selectedCount < 2 || batchBusy}
        onClick={onBatchMerge}
        className="h-7 gap-1 border-emerald-600/60 bg-emerald-50/90 px-2 text-[11.5px] text-emerald-900 hover:bg-emerald-100 dark:border-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-200"
        title="将已选中的 2 张及以上卡片合并为 1 张综合卡，保留全部上下游连线"
      >
        <GitMerge size={12} />
        合并选中
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={selectedCount === 0 || batchBusy || !hasSession}
        onClick={onExportBrief}
        className="h-7 gap-1 border-stone-300/90 bg-white/85 px-2 text-[11.5px] text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200"
        title="仅导出当前选中卡片及其关联关系与引文目录为离线 HTML 简报"
      >
        <FileText size={12} />
        导出简报
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={selectedCount === 0 || batchBusy || !hasSession}
        onClick={() => onExportCitations('ris')}
        className="h-7 gap-1 border-stone-300/90 bg-white/85 px-2 text-[11.5px] text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200"
        title="仅提取并导出当前选中卡片的参考文献为 EndNote (.ris)"
      >
        <BookMarked size={12} />
        导出 RIS
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={selectedCount === 0 || batchBusy || !hasSession}
        onClick={() => onExportCitations('bibtex')}
        className="h-7 gap-1 border-stone-300/90 bg-white/85 px-2 text-[11.5px] text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200"
        title="仅提取并导出当前选中卡片的参考文献为 BibTeX (.bib)"
      >
        <BookMarked size={12} />
        导出 BibTeX
      </Button>

      <Button
        size="sm"
        variant="outline"
        disabled={selectedCount === 0 || batchBusy}
        onClick={onBatchDelete}
        className="h-7 gap-1 border-rose-400/80 bg-rose-50/90 px-2 text-[11.5px] text-rose-800 hover:bg-rose-100 dark:border-rose-800/80 dark:bg-rose-950/40 dark:text-rose-300"
      >
        <Trash2 size={12} />
        删除
      </Button>

      <span className="hidden text-[10.5px] text-stone-400 xl:inline dark:text-stone-500">
        Shift+框选 · Del 删除 · Esc 退出
      </span>

      <button
        type="button"
        onClick={onExitSelectMode}
        className="ml-0.5 rounded-md p-1 text-stone-500 transition-colors hover:bg-stone-200/80 hover:text-stone-900 dark:text-stone-400 dark:hover:bg-stone-800"
        title="退出多选模式 (Esc)"
      >
        <X size={13.5} />
      </button>
    </div>
  );
}
