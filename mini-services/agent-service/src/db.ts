// db.ts — bun:sqlite 初始化（WAL）+ 全部 CRUD
// 类型契约与 docs/ARCHITECTURE.md §2/§5 保持一致
import { Database } from 'bun:sqlite'
import { mkdirSync } from 'fs'
import { join } from 'path'
import { now, uuid } from './util'

// ---------- 共享类型（§2） ----------
export type SessionPhase =
  | 'interview' | 'planning' | 'investigating' | 'synthesizing'
  | 'awaiting_user' | 'done'

export type AgentStatus =
  | 'idle' | 'thinking' | 'running' | 'paused'
  | 'awaiting_user' | 'done' | 'error' | 'interrupted'

export type NodeKind = 'question' | 'hypothesis' | 'evidence' | 'insight' | 'source' | 'gap'

export type EdgeRelation = 'supports' | 'contradicts' | 'relates' | 'derives' | 'answers'

export type BoardNode = {
  id: string
  kind: NodeKind
  title: string
  content: string
  tags: string[]
  sourceUrl: string | null
  sourceRef: string | null
  confidence: number | null
  starred: boolean
  pinnedBy: 'agent' | 'user'
  status: 'new' | 'strong' | 'weak' | 'contradicted'
  createdAt: number
  position: { x: number; y: number } | null
}

export type BoardEdge = {
  id: string
  source: string
  target: string
  relation: EdgeRelation
  label: string | null
}

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant' | 'system'
  kind: 'chat' | 'question' | 'steer' | 'steer_ack' | 'notice' | 'synthesis'
  content: string
  data: Record<string, unknown> | null
  createdAt: number
}

export type ResearchQuestion = {
  id: string
  text: string
  rationale: string
  scores: { novelty: number; feasibility: number; impact: number }
  recommended: boolean
  evidenceRefs: string[]
}

// ---------- 深研方向（Task 12：从证据链提炼研究方向 + 研究计划） ----------

export type DirectionPlanStep = { step: string; detail: string; duration?: string }
export type DirectionLiterature = { ref: string; note?: string }
export const EXPERIMENT_VERIFY_STATUSES = ['pending', 'running', 'confirmed', 'falsified'] as const
export type ExperimentVerifyStatus = (typeof EXPERIMENT_VERIFY_STATUSES)[number]

export type ExperimentDesignRow = {
  hypothesis: string
  assay: string
  controls: string
  readout: string
  falsification: string
  verifyStatus?: ExperimentVerifyStatus
  resultNote?: string
  linkedNodeId?: string
  updatedAt?: number
}

export type ResearchDirection = {
  title: string
  why: string
  scores: { novelty: number; feasibility: number; impact: number }
  evidenceRefs: string[]
  plan: {
    objective: string
    keyQuestions: string[]
    approach: DirectionPlanStep[]
    methods: string[]
    expectedOutcome: string
    risks?: string
    experimentMatrix?: ExperimentDesignRow[]
  }
  literature: DirectionLiterature[]
}

export type ResearchDirections = {
  generatedAt: number
  summary?: string
  directions: ResearchDirection[]
}

export type PlanTask = {
  id: string
  goal: string
  why: string
  queries: string[]
  toolsHint: string[]
  expectedEvidence: string
  done: boolean
  summary?: string
}

export type Plan = {
  round: number
  focusQuestion: string
  tasks: PlanTask[]
  hypotheses: { title: string; basis: string }[]
}

export type SessionMeta = {
  ready: boolean
  signals: {
    topic: string
    organism: string
    scale: string
    mechanism_interest: string
    method_context: string
  }
  pendingQuestion?: string | null
  title_suggestion?: string
}

export type Budget = {
  maxSteps: number
  maxMinutes: number
  stepsUsed: number
  toolCalls: number
  llmCalls: number
  startedAt: number | null
  round: number
  elapsedMs: number
  inputTokens?: number
  outputTokens?: number
}

export type Stats = Budget & {
  evidenceCount: number
  sourceCount: number
}

export type ActivityEvent = {
  id: number
  ts: number
  type: 'thought' | 'tool_call' | 'tool_result' | 'phase' | 'notice'
  tool?: string
  summary: string
  ok?: boolean
  durationMs?: number
  step?: number
}

export type SessionSummary = {
  id: string
  title: string
  phase: SessionPhase
  status: AgentStatus
  createdAt: number
  updatedAt: number
  counts: { messages: number; nodes: number; edges: number; questions: number }
  hasNarrative: boolean
}

export type SessionFull = {
  id: string
  title: string
  phase: SessionPhase
  status: AgentStatus
  createdAt: number
  updatedAt: number
  ready: boolean
  budget: { maxSteps: number; maxMinutes: number }
}

export const NODE_KINDS: NodeKind[] = ['question', 'hypothesis', 'evidence', 'insight', 'source', 'gap']
export const EDGE_RELATIONS: EdgeRelation[] = ['supports', 'contradicts', 'relates', 'derives', 'answers']

// ---------- 数据库初始化 ----------
const DATA_DIR = join(process.cwd(), 'data')
const DB_PATH = join(DATA_DIR, 'serendip.db')
mkdirSync(DATA_DIR, { recursive: true })

export const db = new Database(DB_PATH)
db.exec('PRAGMA journal_mode=WAL;')
db.exec('PRAGMA busy_timeout=5000;')

db.exec(`
CREATE TABLE IF NOT EXISTS sessions(
  id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '新调查',
  phase TEXT NOT NULL DEFAULT 'interview', status TEXT NOT NULL DEFAULT 'idle',
  meta TEXT NOT NULL DEFAULT '{}',
  plan TEXT, narrative TEXT NOT NULL DEFAULT '',
  budget TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages(
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'chat', content TEXT NOT NULL,
  data TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS nodes(
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, kind TEXT NOT NULL,
  title TEXT NOT NULL, content TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]', source_url TEXT, source_ref TEXT,
  confidence REAL, starred INTEGER NOT NULL DEFAULT 0,
  pinned_by TEXT NOT NULL DEFAULT 'agent', status TEXT NOT NULL DEFAULT 'new',
  x REAL, y REAL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS edges(
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
  source TEXT NOT NULL, target TEXT NOT NULL,
  relation TEXT NOT NULL DEFAULT 'relates', label TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS questions(
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, text TEXT NOT NULL,
  rationale TEXT NOT NULL DEFAULT '', scores TEXT NOT NULL DEFAULT '{}',
  recommended INTEGER NOT NULL DEFAULT 0, evidence_refs TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS activity(
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL,
  type TEXT NOT NULL, tool TEXT, summary TEXT NOT NULL,
  ok INTEGER, duration_ms INTEGER, step INTEGER, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_msg_session ON messages(session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_nodes_session ON nodes(session_id);
CREATE INDEX IF NOT EXISTS idx_edges_session ON edges(session_id);
CREATE INDEX IF NOT EXISTS idx_q_session ON questions(session_id);
CREATE INDEX IF NOT EXISTS idx_act_session ON activity(session_id, id);
CREATE TABLE IF NOT EXISTS settings(
  key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tool_artifacts(
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
  tool TEXT NOT NULL, summary TEXT NOT NULL,
  content TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_art_session ON tool_artifacts(session_id, created_at);
CREATE TABLE IF NOT EXISTS verified_sources(
  session_id TEXT NOT NULL, ref_key TEXT NOT NULL,
  kind TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '', tool TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, ref_key)
);
CREATE INDEX IF NOT EXISTS idx_vsrc_session ON verified_sources(session_id);
CREATE TABLE IF NOT EXISTS tool_cache(
  session_id TEXT NOT NULL, cache_key TEXT NOT NULL,
  tool TEXT NOT NULL, response TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, cache_key)
);
CREATE INDEX IF NOT EXISTS idx_tcache_session ON tool_cache(session_id);
`)

// 轻量迁移：老库补 nodes.detail 列（卡片详细说明，Task 11）
try {
  const cols = db.query('PRAGMA table_info(nodes)').all() as { name: string }[]
  if (!cols.some((c) => c.name === 'detail')) {
    db.exec('ALTER TABLE nodes ADD COLUMN detail TEXT')
    console.log('[db] migrated: nodes.detail added')
  }
} catch (e) {
  console.error('[db] migrate nodes.detail failed:', e)
}

// 轻量迁移：老库补 sessions.directions 列（深研方向，Task 12）
try {
  const cols = db.query('PRAGMA table_info(sessions)').all() as { name: string }[]
  if (!cols.some((c) => c.name === 'directions')) {
    db.exec('ALTER TABLE sessions ADD COLUMN directions TEXT')
    console.log('[db] migrated: sessions.directions added')
  }
} catch (e) {
  console.error('[db] migrate sessions.directions failed:', e)
}

// 启动时：未完成的会话标记 interrupted（phase 保留）
db.exec(
  `UPDATE sessions SET status='interrupted', updated_at=${now()} WHERE status IN ('running','thinking','paused','awaiting_user')`
)

// ---------- 行映射 ----------
type SessionRow = {
  id: string; title: string; phase: string; status: string
  meta: string; plan: string | null; narrative: string; budget: string
  directions: string | null
  created_at: number; updated_at: number
}
type MessageRow = {
  id: string; session_id: string; role: string; kind: string
  content: string; data: string | null; created_at: number
}
type NodeRow = {
  id: string; session_id: string; kind: string; title: string; content: string
  tags: string; source_url: string | null; source_ref: string | null
  confidence: number | null; starred: number; pinned_by: string; status: string
  x: number | null; y: number | null; created_at: number; updated_at: number
  detail: string | null
}
type EdgeRow = {
  id: string; session_id: string; source: string; target: string
  relation: string; label: string | null; created_at: number
}
type QuestionRow = {
  id: string; session_id: string; text: string; rationale: string
  scores: string; recommended: number; evidence_refs: string; updated_at: number
}
type ActivityRow = {
  id: number; session_id: string; type: string; tool: string | null
  summary: string; ok: number | null; duration_ms: number | null
  step: number | null; created_at: number
}

function mapMessage(r: MessageRow): ChatMessage {
  return {
    id: r.id,
    role: r.role as ChatMessage['role'],
    kind: r.kind as ChatMessage['kind'],
    content: r.content,
    data: r.data ? JSON.parse(r.data) : null,
    createdAt: r.created_at,
  }
}

function mapNode(r: NodeRow): BoardNode {
  return {
    id: r.id,
    kind: r.kind as NodeKind,
    title: r.title,
    content: r.content,
    detail: r.detail ?? null,
    tags: JSON.parse(r.tags || '[]'),
    sourceUrl: r.source_url,
    sourceRef: r.source_ref,
    confidence: r.confidence,
    starred: !!r.starred,
    pinnedBy: r.pinned_by as 'agent' | 'user',
    status: r.status as BoardNode['status'],
    createdAt: r.created_at,
    position: r.x != null && r.y != null ? { x: r.x, y: r.y } : null,
  }
}

function mapEdge(r: EdgeRow): BoardEdge {
  return {
    id: r.id,
    source: r.source,
    target: r.target,
    relation: r.relation as EdgeRelation,
    label: r.label,
  }
}

function mapQuestion(r: QuestionRow): ResearchQuestion {
  return {
    id: r.id,
    text: r.text,
    rationale: r.rationale,
    scores: JSON.parse(r.scores || '{}'),
    recommended: !!r.recommended,
    evidenceRefs: JSON.parse(r.evidence_refs || '[]'),
  }
}

function mapActivity(r: ActivityRow): ActivityEvent {
  return {
    id: r.id,
    ts: r.created_at,
    type: r.type as ActivityEvent['type'],
    tool: r.tool ?? undefined,
    summary: r.summary,
    ok: r.ok == null ? undefined : !!r.ok,
    durationMs: r.duration_ms ?? undefined,
    step: r.step ?? undefined,
  }
}

export function defaultMeta(): SessionMeta {
  return {
    ready: false,
    signals: { topic: '', organism: '', scale: '', mechanism_interest: '', method_context: '' },
    pendingQuestion: null,
  }
}

export function defaultBudget(): Budget {
  return { maxSteps: 40, maxMinutes: 15, stepsUsed: 0, toolCalls: 0, llmCalls: 0, startedAt: null, round: 0, elapsedMs: 0, inputTokens: 0, outputTokens: 0 }
}

// ---------- sessions ----------
export function createSession(title?: string): SessionRow {
  const id = uuid()
  const t = now()
  const row: SessionRow = {
    id, title: title || '新调查', phase: 'interview', status: 'idle',
    meta: JSON.stringify(defaultMeta()), plan: null, narrative: '',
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

export function touchSession(id: string) {
  db.run(`UPDATE sessions SET updated_at=? WHERE id=?`, [now(), id])
}

export function updateSessionFields(id: string, fields: Partial<{ title: string; phase: string; status: string; meta: string; plan: string | null; narrative: string; budget: string; directions: string | null }>) {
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
  db.run('DELETE FROM sessions WHERE id=?', [id])
}

// ---------- messages ----------
export function insertMessage(
  sessionId: string,
  msg: { role: ChatMessage['role']; kind: ChatMessage['kind']; content: string; data?: Record<string, unknown> | null }
): ChatMessage {
  const id = uuid()
  const t = now()
  db.run(
    `INSERT INTO messages(id,session_id,role,kind,content,data,created_at) VALUES(?,?,?,?,?,?,?)`,
    [id, sessionId, msg.role, msg.kind, msg.content, msg.data ? JSON.stringify(msg.data) : null, t]
  )
  return { id, role: msg.role, kind: msg.kind, content: msg.content, data: msg.data ?? null, createdAt: t }
}

export function listMessages(sessionId: string): ChatMessage[] {
  const rows = db.query('SELECT * FROM messages WHERE session_id=? ORDER BY created_at ASC, id ASC').all(sessionId) as MessageRow[]
  return rows.map(mapMessage)
}

// ---------- nodes ----------
export function insertNode(
  sessionId: string,
  n: Partial<BoardNode> & { title: string; kind: NodeKind }
): BoardNode {
  const id = n.id || uuid()
  const t = now()
  db.run(
    `INSERT INTO nodes(id,session_id,kind,title,content,detail,tags,source_url,source_ref,confidence,starred,pinned_by,status,x,y,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      id, sessionId, n.kind, n.title.slice(0, 60), (n.content || '').slice(0, 400),
      (n.detail || '').slice(0, 1200) || null,
      JSON.stringify(n.tags || []), n.sourceUrl ?? null, n.sourceRef ?? null,
      n.confidence ?? null, n.starred ? 1 : 0, n.pinnedBy || 'agent', n.status || 'new',
      null, null, t, t,
    ]
  )
  return {
    id, kind: n.kind, title: n.title.slice(0, 60), content: (n.content || '').slice(0, 400),
    detail: (n.detail || '').slice(0, 1200) || null,
    tags: n.tags || [], sourceUrl: n.sourceUrl ?? null, sourceRef: n.sourceRef ?? null,
    confidence: n.confidence ?? null, starred: !!n.starred, pinnedBy: n.pinnedBy || 'agent',
    status: n.status || 'new', createdAt: t, position: null,
  }
}

export function listNodes(sessionId: string): BoardNode[] {
  const rows = db.query('SELECT * FROM nodes WHERE session_id=? ORDER BY created_at ASC').all(sessionId) as NodeRow[]
  return rows.map(mapNode)
}

export function findNodeByTitle(sessionId: string, title: string): BoardNode | null {
  // 精确匹配（忽略大小写与空白）
  const nodes = listNodes(sessionId)
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '')
  const t = norm(title)
  let hit = nodes.find((n) => norm(n.title) === t)
  if (hit) return hit
  // 子串包含匹配 → 多命中取最新
  const contains = nodes.filter((n) => norm(n.title).includes(t) || t.includes(norm(n.title)))
  if (contains.length) return contains[contains.length - 1]
  return null
}

export function updateNode(sessionId: string, nodeId: string, patch: Partial<Pick<BoardNode, 'confidence' | 'content' | 'detail' | 'status' | 'tags' | 'title' | 'starred'>>) {
  const sets: string[] = []
  const vals: any[] = []
  if (patch.confidence !== undefined) { sets.push('confidence=?'); vals.push(patch.confidence) }
  if (patch.content !== undefined) { sets.push('content=?'); vals.push(patch.content.slice(0, 400)) }
  if (patch.detail !== undefined) { sets.push('detail=?'); vals.push(patch.detail ? patch.detail.slice(0, 1200) : null) }
  if (patch.status !== undefined) { sets.push('status=?'); vals.push(patch.status) }
  if (patch.tags !== undefined) { sets.push('tags=?'); vals.push(JSON.stringify(patch.tags)) }
  if (patch.title !== undefined) { sets.push('title=?'); vals.push(patch.title.slice(0, 60)) }
  if (patch.starred !== undefined) { sets.push('starred=?'); vals.push(patch.starred ? 1 : 0) }
  if (!sets.length) return
  db.run(`UPDATE nodes SET ${sets.join(',')}, updated_at=${now()} WHERE id=? AND session_id=?`, [...vals, nodeId, sessionId])
  touchSession(sessionId)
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

export function updateNodeContent(sessionId: string, nodeId: string, content: string, confidence: number | null, sourceRef: string | null, sourceUrl: string | null, detail?: string | null) {
  db.run(
    `UPDATE nodes SET content=?, confidence=?, source_ref=COALESCE(?, source_ref), source_url=COALESCE(?, source_url), detail=COALESCE(?, detail), updated_at=${now()} WHERE id=? AND session_id=?`,
    [content.slice(0, 400), confidence, sourceRef, sourceUrl, detail ? detail.slice(0, 1200) : null, nodeId, sessionId]
  )
}

export function setNodePositions(sessionId: string, positions: { id: string; x: number; y: number }[]) {
  for (const p of positions) {
    db.run(`UPDATE nodes SET x=?, y=?, updated_at=${now()} WHERE id=? AND session_id=?`, [p.x, p.y, p.id, sessionId])
  }
  touchSession(sessionId)
}

// ---------- edges ----------
export function insertEdge(sessionId: string, source: string, target: string, relation: EdgeRelation, label?: string | null): BoardEdge | null {
  // 防重复边（同 source+target+relation）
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

// ---------- activity ----------
export function insertActivity(
  sessionId: string,
  ev: { type: ActivityEvent['type']; tool?: string; summary: string; ok?: boolean; durationMs?: number; step?: number }
) {
  db.run(
    `INSERT INTO activity(session_id,type,tool,summary,ok,duration_ms,step,created_at) VALUES(?,?,?,?,?,?,?,?)`,
    [sessionId, ev.type, ev.tool ?? null, ev.summary, ev.ok == null ? null : ev.ok ? 1 : 0, ev.durationMs ?? null, ev.step ?? null, now()]
  )
}

export function listActivity(sessionId: string, limit = 120): ActivityEvent[] {
  const rows = db
    .query('SELECT * FROM activity WHERE session_id=? ORDER BY id DESC LIMIT ?')
    .all(sessionId, limit) as ActivityRow[]
  return rows.reverse().map(mapActivity)
}

// ---------- tool_artifacts（P0：超长工具输出落盘，支持按需分段读取） ----------
export type ToolArtifact = {
  id: string
  sessionId: string
  tool: string
  summary: string
  content: string
  createdAt: number
}

export function saveToolArtifact(sessionId: string, tool: string, content: string, summary: string): ToolArtifact {
  const id = `art_${uuid().slice(0, 12)}`
  const createdAt = now()
  db.run(
    `INSERT INTO tool_artifacts(id,session_id,tool,summary,content,created_at) VALUES(?,?,?,?,?,?)`,
    [id, sessionId, tool, summary.slice(0, 300), content, createdAt]
  )
  return { id, sessionId, tool, summary: summary.slice(0, 300), content, createdAt }
}

export function getToolArtifact(sessionId: string, id: string): ToolArtifact | null {
  const row = db
    .query('SELECT id, session_id, tool, summary, content, created_at FROM tool_artifacts WHERE id=? AND session_id=?')
    .get(id, sessionId) as { id: string; session_id: string; tool: string; summary: string; content: string; created_at: number } | undefined
  if (!row) return null
  return {
    id: row.id,
    sessionId: row.session_id,
    tool: row.tool,
    summary: row.summary,
    content: row.content,
    createdAt: row.created_at,
  }
}

// ---------- verified_sources（P1：防幻觉引用注册表） ----------
export type VerifiedSource = {
  sessionId: string
  refKey: string
  kind: string
  title: string
  url: string
  tool: string
  createdAt: number
}

export function upsertVerifiedSource(
  sessionId: string,
  src: { refKey: string; kind: string; title?: string; url?: string; tool?: string }
) {
  const key = src.refKey.trim()
  if (!key) return
  db.run(
    `INSERT INTO verified_sources(session_id,ref_key,kind,title,url,tool,created_at)
     VALUES(?,?,?,?,?,?,?)
     ON CONFLICT(session_id, ref_key) DO UPDATE SET
       title = CASE WHEN excluded.title != '' THEN excluded.title ELSE verified_sources.title END,
       url = CASE WHEN excluded.url != '' THEN excluded.url ELSE verified_sources.url END`,
    [sessionId, key, src.kind, (src.title || '').slice(0, 300), (src.url || '').slice(0, 500), src.tool || '', now()]
  )
}

export function findVerifiedSource(sessionId: string, refKey: string): VerifiedSource | null {
  const row = db
    .query('SELECT session_id, ref_key, kind, title, url, tool, created_at FROM verified_sources WHERE session_id=? AND ref_key=?')
    .get(sessionId, refKey.trim()) as
    | { session_id: string; ref_key: string; kind: string; title: string; url: string; tool: string; created_at: number }
    | undefined
  if (!row) return null
  return {
    sessionId: row.session_id,
    refKey: row.ref_key,
    kind: row.kind,
    title: row.title,
    url: row.url,
    tool: row.tool,
    createdAt: row.created_at,
  }
}

export function countVerifiedSources(sessionId: string): number {
  const row = db.query('SELECT COUNT(*) as c FROM verified_sources WHERE session_id=?').get(sessionId) as { c: number } | undefined
  return row?.c ?? 0
}

// ---------- tool_cache（P1：会话级工具缓存） ----------
export function getToolCache(sessionId: string, cacheKey: string): unknown | undefined {
  const row = db
    .query('SELECT response FROM tool_cache WHERE session_id=? AND cache_key=?')
    .get(sessionId, cacheKey) as { response: string } | undefined
  if (!row) return undefined
  try {
    return JSON.parse(row.response)
  } catch {
    return row.response
  }
}

export function saveToolCache(sessionId: string, cacheKey: string, tool: string, response: unknown) {
  let serialized: string
  try {
    serialized = JSON.stringify(response)
  } catch {
    return
  }
  db.run(
    `INSERT INTO tool_cache(session_id,cache_key,tool,response,created_at)
     VALUES(?,?,?,?,?)
     ON CONFLICT(session_id, cache_key) DO UPDATE SET response=excluded.response, created_at=excluded.created_at`,
    [sessionId, cacheKey, tool, serialized, now()]
  )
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

  // 选主卡：显式指定优先，否则按 星标 > evidence/insight > 置信度 > 内容长度 排序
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

  // 合并内容：主卡内容 + 其他卡片非重复要点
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

  // 完整保留合并前的全部卡片明细到 detail
  const detailBlocks = [
    primary.detail ? primary.detail.trim() : '',
    `【已合并 ${targetNodes.length} 张同源卡片】`,
    ...targetNodes.map(
      (n, idx) =>
        `${idx + 1}. [${n.kind}] ${n.title}${n.sourceRef ? ` (${n.sourceRef})` : ''}：${n.content || '（无正文）'}`
    ),
  ].filter(Boolean)
  const mergedDetail = detailBlocks.join('\n').slice(0, 1200)

  // 标签并集（去重，上限 8）
  const mergedTags = Array.from(
    new Set(targetNodes.flatMap((n) => n.tags || []).map((t) => t.trim()).filter(Boolean))
  ).slice(0, 8)

  // 置信度取最大值，星标取并集，来源取首个有效值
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

  // 重连上下游边：指向/出自被合并节点的边全部迁移到主卡，自动去自环与重复边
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

    // 将原卡引文登记到目标会话的已核验来源表，避免被误标为 unverified-ref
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

  // 统计所有节点的反驳边数量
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
