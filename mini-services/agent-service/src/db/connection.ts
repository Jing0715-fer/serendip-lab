// db/connection.ts — SQLite（WAL）初始化、轻量迁移、共享领域类型与基础消息/活动表读写
import { Database } from 'bun:sqlite'
import { mkdirSync } from 'fs'
import { join } from 'path'
import { now, uuid } from '../util'

// ---------- 共享类型（§2） ----------
export type SessionPhase =
  | 'interview' | 'planning' | 'investigating' | 'synthesizing'
  | 'awaiting_user' | 'done'

export type AgentStatus =
  | 'idle' | 'thinking' | 'running' | 'paused'
  | 'awaiting_user' | 'done' | 'error' | 'interrupted'

export type NodeKind = 'question' | 'hypothesis' | 'evidence' | 'insight' | 'source' | 'gap' | 'topic'

export type EdgeRelation = 'supports' | 'contradicts' | 'relates' | 'derives' | 'answers'

// 证据等级（Task 20）：user=用户一手实验数据 / rct=临床RCT / cohort=队列与临床观察 /
// animal=动物因果实验 / invitro=体外与细胞系统 / computational=计算与相关性推断
export type EvidenceLevel = 'user' | 'rct' | 'cohort' | 'animal' | 'invitro' | 'computational'

export type BoardNode = {
  id: string
  kind: NodeKind
  title: string
  content: string
  detail?: string | null
  tags: string[]
  sourceUrl: string | null
  sourceRef: string | null
  confidence: number | null
  level?: EvidenceLevel | null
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

// ---------- 课题探索闭环（Task 16：单课题探索方案 + 反馈推导循环） ----------
export type ExploreStep = { step: string; detail: string; duration?: string }

export type TopicPlan = {
  objective: string
  hypothesis: string
  keyQuestions: string[]
  design: ExploreStep[]
  methods: string[]
  metrics: string[]
  expectedOutcome: string
  risks?: string
}

export type ExploreVerdict = 'supports' | 'contradicts' | 'mixed' | 'inconclusive' | 'refined'

export type FeedbackRound = {
  n: number
  feedback: string
  analysis: string
  verdict: ExploreVerdict
  logicUpdates: string[]
  nextSteps: string[]
  planPatch: Partial<TopicPlan> | null
  createdAt: number
}

export type Exploration = {
  nodeId: string
  topicTitle: string
  generatedAt: number
  updatedAt: number
  plan: TopicPlan
  rounds: FeedbackRound[]
}

export type TaskRecord = {
  id: number
  sessionId: string
  taskId: string
  round: number
  goal: string
  why: string
  summary: string
  pinned: number
  searches: number
  closedAt: number
}

export type PendingFinalState = {
  since: number
  attempts: number
  lastAttemptAt?: number
  error: string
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
  lang?: 'zh' | 'en'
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
  type: 'thought' | 'tool_call' | 'tool_result' | 'phase' | 'notice' | 'evidence'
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
  hasPendingFinal: boolean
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
  pendingFinal: PendingFinalState | null
}

export const NODE_KINDS: NodeKind[] = ['question', 'hypothesis', 'evidence', 'insight', 'source', 'gap', 'topic']
export const EDGE_RELATIONS: EdgeRelation[] = ['supports', 'contradicts', 'relates', 'derives', 'answers']
export const EVIDENCE_LEVELS: EvidenceLevel[] = ['user', 'rct', 'cohort', 'animal', 'invitro', 'computational']
export const NODE_STATUSES: BoardNode['status'][] = ['new', 'strong', 'weak', 'contradicted']

export function normalizeNodeStatus(v: unknown): BoardNode['status'] | null {
  const s = String(v ?? '').trim()
  return (NODE_STATUSES as string[]).includes(s) ? (s as BoardNode['status']) : null
}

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
CREATE TABLE IF NOT EXISTS explorations(
  node_id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
  topic_title TEXT NOT NULL, data TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_explore_session ON explorations(session_id);
CREATE TABLE IF NOT EXISTS task_records(
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL,
  task_id TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 1,
  goal TEXT NOT NULL, why TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '', pinned INTEGER NOT NULL DEFAULT 0,
  searches INTEGER NOT NULL DEFAULT 0, closed_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_taskrec_unique ON task_records(session_id, round, task_id);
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

// 轻量迁移：老库补 nodes.level 列（证据等级，Task 20）
try {
  const cols = db.query('PRAGMA table_info(nodes)').all() as { name: string }[]
  if (!cols.some((c) => c.name === 'level')) {
    db.exec('ALTER TABLE nodes ADD COLUMN level TEXT')
    console.log('[db] migrated: nodes.level added')
  }
} catch (e) {
  console.error('[db] migrate nodes.level failed:', e)
}

// 轻量迁移：老库补 sessions.pending_final 列（延迟收官，Task 23）
try {
  const cols = db.query('PRAGMA table_info(sessions)').all() as { name: string }[]
  if (!cols.some((c) => c.name === 'pending_final')) {
    db.exec('ALTER TABLE sessions ADD COLUMN pending_final TEXT')
    console.log('[db] migrated: sessions.pending_final added')
  }
} catch (e) {
  console.error('[db] migrate sessions.pending_final failed:', e)
}

// 语义清理（幂等）：证据等级只属于 evidence/source 卡
try {
  db.exec(`UPDATE nodes SET level=NULL WHERE kind NOT IN ('evidence','source')`)
} catch (e) {
  console.error('[db] level semantic cleanup failed:', e)
}

// 启动时：未完成的会话标记 interrupted；awaiting_user 一并复位为 interview
db.exec(
  `UPDATE sessions SET status='interrupted', phase=CASE WHEN phase='awaiting_user' THEN 'interview' ELSE phase END, updated_at=${now()} WHERE status IN ('running','thinking','paused','awaiting_user')`
)

// ---------- 行映射（供 db/* 内部模块复用） ----------
export type SessionRow = {
  id: string; title: string; phase: string; status: string
  meta: string; plan: string | null; narrative: string; budget: string
  directions?: string | null
  pending_final?: string | null
  created_at: number; updated_at: number
}
export type MessageRow = {
  id: string; session_id: string; role: string; kind: string
  content: string; data: string | null; created_at: number
}
export type NodeRow = {
  id: string; session_id: string; kind: string; title: string; content: string
  tags: string; source_url: string | null; source_ref: string | null
  confidence: number | null; starred: number; pinned_by: string; status: string
  x: number | null; y: number | null; created_at: number; updated_at: number
  detail: string | null; level?: string | null
}
export type EdgeRow = {
  id: string; session_id: string; source: string; target: string
  relation: string; label: string | null; created_at: number
}
export type QuestionRow = {
  id: string; session_id: string; text: string; rationale: string
  scores: string; recommended: number; evidence_refs: string; updated_at: number
}
export type ActivityRow = {
  id: number; session_id: string; type: string; tool: string | null
  summary: string; ok: number | null; duration_ms: number | null
  step: number | null; created_at: number
}
export type ExplorationRow = {
  node_id: string; session_id: string; topic_title: string
  data: string; created_at: number; updated_at: number
}

export function mapMessage(r: MessageRow): ChatMessage {
  return {
    id: r.id,
    role: r.role as ChatMessage['role'],
    kind: r.kind as ChatMessage['kind'],
    content: r.content,
    data: r.data ? JSON.parse(r.data) : null,
    createdAt: r.created_at,
  }
}

export function mapNode(r: NodeRow): BoardNode {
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
    level: EVIDENCE_LEVELS.includes(r.level as EvidenceLevel) ? (r.level as EvidenceLevel) : null,
    starred: !!r.starred,
    pinnedBy: r.pinned_by as 'agent' | 'user',
    status: r.status as BoardNode['status'],
    createdAt: r.created_at,
    position: r.x != null && r.y != null ? { x: r.x, y: r.y } : null,
  }
}

export function mapEdge(r: EdgeRow): BoardEdge {
  return {
    id: r.id,
    source: r.source,
    target: r.target,
    relation: r.relation as EdgeRelation,
    label: r.label,
  }
}

export function mapQuestion(r: QuestionRow): ResearchQuestion {
  return {
    id: r.id,
    text: r.text,
    rationale: r.rationale,
    scores: JSON.parse(r.scores || '{}'),
    recommended: !!r.recommended,
    evidenceRefs: JSON.parse(r.evidence_refs || '[]'),
  }
}

export function mapActivity(r: ActivityRow): ActivityEvent {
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

export function touchSession(id: string) {
  db.run(`UPDATE sessions SET updated_at=? WHERE id=?`, [now(), id])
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

export function listActivity(sessionId: string, limit = 240): ActivityEvent[] {
  const rows = db
    .query('SELECT * FROM activity WHERE session_id=? ORDER BY id DESC LIMIT ?')
    .all(sessionId, limit) as ActivityRow[]
  return rows.reverse().map(mapActivity)
}

export function listActivityPage(
  sessionId: string,
  before: number | null,
  limit = 100
): { events: ActivityEvent[]; hasMore: boolean; total: number } {
  const total = (db.query('SELECT COUNT(*) AS c FROM activity WHERE session_id=?').get(sessionId) as { c: number }).c
  const rows = before
    ? (db
        .query('SELECT * FROM activity WHERE session_id=? AND id<? ORDER BY id DESC LIMIT ?')
        .all(sessionId, before, limit) as ActivityRow[])
    : (db
        .query('SELECT * FROM activity WHERE session_id=? ORDER BY id DESC LIMIT ?')
        .all(sessionId, limit) as ActivityRow[])
  const events = rows.reverse().map(mapActivity)
  const oldest = events.length ? events[0].id : before ?? 0
  const hasMore = oldest > 0
    ? !!(db.query('SELECT id FROM activity WHERE session_id=? AND id<? LIMIT 1').get(sessionId, oldest) as { id: number } | undefined)
    : false
  return { events, hasMore, total }
}
