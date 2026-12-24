import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

export type StructureType = 'pdb' | 'emdb' | 'alphafold';

export type StructureMeta = {
  type: StructureType;
  id: string;
  title?: string;
  method?: string;
  resolution?: string;
  organism?: string;
  gene?: string;
  releaseDate?: string;
  molecularWeight?: string;
  polymerCount?: number;
  ligandCount?: number;
  sequenceLength?: number;
  meanPlddt?: number;
  linkedIds?: string[];
  entryUrl: string;
  molstarUrl: string;
};

type CacheEntry = { meta: StructureMeta; ts: number };
const CACHE_TTL_MS = 1000 * 60 * 60 * 24; // 24h 内存缓存
const cache = new Map<string, CacheEntry>();
const UA = 'SerendipLab/1.0 (structural-biology-agent)';

const RCSB_ENTRY_BASE = 'https://data.rcsb.org/rest/v1/core/entry';
const RCSB_STRUCTURE_BASE = 'https://www.rcsb.org/structure';
const EMDB_BASE = 'https://www.ebi.ac.uk/emdb';
const ALPHAFOLD_BASE = 'https://alphafold.ebi.ac.uk';
const MOLSTAR_BASE = 'https://molstar.org/viewer/';

async function fetchJson<T>(url: string, timeoutMs = 8000): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function resolvePdb(rawId: string): Promise<StructureMeta | null> {
  const id = rawId.toUpperCase();
  if (!/^[0-9][A-Z0-9]{3}$/.test(id)) return null;
  const entryUrl = `${RCSB_STRUCTURE_BASE}/${id}`;
  const molstarUrl = `${MOLSTAR_BASE}?pdb=${id}`;
  const data = await fetchJson<{
    struct?: { title?: string };
    exptl?: Array<{ method?: string }>;
    rcsb_accession_info?: { initial_release_date?: string };
    rcsb_entry_info?: {
      resolution_combined?: number[];
      polymer_entity_count?: number;
      nonpolymer_entity_count?: number;
      molecular_weight?: number;
    };
    rcsb_entry_container_identifiers?: {
      emdb_ids?: string[];
    };
  }>(`${RCSB_ENTRY_BASE}/${id}`);

  if (!data) {
    return { type: 'pdb', id, entryUrl, molstarUrl };
  }

  const resVal = data.rcsb_entry_info?.resolution_combined?.[0];
  const mw = data.rcsb_entry_info?.molecular_weight;
  return {
    type: 'pdb',
    id,
    title: data.struct?.title?.trim(),
    method: data.exptl?.[0]?.method?.trim(),
    resolution: typeof resVal === 'number' && Number.isFinite(resVal) ? `${resVal.toFixed(2)} Å` : undefined,
    releaseDate: data.rcsb_accession_info?.initial_release_date?.slice(0, 10),
    polymerCount: data.rcsb_entry_info?.polymer_entity_count,
    ligandCount: data.rcsb_entry_info?.nonpolymer_entity_count,
    molecularWeight: typeof mw === 'number' && Number.isFinite(mw) ? `${mw.toFixed(1)} kDa` : undefined,
    linkedIds: data.rcsb_entry_container_identifiers?.emdb_ids?.slice(0, 3),
    entryUrl,
    molstarUrl,
  };
}

async function resolveEmdb(rawId: string): Promise<StructureMeta | null> {
  const digits = rawId.replace(/^EMD-?/i, '').trim();
  if (!/^\d{4,6}$/.test(digits)) return null;
  const id = `EMD-${digits}`;
  const entryUrl = `${EMDB_BASE}/${id}`;
  const molstarUrl = `${MOLSTAR_BASE}?emdb=${id}`;

  const data = await fetchJson<{
    admin?: {
      title?: string;
      key_dates?: { map_release?: string };
    };
    structure_determination_list?: {
      structure_determination?: Array<{
        method?: string;
        image_processing?: Array<{
          final_reconstruction?: {
            resolution?: { valueOf_?: number | string };
          };
        }>;
      }>;
    };
    crossreferences?: {
      pdb_list?: {
        pdb_reference?: Array<{ pdb_id?: string }>;
      };
    };
  }>(`${EMDB_BASE}/api/entry/${id}`);

  if (!data) {
    return { type: 'emdb', id, entryUrl, molstarUrl };
  }

  const det = data.structure_determination_list?.structure_determination?.[0];
  const rawRes = det?.image_processing?.[0]?.final_reconstruction?.resolution?.valueOf_;
  const resNum = rawRes != null ? Number(rawRes) : NaN;
  const fittedPdbs = (data.crossreferences?.pdb_list?.pdb_reference || [])
    .map((x) => x.pdb_id?.toUpperCase())
    .filter((x): x is string => Boolean(x))
    .slice(0, 4);

  return {
    type: 'emdb',
    id,
    title: data.admin?.title?.trim(),
    method: det?.method?.trim() || 'Cryo-EM',
    resolution: Number.isFinite(resNum) ? `${resNum.toFixed(2)} Å` : undefined,
    releaseDate: data.admin?.key_dates?.map_release?.slice(0, 10),
    linkedIds: fittedPdbs.length ? fittedPdbs.map((p) => `PDB:${p}`) : undefined,
    entryUrl,
    molstarUrl,
  };
}

async function resolveAlphaFold(rawId: string): Promise<StructureMeta | null> {
  const clean = rawId
    .trim()
    .replace(/^AF-/i, '')
    .replace(/-F\d+(?:-model_v\d+)?$/i, '')
    .toUpperCase();
  if (!/^[A-Z0-9]{6,10}$/.test(clean)) return null;
  const entryUrl = `${ALPHAFOLD_BASE}/entry/${clean}`;
  const molstarUrl = `${MOLSTAR_BASE}?afdb=${clean}`;

  const arr = await fetchJson<
    Array<{
      entryId?: string;
      uniprotDescription?: string;
      organismScientificName?: string;
      gene?: string;
      uniprotEnd?: number;
      globalMetricValue?: number;
      modelCreatedDate?: string;
      latestVersion?: number;
    }>
  >(`${ALPHAFOLD_BASE}/api/prediction/${clean}`);

  const item = Array.isArray(arr) ? arr[0] : null;
  if (!item) {
    return { type: 'alphafold', id: `AF-${clean}-F1`, entryUrl, molstarUrl };
  }

  return {
    type: 'alphafold',
    id: item.entryId || `AF-${clean}-F1`,
    title: item.uniprotDescription?.trim(),
    method: item.latestVersion ? `AlphaFold2 v${item.latestVersion}` : 'AlphaFold2',
    organism: item.organismScientificName?.trim(),
    gene: item.gene?.trim(),
    sequenceLength: typeof item.uniprotEnd === 'number' ? item.uniprotEnd : undefined,
    meanPlddt:
      typeof item.globalMetricValue === 'number' && Number.isFinite(item.globalMetricValue)
        ? Math.round(item.globalMetricValue * 10) / 10
        : undefined,
    releaseDate: item.modelCreatedDate?.slice(0, 10),
    entryUrl,
    molstarUrl,
  };
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const type = String(searchParams.get('type') || '').toLowerCase() as StructureType;
  const rawId = String(searchParams.get('id') || '').trim();

  if (!['pdb', 'emdb', 'alphafold'].includes(type) || !rawId) {
    return NextResponse.json({ error: '缺少合法的 type (pdb|emdb|alphafold) 或 id' }, { status: 400 });
  }

  const key = `${type}:${rawId.toUpperCase()}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.ts <= CACHE_TTL_MS) {
    return NextResponse.json({ meta: cached.meta, cached: true });
  }

  let meta: StructureMeta | null = null;
  if (type === 'pdb') meta = await resolvePdb(rawId);
  else if (type === 'emdb') meta = await resolveEmdb(rawId);
  else if (type === 'alphafold') meta = await resolveAlphaFold(rawId);

  if (!meta) {
    return NextResponse.json({ error: '无法识别该结构编号' }, { status: 400 });
  }

  if (cache.size > 500) {
    const first = cache.keys().next().value;
    if (first) cache.delete(first);
  }
  cache.set(key, { meta, ts: Date.now() });

  return NextResponse.json({ meta, cached: false });
}
