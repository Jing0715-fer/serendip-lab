'use client';

// tag-filter-bar.tsx — 证据墙自定义标签快速筛选与全局管理栏（重命名 / 删除 / 任一与全部切换）
import { Pencil, Tag, X } from 'lucide-react';
import { cn } from '@/lib/utils';

export type TagFilterBarProps = {
  tagStats: { tag: string; count: number }[];
  activeTags: string[];
  tagManageMode: boolean;
  tagMatchMode: 'any' | 'all';
  batchBusy: boolean;
  onToggleTag: (tag: string) => void;
  onRenameTagGlobal: (tag: string) => void;
  onDeleteTagGlobal: (tag: string) => void;
  onToggleManageMode: () => void;
  onToggleMatchMode: () => void;
  onClearTags: () => void;
  onClose: () => void;
};

export function TagFilterBar({
  tagStats,
  activeTags,
  tagManageMode,
  tagMatchMode,
  batchBusy,
  onToggleTag,
  onRenameTagGlobal,
  onDeleteTagGlobal,
  onToggleManageMode,
  onToggleMatchMode,
  onClearTags,
  onClose,
}: TagFilterBarProps) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-emerald-300/60 bg-[#f2f8f4]/90 px-3.5 py-2 text-[11.5px] dark:border-emerald-900/60 dark:bg-[#141f19]/90">
      <span className="flex items-center gap-1 font-medium text-emerald-900 dark:text-emerald-300">
        <Tag size={12} />
        标签筛选
      </span>
      <div className="flex flex-1 flex-wrap items-center gap-1">
        {tagStats.map(({ tag, count }) => {
          const selected = activeTags.includes(tag);
          const isWarn = tag === 'unverified-ref';
          return (
            <div
              key={tag}
              className={cn(
                'inline-flex items-center rounded-full border text-[11px] transition-colors',
                selected
                  ? 'border-emerald-700 bg-emerald-700 text-emerald-50 shadow-xs'
                  : isWarn
                    ? 'border-amber-400/80 bg-amber-50/80 text-amber-900 hover:bg-amber-100 dark:border-amber-700/70 dark:bg-amber-950/40 dark:text-amber-300'
                    : 'border-stone-300/80 bg-white/85 text-stone-700 hover:border-emerald-500/70 hover:bg-emerald-50/70 dark:border-stone-700 dark:bg-stone-900/70 dark:text-stone-300'
              )}
            >
              <button
                type="button"
                onClick={() => onToggleTag(tag)}
                className="inline-flex items-center gap-1 px-2 py-0.5"
              >
                <span>#{tag}</span>
                <span className={cn('text-[10px] tabular-nums', selected ? 'text-emerald-100/90' : 'opacity-65')}>
                  {count}
                </span>
              </button>
              {tagManageMode && !isWarn && (
                <span className="inline-flex items-center gap-0.5 border-l border-current/20 pl-1 pr-1.5">
                  <button
                    type="button"
                    disabled={batchBusy}
                    onClick={() => onRenameTagGlobal(tag)}
                    className="rounded p-0.5 opacity-75 transition-opacity hover:opacity-100"
                    title={`重命名标签 #${tag}`}
                  >
                    <Pencil size={10} />
                  </button>
                  <button
                    type="button"
                    disabled={batchBusy}
                    onClick={() => onDeleteTagGlobal(tag)}
                    className="rounded p-0.5 opacity-75 transition-opacity hover:text-rose-600 hover:opacity-100"
                    title={`从全部卡片删除标签 #${tag}`}
                  >
                    <X size={10.5} />
                  </button>
                </span>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onToggleManageMode}
          className={cn(
            'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px] font-medium transition-colors',
            tagManageMode
              ? 'border-amber-600 bg-amber-600 text-amber-50'
              : 'border-stone-300/80 bg-white/80 text-stone-600 hover:border-amber-500 hover:text-amber-900 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300'
          )}
          title="开启标签管理：可对自定义标签执行全局重命名或删除"
        >
          <Pencil size={10} />
          {tagManageMode ? '完成管理' : '管理标签'}
        </button>
        {activeTags.length >= 2 && (
          <button
            type="button"
            onClick={onToggleMatchMode}
            className="rounded border border-emerald-500/50 bg-white/80 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-900 hover:bg-emerald-50 dark:border-emerald-700 dark:bg-stone-900 dark:text-emerald-300"
            title="切换多标签组合逻辑：命中任一标签（并集）或同时包含全部选中标签（交集）"
          >
            {tagMatchMode === 'any' ? '匹配：任一标签' : '匹配：全部标签'}
          </button>
        )}
        {activeTags.length > 0 && (
          <button
            type="button"
            onClick={onClearTags}
            className="rounded px-1.5 py-0.5 text-[11px] text-stone-600 hover:bg-stone-200/70 hover:text-stone-900 dark:text-stone-400 dark:hover:bg-stone-800"
          >
            清空标签
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          className="rounded p-0.5 text-stone-500 hover:bg-stone-200/70 hover:text-stone-900 dark:text-stone-400"
          title="收起标签筛选栏"
        >
          <X size={13} />
        </button>
      </div>
    </div>
  );
}
