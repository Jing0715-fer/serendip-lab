'use client';

// add-clue-dialog.tsx — 用户手动添加线索 / 拖入本地 PDF 一手文献（同步进入 Agent 上下文）
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { FileUp, FileText, Loader2, Pin, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { useStudio } from '@/store/studio';
import { NODE_KIND_LABEL, useI18n, useT } from '@/lib/i18n';
import { EDGE_RELATION_LABEL, type EdgeRelation, type NodeKind } from '@/lib/types';

const KINDS: NodeKind[] = ['evidence', 'insight', 'question', 'hypothesis', 'source', 'gap', 'topic'];
const RELATIONS: EdgeRelation[] = ['supports', 'contradicts', 'derives', 'answers', 'relates'];

type ParsedPdfInfo = {
  filename: string;
  pages: number;
  sourceRef: string;
  detail: string | null;
  warning?: string;
};

export function AddClueDialog() {
  const open = useStudio((s) => s.addClueOpen);
  const setOpen = useStudio((s) => s.setAddClue);
  const addNote = useStudio((s) => s.addNote);
  const nodes = useStudio((s) => s.nodes);
  const [kind, setKind] = useState<NodeKind>('evidence');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [sourceRef, setSourceRef] = useState('');
  const [detail, setDetail] = useState<string | null>(null);
  const [tags, setTags] = useState('');
  const [linkToNodeId, setLinkToNodeId] = useState('');
  const [linkRelation, setLinkRelation] = useState<EdgeRelation>('supports');
  const [busy, setBusy] = useState(false);
  const [parsingPdf, setParsingPdf] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [pdfInfo, setPdfInfo] = useState<ParsedPdfInfo | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const t = useT();
  const lang = useI18n((s) => s.lang);

  function reset() {
    setKind('evidence');
    setTitle('');
    setContent('');
    setSourceUrl('');
    setSourceRef('');
    setDetail(null);
    setTags('');
    setLinkToNodeId('');
    setLinkRelation('supports');
    setPdfInfo(null);
    setDragOver(false);
  }

  async function handlePdfFile(file: File | null | undefined) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      toast.error('仅支持拖入或选择 .pdf 文件');
      return;
    }
    setParsingPdf(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/pdf/parse', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `解析失败 (${res.status})`);
      }
      setKind('evidence');
      if (data.title) setTitle(String(data.title));
      if (data.content) setContent(String(data.content));
      if (data.sourceUrl) setSourceUrl(String(data.sourceUrl));
      if (data.sourceRef) setSourceRef(String(data.sourceRef));
      setDetail(typeof data.detail === 'string' ? data.detail : null);
      if (Array.isArray(data.tags) && data.tags.length > 0) {
        setTags(data.tags.join(', '));
      }
      setPdfInfo({
        filename: String(data.filename || file.name),
        pages: Number(data.pages || 0),
        sourceRef: String(data.sourceRef || ''),
        detail: typeof data.detail === 'string' ? data.detail : null,
        warning: typeof data.warning === 'string' ? data.warning : undefined,
      });
      if (data.warning) {
        toast.warning(data.warning);
      } else {
        toast.success(`已解析 PDF：${data.filename}${data.sourceRef ? ` (${data.sourceRef})` : ''}`);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'PDF 解析失败');
    } finally {
      setParsingPdf(false);
    }
  }

  async function submit() {
    if (!title.trim()) {
      toast.error(t('note.needTitle'));
      return;
    }
    setBusy(true);
    try {
      await addNote({
        kind,
        title: title.trim(),
        content: content.trim(),
        detail: detail || undefined,
        sourceRef: sourceRef.trim() || undefined,
        sourceUrl: sourceUrl.trim() || undefined,
        confidence: pdfInfo ? 0.9 : undefined,
        tags: tags.trim() ? tags.split(/[,，、\s]+/).filter(Boolean).slice(0, 6) : undefined,
        linkToNodeId: linkToNodeId || undefined,
        linkRelation: linkToNodeId ? linkRelation : undefined,
      });
      toast.success(t('note.added'));
      reset();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('note.failed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => setOpen(v)}>
      <DialogContent className="max-w-[520px] border-stone-300 bg-[#f7f4ee] dark:border-stone-700 dark:bg-[#171411]">
        <DialogHeader>
          <DialogTitle className="font-display flex items-center gap-2 text-[15px] text-stone-800 dark:text-stone-100">
            <Pin size={15} className="rotate-45 text-[#b91c1c]" />
            {t('note.title')}
          </DialogTitle>
        </DialogHeader>

        {/* 本地 PDF 拖入区 */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const file = e.dataTransfer.files?.[0];
            void handlePdfFile(file);
          }}
          onClick={() => !parsingPdf && fileInputRef.current?.click()}
          className={cn(
            'cursor-pointer rounded-xl border border-dashed px-3.5 py-2.5 transition-colors',
            dragOver
              ? 'border-amber-600 bg-amber-100/70 dark:border-amber-500 dark:bg-amber-950/50'
              : 'border-stone-400/80 bg-white/60 hover:border-amber-600/80 hover:bg-amber-50/50 dark:border-stone-700 dark:bg-stone-900/50'
          )}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,application/pdf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              void handlePdfFile(f);
            }}
          />
          {parsingPdf ? (
            <div className="flex items-center justify-center gap-2 py-1 text-[12.5px] text-amber-800 dark:text-amber-300">
              <Loader2 size={15} className="animate-spin" />
              正在提取 PDF 文本并自动匹配 DOI / PMID…
            </div>
          ) : pdfInfo ? (
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 text-[12px] text-emerald-900 dark:text-emerald-300">
                <FileText size={15} className="shrink-0 text-emerald-700 dark:text-emerald-400" />
                <span className="truncate font-medium">{pdfInfo.filename}</span>
                {pdfInfo.pages > 0 && (
                  <span className="shrink-0 rounded bg-emerald-700/10 px-1.5 py-0.5 text-[10.5px]">
                    {pdfInfo.pages} 页
                  </span>
                )}
                {pdfInfo.sourceRef && (
                  <span className="shrink-0 font-mono text-[10.5px] text-amber-800 dark:text-amber-300">
                    {pdfInfo.sourceRef}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setPdfInfo(null);
                  setDetail(null);
                }}
                className="rounded p-0.5 text-stone-400 hover:bg-stone-200/70 hover:text-stone-700"
                title="移除 PDF 附件"
              >
                <X size={13} />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2.5 text-[12px] text-stone-600 dark:text-stone-300">
              <FileUp size={16} className="shrink-0 text-amber-700 dark:text-amber-400" />
              <div>
                <span className="font-medium text-stone-800 dark:text-stone-100">拖入或点击上传本地 PDF 文献</span>
                <span className="ml-1.5 text-[11px] text-stone-500">自动提取摘要、DOI/PMID 并作为高权重一手线索</span>
              </div>
            </div>
          )}
        </div>

        <div className="space-y-2.5">
          <div className="grid grid-cols-[100px_1fr] items-center gap-3">
            <span className="text-[12.5px] text-stone-600 dark:text-stone-300">{t('note.kind')}</span>
            <Select value={kind} onValueChange={(v) => setKind(v as NodeKind)}>
              <SelectTrigger className="h-9 border-stone-300 bg-white/70 text-[13px] dark:border-stone-700 dark:bg-stone-800/70">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="border-stone-300 bg-[#fdfaf1] dark:border-stone-700 dark:bg-stone-900">
                {KINDS.map((k) => (
                  <SelectItem key={k} value={k} className="text-[13px]">
                    {NODE_KIND_LABEL[k][lang]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-[100px_1fr] items-center gap-3">
            <span className="text-[12.5px] text-stone-600 dark:text-stone-300">{t('note.titleLabel')}</span>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t('note.phTitle')}
              className="h-9 border-stone-300 bg-white/70 text-[13px] dark:border-stone-700 dark:bg-stone-800/70"
            />
          </div>
          <div className="grid grid-cols-[100px_1fr] items-start gap-3">
            <span className="mt-2 text-[12.5px] text-stone-600 dark:text-stone-300">{t('note.details')}</span>
            <Textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={t('note.phDetails')}
              rows={4}
              className="studio-scroll min-h-[76px] border-stone-300 bg-white/70 text-[13px] dark:border-stone-700 dark:bg-stone-800/70"
            />
          </div>
          <div className="grid grid-cols-[100px_1fr] items-center gap-3">
            <span className="text-[12.5px] text-stone-600 dark:text-stone-300">文献标识</span>
            <Input
              value={sourceRef}
              onChange={(e) => setSourceRef(e.target.value)}
              placeholder="PMID:12345678 / DOI:10.xxxx（可选）"
              className="h-9 border-stone-300 bg-white/70 font-mono text-[12px] dark:border-stone-700 dark:bg-stone-800/70"
            />
          </div>
          <div className="grid grid-cols-[100px_1fr] items-center gap-3">
            <span className="text-[12.5px] text-stone-600 dark:text-stone-300">{t('note.source')}</span>
            <Input
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder={t('note.phUrl')}
              className="h-9 border-stone-300 bg-white/70 text-[13px] dark:border-stone-700 dark:bg-stone-800/70"
            />
          </div>
          <div className="grid grid-cols-[100px_1fr] items-center gap-3">
            <span className="text-[12.5px] text-stone-600 dark:text-stone-300">{t('note.tags')}</span>
            <Input
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder={t('note.phTags')}
              className="h-9 border-stone-300 bg-white/70 text-[13px] dark:border-stone-700 dark:bg-stone-800/70"
            />
          </div>
          {nodes.length > 0 && (
            <div className="grid grid-cols-[96px_1fr] items-center gap-3">
              <span className="text-[12.5px] text-stone-600 dark:text-stone-300">关联卡片</span>
              <div className="flex items-center gap-1.5">
                <select
                  value={linkRelation}
                  onChange={(e) => setLinkRelation(e.target.value as EdgeRelation)}
                  className="h-9 w-[84px] shrink-0 rounded-md border border-stone-300 bg-white/70 px-2 text-[12.5px] text-stone-700 dark:border-stone-700 dark:bg-stone-800/70 dark:text-stone-200"
                >
                  {RELATIONS.map((r) => (
                    <option key={r} value={r}>
                      {EDGE_RELATION_LABEL[r]}
                    </option>
                  ))}
                </select>
                <select
                  value={linkToNodeId}
                  onChange={(e) => setLinkToNodeId(e.target.value)}
                  className="h-9 min-w-0 flex-1 rounded-md border border-stone-300 bg-white/70 px-2 text-[12.5px] text-stone-700 dark:border-stone-700 dark:bg-stone-800/70 dark:text-stone-200"
                >
                  <option value="">不建立连线（可选）</option>
                  {nodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      [{NODE_KIND_LABEL[n.kind][lang]}] {n.title}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => setOpen(false)} className="border-stone-300 text-[13px]">
            {t('note.cancel')}
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={busy || parsingPdf}
            className="bg-gradient-to-b from-[#a3450f] to-[#8a380c] text-[13px] text-amber-50 hover:from-[#8f3c0c]"
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Pin size={13} className="rotate-45" />}
            {t('note.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
