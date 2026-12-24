'use client';

// chat-panel.tsx — 左侧对谈面板：苏格拉底访谈 + 调查直播 + steering 输入（含预算续跑 + 双语）
import { memo, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowRight,
  BrainCircuit,
  ChevronRight,
  FastForward,
  FlaskConical,
  Loader2,
  Pin,
  Plus,
  Search,
  SendHorizontal,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { useStudio, isAgentWorking, fmtTime } from '@/store/studio';
import { fmt, useI18n, useT } from '@/lib/i18n';
import type { ChatMessage } from '@/lib/types';
import { LinkedText } from './linked-text';

const SAMPLE_TOPICS: Record<'zh' | 'en', string[]> = {
  zh: [
    '为什么线粒体保留了自己的基因组？',
    '肠道菌群如何影响神经退行性疾病？',
    '衰老细胞为何能逃避免疫清除？',
    '肿瘤细胞代谢重编程的可逆性如何？',
  ],
  en: [
    'Why do mitochondria keep their own genome?',
    'How does the gut microbiome shape neurodegeneration?',
    'Why do senescent cells evade immune clearance?',
    'How reversible is metabolic reprogramming in tumor cells?',
  ],
};

const MessageItem = memo(function MessageItem({ msg }: { msg: ChatMessage }) {
  const t = useT();
  if (msg.role === 'system') {
    return (
      <div className="my-1.5 flex justify-center px-2">
        <div className="w-full whitespace-pre-wrap break-words rounded-xl border border-stone-300/75 bg-stone-100/85 px-3 py-2 text-[11.5px] leading-relaxed text-stone-600 shadow-2xs dark:border-stone-700 dark:bg-stone-800/70 dark:text-stone-300">
          <LinkedText text={msg.content} />
        </div>
      </div>
    );
  }

  const isUser = msg.role === 'user';
  const isQuestion = msg.kind === 'question';
  const isSynthesis = msg.kind === 'synthesis';
  const isSteer = msg.kind === 'steer';

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18 }}
      className={cn('flex w-full gap-2.5', isUser ? 'justify-end' : 'justify-start')}
    >
      {!isUser && (
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-amber-800/20 bg-gradient-to-b from-[#f7ebd2] to-[#ead6ae] text-[13px] shadow-xs dark:border-amber-700/40">
          🔍
        </div>
      )}
      <div
        className={cn(
          'max-w-[87%] rounded-2xl px-3.5 py-2.5 text-[13.5px] leading-[1.6] shadow-xs',
          isUser
            ? 'rounded-br-sm border border-[#8e4119]/25 bg-gradient-to-b from-[#9e471b] to-[#863813] text-[#fffaf2]'
            : isQuestion
              ? 'rounded-bl-sm border border-amber-400/60 bg-[#fef6e1] text-stone-800 dark:bg-amber-950/40 dark:text-amber-100'
              : isSynthesis
                ? 'rounded-bl-sm border border-emerald-600/35 bg-[#eef7f0] text-stone-800 dark:bg-emerald-950/30 dark:text-emerald-50'
                : 'rounded-bl-sm border border-stone-300/65 bg-white/90 text-stone-800 dark:border-stone-700 dark:bg-stone-800/85 dark:text-stone-100'
        )}
      >
        {isQuestion && (
          <div className="mb-1 flex items-center gap-1 text-[11px] font-semibold tracking-wide text-amber-700 dark:text-amber-400">
            <Sparkles size={11} /> {t('chat.questionBadge')}
          </div>
        )}
        {isSynthesis && (
          <div className="mb-1 flex items-center gap-1 text-[11px] font-semibold tracking-wide text-emerald-700 dark:text-emerald-400">
            <BrainCircuit size={11} /> {t('chat.synthesisBadge')}
          </div>
        )}
        {isSteer && (
          <div className="mb-0.5 text-[10.5px] font-medium tracking-wide text-amber-200/90">{t('chat.steerBadge')}</div>
        )}
        <div className="whitespace-pre-wrap break-words">
          {isUser ? msg.content : <LinkedText text={msg.content} />}
        </div>
        <div className={cn('mt-1 text-right text-[10px] tabular-nums', isUser ? 'text-amber-100/65' : 'text-stone-400')}>
          {fmtTime(msg.createdAt)}
        </div>
      </div>
    </motion.div>
  );
});

function LiveInvestigation() {
  const session = useStudio((s) => s.session);
  const toolRunning = useStudio((s) => s.toolRunning);
  const lastThought = useStudio((s) => s.lastThought);
  const stats = useStudio((s) => s.stats);
  const extendBudget = useStudio((s) => s.extendBudget);
  const setWorkspaceTab = useStudio((s) => s.setWorkspaceTab);
  const setMobileView = useStudio((s) => s.setMobileView);
  const [extending, setExtending] = useState(false);
  const t = useT();

  const lowBudget = Boolean(stats && stats.maxSteps - stats.stepsUsed <= 8);

  return (
    <div className="mx-2 mb-2 overflow-hidden rounded-xl border border-stone-300/80 bg-white/70 shadow-sm dark:border-stone-700 dark:bg-stone-800/60">
      <div className="flex items-center gap-2 border-b border-stone-200/80 px-3 py-1.5 dark:border-stone-700/60">
        <Loader2 size={12} className="animate-spin text-emerald-700 dark:text-emerald-400" />
        <span className="text-[11px] font-semibold tracking-wider text-stone-600 dark:text-stone-300">
          {t('chat.liveTitle')}
        </span>
        {stats && (
          <span className={cn('ml-auto text-[10px] tabular-nums', lowBudget ? 'font-medium text-amber-700 dark:text-amber-400' : 'text-stone-400')}>
            {fmt(t('chat.liveSteps'), { used: stats.stepsUsed, max: stats.maxSteps })}
          </span>
        )}
        {lowBudget && (
          <button
            type="button"
            disabled={extending}
            onClick={async () => {
              setExtending(true);
              try {
                const res = await extendBudget({ addSteps: 20, addMinutes: 10 });
                if (res) toast.success(`已在线追加 +20 步预算（上限 ${res.maxSteps ?? ''} 步）`);
              } catch (e) {
                toast.error(e instanceof Error ? e.message : '追加预算失败');
              } finally {
                setExtending(false);
              }
            }}
            className="inline-flex items-center gap-0.5 rounded border border-amber-500/60 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200"
            title="不中断当前调查，立即追加 20 步 / 10 分钟预算"
          >
            <Plus size={9} />
            20步
          </button>
        )}
        <button
          className="ml-1 flex items-center gap-0.5 text-[10.5px] text-stone-500 underline-offset-2 hover:underline dark:text-stone-400"
          onClick={() => {
            setWorkspaceTab('activity');
            setMobileView('workspace');
          }}
        >
          {t('chat.liveLog')} <ChevronRight size={10} />
        </button>
      </div>
      <div className="space-y-2 px-3 py-2.5">
        {lastThought && (
          <div className="flex gap-1.5 text-[12px] leading-snug text-stone-600 dark:text-stone-300">
            <BrainCircuit size={13} className="mt-0.5 shrink-0 text-stone-400" />
            <p className="line-clamp-3">{lastThought.text}</p>
          </div>
        )}
        {toolRunning && (
          <div className="flex items-center gap-1.5 text-[12px] text-stone-600 dark:text-stone-300">
            <Wrench size={12} className="shrink-0 text-amber-700 dark:text-amber-500" />
            <Badge variant="outline" className="h-5 rounded-sm border-stone-300 px-1.5 font-mono text-[10px] text-stone-600 dark:border-stone-600 dark:text-stone-300">
              {toolRunning.tool}
            </Badge>
            <span className="truncate text-[11px] text-stone-400">
              {typeof toolRunning.args?.query === 'string'
                ? toolRunning.args.query
                : typeof toolRunning.args?.term === 'string'
                  ? toolRunning.args.term
                  : typeof toolRunning.args?.title === 'string'
                    ? toolRunning.args.title
                    : ''}
            </span>
            <Loader2 size={11} className="ml-auto shrink-0 animate-spin text-stone-400" />
          </div>
        )}
        {!toolRunning && !lastThought && (
          <div className="flex items-center gap-1.5 text-[12px] text-stone-400">
            <Search size={12} /> {t('chat.liveDeploying')}
          </div>
        )}
      </div>
    </div>
  );
}

export function ChatPanel() {
  const session = useStudio((s) => s.session);
  const messages = useStudio((s) => s.messages);
  const stats = useStudio((s) => s.stats);
  const interviewBusy = useStudio((s) => s.interviewBusy);
  const sendChat = useStudio((s) => s.sendChat);
  const extendBudget = useStudio((s) => s.extendBudget);
  const setResearchDialog = useStudio((s) => s.setResearchDialog);
  const connected = useStudio((s) => s.connected);
  const [draft, setDraft] = useState('');
  const [extending, setExtending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const t = useT();
  const lang = useI18n((s) => s.lang);

  const working = isAgentWorking(session?.status);
  const awaiting = session?.status === 'awaiting_user';
  const investigating = session && ['planning', 'investigating', 'synthesizing'].includes(session.phase);
  const ready = session?.ready ?? false;
  const lastNotice = [...messages].reverse().find((m) => m.role === 'system' && m.kind === 'notice')?.content ?? '';
  const isBudgetExhausted =
    !working &&
    !awaiting &&
    session?.phase === 'done' &&
    (Boolean(stats && stats.maxSteps > 0 && stats.stepsUsed >= stats.maxSteps) || lastNotice.includes('预算已用尽'));
  // 自动开研究倒计时中（最后一条消息是 autoStart 预告）→ 隐藏手动 CTA，避免“让我点”和“马上自动开始”打架
  const lastMsg = messages[messages.length - 1];
  const autoStartPending =
    !!lastMsg && lastMsg.kind === 'notice' && (lastMsg.data as Record<string, unknown> | null)?.autoStart === true;
  const showResearchCTA =
    ready && !working && !awaiting && !isBudgetExhausted && !autoStartPending && session && (session.phase === 'interview' || session.phase === 'done');
  const empty = messages.filter((m) => m.role !== 'system').length === 0;

  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, interviewBusy]);

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }

  async function send() {
    const text = draft.trim();
    if (!text || interviewBusy) return;
    setDraft('');
    stickToBottom.current = true;
    try {
      await sendChat(text);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('chat.sendFailed'));
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#f7f4ee] dark:bg-[#171411]">
      {/* 面板头 */}
      <div className="flex items-center gap-2 border-b border-stone-300/70 px-4 py-2.5 dark:border-stone-800">
        <span className="font-display text-[14px] font-bold tracking-tight text-stone-800 dark:text-stone-100">{t('chat.title')}</span>
        <span className="text-[10px] tracking-[0.18em] text-stone-400">{t('chat.sub')}</span>
        {!connected && (
          <span className="ml-auto rounded-full bg-stone-200 px-2 py-0.5 text-[10px] text-stone-500 dark:bg-stone-800">
            {t('chat.offline')}
          </span>
        )}
      </div>

      {/* 消息流 */}
      <div ref={scrollRef} onScroll={onScroll} className="studio-scroll min-h-0 flex-1 space-y-3 overflow-y-auto px-2 py-3 sm:px-3">
        {empty && !working && (
          <div className="px-2 pt-4 pb-2 sm:pt-8">
            <div className="mb-4 rounded-2xl border border-stone-300/70 bg-[#fdfaf1] p-4 shadow-sm dark:border-stone-700 dark:bg-stone-800/70">
              <div className="font-display mb-1 text-[15px] font-bold text-stone-800 dark:text-stone-100">
                {t('chat.introTitle')}
              </div>
              <p className="text-[12.5px] leading-relaxed text-stone-600 dark:text-stone-300">
                {t('chat.introBody')}
              </p>
            </div>
            <div className="mb-2 px-1 text-[11px] font-medium tracking-wider text-stone-400">{t('chat.introTopics')}</div>
            <div className="grid gap-2">
              {SAMPLE_TOPICS[lang].map((topic) => (
                <button
                  key={topic}
                  onClick={() => void sendChat(topic).catch((e) => toast.error(e.message))}
                  className="group flex items-center gap-2 rounded-xl border border-stone-300/70 bg-white/60 px-3 py-2.5 text-left text-[12.5px] text-stone-700 shadow-sm transition-all hover:border-amber-700/40 hover:bg-[#fdf3d7] dark:border-stone-700 dark:bg-stone-800/60 dark:text-stone-200 dark:hover:border-amber-600/40 dark:hover:bg-amber-950/30"
                >
                  <Sparkles size={13} className="shrink-0 text-amber-700 dark:text-amber-500" />
                  <span className="flex-1">{topic}</span>
                  <ArrowRight size={13} className="shrink-0 text-stone-300 transition-transform group-hover:translate-x-0.5 group-hover:text-amber-700 dark:text-stone-600" />
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m) => (
          <MessageItem key={m.id} msg={m} />
        ))}

        {interviewBusy && !working && (
          <div className="flex items-center gap-2.5 px-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-full border border-amber-800/30 bg-gradient-to-b from-[#f3e2c0] to-[#e4cd9e] text-[13px]">
              🔍
            </div>
            <div className="flex items-center gap-1.5 rounded-xl rounded-bl-sm border border-stone-300/80 bg-[#fdfaf1] px-3.5 py-2.5 shadow-sm dark:border-stone-700 dark:bg-stone-800/80">
              <span className="dot-flash" />
              <span className="dot-flash [animation-delay:150ms]" />
              <span className="dot-flash [animation-delay:300ms]" />
              <span className="ml-1 text-[11px] text-stone-400">{t('chat.typing')}</span>
            </div>
          </div>
        )}

        {(working || investigating) && <LiveInvestigation />}
      </div>

      {/* P7：预算耗尽后一键追加轮次续跑 CTA */}
      <AnimatePresence>
        {isBudgetExhausted && (
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            className="mx-3 mb-2 rounded-xl border border-amber-600/45 bg-gradient-to-b from-[#fff7e2] to-[#f7e7be] px-3.5 py-2.5 shadow-sm dark:border-amber-700/50 dark:from-amber-950/55 dark:to-amber-900/40"
          >
            <div className="mb-2 flex items-center gap-2">
              <FastForward size={15} className="shrink-0 text-amber-800 dark:text-amber-400" />
              <div className="min-w-0 flex-1">
                <div className="text-[12.5px] font-semibold text-stone-800 dark:text-amber-100">
                  本轮预算已用尽（第 {stats?.round ?? 1} 轮 · {stats?.stepsUsed ?? 0}/{stats?.maxSteps ?? 40} 步）
                </div>
                <div className="text-[11px] text-stone-500 dark:text-amber-200/75">
                  保留当前证据墙与推演上下文，一键追加步数继续深挖
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {([
                { steps: 20, minutes: 10, label: '+20 步续跑' },
                { steps: 40, minutes: 15, label: '+40 步深度续跑' },
              ] as const).map((opt) => (
                <Button
                  key={opt.steps}
                  size="sm"
                  disabled={extending}
                  onClick={async () => {
                    setExtending(true);
                    try {
                      await extendBudget({ addSteps: opt.steps, addMinutes: opt.minutes });
                      toast.success(`已追加 +${opt.steps} 步 / +${opt.minutes} 分钟，开始下一轮续跑`);
                    } catch (e) {
                      toast.error(e instanceof Error ? e.message : '续跑启动失败');
                    } finally {
                      setExtending(false);
                    }
                  }}
                  className="h-7 gap-1 bg-gradient-to-b from-[#a3450f] to-[#8a380c] px-2.5 text-[11.5px] text-amber-50 hover:from-[#8f3c0c]"
                >
                  {extending ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />}
                  {opt.label}
                </Button>
              ))}
              <Button
                size="sm"
                variant="outline"
                disabled={extending}
                onClick={() => setResearchDialog(true)}
                className="h-7 border-amber-700/40 bg-white/75 px-2.5 text-[11.5px] text-stone-700 hover:bg-white dark:border-amber-700/50 dark:bg-stone-900/60 dark:text-amber-100"
              >
                自定义聚焦
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 进入研究 CTA */}
      <AnimatePresence>
        {showResearchCTA && (
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            className="mx-3 mb-2"
          >
            <button
              onClick={() => setResearchDialog(true)}
              className="group flex w-full items-center gap-2.5 rounded-xl border border-amber-700/40 bg-gradient-to-b from-[#fdf3d7] to-[#f7e5b5] px-4 py-3 text-left shadow-sm transition-all hover:shadow-md dark:border-amber-600/40 dark:from-amber-950/50 dark:to-amber-900/40"
            >
              <FlaskConical size={17} className="shrink-0 text-amber-800 dark:text-amber-400" />
              <div className="flex-1">
                <div className="text-[13px] font-semibold text-stone-800 dark:text-amber-100">
                  {session?.phase === 'done' || (stats?.round ?? 0) > 0 ? t('chat.ctaContinue') : t('chat.ctaStart')}
                </div>
                <div className="text-[11px] text-stone-500 dark:text-amber-200/70">
                  {t('chat.ctaSub')}
                </div>
              </div>
              <ArrowRight size={15} className="shrink-0 text-amber-800 transition-transform group-hover:translate-x-1 dark:text-amber-400" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 输入区 */}
      <div className="border-t border-stone-300/70 px-3 py-2.5 dark:border-stone-800">
        {awaiting && (
          <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-amber-700 dark:text-amber-400">
            <Pin size={11} className="rotate-45" /> {t('chat.awaitingHint')}
          </div>
        )}
        <div className="flex items-end gap-2">
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            placeholder={
              investigating
                ? t('chat.phInvestigating')
                : awaiting
                  ? t('chat.phAwaiting')
                  : t('chat.phIdle')
            }
            disabled={interviewBusy}
            rows={2}
            className={cn(
              'studio-scroll min-h-[44px] resize-none rounded-xl border-stone-300 bg-[#fdfaf1] text-[13px] leading-relaxed shadow-inner placeholder:text-stone-400 focus-visible:ring-amber-700/30 dark:border-stone-700 dark:bg-stone-800/70',
              awaiting && 'border-amber-500/60 bg-[#fdf3d7] dark:bg-amber-950/30'
            )}
          />
          <Button
            size="icon"
            onClick={() => void send()}
            disabled={!draft.trim() || interviewBusy}
            className="h-[44px] w-[44px] shrink-0 rounded-xl bg-gradient-to-b from-[#a3450f] to-[#8a380c] shadow-sm hover:from-[#8f3c0c]"
            aria-label={t('chat.send')}
          >
            {interviewBusy ? <Loader2 size={16} className="animate-spin" /> : <SendHorizontal size={16} />}
          </Button>
        </div>
      </div>
    </div>
  );
}
