// runtime.ts — AgentRuntime 状态机（生命周期控制 + 双路径调查循环 + 延迟收官 sweeper）
import { broadcast } from './emitter'
import {
  getBudget, saveBudget, getMeta, saveMeta, getPlan, savePlan,
  listMessages, listNodes, insertMessage, insertActivity, updateSessionFields, getSessionRow,
  getPendingFinal, savePendingFinal, listPendingFinalSessions, insertTaskRecord,
  type SessionPhase, type AgentStatus, type Plan, type PlanTask, type ChatMessage,
  type PendingFinalState,
} from './db'
import {
  llmMessages, supportsNativeToolCalling, isToolCallingUnsupportedError,
  type LlmMessage, type LlmToolCall, type LlmUsage,
} from './llm'
import {
  INVESTIGATOR_STATIC_SYSTEM_PROMPT,
  buildInvestigatorTaskPrompt, buildInvestigatorWrapUpPrompt,
} from './prompts'
import { getSessionLang, noticeFor } from './lang'
import { getAllToolDefs } from './tools'
import { now, oneLine, clamp, sleep } from './util'
import {
  MAX_RESEARCH_STEPS_PER_TASK,
  MAX_TOTAL_TURNS_PER_TASK,
  NON_BUDGET_TOOLS,
  normalizeLevel,
  resolveNodeByTitle,
  sanityCheckLevel,
  stateSnapshot,
  wallSummary,
  type CriticOut,
  type ScratchEntry,
  type SynthOut,
} from './runtime/snapshot'
import {
  createGraphToolRunner,
  formatObservationForModel,
  runSessionTool,
  type GraphToolRunner,
} from './runtime/graph-tools'
import {
  applyCriticGraphOps,
  runCriticReview,
  runInterviewTurn,
  runPlanner,
  runSynthesizer,
  runTextInvestigatorStep,
  type FaceContext,
} from './runtime/faces'

export { stateSnapshot, normalizeLevel, sanityCheckLevel, resolveNodeByTitle }

// ---------- 延迟收官 sweeper（Task 23 / Task 31 P0 防重试风暴） ----------
const FINAL_RETRY_DELAYS = [2 * 60_000, 5 * 60_000, 10 * 60_000, 15 * 60_000, 30 * 60_000] as const
const FINAL_MAX_ATTEMPTS = 12
const FINALIZE_BUSY = Symbol.for('serendip.finalizeBusy')

function finalRetryDelayMs(attempts: number): number {
  return FINAL_RETRY_DELAYS[Math.min(Math.max(attempts, 0), FINAL_RETRY_DELAYS.length - 1)]
}

function claimPendingFinalAttempt(sessionId: string): PendingFinalState | null {
  const pf = getPendingFinal(sessionId)
  if (!pf) return null
  if (pf.attempts >= FINAL_MAX_ATTEMPTS) return null
  const lastAt = pf.lastAttemptAt ?? pf.since
  if (now() < lastAt + finalRetryDelayMs(pf.attempts)) return null
  const claimed: PendingFinalState = {
    since: pf.since,
    attempts: pf.attempts + 1,
    lastAttemptAt: now(),
    error: pf.error,
  }
  savePendingFinal(sessionId, claimed)
  return claimed
}

export async function sweepPendingFinals(): Promise<number> {
  let fired = 0
  for (const row of listPendingFinalSessions()) {
    try {
      const rt = AgentRuntime.find(row.id)
      if (rt?.running) continue
      const claimed = claimPendingFinalAttempt(row.id)
      if (!claimed) continue
      insertActivity(row.id, { type: 'notice', summary: noticeFor(getSessionLang(row.id), 'finalizeAutoStart') })
      console.log(`[sweeper] auto-finalizing ${row.id.slice(0, 8)} (attempts=${claimed.attempts})`)
      void AgentRuntime.get(row.id).finalizeNow(claimed).catch((e) => console.error('[sweep-finalize]', row.id, e))
      fired++
    } catch (e) {
      console.error('[sweep-pending]', row.id, e)
    }
  }
  return fired
}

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
  private lastSynthError: string | null = null
  private readonly graphTools: GraphToolRunner
  steeringQueue: string[] = []

  constructor(sessionId: string) {
    this.sessionId = sessionId
    this.graphTools = createGraphToolRunner(sessionId, () => this.emitState())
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

  static dispose(sessionId: string) {
    const rt = AgentRuntime.runtimes.get(sessionId)
    if (rt) {
      rt.stop()
      AgentRuntime.runtimes.delete(sessionId)
    }
  }

  static reapDead() {
    for (const [id, rt] of AgentRuntime.runtimes) {
      if (!rt.running && !getSessionRow(id)) AgentRuntime.runtimes.delete(id)
    }
  }

  static isActive(sessionId: string): boolean {
    const rt = AgentRuntime.runtimes.get(sessionId)
    return !!rt && rt.running
  }

  private faceCtx(): FaceContext {
    return {
      sessionId: this.sessionId,
      countLlm: () => this.countLlm(),
      recordUsage: (u) => this.recordUsage(u),
      remainingText: () => this.remainingText(),
      remainingSteps: () => this.remainingSteps(),
      remainingMinutes: () => this.remainingMinutes(),
      steeringBlock: () => this.steeringBlock(),
      setPhase: (phase, status) => this.setPhase(phase, status),
      emitMessage: (msg) => this.emitMessage(msg),
      emitState: () => this.emitState(),
      graphTools: this.graphTools,
    }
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
  isPaused(): boolean {
    return this.paused
  }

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
  async start(focus: string | undefined, maxSteps = 48, maxMinutes = 20) {
    if (this.running) return
    this.running = true
    this.stopFlag = false
    this.paused = false
    this.forceTextReact = false
    this.criticRan = false
    this.lastCritique = null
    this.lastSynthError = null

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

    if (reason !== 'stopped' && !this.stopFlag) {
      try {
        await this.runCriticAndVerify()
      } catch (e) {
        console.error('[critic-review]', e)
      }
    }

    let synth: SynthOut | null = null
    try {
      synth = await this.callSynthesizer(true)
    } catch (e) {
      console.error('[final-synthesize]', e)
      this.lastSynthError = e instanceof Error ? e.message : String(e)
    }
    if (!synth) {
      const pf: PendingFinalState = {
        since: now(),
        attempts: 0,
        error: (this.lastSynthError || 'synthesis failed').slice(0, 200),
      }
      savePendingFinal(this.sessionId, pf)
      insertActivity(this.sessionId, { type: 'notice', summary: noticeFor(getSessionLang(this.sessionId), 'finalizePending') })
    } else if (getPendingFinal(this.sessionId)) {
      savePendingFinal(this.sessionId, null)
    }

    this.setPhase('done', 'done')
    const summary = synth?.message_to_user || '本轮调查结束。'
    insertMessage(this.sessionId, {
      role: 'system',
      kind: 'notice',
      content: `调查结束（${reason === 'budget' ? '预算已用尽' : reason === 'stopped' ? '用户停止' : '任务完成'}）：${summary}`,
    })
    const noticeMsg = listMessages(this.sessionId).filter((m) => m.kind === 'notice').pop()
    if (noticeMsg) this.emitMessage(noticeMsg)
    broadcast(this.sessionId, 'done', { reason, summary })
    this.emitState()
    this.running = false
  }

  // ---------- 重综合（Task 20） ----------
  async resynthesize(): Promise<{ ok: boolean; error?: string }> {
    if (this.running) return { ok: false, error: 'agent_busy' }
    if (listNodes(this.sessionId).length === 0) return { ok: false, error: 'no_evidence' }
    this.running = true
    try {
      insertActivity(this.sessionId, { type: 'notice', summary: noticeFor(getSessionLang(this.sessionId), 'resynthesizeStart') })
      await this.callSynthesizer(true)
      if (getPendingFinal(this.sessionId)) savePendingFinal(this.sessionId, null)
      this.setPhase('done', 'done')
      this.emitState()
      return { ok: true }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      insertActivity(this.sessionId, { type: 'notice', summary: `重综合失败: ${msg}`, ok: false })
      this.setPhase(null, 'error')
      return { ok: false, error: msg }
    } finally {
      this.running = false
    }
  }

  // ---------- 补收官（Task 23 / Task 31 P0 防跨图竞态） ----------
  async finalizeNow(claimed?: PendingFinalState): Promise<{ ok: boolean; error?: string }> {
    if (this.running) return { ok: false, error: 'agent_busy' }
    const g = globalThis as unknown as Record<symbol, string | null>
    if (g[FINALIZE_BUSY]) return { ok: false, error: 'agent_busy' }
    if (listNodes(this.sessionId).length === 0) {
      savePendingFinal(this.sessionId, null)
      return { ok: false, error: 'no_evidence' }
    }
    this.running = true
    g[FINALIZE_BUSY] = this.sessionId
    const lang = getSessionLang(this.sessionId)
    const recordFailure = (): void => {
      const cur = getPendingFinal(this.sessionId) ?? { since: now(), attempts: 0, error: '' }
      const attempts = claimed ? cur.attempts : cur.attempts + 1
      const nextDelayMin = Math.round(finalRetryDelayMs(attempts) / 60_000)
      savePendingFinal(this.sessionId, {
        since: cur.since,
        attempts,
        lastAttemptAt: now(),
        error: (this.lastSynthError || 'synthesis failed').slice(0, 200),
      })
      this.setPhase('done', 'done')
      insertActivity(this.sessionId, {
        type: 'notice',
        ok: false,
        summary: attempts >= FINAL_MAX_ATTEMPTS
          ? noticeFor(lang, 'finalizeGiveup', { n: attempts })
          : noticeFor(lang, 'finalizeRetry', { n: attempts, err: (this.lastSynthError || '').slice(0, 60), min: nextDelayMin }),
      })
      this.emitState()
    }
    try {
      let synth: SynthOut | null = null
      try {
        synth = await this.callSynthesizer(true)
      } catch (e) {
        this.lastSynthError = e instanceof Error ? e.message : String(e)
        console.error('[finalize-synthesize]', e)
      }
      if (!synth) {
        recordFailure()
        return { ok: false, error: this.lastSynthError || 'synthesis failed' }
      }
      savePendingFinal(this.sessionId, null)
      this.setPhase('done', 'done')
      insertActivity(this.sessionId, { type: 'notice', summary: noticeFor(lang, 'finalizeDone') })
      const noticeMsg = listMessages(this.sessionId).filter((m) => m.kind === 'notice').pop()
      if (noticeMsg) this.emitMessage(noticeMsg)
      broadcast(this.sessionId, 'done', { reason: 'finalized', summary: noticeFor(lang, 'finalizeDone') })
      this.emitState()
      return { ok: true }
    } finally {
      this.running = false
      g[FINALIZE_BUSY] = null
    }
  }

  private async mainLoop(focus: string | undefined): Promise<string> {
    this.setPhase('planning', 'thinking')
    let plan: Plan = await runPlanner(this.faceCtx(), focus)
    let tasksSinceSynth = 0
    let stepsSinceSynth = 0

    while (this.budgetOK() && !this.stopFlag) {
      await this.waitIfPaused()
      if (this.stopFlag) return 'stopped'

      const task = plan.tasks.find((t) => !t.done)
      if (!task) {
        const synth = await this.callSynthesizer(false)
        const b = getBudget(this.sessionId)
        const enoughBudget =
          b.maxSteps - b.stepsUsed >= 5 &&
          b.maxMinutes * 60_000 - (b.startedAt ? now() - b.startedAt : 0) > 120_000
        if (!synth?.continue || !enoughBudget) return 'completed'
        plan = await runPlanner(this.faceCtx(), synth.next_focus || focus)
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

  // ---------- 调查内循环入口（优先原生多轮 Tool Calling，自动降级文本 ReAct） ----------
  private async investigate(task: PlanTask): Promise<number> {
    this.setPhase('investigating', 'running')
    if (supportsNativeToolCalling() && !this.forceTextReact) {
      return this.investigateNativeTools(task)
    }
    return this.investigateTextReact(task, 0)
  }

  private async investigateNativeTools(task: PlanTask): Promise<number> {
    const row = getSessionRow(this.sessionId)
    const nodesBefore = listNodes(this.sessionId).length
    const messages: LlmMessage[] = [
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

      const newSteers = this.drainSteeringItems()
      if (newSteers.length) {
        messages.push({
          role: 'user',
          content: `【用户实时补充线索（权重高于检索结果）】\n${newSteers.map((s) => `- ${s}`).join('\n')}\n请结合以上线索调整接下来的检索或落墙方向。`,
        })
      }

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

      if (!res.toolCalls.length) {
        if (didWrapUp) {
          task.done = true
          task.summary = (res.content || '').slice(0, 400)
          this.persistTask(task, Math.max(0, listNodes(this.sessionId).length - nodesBefore), researchSteps)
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

      const externalCalls: LlmToolCall[] = []
      const sequentialCalls: LlmToolCall[] = []
      for (const tc of res.toolCalls) {
        if (NON_BUDGET_TOOLS.has(tc.name)) sequentialCalls.push(tc)
        else externalCalls.push(tc)
      }

      const resultMap = new Map<string, string>()

      if (externalCalls.length > 0) {
        const settled = await Promise.allSettled(
          externalCalls.map(async (tc) => {
            const obs = await runSessionTool(this.sessionId, this.graphTools, tc.name, tc.arguments, turn)
            return { id: tc.id, content: formatObservationForModel(this.sessionId, tc.name, obs) }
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
        researchSteps++
        const b = getBudget(this.sessionId)
        b.stepsUsed++
        saveBudget(this.sessionId, b)
      }

      let finishedByTool = false
      for (const tc of sequentialCalls) {
        if (this.stopFlag) break
        if (tc.name === 'finish_task') {
          task.done = true
          task.summary = String(tc.arguments?.summary || '').slice(0, 400)
          this.persistTask(task, Math.max(0, listNodes(this.sessionId).length - nodesBefore), researchSteps)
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
        const obs = await runSessionTool(this.sessionId, this.graphTools, tc.name, tc.arguments, turn)
        resultMap.set(tc.id, formatObservationForModel(this.sessionId, tc.name, obs))
      }

      const budgetFooter = `\n[预算状态] 本任务剩余检索 ${Math.max(0, MAX_RESEARCH_STEPS_PER_TASK - researchSteps)} 步（图操作不耗检索步）| 全局剩余 ${this.remainingSteps()} 步 / ${this.remainingMinutes()} 分钟`
      for (let i = 0; i < res.toolCalls.length; i++) {
        const tc = res.toolCalls[i]
        const baseContent = resultMap.get(tc.id) ?? JSON.stringify({ ok: true })
        const content = i === res.toolCalls.length - 1 ? baseContent + budgetFooter : baseContent
        messages.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content })
      }

      this.persistStep()

      if (finishedByTool) return researchSteps
      if (wrapUpTurns >= 2) break
    }

    if (!task.done) {
      task.done = true
      this.persistTask(task, Math.max(0, listNodes(this.sessionId).length - nodesBefore), researchSteps)
      this.persistStep()
    }
    return researchSteps
  }

  private async investigateTextReact(task: PlanTask, initialResearchSteps: number): Promise<number> {
    const scratchpad: ScratchEntry[] = []
    const nodesBefore = listNodes(this.sessionId).length
    let researchSteps = initialResearchSteps
    let parseFails = 0
    let llmFails = 0
    let wrapUpTurns = 0

    for (let turn = 0; turn < MAX_TOTAL_TURNS_PER_TASK; turn++) {
      if (this.stopFlag) break
      await this.waitIfPaused()
      if (this.stopFlag) break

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

      const out = await runTextInvestigatorStep(
        this.faceCtx(),
        task,
        scratchpad,
        Math.max(0, MAX_RESEARCH_STEPS_PER_TASK - researchSteps),
        didWrapUp
      )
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
        this.persistTask(task, Math.max(0, listNodes(this.sessionId).length - nodesBefore), researchSteps)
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

      if (didWrapUp && !NON_BUDGET_TOOLS.has(toolName)) {
        scratchpad.push({
          thought,
          action: { tool: toolName, args },
          observation: '已进入收尾阶段，禁止新的外部检索。请立即用 batch_graph_ops / add_evidence 落墙或直接 finish_task。',
        })
        continue
      }

      const obs = await runSessionTool(this.sessionId, this.graphTools, toolName, args, turn)
      scratchpad.push({
        thought,
        action: { tool: toolName, args },
        observation: formatObservationForModel(this.sessionId, toolName, obs),
      })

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
      this.persistTask(task, Math.max(0, listNodes(this.sessionId).length - nodesBefore), researchSteps)
      this.persistStep()
    }
    return researchSteps
  }

  private persistTask(task: PlanTask, pinned = 0, searches = 0) {
    const p = getPlan(this.sessionId)
    if (p) {
      const t = p.tasks.find((x) => x.id === task.id) ?? p.tasks.find((x) => x.goal === task.goal)
      if (t) {
        t.done = task.done
        t.summary = task.summary
      }
      savePlan(this.sessionId, p)
    }
    if (task.done) {
      const b = getBudget(this.sessionId)
      insertTaskRecord(this.sessionId, {
        taskId: task.id,
        round: b.round || 1,
        goal: task.goal,
        why: task.why,
        summary: task.summary || '',
        pinned,
        searches,
      })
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

  injectUserAnswer(answer: string) {
    if (this.userAnswerResolve) {
      const r = this.userAnswerResolve
      this.userAnswerResolve = null
      r(answer)
      return true
    }
    return false
  }

  // ---------- steering（步级即时取出） ----------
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

  // ---------- Critic 审稿 + 反证补查 ----------
  private async runCriticAndVerify(): Promise<void> {
    if (this.criticRan) return
    this.criticRan = true
    const ctx = this.faceCtx()
    const critique = await runCriticReview(ctx)
    if (!critique) return
    this.lastCritique = critique

    applyCriticGraphOps(ctx, critique)

    const verdict = critique.verdict || 'solid'
    const blindCount = Array.isArray(critique.blind_spots) ? critique.blind_spots.length : 0
    insertActivity(this.sessionId, {
      type: 'notice',
      summary: `Critic 审稿完成（${verdict} · 发现 ${blindCount} 处盲区）：${oneLine(critique.critique_summary || '', 150)}`,
    })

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
    return runSynthesizer(this.faceCtx(), final, this.lastCritique)
  }

  // ---------- 访谈链路（chat） ----------
  get interviewLocked(): boolean {
    return this.interviewBusy
  }

  async interviewTurn(text: string): Promise<ChatMessage | null> {
    if (this.interviewBusy) return null
    this.interviewBusy = true
    try {
      return await runInterviewTurn(this.faceCtx(), text)
    } finally {
      this.interviewBusy = false
    }
  }
}
