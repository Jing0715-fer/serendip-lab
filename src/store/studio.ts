// studio.ts — 工作台全局状态（zustand）
// 数据真源：agent-service 的全量 state 快照 + SSE 粒度事件
import { create } from 'zustand';
import { toast } from 'sonner';
import { agentApi } from '@/lib/agent-api';
import { PHASE_LABEL, STATUS_LABEL, currentLang } from '@/lib/i18n';
import type {
  ActivityEvent,
  AgentStatus,
  BoardEdge,
  BoardNode,
  ChatMessage,
  EdgeRelation,
  ExperimentDesignRow,
  ExperimentVerifyStatus,
  Exploration,
  NarrativeSnapshot,
  PendingFinal,
  Plan,
  ResearchDirections,
  ResearchQuestion,
  SessionFull,
  SessionPhase,
  SessionState,
  SessionSummary,
  Stats,
  TaskRecord,
} from '@/lib/types';

// ---------- SSE 事件（与后端 emitter.ts 一一对应） ----------
export type AgentEvent =
  | { type: 'hello'; sessionId: string; phase: SessionPhase; status: AgentStatus; ts: number }
  | { type: 'message'; id: string; role: 'user' | 'assistant' | 'system'; kind: string; content: string; data: Record<string, unknown> | null; createdAt: number }
  | { type: 'phase'; phase: SessionPhase; status: AgentStatus }
  | { type: 'thought'; step: number; text: string }
  | { type: 'tool_call'; callId: string; tool: string; args: Record<string, unknown>; step: number }
  | { type: 'tool_result'; callId: string; tool: string; ok: boolean; summary: string; durationMs: number; step: number }
  | { type: 'state'; nodes: BoardNode[]; edges: BoardEdge[]; narrative: string; narrativeSnapshot?: NarrativeSnapshot | null; questions: ResearchQuestion[]; plan: Plan | null; taskHistory?: TaskRecord[]; stats: Stats; phase: SessionPhase; status: AgentStatus; pendingFinal?: PendingFinal | null }
  | { type: 'plan'; plan: Plan }
  | ({ type: 'directions' } & ResearchDirections)
  | { type: 'explore'; nodeId: string; exploration: Exploration }
  | { type: 'done'; reason: string; summary: string }
  | { type: 'error'; message: string };

export type ToolRunning = {
  callId: string;
  tool: string;
  args: Record<string, unknown>;
  step: number;
  ts: number;
};

const ACTIVITY_CAP = 1000; // Task 29：300 → 1000——分页加载历史后不被滚动窗口立即剪掉（20 分钟调研全量事件 ~400 条）
const LIVE_TTL_MS = 5000;

type StudioState = {
  // ---- 数据 ----
  sessions: SessionSummary[];
  session: SessionFull | null;
  messages: ChatMessage[];
  nodes: BoardNode[];
  edges: BoardEdge[];
  narrative: string;
  narrativeSnapshot: NarrativeSnapshot | null;
  narrativeBusy: boolean;
  questions: ResearchQuestion[];
  plan: Plan | null;
  /** Task 30：跨轮任务历史（state 快照随发） */
  taskHistory: TaskRecord[];
  directions: ResearchDirections | null;
  stats: Stats | null;
  activity: ActivityEvent[];
  // ---- 活动日志分页（Task 29 P1-③） ----
  /** 会话 DB 中还有早于初始 240 条载荷的历史事件 */
  activityHasMore: boolean;
  /** 「加载更早」请求进行中 */
  activityLoading: boolean;

  // ---- 课题探索闭环（Task 16） ----
  explorations: Record<string, Exploration>;
  exploreBusy: Record<string, 'plan' | 'feedback'>;
  exploreNodeId: string | null;
  exploreOpen: boolean;

  // ---- 反馈续研飞轮 / 综述重梳理（Task 20） ----
  /** 探索反馈推导出的下一轮聚焦点：预填进续研对话框后立即消费置 null */
  researchPreset: string | null;
  /** 综述重梳理进行中（POST resynthesize 已受理，等待 SSE phase(done)） */
  resyncBusy: boolean;

  // ---- 延迟收官（Task 23）：最终综述因配额受限丢失 → 自动/手动补齐 ----
  /** 手动补收官进行中（POST finalize 已受理，等待 SSE phase(done)/state） */
  finalizeBusy: boolean;

  // ---- 瞬态 ----
  connected: boolean;
  bootstrapping: boolean;
  loadingSession: boolean;
  interviewBusy: boolean;
  toolRunning: ToolRunning | null;
  lastThought: { step: number; text: string } | null;
  liveIds: string[];
  inspectorNodeId: string | null;
  causalChainAnchorId: string | null;
  researchDialogOpen: boolean;
  addClueOpen: boolean;
  directionsBusy: boolean;
  mobileView: 'chat' | 'workspace';
  workspaceTab: 'canvas' | 'narrative' | 'questions' | 'activity' | 'directions' | 'index';

  // ---- 动作 ----
  init: () => Promise<void>;
  refreshSessions: () => Promise<void>;
  loadSession: (id: string) => Promise<void>;
  /** Task 29 P1-③：向更早翻页加载活动日志（游标 = 当前最早 db id） */
  loadEarlierActivity: () => Promise<void>;
  createSession: (opts?: { demo?: boolean }) => Promise<void>;
  importSession: (snapshot: unknown) => Promise<SessionFull>;
  deleteSession: (id: string) => Promise<void>;
  sendChat: (text: string) => Promise<void>;
  startResearch: (opts: { focus?: string; maxSteps: number; maxMinutes: number }) => Promise<void>;
  extendBudget: (opts: {
    addSteps?: number;
    addMinutes?: number;
    focus?: string;
    strategy?: 'deep_dive' | 'critic';
  }) => Promise<{
    mode: 'extended_live' | 'restarted';
    strategy?: 'deep_dive' | 'critic';
    maxSteps?: number;
    maxMinutes?: number;
  } | null>;
  control: (action: 'pause' | 'resume' | 'stop') => Promise<void>;
  addNote: (note: {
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
  }) => Promise<BoardNode | null>;
  mergeNodes: (
    nodeIds: string[],
    primaryId?: string
  ) => Promise<{ mergedNode: BoardNode; removedIds: string[]; rewiredEdges: number } | null>;
  mergeBatch: (
    groups: { nodeIds: string[]; primaryId?: string }[]
  ) => Promise<{ mergedGroups: number; totalRemoved: number; totalRewired: number } | null>;
  createEdge: (edge: { source: string; target: string; relation: EdgeRelation; label?: string }) => Promise<BoardEdge | null>;
  batchCreateEdges: (
    edges: { source: string; target: string; relation: EdgeRelation; label?: string }[]
  ) => Promise<{ created: BoardEdge[]; count: number; skipped: number } | null>;
  deleteEdge: (edgeId: string) => Promise<void>;
  importCrossSessionNodes: (nodeIds: string[]) => Promise<BoardNode[]>;
  updateNode: (
    nodeId: string,
    patch: {
      title?: string;
      content?: string;
      detail?: string;
      status?: BoardNode['status'];
      confidence?: number | null;
      tags?: string[];
    }
  ) => Promise<void>;
  deleteNode: (nodeId: string) => Promise<void>;
  batchNodes: (
    nodeIds: string[],
    op:
      | { action: 'delete' }
      | { action: 'star'; starred: boolean }
      | { action: 'add_tags'; tags: string[] }
      | { action: 'remove_tags'; tags: string[] }
      | { action: 'rename_tag'; fromTag: string; toTag: string }
  ) => Promise<number>;
  saveLayout: (positions: { id: string; x: number; y: number }[]) => void;
  toggleStar: (nodeId: string, starred: boolean) => Promise<void>;
  refreshNarrative: () => Promise<boolean>;
  generateDirections: () => Promise<void>;
  updateExperimentRow: (payload: {
    directionIndex: number;
    rowIndex: number;
    verifyStatus?: ExperimentVerifyStatus;
    resultNote?: string;
    linkedNodeId?: string | null;
    fallbackRows?: ExperimentDesignRow[];
  }) => Promise<ResearchDirections | null>;
  openExplore: (nodeId: string) => void;
  setExploreOpen: (v: boolean) => void;
  generateExplorePlan: (nodeId: string) => Promise<void>;
  regenerateExplorePlan: (nodeId: string) => Promise<void>;
  submitExploreFeedback: (nodeId: string, text: string) => Promise<void>;
  setResearchPreset: (focus: string | null) => void;
  resynthesize: () => Promise<void>;
  finalizeNow: () => Promise<void>;
  applyEvent: (ev: AgentEvent) => void;
  setConnected: (v: boolean) => void;
  openInspector: (nodeId: string | null) => void;
  setCausalChainAnchorId: (nodeId: string | null) => void;
  setResearchDialog: (v: boolean) => void;
  setAddClue: (v: boolean) => void;
  setMobileView: (v: 'chat' | 'workspace') => void;
  setWorkspaceTab: (v: 'canvas' | 'narrative' | 'questions' | 'activity' | 'directions' | 'index') => void;
};

let liveTimer: ReturnType<typeof setTimeout> | null = null;
let saveLayoutTimer: ReturnType<typeof setTimeout> | null = null;

function sameTags(a: string[], b: string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameNode(a: BoardNode, b: BoardNode): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.title === b.title &&
    a.content === b.content &&
    a.detail === b.detail &&
    a.sourceRef === b.sourceRef &&
    a.sourceUrl === b.sourceUrl &&
    a.confidence === b.confidence &&
    a.status === b.status &&
    a.starred === b.starred &&
    a.pinnedBy === b.pinnedBy &&
    a.position?.x === b.position?.x &&
    a.position?.y === b.position?.y &&
    sameTags(a.tags, b.tags)
  );
}

/** 结构共享：SSE 全量快照到达时，复用未变化节点对象与数组引用，避免整面证据墙无谓重算与重渲染 */
function reconcileNodes(prev: BoardNode[], next: BoardNode[]): BoardNode[] {
  if (prev === next) return prev;
  const prevById = new Map(prev.map((n) => [n.id, n]));
  let allSame = prev.length === next.length;
  const merged = next.map((n, idx) => {
    const old = prevById.get(n.id);
    if (old && sameNode(old, n)) {
      if (allSame && prev[idx] !== old) allSame = false;
      return old;
    }
    allSame = false;
    return n;
  });
  return allSame ? prev : merged;
}

function reconcileEdges(prev: BoardEdge[], next: BoardEdge[]): BoardEdge[] {
  if (prev === next) return prev;
  const prevById = new Map(prev.map((e) => [e.id, e]));
  let allSame = prev.length === next.length;
  const merged = next.map((e, idx) => {
    const old = prevById.get(e.id);
    if (
      old &&
      old.source === e.source &&
      old.target === e.target &&
      old.relation === e.relation &&
      old.label === e.label
    ) {
      if (allSame && prev[idx] !== old) allSame = false;
      return old;
    }
    allSame = false;
    return e;
  });
  return allSame ? prev : merged;
}

function ingestState(
  s: Pick<StudioState, 'nodes' | 'edges' | 'narrative' | 'narrativeSnapshot' | 'questions' | 'plan' | 'taskHistory' | 'stats' | 'session'>,
  st: { nodes?: BoardNode[]; edges?: BoardEdge[]; narrative?: string; narrativeSnapshot?: NarrativeSnapshot | null; questions?: ResearchQuestion[]; plan?: Plan | null; taskHistory?: TaskRecord[]; stats?: Stats; phase?: SessionPhase; status?: AgentStatus; pendingFinal?: PendingFinal | null }
): Record<string, unknown> {
  const prevIds = new Set(s.nodes.map((n) => n.id));
  const newNodes = st.nodes ? reconcileNodes(s.nodes, st.nodes) : s.nodes;
  const newEdges = st.edges ? reconcileEdges(s.edges, st.edges) : s.edges;
  const fresh = newNodes === s.nodes ? [] : newNodes.filter((n) => !prevIds.has(n.id)).map((n) => n.id);
  const patch: Record<string, unknown> = {
    nodes: newNodes,
    edges: newEdges,
    narrative: st.narrative ?? s.narrative,
    narrativeSnapshot: st.narrativeSnapshot !== undefined ? st.narrativeSnapshot : s.narrativeSnapshot,
    questions: st.questions ?? s.questions,
    plan: st.plan !== undefined ? st.plan : s.plan,
    // Task 30：跨轮任务历史（state 事件未携带时保留现值）
    taskHistory: st.taskHistory ?? s.taskHistory,
    stats: st.stats ?? s.stats,
  };
  // Task 23：pendingFinal 随快照更新（sweeper 补齐成功 → null 横幅自动消失；失败重试 → attempts 增长）
  if (st.pendingFinal !== undefined && s.session) {
    patch.session = { ...(patch.session as SessionFull | undefined ?? s.session), pendingFinal: st.pendingFinal };
  }
  if (st.phase && s.session) {
    const baseSession = (patch.session as SessionFull | undefined) ?? s.session;
    const nextStatus = st.status ?? baseSession.status;
    if (baseSession.phase !== st.phase || baseSession.status !== nextStatus) {
      patch.session = { ...baseSession, phase: st.phase, status: nextStatus };
    }
  }
  if (fresh.length) {
    patch.liveIds = fresh;
    if (liveTimer) clearTimeout(liveTimer);
    liveTimer = setTimeout(() => {
      useStudio.setState({ liveIds: [] });
    }, LIVE_TTL_MS);
  }
  return patch;
}

function pushActivity(s: Pick<StudioState, 'activity'>, ev: ActivityEvent): ActivityEvent[] {
  const next = [...s.activity, ev];
  return next.length > ACTIVITY_CAP ? next.slice(next.length - ACTIVITY_CAP) : next;
}

function evtId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

export const useStudio = create<StudioState>((set, get) => ({
  sessions: [],
  session: null,
  messages: [],
  nodes: [],
  edges: [],
  narrative: '',
  narrativeSnapshot: null,
  narrativeBusy: false,
  questions: [],
  plan: null,
  taskHistory: [],
  directions: null,
  stats: null,
  activity: [],
  activityHasMore: false,
  activityLoading: false,
  explorations: {},
  exploreBusy: {},
  exploreNodeId: null,
  exploreOpen: false,
  researchPreset: null,
  resyncBusy: false,
  finalizeBusy: false,

  connected: false,
  bootstrapping: false,
  loadingSession: false,
  interviewBusy: false,
  toolRunning: null,
  lastThought: null,
  liveIds: [],
  inspectorNodeId: null,
  causalChainAnchorId: null,
  researchDialogOpen: false,
  addClueOpen: false,
  directionsBusy: false,
  mobileView: 'chat',
  workspaceTab: 'canvas',

  init: async () => {
    if (get().bootstrapping) return;
    set({ bootstrapping: true });
    try {
      const { sessions } = await agentApi.listSessions();
      if (sessions.length > 0) {
        set({ sessions });
        await get().loadSession(sessions[0].id);
      } else {
        await get().createSession();
      }
    } finally {
      set({ bootstrapping: false });
    }
  },

  refreshSessions: async () => {
    const { sessions } = await agentApi.listSessions();
    set({ sessions });
  },

  loadSession: async (id) => {
    set({ loadingSession: true, inspectorNodeId: null, toolRunning: null, lastThought: null });
    try {
      const st: SessionState = await agentApi.getSession(id);
      const explorations: Record<string, Exploration> = {};
      for (const e of st.explorations ?? []) {
        explorations[e.nodeId] = e;
      }
      set({
        session: st.session,
        messages: st.messages,
        nodes: st.nodes,
        edges: st.edges,
        narrative: st.narrative,
        narrativeSnapshot: st.narrativeSnapshot ?? null,
        narrativeBusy: false,
        questions: st.questions,
        plan: st.plan,
        // Task 30：跨轮任务历史（含前轮已完成任务与轨迹小结）
        taskHistory: st.taskHistory ?? [],
        directions: st.directions ?? null,
        stats: st.stats,
        activity: st.activity,
        activityHasMore: st.activityMore ?? false,
        activityLoading: false,
        explorations,
        exploreBusy: {},
        interviewBusy: false,
        liveIds: [],
        // 防串会话：切换会话时清掉上一会话的续研预填
        researchPreset: null,
      });
    } finally {
      set({ loadingSession: false });
    }
  },

  // Task 29 P1-③：向更早翻页加载活动日志（游标 = 当前最早 db id，live 事件字符串 id 不参与分页）
  loadEarlierActivity: async () => {
    const { session, activity, activityLoading } = get();
    if (!session || activityLoading) return;
    const oldestDb = activity.find((ev) => {
      const idVal: unknown = ev.id;
      if (typeof idVal === 'number') return Number.isFinite(idVal);
      return typeof idVal === 'string' && /^\d+$/.test(idVal);
    });
    if (!oldestDb) {
      set({ activityHasMore: false });
      return;
    }
    const beforeId = Number(oldestDb.id);
    set({ activityLoading: true });
    try {
      const r = await agentApi.listActivity(session.id, beforeId, 100);
      const existing = new Set(activity.map((e) => e.id));
      const older = r.events.filter((e) => !existing.has(e.id));
      set({
        activity: older.length ? [...older, ...activity] : activity,
        activityHasMore: r.hasMore,
      });
    } finally {
      set({ activityLoading: false });
    }
  },

  createSession: async (opts) => {
    const r = await agentApi.createSession({ lang: currentLang(), ...opts });
    await get().refreshSessions();
    await get().loadSession(r.session.id);
  },

  importSession: async (snapshot) => {
    const r = await agentApi.importSession(snapshot);
    await get().refreshSessions();
    await get().loadSession(r.session.id);
    return r.session;
  },

  deleteSession: async (id) => {
    await agentApi.deleteSession(id);
    const rest = get().sessions.filter((s) => s.id !== id);
    set({ sessions: rest });
    if (get().session?.id === id) {
      if (rest.length > 0) await get().loadSession(rest[0].id);
      else await get().createSession();
    }
  },

  sendChat: async (text) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const s = get();
    if (!s.session || s.interviewBusy) return; // 前端防抖，后端仍有 409 兜底

    const phase = s.session.phase;
    const investigating = phase === 'planning' || phase === 'investigating' || phase === 'synthesizing';
    const awaiting = phase === 'awaiting_user';

    // 乐观消息（interview/awaiting 场景；steer 场景走 notice 反馈，无需乐观）
    const optimistic: ChatMessage | null = investigating
      ? null
      : {
          id: `tmp-${Date.now()}`,
          role: 'user',
          kind: 'chat',
          content: trimmed,
          data: null,
          createdAt: Date.now(),
        };
    if (optimistic) set({ messages: [...s.messages, optimistic] });
    if (!investigating) set({ interviewBusy: true });

    const sessionId = s.session.id;
    try {
      await agentApi.chat(sessionId, trimmed, currentLang());
    } catch (e) {
      if (optimistic) set({ messages: get().messages.filter((m) => m.id !== optimistic.id) });
      set({ interviewBusy: false });
      throw e;
    }

    // 兜底：SSE 掉线时 46s 后仍未收到 assistant 回复 → 拉全量恢复
    setTimeout(() => {
      const cur = useStudio.getState();
      if (
        cur.session?.id === sessionId &&
        cur.interviewBusy &&
        !awaiting // awaiting 场景由 phase 事件解除
      ) {
        void cur
          .loadSession(sessionId)
          .then(() => useStudio.setState({ interviewBusy: false }))
          .catch(() => useStudio.setState({ interviewBusy: false })); // 拉全量失败也解锁，避免输入框永久锁死
      }
    }, 46000);
  },

  startResearch: async (opts) => {
    const s = get();
    if (!s.session) return;
    await agentApi.research(s.session.id, { ...opts, lang: currentLang() });
    set({ researchDialogOpen: false, mobileView: 'workspace' });
  },

  extendBudget: async (opts) => {
    const s = get();
    if (!s.session) return null;
    const res = await agentApi.extendBudget(s.session.id, opts);
    if (res.mode === 'restarted') {
      set({ mobileView: 'workspace' });
    }
    return res;
  },

  control: async (action) => {
    const s = get();
    if (!s.session) return;
    const sid = s.session.id;
    await agentApi.control(sid, action);
    setTimeout(() => {
      const cur = useStudio.getState();
      if (cur.session?.id === sid) void cur.loadSession(sid).catch(() => undefined);
    }, 1200);
  },

  addNote: async (note) => {
    const s = get();
    if (!s.session) return null;
    const res = await agentApi.addNote(s.session.id, note);
    const cur = get();
    const nextNodes = res.node && !cur.nodes.some((n) => n.id === res.node.id) ? [...cur.nodes, res.node] : cur.nodes;
    const nextEdges = res.edge && !cur.edges.some((e) => e.id === res.edge!.id) ? [...cur.edges, res.edge!] : cur.edges;
    set({ addClueOpen: false, nodes: nextNodes, edges: nextEdges });
    return res.node ?? null;
  },

  mergeNodes: async (nodeIds, primaryId) => {
    const s = get();
    if (!s.session || nodeIds.length < 2) return null;
    const res = await agentApi.mergeNodes(s.session.id, nodeIds, primaryId);
    const removedSet = new Set(res.removedIds);
    const nextInspector =
      s.inspectorNodeId && removedSet.has(s.inspectorNodeId) ? res.mergedNode.id : s.inspectorNodeId;
    set({ inspectorNodeId: nextInspector });
    await get().loadSession(s.session.id);
    return res;
  },

  mergeBatch: async (groups) => {
    const s = get();
    if (!s.session || groups.length === 0) return null;
    const res = await agentApi.mergeBatch(s.session.id, groups);
    set({ inspectorNodeId: null });
    await get().loadSession(s.session.id);
    return res;
  },

  createEdge: async (edge) => {
    const s = get();
    if (!s.session) return null;
    const res = await agentApi.createEdge(s.session.id, edge);
    if (res.edge) {
      set({ edges: [...get().edges, res.edge] });
    }
    return res.edge;
  },

  batchCreateEdges: async (edgesToCreate) => {
    const s = get();
    if (!s.session || edgesToCreate.length === 0) return null;
    const res = await agentApi.batchCreateEdges(s.session.id, edgesToCreate);
    if (res.created?.length) {
      const existingIds = new Set(get().edges.map((e) => e.id));
      const added = res.created.filter((e) => !existingIds.has(e.id));
      if (added.length > 0) {
        set({ edges: [...get().edges, ...added] });
      }
    }
    return { created: res.created || [], count: res.count ?? 0, skipped: res.skipped ?? 0 };
  },

  deleteEdge: async (edgeId) => {
    const s = get();
    if (!s.session) return;
    await agentApi.deleteEdge(s.session.id, edgeId);
    set({ edges: get().edges.filter((e) => e.id !== edgeId) });
  },

  importCrossSessionNodes: async (nodeIds) => {
    const s = get();
    if (!s.session || nodeIds.length === 0) return [];
    const res = await agentApi.importCrossSessionNodes(s.session.id, nodeIds);
    if (res.imported?.length) {
      set({ nodes: [...get().nodes, ...res.imported] });
    } else {
      await get().loadSession(s.session.id);
    }
    return res.imported || [];
  },

  updateNode: async (nodeId, patch) => {
    const s = get();
    if (!s.session) return;
    const res = await agentApi.updateNode(s.session.id, nodeId, patch);
    if (res.node) {
      set({ nodes: get().nodes.map((n) => (n.id === nodeId ? res.node! : n)) });
    } else {
      await get().loadSession(s.session.id);
    }
  },

  deleteNode: async (nodeId) => {
    const s = get();
    if (!s.session) return;
    await agentApi.deleteNode(s.session.id, nodeId);
    set({
      nodes: get().nodes.filter((n) => n.id !== nodeId),
      edges: get().edges.filter((e) => e.source !== nodeId && e.target !== nodeId),
      inspectorNodeId: get().inspectorNodeId === nodeId ? null : get().inspectorNodeId,
    });
  },

  batchNodes: async (nodeIds, op) => {
    const s = get();
    if (!s.session || nodeIds.length === 0) return 0;
    const res = await agentApi.batchNodes(s.session.id, { nodeIds, ...op });
    const idSet = new Set(nodeIds);
    if (op.action === 'delete') {
      set({
        nodes: get().nodes.filter((n) => !idSet.has(n.id)),
        edges: get().edges.filter((e) => !idSet.has(e.source) && !idSet.has(e.target)),
        inspectorNodeId:
          get().inspectorNodeId && idSet.has(get().inspectorNodeId!) ? null : get().inspectorNodeId,
      });
    } else if (op.action === 'star') {
      set({
        nodes: get().nodes.map((n) => (idSet.has(n.id) ? { ...n, starred: op.starred } : n)),
      });
    } else if (op.action === 'add_tags') {
      const clean = op.tags.map((t) => t.trim()).filter(Boolean);
      set({
        nodes: get().nodes.map((n) =>
          idSet.has(n.id)
            ? { ...n, tags: Array.from(new Set([...(n.tags || []), ...clean])).slice(0, 10) }
            : n
        ),
      });
    } else if (op.action === 'remove_tags') {
      const removeSet = new Set(op.tags.map((t) => t.trim()).filter(Boolean));
      set({
        nodes: get().nodes.map((n) =>
          idSet.has(n.id)
            ? { ...n, tags: (n.tags || []).filter((t) => !removeSet.has(t.trim())) }
            : n
        ),
      });
    } else if (op.action === 'rename_tag') {
      const fromTag = op.fromTag.trim();
      const toTag = op.toTag.trim();
      set({
        nodes: get().nodes.map((n) =>
          idSet.has(n.id) && (n.tags || []).some((t) => t.trim() === fromTag)
            ? {
                ...n,
                tags: Array.from(
                  new Set((n.tags || []).map((t) => (t.trim() === fromTag ? toTag : t.trim())).filter(Boolean))
                ).slice(0, 10),
              }
            : n
        ),
      });
    }
    return res.affected;
  },

  saveLayout: (positions) => {
    const s = get();
    if (!s.session || positions.length === 0) return;
    const sid = s.session.id;
    // 增量更新：仅对坐标实际发生变化的节点创建新对象，避免全量 nodes 引用震荡
    const byId = new Map(positions.map((p) => [p.id, p]));
    let changed = false;
    const nextNodes = s.nodes.map((n) => {
      const p = byId.get(n.id);
      if (!p) return n;
      const rx = Math.round(p.x);
      const ry = Math.round(p.y);
      if (n.position && Math.round(n.position.x) === rx && Math.round(n.position.y) === ry) {
        return n;
      }
      changed = true;
      return { ...n, position: { x: rx, y: ry } };
    });
    if (!changed) return;
    set({ nodes: nextNodes });
    if (saveLayoutTimer) clearTimeout(saveLayoutTimer);
    saveLayoutTimer = setTimeout(() => {
      saveLayoutTimer = null;
      void agentApi.saveLayout(sid, positions).catch(() => {
        toast.error(
          currentLang() === 'zh'
            ? '画布布局保存失败，刷新后将恢复到上次保存的排布'
            : 'Failed to save the layout — refresh will restore the last saved arrangement'
        );
      });
    }, 250);
  },

  toggleStar: async (nodeId, starred) => {
    const s = get();
    if (!s.session) return;
    set({ nodes: s.nodes.map((n) => (n.id === nodeId ? { ...n, starred } : n)) });
    try {
      await agentApi.star(s.session.id, nodeId, starred);
    } catch {
      set({ nodes: get().nodes.map((n) => (n.id === nodeId ? { ...n, starred: !starred } : n)) });
    }
  },

  // 一键仅刷新案情综述：基于当前最新证据墙重算结论与问题，不重跑外部文献检索
  refreshNarrative: async () => {
    const s = get();
    if (!s.session || s.narrativeBusy) return false;
    if (s.nodes.length === 0) {
      toast.error('证据墙尚无卡片，无法刷新报告');
      return false;
    }
    const sid = s.session.id;
    set({ narrativeBusy: true });
    try {
      const res = await agentApi.refreshNarrative(sid);
      if (get().session?.id === sid) {
        set({
          narrative: res.narrative,
          narrativeSnapshot: res.snapshot,
          narrativeBusy: false,
        });
      } else {
        set({ narrativeBusy: false });
      }
      toast.success('案情综述已按最新证据墙同步刷新');
      return true;
    } catch (e) {
      set({ narrativeBusy: false });
      toast.error(`刷新报告失败：${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  },

  // 深研方向：异步生成（POST 立即返回，结果经 SSE directions 事件到达）
  generateDirections: async () => {
    const s = get();
    if (!s.session || s.directionsBusy) return;
    if (s.nodes.length < 3) {
      toast.error(
        currentLang() === 'zh'
          ? '证据墙节点太少——先让 Serendip 完成至少一轮自主研究，再来提炼深研方向'
          : 'Too few cards on the wall — finish an autonomous research run first'
      );
      return;
    }
    const sid = s.session.id;
    set({ directionsBusy: true });
    try {
      await agentApi.generateDirections(sid, currentLang());
    } catch (e) {
      set({ directionsBusy: false });
      toast.error(
        currentLang() === 'zh'
          ? `深研方向生成启动失败：${e instanceof Error ? e.message : String(e)}`
          : `Failed to start path distillation: ${e instanceof Error ? e.message : String(e)}`
      );
      return;
    }
    // SSE 掉线兑底：120s 后仍未收到 directions 事件 → 拉全量恢复
    setTimeout(() => {
      const cur = useStudio.getState();
      if (cur.session?.id === sid && cur.directionsBusy) {
        void cur
          .loadSession(sid)
          .then(() => useStudio.setState({ directionsBusy: false }))
          .catch(() => useStudio.setState({ directionsBusy: false }));
      }
    }, 120000);
  },

  updateExperimentRow: async (payload) => {
    const s = get();
    if (!s.session || !s.directions) return null;
    const prev = s.directions;
    const nextDirs: ResearchDirections = {
      ...prev,
      directions: prev.directions.map((dir, di) => {
        if (di !== payload.directionIndex || !dir.plan) return dir;
        const baseRows =
          dir.plan.experimentMatrix && dir.plan.experimentMatrix.length > 0
            ? dir.plan.experimentMatrix
            : payload.fallbackRows ?? [];
        const nextRows = baseRows.map((row, ri) => {
          if (ri !== payload.rowIndex) return row;
          const updated: ExperimentDesignRow = { ...row, updatedAt: Date.now() };
          if (payload.verifyStatus) updated.verifyStatus = payload.verifyStatus;
          if (typeof payload.resultNote === 'string') {
            const t = payload.resultNote.trim();
            if (t) updated.resultNote = t;
            else delete updated.resultNote;
          }
          if (payload.linkedNodeId === null) delete updated.linkedNodeId;
          else if (typeof payload.linkedNodeId === 'string' && payload.linkedNodeId) updated.linkedNodeId = payload.linkedNodeId;
          return updated;
        });
        return { ...dir, plan: { ...dir.plan, experimentMatrix: nextRows } };
      }),
    };
    set({ directions: nextDirs });
    try {
      const res = await agentApi.updateExperimentRow(s.session.id, payload);
      if (res.directions) set({ directions: res.directions });
      return res.directions ?? nextDirs;
    } catch (e) {
      set({ directions: prev });
      toast.error(`更新实验状态失败：${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  },

  // ---------- 课题探索闭环（Task 16） ----------

  openExplore: (nodeId) => set({ exploreNodeId: nodeId, exploreOpen: true }),
  setExploreOpen: (v) => set({ exploreOpen: v }),

  setResearchPreset: (focus) =>
    set(
      focus != null
        ? { researchPreset: focus, researchDialogOpen: true, exploreOpen: false }
        : { researchPreset: null }
    ),

  resynthesize: async () => {
    const s = get();
    if (!s.session || s.resyncBusy) return;
    if (isAgentWorking(s.session.status)) return;
    if (s.nodes.length === 0) return;
    const sid = s.session.id;
    set({ resyncBusy: true });
    try {
      await agentApi.resynthesize(sid, currentLang());
    } catch (e) {
      set({ resyncBusy: false });
      toast.error(
        currentLang() === 'zh'
          ? `重梳理启动失败：${e instanceof Error ? e.message : String(e)}`
          : `Failed to start re-synthesis: ${e instanceof Error ? e.message : String(e)}`
      );
      return;
    }
    setTimeout(() => {
      const cur = useStudio.getState();
      if (cur.session?.id === sid && cur.resyncBusy) {
        void cur
          .loadSession(sid)
          .then(() => useStudio.setState({ resyncBusy: false }))
          .catch(() => useStudio.setState({ resyncBusy: false }));
      }
    }, 200000);
  },

  finalizeNow: async () => {
    const s = get();
    if (!s.session || s.finalizeBusy) return;
    if (isAgentWorking(s.session.status)) return;
    if (s.nodes.length === 0) return;
    const sid = s.session.id;
    set({ finalizeBusy: true });
    try {
      await agentApi.finalize(sid, currentLang());
    } catch (e) {
      set({ finalizeBusy: false });
      toast.error(
        currentLang() === 'zh'
          ? `补收官启动失败：${e instanceof Error ? e.message : String(e)}`
          : `Failed to start finalization: ${e instanceof Error ? e.message : String(e)}`
      );
      return;
    }
    setTimeout(() => {
      const cur = useStudio.getState();
      if (cur.session?.id === sid && cur.finalizeBusy) {
        void cur
          .loadSession(sid)
          .then(() => useStudio.setState({ finalizeBusy: false }))
          .catch(() => useStudio.setState({ finalizeBusy: false }));
      }
    }, 200000);
  },

  generateExplorePlan: async (nodeId) => {
    const s = get();
    if (!s.session || s.exploreBusy[nodeId]) return;
    if (s.explorations[nodeId]) return;
    const sid = s.session.id;
    set({ exploreBusy: { ...s.exploreBusy, [nodeId]: 'plan' } });
    try {
      await agentApi.generateExplorePlan(sid, nodeId, currentLang());
    } catch (e) {
      const next = { ...get().exploreBusy };
      delete next[nodeId];
      set({ exploreBusy: next });
      toast.error(
        currentLang() === 'zh'
          ? `探索方案生成启动失败：${e instanceof Error ? e.message : String(e)}`
          : `Failed to start plan generation: ${e instanceof Error ? e.message : String(e)}`
      );
      return;
    }
    setTimeout(() => {
      const cur = useStudio.getState();
      if (cur.session?.id === sid && cur.exploreBusy[nodeId]) {
        void cur
          .loadSession(sid)
          .then(() => {
            const b = { ...useStudio.getState().exploreBusy };
            delete b[nodeId];
            useStudio.setState({ exploreBusy: b });
          })
          .catch(() => {
            const b = { ...useStudio.getState().exploreBusy };
            delete b[nodeId];
            useStudio.setState({ exploreBusy: b });
          });
      }
    }, 150000);
  },

  regenerateExplorePlan: async (nodeId) => {
    const s = get();
    if (!s.session || s.exploreBusy[nodeId]) return;
    const sid = s.session.id;
    set({ exploreBusy: { ...s.exploreBusy, [nodeId]: 'plan' } });
    try {
      await agentApi.regenerateExplorePlan(sid, nodeId, currentLang());
    } catch (e) {
      const next = { ...get().exploreBusy };
      delete next[nodeId];
      set({ exploreBusy: next });
      toast.error(
        currentLang() === 'zh'
          ? `重新生成失败：${e instanceof Error ? e.message : String(e)}`
          : `Failed to regenerate: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  },

  submitExploreFeedback: async (nodeId, text) => {
    const s = get();
    if (!s.session || s.exploreBusy[nodeId]) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    const sid = s.session.id;
    set({ exploreBusy: { ...s.exploreBusy, [nodeId]: 'feedback' } });
    try {
      await agentApi.submitExploreFeedback(sid, nodeId, trimmed, currentLang());
    } catch (e) {
      const next = { ...get().exploreBusy };
      delete next[nodeId];
      set({ exploreBusy: next });
      toast.error(
        currentLang() === 'zh'
          ? `反馈提交失败：${e instanceof Error ? e.message : String(e)}`
          : `Failed to submit feedback: ${e instanceof Error ? e.message : String(e)}`
      );
      return;
    }
    setTimeout(() => {
      const cur = useStudio.getState();
      if (cur.session?.id === sid && cur.exploreBusy[nodeId]) {
        void cur
          .loadSession(sid)
          .then(() => {
            const b = { ...useStudio.getState().exploreBusy };
            delete b[nodeId];
            useStudio.setState({ exploreBusy: b });
          })
          .catch(() => {
            const b = { ...useStudio.getState().exploreBusy };
            delete b[nodeId];
            useStudio.setState({ exploreBusy: b });
          });
      }
    }, 180000);
  },
  applyEvent: (ev) => {
    const s = get();
    switch (ev.type) {
      case 'hello': {
        set({ connected: true });
        break;
      }
      case 'message': {
        const msg: ChatMessage = {
          id: ev.id,
          role: ev.role,
          kind: ev.kind as ChatMessage['kind'],
          content: ev.content,
          data: ev.data ?? null,
          createdAt: ev.createdAt,
        };
        const exists = s.messages.some((m) => m.id === msg.id);
        if (exists) break;
        const optimisticIdx = msg.role === 'user'
          ? s.messages.findIndex((m) => m.id.startsWith('tmp-') && m.content === msg.content)
          : -1;
        const messages = optimisticIdx >= 0
          ? s.messages.map((m, i) => (i === optimisticIdx ? msg : m))
          : [...s.messages, msg];
        if (
          msg.role === 'assistant' &&
          (msg.kind === 'chat' || msg.kind === 'question' || msg.kind === 'synthesis')
        ) {
          set({ messages, interviewBusy: false });
        } else {
          set({ messages });
        }
        if (msg.kind === 'chat' && msg.data && (msg.data as Record<string, unknown>).ready) {
          void get().refreshSessions();
        }
        break;
      }
      case 'phase': {
        if (s.session) {
          set({ session: { ...s.session, phase: ev.phase, status: ev.status } });
        }
        set({
          activity: pushActivity(s, {
            id: evtId('phase'),
            ts: Date.now(),
            type: 'phase',
            summary: `→ ${PHASE_LABEL[ev.phase][currentLang()]} · ${STATUS_LABEL[ev.status][currentLang()]}`,
          }),
        });
        // 用户回答 ask_user 后后端恢复研究（status→running）——此时也解锁输入框，
        // 否则要等到下一次阶段性综合才能继续补充素材
        if (
          ev.status === 'done' ||
          ev.status === 'idle' ||
          ev.status === 'error' ||
          ev.status === 'running' ||
          ev.status === 'thinking'
        ) {
          set({ toolRunning: null, interviewBusy: false });
        }
        // 综述重梳理完成（Task 20）：phase(done) 到达 → 解锁 + 提示（narrative 由后续 state 快照带回）
        if (s.resyncBusy && ev.status === 'done') {
          set({ resyncBusy: false });
          toast.success(
            currentLang() === 'zh'
              ? '综述已按最新证据墙重新梳理'
              : 'Review re-synthesized from the latest wall'
          );
        }
        // 手动补收官完成（Task 23）：phase(done) 到达 → 解锁 + 提示（pendingFinal 清零由 state 快照带回）
        if (s.finalizeBusy && ev.status === 'done') {
          set({ finalizeBusy: false });
          toast.success(
            currentLang() === 'zh'
              ? '补收官完成：最终综述已补齐'
              : 'Finalization done: the final review is ready'
          );
        }
        break;
      }
      case 'thought': {
        set({
          lastThought: { step: ev.step, text: ev.text },
          activity: pushActivity(s, {
            id: evtId(`thought-${ev.step}`),
            ts: Date.now(),
            type: 'thought',
            step: ev.step,
            summary: ev.text.replace(/\s+/g, ' ').slice(0, 200),
          }),
        });
        break;
      }
      case 'tool_call': {
        set({
          toolRunning: { callId: ev.callId, tool: ev.tool, args: ev.args, step: ev.step, ts: Date.now() },
          activity: pushActivity(s, {
            id: `tc-${ev.callId}`,
            ts: Date.now(),
            type: 'tool_call',
            tool: ev.tool,
            step: ev.step,
            summary: `→ ${ev.tool}`,
          }),
        });
        break;
      }
      case 'tool_result': {
        set({
          toolRunning: s.toolRunning?.callId === ev.callId ? null : s.toolRunning,
          activity: pushActivity(s, {
            id: `tr-${ev.callId}`,
            ts: Date.now(),
            type: 'tool_result',
            tool: ev.tool,
            ok: ev.ok,
            durationMs: ev.durationMs,
            step: ev.step,
            summary: ev.summary,
          }),
        });
        break;
      }
      case 'state': {
        set(ingestState(s, ev));
        break;
      }
      case 'plan': {
        set({ plan: ev.plan });
        break;
      }
      case 'directions': {
        // SSE 事件的 data 即 ResearchDirections 本体（use-agent-stream 展开为 {type, generatedAt, summary, directions}）
        set({
          directions: {
            generatedAt: ev.generatedAt ?? Date.now(),
            ...(ev.summary ? { summary: ev.summary } : {}),
            directions: Array.isArray(ev.directions) ? ev.directions : [],
          },
          directionsBusy: false,
        });
        break;
      }
      case 'explore': {
        // 课题探索闭环：方案生成 / 反馈推导结果（含重整后的证据墙 state 快照由独立 state 事件到达）
        const busy = { ...s.exploreBusy };
        delete busy[ev.nodeId];
        set({
          explorations: { ...s.explorations, [ev.nodeId]: ev.exploration },
          exploreBusy: busy,
        });
        break;
      }
      case 'done': {
        set({ toolRunning: null, interviewBusy: false });
        void get().refreshSessions();
        break;
      }
      case 'error': {
        // 探索任务失败也会广播 error → 同步清 busy，避免按钮永久锁死
        const busy = { ...s.exploreBusy };
        for (const k of Object.keys(busy)) delete busy[k];
        set({ toolRunning: null, interviewBusy: false, directionsBusy: false, exploreBusy: busy, resyncBusy: false, finalizeBusy: false });
        if (ev.message) {
          toast.error(ev.message);
        }
        break;
      }
    }
  },

  setConnected: (v) => set({ connected: v }),

  openInspector: (nodeId) => set({ inspectorNodeId: nodeId }),
  setResearchDialog: (v) => set({ researchDialogOpen: v }),
  setAddClue: (v) => set({ addClueOpen: v }),
  setMobileView: (v) => set({ mobileView: v }),
  setCausalChainAnchorId: (nodeId) => set({ causalChainAnchorId: nodeId }),
  setWorkspaceTab: (v) => set({ workspaceTab: v }),
}));

// ---------- 派生工具 ----------
export function selectInspectorNode(s: Pick<StudioState, 'inspectorNodeId' | 'nodes'>): BoardNode | null {
  if (!s.inspectorNodeId) return null;
  return s.nodes.find((n) => n.id === s.inspectorNodeId) ?? null;
}

export function isAgentWorking(status: AgentStatus | undefined): boolean {
  return status === 'running' || status === 'thinking';
}

export function fmtElapsed(ms: number): string {
  if (!ms || ms < 0) return '0:00';
  const total = Math.floor(ms / 1000);
  if (total >= 3600) {
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    return `${h}h ${String(m).padStart(2, '0')}m`;
  }
  const m = Math.floor(total / 60);
  const sec = total % 60;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

export function fmtTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
