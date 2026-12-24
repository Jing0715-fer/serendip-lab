'use client';

// structure-3d-viewer.tsx — 轻量内嵌 Mol* 3D 结构预览组件（支持 PDB / AlphaFold pLDDT / EMDB 冷冻电镜密度图内嵌交互）
import { useMemo, useState } from 'react';
import {
  Box,
  Download,
  ExternalLink,
  Loader2,
  Maximize2,
  RefreshCcw,
  SlidersHorizontal,
} from 'lucide-react';
import { toast } from 'sonner';
import { downloadChimeraXScript } from '@/lib/chimerax-export';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import type { StructureType } from '@/app/api/structures/meta/route';

export type Structure3DTarget = {
  type: StructureType;
  id: string;
  label: string;
  title?: string;
  resolution?: string;
  method?: string;
  linkedIds?: string[];
  residues?: string[];
  noteTitle?: string;
  entryUrl: string;
  molstarUrl: string;
};

function buildEmbedUrl(baseMolstarUrl: string, showControls: boolean): string {
  const sep = baseMolstarUrl.includes('?') ? '&' : '?';
  const params = showControls
    ? 'collapse-left-panel=1'
    : 'hide-controls=1&collapse-left-panel=1';
  return `${baseMolstarUrl}${sep}${params}`;
}

export function Structure3DCanvas({
  target,
  height = 260,
  defaultShowControls = false,
  onExpand,
}: {
  target: Structure3DTarget;
  height?: number;
  defaultShowControls?: boolean;
  onExpand?: () => void;
}) {
  const [showControls, setShowControls] = useState(defaultShowControls);
  const [reloadTick, setReloadTick] = useState(0);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);

  const iframeSrc = useMemo(
    () => buildEmbedUrl(target.molstarUrl, showControls),
    [target.molstarUrl, showControls]
  );
  const frameKey = `${iframeSrc}#${reloadTick}`;
  const isLoading = loadedKey !== frameKey;

  return (
    <div className="overflow-hidden rounded-lg border border-indigo-300/60 bg-slate-950 text-slate-100 dark:border-indigo-800/70">
      {/* 顶部控制条 */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-800 bg-slate-900/95 px-2.5 py-1.5 text-[11px]">
        <div className="flex min-w-0 items-center gap-1.5">
          <Box size={12.5} className="shrink-0 text-indigo-400" />
          <span className="truncate font-mono font-medium text-slate-100">{target.label}</span>
          {target.resolution && (
            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-sky-300">
              {target.resolution}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              downloadChimeraXScript(target);
              toast.success(
                target.residues && target.residues.length > 0
                  ? `已导出 ChimeraX 脚本（含 ${target.residues.length} 个残基高亮）`
                  : `已导出 ${target.label} ChimeraX .cxc 脚本`
              );
            }}
            title={
              target.residues && target.residues.length > 0
                ? `一键导出 ChimeraX .cxc（自动高亮 ${target.residues.slice(0, 6).join(', ')}）`
                : `一键导出 ${target.label} ChimeraX .cxc 脚本`
            }
            className="inline-flex items-center gap-1 rounded bg-emerald-800/90 px-1.5 py-0.5 text-[10.5px] text-emerald-100 transition hover:bg-emerald-700"
          >
            <Download size={10.5} />
            <span>导出 .cxc</span>
          </button>

          <button
            type="button"
            onClick={() => setShowControls((v) => !v)}
            title="切换 Mol* 详细控制面板（切换表面/配体口袋/链着色）"
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] transition ${
              showControls
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            }`}
          >
            <SlidersHorizontal size={10.5} />
            <span>{showControls ? '精简视图' : '工具面板'}</span>
          </button>

          <button
            type="button"
            onClick={() => setReloadTick((t) => t + 1)}
            title="重新加载并重置视角"
            className="rounded bg-slate-800 p-1 text-slate-300 hover:bg-slate-700"
          >
            <RefreshCcw size={11} />
          </button>

          {onExpand && (
            <button
              type="button"
              onClick={onExpand}
              title="大窗交互预览"
              className="rounded bg-slate-800 p-1 text-slate-300 hover:bg-slate-700"
            >
              <Maximize2 size={11} />
            </button>
          )}
        </div>
      </div>

      {/* 3D 交互画布 */}
      <div className="relative w-full bg-slate-950" style={{ height }}>
        <iframe
          key={frameKey}
          src={iframeSrc}
          title={`3D 结构预览 ${target.label}`}
          className="h-full w-full border-0"
          loading="lazy"
          allowFullScreen
          onLoad={() => setLoadedKey(frameKey)}
        />
        {isLoading && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-slate-950/85 text-slate-300">
            <Loader2 size={20} className="animate-spin text-indigo-400" />
            <span className="text-[11.5px]">正在加载 {target.label} 三维结构…</span>
          </div>
        )}
      </div>

      {/* 底部交互提示 & 残基位点 */} 
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-slate-900/90 px-2.5 py-1 text-[10px] text-slate-400">
        <div className="flex flex-wrap items-center gap-1.5">
          <span>左键旋转 · 滚轮缩放 · 点击配体/残基聚焦</span>
          {target.residues && target.residues.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded bg-amber-950/70 px-1.5 py-0.5 font-mono text-[9.5px] text-amber-300">
              关键残基: {target.residues.slice(0, 5).join(', ')}
            </span>
          )}
        </div>
        <a
          href={target.molstarUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-0.5 text-indigo-300 hover:underline"
        >
          <span>新窗口 Mol*</span>
          <ExternalLink size={9.5} />
        </a>
      </div>
    </div>
  );
}

export function Structure3DViewerDialog({
  target,
  open,
  onOpenChange,
}: {
  target: Structure3DTarget | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  if (!target) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl border-stone-300 bg-[#fdfaf1] p-4 dark:border-stone-700 dark:bg-[#191613]">
        <DialogHeader className="space-y-1">
          <DialogTitle className="flex flex-wrap items-center gap-2 text-[15px]">
            <Box size={16} className="text-indigo-600 dark:text-indigo-400" />
            <span>3D 结构内嵌工作台 · {target.label}</span>
            {target.resolution && (
              <Badge variant="outline" className="text-[11px]">
                分辨率 {target.resolution}
              </Badge>
            )}
            {target.method && (
              <Badge variant="outline" className="text-[11px]">
                {target.method}
              </Badge>
            )}
          </DialogTitle>
          {target.title && (
            <DialogDescription className="line-clamp-2 text-[12px]">
              {target.title}
            </DialogDescription>
          )}
        </DialogHeader>

        <Structure3DCanvas target={target} height={500} defaultShowControls />

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <Button
            size="sm"
            variant="outline"
            className="h-8 gap-1.5 border-emerald-300 bg-emerald-50/70 text-[12px] text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
            onClick={() => {
              downloadChimeraXScript(target);
              toast.success(
                target.residues && target.residues.length > 0
                  ? `已导出 ChimeraX 脚本（自动高亮 ${target.residues.slice(0, 6).join(', ')}）`
                  : `已导出 ${target.label} ChimeraX .cxc 脚本`
              );
            }}
          >
            <Download size={12} />
            <span>导出 ChimeraX .cxc</span>
          </Button>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" className="h-8 gap-1 text-[12px]" asChild>
              <a href={target.entryUrl} target="_blank" rel="noopener noreferrer">
                <span>打开官方数据库条目</span>
                <ExternalLink size={12} />
              </a>
            </Button>
            <Button size="sm" className="h-8 gap-1 bg-indigo-700 text-[12px] text-white hover:bg-indigo-800" asChild>
              <a href={target.molstarUrl} target="_blank" rel="noopener noreferrer">
                <span>全屏 Mol* 打开</span>
                <ExternalLink size={12} />
              </a>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
