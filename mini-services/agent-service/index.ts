// index.ts — Bun.serve 路由入口（端口 3002，路径前缀 /api/agent）
import {
  createSession, getSessionRow, mapSessionFull, listSessionSummaries, deleteSession,
  updateSessionFields, listMessages, listNodes, listEdges, listQuestions, getPlan,
  listActivity, listActivityPage, insertNode, insertEdge, insertEdgesBatch, deleteEdge, insertMessage, insertActivity,
  setNodePositions, updateNode, deleteNode, batchUpdateNodes, getBudget, saveBudget,
  computeStats, touchSession, getDirections, listExplorations, listTaskRecords, updateExperimentMatrixRow, importSessionSnapshot,
  mergeNodes, mergeNodeGroups, searchCrossSessionNodes, importNodesFromSessions, buildGlobalEntityIndex,
  getNarrativeSnapshot,
  NODE_KINDS, EDGE_RELATIONS, EXPERIMENT_VERIFY_STATUSES,
  type GlobalEntityCategory,
} from './src/db'
import { broadcast, makeSseResponse } from './src/emitter'
import { AgentRuntime, stateSnapshot, sweepPendingFinals } from './src/runtime'
import { seedDemoSession } from './src/seed'
import { generateDirections, directionsRunning } from './src/directions'
import { refreshNarrativeOnly, narrativeRefreshing } from './src/narrative-refresh'
import { scanRecentLiterature } from './src/literature-watch'
import { runBoardHealthCheck, applyBoardHealthFixes } from './src/board-health'
import { parseLocalFileToCandidates } from './src/local-import'
import { generateExplorePlan, submitExploreFeedback, regenerateExplorePlan, exploreJobOf } from './src/explore'
import { getSessionLang, setSessionLang, normLang, noticeFor } from './src/lang'
import { sleep, clamp } from './src/util'
import {
  PROVIDER_CATALOG,
  getLlmSettings,
  saveLlmSettings,
  maskedSettings,
  type LlmSettings,
} from './src/llm-config'
import { testLlmConnection, listRemoteModels } from './src/llm'
import { testWebSearchConnection } from './src/tools'

const PORT = Number(process.env.AGENT_PORT || 3002)
const VERSION = '1.0.0'
const startedAt = Date.now()

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  })

// ---- 防静默崩溃：Bun 对 unhandled rejection 默认退出进程，全部接管并记日志 ----
process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err)
})
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err)
})

const errJson = (message: string, status: number) => json({ error: message }, status)

async function readBody(request: Request): Promise<any> {
  try {
    return await request.json()
  } catch {
    return {}
  }
}

// ---------- GET /api/agent/sessions/:id 完整数据 ----------
function sessionFullPayload(id: string) {
  const row = getSessionRow(id)
  if (!row) return null
  const budget = getBudget(id)
  const elapsedMs = budget.startedAt ? Date.now() - budget.startedAt : budget.elapsedMs
  const stats = computeStats(id, { ...budget, elapsedMs })
  return {
    session: mapSessionFull(row),
    messages: listMessages(id),
    nodes: listNodes(id),
    edges: listEdges(id),
    narrative: row.narrative || '',
    narrativeSnapshot: getNarrativeSnapshot(id),
    questions: listQuestions(id),
    plan: getPlan(id),
    // Task 30 P1-①：跨轮任务历史（前轮已完成任务不再随 savePlan 覆盖丢失）
    taskHistory: listTaskRecords(id),
    directions: getDirections(id),
    explorations: listExplorations(id),
    stats,
    activity: listActivity(id, 240),
    // Task 29 P1-③：初始加载只携带尾部 240 条，hasMore 供前端「加载更早」按钮判定
    activityMore: listActivityPage(id, null, 1).total > 240,
  }
}

// ---------- chat 语义（§3） ----------
async function handleChat(id: string, request: Request) {
  const row = getSessionRow(id)
  if (!row) return errJson('session not found', 404)
  const body = await readBody(request)
  const text = String(body.text || '').trim()
  if (!text) return errJson('缺少 text', 400)
  if (body.lang) setSessionLang(id, normLang(body.lang))

  const runtime = AgentRuntime.get(id)

  // 1) awaiting_user：用户回复即答案 → 注入并恢复
  if (row.phase === 'awaiting_user') {
    const injected = runtime.injectUserAnswer(text)
    if (injected) {
      const msg = insertMessage(id, { role: 'user', kind: 'chat', content: text })
      broadcast(id, 'message', msg)
      return json({ ok: true, mode: 'queued' })
    }
    // P1 修复：runtime 不在等待（服务重启后 DB 残留 awaiting_user）→ 复位为访谈态走下方链路，
    // 不再重复插 steer 消息（旧逻辑同一句话先插 chat 再插 steer，聊天窗出现两条且 phase 永久卡死）
    updateSessionFields(id, { phase: 'interview', status: 'idle' })
    broadcast(id, 'phase', { phase: 'interview', status: 'idle' })
  }

  // 2) 调查类 phase：steer 入队
  if (row.phase === 'planning' || row.phase === 'investigating' || row.phase === 'synthesizing') {
    insertMessage(id, { role: 'user', kind: 'steer', content: text })
    runtime.steeringQueue.push(text)
    const notice = insertMessage(id, {
      role: 'system',
      kind: 'notice',
      content: noticeFor(getSessionLang(id), 'steerQueued'),
    })
    broadcast(id, 'message', notice)
    touchSession(id)
    return json({ ok: true, mode: 'steer' })
  }

  // 3) interview / idle / done：访谈链路（互斥）
  if (runtime.interviewLocked) return errJson('agent_busy', 409)
  // LLM 访谈耗时较长 → 后台执行，立即返回（结果经 SSE 推送）
  void runtime.interviewTurn(text).catch((e) => {
    console.error('[interviewTurn]', e)
    try {
      const errMsg = insertMessage(id, { role: 'assistant', kind: 'notice', content: noticeFor(getSessionLang(id), 'interviewerUnavailable') })
      broadcast(id, 'message', errMsg)
    } catch { /* ignore */ }
  })
  return json({ ok: true, mode: 'interview' })
}

// ---------- research ----------
async function handleResearch(id: string, request: Request) {
  const row = getSessionRow(id)
  if (!row) return errJson('session not found', 404)
  const body = await readBody(request)
  if (body.lang) setSessionLang(id, normLang(body.lang))
  const focus = body.focus ? String(body.focus).trim().slice(0, 500) : undefined
  // Task 27：默认预算 40/15 → 48/20（与 AUTO_START_BUDGET / 前端标准档对齐——时间取代步数成为瓶颈）
  const maxSteps = clamp(Math.round(Number(body.maxSteps) || 48), 1, 200)
  const maxMinutes = clamp(Math.round(Number(body.maxMinutes) || 20), 1, 240)

  const existing = AgentRuntime.find(id)
  if (existing?.running && !existing.isPaused()) return errJson('agent_busy', 409)

  // 已暂停的旧循环 → stop 收尾后自动开启新一轮（异步，不阻塞响应）
  void (async () => {
    try {
      if (existing?.running) {
        existing.stop()
        for (let i = 0; i < 600 && existing.running; i++) await sleep(200)
      }
      const rt = AgentRuntime.get(id)
      if (rt.running) {
        for (let i = 0; i < 600 && rt.running; i++) await sleep(200)
      }
      // P2 修复：120s 后旧循环仍未收尾（如超长综合叠 429 退避）→ 向前端报错而非静默丢弃
      if (rt.running) {
        const lang = getSessionLang(id)
        broadcast(id, 'error', {
          message: lang === 'en'
            ? 'The previous run is still wrapping up — please try starting again in a minute.'
            : '上一轮研究仍在收尾，请稍候一分钟再启动。',
        })
        return
      }
      console.log(`[research] session=${id} focus=${focus || '(auto)'} maxSteps=${maxSteps} maxMinutes=${maxMinutes}`)
      await rt.start(focus, maxSteps, maxMinutes)
    } catch (e) {
      console.error('[research-start]', e)
    }
  })()

  return json({ ok: true })
}

// ---------- control ----------
function handleControl(id: string, body: any) {
  const action = String(body.action || '')
  const rt = AgentRuntime.find(id)
  switch (action) {
    case 'pause':
      rt?.pause()
      return json({ ok: true })
    case 'resume': {
      if (rt?.running && rt.isPaused()) {
        rt.resume()
        return json({ ok: true })
      }
      if (rt?.running && !rt.isPaused()) return errJson('agent_not_paused', 400)
      // runtime 已丢失（进程重启/热重载）但 DB 仍是 paused → 等效于再次启动调查（planner 续查已有证据墙）
      const row = getSessionRow(id)
      if (row && (row.status === 'paused' || row.status === 'interrupted')) {
        const b = getBudget(id)
        console.log(`[control] resume-as-restart session=${id}`)
        void AgentRuntime.get(id).start(undefined, b.maxSteps, b.maxMinutes)
        return json({ ok: true, mode: 'restarted' })
      }
      return errJson('agent_not_paused', 400)
    }
    case 'stop':
      rt?.stop()
      return json({ ok: true })
    default:
      return errJson('未知 action（合法值: pause/resume/stop）', 400)
  }
}

// ---------- 路由 ----------
const server = Bun.serve({
  port: PORT,
  // SSE 长连接：默认 idleTimeout(10s) 会掐断 15s 心跳间隔的空闲流，放宽到 60s
  idleTimeout: 60,
  async fetch(request) {
    const url = new URL(request.url)
    const path = url.pathname
    const method = request.method

    // --- 健康检查 ---
    if (method === 'GET' && path === '/api/agent/health') {
      return json({ ok: true, version: VERSION, uptimeSec: Math.round((Date.now() - startedAt) / 1000) })
    }

    // --- LLM 配置（Task 11） ---
    if (path === '/api/agent/llm-config') {
      if (method === 'GET') {
        return json({ settings: maskedSettings(getLlmSettings()), catalog: PROVIDER_CATALOG })
      }
      if (method === 'PUT') {
        const body = await readBody(request)
        const patch: Partial<LlmSettings> = {}
        if (typeof body.providerId === 'string' && body.providerId) patch.providerId = body.providerId
        if (typeof body.model === 'string') patch.model = body.model.trim()
        // apiKey：空串 = 不变；仅显式提供时覆盖
        if (typeof body.apiKey === 'string' && body.apiKey.trim()) patch.apiKey = body.apiKey.trim()
        if (body.clearApiKey === true) patch.apiKey = ''
        if (typeof body.baseUrlOverride === 'string') patch.baseUrlOverride = body.baseUrlOverride.trim()
        if (body.temperature === null || body.temperature === undefined) {
          if ('temperature' in body) patch.temperature = null
        } else {
          const t = Number(body.temperature)
          if (!Number.isNaN(t)) patch.temperature = clamp(t, 0, 2)
        }
        if (body.thinking && typeof body.thinking === 'object') {
          const th: Partial<Record<string, boolean>> = {}
          for (const face of ['interviewer', 'planner', 'investigator', 'synthesizer'] as const) {
            if (typeof body.thinking[face] === 'boolean') th[face] = body.thinking[face]
          }
          patch.thinking = th as LlmSettings['thinking']
        }
        if (body.faceModels && typeof body.faceModels === 'object') {
          const fm: Partial<Record<'interviewer' | 'planner' | 'investigator' | 'synthesizer', string>> = {}
          for (const face of ['interviewer', 'planner', 'investigator', 'synthesizer'] as const) {
            if (typeof body.faceModels[face] === 'string') fm[face] = body.faceModels[face].trim()
          }
          patch.faceModels = fm
        }
        if (body.webSearch && typeof body.webSearch === 'object') {
          const curWs = getLlmSettings().webSearch
          const ws = { ...curWs }
          if (['auto', 'tavily', 'brave', 'zai'].includes(String(body.webSearch.provider))) {
            ws.provider = body.webSearch.provider
          }
          if (typeof body.webSearch.tavilyApiKey === 'string' && body.webSearch.tavilyApiKey.trim()) {
            ws.tavilyApiKey = body.webSearch.tavilyApiKey.trim()
          }
          if (body.webSearch.clearTavilyApiKey === true) ws.tavilyApiKey = ''
          if (typeof body.webSearch.braveApiKey === 'string' && body.webSearch.braveApiKey.trim()) {
            ws.braveApiKey = body.webSearch.braveApiKey.trim()
          }
          if (body.webSearch.clearBraveApiKey === true) ws.braveApiKey = ''
          patch.webSearch = ws
        }
        const saved = saveLlmSettings(patch)
        return json({ ok: true, settings: maskedSettings(saved) })
      }
      return errJson('method not allowed', 405)
    }

    if (path === '/api/agent/llm-config/test' && method === 'POST') {
      const result = await testLlmConnection()
      return json(result)
    }

    if (path === '/api/agent/llm-config/test-web-search' && method === 'POST') {
      const result = await testWebSearchConnection()
      return json(result)
    }

    // --- 远端模型列表发现（Task 12）：填 Key 后自动拉取 /models ---
    if (path === '/api/agent/llm-config/models' && method === 'POST') {
      const body = await readBody(request)
      const result = await listRemoteModels({
        providerId: typeof body.providerId === 'string' ? body.providerId : undefined,
        apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
        baseUrlOverride: typeof body.baseUrlOverride === 'string' ? body.baseUrlOverride : undefined,
      })
      return json(result)
    }

    // --- /api/agent/sessions 集合 ---
    if (path === '/api/agent/sessions') {
      if (method === 'GET') {
        return json({ sessions: listSessionSummaries() })
      }
      if (method === 'POST') {
        const body = await readBody(request)
        if (body.demo === true) {
          const lang = normLang(body.lang)
          const sid = seedDemoSession(lang)
          console.log(`[seed] demo session created: ${sid} (lang=${lang})`)
          return json({
            session: mapSessionFull(getSessionRow(sid)!),
            nodes: listNodes(sid),
            edges: listEdges(sid),
            questions: listQuestions(sid),
            narrative: getSessionRow(sid)!.narrative,
          })
        }
        const lang = normLang(body.lang)
        const row = createSession(body.title ? String(body.title).slice(0, 80) : undefined, lang)
        return json({
          session: mapSessionFull(row),
          nodes: [],
          edges: [],
          questions: [],
          narrative: '',
        })
      }
      return errJson('method not allowed', 405)
    }

    // --- /api/agent/sessions/import（P2：导入案件 JSON 快照） ---
    if (path === '/api/agent/sessions/import' && method === 'POST') {
      const body = await readBody(request)
      if (!body || typeof body !== 'object') return errJson('无效的案件快照 JSON', 400)
      const imported = importSessionSnapshot(body)
      console.log(`[import] session imported: ${imported.id} (${imported.title})`)
      return json({
        session: mapSessionFull(imported),
        nodes: listNodes(imported.id),
        edges: listEdges(imported.id),
        questions: listQuestions(imported.id),
        narrative: imported.narrative,
      })
    }

    // --- /api/agent/knowledge/search（跨会话证据库搜索） ---
    if (path === '/api/agent/knowledge/search' && method === 'GET') {
      const q = url.searchParams.get('q') || ''
      const excludeSessionId = url.searchParams.get('excludeSessionId') || undefined
      const starredOnly = url.searchParams.get('starred') === '1' || url.searchParams.get('starred') === 'true'
      const minConfRaw = url.searchParams.get('minConfidence')
      const minConfidence = minConfRaw ? Number(minConfRaw) : undefined
      const kind = url.searchParams.get('kind') || undefined
      const limitRaw = url.searchParams.get('limit')
      const limit = limitRaw ? Number(limitRaw) : 40
      const items = searchCrossSessionNodes({
        excludeSessionId,
        query: q,
        starredOnly,
        minConfidence: Number.isFinite(minConfidence) ? minConfidence : undefined,
        kind,
        limit,
      })
      return json({ items })
    }

    // --- /api/agent/knowledge/index（跨案卷全局实体与文献聚合索引） ---
    if (path === '/api/agent/knowledge/index' && method === 'GET') {
      const q = url.searchParams.get('q') || ''
      const catRaw = url.searchParams.get('category') || ''
      const validCats: GlobalEntityCategory[] = ['structure', 'protein', 'literature', 'clinical']
      const category = validCats.includes(catRaw as GlobalEntityCategory)
        ? (catRaw as GlobalEntityCategory)
        : undefined
      const multiSessionOnly =
        url.searchParams.get('multiSessionOnly') === '1' ||
        url.searchParams.get('multiSessionOnly') === 'true'
      const limitRaw = url.searchParams.get('limit')
      const limit = limitRaw ? Number(limitRaw) : 200
      const result = buildGlobalEntityIndex({
        query: q,
        category,
        multiSessionOnly,
        limit,
      })
      return json(result)
    }

    // --- /api/agent/sessions/:id/narrative/refresh（仅刷新案情综述，不重跑检索） ---
    const narrativeRefreshMatch = path.match(/^\/api\/agent\/sessions\/([^/]+)\/narrative\/refresh$/)
    if (narrativeRefreshMatch && method === 'POST') {
      const id = narrativeRefreshMatch[1]
      const row = getSessionRow(id)
      if (!row) return errJson('session not found', 404)
      if (row.status === 'running' || row.status === 'thinking') {
        return errJson('Agent 正在运行中，请先等待本轮完成或暂停后再刷新报告', 409)
      }
      if (narrativeRefreshing(id)) {
        return errJson('报告正在刷新中，请稍候', 409)
      }
      try {
        const result = await refreshNarrativeOnly(id)
        return json({ ok: true, ...result })
      } catch (e) {
        return errJson(e instanceof Error ? e.message : String(e), 400)
      }
    }

    // --- /api/agent/sessions/:id/watch（案卷一键追新：近 N 天 PubMed + bioRxiv 增量文献扫描） ---
    const watchMatch = path.match(/^\/api\/agent\/sessions\/([^/]+)\/watch$/)
    if (watchMatch && method === 'POST') {
      const id = watchMatch[1]
      const row = getSessionRow(id)
      if (!row) return errJson('session not found', 404)
      const body = await readBody(request)
      try {
        const result = await scanRecentLiterature(id, {
          query: typeof body.query === 'string' ? body.query : undefined,
          days: typeof body.days === 'number' ? body.days : undefined,
          maxPerSource: typeof body.maxPerSource === 'number' ? body.maxPerSource : undefined,
          includePubmed: typeof body.includePubmed === 'boolean' ? body.includePubmed : undefined,
          includeBiorxiv: typeof body.includeBiorxiv === 'boolean' ? body.includeBiorxiv : undefined,
        })
        return json(result)
      } catch (e) {
        return errJson(e instanceof Error ? e.message : String(e), 500)
      }
    }

    // --- /api/agent/sessions/:id/health-check（证据墙一键体检） ---
    const healthCheckMatch = path.match(/^\/api\/agent\/sessions\/([^/]+)\/health-check$/)
    if (healthCheckMatch && method === 'POST') {
      const id = healthCheckMatch[1]
      const row = getSessionRow(id)
      if (!row) return errJson('session not found', 404)
      const body = await readBody(request)
      try {
        const report = await runBoardHealthCheck(id, {
          checkRemote: typeof body.checkRemote === 'boolean' ? body.checkRemote : true,
        })
        return json(report)
      } catch (e) {
        return errJson(e instanceof Error ? e.message : String(e), 500)
      }
    }

    // --- /api/agent/sessions/:id/health-fix（证据墙一键修复） ---
    const healthFixMatch = path.match(/^\/api\/agent\/sessions\/([^/]+)\/health-fix$/)
    if (healthFixMatch && method === 'POST') {
      const id = healthFixMatch[1]
      const row = getSessionRow(id)
      if (!row) return errJson('session not found', 404)
      const body = await readBody(request)
      const result = applyBoardHealthFixes(id, {
        enrichments: Array.isArray(body.enrichments) ? body.enrichments : undefined,
        markRetractedNodeIds: Array.isArray(body.markRetractedNodeIds) ? body.markRetractedNodeIds : undefined,
        removeEdgeIds: Array.isArray(body.removeEdgeIds) ? body.removeEdgeIds : undefined,
      })
      for (const node of result.updatedNodes) {
        broadcast(id, 'node_updated', { node })
      }
      for (const edgeId of result.removedEdgeIds) {
        broadcast(id, 'edge_deleted', { id: edgeId })
      }
      if (result.updatedNodes.length > 0 || result.removedEdgeIds.length > 0) {
        touchSession(id)
      }
      return json({
        ok: true,
        updatedCount: result.updatedNodes.length,
        removedEdgeCount: result.removedEdgeIds.length,
        updatedNodes: result.updatedNodes,
        removedEdgeIds: result.removedEdgeIds,
      })
    }

    // --- /api/agent/sessions/:id/local-import/parse（本地 PDF / CSV / TSV 实验数据解析） ---
    const localImportMatch = path.match(/^\/api\/agent\/sessions\/([^/]+)\/local-import\/parse$/)
    if (localImportMatch && method === 'POST') {
      const id = localImportMatch[1]
      const row = getSessionRow(id)
      if (!row) return errJson('session not found', 404)
      try {
        const ct = (request.headers.get('content-type') || '').toLowerCase()
        if (ct.includes('multipart/form-data')) {
          const form = await request.formData()
          const file = form.get('file')
          if (!file || !(file instanceof File)) return errJson('缺少上传文件 (file)', 400)
          const useLlmRaw = form.get('useLlm')
          const useLlm = useLlmRaw == null ? true : String(useLlmRaw) !== 'false' && String(useLlmRaw) !== '0'
          const maxCardsRaw = Number(form.get('maxCards') || 6)
          const bytes = new Uint8Array(await file.arrayBuffer())
          const parsed = await parseLocalFileToCandidates(id, {
            filename: file.name,
            bytes,
            useLlm,
            maxCards: Number.isFinite(maxCardsRaw) ? maxCardsRaw : 6,
          })
          return json(parsed)
        }
        const body = await readBody(request)
        const filename = String(body.filename || 'upload.txt')
        const bytes = typeof body.contentBase64 === 'string'
          ? new Uint8Array(Buffer.from(body.contentBase64, 'base64'))
          : new Uint8Array(Buffer.from(String(body.textContent || ''), 'utf8'))
        const parsed = await parseLocalFileToCandidates(id, {
          filename,
          bytes,
          useLlm: typeof body.useLlm === 'boolean' ? body.useLlm : true,
          maxCards: typeof body.maxCards === 'number' ? body.maxCards : 6,
        })
        return json(parsed)
      } catch (e) {
        return errJson(e instanceof Error ? e.message : String(e), 400)
      }
    }

    // --- /api/agent/sessions/:id/stream（SSE） ---
    const streamMatch = path.match(/^\/api\/agent\/sessions\/([^/]+)\/stream$/)
    if (streamMatch && method === 'GET') {
      const id = streamMatch[1]
      const row = getSessionRow(id)
      if (!row) return errJson('session not found', 404)
      return makeSseResponse(request, id, row.phase, row.status)
    }

    // --- /api/agent/sessions/:id/activity（Task 29 P1-③：活动日志分页，向更早翻页） ---
    const actMatch = path.match(/^\/api\/agent\/sessions\/([^/]+)\/activity$/)
    if (actMatch && method === 'GET') {
      const id = actMatch[1]
      if (!getSessionRow(id)) return errJson('session not found', 404)
      const beforeRaw = Number(url.searchParams.get('before'))
      const before = Number.isFinite(beforeRaw) && beforeRaw > 0 ? beforeRaw : null
      const limitRaw = Number(url.searchParams.get('limit'))
      const limit = Number.isFinite(limitRaw) ? clamp(Math.round(limitRaw), 1, 500) : 100
      return json(listActivityPage(id, before, limit))
    }

    // --- /api/agent/sessions/:id 子操作 ---
    const subMatch = path.match(/^\/api\/agent\/sessions\/([^/]+)(?:\/(chat|research|control|notes|layout|star|directions|explorations|resynthesize|finalize|merge|merge-batch|extend|edges|import-nodes))?$/)
    if (subMatch) {
      const id = subMatch[1]
      const action = subMatch[2]
      const row = getSessionRow(id)
      if (!row) return errJson('session not found', 404)

      if (!action) {
        if (method === 'GET') {
          const payload = sessionFullPayload(id)
          return payload ? json(payload) : errJson('session not found', 404)
        }
        if (method === 'PATCH') {
          const body = await readBody(request)
          const title = String(body.title || '').trim()
          if (!title) return errJson('缺少 title', 400)
          updateSessionFields(id, { title: title.slice(0, 80) })
          return json({ ok: true })
        }
        if (method === 'DELETE') {
          // P2 修复：stop + 从 runtimes Map 移除（Map 只增不减会造成长驻进程内存缓慢增长；
          // 旧实例异步收尾时对已删会话的孤儿写入无外键约束、无订阅者，无副作用）
          AgentRuntime.dispose(id)
          deleteSession(id)
          console.log(`[session] deleted: ${id}`)
          return json({ ok: true })
        }
        return errJson('method not allowed', 405)
      }

      if (action === 'chat' && method === 'POST') return handleChat(id, request)
      if (action === 'research' && method === 'POST') return handleResearch(id, request)

      // 深研方向：异步生成（结果经 SSE directions 事件推送）
      if (action === 'directions') {
        if (method === 'POST') {
          const body = await readBody(request)
          if (body.lang) setSessionLang(id, normLang(body.lang))
          const r = await generateDirections(id)
          if (!r.ok) {
            const status = r.error === 'directions_busy' ? 409 : r.error === 'session not found' ? 404 : 400
            return errJson(r.error ?? 'failed', status)
          }
          return json({ ok: true, running: directionsRunning(id) })
        }
        if (method === 'GET') {
          return json({ directions: getDirections(id), running: directionsRunning(id) })
        }
        if (method === 'PATCH') {
          const body = await readBody(request)
          const directionIndex = Number(body.directionIndex)
          const rowIndex = Number(body.rowIndex)
          if (!Number.isInteger(directionIndex) || directionIndex < 0 || !Number.isInteger(rowIndex) || rowIndex < 0) {
            return errJson('invalid directionIndex or rowIndex', 400)
          }
          const verifyStatus = typeof body.verifyStatus === 'string' && EXPERIMENT_VERIFY_STATUSES.includes(body.verifyStatus as any)
            ? (body.verifyStatus as (typeof EXPERIMENT_VERIFY_STATUSES)[number])
            : undefined
          const resultNote = typeof body.resultNote === 'string' ? body.resultNote : undefined
          const linkedNodeId = body.linkedNodeId === null
            ? null
            : typeof body.linkedNodeId === 'string'
              ? body.linkedNodeId
              : undefined
          const fallbackRows = Array.isArray(body.fallbackRows) ? body.fallbackRows : undefined
          const updated = updateExperimentMatrixRow(
            id,
            directionIndex,
            rowIndex,
            { verifyStatus, resultNote, linkedNodeId },
            fallbackRows
          )
          if (!updated) return errJson('direction or experiment row not found', 404)
          touchSession(id)
          broadcast(id, 'directions', updated)
          broadcast(id, 'state', stateSnapshot(id))
          return json({ ok: true, directions: updated })
        }
        return errJson('method not allowed', 405)
      }

      // 课题探索闭环：异步执行（结果经 SSE explore 事件推送；反馈还会广播 state 快照重整证据墙）
      if (action === 'explorations') {
        if (method === 'GET') {
          return json({ explorations: listExplorations(id), running: exploreJobOf(id) })
        }
        if (method === 'POST') {
          const body = await readBody(request)
          if (body.lang) setSessionLang(id, normLang(body.lang))
          const nodeId = String(body.nodeId || '')
          if (!nodeId) return errJson('缺少 nodeId', 400)
          const act = String(body.action || 'plan')
          let r: { ok: boolean; error?: string }
          if (act === 'plan') r = await generateExplorePlan(id, nodeId)
          else if (act === 'feedback') r = await submitExploreFeedback(id, nodeId, String(body.text || ''))
          else if (act === 'regenerate') r = await regenerateExplorePlan(id, nodeId)
          else return errJson('未知 action（合法值: plan/feedback/regenerate）', 400)
          if (!r.ok) {
            const status = r.error === 'explore_busy' ? 409 : r.error === 'session not found' ? 404 : 400
            return errJson(r.error ?? 'failed', status)
          }
          return json({ ok: true, running: exploreJobOf(id) })
        }
        return errJson('method not allowed', 405)
      }

      // 重综合（Task 20）：证据墙变化后不重跑研究，仅重新生成综述；异步执行，结果经 SSE state/message 推送
      if (action === 'resynthesize' && method === 'POST') {
        const body = await readBody(request)
        if (body.lang) setSessionLang(id, normLang(body.lang))
        const existing = AgentRuntime.find(id)
        if (existing?.running) return errJson('agent_busy', 409)
        if (listNodes(id).length === 0) return errJson('no_evidence', 400)
        void AgentRuntime.get(id).resynthesize()
        return json({ ok: true })
      }

      // 补收官（Task 23 延迟收官）：最终综合曾因配额/服务受限丢失 → 手动重试；
      // 不要求 pending_final 已设置（也允许用户主动重生成最终综述），异步执行，结果经 SSE 推送
      if (action === 'finalize' && method === 'POST') {
        const body = await readBody(request)
        if (body.lang) setSessionLang(id, normLang(body.lang))
        const existing = AgentRuntime.find(id)
        if (existing?.running) return errJson('agent_busy', 409)
        if (listNodes(id).length === 0) return errJson('no_evidence', 400)
        insertActivity(id, { type: 'notice', summary: noticeFor(getSessionLang(id), 'finalizeManualStart') })
        void AgentRuntime.get(id).finalizeNow().catch((e) => console.error('[manual-finalize]', id, e))
        return json({ ok: true })
      }

      if (action === 'control' && method === 'POST') {
        const body = await readBody(request)
        return handleControl(id, body)
      }

      if (action === 'notes' && method === 'POST') {
        const body = await readBody(request)
        const kind = String(body.kind || 'evidence')
        if (!NODE_KINDS.includes(kind as any)) return errJson(`非法 kind（合法值: ${NODE_KINDS.join('/')})`, 400)
        const title = String(body.title || '').trim()
        if (!title) return errJson('缺少 title', 400)
        const content = String(body.content || '').trim()
        const detail = typeof body.detail === 'string' && body.detail.trim() ? body.detail.trim() : null
        const sourceRef = typeof body.sourceRef === 'string' && body.sourceRef.trim() ? body.sourceRef.trim() : null
        const confidence = typeof body.confidence === 'number' && Number.isFinite(body.confidence) ? clamp(body.confidence, 0, 1) : null
        const status = ['new', 'strong', 'weak', 'contradicted'].includes(String(body.status)) ? body.status : 'new'
        const node = insertNode(id, {
          kind: kind as any,
          title,
          content,
          detail,
          sourceRef,
          sourceUrl: body.sourceUrl ? String(body.sourceUrl) : null,
          confidence,
          status,
          tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
          pinnedBy: 'user',
        })
        // 可选：新建卡片时同步建立一条关系边
        let createdEdge = null
        if (typeof body.linkToNodeId === 'string' && body.linkToNodeId.trim()) {
          const targetId = body.linkToNodeId.trim()
          const rel = EDGE_RELATIONS.includes(body.linkRelation) ? body.linkRelation : 'relates'
          if (targetId !== node.id && listNodes(id).some((n) => n.id === targetId)) {
            createdEdge = insertEdge(id, node.id, targetId, rel, typeof body.linkLabel === 'string' ? body.linkLabel.trim() || null : null)
          }
        }
        // 同步写入 steer 消息供 Agent 后续读取
        const refNote = sourceRef ? ` [${sourceRef}]` : ''
        const msg = insertMessage(id, {
          role: 'user',
          kind: 'steer',
          content: `${noticeFor(getSessionLang(id), 'userNotePrefix')}${title}${refNote}: ${content}`,
        })
        broadcast(id, 'message', msg)
        broadcast(id, 'state', stateSnapshot(id))
        console.log(`[notes] user note added: ${node.id} (${kind})`)
        return json({ node, edge: createdEdge })
      }

      if (action === 'merge' && method === 'POST') {
        const body = await readBody(request)
        const nodeIds = Array.isArray(body.nodeIds) ? body.nodeIds.map(String) : []
        const primaryId = typeof body.primaryId === 'string' && body.primaryId ? body.primaryId : undefined
        if (nodeIds.length < 2) return errJson('至少需要 2 个节点才能合并', 400)
        const result = mergeNodes(id, nodeIds, primaryId)
        if (!result) return errJson('未找到足够的有效节点进行合并', 404)
        broadcast(id, 'state', stateSnapshot(id))
        console.log(`[merge] merged ${nodeIds.length} nodes into ${result.mergedNode.id}`)
        return json({ ok: true, ...result })
      }

      if (action === 'merge-batch' && method === 'POST') {
        const body = await readBody(request)
        const groups = Array.isArray(body.groups) ? body.groups : []
        if (!groups.length) return errJson('缺少可合并的分组', 400)
        const result = mergeNodeGroups(id, groups)
        broadcast(id, 'state', stateSnapshot(id))
        console.log(`[merge-batch] session=${id} groups=${result.mergedGroups} removed=${result.totalRemoved}`)
        return json({ ok: true, ...result })
      }

      if (action === 'extend' && method === 'POST') {
        const body = await readBody(request)
        const addSteps = clamp(Math.round(Number(body.addSteps) || 20), 5, 120)
        const addMinutes = clamp(Math.round(Number(body.addMinutes) || 10), 2, 120)
        const focus = body.focus ? String(body.focus).trim().slice(0, 1200) : undefined
        const strategy = body.strategy === 'critic' ? 'critic' : 'deep_dive'
        const existing = AgentRuntime.find(id)

        if (existing?.running) {
          const b = getBudget(id)
          b.maxSteps = clamp((b.maxSteps || 40) + addSteps, 1, 400)
          b.maxMinutes = clamp((b.maxMinutes || 15) + addMinutes, 1, 360)
          saveBudget(id, b)
          if (focus) {
            const prefix = strategy === 'critic' ? '【红队质疑复核】' : '【定向深挖聚焦】'
            const steerMsg = insertMessage(id, {
              role: 'user',
              kind: 'steer',
              content: `${prefix}${focus}`,
            })
            existing.steeringQueue.push(focus)
            broadcast(id, 'message', steerMsg)
          }
          insertActivity(id, {
            type: 'notice',
            summary:
              strategy === 'critic'
                ? `用户发起红队质疑复核：+${addSteps} 步 / +${addMinutes} 分钟（新上限 ${b.maxSteps} 步 / ${b.maxMinutes} 分钟）· 已注入反证检索指令`
                : `用户追加预算：+${addSteps} 步 / +${addMinutes} 分钟（新上限 ${b.maxSteps} 步 / ${b.maxMinutes} 分钟）${focus ? ' · 已注入定向深挖指令' : ''}`,
            ok: true,
          })
          broadcast(id, 'state', stateSnapshot(id))
          return json({ ok: true, mode: 'extended_live', strategy, maxSteps: b.maxSteps, maxMinutes: b.maxMinutes })
        }

        const notice = insertMessage(id, {
          role: 'system',
          kind: 'notice',
          content:
            strategy === 'critic'
              ? `已追加预算（+${addSteps} 步 / +${addMinutes} 分钟），将围绕选定卡片启动「红队质疑复核」，专门检索反面证据、阴性结果与方法学局限。`
              : focus
                ? `已追加预算（+${addSteps} 步 / +${addMinutes} 分钟），将围绕指定卡片展开定向深挖。`
                : `已追加预算（+${addSteps} 步 / +${addMinutes} 分钟），基于当前证据墙继续推进下一轮调查。`,
        })
        broadcast(id, 'message', notice)
        const rt = AgentRuntime.get(id)
        void rt.start(focus, addSteps, addMinutes).catch((e) => {
          console.error('[extend-start]', e)
        })
        console.log(`[extend] restarted session=${id} strategy=${strategy} addSteps=${addSteps} addMinutes=${addMinutes}`)
        return json({ ok: true, mode: 'restarted', strategy, addSteps, addMinutes })
      }

      if (action === 'edges' && method === 'POST') {
        const body = await readBody(request)
        const source = String(body.source || '').trim()
        const target = String(body.target || '').trim()
        const relation = String(body.relation || 'relates')
        const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 40) : null
        if (!source || !target || source === target) return errJson('source 与 target 必须为不同卡片', 400)
        if (!EDGE_RELATIONS.includes(relation as any)) return errJson(`非法关系类型（合法值: ${EDGE_RELATIONS.join('/')}）`, 400)
        const all = listNodes(id)
        const srcNode = all.find((n) => n.id === source)
        const tgtNode = all.find((n) => n.id === target)
        if (!srcNode || !tgtNode) return errJson('指定的卡片不存在', 404)
        const edge = insertEdge(id, source, target, relation as any, label)
        if (!edge) return errJson('该关系边已存在', 409)
        insertActivity(id, { type: 'notice', summary: `用户建立关系：「${srcNode.title}」--${relation}--> 「${tgtNode.title}」` })
        touchSession(id)
        broadcast(id, 'state', stateSnapshot(id))
        return json({ ok: true, edge })
      }

      if (action === 'import-nodes' && method === 'POST') {
        const body = await readBody(request)
        const nodeIds = Array.isArray(body.nodeIds) ? body.nodeIds.map(String) : []
        if (!nodeIds.length) return errJson('请选择至少 1 张要引入的卡片', 400)
        const { imported, steerMessage } = importNodesFromSessions(id, nodeIds)
        if (steerMessage) broadcast(id, 'message', steerMessage)
        broadcast(id, 'state', stateSnapshot(id))
        console.log(`[import-nodes] session=${id} imported=${imported.length}`)
        return json({ ok: true, imported, count: imported.length })
      }

      if (action === 'layout' && method === 'POST') {
        const body = await readBody(request)
        const positions = Array.isArray(body.positions) ? body.positions : []
        setNodePositions(
          id,
          positions
            .filter((p: any) => p && p.id && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
            .map((p: any) => ({ id: String(p.id), x: Number(p.x), y: Number(p.y) }))
        )
        return json({ ok: true })
      }

      if (action === 'star' && method === 'POST') {
        const body = await readBody(request)
        const nodeId = String(body.nodeId || '')
        if (!nodeId) return errJson('缺少 nodeId', 400)
        updateNode(id, nodeId, { starred: !!body.starred })
        broadcast(id, 'state', stateSnapshot(id))
        return json({ ok: true })
      }

      return errJson('method not allowed', 405)
    }

    // --- /api/agent/sessions/:id/nodes/batch（多选批量删除/收藏/打标签） ---
    const batchNodesMatch = path.match(/^\/api\/agent\/sessions\/([^/]+)\/nodes\/batch$/)
    if (batchNodesMatch) {
      const [, id] = batchNodesMatch
      const row = getSessionRow(id)
      if (!row) return errJson('session not found', 404)
      if (method !== 'POST') return errJson('method not allowed', 405)
      const body = await readBody(request)
      const nodeIds = Array.isArray(body.nodeIds) ? body.nodeIds.map(String).filter(Boolean) : []
      if (!nodeIds.length) return errJson('请选择至少 1 张卡片', 400)
      const action = String(body.action || '')
      let result: { affected: number }
      if (action === 'delete') {
        result = batchUpdateNodes(id, nodeIds, { action: 'delete' })
      } else if (action === 'star') {
        result = batchUpdateNodes(id, nodeIds, { action: 'star', starred: Boolean(body.starred) })
      } else if (action === 'add_tags') {
        const tags = Array.isArray(body.tags) ? body.tags.map(String).map((t: string) => t.trim()).filter(Boolean) : []
        if (!tags.length) return errJson('请提供至少 1 个标签', 400)
        result = batchUpdateNodes(id, nodeIds, { action: 'add_tags', tags })
      } else if (action === 'remove_tags') {
        const tags = Array.isArray(body.tags) ? body.tags.map(String).map((t: string) => t.trim()).filter(Boolean) : []
        if (!tags.length) return errJson('请提供至少 1 个要移除的标签', 400)
        result = batchUpdateNodes(id, nodeIds, { action: 'remove_tags', tags })
      } else if (action === 'rename_tag') {
        const fromTag = String(body.fromTag || '').trim()
        const toTag = String(body.toTag || '').trim()
        if (!fromTag || !toTag || fromTag === toTag) return errJson('请提供不同的原标签与新标签名称', 400)
        result = batchUpdateNodes(id, nodeIds, { action: 'rename_tag', fromTag, toTag })
      } else {
        return errJson('不支持的批量操作（合法值: delete/star/add_tags/remove_tags/rename_tag）', 400)
      }
      broadcast(id, 'state', stateSnapshot(id))
      console.log(`[nodes-batch] session=${id} action=${action} affected=${result.affected}`)
      return json({ ok: true, affected: result.affected })
    }

    // --- /api/agent/sessions/:id/nodes/:nodeId（P6：单卡编辑与删除） ---
    const nodeMatch = path.match(/^\/api\/agent\/sessions\/([^/]+)\/nodes\/([^/]+)$/)
    if (nodeMatch) {
      const [, id, nodeId] = nodeMatch
      const row = getSessionRow(id)
      if (!row) return errJson('session not found', 404)
      if (method === 'PATCH') {
        const body = await readBody(request)
        const patch: Record<string, any> = {}
        if (typeof body.title === 'string' && body.title.trim()) patch.title = body.title.trim()
        if (typeof body.content === 'string') patch.content = body.content.trim()
        if (typeof body.detail === 'string') patch.detail = body.detail.trim()
        if (['new', 'strong', 'weak', 'contradicted'].includes(String(body.status))) patch.status = body.status
        if (body.confidence === null) patch.confidence = null
        else if (typeof body.confidence === 'number' && Number.isFinite(body.confidence)) patch.confidence = clamp(body.confidence, 0, 1)
        if (Array.isArray(body.tags)) patch.tags = body.tags.map(String).map((t: string) => t.trim()).filter(Boolean).slice(0, 8)
        if (typeof body.starred === 'boolean') patch.starred = body.starred
        updateNode(id, nodeId, patch)
        broadcast(id, 'state', stateSnapshot(id))
        const updated = listNodes(id).find((n) => n.id === nodeId) ?? null
        return json({ ok: true, node: updated })
      }
      if (method === 'DELETE') {
        const ok = deleteNode(id, nodeId)
        if (!ok) return errJson('node not found', 404)
        broadcast(id, 'state', stateSnapshot(id))
        return json({ ok: true })
      }
      return errJson('method not allowed', 405)
    }

    // --- /api/agent/sessions/:id/edges/batch（多选批量建立关系边） ---
    const batchEdgesMatch = path.match(/^\/api\/agent\/sessions\/([^/]+)\/edges\/batch$/)
    if (batchEdgesMatch) {
      const [, id] = batchEdgesMatch
      const row = getSessionRow(id)
      if (!row) return errJson('session not found', 404)
      if (method !== 'POST') return errJson('method not allowed', 405)
      const body = await readBody(request)
      const rawEdges = Array.isArray(body.edges) ? body.edges : []
      if (!rawEdges.length) return errJson('请提供至少 1 条关系边', 400)
      if (rawEdges.length > 200) return errJson('单次最多批量建立 200 条关系边', 400)
      const normalized: { source: string; target: string; relation: any; label?: string | null }[] = []
      for (const e of rawEdges) {
        if (!e || typeof e !== 'object') continue
        const relation = String(e.relation || 'relates')
        if (!EDGE_RELATIONS.includes(relation as any)) {
          return errJson(`非法关系类型（合法值: ${EDGE_RELATIONS.join('/')}）`, 400)
        }
        normalized.push({
          source: String(e.source || '').trim(),
          target: String(e.target || '').trim(),
          relation,
          label: typeof e.label === 'string' ? e.label : null,
        })
      }
      const { created, skipped } = insertEdgesBatch(id, normalized)
      if (created.length > 0) {
        broadcast(id, 'state', stateSnapshot(id))
      }
      console.log(`[edges-batch] session=${id} created=${created.length} skipped=${skipped}`)
      return json({ ok: true, created, count: created.length, skipped })
    }

    // --- /api/agent/sessions/:id/edges/:edgeId（P7：手动删除关系边） ---
    const edgeMatch = path.match(/^\/api\/agent\/sessions\/([^/]+)\/edges\/([^/]+)$/)
    if (edgeMatch) {
      const [, id, edgeId] = edgeMatch
      const row = getSessionRow(id)
      if (!row) return errJson('session not found', 404)
      if (method === 'DELETE') {
        const ok = deleteEdge(id, edgeId)
        if (!ok) return errJson('edge not found', 404)
        broadcast(id, 'state', stateSnapshot(id))
        return json({ ok: true })
      }
      return errJson('method not allowed', 405)
    }

    return errJson('not found', 404)
  },
})

console.log(`[agent-service] listening on port ${PORT} (v${VERSION})`)
console.log(`[agent-service] db at ${process.cwd()}/data/serendip.db`)

// 每分钟打印运行中会话与 SSE 连接概况（写入 dev.log 便于观察）；顺带清理已无会话的死 runtime
// 注：bun --hot 局部热重载可能让 index.ts 拿到旧模块图的 AgentRuntime（缺新方法）→ 防御性包裹
// Task 31 P0 ②：interval 必须经 globalThis 注册并在重载时清掉上一图的 timer——
// 顶层代码每次热重载都会重跑，裸 setInterval 会线性累积（实测长驻进程攒了 ~47 个心跳，
// 各持旧模块图的 sweeper 同时补收官，酿成 429 重试风暴 + attempts 竞态冲破上限）
const HB_KEY = '__serendip_heartbeat_timer__'
const g = globalThis as unknown as Record<string, ReturnType<typeof setInterval> | undefined>
if (g[HB_KEY]) clearInterval(g[HB_KEY])
g[HB_KEY] = setInterval(() => {
  try {
    AgentRuntime.reapDead()
  } catch {
    /* 热重载后旧模块图无此方法，下次完整重启即恢复 */
  }
  // Task 23 延迟收官：扫描待补收官会话，到退避时间即自动重试（同样防热重载旧模块图）
  try {
    const fired = sweepPendingFinals()
    if (fired instanceof Promise) void fired.catch(() => {})
  } catch {
    /* 同上 */
  }
  const sessions = listSessionSummaries().filter((s) => s.status === 'running' || s.status === 'thinking' || s.status === 'awaiting_user')
  if (sessions.length) {
    console.log(`[heartbeat] active: ${sessions.map((s) => `${s.id.slice(0, 8)}(${s.phase}/${s.status})`).join(', ')}`)
  }
}, 60_000)
