'use client';

// workspace.tsx — 右侧工作区：证据墙 / 案情综述 / 问题清单 / 深研方向 / 知识索引 / 活动日志
import { useMemo } from 'react';
import { Activity, Compass, Database, FileSearch, Map, ScrollText } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useStudio } from '@/store/studio';
import { evaluateNarrativeSync } from '@/lib/narrative-sync';
import { CanvasTab } from './canvas-tab';
import { NarrativeTab } from './narrative-tab';
import { QuestionsTab } from './questions-tab';
import { DirectionsTab } from './directions-tab';
import { EntityIndexTab } from './entity-index-tab';
import { ActivityTab } from './activity-tab';

const TABS = [
  { key: 'canvas', label: '证据墙', en: 'EVIDENCE WALL', icon: Map },
  { key: 'narrative', label: '案情综述', en: 'CASE BRIEF', icon: ScrollText },
  { key: 'questions', label: '问题清单', en: 'QUESTIONS', icon: FileSearch },
  { key: 'directions', label: '深研方向', en: 'RESEARCH PATHS', icon: Compass },
  { key: 'index', label: '知识索引', en: 'ENTITY INDEX', icon: Database },
  { key: 'activity', label: '活动日志', en: 'ACTIVITY', icon: Activity },
] as const;

export function Workspace() {
  const tab = useStudio((s) => s.workspaceTab);
  const setTab = useStudio((s) => s.setWorkspaceTab);
  const liveCount = useStudio((s) => s.liveIds.length);
  const nodes = useStudio((s) => s.nodes);
  const edges = useStudio((s) => s.edges);
  const narrative = useStudio((s) => s.narrative);
  const narrativeSnapshot = useStudio((s) => s.narrativeSnapshot);
  const messages = useStudio((s) => s.messages);
  const nodeCount = nodes.length;
  const questionCount = useStudio((s) => s.questions.length);
  const activityCount = useStudio((s) => s.activity.length);

  const hasUnsyncedReport = useMemo(() => {
    if (!narrative.trim()) return false;
    return evaluateNarrativeSync(narrative, narrativeSnapshot, nodes, edges, messages).hasUnsyncedChanges;
  }, [narrative, narrativeSnapshot, nodes, edges, messages]);

  const badgeCount: Partial<Record<(typeof TABS)[number]['key'], number>> = {
    canvas: nodeCount,
    questions: questionCount,
    activity: activityCount,
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#f1ede5] dark:bg-[#131110]">
      {/* 标签栏 */}
      <div className="flex items-center gap-1 border-b border-stone-300/70 bg-[#f8f5ef]/95 px-2.5 py-1.5 dark:border-stone-800 dark:bg-[#171411]/95">
        {TABS.map((t) => {
          const active = tab === t.key;
          const count = badgeCount[t.key] ?? 0;
          return (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={cn(
                'relative flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition-all',
                active
                  ? 'bg-white text-stone-900 shadow-xs ring-1 ring-stone-300/60 dark:bg-stone-800 dark:text-stone-100 dark:ring-stone-700'
                  : 'text-stone-500 hover:bg-white/70 hover:text-stone-800 dark:text-stone-400 dark:hover:bg-stone-800/50 dark:hover:text-stone-200'
              )}
            >
              <t.icon size={13} className={active ? 'text-[#9e471b] dark:text-amber-400' : undefined} />
              {t.label}
              {count > 0 && (
                <span
                  className={cn(
                    'rounded-full px-1.5 py-0.2 text-[10px] tabular-nums',
                    active
                      ? 'bg-amber-900/10 text-[#8a3c15] dark:bg-amber-500/15 dark:text-amber-300'
                      : 'bg-stone-200/80 text-stone-500 dark:bg-stone-800 dark:text-stone-400'
                  )}
                >
                  {count}
                </span>
              )}
              {t.key === 'canvas' && liveCount > 0 && (
                <span className="absolute -right-0.5 -top-0.5 h-2 w-2 animate-ping rounded-full bg-red-600" />
              )}
              {t.key === 'narrative' && hasUnsyncedReport && (
                <span
                  className="h-2 w-2 shrink-0 rounded-full bg-amber-500"
                  title="证据墙有未同步变更，点击查看并一键刷新报告"
                />
              )}
              {active && (
                <span className="absolute -bottom-[7px] left-1/2 h-[2.5px] w-8 -translate-x-1/2 rounded-full bg-[#9e471b]" />
              )}
            </button>
          );
        })}
      </div>

      {/* 内容区 */}
      <div className="relative min-h-0 flex-1">
        <div className={cn('absolute inset-0', tab === 'canvas' ? 'block' : 'hidden')}>
          <CanvasTab />
        </div>
        {tab === 'narrative' && <NarrativeTab />}
        {tab === 'questions' && <QuestionsTab />}
        {tab === 'directions' && <DirectionsTab />}
        {tab === 'index' && <EntityIndexTab />}
        {tab === 'activity' && <ActivityTab />}
      </div>
    </div>
  );
}
