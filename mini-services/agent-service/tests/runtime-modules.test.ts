import { afterEach, describe, expect, test } from 'bun:test'
import {
  createSession,
  defaultBudget,
  deleteSession,
  getToolArtifact,
  insertEdge,
  insertNode,
  listEdges,
  listNodes,
  replaceQuestions,
  saveBudget,
  savePlan,
  updateSessionFields,
  upsertVerifiedSource,
  type BoardEdge,
  type BoardNode,
  type Plan,
  type Stats,
} from '../src/db'
import { createGraphToolRunner, formatObservationForModel } from '../src/runtime/graph-tools'
import {
  OBS_INLINE_LIMIT,
  serializeScratchpad,
  stateSnapshot,
  wallSummary,
  type CriticOut,
  type ScratchEntry,
} from '../src/runtime/snapshot'
import { applyCriticGraphOps, type FaceContext } from '../src/runtime/faces'
import { now } from '../src/util'

const createdSessions: string[] = []

function createTestSession(title = 'runtime-modules-test'): string {
  const row = createSession(title)
  createdSessions.push(row.id)
  return row.id
}

afterEach(() => {
  while (createdSessions.length > 0) {
    const sid = createdSessions.pop()!
    deleteSession(sid)
  }
})

describe('runtime/graph-tools.ts — graph write & anti-hallucination contracts', () => {
  test('toolAddEvidence auto-fills canonicalRef/canonicalUrl for verified sources and flags fabricated PMIDs', () => {
    const sid = createTestSession('graph-tools-verify')
    let emitCount = 0
    const runner = createGraphToolRunner(sid, () => {
      emitCount++
    })

    // Register verified PMID & DOI as if harvested from session tool outputs
    upsertVerifiedSource(sid, {
      refKey: 'PMID:38123456',
      kind: 'pmid',
      title: 'TMC1 gating cryo-EM study',
      url: 'https://pubmed.ncbi.nlm.nih.gov/38123456/',
      tool: 'pubmed_search',
    })
    upsertVerifiedSource(sid, {
      refKey: 'DOI:10.1038/s41586-024-00001-x',
      kind: 'doi',
      title: 'TMC1 lipid interaction study',
      url: 'https://doi.org/10.1038/s41586-024-00001-x',
      tool: 'openalex_search',
    })

    // 1) Registered PMID passed as sourceRef -> auto-fills canonicalUrl
    const pmidRes = runner.toolAddEvidence({
      kind: 'evidence',
      title: 'Verified PMID finding',
      content: 'Cryo-EM confirms pore conformation.',
      sourceRef: 'PMID: 38123456',
      confidence: 0.9,
      tags: ['Cryo-EM'],
    })
    expect(pmidRes.ok).toBe(true)
    expect(pmidRes.warning).toBeUndefined()

    // 2) Registered DOI passed only via sourceUrl -> auto-fills canonicalRef
    const doiRes = runner.toolAddEvidence({
      kind: 'source',
      title: 'Verified DOI paper',
      content: 'Primary structural paper.',
      sourceUrl: 'https://doi.org/10.1038/s41586-024-00001-x',
      confidence: 0.85,
    })
    expect(doiRes.ok).toBe(true)
    expect(doiRes.warning).toBeUndefined()

    // 3) Fabricated PMID with high confidence -> tagged unverified-ref and clamped <= 0.4
    const fakeHigh = runner.toolAddEvidence({
      kind: 'evidence',
      title: 'Fabricated PMID high conf',
      content: 'Claimed result from hallucinated paper.',
      sourceRef: 'PMID:99999999',
      confidence: 0.95,
      tags: ['claimed'],
    })
    expect(fakeHigh.ok).toBe(true)
    expect(typeof fakeHigh.warning).toBe('string')
    expect(String(fakeHigh.warning)).toContain('PMID:99999999')

    // 4) Fabricated PMID with omitted confidence -> tagged unverified-ref and defaults to 0.35
    const fakeDefault = runner.toolAddEvidence({
      kind: 'evidence',
      title: 'Fabricated PMID default conf',
      content: 'Another unverified claim.',
      sourceRef: 'PMID:88888888',
    })
    expect(fakeDefault.ok).toBe(true)
    expect(typeof fakeDefault.warning).toBe('string')

    const nodes = listNodes(sid)
    expect(nodes.length).toBe(4)
    expect(emitCount).toBe(4)

    const pmidNode = nodes.find((n) => n.id === pmidRes.nodeId)!
    expect(pmidNode.sourceUrl).toBe('https://pubmed.ncbi.nlm.nih.gov/38123456/')
    expect(pmidNode.confidence).toBe(0.9)
    expect(pmidNode.tags).toEqual(['Cryo-EM'])

    const doiNode = nodes.find((n) => n.id === doiRes.nodeId)!
    expect(doiNode.sourceRef).toBe('DOI:10.1038/s41586-024-00001-x')
    expect(doiNode.confidence).toBe(0.85)
    expect(doiNode.tags).not.toContain('unverified-ref')

    const fakeHighNode = nodes.find((n) => n.id === fakeHigh.nodeId)!
    expect(fakeHighNode.tags).toContain('unverified-ref')
    expect(fakeHighNode.tags).toContain('claimed')
    expect(fakeHighNode.confidence).not.toBeNull()
    expect(fakeHighNode.confidence!).toBeLessThanOrEqual(0.4)
    expect(fakeHighNode.confidence).toBe(0.4)

    const fakeDefaultNode = nodes.find((n) => n.id === fakeDefault.nodeId)!
    expect(fakeDefaultNode.tags).toContain('unverified-ref')
    expect(fakeDefaultNode.confidence).toBe(0.35)
  })

  test('toolAddEvidence upserts by matching title via updateNodeContent and merges existing tags without duplicates', () => {
    const sid = createTestSession('graph-tools-upsert')
    let emitCount = 0
    const runner = createGraphToolRunner(sid, () => {
      emitCount++
    })

    upsertVerifiedSource(sid, {
      refKey: 'PMID:38123456',
      kind: 'pmid',
      url: 'https://pubmed.ncbi.nlm.nih.gov/38123456/',
    })

    const first = runner.toolAddEvidence({
      kind: 'evidence',
      title: 'TMC1 门控孔道结构',
      content: '初版摘要：存在跨膜孔道。',
      tags: ['Cryo-EM', '听觉'],
      sourceRef: 'PMID:38123456',
      confidence: 0.7,
    })
    expect(first.ok).toBe(true)
    expect(first.updated).toBeUndefined()

    const second = runner.toolAddEvidence({
      kind: 'evidence',
      title: 'tmc1  门控孔道结构',
      content: '更新摘要：D528N 突变显著改变孔道电导。',
      detail: '补充电生理单通道记录细节。',
      tags: ['Cryo-EM', 'D528N'],
      confidence: 0.92,
    })
    expect(second.ok).toBe(true)
    expect(second.updated).toBe(true)
    expect(second.nodeId).toBe(first.nodeId)
    expect(emitCount).toBe(2)

    const nodes = listNodes(sid)
    expect(nodes.length).toBe(1)
    expect(nodes[0].id).toBe(first.nodeId)
    expect(nodes[0].content).toBe('更新摘要：D528N 突变显著改变孔道电导。')
    expect(nodes[0].detail).toBe('补充电生理单通道记录细节。')
    expect(nodes[0].confidence).toBe(0.92)
    expect(nodes[0].sourceRef).toBe('PMID:38123456')
    expect(nodes[0].tags).toEqual(['Cryo-EM', '听觉', 'D528N'])
  })

  test('toolLinkEvidence resolves id/exact/fuzzy nodes, rejects self-loops, and auto-reverses question->evidence answers', () => {
    const sid = createTestSession('graph-tools-link')
    let emitCount = 0
    const runner = createGraphToolRunner(sid, () => {
      emitCount++
    })

    const q = insertNode(sid, { kind: 'question', title: 'TMC1 如何感知膜张力', content: '核心科学问题' })
    const h = insertNode(sid, { kind: 'hypothesis', title: '脂质张力直接拉动跨膜螺旋', content: '力门控假说' })
    const e = insertNode(sid, { kind: 'evidence', title: 'Cryo-EM 脂质结合口袋密度', content: '高分辨密度图' })

    // 1) Resolve by ID
    const byId = runner.toolLinkEvidence({ from: e.id, to: h.id, relation: 'supports', label: '结构支持' })
    expect(byId).toEqual({ ok: true, from: e.id, to: h.id, relation: 'supports' })

    // 2) Resolve by exact normalized title (ignoring whitespace/case)
    const byExact = runner.toolLinkEvidence({
      from: '脂质张力直接拉动跨膜螺旋',
      to: 'tmc1如何感知膜张力',
      relation: 'derives',
    })
    expect(byExact).toEqual({ ok: true, from: h.id, to: q.id, relation: 'derives' })

    // 3) Resolve by fuzzy substring
    const byFuzzy = runner.toolLinkEvidence({
      from: '脂质结合口袋',
      to: '感知膜张力',
      relation: 'relates',
    })
    expect(byFuzzy).toEqual({ ok: true, from: e.id, to: q.id, relation: 'relates' })

    // 4) Reject self-loop (both by ID and mixed ID/substring)
    const selfById = runner.toolLinkEvidence({ from: h.id, to: h.id, relation: 'relates' })
    expect(selfById.ok).toBe(false)
    expect(String(selfById.error)).toContain('自身')

    const selfByFuzzy = runner.toolLinkEvidence({ from: h.id, to: '直接拉动跨膜', relation: 'supports' })
    expect(selfByFuzzy.ok).toBe(false)
    expect(String(selfByFuzzy.error)).toContain('自身')

    // 5) Auto-reverse answers edge when mistakenly pointing from question -> evidence
    const reversedAnswers = runner.toolLinkEvidence({
      from: q.id,
      to: e.id,
      relation: 'answers',
      label: '回答机制',
    })
    expect(reversedAnswers).toEqual({ ok: true, from: e.id, to: q.id, relation: 'answers' })

    const edges = listEdges(sid)
    const answersEdge = edges.find((ed) => ed.relation === 'answers')
    expect(answersEdge).toBeDefined()
    expect(answersEdge!.source).toBe(e.id)
    expect(answersEdge!.target).toBe(q.id)
    expect(answersEdge!.label).toBe('回答机制')
    expect(emitCount).toBe(4)
  })

  test('toolBatchGraphOps caps execution at 20 sequential operations per batch', () => {
    const sid = createTestSession('graph-tools-batch')
    const runner = createGraphToolRunner(sid, () => {})

    const ops: Record<string, unknown>[] = []
    // 16 add_evidence ops (indices 0..15) — zero-padded titles so none is a substring of another
    for (let i = 1; i <= 16; i++) {
      const code = String(i).padStart(2, '0')
      ops.push({
        op: 'add_evidence',
        kind: 'evidence',
        title: `Batch Card #${code}`,
        content: `Evidence body ${code}`,
      })
    }
    // Index 16: link earlier nodes in the same batch (verifies sequential execution)
    ops.push({
      op: 'link_evidence',
      from: 'Batch Card #01',
      to: 'Batch Card #02',
      relation: 'supports',
    })
    // Index 17: update earlier node in the same batch
    ops.push({
      op: 'update_evidence',
      title: 'Batch Card #01',
      patch: { status: 'strong', confidence: 0.88 },
    })
    // Index 18: note_gap
    ops.push({
      op: 'note_gap',
      question: 'Batch Gap Question',
      why: 'Missing electrophysiological control',
    })
    // Index 19: unsupported op (20th op)
    ops.push({ op: 'unsupported_op' })
    // Indices 20..24: overflow ops beyond cap of 20 (must be ignored)
    for (let i = 17; i <= 21; i++) {
      ops.push({
        op: 'add_evidence',
        kind: 'evidence',
        title: `Overflow Card #${i}`,
        content: `Should not be created ${i}`,
      })
    }

    const res = runner.toolBatchGraphOps({ ops }) as {
      ok: boolean
      count: number
      results: Array<{ index: number; op: string; result: Record<string, unknown> }>
    }
    expect(res.ok).toBe(true)
    expect(res.count).toBe(20)
    expect(res.results.length).toBe(20)
    expect(res.results[16].result.ok).toBe(true)
    expect(res.results[17].result.ok).toBe(true)
    expect(res.results[18].result.ok).toBe(true)
    expect(res.results[19].result.ok).toBe(false)

    const nodes = listNodes(sid)
    // 16 evidence cards + 1 gap card = 17; none of the 5 overflow cards should exist
    expect(nodes.length).toBe(17)
    expect(nodes.some((n) => n.title.startsWith('Overflow Card'))).toBe(false)
    const card1 = nodes.find((n) => n.title === 'Batch Card #01')!
    expect(card1.status).toBe('strong')
    expect(card1.confidence).toBe(0.88)
    expect(listEdges(sid).length).toBe(1)
  })

  test('formatObservationForModel spills >6000 chars to tool_artifacts and toolReadArtifact paginates cleanly', () => {
    const sid = createTestSession('graph-tools-artifacts')
    const runner = createGraphToolRunner(sid, () => {})

    // Short observation stays inline
    const shortObs = { ok: true, text: 'short payload' }
    const shortOut = formatObservationForModel(sid, 'pubmed_search', shortObs)
    expect(shortOut).toBe(JSON.stringify(shortObs))

    // Long observation (> OBS_INLINE_LIMIT = 6000) spills to tool_artifacts
    const longText = `HEAD_${'A'.repeat(OBS_INLINE_LIMIT)}MIDDLE_${'B'.repeat(3000)}_TAIL`
    expect(longText.length).toBeGreaterThan(OBS_INLINE_LIMIT)

    const formatted = formatObservationForModel(sid, 'pubmed_fetch', longText)
    const meta = JSON.parse(formatted) as {
      preview: string
      truncated: boolean
      totalChars: number
      artifactId: string
      hint: string
    }
    expect(meta.truncated).toBe(true)
    expect(meta.totalChars).toBe(longText.length)
    expect(meta.preview).toBe(longText.slice(0, OBS_INLINE_LIMIT))
    expect(meta.artifactId.startsWith('art_')).toBe(true)
    expect(getToolArtifact(sid, meta.artifactId)).not.toBeNull()

    // Chunk 1: offset 0, limit 4000 -> hasMore true
    const chunk1 = runner.toolReadArtifact({ artifactId: meta.artifactId, offset: 0, limit: 4000 })
    expect(chunk1.ok).toBe(true)
    expect(chunk1.offset).toBe(0)
    expect(chunk1.length).toBe(4000)
    expect(chunk1.totalChars).toBe(longText.length)
    expect(chunk1.hasMore).toBe(true)
    expect(chunk1.content).toBe(longText.slice(0, 4000))

    // Chunk 2: offset 4000, limit 4000 -> hasMore true
    const chunk2 = runner.toolReadArtifact({ artifactId: meta.artifactId, offset: 4000, limit: 4000 })
    expect(chunk2.ok).toBe(true)
    expect(chunk2.length).toBe(4000)
    expect(chunk2.hasMore).toBe(true)
    expect(chunk2.content).toBe(longText.slice(4000, 8000))

    // Chunk 3: offset 8000, limit 4000 -> hasMore false (remaining tail)
    const chunk3 = runner.toolReadArtifact({ artifactId: meta.artifactId, offset: 8000, limit: 4000 })
    expect(chunk3.ok).toBe(true)
    expect(chunk3.hasMore).toBe(false)
    expect(chunk3.content).toBe(longText.slice(8000))
    expect(String(chunk3.content).endsWith('_TAIL')).toBe(true)

    // Missing artifact
    const missing = runner.toolReadArtifact({ artifactId: 'art_nonexistent' })
    expect(missing.ok).toBe(false)
  })
})

describe('runtime/snapshot.ts — state snapshot & summary serialization', () => {
  test('stateSnapshot adds liveDelta only while active and exposes complete state shape', () => {
    const sid = createTestSession('snapshot-state')
    const n1 = insertNode(sid, { kind: 'question', title: 'Core Q', content: 'Question detail' })
    const n2 = insertNode(sid, { kind: 'evidence', title: 'Ev 1', content: 'Evidence detail', sourceRef: 'PMID:123456' })
    insertEdge(sid, n2.id, n1.id, 'answers')

    const plan: Plan = {
      round: 1,
      focusQuestion: 'Core Q',
      tasks: [
        {
          id: 't1',
          goal: 'Check literature',
          why: 'Baseline',
          queries: ['TMC1'],
          toolsHint: ['pubmed_search'],
          expectedEvidence: 'Primary data',
          done: false,
        },
      ],
      hypotheses: [{ title: 'H1', basis: 'Prior work' }],
    }
    savePlan(sid, plan)
    replaceQuestions(sid, [
      {
        text: 'Follow-up question',
        rationale: 'High leverage',
        scores: { novelty: 4, feasibility: 5, impact: 4 },
        recommended: true,
        evidenceRefs: ['PMID:123456'],
      },
    ])
    updateSessionFields(sid, {
      narrative: '# Synthesis\nKey mechanism summary.',
      phase: 'investigating',
      status: 'running',
    })
    saveBudget(sid, {
      ...defaultBudget(),
      elapsedMs: 2500,
      startedAt: now() - 5000,
      stepsUsed: 3,
      toolCalls: 2,
      llmCalls: 4,
    })

    // Running state: liveDelta (~5000ms) is added on top of elapsedMs (2500ms)
    const runningSnap = stateSnapshot(sid) as {
      nodes: BoardNode[]
      edges: BoardEdge[]
      narrative: string
      questions: unknown[]
      plan: Plan | null
      stats: Stats
      phase: string
      status: string
    }
    expect(runningSnap.nodes.length).toBe(2)
    expect(runningSnap.edges.length).toBe(1)
    expect(runningSnap.narrative).toContain('Key mechanism summary.')
    expect(runningSnap.questions.length).toBe(1)
    expect(runningSnap.plan?.focusQuestion).toBe('Core Q')
    expect(runningSnap.phase).toBe('investigating')
    expect(runningSnap.status).toBe('running')
    expect(runningSnap.stats.evidenceCount).toBe(1)
    expect(runningSnap.stats.elapsedMs).toBeGreaterThanOrEqual(2500 + 4500)

    // Idle state: liveDelta is NOT added even if startedAt is non-null
    updateSessionFields(sid, { phase: 'done', status: 'idle' })
    const idleSnap = stateSnapshot(sid) as { stats: Stats; phase: string; status: string }
    expect(idleSnap.phase).toBe('done')
    expect(idleSnap.status).toBe('idle')
    expect(idleSnap.stats.elapsedMs).toBe(2500)

    // Non-existent session returns empty object
    expect(stateSnapshot('missing-session-id')).toEqual({})
  })

  test('wallSummary returns empty fallback and formats populated nodes/edges; serializeScratchpad compresses steps beyond 14', () => {
    const sid = createTestSession('snapshot-wall-pad')
    expect(wallSummary(sid)).toBe('（证据墙尚为空）')

    const q = insertNode(sid, { kind: 'question', title: 'Q1', content: 'Main question' })
    const e = insertNode(sid, {
      kind: 'evidence',
      title: 'Ev1',
      content: 'Solid finding',
      status: 'strong',
      sourceRef: 'PMID:38123456',
    })
    insertEdge(sid, e.id, q.id, 'supports')

    const summary = wallSummary(sid)
    expect(summary).toContain('[question] Q1 — Main question')
    expect(summary).toContain('[evidence] Ev1(strong) [PMID:38123456] — Solid finding')
    expect(summary).toContain('关系:')
    expect(summary).toContain('Ev1 --supports--> Q1')

    expect(serializeScratchpad([])).toBe('（调查刚刚开始，尚无历史观察）')

    const pad: ScratchEntry[] = Array.from({ length: 18 }, (_, idx) => {
      const step = idx + 1
      return {
        thought: `Thought for step ${step}`,
        action: { tool: `tool_${step}`, args: { q: `query_${step}` } },
        observation: `Observation payload ${step}`,
      }
    })
    const serialized = serializeScratchpad(pad)
    const compressedLines = serialized.split('\n').filter((line) => line.startsWith('[已压缩]'))
    // 18 total -> first 4 compressed, last 14 (Step 5..Step 18) kept in full JSON
    expect(compressedLines.length).toBe(4)
    expect(compressedLines[0]).toContain('tool_1')
    expect(compressedLines[3]).toContain('tool_4')
    expect(serialized).not.toContain('Step 4 thought:')
    expect(serialized).toContain('Step 5 thought: Thought for step 5')
    expect(serialized).toContain(`action: ${JSON.stringify(pad[4].action)}`)
    expect(serialized).toContain('Step 18 thought: Thought for step 18')
    expect(serialized).toContain(`action: ${JSON.stringify(pad[17].action)}`)
  })
})

describe('runtime/faces.ts — applyCriticGraphOps without LLM', () => {
  test('executes at most 6 ops, swallows per-op errors without halting, and triggers emitState', () => {
    const sid = createTestSession('faces-critic-ops')
    let emitCount = 0
    const emitState = () => {
      emitCount++
    }
    const baseRunner = createGraphToolRunner(sid, emitState)

    insertNode(sid, { kind: 'evidence', title: 'Target Ev A', content: 'Initial A', confidence: 0.85 })
    insertNode(sid, { kind: 'evidence', title: 'Target Ev B', content: 'Initial B', confidence: 0.6 })

    // Simulate a transient throw on the 2nd note_gap call
    let gapCalls = 0
    const faultyRunner = {
      ...baseRunner,
      toolNoteGap: (args: any) => {
        gapCalls++
        if (gapCalls === 2) throw new Error('Simulated transient failure')
        return baseRunner.toolNoteGap(args)
      },
    }

    const mockCtx: FaceContext = {
      sessionId: sid,
      countLlm: () => {},
      recordUsage: () => {},
      remainingText: () => '10 steps',
      remainingSteps: () => 10,
      remainingMinutes: () => 10,
      steeringBlock: () => '',
      setPhase: () => {},
      emitMessage: () => {},
      emitState,
      graphTools: faultyRunner,
    }

    const critique: CriticOut = {
      verdict: 'needs_verification',
      critique_summary: 'Several gaps and confidence adjustments needed',
      graph_ops: [
        { op: 'note_gap', question: 'Gap 1', why: 'Need control' },
        { op: 'note_gap', question: 'Gap 2 (throws)', why: 'Should be swallowed' },
        { op: 'update_evidence', title: 'Target Ev A', patch: { status: 'weak', confidence: 0.45 } },
        { op: 'note_gap', question: 'Gap 3', why: 'Need replication' },
        { op: 'update_evidence', title: 'Target Ev B', patch: { status: 'strong', confidence: 0.95 } },
        { op: 'note_gap', question: 'Gap 4', why: 'Need dose curve' },
        // Beyond the 6-op cap:
        { op: 'note_gap', question: 'Gap 5 (beyond cap)', why: 'Must be ignored' },
        { op: 'note_gap', question: 'Gap 6 (beyond cap)', why: 'Must be ignored' },
      ],
    }

    applyCriticGraphOps(mockCtx, critique)

    const nodes = listNodes(sid)
    const gapNodes = nodes.filter((n) => n.kind === 'gap')
    expect(gapCalls).toBe(4) // 4 note_gap ops inside the first 6
    expect(gapNodes.map((g) => g.title)).toEqual(['Gap 1', 'Gap 3', 'Gap 4'])

    const evA = nodes.find((n) => n.title === 'Target Ev A')!
    expect(evA.status).toBe('weak')
    expect(evA.confidence).toBe(0.45)

    const evB = nodes.find((n) => n.title === 'Target Ev B')!
    expect(evB.status).toBe('strong')
    expect(evB.confidence).toBe(0.95)

    // 5 successful ops out of first 6 (1 threw before emitState)
    expect(emitCount).toBe(5)
  })
})
