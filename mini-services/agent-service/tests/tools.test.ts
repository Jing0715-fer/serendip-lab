import { describe, expect, test } from 'bun:test'
import {
  EXTERNAL_TOOLS,
  GRAPH_TOOL_DEFS,
  extractReadableHtml,
  findExternalTool,
  getAllToolDefs,
  toolsDoc,
} from '../src/tools'

describe('tools registry & modular facade', () => {
  test('registers all 19 external tools with unique names and valid JSON schemas', () => {
    expect(EXTERNAL_TOOLS.length).toBe(19)
    const names = EXTERNAL_TOOLS.map((t) => t.name)
    expect(new Set(names).size).toBe(19)

    const expectedDomains = [
      // literature
      'pubmed_search',
      'pubmed_fetch',
      'europepmc_search',
      'preprint_search',
      'europepmc_fulltext',
      'openalex_search',
      'openalex_citations',
      // bio-databases
      'uniprot_search',
      'ncbi_gene',
      'pdb_search',
      'taxonomy_search',
      'alphafold_lookup',
      'string_interactions',
      'emdb_search',
      // clinical-chem
      'clinvar_search',
      'clinicaltrials_search',
      'chembl_lookup',
      // web
      'web_search',
      'web_read',
    ]
    for (const name of expectedDomains) {
      const tool = findExternalTool(name)
      expect(tool).toBeDefined()
      expect(typeof tool?.run).toBe('function')
      expect(tool?.parameters?.type).toBe('object')
    }
  })

  test('registers all 8 graph tools with unique names', () => {
    expect(GRAPH_TOOL_DEFS.length).toBe(8)
    const names = GRAPH_TOOL_DEFS.map((t) => t.name)
    expect(new Set(names).size).toBe(8)
    expect(names).toContain('add_evidence')
    expect(names).toContain('batch_graph_ops')
    expect(names).toContain('finish_task')
  })

  test('getAllToolDefs respects includeGraph and graphOnly flags', () => {
    const all = getAllToolDefs(true, false)
    expect(all.length).toBe(19 + 8)

    const extOnly = getAllToolDefs(false, false)
    expect(extOnly.length).toBe(19)
    expect(extOnly.some((t) => t.name === 'add_evidence')).toBe(false)

    const graphOnly = getAllToolDefs(true, true)
    expect(graphOnly.length).toBe(7)
    expect(graphOnly.some((t) => t.name === 'ask_user')).toBe(false)
    expect(graphOnly.some((t) => t.name === 'add_evidence')).toBe(true)
  })

  test('toolsDoc reflects includeGraph flag', () => {
    const withGraph = toolsDoc(true)
    expect(withGraph).toContain('pubmed_search')
    expect(withGraph).toContain('emdb_search')
    expect(withGraph).toContain('add_evidence')
    expect(withGraph).toContain('batch_graph_ops')

    const withoutGraph = toolsDoc(false)
    expect(withoutGraph).toContain('pubmed_search')
    expect(withoutGraph).not.toContain('- add_evidence |')
    expect(withoutGraph).not.toContain('- finish_task |')
  })
})

describe('external tool input validation (offline / zero network)', () => {
  test('returns structured error on missing required params', async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['pubmed_search', { query: '' }],
      ['pubmed_fetch', { pmids: [] }],
      ['europepmc_search', { query: '   ' }],
      ['preprint_search', { query: '' }],
      ['europepmc_fulltext', { pmcid: '' }],
      ['openalex_search', { query: '' }],
      ['openalex_citations', { identifier: '' }],
      ['uniprot_search', { query: '' }],
      ['ncbi_gene', { term: '' }],
      ['pdb_search', { term: '' }],
      ['taxonomy_search', { term: '' }],
      ['clinvar_search', { term: '' }],
      ['clinicaltrials_search', { query: '' }],
      ['alphafold_lookup', { uniprot: '' }],
      ['string_interactions', { protein: '' }],
      ['emdb_search', { query: '' }],
      ['chembl_lookup', { query: '' }],
      ['web_search', { query: '' }],
      ['web_read', { url: 'ftp://invalid.local/file' }],
    ]

    for (const [name, args] of cases) {
      const tool = findExternalTool(name)
      expect(tool).toBeDefined()
      const res = (await tool!.run(args)) as { error?: string }
      expect(typeof res?.error).toBe('string')
      expect((res?.error || '').length).toBeGreaterThan(0)
    }
  })
})

describe('extractReadableHtml', () => {
  test('extracts title and main article text while stripping script/style/nav/footer', () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>Cryo-EM &amp; Ribosome Dynamics</title>
          <style>body { color: red; }</style>
        </head>
        <body>
          <header>Site Header Nav</header>
          <nav>Menu Link 1 | Menu Link 2</nav>
          <script>window.__tracking = 1;</script>
          <article>
            <h1>Conformational Heterogeneity</h1>
            <p>Cryo-EM resolves 2.4 A states of the complex.</p>
          </article>
          <footer>Copyright 2026</footer>
        </body>
      </html>
    `
    const out = extractReadableHtml(html)
    expect(out.title).toBe('Cryo-EM & Ribosome Dynamics')
    expect(out.text).toContain('Conformational Heterogeneity')
    expect(out.text).toContain('Cryo-EM resolves 2.4 A states')
    expect(out.text).not.toContain('Site Header Nav')
    expect(out.text).not.toContain('window.__tracking')
    expect(out.text).not.toContain('Copyright 2026')
    expect(out.text).not.toContain('color: red')
  })

  test('truncates long text above 12000 chars with ellipsis', () => {
    const longBody = '<main>' + 'A'.repeat(15000) + '</main>'
    const out = extractReadableHtml(longBody)
    expect(out.text.length).toBe(12001)
    expect(out.text.endsWith('…')).toBe(true)
  })
})
