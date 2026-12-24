import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

export type ResolvedCitationMeta = {
  url: string;
  idType: 'pmid' | 'pmc' | 'doi' | 'pdb' | 'uniprot' | 'other';
  idValue: string;
  title?: string;
  authors?: string;
  journal?: string;
  year?: string;
  doi?: string;
};

type CacheEntry = { meta: ResolvedCitationMeta; ts: number };
const CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 磁盘持久化缓存 30 天
const CACHE_FILE = join(process.cwd(), 'data', 'citation-meta-cache.json');
const metaCache = new Map<string, CacheEntry>();
let cacheLoaded = false;

const EUTILS_BASE = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const OPENALEX_BASE = 'https://api.openalex.org';
const RCSB_ENTRY_BASE = 'https://data.rcsb.org/rest/v1/core/entry';
const UNIPROT_BASE = 'https://rest.uniprot.org/uniprotkb';
const UA = 'SerendipLab/1.0 (research-agent)';

function ensureCacheLoaded(): void {
  if (cacheLoaded) return;
  cacheLoaded = true;
  try {
    if (!existsSync(CACHE_FILE)) return;
    const raw = readFileSync(CACHE_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, CacheEntry>;
    const now = Date.now();
    for (const [k, v] of Object.entries(parsed)) {
      if (v?.meta?.url && typeof v.ts === 'number' && now - v.ts <= CACHE_TTL_MS) {
        metaCache.set(k, v);
      }
    }
  } catch {
    // 忽略损坏缓存，重新构建
  }
}

function persistCacheToDisk(): void {
  try {
    mkdirSync(dirname(CACHE_FILE), { recursive: true });
    const obj: Record<string, CacheEntry> = {};
    for (const [k, v] of metaCache.entries()) obj[k] = v;
    const tmp = `${CACHE_FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify(obj), 'utf-8');
    renameSync(tmp, CACHE_FILE);
  } catch {
    // 磁盘只读或并发写失败时静默降级为内存缓存
  }
}

function getCached(url: string): ResolvedCitationMeta | null {
  ensureCacheLoaded();
  const hit = metaCache.get(url);
  if (!hit) return null;
  if (Date.now() - hit.ts > CACHE_TTL_MS) {
    metaCache.delete(url);
    return null;
  }
  return hit.meta;
}

function setCached(meta: ResolvedCitationMeta): void {
  ensureCacheLoaded();
  if (metaCache.size > 4000) {
    const firstKey = metaCache.keys().next().value;
    if (firstKey) metaCache.delete(firstKey);
  }
  metaCache.set(meta.url, { meta, ts: Date.now() });
}

function parseUrlTarget(url: string): { idType: ResolvedCitationMeta['idType']; idValue: string } {
  let m = url.match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d{4,9})/i);
  if (m) return { idType: 'pmid', idValue: m[1] };

  m = url.match(/pmc\.ncbi\.nlm\.nih\.gov\/articles\/PMC(\d{4,9})/i);
  if (m) return { idType: 'pmc', idValue: m[1] };

  m = url.match(/doi\.org\/(10\.\d{4,9}\/[^\s#?]+)/i);
  if (m) return { idType: 'doi', idValue: decodeURIComponent(m[1]) };

  m = url.match(/rcsb\.org\/structure\/([0-9][0-9A-Za-z]{3})/i);
  if (m) return { idType: 'pdb', idValue: m[1].toUpperCase() };

  m = url.match(/uniprot\.org\/uniprotkb\/([A-Z0-9]{6,10})/i);
  if (m) return { idType: 'uniprot', idValue: m[1].toUpperCase() };

  return { idType: 'other', idValue: url };
}

function formatAuthorsList(names: string[], max = 6): string {
  const clean = names.map((n) => n.trim()).filter(Boolean);
  if (clean.length === 0) return '';
  if (clean.length <= max) return clean.join(', ');
  return `${clean.slice(0, max).join(', ')}, et al.`;
}

function extractYear(raw?: string | number | null): string | undefined {
  if (raw == null) return undefined;
  const m = String(raw).match(/\b(19|20)\d{2}\b/);
  return m ? m[0] : undefined;
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 8000): Promise<T | null> {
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

async function resolvePubMedBatch(
  items: { url: string; pmid: string }[]
): Promise<ResolvedCitationMeta[]> {
  if (items.length === 0) return [];
  const results: ResolvedCitationMeta[] = [];
  const chunkSize = 80;

  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize);
    const ids = chunk.map((c) => c.pmid).join(',');
    const data = await fetchJsonWithTimeout<{
      result?: Record<
        string,
        {
          uid?: string;
          title?: string;
          authors?: { name?: string }[];
          fulljournalname?: string;
          source?: string;
          pubdate?: string;
          sortpubdate?: string;
          articleids?: { idtype?: string; value?: string }[];
        }
      >;
    }>(`${EUTILS_BASE}/esummary.fcgi?db=pubmed&retmode=json&id=${encodeURIComponent(ids)}`, 10000);

    const map = data?.result ?? {};
    for (const item of chunk) {
      const rec = map[item.pmid];
      if (!rec || !rec.title) continue;
      const authorNames = (rec.authors ?? []).map((a) => a.name ?? '').filter(Boolean);
      const doiEntry = (rec.articleids ?? []).find((a) => a.idtype === 'doi')?.value;
      const meta: ResolvedCitationMeta = {
        url: item.url,
        idType: 'pmid',
        idValue: item.pmid,
        title: rec.title.replace(/\.$/, '').trim(),
        authors: formatAuthorsList(authorNames),
        journal: rec.fulljournalname || rec.source || undefined,
        year: extractYear(rec.pubdate) || extractYear(rec.sortpubdate),
        doi: doiEntry,
      };
      setCached(meta);
      results.push(meta);
    }
  }
  return results;
}

async function resolvePmcBatch(
  items: { url: string; pmcId: string }[]
): Promise<ResolvedCitationMeta[]> {
  if (items.length === 0) return [];
  const results: ResolvedCitationMeta[] = [];
  const chunkSize = 60;

  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize);
    const ids = chunk.map((c) => c.pmcId).join(',');
    const data = await fetchJsonWithTimeout<{
      result?: Record<
        string,
        {
          title?: string;
          authors?: { name?: string }[];
          fulljournalname?: string;
          source?: string;
          pubdate?: string;
        }
      >;
    }>(`${EUTILS_BASE}/esummary.fcgi?db=pmc&retmode=json&id=${encodeURIComponent(ids)}`, 9000);

    const map = data?.result ?? {};
    for (const item of chunk) {
      const rec = map[item.pmcId];
      if (!rec || !rec.title) continue;
      const authorNames = (rec.authors ?? []).map((a) => a.name ?? '').filter(Boolean);
      const meta: ResolvedCitationMeta = {
        url: item.url,
        idType: 'pmc',
        idValue: `PMC${item.pmcId}`,
        title: rec.title.replace(/\.$/, '').trim(),
        authors: formatAuthorsList(authorNames),
        journal: rec.fulljournalname || rec.source || undefined,
        year: extractYear(rec.pubdate),
      };
      setCached(meta);
      results.push(meta);
    }
  }
  return results;
}

async function resolveDoiSingle(url: string, doi: string): Promise<ResolvedCitationMeta | null> {
  const data = await fetchJsonWithTimeout<{
    title?: string;
    publication_year?: number;
    authorships?: { author?: { display_name?: string } }[];
    primary_location?: { source?: { display_name?: string } };
  }>(`${OPENALEX_BASE}/works/doi:${encodeURIComponent(doi)}`, 6000);

  if (!data?.title) return null;
  const authorNames = (data.authorships ?? [])
    .map((a) => a.author?.display_name ?? '')
    .filter(Boolean);
  const meta: ResolvedCitationMeta = {
    url,
    idType: 'doi',
    idValue: doi,
    title: data.title.trim(),
    authors: formatAuthorsList(authorNames),
    journal: data.primary_location?.source?.display_name,
    year: extractYear(data.publication_year),
    doi,
  };
  setCached(meta);
  return meta;
}

async function resolvePdbSingle(url: string, pdbId: string): Promise<ResolvedCitationMeta | null> {
  const data = await fetchJsonWithTimeout<{
    struct?: { title?: string };
    audit_author?: { name?: string }[];
    rcsb_accession_info?: { initial_release_date?: string };
  }>(`${RCSB_ENTRY_BASE}/${encodeURIComponent(pdbId)}`, 6000);

  if (!data?.struct?.title) return null;
  const authorNames = (data.audit_author ?? []).map((a) => a.name ?? '').filter(Boolean);
  const meta: ResolvedCitationMeta = {
    url,
    idType: 'pdb',
    idValue: pdbId,
    title: data.struct.title.trim(),
    authors: formatAuthorsList(authorNames),
    journal: 'RCSB PDB',
    year: extractYear(data.rcsb_accession_info?.initial_release_date),
  };
  setCached(meta);
  return meta;
}

async function resolveUniProtSingle(url: string, acc: string): Promise<ResolvedCitationMeta | null> {
  const data = await fetchJsonWithTimeout<{
    proteinDescription?: {
      recommendedName?: { fullName?: { value?: string } };
      submittedName?: { fullName?: { value?: string } }[];
    };
    organism?: { scientificName?: string };
    genes?: { geneName?: { value?: string } }[];
  }>(`${UNIPROT_BASE}/${encodeURIComponent(acc)}.json`, 6000);

  const proteinName =
    data?.proteinDescription?.recommendedName?.fullName?.value ??
    data?.proteinDescription?.submittedName?.[0]?.fullName?.value;
  if (!proteinName) return null;
  const gene = data?.genes?.[0]?.geneName?.value;
  const org = data?.organism?.scientificName;
  const meta: ResolvedCitationMeta = {
    url,
    idType: 'uniprot',
    idValue: acc,
    title: gene ? `${gene} — ${proteinName}` : proteinName,
    authors: org ? `Organism: ${org}` : undefined,
    journal: 'UniProtKB',
  };
  setCached(meta);
  return meta;
}

export async function POST(req: Request) {
  try {
    ensureCacheLoaded();
    const body = (await req.json()) as { urls?: unknown };
    const rawUrls = Array.isArray(body?.urls)
      ? body.urls.filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u))
      : [];
    const uniqueUrls = Array.from(new Set(rawUrls)).slice(0, 150);

    const out: Record<string, ResolvedCitationMeta> = {};
    const pmids: { url: string; pmid: string }[] = [];
    const pmcs: { url: string; pmcId: string }[] = [];
    const dois: { url: string; doi: string }[] = [];
    const pdbs: { url: string; pdbId: string }[] = [];
    const uniprots: { url: string; acc: string }[] = [];

    for (const url of uniqueUrls) {
      const cached = getCached(url);
      if (cached) {
        out[url] = cached;
        continue;
      }
      const parsed = parseUrlTarget(url);
      if (parsed.idType === 'pmid') pmids.push({ url, pmid: parsed.idValue });
      else if (parsed.idType === 'pmc') pmcs.push({ url, pmcId: parsed.idValue });
      else if (parsed.idType === 'doi') dois.push({ url, doi: parsed.idValue });
      else if (parsed.idType === 'pdb') pdbs.push({ url, pdbId: parsed.idValue });
      else if (parsed.idType === 'uniprot') uniprots.push({ url, acc: parsed.idValue });
    }

    let newlyFetched = 0;
    const tasks: Promise<void>[] = [];

    if (pmids.length > 0) {
      tasks.push(
        resolvePubMedBatch(pmids).then((list) => {
          for (const m of list) {
            out[m.url] = m;
            newlyFetched++;
          }
        })
      );
    }
    if (pmcs.length > 0) {
      tasks.push(
        resolvePmcBatch(pmcs).then((list) => {
          for (const m of list) {
            out[m.url] = m;
            newlyFetched++;
          }
        })
      );
    }
    for (const d of dois.slice(0, 12)) {
      tasks.push(
        resolveDoiSingle(d.url, d.doi).then((m) => {
          if (m) {
            out[m.url] = m;
            newlyFetched++;
          }
        })
      );
    }
    for (const p of pdbs.slice(0, 12)) {
      tasks.push(
        resolvePdbSingle(p.url, p.pdbId).then((m) => {
          if (m) {
            out[m.url] = m;
            newlyFetched++;
          }
        })
      );
    }
    for (const u of uniprots.slice(0, 12)) {
      tasks.push(
        resolveUniProtSingle(u.url, u.acc).then((m) => {
          if (m) {
            out[m.url] = m;
            newlyFetched++;
          }
        })
      );
    }

    await Promise.allSettled(tasks);
    if (newlyFetched > 0) {
      persistCacheToDisk();
    }

    return NextResponse.json({
      meta: out,
      resolvedCount: Object.keys(out).length,
      cachedOnDisk: true,
    });
  } catch (err) {
    return NextResponse.json(
      { meta: {}, resolvedCount: 0, error: err instanceof Error ? err.message : 'resolve failed' },
      { status: 200 }
    );
  }
}
