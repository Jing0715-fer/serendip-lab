'use client';

// entity-index-tab.tsx — 跨案卷全局实体与文献索引视图：按蛋白 / 结构 ID / PMID / DOI / 临床试验聚合历史案卷卡片，支持一键跳转原案卷或导入当前证据墙
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  Box,
  Check,
  Database,
  Dna,
  Download,
  ExternalLink,
  FlaskConical,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Star,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { agentApi } from '@/lib/agent-api';
import { useStudio } from '@/store/studio';
import { fallbackUrls } from './structure-meta-card';
import { Structure3DViewerDialog, type Structure3DTarget } from './structure-3d-viewer';
import {
  NODE_KIND_LABEL,
  type GlobalEntityCard,
  type GlobalEntityCategory,
  type GlobalEntityEntry,
  type GlobalEntityIndexResponse,
  type GlobalEntitySubType,
  type NodeKind,
} from '@/lib/types';

const CATEGORY_META: Record<
  GlobalEntityCategory,
  { label: string; shortLabel: string; icon: typeof Box; pillCls: string }
> = {
  structure: {
    label: '结构 ID',
    shortLabel: '结构',
    icon: Box,
    pillCls: 'border-indigo-300/80 bg-indigo-50/85 text-indigo-900 dark:border-indigo-800/70 dark:bg-indigo-950/40 dark:text-indigo-200',
  },
  protein: {
    label: '蛋白与基因',
    shortLabel: '蛋白',
    icon: Dna,
    pillCls: 'border-teal-300/80 bg-teal-50/85 text-teal-900 dark:border-teal-800/70 dark:bg-teal-950/40 dark:text-teal-200',
  },
  literature: {
    label: '文献引用',
    shortLabel: '文献',
    icon: BookOpen,
    pillCls: 'border-amber-300/80 bg-amber-50/85 text-amber-950 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200',
  },
  clinical: {
    label: '化合物与临床',
    shortLabel: '临床/药',
    icon: FlaskConical,
    pillCls: 'border-rose-300/80 bg-rose-50/85 text-rose-900 dark:border-rose-800/70 dark:bg-rose-950/40 dark:text-rose-200',
  },
};

const SUBTYPE_BADGE: Record<GlobalEntitySubType, string> = {
  PDB: 'bg-indigo-100 text-indigo-900 border-indigo-300/80 dark:bg-indigo-950/60 dark:text-indigo-200 dark:border-indigo-800/70',
  EMDB: 'bg-sky-100 text-sky-900 border-sky-300/80 dark:bg-sky-950/60 dark:text-sky-200 dark:border-sky-800/70',
  AlphaFold: 'bg-purple-100 text-purple-900 border-purple-300/80 dark:bg-purple-950/60 dark:text-purple-200 dark:border-purple-800/70',
  UniProt: 'bg-teal-100 text-teal-900 border-teal-300/80 dark:bg-teal-950/60 dark:text-teal-200 dark:border-teal-800/70',
  Gene: 'bg-emerald-100 text-emerald-900 border-emerald-300/80 dark:bg-emerald-950/60 dark:text-emerald-200 dark:border-emerald-800/70',
  PMID: 'bg-amber-100 text-amber-950 border-amber-300/80 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-800/70',
  PMC: 'bg-orange-100 text-orange-950 border-orange-300/80 dark:bg-orange-950/60 dark:text-orange-200 dark:border-orange-800/70',
  DOI: 'bg-stone-200/85 text-stone-800 border-stone-300 dark:bg-stone-800 dark:text-stone-200 dark:border-stone-700',
  arXiv: 'bg-red-100 text-red-900 border-red-300/80 dark:bg-red-950/60 dark:text-red-200 dark:border-red-800/70',
  ChEMBL: 'bg-fuchsia-100 text-fuchsia-900 border-fuchsia-300/80 dark:bg-fuchsia-950/60 dark:text-fuchsia-200 dark:border-fuchsia-800/70',
  NCT: 'bg-rose-100 text-rose-900 border-rose-300/80 dark:bg-rose-950/60 dark:text-rose-200 dark:border-rose-800/70',
};

const KIND_BADGE: Record<NodeKind, string> = {
  question: 'bg-orange-100/90 text-orange-950 border-orange-300/80 dark:bg-orange-950/50 dark:text-orange-200 dark:border-orange-800/70',
  hypothesis: 'bg-violet-100/90 text-violet-950 border-violet-300/80 dark:bg-violet-950/50 dark:text-violet-200 dark:border-violet-800/70',
  insight: 'bg-amber-100/90 text-amber-950 border-amber-300/80 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-800/70',
  evidence: 'bg-teal-100/90 text-teal-950 border-teal-300/80 dark:bg-teal-950/50 dark:text-teal-200 dark:border-teal-800/70',
  source: 'bg-blue-100/90 text-blue-950 border-blue-300/80 dark:bg-blue-950/50 dark:text-blue-200 dark:border-blue-800/70',
  gap: 'bg-rose-100/90 text-rose-950 border-rose-300/80 dark:bg-rose-950/50 dark:text-rose-200 dark:border-rose-800/70',
  topic: 'bg-amber-100/90 text-amber-950 border-amber-400/80 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-700/70',
};

function getStructure3DTarget(entity: GlobalEntityEntry): Structure3DTarget | null {
  if (entity.subType === 'PDB') {
    const id = entity.key.replace(/^PDB:/i, '');
    const urls = fallbackUrls({ type: 'pdb', id, label: entity.label });
    return { type: 'pdb', id, label: entity.label, ...urls };
  }
  if (entity.subType === 'EMDB') {
    const id = entity.key.replace(/^EMDB:/i, '');
    const urls = fallbackUrls({ type: 'emdb', id, label: entity.label });
    return { type: 'emdb', id, label: entity.label, ...urls };
  }
  if (entity.subType === 'AlphaFold' || entity.subType === 'UniProt') {
    const id = entity.key.replace(/^(?:AF|UNIPROT):/i, '');
    const urls = fallbackUrls({ type: 'alphafold', id, label: `AF-${id}` });
    return { type: 'alphafold', id, label: entity.subType === 'UniProt' ? `AlphaFold (${id})` : entity.label, ...urls };
  }
  return null;
}

function fmtConf(c: number | null): string | null {
  if (c == null || Number.isNaN(c)) return null;
  const pct = c <= 1 ? Math.round(c * 100) : Math.round(c);
  return `${pct}%`;
}

export function EntityIndexTab() {
  const currentSession = useStudio((s) => s.session);
  const loadSession = useStudio((s) => s.loadSession);
  const setWorkspaceTab = useStudio((s) => s.setWorkspaceTab);
  const openInspector = useStudio((s) => s.openInspector);
  const importCrossSessionNodes = useStudio((s) => s.importCrossSessionNodes);
  const [preview3DTarget, setPreview3DTarget] = useState<Structure3DTarget | null>(null);

  const [data, setData] = useState<GlobalEntityIndexResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [category, setCategory] = useState<GlobalEntityCategory | 'all'>('all');
  const [multiSessionOnly, setMultiSessionOnly] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const [importingIds, setImportingIds] = useState<Set<string>>(() => new Set());
  const [importedIds, setImportedIds] = useState<Set<string>>(() => new Set());
  const [jumpingKey, setJumpingKey] = useState<string | null>(null);

  const fetchIndex = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await agentApi.getKnowledgeIndex({ limit: 350 });
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchIndex();
  }, [fetchIndex]);

  const filteredEntities = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return data.entities.filter((e) => {
      if (category !== 'all' && e.category !== category) return false;
      if (multiSessionOnly && e.sessionCount < 2) return false;
      if (q) {
        if (e.key.toLowerCase().includes(q) || e.label.toLowerCase().includes(q)) return true;
        return e.cards.some(
          (c) =>
            c.title.toLowerCase().includes(q) ||
            c.content.toLowerCase().includes(q) ||
            c.sessionTitle.toLowerCase().includes(q) ||
            (c.sourceRef || '').toLowerCase().includes(q) ||
            c.tags.some((t) => t.toLowerCase().includes(q))
        );
      }
      return true;
    });
  }, [data, category, multiSessionOnly, query]);

  const activeEntity = useMemo(() => {
    if (!filteredEntities.length) return null;
    if (selectedKey) {
      const found = filteredEntities.find((e) => e.key === selectedKey);
      if (found) return found;
    }
    return filteredEntities[0];
  }, [filteredEntities, selectedKey]);

  // 按案卷分组展示当前选中实体的卡片（当前案卷置顶）
  const groupedCards = useMemo(() => {
    if (!activeEntity) return [];
    const map = new Map<string, { sessionId: string; sessionTitle: string; isCurrent: boolean; cards: GlobalEntityCard[] }>();
    for (const c of activeEntity.cards) {
      let grp = map.get(c.sessionId);
      if (!grp) {
        grp = {
          sessionId: c.sessionId,
          sessionTitle: c.sessionTitle,
          isCurrent: currentSession?.id === c.sessionId,
          cards: [],
        };
        map.set(c.sessionId, grp);
      }
      grp.cards.push(c);
    }
    return Array.from(map.values()).sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      return b.cards.length - a.cards.length;
    });
  }, [activeEntity, currentSession?.id]);

  const importableCardIds = useMemo(() => {
    if (!activeEntity || !currentSession) return [];
    return activeEntity.cards
      .filter((c) => c.sessionId !== currentSession.id && !importedIds.has(c.nodeId))
      .map((c) => c.nodeId);
  }, [activeEntity, currentSession, importedIds]);

  async function handleJumpToCard(card: GlobalEntityCard) {
    setJumpingKey(card.nodeId);
    try {
      if (currentSession?.id !== card.sessionId) {
        await loadSession(card.sessionId);
      }
      setWorkspaceTab('canvas');
      openInspector(card.nodeId);
      toast.success(
        currentSession?.id === card.sessionId
          ? `已定位到当前案卷卡片「${card.title}」`
          : `已切换至案卷「${card.sessionTitle}」并打开卡片`
      );
    } catch (e) {
      toast.error(`跳转案卷失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setJumpingKey(null);
    }
  }

  async function handleImportCards(nodeIds: string[]) {
    if (!currentSession) {
      toast.info('请先在顶部打开或新建一个案卷，再导入历史卡片');
      return;
    }
    const targets = nodeIds.filter((id) => !importedIds.has(id));
    if (!targets.length) return;
    setImportingIds((prev) => {
      const next = new Set(prev);
      for (const id of targets) next.add(id);
      return next;
    });
    try {
      const imported = await importCrossSessionNodes(targets);
      setImportedIds((prev) => {
        const next = new Set(prev);
        for (const id of targets) next.add(id);
        return next;
      });
      toast.success(`已将 ${imported.length} 张卡片导入当前案卷「${currentSession.title}」的证据墙`);
    } catch (e) {
      toast.error(`导入失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setImportingIds((prev) => {
        const next = new Set(prev);
        for (const id of targets) next.delete(id);
        return next;
      });
    }
  }

  const summary = data?.summary;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#f7f4ee] dark:bg-[#151210]">
      {/* 顶部汇总与筛选条 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-300/70 bg-[#f8f5ef]/95 px-3.5 py-2 dark:border-stone-800 dark:bg-[#1a1613]">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setCategory('all')}
            className={cn(
              'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium transition-colors',
              category === 'all'
                ? 'border-stone-800 bg-stone-800 text-stone-50 dark:border-stone-200 dark:bg-stone-200 dark:text-stone-900'
                : 'border-stone-300/80 bg-white/80 text-stone-600 hover:bg-white dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-300'
            )}
          >
            <Database size={11.5} />
            <span>全部实体</span>
            {summary && <span className="tabular-nums opacity-75">{summary.totalEntities}</span>}
          </button>

          {(['structure', 'protein', 'literature', 'clinical'] as GlobalEntityCategory[]).map((cat) => {
            const meta = CATEGORY_META[cat];
            const Icon = meta.icon;
            const count = summary?.byCategory[cat] ?? 0;
            const active = category === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(active ? 'all' : cat)}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium transition-colors',
                  active
                    ? 'border-[#9a4419] bg-[#9a4419] text-amber-50'
                    : 'border-stone-300/80 bg-white/80 text-stone-600 hover:bg-white dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-300'
                )}
              >
                <Icon size={11.5} />
                <span className="hidden sm:inline">{meta.label}</span>
                <span className="sm:hidden">{meta.shortLabel}</span>
                <span className="tabular-nums opacity-75">{count}</span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => setMultiSessionOnly((v) => !v)}
            className={cn(
              'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium transition-colors',
              multiSessionOnly
                ? 'border-amber-700 bg-amber-700 text-amber-50'
                : 'border-amber-400/70 bg-amber-50/80 text-amber-950 hover:bg-amber-100/80 dark:border-amber-800/70 dark:bg-amber-950/35 dark:text-amber-200'
            )}
            title="仅显示在 2 个及以上历史案卷中反复出现的实体或文献"
          >
            <Layers size={11.5} />
            <span>跨案卷复用</span>
            {summary && (
              <span className="tabular-nums opacity-80">{summary.multiSessionEntities}</span>
            )}
          </button>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex items-center">
            <Search size={12} className="pointer-events-none absolute left-2 text-stone-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜 PDB / UniProt / PMID / 案卷…"
              className="h-7 w-[185px] rounded-md border border-stone-300/90 bg-white/90 pl-6.5 pr-6 text-[11.5px] text-stone-700 outline-none transition-all placeholder:text-stone-400 focus:w-[230px] focus:border-amber-600/70 dark:border-stone-700 dark:bg-stone-800/80 dark:text-stone-200"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-1.5 rounded p-0.5 text-stone-400 hover:text-stone-700"
                title="清空搜索"
              >
                <X size={11} />
              </button>
            )}
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={loading}
            onClick={() => void fetchIndex()}
            className="h-7 gap-1 border-stone-300/90 bg-white/85 text-[11.5px] text-stone-700 hover:bg-white dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
            title="重新扫描全部本地案卷并刷新索引"
          >
            <RefreshCw size={11.5} className={loading ? 'animate-spin' : ''} />
            刷新
          </Button>
        </div>
      </div>

      {/* 主体：左实体列表 + 右跨案卷详情 */}
      {loading && !data ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-stone-500">
          <Loader2 size={20} className="animate-spin text-[#9a4419]" />
          <span className="text-[12.5px]">正在聚合全部历史案卷的蛋白、结构 ID 与文献索引…</span>
        </div>
      ) : error ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-rose-700 dark:text-rose-300">
          <p className="text-[13px] font-medium">加载全局实体索引失败：{error}</p>
          <Button size="sm" variant="outline" onClick={() => void fetchIndex()}>
            重试
          </Button>
        </div>
      ) : filteredEntities.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-stone-500 dark:text-stone-400">
          <Database size={26} className="opacity-35" />
          <p className="text-[13.5px] font-medium text-stone-700 dark:text-stone-200">
            {summary && summary.totalEntities > 0
              ? '当前筛选条件下没有匹配的实体或文献'
              : '暂未检测到可聚合的蛋白、结构 ID 或文献编号'}
          </p>
          <p className="max-w-[380px] text-[12px]">
            当案卷卡片包含 PDB、EMDB、AlphaFold、UniProt、PMID、PMC、DOI、ChEMBL 或 NCT 编号时，系统会自动跨案卷聚合到此处。
          </p>
          {(category !== 'all' || multiSessionOnly || query) && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setCategory('all');
                setMultiSessionOnly(false);
                setQuery('');
              }}
              className="mt-1 h-7 text-[12px]"
            >
              重置筛选
            </Button>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* 左侧实体索引列表 */}
          <aside className="studio-scroll flex max-h-[38vh] w-full shrink-0 flex-col overflow-y-auto border-b border-stone-300/70 bg-[#fbf8f2] dark:border-stone-800 dark:bg-[#191613] md:max-h-none md:w-[320px] md:border-b-0 md:border-r lg:w-[360px]">
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-stone-200/80 bg-[#f4efe5]/95 px-3 py-1.5 text-[11px] text-stone-500 dark:border-stone-800 dark:bg-[#1e1a16] dark:text-stone-400">
              <span>
                显示 <strong className="tabular-nums text-stone-800 dark:text-stone-100">{filteredEntities.length}</strong> 项实体
              </span>
              {summary && (
                <span className="tabular-nums">
                  覆盖 {summary.totalSessions} 案卷 · {summary.totalIndexedCards} 卡
                </span>
              )}
            </div>

            <div className="divide-y divide-stone-200/70 dark:divide-stone-800/70">
              {filteredEntities.map((entity) => {
                const isSelected = activeEntity?.key === entity.key;
                const leadCard = entity.cards[0];
                return (
                  <button
                    key={entity.key}
                    type="button"
                    onClick={() => setSelectedKey(entity.key)}
                    className={cn(
                      'flex w-full flex-col gap-1 px-3 py-2.5 text-left transition-colors',
                      isSelected
                        ? 'bg-amber-100/75 dark:bg-amber-950/40'
                        : 'hover:bg-stone-100/80 dark:hover:bg-stone-800/50'
                    )}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={cn(
                            'shrink-0 rounded border px-1.5 py-0.5 text-[9.5px] font-semibold',
                            SUBTYPE_BADGE[entity.subType]
                          )}
                        >
                          {entity.subType}
                        </span>
                        <span className="truncate font-mono text-[12px] font-semibold text-stone-800 dark:text-stone-100">
                          {entity.label}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {entity.sessionCount >= 2 && (
                          <span className="rounded-full bg-[#9a4419]/15 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[#9a4419] dark:bg-amber-500/20 dark:text-amber-300">
                            {entity.sessionCount} 案卷
                          </span>
                        )}
                        <span className="rounded-full bg-stone-200/80 px-1.5 py-0.5 text-[10px] tabular-nums text-stone-600 dark:bg-stone-800 dark:text-stone-300">
                          {entity.cardCount} 卡
                        </span>
                        {entity.contradictCount > 0 && (
                          <AlertTriangle size={11.5} className="text-rose-600 dark:text-rose-400" />
                        )}
                      </div>
                    </div>
                    {leadCard && (
                      <p className="truncate text-[11px] text-stone-500 dark:text-stone-400">
                        {leadCard.title}
                      </p>
                    )}
                  </button>
                );
              })}
            </div>
          </aside>

          {/* 右侧实体跨案卷档案 */}
          <main className="studio-scroll min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
            {activeEntity && (
              <div className="mx-auto max-w-[880px] space-y-4">
                {/* 实体概览头卡 */}
                <div className="rounded-xl border border-stone-300/80 bg-white/90 p-4 shadow-xs dark:border-stone-800 dark:bg-stone-900/75">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={cn(
                            'rounded border px-2 py-0.5 text-[11px] font-semibold',
                            SUBTYPE_BADGE[activeEntity.subType]
                          )}
                        >
                          {activeEntity.subType}
                        </span>
                        <h2 className="font-mono text-[16px] font-bold text-stone-900 dark:text-stone-100">
                          {activeEntity.label}
                        </h2>
                        <a
                          href={activeEntity.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-600/40 bg-emerald-50/80 px-2 py-0.5 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 dark:border-emerald-700/60 dark:bg-emerald-950/40 dark:text-emerald-300"
                        >
                          打开外部条目
                          <ExternalLink size={10.5} />
                        </a>
                        {(() => {
                          const target3D = getStructure3DTarget(activeEntity);
                          if (!target3D) return null;
                          return (
                            <button
                              type="button"
                              onClick={() => setPreview3DTarget(target3D)}
                              className="inline-flex items-center gap-1 rounded-md border border-indigo-500/50 bg-indigo-600 px-2 py-0.5 text-[11px] font-medium text-white shadow-xs hover:bg-indigo-700 dark:border-indigo-700/60 dark:bg-indigo-600 dark:hover:bg-indigo-500"
                            >
                              <Box size={11} />
                              内嵌 3D 预览
                            </button>
                          );
                        })()}
                      </div>

                      <div className="flex flex-wrap items-center gap-3 text-[11.5px] text-stone-500 dark:text-stone-400">
                        <span>
                          涉及 <strong className="tabular-nums text-stone-800 dark:text-stone-200">{activeEntity.sessionCount}</strong> 个案卷
                        </span>
                        <span>·</span>
                        <span>
                          关联 <strong className="tabular-nums text-stone-800 dark:text-stone-200">{activeEntity.cardCount}</strong> 张卡片
                        </span>
                        {fmtConf(activeEntity.maxConfidence) && (
                          <>
                            <span>·</span>
                            <span>
                              最高置信度 <strong className="tabular-nums text-emerald-700 dark:text-emerald-400">{fmtConf(activeEntity.maxConfidence)}</strong>
                            </span>
                          </>
                        )}
                        {activeEntity.contradictCount > 0 && (
                          <>
                            <span>·</span>
                            <span className="inline-flex items-center gap-1 font-medium text-rose-700 dark:text-rose-400">
                              <AlertTriangle size={11.5} />
                              含 {activeEntity.contradictCount} 处争议反驳
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    {currentSession && importableCardIds.length > 0 && (
                      <Button
                        size="sm"
                        disabled={importableCardIds.some((id) => importingIds.has(id))}
                        onClick={() => void handleImportCards(importableCardIds)}
                        className="h-8 gap-1.5 bg-[#9a4419] text-[12px] text-amber-50 hover:bg-[#823814]"
                      >
                        {importableCardIds.some((id) => importingIds.has(id)) ? (
                          <Loader2 size={12.5} className="animate-spin" />
                        ) : (
                          <Download size={12.5} />
                        )}
                        一键导入全部历史卡片 ({importableCardIds.length})
                      </Button>
                    )}
                  </div>
                </div>

                {/* 按历史案卷分组的关联卡片 */}
                {groupedCards.map((grp) => (
                  <section
                    key={grp.sessionId}
                    className="overflow-hidden rounded-xl border border-stone-300/75 bg-white/85 shadow-xs dark:border-stone-800 dark:bg-stone-900/65"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200/80 bg-[#f6f1e7]/90 px-3.5 py-2 dark:border-stone-800 dark:bg-stone-900/90">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-[12.5px] font-semibold text-stone-800 dark:text-stone-100">
                          {grp.sessionTitle}
                        </span>
                        {grp.isCurrent && (
                          <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                            当前案卷
                          </span>
                        )}
                        <span className="shrink-0 rounded-full bg-stone-200/80 px-1.5 py-0.5 text-[10px] tabular-nums text-stone-600 dark:bg-stone-800 dark:text-stone-300">
                          {grp.cards.length} 张卡片
                        </span>
                      </div>
                    </div>

                    <div className="divide-y divide-stone-200/70 dark:divide-stone-800/70">
                      {grp.cards.map((card) => {
                        const conf = fmtConf(card.confidence);
                        const isImporting = importingIds.has(card.nodeId);
                        const isImported = importedIds.has(card.nodeId);
                        const isJumping = jumpingKey === card.nodeId;

                        return (
                          <div key={card.nodeId} className="flex flex-col gap-2 px-3.5 py-3 sm:flex-row sm:items-start sm:justify-between">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={cn(
                                    'rounded border px-1.5 py-0.5 text-[10px] font-medium',
                                    KIND_BADGE[card.kind]
                                  )}
                                >
                                  {NODE_KIND_LABEL[card.kind]}
                                </span>
                                {card.starred && (
                                  <Star size={12} className="fill-amber-500 text-amber-500" />
                                )}
                                <span className="text-[13px] font-semibold text-stone-800 dark:text-stone-100">
                                  {card.title}
                                </span>
                                {conf && (
                                  <span className="rounded-full bg-stone-100 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-stone-600 dark:bg-stone-800 dark:text-stone-300">
                                    置信 {conf}
                                  </span>
                                )}
                                {(card.contradictCount > 0 || card.status === 'contradicted') && (
                                  <span className="inline-flex items-center gap-0.5 rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800 dark:bg-rose-950/60 dark:text-rose-300">
                                    <AlertTriangle size={9.5} />
                                    {card.contradictCount > 0 ? `${card.contradictCount} 反驳` : '争议'}
                                  </span>
                                )}
                              </div>

                              {card.content && (
                                <p className="line-clamp-3 text-[12px] leading-relaxed text-stone-600 dark:text-stone-300">
                                  {card.content}
                                </p>
                              )}

                              {card.tags.length > 0 && (
                                <div className="flex flex-wrap gap-1 pt-0.5">
                                  {card.tags.slice(0, 5).map((t) => (
                                    <span
                                      key={t}
                                      className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] text-stone-500 dark:bg-stone-800 dark:text-stone-400"
                                    >
                                      #{t}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>

                            {/* 单卡操作：跳转原案卷 / 导入当前案卷 */}
                            <div className="flex shrink-0 items-center gap-1.5 sm:flex-col sm:items-end">
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={isJumping}
                                onClick={() => void handleJumpToCard(card)}
                                className="h-7 gap-1 border-stone-300/90 bg-white px-2.5 text-[11.5px] text-stone-700 hover:border-[#9a4419]/60 hover:bg-amber-50 hover:text-[#9a4419] dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
                              >
                                {isJumping ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : (
                                  <ArrowUpRight size={11.5} />
                                )}
                                {grp.isCurrent ? '查看卡片' : '跳转原案卷'}
                              </Button>

                              {!grp.isCurrent && currentSession && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={isImporting || isImported}
                                  onClick={() => void handleImportCards([card.nodeId])}
                                  className={cn(
                                    'h-7 gap-1 px-2.5 text-[11.5px]',
                                    isImported
                                      ? 'border-emerald-500/60 bg-emerald-50 text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                                      : 'border-amber-600/50 bg-amber-50/80 text-amber-950 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200'
                                  )}
                                >
                                  {isImporting ? (
                                    <Loader2 size={11} className="animate-spin" />
                                  ) : isImported ? (
                                    <Check size={11.5} />
                                  ) : (
                                    <Download size={11} />
                                  )}
                                  {isImported ? '已导入' : '导入当前案卷'}
                                </Button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </main>
        </div>
      )}
      <Structure3DViewerDialog
        target={preview3DTarget}
        open={Boolean(preview3DTarget)}
        onOpenChange={(open) => {
          if (!open) setPreview3DTarget(null);
        }}
      />
    </div>
  );
}
