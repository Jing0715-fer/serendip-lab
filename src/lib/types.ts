// Serendip Lab · 共享领域类型（与 docs/ARCHITECTURE.md §2 保持一致，前后端唯一真源）

export type SessionPhase =
  | 'interview'
  | 'planning'
  | 'investigating'
  | 'synthesizing'
  | 'awaiting_user'
  | 'done';

export type AgentStatus =
  | 'idle'
  | 'thinking'
  | 'running'
  | 'paused'
  | 'awaiting_user'
  | 'done'
  | 'error'
  | 'interrupted';

export type NodeKind =
  | 'question'
  | 'hypothesis'
  | 'evidence'
  | 'insight'
  | 'source'
  | 'gap'
  | 'topic';

export type EdgeRelation =
  | 'supports'
  | 'contradicts'
  | 'relates'
  | 'derives'
  | 'answers';

/** 证据等级（Task 20）：调查员钉证据时标注的研究类型等级
 *  user 用户一手数据 > rct 临床RCT > cohort 队列研究 > animal 动物因果
 *  > invitro 体外/细胞 > computational 计算推断；null = 未定级（老数据不显示徽章） */
export type EvidenceLevel = 'user' | 'rct' | 'cohort' | 'animal' | 'invitro' | 'computational';

export type BoardNode = {
  id: string;
  kind: NodeKind;
  title: string;
  content: string;
  /** 详细说明：点击卡片后展示的深度解读（agent 生成，≤1200 字） */
  detail: string | null;
  tags: string[];
  sourceUrl: string | null;
  sourceRef: string | null;
  /** 证据等级：仅 evidence 卡使用；null/缺省 = 未定级 */
  level?: EvidenceLevel | null;
  confidence: number | null;
  starred: boolean;
  pinnedBy: 'agent' | 'user';
  status: 'new' | 'strong' | 'weak' | 'contradicted';
  createdAt: number;
  position: { x: number; y: number } | null;
};

export type BoardEdge = {
  id: string;
  source: string;
  target: string;
  relation: EdgeRelation;
  label: string | null;
};

export type ChatMessage = {
  id: string;
  role: 'user' | 'assistant' | 'system';
  kind: 'chat' | 'question' | 'steer' | 'steer_ack' | 'notice' | 'synthesis';
  content: string;
  data: Record<string, unknown> | null;
  createdAt: number;
};

export type ResearchQuestion = {
  id: string;
  text: string;
  rationale: string;
  scores: { novelty: number; feasibility: number; impact: number };
  recommended: boolean;
  evidenceRefs: string[];
};

export type PlanTask = {
  id: string;
  goal: string;
  why: string;
  queries: string[];
  toolsHint: string[];
  expectedEvidence: string;
  done: boolean;
  summary?: string;
};

export type Plan = {
  round: number;
  focusQuestion: string;
  tasks: PlanTask[];
  hypotheses: { title: string; basis: string }[];
};

/* ---------------- 深研方向（Task 12：从证据链提炼研究方向 + 研究计划） ---------------- */

export type DirectionPlanStep = {
  step: string;
  detail: string;
  duration?: string;
};

export type DirectionLiterature = {
  ref: string;
  note?: string;
};

export type ExperimentVerifyStatus = 'pending' | 'running' | 'confirmed' | 'falsified';

export type ExperimentDesignRow = {
  hypothesis: string;
  assay: string;
  controls: string;
  readout: string;
  falsification: string;
  verifyStatus?: ExperimentVerifyStatus;
  resultNote?: string;
  linkedNodeId?: string;
  updatedAt?: number;
};

export type ResearchDirection = {
  title: string;
  why: string;
  scores: { novelty: number; feasibility: number; impact: number };
  evidenceRefs: string[];
  plan: {
    objective: string;
    keyQuestions: string[];
    approach: DirectionPlanStep[];
    methods: string[];
    expectedOutcome: string;
    risks?: string;
    experimentMatrix?: ExperimentDesignRow[];
  };
  literature: DirectionLiterature[];
};

export type ResearchDirections = {
  generatedAt: number;
  summary?: string;
  directions: ResearchDirection[];
};

/* ---------------- 课题探索闭环（Task 16：单课题方案 + 反馈推导循环） ---------------- */

export type ExploreStep = {
  step: string;
  detail: string;
  duration?: string;
};

export type TopicPlan = {
  objective: string;
  hypothesis: string;
  keyQuestions: string[];
  design: ExploreStep[];
  methods: string[];
  metrics: string[];
  expectedOutcome: string;
  risks?: string;
};

export type ExploreVerdict = 'supports' | 'contradicts' | 'mixed' | 'inconclusive' | 'refined';

export type FeedbackRound = {
  n: number;
  feedback: string;
  analysis: string;
  verdict: ExploreVerdict;
  logicUpdates: string[];
  nextSteps: string[];
  planPatch: Partial<TopicPlan> | null;
  createdAt: number;
};

export type Exploration = {
  nodeId: string;
  topicTitle: string;
  generatedAt: number;
  updatedAt: number;
  plan: TopicPlan;
  rounds: FeedbackRound[];
};

export type Stats = {
  stepsUsed: number;
  maxSteps: number;
  toolCalls: number;
  llmCalls: number;
  evidenceCount: number;
  sourceCount: number;
  elapsedMs: number;
  round: number;
  inputTokens?: number;
  outputTokens?: number;
};

export type ActivityEvent = {
  id: string;
  ts: number;
  type: 'thought' | 'tool_call' | 'tool_result' | 'phase' | 'notice';
  tool?: string;
  summary: string;
  ok?: boolean;
  durationMs?: number;
  step?: number;
};

export type SessionSummary = {
  id: string;
  title: string;
  phase: SessionPhase;
  status: AgentStatus;
  createdAt: number;
  updatedAt: number;
  counts: { messages: number; nodes: number; edges: number; questions: number };
  hasNarrative: boolean;
  /** 延迟收官标记（Task 23）：最终综述待补齐 */
  hasPendingFinal: boolean;
};

/** 延迟收官状态（Task 23）：最终综合因配额/服务受限失败，等待自动/手动补收官 */
export type PendingFinal = {
  since: number;
  attempts: number;
  lastAttemptAt?: number;
  error: string;
};

/** 任务历史记录（Task 30）：任务闭环时追加落库，跨轮永久留存（savePlan 每轮覆盖的补救） */
export type TaskRecord = {
  id: number;
  sessionId: string;
  taskId: string;
  /** 研究轮次（1 起） */
  round: number;
  goal: string;
  why: string;
  /** finish_task 小结或步数封口轨迹小结 */
  summary: string;
  /** 本任务新钉 evidence/source 卡数 */
  pinned: number;
  /** 本任务检索/精读动作数 */
  searches: number;
  closedAt: number;
};

export type SessionFull = {
  id: string;
  title: string;
  phase: SessionPhase;
  status: AgentStatus;
  createdAt: number;
  updatedAt: number;
  ready: boolean;
  budget: { maxSteps: number; maxMinutes: number };
  pendingFinal: PendingFinal | null;
};

export type NarrativeSnapshot = {
  updatedAt: number;
  nodeIds: string[];
  nodeCount: number;
  edgeCount: number;
  boardDigest: string;
};

export type WatchSource = 'pubmed' | 'biorxiv';

export type WatchCandidate = {
  id: string;
  source: WatchSource;
  title: string;
  abstract: string;
  journal: string;
  publishedDate: string;
  firstAuthor: string;
  pmid: string;
  doi: string;
  preprintId: string;
  url: string;
  sourceRef: string;
};

export type LiteratureWatchResult = {
  sessionId: string;
  query: string;
  suggestedKeywords: string[];
  days: number;
  fromDate: string;
  toDate: string;
  scannedAt: number;
  stats: {
    pubmedRaw: number;
    biorxivRaw: number;
    skippedExisting: number;
    newCount: number;
    existingRefCount: number;
  };
  warnings: string[];
  items: WatchCandidate[];
};

export type RetractionAlert = {
  refKey: string;
  severity: 'retracted' | 'erratum';
  reason: string;
  journal: string;
  year: string;
  title: string;
  nodeIds: string[];
};

export type MetadataEnrichment = {
  nodeId: string;
  nodeTitle: string;
  refKey: string;
  summary: string;
  patchDetailAppend: string;
  addTags: string[];
};

export type InvalidEdgeIssue = {
  edgeId: string;
  source: string;
  target: string;
  relation: string;
  reason: 'self_loop' | 'dangling_endpoint' | 'duplicate_edge';
};

export type DuplicateRefGroup = {
  refKey: string;
  nodeIds: string[];
  titles: string[];
};

export type BoardHealthReport = {
  sessionId: string;
  checkedAt: number;
  score: number;
  counts: {
    totalNodes: number;
    totalEdges: number;
    missingSource: number;
    orphanNodes: number;
    invalidEdges: number;
    duplicateGroups: number;
    retractionAlerts: number;
    enrichableNodes: number;
  };
  missingSourceNodes: { id: string; title: string; kind: string }[];
  orphanNodes: { id: string; title: string; kind: string }[];
  invalidEdges: InvalidEdgeIssue[];
  duplicateGroups: DuplicateRefGroup[];
  retractionAlerts: RetractionAlert[];
  enrichments: MetadataEnrichment[];
  warnings: string[];
};

export type LocalFileKind = 'pdf' | 'csv' | 'tsv' | 'text';

export type LocalImportNumericColumn = {
  name: string;
  count: number;
  min: number;
  max: number;
  mean: number;
  median: number;
};

export type LocalImportTableSummary = {
  rowCount: number;
  colCount: number;
  headers: string[];
  numericColumns: LocalImportNumericColumn[];
  sampleRows: Record<string, string>[];
};

export type LocalImportReconciliationVerdict =
  | 'supports'
  | 'contradicts'
  | 'inconclusive'
  | 'control_check';

export type LocalImportSuggestedLink = {
  targetNodeId: string;
  targetTitle: string;
  relation: 'supports' | 'contradicts' | 'relates';
  verdict: LocalImportReconciliationVerdict;
  rationale: string;
  matchedResidues?: string[];
};

export type LocalImportReconciliation = {
  candidateId: string;
  candidateTitle: string;
  hypothesisId: string;
  hypothesisTitle: string;
  relation: 'supports' | 'contradicts' | 'relates';
  verdict: LocalImportReconciliationVerdict;
  rationale: string;
  matchedResidues: string[];
  confidence: number;
};

export type LocalImportCandidate = {
  id: string;
  kind: NodeKind;
  title: string;
  content: string;
  detail: string;
  sourceRef: string;
  confidence: number;
  tags: string[];
  metrics: string[];
  residues?: string[];
  suggestedLink?: LocalImportSuggestedLink;
};

export type LocalImportParseResult = {
  filename: string;
  fileKind: LocalFileKind;
  sizeBytes: number;
  extractionMode: 'llm' | 'heuristic';
  previewText: string;
  tableSummary?: LocalImportTableSummary;
  detectedEntities: string[];
  detectedMetrics: string[];
  detectedResidues?: string[];
  reconciliations?: LocalImportReconciliation[];
  warnings: string[];
  candidates: LocalImportCandidate[];
};

export type SessionState = {
  session: SessionFull;
  messages: ChatMessage[];
  nodes: BoardNode[];
  edges: BoardEdge[];
  narrative: string;
  narrativeSnapshot?: NarrativeSnapshot | null;
  questions: ResearchQuestion[];
  plan: Plan | null;
  /** Task 30：跨轮任务历史（前轮已完成任务不再随 savePlan 覆盖丢失） */
  taskHistory?: TaskRecord[];
  directions: ResearchDirections | null;
  explorations: Exploration[] | null;
  stats: Stats;
  activity: ActivityEvent[];
  /** Task 29：活动日志超出初始 240 条载荷——前端「加载更早」可见性依据 */
  activityMore?: boolean;
};

/* 默认中文标签表（供尚未双语化的局部子组件与纯函数模块使用；双语组件可直接使用 @/lib/i18n） */
export const NODE_KIND_LABEL: Record<NodeKind, string> = {
  question: '待解问题',
  hypothesis: '假说',
  evidence: '证据',
  insight: '洞见',
  source: '文献源',
  gap: '知识空白',
  topic: '深研课题',
};

export const EDGE_RELATION_LABEL: Record<EdgeRelation, string> = {
  supports: '支持',
  contradicts: '反驳',
  relates: '关联',
  derives: '衍生',
  answers: '回应',
};

export const PHASE_LABEL: Record<SessionPhase, string> = {
  interview: '对谈澄清',
  planning: '制定方案',
  investigating: '自主调查',
  synthesizing: '综合梳理',
  awaiting_user: '等待回复',
  done: '阶段完成',
};

export const AGENT_FACE_LABEL: Record<AgentFace, string> = {
  interviewer: '访谈官',
  planner: '规划师',
  investigator: '调查员',
  synthesizer: '综合师',
};

/* ---------------- LLM 配置（agent-service /llm-config） ---------------- */

export type AgentFace = 'interviewer' | 'planner' | 'investigator' | 'synthesizer';

export type ProviderModelInfo = { id: string; name: string; contextWindow?: number };

export type ProviderProfileInfo = {
  id: string;
  displayName: string;
  label: string;
  baseURL: string;
  apiKeyEnv: string;
  defaultModel: string;
  models: ProviderModelInfo[];
  docsUrl: string;
  keyless?: boolean;
  /** 不支持 GET /models 远端发现（如内置网关） */
  supportsModelList?: boolean;
  /** UI 提示（如国内/海外双域名） */
  note?: string;
};

export type WebSearchProvider = 'auto' | 'tavily' | 'brave' | 'zai';

export type WebSearchSettingsView = {
  provider: WebSearchProvider;
  tavilyApiKey: string;
  braveApiKey: string;
  tavilyKeyMasked: string;
  braveKeyMasked: string;
  hasTavilyKey: boolean;
  hasBraveKey: boolean;
};

export type LlmSettingsView = {
  providerId: string;
  model: string;
  apiKey: string;
  apiKeyMasked: string;
  hasKey: boolean;
  baseUrlOverride: string;
  temperature: number | null;
  thinking: Record<AgentFace, boolean>;
  faceModels?: Partial<Record<AgentFace, string>>;
  webSearch?: WebSearchSettingsView;
};

export type LlmConfigResponse = {
  settings: LlmSettingsView;
  catalog: ProviderProfileInfo[];
};

export type LlmTestResult = {
  ok: boolean;
  latencyMs: number;
  model: string;
  provider: string;
  reply?: string;
  error?: string;
};

export type WebSearchTestResult = {
  ok: boolean;
  provider: string;
  backend?: string;
  latencyMs: number;
  count: number;
  sampleTitle?: string;
  error?: string;
};

/* ---------------- 跨案卷全局实体与文献索引 ---------------- */

export type GlobalEntityCategory = 'structure' | 'protein' | 'literature' | 'clinical';
export type GlobalEntitySubType =
  | 'PDB'
  | 'EMDB'
  | 'AlphaFold'
  | 'UniProt'
  | 'Gene'
  | 'PMID'
  | 'PMC'
  | 'DOI'
  | 'arXiv'
  | 'ChEMBL'
  | 'NCT';

export type GlobalEntityCard = {
  nodeId: string;
  sessionId: string;
  sessionTitle: string;
  kind: NodeKind;
  title: string;
  content: string;
  sourceRef: string | null;
  sourceUrl: string | null;
  confidence: number | null;
  starred: boolean;
  status: BoardNode['status'];
  contradictCount: number;
  tags: string[];
  createdAt: number;
};

export type GlobalEntityEntry = {
  key: string;
  category: GlobalEntityCategory;
  subType: GlobalEntitySubType;
  label: string;
  url: string;
  sessionCount: number;
  cardCount: number;
  contradictCount: number;
  starredCount: number;
  maxConfidence: number | null;
  latestAt: number;
  cards: GlobalEntityCard[];
};

export type GlobalEntityIndexResponse = {
  summary: {
    totalEntities: number;
    totalSessions: number;
    totalIndexedCards: number;
    multiSessionEntities: number;
    byCategory: Record<GlobalEntityCategory, number>;
  };
  entities: GlobalEntityEntry[];
};

/** 远端模型列表发现结果（POST /llm-config/models） */
export type LlmModelsResult = {
  ok: boolean;
  provider: string;
  models: ProviderModelInfo[];
  /** true = 从远端 /models 拉取；false = 内置网关静态目录 */
  discovered: boolean;
  count: number;
  error?: string;
};
