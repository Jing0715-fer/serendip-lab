'use client';

// node-action-panel.tsx — 单卡「定向深挖 / 质疑复核」内联指令编排与派发面板
import { useEffect, useState } from 'react';
import { Loader2, Send, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { NODE_KIND_LABEL, type BoardNode } from '@/lib/types';

export type NodeActionMode = 'dig' | 'challenge';

export function buildNodeActionPrompt(mode: NodeActionMode, node: BoardNode): string {
  const kindLabel = NODE_KIND_LABEL[node.kind];
  const refPart = node.sourceRef ? `（来源：${node.sourceRef}）` : '';
  const excerpt = (node.content || '').trim().slice(0, 220);

  if (mode === 'dig') {
    return `【定向深挖】请围绕证据墙中的[${kindLabel}]卡片「${node.title}」${refPart}深入排查：补充更直接的原始实验证据、关键定量参数（如条件/对照/电导/突变体或结构分辨率）、以及最新独立验证文献；若已有同源 PMID 卡片请优先补充合并而非重复建卡。\n卡片摘要：${excerpt}`;
  }
  return `【质疑复核】请对证据墙中的[${kindLabel}]卡片「${node.title}」${refPart}进行严格质疑与交叉复核：专门检索相反结论、阴性结果、实验体系局限或方法学混杂因素，核查原文献是否真正支持该论断，并给出修正后的置信度与矛盾连线。\n卡片摘要：${excerpt}`;
}

export function NodeActionPanel({
  mode,
  node,
  working,
  onSubmitLive,
  onStartResearch,
  onClose,
  onSubmitted,
}: {
  mode: NodeActionMode;
  node: BoardNode;
  working: boolean;
  onSubmitLive: (text: string) => Promise<void>;
  onStartResearch: (opts: { focus: string; maxSteps: number; maxMinutes: number }) => Promise<void>;
  onClose: () => void;
  onSubmitted: () => void;
}) {
  const [promptText, setPromptText] = useState(() => buildNodeActionPrompt(mode, node));
  const [stepBudget, setStepBudget] = useState<24 | 40>(24);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setPromptText(buildNodeActionPrompt(mode, node));
    setSubmitting(false);
  }, [mode, node]);

  async function handleSubmit() {
    const trimmed = promptText.trim();
    if (!trimmed) return;
    setSubmitting(true);
    try {
      if (working) {
        await onSubmitLive(trimmed);
        toast.success(
          mode === 'dig'
            ? '已向运行中的侦探插入「定向深挖」指令'
            : '已向运行中的侦探插入「质疑复核」指令'
        );
      } else {
        await onStartResearch({
          focus: trimmed,
          maxSteps: stepBudget,
          maxMinutes: stepBudget === 24 ? 8 : 15,
        });
        toast.success(
          mode === 'dig'
            ? '已针对该卡片启动「定向深挖」调查'
            : '已针对该卡片启动「质疑复核」调查'
        );
      }
      onSubmitted();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '派发指令失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className={cn(
        'space-y-2.5 rounded-xl border p-3 shadow-xs',
        mode === 'dig'
          ? 'border-amber-700/40 bg-[#fff9ec] dark:border-amber-700/50 dark:bg-amber-950/30'
          : 'border-red-700/35 bg-[#fff5f5] dark:border-red-800/50 dark:bg-red-950/25'
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11.5px] font-semibold text-stone-800 dark:text-stone-100">
          {mode === 'dig' ? '定向深挖指令' : '质疑复核指令'}
          <span className="ml-1.5 font-normal text-stone-500">
            （{working ? '实时插入当前调查' : '启动新一轮聚焦排查'}）
          </span>
        </span>
        <button
          type="button"
          onClick={onClose}
          className="text-stone-400 hover:text-stone-700"
          title="收起"
        >
          <X size={13} />
        </button>
      </div>
      <Textarea
        value={promptText}
        onChange={(e) => setPromptText(e.target.value)}
        rows={4}
        className="studio-scroll border-stone-300/90 bg-white/90 text-[12px] leading-relaxed dark:border-stone-700 dark:bg-stone-900/80"
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        {!working ? (
          <div className="flex items-center gap-1">
            {([24, 40] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStepBudget(st)}
                className={cn(
                  'rounded-md border px-2 py-0.5 text-[11px] transition-colors',
                  stepBudget === st
                    ? 'border-amber-700 bg-amber-100 font-medium text-amber-950 dark:bg-amber-900/60 dark:text-amber-200'
                    : 'border-stone-300 bg-white/70 text-stone-500 dark:border-stone-700 dark:bg-stone-800'
                )}
              >
                {st === 24 ? '快速 24 步' : '标准 40 步'}
              </button>
            ))}
          </div>
        ) : (
          <span className="text-[11px] text-stone-500">侦探将在下个检查点纳入</span>
        )}
        <Button
          size="sm"
          disabled={submitting || !promptText.trim()}
          onClick={() => void handleSubmit()}
          className={cn(
            'h-7 gap-1.5 text-[12px] text-white',
            mode === 'dig' ? 'bg-[#9a4419] hover:bg-[#823814]' : 'bg-red-700 hover:bg-red-800'
          )}
        >
          {submitting ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
          {working ? '立即插入指令' : '派出侦探'}
        </Button>
      </div>
    </div>
  );
}
