'use client';

// structure-meta-card.tsx — PDB / EMDB / AlphaFold 结构关键元数据摘要与一键 Mol* 3D 预览卡片
import { useEffect, useMemo, useState } from 'react';
import { Box, ChevronDown, ChevronUp, Download, ExternalLink, Layers, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import type { BoardNode } from '@/lib/types';
import type { StructureMeta, StructureType } from '@/app/api/structures/meta/route';
import { downloadChimeraXScript, extractResidueSites } from '@/lib/chimerax-export';
import { Structure3DCanvas, Structure3DViewerDialog, type Structure3DTarget } from './structure-3d-viewer';

export type StructureRef = {
  type: StructureType;
  id: string;
  label: string;
};

const RCSB_STRUCTURE_BASE = 'https://www.rcsb.org/structure';
const EMDB_BASE = 'https://www.ebi.ac.uk/emdb';
const ALPHAFOLD_BASE = 'https://alphafold.ebi.ac.uk';
const MOLSTAR_BASE = 'https://molstar.org/viewer/';

const TYPE_STYLE: Record<StructureType, { badge: string; name: string }> = {
  pdb: {
    badge: 'border-indigo-500/50 bg-indigo-50 text-indigo-800 dark:border-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200',
    name: 'PDB',
  },
  emdb: {
    badge: 'border-teal-500/50 bg-teal-50 text-teal-800 dark:border-teal-700 dark:bg-teal-950/60 dark:text-teal-200',
    name: 'EMDB',
  },
  alphafold: {
    badge: 'border-sky-500/50 bg-sky-50 text-sky-800 dark:border-sky-700 dark:bg-sky-950/60 dark:text-sky-200',
    name: 'AlphaFold',
  },
};

/** 从卡片标题、来源、URL、正文与解读中提取去重后的 PDB / EMDB / AlphaFold 结构 ID（最多 4 个） */
export function extractStructureRefs(node: BoardNode): StructureRef[] {
  const haystack = [node.sourceRef, node.sourceUrl, node.title, node.content, node.detail]
    .filter(Boolean)
    .join('\n');
  if (!haystack) return [];

  const refs: StructureRef[] = [];
  const seen = new Set<string>();
  const push = (type: StructureType, id: string, label: string) => {
    const key = `${type}:${id.toUpperCase()}`;
    if (seen.has(key) || refs.length >= 4) return;
    seen.add(key);
    refs.push({ type, id, label });
  };

  for (const m of haystack.matchAll(/(?:\bPDB[:\s#]*|rcsb\.org\/structure\/)([0-9][0-9A-Za-z]{3})\b/gi)) {
    const id = m[1].toUpperCase();
    push('pdb', id, `PDB ${id}`);
  }

  for (const m of haystack.matchAll(/\b(?:EMD[-:\s]?|EMDB[:\s#]?)(\d{4,6})\b/gi)) {
    const id = `EMD-${m[1]}`;
    push('emdb', id, id);
  }

  for (const m of haystack.matchAll(
    /(?:\bAF-([A-Z0-9]{6,10})(?:-F\d+)?|\bAlphaFold(?:DB|2|3)?[:\s#]+([A-Z0-9]{6,10})|alphafold\.ebi\.ac\.uk\/entry\/([A-Z0-9]{6,10})|\bUniProt[:\s#]+([OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9](?:[A-Z][A-Z0-9]{2}[0-9]){1,2}))\b/gi
  )) {
    const acc = (m[1] || m[2] || m[3] || m[4] || '').toUpperCase();
    if (acc) push('alphafold', acc, `AF-${acc}`);
  }

  return refs;
}

export function fallbackUrls(ref: StructureRef): { entryUrl: string; molstarUrl: string } {
  if (ref.type === 'pdb') {
    return {
      entryUrl: `${RCSB_STRUCTURE_BASE}/${ref.id}`,
      molstarUrl: `${MOLSTAR_BASE}?pdb=${ref.id}`,
    };
  }
  if (ref.type === 'emdb') {
    return {
      entryUrl: `${EMDB_BASE}/${ref.id}`,
      molstarUrl: `${MOLSTAR_BASE}?emdb=${ref.id}`,
    };
  }
  return {
    entryUrl: `${ALPHAFOLD_BASE}/entry/${ref.id}`,
    molstarUrl: `${MOLSTAR_BASE}?afdb=${ref.id}`,
  };
}

export function StructureMetaCard({ node }: { node: BoardNode }) {
  const refs = useMemo(() => extractStructureRefs(node), [node]);
  const detectedResidues = useMemo(() => {
    const text = [node.title, node.content, node.detail, ...(node.tags || [])]
      .filter(Boolean)
      .join('\n');
    return extractResidueSites(text).map((r) => r.label);
  }, [node.title, node.content, node.detail, node.tags]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [metaMap, setMetaMap] = useState<Record<string, StructureMeta | null>>({});
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [inline3DOpen, setInline3DOpen] = useState(false);
  const [modal3DOpen, setModal3DOpen] = useState(false);

  useEffect(() => {
    setActiveIdx(0);
    setInline3DOpen(false);
  }, [node.id]);

  const activeRef = refs[activeIdx] ?? refs[0] ?? null;
  const activeKey = activeRef ? `${activeRef.type}:${activeRef.id}` : null;
  const meta = activeKey ? metaMap[activeKey] : undefined;

  useEffect(() => {
    if (!activeRef || !activeKey) return;
    if (Object.prototype.hasOwnProperty.call(metaMap, activeKey)) return;

    const controller = new AbortController();
    setLoadingKey(activeKey);
    fetch(
      `/api/structures/meta?type=${encodeURIComponent(activeRef.type)}&id=${encodeURIComponent(activeRef.id)}`,
      { signal: controller.signal }
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!controller.signal.aborted) {
          setMetaMap((prev) => ({ ...prev, [activeKey]: (data?.meta as StructureMeta) ?? null }));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setMetaMap((prev) => ({ ...prev, [activeKey]: null }));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingKey((cur) => (cur === activeKey ? null : cur));
        }
      });

    return () => controller.abort();
  }, [activeKey, activeRef, metaMap]);

  if (!activeRef) return null;

  const urls = meta ? { entryUrl: meta.entryUrl, molstarUrl: meta.molstarUrl } : fallbackUrls(activeRef);
  const style = TYPE_STYLE[activeRef.type];
  const isLoading = loadingKey === activeKey;

  const chips: string[] = [];
  if (meta?.resolution) chips.push(`分辨率 ${meta.resolution}`);
  if (meta?.method) chips.push(meta.method);
  if (meta?.meanPlddt != null) chips.push(`均值 pLDDT ${meta.meanPlddt}`);
  if (meta?.sequenceLength) chips.push(`${meta.sequenceLength} aa`);
  if (meta?.molecularWeight) chips.push(meta.molecularWeight);
  if (meta?.polymerCount != null) {
    chips.push(
      meta.ligandCount && meta.ligandCount > 0
        ? `${meta.polymerCount} 聚合物 · ${meta.ligandCount} 配体`
        : `${meta.polymerCount} 聚合物`
    );
  }
  if (meta?.organism) chips.push(meta.organism);
  if (meta?.gene) chips.push(`Gene: ${meta.gene}`);
  if (meta?.releaseDate) chips.push(meta.releaseDate);

  return (
    <div className="rounded-xl border border-indigo-500/30 bg-indigo-50/45 p-2.5 dark:border-indigo-700/40 dark:bg-indigo-950/20">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-indigo-900 dark:text-indigo-200">
          <Layers size={12.5} aria-hidden="true" />
          <span>3D 结构摘要</span>
          {isLoading && <Loader2 size={11} className="animate-spin opacity-75" />}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setInline3DOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md bg-indigo-700 px-2 py-0.5 text-[11px] font-medium text-indigo-50 shadow-xs transition-colors hover:bg-indigo-800 dark:bg-indigo-600 dark:hover:bg-indigo-500"
            title={`在侧栏内嵌交互预览 ${activeRef.label} 三维结构`}
          >
            <Box size={11} />
            <span>{inline3DOpen ? '收起 3D' : '内嵌 3D 预览'}</span>
            {inline3DOpen ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
          </button>
          <button
            type="button"
            onClick={() => {
              downloadChimeraXScript({
                type: activeRef.type,
                id: activeRef.id,
                label: activeRef.label,
                title: meta?.title,
                linkedIds: meta?.linkedIds,
                residues: detectedResidues,
                noteTitle: node.title,
              });
              toast.success(
                detectedResidues.length > 0
                  ? `已导出 ChimeraX 脚本（含 ${detectedResidues.length} 个残基高亮）`
                  : `已导出 ${activeRef.label} ChimeraX .cxc 脚本`
              );
            }}
            className="inline-flex items-center gap-0.5 rounded-md border border-emerald-400/60 bg-emerald-50/90 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-800 transition-colors hover:bg-emerald-100 dark:border-emerald-700/70 dark:bg-emerald-950/60 dark:text-emerald-200"
            title={
              detectedResidues.length > 0
                ? `一键导出 ChimeraX .cxc（自动高亮 ${detectedResidues.slice(0, 6).join(', ')}）`
                : `一键导出 ${activeRef.label} ChimeraX .cxc 脚本`
            }
          >
            <Download size={9.5} />
            <span>.cxc</span>
          </button>
          <a
            href={urls.entryUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-0.5 rounded-md border border-indigo-400/50 bg-white/85 px-1.5 py-0.5 text-[10.5px] font-medium text-indigo-900 transition-colors hover:bg-white dark:border-indigo-700/60 dark:bg-stone-900/70 dark:text-indigo-200"
            title={`打开官方数据库条目：${urls.entryUrl}`}
          >
            条目
            <ExternalLink size={9.5} className="opacity-70" />
          </a>
        </div>
      </div>

      {refs.length > 1 && (
        <div className="mb-2 flex flex-wrap gap-1">
          {refs.map((r, idx) => (
            <button
              key={`${r.type}:${r.id}`}
              type="button"
              onClick={() => setActiveIdx(idx)}
              className={cn(
                'rounded-md border px-1.5 py-0.5 font-mono text-[10.5px] font-medium transition-colors',
                idx === activeIdx
                  ? 'border-indigo-700 bg-indigo-700 text-indigo-50'
                  : 'border-indigo-300/70 bg-white/80 text-indigo-900 hover:bg-indigo-100/70 dark:border-indigo-800 dark:bg-stone-900/60 dark:text-indigo-200'
              )}
            >
              {r.label}
            </button>
          ))}
        </div>
      )}

      <div className="rounded-lg border border-indigo-200/80 bg-white/85 px-2.5 py-2 dark:border-indigo-800/50 dark:bg-stone-900/65">
        <div className="flex items-start gap-1.5">
          <span className={cn('shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold', style.badge)}>
            {style.name} · {meta?.id || activeRef.id}
          </span>
          {meta?.title && (
            <span className="line-clamp-2 text-[11.5px] font-medium leading-snug text-stone-800 dark:text-stone-100">
              {meta.title}
            </span>
          )}
        </div>

        {chips.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1">
            {chips.map((c) => (
              <span
                key={c}
                className="rounded bg-stone-100 px-1.5 py-0.5 text-[10.5px] text-stone-700 dark:bg-stone-800 dark:text-stone-300"
              >
                {c}
              </span>
            ))}
          </div>
        ) : !isLoading ? (
          <p className="mt-1.5 text-[11px] text-stone-500 dark:text-stone-400">
            暂未拉取到远程结构元数据，可直接点击上方「Mol* 3D 预览」或「条目」查看。
          </p>
        ) : null}

        {meta?.linkedIds && meta.linkedIds.length > 0 && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1 border-t border-stone-200/70 pt-1.5 text-[10.5px] text-stone-500 dark:border-stone-800 dark:text-stone-400">
            <span>关联结构：</span>
            {meta.linkedIds.map((lid) => (
              <span
                key={lid}
                className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200"
              >
                {lid}
              </span>
            ))}
          </div>
        )}
      </div>

      {inline3DOpen && (
        <div className="mt-2">
          <Structure3DCanvas
            target={{
              type: activeRef.type,
              id: activeRef.id,
              label: activeRef.label,
              title: meta?.title,
              resolution: meta?.resolution,
              method: meta?.method,
              linkedIds: meta?.linkedIds,
              residues: detectedResidues,
              noteTitle: node.title,
              entryUrl: urls.entryUrl,
              molstarUrl: urls.molstarUrl,
            } satisfies Structure3DTarget}
            height={250}
            onExpand={() => setModal3DOpen(true)}
          />
        </div>
      )}

      <Structure3DViewerDialog
        target={{
          type: activeRef.type,
          id: activeRef.id,
          label: activeRef.label,
          title: meta?.title,
          resolution: meta?.resolution,
          method: meta?.method,
          linkedIds: meta?.linkedIds,
          residues: detectedResidues,
          noteTitle: node.title,
          entryUrl: urls.entryUrl,
          molstarUrl: urls.molstarUrl,
        }}
        open={modal3DOpen}
        onOpenChange={setModal3DOpen}
      />
    </div>
  );
}
