'use client';

// node-inspector-editor.tsx — 单卡内联编辑表单（标题、摘要、状态、置信度、标签）
import { useEffect, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { BoardNode } from '@/lib/types';

export type NodeEditPatch = {
  title: string;
  content: string;
  status: BoardNode['status'];
  confidence: number | null;
  tags: string[];
};

export function NodeInspectorEditor({
  node,
  onSave,
  onCancel,
}: {
  node: BoardNode;
  onSave: (patch: NodeEditPatch) => Promise<void>;
  onCancel: () => void;
}) {
  const [editTitle, setEditTitle] = useState(node.title);
  const [editContent, setEditContent] = useState(node.content || '');
  const [editStatus, setEditStatus] = useState<BoardNode['status']>(node.status);
  const [editConfidence, setEditConfidence] = useState<string>(
    node.confidence != null ? String(Math.round(node.confidence * 100)) : ''
  );
  const [editTags, setEditTags] = useState((node.tags || []).join(', '));
  const [savingEdit, setSavingEdit] = useState(false);

  useEffect(() => {
    setEditTitle(node.title);
    setEditContent(node.content || '');
    setEditStatus(node.status);
    setEditConfidence(node.confidence != null ? String(Math.round(node.confidence * 100)) : '');
    setEditTags((node.tags || []).join(', '));
  }, [node.id, node.title, node.content, node.status, node.confidence, node.tags]);

  async function handleSave() {
    if (!editTitle.trim()) {
      toast.error('标题不能为空');
      return;
    }
    setSavingEdit(true);
    try {
      const confNum =
        editConfidence.trim() === ''
          ? null
          : Math.min(100, Math.max(0, Number(editConfidence))) / 100;
      await onSave({
        title: editTitle.trim(),
        content: editContent.trim(),
        status: editStatus,
        confidence: confNum !== null && Number.isFinite(confNum) ? confNum : null,
        tags: editTags.trim() ? editTags.split(/[,，、\s]+/).filter(Boolean).slice(0, 8) : [],
      });
      toast.success('已保存卡片修改');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSavingEdit(false);
    }
  }

  return (
    <div className="space-y-2.5 rounded-xl border border-amber-600/40 bg-white/90 p-3 dark:border-amber-700/50 dark:bg-stone-900/80">
      <div className="text-[11px] font-semibold text-amber-900 dark:text-amber-300">编辑卡片</div>
      <Input
        value={editTitle}
        onChange={(e) => setEditTitle(e.target.value)}
        placeholder="卡片标题"
        className="h-8 border-stone-300 bg-white text-[12.5px] dark:border-stone-700 dark:bg-stone-800"
      />
      <Textarea
        value={editContent}
        onChange={(e) => setEditContent(e.target.value)}
        rows={4}
        placeholder="核心摘要与出处"
        className="studio-scroll border-stone-300 bg-white text-[12px] leading-relaxed dark:border-stone-700 dark:bg-stone-800"
      />
      <div className="grid grid-cols-2 gap-2">
        <label className="space-y-1 text-[11px] text-stone-500">
          <span>状态</span>
          <select
            value={editStatus}
            onChange={(e) => setEditStatus(e.target.value as BoardNode['status'])}
            className="h-8 w-full rounded-md border border-stone-300 bg-white px-2 text-[12px] text-stone-800 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200"
          >
            <option value="new">新线索 (new)</option>
            <option value="strong">强证据 (strong)</option>
            <option value="weak">弱证据 (weak)</option>
            <option value="contradicted">被证伪/矛盾 (contradicted)</option>
          </select>
        </label>
        <label className="space-y-1 text-[11px] text-stone-500">
          <span>置信度 (0–100%)</span>
          <Input
            type="number"
            min={0}
            max={100}
            value={editConfidence}
            onChange={(e) => setEditConfidence(e.target.value)}
            placeholder="留空不设"
            className="h-8 border-stone-300 bg-white text-[12px] dark:border-stone-700 dark:bg-stone-800"
          />
        </label>
      </div>
      <Input
        value={editTags}
        onChange={(e) => setEditTags(e.target.value)}
        placeholder="标签（逗号分隔）"
        className="h-8 border-stone-300 bg-white text-[12px] dark:border-stone-700 dark:bg-stone-800"
      />
      <div className="flex justify-end gap-1.5 pt-1">
        <Button size="sm" variant="ghost" className="h-7 px-2.5 text-[11.5px]" onClick={onCancel}>
          取消
        </Button>
        <Button
          size="sm"
          disabled={savingEdit}
          onClick={() => void handleSave()}
          className="h-7 gap-1 bg-gradient-to-b from-[#a3450f] to-[#8a380c] px-3 text-[11.5px] text-amber-50"
        >
          {savingEdit ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />}
          保存修改
        </Button>
      </div>
    </div>
  );
}
