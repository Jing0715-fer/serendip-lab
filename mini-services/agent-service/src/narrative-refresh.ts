// narrative-refresh.ts — 一键仅刷新案情综述（基于当前证据墙重新综合，不重跑外部文献检索）
import { broadcast } from './emitter'
import {
  getBudget,
  getPlan,
  getSessionRow,
  insertActivity,
  insertMessage,
  listEdges,
  listMessages,
  listNodes,
  replaceQuestions,
  saveBudget,
  saveNarrativeSnapshot,
  touchSession,
  updateSessionFields,
  type NarrativeSnapshot,
} from './db'
import { llmJson } from './llm'
import { SYNTHESIZER_PROMPT } from './prompts'
import { stateSnapshot } from './runtime'
import { clamp } from './util'

const refreshing = new Set<string>()

export function narrativeRefreshing(sessionId: string): boolean {
  return refreshing.has(sessionId)
}

export async function refreshNarrativeOnly(sessionId: string): Promise<{
  narrative: string
  snapshot: NarrativeSnapshot
  questionsCount: number
}> {
  if (refreshing.has(sessionId)) {
    throw new Error('报告正在刷新中，请稍候')
  }
  const row = getSessionRow(sessionId)
  if (!row) throw new Error('会话不存在')
  const nodes = listNodes(sessionId)
  if (nodes.length === 0) throw new Error('证据墙尚无卡片，无法刷新报告')

  refreshing.add(sessionId)
  const startedAt = Date.now()

  try {
    const edges = listEdges(sessionId)
    const plan = getPlan(sessionId)
    const titleOf = (id: string) => nodes.find((n) => n.id === id)?.title || id
    const doneTasks = (plan?.tasks || []).filter((t) => t.done)
    const steers = listMessages(sessionId)
      .filter((m) => m.kind === 'steer')
      .slice(-10)

    const userPrompt = [
      `【核心问题】${plan?.focusQuestion || row.title || '（尚未明确）'}`,
      `【假说】${(plan?.hypotheses || []).map((h) => `- ${h.title}（依据: ${h.basis}）`).join('\n') || '（无）'}`,
      `【最新证据墙节点（共 ${nodes.length} 张，含用户最新编辑/回填/跨案卷引入）】\n${nodes
        .map(
          (n) =>
            `- [${n.kind}]${n.starred ? ' ★' : ''} ${n.title}: ${n.content}${
              n.sourceRef ? ` [${n.sourceRef}]` : n.sourceUrl ? ` [${n.sourceUrl}]` : ''
            }${n.tags.length ? ` {tags:${n.tags.join(',')}}` : ''}${
              n.confidence != null ? ` (置信度 ${n.confidence})` : ''
            }${n.status === 'contradicted' ? ' [存在反驳]' : ''}`
        )
        .join('\n')}`,
      `【证据关系（共 ${edges.length} 条）】\n${
        edges.map((e) => `- ${titleOf(e.source)} --${e.relation}--> ${titleOf(e.target)}`).join('\n') || '（无）'
      }`,
      `【已完成任务小结】\n${doneTasks.map((t) => `- ${t.goal} → ${t.summary || '（无小结）'}`).join('\n') || '（无）'}`,
      `【调查期间用户的补充消息】\n${steers.map((m) => `- ${m.content.slice(0, 300)}`).join('\n') || '（无）'}`,
      '【执行模式：仅刷新案情综述】用户刚刚在证据墙进行了增删改、实验回填或跨案卷引入，希望仅基于上述最新证据墙重新综合案情综述与推荐研究问题。请将 continue 置为 false、graph_ops 置为空数组 []，不要建议重跑检索。',
      '请输出严格 JSON。',
    ]
      .filter(Boolean)
      .join('\n\n')

    insertActivity(sessionId, {
      type: 'notice',
      summary: `开始「一键仅刷新报告」（基于当前 ${nodes.length} 张卡片 · ${edges.length} 条线索重新综合）`,
      ok: true,
    })

    const res = await llmJson<any>(
      SYNTHESIZER_PROMPT,
      userPrompt,
      () => {
        const b = getBudget(sessionId)
        b.llmCalls = (b.llmCalls || 0) + 1
        saveBudget(sessionId, b)
      },
      {
        face: 'synthesizer',
        onUsage: (u) => {
          const b = getBudget(sessionId)
          b.inputTokens = (b.inputTokens || 0) + (u.inputTokens || 0)
          b.outputTokens = (b.outputTokens || 0) + (u.outputTokens || 0)
          saveBudget(sessionId, b)
        },
      }
    )

    if (!res.ok || !res.value?.narrative_md) {
      const errMsg = !res.ok ? res.error : '模型未返回 narrative_md'
      insertActivity(sessionId, {
        type: 'notice',
        summary: `仅刷新报告失败：${errMsg.slice(0, 120)}`,
        ok: false,
        durationMs: Date.now() - startedAt,
      })
      throw new Error(errMsg)
    }

    const v = res.value
    const narrative = String(v.narrative_md).trim()
    updateSessionFields(sessionId, { narrative })

    let questionsCount = 0
    if (Array.isArray(v.questions) && v.questions.length > 0) {
      const mapped = v.questions.slice(0, 5).map((q: any) => ({
        text: String(q.text || ''),
        rationale: String(q.rationale || ''),
        scores: {
          novelty: clamp(Math.round(Number(q.scores?.novelty) || 3), 1, 5),
          feasibility: clamp(Math.round(Number(q.scores?.feasibility) || 3), 1, 5),
          impact: clamp(Math.round(Number(q.scores?.impact) || 3), 1, 5),
        },
        recommended: !!q.recommended,
        evidenceRefs: Array.isArray(q.evidence_refs) ? q.evidence_refs.map(String) : [],
      }))
      replaceQuestions(sessionId, mapped)
      questionsCount = mapped.length
    }

    const snapshot = saveNarrativeSnapshot(sessionId, nodes, edges)

    // 记入 synthesis 消息，便于「演化时间线 & 结论 Diff」对比刷新前后结论变化
    const synthMsg = insertMessage(sessionId, {
      role: 'assistant',
      kind: 'synthesis',
      content: narrative,
      data: {
        refreshOnly: true,
        nodeCount: nodes.length,
        edgeCount: edges.length,
        durationMs: Date.now() - startedAt,
      },
    })
    broadcast(sessionId, 'message', synthMsg)

    insertActivity(sessionId, {
      type: 'notice',
      summary: `案情综述已同步刷新（${nodes.length} 卡 · ${edges.length} 线索 · 耗时 ${Math.max(1, Math.round((Date.now() - startedAt) / 1000))}s）`,
      ok: true,
      durationMs: Date.now() - startedAt,
    })

    touchSession(sessionId)
    broadcast(sessionId, 'state', stateSnapshot(sessionId))

    return { narrative, snapshot, questionsCount }
  } finally {
    refreshing.delete(sessionId)
  }
}
