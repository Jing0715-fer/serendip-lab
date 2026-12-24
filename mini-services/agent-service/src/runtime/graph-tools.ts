// runtime/graph-tools.ts — 证据墙图工具（add/link/update/note_gap/batch/read_artifact）、工具输出落盘与外部工具缓存调度
import { broadcast } from '../emitter'
import {
  findNodeByTitle,
  getBudget,
  getToolArtifact,
  getToolCache,
  insertActivity,
  insertEdge,
  insertNode,
  listNodes,
  saveBudget,
  saveToolArtifact,
  saveToolCache,
  updateNode,
  updateNodeContent,
  type EdgeRelation,
  type NodeKind,
} from '../db'
import {
  buildToolCacheKey,
  harvestSourcesFromToolOutput,
  verifySourceRef,
} from '../source-registry'
import { findExternalTool } from '../tools'
import { clamp, oneLine } from '../util'
import {
  EXTERNAL_TOOL_NAMES,
  GRAPH_TOOL_NAMES,
  OBS_INLINE_LIMIT,
  normalizeLevel,
  sanityCheckLevel,
} from './snapshot'

const NODE_KINDS = new Set<NodeKind>([
  'question',
  'hypothesis',
  'evidence',
  'insight',
  'source',
  'gap',
])

const EDGE_RELATIONS = new Set<EdgeRelation>([
  'supports',
  'contradicts',
  'relates',
  'derives',
  'answers',
])

export type GraphToolRunner = {
  toolAddEvidence: (args: any) => Record<string, unknown>
  toolLinkEvidence: (args: any) => Record<string, unknown>
  toolUpdateEvidence: (args: any) => Record<string, unknown>
  toolNoteGap: (args: any) => Record<string, unknown>
  toolBatchGraphOps: (args: any) => Record<string, unknown>
  toolReadArtifact: (args: any) => Record<string, unknown>
  runGraphTool: (toolName: string, args: any) => Record<string, unknown> | null
}

/** P0：工具观察序列化与超长落盘（>OBS_INLINE_LIMIT 落盘为 artifact，返回截断预览 + artifactId） */
export function formatObservationForModel(
  sessionId: string,
  toolName: string,
  obs: unknown
): string {
  const raw = typeof obs === 'string' ? obs : JSON.stringify(obs)
  if (raw.length <= OBS_INLINE_LIMIT) return raw
  const art = saveToolArtifact(sessionId, toolName, raw, oneLine(raw, 200))
  return JSON.stringify({
    preview: raw.slice(0, OBS_INLINE_LIMIT),
    truncated: true,
    totalChars: raw.length,
    artifactId: art.id,
    hint: `输出超过 ${OBS_INLINE_LIMIT} 字符已落盘为 ${art.id}；如需读取后续细节请调用 read_artifact({artifactId:"${art.id}", offset:${OBS_INLINE_LIMIT}, limit:4000})。`,
  })
}

export function createGraphToolRunner(
  sessionId: string,
  emitState: () => void
): GraphToolRunner {
  const toolAddEvidence = (args: any): Record<string, unknown> => {
    const kind = String(args?.kind || 'evidence') as NodeKind
    if (!NODE_KINDS.has(kind)) {
      return { ok: false, error: `无效的节点类型: ${kind}` }
    }
    const title = String(args?.title || '').trim()
    const content = String(args?.content || '').trim()
    if (!title || !content) {
      return { ok: false, error: 'add_evidence 需要非空的 title 和 content' }
    }
    let sourceRef = args?.sourceRef ? String(args.sourceRef).trim() : null
    let sourceUrl = args?.sourceUrl ? String(args.sourceUrl).trim() : null
    const detail = args?.detail ? String(args.detail).trim() : null
    const rawTags = Array.isArray(args?.tags)
      ? args.tags.map((t: unknown) => String(t).trim()).filter(Boolean)
      : []
    let confidence =
      args?.confidence !== undefined && args?.confidence !== null && !Number.isNaN(Number(args.confidence))
        ? clamp(Number(args.confidence), 0, 1)
        : null
    const rawLevel = kind === 'evidence' || kind === 'source' ? normalizeLevel(args?.level) : null
    const level = rawLevel ? sanityCheckLevel(rawLevel, title, content) : null

    // P1：防幻觉引用核验（仅核验显式提供的 sourceRef / sourceUrl）
    const verify = verifySourceRef(sessionId, sourceRef, sourceUrl)
    let warning: string | undefined
    if (verify.checked) {
      if (verify.verified) {
        if (verify.canonicalRef && !sourceRef) sourceRef = verify.canonicalRef
        if (verify.canonicalUrl && !sourceUrl) sourceUrl = verify.canonicalUrl
      } else {
        warning = verify.warning
        if (kind === 'evidence' || kind === 'source') {
          if (!rawTags.includes('unverified-ref')) rawTags.push('unverified-ref')
          confidence = confidence !== null ? Math.min(confidence, 0.4) : 0.35
        }
      }
    }

    const existing = findNodeByTitle(sessionId, title)
    if (existing) {
      updateNodeContent(sessionId, existing.id, content, confidence ?? existing.confidence, sourceRef, sourceUrl, detail, level)
      if (warning) {
        const mergedTags = Array.from(new Set([...(existing.tags || []), ...rawTags]))
        updateNode(sessionId, existing.id, { tags: mergedTags })
      } else if (rawTags.length) {
        const mergedTags = Array.from(new Set([...(existing.tags || []), ...rawTags]))
        updateNode(sessionId, existing.id, { tags: mergedTags })
      }
      insertActivity(sessionId, {
        type: 'evidence',
        summary: `更新卡片「${existing.title}」${warning ? '（未核验引用）' : ''}`,
      })
      emitState()
      return { ok: true, nodeId: existing.id, updated: true, ...(warning ? { warning } : {}) }
    }

    const node = insertNode(sessionId, {
      kind,
      title,
      content,
      detail,
      tags: rawTags,
      sourceRef,
      sourceUrl,
      confidence,
      level,
      pinnedBy: 'agent',
      status: 'new',
    })
    insertActivity(sessionId, {
      type: 'evidence',
      summary: `钉上新卡片 [${kind}]「${node.title}」${warning ? '（未核验引用）' : ''}`,
    })
    emitState()
    return { ok: true, nodeId: node.id, ...(warning ? { warning } : {}) }
  }

  const toolLinkEvidence = (args: any): Record<string, unknown> => {
    const fromRaw = String(args?.from || '').trim()
    const toRaw = String(args?.to || '').trim()
    const relation = String(args?.relation || 'relates') as EdgeRelation
    const label = args?.label ? String(args.label).trim() : null
    if (!fromRaw || !toRaw) {
      return { ok: false, error: 'link_evidence 需要 from 和 to' }
    }
    if (!EDGE_RELATIONS.has(relation)) {
      return { ok: false, error: `无效的关系类型: ${relation}` }
    }

    const nodes = listNodes(sessionId)
    const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '')
    const resolveNode = (q: string) => {
      const byId = nodes.find((n) => n.id === q)
      if (byId) return byId
      const nq = norm(q)
      const exact = nodes.find((n) => norm(n.title) === nq)
      if (exact) return exact
      const sub = nodes.filter((n) => norm(n.title).includes(nq) || nq.includes(norm(n.title)))
      return sub.length ? sub[sub.length - 1] : null
    }

    let srcNode = resolveNode(fromRaw)
    let dstNode = resolveNode(toRaw)
    if (!srcNode || !dstNode) {
      return {
        ok: false,
        error: `找不到节点: ${!srcNode ? fromRaw : ''}${!srcNode && !dstNode ? '、' : ''}${!dstNode ? toRaw : ''}`,
        candidates: nodes.slice(-20).map((n) => ({ id: n.id, kind: n.kind, title: n.title })),
      }
    }
    if (srcNode.id === dstNode.id) {
      return { ok: false, error: '不能将节点连接到自身' }
    }

    // 语义防反转：answers 关系应由证据/假说指向问题（而非问题指向证据）
    if (relation === 'answers' && srcNode.kind === 'question' && dstNode.kind !== 'question') {
      const tmp = srcNode
      srcNode = dstNode
      dstNode = tmp
    }

    insertEdge(sessionId, srcNode.id, dstNode.id, relation, label)
    insertActivity(sessionId, {
      type: 'evidence',
      summary: `连接「${srcNode.title}」--${relation}-->「${dstNode.title}」`,
    })
    emitState()
    return { ok: true, from: srcNode.id, to: dstNode.id, relation }
  }

  const toolUpdateEvidence = (args: any): Record<string, unknown> => {
    const title = String(args?.title || '').trim()
    const patch = args?.patch && typeof args.patch === 'object' ? args.patch : {}
    if (!title) return { ok: false, error: 'update_evidence 需要 title' }
    const node = findNodeByTitle(sessionId, title)
    if (!node) return { ok: false, error: `未找到标题为「${title}」的节点` }

    const cleanPatch: Parameters<typeof updateNode>[2] = {}
    if (patch.confidence !== undefined && !Number.isNaN(Number(patch.confidence))) {
      cleanPatch.confidence = clamp(Number(patch.confidence), 0, 1)
    }
    if (typeof patch.content === 'string' && patch.content.trim()) {
      cleanPatch.content = patch.content.trim()
    }
    if (typeof patch.detail === 'string') {
      cleanPatch.detail = patch.detail.trim()
    }
    if (
      patch.status === 'new' ||
      patch.status === 'strong' ||
      patch.status === 'weak' ||
      patch.status === 'contradicted'
    ) {
      cleanPatch.status = patch.status
    }
    if (Array.isArray(patch.tags)) {
      cleanPatch.tags = patch.tags.map((t: unknown) => String(t).trim()).filter(Boolean)
    }
    if (patch.level !== undefined && (node.kind === 'evidence' || node.kind === 'source')) {
      cleanPatch.level = sanityCheckLevel(normalizeLevel(patch.level), node.title, cleanPatch.content ?? node.content)
    }
    updateNode(sessionId, node.id, cleanPatch)
    insertActivity(sessionId, { type: 'evidence', summary: `更新证据「${node.title}」` })
    emitState()
    return { ok: true, nodeId: node.id }
  }

  const toolNoteGap = (args: any): Record<string, unknown> => {
    const question = String(args?.question || '').trim()
    const why = String(args?.why || '').trim()
    if (!question) return { ok: false, error: 'note_gap 需要 question' }
    const node = insertNode(sessionId, {
      kind: 'gap',
      title: question.slice(0, 60),
      content: why || question,
      pinnedBy: 'agent',
      status: 'new',
    })
    insertActivity(sessionId, { type: 'evidence', summary: `记录空白/矛盾「${node.title}」` })
    emitState()
    return { ok: true, nodeId: node.id }
  }

  const toolBatchGraphOps = (args: any): Record<string, unknown> => {
    const ops = Array.isArray(args?.ops) ? args.ops.slice(0, 20) : []
    if (!ops.length) return { ok: false, error: 'batch_graph_ops 需要非空 ops 数组' }
    const results: Array<{ index: number; op: string; result: Record<string, unknown> }> = []
    for (let i = 0; i < ops.length; i++) {
      const item = ops[i]
      const opName = String(item?.op || '')
      let r: Record<string, unknown>
      if (opName === 'add_evidence') r = toolAddEvidence(item)
      else if (opName === 'link_evidence') r = toolLinkEvidence(item)
      else if (opName === 'update_evidence') r = toolUpdateEvidence(item)
      else if (opName === 'note_gap') r = toolNoteGap(item)
      else r = { ok: false, error: `不支持的批量操作: ${opName}` }
      results.push({ index: i, op: opName, result: r })
    }
    return { ok: true, count: results.length, results }
  }

  const toolReadArtifact = (args: any): Record<string, unknown> => {
    const artifactId = String(args?.artifactId || '').trim()
    if (!artifactId) return { ok: false, error: 'read_artifact 需要 artifactId' }
    const art = getToolArtifact(sessionId, artifactId)
    if (!art) return { ok: false, error: `未找到产物: ${artifactId}` }
    const offset = Math.max(0, Math.floor(Number(args?.offset) || 0))
    const limit = clamp(Math.floor(Number(args?.limit) || 4000), 200, 8000)
    const slice = art.content.slice(offset, offset + limit)
    return {
      ok: true,
      artifactId: art.id,
      tool: art.tool,
      offset,
      length: slice.length,
      totalChars: art.content.length,
      hasMore: offset + limit < art.content.length,
      content: slice,
    }
  }

  const runGraphTool = (toolName: string, args: any): Record<string, unknown> | null => {
    if (toolName === 'add_evidence') return toolAddEvidence(args)
    if (toolName === 'link_evidence') return toolLinkEvidence(args)
    if (toolName === 'update_evidence') return toolUpdateEvidence(args)
    if (toolName === 'note_gap') return toolNoteGap(args)
    if (toolName === 'batch_graph_ops') return toolBatchGraphOps(args)
    if (toolName === 'read_artifact') return toolReadArtifact(args)
    return null
  }

  return {
    toolAddEvidence,
    toolLinkEvidence,
    toolUpdateEvidence,
    toolNoteGap,
    toolBatchGraphOps,
    toolReadArtifact,
    runGraphTool,
  }
}

/** 执行单个会话工具（优先图谱工具，否则查外部工具 + 会话级缓存 + 来源收割） */
export async function runSessionTool(
  sessionId: string,
  graphTools: GraphToolRunner,
  toolName: string,
  args: any,
  step: number
): Promise<unknown> {
  const argsPreview = oneLine(JSON.stringify(args || {}), 180)
  broadcast(sessionId, 'tool_call', { step, tool: toolName, args })
  insertActivity(sessionId, {
    type: 'tool_call',
    tool: toolName,
    summary: `调用 ${toolName}(${argsPreview})`,
  })

  const graphRes = graphTools.runGraphTool(toolName, args)
  if (graphRes !== null) {
    const ok = graphRes.ok !== false
    broadcast(sessionId, 'tool_result', { step, tool: toolName, ok, preview: oneLine(JSON.stringify(graphRes), 200) })
    return graphRes
  }

  const spec = findExternalTool(toolName)
  if (!spec) {
    const err = {
      ok: false,
      error: `未知工具: ${toolName}`,
      available: [...EXTERNAL_TOOL_NAMES, ...GRAPH_TOOL_NAMES],
    }
    broadcast(sessionId, 'tool_result', { step, tool: toolName, ok: false, preview: err.error })
    insertActivity(sessionId, { type: 'tool_result', tool: toolName, summary: err.error, ok: false })
    return err
  }

  const cacheKey = buildToolCacheKey(toolName, args)
  const cached = getToolCache(sessionId, cacheKey)
  if (cached !== undefined) {
    const preview = `[缓存命中] ${oneLine(typeof cached === 'string' ? cached : JSON.stringify(cached), 200)}`
    broadcast(sessionId, 'tool_result', { step, tool: toolName, ok: true, cached: true, preview })
    insertActivity(sessionId, { type: 'tool_result', tool: toolName, summary: preview, ok: true })
    return cached
  }

  let obs: unknown
  let ok = true
  try {
    obs = await spec.run(args || {})
    if (obs && typeof obs === 'object' && (obs as any).ok === false) ok = false
    if (obs && typeof obs === 'object' && (obs as any).error && !(obs as any).results) ok = false
  } catch (e: any) {
    ok = false
    obs = { ok: false, error: String(e?.message || e) }
  }

  const budget = getBudget(sessionId)
  budget.toolCalls = (budget.toolCalls || 0) + 1
  saveBudget(sessionId, budget)

  if (ok) {
    saveToolCache(sessionId, cacheKey, toolName, obs)
    harvestSourcesFromToolOutput(sessionId, toolName, obs)
  }

  const preview = oneLine(typeof obs === 'string' ? obs : JSON.stringify(obs), 200)
  broadcast(sessionId, 'tool_result', { step, tool: toolName, ok, preview })
  insertActivity(sessionId, { type: 'tool_result', tool: toolName, summary: preview, ok })
  return obs
}
