// tools/clinical-chem.ts — 临床变异、临床试验与化学药理检索域（ClinVar / ClinicalTrials / ChEMBL）
import { decodeEntities } from '../util'
import { EUTILS, eutils, getJson } from './http'

const CT_BASE = 'https://clinicaltrials.gov'
const CHEMBL_BASE = 'https://www.ebi.ac.uk/chembl'

export async function clinvarSearch(args: { term: string; max?: number }) {
  const term = String(args.term || '').trim()
  if (!term) return { error: '缺少 term 参数' }
  const max = Math.min(Math.max(Number(args.max) || 5, 1), 10)
  const es = await eutils(() =>
    getJson(`${EUTILS}/esearch.fcgi?db=clinvar&retmode=json&retmax=${max}&term=${encodeURIComponent(term)}`)
  )
  const ids: string[] = es?.esearchresult?.idlist || []
  if (!ids.length) return { variants: [] }
  const sum = await eutils(() => getJson(`${EUTILS}/esummary.fcgi?db=clinvar&retmode=json&id=${ids.join(',')}`))
  const variants = ids.map((id) => {
    const r = sum?.result?.[id] || {}
    let title = r.title || r.spdi || r.name || ''
    if (!title) {
      title = r?.description || r?.variation_set?.[0]?.name || String(r.accession || id)
    }
    return { id: String(id), title: decodeEntities(String(title)) }
  })
  return { variants }
}

export async function clinicaltrialsSearch(args: { query: string; status?: string; max?: number }) {
  const query = String(args.query || '').trim()
  if (!query) return { error: '缺少 query 参数' }
  const max = Math.min(Math.max(Number(args.max) || 6, 1), 15)
  const params = new URLSearchParams({ 'query.term': query, pageSize: String(max) })
  if (args.status && String(args.status).trim()) {
    params.set('filter.overallStatus', String(args.status).trim().toUpperCase())
  }
  const data = await getJson(`${CT_BASE}/api/v2/studies?${params.toString()}`)
  const studies = Array.isArray(data?.studies) ? data.studies : []
  return {
    total: Number(data?.totalCount || studies.length),
    trials: studies.map((st: any) => {
      const p = st?.protocolSection || {}
      const idMod = p.identificationModule || {}
      const statusMod = p.statusModule || {}
      const designMod = p.designModule || {}
      const condMod = p.conditionsModule || {}
      const armsMod = p.armsInterventionsModule || {}
      const outMod = p.outcomesModule || {}
      const nctId = String(idMod.nctId || '')
      return {
        nctId,
        title: String(idMod.briefTitle || idMod.officialTitle || '').slice(0, 220),
        status: String(statusMod.overallStatus || ''),
        phases: Array.isArray(designMod.phases) ? designMod.phases : [],
        enrollment: designMod.enrollmentInfo?.count ?? null,
        conditions: Array.isArray(condMod.conditions) ? condMod.conditions.slice(0, 4) : [],
        interventions: Array.isArray(armsMod.interventions)
          ? armsMod.interventions.slice(0, 4).map((i: any) => `${i.type || ''}:${i.name || ''}`.replace(/^:/, ''))
          : [],
        primaryOutcomes: Array.isArray(outMod.primaryOutcomes)
          ? outMod.primaryOutcomes.slice(0, 2).map((o: any) => String(o.measure || '').slice(0, 120))
          : [],
        url: nctId ? `${CT_BASE}/study/${nctId}` : '',
      }
    }),
  }
}

/** ChEMBL 靶点与小分子活性检索：支持基因/蛋白名、UniProt Accession、小分子名或 CHEMBLxxxx 编号 */
export async function chemblLookup(args: { query: string; mode?: 'target' | 'molecule'; max?: number }) {
  const raw = String(args.query || '').trim()
  if (!raw) return { error: '缺少 query 参数（靶点名、UniProt 编号、小分子名或 CHEMBLxxxx）' }
  const max = Math.min(Math.max(Number(args.max) || 8, 1), 15)
  const mode = args.mode === 'molecule' ? 'molecule' : 'target'
  const cardUrl = (cid: string) => `${CHEMBL_BASE}/compound_report_card/${encodeURIComponent(cid)}/`
  const targetUrl = (tid: string) => `${CHEMBL_BASE}/target_report_card/${encodeURIComponent(tid)}/`

  // 1) 直接输入 CHEMBLxxxx ID
  const directM = raw.match(/^(?:CHEMBL[:\s#]?)(\d{1,10})$/i)
  if (directM) {
    const cid = `CHEMBL${directM[1]}`
    const lookup = await getJson(`${CHEMBL_BASE}/api/data/chembl_id_lookup/${encodeURIComponent(cid)}.json`)
    const entityType = String(lookup?.entity_type || '').toUpperCase()
    if (entityType === 'TARGET') {
      const [tData, mechData, actData] = await Promise.all([
        getJson(`${CHEMBL_BASE}/api/data/target/${encodeURIComponent(cid)}.json`),
        getJson(`${CHEMBL_BASE}/api/data/mechanism.json?target_chembl_id=${encodeURIComponent(cid)}&limit=${max}`).catch(() => ({ mechanisms: [] })),
        getJson(`${CHEMBL_BASE}/api/data/activity.json?target_chembl_id=${encodeURIComponent(cid)}&standard_type__in=IC50,Ki,EC50,Kd&standard_units=nM&order_by=standard_value&limit=${Math.min(max * 2, 20)}`).catch(() => ({ activities: [] })),
      ])
      const seenMol = new Set<string>()
      const bioactivities: any[] = []
      for (const a of Array.isArray(actData?.activities) ? actData.activities : []) {
        const mcid = String(a?.molecule_chembl_id || '')
        if (!mcid || seenMol.has(mcid)) continue
        seenMol.add(mcid)
        bioactivities.push({
          moleculeChemblId: mcid,
          moleculeName: String(a?.molecule_pref_name || ''),
          standardType: String(a?.standard_type || ''),
          relation: String(a?.standard_relation || '='),
          valueNm: a?.standard_value != null ? Number(a.standard_value) : null,
          assayDesc: String(a?.assay_description || '').slice(0, 140),
          pmid: a?.document_pubmed_id ? String(a.document_pubmed_id) : '',
          url: cardUrl(mcid),
        })
        if (bioactivities.length >= max) break
      }
      return {
        mode: 'target',
        query: cid,
        targets: [
          {
            chemblId: cid,
            name: String(tData?.pref_name || ''),
            organism: String(tData?.organism || ''),
            targetType: String(tData?.target_type || ''),
            url: targetUrl(cid),
          },
        ],
        mechanisms: (Array.isArray(mechData?.mechanisms) ? mechData.mechanisms : []).slice(0, max).map((m: any) => ({
          moleculeChemblId: String(m?.molecule_chembl_id || ''),
          actionType: String(m?.action_type || ''),
          mechanism: String(m?.mechanism_of_action || ''),
          maxPhase: m?.max_phase ?? null,
          url: m?.molecule_chembl_id ? cardUrl(String(m.molecule_chembl_id)) : '',
        })),
        bioactivities,
        url: targetUrl(cid),
      }
    }
    const mData = await getJson(`${CHEMBL_BASE}/api/data/molecule/${encodeURIComponent(cid)}.json`)
    const props = mData?.molecule_properties || {}
    return {
      mode: 'molecule',
      query: cid,
      molecules: [
        {
          chemblId: cid,
          name: String(mData?.pref_name || ''),
          maxPhase: mData?.max_phase ?? null,
          moleculeType: String(mData?.molecule_type || ''),
          mw: props?.full_mwt ? Number(props.full_mwt) : null,
          alogp: props?.alogp != null ? Number(props.alogp) : null,
          ro5Violations: props?.num_ro5_violations ?? null,
          smiles: String(mData?.molecule_structures?.canonical_smiles || '').slice(0, 160),
          url: cardUrl(cid),
        },
      ],
      url: cardUrl(cid),
    }
  }

  // 2) 小分子关键词搜索
  if (mode === 'molecule') {
    const mRes = await getJson(`${CHEMBL_BASE}/api/data/molecule/search.json?q=${encodeURIComponent(raw)}&limit=${max}`)
    const mols = Array.isArray(mRes?.molecules) ? mRes.molecules : []
    return {
      mode: 'molecule',
      query: raw,
      molecules: mols.slice(0, max).map((m: any) => {
        const cid = String(m?.molecule_chembl_id || '')
        const props = m?.molecule_properties || {}
        return {
          chemblId: cid,
          name: String(m?.pref_name || ''),
          maxPhase: m?.max_phase ?? null,
          moleculeType: String(m?.molecule_type || ''),
          mw: props?.full_mwt ? Number(props.full_mwt) : null,
          alogp: props?.alogp != null ? Number(props.alogp) : null,
          ro5Violations: props?.num_ro5_violations ?? null,
          smiles: String(m?.molecule_structures?.canonical_smiles || '').slice(0, 160),
          url: cid ? cardUrl(cid) : '',
        }
      }),
    }
  }

  // 3) 靶点检索（支持 UniProt Accession 或基因/蛋白名）
  const cleanAcc = raw.replace(/^UNIPROT:/i, '')
  const isUniprot = /^[OPQ]\d[A-Z0-9]{3}\d$|^[A-NR-Z]\d[A-Z][A-Z0-9]{2}\d$/i.test(cleanAcc)
  const tUrl = isUniprot
    ? `${CHEMBL_BASE}/api/data/target.json?target_components__accession=${encodeURIComponent(cleanAcc.toUpperCase())}&limit=5`
    : `${CHEMBL_BASE}/api/data/target/search.json?q=${encodeURIComponent(raw)}&limit=5`
  const tRes = await getJson(tUrl)
  const rawTargets: any[] = Array.isArray(tRes?.targets) ? tRes.targets : []
  const targets = rawTargets.slice(0, 5).map((t: any) => ({
    chemblId: String(t?.target_chembl_id || ''),
    name: String(t?.pref_name || ''),
    organism: String(t?.organism || ''),
    targetType: String(t?.target_type || ''),
    url: t?.target_chembl_id ? targetUrl(String(t.target_chembl_id)) : '',
  }))

  const primary = targets.find((t) => /homo sapiens/i.test(t.organism) && t.targetType === 'SINGLE PROTEIN') || targets[0]
  if (!primary?.chemblId) {
    return { mode: 'target', query: raw, targets: [], mechanisms: [], bioactivities: [], note: 'ChEMBL 未收录该靶点' }
  }

  const [mechData, actData] = await Promise.all([
    getJson(`${CHEMBL_BASE}/api/data/mechanism.json?target_chembl_id=${encodeURIComponent(primary.chemblId)}&limit=${max}`).catch(() => ({ mechanisms: [] })),
    getJson(`${CHEMBL_BASE}/api/data/activity.json?target_chembl_id=${encodeURIComponent(primary.chemblId)}&standard_type__in=IC50,Ki,EC50,Kd&standard_units=nM&order_by=standard_value&limit=${Math.min(max * 2, 20)}`).catch(() => ({ activities: [] })),
  ])

  const seenMol = new Set<string>()
  const bioactivities: any[] = []
  for (const a of Array.isArray(actData?.activities) ? actData.activities : []) {
    const mcid = String(a?.molecule_chembl_id || '')
    if (!mcid || seenMol.has(mcid)) continue
    seenMol.add(mcid)
    bioactivities.push({
      moleculeChemblId: mcid,
      moleculeName: String(a?.molecule_pref_name || ''),
      standardType: String(a?.standard_type || ''),
      relation: String(a?.standard_relation || '='),
      valueNm: a?.standard_value != null ? Number(a.standard_value) : null,
      assayDesc: String(a?.assay_description || '').slice(0, 140),
      pmid: a?.document_pubmed_id ? String(a.document_pubmed_id) : '',
      url: cardUrl(mcid),
    })
    if (bioactivities.length >= max) break
  }

  return {
    mode: 'target',
    query: raw,
    primaryTarget: primary.chemblId,
    targets,
    mechanisms: (Array.isArray(mechData?.mechanisms) ? mechData.mechanisms : []).slice(0, max).map((m: any) => ({
      moleculeChemblId: String(m?.molecule_chembl_id || ''),
      actionType: String(m?.action_type || ''),
      mechanism: String(m?.mechanism_of_action || ''),
      maxPhase: m?.max_phase ?? null,
      url: m?.molecule_chembl_id ? cardUrl(String(m.molecule_chembl_id)) : '',
    })),
    bioactivities,
    url: primary.url,
  }
}
