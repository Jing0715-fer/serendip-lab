'use client';

// brief-preview-dialog.tsx — HTML 调查简报页面内预览 + 自动补全文献标题/作者 + 导出 RIS/BibTeX + 下载 HTML + 打印/PDF
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  BookMarked,
  CheckCircle2,
  ChevronDown,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  Printer,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useStudio } from '@/store/studio';
import {
  buildBriefHtml,
  collectBriefReferenceUrls,
  downloadBriefHtml,
  type BriefCitationMeta,
} from '@/lib/brief-html';
import { downloadBibtex, downloadRis } from '@/lib/citation-export';

export function BriefPreviewDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const session = useStudio((s) => s.session);
  const narrative = useStudio((s) => s.narrative);
  const questions = useStudio((s) => s.questions);
  const nodes = useStudio((s) => s.nodes);
  const edges = useStudio((s) => s.edges);
  const directions = useStudio((s) => s.directions);
  const stats = useStudio((s) => s.stats);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const [citationMeta, setCitationMeta] = useState<Record<string, BriefCitationMeta>>({});
  const [resolving, setResolving] = useState(false);
  const attemptedRef = useRef<Set<string>>(new Set());

  const refUrls = useMemo(() => {
    if (!open || !session) return [];
    return collectBriefReferenceUrls({
      session,
      narrative,
      questions,
      nodes,
      edges,
      directions,
      stats,
    });
  }, [open, session, narrative, questions, nodes, edges, directions, stats]);

  // 弹窗打开时自动向服务端批量拉取（优先命中本地磁盘缓存）PubMed / PMC / DOI / PDB / UniProt 元数据
  useEffect(() => {
    if (!open || refUrls.length === 0) return;
    const missing = refUrls.filter((u) => !attemptedRef.current.has(u));
    if (missing.length === 0) return;
    for (const u of missing) attemptedRef.current.add(u);

    let cancelled = false;
    setResolving(true);
    fetch('/api/citations/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls: missing }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { meta?: Record<string, BriefCitationMeta> } | null) => {
        if (cancelled || !data?.meta) return;
        if (Object.keys(data.meta).length > 0) {
          setCitationMeta((prev) => ({ ...prev, ...data.meta }));
        }
      })
      .catch(() => {
        for (const u of missing) attemptedRef.current.delete(u);
      })
      .finally(() => {
        if (!cancelled) setResolving(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, refUrls]);

  const resolvedCount = useMemo(
    () => refUrls.filter((u) => Boolean(citationMeta[u]?.title)).length,
    [refUrls, citationMeta]
  );

  const html = useMemo(() => {
    if (!open || !session) return '';
    return buildBriefHtml({
      session,
      narrative,
      questions,
      nodes,
      edges,
      directions,
      stats,
      citationMeta,
    });
  }, [open, session, narrative, questions, nodes, edges, directions, stats, citationMeta]);

  function handleDownload() {
    if (!session || !html) return;
    downloadBriefHtml(session.title, html);
    toast.success('HTML 简报已下载');
  }

  function handleExportRis() {
    if (!session || refUrls.length === 0) return;
    downloadRis(session.title, refUrls, citationMeta);
    toast.success(`已导出 EndNote 文献库（${refUrls.length} 条 .ris）`);
  }

  function handleExportBibtex() {
    if (!session || refUrls.length === 0) return;
    downloadBibtex(session.title, refUrls, citationMeta);
    toast.success(`已导出 BibTeX 文献库（${refUrls.length} 条 .bib）`);
  }

  function handleOpenNewTab() {
    if (!html) return;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener,noreferrer');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  function handlePrint() {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.focus();
    win.print();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[92vh] w-[96vw] max-w-[1680px] sm:max-w-[1680px] flex-col gap-0 overflow-hidden border-stone-300 bg-[#f6f1e7] p-0 dark:border-stone-700 dark:bg-stone-950">
        <DialogHeader className="flex flex-row flex-wrap items-center justify-between gap-2 border-b border-stone-300/80 bg-[#f6f1e6] px-5 py-3 pr-12 dark:border-stone-800 dark:bg-stone-900">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
              <FileText size={16} />
            </div>
            <div className="min-w-0">
              <DialogTitle className="truncate text-[15px] font-semibold text-stone-800 dark:text-stone-100">
                {session?.title ?? '调查简报'} · HTML 简报预览
              </DialogTitle>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] text-stone-500 dark:text-stone-400">
                <span>
                  {nodes.length} 张证据卡片 · {edges.length} 条关联 · {refUrls.length} 条文献
                </span>
                {resolving ? (
                  <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
                    <Loader2 size={11} className="animate-spin" />
                    正在补全文献标题与作者…
                  </span>
                ) : refUrls.length > 0 && resolvedCount > 0 ? (
                  <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 size={11} />
                    已补全 {resolvedCount}/{refUrls.length} 篇标题与作者（已缓存）
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {refUrls.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 gap-1.5 border-stone-300 bg-white/80 text-[12.5px] dark:border-stone-700 dark:bg-stone-800"
                    disabled={resolving}
                    title="导出参考文献到 EndNote / Zotero / LaTeX"
                  >
                    <BookMarked size={13.5} />
                    <span className="hidden sm:inline">导出文献</span>
                    <ChevronDown size={12} className="opacity-65" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52 border-stone-300 bg-[#fdfaf1] dark:border-stone-700 dark:bg-stone-900">
                  <DropdownMenuItem onClick={handleExportRis} className="gap-2 text-[12.5px]">
                    <BookMarked size={13} className="text-amber-700" />
                    <div>
                      <div className="font-medium">EndNote / Zotero (.ris)</div>
                      <div className="text-[10.5px] text-stone-500">含标题、作者、期刊、DOI、PMID</div>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={handleExportBibtex} className="gap-2 text-[12.5px]">
                    <FileText size={13} className="text-emerald-700" />
                    <div>
                      <div className="font-medium">BibTeX (.bib)</div>
                      <div className="text-[10.5px] text-stone-500">适用于 LaTeX / Overleaf</div>
                    </div>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            <Button
              size="sm"
              variant="outline"
              className="h-8 gap-1.5 border-stone-300 bg-white/80 text-[12.5px] dark:border-stone-700 dark:bg-stone-800"
              onClick={handlePrint}
              disabled={!html}
              title="打印或另存为 PDF"
            >
              <Printer size={13.5} />
              <span className="hidden sm:inline">打印 / PDF</span>
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-8 gap-1.5 border-stone-300 bg-white/80 text-[12.5px] dark:border-stone-700 dark:bg-stone-800"
              onClick={handleOpenNewTab}
              disabled={!html}
              title="在浏览器新标签页全屏阅读"
            >
              <ExternalLink size={13.5} />
              <span className="hidden sm:inline">新标签打开</span>
            </Button>
            <Button
              size="sm"
              className="h-8 gap-1.5 bg-gradient-to-b from-[#a3450f] to-[#8a380c] text-[12.5px] font-medium text-amber-50 shadow-sm hover:from-[#8f3c0c] hover:to-[#752f09]"
              onClick={handleDownload}
              disabled={!html}
            >
              <Download size={13.5} />
              下载 HTML
            </Button>
          </div>
        </DialogHeader>

        <div className="relative flex-1 overflow-hidden bg-[#f6f1e7]">
          {html ? (
            <iframe
              ref={iframeRef}
              srcDoc={html}
              title="Serendip Lab HTML 调查简报预览"
              className="h-full w-full border-0 bg-[#f6f1e7]"
              sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals allow-same-origin"
            />
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-stone-500">
              暂无可预览的简报内容
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
