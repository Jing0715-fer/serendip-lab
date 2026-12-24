// tools/bio-databases.ts — 蛋白、基因、三维结构与互作网络检索域（UniProt / NCBI Gene / PDB / Taxonomy / AlphaFold / STRING / EMDB）
import { EUTILS, eutils, getJson } from './http'

const AF_BASE = 'https://alphafold.ebi.ac.uk'
const STRING_BASE = 'https://string-db.org'
const EMDB_BASE = 'https://www.ebi.ac.uk/emdb'

export async function uniprotSearch(args: { query: string; max?: number }) {
  const query = String(args.query || '').trim()
  if (!query) return { error: '缺少 query 参数' }
  const max = Math.min(Math.max(Number(args.max) || 5, 1), 10)
  const j = await getJson(
    `https://rest.uniprot.org/uniprotkb/search?query=${encodeURIComponent(query)}&format=json&size=${max}&fields=accession,id,protein_name,gene_names,organism_name,cc_function`
  )
  const results = (j?.results || []).map((p: any) => {
    let fn = ''
    for (const c of p?.comments || []) {
      if (c?.commentType === 'FUNCTION') {
        fn = (c?.texts || []).map((t: any) => t?.value || '').join(' ')
        break
      }
    }
    return {
      accession: p?.primaryAccession || '',
      name: p?.proteinDescription?.recommendedName?.fullName?.value || p?.id || '',
      gene: (p?.genes || []).map((g: any) => g?.geneName?.value).filter(Boolean).join(', '),
      organism: p?.organism?.scientificName || '',
      function: String(fn).slice(0, 1200),
    }
  })
  return { proteins: results }
}

export async function ncbiGene(args: { term: string; max?: number }) {
  const term = String(args.term || '').trim()
  if (!term) return { error: '缺少 term 参数' }
  const max = Math.min(Math.max(Number(args.max) || 5, 1), 10)
  const es = await eutils(() =>
    getJson(`${EUTILS}/esearch.fcgi?db=gene&retmode=json&retmax=${max}&term=${encodeURIComponent(term)}`)
  )
  const ids: string[] = es?.esearchresult?.idlist || []
  if (!ids.length) return { genes: [] }
  const sum = await eutils(() => getJson(`${EUTILS}/esummary.fcgi?db=gene&retmode=json&id=${ids.join(',')}`))
  const genes = ids.map((id) => {
    const r = sum?.result?.[id] || {}
    return {
      geneId: String(id),
      symbol: r.name || '',
      description: r.description || '',
      organism: r?.organism?.scientificname || r?.organism?.name || '',
    }
  })
  return { genes }
}

export async function pdbSearch(args: { term: string; max?: number }) {
  const term = String(args.term || '').trim()
  if (!term) return { error: '缺少 term 参数' }
  const max = Math.min(Math.max(Number(args.max) || 5, 1), 10)
  const q = {
    query: { type: 'terminal', service: 'text', parameters: { value: term } },
    return_type: 'entry',
    request_options: { paginate: { start: 0, rows: max } },
  }
  const j = await getJson(`https://search.rcsb.org/rcsbsearch/v2/query?json=${encodeURIComponent(JSON.stringify(q))}`)
  const total = Number(j?.total_count || 0)
  const hits = (j?.result_set || []).slice(0, max)
  const entries: { id: string; title: string }[] = []
  for (const h of hits.slice(0, 3)) {
    const id = h?.identifier
    if (!id) continue
    let title = ''
    try {
      const e = await getJson(`https://data.rcsb.org/rest/v1/core/entry/${id}`)
      title = e?.rcsb_entry_info?.title || e?.struct?.title || ''
    } catch {
      // 失败忽略
    }
    entries.push({ id, title })
  }
  for (const h of hits.slice(3)) {
    if (h?.identifier) entries.push({ id: h.identifier, title: '' })
  }
  return { total, entries }
}

export async function taxonomySearch(args: { term: string; max?: number }) {
  const term = String(args.term || '').trim()
  if (!term) return { error: '缺少 term 参数' }
  const max = Math.min(Math.max(Number(args.max) || 3, 1), 10)
  const es = await eutils(() =>
    getJson(`${EUTILS}/esearch.fcgi?db=taxonomy&retmode=json&retmax=${max}&term=${encodeURIComponent(term)}`)
  )
  const ids: string[] = es?.esearchresult?.idlist || []
  if (!ids.length) return { taxa: [] }
  const sum = await eutils(() => getJson(`${EUTILS}/esummary.fcgi?db=taxonomy&retmode=json&id=${ids.join(',')}`))
  const taxa = ids.map((id) => {
    const r = sum?.result?.[id] || {}
    return {
      taxid: String(id),
      scientificName: r.scientificname || '',
      commonName: r.commonname || '',
      rank: r.rank || '',
      lineage: r.lineage || '',
    }
  })
  return { taxa }
}

export async function alphafoldLookup(args: { uniprot: string }) {
  const acc = String(args.uniprot || '').trim().toUpperCase().replace(/^UNIPROT:/i, '')
  if (!acc) return { error: '缺少 uniprot 参数（如 P04406 或 Q8TDI8）' }
  const data = await getJson(`${AF_BASE}/api/prediction/${encodeURIComponent(acc)}`)
  const arr = Array.isArray(data) ? data : data ? [data] : []
  if (!arr.length) return { uniprot: acc, models: [], note: 'AlphaFold DB 未收录该 UniProt 条目' }
  return {
    uniprot: acc,
    models: arr.slice(0, 4).map((m: any) => ({
      entryId: String(m.entryId || ''),
      gene: String(m.gene || ''),
      organism: String(m.organismScientificName || ''),
      sequenceLength: Number(m.uniprotEnd || 0) - Number(m.uniprotStart || 1) + 1 || null,
      avgPlddt: typeof m.globalMetricValue === 'number' ? Number(m.globalMetricValue.toFixed(1)) : null,
      fractionVeryHigh: typeof m.fractionPlddtVeryHigh === 'number' ? Number(m.fractionPlddtVeryHigh.toFixed(3)) : null,
      fractionVeryLow: typeof m.fractionPlddtVeryLow === 'number' ? Number(m.fractionPlddtVeryLow.toFixed(3)) : null,
      latestVersion: m.latestVersion ?? null,
      cifUrl: String(m.cifUrl || ''),
      paeImageUrl: String(m.paeImageUrl || ''),
      url: `${AF_BASE}/entry/${acc}`,
    })),
  }
}

export async function stringInteractions(args: { protein: string; species?: number; max?: number; min_score?: number }) {
  const protein = String(args.protein || '').trim()
  if (!protein) return { error: '缺少 protein 参数（基因名或蛋白名，如 TMC1 / PIEZO1）' }
  const species = Number(args.species) || 9606
  const max = Math.min(Math.max(Number(args.max) || 10, 1), 20)
  const minScore = Math.min(Math.max(Number(args.min_score) || 400, 150), 999)
  const url = `${STRING_BASE}/api/json/interaction_partners?identifiers=${encodeURIComponent(protein)}&species=${species}&limit=${max}&required_score=${minScore}&caller_identity=SerendipLab`
  const data = await getJson(url)
  const arr = Array.isArray(data) ? data : []
  return {
    query: protein,
    species,
    interactions: arr.slice(0, max).map((r: any) => ({
      proteinA: String(r.preferredName_A || ''),
      proteinB: String(r.preferredName_B || ''),
      score: typeof r.score === 'number' ? Number(r.score.toFixed(3)) : null,
      experimentalScore: typeof r.escore === 'number' ? Number(r.escore.toFixed(3)) : null,
      databaseScore: typeof r.dscore === 'number' ? Number(r.dscore.toFixed(3)) : null,
      textminingScore: typeof r.tscore === 'number' ? Number(r.tscore.toFixed(3)) : null,
      coexpressionScore: typeof r.ascore === 'number' ? Number(r.ascore.toFixed(3)) : null,
    })),
    url: `${STRING_BASE}/network/${species}.${encodeURIComponent(protein)}`,
  }
}

/** EMDB 冷冻电镜密度图检索：支持 EMD-xxxx 直查或蛋白/复合物关键词搜索（含分辨率、方法、拟合 PDB、样品与文献） */
export async function emdbSearch(args: { query: string; max?: number }) {
  const raw = String(args.query || '').trim()
  if (!raw) return { error: '缺少 query 参数（蛋白名、复合物或 EMD-xxxx 编号）' }
  const max = Math.min(Math.max(Number(args.max) || 6, 1), 15)

  const idMatch = raw.match(/^(?:EMD[-:\s]?|EMDB[-:\s]?)(\d{4,6})$/i)
  if (idMatch) {
    const emdbId = `EMD-${idMatch[1]}`
    const d = await getJson(`${EMDB_BASE}/api/entry/${encodeURIComponent(emdbId)}`)
    const sd = Array.isArray(d?.structure_determination_list?.structure_determination)
      ? d.structure_determination_list.structure_determination[0]
      : d?.structure_determination_list?.structure_determination || {}
    const resVal =
      sd?.image_processing?.[0]?.final_reconstruction?.resolution?.valueOf_ ??
      sd?.image_processing?.final_reconstruction?.resolution?.valueOf_ ??
      d?.map?.resolution ??
      null
    const pdbList: string[] = []
    const pdbRefs = d?.crossreferences?.pdb_list?.pdb_reference
    for (const r of Array.isArray(pdbRefs) ? pdbRefs : pdbRefs ? [pdbRefs] : []) {
      if (r?.pdb_id) pdbList.push(String(r.pdb_id).toUpperCase())
    }
    const pubRefs = d?.crossreferences?.citation_list?.primary_citation?.citation_type?.external_references
    const pmidObj = (Array.isArray(pubRefs) ? pubRefs : pubRefs ? [pubRefs] : []).find(
      (x: any) => String(x?.type || '').toUpperCase() === 'PUBMED'
    )
    return {
      total: 1,
      maps: [
        {
          emdbId,
          title: String(d?.admin?.title || d?.sample?.name?.valueOf_ || '').slice(0, 240),
          resolution: resVal != null ? Number(resVal) : null,
          method: String(sd?.method || ''),
          sampleName: String(d?.sample?.name?.valueOf_ || '').slice(0, 160),
          fittedPdbs: pdbList.slice(0, 6),
          pmid: pmidObj?.valueOf_ ? String(pmidObj.valueOf_) : '',
          releaseDate: String(d?.admin?.key_dates?.map_release || ''),
          url: `${EMDB_BASE}/${emdbId}`,
        },
      ],
    }
  }

  const data = await getJson(`${EMDB_BASE}/api/search/${encodeURIComponent(raw)}?rows=${max}&wt=json`)
  const rows: any[] = Array.isArray(data) ? data : Array.isArray(data?.docs) ? data.docs : []
  return {
    total: rows.length,
    maps: rows.slice(0, max).map((it: any) => {
      const emdbId = String(it?.emdb_id || it?.id || '').toUpperCase()
      const sd = it?.structure_determination_list?.structure_determination?.[0] || it?.structure_determination || {}
      const resRaw =
        it?.resolution ??
        sd?.image_processing?.[0]?.final_reconstruction?.resolution?.valueOf_ ??
        it?.map?.resolution ??
        null
      const pdbs: string[] = []
      const pdbRefs = it?.crossreferences?.pdb_list?.pdb_reference || it?.fitted_pdbs
      for (const r of Array.isArray(pdbRefs) ? pdbRefs : pdbRefs ? [pdbRefs] : []) {
        const pid = typeof r === 'string' ? r : r?.pdb_id
        if (pid) pdbs.push(String(pid).toUpperCase())
      }
      return {
        emdbId,
        title: String(it?.title || it?.admin?.title || it?.sample?.name?.valueOf_ || '').slice(0, 240),
        resolution: resRaw != null && Number.isFinite(Number(resRaw)) ? Number(resRaw) : null,
        method: String(it?.em_method || sd?.method || ''),
        sampleName: String(it?.sample_name || it?.sample?.name?.valueOf_ || '').slice(0, 160),
        fittedPdbs: pdbs.slice(0, 6),
        pmid: it?.pmid ? String(it.pmid) : '',
        releaseDate: String(it?.release_date || it?.admin?.key_dates?.map_release || ''),
        url: emdbId ? `${EMDB_BASE}/${emdbId}` : '',
      }
    }),
  }
}
