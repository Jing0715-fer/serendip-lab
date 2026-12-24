// db/sessions.ts — Session CRUD、Meta/Budget/Plan/Directions、实验矩阵、报告快照与案件快照导入
import { now, uuid } from '../util'
import {
  db,
  defaultBudget,
  defaultMeta,
  EXPERIMENT_VERIFY_STATUSES,
  insertMessage,
  touchSession,
  type AgentStatus,
  type BoardEdge,
  type BoardNode,
  type Budget,
  type ExperimentDesignRow,
  type ExperimentVerifyStatus,
  type Exploration,
  type ExplorationRow,
  type PendingFinalState,
  type Plan,
  type ResearchDirections,
  type SessionFull,
  type SessionMeta,
  type SessionPhase,
  type SessionRow,
  type SessionSummary,
  type Stats,
  type TaskRecord,
} from './connection'
import { insertEdge, insertNode, listEdges, listNodes, replaceQuestions } from './board'

export function createSession(title?: string, lang?: 'zh' | 'en'): SessionRow {
  const id = uuid()
  const t = now()
  const meta = { ...defaultMeta(), ...(lang === 'en' ? { lang: 'en' as const } : {}) }
  const row: SessionRow = {
    id, title: title || (lang === 'en' ? 'New Project' : '新调查'), phase: 'interview', status: 'idle',
    meta: JSON.stringify(meta), plan: null, narrative: '',
    budget: JSON.stringify(defaultBudget()), created_at: t, updated_at: t,
  }
  db.run(
    `INSERT INTO sessions(id,title,phase,status,meta,plan,narrative,budget,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    [row.id, row.title, row.phase, row.status, row.meta, row.plan, row.narrative, row.budget, t, t]
  )
  return row
}

export function getSessionRow(id: string): SessionRow | null {
  return (db.query('SELECT * FROM sessions WHERE id=?').get(id) as SessionRow) ?? null
}

export function updateSessionFields(
  id: string,
  fields: Partial<{ title: string; phase: string; status: string; meta: string; plan: string | null; narrative: string; budget: string; directions: string | null; pending_final: string | null }>
) {
  const keys = Object.keys(fields)
  if (!keys.length) return
  const setSql = keys.map((k) => `${k}=?`).join(',')
  db.run(`UPDATE sessions SET ${setSql}, updated_at=${now()} WHERE id=?`, [...keys.map((k) => (fields as any)[k]), id])
}

export type NarrativeSnapshot = {
  updatedAt: number
  nodeIds: string[]
  nodeCount: number
  edgeCount: number
  boardDigest: string
}

/** 确定性证据墙指纹（与前端完全一致，用于检测报告是否落后于证据墙变更） */
export function computeBoardDigest(nodes: BoardNode[], edges: BoardEdge[]): string {
  let h = 2166136261 >>> 0
  const mix = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i)
      h = Math.imul(h, 16777619) >>> 0
    }
  }
  const sortedNodes = [...nodes].sort((a, b) => a.id.localeCompare(b.id))
  for (const n of sortedNodes) {
    mix(
      `${n.id}|${n.kind}|${n.title}|${n.content}|${n.status}|${n.confidence ?? ''}|${n.starred ? 1 : 0}|${n.sourceRef ?? ''}|${(n.tags || []).slice().sort().join(',')}\n`
    )
  }
  mix('--EDGES--\n')
  const sortedEdges = [...edges].sort((a, b) =>
    `${a.source}|${a.target}|${a.relation}`.localeCompare(`${b.source}|${b.target}|${b.relation}`)
  )
  for (const e of sortedEdges) {
    mix(`${e.source}>${e.target}:${e.relation}:${e.label ?? ''}\n`)
  }
  return `${sortedNodes.length}:${sortedEdges.length}:${h.toString(16)}`
}

export function getNarrativeSnapshot(sessionId: string): NarrativeSnapshot | null {
  const row = getSessionRow(sessionId)
  if (!row?.meta) return null
  try {
    const parsed = JSON.parse(row.meta)
    const snap = parsed?.narrativeSnapshot
    if (snap && typeof snap.boardDigest === 'string' && Array.isArray(snap.nodeIds)) {
      return snap as NarrativeSnapshot
    }
  } catch {
    // ignore malformed meta
  }
  return null
}

export function saveNarrativeSnapshot(
  sessionId: string,
  nodesInput?: BoardNode[],
  edgesInput?: BoardEdge[]
): NarrativeSnapshot {
  const row = getSessionRow(sessionId)
  const nodes = nodesInput ?? listNodes(sessionId)
  const edges = edgesInput ?? listEdges(sessionId)
  const snapshot: NarrativeSnapshot = {
    updatedAt: now(),
    nodeIds: nodes.map((n) => n.id),
    nodeCount: nodes.length,
    edgeCount: edges.length,
    boardDigest: computeBoardDigest(nodes, edges),
  }
  let metaObj: Record<string, unknown> = {}
  if (row?.meta) {
    try {
      metaObj = JSON.parse(row.meta) || {}
    } catch {
      metaObj = {}
    }
  }
  metaObj.narrativeSnapshot = snapshot
  updateSessionFields(sessionId, { meta: JSON.stringify(metaObj) })
  return snapshot
}

export function getMeta(id: string): SessionMeta {
  const r = getSessionRow(id)
  if (!r) return defaultMeta()
  try {
    return { ...defaultMeta(), ...JSON.parse(r.meta) }
  } catch {
    return defaultMeta()
  }
}

export function saveMeta(id: string, meta: SessionMeta) {
  updateSessionFields(id, { meta: JSON.stringify(meta) })
}

export function getBudget(id: string): Budget {
  const r = getSessionRow(id)
  if (!r) return defaultBudget()
  try {
    return { ...defaultBudget(), ...JSON.parse(r.budget) }
  } catch {
    return defaultBudget()
  }
}

export function saveBudget(id: string, b: Budget) {
  updateSessionFields(id, { budget: JSON.stringify(b) })
}

export function getPlan(id: string): Plan | null {
  const r = getSessionRow(id)
  if (!r || !r.plan) return null
  try {
    return JSON.parse(r.plan) as Plan
  } catch {
    return null
  }
}

export function savePlan(id: string, plan: Plan | null) {
  updateSessionFields(id, { plan: plan ? JSON.stringify(plan) : null })
}

// ---------- 任务历史（Task 30）：跨轮任务记录累积 ----------
export function insertTaskRecord(sessionId: string, rec: Omit<TaskRecord, 'id' | 'sessionId' | 'closedAt'>) {
  const t = now()
  db.run(
    `INSERT INTO task_records(session_id, task_id, round, goal, why, summary, pinned, searches, closed_at)
     VALUES(?,?,?,?,?,?,?,?,?)
     ON CONFLICT(session_id, round, task_id) DO UPDATE SET
       summary=excluded.summary, pinned=excluded.pinned, searches=excluded.searches, closed_at=excluded.closed_at`,
    [
      sessionId,
      String(rec.taskId).slice(0, 64),
      Math.max(1, Math.round(Number(rec.round) || 1)),
      String(rec.goal).slice(0, 300),
      String(rec.why || '').slice(0, 300),
      String(rec.summary || '').slice(0, 400),
      Math.max(0, Math.round(Number(rec.pinned) || 0)),
      Math.max(0, Math.round(Number(rec.searches) || 0)),
      t,
    ]
  )
}

export function listTaskRecords(sessionId: string): TaskRecord[] {
  const rows = db
    .query('SELECT id, session_id, task_id, round, goal, why, summary, pinned, searches, closed_at FROM task_records WHERE session_id = ? ORDER BY round ASC, closed_at ASC')
    .all(sessionId) as any[]
  return rows.map((r) => ({
    id: Number(r.id),
    sessionId: String(r.session_id),
    taskId: String(r.task_id),
    round: Number(r.round),
    goal: String(r.goal || ''),
    why: String(r.why || ''),
    summary: String(r.summary || ''),
    pinned: Number(r.pinned || 0),
    searches: Number(r.searches || 0),
    closedAt: Number(r.closed_at || 0),
  }))
}

// ---------- 延迟收官（Task 23） ----------
export function getPendingFinal(id: string): PendingFinalState | null {
  const r = getSessionRow(id)
  if (!r || !r.pending_final) return null
  try {
    const v = JSON.parse(r.pending_final) as PendingFinalState
    if (typeof v?.since !== 'number') return null
    return {
      since: v.since,
      attempts: Math.max(0, Math.round(Number(v.attempts) || 0)),
      lastAttemptAt: typeof v.lastAttemptAt === 'number' ? v.lastAttemptAt : undefined,
      error: String(v.error || '').slice(0, 200),
    }
  } catch {
    return null
  }
}

export function savePendingFinal(id: string, state: PendingFinalState | null) {
  updateSessionFields(id, { pending_final: state ? JSON.stringify(state) : null })
}

export function listPendingFinalSessions(): { id: string; pending_final: string | null }[] {
  return db.query('SELECT id, pending_final FROM sessions WHERE pending_final IS NOT NULL').all() as {
    id: string
    pending_final: string | null
  }[]
}

// ---------- explorations（课题探索闭环，Task 16） ----------
function mapExploration(r: ExplorationRow): Exploration {
  try {
    const parsed = JSON.parse(r.data) as Omit<Exploration, 'nodeId' | 'topicTitle' | 'updatedAt'>
    return {
      nodeId: r.node_id,
      topicTitle: r.topic_title,
      generatedAt: parsed.generatedAt ?? r.created_at,
      updatedAt: r.updated_at,
      plan: parsed.plan,
      rounds: Array.isArray(parsed.rounds) ? parsed.rounds : [],
    }
  } catch {
    return {
      nodeId: r.node_id,
      topicTitle: r.topic_title,
      generatedAt: r.created_at,
      updatedAt: r.updated_at,
      plan: { objective: '', hypothesis: '', keyQuestions: [], design: [], methods: [], metrics: [], expectedOutcome: '' },
      rounds: [],
    }
  }
}

export function getExploration(sessionId: string, nodeId: string): Exploration | null {
  const r = db
    .query('SELECT * FROM explorations WHERE session_id=? AND node_id=?')
    .get(sessionId, nodeId) as ExplorationRow | undefined
  return r ? mapExploration(r) : null
}

export function listExplorations(sessionId: string): Exploration[] {
  const rows = db.query('SELECT * FROM explorations WHERE session_id=? ORDER BY updated_at DESC').all(sessionId) as ExplorationRow[]
  return rows.map(mapExploration)
}

export function saveExploration(sessionId: string, e: Exploration) {
  const t = now()
  const payload = JSON.stringify({ generatedAt: e.generatedAt, plan: e.plan, rounds: e.rounds })
  const existing = db.query('SELECT node_id FROM explorations WHERE session_id=? AND node_id=?').get(sessionId, e.nodeId)
  if (existing) {
    db.run(
      'UPDATE explorations SET topic_title=?, data=?, updated_at=? WHERE session_id=? AND node_id=?',
      [e.topicTitle.slice(0, 80), payload, t, sessionId, e.nodeId]
    )
  } else {
    db.run(
      'INSERT INTO explorations(node_id,session_id,topic_title,data,created_at,updated_at) VALUES(?,?,?,?,?,?)',
      [e.nodeId, sessionId, e.topicTitle.slice(0, 80), payload, t, t]
    )
  }
  touchSession(sessionId)
}

export function deleteExploration(sessionId: string, nodeId: string) {
  db.run('DELETE FROM explorations WHERE session_id=? AND node_id=?', [sessionId, nodeId])
}

// ---------- directions（深研方向，Task 12） ----------
export function getDirections(id: string): ResearchDirections | null {
  const r = getSessionRow(id)
  if (!r || !r.directions) return null
  try {
    const parsed = JSON.parse(r.directions) as ResearchDirections
    return Array.isArray(parsed?.directions) && parsed.directions.length ? parsed : null
  } catch {
    return null
  }
}

export function saveDirections(id: string, d: ResearchDirections) {
  updateSessionFields(id, { directions: JSON.stringify(d) })
}

export function updateExperimentMatrixRow(
  id: string,
  directionIndex: number,
  rowIndex: number,
  patch: {
    verifyStatus?: ExperimentVerifyStatus
    resultNote?: string
    linkedNodeId?: string | null
  },
  fallbackRows?: ExperimentDesignRow[]
): ResearchDirections | null {
  const current = getDirections(id)
  if (!current || !Array.isArray(current.directions)) return null
  const dir = current.directions[directionIndex]
  if (!dir || !dir.plan) return null
  if ((!Array.isArray(dir.plan.experimentMatrix) || dir.plan.experimentMatrix.length === 0) && Array.isArray(fallbackRows) && fallbackRows.length > 0) {
    dir.plan.experimentMatrix = fallbackRows.map((r) => ({
      hypothesis: String(r.hypothesis || ''),
      assay: String(r.assay || ''),
      controls: String(r.controls || ''),
      readout: String(r.readout || ''),
      falsification: String(r.falsification || ''),
      verifyStatus: r.verifyStatus,
      resultNote: r.resultNote,
      linkedNodeId: r.linkedNodeId,
      updatedAt: r.updatedAt,
    }))
  }
  const matrix = dir.plan.experimentMatrix
  if (!Array.isArray(matrix) || rowIndex < 0 || rowIndex >= matrix.length) return null
  const prev = matrix[rowIndex]
  const next: ExperimentDesignRow = { ...prev, updatedAt: Date.now() }
  if (patch.verifyStatus && EXPERIMENT_VERIFY_STATUSES.includes(patch.verifyStatus)) {
    next.verifyStatus = patch.verifyStatus
  }
  if (typeof patch.resultNote === 'string') {
    const trimmed = patch.resultNote.trim().slice(0, 1200)
    if (trimmed) next.resultNote = trimmed
    else delete next.resultNote
  }
  if (patch.linkedNodeId === null) {
    delete next.linkedNodeId
  } else if (typeof patch.linkedNodeId === 'string' && patch.linkedNodeId.trim()) {
    next.linkedNodeId = patch.linkedNodeId.trim()
  }
  matrix[rowIndex] = next
  saveDirections(id, current)
  return current
}

export function mapSessionFull(r: SessionRow): SessionFull & { narrative: string } {
  const meta = (() => { try { return { ...defaultMeta(), ...JSON.parse(r.meta) } } catch { return defaultMeta() } })()
  const budget = (() => { try { return { ...defaultBudget(), ...JSON.parse(r.budget) } } catch { return defaultBudget() } })()
  return {
    id: r.id,
    title: r.title,
    phase: r.phase as SessionPhase,
    status: r.status as AgentStatus,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    ready: !!meta.ready,
    budget: { maxSteps: budget.maxSteps, maxMinutes: budget.maxMinutes },
    narrative: r.narrative,
    pendingFinal: getPendingFinal(r.id),
  }
}

export function listSessionSummaries(): SessionSummary[] {
  const rows = db.query('SELECT * FROM sessions ORDER BY updated_at DESC').all() as SessionRow[]
  return rows.map((r) => {
    const counts = {
      messages: (db.query('SELECT COUNT(*) c FROM messages WHERE session_id=?').get(r.id) as any).c,
      nodes: (db.query('SELECT COUNT(*) c FROM nodes WHERE session_id=?').get(r.id) as any).c,
      edges: (db.query('SELECT COUNT(*) c FROM edges WHERE session_id=?').get(r.id) as any).c,
      questions: (db.query('SELECT COUNT(*) c FROM questions WHERE session_id=?').get(r.id) as any).c,
    }
    return {
      id: r.id,
      title: r.title,
      phase: r.phase as SessionPhase,
      status: r.status as AgentStatus,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      counts,
      hasNarrative: !!r.narrative,
      hasPendingFinal: !!r.pending_final,
    }
  })
}

export function deleteSession(id: string) {
  db.run('DELETE FROM messages WHERE session_id=?', [id])
  db.run('DELETE FROM nodes WHERE session_id=?', [id])
  db.run('DELETE FROM edges WHERE session_id=?', [id])
  db.run('DELETE FROM questions WHERE session_id=?', [id])
  db.run('DELETE FROM activity WHERE session_id=?', [id])
  db.run('DELETE FROM tool_artifacts WHERE session_id=?', [id])
  db.run('DELETE FROM verified_sources WHERE session_id=?', [id])
  db.run('DELETE FROM tool_cache WHERE session_id=?', [id])
  db.run('DELETE FROM explorations WHERE session_id=?', [id])
  db.run('DELETE FROM task_records WHERE session_id=?', [id])
  db.run('DELETE FROM sessions WHERE id=?', [id])
}

// ---------- stats ----------
export function computeStats(sessionId: string, budget: Budget): Stats {
  const nodes = listNodes(sessionId)
  return {
    ...budget,
    evidenceCount: nodes.filter((n) => n.kind === 'evidence').length,
    sourceCount: nodes.filter((n) => n.kind === 'source').length,
  }
}

// ---------- 快照导入（P2：导入导出的 .serendip.json 案件快照） ----------
export function importSessionSnapshot(raw: any): SessionRow {
  const baseTitle = String(raw?.session?.title || raw?.title || '导入案件').trim().slice(0, 72)
  const row = createSession(`${baseTitle}（导入）`)
  const sid = row.id

  const narrative = typeof raw?.narrative === 'string' ? raw.narrative : ''
  const phase = raw?.nodes?.length || narrative ? 'done' : 'interview'
  updateSessionFields(sid, {
    phase,
    status: phase === 'done' ? 'done' : 'idle',
    narrative,
    plan: raw?.plan ? JSON.stringify(raw.plan) : null,
    directions: raw?.directions ? JSON.stringify(raw.directions) : null,
  })

  const idMap = new Map<string, string>()
  const rawNodes: any[] = Array.isArray(raw?.nodes) ? raw.nodes : []
  for (const n of rawNodes) {
    if (!n || typeof n !== 'object') continue
    const created = insertNode(sid, {
      kind: n.kind || 'evidence',
      title: String(n.title || '未命名线索').slice(0, 140),
      content: String(n.content || ''),
      detail: typeof n.detail === 'string' ? n.detail : null,
      tags: Array.isArray(n.tags) ? n.tags.map(String) : [],
      sourceUrl: typeof n.sourceUrl === 'string' ? n.sourceUrl : null,
      sourceRef: typeof n.sourceRef === 'string' ? n.sourceRef : null,
      confidence: typeof n.confidence === 'number' ? n.confidence : null,
      starred: Boolean(n.starred),
      pinnedBy: n.pinnedBy === 'user' ? 'user' : 'agent',
      status: n.status || 'new',
      position: n.position && typeof n.position.x === 'number' && typeof n.position.y === 'number'
        ? { x: n.position.x, y: n.position.y }
        : null,
    })
    if (typeof n.id === 'string') idMap.set(n.id, created.id)
  }

  const rawEdges: any[] = Array.isArray(raw?.edges) ? raw.edges : []
  for (const e of rawEdges) {
    if (!e || typeof e !== 'object') continue
    const src = idMap.get(String(e.source || ''))
    const tgt = idMap.get(String(e.target || ''))
    if (src && tgt && src !== tgt) {
      insertEdge(sid, src, tgt, e.relation || 'relates', typeof e.label === 'string' ? e.label : null)
    }
  }

  const rawMsgs: any[] = Array.isArray(raw?.messages) ? raw.messages : []
  for (const m of rawMsgs.slice(-120)) {
    if (!m || typeof m.content !== 'string') continue
    insertMessage(sid, {
      role: m.role === 'user' || m.role === 'system' ? m.role : 'assistant',
      kind: m.kind || 'chat',
      content: m.content,
      data: m.data && typeof m.data === 'object' ? m.data : null,
    })
  }

  const rawQs: any[] = Array.isArray(raw?.questions) ? raw.questions : []
  if (rawQs.length > 0) {
    replaceQuestions(
      sid,
      rawQs.map((q) => ({
        text: String(q.text || ''),
        rationale: String(q.rationale || ''),
        scores: {
          novelty: Number(q?.scores?.novelty) || 3,
          feasibility: Number(q?.scores?.feasibility) || 3,
          impact: Number(q?.scores?.impact) || 3,
        },
        recommended: Boolean(q.recommended),
        evidenceRefs: Array.isArray(q.evidenceRefs) ? q.evidenceRefs.map(String) : [],
      }))
    )
  }

  return getSessionRow(sid)!
}
