// runtime/faces.ts — 四张 LLM 面孔编排（Planner / Text Investigator / Critic / Synthesizer / Interviewer）
import { broadcast } from '../emitter'
import {
  getBudget,
  getMeta,
  getPlan,
  getSessionRow,
  insertActivity,
  insertMessage,
  listEdges,
  listMessages,
  listNodes,
  replaceQuestions,
  saveMeta,
  saveNarrativeSnapshot,
  savePlan,
  updateSessionFields,
  type AgentStatus,
  type ChatMessage,
  type Plan,
  type PlanTask,
  type SessionPhase,
} from '../db'
import { llmJson, type LlmUsage } from '../llm'
import {
  buildInvestigatorPrompt,
  CRITIC_PROMPT,
  INTERVIEWER_PROMPT,
  PLANNER_PROMPT,
  SYNTHESIZER_PROMPT,
} from '../prompts'
import { toolsDoc } from '../tools'
import { clamp, oneLine, sleep } from '../util'
import type { GraphToolRunner } from './graph-tools'
import {
  serializeScratchpad,
  wallSummary,
  type CriticOut,
  type ScratchEntry,
  type SynthOut,
} from './snapshot'

export type FaceContext = {
  sessionId: string
  countLlm: () => void
  recordUsage: (usage?: LlmUsage) => void
  remainingText: () => string
  remainingSteps: () => number
  remainingMinutes: () => number
  steeringBlock: () => string
  setPhase: (phase: SessionPhase | null, status: AgentStatus) => void
  emitMessage: (msg: ChatMessage) => void
  emitState: () => void
  graphTools: GraphToolRunner
}

export async function runPlanner(ctx: FaceContext, focus: string | undefined): Promise<Plan> {
  const { sessionId } = ctx
  const meta = getMeta(sessionId)
  const s = meta.signals
  const msgs = listMessages(sessionId).filter(
    (m) => (m.kind === 'chat' || m.kind === 'steer') && (m.role === 'user' || m.role === 'assistant')
  )
  const userBlock = [
    '【用户画像】',
    `topic: ${s.topic || '未知'}；organism: ${s.organism || '未知'}；scale: ${s.scale || '未知'}；mechanism_interest: ${s.mechanism_interest || '未知'}；method_context: ${s.method_context || '未知'}`,
    '【用户消息精选】',
    ...msgs.slice(-20).map((m) => `${m.role}(${m.kind}): ${m.content.slice(0, 200)}`),
  ].join('\n')

  const wall = wallSummary(sessionId)
  const prevPlan = getPlan(sessionId)
  const doneTasks = (prevPlan?.tasks || []).filter((t) => t.done)
  const doneBlock = doneTasks.length
    ? '【已完成任务】\n' + doneTasks.map((t) => `- ${t.goal} → ${t.summary || '（无小结）'}`).join('\n')
    : '【已完成任务】无'

  const focusBlock = focus
    ? `【本轮用户指定聚焦点】${focus}`
    : prevPlan?.focusQuestion
      ? `【上轮聚焦问题】${prevPlan.focusQuestion}`
      : ''

  const userPrompt = [
    userBlock,
    `【证据墙摘要】\n${wall}`,
    doneBlock,
    `【剩余预算】${ctx.remainingText()}`,
    focusBlock,
    '请输出严格 JSON 计划。',
  ]
    .filter(Boolean)
    .join('\n\n')

  const res = await llmJson<any>(PLANNER_PROMPT, userPrompt, () => ctx.countLlm(), {
    face: 'planner',
    onUsage: (u) => ctx.recordUsage(u),
  })
  if (!res.ok) {
    insertActivity(sessionId, { type: 'notice', summary: `规划失败: ${res.error}`, ok: false })
    const budget = getBudget(sessionId)
    const fallback: Plan = {
      round: budget.round,
      focusQuestion: focus || prevPlan?.focusQuestion || s.topic || '探索用户兴趣主题',
      tasks: [
        {
          id: 't1',
          goal: `检索并梳理「${focus || s.topic || '用户主题'}」的核心文献`,
          why: '建立基础证据',
          queries: [`${s.topic || focus || 'biology'} review`],
          toolsHint: ['pubmed_search'],
          expectedEvidence: '综述类证据',
          done: false,
        },
      ],
      hypotheses: [],
    }
    savePlan(sessionId, fallback)
    broadcast(sessionId, 'plan', { plan: fallback })
    ctx.emitState()
    return fallback
  }

  const j = res.value
  const budget = getBudget(sessionId)
  const rawTasks = Array.isArray(j.tasks) ? j.tasks.slice(0, 5) : []
  const plan: Plan = {
    round: budget.round,
    focusQuestion: String(j.focus_question || focus || s.topic || '核心问题待定'),
    tasks: rawTasks.map((t: any, i: number) => ({
      id: String(t.id || `t${i + 1}`),
      goal: String(t.goal || `任务 ${i + 1}`),
      why: String(t.why || ''),
      queries: Array.isArray(t.queries) ? t.queries.map(String) : [],
      toolsHint: Array.isArray(t.tools_hint) ? t.tools_hint.map(String) : [],
      expectedEvidence: String(t.expected_evidence || ''),
      done: false,
    })),
    hypotheses: Array.isArray(j.hypotheses)
      ? j.hypotheses.map((h: any) => ({ title: String(h.title || ''), basis: String(h.basis || '') }))
      : [],
  }
  savePlan(sessionId, plan)
  broadcast(sessionId, 'plan', { plan })
  insertActivity(sessionId, { type: 'notice', summary: `生成调查计划（${plan.tasks.length} 个任务）: ${oneLine(plan.focusQuestion, 150)}` })
  ctx.emitState()
  return plan
}

export async function runTextInvestigatorStep(
  ctx: FaceContext,
  task: PlanTask,
  scratchpad: ScratchEntry[],
  remainingResearchSteps: number,
  wrapUp = false
): Promise<
  | { ok: true; thought: string; action: { tool: string; args: any } }
  | { ok: false; kind: 'llm' | 'parse'; error: string }
> {
  const row = getSessionRow(ctx.sessionId)
  const systemPrompt = buildInvestigatorPrompt({
    goal: task.goal,
    why: task.why,
    wallSummary: wallSummary(ctx.sessionId).slice(0, 6000),
    narrative: row?.narrative || '',
    steering: ctx.steeringBlock(),
    toolsDoc: toolsDoc(true),
    remainingSteps: ctx.remainingSteps(),
    remainingMinutes: ctx.remainingMinutes(),
    remainingResearchSteps,
  })
  const reminder = wrapUp
    ? '提醒：当前处于收尾阶段，禁止新检索，请立即用 batch_graph_ops / add_evidence 落墙并 finish_task。'
    : '提醒：图操作（add_evidence / batch_graph_ops 等）不消耗检索步数；已确认的关键事实请尽快落墙。'
  const userPrompt = `# 调查历史（thought → action → observation）\n${serializeScratchpad(scratchpad)}\n\n请输出下一步的严格 JSON（{"thought":"...","action":{"tool":"...","args":{...}}}）。\n${reminder}`
  const res = await llmJson<any>(systemPrompt, userPrompt, () => ctx.countLlm(), {
    face: 'investigator',
    onUsage: (u) => ctx.recordUsage(u),
  })
  if (!res.ok) {
    const isLlmFailure = /LLM (重试)?调用失败/.test(res.error)
    return { ok: false, kind: isLlmFailure ? 'llm' : 'parse', error: res.error }
  }
  const v = res.value
  if (!v || !v.action || typeof v.action.tool !== 'string') {
    return { ok: false, kind: 'parse', error: '输出缺少 action.tool 字段' }
  }
  return { ok: true, thought: String(v.thought || ''), action: { tool: v.action.tool, args: v.action.args || {} } }
}

export async function runCriticReview(ctx: FaceContext): Promise<CriticOut | null> {
  const { sessionId } = ctx
  const plan = getPlan(sessionId)
  const nodes = listNodes(sessionId)
  if (nodes.length < 3) return null
  const edges = listEdges(sessionId)
  const titleOf = (id: string) => nodes.find((n) => n.id === id)?.title || id
  const doneTasks = (plan?.tasks || []).filter((t) => t.done)

  const userPrompt = [
    `【核心问题】${plan?.focusQuestion || '（尚未明确）'}`,
    `【假说】${(plan?.hypotheses || []).map((h) => `- ${h.title}（依据: ${h.basis}）`).join('\n') || '（无）'}`,
    `【证据节点（含标签与置信度）】\n${nodes.map((n) => `- [${n.kind}] ${n.title}: ${n.content}${n.sourceRef ? ` [${n.sourceRef}]` : ''}${n.tags.length ? ` {tags:${n.tags.join(',')}}` : ''}${n.confidence != null ? ` (置信度 ${n.confidence})` : ''}`).join('\n')}`,
    `【证据关系】\n${edges.map((e) => `- ${titleOf(e.source)} --${e.relation}--> ${titleOf(e.target)}`).join('\n') || '（无）'}`,
    `【已完成任务】\n${doneTasks.map((t) => `- ${t.goal} → ${t.summary || '（无小结）'}`).join('\n') || '（无）'}`,
    `【剩余预算】${ctx.remainingText()}`,
    '请作为独立审稿人审查上述证据链，输出严格 JSON。',
  ].join('\n\n')

  insertActivity(sessionId, { type: 'notice', summary: '独立审稿人（Critic）开始对抗性审查证据链…' })
  const res = await llmJson<CriticOut>(CRITIC_PROMPT, userPrompt, () => ctx.countLlm(), {
    face: 'synthesizer',
    onUsage: (u) => ctx.recordUsage(u),
  })
  if (!res.ok) {
    insertActivity(sessionId, { type: 'notice', summary: `Critic 审查跳过: ${res.error}`, ok: false })
    return null
  }
  return res.value
}

export function applyCriticGraphOps(ctx: FaceContext, critique: CriticOut) {
  if (!Array.isArray(critique.graph_ops)) return
  for (const op of critique.graph_ops.slice(0, 6)) {
    try {
      if (op?.op === 'note_gap' && op.question) {
        ctx.graphTools.toolNoteGap({ question: String(op.question), why: String(op.why || '') })
      } else if (op?.op === 'update_evidence' && op.title) {
        ctx.graphTools.toolUpdateEvidence({ title: String(op.title), patch: op.patch || {} })
      }
    } catch {
      // 单条失败忽略
    }
  }
}

export async function runSynthesizer(
  ctx: FaceContext,
  final: boolean,
  lastCritique: CriticOut | null
): Promise<SynthOut | null> {
  const { sessionId } = ctx
  ctx.setPhase('synthesizing', 'thinking')
  const plan = getPlan(sessionId)
  const nodes = listNodes(sessionId)
  const edges = listEdges(sessionId)
  const titleOf = (id: string) => nodes.find((n) => n.id === id)?.title || id

  const doneTasks = (plan?.tasks || []).filter((t) => t.done)
  const steers = listMessages(sessionId).filter((m) => m.kind === 'steer').slice(-10)
  const critiqueBlock = lastCritique
    ? `【独立审稿人审查意见（verdict: ${lastCritique.verdict || 'unknown'}）】\n总评：${lastCritique.critique_summary || '无'}\n盲区：${(lastCritique.blind_spots || []).map((b) => `- ${b.issue || ''}（影响: ${b.why_it_matters || ''}）`).join('\n') || '（无）'}`
    : ''

  const userPrompt = [
    `【核心问题】${plan?.focusQuestion || '（尚未明确）'}`,
    `【假说】${(plan?.hypotheses || []).map((h) => `- ${h.title}（依据: ${h.basis}）`).join('\n') || '（无）'}`,
    `【证据节点】\n${nodes.map((n) => `- [${n.kind}] ${n.title}: ${n.content}${n.sourceRef ? ` [${n.sourceRef}]` : n.sourceUrl ? ` [${n.sourceUrl}]` : ''}${n.tags.length ? ` {tags:${n.tags.join(',')}}` : ''}${n.confidence != null ? ` (置信度 ${n.confidence})` : ''}`).join('\n') || '（无）'}`,
    `【证据关系】\n${edges.map((e) => `- ${titleOf(e.source)} --${e.relation}--> ${titleOf(e.target)}`).join('\n') || '（无）'}`,
    `【已完成任务小结】\n${doneTasks.map((t) => `- ${t.goal} → ${t.summary || '（无小结）'}`).join('\n') || '（无）'}`,
    `【调查期间用户的补充消息】\n${steers.map((m) => `- ${m.content.slice(0, 300)}`).join('\n') || '（无）'}`,
    critiqueBlock,
    final
      ? '这是本轮调查的最终结案陈词（调查即将结束），continue 请置 false。请在叙事中正视审稿人指出的局限与反证（若有）。'
      : `这是阶段性综合。剩余预算：${ctx.remainingText()}。`,
    '请输出严格 JSON。',
  ].filter(Boolean).join('\n\n')

  let res = await llmJson<any>(SYNTHESIZER_PROMPT, userPrompt, () => ctx.countLlm(), {
    face: 'synthesizer',
    onUsage: (u) => ctx.recordUsage(u),
  })
  if (!res.ok) {
    for (let i = 1; i <= 2; i++) {
      insertActivity(sessionId, { type: 'notice', summary: `综合失败（${res.error.slice(0, 80)}），${20 * i}s 后重试 ${i}/2`, ok: false })
      await sleep(20_000 * i)
      res = await llmJson<any>(SYNTHESIZER_PROMPT, userPrompt, () => ctx.countLlm(), {
        face: 'synthesizer',
        onUsage: (u) => ctx.recordUsage(u),
      })
      if (res.ok) break
    }
  }
  if (!res.ok) {
    insertActivity(sessionId, { type: 'notice', summary: `综合失败: ${res.error}`, ok: false })
    return null
  }
  const v: SynthOut = res.value

  if (v.narrative_md) {
    updateSessionFields(sessionId, { narrative: String(v.narrative_md) })
    saveNarrativeSnapshot(sessionId)
  }
  if (Array.isArray(v.questions)) {
    replaceQuestions(sessionId, v.questions.slice(0, 5).map((q: any) => ({
      text: String(q.text || ''),
      rationale: String(q.rationale || ''),
      scores: {
        novelty: clamp(Math.round(Number(q.scores?.novelty) || 3), 1, 5),
        feasibility: clamp(Math.round(Number(q.scores?.feasibility) || 3), 1, 5),
        impact: clamp(Math.round(Number(q.scores?.impact) || 3), 1, 5),
      },
      recommended: !!q.recommended,
      evidenceRefs: Array.isArray(q.evidence_refs) ? q.evidence_refs.map(String) : [],
    })))
  }
  if (Array.isArray(v.graph_ops)) {
    for (const op of v.graph_ops.slice(0, 24)) {
      try {
        if (op?.op === 'update_evidence' && op.title) {
          ctx.graphTools.toolUpdateEvidence({ title: String(op.title), patch: op.patch || {} })
        } else if (op?.op === 'add_evidence' && op.title) {
          ctx.graphTools.toolAddEvidence({
            kind: op.kind || 'hypothesis',
            title: String(op.title),
            content: String(op.content || ''),
            sourceRef: op.sourceRef ? String(op.sourceRef) : undefined,
            sourceUrl: op.sourceUrl ? String(op.sourceUrl) : undefined,
            detail: op.detail ? String(op.detail) : undefined,
            confidence: op.confidence,
          })
        } else if (op?.op === 'link_evidence' && op.from && op.to) {
          ctx.graphTools.toolLinkEvidence({
            from: String(op.from),
            to: String(op.to),
            relation: op.relation || 'relates',
            label: op.label ? String(op.label) : undefined,
          })
        }
      } catch {
        // 单个 graph_op 失败不影响其余
      }
    }
  }
  if (v.message_to_user) {
    const msg = insertMessage(sessionId, { role: 'assistant', kind: 'synthesis', content: String(v.message_to_user) })
    ctx.emitMessage(msg)
  }
  insertActivity(sessionId, { type: 'notice', summary: `综合分析完成${final ? '（结案）' : '（阶段）'}` })
  ctx.emitState()
  return v
}

export async function runInterviewTurn(ctx: FaceContext, text: string): Promise<ChatMessage> {
  const { sessionId } = ctx
  const userMsg = insertMessage(sessionId, { role: 'user', kind: 'chat', content: text })
  ctx.emitMessage(userMsg)

  const history = listMessages(sessionId)
    .filter((m) => m.kind === 'chat' && (m.role === 'user' || m.role === 'assistant') && m.id !== userMsg.id)
    .slice(-24)
  const dialogue = history.map((m) => `${m.role}: ${m.content}`).join('\n')
  const userPrompt = `【对话记录】\n${dialogue || '（无）'}\n\n【本次用户消息】\n${text}`

  const res = await llmJson<any>(INTERVIEWER_PROMPT, userPrompt, () => ctx.countLlm(), {
    face: 'interviewer',
    onUsage: (u) => ctx.recordUsage(u),
  })
  if (!res.ok) {
    const errMsg = insertMessage(sessionId, {
      role: 'assistant',
      kind: 'notice',
      content: '（访谈者思考暂时不可用，请稍后重试）',
    })
    ctx.emitMessage(errMsg)
    return errMsg
  }
  const v = res.value
  const reply = String(v.reply || '能再多说一点吗？你提到的东西里，哪一处最让你意外？')

  const meta = getMeta(sessionId)
  const sig = { ...meta.signals }
  const ex = v.extracted || {}
  for (const key of ['topic', 'organism', 'scale', 'mechanism_interest', 'method_context'] as const) {
    const nv = String(ex[key] || '').trim()
    if (nv) sig[key] = nv
  }
  const ready = meta.ready || !!v.ready
  const titleSuggestion = v.title_suggestion ? String(v.title_suggestion).trim() : meta.title_suggestion || ''
  saveMeta(sessionId, { ...meta, ready, signals: sig, title_suggestion: titleSuggestion, pendingQuestion: reply })

  const row = getSessionRow(sessionId)
  if (ready && titleSuggestion && row && (row.title === '新调查' || !row.title)) {
    updateSessionFields(sessionId, { title: titleSuggestion.slice(0, 80) })
  }

  const data: Record<string, unknown> | null = ready ? { ready: true, title: titleSuggestion || row?.title } : null
  const msg = insertMessage(sessionId, { role: 'assistant', kind: 'chat', content: reply, data })
  ctx.emitMessage(msg)
  ctx.emitState()
  return msg
}
