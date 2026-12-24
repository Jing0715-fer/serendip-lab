// agent-api.ts — agent-service HTTP 客户端（全部走 Caddy 网关，相对路径 + XTransformPort）
import type {
  ActivityEvent,
  BoardEdge,
  BoardHealthReport,
  BoardNode,
  EdgeRelation,
  ExperimentDesignRow,
  ExperimentVerifyStatus,
  Exploration,
  GlobalEntityCategory,
  GlobalEntityIndexResponse,
  LiteratureWatchResult,
  LocalImportParseResult,
  LlmConfigResponse,
  LlmModelsResult,
  LlmSettingsView,
  LlmTestResult,
  NarrativeSnapshot,
  ResearchDirections,
  ResearchQuestion,
  SessionFull,
  SessionState,
  SessionSummary,
  WebSearchTestResult,
} from '@/lib/types';

const AGENT_PORT = 3002;

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
    this.name = 'ApiError';
  }
}

async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await fetch(`/api/agent${path}`, {
    ...rest,
    headers: {
      ...(json !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(rest.headers ?? {}),
    },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body && typeof body.error === 'string') message = body.error;
    } catch {
      /* ignore */
    }
    throw new ApiError(message, res.status);
  }
  return (await res.json()) as T;
}

export type CreateSessionResult = {
  session: SessionFull;
  nodes: BoardNode[];
  edges: unknown[];
  questions: ResearchQuestion[];
  narrative: string;
};

export type CrossSessionNode = BoardNode & {
  sessionId: string;
  sessionTitle: string;
};

export const agentApi = {
  listSessions: () => api<{ sessions: SessionSummary[] }>('/sessions'),

  createSession: (opts?: { title?: string; demo?: boolean; lang?: 'zh' | 'en' }) =>
    api<CreateSessionResult>('/sessions', { method: 'POST', json: opts ?? {} }),

  importSession: (snapshot: unknown) =>
    api<CreateSessionResult>('/sessions/import', { method: 'POST', json: snapshot }),

  getSession: (id: string) => api<SessionState>(`/sessions/${id}`),

  // Task 29 P1-③：活动日志分页（向更早翻页）——初始会话载荷只携带尾部 240 条
  listActivity: (id: string, before?: number, limit = 100) =>
    api<{ events: ActivityEvent[]; hasMore: boolean; total: number }>(
      `/sessions/${id}/activity?before=${before ?? ''}&limit=${limit}`
    ),

  patchSession: (id: string, title: string) =>
    api<{ ok: boolean }>(`/sessions/${id}`, { method: 'PATCH', json: { title } }),

  deleteSession: (id: string) => api<{ ok: boolean }>(`/sessions/${id}`, { method: 'DELETE' }),

  chat: (id: string, text: string, lang?: 'zh' | 'en') =>
    api<{ ok: boolean; mode: 'interview' | 'steer' | 'queued' }>(`/sessions/${id}/chat`, {
      method: 'POST',
      json: { text, lang },
    }),

  research: (id: string, opts: { focus?: string; maxSteps?: number; maxMinutes?: number; lang?: 'zh' | 'en' }) =>
    api<{ ok: boolean }>(`/sessions/${id}/research`, { method: 'POST', json: opts }),

  control: (id: string, action: 'pause' | 'resume' | 'stop') =>
    api<{ ok: boolean; mode?: string }>(`/sessions/${id}/control`, {
      method: 'POST',
      json: { action },
    }),

  addNote: (
    id: string,
    note: {
      kind: string;
      title: string;
      content: string;
      detail?: string;
      sourceRef?: string;
      sourceUrl?: string;
      confidence?: number;
      status?: BoardNode['status'];
      tags?: string[];
      linkToNodeId?: string;
      linkRelation?: EdgeRelation;
      linkLabel?: string;
    }
  ) =>
    api<{ node: BoardNode; edge?: BoardEdge | null }>(`/sessions/${id}/notes`, {
      method: 'POST',
      json: note,
    }),

  mergeNodes: (id: string, nodeIds: string[], primaryId?: string) =>
    api<{ ok: boolean; mergedNode: BoardNode; removedIds: string[]; rewiredEdges: number }>(
      `/sessions/${id}/merge`,
      {
        method: 'POST',
        json: { nodeIds, primaryId },
      }
    ),

  mergeBatch: (id: string, groups: { nodeIds: string[]; primaryId?: string }[]) =>
    api<{ ok: boolean; mergedGroups: number; totalRemoved: number; totalRewired: number }>(
      `/sessions/${id}/merge-batch`,
      {
        method: 'POST',
        json: { groups },
      }
    ),

  extendBudget: (
    id: string,
    opts: { addSteps?: number; addMinutes?: number; focus?: string; strategy?: 'deep_dive' | 'critic' }
  ) =>
    api<{
      ok: boolean;
      mode: 'extended_live' | 'restarted';
      strategy?: 'deep_dive' | 'critic';
      maxSteps?: number;
      maxMinutes?: number;
      addSteps?: number;
      addMinutes?: number;
    }>(`/sessions/${id}/extend`, {
      method: 'POST',
      json: opts,
    }),

  createEdge: (
    id: string,
    edge: { source: string; target: string; relation: EdgeRelation; label?: string }
  ) =>
    api<{ ok: boolean; edge: BoardEdge }>(`/sessions/${id}/edges`, {
      method: 'POST',
      json: edge,
    }),

  batchCreateEdges: (
    id: string,
    edges: { source: string; target: string; relation: EdgeRelation; label?: string }[]
  ) =>
    api<{ ok: boolean; created: BoardEdge[]; count: number; skipped: number }>(
      `/sessions/${id}/edges/batch`,
      {
        method: 'POST',
        json: { edges },
      }
    ),

  deleteEdge: (id: string, edgeId: string) =>
    api<{ ok: boolean }>(`/sessions/${id}/edges/${edgeId}`, {
      method: 'DELETE',
    }),

  updateNode: (
    id: string,
    nodeId: string,
    patch: {
      title?: string;
      content?: string;
      detail?: string;
      status?: BoardNode['status'];
      confidence?: number | null;
      tags?: string[];
    }
  ) =>
    api<{ ok: boolean; node: BoardNode | null }>(`/sessions/${id}/nodes/${nodeId}`, {
      method: 'PATCH',
      json: patch,
    }),

  deleteNode: (id: string, nodeId: string) =>
    api<{ ok: boolean }>(`/sessions/${id}/nodes/${nodeId}`, {
      method: 'DELETE',
    }),

  batchNodes: (
    id: string,
    payload:
      | { nodeIds: string[]; action: 'delete' }
      | { nodeIds: string[]; action: 'star'; starred: boolean }
      | { nodeIds: string[]; action: 'add_tags'; tags: string[] }
      | { nodeIds: string[]; action: 'remove_tags'; tags: string[] }
      | { nodeIds: string[]; action: 'rename_tag'; fromTag: string; toTag: string }
  ) =>
    api<{ ok: boolean; affected: number }>(`/sessions/${id}/nodes/batch`, {
      method: 'POST',
      json: payload,
    }),

  searchKnowledge: (opts: {
    q?: string;
    excludeSessionId?: string;
    starred?: boolean;
    minConfidence?: number;
    kind?: string;
    limit?: number;
  }) => {
    const params = new URLSearchParams();
    if (opts.q) params.set('q', opts.q);
    if (opts.excludeSessionId) params.set('excludeSessionId', opts.excludeSessionId);
    if (opts.starred) params.set('starred', '1');
    if (typeof opts.minConfidence === 'number' && opts.minConfidence > 0) {
      params.set('minConfidence', String(opts.minConfidence));
    }
    if (opts.kind) params.set('kind', opts.kind);
    if (opts.limit) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return api<{ items: CrossSessionNode[] }>(`/knowledge/search${qs ? `?${qs}` : ''}`);
  },

  getKnowledgeIndex: (opts?: {
    q?: string;
    category?: GlobalEntityCategory;
    multiSessionOnly?: boolean;
    limit?: number;
  }) => {
    const params = new URLSearchParams();
    if (opts?.q) params.set('q', opts.q);
    if (opts?.category) params.set('category', opts.category);
    if (opts?.multiSessionOnly) params.set('multiSessionOnly', '1');
    if (opts?.limit) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return api<GlobalEntityIndexResponse>(`/knowledge/index${qs ? `?${qs}` : ''}`);
  },

  importCrossSessionNodes: (id: string, nodeIds: string[]) =>
    api<{ ok: boolean; imported: BoardNode[]; count: number }>(`/sessions/${id}/import-nodes`, {
      method: 'POST',
      json: { nodeIds },
    }),

  saveLayout: (id: string, positions: { id: string; x: number; y: number }[]) =>
    api<{ ok: boolean }>(`/sessions/${id}/layout`, { method: 'POST', json: { positions } }),

  star: (id: string, nodeId: string, starred: boolean) =>
    api<{ ok: boolean }>(`/sessions/${id}/star`, {
      method: 'POST',
      json: { nodeId, starred },
    }),

  refreshNarrative: (id: string) =>
    api<{ ok: boolean; narrative: string; snapshot: NarrativeSnapshot; questionsCount: number }>(
      `/sessions/${id}/narrative/refresh`,
      { method: 'POST' }
    ),

  scanRecentLiterature: (
    id: string,
    opts?: {
      query?: string;
      days?: number;
      maxPerSource?: number;
      includePubmed?: boolean;
      includeBiorxiv?: boolean;
    }
  ) =>
    api<LiteratureWatchResult>(`/sessions/${id}/watch`, {
      method: 'POST',
      json: opts ?? {},
    }),

  runBoardHealthCheck: (id: string, opts?: { checkRemote?: boolean }) =>
    api<BoardHealthReport>(`/sessions/${id}/health-check`, {
      method: 'POST',
      json: opts ?? { checkRemote: true },
    }),

  applyBoardHealthFixes: (
    id: string,
    payload: {
      enrichments?: { nodeId: string; patchDetailAppend: string; addTags?: string[] }[];
      markRetractedNodeIds?: string[];
      removeEdgeIds?: string[];
    }
  ) =>
    api<{
      ok: boolean;
      updatedCount: number;
      removedEdgeCount: number;
      updatedNodes: BoardNode[];
      removedEdgeIds: string[];
    }>(`/sessions/${id}/health-fix`, {
      method: 'POST',
      json: payload,
    }),

  parseLocalFile: (id: string, file: File, opts?: { useLlm?: boolean; maxCards?: number }) => {
    const form = new FormData();
    form.append('file', file);
    form.append('useLlm', String(opts?.useLlm ?? true));
    if (opts?.maxCards) form.append('maxCards', String(opts.maxCards));
    return api<LocalImportParseResult>(`/sessions/${id}/local-import/parse`, {
      method: 'POST',
      body: form,
    });
  },

  // ---------- LLM 配置 ----------

  getLlmConfig: () => api<LlmConfigResponse>('/llm-config'),

  saveLlmConfig: (patch: {
    providerId?: string;
    model?: string;
    apiKey?: string;
    clearApiKey?: boolean;
    baseUrlOverride?: string;
    temperature?: number | null;
    thinking?: Partial<Record<string, boolean>>;
    faceModels?: Partial<Record<string, string>>;
    webSearch?: {
      provider?: 'auto' | 'tavily' | 'brave' | 'zai';
      tavilyApiKey?: string;
      clearTavilyApiKey?: boolean;
      braveApiKey?: string;
      clearBraveApiKey?: boolean;
    };
  }) => api<{ ok: boolean; settings: LlmSettingsView }>('/llm-config', { method: 'PUT', json: patch }),

  testLlmConfig: () => api<LlmTestResult>('/llm-config/test', { method: 'POST' }),

  testWebSearch: () => api<WebSearchTestResult>('/llm-config/test-web-search', { method: 'POST' }),

  /** 远端模型列表发现：填 Key 后自动拉取 GET {base}/models */
  fetchLlmModels: (opts: { providerId?: string; apiKey?: string; baseUrlOverride?: string }) =>
    api<LlmModelsResult>('/llm-config/models', { method: 'POST', json: opts }),

  // ---------- 深研方向（Task 12） ----------

  generateDirections: (id: string, lang?: 'zh' | 'en') =>
    api<{ ok: boolean; running: boolean }>(`/sessions/${id}/directions`, { method: 'POST', json: { lang } }),

  getDirections: (id: string) =>
    api<{ directions: ResearchDirections | null; running: boolean }>(`/sessions/${id}/directions`),

  updateExperimentRow: (
    id: string,
    payload: {
      directionIndex: number;
      rowIndex: number;
      verifyStatus?: ExperimentVerifyStatus;
      resultNote?: string;
      linkedNodeId?: string | null;
      fallbackRows?: ExperimentDesignRow[];
    }
  ) =>
    api<{ ok: boolean; directions: ResearchDirections }>(`/sessions/${id}/directions`, {
      method: 'PATCH',
      json: payload,
    }),

  // ---------- 课题探索闭环（Task 16：方案生成 → 反馈推导循环） ----------

  generateExplorePlan: (id: string, nodeId: string, lang?: 'zh' | 'en') =>
    api<{ ok: boolean; running: string | null }>(`/sessions/${id}/explorations`, {
      method: 'POST',
      json: { nodeId, action: 'plan', lang },
    }),

  submitExploreFeedback: (id: string, nodeId: string, text: string, lang?: 'zh' | 'en') =>
    api<{ ok: boolean; running: string | null }>(`/sessions/${id}/explorations`, {
      method: 'POST',
      json: { nodeId, action: 'feedback', text, lang },
    }),

  regenerateExplorePlan: (id: string, nodeId: string, lang?: 'zh' | 'en') =>
    api<{ ok: boolean; running: string | null }>(`/sessions/${id}/explorations`, {
      method: 'POST',
      json: { nodeId, action: 'regenerate', lang },
    }),

  // ---------- 综述重梳理（Task 20） ----------

  resynthesize: (id: string, lang?: 'zh' | 'en') =>
    api<{ ok: boolean }>(`/sessions/${id}/resynthesize`, { method: 'POST', json: { lang } }),

  // ---------- 补收官（Task 23 延迟收官） ----------

  finalize: (id: string, lang?: 'zh' | 'en') =>
    api<{ ok: boolean }>(`/sessions/${id}/finalize`, { method: 'POST', json: { lang } }),
};

export function sseUrl(sessionId: string): string {
  return `/api/agent/sessions/${sessionId}/stream`;
}
