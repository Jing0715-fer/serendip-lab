'use client';

// knowledge-import-dialog.tsx — 跨会话证据库：搜索历史会话中的收藏卡片与高置信度结论并一键引入当前证据墙
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  Check,
  CheckSquare,
  Download,
  Library,
  Loader2,
  Search,
  Sparkles,
  Square,
  Star,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { agentApi, type CrossSessionNode } from '@/lib/agent-api';
import { useStudio } from '@/store/studio';
import { NODE_KIND_LABEL, type NodeKind } from '@/lib/types';

const KIND_FILTERS: Array<{ value: string; label: string }> = [
  { value: '', label: '全部类型' },
  { value: 'evidence', label: '证据' },
  { value: 'insight', label: '洞见' },
  { value: 'hypothesis', label: '假说' },
  { value: 'source', label: '文献源' },
  { value: 'gap', label: '待查空白' },
];

type Props = {
  open: boolean;
  onOpenChange: (v: boolean) => void;
};

export function KnowledgeImportDialog({ open, onOpenChange }: Props) {
  const session = useStudio((s) => s.session);
  const currentNodes = useStudio((s) => s.nodes);
  const importCrossSessionNodes = useStudio((s) => s.importCrossSessionNodes);

  const [query, setQuery] = useState('');
  const [starredOnly, setStarredOnly] = useState(false);
  const [highConfOnly, setHighConfOnly] = useState(true);
  const [kindFilter, setKindFilter] = useState('');
  const [items, setItems] = useState<CrossSessionNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [importingId, setImportingId] = useState<string | null>(null);

  // 当前证据墙已存在的标题与引用集合，用于标记「已在当前墙」
  const existingKeys = useMemo(() => {
    const titles = new Set(currentNodes.map((n) => n.title.trim().toLowerCase()));
    const refs = new Set(
      currentNodes
        .map((n) => (n.sourceRef || '').trim().toLowerCase())
        .filter(Boolean)
    );
    return { titles, refs };
  }, [currentNodes]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await agentApi.searchKnowledge({
          q: query.trim() || undefined,
          excludeSessionId: session?.id,
          starred: starredOnly || undefined,
          minConfidence: highConfOnly ? 0.8 : undefined,
          kind: kindFilter || undefined,
          limit: 50,
        });
        if (!cancelled) setItems(res.items || []);
      } catch (e) {
        if (!cancelled) {
          toast.error(e instanceof Error ? e.message : '检索历史证据库失败');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query, starredOnly, highConfOnly, kindFilter, session?.id]);

  useEffect(() => {
    if (!open) setSelectedIds(new Set());
  }, [open]);

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleImport(ids: string[], key: string) {
    if (!ids.length) return;
    setImportingId(key);
    try {
      const imported = await importCrossSessionNodes(ids);
      toast.success(`已引入 ${imported.length} 张历史证据卡片到当前证据墙`);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
      if (key === '__batch__') onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '引入失败');
    } finally {
      setImportingId(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] max-w-[680px] flex-col border-stone-300 bg-[#f7f4ee] dark:border-stone-700 dark:bg-[#171411]">
        <DialogHeader>
          <DialogTitle className="font-display flex items-center gap-2 text-[15px] text-stone-800 dark:text-stone-100">
            <Library size={16} className="text-[#9a4419] dark:text-amber-400" />
            跨会话证据库 · 复用历史收藏与高置信度结论
          </DialogTitle>
        </DialogHeader>

        {/* 搜索与筛选条 */}
        <div className="space-y-2">
          <div className="relative flex items-center">
            <Search size={14} className="pointer-events-none absolute left-2.5 text-stone-400" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜历史卡片标题、正文、PMID、标签或来源会话名…"
              className="h-9 border-stone-300 bg-white/85 pl-8 pr-8 text-[13px] dark:border-stone-700 dark:bg-stone-800/80"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2 rounded p-0.5 text-stone-400 hover:text-stone-700"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setStarredOnly((v) => !v)}
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors',
                starredOnly
                  ? 'border-amber-600 bg-amber-100 text-amber-950 dark:border-amber-500 dark:bg-amber-950/60 dark:text-amber-200'
                  : 'border-stone-300 bg-white/75 text-stone-600 hover:bg-white dark:border-stone-700 dark:bg-stone-800/70 dark:text-stone-300'
              )}
            >
              <Star size={11} className={cn(starredOnly && 'fill-amber-500 text-amber-500')} />
              仅看收藏
            </button>

            <button
              type="button"
              onClick={() => setHighConfOnly((v) => !v)}
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors',
                highConfOnly
                  ? 'border-emerald-600 bg-emerald-100 text-emerald-950 dark:border-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-200'
                  : 'border-stone-300 bg-white/75 text-stone-600 hover:bg-white dark:border-stone-700 dark:bg-stone-800/70 dark:text-stone-300'
              )}
            >
              <Sparkles size={11} />
              高置信度 ≥ 0.8
            </button>

            <span className="mx-0.5 h-4 w-px bg-stone-300/80 dark:bg-stone-700" />

            {KIND_FILTERS.map((kf) => (
              <button
                key={kf.value || '__all__'}
                type="button"
                onClick={() => setKindFilter(kf.value)}
                className={cn(
                  'rounded-full px-2 py-0.5 text-[11px] transition-colors',
                  kindFilter === kf.value
                    ? 'bg-stone-800 text-stone-50 dark:bg-stone-200 dark:text-stone-900'
                    : 'text-stone-500 hover:bg-stone-200/70 dark:text-stone-400 dark:hover:bg-stone-800'
                )}
              >
                {kf.label}
              </button>
            ))}
          </div>
        </div>

        {/* 结果列表 */}
        <div className="studio-scroll min-h-[240px] flex-1 space-y-2 overflow-y-auto pr-1">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-[12.5px] text-stone-500">
              <Loader2 size={15} className="animate-spin" />
              正在检索历史会话证据库…
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-xl border border-dashed border-stone-300/80 py-10 text-center text-[12.5px] text-stone-500 dark:border-stone-700">
              未找到匹配的历史证据卡片
              {(starredOnly || highConfOnly) && (
                <div className="mt-1.5 text-[11.5px] text-stone-400">
                  可尝试取消「仅看收藏」或「高置信度 ≥ 0.8」筛选以扩大范围
                </div>
              )}
            </div>
          ) : (
            items.map((item) => {
              const checked = selectedIds.has(item.id);
              const alreadyOnWall =
                existingKeys.titles.has(item.title.trim().toLowerCase()) ||
                (Boolean(item.sourceRef) && existingKeys.refs.has(item.sourceRef!.trim().toLowerCase()));
              return (
                <div
                  key={item.id}
                  className={cn(
                    'flex items-start gap-2.5 rounded-xl border p-2.5 transition-colors',
                    checked
                      ? 'border-[#9a4419]/70 bg-[#fff8ea] dark:border-amber-600/60 dark:bg-amber-950/30'
                      : 'border-stone-300/75 bg-white/80 hover:border-stone-400 dark:border-stone-700 dark:bg-stone-900/60'
                  )}
                >
                  <button
                    type="button"
                    onClick={() => toggleSelect(item.id)}
                    className="mt-0.5 shrink-0 text-stone-500 hover:text-[#9a4419]"
                    title={checked ? '取消选择' : '选中批量引入'}
                  >
                    {checked ? (
                      <CheckSquare size={16} className="text-[#9a4419] dark:text-amber-400" />
                    ) : (
                      <Square size={16} />
                    )}
                  </button>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className="h-4.5 rounded px-1.5 text-[10px]">
                        {NODE_KIND_LABEL[item.kind as NodeKind] || item.kind}
                      </Badge>
                      {item.starred && <Star size={11} className="fill-amber-500 text-amber-500" />}
                      {item.confidence != null && (
                        <span className="rounded bg-emerald-700/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-800 dark:text-emerald-300">
                          置信度 {item.confidence.toFixed(2)}
                        </span>
                      )}
                      <span className="truncate text-[10.5px] text-stone-400">
                        来自：{item.sessionTitle}
                      </span>
                      {alreadyOnWall && (
                        <span className="ml-auto inline-flex items-center gap-0.5 rounded bg-stone-200/80 px-1.5 py-0.5 text-[10px] text-stone-600 dark:bg-stone-800 dark:text-stone-400">
                          <Check size={9} /> 当前墙已有近似卡
                        </span>
                      )}
                    </div>

                    <div className="text-[13px] font-semibold leading-snug text-stone-800 dark:text-stone-100">
                      {item.title}
                    </div>

                    {item.content && (
                      <p className="line-clamp-2 text-[11.5px] leading-relaxed text-stone-600 dark:text-stone-300">
                        {item.content}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {item.sourceRef && (
                        <span className="rounded border border-emerald-700/25 bg-emerald-50/70 px-1.5 py-0.5 font-mono text-[10px] text-emerald-900 dark:border-emerald-700/40 dark:bg-emerald-950/30 dark:text-emerald-300">
                          {item.sourceRef}
                        </span>
                      )}
                      {item.tags.slice(0, 3).map((t) => (
                        <span
                          key={t}
                          className="rounded-full bg-stone-200/70 px-1.5 py-0.5 text-[10px] text-stone-600 dark:bg-stone-800 dark:text-stone-400"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  </div>

                  <Button
                    size="sm"
                    variant="outline"
                    disabled={importingId !== null}
                    onClick={() => void handleImport([item.id], item.id)}
                    className="h-7 shrink-0 gap-1 border-amber-700/40 bg-amber-50/80 px-2 text-[11px] text-amber-950 hover:bg-amber-100 dark:border-amber-700/50 dark:bg-amber-950/40 dark:text-amber-200"
                  >
                    {importingId === item.id ? (
                      <Loader2 size={11} className="animate-spin" />
                    ) : (
                      <Download size={11} />
                    )}
                    引入
                  </Button>
                </div>
              );
            })
          )}
        </div>

        <DialogFooter className="flex items-center justify-between gap-2 border-t border-stone-300/60 pt-2.5 dark:border-stone-800">
          <span className="mr-auto text-[11.5px] text-stone-500">
            共 {items.length} 条可复用线索{selectedIds.size > 0 ? ` · 已选 ${selectedIds.size} 条` : ''}
          </span>
          <Button variant="outline" onClick={() => onOpenChange(false)} className="h-8 border-stone-300 text-[12.5px]">
            关闭
          </Button>
          <Button
            disabled={selectedIds.size === 0 || importingId !== null}
            onClick={() => void handleImport(Array.from(selectedIds), '__batch__')}
            className="h-8 gap-1.5 bg-gradient-to-b from-[#a3450f] to-[#8a380c] px-3 text-[12.5px] text-amber-50 hover:from-[#8f3c0c]"
          >
            {importingId === '__batch__' ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Download size={13} />
            )}
            批量引入选中 ({selectedIds.size})
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
