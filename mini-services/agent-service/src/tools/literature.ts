// tools/literature.ts — 文献与引用网络检索域（PubMed / Europe PMC / Preprints / OpenAlex）
import { decodeEntities } from '../util'
import { EUTILS, eutils, getJson, getText } from './http'

const EPMC_BASE = 'https://www.ebi.ac.uk/europepmc/webservices/rest'
const OPENALEX_BASE = 'https://api.openalex.org'

export async function pubmedSearch(args: { query: string; max?: number }) {
  const query = String(args.query || '').trim()
  if (!query) return { error: '缺少 query 参数' }
  const max = Math.min(Math.max(Number(args.max) || 8, 1), 20)
  const es = await eutils(() =>
    getJson(`${EUTILS}/esearch.fcgi?db=pubmed&retmode=json&retmax=${max}&sort=relevance&term=${encodeURIComponent(query)}`)
  )
  const ids: string[] = es?.esearchresult?.idlist || []
  const total = Number(es?.esearchresult?.count || 0)
  if (!ids.length) return { tool: 'pubmed_search', query, total: 0, results: [], note: '用 pubmed_fetch 获取摘要' }
  const sum = await eutils(() => getJson(`${EUTILS}/esummary.fcgi?db=pubmed&retmode=json&id=${ids.join(',')}`))
  const results = ids.map((pmid) => {
    const r = sum?.result?.[pmid] || {}
    return {
      pmid: String(pmid),
      title: decodeEntities(String(r.title || '')),
      journal: r.source || '',
      year: String(r.pubdate || '').slice(0, 4),
      firstAuthor: r.sortfirstauthor || (r.authors?.[0]?.name ?? ''),
    }
  })
  return { tool: 'pubmed_search', query, total, results, note: '用 pubmed_fetch 获取摘要' }
}

export async function pubmedFetch(args: { pmids: string[] | string }) {
  let pmids: string[] = Array.isArray(args.pmids) ? args.pmids : String(args.pmids || '').split(/[,;\s]+/)
  pmids = pmids.map((s) => String(s).trim()).filter(Boolean).slice(0, 5)
  if (!pmids.length) return { error: '缺少 pmids 参数（≤5 个）' }
  const xml = await eutils(() => getText(`${EUTILS}/efetch.fcgi?db=pubmed&retmode=xml&id=${pmids.join(',')}`))
  const articles: { pmid: string; title: string; abstract: string }[] = []
  const blocks = xml.match(/<PubmedArticle>[\s\S]*?<\/PubmedArticle>/g) || []
  for (const b of blocks) {
    const pmidM = b.match(/<PMID[^>]*>(\d+)<\/PMID>/)
    const titleM = b.match(/<ArticleTitle[^>]*>([\s\S]*?)<\/ArticleTitle>/)
    const absParts = [...b.matchAll(/<AbstractText[^>]*>([\s\S]*?)<\/AbstractText>/g)].map((m) => m[1])
    let abstract = decodeEntities(absParts.join(' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
    if (abstract.length > 3500) abstract = abstract.slice(0, 3500) + '…'
    articles.push({
      pmid: pmidM ? pmidM[1] : '',
      title: decodeEntities(String(titleM?.[1] || '').replace(/<[^>]+>/g, '')),
      abstract,
    })
  }
  if (!articles.length) return { error: 'efetch 未解析到文章（XML 格式异常或无结果）' }
  return { articles }
}

export async function europepmcSearch(args: { query: string; max?: number }) {
  const query = String(args.query || '').trim()
  if (!query) return { error: '缺少 query 参数' }
  const max = Math.min(Math.max(Number(args.max) || 8, 1), 20)
  const j = await getJson(
    `${EPMC_BASE}/search?query=${encodeURIComponent(query)}&format=json&pageSize=${max}&resultType=core`
  )
  const list = j?.resultList?.result || []
  const results = list.map((r: any) => ({
    pmid: r?.pmid ? String(r.pmid) : r?.id ? String(r.id) : '',
    pmcid: r?.pmcid ? String(r.pmcid) : '',
    doi: r?.doi ? String(r.doi) : '',
    title: String(r?.title || ''),
    abstract: String(r?.abstractText || '').slice(0, 2000),
    journal: r?.journalTitle || r?.journal || '',
    year: String(r?.pubYear || r?.firstPublicationDate || '').slice(0, 4),
    citations: Number(r?.citedByCount || 0),
    openAccess: r?.isOpenAccess === 'Y' || r?.isOpenAccess === true,
  }))
  return { total: Number(j?.hitCount || 0), results, note: '含 pmcid 且 openAccess=true 的论文可用 europepmc_fulltext 读取正文' }
}

/** bioRxiv / medRxiv / Research Square 预印本专项检索（通过 Europe PMC SRC:PPR） */
export async function preprintSearch(args: { query: string; max?: number; server?: string }) {
  const query = String(args.query || '').trim()
  if (!query) return { error: '缺少 query 参数' }
  const max = Math.min(Math.max(Number(args.max) || 8, 1), 20)
  const srv = String(args.server || '').trim().toLowerCase()
  const serverClause = srv === 'biorxiv' || srv === 'medrxiv' ? ` AND PUBLISHER:"${srv}"` : ''
  const fullQuery = `(${query}) AND SRC:PPR${serverClause}`
  const j = await getJson(
    `${EPMC_BASE}/search?query=${encodeURIComponent(fullQuery)}&format=json&pageSize=${max}&resultType=core&sort=P_PDATE_D%20desc`
  )
  const list = j?.resultList?.result || []
  const results = list.map((r: any) => ({
    preprintId: r?.id ? String(r.id) : '',
    doi: r?.doi ? String(r.doi) : '',
    title: String(r?.title || ''),
    abstract: String(r?.abstractText || '').slice(0, 2200),
    server: r?.bookOrReportDetails?.publisher || r?.journalTitle || 'Preprint',
    date: String(r?.firstPublicationDate || r?.pubYear || ''),
    firstAuthor: r?.authorString ? String(r.authorString).split(',')[0] : '',
    url: r?.doi ? `https://doi.org/${r.doi}` : '',
  }))
  return {
    tool: 'preprint_search',
    query,
    total: Number(j?.hitCount || 0),
    results,
    note: '预印本尚未经过同行评议，引用时请注明为 bioRxiv/medRxiv 预印本并核查是否已有正式发表版本',
  }
}

/** Europe PMC OA 全文精读（提取 Methods / Results / Discussion / Intro 等关键章节） */
export async function europepmcFulltext(args: { pmcid: string; section?: string }) {
  let pmcid = String(args.pmcid || '').trim().toUpperCase()
  if (!pmcid) return { error: '缺少 pmcid 参数（如 PMC7095418）' }
  if (/^\d+$/.test(pmcid)) pmcid = `PMC${pmcid}`
  if (!/^PMC\d+$/.test(pmcid)) return { error: `非法 pmcid 格式: ${pmcid}（应为 PMC+数字）` }
  const sectionFilter = String(args.section || 'all').trim().toLowerCase()

  const xml = await getText(`${EPMC_BASE}/${pmcid}/fullTextXML`)
  const cleanXml = (s: string) =>
    decodeEntities(
      s
        .replace(/<table-wrap[\s\S]*?<\/table-wrap>/gi, ' [TABLE] ')
        .replace(/<fig[\s\S]*?<\/fig>/gi, ' ')
        .replace(/<xref[^>]*>([\s\S]*?)<\/xref>/gi, '$1')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    )

  const titleM = xml.match(/<article-title[^>]*>([\s\S]*?)<\/article-title>/i)
  const title = titleM ? cleanXml(titleM[1]) : ''
  const absM = xml.match(/<abstract[^>]*>([\s\S]*?)<\/abstract>/i)
  const abstract = absM ? cleanXml(absM[1]).slice(0, 2500) : ''

  const secMatches = [...xml.matchAll(/<sec[^>]*>\s*<title[^>]*>([\s\S]*?)<\/title>([\s\S]*?)<\/sec>/gi)]
  const sections: { heading: string; text: string }[] = []
  for (const m of secMatches) {
    const heading = cleanXml(m[1]).slice(0, 100)
    const text = cleanXml(m[2])
    if (!heading || text.length < 40) continue
    sections.push({ heading, text })
  }

  const matchSection = (heading: string, filter: string): boolean => {
    if (!filter || filter === 'all') return true
    const h = heading.toLowerCase()
    if (filter === 'results') return /result|finding/.test(h)
    if (filter === 'methods') return /method|material|experiment|protocol|star/.test(h)
    if (filter === 'discussion') return /discuss|conclu|limitation/.test(h)
    if (filter === 'intro') return /intro|background/.test(h)
    return h.includes(filter)
  }

  const picked = sections.filter((s) => matchSection(s.heading, sectionFilter))
  const bodyParts = (picked.length ? picked : sections).map((s) => `## ${s.heading}\n${s.text.slice(0, 4500)}`)
  let text = bodyParts.join('\n\n')
  if (!text) {
    const bodyM = xml.match(/<body[^>]*>([\s\S]*?)<\/body>/i)
    text = bodyM ? cleanXml(bodyM[1]) : cleanXml(xml)
  }
  if (text.length > 14000) text = text.slice(0, 14000) + '…'

  return {
    pmcid,
    title,
    section: sectionFilter,
    availableSections: sections.map((s) => s.heading).slice(0, 15),
    abstract,
    text,
  }
}

export async function openalexSearch(args: { query: string; max?: number }) {
  const query = String(args.query || '').trim()
  if (!query) return { error: '缺少 query 参数' }
  const max = Math.min(Math.max(Number(args.max) || 8, 1), 20)
  const j = await getJson(
    `${OPENALEX_BASE}/works?search=${encodeURIComponent(query)}&per-page=${max}&mailto=serendip%40example.com&select=id,doi,title,publication_year,cited_by_count,primary_location`
  )
  const results = (j?.results || []).map((w: any) => ({
    openalexId: String(w?.id || '').replace(/^https?:\/\/openalex\.org\//i, ''),
    title: w?.title || '',
    year: w?.publication_year || null,
    citations: w?.cited_by_count || 0,
    journal: w?.primary_location?.source?.display_name || '',
    doi: w?.doi || '',
  }))
  return { results, note: '可用 openalex_citations 按 openalexId 或 doi 双向追引（奠基文献与最新反驳/后续引用）' }
}

/** OpenAlex 双向引用网络追引（cited_by 找后续验证/反驳，references 找奠基前序） */
export async function openalexCitations(args: { identifier: string; direction?: string; max?: number }) {
  const rawId = String(args.identifier || '').trim()
  if (!rawId) return { error: '缺少 identifier 参数（DOI、OpenAlex ID 如 W2741809807 或论文标题）' }
  const direction = String(args.direction || 'both').trim().toLowerCase()
  const max = Math.min(Math.max(Number(args.max) || 8, 1), 15)

  let anchor: any = null
  const oaMatch = rawId.match(/^(?:https?:\/\/openalex\.org\/)?(W\d{6,12})$/i)
  const doiMatch = rawId.match(/(?:doi\s*[:=]?\s*|doi\.org\/)?(10\.\d{4,9}\/[^\s,;)]+)/i)

  if (oaMatch) {
    anchor = await getJson(
      `${OPENALEX_BASE}/works/${oaMatch[1].toUpperCase()}?mailto=serendip%40example.com&select=id,doi,title,publication_year,cited_by_count,referenced_works`
    )
  } else if (doiMatch) {
    anchor = await getJson(
      `${OPENALEX_BASE}/works/doi:${encodeURIComponent(doiMatch[1])}?mailto=serendip%40example.com&select=id,doi,title,publication_year,cited_by_count,referenced_works`
    )
  } else {
    const sr = await getJson(
      `${OPENALEX_BASE}/works?search=${encodeURIComponent(rawId)}&per-page=1&mailto=serendip%40example.com&select=id,doi,title,publication_year,cited_by_count,referenced_works`
    )
    anchor = sr?.results?.[0] || null
  }

  if (!anchor?.id) return { error: `未在 OpenAlex 找到论文: ${rawId}` }
  const workId = String(anchor.id).replace(/^https?:\/\/openalex\.org\//i, '')
  const mapWork = (w: any) => ({
    openalexId: String(w?.id || '').replace(/^https?:\/\/openalex\.org\//i, ''),
    title: w?.title || '',
    year: w?.publication_year || null,
    citations: w?.cited_by_count || 0,
    journal: w?.primary_location?.source?.display_name || '',
    doi: w?.doi || '',
  })

  const out: Record<string, unknown> = {
    anchor: {
      id: workId,
      doi: anchor.doi || '',
      title: anchor.title || '',
      year: anchor.publication_year || null,
      citations: anchor.cited_by_count || 0,
    },
  }

  if (direction === 'cited_by' || direction === 'both') {
    const cited = await getJson(
      `${OPENALEX_BASE}/works?filter=cites:${workId}&sort=cited_by_count:desc&per-page=${max}&mailto=serendip%40example.com&select=id,doi,title,publication_year,cited_by_count,primary_location`
    )
    out.citedBy = (cited?.results || []).map(mapWork)
  }

  if (direction === 'references' || direction === 'both') {
    const refIds: string[] = Array.isArray(anchor.referenced_works)
      ? anchor.referenced_works
          .slice(0, max)
          .map((u: string) => String(u).replace(/^https?:\/\/openalex\.org\//i, ''))
          .filter(Boolean)
      : []
    if (refIds.length) {
      const refs = await getJson(
        `${OPENALEX_BASE}/works?filter=openalex_id:${refIds.join('|')}&sort=cited_by_count:desc&per-page=${max}&mailto=serendip%40example.com&select=id,doi,title,publication_year,cited_by_count,primary_location`
      )
      out.references = (refs?.results || []).map(mapWork)
    } else {
      out.references = []
    }
  }

  return out
}
