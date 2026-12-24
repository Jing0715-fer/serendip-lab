'use client';

// top-bar.tsx — 顶栏：品牌 / 会话 / Agent 状态与控制 / 简报导出 / 明暗切换
import { useRef, useState, useSyncExternalStore } from 'react';
import { useTheme } from 'next-themes';
import { toast } from 'sonner';
import {
  ChevronDown,
  ClipboardCopy,
  ClipboardList,
  Download,
  FilePlus2,
  FileText,
  FlaskConical,
  Loader2,
  Moon,
  Pause,
  Play,
  Plus,
  Presentation,
  Radar,
  Settings2,
  Square,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { LogoMark } from './logo';
import { LlmSettingsDialog } from './llm-settings-dialog';
import { BriefPreviewDialog } from './brief-preview-dialog';
import { LiteratureWatchDialog } from './literature-watch-dialog';
import { useStudio, isAgentWorking, fmtElapsed } from '@/store/studio';
import {
  buildLabMeetingMarpMarkdown,
  downloadExperimentSopMarkdown,
  downloadLabMeetingMarpMarkdown,
} from '@/lib/lab-export';
import { PHASE_LABEL } from '@/lib/types';
import type { AgentStatus } from '@/lib/types';

function statusTone(status: AgentStatus | undefined): string {
  switch (status) {
    case 'running':
    case 'thinking':
      return 'bg-emerald-100 text-emerald-900 border-emerald-300';
    case 'awaiting_user':
      return 'bg-amber-100 text-amber-900 border-amber-300';
    case 'paused':
    case 'interrupted':
      return 'bg-stone-200 text-stone-700 border-stone-400';
    case 'error':
      return 'bg-red-100 text-red-800 border-red-300';
    case 'done':
      return 'bg-stone-100 text-stone-600 border-stone-300';
    default:
      return 'bg-stone-100 text-stone-700 border-stone-300';
  }
}

export function TopBar() {
  const session = useStudio((s) => s.session);
  const sessions = useStudio((s) => s.sessions);
  const stats = useStudio((s) => s.stats);
  const connected = useStudio((s) => s.connected);
  const createSession = useStudio((s) => s.createSession);
  const deleteSession = useStudio((s) => s.deleteSession);
  const loadSession = useStudio((s) => s.loadSession);
  const importSession = useStudio((s) => s.importSession);
  const control = useStudio((s) => s.control);
  const setResearchDialog = useStudio((s) => s.setResearchDialog);
  const nodes = useStudio((s) => s.nodes);
  const edges = useStudio((s) => s.edges);
  const messages = useStudio((s) => s.messages);
  const questions = useStudio((s) => s.questions);
  const plan = useStudio((s) => s.plan);
  const narrative = useStudio((s) => s.narrative);
  const directions = useStudio((s) => s.directions);
  const { theme, setTheme } = useTheme();
  const [creating, setCreating] = useState(false);
  const [llmSettingsOpen, setLlmSettingsOpen] = useState(false);
  const [briefOpen, setBriefOpen] = useState(false);
  const [watchOpen, setWatchOpen] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  // next-themes：SSR 时 theme 为 undefined，挂载后才能按真实主题渲染图标（防水合不匹配）
  // useSyncExternalStore 的 server/client 快照差 = 无副作用的「已挂载」探针
  const themeMounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false
  );

  const working = isAgentWorking(session?.status);
  const paused = session?.status === 'paused' || session?.status === 'interrupted';
  const awaiting = session?.status === 'awaiting_user';
  const canResearch = !!session && !working && !awaiting && !paused;

  const elapsed = stats?.elapsedMs ?? 0;
  const totalTokens = (stats?.inputTokens ?? 0) + (stats?.outputTokens ?? 0);

  const exportSnapshotJson = () => {
    if (!session) return;
    const payload = {
      format: 'serendip-lab-snapshot',
      version: 1,
      exportedAt: new Date().toISOString(),
      session,
      nodes,
      edges,
      messages,
      questions,
      plan,
      narrative,
      directions,
      stats,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safe = session.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 48) || 'case';
    a.href = url;
    a.download = `Serendip案件-${safe}.serendip.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('已导出案件快照 JSON');
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const created = await importSession(parsed);
      toast.success(`已导入案件「${created.title}」`);
    } catch (err) {
      toast.error(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };


  return (
    <header className="z-30 flex items-center gap-2 border-b border-stone-300/70 bg-[#f7f4ee]/95 px-3 py-2 backdrop-blur dark:border-stone-800 dark:bg-[#171411]/95 sm:gap-3 sm:px-4">
      {/* 品牌 */}
      <div className="flex min-w-0 items-center gap-2.5">
        <LogoMark size={32} />
        <div className="min-w-0 leading-tight">
          <div className="font-display truncate text-[15px] font-bold tracking-tight text-stone-800 dark:text-stone-100">
            Serendip Lab
          </div>
          <div className="hidden text-[10.5px] tracking-wide text-stone-500 dark:text-stone-400 sm:block">
            生物科研灵感侦探 · EVIDENCE WALL
          </div>
        </div>
      </div>

      {/* 会话选择 */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" className="ml-1 h-8 max-w-[38vw] gap-1.5 border-stone-300 bg-white/70 font-normal dark:border-stone-700 dark:bg-stone-900/60 sm:max-w-[220px]">
            <span className="truncate text-[13px]">{session?.title ?? '新调查'}</span>
            <ChevronDown size={14} className="shrink-0 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64 border-stone-300 bg-[#fdfaf1] dark:border-stone-700 dark:bg-stone-900">
          <DropdownMenuLabel className="text-xs tracking-wider text-stone-500">案件档案</DropdownMenuLabel>
          {sessions.map((s) => (
            <DropdownMenuItem
              key={s.id}
              onClick={() => void loadSession(s.id)}
              className="gap-2 text-[13px]"
            >
              <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: s.id === session?.id ? '#b45309' : 'transparent' }} />
              <span className="truncate">{s.title}</span>
              <span className="ml-auto shrink-0 text-[10px] text-stone-400">
                {s.counts.nodes} 证据
              </span>
            </DropdownMenuItem>
          ))}
          {sessions.length === 0 && (
            <div className="px-2 py-1.5 text-xs text-stone-400">暂无档案</div>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => {
              setCreating(true);
              void createSession()
                .then(() => toast.success('新调查已创建'))
                .catch((e) => toast.error(`创建失败：${e.message}`))
                .finally(() => setCreating(false));
            }}
            disabled={creating}
            className="gap-2 text-[13px]"
          >
            {creating ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
            新建调查
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              setCreating(true);
              void createSession({ demo: true })
                .then(() => toast.success('示例案件已载入'))
                .catch((e) => toast.error(`载入失败：${e.message}`))
                .finally(() => setCreating(false));
            }}
            disabled={creating}
            className="gap-2 text-[13px]"
          >
            <FilePlus2 size={14} />
            载入示例案件（线粒体之谜）
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {session && (
            <DropdownMenuItem onClick={exportSnapshotJson} className="gap-2 text-[13px]">
              <Download size={14} />
              导出当前案件快照 (.json)
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onClick={() => importInputRef.current?.click()}
            className="gap-2 text-[13px]"
          >
            <Upload size={14} />
            导入案件快照 (.json)
          </DropdownMenuItem>
          {session && sessions.length > 0 && (
            <DropdownMenuItem
              onClick={() => {
                if (confirm(`确认删除「${session.title}」？此操作不可撤销。`)) {
                  void deleteSession(session.id).then(() => toast.success('已删除'));
                }
              }}
              className="gap-2 text-[13px] text-red-700 focus:text-red-700"
            >
              <Trash2 size={14} />
              删除当前案件
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
        {/* Agent 状态 */}
        {session && (
          <div className="mr-1 hidden items-center gap-2 md:flex">
            <Badge variant="outline" className={`gap-1.5 border text-[11px] ${statusTone(session.status)}`}>
              {working && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-600" />}
              {awaiting && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-600" />}
              {session.phase === 'done' ? '已结案' : PHASE_LABEL[session.phase]}
            </Badge>
            {stats && stats.maxSteps > 0 && (working || paused) && (
              <div className="flex items-center gap-1.5" title={`步骤 ${stats.stepsUsed}/${stats.maxSteps}`}>
                <Progress value={(stats.stepsUsed / stats.maxSteps) * 100} className="h-1.5 w-16 bg-stone-200 dark:bg-stone-800" />
                <span className="text-[10.5px] tabular-nums text-stone-500">
                  {stats.stepsUsed}/{stats.maxSteps} · {fmtElapsed(elapsed)}
                </span>
              </div>
            )}
            {totalTokens > 0 && (
              <span
                title={`累计 Token：输入 ${(stats?.inputTokens ?? 0).toLocaleString()} / 输出 ${(stats?.outputTokens ?? 0).toLocaleString()}`}
                className="rounded bg-stone-200/70 px-1.5 py-0.5 text-[10px] tabular-nums text-stone-600 dark:bg-stone-800 dark:text-stone-400"
              >
                {totalTokens >= 1000 ? `${(totalTokens / 1000).toFixed(1)}k` : totalTokens} tok
              </span>
            )}
          </div>
        )}

        {/* SSE 连接指示 */}
        <span
          title={connected ? '实时连接正常' : '实时连接断开，正在重连…'}
          className={`h-2 w-2 shrink-0 rounded-full ${connected ? 'bg-emerald-500' : 'bg-stone-400 animate-pulse'}`}
        />

        {/* 调查控制 */}
        {canResearch && (
          <Button
            size="sm"
            className="h-8 gap-1.5 bg-gradient-to-b from-[#a3450f] to-[#8a380c] text-[13px] font-medium text-amber-50 shadow-sm hover:from-[#8f3c0c] hover:to-[#752f09]"
            onClick={() => setResearchDialog(true)}
          >
            <FlaskConical size={14} />
            <span className="hidden sm:inline">{(stats?.round ?? 0) > 0 || session?.phase === 'done' ? '继续调查' : '开始调查'}</span>
          </Button>
        )}
        {working && (
          <>
            <Button size="sm" variant="outline" className="h-8 gap-1 border-stone-300 text-[13px]" onClick={() => void control('pause').catch((e) => toast.error(e.message))}>
              <Pause size={14} />
              <span className="hidden sm:inline">暂停</span>
            </Button>
            <Button size="sm" variant="outline" className="h-8 gap-1 border-stone-300 text-[13px] text-red-700" onClick={() => void control('stop').catch((e) => toast.error(e.message))}>
              <Square size={13} />
              <span className="hidden sm:inline">终止</span>
            </Button>
          </>
        )}
        {paused && (
          <>
            <Button
              size="sm"
              className="h-8 gap-1.5 bg-gradient-to-b from-[#a3481a] to-[#873812] text-[13px] font-medium text-amber-50 shadow-sm hover:from-[#913e15] hover:to-[#752f0e]"
              onClick={() => void control('resume').catch((e) => toast.error(e.message))}
            >
              <Play size={14} />
              <span className="hidden sm:inline">继续调查</span>
            </Button>
            <Button size="sm" variant="outline" className="h-8 gap-1 border-stone-300 bg-white/70 text-[13px] text-red-700 hover:bg-red-50 dark:border-stone-700 dark:bg-stone-900/60" onClick={() => void control('stop').catch((e) => toast.error(e.message))}>
              <Square size={13} />
              <span className="hidden sm:inline">终止</span>
            </Button>
          </>
        )}

        {/* 案卷一键追新（近 30 天 PubMed + bioRxiv 文献增量雷达） */}
        <Button
          size="sm"
          variant="outline"
          className="h-8 gap-1 border-amber-300/80 bg-amber-50/70 text-[13px] text-amber-900 hover:bg-amber-100/80 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300"
          onClick={() => setWatchOpen(true)}
          disabled={!session}
          title="案卷一键追新：检索近 30 天 PubMed 与 bioRxiv 新文献并自动去重"
        >
          <Radar size={14} />
          <span className="hidden lg:inline">追新</span>
        </Button>

        {/* HTML 简报预览与多格式科研导出 */}
        <Button
          size="sm"
          variant="outline"
          className="h-8 gap-1 border-stone-300 text-[13px]"
          onClick={() => setBriefOpen(true)}
          disabled={!session || (!narrative && nodes.length === 0)}
          title="预览与下载 HTML 调查简报"
        >
          <FileText size={14} />
          <span className="hidden lg:inline">简报</span>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              variant="outline"
              className="h-8 gap-1 border-stone-300 text-[13px]"
              disabled={!session || (!narrative && nodes.length === 0 && !directions)}
              title="导出待执行实验记录单 (SOP)、组会 Marp 提纲或案件快照"
            >
              <Download size={13.5} />
              <span className="hidden xl:inline">导出</span>
              <ChevronDown size={12} className="opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60 border-stone-300 bg-[#fdfaf1] dark:border-stone-700 dark:bg-stone-900">
            <DropdownMenuLabel className="text-xs tracking-wider text-stone-500">科研交付物导出</DropdownMenuLabel>
            <DropdownMenuItem
              disabled={!directions}
              onClick={() => {
                if (!directions || !session) return;
                const res = downloadExperimentSopMarkdown({
                  sessionTitle: session.title,
                  directions,
                  onlyActionable: true,
                });
                toast.success(
                  res.includedAllFallback
                    ? `所有实验已结项，已导出全量 ${res.totalCount} 项实验记录单 (.md)`
                    : `已导出 ${res.actionableCount} 项待执行/进行中实验记录单 (SOP .md)`
                );
              }}
              className="gap-2 text-[12.5px]"
            >
              <ClipboardList size={14} className="text-emerald-700 dark:text-emerald-400" />
              <span>待执行实验记录单 (SOP .md)</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!session || (!narrative && nodes.length === 0)}
              onClick={() => {
                if (!session) return;
                downloadLabMeetingMarpMarkdown({
                  sessionTitle: session.title,
                  nodes,
                  edges,
                  narrative,
                  directions,
                });
                toast.success('已导出组会汇报提纲 (.marp.md)');
              }}
              className="gap-2 text-[12.5px]"
            >
              <Presentation size={14} className="text-amber-800 dark:text-amber-400" />
              <span>组会汇报提纲 (.marp.md)</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!session || (!narrative && nodes.length === 0)}
              onClick={() => {
                if (!session) return;
                const md = buildLabMeetingMarpMarkdown({
                  sessionTitle: session.title,
                  nodes,
                  edges,
                  narrative,
                  directions,
                });
                void navigator.clipboard
                  .writeText(md)
                  .then(() => toast.success('已复制组会汇报 Marp 提纲到剪贴板'))
                  .catch(() => toast.error('复制失败'));
              }}
              className="gap-2 text-[12.5px]"
            >
              <ClipboardCopy size={14} className="text-stone-600 dark:text-stone-300" />
              <span>复制组会汇报提纲 (Markdown)</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => setBriefOpen(true)} className="gap-2 text-[12.5px]">
              <FileText size={14} />
              <span>预览 / 下载 HTML 简报</span>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={exportSnapshotJson} className="gap-2 text-[12.5px]">
              <Download size={14} />
              <span>案件完整快照 (.serendip.json)</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {/* LLM 设置 */}
        <Button
          size="icon"
          variant="outline"
          className="h-8 w-8 border-stone-300"
          onClick={() => setLlmSettingsOpen(true)}
          title="LLM 配置（供应商 / 模型 / 长链推理）"
        >
          <Settings2 size={14} />
        </Button>

        {/* 明暗切换（mounted 守卫防 next-themes SSR 水合不匹配） */}
        <Button
          size="icon"
          variant="outline"
          className="h-8 w-8 border-stone-300"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          title="切换明暗模式"
        >
          {themeMounted ? (theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />) : <Sun size={14} />}
        </Button>
      </div>

      <input
        ref={importInputRef}
        type="file"
        accept=".json,application/json"
        onChange={(e) => void handleImportFile(e)}
        className="hidden"
      />
      <LlmSettingsDialog open={llmSettingsOpen} onOpenChange={setLlmSettingsOpen} />
      <BriefPreviewDialog open={briefOpen} onOpenChange={setBriefOpen} />
      <LiteratureWatchDialog open={watchOpen} onOpenChange={setWatchOpen} />
    </header>
  );
}
