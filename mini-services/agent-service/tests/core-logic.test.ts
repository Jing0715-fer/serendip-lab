import { describe, expect, test } from 'bun:test'
import { decodeEntities, extractJson, oneLine, truncObs } from '../src/util'
import { normalizeSourceRef } from '../src/source-registry'
import * as dbFacade from '../src/db'
import { computeBoardDigest, type BoardEdge, type BoardNode } from '../src/db'
import {
  collectExistingRefs,
  deduplicateWatchCandidates,
  extractSessionWatchKeywords,
  type WatchCandidate,
} from '../src/literature-watch'
import { deflateSync } from 'node:zlib'
import {
  auditBoardStructure,
  classifyPubmedStatus,
  computeHealthScore,
} from '../src/board-health'
import {
  buildHeuristicTableCards,
  buildHeuristicTextCards,
  extractBiomedicalSignals,
  extractPdfTextFallback,
  parseTabularData,
  reconcileWithHypothesesHeuristic,
  type LocalImportCandidate,
} from '../src/local-import'
import {
  buildChimeraXScript,
  extractResidueSites,
  parseResidueLabels,
} from '../../../src/lib/chimerax-export'
import {
  computeQuestionSwimlanes,
  computeSilentBoardPulse,
} from '../../../src/lib/silent-audit'
import {
  briefFilename,
  buildBriefHtml,
} from '../../../src/lib/brief-html'
import {
  findDuplicateCitations,
  selectBackboneSubgraph,
  selectContradictionSubgraph,
} from '../../../src/lib/dedup'
import {
  buildHypothesisFocusedBriefMarkdown,
  traceCausalChain,
} from '../../../src/lib/causal-chain'
import {
  CARD_H,
  CARD_W,
  hasOverlapOrCramped,
  layoutBoard,
  layoutCausalHierarchy,
} from '../../../src/components/canvas/board-layout'

function makeNode(partial: Partial<BoardNode> & { id: string }): BoardNode {
  return {
    id: partial.id,
    sessionId: partial.sessionId ?? 'sess-test',
    kind: partial.kind ?? 'evidence',
    title: partial.title ?? `Node ${partial.id}`,
    content: partial.content ?? 'Sample scientific finding.',
    sourceRef: partial.sourceRef ?? '',
    sourceUrl: partial.sourceUrl ?? '',
    confidence: partial.confidence ?? 0.8,
    status: partial.status ?? 'confirmed',
    tags: partial.tags ?? [],
    x: partial.x ?? 0,
    y: partial.y ?? 0,
    starred: partial.starred ?? false,
    createdAt: partial.createdAt ?? 1_700_000_000_000,
    updatedAt: partial.updatedAt ?? 1_700_000_000_000,
  }
}

function makeEdge(
  id: string,
  source: string,
  target: string,
  relation: BoardEdge['relation'] = 'supports',
  label = ''
): BoardEdge {
  return {
    id,
    sessionId: 'sess-test',
    source,
    target,
    relation,
    label,
    createdAt: 1_700_000_000_000,
  }
}

describe('util.ts core helpers', () => {
  test('extractJson parses fenced JSON, smart quotes, raw newlines, and trailing commas', () => {
    const raw = [
      'Here is the output:',
      '```json',
      '{',
      '  “title”: "Line 1',
      'Line 2",',
      '  "items": [1, 2, 3,],',
      '}',
      '```',
      'trailing commentary',
    ].join('\n')

    const parsed = extractJson<{ title: string; items: number[] }>(raw)
    expect(parsed).not.toBeNull()
    expect(parsed?.title).toBe('Line 1\nLine 2')
    expect(parsed?.items).toEqual([1, 2, 3])
  })

  test('extractJson recovers first complete object when followed by extra text', () => {
    const parsed = extractJson<{ action: string; score: number }>(
      '{"action":"finish","score":0.92} extra note {not json'
    )
    expect(parsed).toEqual({ action: 'finish', score: 0.92 })
  })

  test('decodeEntities, oneLine, and truncObs behave deterministically', () => {
    expect(decodeEntities('A &amp; B &lt;C&gt; &quot;D&quot; &#39;E&#39;')).toBe('A & B <C> "D" \'E\'')
    expect(oneLine('hello   \n\t  world', 8)).toBe('hello wo…')
    const truncated = truncObs({ payload: 'x'.repeat(200) }, 60)
    expect(truncated.endsWith('…(truncated)')).toBe(true)
    expect(truncated.length).toBeLessThanOrEqual(60)
  })
})

describe('source-registry normalizeSourceRef', () => {
  test('normalizes biomedical identifiers and URLs accurately', () => {
    expect(normalizeSourceRef('PMID: 38123456')).toEqual({ refKey: 'PMID:38123456', kind: 'pmid' })
    expect(normalizeSourceRef('PMC10987654')).toEqual({ refKey: 'PMCID:PMC10987654', kind: 'pmcid' })
    expect(normalizeSourceRef('doi:10.1038/s41586-024-00001-x.')).toEqual({
      refKey: 'DOI:10.1038/s41586-024-00001-x',
      kind: 'doi',
    })
    expect(normalizeSourceRef('UniProt:P04637')).toEqual({ refKey: 'UNIPROT:P04637', kind: 'uniprot' })
    expect(normalizeSourceRef('PDB:7usw')).toEqual({ refKey: 'PDB:7USW', kind: 'pdb' })
    expect(normalizeSourceRef('NCBI Gene:7157')).toEqual({ refKey: 'GENE:7157', kind: 'gene' })
    expect(normalizeSourceRef('ClinVar:12345')).toEqual({ refKey: 'CLINVAR:12345', kind: 'clinvar' })
    expect(normalizeSourceRef('taxid:9606')).toEqual({ refKey: 'TAXID:9606', kind: 'taxid' })
    expect(normalizeSourceRef('W2100837269')).toEqual({ refKey: 'OPENALEX:W2100837269', kind: 'openalex' })
    expect(normalizeSourceRef('NCT04283461')).toEqual({ refKey: 'NCT:NCT04283461', kind: 'nct' })
    expect(normalizeSourceRef('EMD-26789')).toEqual({ refKey: 'EMD-26789', kind: 'emdb' })
    expect(normalizeSourceRef('ChEMBL:25')).toEqual({ refKey: 'CHEMBL25', kind: 'chembl' })
    expect(normalizeSourceRef('https://example.com/paper,')).toEqual({
      refKey: 'URL:https://example.com/paper',
      kind: 'url',
    })
    expect(normalizeSourceRef('   ')).toBeNull()
  })
})

describe('computeBoardDigest (narrative sync fingerprint)', () => {
  test('is deterministic and invariant to input array order and coordinates', () => {
    const n1 = makeNode({ id: 'n1', kind: 'question', title: 'Q1', tags: ['b', 'a'], x: 10, y: 20 })
    const n2 = makeNode({ id: 'n2', kind: 'evidence', title: 'E1', sourceRef: 'PMID:38123456', x: 50, y: 60 })
    const e1 = makeEdge('e1', 'n2', 'n1', 'supports')

    const d1 = computeBoardDigest([n1, n2], [e1])
    const d2 = computeBoardDigest(
      [
        { ...n2, x: 999, y: -400 },
        { ...n1, tags: ['a', 'b'], x: -120, y: 800 },
      ],
      [e1]
    )
    expect(d1).toBe(d2)
    expect(d1.startsWith('2:1:')).toBe(true)
  })

  test('changes when content, status, starred, tags, or edges change', () => {
    const n1 = makeNode({ id: 'n1', title: 'H1', kind: 'hypothesis', starred: false })
    const n2 = makeNode({ id: 'n2', title: 'E1', kind: 'evidence' })
    const e1 = makeEdge('e1', 'n2', 'n1', 'supports')

    const base = computeBoardDigest([n1, n2], [e1])
    expect(computeBoardDigest([{ ...n1, starred: true }, n2], [e1])).not.toBe(base)
    expect(computeBoardDigest([{ ...n1, status: 'contradicted' }, n2], [e1])).not.toBe(base)
    expect(computeBoardDigest([{ ...n1, content: 'Updated mechanism' }, n2], [e1])).not.toBe(base)
    expect(computeBoardDigest([n1, n2], [makeEdge('e1', 'n2', 'n1', 'contradicts')])).not.toBe(base)
  })
})

describe('dedup & conflict subgraph algorithms', () => {
  test('findDuplicateCitations groups nodes sharing the same PMID or DOI', () => {
    const a = makeNode({ id: 'a', kind: 'evidence', sourceRef: 'PMID:38123456' })
    const b = makeNode({ id: 'b', kind: 'source', sourceRef: 'PMID:38123456' })
    const c = makeNode({ id: 'c', kind: 'evidence', sourceRef: 'PMID:99999999' })

    const res = findDuplicateCitations([a, b, c])
    expect(res.groups.length).toBe(1)
    expect(res.groups[0].label).toBe('PMID:38123456')
    expect(res.groups[0].nodes.map((n) => n.id).sort()).toEqual(['a', 'b'])
    expect(res.duplicateNodeIds.has('a')).toBe(true)
    expect(res.duplicateNodeIds.has('b')).toBe(true)
    expect(res.duplicateNodeIds.has('c')).toBe(false)
  })

  test('selectContradictionSubgraph isolates disconnected conflict clusters and 1-hop context', () => {
    const q1 = makeNode({ id: 'q1', kind: 'question', title: 'Root Q' })
    const h1 = makeNode({ id: 'h1', kind: 'hypothesis', title: 'H1', status: 'contradicted' })
    const e1 = makeNode({ id: 'e1', kind: 'evidence', title: 'Refutes H1' })
    const h2 = makeNode({ id: 'h2', kind: 'hypothesis', title: 'H2' })
    const e2 = makeNode({ id: 'e2', kind: 'evidence', title: 'Refutes H2' })
    const unrelated = makeNode({ id: 'u1', kind: 'source', title: 'Unrelated' })

    const edges = [
      makeEdge('ed1', 'e1', 'h1', 'contradicts'),
      makeEdge('ed2', 'h1', 'q1', 'supports'),
      makeEdge('ed3', 'e2', 'h2', 'contradicts'),
    ]

    const sub = selectContradictionSubgraph([q1, h1, e1, h2, e2, unrelated], edges)
    expect(sub.contradictEdgeCount).toBe(2)
    expect(sub.clusters.length).toBe(2)
    expect(sub.coreCount).toBe(4) // h1, e1, h2, e2
    expect(sub.nodes.some((n) => n.id === 'q1')).toBe(true) // 1-hop context
    expect(sub.nodes.some((n) => n.id === 'u1')).toBe(false) // excluded
  })

  test('selectBackboneSubgraph trims low-degree peripheral evidence on large boards', () => {
    const nodes: BoardNode[] = [
      makeNode({ id: 'q', kind: 'question' }),
      makeNode({ id: 'h', kind: 'hypothesis', confidence: 0.85 }),
      makeNode({ id: 'g', kind: 'gap' }),
    ]
    const edges: BoardEdge[] = [makeEdge('e0', 'h', 'q', 'supports')]
    for (let i = 0; i < 15; i++) {
      nodes.push(makeNode({ id: `ev-${i}`, kind: 'evidence', confidence: 0.4, starred: false }))
    }

    const backbone = selectBackboneSubgraph(nodes, edges)
    expect(backbone.nodes.length).toBeLessThan(nodes.length)
    expect(backbone.nodes.some((n) => n.id === 'q')).toBe(true)
    expect(backbone.nodes.some((n) => n.id === 'h')).toBe(true)
    expect(backbone.nodes.some((n) => n.id === 'g')).toBe(true)
  })
})

describe('literature-watch keyword extraction & deduplication', () => {
  test('extractSessionWatchKeywords prioritizes biomedical symbols and builds query', () => {
    const nodes = [
      makeNode({ id: 'q1', kind: 'question', title: 'TMC1 mechanotransduction gating in hair cells', starred: true }),
      makeNode({ id: 'h1', kind: 'hypothesis', title: 'CIB2 stabilizes TMC1 channel pore', tags: ['Cryo-EM', 'PMID:123456'] }),
      makeNode({ id: 'e1', kind: 'evidence', title: 'TMIE lipid binding regulates TMC1 conductance' }),
    ]
    const { query, suggestedKeywords } = extractSessionWatchKeywords('TMC1听觉通道机制调研', nodes)
    expect(suggestedKeywords[0]).toBe('TMC1')
    expect(suggestedKeywords).not.toContain('PMID')
    expect(query).toContain('TMC1')
  })

  test('collectExistingRefs & deduplicateWatchCandidates filter existing PMID/DOI and prefer PubMed over bioRxiv', () => {
    const existing = collectExistingRefs([
      makeNode({ id: 'n1', sourceRef: 'PMID:39000001', content: 'See 10.1038/s41586-026-00001-1' }),
      makeNode({ id: 'n2', sourceUrl: 'https://pubmed.ncbi.nlm.nih.gov/39000002/' }),
    ])
    expect(existing.pmids.has('39000001')).toBe(true)
    expect(existing.pmids.has('39000002')).toBe(true)
    expect(existing.dois.has('10.1038/s41586-026-00001-1')).toBe(true)

    const mk = (p: Partial<WatchCandidate>): WatchCandidate => ({
      id: p.id ?? 'x',
      source: p.source ?? 'pubmed',
      title: p.title ?? 'Paper',
      abstract: '',
      journal: 'Nature',
      publishedDate: p.publishedDate ?? '2026-12-20',
      firstAuthor: 'Lee',
      pmid: p.pmid ?? '',
      doi: p.doi ?? '',
      preprintId: '',
      url: '',
      sourceRef: '',
    })

    const candidates: WatchCandidate[] = [
      mk({ id: 'dup-pmid', source: 'pubmed', pmid: '39000001', title: 'Already in board' }),
      mk({ id: 'dup-doi', source: 'biorxiv', doi: '10.1038/s41586-026-00001-1', title: 'Already by DOI' }),
      mk({ id: 'shared-pre', source: 'biorxiv', doi: '10.1101/2026.12.01.999999', title: 'Preprint version', publishedDate: '2026-12-10' }),
      mk({ id: 'shared-pub', source: 'pubmed', pmid: '39999999', doi: '10.1101/2026.12.01.999999', title: 'Peer-reviewed version', publishedDate: '2026-12-18' }),
      mk({ id: 'fresh-pre', source: 'biorxiv', doi: '10.1101/2026.12.22.111111', title: 'Brand new preprint', publishedDate: '2026-12-22' }),
    ]

    const { items, skippedExisting } = deduplicateWatchCandidates(candidates, existing)
    expect(skippedExisting).toBe(2)
    expect(items.length).toBe(2)
    expect(items[0].id).toBe('fresh-pre')
    expect(items[1].id).toBe('shared-pub')
  })
})

describe('board-health structural audit & retraction classification', () => {
  test('auditBoardStructure detects missing sources, invalid edges, duplicates, and orphans', () => {
    const nodes = [
      makeNode({ id: 'q1', kind: 'question', title: 'Main Q' }),
      makeNode({ id: 'e1', kind: 'evidence', title: 'No source finding', content: 'Plain text claim', sourceRef: '', sourceUrl: '' }),
      makeNode({ id: 'e2', kind: 'evidence', title: 'Paper A copy 1', sourceRef: 'PMID:38000001' }),
      makeNode({ id: 'e3', kind: 'source', title: 'Paper A copy 2', sourceRef: 'PMID:38000001' }),
      makeNode({ id: 'orphan', kind: 'insight', title: 'Unlinked insight', sourceRef: 'DOI:10.1038/x' }),
    ]
    const edges = [
      makeEdge('ed1', 'e2', 'q1', 'supports'),
      makeEdge('ed2', 'e2', 'q1', 'supports'),
      makeEdge('ed3', 'e1', 'e1', 'relates'),
      makeEdge('ed4', 'e3', 'missing-id', 'relates'),
    ]
    const audit = auditBoardStructure(nodes, edges)
    expect(audit.missingSourceNodes.map((x) => x.id)).toEqual(['e1'])
    expect(audit.invalidEdges.length).toBe(3)
    expect(audit.invalidEdges.map((x) => x.reason).sort()).toEqual(['dangling_endpoint', 'duplicate_edge', 'self_loop'])
    expect(audit.duplicateGroups.length).toBe(1)
    expect(audit.duplicateGroups[0].refKey).toBe('PMID:38000001')
    expect(audit.orphanNodes.some((x) => x.id === 'orphan')).toBe(true)
  })

  test('classifyPubmedStatus and computeHealthScore flag retractions and errata accurately', () => {
    expect(classifyPubmedStatus(['Journal Article', 'Retracted Publication'], 'Old claim')?.severity).toBe('retracted')
    expect(classifyPubmedStatus(['Published Erratum'], 'Correction to Fig 2')?.severity).toBe('erratum')
    expect(classifyPubmedStatus(['Journal Article'], 'Normal paper')).toBeNull()

    const perfect = computeHealthScore({ missingSource: 0, orphanNodes: 0, invalidEdges: 0, duplicateGroups: 0, retractionAlerts: 0 })
    expect(perfect).toBe(100)
    const risky = computeHealthScore({ missingSource: 2, orphanNodes: 2, invalidEdges: 1, duplicateGroups: 1, retractionAlerts: 1 })
    expect(risky).toBeLessThan(80)
  })
})

describe('causal-chain BFS tracing & focused brief export', () => {
  test('traceCausalChain extracts bidirectional upstream/downstream paths within maxDepth and classifies roles', () => {
    const q = makeNode({ id: 'q', kind: 'question', title: 'How does TMC1 gate?' })
    const h = makeNode({ id: 'h', kind: 'hypothesis', title: 'Lipid tension opens TMC1', confidence: 0.85 })
    const eSup = makeNode({ id: 'eSup', kind: 'evidence', title: 'Cryo-EM lipid density', sourceRef: 'PMID:38111111' })
    const sSrc = makeNode({ id: 'sSrc', kind: 'source', title: 'Raw EMDB map', sourceRef: 'EMD-12345' })
    const eCon = makeNode({ id: 'eCon', kind: 'evidence', title: 'Mutant still conducts', status: 'contradicted' })
    const gap = makeNode({ id: 'gap', kind: 'gap', title: 'Need lipid-free reconstitution' })
    const unrelated = makeNode({ id: 'u', kind: 'evidence', title: 'Unrelated paper' })

    const edges = [
      makeEdge('ed1', 'sSrc', 'eSup', 'supports'),
      makeEdge('ed2', 'eSup', 'h', 'supports'),
      makeEdge('ed3', 'eCon', 'h', 'contradicts'),
      makeEdge('ed4', 'h', 'q', 'answers'),
      makeEdge('ed5', 'h', 'gap', 'derives'),
    ]

    const chain1 = traceCausalChain('h', [q, h, eSup, sSrc, eCon, gap, unrelated], edges, { maxDepth: 1 })
    expect(chain1).not.toBeNull()
    expect(chain1!.chainNodeIds.has('sSrc')).toBe(false) // 2 hops away
    expect(chain1!.chainNodeIds.has('eSup')).toBe(true)
    expect(chain1!.chainNodeIds.has('u')).toBe(false)

    const chainFull = traceCausalChain('h', [q, h, eSup, sSrc, eCon, gap, unrelated], edges, { maxDepth: 4 })
    expect(chainFull!.chainNodeIds.has('sSrc')).toBe(true)
    expect(chainFull!.chainNodeIds.has('u')).toBe(false)
    expect(chainFull!.supportingNodes.map((n) => n.id)).toContain('eSup')
    expect(chainFull!.contradictingNodes.map((n) => n.id)).toContain('eCon')
    expect(chainFull!.gapNodes.map((n) => n.id)).toEqual(['gap'])
    expect(chainFull!.questionNodes.map((n) => n.id)).toEqual(['q'])

    const md = buildHypothesisFocusedBriefMarkdown({ sessionTitle: 'TMC1 Case', chain: chainFull! })
    expect(md).toContain('# 单假说专题论证简报：Lipid tension opens TMC1')
    expect(md).toContain('Cryo-EM lipid density')
    expect(md).toContain('Mutant still conducts')
    expect(md).toContain('Need lipid-free reconstitution')
    expect(md).not.toContain('Unrelated paper')
  })
})

describe('local-import PDF/CSV/TSV parsing & biomedical signal extraction', () => {
  test('parseTabularData parses quoted CSV and TSV with numeric column stats', () => {
    const csv = [
      'Compound,Target,IC50_nM,Resolution_A,Note',
      'CMP-01,PDB:7USW,12.5,2.8,"High affinity, cryo-EM"',
      'CMP-02,PDB:8ABC,25.0,3.1,"Moderate"',
      'CMP-03,UniProt:Q8TDI8,50.0,3.4,"Baseline"',
    ].join('\n')

    const summary = parseTabularData(csv)
    expect(summary.rowCount).toBe(3)
    expect(summary.colCount).toBe(5)
    expect(summary.headers).toEqual(['Compound', 'Target', 'IC50_nM', 'Resolution_A', 'Note'])
    expect(summary.sampleRows[0].Note).toBe('High affinity, cryo-EM')
    const ic50 = summary.numericColumns.find((c) => c.name === 'IC50_nM')
    expect(ic50).toBeDefined()
    expect(ic50!.min).toBe(12.5)
    expect(ic50!.median).toBe(25)
    expect(ic50!.max).toBe(50)

    const tsv = 'Gene\tFoldChange\tPValue\nTMC1\t4.2\t0.001\nCIB2\t2.8\t0.012'
    const tsvSummary = parseTabularData(tsv)
    expect(tsvSummary.rowCount).toBe(2)
    expect(tsvSummary.headers).toEqual(['Gene', 'FoldChange', 'PValue'])
  })

  test('extractPdfTextFallback decodes FlateDecode PDF streams with TJ/Tj operators', () => {
    const contentStream = 'BT /F1 12 Tf (TMC1 cryo-EM structure PDB:7USW at 2.8 A resolution) Tj [(IC50 = 14.2 nM, ) -20 (PMID:38999111)] TJ ET'
    const compressed = deflateSync(Buffer.from(contentStream, 'latin1'))
    const pdfBuf = Buffer.concat([
      Buffer.from('%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode /Length ' + compressed.length + ' >>\nstream\n', 'latin1'),
      compressed,
      Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1'),
    ])

    const text = extractPdfTextFallback(pdfBuf)
    expect(text).toContain('TMC1 cryo-EM structure PDB:7USW')
    expect(text).toContain('IC50 = 14.2 nM')
    expect(text).toContain('PMID:38999111')
  })

  test('extractBiomedicalSignals and heuristic card builders produce structured candidates with residues', () => {
    const sample =
      'Cryo-EM analysis of TMC1 (UniProt:Q8TDI8, PDB:7USW, EMD-26745) resolved the pore at 2.8 Å resolution (p < 0.001). ' +
      'Mutants G22S, D528N and Asp528 abolished gating in H2O buffer, while M13 phage control stayed intact. ' +
      'The inhibitor showed IC50 = 14.5 nM and Kd = 3.2 nM (PMID:38999111, DOI:10.1038/s41586-026-00099-1).'
    const signals = extractBiomedicalSignals(sample)
    expect(signals.entities).toContain('PMID:38999111')
    expect(signals.entities).toContain('PDB:7USW')
    expect(signals.entities).toContain('EMD-26745')
    expect(signals.entities).toContain('UniProt:Q8TDI8')
    expect(signals.metrics.some((m) => /IC50/i.test(m))).toBe(true)
    expect(signals.metrics.some((m) => /2\.8/.test(m))).toBe(true)
    expect(signals.residues).toContain('G22S')
    expect(signals.residues).toContain('D528N')
    expect(signals.residues).toContain('Asp528')
    expect(signals.residues).not.toContain('H2O')
    expect(signals.residues).not.toContain('M13')

    const textCards = buildHeuristicTextCards('assay_report.pdf', sample, signals, 'pdf')
    expect(textCards.length).toBeGreaterThan(0)
    expect(textCards[0].residues).toContain('G22S')

    const tbl = parseTabularData('Sample,IC50_nM,PDB\nS1,12.5,7USW\nS2,48.0,8ABC')
    const tableCards = buildHeuristicTableCards('screen.csv', tbl, {
      entities: ['PDB:7USW'],
      metrics: ['IC50 = 12.5 nM'],
      residues: ['D528N'],
    })
    expect(tableCards.length).toBeGreaterThanOrEqual(2)
    expect(tableCards[0].kind).toBe('source')
    expect(tableCards[1].kind).toBe('evidence')
  })

  test('reconcileWithHypothesesHeuristic classifies control_check, contradicts, and supports without mutating existing nodes', () => {
    const existing = [
      makeNode({
        id: 'h-mscl',
        kind: 'hypothesis',
        title: 'MscL-G22S 可作为同一膜片张力内标',
        content: '在蛋白脂质体中使用 MscL G22S 进行张力标定与 scramblase-dead 对照验证',
        status: 'exploring',
      }),
      makeNode({
        id: 'h-tmc1',
        kind: 'hypothesis',
        title: 'TMC1 D528N 决定孔道力门控电导',
        content: '预测 TMC1 D528N 突变体在膜张力下呈现机械门控离子电流',
        status: 'exploring',
      }),
    ]

    const candidates: LocalImportCandidate[] = [
      {
        id: 'c-ctrl',
        kind: 'evidence',
        title: 'MscL G22S internal standard calibration in proteoliposomes',
        content: 'MscL G22S positive control and scramblase-dead control calibrated T1/2 = 11.2 mN/m.',
        detail: '',
        sourceRef: 'Local:patch.csv',
        confidence: 0.85,
        tags: ['本地实验表'],
        metrics: ['T1/2 = 11.2 mN/m'],
        residues: ['G22S'],
      },
      {
        id: 'c-neg',
        kind: 'evidence',
        title: 'TMC1 D528N mutant patch-clamp recording',
        content: 'TMC1 D528N completely abolished mechanosensitive current (no current detected under stretch).',
        detail: '',
        sourceRef: 'Local:patch.csv',
        confidence: 0.88,
        tags: ['本地实验表'],
        metrics: ['n=12'],
        residues: ['D528N'],
      },
      {
        id: 'c-pos',
        kind: 'evidence',
        title: 'WT TMC1 D528N rescue assay restored gating',
        content: 'Co-expression restored TMC1 D528N mechanosensitive current and confirmed gating.',
        detail: '',
        sourceRef: 'Local:rescue.csv',
        confidence: 0.84,
        tags: ['本地实验表'],
        metrics: [],
        residues: ['D528N'],
      },
    ]

    const recs = reconcileWithHypothesesHeuristic(candidates, existing, ['G22S', 'D528N'])
    expect(recs.length).toBe(3)
    const ctrlRec = recs.find((r) => r.candidateId === 'c-ctrl')!
    expect(ctrlRec.hypothesisId).toBe('h-mscl')
    expect(ctrlRec.verdict).toBe('control_check')
    expect(ctrlRec.relation).toBe('relates')
    expect(ctrlRec.matchedResidues).toContain('G22S')

    const negRec = recs.find((r) => r.candidateId === 'c-neg')!
    expect(negRec.hypothesisId).toBe('h-tmc1')
    expect(negRec.verdict).toBe('contradicts')
    expect(negRec.relation).toBe('contradicts')

    const posRec = recs.find((r) => r.candidateId === 'c-pos')!
    expect(posRec.hypothesisId).toBe('h-tmc1')
    expect(posRec.verdict).toBe('supports')
    expect(posRec.relation).toBe('supports')

    // 严禁自动覆写已有假说状态
    expect(existing[0].status).toBe('exploring')
    expect(existing[1].status).toBe('exploring')
  })
})

describe('chimerax-export .cxc generation & residue extraction', () => {
  test('extractResidueSites and buildChimeraXScript generate runnable scripts for PDB, EMDB, and AlphaFold', () => {
    const sites = extractResidueSites('TMC1 D528N and MscL G22S plus Glu528 and residue 412, ignore H2O and P2X')
    expect(sites.map((s) => s.label)).toEqual(['D528N', 'G22S', 'Glu528', 'Res412'])

    const pdbScript = buildChimeraXScript({
      type: 'pdb',
      id: '7usw',
      label: 'PDB 7USW',
      title: 'Cryo-EM structure of TMC1',
      residues: ['G22S', 'D528N'],
      noteTitle: 'TMC1 孔道结构证据',
    })
    expect(pdbScript).toContain('open 7USW')
    expect(pdbScript).toContain('select :22,:528')
    expect(pdbScript).toContain('label sel residues')
    expect(pdbScript).toContain('view sel pad 0.25')

    const emdbScript = buildChimeraXScript({
      type: 'emdb',
      id: 'EMD-26745',
      linkedIds: ['PDB:7USW'],
    })
    expect(emdbScript).toContain('open emdb:26745')
    expect(emdbScript).toContain('open 7USW')

    const afScript = buildChimeraXScript({
      type: 'alphafold',
      id: 'Q8TDI8',
    })
    expect(afScript).toContain('open Q8TDI8 from alphafold')
    expect(afScript).toContain('color bfactor palette alphafold')
  })

  test('enforces residue false-positive filters, 16-site cap, and .cxc format without residues or linked PDB', () => {
    const sites = extractResidueSites(
      'KRAS G12V, Asp528Asn, 残基 615, ignore A10A H2O CO2 M13 T7 P2X S1P'
    )
    expect(sites.map((s) => s.label)).toEqual(['G12V', 'Asp528Asn', 'Res615'])
    expect(parseResidueLabels(['G12V', 'D528N']).map((s) => s.resNum)).toEqual([12, 528])

    const manyMutations = Array.from({ length: 24 }, (_, i) => `A${100 + i}G`).join(' ')
    expect(extractResidueSites(manyMutations).length).toBe(16)

    const noResPdb = buildChimeraXScript({
      type: 'pdb',
      id: '8abc',
      label: 'PDB 8ABC',
      title: 'Apo channel',
      noteTitle: 'Apo state note',
      linkedIds: ['EMD-10001'],
    })
    expect(noResPdb).toContain('# Target: PDB 8ABC')
    expect(noResPdb).toContain('# Title: Apo channel')
    expect(noResPdb).toContain('# Evidence Note: Apo state note')
    expect(noResPdb).toContain('# Linked IDs: EMD-10001')
    expect(noResPdb).toContain('open 8ABC')
    expect(noResPdb).toContain('\nview\n')
    expect(noResPdb).not.toContain('select :')

    const standaloneEmdb = buildChimeraXScript({
      type: 'emdb',
      id: 'EMD-30001',
    })
    expect(standaloneEmdb).toContain('open emdb:30001')
    expect(standaloneEmdb).not.toContain('show #2 cartoons')
  })
})

describe('board-layout core question single-column spacing', () => {
  test('layoutBoard aligns 5 question nodes in a single vertical column with generous gaps', () => {
    const questions = Array.from({ length: 5 }, (_, i) =>
      makeNode({ id: `q${i}`, kind: 'question', title: `Q${i}` })
    )
    const hyps = Array.from({ length: 6 }, (_, i) =>
      makeNode({ id: `h${i}`, kind: 'hypothesis', title: `H${i}` })
    )
    const edges = [
      makeEdge('e1', 'h0', 'q0', 'supports'),
      makeEdge('e2', 'h1', 'q1', 'supports'),
      makeEdge('e3', 'h2', 'q2', 'supports'),
    ]
    const pos = layoutBoard([...questions, ...hyps], edges)
    const qXs = new Set(questions.map((q) => pos[q.id].x))
    expect(qXs.size).toBe(1)

    const qYs = questions.map((q) => pos[q.id].y).sort((a, b) => a - b)
    for (let i = 1; i < qYs.length; i++) {
      expect(qYs[i] - qYs[i - 1] - CARD_H).toBeGreaterThanOrEqual(110)
    }

    const qX = pos[questions[0].id].x
    const minHypX = Math.min(...hyps.map((h) => pos[h.id].x))
    expect(minHypX - (qX + CARD_W)).toBeGreaterThanOrEqual(240)

    const laidOut = [...questions, ...hyps].map((n) => ({ ...n, position: pos[n.id] }))
    expect(hasOverlapOrCramped(laidOut)).toBe(false)

    const causalPos = layoutCausalHierarchy([...questions, ...hyps], edges)
    const causalLaidOut = [...questions, ...hyps].map((n) => ({ ...n, position: causalPos[n.id] }))
    expect(hasOverlapOrCramped(causalLaidOut)).toBe(false)

    const legacyStaggered = questions.map((q, i) => ({
      ...q,
      position: { x: i < 3 ? 0 : 296, y: (i % 3) * 188 },
    }))
    expect(hasOverlapOrCramped(legacyStaggered)).toBe(true)
  })
})

describe('silent-audit zero-LLM board health pulse', () => {
  test('stays quiet when board is healthy and surfaces attention capsule when anomalies exist', () => {
    const q = makeNode({ id: 'q1', kind: 'question', title: 'Core Q' })
    const h = makeNode({ id: 'h1', kind: 'hypothesis', title: 'Hyp 1' })
    const e1 = makeNode({ id: 'e1', kind: 'evidence', title: 'Ev 1', sourceRef: 'PMID:38123456' })
    const e2 = makeNode({ id: 'e2', kind: 'evidence', title: 'Ev 2', sourceRef: 'PMID:38123457' })
    const healthyEdges = [
      makeEdge('ed1', 'h1', 'q1', 'answers'),
      makeEdge('ed2', 'e1', 'h1', 'supports'),
      makeEdge('ed3', 'e2', 'h1', 'supports'),
    ]
    const clean = computeSilentBoardPulse([q, h, e1, e2], healthyEdges, {
      dupGroupsCount: 0,
      unverifiedCount: 0,
    })
    expect(clean.score).toBe(100)
    expect(clean.needsAttention).toBe(false)

    const missingSrc = makeNode({ id: 'e3', kind: 'evidence', title: 'No ref', sourceRef: '', sourceUrl: '' })
    const orphan = makeNode({ id: 'o1', kind: 'insight', title: 'Orphan insight' })
    const noisyEdges = [
      ...healthyEdges,
      makeEdge('ed-dup', 'e1', 'h1', 'supports'),
      makeEdge('ed-bad', 'e3', 'non-existent', 'relates'),
    ]
    const pulse = computeSilentBoardPulse([q, h, e1, e2, missingSrc, orphan], noisyEdges, {
      dupGroupsCount: 2,
      unverifiedCount: 3,
    })
    expect(pulse.needsAttention).toBe(true)
    expect(pulse.score).toBeLessThan(90)
    expect(pulse.invalidEdgeCount).toBe(2)
    expect(pulse.missingSourceCount).toBe(1)
    expect(pulse.orphanCount).toBe(2)
    expect(pulse.topIssueHint).toContain('异常边')
  })

  test('respects empty board, <4 node orphan exemption, kind-scoped missingSource, and score<95 attention gate', () => {
    const empty = computeSilentBoardPulse([], [])
    expect(empty.score).toBe(100)
    expect(empty.needsAttention).toBe(false)
    expect(empty.totalIssues).toBe(0)

    // < 4 nodes: disconnected nodes are not flagged as orphans; question/hypothesis/gap without sourceRef are exempt
    const smallBoard = [
      makeNode({ id: 'q1', kind: 'question', sourceRef: '', sourceUrl: '' }),
      makeNode({ id: 'h1', kind: 'hypothesis', sourceRef: '', sourceUrl: '' }),
      makeNode({ id: 'g1', kind: 'gap', sourceRef: '', sourceUrl: '' }),
    ]
    const smallPulse = computeSilentBoardPulse(smallBoard, [])
    expect(smallPulse.orphanCount).toBe(0)
    expect(smallPulse.missingSourceCount).toBe(0)
    expect(smallPulse.score).toBe(100)
    expect(smallPulse.needsAttention).toBe(false)

    // Single orphan on 4-node board -> penalty 2, score 98 -> still stays quiet (score >= 95)
    const mildNodes = [
      makeNode({ id: 'q1', kind: 'question' }),
      makeNode({ id: 'h1', kind: 'hypothesis' }),
      makeNode({ id: 'e1', kind: 'evidence', sourceRef: 'PMID:38123456' }),
      makeNode({ id: 'o1', kind: 'insight' }),
    ]
    const mildPulse = computeSilentBoardPulse(mildNodes, [
      makeEdge('ed1', 'h1', 'q1', 'answers'),
      makeEdge('ed2', 'e1', 'h1', 'supports'),
    ])
    expect(mildPulse.orphanCount).toBe(1)
    expect(mildPulse.score).toBe(98)
    expect(mildPulse.needsAttention).toBe(false)

    // Self-loop edge + missing source evidence pushes score below 95 -> triggers attention capsule
    const badNodes = [
      ...mildNodes,
      makeNode({ id: 'e2', kind: 'evidence', sourceRef: '', sourceUrl: '' }),
    ]
    const badPulse = computeSilentBoardPulse(badNodes, [
      makeEdge('ed1', 'h1', 'q1', 'answers'),
      makeEdge('ed2', 'e1', 'h1', 'supports'),
      makeEdge('ed-self', 'e2', 'e2', 'relates'),
    ])
    expect(badPulse.invalidEdgeCount).toBe(1)
    expect(badPulse.missingSourceCount).toBe(1)
    expect(badPulse.score).toBeLessThan(95)
    expect(badPulse.needsAttention).toBe(true)
  })

  test('computeQuestionSwimlanes attributes lane.conflictCount accurately per question subgraph', () => {
    const q1 = makeNode({ id: 'q1', kind: 'question', title: 'Gating mechanism?' })
    const q2 = makeNode({ id: 'q2', kind: 'question', title: 'Subunit stoichiometry?' })
    const h1 = makeNode({ id: 'h1', kind: 'hypothesis', title: 'Lipid-gated', status: 'contradicted' })
    const e1 = makeNode({ id: 'e1', kind: 'evidence', title: 'Refuting patch data' })
    const h2 = makeNode({ id: 'h2', kind: 'hypothesis', title: 'Homodimer model', status: 'strong' })
    const e2 = makeNode({ id: 'e2', kind: 'evidence', title: 'Cryo-EM dimer density', status: 'strong' })

    // Single question returns empty swimlanes
    expect(computeQuestionSwimlanes([q1, h1], [makeEdge('e0', 'h1', 'q1', 'answers')])).toEqual([])

    const lanes = computeQuestionSwimlanes(
      [q1, q2, h1, e1, h2, e2],
      [
        makeEdge('ed1', 'h1', 'q1', 'answers'),
        makeEdge('ed2', 'e1', 'h1', 'contradicts'),
        makeEdge('ed3', 'h2', 'q2', 'answers'),
        makeEdge('ed4', 'e2', 'h2', 'supports'),
      ]
    )
    expect(lanes.length).toBe(2)

    const lane1 = lanes.find((l) => l.question.id === 'q1')!
    const lane2 = lanes.find((l) => l.question.id === 'q2')!
    expect(lane1.count).toBe(3)
    // 1 contradicts edge + 1 contradicted node status = 2 conflict signals
    expect(lane1.conflictCount).toBe(2)
    expect(lane2.count).toBe(3)
    expect(lane2.conflictCount).toBe(0)
  })
})

describe('brief-html single-card / focused export regression', () => {
  test('briefFilename sanitizes title and buildBriefHtml renders title & body without arg-order swap', () => {
    expect(briefFilename('专题简报-TMC1/D528N:分析')).toBe('Serendip简报-专题简报-TMC1-D528N-分析.html')

    const html = buildBriefHtml({
      session: {
        id: 'sess-brief',
        title: '专题简报：TMC1 门控假说',
        phase: 'done',
        status: 'done',
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        ready: true,
        budget: { maxSteps: 40, maxMinutes: 15 },
      },
      narrative: '## 核心结论\nTMC1 孔道依赖脂质张力打开 (PMID:38123456)。',
      questions: [],
      nodes: [
        makeNode({
          id: 'h1',
          kind: 'hypothesis',
          title: 'TMC1 门控假说',
          content: '膜张力拉动跨膜螺旋打开离子孔道。',
          sourceRef: 'PMID:38123456',
          status: 'strong',
        }) as any,
      ],
      edges: [],
    })
    expect(html).toContain('<!DOCTYPE html>')
    expect(html).toContain('<title>专题简报：TMC1 门控假说 · Serendip Lab 调查简报</title>')
    expect(html).toContain('TMC1 孔道依赖脂质张力打开')
    expect(html).toContain('https://pubmed.ncbi.nlm.nih.gov/38123456/')
  })
})

describe('db.ts 5-module facade contracts (f6a3b89 regression)', () => {
  test('re-exports complete API surface from all 5 domain submodules', () => {
    const requiredFunctions = [
      // connection
      'defaultMeta', 'defaultBudget', 'touchSession', 'insertMessage', 'listMessages', 'insertActivity', 'listActivity',
      // sessions
      'createSession', 'getSessionRow', 'updateSessionFields', 'computeBoardDigest', 'getNarrativeSnapshot',
      'saveNarrativeSnapshot', 'getMeta', 'saveMeta', 'getBudget', 'saveBudget', 'getPlan', 'savePlan',
      'getDirections', 'saveDirections', 'updateExperimentMatrixRow', 'mapSessionFull', 'listSessionSummaries',
      'deleteSession', 'computeStats', 'importSessionSnapshot',
      // board
      'insertNode', 'listNodes', 'findNodeByTitle', 'updateNode', 'deleteNode', 'updateNodeContent',
      'setNodePositions', 'insertEdge', 'insertEdgesBatch', 'listEdges', 'deleteEdge', 'replaceQuestions',
      'listQuestions', 'mergeNodes', 'mergeNodeGroups', 'batchUpdateNodes',
      // artifacts-cache
      'saveToolArtifact', 'getToolArtifact', 'upsertVerifiedSource', 'findVerifiedSource', 'countVerifiedSources',
      'getToolCache', 'saveToolCache',
      // global-index
      'searchCrossSessionNodes', 'importNodesFromSessions', 'buildGlobalEntityIndex',
    ] as const

    for (const fnName of requiredFunctions) {
      expect(typeof (dbFacade as Record<string, unknown>)[fnName]).toBe('function')
    }
    expect(dbFacade.db).toBeDefined()
    expect(Array.isArray(dbFacade.NODE_KINDS)).toBe(true)
    expect(Array.isArray(dbFacade.EDGE_RELATIONS)).toBe(true)
    expect(Array.isArray(dbFacade.EXPERIMENT_VERIFY_STATUSES)).toBe(true)
  })

  test('deleteNode cascades connected edges while keeping unrelated edges and logs activity', () => {
    const session = dbFacade.createSession('db-facade-delete-node')
    try {
      const a = dbFacade.insertNode(session.id, { kind: 'evidence', title: 'Node A', content: 'A body' })
      const b = dbFacade.insertNode(session.id, { kind: 'hypothesis', title: 'Node B', content: 'B body' })
      const c = dbFacade.insertNode(session.id, { kind: 'question', title: 'Node C', content: 'C body' })

      dbFacade.insertEdge(session.id, a.id, b.id, 'supports')
      dbFacade.insertEdge(session.id, c.id, a.id, 'relates')
      dbFacade.insertEdge(session.id, b.id, c.id, 'answers')

      expect(dbFacade.listEdges(session.id).length).toBe(3)

      const deleted = dbFacade.deleteNode(session.id, a.id)
      expect(deleted).toBe(true)
      expect(dbFacade.deleteNode(session.id, 'non-existent-id')).toBe(false)

      const remainingNodes = dbFacade.listNodes(session.id)
      expect(remainingNodes.map((n) => n.id).sort()).toEqual([b.id, c.id].sort())

      const remainingEdges = dbFacade.listEdges(session.id)
      expect(remainingEdges.length).toBe(1)
      expect(remainingEdges[0].source).toBe(b.id)
      expect(remainingEdges[0].target).toBe(c.id)

      const activities = dbFacade.listActivity(session.id)
      expect(activities.some((act) => act.summary.includes('Node A'))).toBe(true)
    } finally {
      dbFacade.deleteSession(session.id)
    }
  })

  test('saveToolCache/getToolCache and upsertVerifiedSource/findVerifiedSource overwrite idempotently', () => {
    const session = dbFacade.createSession('db-facade-cache-sources')
    try {
      const cacheKey = 'pubmed_search:{"q":"TMC1"}'
      expect(dbFacade.getToolCache(session.id, cacheKey)).toBeUndefined()

      dbFacade.saveToolCache(session.id, cacheKey, 'pubmed_search', { ok: true, results: [{ pmid: '1' }] })
      expect(dbFacade.getToolCache(session.id, cacheKey)).toEqual({ ok: true, results: [{ pmid: '1' }] })

      // Overwrite same cache key idempotently
      dbFacade.saveToolCache(session.id, cacheKey, 'pubmed_search', { ok: true, results: [{ pmid: '1' }, { pmid: '2' }] })
      expect(dbFacade.getToolCache(session.id, cacheKey)).toEqual({ ok: true, results: [{ pmid: '1' }, { pmid: '2' }] })

      // Upsert verified source, preserve non-empty metadata on empty update, overwrite on non-empty update
      expect(dbFacade.findVerifiedSource(session.id, 'PMID:38123456')).toBeNull()
      dbFacade.upsertVerifiedSource(session.id, {
        refKey: 'PMID:38123456',
        kind: 'pmid',
        title: 'Original Paper Title',
        url: 'https://pubmed.ncbi.nlm.nih.gov/38123456/',
        tool: 'pubmed_search',
      })
      expect(dbFacade.countVerifiedSources(session.id)).toBe(1)

      dbFacade.upsertVerifiedSource(session.id, {
        refKey: 'PMID:38123456',
        kind: 'pmid',
        title: '',
        url: '',
        tool: 'pubmed_fetch',
      })
      const afterEmpty = dbFacade.findVerifiedSource(session.id, 'PMID:38123456')!
      expect(afterEmpty.title).toBe('Original Paper Title')
      expect(afterEmpty.url).toBe('https://pubmed.ncbi.nlm.nih.gov/38123456/')
      expect(dbFacade.countVerifiedSources(session.id)).toBe(1)

      dbFacade.upsertVerifiedSource(session.id, {
        refKey: 'PMID:38123456',
        kind: 'pmid',
        title: 'Updated Paper Title',
        url: 'https://pubmed.ncbi.nlm.nih.gov/38123456/?v=2',
        tool: 'pubmed_fetch',
      })
      const afterOverwrite = dbFacade.findVerifiedSource(session.id, 'PMID:38123456')!
      expect(afterOverwrite.title).toBe('Updated Paper Title')
      expect(afterOverwrite.url).toBe('https://pubmed.ncbi.nlm.nih.gov/38123456/?v=2')
      expect(dbFacade.countVerifiedSources(session.id)).toBe(1)
    } finally {
      dbFacade.deleteSession(session.id)
    }
  })
})
