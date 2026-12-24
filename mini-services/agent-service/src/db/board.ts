// db/board.ts — 证据墙节点、关系边、候选问题 CRUD、同源合并与批量更新
import { now, uuid } from '../util'
import {
  db,
  EVIDENCE_LEVELS,
  insertActivity,
  mapEdge,
  mapNode,
  mapQuestion,
  NODE_KINDS,
  touchSession,
  type BoardEdge,
  type BoardNode,
  type EdgeRelation,
  type EdgeRow,
  type EvidenceLevel,
  type NodeKind,
  type NodeRow,
  type QuestionRow,
  type ResearchQuestion,
} from './connection'

// ---------- nodes ----------
export function insertNode(
  sessionId: string,
  n: Partial<BoardNode> & { title: string; kind: NodeKind }
): BoardNode {
  const id = n.id || uuid()
  const t = now()
  const level = n.level && EVIDENCE_LEVELS.includes(n.level) ? n.level : null
  db.run(
    `INSERT INTO nodes(id,session_id,kind,title,content,detail,tags,source_url,source_ref,confidence,level,starred,pinned_by,status,x,y,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      id, sessionId, n.kind, n.title.slice(0, 60), (n.content || '').slice(0, 400),
      (n.detail || '').slice(0, 1200) || null,
      JSON.stringify(n.tags || []), n.sourceUrl ?? null, n.sourceRef ?? null,
      n.confidence ?? null, level, n.starred ? 1 : 0, n.pinnedBy || 'agent', n.status || 'new',
      null, null, t, t,
    ]
  )
  return {
    id, kind: n.kind, title: n.title.slice(0, 60), content: (n.content || '').slice(0, 400),
    detail: (n.detail || '').slice(0, 1200) || null,
    tags: n.tags || [], sourceUrl: n.sourceUrl ?? null, sourceRef: n.sourceRef ?? null,
    confidence: n.confidence ?? null, level, starred: !!n.starred, pinnedBy: n.pinnedBy || 'agent',
    status: n.status || 'new', createdAt: t, position: null,
  }
}

export function listNodes(sessionId: string): BoardNode[] {
  const rows = db.query('SELECT * FROM nodes WHERE session_id=? ORDER BY created_at ASC').all(sessionId) as NodeRow[]
  return rows.map(mapNode)
}

export function findNodeByTitle(sessionId: string, title: string): BoardNode | null {
  const nodes = listNodes(sessionId)
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '')
  const t = norm(title)
  return nodes.find((n) => norm(n.title) === t) ?? null
}

/** 从 sourceRef / sourceUrl 提取规范化文献标识（PMID 优先，其次 DOI）作为同源去重键 */
export function sourceDedupKey(sourceRef?: string | null, sourceUrl?: string | null): string | null {
  const ref = String(sourceRef || '').trim()
  const url = String(sourceUrl || '').trim()
  const grab = (s: string): string | null => {
    if (!s) return null
    let m = /\bpmid[:\s]*(\d{4,9})\b/i.exec(s) || /pubmed\.ncbi\.nlm\.nih\.gov\/(\d{4,9})/i.exec(s) || /[?&;]pmid=(\d{4,9})\b/i.exec(s)
    if (m) return `PMID:${m[1]}`
    m = /\bdoi[:\s]*(10\.\d{4,9}\/[^\s"'<>]+)/i.exec(s) || /doi\.org\/(10\.\d{4,9}\/[^\s"'<>]+)/i.exec(s)
    if (m) return `DOI:${m[1].replace(/[.,;)]+$/, '').toLowerCase()}`
    return null
  }
  return grab(ref) ?? grab(url)
}

/** 按同源去重键找已钉的证据/文献卡 */
export function findNodeBySourceKey(sessionId: string, key: string): BoardNode | null {
  for (const n of listNodes(sessionId)) {
    if (n.kind !== 'evidence' && n.kind !== 'source') continue
    const k = sourceDedupKey(n.sourceRef, n.sourceUrl)
    if (k && k === key) return n
  }
  return null
}

export function updateNode(
  sessionId: string,
  nodeId: string,
  patch: Partial<Pick<BoardNode, 'confidence' | 'content' | 'detail' | 'status' | 'tags' | 'title' | 'starred' | 'level' | 'kind'>>
): BoardNode | null {
  const sets: string[] = []
  const vals: any[] = []
  if (patch.confidence !== undefined) { sets.push('confidence=?'); vals.push(patch.confidence) }
  if (patch.content !== undefined) { sets.push('content=?'); vals.push(patch.content.slice(0, 400)) }
  if (patch.detail !== undefined) { sets.push('detail=?'); vals.push(patch.detail ? patch.detail.slice(0, 1200) : null) }
  if (patch.status !== undefined) { sets.push('status=?'); vals.push(patch.status) }
  if (patch.tags !== undefined) { sets.push('tags=?'); vals.push(JSON.stringify(patch.tags)) }
  if (patch.title !== undefined) { sets.push('title=?'); vals.push(patch.title.slice(0, 60)) }
  if (patch.starred !== undefined) { sets.push('starred=?'); vals.push(patch.starred ? 1 : 0) }
  if (patch.level !== undefined) { sets.push('level=?'); vals.push(patch.level != null && EVIDENCE_LEVELS.includes(patch.level) ? patch.level : null) }
  if (patch.kind !== undefined && NODE_KINDS.includes(patch.kind)) { sets.push('kind=?'); vals.push(patch.kind) }
  if (sets.length) {
    db.run(`UPDATE nodes SET ${sets.join(',')}, updated_at=${now()} WHERE id=? AND session_id=?`, [...vals, nodeId, sessionId])
    touchSession(sessionId)
  }
  const row = db.query('SELECT * FROM nodes WHERE id=? AND session_id=?').get(nodeId, sessionId) as NodeRow | null
  return row ? mapNode(row) : null
}

export function deleteNode(sessionId: string, nodeId: string): boolean {
  const existing = db.query('SELECT title FROM nodes WHERE id=? AND session_id=?').get(nodeId, sessionId) as { title: string } | null
  if (!existing) return false
  db.run('DELETE FROM edges WHERE session_id=? AND (source=? OR target=?)', [sessionId, nodeId, nodeId])
  db.run('DELETE FROM nodes WHERE session_id=? AND id=?', [sessionId, nodeId])
  insertActivity(sessionId, { type: 'notice', summary: `用户删除了卡片「${existing.title}」` })
  touchSession(sessionId)
  return true
}

export function updateNodeContent(
  sessionId: string,
  nodeId: string,
  content: string,
  confidence: number | null,
  sourceRef: string | null,
  sourceUrl: string | null,
  detail?: string | null,
  level?: EvidenceLevel | null
) {
  db.run(
    `UPDATE nodes SET content=?, confidence=?, source_ref=COALESCE(?, source_ref), source_url=COALESCE(?, source_url), detail=COALESCE(?, detail), level=COALESCE(?, level), updated_at=${now()} WHERE id=? AND session_id=?`,
    [content.slice(0, 400), confidence, sourceRef, sourceUrl, detail ? detail.slice(0, 1200) : null, level ?? null, nodeId, sessionId]
  )
}

export function deleteStaleTopicNodes(sessionId: string, keepTitles: string[]): number {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '')
  const keep = new Set(keepTitles.map(norm))
  const stale = listNodes(sessionId).filter((n) => n.kind === 'topic' && !keep.has(norm(n.title)))
  for (const n of stale) {
    db.run('DELETE FROM edges WHERE session_id=? AND (source=? OR target=?)', [sessionId, n.id, n.id])
    db.run('DELETE FROM nodes WHERE id=? AND session_id=?', [n.id, sessionId])
  }
  return stale.length
}

export function setNodePositions(sessionId: string, positions: { id: string; x: number; y: number }[]) {
  for (const p of positions) {
    db.run(`UPDATE nodes SET x=?, y=?, updated_at=${now()} WHERE id=? AND session_id=?`, [p.x, p.y, p.id, sessionId])
  }
  touchSession(sessionId)
}

// ---------- edges ----------
export function insertEdge(
  sessionId: string,
  source: string,
  target: string,
  relation: EdgeRelation,
  label?: string | null
): BoardEdge | null {
  const dup = db
    .query('SELECT id FROM edges WHERE session_id=? AND source=? AND target=? AND relation=?')
    .get(sessionId, source, target, relation)
  if (dup) return null
  const id = uuid()
  db.run(
    `INSERT INTO edges(id,session_id,source,target,relation,label,created_at) VALUES(?,?,?,?,?,?,?)`,
    [id, sessionId, source, target, relation, label ?? null, now()]
  )
  return { id, source, target, relation, label: label ?? null }
}

export function insertEdgesBatch(
  sessionId: string,
  items: { source: string; target: string; relation: EdgeRelation; label?: string | null }[]
): { created: BoardEdge[]; skipped: number } {
  const validNodeIds = new Set(listNodes(sessionId).map((n) => n.id))
  const created: BoardEdge[] = []
  let skipped = 0
  for (const item of items) {
    const source = String(item.source || '').trim()
    const target = String(item.target || '').trim()
    if (!source || !target || source === target || !validNodeIds.has(source) || !validNodeIds.has(target)) {
      skipped++
      continue
    }
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 40) : null
    const edge = insertEdge(sessionId, source, target, item.relation, label)
    if (edge) created.push(edge)
    else skipped++
  }
  if (created.length > 0) {
    const relSet = Array.from(new Set(created.map((e) => e.relation))).join('/')
    insertActivity(sessionId, {
      type: 'notice',
      summary: `用户批量建立了 ${created.length} 条关系边（${relSet}）`,
    })
    touchSession(sessionId)
  }
  return { created, skipped }
}

export function listEdges(sessionId: string): BoardEdge[] {
  const rows = db.query('SELECT * FROM edges WHERE session_id=? ORDER BY created_at ASC').all(sessionId) as EdgeRow[]
  return rows.map(mapEdge)
}

export function findEdge(sessionId: string, source: string, target: string, relation: EdgeRelation): BoardEdge | null {
  const r = db
    .query('SELECT * FROM edges WHERE session_id=? AND source=? AND target=? AND relation=?')
    .get(sessionId, source, target, relation) as EdgeRow | undefined
  return r ? mapEdge(r) : null
}

export function updateEdgeLabel(sessionId: string, edgeId: string, label: string): void {
  db.run('UPDATE edges SET label=? WHERE session_id=? AND id=?', [label.slice(0, 200), sessionId, edgeId])
}

export function deleteEdge(sessionId: string, edgeId: string): boolean {
  const existing = db.query('SELECT id FROM edges WHERE id=? AND session_id=?').get(edgeId, sessionId)
  if (!existing) return false
  db.run('DELETE FROM edges WHERE id=? AND session_id=?', [edgeId, sessionId])
  insertActivity(sessionId, { type: 'notice', summary: '用户移除了 1 条线索关系边' })
  touchSession(sessionId)
  return true
}

// ---------- questions ----------
export function replaceQuestions(sessionId: string, qs: Omit<ResearchQuestion, 'id'>[]) {
  db.run('DELETE FROM questions WHERE session_id=?', [sessionId])
  const t = now()
  for (const q of qs) {
    db.run(
      `INSERT INTO questions(id,session_id,text,rationale,scores,recommended,evidence_refs,updated_at) VALUES(?,?,?,?,?,?,?,?)`,
      [uuid(), sessionId, q.text, q.rationale, JSON.stringify(q.scores), q.recommended ? 1 : 0, JSON.stringify(q.evidenceRefs || []), t]
    )
  }
}

export function listQuestions(sessionId: string): ResearchQuestion[] {
  const rows = db.query('SELECT * FROM questions WHERE session_id=? ORDER BY updated_at ASC, rowid ASC').all(sessionId) as QuestionRow[]
  return rows.map(mapQuestion)
}

// ---------- 同源节点一键合并（P3：保留主卡、合并摘要与标签、重连去重上下游边） ----------
export function mergeNodes(
  sessionId: string,
  nodeIds: string[],
  primaryId?: string
): { mergedNode: BoardNode; removedIds: string[]; rewiredEdges: number } | null {
  const uniqueIds = Array.from(new Set(nodeIds.map(String).filter(Boolean)))
  if (uniqueIds.length < 2) return null

  const allNodes = listNodes(sessionId)
  const targetNodes = uniqueIds
    .map((nid) => allNodes.find((n) => n.id === nid))
    .filter((n): n is BoardNode => Boolean(n))
  if (targetNodes.length < 2) return null

  const kindRank = (k: NodeKind): number =>
    k === 'evidence' ? 5 : k === 'insight' ? 4 : k === 'hypothesis' ? 3 : k === 'source' ? 2 : 1
  const primary =
    (primaryId ? targetNodes.find((n) => n.id === primaryId) : undefined) ??
    [...targetNodes].sort((a, b) => {
      if (a.starred !== b.starred) return a.starred ? -1 : 1
      const kr = kindRank(b.kind) - kindRank(a.kind)
      if (kr !== 0) return kr
      const cr = (b.confidence ?? 0) - (a.confidence ?? 0)
      if (cr !== 0) return cr
      return (b.content?.length || 0) - (a.content?.length || 0)
    })[0]

  const others = targetNodes.filter((n) => n.id !== primary.id)
  const removedIds = others.map((n) => n.id)
  const removedSet = new Set(removedIds)

  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '')
  const baseContent = (primary.content || '').trim()
  const extraParts: string[] = []
  for (const o of others) {
    const c = (o.content || '').trim()
    if (!c) continue
    if (baseContent && norm(baseContent).includes(norm(c).slice(0, 28))) continue
    extraParts.push(`[${o.title}] ${c}`)
  }
  const mergedContent = extraParts.length
    ? `${baseContent}${baseContent ? '；' : ''}${extraParts.join('；')}`.slice(0, 400)
    : baseContent.slice(0, 400)

  const detailBlocks = [
    primary.detail ? primary.detail.trim() : '',
    `【已合并 ${targetNodes.length} 张同源卡片】`,
    ...targetNodes.map(
      (n, idx) =>
        `${idx + 1}. [${n.kind}] ${n.title}${n.sourceRef ? ` (${n.sourceRef})` : ''}：${n.content || '（无正文）'}`
    ),
  ].filter(Boolean)
  const mergedDetail = detailBlocks.join('\n').slice(0, 1200)

  const mergedTags = Array.from(
    new Set(targetNodes.flatMap((n) => n.tags || []).map((t) => t.trim()).filter(Boolean))
  ).slice(0, 8)

  const confs = targetNodes.map((n) => n.confidence).filter((c): c is number => typeof c === 'number')
  const mergedConfidence = confs.length ? Math.max(...confs) : primary.confidence
  const mergedStarred = targetNodes.some((n) => n.starred)
  const mergedSourceRef = primary.sourceRef || others.find((o) => o.sourceRef)?.sourceRef || null
  const mergedSourceUrl = primary.sourceUrl || others.find((o) => o.sourceUrl)?.sourceUrl || null

  db.run(
    `UPDATE nodes
     SET content=?, detail=?, tags=?, confidence=?, starred=?, source_ref=?, source_url=?, updated_at=?
     WHERE id=? AND session_id=?`,
    [
      mergedContent,
      mergedDetail,
      JSON.stringify(mergedTags),
      mergedConfidence ?? null,
      mergedStarred ? 1 : 0,
      mergedSourceRef,
      mergedSourceUrl,
      now(),
      primary.id,
      sessionId,
    ]
  )

  const allEdges = listEdges(sessionId)
  const existingKeys = new Set<string>()
  for (const e of allEdges) {
    if (!removedSet.has(e.source) && !removedSet.has(e.target)) {
      existingKeys.add(`${e.source}|${e.target}|${e.relation}`)
    }
  }

  let rewiredEdges = 0
  const toInsert: { source: string; target: string; relation: EdgeRelation; label: string | null }[] = []
  for (const e of allEdges) {
    if (!removedSet.has(e.source) && !removedSet.has(e.target)) continue
    const newSrc = removedSet.has(e.source) ? primary.id : e.source
    const newTgt = removedSet.has(e.target) ? primary.id : e.target
    if (newSrc === newTgt) continue
    const key = `${newSrc}|${newTgt}|${e.relation}`
    if (existingKeys.has(key)) continue
    existingKeys.add(key)
    toInsert.push({ source: newSrc, target: newTgt, relation: e.relation, label: e.label })
  }

  for (const rid of removedIds) {
    db.run('DELETE FROM edges WHERE session_id=? AND (source=? OR target=?)', [sessionId, rid, rid])
    db.run('DELETE FROM nodes WHERE session_id=? AND id=?', [sessionId, rid])
  }
  for (const ne of toInsert) {
    const created = insertEdge(sessionId, ne.source, ne.target, ne.relation, ne.label)
    if (created) rewiredEdges++
  }

  insertActivity(sessionId, {
    type: 'notice',
    summary: `已合并 ${targetNodes.length} 张同源卡片 → 「${primary.title}」（重连 ${rewiredEdges} 条关系）`,
    ok: true,
  })
  touchSession(sessionId)

  const updated = listNodes(sessionId).find((n) => n.id === primary.id)!
  return { mergedNode: updated, removedIds, rewiredEdges }
}

// ---------- P7：一键批量合并全部同源重复卡片组 ----------
export function mergeNodeGroups(
  sessionId: string,
  groups: { nodeIds: string[]; primaryId?: string }[]
): { mergedGroups: number; totalRemoved: number; totalRewired: number } {
  let mergedGroups = 0
  let totalRemoved = 0
  let totalRewired = 0
  for (const g of groups) {
    if (!Array.isArray(g?.nodeIds) || g.nodeIds.length < 2) continue
    const res = mergeNodes(sessionId, g.nodeIds, g.primaryId)
    if (res) {
      mergedGroups++
      totalRemoved += res.removedIds.length
      totalRewired += res.rewiredEdges
    }
  }
  if (mergedGroups > 0) {
    insertActivity(sessionId, {
      type: 'notice',
      summary: `一键全图去重：合并 ${mergedGroups} 组同源卡片，移除 ${totalRemoved} 张重复卡，重连 ${totalRewired} 条关系`,
      ok: true,
    })
    touchSession(sessionId)
  }
  return { mergedGroups, totalRemoved, totalRewired }
}

// ---------- 证据墙多选：批量删除 / 批量收藏 / 批量增删与重命名标签 ----------
export type BatchNodeOp =
  | { action: 'delete' }
  | { action: 'star'; starred: boolean }
  | { action: 'add_tags'; tags: string[] }
  | { action: 'remove_tags'; tags: string[] }
  | { action: 'rename_tag'; fromTag: string; toTag: string }

export function batchUpdateNodes(
  sessionId: string,
  nodeIds: string[],
  op: BatchNodeOp
): { affected: number } {
  const uniqueIds = Array.from(new Set(nodeIds.map(String).filter(Boolean))).slice(0, 500)
  if (!uniqueIds.length) return { affected: 0 }

  const existingNodes = listNodes(sessionId)
  const existingMap = new Map(existingNodes.map((n) => [n.id, n]))
  const targets = uniqueIds.map((id) => existingMap.get(id)).filter((n): n is BoardNode => Boolean(n))
  if (!targets.length) return { affected: 0 }

  const ts = now()
  let affected = 0

  if (op.action === 'delete') {
    for (const n of targets) {
      db.run('DELETE FROM edges WHERE session_id=? AND (source=? OR target=?)', [sessionId, n.id, n.id])
      db.run('DELETE FROM nodes WHERE session_id=? AND id=?', [sessionId, n.id])
      affected++
    }
    insertActivity(sessionId, {
      type: 'notice',
      summary: `批量删除了 ${affected} 张证据卡片`,
      ok: true,
    })
    touchSession(sessionId)
    return { affected }
  }

  if (op.action === 'star') {
    const starVal = op.starred ? 1 : 0
    for (const n of targets) {
      db.run('UPDATE nodes SET starred=?, updated_at=? WHERE session_id=? AND id=?', [
        starVal,
        ts,
        sessionId,
        n.id,
      ])
      affected++
    }
    insertActivity(sessionId, {
      type: 'notice',
      summary: op.starred ? `批量收藏了 ${affected} 张证据卡片` : `批量取消收藏了 ${affected} 张证据卡片`,
      ok: true,
    })
    touchSession(sessionId)
    return { affected }
  }

  if (op.action === 'add_tags') {
    const cleanTags = Array.from(
      new Set(
        (op.tags || [])
          .map((t) => String(t).trim().slice(0, 24))
          .filter(Boolean)
      )
    ).slice(0, 6)
    if (!cleanTags.length) return { affected: 0 }
    for (const n of targets) {
      const merged = Array.from(new Set([...(n.tags || []), ...cleanTags])).slice(0, 10)
      db.run('UPDATE nodes SET tags=?, updated_at=? WHERE session_id=? AND id=?', [
        JSON.stringify(merged),
        ts,
        sessionId,
        n.id,
      ])
      affected++
    }
    insertActivity(sessionId, {
      type: 'notice',
      summary: `批量为 ${affected} 张卡片添加标签：${cleanTags.join('、')}`,
      ok: true,
    })
    touchSession(sessionId)
    return { affected }
  }

  if (op.action === 'remove_tags') {
    const removeSet = new Set(
      (op.tags || [])
        .map((t) => String(t).trim())
        .filter(Boolean)
    )
    if (!removeSet.size) return { affected: 0 }
    for (const n of targets) {
      const prev = n.tags || []
      const next = prev.filter((t) => !removeSet.has(t.trim()))
      if (next.length === prev.length) continue
      db.run('UPDATE nodes SET tags=?, updated_at=? WHERE session_id=? AND id=?', [
        JSON.stringify(next),
        ts,
        sessionId,
        n.id,
      ])
      affected++
    }
    if (affected > 0) {
      insertActivity(sessionId, {
        type: 'notice',
        summary: `批量从 ${affected} 张卡片移除了标签：${Array.from(removeSet).join('、')}`,
        ok: true,
      })
      touchSession(sessionId)
    }
    return { affected }
  }

  if (op.action === 'rename_tag') {
    const fromTag = String(op.fromTag || '').trim()
    const toTag = String(op.toTag || '').trim().slice(0, 24)
    if (!fromTag || !toTag || fromTag === toTag) return { affected: 0 }
    for (const n of targets) {
      const prev = n.tags || []
      if (!prev.some((t) => t.trim() === fromTag)) continue
      const next = Array.from(
        new Set(prev.map((t) => (t.trim() === fromTag ? toTag : t.trim())).filter(Boolean))
      ).slice(0, 10)
      db.run('UPDATE nodes SET tags=?, updated_at=? WHERE session_id=? AND id=?', [
        JSON.stringify(next),
        ts,
        sessionId,
        n.id,
      ])
      affected++
    }
    if (affected > 0) {
      insertActivity(sessionId, {
        type: 'notice',
        summary: `将标签「${fromTag}」重命名为「${toTag}」（更新 ${affected} 张卡片）`,
        ok: true,
      })
      touchSession(sessionId)
    }
    return { affected }
  }

  return { affected: 0 }
}
