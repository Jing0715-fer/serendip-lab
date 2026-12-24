// llm.ts — 统一 LLM 调用封装（P0 升级：原生多轮 Tool Calling + Anthropic /v1/messages + Prompt Caching + Structured JSON）
//
// 三条通道：
//  1) builtin（z-ai 网关）：z-ai-web-dev-sdk，支持 thinking 参数（R1 式长链推理），调查走文本 ReAct
//  2) Anthropic 原生通道（/v1/messages）：支持原生 Tool Calling、Prompt Caching（ephemeral 断点）、Extended Thinking
//  3) OpenAI 兼容通道（/chat/completions）：支持原生多轮 Tool Calling（parallel_tool_calls）、json_object、缓存命中统计与推理参数透传
//
// 空响应/异常 → 退避重试；429 限流 → 长退避。
import { extractJson, sleep } from './util'
import {
  getLlmSettings,
  findProvider,
  resolveApiKey,
  resolveBaseUrl,
  type AgentFace,
  type ProviderModel,
  type ProviderProfile,
} from './llm-config'
import type { ToolSchema } from './tools'

let zai: any = null
let zaiUnavailable = false

async function getZai() {
  if (zai) return zai
  const mod: any = await import('z-ai-web-dev-sdk')
  const ZAI = mod?.default ?? mod
  zai = await ZAI.create()
  return zai
}

/** 尝试获取 z-ai SDK 实例；无 SDK 或非沙箱环境时静默返回 null，不阻塞其他通道 */
export async function tryGetZai(): Promise<any | null> {
  if (zai) return zai
  if (zaiUnavailable) return null
  try {
    return await getZai()
  } catch {
    zaiUnavailable = true
    return null
  }
}

export type LlmOpts = {
  face?: AgentFace
  /** 仅用于 JSON 输出面孔（Planner / Interviewer / Synthesizer / Directions） */
  jsonMode?: boolean
  onUsage?: (usage: LlmUsage) => void
  /** Task 27 时间感知退避总上限（ms） */
  maxTotalWaitMs?: number
}

export type LlmToolCall = {
  id: string
  name: string
  arguments: Record<string, any>
}

export type LlmMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: LlmToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string }

export type LlmUsage = {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

export type LlmTurnResult = {
  content: string
  toolCalls: LlmToolCall[]
  reasoning?: string
  usage?: LlmUsage
}

export type LlmMessagesOpts = {
  face?: AgentFace
  tools?: ToolSchema[]
  jsonMode?: boolean
  maxTokens?: number
  onUsage?: (usage: LlmUsage) => void
  maxTotalWaitMs?: number
}

/** 面孔 → thinking 开关（设置驱动，缺省兜底） */
function thinkingFor(face: AgentFace | undefined): boolean {
  const s = getLlmSettings()
  return s.thinking[face ?? 'interviewer'] ?? false
}

/** 面孔 → 模型覆盖（若未单独设置则回退到全局主模型 / 供应商默认模型） */
function modelFor(face: AgentFace | undefined, fallback: string): string {
  const s = getLlmSettings()
  const override = face ? s.faceModels?.[face]?.trim() : ''
  return override || s.model || fallback
}

/** 识别 Anthropic 原生协议端点（/v1/messages） */
function isAnthropicProvider(profile: ProviderProfile, base: string): boolean {
  return profile.id === 'anthropic' || /api\.anthropic\.com/i.test(base)
}

/** 当前配置是否支持原生多轮 Tool Calling（非 builtin 通道默认开启，运行时遇不支持自动降级） */
export function supportsNativeToolCalling(): boolean {
  const s = getLlmSettings()
  return s.providerId !== 'builtin'
}

/** 判断错误是否属于“端点/模型不支持原生 tools 参数”，便于运行时无感降级回文本 ReAct */
export function isToolCallingUnsupportedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return /API 40[04]|API 422/i.test(msg) && /tool|function|parallel_tool_calls|not support|unsupported|unrecognized/i.test(msg)
}

/** 安全解析工具参数 JSON（兼容已解析对象或带格式瑕疵的 JSON 字符串） */
function parseToolArgs(raw: unknown): Record<string, any> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, any>
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    const fallback = extractJson<Record<string, any>>(raw)
    return fallback && typeof fallback === 'object' && !Array.isArray(fallback) ? fallback : {}
  }
}

/** ---------- 通道 A：Anthropic 原生 /v1/messages（含 Prompt Caching + Tool Use + Extended Thinking） ---------- */
async function llmMessagesAnthropic(
  profile: ProviderProfile,
  apiKey: string,
  base: string,
  model: string,
  temperature: number | null,
  messages: LlmMessage[],
  opts?: LlmMessagesOpts
): Promise<LlmTurnResult> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01',
    ...(profile.extraHeaders ?? {}),
  }

  // 1) 提取 system 消息并打上 ephemeral Prompt Caching 断点
  const sysParts = messages.filter((m) => m.role === 'system').map((m) => m.content).filter(Boolean)
  const systemBlocks = sysParts.length
    ? [{ type: 'text', text: sysParts.join('\n\n'), cache_control: { type: 'ephemeral' } }]
    : undefined

  // 2) 转换多轮消息：连续的 tool 结果合并为单条 user(tool_result[]) 消息
  const anthMessages: Array<{ role: 'user' | 'assistant'; content: any[] }> = []
  for (const m of messages) {
    if (m.role === 'system') continue
    if (m.role === 'user') {
      const prev = anthMessages[anthMessages.length - 1]
      if (prev && prev.role === 'user') {
        prev.content.push({ type: 'text', text: m.content })
      } else {
        anthMessages.push({ role: 'user', content: [{ type: 'text', text: m.content }] })
      }
      continue
    }
    if (m.role === 'assistant') {
      const blocks: any[] = []
      if (m.content && m.content.trim()) {
        blocks.push({ type: 'text', text: m.content })
      }
      if (m.toolCalls?.length) {
        for (const tc of m.toolCalls) {
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.name,
            input: tc.arguments || {},
          })
        }
      }
      if (!blocks.length) blocks.push({ type: 'text', text: '...' })
      anthMessages.push({ role: 'assistant', content: blocks })
      continue
    }
    if (m.role === 'tool') {
      const block = {
        type: 'tool_result',
        tool_use_id: m.toolCallId,
        content: m.content,
      }
      const prev = anthMessages[anthMessages.length - 1]
      if (prev && prev.role === 'user') {
        prev.content.push(block)
      } else {
        anthMessages.push({ role: 'user', content: [block] })
      }
    }
  }

  // 对话超过 2 轮时，在最后一条 user 消息的最后一个块加缓存断点（增量复用前缀）
  if (anthMessages.length >= 3) {
    for (let i = anthMessages.length - 1; i >= 0; i--) {
      if (anthMessages[i].role === 'user' && anthMessages[i].content.length > 0) {
        const lastBlock = anthMessages[i].content[anthMessages[i].content.length - 1]
        if (lastBlock && typeof lastBlock === 'object') {
          lastBlock.cache_control = { type: 'ephemeral' }
        }
        break
      }
    }
  }

  // 3) 转换 tools，并在最后一个 tool 定义上打缓存断点
  const tools = opts?.tools?.length
    ? opts.tools.map((t, idx) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
        ...(idx === opts.tools!.length - 1 ? { cache_control: { type: 'ephemeral' } } : {}),
      }))
    : undefined

  // 4) Extended Thinking：仅对支持 thinking 的 Claude 3.7/4 系列按面孔开关启用
  const enableThinking =
    thinkingFor(opts?.face) && /claude-(?:3-7|sonnet-4|opus-4|haiku-4|4)/i.test(model)
  const maxTokens = opts?.maxTokens ?? (enableThinking ? 8192 : 4096)

  const body: Record<string, unknown> = {
    model,
    max_tokens: maxTokens,
    messages: anthMessages,
  }
  if (systemBlocks) body.system = systemBlocks
  if (tools) body.tools = tools
  if (enableThinking) {
    body.thinking = { type: 'enabled', budget_tokens: Math.min(4096, Math.floor(maxTokens / 2)) }
  } else if (temperature != null) {
    // Anthropic 规范：启用 thinking 时不允许传 temperature
    body.temperature = Math.min(1, Math.max(0, temperature))
  }

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 120_000)
  try {
    const resp = await fetch(`${base}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    if (!resp.ok) {
      const errText = await resp.text().catch(() => resp.statusText)
      throw new Error(`API ${resp.status}: ${errText.slice(0, 300)}`)
    }
    const json: any = await resp.json()
    const blocks: any[] = Array.isArray(json?.content) ? json.content : []
    const textParts: string[] = []
    const reasoningParts: string[] = []
    const toolCalls: LlmToolCall[] = []

    for (const b of blocks) {
      if (b?.type === 'text' && typeof b.text === 'string') {
        textParts.push(b.text)
      } else if (b?.type === 'thinking' && typeof b.thinking === 'string') {
        reasoningParts.push(b.thinking)
      } else if (b?.type === 'tool_use' && typeof b.name === 'string') {
        toolCalls.push({
          id: String(b.id || `tc_${toolCalls.length + 1}`),
          name: b.name,
          arguments: parseToolArgs(b.input),
        })
      }
    }

    const u = json?.usage || {}
    return {
      content: textParts.join('\n').trim(),
      toolCalls,
      reasoning: reasoningParts.join('\n').trim() || undefined,
      usage: {
        inputTokens: u.input_tokens,
        outputTokens: u.output_tokens,
        cacheReadTokens: u.cache_read_input_tokens,
        cacheWriteTokens: u.cache_creation_input_tokens,
      },
    }
  } catch (e: any) {
    if (e?.name === 'AbortError') throw new Error('LLM 请求超时（120s）')
    throw e
  } finally {
    clearTimeout(timer)
  }
}

/** 单次调用硬超时包装（Promise.race）：防挂死驱动循环 */
async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let tid: ReturnType<typeof setTimeout> | undefined
  const timer = new Promise<never>((_, reject) => {
    tid = setTimeout(() => reject(new Error(`${label}（${Math.round(ms / 1000)}s）`)), ms)
  })
  try {
    return (await Promise.race([p, timer])) as T
  } finally {
    if (tid) clearTimeout(tid)
  }
}

type ChatCompletionLike = { choices: { message?: { content?: string } }[] }

/** ---------- 通道 B：OpenAI 兼容 /chat/completions（多轮 + 并行 Tool Calling + JSON Mode） ---------- */
async function llmMessagesOpenAI(
  profile: ProviderProfile,
  apiKey: string,
  base: string,
  model: string,
  temperature: number | null,
  messages: LlmMessage[],
  opts?: LlmMessagesOpts
): Promise<LlmTurnResult> {
  const authHeader = profile.authHeader ?? 'Authorization'
  const authPrefix = profile.authPrefix ?? 'Bearer '
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(apiKey ? { [authHeader]: `${authPrefix}${apiKey}` } : {}),
    ...(profile.extraHeaders ?? {}),
  }

  const wireMessages = messages.map((m) => {
    if (m.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: m.toolCallId,
        name: m.name,
        content: m.content,
      }
    }
    if (m.role === 'assistant' && m.toolCalls?.length) {
      return {
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments || {}),
          },
        })),
      }
    }
    return { role: m.role, content: m.content }
  })

  const buildBody = (useJsonMode: boolean, useParallelFlag: boolean): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      model,
      messages: wireMessages,
      stream: false,
    }
    if (opts?.maxTokens) body.max_tokens = opts.maxTokens

    // OpenAI o1/o3/o4/gpt-5 推理模型不支持自定义 temperature，且可透传 reasoning_effort
    const isOpenAiReasoning = /^(?:o[134](?:-|$)|gpt-5)/i.test(model)
    if (isOpenAiReasoning && thinkingFor(opts?.face)) {
      body.reasoning_effort = 'medium'
    } else if (temperature != null && !isOpenAiReasoning) {
      body.temperature = temperature
    }

    if (opts?.tools?.length) {
      body.tools = opts.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }))
      body.tool_choice = 'auto'
      if (useParallelFlag) body.parallel_tool_calls = true
    } else if (useJsonMode) {
      body.response_format = { type: 'json_object' }
    }
    return body
  }

  const send = async (body: Record<string, unknown>) => {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 120_000)
    try {
      const resp = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: ctrl.signal,
      })
      if (!resp.ok) {
        const errText = await resp.text().catch(() => resp.statusText)
        throw new Error(`API ${resp.status}: ${errText.slice(0, 300)}`)
      }
      return await resp.json()
    } catch (e: any) {
      if (e?.name === 'AbortError') throw new Error('LLM 请求超时（120s）')
      throw e
    } finally {
      clearTimeout(timer)
    }
  }

  let json: any
  try {
    json = await send(buildBody(!!opts?.jsonMode, true))
  } catch (e: any) {
    const msg = e instanceof Error ? e.message : String(e)
    // 部分 OpenAI 兼容端点不支持 response_format 或 parallel_tool_calls → 自动去掉后重试一次
    if (/API 400|API 422/i.test(msg) && /response_format|parallel_tool_calls/i.test(msg)) {
      json = await send(buildBody(false, false))
    } else {
      throw e
    }
  }

  const msgObj = json?.choices?.[0]?.message || {}
  const content = typeof msgObj.content === 'string' ? msgObj.content : ''
  const reasoning =
    typeof msgObj.reasoning_content === 'string'
      ? msgObj.reasoning_content
      : typeof msgObj.reasoning === 'string'
        ? msgObj.reasoning
        : undefined
  const rawToolCalls: any[] = Array.isArray(msgObj.tool_calls) ? msgObj.tool_calls : []
  const toolCalls: LlmToolCall[] = rawToolCalls
    .filter((tc) => tc?.function?.name)
    .map((tc, idx) => ({
      id: String(tc.id || `tc_${Date.now()}_${idx}`),
      name: String(tc.function.name),
      arguments: parseToolArgs(tc.function.arguments),
    }))

  const u = json?.usage || {}
  return {
    content,
    toolCalls,
    reasoning,
    usage: {
      inputTokens: u.prompt_tokens,
      outputTokens: u.completion_tokens,
      cacheReadTokens: u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens,
    },
  }
}

/** 底层多轮单次调用（按供应商自动分流 Anthropic / OpenAI 兼容 / builtin） */
async function llmMessagesOnce(messages: LlmMessage[], opts?: LlmMessagesOpts): Promise<LlmTurnResult> {
  const s = getLlmSettings()
  if (s.providerId === 'builtin') {
    const z = await getZai()
    const mapped = messages.map((m) => {
      if (m.role === 'system') return { role: 'assistant', content: m.content }
      if (m.role === 'tool') return { role: 'user', content: `[TOOL:${m.name}] ${m.content}` }
      return { role: m.role, content: m.content }
    })
    const completion = (await withTimeout(
      z.chat.completions.create({
        messages: mapped,
        thinking: { type: thinkingFor(opts?.face) ? 'enabled' : 'disabled' },
        ...(s.temperature != null ? { temperature: s.temperature } : {}),
      }),
      150_000,
      'LLM 请求超时'
    )) as ChatCompletionLike
    return {
      content: completion.choices[0]?.message?.content ?? '',
      toolCalls: [],
    }
  }

  const profile = findProvider(s.providerId)
  if (!profile) throw new Error('LLM 配置无效：未知供应商')

  const apiKey = resolveApiKey(profile, s)
  if (!apiKey && !profile.keyless) {
    throw new Error(`未配置 ${profile.displayName} 的 API Key（设置面板或环境变量 ${profile.apiKeyEnv}）`)
  }
  const base = resolveBaseUrl(profile, s)
  if (!base) throw new Error(`未配置 ${profile.displayName} 的 Base URL`)
  const model = modelFor(opts?.face, profile.defaultModel)

  if (isAnthropicProvider(profile, base)) {
    return llmMessagesAnthropic(profile, apiKey, base, model, s.temperature, messages, opts)
  }
  return llmMessagesOpenAI(profile, apiKey, base, model, s.temperature, messages, opts)
}

/** 带重试的多轮 LLM 调用（支持原生 Tool Calling；429 限流长指数退避 + 时间感知上限） */
export async function llmMessages(messages: LlmMessage[], opts?: LlmMessagesOpts): Promise<LlmTurnResult> {
  const MAX_TRIES = 5
  const NORMAL_DELAYS = [1000, 3000, 5000, 8000]
  const RATE_DELAYS = [8000, 25000, 60000, 120000]
  let rateLimited = false
  let delayIdx = 0
  let waitedMs = 0
  let lastErr: unknown = null
  for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
    if (attempt > 0) {
      const table = rateLimited ? RATE_DELAYS : NORMAL_DELAYS
      let d = table[Math.min(delayIdx, table.length - 1)]
      delayIdx++
      if (opts?.maxTotalWaitMs != null) {
        const allowance = opts.maxTotalWaitMs - waitedMs
        if (allowance <= 2_000) break
        d = Math.min(d, allowance)
      }
      waitedMs += d
      await sleep(d)
    }
    try {
      const out = await llmMessagesOnce(messages, opts)
      if ((out.content && out.content.trim()) || out.toolCalls.length > 0) {
        if (out.usage && opts?.onUsage) opts.onUsage(out.usage)
        return out
      }
      lastErr = new Error('empty completion')
    } catch (e) {
      lastErr = e
      // 若端点明确不支持 tools 参数，直接抛给上层做协议降级，不浪费重试
      if (opts?.tools?.length && isToolCallingUnsupportedError(e)) throw e
      if (e instanceof Error && /\b429\b|too many requests|rate.?limit/i.test(e.message)) {
        if (!rateLimited) {
          rateLimited = true
          delayIdx = 0
        }
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
}

/** 单轮文本调用（兼容既有接口：自动走 Anthropic / OpenAI / builtin 分流） */
export async function llm(systemPrompt: string, userPrompt: string, opts?: LlmOpts): Promise<string> {
  const res = await llmMessages(
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    { face: opts?.face, jsonMode: opts?.jsonMode, onUsage: opts?.onUsage, maxTotalWaitMs: opts?.maxTotalWaitMs }
  )
  return res.content
}

/**
 * LLM + JSON 提取 + 失败重试（Reflexion：错误信息回灌重试 2 次；P0 开启 jsonMode 兜底）
 */
export async function llmJson<T = any>(
  systemPrompt: string,
  userPrompt: string,
  onLlmCall?: () => void,
  opts?: LlmOpts
): Promise<{ ok: true; value: T } | { ok: false; kind: 'llm' | 'parse'; error: string }> {
  const jsonOpts: LlmOpts = { ...opts, jsonMode: opts?.jsonMode ?? true }
  let raw = ''
  try {
    raw = await llm(systemPrompt, userPrompt, jsonOpts)
  } catch (e) {
    return { ok: false, kind: 'llm', error: `LLM 调用失败: ${e instanceof Error ? e.message : String(e)}` }
  }
  onLlmCall?.()

  let parsed = extractJson<T>(raw)
  if (parsed) return { ok: true, value: parsed }

  // 解析失败 → 附加错误信息重试（最多 2 次）
  for (let attempt = 1; attempt <= 2; attempt++) {
    const retryPrompt =
      userPrompt +
      `\n\n【重要】你的上一次输出无法解析为 JSON（原文开头 300 字符如下）：\n${raw.slice(0, 300)}\n请重新输出严格 JSON（无代码块、无多余文本、字符串内不要出现裸换行、不要出现尾随逗号）。`

    try {
      const raw2 = await llm(systemPrompt, retryPrompt, jsonOpts)
      onLlmCall?.()
      parsed = extractJson<T>(raw2)
      if (parsed) return { ok: true, value: parsed }
      raw = raw2
    } catch (e) {
      return { ok: false, kind: 'llm', error: `LLM 重试调用失败: ${e instanceof Error ? e.message : String(e)}` }
    }
  }
  return { ok: false, kind: 'parse', error: '输出仍无法解析为 JSON' }
}

/**
 * 外层耐心重试（Task 20：directions / explore 独立 LLM 链路共用）。
 * 背景：llm() 内部退避（429 共 8/25/60/120s ≈3.5 分钟耐心）在限流持续超过
 * 3.5 分钟时仍会耗尽——研究主循环有 investigate 级递增等待自愈，但这些
 * 单发链路（深研方向 / 探索方案 / 反馈推导）此前无外层重试，一次 429 风暴
 * 即静默失败。此包装在 llmJson 之上再加 2 轮：429 类失败等 60s/90s，
 * 其他失败等 12s/20s；parse 类失败不重试（llmJson 内已有 Reflexion 2 轮）。
 */
export async function llmJsonSteady<T = any>(
  systemPrompt: string,
  userPrompt: string,
  opts: {
    face?: AgentFace
    /** 每次进入外层等待前回调（写活动日志提示用户） */
    onRetry?: (attempt: number, waitMs: number, error: string) => void
  } = {}
): Promise<{ ok: true; value: T } | { ok: false; kind: 'llm' | 'parse'; error: string }> {
  const llmOpts: LlmOpts | undefined = opts.face ? { face: opts.face } : undefined
  let out = await llmJson<T>(systemPrompt, userPrompt, undefined, llmOpts)
  if (out.ok) return out
  for (let i = 1; i <= 2; i++) {
    const isRate = /\b429\b|too many requests|rate.?limit/i.test(out.error)
    const wait = isRate ? (i === 1 ? 60_000 : 90_000) : i === 1 ? 12_000 : 20_000
    opts.onRetry?.(i, wait, out.error)
    await sleep(wait)
    out = await llmJson<T>(systemPrompt, userPrompt, undefined, llmOpts)
    if (out.ok) return out
  }
  return out
}

/** 连接测试：一次极小调用，返回延迟与模型名（设置面板"测试连接"用） */
export async function testLlmConnection(): Promise<{ ok: boolean; latencyMs: number; model: string; provider: string; reply?: string; error?: string }> {
  const t0 = Date.now()
  const s = getLlmSettings()
  const profile = findProvider(s.providerId)
  const model = s.model || profile?.defaultModel || '(default)'
  try {
    const res = await llmMessagesOnce(
      [
        { role: 'system', content: '你是连接测试助手。' },
        { role: 'user', content: '请原样回复两个字符: OK' },
      ],
      { face: 'interviewer', maxTokens: 32 }
    )
    const out = res.content
    return {
      ok: !!(out && out.trim()),
      latencyMs: Date.now() - t0,
      model,
      provider: s.providerId,
      reply: out.slice(0, 60),
      error: out && out.trim() ? undefined : '空响应',
    }
  } catch (e) {
    return {
      ok: false,
      latencyMs: Date.now() - t0,
      model,
      provider: s.providerId,
      error: e instanceof Error ? e.message : String(e),
    }
  }
}

/**
 * 远端模型列表发现（Task 12）：GET {base}/models
 * - OpenAI 兼容供应商返回 {data:[{id,...}]}；Anthropic 返回 {data:[{id,display_name}]}；
 *   Ollama /v1/models 同样兼容
 * - 显式传入的 apiKey/baseUrlOverride 优先于已保存配置（用户未保存前即可发现）
 * - 内置网关不支持 /models → 返回目录静态模型（标记 discovered:false）
 * - 过滤 embedding/TTS/图像等非对话模型，按 id 排序，去重，上限 200
 */
export async function listRemoteModels(opts: {
  providerId?: string
  apiKey?: string
  baseUrlOverride?: string
}): Promise<{ ok: boolean; provider: string; models: ProviderModel[]; discovered: boolean; count: number; error?: string }> {
  const s = getLlmSettings()
  const providerId = (opts.providerId || s.providerId || '').trim()
  const profile = findProvider(providerId)
  if (!profile) return { ok: false, provider: providerId, models: [], discovered: false, count: 0, error: '未知供应商' }

  // 内置网关：z-ai 网关不暴露 /models → 直接给静态目录
  if (profile.supportsModelList === false || providerId === 'builtin') {
    return { ok: true, provider: providerId, models: profile.models, discovered: false, count: profile.models.length }
  }

  // Key 解析优先级：显式传入 > 已保存（同供应商）> 环境变量
  const explicitKey = (opts.apiKey || '').trim()
  const savedKey = providerId === s.providerId ? s.apiKey : ''
  const apiKey = explicitKey || savedKey || (profile.apiKeyEnv ? process.env[profile.apiKeyEnv] ?? '' : '')
  if (!apiKey && !profile.keyless) {
    return { ok: false, provider: providerId, models: [], discovered: false, count: 0, error: `未填写 ${profile.displayName} 的 API Key` }
  }

  // Base URL 解析优先级：显式传入 > 已保存（同供应商）> 目录默认
  const explicitBase = (opts.baseUrlOverride || '').trim()
  const savedBase = providerId === s.providerId ? s.baseUrlOverride : ''
  const base = (explicitBase || savedBase || profile.baseURL || '').trim().replace(/\/+$/, '')
  if (!base) {
    return { ok: false, provider: providerId, models: [], discovered: false, count: 0, error: `未配置 ${profile.displayName} 的 Base URL` }
  }

  const headers: Record<string, string> = {}
  if (apiKey) {
    const authHeader = profile.authHeader ?? 'Authorization'
    const authPrefix = profile.authPrefix ?? 'Bearer '
    headers[authHeader] = `${authPrefix}${apiKey}`
  }
  Object.assign(headers, profile.extraHeaders ?? {})

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 15_000)
  try {
    const resp = await fetch(`${base}/models`, { headers, signal: ctrl.signal })
    if (!resp.ok) {
      const errText = await resp.text().catch(() => resp.statusText)
      return { ok: false, provider: providerId, models: [], discovered: false, count: 0, error: `API ${resp.status}: ${errText.slice(0, 200)}` }
    }
    const json: any = await resp.json()
    const raw: any[] = Array.isArray(json?.data)
      ? json.data
      : Array.isArray(json?.models)
        ? json.models
        : Array.isArray(json)
          ? json
          : []
    if (!raw.length) {
      return { ok: false, provider: providerId, models: [], discovered: false, count: 0, error: '接口未返回任何模型' }
    }

    // 归一化 + 过滤非对话模型 + 去重 + 排序
    const NON_CHAT = /embed|whisper|tts|audio|moderation|rerank|dall-?e|image|vision-?(?:encoder|tower)|guard|safety|clip|bge-|gte-|voice|realtime|video-?gen|sora|flux|stable-?diffusion/i
    const seen = new Set<string>()
    const models: ProviderModel[] = []
    for (const m of raw) {
      let id = ''
      let name = ''
      let contextWindow: number | undefined
      if (typeof m === 'string') {
        id = m
        name = m
      } else if (m && typeof m === 'object') {
        id = String(m.id ?? m.model ?? m.name ?? '')
        name = String(m.display_name ?? m.displayName ?? m.name ?? m.id ?? '')
        const cw = Number(m.context_window ?? m.context_length ?? m.contextLength ?? m.top_provider?.context_length)
        if (Number.isFinite(cw) && cw > 0) contextWindow = cw
      }
      if (!id || seen.has(id) || NON_CHAT.test(id)) continue
      seen.add(id)
      models.push({ id, name: name || id, ...(contextWindow ? { contextWindow } : {}) })
    }
    models.sort((a, b) => a.id.localeCompare(b.id))
    const capped = models.slice(0, 200)
    return { ok: true, provider: providerId, models: capped, discovered: true, count: capped.length }
  } catch (e: any) {
    if (e?.name === 'AbortError') {
      return { ok: false, provider: providerId, models: [], discovered: false, count: 0, error: '请求超时（15s）——请检查 Base URL 是否可达' }
    }
    return { ok: false, provider: providerId, models: [], discovered: false, count: 0, error: e instanceof Error ? e.message : String(e) }
  } finally {
    clearTimeout(timer)
  }
}
