// source-registry.ts — P1 VerifiedSourceRegistry（防幻觉引用校验 + 自动收割工具真实引用）
import { upsertVerifiedSource, findVerifiedSource, countVerifiedSources, listNodes } from './db'

export type NormalizedRef = {
  refKey: string
  kind: 'pmid' | 'pmcid' | 'doi' | 'uniprot' | 'pdb' | 'gene' | 'clinvar' | 'taxid' | 'openalex' | 'nct' | 'emdb' | 'chembl' | 'url'
}

/** 将各类生物文献/数据库引用字符串或 URL 归一化为标准 refKey */
export function normalizeSourceRef(raw: string): NormalizedRef | null {
  const s = String(raw || '').trim()
  if (!s) return null

  // 1) PMID（含 PubMed 路径）
  const pmidM = s.match(/(?:^|\b)PMID\s*[:#]?\s*(\d{5,9})\b/i) || s.match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d{5,9})/i)
  if (pmidM) return { refKey: `PMID:${pmidM[1]}`, kind: 'pmid' }

  // 2) PMCID
  const pmcM = s.match(/\b(PMC\d{4,10})\b/i)
  if (pmcM) return { refKey: `PMCID:${pmcM[1].toUpperCase()}`, kind: 'pmcid' }

  // 3) DOI
  const doiM =
    s.match(/(?:doi\s*[:=]?\s*|doi\.org\/)(10\.\d{4,9}\/[^\s,;)\]]+)/i) ||
    s.match(/\b(10\.\d{4,9}\/[^\s,;)\]]+)/i)
  if (doiM) {
    const doi = doiM[1].replace(/[.,;]+$/, '').toLowerCase()
    return { refKey: `DOI:${doi}`, kind: 'doi' }
  }

  // 4) UniProt Accession
  const upM = s.match(/(?:uniprot\s*[:#]?\s*|uniprotkb\/)([A-Z0-9]{6,10})\b/i)
  if (upM) return { refKey: `UNIPROT:${upM[1].toUpperCase()}`, kind: 'uniprot' }

  // 5) RCSB PDB ID
  const pdbM = s.match(/(?:pdb\s*[:#]?\s*|structure\/)([0-9][A-Za-z0-9]{3})\b/i)
  if (pdbM) return { refKey: `PDB:${pdbM[1].toUpperCase()}`, kind: 'pdb' }

  // 6) NCBI Gene
  const geneM = s.match(/(?:(?:ncbi\s*)?gene\s*[:#]?\s*|\/gene\/)(\d{1,10})\b/i)
  if (geneM) return { refKey: `GENE:${geneM[1]}`, kind: 'gene' }

  // 7) ClinVar
  const cvM = s.match(/(?:clinvar\s*[:#]?\s*|variation\/)(\d{1,10})\b/i)
  if (cvM) return { refKey: `CLINVAR:${cvM[1]}`, kind: 'clinvar' }

  // 8) Taxonomy
  const taxM = s.match(/(?:tax(?:id|onomy)\s*[:#]?\s*)(\d{1,10})\b/i)
  if (taxM) return { refKey: `TAXID:${taxM[1]}`, kind: 'taxid' }

  // 9) OpenAlex Work ID
  const oaM = s.match(/(?:openalex\.org\/)?(W\d{6,12})\b/i)
  if (oaM) return { refKey: `OPENALEX:${oaM[1].toUpperCase()}`, kind: 'openalex' }

  // 9.5) ClinicalTrials NCT ID
  const nctM = s.match(/\b(NCT\d{8})\b/i)
  if (nctM) return { refKey: `NCT:${nctM[1].toUpperCase()}`, kind: 'nct' }

  // 9.6) EMDB ID (EMD-12345 / EMDB:12345)
  const emdM = s.match(/(?:^|\b)(?:EMD[-:\s]?|EMDB[-:\s#]?)(\d{4,6})\b/i)
  if (emdM) return { refKey: `EMD-${emdM[1]}`, kind: 'emdb' }

  // 9.7) ChEMBL ID (CHEMBL25 / ChEMBL:25)
  const chemblM = s.match(/\bCHEMBL[:\s#]?(\d{1,10})\b/i)
  if (chemblM) return { refKey: `CHEMBL${chemblM[1]}`, kind: 'chembl' }

  // 10) 通用 HTTP(S) URL
  if (/^https?:\/\/\S+/i.test(s)) {
    const cleanUrl = s.replace(/[.,;)\]]+$/, '')
    return { refKey: `URL:${cleanUrl.toLowerCase()}`, kind: 'url' }
  }

  return null
}

/** 工具执行成功后自动收割真实返回的文献/蛋白/结构/网页引用，写入会话级注册表 */
export function harvestSourcesFromToolOutput(sessionId: string, toolName: string, obs: unknown): number {
  if (!obs || typeof obs !== 'object') return 0
  const o = obs as Record<string, any>
  let count = 0

  const reg = (rawRef: string | undefined | null, title?: string, explicitUrl?: string) => {
    if (!rawRef) return
    const norm = normalizeSourceRef(rawRef)
    if (!norm) return
    upsertVerifiedSource(sessionId, {
      refKey: norm.refKey,
      kind: norm.kind,
      title: title || '',
      url: explicitUrl || '',
      tool: toolName,
    })
    count++
  }

  // pubmed_search / europepmc_search / openalex_search / web_search
  if (Array.isArray(o.results)) {
    for (const r of o.results) {
      if (!r || typeof r !== 'object') continue
      const title = String(r.title || '')
      if (r.pmid) reg(`PMID:${r.pmid}`, title)
      if (r.pmcid) reg(String(r.pmcid), title)
      if (r.doi) reg(String(r.doi), title, /^https?:\/\//i.test(String(r.doi)) ? String(r.doi) : undefined)
      if (r.openalexId) reg(String(r.openalexId), title)
      if (r.url) reg(String(r.url), title, String(r.url))
    }
  }

  // pubmed_fetch
  if (Array.isArray(o.articles)) {
    for (const a of o.articles) {
      if (a?.pmid) reg(`PMID:${a.pmid}`, String(a.title || ''))
    }
  }

  // europepmc_fulltext
  if (o.pmcid) {
    reg(String(o.pmcid), String(o.title || ''))
  }

  // openalex_citations (anchor + citedBy + references)
  if (o.anchor && typeof o.anchor === 'object') {
    const a = o.anchor
    const t = String(a.title || '')
    if (a.id) reg(String(a.id), t)
    if (a.doi) reg(String(a.doi), t, /^https?:\/\//i.test(String(a.doi)) ? String(a.doi) : undefined)
  }
  for (const listKey of ['citedBy', 'references'] as const) {
    if (Array.isArray(o[listKey])) {
      for (const w of o[listKey]) {
        if (!w || typeof w !== 'object') continue
        const t = String(w.title || '')
        if (w.openalexId) reg(String(w.openalexId), t)
        if (w.doi) reg(String(w.doi), t, /^https?:\/\//i.test(String(w.doi)) ? String(w.doi) : undefined)
      }
    }
  }

  // uniprot_search
  if (Array.isArray(o.proteins)) {
    for (const p of o.proteins) {
      if (p?.accession) reg(`UniProt:${p.accession}`, String(p.name || p.gene || ''))
    }
  }

  // ncbi_gene
  if (Array.isArray(o.genes)) {
    for (const g of o.genes) {
      if (g?.geneId) reg(`Gene:${g.geneId}`, String(g.symbol || g.description || ''))
    }
  }

  // pdb_search
  if (Array.isArray(o.entries)) {
    for (const e of o.entries) {
      if (e?.id) reg(`PDB:${e.id}`, String(e.title || ''))
    }
  }

  // taxonomy_search
  if (Array.isArray(o.taxa)) {
    for (const t of o.taxa) {
      if (t?.taxid) reg(`TaxID:${t.taxid}`, String(t.scientificName || ''))
    }
  }

  // clinvar_search
  if (Array.isArray(o.variants)) {
    for (const v of o.variants) {
      if (v?.id) reg(`ClinVar:${v.id}`, String(v.title || ''))
    }
  }

  // clinicaltrials_search
  if (Array.isArray(o.trials)) {
    for (const tr of o.trials) {
      if (tr?.nctId) reg(String(tr.nctId), String(tr.title || ''), tr.url ? String(tr.url) : undefined)
    }
  }

  // alphafold_lookup
  if (Array.isArray(o.models)) {
    for (const m of o.models) {
      if (o.uniprot) reg(`UniProt:${o.uniprot}`, String(m.gene || m.entryId || ''), m.url ? String(m.url) : undefined)
      if (m?.url) reg(String(m.url), String(m.entryId || ''), String(m.url))
    }
  }

  // emdb_search
  if (Array.isArray(o.maps)) {
    for (const m of o.maps) {
      if (!m || typeof m !== 'object') continue
      const title = String(m.title || m.sampleName || '')
      if (m.emdbId) reg(String(m.emdbId), title, m.url ? String(m.url) : undefined)
      if (m.pmid) reg(`PMID:${m.pmid}`, title)
      if (Array.isArray(m.fittedPdbs)) {
        for (const pid of m.fittedPdbs) reg(`PDB:${pid}`, title)
      }
    }
  }

  // chembl_lookup (targets / molecules / mechanisms / bioactivities)
  if (Array.isArray(o.targets)) {
    for (const t of o.targets) {
      if (t?.chemblId) reg(String(t.chemblId), String(t.name || ''), t.url ? String(t.url) : undefined)
    }
  }
  if (Array.isArray(o.molecules)) {
    for (const m of o.molecules) {
      if (m?.chemblId) reg(String(m.chemblId), String(m.name || ''), m.url ? String(m.url) : undefined)
    }
  }
  if (Array.isArray(o.mechanisms)) {
    for (const m of o.mechanisms) {
      if (m?.moleculeChemblId) reg(String(m.moleculeChemblId), String(m.mechanism || ''), m.url ? String(m.url) : undefined)
    }
  }
  if (Array.isArray(o.bioactivities)) {
    for (const a of o.bioactivities) {
      if (a?.moleculeChemblId) reg(String(a.moleculeChemblId), String(a.moleculeName || a.assayDesc || ''), a.url ? String(a.url) : undefined)
      if (a?.pmid) reg(`PMID:${a.pmid}`, String(a.moleculeName || ''))
    }
  }

  // web_read / string_interactions / chembl_lookup
  if (o.url && typeof o.url === 'string') {
    reg(o.url, String(o.title || o.query || ''), o.url)
  }

  return count
}

export type VerifyResult = {
  checked: boolean
  verified: boolean
  canonicalRef?: string
  canonicalUrl?: string
  matchedTitle?: string
  warning?: string
}

/** 核验 sourceRef / sourceUrl 是否真实出现在本会话工具返回结果（或已有证据墙）中 */
export function verifySourceRef(
  sessionId: string,
  sourceRef?: string | null,
  sourceUrl?: string | null
): VerifyResult {
  const candidates: NormalizedRef[] = []
  if (sourceRef) {
    const n = normalizeSourceRef(sourceRef)
    if (n) candidates.push(n)
  }
  if (sourceUrl) {
    const n = normalizeSourceRef(sourceUrl)
    if (n) candidates.push(n)
  }
  if (!candidates.length) {
    return { checked: false, verified: true }
  }

  // 1) 查本会话 VerifiedSourceRegistry
  for (const c of candidates) {
    const hit = findVerifiedSource(sessionId, c.refKey)
    if (hit) {
      return {
        checked: true,
        verified: true,
        canonicalRef: hit.refKey,
        canonicalUrl: hit.url || undefined,
        matchedTitle: hit.title || undefined,
      }
    }
  }

  // 2) 兼容既有会话（如示例案件或升级前的老会话）：若注册表为空，回退检查已有证据墙节点中的引用
  if (countVerifiedSources(sessionId) === 0) {
    const wallRefs = new Set<string>()
    for (const n of listNodes(sessionId)) {
      const nr = n.sourceRef ? normalizeSourceRef(n.sourceRef) : null
      const nu = n.sourceUrl ? normalizeSourceRef(n.sourceUrl) : null
      if (nr) wallRefs.add(nr.refKey)
      if (nu) wallRefs.add(nu.refKey)
    }
    for (const c of candidates) {
      if (wallRefs.has(c.refKey)) {
        return {
          checked: true,
          verified: true,
          canonicalRef: c.refKey,
        }
      }
    }
  }

  const primary = candidates[0]
  return {
    checked: true,
    verified: false,
    canonicalRef: primary.refKey,
    warning: `引用 ${primary.refKey} 未在本会话的工具检索结果中出现（疑似记忆编造或拼写错误），已标记 unverified-ref 并下调置信度。请先调用 pubmed_search / europepmc_search / openalex_search 核实后再更新。`,
  }
}

/** 生成确定性的工具缓存键（对参数键排序） */
export function buildToolCacheKey(toolName: string, args: unknown): string {
  const stable = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(stable)
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {}
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        const val = (v as Record<string, unknown>)[k]
        if (val !== undefined) out[k] = stable(val)
      }
      return out
    }
    return typeof v === 'string' ? v.trim() : v
  }
  return `${toolName}:${JSON.stringify(stable(args ?? {}))}`
}
