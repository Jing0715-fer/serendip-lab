// db/global-index.ts — 跨会话证据检索/引入与全局生物医学实体/文献索引
import {
  db,
  insertActivity,
  insertMessage,
  mapNode,
  NODE_KINDS,
  touchSession,
  type BoardNode,
  type ChatMessage,
  type NodeKind,
  type NodeRow,
} from './connection'
import { insertNode } from './board'
import { upsertVerifiedSource } from './artifacts-cache'

// ---------- 跨会话证据复用：搜索历史会话收藏/高置信度卡片 & 一键引入 ----------
export type CrossSessionNode = BoardNode & {
  sessionId: string
  sessionTitle: string
}

export function searchCrossSessionNodes(opts: {
  excludeSessionId?: string
  query?: string
  starredOnly?: boolean
  minConfidence?: number
  kind?: string
  limit?: number
}): CrossSessionNode[] {
  const limit = Math.min(Math.max(Number(opts.limit) || 40, 1), 80)
  const where: string[] = []
  const params: any[] = []

  if (opts.excludeSessionId) {
    where.push('n.session_id != ?')
    params.push(opts.excludeSessionId)
  }
  if (opts.starredOnly) {
    where.push('n.starred = 1')
  }
  if (typeof opts.minConfidence === 'number' && Number.isFinite(opts.minConfidence) && opts.minConfidence > 0) {
    where.push('n.confidence IS NOT NULL AND n.confidence >= ?')
    params.push(opts.minConfidence)
  }
  if (opts.kind && NODE_KINDS.includes(opts.kind as NodeKind)) {
    where.push('n.kind = ?')
    params.push(opts.kind)
  }
  const q = String(opts.query || '').trim()
  if (q) {
    const like = `%${q}%`
    where.push(
      '(n.title LIKE ? COLLATE NOCASE OR n.content LIKE ? COLLATE NOCASE OR COALESCE(n.source_ref, \'\') LIKE ? COLLATE NOCASE OR n.tags LIKE ? COLLATE NOCASE OR s.title LIKE ? COLLATE NOCASE)'
    )
    params.push(like, like, like, like, like)
  }

  const sql = `
    SELECT n.*, s.title AS session_title
    FROM nodes n
    JOIN sessions s ON s.id = n.session_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY n.starred DESC, COALESCE(n.confidence, 0) DESC, n.updated_at DESC
    LIMIT ?
  `
  params.push(limit)
  const rows = db.query(sql).all(...params) as (NodeRow & { session_title: string })[]
  return rows.map((r) => ({
    ...mapNode(r),
    sessionId: r.session_id,
    sessionTitle: r.session_title || '未命名会话',
  }))
}

export function importNodesFromSessions(
  targetSessionId: string,
  sourceNodeIds: string[]
): { imported: BoardNode[]; steerMessage: ChatMessage | null } {
  const uniqueIds = Array.from(new Set(sourceNodeIds.map(String).filter(Boolean))).slice(0, 20)
  if (!uniqueIds.length) return { imported: [], steerMessage: null }

  const imported: BoardNode[] = []
  const sourceLabels: string[] = []

  for (const nid of uniqueIds) {
    const row = db
      .query(
        `SELECT n.*, s.title AS session_title
         FROM nodes n
         JOIN sessions s ON s.id = n.session_id
         WHERE n.id = ?`
      )
      .get(nid) as (NodeRow & { session_title: string }) | undefined
    if (!row || row.session_id === targetSessionId) continue

    const srcNode = mapNode(row)
    const fromTitle = row.session_title || '历史会话'
    const tags = Array.from(
      new Set([...(srcNode.tags || []).filter((t) => t !== 'unverified-ref'), '跨会话引入'])
    ).slice(0, 8)
    const provenance = `【跨会话引入自：${fromTitle}】`
    const mergedDetail = srcNode.detail
      ? `${provenance}\n${srcNode.detail}`.slice(0, 1200)
      : provenance

    const created = insertNode(targetSessionId, {
      kind: srcNode.kind,
      title: srcNode.title,
      content: srcNode.content,
      detail: mergedDetail,
      tags,
      sourceUrl: srcNode.sourceUrl,
      sourceRef: srcNode.sourceRef,
      confidence: srcNode.confidence,
      starred: srcNode.starred,
      pinnedBy: 'user',
      status: srcNode.status,
    })

    if (srcNode.sourceRef) {
      upsertVerifiedSource(targetSessionId, {
        refKey: srcNode.sourceRef,
        kind: 'imported',
        title: srcNode.title,
        url: srcNode.sourceUrl || '',
        tool: 'cross_session_import',
      })
    }

    imported.push(created)
    sourceLabels.push(`「${created.title}」(${fromTitle})`)
  }

  let steerMessage: ChatMessage | null = null
  if (imported.length > 0) {
    const summaryList = imported
      .slice(0, 6)
      .map((n) => `· [${n.kind}] ${n.title}${n.sourceRef ? ` (${n.sourceRef})` : ''}：${n.content.slice(0, 100)}`)
      .join('\n')
    steerMessage = insertMessage(targetSessionId, {
      role: 'user',
      kind: 'steer',
      content: `【跨会话引入 ${imported.length} 张历史证据卡片】\n${summaryList}`,
    })
    insertActivity(targetSessionId, {
      type: 'notice',
      summary: `跨会话引入 ${imported.length} 张卡片：${sourceLabels.slice(0, 3).join('、')}${sourceLabels.length > 3 ? '…' : ''}`,
      ok: true,
    })
    touchSession(targetSessionId)
  }

  return { imported, steerMessage }
}

// ---------- 跨案卷全局实体与文献索引（按蛋白 / 结构 ID / PMID / DOI / 化合物 / 临床试验聚合） ----------
export type GlobalEntityCategory = 'structure' | 'protein' | 'literature' | 'clinical'
export type GlobalEntitySubType =
  | 'PDB'
  | 'EMDB'
  | 'AlphaFold'
  | 'UniProt'
  | 'Gene'
  | 'PMID'
  | 'PMC'
  | 'DOI'
  | 'arXiv'
  | 'ChEMBL'
  | 'NCT'

export type GlobalEntityCard = {
  nodeId: string
  sessionId: string
  sessionTitle: string
  kind: NodeKind
  title: string
  content: string
  sourceRef: string | null
  sourceUrl: string | null
  confidence: number | null
  starred: boolean
  status: BoardNode['status']
  contradictCount: number
  tags: string[]
  createdAt: number
}

export type GlobalEntityEntry = {
  key: string
  category: GlobalEntityCategory
  subType: GlobalEntitySubType
  label: string
  url: string
  sessionCount: number
  cardCount: number
  contradictCount: number
  starredCount: number
  maxConfidence: number | null
  latestAt: number
  cards: GlobalEntityCard[]
}

export type GlobalEntityIndexResult = {
  summary: {
    totalEntities: number
    totalSessions: number
    totalIndexedCards: number
    multiSessionEntities: number
    byCategory: Record<GlobalEntityCategory, number>
  }
  entities: GlobalEntityEntry[]
}

type RawEntityMention = {
  key: string
  category: GlobalEntityCategory
  subType: GlobalEntitySubType
  label: string
  url: string
}

function extractEntityMentionsFromNode(node: BoardNode): RawEntityMention[] {
  const hay = [
    node.sourceRef || '',
    node.sourceUrl || '',
    node.title || '',
    node.content || '',
    ...(node.tags || []),
  ].join(' ')
  if (!hay.trim()) return []

  const found = new Map<string, RawEntityMention>()
  const add = (m: RawEntityMention) => {
    if (!found.has(m.key)) found.set(m.key, m)
  }

  let match: RegExpExecArray | null

  // 1. PDB: 4-char ID (explicit prefix or RCSB URL)
  const pdbRe = /(?:\bPDB[:\s#-]*|rcsb\.org\/structure\/)([0-9][0-9A-Za-z]{3})\b/gi
  while ((match = pdbRe.exec(hay)) !== null) {
    const id = match[1].toUpperCase()
    add({
      key: `PDB:${id}`,
      category: 'structure',
      subType: 'PDB',
      label: `PDB ${id}`,
      url: `https://www.rcsb.org/structure/${id}`,
    })
  }

  // 2. EMDB: EMD-12345 / EMDB:12345
  const emdbRe = /(?:\bEMD[-:\s]?|\bEMDB[:\s#]?|\/emdb\/EMD-)(\d{4,6})\b/gi
  while ((match = emdbRe.exec(hay)) !== null) {
    const num = match[1]
    add({
      key: `EMDB:EMD-${num}`,
      category: 'structure',
      subType: 'EMDB',
      label: `EMD-${num}`,
      url: `https://www.ebi.ac.uk/emdb/EMD-${num}`,
    })
  }

  // 3. AlphaFold: AF-P04637-F1 or alphafold.ebi.ac.uk/entry/P04637
  const afRe = /(?:\bAF-([A-Z0-9]{6,10})-F\d+\b|alphafold\.ebi\.ac\.uk\/entry\/([A-Z0-9]{6,10})\b)/gi
  while ((match = afRe.exec(hay)) !== null) {
    const acc = (match[1] || match[2] || '').toUpperCase()
    if (!acc) continue
    add({
      key: `AF:${acc}`,
      category: 'structure',
      subType: 'AlphaFold',
      label: `AF-${acc}`,
      url: `https://alphafold.ebi.ac.uk/entry/${acc}`,
    })
  }

  // 4. UniProt: UniProt:P04637 or uniprot.org/uniprotkb/P04637
  const uniprotRe =
    /(?:\bUniProt(?:KB)?[:\s#-]*|uniprot\.org\/uniprotkb\/)([OPQ]\d[A-Z0-9]{3}\d|[A-NR-Z]\d[A-Z][A-Z0-9]{2}\d|[A-NR-Z]\d\d[A-Z0-9]{2}\d)\b/gi
  while ((match = uniprotRe.exec(hay)) !== null) {
    const acc = match[1].toUpperCase()
    add({
      key: `UniProt:${acc}`,
      category: 'protein',
      subType: 'UniProt',
      label: `UniProt ${acc}`,
      url: `https://www.uniprot.org/uniprotkb/${acc}`,
    })
  }

  // 5. NCBI Gene: GeneID:5450 / NCBI Gene:5450
  const geneRe = /(?:\b(?:GeneID|NCBI\s+Gene)[:\s#]*|ncbi\.nlm\.nih\.gov\/gene\/)(\d{2,10})\b/gi
  while ((match = geneRe.exec(hay)) !== null) {
    const gid = match[1]
    add({
      key: `Gene:${gid}`,
      category: 'protein',
      subType: 'Gene',
      label: `Gene ${gid}`,
      url: `https://www.ncbi.nlm.nih.gov/gene/${gid}`,
    })
  }

  // 6. PMID
  const pmidRe = /(?:\b(?:PMID|PubMed)[:\s#-]*|pubmed\.ncbi\.nlm\.nih\.gov\/)(\d{4,9})\b/gi
  while ((match = pmidRe.exec(hay)) !== null) {
    const pmid = match[1]
    add({
      key: `PMID:${pmid}`,
      category: 'literature',
      subType: 'PMID',
      label: `PMID ${pmid}`,
      url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
    })
  }

  // 7. PMC
  const pmcRe = /\bPMC[:\s-]*(\d{4,9})\b/gi
  while ((match = pmcRe.exec(hay)) !== null) {
    const pmc = match[1]
    add({
      key: `PMC:${pmc}`,
      category: 'literature',
      subType: 'PMC',
      label: `PMC${pmc}`,
      url: `https://pmc.ncbi.nlm.nih.gov/articles/PMC${pmc}/`,
    })
  }

  // 8. DOI
  const doiRe = /\b(10\.\d{4,9}\/[^\s"'<>)\]}、，。；]+)/gi
  while ((match = doiRe.exec(hay)) !== null) {
    const rawDoi = match[1].replace(/[.,;:!?]+$/, '')
    if (rawDoi.length < 7) continue
    const norm = rawDoi.toLowerCase()
    add({
      key: `DOI:${norm}`,
      category: 'literature',
      subType: 'DOI',
      label: `DOI ${rawDoi.length > 32 ? `${rawDoi.slice(0, 30)}…` : rawDoi}`,
      url: `https://doi.org/${rawDoi}`,
    })
  }

  // 9. arXiv
  const arxivRe = /\barXiv[:\s]*([\d]{4}\.[\d]{4,5}(?:v\d+)?|[a-z-]+\/\d{7})\b/gi
  while ((match = arxivRe.exec(hay)) !== null) {
    const aid = match[1].replace(/v\d+$/i, '')
    add({
      key: `arXiv:${aid}`,
      category: 'literature',
      subType: 'arXiv',
      label: `arXiv:${aid}`,
      url: `https://arxiv.org/abs/${aid}`,
    })
  }

  // 10. ChEMBL
  const chemblRe = /\bCHEMBL[:\s#-]*(\d{1,10})\b/gi
  while ((match = chemblRe.exec(hay)) !== null) {
    const cid = `CHEMBL${match[1]}`
    add({
      key: `ChEMBL:${cid}`,
      category: 'clinical',
      subType: 'ChEMBL',
      label: cid,
      url: `https://www.ebi.ac.uk/chembl/compound_report_card/${cid}/`,
    })
  }

  // 11. ClinicalTrials NCT
  const nctRe = /\b(NCT\d{8})\b/gi
  while ((match = nctRe.exec(hay)) !== null) {
    const nct = match[1].toUpperCase()
    add({
      key: `NCT:${nct}`,
      category: 'clinical',
      subType: 'NCT',
      label: nct,
      url: `https://clinicaltrials.gov/study/${nct}`,
    })
  }

  return Array.from(found.values())
}

export function buildGlobalEntityIndex(opts?: {
  query?: string
  category?: GlobalEntityCategory
  multiSessionOnly?: boolean
  limit?: number
}): GlobalEntityIndexResult {
  const limit = Math.min(Math.max(Number(opts?.limit) || 200, 1), 500)
  const rows = db
    .query(
      `SELECT n.*, s.title AS session_title
       FROM nodes n
       JOIN sessions s ON s.id = n.session_id
       ORDER BY n.updated_at DESC`
    )
    .all() as (NodeRow & { session_title: string })[]

  const contradictRows = db
    .query(`SELECT source, target FROM edges WHERE relation = 'contradicts'`)
    .all() as { source: string; target: string }[]
  const contradictByNode = new Map<string, number>()
  for (const e of contradictRows) {
    contradictByNode.set(e.source, (contradictByNode.get(e.source) ?? 0) + 1)
    contradictByNode.set(e.target, (contradictByNode.get(e.target) ?? 0) + 1)
  }

  const bucket = new Map<
    string,
    {
      meta: RawEntityMention
      sessionIds: Set<string>
      cards: GlobalEntityCard[]
      contradictCount: number
      starredCount: number
      maxConfidence: number | null
      latestAt: number
    }
  >()
  const indexedCardIds = new Set<string>()
  const indexedSessionIds = new Set<string>()

  for (const r of rows) {
    const node = mapNode(r)
    const mentions = extractEntityMentionsFromNode(node)
    if (mentions.length === 0) continue

    indexedCardIds.add(node.id)
    indexedSessionIds.add(r.session_id)
    const cCount = contradictByNode.get(node.id) ?? 0
    const card: GlobalEntityCard = {
      nodeId: node.id,
      sessionId: r.session_id,
      sessionTitle: r.session_title || '未命名案卷',
      kind: node.kind,
      title: node.title,
      content: node.content,
      sourceRef: node.sourceRef,
      sourceUrl: node.sourceUrl,
      confidence: node.confidence,
      starred: node.starred,
      status: node.status,
      contradictCount: cCount,
      tags: node.tags,
      createdAt: node.createdAt,
    }

    for (const m of mentions) {
      let entry = bucket.get(m.key)
      if (!entry) {
        entry = {
          meta: m,
          sessionIds: new Set(),
          cards: [],
          contradictCount: 0,
          starredCount: 0,
          maxConfidence: null,
          latestAt: 0,
        }
        bucket.set(m.key, entry)
      }
      entry.sessionIds.add(r.session_id)
      entry.cards.push(card)
      if (cCount > 0 || node.status === 'contradicted') entry.contradictCount += Math.max(1, cCount)
      if (node.starred) entry.starredCount++
      if (node.confidence != null && (entry.maxConfidence == null || node.confidence > entry.maxConfidence)) {
        entry.maxConfidence = node.confidence
      }
      if (node.createdAt > entry.latestAt) entry.latestAt = node.createdAt
    }
  }

  const allEntries: GlobalEntityEntry[] = Array.from(bucket.values()).map((b) => ({
    key: b.meta.key,
    category: b.meta.category,
    subType: b.meta.subType,
    label: b.meta.label,
    url: b.meta.url,
    sessionCount: b.sessionIds.size,
    cardCount: b.cards.length,
    contradictCount: b.contradictCount,
    starredCount: b.starredCount,
    maxConfidence: b.maxConfidence,
    latestAt: b.latestAt,
    cards: b.cards.sort((a, bCard) => {
      if (a.starred !== bCard.starred) return a.starred ? -1 : 1
      const ca = a.confidence ?? -1
      const cb = bCard.confidence ?? -1
      if (ca !== cb) return cb - ca
      return bCard.createdAt - a.createdAt
    }),
  }))

  const byCategory: Record<GlobalEntityCategory, number> = {
    structure: 0,
    protein: 0,
    literature: 0,
    clinical: 0,
  }
  let multiSessionEntities = 0
  for (const e of allEntries) {
    byCategory[e.category]++
    if (e.sessionCount >= 2) multiSessionEntities++
  }

  const q = String(opts?.query || '').trim().toLowerCase()
  const filtered = allEntries.filter((e) => {
    if (opts?.category && e.category !== opts.category) return false
    if (opts?.multiSessionOnly && e.sessionCount < 2) return false
    if (q) {
      if (e.key.toLowerCase().includes(q) || e.label.toLowerCase().includes(q)) return true
      return e.cards.some(
        (c) =>
          c.title.toLowerCase().includes(q) ||
          c.content.toLowerCase().includes(q) ||
          c.sessionTitle.toLowerCase().includes(q) ||
          (c.sourceRef || '').toLowerCase().includes(q) ||
          c.tags.some((t) => t.toLowerCase().includes(q))
      )
    }
    return true
  })

  filtered.sort((a, b) => {
    if (a.sessionCount !== b.sessionCount) return b.sessionCount - a.sessionCount
    if (a.cardCount !== b.cardCount) return b.cardCount - a.cardCount
    if (a.starredCount !== b.starredCount) return b.starredCount - a.starredCount
    return b.latestAt - a.latestAt
  })

  return {
    summary: {
      totalEntities: allEntries.length,
      totalSessions: indexedSessionIds.size,
      totalIndexedCards: indexedCardIds.size,
      multiSessionEntities,
      byCategory,
    },
    entities: filtered.slice(0, limit),
  }
}
