// local-import.ts — 本地 PDF / CSV / TSV / 文本实验数据解析，自动提取核心发现、关键数值、残基位点与实体编号，并生成湿实验假说对账建议与待审证据墙卡片
import { inflateRawSync, inflateSync } from 'node:zlib'
import { getBudget, getSessionRow, listNodes, saveBudget, type BoardNode, type NodeKind } from './db'
import { llmJson } from './llm'

export type LocalFileKind = 'pdf' | 'csv' | 'tsv' | 'text'

export type LocalImportNumericColumn = {
  name: string
  count: number
  min: number
  max: number
  mean: number
  median: number
}

export type LocalImportTableSummary = {
  rowCount: number
  colCount: number
  headers: string[]
  numericColumns: LocalImportNumericColumn[]
  sampleRows: Record<string, string>[]
}

export type LocalImportReconciliationVerdict = 'supports' | 'contradicts' | 'inconclusive' | 'control_check'

export type LocalImportSuggestedLink = {
  targetNodeId: string
  targetTitle: string
  relation: 'supports' | 'contradicts' | 'relates'
  verdict: LocalImportReconciliationVerdict
  rationale: string
  matchedResidues?: string[]
}

export type LocalImportReconciliation = {
  candidateId: string
  candidateTitle: string
  hypothesisId: string
  hypothesisTitle: string
  relation: 'supports' | 'contradicts' | 'relates'
  verdict: LocalImportReconciliationVerdict
  rationale: string
  matchedResidues: string[]
  confidence: number
}

export type LocalImportCandidate = {
  id: string
  kind: NodeKind
  title: string
  content: string
  detail: string
  sourceRef: string
  confidence: number
  tags: string[]
  metrics: string[]
  residues?: string[]
  suggestedLink?: LocalImportSuggestedLink
}

export type LocalImportParseResult = {
  filename: string
  fileKind: LocalFileKind
  sizeBytes: number
  extractionMode: 'llm' | 'heuristic'
  previewText: string
  tableSummary?: LocalImportTableSummary
  detectedEntities: string[]
  detectedMetrics: string[]
  detectedResidues: string[]
  reconciliations: LocalImportReconciliation[]
  warnings: string[]
  candidates: LocalImportCandidate[]
}

const MAX_FILE_BYTES = 15 * 1024 * 1024 // 15 MB

/** RFC-4180 兼容 CSV/TSV 解析器（自动识别逗号或制表符分隔） */
export function parseTabularData(
  rawText: string,
  delimiterHint?: ',' | '\t'
): LocalImportTableSummary {
  const text = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const firstLine = text.split('\n').find((l) => l.trim().length > 0) || ''
  const delimiter: ',' | '\t' =
    delimiterHint ||
    ((firstLine.match(/\t/g)?.length ?? 0) >= (firstLine.match(/,/g)?.length ?? 0) && firstLine.includes('\t')
      ? '\t'
      : ',')

  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }

    if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(field.trim())
      field = ''
    } else if (ch === '\n') {
      row.push(field.trim())
      if (row.some((cell) => cell.length > 0)) rows.push(row)
      row = []
      field = ''
    } else {
      field += ch
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim())
    if (row.some((cell) => cell.length > 0)) rows.push(row)
  }

  if (rows.length === 0) {
    return { rowCount: 0, colCount: 0, headers: [], numericColumns: [], sampleRows: [] }
  }

  const headers = rows[0].map((h, idx) => h || `Col_${idx + 1}`)
  const dataRows = rows.slice(1)
  const colCount = headers.length

  const numericColumns: LocalImportNumericColumn[] = []
  for (let c = 0; c < colCount; c++) {
    const nums: number[] = []
    for (const r of dataRows) {
      const raw = (r[c] ?? '').replace(/,/g, '').replace(/%$/, '').trim()
      if (!raw) continue
      const v = Number(raw)
      if (Number.isFinite(v)) nums.push(v)
    }
    if (nums.length >= Math.max(2, Math.floor(dataRows.length * 0.5)) && nums.length > 0) {
      nums.sort((a, b) => a - b)
      const sum = nums.reduce((acc, x) => acc + x, 0)
      const mid = Math.floor(nums.length / 2)
      const median = nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2
      numericColumns.push({
        name: headers[c],
        count: nums.length,
        min: nums[0],
        max: nums[nums.length - 1],
        mean: Number((sum / nums.length).toFixed(4)),
        median: Number(median.toFixed(4)),
      })
    }
  }

  const sampleRows = dataRows.slice(0, 8).map((r) => {
    const obj: Record<string, string> = {}
    headers.forEach((h, idx) => {
      obj[h] = r[idx] ?? ''
    })
    return obj
  })

  return {
    rowCount: dataRows.length,
    colCount,
    headers,
    numericColumns,
    sampleRows,
  }
}

function unescapePdfLiteral(s: string): string {
  return s
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))
}

function extractTextOpsFromPdfContent(content: string): string {
  const chunks: string[] = []
  // 匹配 BT ... ET 文本块中的 (...) Tj 与 [...] TJ 操作符
  const btBlocks = content.match(/BT[\s\S]*?ET/g) || [content]
  for (const block of btBlocks) {
    // 1) [...] TJ 数组文本
    for (const m of block.matchAll(/\[([\s\S]*?)\]\s*TJ/g)) {
      const inner = m[1]
      const parts: string[] = []
      for (const lit of inner.matchAll(/\(((?:\\.|[^\\()])*)\)/g)) {
        parts.push(unescapePdfLiteral(lit[1]))
      }
      if (parts.length > 0) chunks.push(parts.join(''))
    }
    // 2) (...) Tj / ' / " 单字符串文本
    for (const m of block.matchAll(/\(((?:\\.|[^\\()])*)\)\s*(?:Tj|'|")/g)) {
      chunks.push(unescapePdfLiteral(m[1]))
    }
  }
  return chunks
    .join(' ')
    .replace(/[^\x20-\x7E\u4E00-\u9FFF\n\t·±×÷≤≥≈αβγδεμÅ°%]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 纯内置零依赖 PDF 文本抽取（支持 FlateDecode 压缩流与明文流） */
export function extractPdfTextFallback(bytes: Uint8Array): string {
  const latin1 = Buffer.from(bytes).toString('latin1')
  const parts: string[] = []
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g

  let match: RegExpExecArray | null
  let streamCount = 0
  while ((match = streamRe.exec(latin1)) !== null && streamCount < 250) {
    streamCount++
    const headerSlice = latin1.slice(Math.max(0, match.index - 320), match.index)
    const rawChunk = Buffer.from(match[1], 'latin1')
    let decoded = ''

    if (/\/FlateDecode\b/.test(headerSlice)) {
      try {
        decoded = inflateSync(rawChunk).toString('latin1')
      } catch {
        try {
          decoded = inflateRawSync(rawChunk).toString('latin1')
        } catch {
          continue
        }
      }
    } else if (!/\/DCTDecode|\/JPXDecode|\/CCITTFaxDecode/.test(headerSlice)) {
      decoded = match[1]
    }

    if (decoded && (decoded.includes('Tj') || decoded.includes('TJ'))) {
      const txt = extractTextOpsFromPdfContent(decoded)
      if (txt.length >= 8) parts.push(txt)
    }
  }

  return parts.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

const RESIDUE_FALSE_POSITIVES = new Set([
  'H2O', 'D2O', 'CO2', 'O2', 'N2', 'P2X', 'P2Y', 'G2M', 'S1P', 'C5A',
  'T1D', 'T2D', 'F18', 'C14', 'P32', 'S35', 'I125', 'M13', 'T7', 'A20',
  'V1A', 'V1B', 'K10', 'K20',
])

/** 从任意科研文本或表格中抽取标准生物实体编号、关键量化指标与残基突变/位点 */
export function extractBiomedicalSignals(text: string): {
  entities: string[]
  metrics: string[]
  residues: string[]
} {
  const entities: string[] = []
  const seenEnt = new Set<string>()
  const addEnt = (v: string) => {
    const k = v.trim()
    if (!k || seenEnt.has(k.toLowerCase()) || entities.length >= 24) return
    seenEnt.add(k.toLowerCase())
    entities.push(k)
  }

  for (const m of text.matchAll(/\bPMID\s*[:#]?\s*(\d{5,9})\b/gi)) addEnt(`PMID:${m[1]}`)
  for (const m of text.matchAll(/\b(PMC\d{4,10})\b/gi)) addEnt(m[1].toUpperCase())
  for (const m of text.matchAll(/\b(10\.\d{4,9}\/[^\s,;)\]"'<>]+)/gi)) {
    addEnt(`DOI:${m[1].replace(/[.,;]+$/, '')}`)
  }
  for (const m of text.matchAll(/\bPDB\s*[:#]?\s*([0-9][A-Za-z0-9]{3})\b/gi)) addEnt(`PDB:${m[1].toUpperCase()}`)
  for (const m of text.matchAll(/\b(?:EMD[-:\s]?|EMDB[:\s#]?)(\d{4,6})\b/gi)) addEnt(`EMD-${m[1]}`)
  for (const m of text.matchAll(/\bUniProt\s*[:#]?\s*([OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9](?:[A-Z][A-Z0-9]{2}[0-9]){1,2})\b/gi)) {
    addEnt(`UniProt:${m[1].toUpperCase()}`)
  }
  for (const m of text.matchAll(/\b(NCT\d{8})\b/gi)) addEnt(m[1].toUpperCase())
  for (const m of text.matchAll(/\b(CHEMBL\d{1,10})\b/gi)) addEnt(m[1].toUpperCase())

  const metrics: string[] = []
  const seenMet = new Set<string>()
  const addMet = (v: string) => {
    const clean = v.replace(/\s+/g, ' ').trim()
    if (!clean || seenMet.has(clean.toLowerCase()) || metrics.length >= 16) return
    seenMet.add(clean.toLowerCase())
    metrics.push(clean)
  }

  const metricRegexes = [
    /\b(?:IC50|EC50|Ki|Kd|Km|T1\/2)\s*[=≈<>≤≥:]\s*\d+(?:\.\d+)?\s*(?:pM|nM|uM|µM|mM|mN\/m|pA|nA|pS)\b/gi,
    /\b\d+(?:\.\d+)?\s*(?:Å|Angstrom|angstroms|mN\/m|pS)\b/gi,
    /\b[pP]\s*[<≤=]\s*0?\.\d+(?:e-?\d+)?\b/g,
    /\bR\^?2\s*[=≈]\s*0?\.\d+\b/gi,
    /\b(?:fold[- ]?change|FC)\s*[=≈<>:]\s*\d+(?:\.\d+)?x?\b/gi,
    /\bn\s*=\s*\d{1,6}\b/g,
  ]
  for (const re of metricRegexes) {
    for (const m of text.matchAll(re)) addMet(m[0])
  }

  const residues: string[] = []
  const seenRes = new Set<string>()
  const addRes = (v: string) => {
    const clean = v.trim()
    if (!clean || seenRes.has(clean.toLowerCase()) || residues.length >= 20) return
    seenRes.add(clean.toLowerCase())
    residues.push(clean)
  }

  // 1) 单字母点突变（如 G22S, D528N, K412A, R528H）
  for (const m of text.matchAll(/\b([ACDEFGHIKLMNPQRSTVWY])(\d{2,4})([ACDEFGHIKLMNPQRSTVWY])\b/g)) {
    if (m[1] === m[3]) continue
    const label = `${m[1]}${m[2]}${m[3]}`
    if (RESIDUE_FALSE_POSITIVES.has(label.toUpperCase())) continue
    addRes(label)
  }
  // 2) 三字母氨基酸位点（如 Asp528, Glu528, Gly22, Asp528Asn）
  for (const m of text.matchAll(/\b(Ala|Arg|Asn|Asp|Cys|Gln|Glu|Gly|His|Ile|Leu|Lys|Met|Phe|Pro|Ser|Thr|Trp|Tyr|Val)[- ]?(\d{1,4})(?:(Ala|Arg|Asn|Asp|Cys|Gln|Glu|Gly|His|Ile|Leu|Lys|Met|Phe|Pro|Ser|Thr|Trp|Tyr|Val))?\b/g)) {
    const label = m[3] ? `${m[1]}${m[2]}${m[3]}` : `${m[1]}${m[2]}`
    addRes(label)
  }
  // 3) 显式 residue / 残基 位点编号
  for (const m of text.matchAll(/(?:residues?|sites?|position|残基|位点)\s*#?(\d{1,4})\b/gi)) {
    const num = m[1]
    if (!residues.some((r) => r.includes(num))) addRes(`Res${num}`)
  }

  return { entities, metrics, residues }
}

function fmtNum(n: number): string {
  if (Math.abs(n) >= 1000 || (Math.abs(n) > 0 && Math.abs(n) < 0.001)) return n.toExponential(2)
  return Number(n.toFixed(3)).toString()
}

/** 离线规则解析：为 CSV/TSV 实验数据表生成统计摘要与显著极值候选卡片 */
export function buildHeuristicTableCards(
  filename: string,
  table: LocalImportTableSummary,
  signals: { entities: string[]; metrics: string[]; residues?: string[] }
): LocalImportCandidate[] {
  const stem = filename.replace(/\.[^.]+$/, '').slice(0, 32)
  const baseTags = ['本地实验表', stem]
  const candidates: LocalImportCandidate[] = []

  const numSummaries = table.numericColumns
    .slice(0, 5)
    .map((c) => `${c.name}: 均值 ${fmtNum(c.mean)} (中位 ${fmtNum(c.median)}, 范围 ${fmtNum(c.min)}~${fmtNum(c.max)})`)

  candidates.push({
    id: `local-tbl-overview`,
    kind: 'source',
    title: `实验数据集概览：${stem}（${table.rowCount} 行 × ${table.colCount} 列）`,
    content: [
      `字段：${table.headers.slice(0, 8).join(', ')}${table.headers.length > 8 ? ' 等' : ''}。`,
      numSummaries.length > 0 ? `核心数值分布：${numSummaries.slice(0, 3).join('；')}。` : '以分类/文本记录为主。',
    ].join(' '),
    detail: [
      `[本地实验表格 · ${filename}]`,
      `总计 ${table.rowCount} 条观测记录，${table.colCount} 个字段。`,
      numSummaries.length > 0 ? `数值列统计：\n- ${numSummaries.join('\n- ')}` : '',
      signals.entities.length > 0 ? `检测到实体编号：${signals.entities.join(', ')}` : '',
      signals.residues && signals.residues.length > 0 ? `检测到残基位点：${signals.residues.join(', ')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    sourceRef: signals.entities[0] || `Local:${filename}`,
    confidence: 0.85,
    tags: baseTags,
    metrics: numSummaries.slice(0, 3),
    residues: (signals.residues || []).slice(0, 8),
  })

  // 为前 2 个最具分析价值的数值列生成定量特征证据卡
  for (const col of table.numericColumns.slice(0, 2)) {
    candidates.push({
      id: `local-tbl-col-${col.name}`,
      kind: 'evidence',
      title: `${stem} · ${col.name} 定量分布（${fmtNum(col.min)} ~ ${fmtNum(col.max)}）`,
      content: `在 ${col.count} 条有效实验观测中，${col.name} 均值为 ${fmtNum(col.mean)}，中位数为 ${fmtNum(col.median)}，极值区间 [${fmtNum(col.min)}, ${fmtNum(col.max)}]。`,
      detail: `[本地实验统计 · ${filename}] 指标「${col.name}」有效样本量 n=${col.count}，均值=${fmtNum(col.mean)}，中位数=${fmtNum(col.median)}，最小值=${fmtNum(col.min)}，最大值=${fmtNum(col.max)}。`,
      sourceRef: `Local:${filename}`,
      confidence: 0.85,
      tags: [...baseTags, col.name.slice(0, 18)],
      metrics: [`${col.name} mean=${fmtNum(col.mean)}`, `n=${col.count}`],
    })
  }

  return candidates
}

/** 离线规则解析：为 PDF / 文本手稿生成结构化候选卡片 */
export function buildHeuristicTextCards(
  filename: string,
  text: string,
  signals: { entities: string[]; metrics: string[]; residues?: string[] },
  fileKind: LocalFileKind
): LocalImportCandidate[] {
  const stem = filename.replace(/\.[^.]+$/, '').slice(0, 32)
  const baseTags = [fileKind === 'pdf' ? '本地PDF' : '本地文档', stem]
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p.length >= 40)

  const candidates: LocalImportCandidate[] = []

  // 主文献/手稿总览卡
  const lead = paragraphs[0] || text.slice(0, 320)
  candidates.push({
    id: 'local-doc-overview',
    kind: 'source',
    title: `本地手稿摘要：${stem}`.slice(0, 58),
    content: lead.slice(0, 380),
    detail: [
      `[本地文档 · ${filename}]`,
      signals.entities.length > 0 ? `识别实体：${signals.entities.join(', ')}` : '',
      signals.residues && signals.residues.length > 0 ? `残基位点：${signals.residues.join(', ')}` : '',
      signals.metrics.length > 0 ? `关键数值：${signals.metrics.join(' · ')}` : '',
      text.slice(0, 900),
    ]
      .filter(Boolean)
      .join('\n\n'),
    sourceRef: signals.entities[0] || `Local:${filename}`,
    confidence: 0.78,
    tags: baseTags,
    metrics: signals.metrics.slice(0, 5),
    residues: (signals.residues || []).slice(0, 8),
  })

  // 挑选含数值或显著结果关键词的段落生成证据卡（最多 3 条）
  const findingParas = paragraphs
    .slice(1)
    .filter((p) => /\d|result|show|demonstrate|suggest|significant|resolution|inhibit|activat|abolish|control|mutant|结论|表明|显著|分辨率|突变|对照/i.test(p))
    .slice(0, 3)

  findingParas.forEach((p, idx) => {
    const pSig = extractBiomedicalSignals(p)
    candidates.push({
      id: `local-doc-finding-${idx + 1}`,
      kind: 'evidence',
      title: `${stem} 关键发现 #${idx + 1}${pSig.metrics[0] ? ` (${pSig.metrics[0]})` : ''}`.slice(0, 58),
      content: p.slice(0, 380),
      detail: `[本地文档摘录 · ${filename}]\n\n${p.slice(0, 1000)}`,
      sourceRef: pSig.entities[0] || signals.entities[0] || `Local:${filename}`,
      confidence: 0.75,
      tags: baseTags,
      metrics: pSig.metrics.slice(0, 4),
      residues: pSig.residues.slice(0, 6),
    })
  })

  return candidates
}

const STOP_TOKENS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'were', 'was', 'are', 'have', 'has',
  'not', 'but', 'into', 'than', 'using', 'used', 'show', 'shown', 'data', 'local', 'file',
  'table', 'sample', 'result', 'results', 'study', 'analysis', 'value', 'mean', 'median',
])

function extractMatchTokens(text: string): Set<string> {
  const out = new Set<string>()
  for (const m of text.toLowerCase().matchAll(/[a-z][a-z0-9_-]{2,}/g)) {
    if (!STOP_TOKENS.has(m[0])) out.add(m[0])
  }
  for (const m of text.matchAll(/[\u4e00-\u9fff]{2,4}/g)) {
    out.add(m[0])
  }
  return out
}

function classifyExperimentalVerdict(text: string): {
  verdict: LocalImportReconciliationVerdict
  relation: 'supports' | 'contradicts' | 'relates'
  cueReason: string
} {
  const controlRe = /\b(positive control|negative control|internal standard|scramblase[- ]dead|calibration|baseline|mock|vehicle|empty vector)\b|对照|内标|标定|空白载体|阴性对照|阳性对照/i
  const contradictRe = /\b(abolish(?:ed)?|loss of|no (?:mechanosensitive )?current|no activity|failed to|did not (?:activate|elicit|induce|restore)|contradict|refute|inconsistent|not required|dispensable)\b|未检出|无电流|丧失|无法激活|不支持|反驳|矛盾|阴性结果/i
  const supportRe = /\b(restor(?:ed|es)|activat(?:ed|es)|confirm(?:ed|s)|consistent with|elicit(?:ed|s)|mechanosensitive current|significant(?:ly)? increas|gating|dose[- ]dependent)\b|支持|证实|恢复|激活|诱发|显著增强|吻合/i

  if (controlRe.test(text)) {
    return {
      verdict: 'control_check',
      relation: 'relates',
      cueReason: '包含对照/内标核查线索（建议先核验方法学对照，不直接改写原假说状态）',
    }
  }
  if (contradictRe.test(text)) {
    return {
      verdict: 'contradicts',
      relation: 'contradicts',
      cueReason: '实验结果包含阴性/丧失/未检出等反向证据线索',
    }
  }
  if (supportRe.test(text)) {
    return {
      verdict: 'supports',
      relation: 'supports',
      cueReason: '实验结果包含正向激活/恢复/证实等支持线索',
    }
  }
  return {
    verdict: 'inconclusive',
    relation: 'relates',
    cueReason: '与已有假说共享核心靶点/残基关键词，建议人工复核方向性',
  }
}

/**
 * 湿实验结果与当前会话已有假说/问题节点的启发式对账：
 * 严格遵循只读建议原则——永不自动修改已有假说状态，仅生成待审对账建议与推荐连边。
 */
export function reconcileWithHypothesesHeuristic(
  candidates: LocalImportCandidate[],
  existingNodes: Pick<BoardNode, 'id' | 'kind' | 'title' | 'content' | 'detail' | 'tags'>[],
  detectedResidues: string[] = []
): LocalImportReconciliation[] {
  const targets = existingNodes.filter(
    (n) => n.kind === 'hypothesis' || n.kind === 'question' || n.kind === 'gap'
  )
  if (targets.length === 0 || candidates.length === 0) return []

  const targetMeta = targets.map((t) => {
    const fullText = `${t.title}\n${t.content}\n${t.detail || ''}\n${(t.tags || []).join(' ')}`
    return {
      node: t,
      tokens: extractMatchTokens(fullText),
      residues: new Set(extractBiomedicalSignals(fullText).residues.map((r) => r.toLowerCase())),
    }
  })

  const reconciliations: LocalImportReconciliation[] = []

  for (const c of candidates) {
    if (c.suggestedLink) {
      reconciliations.push({
        candidateId: c.id,
        candidateTitle: c.title,
        hypothesisId: c.suggestedLink.targetNodeId,
        hypothesisTitle: c.suggestedLink.targetTitle,
        relation: c.suggestedLink.relation,
        verdict: c.suggestedLink.verdict,
        rationale: c.suggestedLink.rationale,
        matchedResidues: c.suggestedLink.matchedResidues || [],
        confidence: Math.min(0.95, Math.max(0.5, c.confidence)),
      })
      continue
    }

    const candText = `${c.title}\n${c.content}\n${c.detail}\n${c.tags.join(' ')}`
    const candTokens = extractMatchTokens(candText)
    const candResidues = Array.from(
      new Set([
        ...(c.residues || []),
        ...extractBiomedicalSignals(candText).residues,
        ...(candidates.length <= 2 ? detectedResidues : []),
      ])
    )

    let best: {
      target: (typeof targetMeta)[number]
      score: number
      matchedResidues: string[]
      sharedTokens: string[]
    } | null = null

    for (const tm of targetMeta) {
      const matchedRes = candResidues.filter((r) => tm.residues.has(r.toLowerCase()))
      const shared: string[] = []
      for (const tok of candTokens) {
        if (tm.tokens.has(tok)) shared.push(tok)
      }
      let score = matchedRes.length * 4 + Math.min(shared.length, 6) * 1.1
      if (tm.node.kind === 'hypothesis' && score > 0) score += 0.8
      if (score >= 2.2 && (!best || score > best.score)) {
        best = { target: tm, score, matchedResidues: matchedRes, sharedTokens: shared.slice(0, 4) }
      }
    }

    if (!best) continue

    const { verdict, relation, cueReason } = classifyExperimentalVerdict(candText)
    const matchDesc = [
      best.matchedResidues.length > 0 ? `命中残基 ${best.matchedResidues.join(', ')}` : '',
      best.sharedTokens.length > 0 ? `共享关键词 ${best.sharedTokens.slice(0, 3).join(' / ')}` : '',
    ]
      .filter(Boolean)
      .join('；')
    const rationale = matchDesc ? `${matchDesc} — ${cueReason}` : cueReason
    const conf = Math.min(0.92, Number((0.55 + Math.min(best.score, 8) * 0.045).toFixed(2)))

    c.suggestedLink = {
      targetNodeId: best.target.node.id,
      targetTitle: best.target.node.title,
      relation,
      verdict,
      rationale,
      matchedResidues: best.matchedResidues,
    }

    reconciliations.push({
      candidateId: c.id,
      candidateTitle: c.title,
      hypothesisId: best.target.node.id,
      hypothesisTitle: best.target.node.title,
      relation,
      verdict,
      rationale,
      matchedResidues: best.matchedResidues,
      confidence: conf,
    })
  }

  return reconciliations
}

const LOCAL_EXTRACT_SYSTEM_PROMPT = `你是科研证据墙解析助手。用户上传了一份本地 PDF 手稿或 CSV/TSV 湿实验数据表。
请从内容中提炼 2-6 条高价值、可直接钉上证据墙的结构化卡片（JSON 格式），并与当前案卷已有的假说/问题节点进行湿实验对账。
严格要求：
1. 只提取文本/表格中真实存在的事实、关键数值（分辨率 Å、IC50/Kd、T1/2、p 值、样本量 n、均值/极值）、残基位点/点突变（如 G22S、D528N、Asp528）与实体编号（PMID/DOI/PDB/EMDB/UniProt/NCT/ChEMBL），严禁编造。
2. kind 仅限 "evidence" | "source" | "insight" | "hypothesis" | "gap"。
3. title ≤ 55 字，须含具体对象与关键数值；content ≤ 360 字；detail ≤ 900 字。
4. 若提供了「当前案卷已有假说/问题列表」，可为每张相关卡片附加 suggestedLink：
   - targetNodeId 必须精确复制列表中已有的节点 ID，严禁杜撰。
   - verdict 仅限 "supports" | "contradicts" | "inconclusive" | "control_check"（若仅为内标/对照/方法学验证，必须标为 "control_check" 而非 "supports"/"contradicts"）。
   - relation 仅限 "supports" | "contradicts" | "relates"（control_check 或 inconclusive 时用 "relates"）。
5. 返回严格 JSON：{"cards":[{"kind":"evidence","title":"...","content":"...","detail":"...","sourceRef":"...","confidence":0.85,"tags":["..."],"metrics":["..."],"residues":["G22S"],"suggestedLink":{"targetNodeId":"...","relation":"supports","verdict":"supports","rationale":"..."}}]}`

export async function parseLocalFileToCandidates(
  sessionId: string,
  input: {
    filename: string
    bytes: Uint8Array
    useLlm?: boolean
    maxCards?: number
  }
): Promise<LocalImportParseResult> {
  const row = getSessionRow(sessionId)
  if (!row) throw new Error('session not found')
  if (input.bytes.byteLength === 0) throw new Error('上传文件为空')
  if (input.bytes.byteLength > MAX_FILE_BYTES) throw new Error('文件超过 15 MB 大小限制')

  const filename = String(input.filename || 'upload.txt').trim()
  const ext = filename.toLowerCase().split('.').pop() || ''
  const fileKind: LocalFileKind =
    ext === 'pdf' ? 'pdf' : ext === 'csv' ? 'csv' : ext === 'tsv' ? 'tsv' : 'text'

  const warnings: string[] = []
  let extractedText = ''
  let tableSummary: LocalImportTableSummary | undefined

  if (fileKind === 'csv' || fileKind === 'tsv') {
    const rawText = Buffer.from(input.bytes).toString('utf8')
    tableSummary = parseTabularData(rawText, fileKind === 'tsv' ? '\t' : ',')
    const numLines = tableSummary.numericColumns.map(
      (c) => `- ${c.name}: n=${c.count}, min=${fmtNum(c.min)}, max=${fmtNum(c.max)}, mean=${fmtNum(c.mean)}, median=${fmtNum(c.median)}`
    )
    const sampleLines = tableSummary.sampleRows.map((r) => JSON.stringify(r))
    extractedText = [
      `File: ${filename} (${tableSummary.rowCount} rows x ${tableSummary.colCount} cols)`,
      `Headers: ${tableSummary.headers.join(', ')}`,
      numLines.length ? `Numeric Summary:\n${numLines.join('\n')}` : '',
      sampleLines.length ? `Sample Rows:\n${sampleLines.join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n')
  } else if (fileKind === 'pdf') {
    extractedText = extractPdfTextFallback(input.bytes)
    if (extractedText.length < 80) {
      warnings.push('该 PDF 可能是扫描图片版或采用了特殊字体编码，纯文本抽取内容较少，建议补充文本摘要或转为 CSV/Markdown 导入')
    }
  } else {
    extractedText = Buffer.from(input.bytes).toString('utf8').trim()
  }

  const signals = extractBiomedicalSignals(extractedText)
  const existingNodes = listNodes(sessionId)
  const hypothesisTargets = existingNodes
    .filter((n) => n.kind === 'hypothesis' || n.kind === 'question' || n.kind === 'gap')
    .slice(0, 18)
  const targetById = new Map(hypothesisTargets.map((n) => [n.id, n]))

  const maxCards = Math.min(Math.max(Number(input.maxCards) || 6, 1), 10)
  let candidates: LocalImportCandidate[] = []
  let extractionMode: 'llm' | 'heuristic' = 'heuristic'

  if (input.useLlm !== false && extractedText.length >= 60) {
    try {
      const hypothesisPromptBlock =
        hypothesisTargets.length > 0
          ? [
              '当前案卷已有假说/问题列表（仅用于对账建议，严禁杜撰 ID）：',
              ...hypothesisTargets.map(
                (n) => `- [${n.id}] (${n.kind}) ${n.title} — ${n.content.slice(0, 100)}`
              ),
            ].join('\n')
          : ''

      const userPrompt = [
        `当前案卷主题：${row.title}`,
        `上传文件名：${filename}（类型：${fileKind.toUpperCase()}）`,
        signals.entities.length > 0 ? `预检测实体编号：${signals.entities.join(', ')}` : '',
        signals.residues.length > 0 ? `预检测残基位点：${signals.residues.join(', ')}` : '',
        signals.metrics.length > 0 ? `预检测数值指标：${signals.metrics.join(' · ')}` : '',
        hypothesisPromptBlock,
        `最多提炼 ${maxCards} 张高价值卡片。`,
        '--- 文件解析内容 ---',
        extractedText.slice(0, 10500),
      ]
        .filter(Boolean)
        .join('\n\n')

      const res = await llmJson<{ cards?: any[] }>(
        LOCAL_EXTRACT_SYSTEM_PROMPT,
        userPrompt,
        () => {
          const b = getBudget(sessionId)
          b.llmCalls = (b.llmCalls || 0) + 1
          saveBudget(sessionId, b)
        },
        {
          face: 'investigator',
          onUsage: (u) => {
            const b = getBudget(sessionId)
            b.inputTokens = (b.inputTokens || 0) + (u.inputTokens || 0)
            b.outputTokens = (b.outputTokens || 0) + (u.outputTokens || 0)
            saveBudget(sessionId, b)
          },
        }
      )

      if (res.ok && Array.isArray(res.value?.cards) && res.value.cards.length > 0) {
        const stem = filename.replace(/\.[^.]+$/, '').slice(0, 28)
        const validKinds = new Set<NodeKind>(['question', 'hypothesis', 'evidence', 'insight', 'source', 'gap'])
        const validVerdicts = new Set<LocalImportReconciliationVerdict>([
          'supports',
          'contradicts',
          'inconclusive',
          'control_check',
        ])
        const validRelations = new Set(['supports', 'contradicts', 'relates'])

        candidates = res.value.cards.slice(0, maxCards).map((c, idx) => {
          const kind: NodeKind = validKinds.has(c?.kind) ? c.kind : 'evidence'
          const rawTags = Array.isArray(c?.tags) ? c.tags.map((t: unknown) => String(t).trim()).filter(Boolean) : []
          const tags = Array.from(new Set(['本地导入', stem, ...rawTags])).slice(0, 6)
          const cardText = `${c?.title || ''} ${c?.content || ''} ${c?.detail || ''}`
          const llmResidues = Array.isArray(c?.residues)
            ? c.residues.map((r: unknown) => String(r).trim()).filter(Boolean)
            : []
          const residues = Array.from(
            new Set([...llmResidues, ...extractBiomedicalSignals(cardText).residues])
          ).slice(0, 8)

          let suggestedLink: LocalImportSuggestedLink | undefined
          const rawLink = c?.suggestedLink
          if (rawLink && typeof rawLink.targetNodeId === 'string') {
            const targetNode = targetById.get(rawLink.targetNodeId)
            if (targetNode) {
              const verdict: LocalImportReconciliationVerdict = validVerdicts.has(rawLink.verdict)
                ? rawLink.verdict
                : 'inconclusive'
              const relation: 'supports' | 'contradicts' | 'relates' =
                verdict === 'control_check' || verdict === 'inconclusive'
                  ? 'relates'
                  : validRelations.has(rawLink.relation)
                    ? rawLink.relation
                    : verdict === 'contradicts'
                      ? 'contradicts'
                      : 'supports'
              suggestedLink = {
                targetNodeId: targetNode.id,
                targetTitle: targetNode.title,
                relation,
                verdict,
                rationale: String(rawLink.rationale || 'AI 湿实验假说对账建议').slice(0, 200),
                matchedResidues: residues,
              }
            }
          }

          return {
            id: `local-llm-${idx + 1}`,
            kind,
            title: String(c?.title || `${stem} 线索 #${idx + 1}`).slice(0, 60),
            content: String(c?.content || '').slice(0, 400),
            detail: String(c?.detail || c?.content || '').slice(0, 1200),
            sourceRef: String(c?.sourceRef || signals.entities[0] || `Local:${filename}`).slice(0, 80),
            confidence: typeof c?.confidence === 'number' ? Math.max(0.1, Math.min(1, c.confidence)) : 0.8,
            tags,
            metrics: Array.isArray(c?.metrics) ? c.metrics.map(String).slice(0, 5) : [],
            residues,
            suggestedLink,
          }
        })
        extractionMode = 'llm'
      } else if (!res.ok) {
        warnings.push(`AI 提炼降级为本地规则解析（${res.error.slice(0, 80)}）`)
      }
    } catch (e) {
      warnings.push(`AI 提炼降级为本地规则解析（${e instanceof Error ? e.message.slice(0, 80) : '未知错误'}）`)
    }
  }

  if (candidates.length === 0) {
    candidates = tableSummary
      ? buildHeuristicTableCards(filename, tableSummary, signals)
      : buildHeuristicTextCards(filename, extractedText || filename, signals, fileKind)
  }

  const reconciliations = reconcileWithHypothesesHeuristic(candidates, existingNodes, signals.residues)

  return {
    filename,
    fileKind,
    sizeBytes: input.bytes.byteLength,
    extractionMode,
    previewText: extractedText.slice(0, 1200),
    tableSummary,
    detectedEntities: signals.entities,
    detectedMetrics: signals.metrics,
    detectedResidues: signals.residues,
    reconciliations,
    warnings,
    candidates,
  }
}
