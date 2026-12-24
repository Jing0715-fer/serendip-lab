'use client';

// linked-text.tsx — 将文本中的 PMID / PMC / DOI / UniProt / PDB / arXiv / NCT / URL 自动渲染为可点击直达链接
import { Fragment } from 'react';
import { ExternalLink } from 'lucide-react';
import { cn } from '@/lib/utils';
import { tokenizeCitations } from '@/lib/citation';

export function LinkedText({
  text,
  className,
  linkClassName,
}: {
  text: string;
  className?: string;
  linkClassName?: string;
}) {
  const tokens = tokenizeCitations(text);
  if (tokens.length === 0) return null;

  return (
    <span className={className}>
      {tokens.map((tok, i) =>
        tok.type === 'link' ? (
          <a
            key={`${i}-${tok.url}`}
            href={tok.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            title={`直达原文：${tok.url}`}
            className={cn(
              'inline-flex items-baseline gap-0.5 rounded px-1 font-mono text-[0.92em] font-medium text-emerald-800 underline decoration-emerald-700/40 underline-offset-2 transition-colors hover:bg-emerald-100/80 hover:text-emerald-950 hover:decoration-emerald-700 dark:text-emerald-300 dark:decoration-emerald-400/40 dark:hover:bg-emerald-950/60 dark:hover:text-emerald-200',
              linkClassName
            )}
          >
            <span>{tok.text}</span>
            <ExternalLink size={10} className="inline shrink-0 translate-y-[1px] opacity-70" aria-hidden="true" />
          </a>
        ) : (
          <Fragment key={i}>{tok.text}</Fragment>
        )
      )}
    </span>
  );
}
