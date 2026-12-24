// board-health.ts — 证据墙「一键体检」：结构完整性审计 + PubMed/CrossRef 撤稿/勘误核查 + 缺失元数据一键补全
import {
  deleteEdge,
  getSessionRow,
  listEdges,
  listNodes,
  updateNode,
  type BoardEdge,
  type BoardNode,
} from './db'
import { normalizeSourceRef } from './source-registry'
import { EUTILS, eutils, getJson } from './tools/http'
import { decodeEntities } from './util'

export type RetractionSeverity = 'retracted' | 'erratum'

export type RetractionAlert = {
  refKey: string
  severity: RetractionSeverity
  reason: string
  journal: string
  year: string
  title: string
  nodeIds: string[]
}

export type MetadataEnrichment = {
  nodeId: string
  nodeTitle: string
  refKey: string
  summary: string
  patchDetailAppend: string
  addTags: string[]
}

export type InvalidEdgeIssue = {
  edgeId: string
  source: string
  target: string
  relation: string
  reason: 'self_loop' | 'dangling_endpoint' | 'duplicate_edge'
}

export type DuplicateRefGroup = {
  refKey: string
  nodeIds: string[]
  titles: string[]
}

export type BoardHealthReport = {
  sessionId: string
  checkedAt: number
  score: number
  counts: {
    totalNodes: number
    totalEdges: number
    missingSource: number
    orphanNodes: number
    invalidEdges: number
    duplicateGroups: number
    retractionAlerts: number
    enrichableNodes: number
  }
  missingSourceNodes: { id: string; title: string; kind: string }[]
  orphanNodes: { id: string; title: string; kind: string }[]
  invalidEdges: InvalidEdgeIssue[]
  duplicateGroups: DuplicateRefGroup[]
  retractionAlerts: RetractionAlert[]
  enrichments: MetadataEnrichment[]
  warnings: string[]
}

const INLINE_REF_RE =
  /\b(?:PMID\s*[:#]?\s*\d{5,9}|PMC\d{4,10}|10\.\d{4,9}\/[^\s,;)\]]+|PDB\s*[:#]?\s*[0-9][A-Za-z0-9]{3}|UniProt\s*[:#]?\s*[A-Z0-9]{6,10}|EMD[-:\s]?\d{4,6}|NCT\d{8}|CHEMBL\d{1,10})\b/i

/** 纯本地结构体检：缺失出处、孤立节点、异常边、同源 PMID/DOI 重复组 */
export function auditBoardStructure(
  nodes: BoardNode[],
  edges: BoardEdge[]
): {
  missingSourceNodes: { id: string; title: string; kind: string }[]
  orphanNodes: { id: string; title: string; kind: string }[]
  invalidEdges: InvalidEdgeIssue[]
  duplicateGroups: DuplicateRefGroup[]
} {
  const nodeIds = new Set(nodes.map((n) => n.id))
  const degree = new Map<string, number>()
  const edgeKeys = new Set<string>()
  const invalidEdges: InvalidEdgeIssue[] = []

  for (const e of edges) {
    if (e.source === e.target) {
      invalidEdges.push({ edgeId: e.id, source: e.source, target: e.target, relation: e.relation, reason: 'self_loop' })
      continue
    }
    if (!nodeIds.has(e.source) || !nodeIds.has(e.target)) {
      invalidEdges.push({ edgeId: e.id, source: e.source, target: e.target, relation: e.relation, reason: 'dangling_endpoint' })
      continue
    }
    const key = `${e.source}|${e.target}|${e.relation}`
    if (edgeKeys.has(key)) {
      invalidEdges.push({ edgeId: e.id, source: e.source, target: e.target, relation: e.relation, reason: 'duplicate_edge' })
      continue
    }
    edgeKeys.add(key)
    degree.set(e.source, (degree.get(e.source) ?? 0) + 1)
    degree.set(e.target, (degree.get(e.target) ?? 0) + 1)
  }

  const missingSourceNodes: { id: string; title: string; kind: string }[] = []
  const orphanNodes: { id: string; title: string; kind: string }[] = []
  const refMap = new Map<string, { nodeIds: string[]; titles: string[] }>()

  for (const n of nodes) {
    // 1) 缺失出处的结论/证据/文献卡
    if (n.kind === 'evidence' || n.kind === 'source' || n.kind === 'insight') {
      const hasRef = Boolean((n.sourceRef || '').trim() || (n.sourceUrl || '').trim())
      const hasInline = INLINE_REF_RE.test(`${n.title || ''}\n${n.content || ''}\n${n.detail || ''}`)
      if (!hasRef && !hasInline) {
        missingSourceNodes.push({ id: n.id, title: n.title, kind: n.kind })
      }
    }

    // 2) 孤立节点（大面板 >= 4 张卡时提示）
    if (nodes.length >= 4 && (degree.get(n.id) ?? 0) === 0) {
      orphanNodes.push({ id: n.id, title: n.title, kind: n.kind })
    }

    // 3) 重复 PMID / DOI 统计
    const primary = normalizeSourceRef(n.sourceRef || '') || normalizeSourceRef(n.sourceUrl || '')
    if (primary && (primary.kind === 'pmid' || primary.kind === 'doi')) {
      const g = refMap.get(primary.refKey) || { nodeIds: [], titles: [] }
      if (!g.nodeIds.includes(n.id)) {
        g.nodeIds.push(n.id)
        g.titles.push(n.title)
      }
      refMap.set(primary.refKey, g)
    }
  }

  const duplicateGroups: DuplicateRefGroup[] = [...refMap.entries()]
    .filter(([, g]) => g.nodeIds.length >= 2)
    .map(([refKey, g]) => ({ refKey, nodeIds: g.nodeIds, titles: g.titles }))
    .sort((a, b) => b.nodeIds.length - a.nodeIds.length)

  return { missingSourceNodes, orphanNodes, invalidEdges, duplicateGroups }
}

/** 判定 PubMed pubtype 与标题是否存在撤稿或勘误风险 */
export function classifyPubmedStatus(
  pubtypes: string[],
  title: string
): { severity: RetractionSeverity; reason: string } | null {
  const joined = pubtypes.map((x) => x.toLowerCase()).join(' | ')
  const tLow = title.toLowerCase()
  if (
    joined.includes('retracted publication') ||
    joined.includes('retraction of publication') ||
    /^\s*(?:retracted|retraction note)\b/i.test(tLow)
  ) {
    return { severity: 'retracted', reason: 'PubMed 标记为已撤稿文献 (Retracted Publication)' }
  }
  if (
    joined.includes('published erratum') ||
    joined.includes('corrected and republished') ||
    joined.includes('expression of concern') ||
    /expression of concern/i.test(tLow)
  ) {
    return { severity: 'erratum', reason: 'PubMed 存在勘误或关注声明 (Erratum / Expression of Concern)' }
  }
  return null
}

export function computeHealthScore(counts: {
  missingSource: number
  orphanNodes: number
  invalidEdges: number
  duplicateGroups: number
  retractionAlerts: number
}): number {
  let score = 100
  score -= Math.min(40, counts.retractionAlerts * 15)
  score -= Math.min(25, counts.missingSource * 4)
  score -= Math.min(15, counts.invalidEdges * 3)
  score -= Math.min(15, counts.duplicateGroups * 3)
  score -= Math.min(10, Math.round(counts.orphanNodes * 1.5))
  return Math.max(0, Math.min(100, score))
}

function extractNodeRefs(node: BoardNode): { pmid?: string; doi?: string; pdb?: string } {
  const text = `${node.sourceRef || ''}\n${node.sourceUrl || ''}\n${node.content || ''}`
  const pmidM = text.match(/\bPMID\s*[:#]?\s*(\d{5,9})\b/i) || text.match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d{5,9})/i)
  const doiM = text.match(/\b(10\.\d{4,9}\/[^\s,;)\]"'<>]+)/i)
  const pdbM = text.match(/(?:\bPDB\s*[:#]?\s*|rcsb\.org\/structure\/)([0-9][A-Za-z0-9]{3})\b/i)
  return {
    pmid: pmidM ? pmidM[1] : undefined,
    doi: doiM ? doiM[1].replace(/[.,;]+$/, '').toLowerCase() : undefined,
    pdb: pdbM ? pdbM[1].toUpperCase() : undefined,
  }
}

export async function runBoardHealthCheck(
  sessionId: string,
  opts?: { checkRemote?: boolean }
): Promise<BoardHealthReport> {
  const row = getSessionRow(sessionId)
  if (!row) throw new Error('session not found')

  const nodes = listNodes(sessionId)
  const edges = listEdges(sessionId)
  const base = auditBoardStructure(nodes, edges)
  const warnings: string[] = []
  const retractionAlerts: RetractionAlert[] = []
  const enrichments: MetadataEnrichment[] = []

  if (opts?.checkRemote !== false && nodes.length > 0) {
    const pmidNodes = new Map<string, BoardNode[]>()
    const doiNodes = new Map<string, BoardNode[]>()
    const pdbNodes = new Map<string, BoardNode[]>()

    for (const n of nodes) {
      const refs = extractNodeRefs(n)
      if (refs.pmid) {
        const list = pmidNodes.get(refs.pmid) || []
        list.push(n)
        pmidNodes.set(refs.pmid, list)
      } else if (refs.doi) {
        const list = doiNodes.get(refs.doi) || []
        list.push(n)
        doiNodes.set(refs.doi, list)
      }
      if (refs.pdb) {
        const list = pdbNodes.get(refs.pdb) || []
        list.push(n)
        pdbNodes.set(refs.pdb, list)
      }
    }

    // 1) 批量核查 PubMed esummary（一次请求核验最多 30 篇 PMID 的撤稿状态 + 期刊/年份）
    const pmids = [...pmidNodes.keys()].slice(0, 30)
    if (pmids.length > 0) {
      try {
        const sum = await eutils(() =>
          getJson(`${EUTILS}/esummary.fcgi?db=pubmed&retmode=json&id=${pmids.join(',')}`)
        )
        for (const pmid of pmids) {
          const r = sum?.result?.[pmid]
          if (!r) continue
          const title = decodeEntities(String(r.title || ''))
          const journal = String(r.source || '').trim()
          const year = String(r.pubdate || '').slice(0, 4)
          const pubtypes: string[] = Array.isArray(r.pubtype) ? r.pubtype.map(String) : []
          const affected = pmidNodes.get(pmid) || []

          const flag = classifyPubmedStatus(pubtypes, title)
          if (flag) {
            retractionAlerts.push({
              refKey: `PMID:${pmid}`,
              severity: flag.severity,
              reason: flag.reason,
              journal,
              year,
              title,
              nodeIds: affected.map((x) => x.id),
            })
          }

          if (journal || year) {
            for (const n of affected) {
              const hay = `${n.content || ''}\n${n.detail || ''}\n${(n.tags || []).join(' ')}`
              const missingYear = year && !hay.includes(year)
              const missingJournal = journal && !hay.toLowerCase().includes(journal.toLowerCase())
              if (missingYear || missingJournal) {
                const metaStr = [journal, year].filter(Boolean).join(', ')
                enrichments.push({
                  nodeId: n.id,
                  nodeTitle: n.title,
                  refKey: `PMID:${pmid}`,
                  summary: `补全文献元数据：${metaStr}`,
                  patchDetailAppend: `[体检补全 · PMID:${pmid}] ${metaStr}${title ? ` — ${title}` : ''}`,
                  addTags: year ? [year] : [],
                })
              }
            }
          }
        }
      } catch (e) {
        warnings.push(`PubMed 批量核验失败：${e instanceof Error ? e.message : String(e)}`)
      }
    }

    // 2) 核查独立 DOI（CrossRef，最多 10 篇）
    const dois = [...doiNodes.keys()].slice(0, 10)
    await Promise.allSettled(
      dois.map(async (doi) => {
        try {
          const j = await getJson(`https://api.crossref.org/works/${encodeURIComponent(doi)}`)
          const msg = j?.message
          if (!msg) return
          const title = Array.isArray(msg.title) ? String(msg.title[0] || '') : ''
          const journal = Array.isArray(msg['container-title']) ? String(msg['container-title'][0] || '') : ''
          const yearParts = msg?.issued?.['date-parts']?.[0]
          const year = Array.isArray(yearParts) && yearParts[0] ? String(yearParts[0]) : ''
          const affected = doiNodes.get(doi) || []

          const updates: any[] = Array.isArray(msg['update-to']) ? msg['update-to'] : []
          const isRetracted =
            updates.some((u) => /retract/i.test(String(u?.type || u?.label || ''))) ||
            /^\s*retracted\b/i.test(title)
          if (isRetracted) {
            retractionAlerts.push({
              refKey: `DOI:${doi}`,
              severity: 'retracted',
              reason: 'CrossRef 检测到撤稿更新记录 (Retraction)',
              journal,
              year,
              title,
              nodeIds: affected.map((x) => x.id),
            })
          }

          if (journal || year) {
            for (const n of affected) {
              const hay = `${n.content || ''}\n${n.detail || ''}\n${(n.tags || []).join(' ')}`
              const missingYear = year && !hay.includes(year)
              const missingJournal = journal && !hay.toLowerCase().includes(journal.toLowerCase())
              if (missingYear || missingJournal) {
                const metaStr = [journal, year].filter(Boolean).join(', ')
                enrichments.push({
                  nodeId: n.id,
                  nodeTitle: n.title,
                  refKey: `DOI:${doi}`,
                  summary: `补全 CrossRef 元数据：${metaStr}`,
                  patchDetailAppend: `[体检补全 · DOI:${doi}] ${metaStr}${title ? ` — ${title}` : ''}`,
                  addTags: year ? [year] : [],
                })
              }
            }
          }
        } catch {
          // 单个 DOI 失败不阻塞全局体检
        }
      })
    )

    // 3) 核查 PDB 结构元数据（分辨率 Å 与实验方法，最多 8 个）
    const pdbs = [...pdbNodes.keys()].slice(0, 8)
    await Promise.allSettled(
      pdbs.map(async (pdbId) => {
        try {
          const j = await getJson(`https://data.rcsb.org/rest/v1/core/entry/${pdbId}`)
          const method = String(j?.exptl?.[0]?.method || '').trim()
          const resArr = j?.rcsb_entry_info?.resolution_combined
          const resVal = Array.isArray(resArr) && typeof resArr[0] === 'number' ? `${resArr[0].toFixed(2)} Å` : ''
          const relYear = String(j?.rcsb_accession_info?.initial_release_date || '').slice(0, 4)
          if (!method && !resVal) return

          const affected = pdbNodes.get(pdbId) || []
          for (const n of affected) {
            const hay = `${n.content || ''}\n${n.detail || ''}`
            const missingRes = resVal && !hay.includes('Å') && !hay.toLowerCase().includes('angstrom')
            const missingMethod = method && !hay.toLowerCase().includes(method.toLowerCase().split(' ')[0])
            if (missingRes || missingMethod) {
              const metaStr = [resVal, method, relYear].filter(Boolean).join(' · ')
              enrichments.push({
                nodeId: n.id,
                nodeTitle: n.title,
                refKey: `PDB:${pdbId}`,
                summary: `补全结构元数据：${metaStr}`,
                patchDetailAppend: `[体检补全 · PDB:${pdbId}] ${metaStr}`,
                addTags: method.includes('ELECTRON') ? ['Cryo-EM'] : [],
              })
            }
          }
        } catch {
          // ignore
        }
      })
    )
  }

  const counts = {
    totalNodes: nodes.length,
    totalEdges: edges.length,
    missingSource: base.missingSourceNodes.length,
    orphanNodes: base.orphanNodes.length,
    invalidEdges: base.invalidEdges.length,
    duplicateGroups: base.duplicateGroups.length,
    retractionAlerts: retractionAlerts.length,
    enrichableNodes: enrichments.length,
  }

  return {
    sessionId,
    checkedAt: Date.now(),
    score: computeHealthScore(counts),
    counts,
    missingSourceNodes: base.missingSourceNodes,
    orphanNodes: base.orphanNodes,
    invalidEdges: base.invalidEdges,
    duplicateGroups: base.duplicateGroups,
    retractionAlerts,
    enrichments,
    warnings,
  }
}

export function applyBoardHealthFixes(
  sessionId: string,
  payload: {
    enrichments?: { nodeId: string; patchDetailAppend: string; addTags?: string[] }[]
    markRetractedNodeIds?: string[]
    removeEdgeIds?: string[]
  }
): { updatedNodes: BoardNode[]; removedEdgeIds: string[] } {
  const nodes = listNodes(sessionId)
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const updatedMap = new Map<string, BoardNode>()

  for (const item of payload.enrichments || []) {
    const cur = updatedMap.get(item.nodeId) || byId.get(item.nodeId)
    if (!cur) continue
    const prevDetail = String(cur.detail || '').trim()
    if (prevDetail.includes(item.patchDetailAppend)) continue
    const nextDetail = prevDetail ? `${prevDetail}\n\n${item.patchDetailAppend}` : item.patchDetailAppend
    const nextTags = Array.from(new Set([...(cur.tags || []), ...(item.addTags || [])])).slice(0, 8)
    const updated = updateNode(sessionId, cur.id, { detail: nextDetail, tags: nextTags })
    if (updated) updatedMap.set(updated.id, updated)
  }

  for (const nodeId of payload.markRetractedNodeIds || []) {
    const cur = updatedMap.get(nodeId) || byId.get(nodeId)
    if (!cur) continue
    const nextTags = Array.from(new Set([...(cur.tags || []), '撤稿预警'])).slice(0, 8)
    const updated = updateNode(sessionId, cur.id, { status: 'contradicted', tags: nextTags })
    if (updated) updatedMap.set(updated.id, updated)
  }

  const removedEdgeIds: string[] = []
  for (const edgeId of payload.removeEdgeIds || []) {
    if (deleteEdge(sessionId, edgeId)) {
      removedEdgeIds.push(edgeId)
    }
  }

  return {
    updatedNodes: [...updatedMap.values()],
    removedEdgeIds,
  }
}
