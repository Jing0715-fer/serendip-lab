// runtime.ts — AgentRuntime 状态机（P0+P1：原生多轮并行 Tool Calling + Prompt Caching + VerifiedSourceRegistry + 会话级缓存 + Critic 审稿）
import { broadcast } from './emitter'
import {
  getBudget, saveBudget, getMeta, saveMeta, getPlan, savePlan,
  listNodes, listEdges, listMessages, listQuestions,
  insertMessage, insertActivity, updateSessionFields, getSessionRow,
  findNodeByTitle, insertNode, updateNode, updateNodeContent, insertEdge,
  replaceQuestions, computeStats, saveToolArtifact, getToolArtifact,
  getToolCache, saveToolCache, getNarrativeSnapshot, saveNarrativeSnapshot,
  NODE_KINDS, EDGE_RELATIONS,
  type SessionPhase, type AgentStatus, type Plan, type PlanTask,
  type BoardNode, type ChatMessage,
} from './db'
import {
  llmJson, llmMessages, supportsNativeToolCalling, isToolCallingUnsupportedError,
  type LlmMessage, type LlmToolCall, type LlmUsage,
} from './llm'
import {
  INTERVIEWER_PROMPT, PLANNER_PROMPT, CRITIC_PROMPT, SYNTHESIZER_PROMPT,
  INVESTIGATOR_STATIC_SYSTEM_PROMPT,
  buildInvestigatorTaskPrompt, buildInvestigatorWrapUpPrompt, buildInvestigatorPrompt,
} from './prompts'
import { findExternalTool, getAllToolDefs, toolsDoc } from './tools'
import { harvestSourcesFromToolOutput, verifySourceRef, buildToolCacheKey } from './source-registry'
import { uuid, now, oneLine, clamp, sleep } from './util'

const EXTERNAL_TOOL_NAMES = [
  'pubmed_search', 'pubmed_fetch', 'europepmc_search', 'preprint_search', 'europepmc_fulltext',
  'openalex_search', 'openalex_citations', 'uniprot_search', 'ncbi_gene',
  'pdb_search', 'taxonomy_search', 'clinvar_search',
  'clinicaltrials_search', 'alphafold_lookup', 'string_interactions',
  'emdb_search', 'chembl_lookup',
  'web_search', 'web_read',
]
const GRAPH_TOOL_NAMES = [
  'add_evidence', 'link_evidence', 'update_evidence', 'note_gap',
  'batch_graph_ops', 'read_artifact', 'ask_user', 'finish_task',
]
const NON_BUDGET_TOOLS = new Set(GRAPH_TOOL_NAMES)

const MAX_RESEARCH_STEPS_PER_TASK = 10
const MAX_TOTAL_TURNS_PER_TASK = 20
const OBS_INLINE_LIMIT = 6000

type ScratchEntry = { thought: string; action: { tool: string; args: any }; observation: string }

type SynthOut = {
  narrative_md?: string
  message_to_user?: string
  questions?: any[]
  graph_ops?: any[]
  continue?: boolean
  next_focus?: string
}

type CriticOut = {
  verdict?: 'solid' | 'needs_verification' | 'major_gaps'
  critique_summary?: string
  blind_spots?: Array<{ issue?: string; why_it_matters?: string; affected_nodes?: string[] }>
  followup_tasks?: Array<{ id?: string; goal?: string; why?: string; queries?: string[]; tools_hint?: string[]; expected_evidence?: string }>
  graph_ops?: any[]
}

// ---------- 全量 state 快照（SSE `state` 事件 & GET /sessions/:id 共用） ----------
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
    stats,
    phase: row.phase,
    status: row.status,
  }
}

// ---------- 证据墙摘要（P0：放宽至含简短内容与来源，便于调查员避免重复检索） ----------
function wallSummary(sessionId: string): string {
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

function serializeScratchpad(pad: ScratchEntry[]): string {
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

// ---------- AgentRuntime ----------
export class AgentRuntime {
  readonly sessionId: string
  running = false
  private stopFlag = false
  private paused = false
  private resumeResolve: (() => void) | null = null
  private userAnswerResolve: ((answer: string) => void) | null = null
  private interviewBusy = false
  private forceTextReact = false
  private criticRan = false
  private lastCritique: CriticOut | null = null
  steeringQueue: string[] = []

  constructor(sessionId: string) {
    this.sessionId = sessionId
  }

  // ---------- 实例管理 ----------
  private static runtimes = new Map<string, AgentRuntime>()

  static get(sessionId: string): AgentRuntime {
    let rt = AgentRuntime.runtimes.get(sessionId)
    if (!rt) {
      rt = new AgentRuntime(sessionId)
      AgentRuntime.runtimes.set(sessionId, rt)
    }
    return rt
  }

  static find(sessionId: string): AgentRuntime | undefined {
    return AgentRuntime.runtimes.get(sessionId)
  }

  static isActive(sessionId: string): boolean {
    const rt = AgentRuntime.runtimes.get(sessionId)
    return !!rt && rt.running
  }

  // ---------- 事件发射（先落库再广播） ----------
  private emitMessage(msg: ChatMessage) {
    broadcast(this.sessionId, 'message', msg)
  }

  private setPhase(phase: SessionPhase | null, status: AgentStatus) {
    if (phase !== null) {
      updateSessionFields(this.sessionId, { phase, status })
    } else {
      updateSessionFields(this.sessionId, { status })
    }
    const row = getSessionRow(this.sessionId)
    broadcast(this.sessionId, 'phase', { phase: row?.phase, status })
    insertActivity(this.sessionId, { type: 'phase', summary: `阶段切换 → ${row?.phase ?? '?'} / ${status}` })
  }

  private emitState() {
    broadcast(this.sessionId, 'state', stateSnapshot(this.sessionId))
  }

  private countLlm() {
    const b = getBudget(this.sessionId)
    b.llmCalls++
    saveBudget(this.sessionId, b)
  }

  private recordUsage(usage?: LlmUsage) {
    if (!usage) return
    const inp = Number(usage.inputTokens || 0)
    const out = Number(usage.outputTokens || 0)
    if (inp <= 0 && out <= 0) return
    const b = getBudget(this.sessionId)
    b.inputTokens = (b.inputTokens || 0) + inp
    b.outputTokens = (b.outputTokens || 0) + out
    saveBudget(this.sessionId, b)
  }

  // ---------- 预算 ----------
  private budgetOK(): boolean {
    const b = getBudget(this.sessionId)
    if (b.stepsUsed >= b.maxSteps) return false
    if (b.startedAt && now() - b.startedAt > b.maxMinutes * 60_000) return false
    return true
  }

  private remainingSteps(): number {
    const b = getBudget(this.sessionId)
    return Math.max(0, b.maxSteps - b.stepsUsed)
  }

  private remainingMinutes(): number {
    const b = getBudget(this.sessionId)
    const elapsed = b.startedAt ? now() - b.startedAt : 0
    return Math.max(0, Math.round((b.maxMinutes * 60_000 - elapsed) / 60_000))
  }

  private remainingText(): string {
    return `${this.remainingSteps()} 步 / ${this.remainingMinutes()} 分钟`
  }

  private flushActiveElapsed(clearStart: boolean) {
    const b = getBudget(this.sessionId)
    if (b.startedAt) {
      const delta = Math.max(0, Math.min(now() - b.startedAt, 4 * 3600_000))
      b.elapsedMs = (b.elapsedMs || 0) + delta
      b.startedAt = clearStart ? null : now()
      saveBudget(this.sessionId, b)
    }
  }

  private persistStep() {
    this.flushActiveElapsed(false)
    const p = getPlan(this.sessionId)
    if (p) savePlan(this.sessionId, p)
    this.emitState()
  }

  // ---------- 控制 ----------
  pause() {
    if (!this.running) return
    this.paused = true
    this.flushActiveElapsed(true)
    this.setPhase(null, 'paused')
  }

  resume() {
    this.paused = false
    const b = getBudget(this.sessionId)
    b.startedAt = now()
    saveBudget(this.sessionId, b)
    if (this.resumeResolve) {
      const r = this.resumeResolve
      this.resumeResolve = null
      r()
    }
    if (this.running) this.setPhase(null, 'running')
  }

  stop() {
    this.stopFlag = true
    this.paused = false
    this.flushActiveElapsed(true)
    if (this.resumeResolve) {
      const r = this.resumeResolve
      this.resumeResolve = null
      r()
    }
    if (this.userAnswerResolve) {
      const r = this.userAnswerResolve
      this.userAnswerResolve = null
      r('（用户已停止调查）')
    }
  }

  private async waitIfPaused() {
    while (this.paused && !this.stopFlag) {
      await new Promise<void>((r) => {
        this.resumeResolve = r
      })
    }
  }

  // ---------- 主入口：POST /research ----------
  async start(focus: string | undefined, maxSteps = 40, maxMinutes = 15) {
    if (this.running) return
    this.running = true
    this.stopFlag = false
    this.paused = false
    this.forceTextReact = false
    this.criticRan = false
    this.lastCritique = null

    const b = getBudget(this.sessionId)
    saveBudget(this.sessionId, {
      ...b,
      maxSteps: clamp(Math.round(maxSteps), 1, 200),
      maxMinutes: clamp(Math.round(maxMinutes), 1, 240),
      stepsUsed: 0,
      toolCalls: 0,
      llmCalls: 0,
      startedAt: now(),
      round: b.round + 1,
      elapsedMs: 0,
    })

    let reason = 'completed'
    try {
      reason = await this.mainLoop(focus)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      insertActivity(this.sessionId, { type: 'notice', summary: `调查异常终止: ${msg}`, ok: false })
      broadcast(this.sessionId, 'error', { message: msg })
      this.setPhase(null, 'error')
      this.running = false
      this.emitState()
      return
    }

    // P1：结案前 Critic 审稿质疑 + 针对性反证补查（若未手动停止且证据墙已有足够节点）
    if (reason !== 'stopped' && !this.stopFlag) {
      try {
        await this.runCriticAndVerify()
      } catch (e) {
        console.error('[critic-review]', e)
      }
    }

    // 最终综合 + done（running 保持 true，防止并发新循环）
    let synth: SynthOut | null = null
    try {
      synth = await this.callSynthesizer(true)
    } catch (e) {
      console.error('[final-synthesize]', e)
    }
    this.setPhase('done', 'done')
    const summary = synth?.message_to_user || '本轮调查结束。'
    insertMessage(this.sessionId, { role: 'system', kind: 'notice', content: `调查结束（${reason === 'budget' ? '预算已用尽' : reason === 'stopped' ? '用户停止' : '任务完成'}）：${summary}` })
    const noticeMsg = listMessages(this.sessionId).filter((m) => m.kind === 'notice').pop()
    if (noticeMsg) this.emitMessage(noticeMsg)
    broadcast(this.sessionId, 'done', { reason, summary })
    this.emitState()
    this.running = false
  }

  private async mainLoop(focus: string | undefined): Promise<string> {
    this.setPhase('planning', 'thinking')
    let plan = await this.callPlanner(focus)
    let tasksSinceSynth = 0
    let stepsSinceSynth = 0

    while (this.budgetOK() && !this.stopFlag) {
      await this.waitIfPaused()
      if (this.stopFlag) return 'stopped'

      const task = plan.tasks.find((t) => !t.done)
      if (!task) {
        const synth = await this.callSynthesizer(false)
        const b = getBudget(this.sessionId)
        const enoughBudget = b.maxSteps - b.stepsUsed >= 5 && b.maxMinutes * 60_000 - (b.startedAt ? now() - b.startedAt : 0) > 120_000
        if (!synth?.continue || !enoughBudget) return 'completed'
        plan = await this.callPlanner(synth.next_focus || focus)
        continue
      }

      const stepsUsedInTask = await this.investigate(task)
      tasksSinceSynth++
      stepsSinceSynth += stepsUsedInTask

      if (this.paused && !this.stopFlag) {
        await this.waitIfPaused()
        if (this.stopFlag) return 'stopped'
      }
      if (this.stopFlag) return 'stopped'

      // 检查点兜底消化残留 steering
      this.drainSteering()

      if (tasksSinceSynth >= 2 || stepsSinceSynth >= 10) {
        await this.callSynthesizer(false)
        tasksSinceSynth = 0
        stepsSinceSynth = 0
        if (this.stopFlag) return 'stopped'
      }
    }

    if (this.stopFlag) return 'stopped'
    return this.budgetOK() ? 'completed' : 'budget'
  }

  // ---------- 观察结果序列化（P0：≤6000 字直传，超长落盘 SQLite 并返回 artifactId） ----------
  private formatObservationForModel(toolName: string, obs: unknown): string {
    let raw: string
    try {
      raw = typeof obs === 'string' ? obs : JSON.stringify(obs)
    } catch {
      raw = String(obs)
    }
    if (raw.length <= OBS_INLINE_LIMIT) return raw
    const art = saveToolArtifact(this.sessionId, toolName, raw, oneLine(raw, 200))
    return JSON.stringify({
      preview: raw.slice(0, OBS_INLINE_LIMIT),
      truncated: true,
      totalChars: raw.length,
      artifactId: art.id,
      hint: `内容超过 ${OBS_INLINE_LIMIT} 字符已落盘，如需读取后续细节请调用 read_artifact({ artifactId: "${art.id}", offset: ${OBS_INLINE_LIMIT}, limit: 4000 })`,
    })
  }

  // ---------- 调查内循环入口（P0：优先原生多轮 Tool Calling，自动降级文本 ReAct） ----------
  private async investigate(task: PlanTask): Promise<number> {
    this.setPhase('investigating', 'running')
    if (supportsNativeToolCalling() && !this.forceTextReact) {
      return this.investigateNativeTools(task)
    }
    return this.investigateTextReact(task, 0)
  }

  // ---------- P0 主路径：原生多轮 Tool Calling + 并行工具执行 + Prompt Caching + 强制收尾落墙 ----------
  private async investigateNativeTools(task: PlanTask): Promise<number> {
    const row = getSessionRow(this.sessionId)
    const messages: LlmMessage[] = [
      // 固定系统提示词（零动态变量 → 最大化命中 Prompt Caching）
      { role: 'system', content: INVESTIGATOR_STATIC_SYSTEM_PROMPT },
      {
        role: 'user',
        content: buildInvestigatorTaskPrompt({
          goal: task.goal,
          why: task.why,
          queries: task.queries,
          toolsHint: task.toolsHint,
          expectedEvidence: task.expectedEvidence,
          wallSummary: wallSummary(this.sessionId).slice(0, 6000),
          narrative: row?.narrative || '',
          steering: this.steeringBlock(),
          remainingResearchSteps: MAX_RESEARCH_STEPS_PER_TASK,
          remainingGlobalSteps: this.remainingSteps(),
          remainingMinutes: this.remainingMinutes(),
        }),
      },
    ]

    let researchSteps = 0
    let llmFails = 0
    let emptyToolTurns = 0
    let wrapUpTurns = 0

    for (let turn = 0; turn < MAX_TOTAL_TURNS_PER_TASK; turn++) {
      if (this.stopFlag) break
      await this.waitIfPaused()
      if (this.stopFlag) break

      // 步级即时 Steering：调查中途收到用户线索立即注入上下文
      const newSteers = this.drainSteeringItems()
      if (newSteers.length) {
        messages.push({
          role: 'user',
          content: `【用户实时补充线索（权重高于检索结果）】\n${newSteers.map((s) => `- ${s}`).join('\n')}\n请结合以上线索调整接下来的检索或落墙方向。`,
        })
      }

      // 判断是否需要触发“强制收尾落墙轮”（最多给 2 轮：落墙 + finish_task，不再静默丢失成果）
      const needWrapUp = !this.budgetOK() || researchSteps >= MAX_RESEARCH_STEPS_PER_TASK
      if (needWrapUp) {
        if (wrapUpTurns >= 2) break
        if (wrapUpTurns === 0) {
          const reason = !this.budgetOK()
            ? '全局调查预算已耗尽'
            : `本任务已达 ${MAX_RESEARCH_STEPS_PER_TASK} 步检索上限`
          messages.push({ role: 'user', content: buildInvestigatorWrapUpPrompt(reason) })
          insertActivity(this.sessionId, { type: 'notice', summary: `${reason}，触发收尾落墙轮`, step: turn })
        }
        wrapUpTurns++
      }
      const didWrapUp = wrapUpTurns > 0

      const activeTools = getAllToolDefs(true, didWrapUp)
      let res
      try {
        res = await llmMessages(messages, { face: 'investigator', tools: activeTools, onUsage: (u) => this.recordUsage(u) })
        this.countLlm()
      } catch (e) {
        if (isToolCallingUnsupportedError(e)) {
          this.forceTextReact = true
          insertActivity(this.sessionId, {
            type: 'notice',
            summary: '当前模型/端点不支持原生 Tool Calling，已自动切换为文本 ReAct 模式',
            ok: false,
          })
          return this.investigateTextReact(task, researchSteps)
        }
        llmFails++
        const msg = e instanceof Error ? e.message : String(e)
        insertActivity(this.sessionId, { type: 'notice', summary: `LLM 调用失败（${llmFails}/5）：${msg}`, ok: false })
        await sleep(5000)
        if (llmFails >= 5) {
          this.paused = true
          this.setPhase(null, 'paused')
          broadcast(this.sessionId, 'error', { message: '连续 5 次 LLM 调用失败，调查已熔断暂停。可稍后 POST /control {action:"resume"} 恢复。' })
          return researchSteps
        }
        continue
      }
      llmFails = 0

      // 推送思考与缓存命中日志
      const thoughtText = (res.content || res.reasoning || '').trim()
      if (thoughtText) {
        const shortThought = thoughtText.slice(0, 500)
        broadcast(this.sessionId, 'thought', { step: turn, text: shortThought })
        insertActivity(this.sessionId, { type: 'thought', summary: oneLine(shortThought, 200), step: turn })
      }
      if (res.usage?.cacheReadTokens && res.usage.cacheReadTokens > 0) {
        console.log(`[prompt-cache] session=${this.sessionId} turn=${turn} cacheRead=${res.usage.cacheReadTokens} input=${res.usage.inputTokens ?? '?'}`)
      }

      messages.push({
        role: 'assistant',
        content: res.content,
        ...(res.toolCalls.length ? { toolCalls: res.toolCalls } : {}),
      })

      // 未调用任何工具
      if (!res.toolCalls.length) {
        if (didWrapUp) {
          task.done = true
          task.summary = (res.content || '').slice(0, 400)
          this.persistTask(task)
          this.persistStep()
          insertActivity(this.sessionId, { type: 'notice', summary: `任务收尾完成: ${oneLine(task.goal, 80)} — ${oneLine(task.summary || '', 150)}` })
          return researchSteps
        }
        emptyToolTurns++
        if (emptyToolTurns >= 2) break
        messages.push({
          role: 'user',
          content: '请直接调用具体工具执行检索或落墙；若证据已充分，请调用 finish_task 提交总结。',
        })
        continue
      }
      emptyToolTurns = 0

      // ---------- 并行执行外部只读工具 + 顺序执行图操作/控制工具 ----------
      const externalCalls: LlmToolCall[] = []
      const sequentialCalls: LlmToolCall[] = []
      for (const tc of res.toolCalls) {
        if (NON_BUDGET_TOOLS.has(tc.name)) {
          sequentialCalls.push(tc)
        } else {
          externalCalls.push(tc)
        }
      }

      const resultMap = new Map<string, string>()

      // 1) 外部只读检索工具并发执行（保留 eutils 内部 380ms 限速队列）
      if (externalCalls.length > 0) {
        const settled = await Promise.allSettled(
          externalCalls.map(async (tc) => {
            const obs = await this.runTool(tc.name, tc.arguments, turn)
            return { id: tc.id, content: this.formatObservationForModel(tc.name, obs) }
          })
        )
        for (let i = 0; i < externalCalls.length; i++) {
          const tc = externalCalls[i]
          const s = settled[i]
          if (s.status === 'fulfilled') {
            resultMap.set(tc.id, s.value.content)
          } else {
            const errMsg = s.reason instanceof Error ? s.reason.message : String(s.reason)
            resultMap.set(tc.id, JSON.stringify({ error: errMsg }))
          }
        }
        // 同轮并行检索只计 1 步检索预算（b.toolCalls 已在 runTool 内按实际外部调用数累加）
        researchSteps++
        const b = getBudget(this.sessionId)
        b.stepsUsed++
        saveBudget(this.sessionId, b)
      }

      // 2) 图操作 / 控制工具按模型发出顺序依次执行（保证先加节点后建边）
      let finishedByTool = false
      for (const tc of sequentialCalls) {
        if (this.stopFlag) break
        if (tc.name === 'finish_task') {
          task.done = true
          task.summary = String(tc.arguments?.summary || '').slice(0, 400)
          this.persistTask(task)
          resultMap.set(tc.id, JSON.stringify({ ok: true, finished: true }))
          insertActivity(this.sessionId, { type: 'notice', summary: `任务完成: ${oneLine(task.goal, 80)} — ${oneLine(task.summary || '', 150)}` })
          finishedByTool = true
          continue
        }
        if (tc.name === 'ask_user') {
          const answer = await this.askUser(
            String(tc.arguments?.question || ''),
            tc.arguments?.context ? String(tc.arguments.context) : undefined
          )
          if (this.stopFlag) return researchSteps
          resultMap.set(tc.id, `USER_INPUT: ${answer}`)
          continue
        }
        const obs = await this.runTool(tc.name, tc.arguments, turn)
        resultMap.set(tc.id, this.formatObservationForModel(tc.name, obs))
      }

      // 按原 toolCalls 顺序回填 tool 消息（严格符合 OpenAI/Anthropic 协议），末尾附 1 行轻量动态预算状态
      const budgetFooter = `\n[预算状态] 本任务剩余检索 ${Math.max(0, MAX_RESEARCH_STEPS_PER_TASK - researchSteps)} 步（图操作不耗检索步）| 全局剩余 ${this.remainingSteps()} 步 / ${this.remainingMinutes()} 分钟`
      for (let i = 0; i < res.toolCalls.length; i++) {
        const tc = res.toolCalls[i]
        const baseContent = resultMap.get(tc.id) ?? JSON.stringify({ ok: true })
        const content = i === res.toolCalls.length - 1 ? baseContent + budgetFooter : baseContent
        messages.push({
          role: 'tool',
          toolCallId: tc.id,
          name: tc.name,
          content,
        })
      }

      this.persistStep()

      if (finishedByTool) return researchSteps
      if (wrapUpTurns >= 2) break
    }

    if (!task.done) {
      task.done = true
      this.persistTask(task)
      this.persistStep()
    }
    return researchSteps
  }

  // ---------- 降级路径：文本 JSON ReAct（同样享受检索/图操作预算分离、6000字截断、落盘与强制收尾） ----------
  private async investigateTextReact(task: PlanTask, initialResearchSteps: number): Promise<number> {
    const scratchpad: ScratchEntry[] = []
    let researchSteps = initialResearchSteps
    let parseFails = 0
    let llmFails = 0
    let wrapUpTurns = 0

    for (let turn = 0; turn < MAX_TOTAL_TURNS_PER_TASK; turn++) {
      if (this.stopFlag) break
      await this.waitIfPaused()
      if (this.stopFlag) break

      // 步级即时 steering
      const newSteers = this.drainSteeringItems()
      if (newSteers.length) {
        scratchpad.push({
          thought: '收到用户实时补充线索',
          action: { tool: '__steering__', args: {} },
          observation: `USER_STEERING:\n${newSteers.map((s) => `- ${s}`).join('\n')}`,
        })
      }

      const needWrapUp = !this.budgetOK() || researchSteps >= MAX_RESEARCH_STEPS_PER_TASK
      if (needWrapUp) {
        if (wrapUpTurns >= 2) break
        if (wrapUpTurns === 0) {
          const reason = !this.budgetOK()
            ? '全局预算已耗尽'
            : `本任务已达 ${MAX_RESEARCH_STEPS_PER_TASK} 步检索上限`
          scratchpad.push({
            thought: '检索预算已达上限，进入收尾落墙',
            action: { tool: '__wrap_up__', args: {} },
            observation: buildInvestigatorWrapUpPrompt(reason),
          })
        }
        wrapUpTurns++
      }
      const didWrapUp = wrapUpTurns > 0

      const out = await this.callInvestigator(task, scratchpad, Math.max(0, MAX_RESEARCH_STEPS_PER_TASK - researchSteps), didWrapUp)
      if (!out.ok) {
        if (out.kind === 'llm') {
          llmFails++
          insertActivity(this.sessionId, { type: 'notice', summary: `LLM 调用失败（${llmFails}/5）：${out.error}`, ok: false })
          await sleep(5000)
          if (llmFails >= 5) {
            this.paused = true
            this.setPhase(null, 'paused')
            broadcast(this.sessionId, 'error', { message: '连续 5 次 LLM 调用失败，调查已熔断暂停。可稍后 POST /control {action:"resume"} 恢复。' })
            return researchSteps
          }
          continue
        }
        parseFails++
        scratchpad.push({
          thought: '（上一步输出格式错误，需要纠正）',
          action: { tool: '__invalid_output__', args: {} },
          observation:
            'ERROR: 你上一次的输出无法解析为合法的 JSON 动作（不要在 JSON 外加任何说明文字、不要用全角引号、确保字符串内的引号被转义）。请严格输出单个 JSON 对象：{"thought":"...","action":{"tool":"...","args":{...}}}',
        })
        insertActivity(this.sessionId, { type: 'notice', summary: `步骤输出解析失败（${parseFails}/3），已注入纠错反馈`, ok: false })
        if (parseFails >= 3) {
          this.paused = true
          this.setPhase(null, 'paused')
          broadcast(this.sessionId, 'error', { message: '连续 3 步输出解析失败，调查已熔断暂停。可 POST /control {action:"resume"} 恢复。' })
          return researchSteps
        }
        continue
      }
      llmFails = 0
      parseFails = 0

      const thought = String(out.thought || '').slice(0, 500)
      broadcast(this.sessionId, 'thought', { step: turn, text: thought })
      insertActivity(this.sessionId, { type: 'thought', summary: oneLine(thought, 200), step: turn })

      const a = out.action || {}
      const toolName = String(a.tool || '')
      const args = a.args || {}

      if (toolName === 'finish_task') {
        task.done = true
        task.summary = String(args.summary || '').slice(0, 400)
        this.persistTask(task)
        this.persistStep()
        insertActivity(this.sessionId, { type: 'notice', summary: `任务完成: ${oneLine(task.goal, 80)} — ${oneLine(task.summary || '', 150)}` })
        return researchSteps
      }

      if (toolName === 'ask_user') {
        const answer = await this.askUser(String(args.question || ''), args.context ? String(args.context) : undefined)
        if (this.stopFlag) return researchSteps
        scratchpad.push({
          thought: thought || '向用户提问，等待补充信息',
          action: { tool: 'ask_user', args: { question: args.question } },
          observation: `USER_INPUT: ${answer}`,
        })
        continue
      }

      // 收尾轮禁止新外部检索，引导先落墙再 finish_task
      if (didWrapUp && !NON_BUDGET_TOOLS.has(toolName)) {
        scratchpad.push({
          thought,
          action: { tool: toolName, args },
          observation: '已进入收尾阶段，禁止新的外部检索。请立即用 batch_graph_ops / add_evidence 落墙或直接 finish_task。',
        })
        continue
      }

      const obs = await this.runTool(toolName, args, turn)
      scratchpad.push({ thought, action: { tool: toolName, args }, observation: this.formatObservationForModel(toolName, obs) })

      if (!NON_BUDGET_TOOLS.has(toolName)) {
        researchSteps++
        const b = getBudget(this.sessionId)
        b.stepsUsed++
        saveBudget(this.sessionId, b)
      }
      this.persistStep()

      if (wrapUpTurns >= 2) break
    }

    if (!task.done) {
      task.done = true
      this.persistTask(task)
      this.persistStep()
    }
    return researchSteps
  }

  /** 把内存中 task 的 done/summary 合并回 DB 的 plan（checkpoint） */
  private persistTask(task: PlanTask) {
    const p = getPlan(this.sessionId)
    if (!p) return
    const t = p.tasks.find((x) => x.id === task.id) ?? p.tasks.find((x) => x.goal === task.goal)
    if (t) {
      t.done = task.done
      t.summary = task.summary
    }
    savePlan(this.sessionId, p)
  }

  // ---------- 工具执行（P1：会话级缓存 + VerifiedSourceRegistry 自动收割 + 事件广播） ----------
  private async runTool(toolName: string, args: any, step: number): Promise<unknown> {
    const callId = uuid()
    broadcast(this.sessionId, 'tool_call', { callId, tool: toolName, args, step })
    insertActivity(this.sessionId, { type: 'tool_call', tool: toolName, summary: `调用 ${toolName} ${oneLine(JSON.stringify(args), 120)}`, step })
    const t0 = now()
    let obs: unknown
    let fromCache = false
    try {
      const graph = this.runGraphTool(toolName, args)
      if (graph) {
        obs = graph
      } else {
        const spec = findExternalTool(toolName)
        if (!spec) {
          obs = { error: `未知工具: ${toolName}`, available: [...EXTERNAL_TOOL_NAMES, ...GRAPH_TOOL_NAMES] }
        } else {
          const cacheKey = buildToolCacheKey(toolName, args)
          const hit = getToolCache(this.sessionId, cacheKey)
          if (hit !== undefined) {
            obs = hit
            fromCache = true
          } else {
            obs = await spec.run(args)
            const b = getBudget(this.sessionId)
            b.toolCalls++
            saveBudget(this.sessionId, b)
            const okOut = !(obs && typeof obs === 'object' && !Array.isArray(obs) && (obs as any).error != null)
            if (okOut) {
              saveToolCache(this.sessionId, cacheKey, toolName, obs)
              harvestSourcesFromToolOutput(this.sessionId, toolName, obs)
            }
          }
        }
      }
    } catch (e) {
      obs = { error: e instanceof Error ? e.message : String(e) }
    }
    const dur = now() - t0
    const ok = !(obs && typeof obs === 'object' && !Array.isArray(obs) && (obs as any).error != null)
    const rawSummary = oneLine(typeof obs === 'string' ? obs : JSON.stringify(obs), 200)
    const summary = fromCache ? `[缓存命中] ${rawSummary}` : rawSummary
    broadcast(this.sessionId, 'tool_result', { callId, tool: toolName, ok, summary, durationMs: dur, step })
    insertActivity(this.sessionId, { type: 'tool_result', tool: toolName, ok, summary, durationMs: dur, step })
    return obs
  }

  // ---------- 图操作与本地工具（直接落库，不耗检索步数） ----------
  private runGraphTool(toolName: string, args: any): unknown | null {
    if (toolName === 'add_evidence') return this.toolAddEvidence(args)
    if (toolName === 'link_evidence') return this.toolLinkEvidence(args)
    if (toolName === 'update_evidence') return this.toolUpdateEvidence(args)
    if (toolName === 'note_gap') return this.toolNoteGap(args)
    if (toolName === 'batch_graph_ops') return this.toolBatchGraphOps(args)
    if (toolName === 'read_artifact') return this.toolReadArtifact(args)
    return null
  }

  private toolAddEvidence(args: any) {
    const kind = String(args.kind || 'evidence') as BoardNode['kind']
    if (!NODE_KINDS.includes(kind)) return { error: `非法 kind: ${kind}（合法值: ${NODE_KINDS.join('/')}）` }
    const title = String(args.title || '').trim()
    if (!title) return { error: '缺少 title' }
    const content = String(args.content || '').trim()
    if (!content) return { error: '缺少 content' }
    const tags = Array.isArray(args.tags) ? args.tags.map(String).slice(0, 6) : []
    let confidence = args.confidence != null ? clamp(Number(args.confidence), 0, 1) : null
    let sourceRef = args.sourceRef ? String(args.sourceRef).trim() : null
    let sourceUrl = args.sourceUrl ? String(args.sourceUrl).trim() : null

    // P1 防幻觉引用核验：比对本会话 VerifiedSourceRegistry
    const check = verifySourceRef(this.sessionId, sourceRef, sourceUrl)
    let warning: string | undefined
    if (check.checked && check.verified) {
      if (check.canonicalRef) sourceRef = check.canonicalRef
      if (!sourceUrl && check.canonicalUrl) sourceUrl = check.canonicalUrl
    } else if (check.checked && !check.verified && (kind === 'evidence' || kind === 'source')) {
      if (!tags.includes('unverified-ref')) tags.push('unverified-ref')
      confidence = confidence != null ? Math.min(confidence, 0.4) : 0.35
      warning = check.warning
    }

    const existing = findNodeByTitle(this.sessionId, title)
    if (existing) {
      updateNodeContent(
        this.sessionId, existing.id, content, confidence,
        sourceRef, sourceUrl,
        args.detail ? String(args.detail) : null
      )
      if (warning) updateNode(this.sessionId, existing.id, { tags: [...new Set([...existing.tags, 'unverified-ref'])] })
      this.emitState()
      return { ok: true, updated: true, nodeId: existing.id, title: existing.title, verified: check.verified, ...(warning ? { warning } : {}) }
    }
    const node = insertNode(this.sessionId, {
      kind,
      title,
      content,
      detail: args.detail ? String(args.detail) : null,
      tags: tags.slice(0, 6),
      sourceUrl,
      sourceRef,
      confidence,
      pinnedBy: 'agent',
    })
    insertActivity(this.sessionId, { type: 'notice', summary: `新增证据节点 [${kind}] ${node.title}${warning ? '（引用待核实）' : ''}` })
    this.emitState()
    return { ok: true, nodeId: node.id, title: node.title, verified: check.verified, ...(warning ? { warning } : {}) }
  }

  private toolLinkEvidence(args: any) {
    const from = String(args.from || '').trim()
    const to = String(args.to || '').trim()
    const relation = String(args.relation || 'relates') as any
    if (!from || !to) return { error: '缺少 from/to' }
    if (!EDGE_RELATIONS.includes(relation)) return { error: `非法 relation: ${relation}（合法值: ${EDGE_RELATIONS.join('/')}）` }

    const nodes = listNodes(this.sessionId)
    const resolve = (q: string): BoardNode | null => {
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

    const srcNode = resolve(from)
    const dstNode = resolve(to)
    if (!srcNode || !dstNode) {
      const candidates = nodes.slice(-20).map((n) => n.title)
      return { error: `未找到节点（${!srcNode ? `from: ${from}` : `to: ${to}`}）`, candidates }
    }
    if (srcNode.id === dstNode.id) return { error: '不能连接节点自身' }

    let finalSrc = srcNode
    let finalDst = dstNode
    if (relation === 'answers' && srcNode.kind === 'question' && dstNode.kind !== 'question') {
      finalSrc = dstNode
      finalDst = srcNode
    }

    const edge = insertEdge(this.sessionId, finalSrc.id, finalDst.id, relation, args.label ? String(args.label) : null)
    if (!edge) return { ok: true, deduped: true, note: '该关系边已存在' }
    insertActivity(this.sessionId, { type: 'notice', summary: `连接 ${finalSrc.title} --${relation}--> ${finalDst.title}` })
    this.emitState()
    return { ok: true, edgeId: edge.id }
  }

  private toolUpdateEvidence(args: any) {
    const title = String(args.title || '').trim()
    if (!title) return { error: '缺少 title' }
    const node = findNodeByTitle(this.sessionId, title)
    if (!node) {
      const candidates = listNodes(this.sessionId).slice(-20).map((n) => n.title)
      return { error: '未找到节点', candidates }
    }
    const patch = args.patch || {}
    updateNode(this.sessionId, node.id, {
      confidence: patch.confidence != null ? clamp(Number(patch.confidence), 0, 1) : undefined,
      content: patch.content != null ? String(patch.content) : undefined,
      status: patch.status != null ? String(patch.status) : undefined,
      tags: Array.isArray(patch.tags) ? patch.tags.map(String) : undefined,
    })
    this.emitState()
    return { ok: true }
  }

  private toolNoteGap(args: any) {
    const question = String(args.question || '').trim()
    if (!question) return { error: '缺少 question' }
    const why = String(args.why || '').trim()
    const node = insertNode(this.sessionId, { kind: 'gap', title: question, content: why, pinnedBy: 'agent' })
    insertActivity(this.sessionId, { type: 'notice', summary: `记录待查空白: ${node.title}` })
    this.emitState()
    return { ok: true, nodeId: node.id }
  }

  private toolBatchGraphOps(args: any) {
    const ops = Array.isArray(args?.ops) ? args.ops.slice(0, 20) : []
    if (!ops.length) return { error: '缺少 ops 数组' }
    const results: Array<{ index: number; op: string; result: unknown }> = []
    for (let i = 0; i < ops.length; i++) {
      const item = ops[i] || {}
      const op = String(item.op || '')
      let r: unknown
      if (op === 'add_evidence') r = this.toolAddEvidence(item)
      else if (op === 'link_evidence') r = this.toolLinkEvidence(item)
      else if (op === 'update_evidence') r = this.toolUpdateEvidence(item)
      else if (op === 'note_gap') r = this.toolNoteGap(item)
      else r = { error: `不支持的批量操作: ${op}` }
      results.push({ index: i, op, result: r })
    }
    return { ok: true, count: results.length, results }
  }

  private toolReadArtifact(args: any) {
    const artifactId = String(args?.artifactId || '').trim()
    if (!artifactId) return { error: '缺少 artifactId' }
    const art = getToolArtifact(this.sessionId, artifactId)
    if (!art) return { error: `未找到 artifact: ${artifactId}` }
    const offset = Math.max(0, Math.round(Number(args?.offset) || 0))
    const limit = clamp(Math.round(Number(args?.limit) || 4000), 200, 8000)
    const slice = art.content.slice(offset, offset + limit)
    return {
      ok: true,
      artifactId: art.id,
      tool: art.tool,
      offset,
      returnedChars: slice.length,
      totalChars: art.content.length,
      hasMore: offset + limit < art.content.length,
      content: slice,
    }
  }

  // ---------- ask_user：挂起等待（不耗预算） ----------
  private async askUser(question: string, context?: string): Promise<string> {
    if (!question) return '（Agent 提问为空）'
    const msg = insertMessage(this.sessionId, {
      role: 'assistant',
      kind: 'question',
      content: question,
      data: context ? { context } : null,
    })
    this.emitMessage(msg)
    const meta = getMeta(this.sessionId)
    saveMeta(this.sessionId, { ...meta, pendingQuestion: question })
    this.setPhase('awaiting_user', 'awaiting_user')
    insertActivity(this.sessionId, { type: 'notice', summary: `等待用户回答: ${oneLine(question, 150)}` })

    const answer = await new Promise<string>((resolve) => {
      this.userAnswerResolve = resolve
    })
    this.setPhase('investigating', 'running')
    return answer
  }

  /** chat 端点调用：awaiting_user 时注入用户回答并恢复 */
  injectUserAnswer(answer: string) {
    if (this.userAnswerResolve) {
      const r = this.userAnswerResolve
      this.userAnswerResolve = null
      r(answer)
      return true
    }
    return false
  }

  // ---------- steering（P0：支持步级即时取出） ----------
  drainSteeringItems(): string[] {
    if (!this.steeringQueue.length) return []
    const items = this.steeringQueue.splice(0)
    for (const it of items) {
      const msg = insertMessage(this.sessionId, { role: 'system', kind: 'steer_ack', content: `已纳入调查线索：${it.slice(0, 120)}` })
      this.emitMessage(msg)
    }
    insertActivity(this.sessionId, { type: 'notice', summary: `纳入 ${items.length} 条用户补充线索` })
    return items
  }

  drainSteering() {
    this.drainSteeringItems()
  }

  private steeringBlock(): string {
    const steers = listMessages(this.sessionId).filter((m) => m.kind === 'steer').slice(-10)
    if (!steers.length) return ''
    return steers.map((m) => `- ${m.content.slice(0, 300)}`).join('\n')
  }

  // ---------- 四张面孔 ----------
  private async callPlanner(focus: string | undefined): Promise<Plan> {
    const meta = getMeta(this.sessionId)
    const s = meta.signals
    const msgs = listMessages(this.sessionId).filter(
      (m) => (m.kind === 'chat' || m.kind === 'steer') && (m.role === 'user' || m.role === 'assistant')
    )
    const userBlock = [
      '【用户画像】',
      `topic: ${s.topic || '未知'}；organism: ${s.organism || '未知'}；scale: ${s.scale || '未知'}；mechanism_interest: ${s.mechanism_interest || '未知'}；method_context: ${s.method_context || '未知'}`,
      '【用户消息精选】',
      ...msgs.slice(-20).map((m) => `${m.role}(${m.kind}): ${m.content.slice(0, 200)}`),
    ].join('\n')

    const wall = wallSummary(this.sessionId)
    const prevPlan = getPlan(this.sessionId)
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
      `【剩余预算】${this.remainingText()}`,
      focusBlock,
      '请输出严格 JSON 计划。',
    ]
      .filter(Boolean)
      .join('\n\n')

    const res = await llmJson<any>(PLANNER_PROMPT, userPrompt, () => this.countLlm(), { face: 'planner', onUsage: (u) => this.recordUsage(u) })
    if (!res.ok) {
      insertActivity(this.sessionId, { type: 'notice', summary: `规划失败: ${res.error}`, ok: false })
      const budget = getBudget(this.sessionId)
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
      savePlan(this.sessionId, fallback)
      broadcast(this.sessionId, 'plan', { plan: fallback })
      this.emitState()
      return fallback
    }

    const j = res.value
    const budget = getBudget(this.sessionId)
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
    savePlan(this.sessionId, plan)
    broadcast(this.sessionId, 'plan', { plan })
    insertActivity(this.sessionId, { type: 'notice', summary: `生成调查计划（${plan.tasks.length} 个任务）: ${oneLine(plan.focusQuestion, 150)}` })
    this.emitState()
    return plan
  }

  private async callInvestigator(
    task: PlanTask,
    scratchpad: ScratchEntry[],
    remainingResearchSteps: number,
    wrapUp = false
  ): Promise<
    | { ok: true; thought: string; action: { tool: string; args: any } }
    | { ok: false; kind: 'llm' | 'parse'; error: string }
  > {
    const row = getSessionRow(this.sessionId)
    const systemPrompt = buildInvestigatorPrompt({
      goal: task.goal,
      why: task.why,
      wallSummary: wallSummary(this.sessionId).slice(0, 6000),
      narrative: row?.narrative || '',
      steering: this.steeringBlock(),
      toolsDoc: toolsDoc(true),
      remainingSteps: this.remainingSteps(),
      remainingMinutes: this.remainingMinutes(),
      remainingResearchSteps,
    })
    const reminder = wrapUp
      ? '提醒：当前处于收尾阶段，禁止新检索，请立即用 batch_graph_ops / add_evidence 落墙并 finish_task。'
      : '提醒：图操作（add_evidence / batch_graph_ops 等）不消耗检索步数；已确认的关键事实请尽快落墙。'
    const userPrompt = `# 调查历史（thought → action → observation）\n${serializeScratchpad(scratchpad)}\n\n请输出下一步的严格 JSON（{"thought":"...","action":{"tool":"...","args":{...}}}）。\n${reminder}`
    const res = await llmJson<any>(systemPrompt, userPrompt, () => this.countLlm(), { face: 'investigator', onUsage: (u) => this.recordUsage(u) })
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

  // ---------- P1：独立 Critic（审稿质疑者）+ 针对性反证补查 ----------
  private async callCritic(): Promise<CriticOut | null> {
    const plan = getPlan(this.sessionId)
    const nodes = listNodes(this.sessionId)
    if (nodes.length < 3) return null
    const edges = listEdges(this.sessionId)
    const titleOf = (id: string) => nodes.find((n) => n.id === id)?.title || id
    const doneTasks = (plan?.tasks || []).filter((t) => t.done)

    const userPrompt = [
      `【核心问题】${plan?.focusQuestion || '（尚未明确）'}`,
      `【假说】${(plan?.hypotheses || []).map((h) => `- ${h.title}（依据: ${h.basis}）`).join('\n') || '（无）'}`,
      `【证据节点（含标签与置信度）】\n${nodes.map((n) => `- [${n.kind}] ${n.title}: ${n.content}${n.sourceRef ? ` [${n.sourceRef}]` : ''}${n.tags.length ? ` {tags:${n.tags.join(',')}}` : ''}${n.confidence != null ? ` (置信度 ${n.confidence})` : ''}`).join('\n')}`,
      `【证据关系】\n${edges.map((e) => `- ${titleOf(e.source)} --${e.relation}--> ${titleOf(e.target)}`).join('\n') || '（无）'}`,
      `【已完成任务】\n${doneTasks.map((t) => `- ${t.goal} → ${t.summary || '（无小结）'}`).join('\n') || '（无）'}`,
      `【剩余预算】${this.remainingText()}`,
      '请作为独立审稿人审查上述证据链，输出严格 JSON。',
    ].join('\n\n')

    insertActivity(this.sessionId, { type: 'notice', summary: '独立审稿人（Critic）开始对抗性审查证据链…' })
    const res = await llmJson<CriticOut>(CRITIC_PROMPT, userPrompt, () => this.countLlm(), { face: 'synthesizer', onUsage: (u) => this.recordUsage(u) })
    if (!res.ok) {
      insertActivity(this.sessionId, { type: 'notice', summary: `Critic 审查跳过: ${res.error}`, ok: false })
      return null
    }
    return res.value
  }

  private async runCriticAndVerify(): Promise<void> {
    if (this.criticRan) return
    this.criticRan = true
    const critique = await this.callCritic()
    if (!critique) return
    this.lastCritique = critique

    // 应用 Critic 的图谱修补（仅限 note_gap / update_evidence，最多 6 条）
    if (Array.isArray(critique.graph_ops)) {
      for (const op of critique.graph_ops.slice(0, 6)) {
        try {
          if (op?.op === 'note_gap' && op.question) {
            this.toolNoteGap({ question: String(op.question), why: String(op.why || '') })
          } else if (op?.op === 'update_evidence' && op.title) {
            this.toolUpdateEvidence({ title: String(op.title), patch: op.patch || {} })
          }
        } catch {
          // 单条失败忽略
        }
      }
    }

    const verdict = critique.verdict || 'solid'
    const blindCount = Array.isArray(critique.blind_spots) ? critique.blind_spots.length : 0
    insertActivity(this.sessionId, {
      type: 'notice',
      summary: `Critic 审稿完成（${verdict} · 发现 ${blindCount} 处盲区）：${oneLine(critique.critique_summary || '', 150)}`,
    })

    // 若发现明显盲区且预算允许，自动执行 1-2 个反证/核验补查任务
    const followups = Array.isArray(critique.followup_tasks) ? critique.followup_tasks.slice(0, 2) : []
    if (verdict !== 'solid' && followups.length > 0 && this.remainingSteps() >= 3 && this.remainingMinutes() >= 2 && !this.stopFlag) {
      insertActivity(this.sessionId, {
        type: 'notice',
        summary: `根据 Critic 质疑，自动追加 ${followups.length} 项反证/核验补查任务`,
      })
      for (let i = 0; i < followups.length; i++) {
        if (!this.budgetOK() || this.stopFlag) break
        const f = followups[i]
        const task: PlanTask = {
          id: String(f.id || `critic_${i + 1}`),
          goal: String(f.goal || '反证与细节核验'),
          why: String(f.why || '回应独立审稿人质疑'),
          queries: Array.isArray(f.queries) ? f.queries.map(String) : [],
          toolsHint: Array.isArray(f.tools_hint) ? f.tools_hint.map(String) : ['europepmc_fulltext', 'openalex_citations'],
          expectedEvidence: String(f.expected_evidence || '反证或方法学细节'),
          done: false,
        }
        await this.investigate(task)
      }
    }
  }

  async callSynthesizer(final: boolean): Promise<SynthOut | null> {
    this.setPhase('synthesizing', 'thinking')
    const plan = getPlan(this.sessionId)
    const nodes = listNodes(this.sessionId)
    const edges = listEdges(this.sessionId)
    const titleOf = (id: string) => nodes.find((n) => n.id === id)?.title || id

    const doneTasks = (plan?.tasks || []).filter((t) => t.done)
    const steers = listMessages(this.sessionId).filter((m) => m.kind === 'steer').slice(-10)
    const critiqueBlock = this.lastCritique
      ? `【独立审稿人审查意见（verdict: ${this.lastCritique.verdict || 'unknown'}）】\n总评：${this.lastCritique.critique_summary || '无'}\n盲区：${(this.lastCritique.blind_spots || []).map((b) => `- ${b.issue || ''}（影响: ${b.why_it_matters || ''}）`).join('\n') || '（无）'}`
      : ''

    const userPrompt = [
      `【核心问题】${plan?.focusQuestion || '（尚未明确）'}`,
      `【假说】${(plan?.hypotheses || []).map((h) => `- ${h.title}（依据: ${h.basis}）`).join('\n') || '（无）'}`,
      `【证据节点】\n${nodes.map((n) => `- [${n.kind}] ${n.title}: ${n.content}${n.sourceRef ? ` [${n.sourceRef}]` : n.sourceUrl ? ` [${n.sourceUrl}]` : ''}${n.tags.length ? ` {tags:${n.tags.join(',')}}` : ''}${n.confidence != null ? ` (置信度 ${n.confidence})` : ''}`).join('\n') || '（无）'}`,
      `【证据关系】\n${edges.map((e) => `- ${titleOf(e.source)} --${e.relation}--> ${titleOf(e.target)}`).join('\n') || '（无）'}`,
      `【已完成任务小结】\n${doneTasks.map((t) => `- ${t.goal} → ${t.summary || '（无小结）'}`).join('\n') || '（无）'}`,
      `【调查期间用户的补充消息】\n${steers.map((m) => `- ${m.content.slice(0, 300)}`).join('\n') || '（无）'}`,
      critiqueBlock,
      final ? '这是本轮调查的最终结案陈词（调查即将结束），continue 请置 false。请在叙事中正视审稿人指出的局限与反证（若有）。' : `这是阶段性综合。剩余预算：${this.remainingText()}。`,
      '请输出严格 JSON。',
    ].filter(Boolean).join('\n\n')

    const res0 = await llmJson<any>(SYNTHESIZER_PROMPT, userPrompt, () => this.countLlm(), { face: 'synthesizer', onUsage: (u) => this.recordUsage(u) })
    let res = res0
    if (!res.ok) {
      for (let i = 1; i <= 2; i++) {
        insertActivity(this.sessionId, { type: 'notice', summary: `综合失败（${res.error.slice(0, 80)}），${20 * i}s 后重试 ${i}/2`, ok: false })
        await sleep(20_000 * i)
        res = await llmJson<any>(SYNTHESIZER_PROMPT, userPrompt, () => this.countLlm(), { face: 'synthesizer', onUsage: (u) => this.recordUsage(u) })
        if (res.ok) break
      }
    }
    if (!res.ok) {
      insertActivity(this.sessionId, { type: 'notice', summary: `综合失败: ${res.error}`, ok: false })
      return null
    }
    const v: SynthOut = res.value

    if (v.narrative_md) {
      updateSessionFields(this.sessionId, { narrative: String(v.narrative_md) })
      saveNarrativeSnapshot(this.sessionId)
    }
    if (Array.isArray(v.questions)) {
      replaceQuestions(this.sessionId, v.questions.slice(0, 5).map((q: any) => ({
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
            this.toolUpdateEvidence({ title: String(op.title), patch: op.patch || {} })
          } else if (op?.op === 'add_evidence' && op.title) {
            this.toolAddEvidence({
              kind: op.kind || 'hypothesis',
              title: String(op.title),
              content: String(op.content || ''),
              sourceRef: op.sourceRef ? String(op.sourceRef) : undefined,
              sourceUrl: op.sourceUrl ? String(op.sourceUrl) : undefined,
              detail: op.detail ? String(op.detail) : undefined,
              confidence: op.confidence,
            })
          } else if (op?.op === 'link_evidence' && op.from && op.to) {
            this.toolLinkEvidence({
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
      const msg = insertMessage(this.sessionId, { role: 'assistant', kind: 'synthesis', content: String(v.message_to_user) })
      this.emitMessage(msg)
    }
    insertActivity(this.sessionId, { type: 'notice', summary: `综合分析完成${final ? '（结案）' : '（阶段）'}` })
    this.emitState()
    return v
  }

  // ---------- 访谈链路（chat） ----------
  get interviewLocked(): boolean {
    return this.interviewBusy
  }

  async interviewTurn(text: string): Promise<ChatMessage | null> {
    if (this.interviewBusy) return null
    this.interviewBusy = true
    try {
      const userMsg = insertMessage(this.sessionId, { role: 'user', kind: 'chat', content: text })
      this.emitMessage(userMsg)

      const history = listMessages(this.sessionId)
        .filter((m) => m.kind === 'chat' && (m.role === 'user' || m.role === 'assistant') && m.id !== userMsg.id)
        .slice(-24)
      const dialogue = history.map((m) => `${m.role}: ${m.content}`).join('\n')
      const userPrompt = `【对话记录】\n${dialogue || '（无）'}\n\n【本次用户消息】\n${text}`

      const res = await llmJson<any>(INTERVIEWER_PROMPT, userPrompt, () => this.countLlm(), { face: 'interviewer', onUsage: (u) => this.recordUsage(u) })
      if (!res.ok) {
        const errMsg = insertMessage(this.sessionId, {
          role: 'assistant',
          kind: 'notice',
          content: '（访谈者思考暂时不可用，请稍后重试）',
        })
        this.emitMessage(errMsg)
        return errMsg
      }
      const v = res.value
      const reply = String(v.reply || '能再多说一点吗？你提到的东西里，哪一处最让你意外？')

      const meta = getMeta(this.sessionId)
      const sig = { ...meta.signals }
      const ex = v.extracted || {}
      for (const key of ['topic', 'organism', 'scale', 'mechanism_interest', 'method_context'] as const) {
        const nv = String(ex[key] || '').trim()
        if (nv) sig[key] = nv
      }
      const ready = meta.ready || !!v.ready
      const titleSuggestion = v.title_suggestion ? String(v.title_suggestion).trim() : meta.title_suggestion || ''
      saveMeta(this.sessionId, { ...meta, ready, signals: sig, title_suggestion: titleSuggestion, pendingQuestion: reply })

      const row = getSessionRow(this.sessionId)
      if (ready && titleSuggestion && row && (row.title === '新调查' || !row.title)) {
        updateSessionFields(this.sessionId, { title: titleSuggestion.slice(0, 80) })
      }

      const data: Record<string, unknown> | null = ready ? { ready: true, title: titleSuggestion || row?.title } : null
      const msg = insertMessage(this.sessionId, { role: 'assistant', kind: 'chat', content: reply, data })
      this.emitMessage(msg)
      this.emitState()
      return msg
    } finally {
      this.interviewBusy = false
    }
  }
}
