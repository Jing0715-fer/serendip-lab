'use client';

// canvas-toolbar.tsx — 证据墙顶部工具栏：视图统计 / 类型快捷筛选 / 搜索 / 星标 / 标签 / 矛盾 / 主干 / 同源去重 / 引文核验 / 多选与新建
import {
  AlertTriangle,
  CheckSquare,
  CopyCheck,
  Eye,
  EyeOff,
  FileUp,
  GitBranch,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  Library,
  Loader2,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Star,
  TableProperties,
  Tag,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { NODE_KIND_LABEL, type NodeKind } from '@/lib/types';
import type { BoardLayoutMode } from '@/components/canvas/board-layout';
import type { EvidenceViewMode } from './evidence-outline-view';

const FILTER_KINDS: NodeKind[] = ['question', 'hypothesis', 'evidence', 'insight', 'source', 'gap'];

export type CanvasToolbarProps = {
  viewMode: EvidenceViewMode;
  onViewModeChange: (mode: EvidenceViewMode) => void;
  totalNodesCount: number;
  totalEdgesCount: number;
  displayNodesCount: number;
  displayEdgesCount: number;
  hasSubFilter: boolean;
  contradictionsOnly: boolean;
  backboneOnly: boolean;
  onResetFilters: () => void;
  activeKind: NodeKind | null;
  activeDupKey: string | null;
  kindCounts: Partial<Record<NodeKind, number>>;
  onSelectKind: (kind: NodeKind | null) => void;
  searchQuery: string;
  onSearchQueryChange: (q: string) => void;
  starredCount: number;
  starredOnly: boolean;
  onToggleStarredOnly: () => void;
  tagStatsCount: number;
  activeTagsCount: number;
  tagPanelOpen: boolean;
  onToggleTagPanel: () => void;
  conflictsCoreCount: number;
  conflictsClusterCount: number;
  onToggleContradictions: () => void;
  onToggleBackbone: () => void;
  dupGroupsCount: number;
  dedupPanelOpen: boolean;
  onToggleDedupPanel: () => void;
  unverifiedNodesCount: number;
  unverifiedCountInBase: number;
  unverifiedOnly: boolean;
  onToggleUnverifiedOnly: () => void;
  verifyingRefs: boolean;
  onVerifyUnverifiedRefs: () => void;
  focusEdgesOnly: boolean;
  onToggleFocusEdgesOnly: () => void;
  showAllLabels: boolean;
  onToggleShowAllLabels: () => void;
  layoutMode: BoardLayoutMode;
  onRelayout: () => void;
  onCausalLayout: () => void;
  selectMode: boolean;
  selectedCount: number;
  onToggleSelectMode: () => void;
  onOpenHealthCheck: () => void;
  onOpenKnowledge: () => void;
  onOpenLocalImport: () => void;
  onOpenAddClue: () => void;
};

export function CanvasToolbar({
  viewMode,
  onViewModeChange,
  totalNodesCount,
  totalEdgesCount,
  displayNodesCount,
  displayEdgesCount,
  hasSubFilter,
  contradictionsOnly,
  backboneOnly,
  onResetFilters,
  activeKind,
  activeDupKey,
  kindCounts,
  onSelectKind,
  searchQuery,
  onSearchQueryChange,
  starredCount,
  starredOnly,
  onToggleStarredOnly,
  tagStatsCount,
  activeTagsCount,
  tagPanelOpen,
  onToggleTagPanel,
  conflictsCoreCount,
  conflictsClusterCount,
  onToggleContradictions,
  onToggleBackbone,
  dupGroupsCount,
  dedupPanelOpen,
  onToggleDedupPanel,
  unverifiedNodesCount,
  unverifiedCountInBase,
  unverifiedOnly,
  onToggleUnverifiedOnly,
  verifyingRefs,
  onVerifyUnverifiedRefs,
  focusEdgesOnly,
  onToggleFocusEdgesOnly,
  showAllLabels,
  onToggleShowAllLabels,
  layoutMode,
  onRelayout,
  onCausalLayout,
  selectMode,
  selectedCount,
  onToggleSelectMode,
  onOpenHealthCheck,
  onOpenKnowledge,
  onOpenLocalImport,
  onOpenAddClue,
}: CanvasToolbarProps) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-stone-300/60 bg-[#f8f5ef]/90 px-3 py-1.5 dark:border-stone-800 dark:bg-[#171411]/90">
      {/* 画布 / 表格大纲 视图切换 */}
      <div
        className="inline-flex items-center rounded-md border border-stone-300/90 bg-white/85 p-0.5 text-[11.5px] shadow-2xs dark:border-stone-700 dark:bg-stone-800/80"
        role="tablist"
        aria-label="证据墙视图模式"
      >
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === 'canvas'}
          onClick={() => onViewModeChange('canvas')}
          className={cn(
            'inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors',
            viewMode === 'canvas'
              ? 'bg-[#9a4419] text-amber-50 shadow-2xs'
              : 'text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-stone-100'
          )}
          title="自由软木板画布视图"
        >
          <LayoutDashboard size={12} />
          <span>画布</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === 'outline'}
          onClick={() => onViewModeChange('outline')}
          className={cn(
            'inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors',
            viewMode === 'outline'
              ? 'bg-[#9a4419] text-amber-50 shadow-2xs'
              : 'text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-stone-100'
          )}
          title="按层级分组、排序筛选与快速定位的表格大纲视图（适合大案卷浏览）"
        >
          <TableProperties size={12} />
          <span>表格大纲</span>
        </button>
      </div>

      <span className="flex items-center gap-1.5 text-[11.5px] font-medium tabular-nums text-stone-600 dark:text-stone-300">
        {hasSubFilter ? (
          <>
            筛选 <strong className="text-emerald-700 dark:text-emerald-400">{displayNodesCount}</strong>/{totalNodesCount} 卡片 · {displayEdgesCount} 线索
          </>
        ) : contradictionsOnly ? (
          <>
            矛盾 <strong className="text-rose-700 dark:text-rose-400">{displayNodesCount}</strong>/{totalNodesCount} 卡片 · {displayEdgesCount} 线索
          </>
        ) : backboneOnly ? (
          <>
            主干 <strong className="text-[#9a4419] dark:text-amber-300">{displayNodesCount}</strong>/{totalNodesCount} 卡片 · {displayEdgesCount} 线索
          </>
        ) : (
          <>
            {totalNodesCount} 卡片 · {totalEdgesCount} 线索
          </>
        )}
        {hasSubFilter && (
          <button
            type="button"
            onClick={onResetFilters}
            className="rounded bg-stone-200/80 px-1.5 py-0.5 text-[10.5px] text-stone-600 transition-colors hover:bg-stone-300/80 hover:text-stone-900 dark:bg-stone-800 dark:text-stone-300"
            title="重置所有筛选条件"
          >
            重置
          </button>
        )}
      </span>

      {totalNodesCount > 0 && (
        <div className="hidden items-center gap-1 xl:flex">
          <span className="mx-1 h-3.5 w-px bg-stone-300/80 dark:bg-stone-700" />
          <button
            type="button"
            onClick={() => onSelectKind(null)}
            className={cn(
              'rounded-full px-2 py-0.5 text-[11px] transition-colors',
              activeKind === null && !activeDupKey
                ? 'bg-stone-800 text-stone-50 dark:bg-stone-200 dark:text-stone-900'
                : 'text-stone-500 hover:bg-stone-200/70 hover:text-stone-800 dark:text-stone-400 dark:hover:bg-stone-800'
            )}
          >
            全部
          </button>
          {FILTER_KINDS.filter((k) => (kindCounts[k] ?? 0) > 0).map((k) => {
            const selected = activeKind === k && !activeDupKey;
            return (
              <button
                key={k}
                type="button"
                onClick={() => onSelectKind(selected ? null : k)}
                className={cn(
                  'rounded-full px-2 py-0.5 text-[11px] transition-colors',
                  selected
                    ? 'bg-[#9a4419] text-amber-50 shadow-xs'
                    : 'text-stone-600 hover:bg-stone-200/70 hover:text-stone-900 dark:text-stone-400 dark:hover:bg-stone-800'
                )}
              >
                {NODE_KIND_LABEL[k]}
                <span className="ml-1 opacity-70">{kindCounts[k]}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        {/* 实时关键词 / PMID 搜索框 */}
        {totalNodesCount > 0 && (
          <div className="relative flex items-center">
            <Search size={12} className="pointer-events-none absolute left-2 text-stone-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchQueryChange(e.target.value)}
              placeholder="搜标题/PMID/标签…"
              className="h-7 w-[148px] rounded-md border border-stone-300/90 bg-white/85 pl-6.5 pr-6 text-[11.5px] text-stone-700 outline-none transition-all placeholder:text-stone-400 focus:w-[190px] focus:border-amber-600/70 dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchQueryChange('')}
                className="absolute right-1.5 rounded p-0.5 text-stone-400 hover:text-stone-700"
                title="清空搜索"
              >
                <X size={11} />
              </button>
            )}
          </div>
        )}

        {/* 仅看星标收藏 */}
        {(starredCount > 0 || starredOnly) && (
          <Button
            size="sm"
            variant="outline"
            className={cn(
              'h-7 gap-1 text-[12px]',
              starredOnly
                ? 'border-amber-600 bg-amber-600 text-amber-50 hover:bg-amber-700 hover:text-amber-50'
                : 'border-amber-400/80 bg-amber-50/75 text-amber-950 hover:bg-amber-100/80 dark:border-amber-700/70 dark:bg-amber-950/30 dark:text-amber-200'
            )}
            onClick={onToggleStarredOnly}
            title="仅显示已加星标收藏的重点卡片"
          >
            <Star size={12} className={starredOnly ? 'fill-current' : 'fill-amber-500 text-amber-600'} />
            <span className="hidden sm:inline">星标</span>
            <span
              className={cn(
                'rounded-full px-1.5 text-[10px] font-semibold tabular-nums',
                starredOnly ? 'bg-amber-50/20 text-amber-50' : 'bg-amber-700/15 text-amber-900 dark:text-amber-200'
              )}
            >
              {starredCount}
            </span>
          </Button>
        )}

        {/* 自定义标签快速筛选 */}
        {(tagStatsCount > 0 || activeTagsCount > 0) && (
          <Button
            size="sm"
            variant="outline"
            className={cn(
              'h-7 gap-1 text-[12px]',
              tagPanelOpen || activeTagsCount > 0
                ? 'border-emerald-700 bg-emerald-700 text-emerald-50 hover:bg-emerald-800 hover:text-emerald-50'
                : 'border-stone-300/90 bg-white/80 text-stone-700 hover:bg-white dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200'
            )}
            onClick={onToggleTagPanel}
            title="展开按自定义标签快速筛选证据卡片"
          >
            <Tag size={12} />
            <span className="hidden sm:inline">标签筛选</span>
            <span
              className={cn(
                'rounded-full px-1.5 text-[10px] font-semibold tabular-nums',
                tagPanelOpen || activeTagsCount > 0
                  ? 'bg-emerald-50/20 text-emerald-50'
                  : 'bg-stone-200/80 text-stone-700 dark:bg-stone-700 dark:text-stone-200'
              )}
            >
              {activeTagsCount > 0 ? activeTagsCount : tagStatsCount}
            </span>
          </Button>
        )}

        {/* 矛盾子图聚焦视图 */}
        {conflictsCoreCount > 0 && (
          <Button
            size="sm"
            variant="outline"
            className={cn(
              'h-7 gap-1 text-[12px]',
              contradictionsOnly
                ? 'border-rose-700 bg-rose-700 text-rose-50 hover:bg-rose-800 hover:text-rose-50'
                : 'border-rose-300/80 bg-rose-50/70 text-rose-900 hover:bg-rose-100/80 dark:border-rose-800/70 dark:bg-rose-950/30 dark:text-rose-300'
            )}
            onClick={onToggleContradictions}
            title="进入矛盾子图聚焦视图：按冲突簇高亮定位反驳边、争议假说及 1-hop 上下文"
          >
            <AlertTriangle size={12} />
            <span>矛盾聚焦</span>
            <span
              className={cn(
                'rounded-full px-1.5 text-[10px] font-semibold tabular-nums',
                contradictionsOnly ? 'bg-rose-50/20 text-rose-50' : 'bg-rose-700/15 text-rose-800 dark:text-rose-200'
              )}
            >
              {conflictsClusterCount > 0 ? `${conflictsClusterCount}簇` : conflictsCoreCount}
            </span>
          </Button>
        )}

        {/* 仅看主干视图 */}
        {totalNodesCount > 12 && (
          <Button
            size="sm"
            variant="outline"
            className={cn(
              'h-7 gap-1 border-stone-300/90 text-[12px] dark:border-stone-700',
              backboneOnly
                ? 'border-[#9a4419]/60 bg-[#9a4419] text-amber-50 hover:bg-[#823814] hover:text-amber-50'
                : 'bg-white/80 text-stone-700 hover:bg-white dark:bg-stone-800/80 dark:text-stone-200'
            )}
            onClick={onToggleBackbone}
            title="折叠外围细枝末节，仅保留核心问题、洞见、待查缺口、星标重点及高关联核心假说/证据"
          >
            <GitBranch size={12.5} />
            <span>{backboneOnly ? '显示全部' : '仅看主干'}</span>
          </Button>
        )}

        {/* 同 PMID 去重提示 */}
        {dupGroupsCount > 0 && (
          <Button
            size="sm"
            variant="outline"
            className={cn(
              'h-7 gap-1 text-[12px]',
              dedupPanelOpen || activeDupKey
                ? 'border-amber-600 bg-amber-100 text-amber-950 hover:bg-amber-200/80 dark:border-amber-600 dark:bg-amber-950/60 dark:text-amber-200'
                : 'border-amber-400/80 bg-amber-50/90 text-amber-900 hover:bg-amber-100/80 dark:border-amber-700/70 dark:bg-amber-950/30 dark:text-amber-300'
            )}
            onClick={onToggleDedupPanel}
            title="检测同一 PMID / PMC / DOI 被多张卡片重复引用的情况"
          >
            <CopyCheck size={12.5} />
            <span>同源重复</span>
            <span className="rounded-full bg-amber-700/15 px-1.5 text-[10.5px] font-semibold tabular-nums">
              {dupGroupsCount}
            </span>
          </Button>
        )}

        {/* 仅看待查引文筛选 */}
        {(unverifiedNodesCount > 0 || unverifiedOnly) && (
          <Button
            size="sm"
            variant="outline"
            className={cn(
              'h-7 gap-1 text-[12px]',
              unverifiedOnly
                ? 'border-amber-700 bg-amber-700 text-amber-50 hover:bg-amber-800 hover:text-amber-50'
                : 'border-amber-400/80 bg-amber-50/80 text-amber-950 hover:bg-amber-100/90 dark:border-amber-700/70 dark:bg-amber-950/30 dark:text-amber-200'
            )}
            onClick={onToggleUnverifiedOnly}
            title="仅显示带 unverified-ref 标记、尚未通过引文核验的卡片"
          >
            <ShieldAlert size={12.5} />
            <span>仅看待查引文</span>
            <span
              className={cn(
                'rounded-full px-1.5 text-[10px] font-semibold tabular-nums',
                unverifiedOnly ? 'bg-amber-50/20 text-amber-50' : 'bg-amber-700/15 text-amber-900 dark:text-amber-200'
              )}
            >
              {unverifiedCountInBase}
            </span>
          </Button>
        )}

        {/* 一键核验待查引文 */}
        {unverifiedNodesCount > 0 && (
          <Button
            size="sm"
            variant="outline"
            disabled={verifyingRefs}
            className="h-7 gap-1 border-amber-400/80 bg-amber-50/90 text-[12px] text-amber-900 hover:bg-amber-100/90 dark:border-amber-700/70 dark:bg-amber-950/35 dark:text-amber-200"
            onClick={onVerifyUnverifiedRefs}
            title="自动查询 PubMed / PMC / OpenAlex / RCSB / UniProt 核验带 unverified-ref 标记的卡片引文"
          >
            {verifyingRefs ? <Loader2 size={12} className="animate-spin" /> : <ShieldCheck size={12.5} />}
            <span>核验引文</span>
            <span className="rounded-full bg-amber-700/15 px-1.5 text-[10px] font-semibold tabular-nums">
              {unverifiedNodesCount}
            </span>
          </Button>
        )}

        {viewMode === 'canvas' && displayEdgesCount > 0 && (
          <>
            <Button
              size="sm"
              variant="outline"
              className={cn(
                'h-7 gap-1 border-stone-300/90 text-[12px] dark:border-stone-700',
                focusEdgesOnly
                  ? 'border-sky-600/60 bg-sky-100/85 text-sky-950 hover:bg-sky-100 dark:border-sky-700 dark:bg-sky-950/60 dark:text-sky-200'
                  : 'bg-white/80 text-stone-600 hover:bg-white dark:bg-stone-800/80 dark:text-stone-300'
              )}
              onClick={onToggleFocusEdgesOnly}
              title="焦点连线模式：默认隐去非焦点连线以消除画布蜘蛛网，悬停或选中任意卡片时立即清晰高亮其关联红绳"
            >
              {focusEdgesOnly ? <EyeOff size={12} /> : <Eye size={12} />}
              <span className="hidden sm:inline">{focusEdgesOnly ? '焦点连线' : '全部连线'}</span>
            </Button>
            <Button
              size="sm"
              variant="outline"
              className={cn(
                'h-7 gap-1 border-stone-300/90 text-[12px] dark:border-stone-700',
                showAllLabels
                  ? 'border-amber-700/50 bg-amber-100/80 text-amber-950 hover:bg-amber-100 dark:bg-amber-950/50 dark:text-amber-200'
                  : 'bg-white/80 text-stone-600 hover:bg-white dark:bg-stone-800/80 dark:text-stone-300'
              )}
              onClick={onToggleShowAllLabels}
              title="默认悬停卡片时显示关联标签；点击可常显全部连线标签"
            >
              <Tag size={12} />
              <span className="hidden sm:inline">{showAllLabels ? '隐藏标签' : '连线标签'}</span>
            </Button>
          </>
        )}
        {viewMode === 'canvas' && displayNodesCount > 1 && (
          <>
            <Button
              size="sm"
              variant="outline"
              className={cn(
                'h-7 gap-1 text-[12px]',
                layoutMode === 'causal'
                  ? 'border-amber-700/70 bg-amber-100/90 text-amber-950 hover:bg-amber-100 dark:border-amber-600/70 dark:bg-amber-950/60 dark:text-amber-200'
                  : 'border-stone-300/90 bg-white/80 text-stone-700 hover:bg-white dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200'
              )}
              onClick={onCausalLayout}
              title="按「问题 → 假说/洞见 → 证据 → 文献源」因果层级自动排布并保存坐标"
            >
              <Layers size={13} />
              <span className="hidden md:inline">因果分层</span>
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1 border-stone-300/90 bg-white/80 text-[12px] text-stone-700 hover:bg-white dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200"
              onClick={onRelayout}
              title="按防重叠均衡多列自动整理卡片位置"
            >
              <LayoutGrid size={13} />
              <span className="hidden md:inline">整理排版</span>
            </Button>
          </>
        )}
        {totalNodesCount > 0 && (
          <Button
            size="sm"
            variant="outline"
            className="h-7 gap-1 border-emerald-400/70 bg-emerald-50/75 text-[12px] text-emerald-900 hover:bg-emerald-100/80 dark:border-emerald-800 dark:bg-emerald-950/35 dark:text-emerald-300"
            onClick={onOpenHealthCheck}
            title="证据墙一键体检：核查缺失出处、异常边、重复引用、PubMed/CrossRef 撤稿预警与缺失元数据补全"
          >
            <ShieldCheck size={12.5} />
            <span className="hidden sm:inline">一键体检</span>
          </Button>
        )}
        {displayNodesCount > 0 && (
          <Button
            size="sm"
            variant="outline"
            className={cn(
              'h-7 gap-1 text-[12px]',
              selectMode
                ? 'border-[#9a4419] bg-[#9a4419] text-amber-50 hover:bg-[#823814] hover:text-amber-50'
                : 'border-stone-300/90 bg-white/80 text-stone-700 hover:bg-white dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200'
            )}
            onClick={onToggleSelectMode}
            title="开启多选模式：支持批量收藏、批量打标签与批量删除"
          >
            <CheckSquare size={12.5} />
            <span className="hidden sm:inline">{selectMode ? '退出多选' : '多选'}</span>
            {selectMode && selectedCount > 0 && (
              <span className="rounded-full bg-amber-50/20 px-1.5 text-[10px] font-semibold tabular-nums">
                {selectedCount}
              </span>
            )}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          className="h-7 gap-1 border-stone-300/90 bg-white/80 text-[12px] text-stone-700 hover:bg-white dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200"
          onClick={onOpenKnowledge}
          title="从历史会话中搜索收藏卡片或高置信度结论并一键引入当前证据墙"
        >
          <Library size={12.5} />
          <span className="hidden sm:inline">跨会话库</span>
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-7 gap-1 border-emerald-300/90 bg-emerald-50/80 text-[12px] text-emerald-800 hover:bg-emerald-100/80 dark:border-emerald-800/80 dark:bg-emerald-950/50 dark:text-emerald-200 dark:hover:bg-emerald-950"
          onClick={onOpenLocalImport}
          title="上传或拖入本地 PDF / CSV / TSV 实验数据，自动提取核心发现、数值与实体编号并一键入墙"
        >
          <FileUp size={12.5} />
          <span className="hidden sm:inline">导入文件</span>
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-7 gap-1 border-stone-300/90 bg-white/80 text-[12px] text-stone-700 hover:bg-white dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200"
          onClick={onOpenAddClue}
          title="手动新建证据卡片"
        >
          <Plus size={13} />
          新建卡片
        </Button>
      </div>
    </div>
  );
}
