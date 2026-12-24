// tools.ts — §7 外部检索工具统一门面与注册表（按检索域拆分至 ./tools/* 子模块）
import {
  pubmedSearch,
  pubmedFetch,
  europepmcSearch,
  preprintSearch,
  europepmcFulltext,
  openalexSearch,
  openalexCitations,
} from './tools/literature'
import {
  uniprotSearch,
  ncbiGene,
  pdbSearch,
  taxonomySearch,
  alphafoldLookup,
  stringInteractions,
  emdbSearch,
} from './tools/bio-databases'
import {
  clinvarSearch,
  clinicaltrialsSearch,
  chemblLookup,
} from './tools/clinical-chem'
import { webSearch, webRead } from './tools/web'

export { fetchWithRetry } from './tools/http'
export { testWebSearchConnection, extractReadableHtml, type WebSearchTestResult } from './tools/web'

// ---------- 工具注册表（P0：补充标准 JSON Schema 供原生 Tool Calling 使用） ----------
export type ToolSchema = {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export type ToolSpec = {
  name: string
  params: string
  usage: string
  returns: string
  parameters: Record<string, unknown>
  run: (args: any) => Promise<unknown>
}

export const EXTERNAL_TOOLS: ToolSpec[] = [
  {
    name: 'pubmed_search',
    params: '{query: string, max?: number=8}',
    usage: '检索 PubMed 文献（标题/期刊/年份/一作）',
    returns: '{total, results:[{pmid,title,journal,year,firstAuthor}]}',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '英文 PubMed 检索式（支持 MeSH/AND/OR）' },
        max: { type: 'number', description: '返回条数（1-20，默认 8）' },
      },
      required: ['query'],
    },
    run: pubmedSearch,
  },
  {
    name: 'pubmed_fetch',
    params: '{pmids: string[]}（≤5 个）',
    usage: '获取 PubMed 文章完整摘要，并自动尝试补齐 EuropePMC 开放获取全文（前 3 篇自动补 fullText 字段）',
    returns: '{articles:[{pmid,title,abstract,fullText?}], note}',
    parameters: {
      type: 'object',
      properties: {
        pmids: {
          type: 'array',
          items: { type: 'string' },
          description: 'PMID 列表（每次最多 5 个）',
        },
      },
      required: ['pmids'],
    },
    run: pubmedFetch,
  },
  {
    name: 'europepmc_search',
    params: '{query: string, max?: number=8}',
    usage: '检索 Europe PMC（含完整摘要、PMCID、DOI、引用数、开放获取标记）',
    returns: '{total, results:[{pmid,pmcid,doi,title,abstract,journal,year,citations,openAccess}]}',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '英文检索词' },
        max: { type: 'number', description: '返回条数（1-20，默认 8）' },
      },
      required: ['query'],
    },
    run: europepmcSearch,
  },
  {
    name: 'preprint_search',
    params: '{query: string, max?: number=8, server?: biorxiv|medrxiv}',
    usage: '检索 bioRxiv / medRxiv 等最新预印本（覆盖 PubMed 尚未收录的前沿突破，按发表日期倒序）',
    returns: '{total, results:[{preprintId,doi,title,abstract,server,date,firstAuthor,url}]}',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '英文检索词' },
        max: { type: 'number', description: '返回条数（1-20，默认 8）' },
        server: {
          type: 'string',
          enum: ['biorxiv', 'medrxiv'],
          description: '可选：限定 bioRxiv 或 medRxiv',
        },
      },
      required: ['query'],
    },
    run: preprintSearch,
  },
  {
    name: 'europepmc_fulltext',
    params: '{pmcid: string, section?: all|results|methods|discussion|intro}',
    usage: '读取 Europe PMC 开放获取论文全文（可按 results/methods/discussion 精读实验细节与阴性结果）',
    returns: '{pmcid, title, availableSections, abstract, text}',
    parameters: {
      type: 'object',
      properties: {
        pmcid: { type: 'string', description: 'PMCID（如 PMC7095418，来自 europepmc_search）' },
        section: {
          type: 'string',
          enum: ['all', 'results', 'methods', 'discussion', 'intro'],
          description: '可选：优先读取的章节（默认 all）',
        },
      },
      required: ['pmcid'],
    },
    run: europepmcFulltext,
  },
  {
    name: 'openalex_search',
    params: '{query: string, max?: number=8}',
    usage: '检索 OpenAlex（文献热度/引用数/DOI/OpenAlex ID，判断领域活跃度与经典文献）',
    returns: '{results:[{openalexId,title,year,citations,journal,doi}]}',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '英文检索词' },
        max: { type: 'number', description: '返回条数（1-20，默认 8）' },
      },
      required: ['query'],
    },
    run: openalexSearch,
  },
  {
    name: 'openalex_citations',
    params: '{identifier: string, direction?: cited_by|references|both, max?: number=8}',
    usage: 'OpenAlex 双向引用追引：按 DOI/OpenAlex ID/标题查高引后续引用论文（验证/反驳）与前序奠基文献',
    returns: '{anchor, citedBy:[...], references:[...]}',
    parameters: {
      type: 'object',
      properties: {
        identifier: { type: 'string', description: 'DOI（如 10.1038/...）、OpenAlex ID（如 W2741809807）或论文标题' },
        direction: {
          type: 'string',
          enum: ['cited_by', 'references', 'both'],
          description: '追引方向：cited_by（后续引用/反驳）、references（前序奠基）或 both（默认）',
        },
        max: { type: 'number', description: '每个方向返回条数（1-15，默认 8）' },
      },
      required: ['identifier'],
    },
    run: openalexCitations,
  },
  {
    name: 'uniprot_search',
    params: '{query: string, max?: number=5}',
    usage: '检索 UniProt 蛋白（功能注释/基因/物种）',
    returns: '{proteins:[{accession,name,gene,organism,function}]}',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '蛋白名、基因名或 UniProt 检索式' },
        max: { type: 'number', description: '返回条数（1-10，默认 5）' },
      },
      required: ['query'],
    },
    run: uniprotSearch,
  },
  {
    name: 'ncbi_gene',
    params: '{term: string, max?: number=5}',
    usage: '检索 NCBI Gene 数据库（基因符号/描述/物种）',
    returns: '{genes:[{geneId,symbol,description,organism}]}',
    parameters: {
      type: 'object',
      properties: {
        term: { type: 'string', description: '基因检索词（如 TP53 human）' },
        max: { type: 'number', description: '返回条数（1-10，默认 5）' },
      },
      required: ['term'],
    },
    run: ncbiGene,
  },
  {
    name: 'pdb_search',
    params: '{term: string, max?: number=5}',
    usage: '检索 RCSB PDB 结构（蛋白三维结构条目）',
    returns: '{total, entries:[{id,title}]}',
    parameters: {
      type: 'object',
      properties: {
        term: { type: 'string', description: '结构关键词或蛋白名' },
        max: { type: 'number', description: '返回条数（1-10，默认 5）' },
      },
      required: ['term'],
    },
    run: pdbSearch,
  },
  {
    name: 'taxonomy_search',
    params: '{term: string, max?: number=3}',
    usage: '检索 NCBI Taxonomy（物种分类）',
    returns: '{taxa:[{taxid,scientificName,commonName,rank,lineage}]}',
    parameters: {
      type: 'object',
      properties: {
        term: { type: 'string', description: '物种学名或俗名' },
        max: { type: 'number', description: '返回条数（1-10，默认 3）' },
      },
      required: ['term'],
    },
    run: taxonomySearch,
  },
  {
    name: 'clinvar_search',
    params: '{term: string, max?: number=5}',
    usage: '检索 ClinVar 临床变异',
    returns: '{variants:[{id,title}]}',
    parameters: {
      type: 'object',
      properties: {
        term: { type: 'string', description: '基因/疾病/变异检索词' },
        max: { type: 'number', description: '返回条数（1-10，默认 5）' },
      },
      required: ['term'],
    },
    run: clinvarSearch,
  },
  {
    name: 'clinicaltrials_search',
    params: '{query: string, status?: string, max?: number=6}',
    usage: '检索 ClinicalTrials.gov 临床试验（NCT 编号、分期、招募状态、干预措施与主要终点）',
    returns: '{total, trials:[{nctId,title,status,phases,enrollment,conditions,interventions,primaryOutcomes,url}]}',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '靶点、药物、疾病或 NCT 编号' },
        status: { type: 'string', description: '可选状态过滤，如 RECRUITING / COMPLETED / TERMINATED' },
        max: { type: 'number', description: '返回条数（1-15，默认 6）' },
      },
      required: ['query'],
    },
    run: clinicaltrialsSearch,
  },
  {
    name: 'alphafold_lookup',
    params: '{uniprot: string}',
    usage: '查询 AlphaFold DB 蛋白预测结构（平均 pLDDT 置信度、高低置信区比例与 3D 结构入口）',
    returns: '{uniprot, models:[{entryId,gene,organism,sequenceLength,avgPlddt,fractionVeryHigh,fractionVeryLow,cifUrl,url}]}',
    parameters: {
      type: 'object',
      properties: {
        uniprot: { type: 'string', description: 'UniProt Accession（如 P04406、Q8TDI8）' },
      },
      required: ['uniprot'],
    },
    run: alphafoldLookup,
  },
  {
    name: 'string_interactions',
    params: '{protein: string, species?: number=9606, max?: number=10, min_score?: number=400}',
    usage: '查询 STRING 蛋白互作网络（高置信度互作伙伴、实验/数据库/共表达分项得分）',
    returns: '{query, species, interactions:[{proteinA,proteinB,score,experimentalScore,databaseScore,textminingScore,coexpressionScore}], url}',
    parameters: {
      type: 'object',
      properties: {
        protein: { type: 'string', description: '基因或蛋白名（如 TMC1、PIEZO1）' },
        species: { type: 'number', description: 'NCBI 物种 TaxID（默认 9606 人类，小鼠 10090）' },
        max: { type: 'number', description: '返回互作伙伴数（1-20，默认 10）' },
        min_score: { type: 'number', description: '最低综合得分 150-999（默认 400；高置信 700）' },
      },
      required: ['protein'],
    },
    run: stringInteractions,
  },
  {
    name: 'emdb_search',
    params: '{query: string, max?: number=6}',
    usage: '检索 EMDB 冷冻电镜三维密度图（分辨率 Å、重构方法、样品名、拟合 PDB 与文献 PMID）',
    returns: '{total, maps:[{emdbId,title,resolution,method,sampleName,fittedPdbs,pmid,releaseDate,url}]}',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '蛋白/复合物关键词或 EMD-xxxx 编号' },
        max: { type: 'number', description: '返回条数（1-15，默认 6）' },
      },
      required: ['query'],
    },
    run: emdbSearch,
  },
  {
    name: 'chembl_lookup',
    params: '{query: string, mode?: "target"|"molecule", max?: number=8}',
    usage: '查询 ChEMBL 靶点药物机制与高活性小分子探针（IC50/Ki/EC50/Kd nM 值、临床阶段与化学性质）',
    returns: '{mode, query, targets, mechanisms, bioactivities, molecules, url}',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '靶点名、UniProt Accession、小分子名或 CHEMBLxxxx 编号' },
        mode: { type: 'string', enum: ['target', 'molecule'], description: '检索模式：target（默认，按靶点查调节剂与活性）或 molecule（按化合物名查）' },
        max: { type: 'number', description: '返回条数（1-15，默认 8）' },
      },
      required: ['query'],
    },
    run: chemblLookup,
  },
  {
    name: 'web_search',
    params: '{query: string, num?: number=8, recency_days?: number}',
    usage: '通用 Web 搜索（新闻、数据库外信息、综述入口）',
    returns: '{results:[{title,url,snippet,host,date}]}',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键词' },
        num: { type: 'number', description: '返回条数（1-10，默认 8）' },
        recency_days: { type: 'number', description: '可选：限定最近 N 天' },
      },
      required: ['query'],
    },
    run: webSearch,
  },
  {
    name: 'web_read',
    params: '{url: string}',
    usage: '读取网页正文（对搜索结果深读，最多取前 12000 字符；超长自动落盘可分段读取）',
    returns: '{title, url, text}',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '完整的 http/https URL' },
      },
      required: ['url'],
    },
    run: webRead,
  },
]

export const GRAPH_TOOL_DEFS: ToolSchema[] = [
  {
    name: 'add_evidence',
    description: '把确认的事实/假说/洞见/空白钉上证据墙（不消耗检索步数；同 title 自动更新）。',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['question', 'hypothesis', 'evidence', 'insight', 'source', 'gap'] },
        title: { type: 'string', description: '≤60字，具体含对象与关键数值' },
        content: { type: 'string', description: '≤400字，写清核心事实与出处' },
        detail: { type: 'string', description: '≤1200字，2-4句向用户解释该证据的含义、与哪个假说相关及重要性' },
        sourceRef: { type: 'string', description: '可识别编号如 PMID:123456 / DOI:10.x/... / UniProt:P04406 / PDB:6VXX / EMD-12345 / CHEMBL25' },
        sourceUrl: { type: 'string', description: '原文可点击链接' },
        tags: { type: 'array', items: { type: 'string' }, description: '最多 6 个短标签' },
        confidence: { type: 'number', description: '置信度 0-1' },
      },
      required: ['kind', 'title', 'content'],
    },
  },
  {
    name: 'link_evidence',
    description: '在证据墙上用红绳连接两个节点（不消耗检索步数）。',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: '源节点 id 或标题' },
        to: { type: 'string', description: '目标节点 id 或标题' },
        relation: { type: 'string', enum: ['supports', 'contradicts', 'relates', 'derives', 'answers'] },
        label: { type: 'string', description: '可选短关系说明' },
      },
      required: ['from', 'to', 'relation'],
    },
  },
  {
    name: 'update_evidence',
    description: '更新已有证据节点的置信度、状态或内容（不消耗检索步数）。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '已有节点标题' },
        patch: {
          type: 'object',
          properties: {
            confidence: { type: 'number' },
            content: { type: 'string' },
            status: { type: 'string', enum: ['new', 'strong', 'weak', 'contradicted'] },
            tags: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      required: ['title', 'patch'],
    },
  },
  {
    name: 'note_gap',
    description: '记录文献矛盾或未解空白到证据墙（不消耗检索步数）。',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '待查问题或矛盾点' },
        why: { type: 'string', description: '为何重要 / 矛盾所在' },
      },
      required: ['question', 'why'],
    },
  },
  {
    name: 'batch_graph_ops',
    description: '一次性批量提交多条证据节点、关系边、更新或空白记录（推荐在精读完文献后一次性落墙，节省轮次且不消耗检索步数）。',
    parameters: {
      type: 'object',
      properties: {
        ops: {
          type: 'array',
          description: '按顺序执行的图操作列表（最多 20 条）',
          items: {
            type: 'object',
            properties: {
              op: { type: 'string', enum: ['add_evidence', 'link_evidence', 'update_evidence', 'note_gap'] },
              kind: { type: 'string', enum: ['question', 'hypothesis', 'evidence', 'insight', 'source', 'gap'] },
              title: { type: 'string' },
              content: { type: 'string' },
              detail: { type: 'string' },
              sourceRef: { type: 'string' },
              sourceUrl: { type: 'string' },
              tags: { type: 'array', items: { type: 'string' } },
              confidence: { type: 'number' },
              from: { type: 'string' },
              to: { type: 'string' },
              relation: { type: 'string', enum: ['supports', 'contradicts', 'relates', 'derives', 'answers'] },
              label: { type: 'string' },
              patch: { type: 'object' },
              question: { type: 'string' },
              why: { type: 'string' },
            },
            required: ['op'],
          },
        },
      },
      required: ['ops'],
    },
  },
  {
    name: 'read_artifact',
    description: '分段读取被截断并落盘的超长工具观察内容（不消耗检索步数）。',
    parameters: {
      type: 'object',
      properties: {
        artifactId: { type: 'string', description: '工具返回的 artifactId（如 art_xxxxxxxxxxxx）' },
        offset: { type: 'number', description: '起始字符偏移量（默认 0）' },
        limit: { type: 'number', description: '本次读取字符数（默认 4000，最大 8000）' },
      },
      required: ['artifactId'],
    },
  },
  {
    name: 'ask_user',
    description: '向用户询问只有 ta 知道的私有背景或数据约束（会暂停调查等待回复，不消耗预算）。',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '清晰具体的问题' },
        context: { type: 'string', description: '为何需要这条信息' },
      },
      required: ['question'],
    },
  },
  {
    name: 'finish_task',
    description: '结束当前调查任务并提交小结（所有关键事实应先落到证据墙）。',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: '写清获得了什么证据、支持/动摇了什么假说、留下什么疑问' },
      },
      required: ['summary'],
    },
  },
]

export function getAllToolDefs(includeGraph = true, graphOnly = false): ToolSchema[] {
  const ext: ToolSchema[] = EXTERNAL_TOOLS.map((t) => ({
    name: t.name,
    description: `${t.usage}。返回：${t.returns}`,
    parameters: t.parameters,
  }))
  if (graphOnly) {
    return GRAPH_TOOL_DEFS.filter((t) => t.name !== 'ask_user')
  }
  return includeGraph ? [...ext, ...GRAPH_TOOL_DEFS] : ext
}

export function findExternalTool(name: string): ToolSpec | undefined {
  return EXTERNAL_TOOLS.find((t) => t.name === name)
}

/** 生成 investigator 提示词中的工具文档（用于文本 JSON 降级模式） */
export function toolsDoc(includeGraph: boolean): string {
  const lines = EXTERNAL_TOOLS.map((t) => `- ${t.name} | 参数 ${t.params} | 用途：${t.usage} | 返回：${t.returns}`)
  if (includeGraph) {
    lines.push(
      '- add_evidence | 参数 {kind: question/hypothesis/evidence/insight/source/gap, title(≤60字), content(≤400字), detail?(≤1200字，2-4句向用户解释该证据的含义与重要性), sourceUrl?(原文链接), sourceRef?(可识别格式如 PMID:123456 / DOI:10.x / UniProt:P04406), tags?, confidence?(0-1), level?(user|rct|cohort|animal|invitro|computational)} | 用途：把确认的事实/假说/洞见钉上证据墙（不消耗检索步数） | 返回：{ok, nodeId}',
      '- link_evidence | 参数 {from: 节点id或标题, to: 节点id或标题, relation: supports/contradicts/relates/derives/answers, label?} | 用途：连接证据与假说/问题（不消耗检索步数） | 返回：{ok} 或 {error, candidates}',
      '- update_evidence | 参数 {title, patch:{confidence?, content?, status?, level?, tags?}} | 用途：更新已有证据（不消耗检索步数） | 返回：{ok}',
      '- note_gap | 参数 {question, why} | 用途：记录未解之谜/空白（不消耗检索步数） | 返回：{ok, nodeId}',
      '- batch_graph_ops | 参数 {ops:[{op:add_evidence|link_evidence|update_evidence|note_gap, ...}]} | 用途：一次性批量落墙与建边（推荐，不消耗检索步数） | 返回：{ok, results}',
      '- read_artifact | 参数 {artifactId, offset?:0, limit?:4000} | 用途：分段读取被截断落盘的超长工具观察（不消耗检索步数） | 返回：{artifactId, content, hasMore}',
      '- ask_user | 参数 {question, context?} | 用途：向用户要只有 ta 知道的信息（调查暂停等待） | 返回：{ok, question}',
      '- finish_task | 参数 {summary} | 用途：结束当前任务并总结 | 返回：{ok}'
    )
  }
  return lines.join('\n')
}
