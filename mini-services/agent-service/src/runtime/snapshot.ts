// runtime/snapshot.ts — 运行时常量、全量 state 快照、证据墙摘要与 Scratchpad 序列化
import {
  computeStats,
  EVIDENCE_LEVELS,
  getBudget,
  getNarrativeSnapshot,
  getPendingFinal,
  getPlan,
  getSessionRow,
  listEdges,
  listNodes,
  listQuestions,
  listTaskRecords,
  type BoardNode,
  type EvidenceLevel,
} from '../db'
import { now, oneLine } from '../util'

export const EXTERNAL_TOOL_NAMES = [
  'pubmed_search', 'pubmed_fetch', 'europepmc_search', 'preprint_search', 'europepmc_fulltext',
  'openalex_search', 'openalex_citations', 'uniprot_search', 'ncbi_gene',
  'pdb_search', 'taxonomy_search', 'clinvar_search',
  'clinicaltrials_search', 'alphafold_lookup', 'string_interactions',
  'emdb_search', 'chembl_lookup',
  'web_search', 'web_read',
]

export const GRAPH_TOOL_NAMES = [
  'add_evidence', 'link_evidence', 'update_evidence', 'note_gap',
  'batch_graph_ops', 'read_artifact', 'ask_user', 'finish_task',
]

export const NON_BUDGET_TOOLS = new Set(GRAPH_TOOL_NAMES)

export const MAX_RESEARCH_STEPS_PER_TASK = 10
export const MAX_TOTAL_TURNS_PER_TASK = 20
export const OBS_INLINE_LIMIT = 6000

export type ScratchEntry = { thought: string; action: { tool: string; args: any }; observation: string }

export type SynthOut = {
  narrative_md?: string
  message_to_user?: string
  questions?: any[]
  graph_ops?: any[]
  continue?: boolean
  next_focus?: string
}

export type CriticOut = {
  verdict?: 'solid' | 'needs_verification' | 'major_gaps'
  critique_summary?: string
  blind_spots?: Array<{ issue?: string; why_it_matters?: string; affected_nodes?: string[] }>
  followup_tasks?: Array<{
    id?: string
    goal?: string
    why?: string
    queries?: string[]
    tools_hint?: string[]
    expected_evidence?: string
  }>
  graph_ops?: any[]
}

/** 归一化证据等级：严格匹配六个合法值，否则 null */
export function normalizeLevel(v: unknown): EvidenceLevel | null {
  const s = String(v ?? '').trim().toLowerCase()
  return (EVIDENCE_LEVELS as string[]).includes(s) ? (s as EvidenceLevel) : null
}

const PRECLINICAL_RE = /临床前|preclinical|小鼠|\bmouse\b|\bmice\b|murine|C57BL|BALB|裸鼠|鼠模型|异种移植|xenograft|\bPDX\b/i
const INVITRO_RE = /细胞系|cell lines?\b|in vitro|体外培养|培养细胞|2D 培养|3D 培养|类器官|organoids?\b/i
const HUMAN_RE = /患者|patient|受试者|参与者|志愿者|队列|cohort|前瞻性|回顾性|prospective|retrospective|临床试验|clinical trial|\btrial\b|随机|randomi[sz]ed|安慰剂|placebo|人群|人体|人类|流行病学|epidemiolog|孟德尔|Mendelian|全基因组关联|\bGWAS\b/i

export function sanityCheckLevel(level: EvidenceLevel | null, title: string, content: string): EvidenceLevel | null {
  if (!level || level === 'user' || level === 'computational') return level
  const text = `${title} ${content}`
  if (HUMAN_RE.test(text)) return level
  if ((level === 'rct' || level === 'cohort') && PRECLINICAL_RE.test(text)) return 'animal'
  if ((level === 'rct' || level === 'cohort' || level === 'animal') && INVITRO_RE.test(text) && !PRECLINICAL_RE.test(text)) return 'invitro'
  return level
}

/** 按标题解析节点（id 精确 → 规范化标题精确 → 子串包含取最新） */
export function resolveNodeByTitle(nodes: BoardNode[], q: string): BoardNode | null {
  if (!q) return null
  const byId = nodes.find((n) => n.id === q)
  if (byId) return byId
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '')
  const t = norm(q)
  const exact = nodes.find((n) => norm(n.title) === t)
  if (exact) return exact
  const contains = nodes.filter((n) => norm(n.title).includes(t) || t.includes(norm(n.title)))
  if (contains.length) return contains[contains.length - 1]
  return null
}

/** 全量 state 快照（SSE `state` 事件 & GET /sessions/:id 共用） */
export function stateSnapshot(sessionId: string): Record<string, unknown> {
  const row = getSessionRow(sessionId)
  if (!row) return {}
  const budget = getBudget(sessionId)
  const isActive = row.status === 'running' || row.status === 'thinking'
  const liveDelta = isActive && budget.startedAt ? Math.max(0, Math.min(now() - budget.startedAt, 4 * 3600_000)) : 0
  const elapsedMs = (budget.elapsedMs || 0) + liveDelta
  const stats = computeStats(sessionId, { ...budget, elapsedMs })
  return {
    nodes: listNodes(sessionId),
    edges: listEdges(sessionId),
    narrative: row.narrative || '',
    narrativeSnapshot: getNarrativeSnapshot(sessionId),
    questions: listQuestions(sessionId),
    plan: getPlan(sessionId),
    taskHistory: listTaskRecords(sessionId),
    stats,
    phase: row.phase,
    status: row.status,
    pendingFinal: getPendingFinal(sessionId),
  }
}

/** 证据墙摘要（含简短内容与来源，便于调查员避免重复检索） */
export function wallSummary(sessionId: string): string {
  const nodes = listNodes(sessionId)
  if (!nodes.length) return '（证据墙尚为空）'
  const titleOf = (id: string) => nodes.find((n) => n.id === id)?.title || id
  const lines = nodes.map((n) => {
    const statusTag = n.status !== 'new' ? `(${n.status})` : ''
    const refTag = n.sourceRef ? ` [${n.sourceRef}]` : ''
    const snippet = n.content ? ` — ${oneLine(n.content, 100)}` : ''
    return `[${n.kind}] ${n.title}${statusTag}${refTag}${snippet}`
  })
  const edges = listEdges(sessionId)
  if (edges.length) {
    lines.push('', '关系:')
    for (const e of edges) lines.push(`${titleOf(e.source)} --${e.relation}--> ${titleOf(e.target)}`)
  }
  return lines.join('\n')
}

export function serializeScratchpad(pad: ScratchEntry[]): string {
  if (!pad.length) return '（调查刚刚开始，尚无历史观察）'
  const full = pad.slice(-14)
  const early = pad.slice(0, Math.max(0, pad.length - 14))
  const lines: string[] = []
  for (const e of early) {
    lines.push(`[已压缩] thought: ${oneLine(e.thought)}; action: ${e.action.tool}; obs: ${oneLine(e.observation, 300)}`)
  }
  let i = pad.length - full.length + 1
  for (const e of full) {
    lines.push(`Step ${i++} thought: ${e.thought}\n  action: ${JSON.stringify(e.action)}\n  observation: ${e.observation}`)
  }
  return lines.join('\n')
}
