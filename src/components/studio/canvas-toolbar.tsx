'use client';

// canvas-toolbar.tsx — 单行收口版证据墙工具栏：视图切换 / 搜索与聚焦菜单 / 静默体检异常胶囊 / 添加线索与画布工具
import {
  AlertTriangle,
  Check,
  CheckSquare,
  ChevronDown,
  CopyCheck,
  Eye,
  EyeOff,
  FileUp,
  Filter,
  GitBranch,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  Library,
  Loader2,
  MoreHorizontal,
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { NODE_KIND_LABEL, type NodeKind } from '@/lib/types';
import type { SilentBoardPulse } from '@/lib/silent-audit';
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
  silentPulse?: SilentBoardPulse;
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
  silentPulse,
  onOpenHealthCheck,
  onOpenKnowledge,
  onOpenLocalImport,
  onOpenAddClue,
}: CanvasToolbarProps) {
  const activeFocusCount =
    (starredOnly ? 1 : 0) +
    (contradictionsOnly ? 1 : 0) +
    (backboneOnly ? 1 : 0) +
    (unverifiedOnly ? 1 : 0) +
    (activeTagsCount > 0 ? 1 : 0) +
    (activeKind ? 1 : 0);

  const showAnomalyCapsule =
    totalNodesCount > 0 &&
    (Boolean(silentPulse?.needsAttention) ||
      verifyingRefs ||
      dedupPanelOpen ||
      Boolean(activeDupKey));

  const pulseTone =
    (silentPulse?.score ?? 100) < 75
      ? 'border-rose-400/80 bg-rose-50/90 text-rose-900 hover:bg-rose-100/90 dark:border-rose-800 dark:bg-rose-950/45 dark:text-rose-200'
      : 'border-amber-400/85 bg-amber-50/90 text-amber-950 hover:bg-amber-100/90 dark:border-amber-700/80 dark:bg-amber-950/45 dark:text-amber-200';

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-stone-300/60 bg-[#f8f5ef]/95 px-3 py-1.5 dark:border-stone-800 dark:bg-[#171411]/95">
      {/* 1. 视图切换与规模统计 */}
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
          title="按层级分组、排序筛选与快速定位的表格大纲视图"
        >
          <TableProperties size={12} />
          <span>大纲</span>
        </button>
      </div>

      <span className="flex items-center gap-1.5 text-[11.5px] font-medium tabular-nums text-stone-600 dark:text-stone-300">
        {hasSubFilter ? (
          <>
            筛选 <strong className="text-emerald-700 dark:text-emerald-400">{displayNodesCount}</strong>/{totalNodesCount} 卡
          </>
        ) : contradictionsOnly ? (
          <>
            矛盾 <strong className="text-rose-700 dark:text-rose-400">{displayNodesCount}</strong>/{totalNodesCount} 卡
          </>
        ) : backboneOnly ? (
          <>
            主干 <strong className="text-[#9a4419] dark:text-amber-300">{displayNodesCount}</strong>/{totalNodesCount} 卡
          </>
        ) : (
          <>
            {totalNodesCount} 卡 · {totalEdgesCount} 线索
          </>
        )}
        {(hasSubFilter || contradictionsOnly || backboneOnly) && (
          <button
            type="button"
            onClick={onResetFilters}
            className="rounded bg-stone-200/80 px-1.5 py-0.5 text-[10.5px] text-stone-600 transition-colors hover:bg-stone-300/80 hover:text-stone-900 dark:bg-stone-800 dark:text-stone-300"
            title="重置全部筛选与聚焦状态"
          >
            重置
          </button>
        )}
      </span>

      {/* 超宽屏保留类型快捷胶囊，小屏收口在「聚焦视图」菜单中 */}
      {totalNodesCount > 0 && (
        <div className="hidden items-center gap-1 2xl:flex">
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

      {/* 右侧核心操作组：搜索 + 聚焦视图 + 静默异常胶囊 + 添加线索 + 更多工具 */}
      <div className="ml-auto flex items-center gap-1.5">
        {/* 2. 搜索框 */}
        {totalNodesCount > 0 && (
          <div className="relative flex items-center">
            <Search size={12} className="pointer-events-none absolute left-2 text-stone-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchQueryChange(e.target.value)}
              placeholder="搜标题/PMID/残基…"
              className="h-7 w-[142px] rounded-md border border-stone-300/90 bg-white/85 pl-6.5 pr-6 text-[11.5px] text-stone-700 outline-none transition-all placeholder:text-stone-400 focus:w-[196px] focus:border-amber-600/70 dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200"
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

        {/* 2b. 智能聚焦菜单（收口 7 项筛选与显示开关） */}
        {totalNodesCount > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                className={cn(
                  'h-7 gap-1 text-[12px]',
                  activeFocusCount > 0
                    ? 'border-[#9a4419]/70 bg-[#9a4419] text-amber-50 hover:bg-[#823814] hover:text-amber-50'
                    : 'border-stone-300/90 bg-white/85 text-stone-700 hover:bg-white dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200'
                )}
                title="筛选与画布聚焦视图（星标 / 标签 / 矛盾 / 主干 / 焦点连线 / 类型）"
              >
                <Filter size={12} />
                <span>聚焦视图</span>
                {activeFocusCount > 0 && (
                  <span className="rounded-full bg-amber-50/20 px-1.5 text-[10px] font-semibold tabular-nums">
                    {activeFocusCount}
                  </span>
                )}
                <ChevronDown size={11} className="opacity-75" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel className="text-[11px] text-stone-500">
                子图聚焦与筛选
              </DropdownMenuLabel>
              {totalNodesCount > 12 && (
                <DropdownMenuItem onClick={onToggleBackbone} className="justify-between text-[12px]">
                  <span className="flex items-center gap-2">
                    <GitBranch size={13} className="text-[#9a4419]" />
                    仅看主干骨架
                  </span>
                  {backboneOnly && <Check size={13} className="text-emerald-600" />}
                </DropdownMenuItem>
              )}
              {conflictsCoreCount > 0 && (
                <DropdownMenuItem onClick={onToggleContradictions} className="justify-between text-[12px]">
                  <span className="flex items-center gap-2">
                    <AlertTriangle size={13} className="text-rose-600" />
                    矛盾聚焦
                    <span className="rounded bg-rose-100 px-1.5 py-0.2 text-[10px] font-semibold text-rose-700 dark:bg-rose-950 dark:text-rose-300">
                      {conflictsClusterCount > 0 ? `${conflictsClusterCount}簇` : conflictsCoreCount}
                    </span>
                  </span>
                  {contradictionsOnly && <Check size={13} className="text-emerald-600" />}
                </DropdownMenuItem>
              )}
              {(starredCount > 0 || starredOnly) && (
                <DropdownMenuItem onClick={onToggleStarredOnly} className="justify-between text-[12px]">
                  <span className="flex items-center gap-2">
                    <Star size={13} className="fill-amber-400 text-amber-500" />
                    仅看星标收藏 ({starredCount})
                  </span>
                  {starredOnly && <Check size={13} className="text-emerald-600" />}
                </DropdownMenuItem>
              )}
              {(tagStatsCount > 0 || activeTagsCount > 0) && (
                <DropdownMenuItem onClick={onToggleTagPanel} className="justify-between text-[12px]">
                  <span className="flex items-center gap-2">
                    <Tag size={13} className="text-emerald-600" />
                    标签筛选栏 ({activeTagsCount > 0 ? `已选 ${activeTagsCount}` : tagStatsCount})
                  </span>
                  {(tagPanelOpen || activeTagsCount > 0) && <Check size={13} className="text-emerald-600" />}
                </DropdownMenuItem>
              )}
              {(unverifiedNodesCount > 0 || unverifiedOnly) && (
                <DropdownMenuItem onClick={onToggleUnverifiedOnly} className="justify-between text-[12px]">
                  <span className="flex items-center gap-2">
                    <ShieldAlert size={13} className="text-amber-600" />
                    仅看待查引文 ({unverifiedCountInBase})
                  </span>
                  {unverifiedOnly && <Check size={13} className="text-emerald-600" />}
                </DropdownMenuItem>
              )}

              {viewMode === 'canvas' && displayEdgesCount > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-[11px] text-stone-500">
                    画布连线显示
                  </DropdownMenuLabel>
                  <DropdownMenuItem onClick={onToggleFocusEdgesOnly} className="justify-between text-[12px]">
                    <span className="flex items-center gap-2">
                      {focusEdgesOnly ? <EyeOff size={13} className="text-sky-600" /> : <Eye size={13} />}
                      焦点连线降噪
                    </span>
                    {focusEdgesOnly && <Check size={13} className="text-emerald-600" />}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={onToggleShowAllLabels} className="justify-between text-[12px]">
                    <span className="flex items-center gap-2">
                      <Tag size={13} className="text-amber-700" />
                      常显全部连线标签
                    </span>
                    {showAllLabels && <Check size={13} className="text-emerald-600" />}
                  </DropdownMenuItem>
                </>
              )}

              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-[11px] text-stone-500">
                按卡片类型筛选
              </DropdownMenuLabel>
              <DropdownMenuItem onClick={() => onSelectKind(null)} className="justify-between text-[12px]">
                <span>全部类型 ({totalNodesCount})</span>
                {activeKind === null && !activeDupKey && <Check size={13} className="text-emerald-600" />}
              </DropdownMenuItem>
              {FILTER_KINDS.filter((k) => (kindCounts[k] ?? 0) > 0).map((k) => (
                <DropdownMenuItem
                  key={k}
                  onClick={() => onSelectKind(activeKind === k ? null : k)}
                  className="justify-between text-[12px]"
                >
                  <span>
                    {NODE_KIND_LABEL[k]} ({kindCounts[k]})
                  </span>
                  {activeKind === k && !activeDupKey && <Check size={13} className="text-emerald-600" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        {/* 3. 静默体检异常胶囊（健康时零打扰隐藏；发现异常时自动浮现 1 枚紧凑入口） */}
        {showAnomalyCapsule && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                className={cn('h-7 gap-1.5 text-[11.5px] font-medium', pulseTone)}
                title={
                  silentPulse?.topIssueHint
                    ? `后台静默体检发现：${silentPulse.topIssueHint}（点击一键处理）`
                    : '点击查看证据墙体检与引用修复项'
                }
              >
                {verifyingRefs ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <span className="relative flex h-2 w-2">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-500 opacity-60" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-amber-600" />
                  </span>
                )}
                <span>{verifyingRefs ? '核验引文中…' : silentPulse?.summaryLabel || '待体检项'}</span>
                <ChevronDown size={11} className="opacity-70" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuLabel className="space-y-0.5">
                <div className="text-[12px] font-semibold text-stone-800 dark:text-stone-100">
                  静默体检脉冲 · 健康分 {silentPulse?.score ?? 100}/100
                </div>
                {silentPulse?.topIssueHint && (
                  <div className="text-[11px] font-normal text-stone-500">
                    {silentPulse.topIssueHint}
                  </div>
                )}
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={onOpenHealthCheck} className="gap-2 text-[12px]">
                <ShieldCheck size={13.5} className="text-emerald-600" />
                <span>打开全量体检与一键修复</span>
              </DropdownMenuItem>
              {dupGroupsCount > 0 && (
                <DropdownMenuItem onClick={onToggleDedupPanel} className="justify-between text-[12px]">
                  <span className="flex items-center gap-2">
                    <CopyCheck size={13.5} className="text-amber-600" />
                    <span>查看同源重复引用 ({dupGroupsCount} 组)</span>
                  </span>
                  {dedupPanelOpen && <Check size={13} className="text-emerald-600" />}
                </DropdownMenuItem>
              )}
              {unverifiedNodesCount > 0 && (
                <DropdownMenuItem
                  disabled={verifyingRefs}
                  onClick={onVerifyUnverifiedRefs}
                  className="gap-2 text-[12px]"
                >
                  {verifyingRefs ? (
                    <Loader2 size={13.5} className="animate-spin text-amber-600" />
                  ) : (
                    <ShieldAlert size={13.5} className="text-amber-600" />
                  )}
                  <span>一键核验待查引文 ({unverifiedNodesCount} 张)</span>
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        {/* 多选激活时保留显式退出按钮，避免用户迷失在多选态 */}
        {selectMode && (
          <Button
            size="sm"
            variant="outline"
            className="h-7 gap-1 border-[#9a4419] bg-[#9a4419] text-[12px] text-amber-50 hover:bg-[#823814] hover:text-amber-50"
            onClick={onToggleSelectMode}
            title="退出批量多选模式"
          >
            <CheckSquare size={12} />
            <span>退出多选</span>
            {selectedCount > 0 && (
              <span className="rounded-full bg-amber-50/20 px-1.5 text-[10px] font-semibold tabular-nums">
                {selectedCount}
              </span>
            )}
          </Button>
        )}

        {/* 4. 添加线索主按钮组（合并新建 / 本地导入 / 跨会话库） */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              className="h-7 gap-1 bg-emerald-700 text-[12px] text-white hover:bg-emerald-800 dark:bg-emerald-600 dark:hover:bg-emerald-500"
              title="新建卡片、导入本地 PDF/CSV/TSV 湿实验数据，或从跨会话库引入"
            >
              <Plus size={13} />
              <span>添加线索</span>
              <ChevronDown size={11} className="opacity-80" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem onClick={onOpenAddClue} className="gap-2 text-[12px]">
              <Plus size={13.5} className="text-stone-700 dark:text-stone-200" />
              <span>新建证据卡片</span>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onOpenLocalImport} className="gap-2 text-[12px]">
              <FileUp size={13.5} className="text-emerald-600" />
              <span>导入本地 PDF / CSV / TSV</span>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onOpenKnowledge} className="gap-2 text-[12px]">
              <Library size={13.5} className="text-sky-600" />
              <span>从跨会话知识库引入</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {/* 4b. 更多画布工具（收纳低频布局 / 多选 / 手动体检） */}
        {totalNodesCount > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                className="h-7 w-7 border-stone-300/90 bg-white/85 p-0 text-stone-700 hover:bg-white dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200"
                title="更多画布工具（因果分层 / 整理排版 / 多选模式 / 手动体检）"
                aria-label="更多画布工具"
              >
                <MoreHorizontal size={14} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              {viewMode === 'canvas' && displayNodesCount > 1 && (
                <>
                  <DropdownMenuLabel className="text-[11px] text-stone-500">
                    画布排版
                  </DropdownMenuLabel>
                  <DropdownMenuItem onClick={onCausalLayout} className="justify-between text-[12px]">
                    <span className="flex items-center gap-2">
                      <Layers size={13} className="text-amber-700" />
                      因果分层排布
                    </span>
                    {layoutMode === 'causal' && <Check size={13} className="text-emerald-600" />}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={onRelayout} className="gap-2 text-[12px]">
                    <LayoutGrid size={13} />
                    <span>自动整理排版</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              {displayNodesCount > 0 && (
                <DropdownMenuItem onClick={onToggleSelectMode} className="justify-between text-[12px]">
                  <span className="flex items-center gap-2">
                    <CheckSquare size={13} />
                    {selectMode ? '退出多选模式' : '开启批量多选'}
                  </span>
                  {selectMode && <Check size={13} className="text-emerald-600" />}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={onOpenHealthCheck} className="gap-2 text-[12px]">
                <ShieldCheck size={13} className="text-emerald-600" />
                <span>证据墙全量体检</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
}
