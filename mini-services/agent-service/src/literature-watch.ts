// literature-watch.ts — 案卷「一键追新」：基于当前案卷关键词与已有 PMID/DOI 去重，检索近 N 天 PubMed / bioRxiv 新文献
import { getSessionRow, listNodes, listQuestions, type BoardNode, type ResearchQuestion } from './db'
import { normalizeSourceRef } from './source-registry'
import { getJson } from './tools/http'
import { decodeEntities } from './util'

const EPMC_BASE = 'https://www.ebi.ac.uk/europepmc/webservices/rest'

export type WatchSource = 'pubmed' | 'biorxiv'

export type WatchCandidate = {
  id: string
  source: WatchSource
  title: string
  abstract: string
  journal: string
  publishedDate: string
  firstAuthor: string
  pmid: string
  doi: string
  preprintId: string
  url: string
  sourceRef: string
}

export type LiteratureWatchResult = {
  sessionId: string
  query: string
  suggestedKeywords: string[]
  days: number
  fromDate: string
  toDate: string
  scannedAt: number
  stats: {
    pubmedRaw: number
    biorxivRaw: number
    skippedExisting: number
    newCount: number
    existingRefCount: number
  }
  warnings: string[]
  items: WatchCandidate[]
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'under', 'between',
  'through', 'during', 'before', 'after', 'about', 'against', 'within', 'without', 'using',
  'based', 'study', 'studies', 'analysis', 'review', 'paper', 'data', 'evidence', 'model',
  'models', 'effect', 'effects', 'role', 'roles', 'function', 'functions', 'mechanism',
  'mechanisms', 'pathway', 'pathways', 'protein', 'proteins', 'gene', 'genes', 'cell',
  'cells', 'cellular', 'human', 'mouse', 'mice', 'patient', 'patients', 'clinical', 'disease',
  'novel', 'new', 'high', 'low', 'via', 'can', 'may', 'are', 'was', 'were', 'has', 'have',
  'not', 'but', 'all', 'its', 'our', 'their', 'which', 'when', 'where', 'how', 'why', 'what',
  'type', 'state', 'states', 'complex', 'structure', 'structural', 'activity', 'expression',
  'regulation', 'binding', 'interaction', 'interactions', 'target', 'targets', 'potential',
  'hypothesis', 'question', 'gap', 'source', 'insight', 'pmid', 'pmcid', 'doi', 'uniprot',
  'pdb', 'emdb', 'chembl', 'nct', 'http', 'https', 'www', 'org', 'com', 'gov', 'pubmed',
])

const ID_NOISE_RE = /^(?:pmid|pmc|doi|pdb|emd|emdb|chembl|nct|taxid|uniprot|w\d{6,}|\d+[a-z]?)$/i

/** 从案卷标题、研究问题与证据墙节点中自动提取高信号英文检索关键词 */
export function extractSessionWatchKeywords(
  sessionTitle: string,
  nodes: Pick<BoardNode, 'kind' | 'title' | 'tags' | 'starred'>[],
  questions: Pick<ResearchQuestion, 'text'>[] = []
): { query: string; suggestedKeywords: string[] } {
  const scores = new Map<string, { display: string; score: number }>()

  const addText = (raw: string, weight: number) => {
    const s = String(raw || '')
    // 提取有意义的英文科研词项（支持带连字符的术语如 cryo-EM / SARS-CoV-2 / alpha-synuclein / TMC1）
    const matches = s.match(/[A-Za-z][A-Za-z0-9-]{2,28}/g) || []
    for (const rawTok of matches) {
      const tok = rawTok.replace(/^-+|-+$/g, '')
      if (tok.length < 3) continue
      const low = tok.toLowerCase()
      if (STOPWORDS.has(low) || ID_NOISE_RE.test(low)) continue
      if (/^\d+$/.test(low)) continue
      // 蛋白/基因/缩写（含大写字母或数字，如 TMC1, PIEZO1, Cryo-EM, ATP5F1A）适当加权
      const isSymbol = /[A-Z].*[A-Z0-9]|[0-9]/.test(tok) && tok.length <= 14
      const delta = weight * (isSymbol ? 1.8 : 1.0)
      const prev = scores.get(low)
      if (prev) {
        prev.score += delta
        if (/[A-Z]/.test(tok) && !/[A-Z]/.test(prev.display)) prev.display = tok
      } else {
        scores.set(low, { display: tok, score: delta })
      }
    }
  }

  addText(sessionTitle, 3.0)
  for (const q of questions) addText(q.text, 2.5)
  for (const n of nodes) {
    const baseWeight =
      n.kind === 'question'
        ? 3.0
        : n.kind === 'hypothesis'
          ? 2.2
          : n.kind === 'insight'
            ? 1.8
            : 1.0
    const starBoost = n.starred ? 1.4 : 1.0
    addText(n.title, baseWeight * starBoost)
    for (const t of n.tags || []) {
      addText(t, 1.6 * starBoost)
    }
  }

  const ranked = [...scores.values()]
    .sort((a, b) => b.score - a.score || a.display.localeCompare(b.display))
    .map((x) => x.display)

  const suggestedKeywords = ranked.slice(0, 10)
  const topTerms = suggestedKeywords.slice(0, 4)
  const query =
    topTerms.length >= 3
      ? `${topTerms[0]} AND (${topTerms.slice(1).join(' OR ')})`
      : topTerms.join(' ')

  return { query, suggestedKeywords }
}

/** 收集当前案卷中已出现过的全部 PMID 与 DOI（用于追新去重） */
export function collectExistingRefs(
  nodes: Pick<BoardNode, 'sourceRef' | 'sourceUrl' | 'content' | 'detail'>[]
): { pmids: Set<string>; dois: Set<string> } {
  const pmids = new Set<string>()
  const dois = new Set<string>()

  const harvestString = (raw: string | undefined | null) => {
    const s = String(raw || '')
    if (!s) return
    const direct = normalizeSourceRef(s)
    if (direct?.kind === 'pmid') pmids.add(direct.refKey.replace(/^PMID:/i, ''))
    if (direct?.kind === 'doi') dois.add(direct.refKey.replace(/^DOI:/i, '').toLowerCase())

    for (const m of s.matchAll(/\bPMID\s*[:#]?\s*(\d{5,9})\b/gi)) {
      pmids.add(m[1])
    }
    for (const m of s.matchAll(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d{5,9})/gi)) {
      pmids.add(m[1])
    }
    for (const m of s.matchAll(/\b(10\.\d{4,9}\/[^\s,;)\]"'<>]+)/gi)) {
      dois.add(m[1].replace(/[.,;]+$/, '').toLowerCase())
    }
  }

  for (const n of nodes) {
    harvestString(n.sourceRef)
    harvestString(n.sourceUrl)
    harvestString(n.content)
    harvestString(n.detail)
  }

  return { pmids, dois }
}

/** 对多源候选文献按案卷已有 PMID/DOI 去重，并对 PubMed vs bioRxiv 同 DOI 去重（优先保留 PubMed 正式版） */
export function deduplicateWatchCandidates(
  candidates: WatchCandidate[],
  existing: { pmids: Set<string>; dois: Set<string> }
): { items: WatchCandidate[]; skippedExisting: number } {
  let skippedExisting = 0
  const byKey = new Map<string, WatchCandidate>()

  // 先处理 PubMed，再处理 bioRxiv，确保同一 DOI 优先保留同行评议版本
  const ordered = [...candidates].sort((a, b) => {
    if (a.source !== b.source) return a.source === 'pubmed' ? -1 : 1
    return (b.publishedDate || '').localeCompare(a.publishedDate || '')
  })

  for (const item of ordered) {
    const pmid = item.pmid.trim()
    const doi = item.doi.trim().toLowerCase()

    if ((pmid && existing.pmids.has(pmid)) || (doi && existing.dois.has(doi))) {
      skippedExisting++
      continue
    }

    const dedupKey = doi ? `doi:${doi}` : pmid ? `pmid:${pmid}` : `title:${item.title.toLowerCase().slice(0, 80)}`
    if (byKey.has(dedupKey)) continue
    byKey.set(dedupKey, item)
  }

  const items = [...byKey.values()].sort((a, b) =>
    (b.publishedDate || '').localeCompare(a.publishedDate || '')
  )

  return { items, skippedExisting }
}

function fmtIsoDate(d: Date): string {
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

async function fetchRecentPubmed(query: string, fromDate: string, toDate: string, max: number): Promise<WatchCandidate[]> {
  const fullQuery = `(${query}) AND SRC:MED AND FIRST_PDATE:[${fromDate} TO ${toDate}]`
  const url = `${EPMC_BASE}/search?query=${encodeURIComponent(fullQuery)}&format=json&pageSize=${max}&resultType=core&sort=P_PDATE_D%20desc`
  const j = await getJson(url)
  const list: any[] = j?.resultList?.result || []
  return list
    .map((r: any): WatchCandidate => {
      const pmid = r?.pmid ? String(r.pmid).trim() : ''
      const doi = r?.doi ? String(r.doi).trim() : ''
      const title = decodeEntities(String(r?.title || '').replace(/<[^>]+>/g, '').trim())
      const abstract = decodeEntities(String(r?.abstractText || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 2200)
      const firstAuthor = r?.authorString ? String(r.authorString).split(',')[0].trim() : ''
      const publishedDate = String(r?.firstPublicationDate || r?.pubYear || '')
      const sourceRef = pmid ? `PMID:${pmid}` : doi ? `DOI:${doi}` : ''
      const link = pmid
        ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`
        : doi
          ? `https://doi.org/${doi}`
          : ''
      return {
        id: `pubmed:${pmid || doi || title.slice(0, 32)}`,
        source: 'pubmed',
        title,
        abstract,
        journal: String(r?.journalTitle || r?.journal || 'PubMed'),
        publishedDate,
        firstAuthor,
        pmid,
        doi,
        preprintId: '',
        url: link,
        sourceRef,
      }
    })
    .filter((x) => Boolean(x.title))
}

async function fetchRecentBiorxiv(query: string, fromDate: string, toDate: string, max: number): Promise<WatchCandidate[]> {
  const fullQuery = `(${query}) AND SRC:PPR AND (PUBLISHER:"bioRxiv" OR PUBLISHER:"medRxiv") AND FIRST_PDATE:[${fromDate} TO ${toDate}]`
  const url = `${EPMC_BASE}/search?query=${encodeURIComponent(fullQuery)}&format=json&pageSize=${max}&resultType=core&sort=P_PDATE_D%20desc`
  const j = await getJson(url)
  const list: any[] = j?.resultList?.result || []
  return list
    .map((r: any): WatchCandidate => {
      const preprintId = r?.id ? String(r.id).trim() : ''
      const doi = r?.doi ? String(r.doi).trim() : ''
      const title = decodeEntities(String(r?.title || '').replace(/<[^>]+>/g, '').trim())
      const abstract = decodeEntities(String(r?.abstractText || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 2200)
      const server = String(r?.bookOrReportDetails?.publisher || r?.journalTitle || 'bioRxiv')
      const firstAuthor = r?.authorString ? String(r.authorString).split(',')[0].trim() : ''
      const publishedDate = String(r?.firstPublicationDate || r?.pubYear || '')
      const sourceRef = doi ? `DOI:${doi}` : preprintId
      const link = doi ? `https://doi.org/${doi}` : ''
      return {
        id: `biorxiv:${doi || preprintId || title.slice(0, 32)}`,
        source: 'biorxiv',
        title,
        abstract,
        journal: server,
        publishedDate,
        firstAuthor,
        pmid: '',
        doi,
        preprintId,
        url: link,
        sourceRef,
      }
    })
    .filter((x) => Boolean(x.title))
}

export async function scanRecentLiterature(
  sessionId: string,
  opts?: {
    query?: string
    days?: number
    maxPerSource?: number
    includePubmed?: boolean
    includeBiorxiv?: boolean
  }
): Promise<LiteratureWatchResult> {
  const row = getSessionRow(sessionId)
  if (!row) throw new Error('session not found')

  const nodes = listNodes(sessionId)
  const questions = listQuestions(sessionId)
  const { query: autoQuery, suggestedKeywords } = extractSessionWatchKeywords(row.title, nodes, questions)
  const query = String(opts?.query || '').trim() || autoQuery
  const days = Math.min(Math.max(Number(opts?.days) || 30, 7), 365)
  const maxPerSource = Math.min(Math.max(Number(opts?.maxPerSource) || 15, 5), 30)
  const includePubmed = opts?.includePubmed !== false
  const includeBiorxiv = opts?.includeBiorxiv !== false

  const nowDate = new Date()
  const fromDateObj = new Date(nowDate.getTime() - days * 86_400_000)
  const fromDate = fmtIsoDate(fromDateObj)
  const toDate = fmtIsoDate(nowDate)
  const existing = collectExistingRefs(nodes)

  if (!query) {
    return {
      sessionId,
      query: '',
      suggestedKeywords,
      days,
      fromDate,
      toDate,
      scannedAt: Date.now(),
      stats: {
        pubmedRaw: 0,
        biorxivRaw: 0,
        skippedExisting: 0,
        newCount: 0,
        existingRefCount: existing.pmids.size + existing.dois.size,
      },
      warnings: ['未能从当前案卷自动提取英文检索词，请手动输入英文关键词后重试'],
      items: [],
    }
  }

  const warnings: string[] = []
  const [pubmedRes, biorxivRes] = await Promise.allSettled([
    includePubmed ? fetchRecentPubmed(query, fromDate, toDate, maxPerSource) : Promise.resolve([]),
    includeBiorxiv ? fetchRecentBiorxiv(query, fromDate, toDate, maxPerSource) : Promise.resolve([]),
  ])

  let pubmedItems: WatchCandidate[] = []
  let biorxivItems: WatchCandidate[] = []

  if (pubmedRes.status === 'fulfilled') {
    pubmedItems = pubmedRes.value
  } else {
    warnings.push(`PubMed 追新请求失败：${pubmedRes.reason instanceof Error ? pubmedRes.reason.message : String(pubmedRes.reason)}`)
  }

  if (biorxivRes.status === 'fulfilled') {
    biorxivItems = biorxivRes.value
  } else {
    warnings.push(`bioRxiv 追新请求失败：${biorxivRes.reason instanceof Error ? biorxivRes.reason.message : String(biorxivRes.reason)}`)
  }

  const { items, skippedExisting } = deduplicateWatchCandidates(
    [...pubmedItems, ...biorxivItems],
    existing
  )

  return {
    sessionId,
    query,
    suggestedKeywords,
    days,
    fromDate,
    toDate,
    scannedAt: Date.now(),
    stats: {
      pubmedRaw: pubmedItems.length,
      biorxivRaw: biorxivItems.length,
      skippedExisting,
      newCount: items.length,
      existingRefCount: existing.pmids.size + existing.dois.size,
    },
    warnings,
    items,
  }
}
