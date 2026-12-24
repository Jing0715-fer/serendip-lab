'use client';

// llm-settings-dialog.tsx — LLM 供应商配置（Task 11 → Task 12 升级）
// 参照 pdb-tracker-web-v5 的供应商目录设计：目录卡片选择 → 模型 → Key →
// Base URL 覆盖 → 温度 → 分面孔 thinking 开关；支持连接测试。
// Task 12：① 填写 API Key 后自动拉取远端模型列表（GET /models，OpenAI 兼容）；
//          ② 手动「获取模型列表」按钮；③ 跨供应商 Key 状态修复（切换供应商时
//             不再把旧供应商的已存 Key 当作当前供应商的 Key）。
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  Brain,
  CheckCircle2,
  ExternalLink,
  Globe,
  KeyRound,
  Loader2,
  PlugZap,
  RefreshCw,
  Search,
  Thermometer,
  Trash2,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { agentApi } from '@/lib/agent-api';
import {
  AGENT_FACE_LABEL,
  fmt,
  useI18n,
  useT,
  type Lang,
} from '@/lib/i18n';
import type {
  AgentFace,
  LlmSettingsView,
  ProviderModelInfo,
  ProviderProfileInfo,
  LlmTestResult,
  WebSearchProvider,
  WebSearchTestResult,
} from '@/lib/types';

const FACE_ORDER: AgentFace[] = ['interviewer', 'planner', 'investigator', 'synthesizer'];
const FACE_HINT: Record<AgentFace, Record<Lang, string>> = {
  interviewer: { zh: '对话延迟优先', en: 'Latency-sensitive dialogue' },
  planner: { zh: '任务分解与假说设计', en: 'Task decomposition & hypotheses' },
  investigator: { zh: 'ReAct 循环主脑', en: 'ReAct loop core' },
  synthesizer: { zh: '综述叙事与评分', en: 'Review narrative & scoring' },
};
const WEB_SEARCH_OPTIONS: { id: WebSearchProvider; label: string; hint: string }[] = [
  { id: 'auto', label: '自动降级', hint: 'Tavily → Brave → 内置' },
  { id: 'tavily', label: 'Tavily', hint: 'AI 搜索与抽取' },
  { id: 'brave', label: 'Brave', hint: '独立网页索引' },
  { id: 'zai', label: '内置网关', hint: 'z-ai SDK' },
];

export function LlmSettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const t = useT();
  const lang = useI18n((s) => s.lang);
  const [catalog, setCatalog] = useState<ProviderProfileInfo[]>([]);
  const [providerId, setProviderId] = useState('builtin');
  const [model, setModel] = useState('');
  const [modelInput, setModelInput] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [hasKey, setHasKey] = useState(false);
  /** 打开面板时已保存配置所属的供应商（跨供应商 Key 修复） */
  const savedProviderId = useRef('builtin');
  const [baseUrlOverride, setBaseUrlOverride] = useState('');
  const [temperature, setTemperature] = useState('');
  const [thinking, setThinking] = useState<Record<AgentFace, boolean>>({
    interviewer: false,
    planner: true,
    investigator: true,
    synthesizer: true,
  });
  const [faceModels, setFaceModels] = useState<Partial<Record<AgentFace, string>>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<LlmTestResult | null>(null);

  // ---- Web 搜索配置 ----
  const [webSearchProvider, setWebSearchProvider] = useState<WebSearchProvider>('auto');
  const [tavilyApiKey, setTavilyApiKey] = useState('');
  const [braveApiKey, setBraveApiKey] = useState('');
  const [hasTavilyKey, setHasTavilyKey] = useState(false);
  const [hasBraveKey, setHasBraveKey] = useState(false);
  const [tavilyKeyMasked, setTavilyKeyMasked] = useState('');
  const [braveKeyMasked, setBraveKeyMasked] = useState('');
  const [clearTavilyKey, setClearTavilyKey] = useState(false);
  const [clearBraveKey, setClearBraveKey] = useState(false);
  const [testingWebSearch, setTestingWebSearch] = useState(false);
  const [webSearchTestResult, setWebSearchTestResult] = useState<WebSearchTestResult | null>(null);

  // ---- 远端模型列表发现（Task 12） ----
  const [remoteModels, setRemoteModels] = useState<ProviderModelInfo[] | null>(null);
  const [remoteModelsNote, setRemoteModelsNote] = useState<string | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  /** 上一次自动获取的签名（provider|key|url），防抖去重 */
  const lastAutoSig = useRef('');

  // 打开时拉取配置
  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setTestResult(null);
    setWebSearchTestResult(null);
    setRemoteModels(null);
    setRemoteModelsNote(null);
    lastAutoSig.current = '';
    agentApi
      .getLlmConfig()
      .then(({ settings, catalog }) => {
        setCatalog(catalog);
        setProviderId(settings.providerId);
        setModel(settings.model);
        setModelInput('');
        setHasKey(settings.hasKey);
        savedProviderId.current = settings.providerId;
        setApiKey('');
        setBaseUrlOverride(settings.baseUrlOverride);
        setTemperature(settings.temperature == null ? '' : String(settings.temperature));
        setThinking(settings.thinking);
        setFaceModels(settings.faceModels ?? {});
        const ws = settings.webSearch;
        setWebSearchProvider(ws?.provider ?? 'auto');
        setHasTavilyKey(Boolean(ws?.hasTavilyKey));
        setHasBraveKey(Boolean(ws?.hasBraveKey));
        setTavilyKeyMasked(ws?.tavilyKeyMasked ?? '');
        setBraveKeyMasked(ws?.braveKeyMasked ?? '');
        setTavilyApiKey('');
        setBraveApiKey('');
        setClearTavilyKey(false);
        setClearBraveKey(false);
      })
      .catch((e) => toast.error(fmt(t('llm.readFailed'), { msg: e.message })))
      .finally(() => setLoading(false));
  }, [open, t]);

  const profile = catalog.find((p) => p.id === providerId);
  const isBuiltin = providerId === 'builtin';
  const supportsThinking = isBuiltin || providerId === 'anthropic';
  const effectiveModel = modelInput.trim() || model || profile?.defaultModel || '';
  const catalogModels = profile?.models ?? [];
  const models = remoteModels ?? catalogModels;
  /** 已存 Key 只对它所属的供应商有效（切换供应商后必须重新填写） */
  const keyConfigured = hasKey && providerId === savedProviderId.current;

  // ---- 模型列表拉取（自动 + 手动共用） ----
  const fetchModels = useCallback(
    async (opts: { manual?: boolean } = {}) => {
      if (!profile || isBuiltin || profile.supportsModelList === false) return;
      if (providerId === 'custom' && !baseUrlOverride.trim()) {
        if (opts.manual) toast.error(t('llm.customUrlFirst'));
        return;
      }
      if (!apiKey.trim() && !keyConfigured && !profile.keyless) {
        if (opts.manual) toast.error(t('llm.needKeyFirst'));
        return;
      }
      setFetchingModels(true);
      setRemoteModelsNote(null);
      try {
        const r = await agentApi.fetchLlmModels({
          providerId,
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          ...(baseUrlOverride.trim() ? { baseUrlOverride: baseUrlOverride.trim() } : {}),
        });
        if (r.ok && r.models.length > 0) {
          setRemoteModels(r.models);
          setRemoteModelsNote(r.discovered ? fmt(t('llm.fetchedNote'), { name: profile.displayName, n: r.count }) : null);
          // 当前选中模型不在列表中 → 切到列表第一个
          const cur = modelInput.trim() || model || profile.defaultModel;
          if (cur && !r.models.some((m) => m.id === cur)) {
            setModel(r.models[0].id);
            setModelInput('');
            toast.info(fmt(t('llm.notInList'), { model: r.models[0].id }));
          }
        } else {
          setRemoteModels(null);
          setRemoteModelsNote(r.error ?? t('llm.noList'));
          if (opts.manual) toast.error(fmt(t('llm.fetchFailed'), { msg: r.error ?? 'unknown' }));
        }
      } catch (e) {
        setRemoteModels(null);
        setRemoteModelsNote(e instanceof Error ? e.message : String(e));
        if (opts.manual) toast.error(fmt(t('llm.fetchFailed'), { msg: e instanceof Error ? e.message : String(e) }));
      } finally {
        setFetchingModels(false);
      }
    },
    [profile, isBuiltin, providerId, apiKey, keyConfigured, baseUrlOverride, model, modelInput, t]
  );

  // 自动获取：填完 Key（停止输入 900ms）或切换到无 Key 供应商时触发
  useEffect(() => {
    if (loading || !profile || isBuiltin || profile.supportsModelList === false) return;
    const keyReady = apiKey.trim().length >= 8 || (profile.keyless && providerId !== 'custom');
    const urlReady = providerId !== 'custom' || baseUrlOverride.trim().length > 8;
    if (!keyReady || !urlReady) return;
    const sig = `${providerId}|${apiKey.trim()}|${baseUrlOverride.trim()}|${keyConfigured ? 'saved' : 'nosaved'}`;
    if (sig === lastAutoSig.current) return;
    lastAutoSig.current = sig;
    const timer = setTimeout(() => void fetchModels(), 900);
    return () => clearTimeout(timer);
  }, [loading, providerId, apiKey, baseUrlOverride, catalog, keyConfigured, fetchModels]);

  const buildWebSearchPatch = useCallback(
    () => ({
      provider: webSearchProvider,
      ...(tavilyApiKey.trim()
        ? { tavilyApiKey: tavilyApiKey.trim() }
        : clearTavilyKey
          ? { clearTavilyApiKey: true }
          : {}),
      ...(braveApiKey.trim()
        ? { braveApiKey: braveApiKey.trim() }
        : clearBraveKey
          ? { clearBraveApiKey: true }
          : {}),
    }),
    [webSearchProvider, tavilyApiKey, clearTavilyKey, braveApiKey, clearBraveKey]
  );

  const syncWebSearchView = useCallback((ws?: LlmSettingsView['webSearch']) => {
    setWebSearchProvider(ws?.provider ?? 'auto');
    setHasTavilyKey(Boolean(ws?.hasTavilyKey));
    setHasBraveKey(Boolean(ws?.hasBraveKey));
    setTavilyKeyMasked(ws?.tavilyKeyMasked ?? '');
    setBraveKeyMasked(ws?.braveKeyMasked ?? '');
    setTavilyApiKey('');
    setBraveApiKey('');
    setClearTavilyKey(false);
    setClearBraveKey(false);
  }, []);

  const save = useCallback(async () => {
    if (!isBuiltin && !profile?.keyless && !keyConfigured && !apiKey.trim()) {
      toast.error(t('llm.needKey'));
      return;
    }
    if (!isBuiltin && providerId === 'custom' && !baseUrlOverride.trim()) {
      toast.error(t('llm.needUrl'));
      return;
    }
    setSaving(true);
    try {
      const res = await agentApi.saveLlmConfig({
        providerId,
        model: effectiveModel,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        baseUrlOverride,
        ...(temperature.trim() === '' || !Number.isFinite(Number(temperature))
          ? { temperature: null }
          : { temperature: Number(temperature) }),
        thinking,
        faceModels,
        webSearch: buildWebSearchPatch(),
      });
      savedProviderId.current = providerId;
      setApiKey('');
      setHasKey(res.settings.hasKey);
      syncWebSearchView(res.settings.webSearch);
      toast.success(t('llm.saved'));
      onOpenChange(false);
    } catch (e) {
      toast.error(fmt(t('llm.saveFailed'), { msg: e instanceof Error ? e.message : String(e) }));
    } finally {
      setSaving(false);
    }
  }, [
    isBuiltin,
    profile,
    keyConfigured,
    apiKey,
    providerId,
    baseUrlOverride,
    effectiveModel,
    temperature,
    thinking,
    faceModels,
    buildWebSearchPatch,
    syncWebSearchView,
    onOpenChange,
    t,
  ]);

  const runTest = useCallback(async () => {
    setTesting(true);
    setTestResult(null);
    try {
      // 测试前先把当前表单状态保存（后端按持久化配置测试）
      const res = await agentApi.saveLlmConfig({
        providerId,
        model: effectiveModel,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        baseUrlOverride,
        ...(temperature.trim() === '' || !Number.isFinite(Number(temperature))
          ? { temperature: null }
          : { temperature: Number(temperature) }),
        thinking,
        faceModels,
        webSearch: buildWebSearchPatch(),
      });
      savedProviderId.current = providerId;
      setHasKey(res.settings.hasKey);
      setApiKey('');
      syncWebSearchView(res.settings.webSearch);
      const r = await agentApi.testLlmConfig();
      setTestResult(r);
    } catch (e) {
      setTestResult({ ok: false, latencyMs: 0, model: effectiveModel, provider: providerId, error: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  }, [providerId, effectiveModel, apiKey, baseUrlOverride, temperature, thinking, faceModels, buildWebSearchPatch, syncWebSearchView]);

  const runWebSearchTest = useCallback(async () => {
    setTestingWebSearch(true);
    setWebSearchTestResult(null);
    try {
      const res = await agentApi.saveLlmConfig({
        webSearch: buildWebSearchPatch(),
      });
      syncWebSearchView(res.settings.webSearch);
      const r = await agentApi.testWebSearch();
      setWebSearchTestResult(r);
    } catch (e) {
      setWebSearchTestResult({
        ok: false,
        provider: webSearchProvider,
        latencyMs: 0,
        count: 0,
        error: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setTestingWebSearch(false);
    }
  }, [buildWebSearchPatch, syncWebSearchView, webSearchProvider]);

  const [activeTab, setActiveTab] = useState<'llm' | 'web'>('llm');

  const webSearchConfigured = (hasTavilyKey && !clearTavilyKey) || (hasBraveKey && !clearBraveKey);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88dvh] w-[94vw] max-w-[780px] flex-col gap-0 overflow-hidden border-stone-300/90 bg-[#f7f4ee] p-0 shadow-xl dark:border-stone-700 dark:bg-[#171411] sm:max-w-[780px]">
        {/* 固定顶栏：标题 + 分段标签切换 */}
        <DialogHeader className="flex-none border-b border-stone-300/70 bg-[#fbf8f2] px-5 py-3.5 pr-12 dark:border-stone-800 dark:bg-[#1c1814]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#a3450f]/12 text-[#a3450f] dark:bg-amber-500/15 dark:text-amber-400">
                <PlugZap size={15} />
              </div>
              <div className="min-w-0">
                <DialogTitle className="font-display text-[15px] font-bold leading-tight text-stone-800 dark:text-stone-100">
                  {t('llm.title')}
                </DialogTitle>
                <p className="mt-0.5 truncate text-[11px] text-stone-500 dark:text-stone-400">
                  {profile?.displayName ?? providerId}
                  {effectiveModel ? ` · ${effectiveModel}` : ''}
                </p>
              </div>
            </div>

            {/* 分段切换：大模型与推理 / Web 搜索 */}
            <div className="inline-flex items-center rounded-lg border border-stone-300/80 bg-stone-200/50 p-0.5 dark:border-stone-700 dark:bg-stone-900/70">
              <button
                type="button"
                onClick={() => setActiveTab('llm')}
                className={cn(
                  'flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium transition-all',
                  activeTab === 'llm'
                    ? 'bg-white text-stone-900 shadow-xs dark:bg-stone-800 dark:text-stone-100'
                    : 'text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200'
                )}
              >
                <Brain size={12.5} className={activeTab === 'llm' ? 'text-[#a3450f] dark:text-amber-400' : undefined} />
                模型与推理
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('web')}
                className={cn(
                  'flex items-center gap-1.5 rounded-md px-3 py-1 text-[12px] font-medium transition-all',
                  activeTab === 'web'
                    ? 'bg-white text-stone-900 shadow-xs dark:bg-stone-800 dark:text-stone-100'
                    : 'text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200'
                )}
              >
                <Globe size={12.5} className={activeTab === 'web' ? 'text-[#a3450f] dark:text-amber-400' : undefined} />
                Web 搜索
                {webSearchConfigured && (
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" title="已配置搜索 Key" />
                )}
              </button>
            </div>
          </div>
        </DialogHeader>

        {/* 主体内容区 */}
        <div className="studio-scroll min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {loading ? (
            <div className="flex items-center justify-center py-16 text-stone-400">
              <Loader2 size={20} className="animate-spin" />
            </div>
          ) : activeTab === 'llm' ? (
            <div className="space-y-4">
              {/* 1. 供应商目录：5 列紧凑网格，彻底告别文字尴尬换行 */}
              <section className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-stone-700 dark:text-stone-200">
                    <PlugZap size={13} className="text-[#a3450f] dark:text-amber-400" />
                    {t('llm.provider')}
                    <span className="text-[11px] font-normal text-stone-400">（{fmt(t('llm.providerCount'), { n: catalog.length })}）</span>
                  </div>
                  {profile?.docsUrl && (
                    <a
                      href={profile.docsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-800 underline-offset-2 hover:underline dark:text-emerald-400"
                    >
                      {t('llm.getKey')} <ExternalLink size={10} />
                    </a>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 md:grid-cols-5">
                  {catalog.map((p) => {
                    const selected = providerId === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        title={p.displayName}
                        onClick={() => {
                          setProviderId(p.id);
                          setModel(p.defaultModel || '');
                          setModelInput('');
                          setTestResult(null);
                          setRemoteModels(null);
                          setRemoteModelsNote(null);
                        }}
                        className={cn(
                          'group relative rounded-lg border px-2.5 py-2 text-left transition-all',
                          selected
                            ? 'border-[#a3450f] bg-[#fdf3dc] shadow-xs ring-1 ring-[#a3450f]/20 dark:border-amber-500 dark:bg-amber-950/45'
                            : 'border-stone-300/80 bg-white/70 hover:border-stone-400 hover:bg-white dark:border-stone-700/80 dark:bg-stone-800/50 dark:hover:border-stone-500'
                        )}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span
                            className={cn(
                              'truncate text-[12px] font-semibold leading-snug',
                              selected ? 'text-[#8a380c] dark:text-amber-300' : 'text-stone-700 dark:text-stone-200'
                            )}
                          >
                            {p.displayName}
                          </span>
                          {selected && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#a3450f] dark:bg-amber-400" />}
                        </div>
                        <div className="mt-0.5 truncate text-[10px] text-stone-400">
                          {p.keyless ? t('llm.keyless') : p.models.length ? fmt(t('llm.modelsCount'), { n: p.models.length }) : t('llm.urlKey')}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {profile?.note && (
                  <p className="rounded-lg border border-amber-300/60 bg-amber-50/70 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-300">
                    {profile.note}
                  </p>
                )}
              </section>

              {/* 2. 连接与模型参数：双列卡片式排版 */}
              <section className="rounded-xl border border-stone-300/75 bg-white/75 p-4 shadow-2xs dark:border-stone-700/80 dark:bg-stone-900/45">
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {/* 模型 */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[12px] font-medium text-stone-700 dark:text-stone-200">
                      <span>{t('llm.model')}</span>
                      {isBuiltin && <span className="text-[10.5px] font-normal text-stone-400">{t('llm.builtinNote')}</span>}
                    </div>
                    <div className="flex gap-1.5">
                      {models.length > 0 ? (
                        <Select value={model || profile?.defaultModel || ''} onValueChange={(v) => { setModel(v); setModelInput(''); }}>
                          <SelectTrigger className="h-9 min-w-0 flex-1 border-stone-300 bg-white text-[12.5px] dark:border-stone-700 dark:bg-stone-800/80">
                            <SelectValue placeholder={t('llm.selectModel')} />
                          </SelectTrigger>
                          <SelectContent className="max-h-72 border-stone-300 bg-[#fdfaf1] dark:border-stone-700 dark:bg-stone-900">
                            {models.map((m) => (
                              <SelectItem key={m.id} value={m.id} className="text-[12.5px]">
                                <span className="max-w-[280px] truncate">{m.name}</span>
                                {m.contextWindow ? <span className="ml-1 shrink-0 text-[10px] text-stone-400">{Math.round(m.contextWindow / 1000)}k</span> : null}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Input
                          value={modelInput || model}
                          onChange={(e) => setModelInput(e.target.value)}
                          placeholder={t('llm.modelPh')}
                          className="h-9 min-w-0 flex-1 border-stone-300 bg-white font-mono text-[12px] dark:border-stone-700 dark:bg-stone-800/80"
                        />
                      )}
                      {!isBuiltin && profile?.supportsModelList !== false && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-9 shrink-0 gap-1 border-stone-300 bg-white px-2.5 text-[11.5px] text-stone-700 hover:bg-stone-50 dark:border-stone-600 dark:bg-stone-800 dark:text-stone-200"
                          onClick={() => void fetchModels({ manual: true })}
                          disabled={fetchingModels}
                        >
                          {fetchingModels ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                          {t('llm.fetchList')}
                        </Button>
                      )}
                    </div>
                    {models.length > 0 && (
                      <Input
                        value={modelInput}
                        onChange={(e) => setModelInput(e.target.value)}
                        placeholder={t('llm.manualModel')}
                        className="h-8 border-stone-300/80 bg-white/80 font-mono text-[11.5px] dark:border-stone-700 dark:bg-stone-800/60"
                      />
                    )}
                    {remoteModelsNote && (
                      <p className={cn('text-[10.5px] leading-snug', remoteModels ? 'text-emerald-700 dark:text-emerald-400' : 'text-stone-400')}>
                        {remoteModels ? remoteModelsNote : `⚠ ${remoteModelsNote}`}
                      </p>
                    )}
                  </div>

                  {/* 采样温度 */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[12px] font-medium text-stone-700 dark:text-stone-200">
                      <span className="flex items-center gap-1">
                        <Thermometer size={12} className="text-[#a3450f] dark:text-amber-400" /> {t('llm.temperature')}
                      </span>
                      <span className="text-[10.5px] font-normal text-stone-400">调查建议 0.2–0.7</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Input
                        value={temperature}
                        onChange={(e) => setTemperature(e.target.value)}
                        placeholder={t('llm.tempPh')}
                        inputMode="decimal"
                        className="h-9 w-28 border-stone-300 bg-white text-[12.5px] tabular-nums dark:border-stone-700 dark:bg-stone-800/80"
                      />
                      <div className="flex flex-wrap items-center gap-1">
                        {[
                          { label: '默认', val: '' },
                          { label: '0.2', val: '0.2' },
                          { label: '0.5', val: '0.5' },
                          { label: '0.7', val: '0.7' },
                        ].map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => setTemperature(preset.val)}
                            className={cn(
                              'rounded-md border px-2 py-1 text-[11px] transition-colors',
                              temperature === preset.val
                                ? 'border-[#a3450f]/60 bg-[#fdf3dc] font-medium text-[#8a380c] dark:border-amber-600 dark:bg-amber-950/40 dark:text-amber-300'
                                : 'border-stone-300/80 bg-white/80 text-stone-500 hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-800/60 dark:text-stone-400'
                            )}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* API Key */}
                  {!isBuiltin && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-[12px] font-medium text-stone-700 dark:text-stone-200">
                        <span className="flex items-center gap-1">
                          <KeyRound size={12} className="text-[#a3450f] dark:text-amber-400" /> {t('llm.apiKey')}
                        </span>
                        {keyConfigured && (
                          <span className="rounded-full bg-emerald-100/90 px-2 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                            {t('llm.keyConfigured')}
                          </span>
                        )}
                      </div>
                      <Input
                        type="password"
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder={profile?.keyless ? t('llm.keyPhKeyless') : fmt(t('llm.keyPh'), { env: profile?.apiKeyEnv || (lang === 'zh' ? '环境变量兜底' : 'env fallback') })}
                        className="h-9 border-stone-300 bg-white font-mono text-[12px] dark:border-stone-700 dark:bg-stone-800/80"
                        autoComplete="off"
                      />
                      <p className="text-[10.5px] leading-snug text-stone-400">
                        {fmt(t('llm.keyNote'), { env: profile?.apiKeyEnv || '—' })}
                      </p>
                    </div>
                  )}

                  {/* Base URL */}
                  {!isBuiltin && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[12px] font-medium text-stone-700 dark:text-stone-200">
                        <span>{t('llm.baseUrl')}</span>
                        <span className="text-[10.5px] font-normal text-stone-400">
                          {providerId === 'custom' ? '必填' : '可选覆盖'}
                        </span>
                      </div>
                      <Input
                        value={baseUrlOverride}
                        onChange={(e) => setBaseUrlOverride(e.target.value)}
                        placeholder={profile?.baseURL || 'https://…/v1'}
                        className="h-9 border-stone-300 bg-white font-mono text-[12px] dark:border-stone-700 dark:bg-stone-800/80"
                      />
                      <p className="text-[10.5px] leading-snug text-stone-400">
                        {providerId === 'custom' ? t('llm.urlNoteCustom') : t('llm.urlNoteDefault')}
                      </p>
                    </div>
                  )}
                </div>
              </section>

              {/* 3. 分角色路由（独立模型覆盖 + 长链推理开关）：2x2 紧凑卡片网格 */}
              <section className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-stone-700 dark:text-stone-200">
                    <Brain size={13} className="text-[#a3450f] dark:text-amber-400" />
                    {t('llm.thinking')}
                  </div>
                  {providerId === 'anthropic' ? (
                    <span className="text-[10.5px] text-emerald-700 dark:text-emerald-400">
                      支持按角色指定模型与 Claude Extended Thinking
                    </span>
                  ) : (
                    <span className="text-[10.5px] text-stone-400">
                      留空默认跟随主模型；可为规划/综合单独配强推理模型
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {FACE_ORDER.map((face) => (
                    <div
                      key={face}
                      className="space-y-2 rounded-xl border border-stone-300/75 bg-white/75 px-3 py-2.5 transition-colors dark:border-stone-700/80 dark:bg-stone-900/45"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0 leading-tight">
                          <div className="text-[12.5px] font-medium text-stone-700 dark:text-stone-200">
                            {AGENT_FACE_LABEL[face][lang]}
                          </div>
                          <div className="mt-0.5 truncate text-[10.5px] text-stone-400">
                            {FACE_HINT[face][lang]}
                          </div>
                        </div>
                        <Switch
                          checked={thinking[face]}
                          onCheckedChange={(v) => setThinking((tt) => ({ ...tt, [face]: v }))}
                          disabled={!supportsThinking}
                          aria-label={`${AGENT_FACE_LABEL[face][lang]} thinking`}
                          title={supportsThinking ? '长链推理开关' : t('llm.thinkingNote')}
                        />
                      </div>
                      {!isBuiltin && (
                        <Input
                          value={faceModels[face] ?? ''}
                          onChange={(e) =>
                            setFaceModels((m) => ({ ...m, [face]: e.target.value }))
                          }
                          placeholder={`跟随主模型 (${effectiveModel || '默认'})`}
                          className="h-7 border-stone-300/80 bg-white/90 font-mono text-[11px] dark:border-stone-700 dark:bg-stone-900/80"
                        />
                      )}
                    </div>
                  ))}
                </div>
              </section>

              {/* LLM 连接测试结果 */}
              {testResult && (
                <div
                  className={cn(
                    'flex items-start gap-2 rounded-xl border px-3 py-2.5 text-[12px] leading-relaxed',
                    testResult.ok
                      ? 'border-emerald-400/60 bg-emerald-50/80 text-emerald-900 dark:border-emerald-700/50 dark:bg-emerald-950/35 dark:text-emerald-200'
                      : 'border-red-400/60 bg-red-50/80 text-red-900 dark:border-red-800/50 dark:bg-red-950/35 dark:text-red-200'
                  )}
                  role="status"
                >
                  {testResult.ok ? <CheckCircle2 size={15} className="mt-0.5 shrink-0" /> : <XCircle size={15} className="mt-0.5 shrink-0" />}
                  <div className="min-w-0">
                    {testResult.ok ? (
                      <>
                        {fmt(t('llm.testOk'), { model: testResult.model, ms: testResult.latencyMs })}
                        {testResult.reply ? <span className="text-stone-500 dark:text-stone-400">{fmt(t('llm.testReply'), { reply: testResult.reply.slice(0, 28) })}</span> : null}
                      </>
                    ) : (
                      <>
                        {fmt(t('llm.testFailed'), { provider: testResult.provider, model: testResult.model })}
                        {testResult.error ? <div className="mt-0.5 break-all text-[11px] text-red-700 dark:text-red-300">{testResult.error}</div> : null}
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* Tab 2: Web 搜索配置 */
            <div className="space-y-4">
              <section className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-stone-700 dark:text-stone-200">
                    <Globe size={13} className="text-[#a3450f] dark:text-amber-400" />
                    搜索引擎路由
                    <span className="text-[11px] font-normal text-stone-400">（web_search / web_read）</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[10.5px]">
                    <span
                      className={cn(
                        'rounded-full px-2 py-0.5 font-medium',
                        hasTavilyKey && !clearTavilyKey
                          ? 'bg-emerald-100/90 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                          : 'bg-stone-200/80 text-stone-500 dark:bg-stone-800 dark:text-stone-400'
                      )}
                    >
                      Tavily {hasTavilyKey && !clearTavilyKey ? '已配置' : '未配置'}
                    </span>
                    <span
                      className={cn(
                        'rounded-full px-2 py-0.5 font-medium',
                        hasBraveKey && !clearBraveKey
                          ? 'bg-emerald-100/90 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                          : 'bg-stone-200/80 text-stone-500 dark:bg-stone-800 dark:text-stone-400'
                      )}
                    >
                      Brave {hasBraveKey && !clearBraveKey ? '已配置' : '未配置'}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {WEB_SEARCH_OPTIONS.map((opt) => {
                    const selected = webSearchProvider === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setWebSearchProvider(opt.id)}
                        className={cn(
                          'rounded-xl border px-3 py-2.5 text-left transition-all',
                          selected
                            ? 'border-[#a3450f] bg-[#fdf3dc] shadow-xs ring-1 ring-[#a3450f]/20 dark:border-amber-500 dark:bg-amber-950/45'
                            : 'border-stone-300/80 bg-white/75 hover:border-stone-400 hover:bg-white dark:border-stone-700/80 dark:bg-stone-800/50'
                        )}
                      >
                        <div className="flex items-center justify-between">
                          <span className={cn('text-[12.5px] font-semibold', selected ? 'text-[#8a380c] dark:text-amber-300' : 'text-stone-700 dark:text-stone-200')}>
                            {opt.label}
                          </span>
                          {selected && <span className="h-1.5 w-1.5 rounded-full bg-[#a3450f] dark:bg-amber-400" />}
                        </div>
                        <div className="mt-1 truncate text-[10.5px] text-stone-400">{opt.hint}</div>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* 双列并排 API Key 卡片 */}
              <section className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {/* Tavily API Key */}
                <div className="space-y-2 rounded-xl border border-stone-300/75 bg-white/75 p-3.5 shadow-2xs dark:border-stone-700/80 dark:bg-stone-900/45">
                  <div className="flex items-center justify-between gap-2 text-[12px]">
                    <span className="font-semibold text-stone-700 dark:text-stone-200">Tavily API Key</span>
                    {clearTavilyKey && !tavilyApiKey.trim() ? (
                      <span className="text-[10.5px] text-amber-700 dark:text-amber-400">保存后清除</span>
                    ) : hasTavilyKey ? (
                      <span className="text-[10.5px] text-emerald-700 dark:text-emerald-400">
                        已配置{tavilyKeyMasked ? ` (${tavilyKeyMasked})` : ' (环境变量)'}
                      </span>
                    ) : (
                      <span className="text-[10.5px] text-stone-400">未配置</span>
                    )}
                  </div>
                  <div className="flex gap-1.5">
                    <Input
                      type="password"
                      value={tavilyApiKey}
                      onChange={(e) => {
                        setTavilyApiKey(e.target.value);
                        if (e.target.value.trim()) setClearTavilyKey(false);
                      }}
                      placeholder="tvly-…（留空读 TAVILY_API_KEY）"
                      className="h-9 min-w-0 flex-1 border-stone-300 bg-white font-mono text-[12px] dark:border-stone-700 dark:bg-stone-800/80"
                      autoComplete="off"
                    />
                    {(tavilyKeyMasked || clearTavilyKey) && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className={cn(
                          'h-9 shrink-0 gap-1 px-2.5 text-[11.5px]',
                          clearTavilyKey
                            ? 'border-amber-400 text-amber-800 dark:border-amber-700 dark:text-amber-300'
                            : 'border-stone-300 text-stone-600 hover:text-red-700 dark:border-stone-600 dark:text-stone-300 dark:hover:text-red-400'
                        )}
                        onClick={() => {
                          setClearTavilyKey((v) => !v);
                          setTavilyApiKey('');
                        }}
                      >
                        <Trash2 size={12} />
                        {clearTavilyKey ? '撤销' : '清除'}
                      </Button>
                    )}
                  </div>
                  <p className="text-[10.5px] leading-snug text-stone-400">
                    适合科研检索与网页正文摘要，自动降级模式下优先使用。
                  </p>
                </div>

                {/* Brave API Key */}
                <div className="space-y-2 rounded-xl border border-stone-300/75 bg-white/75 p-3.5 shadow-2xs dark:border-stone-700/80 dark:bg-stone-900/45">
                  <div className="flex items-center justify-between gap-2 text-[12px]">
                    <span className="font-semibold text-stone-700 dark:text-stone-200">Brave Search API Key</span>
                    {clearBraveKey && !braveApiKey.trim() ? (
                      <span className="text-[10.5px] text-amber-700 dark:text-amber-400">保存后清除</span>
                    ) : hasBraveKey ? (
                      <span className="text-[10.5px] text-emerald-700 dark:text-emerald-400">
                        已配置{braveKeyMasked ? ` (${braveKeyMasked})` : ' (环境变量)'}
                      </span>
                    ) : (
                      <span className="text-[10.5px] text-stone-400">未配置</span>
                    )}
                  </div>
                  <div className="flex gap-1.5">
                    <Input
                      type="password"
                      value={braveApiKey}
                      onChange={(e) => {
                        setBraveApiKey(e.target.value);
                        if (e.target.value.trim()) setClearBraveKey(false);
                      }}
                      placeholder="BSA…（留空读 BRAVE_API_KEY）"
                      className="h-9 min-w-0 flex-1 border-stone-300 bg-white font-mono text-[12px] dark:border-stone-700 dark:bg-stone-800/80"
                      autoComplete="off"
                    />
                    {(braveKeyMasked || clearBraveKey) && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className={cn(
                          'h-9 shrink-0 gap-1 px-2.5 text-[11.5px]',
                          clearBraveKey
                            ? 'border-amber-400 text-amber-800 dark:border-amber-700 dark:text-amber-300'
                            : 'border-stone-300 text-stone-600 hover:text-red-700 dark:border-stone-600 dark:text-stone-300 dark:hover:text-red-400'
                        )}
                        onClick={() => {
                          setClearBraveKey((v) => !v);
                          setBraveApiKey('');
                        }}
                      >
                        <Trash2 size={12} />
                        {clearBraveKey ? '撤销' : '清除'}
                      </Button>
                    )}
                  </div>
                  <p className="text-[10.5px] leading-snug text-stone-400">
                    独立网页索引备选通道；web_read 默认直连抽取正文，无需 Key。
                  </p>
                </div>
              </section>

              {/* 搜索连通性测试结果 */}
              {webSearchTestResult && (
                <div
                  className={cn(
                    'flex items-start gap-2 rounded-xl border px-3 py-2.5 text-[12px] leading-relaxed',
                    webSearchTestResult.ok
                      ? 'border-emerald-400/60 bg-emerald-50/80 text-emerald-900 dark:border-emerald-700/50 dark:bg-emerald-950/35 dark:text-emerald-200'
                      : 'border-red-400/60 bg-red-50/80 text-red-900 dark:border-red-800/50 dark:bg-red-950/35 dark:text-red-200'
                  )}
                  role="status"
                >
                  {webSearchTestResult.ok ? (
                    <CheckCircle2 size={15} className="mt-0.5 shrink-0" />
                  ) : (
                    <XCircle size={15} className="mt-0.5 shrink-0" />
                  )}
                  <div className="min-w-0">
                    {webSearchTestResult.ok ? (
                      <>
                        搜索连通 · {webSearchTestResult.backend || webSearchTestResult.provider} · {webSearchTestResult.latencyMs}ms · 返回 {webSearchTestResult.count} 条
                        {webSearchTestResult.sampleTitle ? (
                          <div className="mt-0.5 truncate text-[11px] text-stone-500 dark:text-stone-400">
                            示例：{webSearchTestResult.sampleTitle}
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <>
                        搜索测试失败 · {webSearchTestResult.provider}
                        {webSearchTestResult.error ? (
                          <div className="mt-0.5 break-all text-[11px] text-red-700 dark:text-red-300">{webSearchTestResult.error}</div>
                        ) : null}
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 固定底栏：左侧对应测试按钮，右侧取消与保存，无需滚动随时可点 */}
        <DialogFooter className="flex-none flex-row items-center justify-between gap-2 border-t border-stone-300/70 bg-[#fbf8f2] px-5 py-3 dark:border-stone-800 dark:bg-[#1c1814] sm:justify-between">
          <div>
            {activeTab === 'llm' ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 border-stone-300 bg-white text-[12.5px] hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800"
                onClick={() => void runTest()}
                disabled={testing || loading}
              >
                {testing ? <Loader2 size={13} className="animate-spin" /> : <PlugZap size={13} className="text-[#a3450f] dark:text-amber-400" />}
                {t('llm.test')}
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 border-stone-300 bg-white text-[12.5px] hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800"
                onClick={() => void runWebSearchTest()}
                disabled={testingWebSearch || loading}
              >
                {testingWebSearch ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} className="text-[#a3450f] dark:text-amber-400" />}
                测试搜索连通
              </Button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
              className="h-8 border-stone-300 bg-white text-[12.5px] dark:border-stone-700 dark:bg-stone-800"
            >
              {t('llm.cancel')}
            </Button>
            <Button
              size="sm"
              onClick={() => void save()}
              disabled={saving || loading}
              className="h-8 bg-gradient-to-b from-[#a3481a] to-[#873812] px-4 text-[12.5px] font-medium text-amber-50 shadow-xs hover:from-[#913e15] hover:to-[#752f0e]"
            >
              {saving ? <Loader2 size={13} className="mr-1 animate-spin" /> : null}
              {t('llm.save')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
