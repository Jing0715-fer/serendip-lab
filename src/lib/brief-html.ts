// brief-html.ts — 生成杂志级排版、可离线交互筛选、带文献标题与作者的 HTML 调查简报
import {
  EDGE_RELATION_LABEL,
  NODE_KIND_LABEL,
  PHASE_LABEL,
  type BoardEdge,
  type BoardNode,
  type NodeKind,
  type ResearchDirections,
  type ResearchQuestion,
  type SessionFull,
  type Stats,
} from './types';
import {
  extractInlineCitations,
  resolveCitationUrl,
  tokenizeCitations,
} from './citation';
import { selectBackboneSubgraph } from './dedup';

export type BriefCitationMeta = {
  url: string;
  idType: 'pmid' | 'pmc' | 'doi' | 'pdb' | 'uniprot' | 'other';
  idValue: string;
  title?: string;
  authors?: string;
  journal?: string;
  year?: string;
  doi?: string;
};

export type BriefHtmlInput = {
  session: SessionFull;
  narrative: string;
  questions: ResearchQuestion[];
  nodes: BoardNode[];
  edges: BoardEdge[];
  directions?: ResearchDirections | null;
  stats?: Stats | null;
  citationMeta?: Record<string, BriefCitationMeta>;
};

type EnrichedRef = {
  label: string;
  url: string;
  fallbackTitle?: string;
  citedBy: { id: string; title: string }[];
};

const KIND_ORDER: NodeKind[] = ['question', 'insight', 'hypothesis', 'topic', 'evidence', 'source', 'gap'];

const KIND_STYLE: Record<NodeKind, { bg: string; text: string; border: string; accent: string }> = {
  question: { bg: '#fef3c7', text: '#92400e', border: '#f59e0b', accent: '#d97706' },
  insight: { bg: '#ffedd5', text: '#9a3412', border: '#fb923c', accent: '#ea580c' },
  hypothesis: { bg: '#f3e8ff', text: '#6b21a8', border: '#c084fc', accent: '#9333ea' },
  topic: { bg: '#fef9c3', text: '#854d0e', border: '#eab308', accent: '#a3450f' },
  evidence: { bg: '#dcfce7', text: '#166534', border: '#4ade80', accent: '#16a34a' },
  source: { bg: '#e0f2fe', text: '#075985', border: '#38bdf8', accent: '#0284c7' },
  gap: { bg: '#fee2e2', text: '#991b1b', border: '#f87171', accent: '#dc2626' },
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(raw: string): string {
  return escapeHtml(raw).replace(/`/g, '&#96;');
}

/** 将纯文本中的 PMID / PMC / DOI / UniProt / PDB / NCT / URL 转为可点击 HTML 链接 */
function renderLinkedHtml(text: string): string {
  if (!text) return '';
  return tokenizeCitations(text)
    .map((tok) => {
      if (tok.type === 'text') return escapeHtml(tok.text);
      return `<a class="cite-pill" href="${escapeAttr(tok.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(tok.text)}<span class="ext-icon" aria-hidden="true">↗</span></a>`;
    })
    .join('');
}

/** 处理单行 Markdown 行内格式（代码、链接、粗体、斜体、自动文献链接） */
function renderInlineMarkdown(line: string): string {
  if (!line) return '';
  const parts = line.split(/(`[^`]+`|\[[^\]]+\]\([^)]+\))/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) {
        if (part.startsWith('`') && part.endsWith('`')) {
          return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
        }
        const m = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
        if (m) {
          const label = m[1];
          const href = m[2].trim();
          if (/^https?:\/\//i.test(href)) {
            return `<a class="md-link" href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}<span class="ext-icon" aria-hidden="true">↗</span></a>`;
          }
          return escapeHtml(label);
        }
        return escapeHtml(part);
      }

      const boldSplit = part.split(/(\*\*[^*]+\*\*)/g);
      return boldSplit
        .map((seg, bIdx) => {
          if (bIdx % 2 === 1 && seg.startsWith('**') && seg.endsWith('**')) {
            return `<strong>${renderLinkedHtml(seg.slice(2, -2))}</strong>`;
          }
          const italicSplit = seg.split(/(\*[^*\s][^*]*\*)/g);
          return italicSplit
            .map((iSeg, iIdx) => {
              if (iIdx % 2 === 1 && iSeg.startsWith('*') && iSeg.endsWith('*')) {
                return `<em>${renderLinkedHtml(iSeg.slice(1, -1))}</em>`;
              }
              return renderLinkedHtml(iSeg);
            })
            .join('');
        })
        .join('');
    })
    .join('');
}

/** 轻量无依赖 Markdown → HTML */
function markdownToHtml(md: string): string {
  if (!md || !md.trim()) return '';
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push('<hr />');
      i++;
      continue;
    }

    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = Math.min(4, hMatch[1].length);
      const tag = `h${Math.min(5, level + 1)}`;
      out.push(`<${tag}>${renderInlineMarkdown(hMatch[2])}</${tag}>`);
      i++;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${qLines.map((l) => renderInlineMarkdown(l)).join('<br />')}</blockquote>`);
      continue;
    }

    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const parseRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(lines[i]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        rows.push(parseRow(lines[i]));
        i++;
      }
      out.push(
        `<div class="table-wrap"><table><thead><tr>${headers
          .map((h) => `<th>${renderInlineMarkdown(h)}</th>`)
          .join('')}</tr></thead><tbody>${rows
          .map(
            (r) =>
              `<tr>${r.map((c) => `<td>${renderInlineMarkdown(c)}</td>`).join('')}</tr>`
          )
          .join('')}</tbody></table></div>`
      );
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''));
        i++;
      }
      out.push(`<ul>${items.map((it) => `<li>${renderInlineMarkdown(it)}</li>`).join('')}</ul>`);
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      out.push(`<ol>${items.map((it) => `<li>${renderInlineMarkdown(it)}</li>`).join('')}</ol>`);
      continue;
    }

    const pLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{1,4}\s+|>|[-*+]\s+|\d+\.\s+|(-{3,}|\*{3,}|_{3,})$)/.test(lines[i].trim())
    ) {
      pLines.push(lines[i].trim());
      i++;
    }
    out.push(`<p>${pLines.map((l) => renderInlineMarkdown(l)).join('<br />')}</p>`);
  }

  return out.join('\n');
}

function collectEnrichedReferences(input: Omit<BriefHtmlInput, 'citationMeta'>): EnrichedRef[] {
  const byUrl = new Map<string, EnrichedRef>();

  const upsert = (
    label: string,
    url: string | null,
    opts?: { fallbackTitle?: string; node?: { id: string; title: string } }
  ) => {
    if (!url) return;
    let entry = byUrl.get(url);
    if (!entry) {
      entry = {
        label: label.trim() || url,
        url,
        fallbackTitle: opts?.fallbackTitle,
        citedBy: [],
      };
      byUrl.set(url, entry);
    } else if (!entry.fallbackTitle && opts?.fallbackTitle) {
      entry.fallbackTitle = opts.fallbackTitle;
    }
    if (opts?.node && !entry.citedBy.some((c) => c.id === opts.node!.id)) {
      entry.citedBy.push(opts.node);
    }
  };

  for (const n of input.nodes) {
    const nodeRef = { id: n.id, title: n.title };
    const directUrl = resolveCitationUrl(n.sourceRef, n.sourceUrl);
    if (directUrl) {
      upsert(n.sourceRef || n.title || directUrl, directUrl, {
        fallbackTitle: n.title,
        node: nodeRef,
      });
    }
    for (const c of extractInlineCitations(`${n.content}\n${n.detail ?? ''}`, directUrl)) {
      upsert(c.label, c.url, { node: nodeRef });
    }
  }
  for (const c of extractInlineCitations(input.narrative)) {
    upsert(c.label, c.url);
  }
  for (const q of input.questions) {
    for (const c of extractInlineCitations(`${q.text}\n${q.rationale}`)) {
      upsert(c.label, c.url);
    }
  }
  if (input.directions?.directions) {
    for (const d of input.directions.directions) {
      for (const lit of d.literature ?? []) {
        const u = resolveCitationUrl(lit.ref);
        if (u) upsert(lit.ref, u, { fallbackTitle: lit.note });
      }
    }
  }
  return Array.from(byUrl.values());
}

/** 供预览弹窗提取需要向 /api/citations/resolve 请求标题与作者的 URL 列表 */
export function collectBriefReferenceUrls(input: Omit<BriefHtmlInput, 'citationMeta'>): string[] {
  return collectEnrichedReferences(input).map((r) => r.url);
}

function renderScoreBar(label: string, val: number): string {
  const pct = Math.max(0, Math.min(100, (val / 5) * 100));
  return `<div class="meter-item">
    <div class="meter-head"><span>${label}</span><strong>${val}/5</strong></div>
    <div class="meter-track"><div class="meter-fill" style="width:${pct}%"></div></div>
  </div>`;
}

/** 生成可离线打印、可点击跳转卡片的核心证据链 SVG 拓扑简图 */
function renderBackboneSvg(nodes: BoardNode[], edges: BoardEdge[]): string {
  if (nodes.length < 2) return '';
  const { nodes: subNodes, edges: subEdges } = selectBackboneSubgraph(nodes, edges);
  const colKinds: { title: string; kinds: NodeKind[] }[] = [
    { title: '核心问题', kinds: ['question'] },
    { title: '关键假说', kinds: ['hypothesis'] },
    { title: '核心证据 / 文献', kinds: ['evidence', 'source'] },
    { title: '洞见与待查缺口', kinds: ['insight', 'gap'] },
  ];

  const degree = new Map<string, number>();
  for (const e of subEdges) {
    degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
    degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
  }

  const cols = colKinds
    .map((c) => ({
      title: c.title,
      items: subNodes
        .filter((n) => c.kinds.includes(n.kind))
        .sort((a, b) => Number(b.starred) - Number(a.starred) || (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) || (b.confidence ?? 0) - (a.confidence ?? 0))
        .slice(0, 6),
    }))
    .filter((c) => c.items.length > 0);

  if (cols.length === 0) return '';

  const cardW = 216;
  const cardH = 54;
  const colGap = 62;
  const rowGap = 16;
  const padX = 24;
  const padTop = 44;
  const padBottom = 24;
  const maxRows = Math.max(...cols.map((c) => c.items.length), 1);
  const width = padX * 2 + cols.length * cardW + (cols.length - 1) * colGap;
  const height = padTop + maxRows * cardH + Math.max(0, maxRows - 1) * rowGap + padBottom;

  const pos = new Map<string, { x: number; y: number; cx: number; cy: number }>();
  cols.forEach((col, ci) => {
    const x = padX + ci * (cardW + colGap);
    const colHeight = col.items.length * cardH + Math.max(0, col.items.length - 1) * rowGap;
    const startY = padTop + Math.max(0, (height - padTop - padBottom - colHeight) / 2);
    col.items.forEach((n, ri) => {
      const y = startY + ri * (cardH + rowGap);
      pos.set(n.id, { x, y, cx: x + cardW / 2, cy: y + cardH / 2 });
    });
  });

  const edgeColor: Record<string, string> = {
    supports: '#b91c1c',
    contradicts: '#57534e',
    derives: '#d97706',
    answers: '#0f766e',
    relates: '#a8a29e',
  };

  const visibleEdges = subEdges.filter((e) => pos.has(e.source) && pos.has(e.target)).slice(0, 48);
  const edgesSvg = visibleEdges
    .map((e) => {
      const p1 = pos.get(e.source)!;
      const p2 = pos.get(e.target)!;
      const goRight = p2.x >= p1.x;
      const x1 = goRight ? p1.x + cardW : p1.x;
      const y1 = p1.cy;
      const x2 = goRight ? p2.x : p2.x + cardW;
      const y2 = p2.cy;
      const dx = Math.max(32, Math.abs(x2 - x1) * 0.45);
      const c1x = goRight ? x1 + dx : x1 - dx;
      const c2x = goRight ? x2 - dx : x2 + dx;
      const stroke = edgeColor[e.relation] ?? '#a8a29e';
      const dash = e.relation === 'contradicts' ? '5 4' : e.relation === 'relates' ? '2 3' : '';
      return `<path d="M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}" fill="none" stroke="${stroke}" stroke-width="1.6" stroke-opacity="0.65" ${dash ? `stroke-dasharray="${dash}"` : ''} />`;
    })
    .join('');

  const headersSvg = cols
    .map((col, ci) => {
      const x = padX + ci * (cardW + colGap) + cardW / 2;
      return `<text x="${x}" y="24" text-anchor="middle" font-size="11.5" font-weight="700" fill="#7c2d12" letter-spacing="0.06em">${escapeHtml(col.title)}</text>`;
    })
    .join('');

  const nodesSvg = cols
    .flatMap((col) =>
      col.items.map((n) => {
        const p = pos.get(n.id)!;
        const st = KIND_STYLE[n.kind] ?? KIND_STYLE.evidence;
        const shortTitle = n.title.length > 22 ? `${n.title.slice(0, 21)}…` : n.title;
        const subLine = `${NODE_KIND_LABEL[n.kind]}${n.confidence != null ? ` · ${Math.round(n.confidence * 100)}%` : ''}`;
        return `<a href="#node-${escapeAttr(n.id)}">
          <g class="svg-node">
            <rect x="${p.x}" y="${p.y}" width="${cardW}" height="${cardH}" rx="9" fill="#fffefb" stroke="${st.border}" stroke-width="1.3" />
            <rect x="${p.x}" y="${p.y}" width="4.5" height="${cardH}" rx="2" fill="${st.accent}" />
            <text x="${p.x + 12}" y="${p.y + 19}" font-size="10" font-weight="700" fill="${st.text}">${escapeHtml(subLine)}</text>
            <text x="${p.x + 12}" y="${p.y + 39}" font-size="12" font-weight="600" fill="#1c1713">${escapeHtml(shortTitle)}</text>
          </g>
        </a>`;
      })
    )
    .join('');

  return `<div class="topo-wrap">
    <svg viewBox="0 0 ${width} ${height}" width="100%" style="max-height:460px;display:block" role="img" aria-label="核心证据链拓扑简图">
      <rect x="0" y="0" width="${width}" height="${height}" rx="12" fill="#faf5eb" stroke="#e4d9c8" />
      ${headersSvg}
      ${edgesSvg}
      ${nodesSvg}
    </svg>
    <div class="topo-legend">
      <span><i style="background:#b91c1c"></i>支持</span>
      <span><i style="background:#57534e"></i>矛盾（虚线）</span>
      <span><i style="background:#d97706"></i>推出</span>
      <span><i style="background:#0f766e"></i>回答</span>
      <span class="muted" style="margin-left:auto">点击图中任意节点可直达下方对应证据卡片</span>
    </div>
  </div>`;
}

export function buildBriefHtml(input: BriefHtmlInput): string {
  const { session, narrative, questions, nodes, edges, directions, citationMeta = {} } = input;
  const generatedAt = new Date().toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });

  const allRefs = collectEnrichedReferences(input);
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  const kindCounts = new Map<NodeKind, number>();
  for (const k of KIND_ORDER) kindCounts.set(k, 0);
  for (const n of nodes) kindCounts.set(n.kind, (kindCounts.get(n.kind) ?? 0) + 1);

  const distSegments =
    nodes.length > 0
      ? KIND_ORDER.filter((k) => (kindCounts.get(k) ?? 0) > 0)
          .map((k) => {
            const count = kindCounts.get(k) ?? 0;
            const pct = ((count / nodes.length) * 100).toFixed(1);
            return `<span class="dist-seg" style="width:${pct}%;background:${KIND_STYLE[k].accent}" title="${NODE_KIND_LABEL[k]} ${count} (${pct}%)"></span>`;
          })
          .join('')
      : '';

  const distLegend = KIND_ORDER.filter((k) => (kindCounts.get(k) ?? 0) > 0)
    .map(
      (k) =>
        `<span class="dist-item"><i style="background:${KIND_STYLE[k].accent}"></i>${NODE_KIND_LABEL[k]} <strong>${kindCounts.get(k)}</strong></span>`
    )
    .join('');

  const sortedQuestions = [...questions].sort(
    (a, b) =>
      Number(b.recommended) - Number(a.recommended) ||
      b.scores.novelty + b.scores.feasibility + b.scores.impact -
        (a.scores.novelty + a.scores.feasibility + a.scores.impact)
  );

  const sortedNodes = [...nodes].sort((a, b) => {
    const ka = KIND_ORDER.indexOf(a.kind);
    const kb = KIND_ORDER.indexOf(b.kind);
    if (ka !== kb) return ka - kb;
    if (a.starred !== b.starred) return Number(b.starred) - Number(a.starred);
    return (b.confidence ?? 0) - (a.confidence ?? 0);
  });

  const relByNode = new Map<string, { dir: 'out' | 'in'; relation: string; peerTitle: string; peerId: string }[]>();
  for (const e of edges) {
    const src = nodeMap.get(e.source);
    const tgt = nodeMap.get(e.target);
    if (!src || !tgt) continue;
    const relLabel = EDGE_RELATION_LABEL[e.relation] ?? e.relation;
    if (!relByNode.has(e.source)) relByNode.set(e.source, []);
    if (!relByNode.has(e.target)) relByNode.set(e.target, []);
    relByNode.get(e.source)!.push({ dir: 'out', relation: relLabel, peerTitle: tgt.title, peerId: tgt.id });
    relByNode.get(e.target)!.push({ dir: 'in', relation: relLabel, peerTitle: src.title, peerId: src.id });
  }

  let sectionNo = 0;
  const nextNo = () => String(++sectionNo).padStart(2, '0');

  const backboneSvg = renderBackboneSvg(nodes, edges);
  const topologySection = backboneSvg
    ? `
    <section id="sec-topology" class="section-card">
      <div class="sec-head">
        <div class="sec-kicker">${nextNo()} · CORE EVIDENCE CHAIN</div>
        <h2>核心证据链拓扑简图</h2>
      </div>
      ${backboneSvg}
    </section>`
    : '';

  const narrativeSection = narrative.trim()
    ? `
    <section id="sec-narrative" class="section-card">
      <div class="sec-head">
        <div class="sec-kicker">${nextNo()} · CASE SYNTHESIS</div>
        <h2>案情综述</h2>
      </div>
      <div class="prose">
        ${markdownToHtml(narrative)}
      </div>
    </section>`
    : '';

  const directionsSection =
    directions && directions.directions.length > 0
      ? `
    <section id="sec-directions" class="section-card">
      <div class="sec-head">
        <div class="sec-kicker">${nextNo()} · RESEARCH DIRECTIONS</div>
        <h2>深研方向与实验路线</h2>
      </div>
      ${directions.summary ? `<p class="lead-note">${renderLinkedHtml(directions.summary)}</p>` : ''}
      <div class="dir-grid">
        ${directions.directions
          .map((d, idx) => {
            const litHtml = (d.literature ?? [])
              .map((l) => {
                const u = resolveCitationUrl(l.ref);
                const meta = u ? citationMeta[u] : undefined;
                const displayText = meta?.title
                  ? `${l.ref} · ${meta.title.slice(0, 68)}${meta.title.length > 68 ? '…' : ''}`
                  : l.ref;
                const chip = u
                  ? `<a class="cite-pill" href="${escapeAttr(u)}" target="_blank" rel="noopener noreferrer">${escapeHtml(displayText)}<span class="ext-icon">↗</span></a>`
                  : `<span class="tag-pill">${escapeHtml(l.ref)}</span>`;
                return l.note ? `<li>${chip} <span class="muted">— ${escapeHtml(l.note)}</span></li>` : `<li>${chip}</li>`;
              })
              .join('');
            return `
          <article class="dir-card">
            <div class="dir-top">
              <span class="dir-idx">方向 ${String(idx + 1).padStart(2, '0')}</span>
              <div class="score-row">
                <span class="score-pill">新颖 ${d.scores.novelty}/5</span>
                <span class="score-pill">可行 ${d.scores.feasibility}/5</span>
                <span class="score-pill">影响 ${d.scores.impact}/5</span>
              </div>
            </div>
            <h3>${escapeHtml(d.title)}</h3>
            <p class="dir-why">${renderLinkedHtml(d.why)}</p>
            ${d.plan?.objective ? `<div class="sub-box"><strong>研究目标：</strong>${renderLinkedHtml(d.plan.objective)}</div>` : ''}
            ${
              d.plan?.experimentMatrix?.length
                ? `<div class="exp-matrix-wrap"><div class="exp-matrix-title">可执行实验设计矩阵</div><table class="exp-matrix"><thead><tr><th>验证状态</th><th>待验证假说</th><th>实验体系与处理</th><th>核心对照</th><th>定量读出</th><th>证伪判据 / 止损线</th></tr></thead><tbody>${d.plan.experimentMatrix
                    .map((row) => {
                      const statusMap: Record<string, string> = {
                        pending: '待验证',
                        running: '进行中',
                        confirmed: '已证实',
                        falsified: '已证伪',
                      };
                      const stLabel = statusMap[row.verifyStatus ?? 'pending'] ?? '待验证';
                      const noteHtml = row.resultNote ? `<div class="muted" style="margin-top:4px;font-size:11px;">结果：${escapeHtml(row.resultNote)}</div>` : '';
                      return `<tr><td><strong>${stLabel}</strong>${noteHtml}</td><td><strong>${escapeHtml(row.hypothesis)}</strong></td><td>${renderLinkedHtml(row.assay)}</td><td>${renderLinkedHtml(row.controls)}</td><td class="readout-cell">${renderLinkedHtml(row.readout)}</td><td class="falsify-cell">${renderLinkedHtml(row.falsification)}</td></tr>`;
                    })
                    .join('')}</tbody></table></div>`
                : ''
            }
            ${
              d.plan?.approach?.length
                ? `<ol class="step-list">${d.plan.approach
                    .map(
                      (st) =>
                        `<li><strong>${escapeHtml(st.step)}</strong>${st.duration ? ` <span class="muted">(${escapeHtml(st.duration)})</span>` : ''}：${renderLinkedHtml(st.detail)}</li>`
                    )
                    .join('')}</ol>`
                : ''
            }
            ${d.plan?.expectedOutcome ? `<p class="dir-meta"><strong>预期产出：</strong>${renderLinkedHtml(d.plan.expectedOutcome)}</p>` : ''}
            ${d.plan?.risks ? `<p class="dir-meta risk"><strong>关键风险：</strong>${renderLinkedHtml(d.plan.risks)}</p>` : ''}
            ${litHtml ? `<ul class="lit-list">${litHtml}</ul>` : ''}
          </article>`;
          })
          .join('')}
      </div>
    </section>`
      : '';

  const questionsSection =
    sortedQuestions.length > 0
      ? `
    <section id="sec-questions" class="section-card">
      <div class="sec-head">
        <div class="sec-kicker">${nextNo()} · RESEARCH QUESTIONS</div>
        <h2>值得进一步研究的问题 <span class="sec-count">${sortedQuestions.length}</span></h2>
      </div>
      <div class="q-list">
        ${sortedQuestions
          .map((q, idx) => {
            const total = q.scores.novelty + q.scores.feasibility + q.scores.impact;
            return `
          <article class="q-card ${q.recommended ? 'is-rec' : ''}">
            <div class="q-head">
              <span class="q-num">Q${String(idx + 1).padStart(2, '0')}</span>
              ${q.recommended ? '<span class="rec-badge">★ 推荐深挖</span>' : ''}
              <span class="score-pill total">综合评分 ${total} / 15</span>
            </div>
            <h3>${renderLinkedHtml(q.text)}</h3>
            ${q.rationale ? `<p class="q-rationale">${renderLinkedHtml(q.rationale)}</p>` : ''}
            <div class="meter-grid">
              ${renderScoreBar('新颖性', q.scores.novelty)}
              ${renderScoreBar('可行性', q.scores.feasibility)}
              ${renderScoreBar('影响力', q.scores.impact)}
            </div>
          </article>`;
          })
          .join('')}
      </div>
    </section>`
      : '';

  const filterButtons = [
    `<button type="button" class="filter-btn active" data-kind="all">全部 (${nodes.length})</button>`,
    ...KIND_ORDER.filter((k) => (kindCounts.get(k) ?? 0) > 0).map(
      (k) =>
        `<button type="button" class="filter-btn" data-kind="${k}">${NODE_KIND_LABEL[k]} (${kindCounts.get(k)})</button>`
    ),
  ].join('');

  const nodesSection =
    sortedNodes.length > 0
      ? `
    <section id="sec-board" class="section-card">
      <div class="sec-head">
        <div class="sec-kicker">${nextNo()} · EVIDENCE WALL ARCHIVE</div>
        <h2>证据墙全量档案 <span class="sec-count">${nodes.length}</span></h2>
      </div>
      <div class="filter-bar no-print">
        <div class="filter-pills" id="kindFilters">${filterButtons}</div>
        <input id="nodeSearch" type="search" class="search-input" placeholder="筛选卡片标题、正文或 PMID…" />
      </div>
      <div class="ev-grid" id="evGrid">
        ${sortedNodes
          .map((n) => {
            const st = KIND_STYLE[n.kind] ?? KIND_STYLE.evidence;
            const directUrl = resolveCitationUrl(n.sourceRef, n.sourceUrl);
            const inlineCites = extractInlineCitations(`${n.content}\n${n.detail ?? ''}`, directUrl);
            const rels = (relByNode.get(n.id) ?? []).slice(0, 6);
            const confPct = n.confidence != null ? Math.round(n.confidence * 100) : null;
            const searchHaystack = `${n.title} ${n.content} ${n.detail ?? ''} ${n.sourceRef ?? ''} ${(n.tags ?? []).join(' ')}`.toLowerCase();

            return `
          <article class="ev-card" id="node-${escapeAttr(n.id)}" data-kind="${n.kind}" data-search="${escapeAttr(searchHaystack)}" style="--card-accent:${st.accent}">
            <div class="ev-top">
              <span class="kind-badge" style="background:${st.bg};color:${st.text};border-color:${st.border}">
                ${NODE_KIND_LABEL[n.kind]}
              </span>
              ${n.starred ? '<span class="star-badge" title="星标重点">★ 重点</span>' : ''}
              ${
                confPct !== null
                  ? `<span class="conf-meter" title="置信度 ${confPct}%"><span>${confPct}%</span><i><b style="width:${confPct}%"></b></i></span>`
                  : ''
              }
            </div>
            <h3 class="ev-title">${escapeHtml(n.title)}</h3>
            <p class="ev-body">${renderLinkedHtml(n.content)}</p>
            ${
              n.detail
                ? `<details class="ev-detail">
                    <summary>展开侦探深度解读</summary>
                    <div class="ev-detail-body">${renderLinkedHtml(n.detail)}</div>
                  </details>`
                : ''
            }
            ${
              directUrl || inlineCites.length > 0
                ? `<div class="ev-sources">
                    ${
                      directUrl
                        ? `<a class="src-primary" href="${escapeAttr(directUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(n.sourceRef || '查看原文')}<span class="ext-icon">↗</span></a>`
                        : ''
                    }
                    ${inlineCites
                      .map(
                        (c) =>
                          `<a class="cite-pill" href="${escapeAttr(c.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.label)}<span class="ext-icon">↗</span></a>`
                      )
                      .join('')}
                  </div>`
                : n.sourceRef
                  ? `<div class="ev-sources"><span class="tag-pill">${escapeHtml(n.sourceRef)}</span></div>`
                  : ''
            }
            ${
              rels.length > 0
                ? `<div class="ev-rels">
                    ${rels
                      .map(
                        (r) =>
                          `<a class="rel-chip" href="#node-${escapeAttr(r.peerId)}">${r.dir === 'out' ? '→' : '←'} <strong>${escapeHtml(r.relation)}</strong> · ${escapeHtml(r.peerTitle.slice(0, 22))}${r.peerTitle.length > 22 ? '…' : ''}</a>`
                      )
                      .join('')}
                  </div>`
                : ''
            }
          </article>`;
          })
          .join('')}
      </div>
    </section>`
      : '';

  const refsSection =
    allRefs.length > 0
      ? `
    <section id="sec-refs" class="section-card">
      <div class="sec-head sec-head-row">
        <div>
          <div class="sec-kicker">${nextNo()} · BIBLIOGRAPHY & PRIMARY SOURCES</div>
          <h2>参考文献与数据库直达 <span class="sec-count">${allRefs.length}</span></h2>
        </div>
        <input id="refSearch" type="search" class="search-input no-print" placeholder="搜索标题、作者、期刊或 PMID…" />
      </div>
      <ol class="ref-list" id="refList">
        ${allRefs
          .map((r, idx) => {
            const meta = citationMeta[r.url];
            const displayTitle = meta?.title || r.fallbackTitle || r.label;
            const authors = meta?.authors || '';
            const journal = meta?.journal || '';
            const year = meta?.year || '';
            const doiUrl = meta?.doi ? `https://doi.org/${meta.doi}` : null;
            const citedPreview = r.citedBy.slice(0, 2);
            const searchStr = `${r.label} ${displayTitle} ${authors} ${journal} ${year} ${r.url}`.toLowerCase();

            return `
          <li class="ref-item" data-search="${escapeAttr(searchStr)}">
            <span class="ref-num">${String(idx + 1).padStart(2, '0')}</span>
            <div class="ref-main">
              <div class="ref-title-row">
                <a class="ref-title" href="${escapeAttr(r.url)}" target="_blank" rel="noopener noreferrer">
                  ${escapeHtml(displayTitle)}<span class="ext-icon">↗</span>
                </a>
              </div>
              ${
                authors
                  ? `<div class="ref-authors">${escapeHtml(authors)}</div>`
                  : ''
              }
              <div class="ref-meta-row">
                ${journal ? `<span class="ref-journal">${escapeHtml(journal)}</span>` : ''}
                ${year ? `<span class="ref-year">${escapeHtml(year)}</span>` : ''}
                <a class="ref-id-pill" href="${escapeAttr(r.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(r.label)} ↗</a>
                ${
                  doiUrl && doiUrl !== r.url
                    ? `<a class="ref-doi-pill" href="${escapeAttr(doiUrl)}" target="_blank" rel="noopener noreferrer">DOI ↗</a>`
                    : ''
                }
                ${citedPreview
                  .map(
                    (c) =>
                      `<a class="ref-backlink" href="#node-${escapeAttr(c.id)}" title="定位到关联证据卡片">↳ ${escapeHtml(c.title.slice(0, 24))}${c.title.length > 24 ? '…' : ''}</a>`
                  )
                  .join('')}
              </div>
            </div>
          </li>`;
          })
          .join('')}
      </ol>
    </section>`
      : '';

  const navItems = [
    backboneSvg ? '<a href="#sec-topology">证据链简图</a>' : '',
    narrative.trim() ? '<a href="#sec-narrative">案情综述</a>' : '',
    directions && directions.directions.length > 0 ? '<a href="#sec-directions">深研方向</a>' : '',
    sortedQuestions.length > 0 ? `<a href="#sec-questions">问题清单 (${sortedQuestions.length})</a>` : '',
    nodes.length > 0 ? `<a href="#sec-board">证据墙 (${nodes.length})</a>` : '',
    allRefs.length > 0 ? `<a href="#sec-refs">参考文献 (${allRefs.length})</a>` : '',
  ]
    .filter(Boolean)
    .join('');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(session.title)} · Serendip Lab 调查简报</title>
  <style>
    :root {
      --bg: #f6f1e7;
      --paper: #fffdfa;
      --paper-alt: #fbf7ef;
      --ink: #1c1713;
      --ink-soft: #4e433a;
      --muted: #7d7065;
      --line: #e4d9c8;
      --line-soft: #efe7da;
      --accent: #9a3412;
      --accent-dark: #7c2d12;
      --accent-soft: #ffedd5;
      --teal: #0f766e;
      --teal-soft: #e6f6f4;
      --shadow-sm: 0 2px 10px rgba(48, 30, 14, 0.04);
      --shadow-md: 0 10px 30px rgba(48, 30, 14, 0.07);
    }
    * { box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    body {
      margin: 0;
      background:
        radial-gradient(circle at 12% 0%, rgba(234, 88, 12, 0.06), transparent 34%),
        radial-gradient(circle at 90% 8%, rgba(15, 118, 110, 0.05), transparent 32%),
        var(--bg);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif;
      line-height: 1.75;
      font-size: 14.5px;
      -webkit-font-smoothing: antialiased;
    }
    .page {
      max-width: 1440px;
      margin: 0 auto;
      padding: 26px 30px 72px;
    }

    /* ── 杂志级题头 ── */
    .hero {
      position: relative;
      overflow: hidden;
      background: linear-gradient(145deg, #fffdf9 0%, #f9f1e3 100%);
      border: 1px solid var(--line);
      border-top: 4px solid var(--accent);
      border-radius: 18px;
      padding: 30px 34px 26px;
      box-shadow: var(--shadow-md);
      margin-bottom: 18px;
    }
    .hero::after {
      content: "";
      position: absolute;
      inset: 0;
      pointer-events: none;
      background-image: radial-gradient(rgba(154, 52, 18, 0.07) 1px, transparent 1px);
      background-size: 18px 18px;
      mask-image: linear-gradient(120deg, transparent 48%, #000 100%);
    }
    .hero-inner { position: relative; z-index: 1; }
    .hero-kicker {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      font-size: 11.5px;
      letter-spacing: 0.11em;
      text-transform: uppercase;
      color: var(--accent);
      font-weight: 700;
      margin-bottom: 12px;
    }
    .phase-pill {
      background: var(--accent-soft);
      color: var(--accent-dark);
      border: 1px solid #fdba74;
      border-radius: 999px;
      padding: 2px 11px;
      font-size: 11px;
      letter-spacing: 0.03em;
    }
    .hero h1 {
      margin: 0 0 10px;
      font-family: "Songti SC", "Noto Serif SC", "Source Han Serif SC", Georgia, serif;
      font-size: clamp(24px, 3.2vw, 33px);
      font-weight: 700;
      line-height: 1.28;
      letter-spacing: -0.01em;
      color: #18120e;
    }
    .hero-meta {
      color: var(--muted);
      font-size: 12.5px;
      margin-bottom: 20px;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
    }
    .kpi {
      background: rgba(255, 255, 255, 0.88);
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 13px 16px;
      box-shadow: var(--shadow-sm);
    }
    .kpi-val {
      font-size: 24px;
      font-weight: 800;
      color: var(--ink);
      line-height: 1.15;
      font-variant-numeric: tabular-nums;
    }
    .kpi-lbl {
      font-size: 11.5px;
      color: var(--muted);
      margin-top: 4px;
    }
    .dist-wrap {
      margin-top: 16px;
      padding-top: 14px;
      border-top: 1px dashed var(--line);
    }
    .dist-bar {
      display: flex;
      height: 7px;
      border-radius: 999px;
      overflow: hidden;
      background: #ece3d5;
      gap: 2px;
    }
    .dist-seg { display: block; height: 100%; border-radius: 999px; }
    .dist-legend {
      display: flex;
      flex-wrap: wrap;
      gap: 6px 14px;
      margin-top: 8px;
      font-size: 11.5px;
      color: var(--ink-soft);
    }
    .dist-item { display: inline-flex; align-items: center; gap: 5px; }
    .dist-item i { display: inline-block; width: 8px; height: 8px; border-radius: 999px; }

    /* ── 吸顶导航 ── */
    .quick-nav {
      position: sticky;
      top: 10px;
      z-index: 30;
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      background: rgba(255, 253, 250, 0.92);
      backdrop-filter: blur(10px);
      border: 1px solid var(--line);
      border-radius: 13px;
      padding: 8px 12px;
      margin-bottom: 20px;
      box-shadow: 0 6px 20px rgba(40, 26, 12, 0.06);
    }
    .quick-nav a {
      text-decoration: none;
      color: var(--ink-soft);
      font-size: 12.5px;
      font-weight: 600;
      padding: 6px 13px;
      border-radius: 9px;
      transition: background 0.15s, color 0.15s;
    }
    .quick-nav a:hover {
      background: var(--accent-soft);
      color: var(--accent-dark);
    }

    /* ── 章节卡片 ── */
    .section-card {
      background: var(--paper);
      border: 1px solid var(--line);
      border-radius: 16px;
      padding: 28px 32px;
      margin-bottom: 22px;
      box-shadow: var(--shadow-sm);
    }
    .sec-head {
      border-bottom: 1px solid var(--line-soft);
      padding-bottom: 14px;
      margin-bottom: 20px;
    }
    .sec-head-row {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 12px;
    }
    .sec-kicker {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.1em;
      color: var(--accent);
      margin-bottom: 5px;
    }
    .sec-head h2 {
      margin: 0;
      font-size: 20px;
      font-family: "Songti SC", "Noto Serif SC", Georgia, serif;
      color: var(--ink);
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .sec-count {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 12px;
      font-weight: 700;
      color: var(--accent-dark);
      background: var(--accent-soft);
      border: 1px solid #fdba74;
      border-radius: 999px;
      padding: 1px 9px;
    }

    /* ── 案情综述排版 ── */
    .prose {
      max-width: none;
      font-size: 15px;
      line-height: 1.82;
    }
    .prose h2, .prose h3, .prose h4, .prose h5 {
      color: #241911;
      margin: 22px 0 10px;
      line-height: 1.38;
      font-family: "Songti SC", "Noto Serif SC", Georgia, serif;
    }
    .prose h3 {
      padding-left: 11px;
      border-left: 3px solid var(--accent);
      font-size: 16.5px;
    }
    .prose p { margin: 0 0 13px; color: var(--ink-soft); }
    .prose ul, .prose ol { margin: 0 0 14px; padding-left: 22px; color: var(--ink-soft); }
    .prose li { margin-bottom: 6px; }
    .prose blockquote {
      margin: 14px 0;
      padding: 12px 18px;
      border-left: 3.5px solid var(--accent);
      background: var(--paper-alt);
      border-radius: 0 10px 10px 0;
      color: #44372d;
    }
    .prose code {
      background: #f3ece0;
      border: 1px solid #e5d8c5;
      border-radius: 4px;
      padding: 1px 5px;
      font-size: 12.5px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    .prose hr { border: 0; border-top: 1px solid var(--line); margin: 20px 0; }
    .table-wrap { overflow-x: auto; margin: 16px 0; border: 1px solid var(--line); border-radius: 10px; }
    table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
    th, td { border-bottom: 1px solid var(--line-soft); padding: 9px 12px; text-align: left; }
    th { background: #f6efe2; font-weight: 700; color: var(--ink); }
    tbody tr:nth-child(even) { background: #fdfaf5; }

    /* ── 链接胶囊 ── */
    .cite-pill {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 0 6px;
      margin: 0 2px;
      border-radius: 5px;
      background: #fef3c7;
      border: 1px solid rgba(217, 119, 6, 0.35);
      color: #92400e;
      font-size: 12px;
      font-weight: 600;
      text-decoration: none;
      vertical-align: baseline;
      transition: background 0.15s, border-color 0.15s;
    }
    .cite-pill:hover { background: #fde68a; border-color: #d97706; }
    .md-link {
      color: var(--teal);
      font-weight: 600;
      text-decoration: underline;
      text-underline-offset: 2px;
    }
    .ext-icon { font-size: 10px; opacity: 0.72; margin-left: 2px; }
    .tag-pill {
      display: inline-block;
      background: #f3ede3;
      color: var(--ink-soft);
      border: 1px solid var(--line);
      border-radius: 5px;
      padding: 1px 8px;
      font-size: 11.5px;
    }

    /* ── 深研方向 & 问题清单 ── */
    .lead-note {
      background: var(--paper-alt);
      border: 1px solid var(--line);
      border-radius: 11px;
      padding: 13px 16px;
      color: var(--ink-soft);
      margin: 0 0 18px;
    }
    .dir-grid { display: grid; gap: 15px; }
    .dir-card {
      border: 1px solid var(--line);
      border-left: 4px solid var(--teal);
      border-radius: 13px;
      padding: 18px 20px;
      background: #fffefb;
    }
    .dir-top, .q-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-bottom: 9px;
    }
    .dir-idx, .q-num {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11.5px;
      font-weight: 700;
      background: #efe6d7;
      color: #5b4331;
      padding: 2px 8px;
      border-radius: 6px;
    }
    .score-row { display: flex; flex-wrap: wrap; gap: 6px; margin-left: auto; }
    .score-pill {
      font-size: 11.5px;
      background: #f6f1e8;
      border: 1px solid var(--line);
      color: var(--ink-soft);
      padding: 2px 9px;
      border-radius: 999px;
      font-variant-numeric: tabular-nums;
    }
    .score-pill.total {
      margin-left: auto;
      background: var(--accent-soft);
      border-color: #fdba74;
      color: var(--accent-dark);
      font-weight: 700;
    }
    .dir-card h3, .q-card h3 { margin: 4px 0 8px; font-size: 16px; line-height: 1.45; color: var(--ink); }
    .exp-matrix-wrap { margin: 12px 0; overflow-x: auto; border: 1px solid #e4d9c7; border-radius: 10px; background: #fffdf8; }
    .exp-matrix-title { padding: 7px 11px; font-size: 11.5px; font-weight: 700; letter-spacing: 0.04em; color: #8a380c; background: #faf1e1; border-bottom: 1px solid #e4d9c7; }
    .exp-matrix { width: 100%; border-collapse: collapse; font-size: 12px; line-height: 1.5; }
    .exp-matrix th, .exp-matrix td { padding: 7px 9px; text-align: left; vertical-align: top; border-bottom: 1px solid #efe7da; }
    .exp-matrix th { background: #fbf7ef; color: #57534e; font-weight: 600; white-space: nowrap; }
    .exp-matrix tr:last-child td { border-bottom: none; }
    .exp-matrix .readout-cell { color: #166534; }
    .exp-matrix .falsify-cell { color: #991b1b; }
    .dir-why, .q-rationale { margin: 0 0 12px; color: var(--ink-soft); font-size: 14px; }
    .sub-box {
      background: var(--teal-soft);
      border: 1px solid #b5e4de;
      border-radius: 9px;
      padding: 9px 13px;
      font-size: 13.5px;
      margin-bottom: 10px;
    }
    .step-list { margin: 0 0 10px; padding-left: 20px; font-size: 13.5px; color: var(--ink-soft); }
    .step-list li { margin-bottom: 5px; }
    .dir-meta { margin: 5px 0; font-size: 13px; color: var(--ink-soft); }
    .dir-meta.risk { color: var(--accent); }
    .lit-list { list-style: none; padding: 0; margin: 10px 0 0; display: flex; flex-wrap: wrap; gap: 6px 10px; font-size: 12.5px; }

    .q-list { display: grid; gap: 14px; }
    .q-card {
      border: 1px solid var(--line);
      border-radius: 13px;
      padding: 16px 18px;
      background: #fffefb;
    }
    .q-card.is-rec {
      border-color: #f59e0b;
      background: linear-gradient(180deg, #fffdf7 0%, #fff7e6 100%);
      box-shadow: 0 4px 16px rgba(217, 119, 6, 0.08);
    }
    .rec-badge {
      background: #fef3c7;
      color: #b45309;
      border: 1px solid #f59e0b;
      font-size: 11.5px;
      font-weight: 700;
      padding: 2px 9px;
      border-radius: 999px;
    }
    .meter-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 12px;
      padding-top: 10px;
      border-top: 1px dashed var(--line);
    }
    .meter-head {
      display: flex;
      justify-content: space-between;
      font-size: 11.5px;
      color: var(--muted);
      margin-bottom: 4px;
    }
    .meter-head strong { color: var(--ink); font-variant-numeric: tabular-nums; }
    .meter-track {
      height: 5px;
      background: #ece3d5;
      border-radius: 999px;
      overflow: hidden;
    }
    .meter-fill {
      height: 100%;
      background: linear-gradient(90deg, #d97706, #9a3412);
      border-radius: 999px;
    }

    /* ── 证据墙网格 ── */
    .filter-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 18px;
    }
    .filter-pills { display: flex; flex-wrap: wrap; gap: 6px; }
    .filter-btn {
      border: 1px solid var(--line);
      background: #faf5ec;
      color: var(--ink-soft);
      border-radius: 999px;
      padding: 5px 13px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.15s;
    }
    .filter-btn:hover { border-color: var(--accent); color: var(--accent); }
    .filter-btn.active { background: var(--accent); border-color: var(--accent); color: #fff; }
    .search-input {
      border: 1px solid var(--line);
      border-radius: 999px;
      padding: 7px 14px;
      font-size: 12.5px;
      min-width: 230px;
      background: #fff;
      color: var(--ink);
      outline: none;
      transition: border-color 0.15s, box-shadow 0.15s;
    }
    .search-input:focus {
      border-color: var(--accent);
      box-shadow: 0 0 0 3px rgba(154, 52, 18, 0.1);
    }
    .ev-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
    }
    @media (min-width: 1220px) {
      .ev-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    }
    .ev-card {
      border: 1px solid var(--line);
      border-top: 3px solid var(--card-accent, var(--accent));
      border-radius: 13px;
      padding: 15px 17px;
      background: #fffefb;
      display: flex;
      flex-direction: column;
      gap: 9px;
      transition: transform 0.15s, box-shadow 0.15s;
    }
    .ev-card:hover { transform: translateY(-1px); box-shadow: 0 6px 18px rgba(48, 30, 14, 0.06); }
    .ev-card.hidden { display: none; }
    .ev-top { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .kind-badge {
      font-size: 11px;
      font-weight: 700;
      padding: 2px 9px;
      border-radius: 999px;
      border: 1px solid transparent;
    }
    .star-badge {
      font-size: 11px;
      font-weight: 700;
      color: #b45309;
      background: #fef3c7;
      padding: 2px 7px;
      border-radius: 999px;
    }
    .conf-meter {
      margin-left: auto;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      color: var(--muted);
      font-variant-numeric: tabular-nums;
    }
    .conf-meter i {
      display: inline-block;
      width: 40px;
      height: 5px;
      background: #ebe2d4;
      border-radius: 999px;
      overflow: hidden;
    }
    .conf-meter b { display: block; height: 100%; background: var(--teal); border-radius: 999px; }
    .ev-title { margin: 0; font-size: 15px; line-height: 1.42; color: var(--ink); }
    .ev-body { margin: 0; font-size: 13.5px; color: var(--ink-soft); }
    .ev-detail {
      border-top: 1px dashed var(--line);
      padding-top: 8px;
      font-size: 13px;
      color: var(--ink-soft);
    }
    .ev-detail summary {
      cursor: pointer;
      color: var(--accent);
      font-weight: 600;
      font-size: 12.5px;
      user-select: none;
    }
    .ev-detail-body {
      margin-top: 8px;
      padding: 10px 12px;
      background: var(--paper-alt);
      border-radius: 8px;
      white-space: pre-wrap;
    }
    .ev-sources { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 2px; }
    .src-primary {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      background: #e0f2fe;
      border: 1px solid #7dd3fc;
      color: #0369a1;
      font-size: 12px;
      font-weight: 600;
      padding: 2px 9px;
      border-radius: 6px;
      text-decoration: none;
    }
    .src-primary:hover { background: #bae6fd; }
    .ev-rels {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
      padding-top: 7px;
      border-top: 1px solid var(--line-soft);
    }
    .rel-chip {
      font-size: 11.5px;
      color: var(--ink-soft);
      background: #f7f2e9;
      border: 1px solid var(--line);
      border-radius: 6px;
      padding: 2px 7px;
      text-decoration: none;
    }
    .rel-chip:hover { border-color: var(--accent); color: var(--accent); }

    /* ── 学术参考文献列表（标题 + 作者 + 期刊年份 + 直达） ── */
    .ref-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 10px;
    }
    .ref-item {
      display: grid;
      grid-template-columns: 38px minmax(0, 1fr);
      gap: 12px;
      align-items: start;
      padding: 13px 15px;
      border: 1px solid var(--line-soft);
      border-radius: 12px;
      background: #fffefb;
      transition: border-color 0.15s, background 0.15s, box-shadow 0.15s;
    }
    .ref-item:hover {
      border-color: #d7c3a8;
      background: #fffaf2;
      box-shadow: 0 4px 14px rgba(56, 36, 16, 0.05);
    }
    .ref-item.hidden { display: none; }
    .ref-num {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      font-weight: 700;
      color: var(--accent-dark);
      background: var(--accent-soft);
      border: 1px solid #fed7aa;
      border-radius: 8px;
      height: 28px;
      display: flex;
      align-items: center;
      justify-content: center;
      margin-top: 2px;
    }
    .ref-main { min-width: 0; }
    .ref-title-row { margin-bottom: 4px; }
    .ref-title {
      font-size: 14.5px;
      font-weight: 700;
      line-height: 1.45;
      color: #1c1510;
      text-decoration: none;
    }
    .ref-title:hover { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
    .ref-authors {
      font-size: 12.5px;
      color: #63564b;
      line-height: 1.5;
      margin-bottom: 7px;
    }
    .ref-meta-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 8px;
      font-size: 12px;
    }
    .ref-journal {
      font-style: italic;
      color: var(--teal);
      font-weight: 600;
    }
    .ref-year {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11.5px;
      font-weight: 700;
      color: var(--ink-soft);
      background: #f2ebe0;
      padding: 1px 7px;
      border-radius: 5px;
    }
    .ref-id-pill {
      display: inline-flex;
      align-items: center;
      padding: 1px 8px;
      border-radius: 6px;
      background: #fef3c7;
      border: 1px solid rgba(217, 119, 6, 0.35);
      color: #92400e;
      font-weight: 600;
      font-size: 11.5px;
      text-decoration: none;
    }
    .ref-id-pill:hover { background: #fde68a; }
    .ref-doi-pill {
      display: inline-flex;
      align-items: center;
      padding: 1px 7px;
      border-radius: 6px;
      background: #e0f2fe;
      border: 1px solid #7dd3fc;
      color: #0369a1;
      font-weight: 600;
      font-size: 11.5px;
      text-decoration: none;
    }
    .ref-doi-pill:hover { background: #bae6fd; }
    .ref-backlink {
      font-size: 11.5px;
      color: var(--muted);
      text-decoration: none;
      padding: 1px 6px;
      border-radius: 5px;
      background: #f7f3ec;
    }
    .ref-backlink:hover { color: var(--accent); background: var(--accent-soft); }

    .topo-wrap { overflow-x: auto; }
    .svg-node { transition: opacity 0.15s; cursor: pointer; }
    .svg-node:hover { opacity: 0.82; }
    .topo-legend {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px 16px;
      margin-top: 10px;
      font-size: 11.5px;
      color: var(--ink-soft);
    }
    .topo-legend i {
      display: inline-block;
      width: 14px;
      height: 3px;
      border-radius: 2px;
      vertical-align: middle;
      margin-right: 5px;
    }
    .muted { color: var(--muted); }
    .footer {
      text-align: center;
      font-size: 12px;
      color: var(--muted);
      margin-top: 32px;
      padding-top: 16px;
      border-top: 1px solid var(--line);
    }

    @media (max-width: 780px) {
      .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .ev-grid { grid-template-columns: 1fr; }
      .meter-grid { grid-template-columns: 1fr; }
      .page { padding: 16px 12px 48px; }
      .hero, .section-card { padding: 20px 18px; }
      .ref-item { grid-template-columns: 32px minmax(0, 1fr); gap: 9px; padding: 11px 12px; }
    }
    @media print {
      body { background: #fff; font-size: 12px; }
      .no-print, .quick-nav { display: none !important; }
      .page { max-width: 100%; padding: 0; }
      .hero, .section-card { box-shadow: none; border-color: #d4cbbd; }
      .ev-grid { grid-template-columns: 1fr; }
      .ev-card, .ref-item, .q-card, .dir-card { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <main class="page">
    <header class="hero">
      <div class="hero-inner">
        <div class="hero-kicker">
          <span>SERENDIP LAB · 生物科研灵感侦探调查简报</span>
          <span class="phase-pill">${escapeHtml(session.phase === 'done' ? '已结案' : PHASE_LABEL[session.phase])}</span>
        </div>
        <h1>${escapeHtml(session.title)}</h1>
        <div class="hero-meta">生成时间：${escapeHtml(generatedAt)} · 离线单文件 HTML 报告，所有文献与数据库条目均支持点击直达原文</div>
        <div class="kpi-grid">
          <div class="kpi">
            <div class="kpi-val">${nodes.length}</div>
            <div class="kpi-lbl">证据墙卡片</div>
          </div>
          <div class="kpi">
            <div class="kpi-val">${edges.length}</div>
            <div class="kpi-lbl">逻辑关联连线</div>
          </div>
          <div class="kpi">
            <div class="kpi-val">${sortedQuestions.length}</div>
            <div class="kpi-lbl">衍生研究问题</div>
          </div>
          <div class="kpi">
            <div class="kpi-val">${allRefs.length}</div>
            <div class="kpi-lbl">可直达文献 / 数据库</div>
          </div>
        </div>
        ${
          distSegments
            ? `<div class="dist-wrap">
                <div class="dist-bar">${distSegments}</div>
                <div class="dist-legend">${distLegend}</div>
              </div>`
            : ''
        }
      </div>
    </header>

    ${navItems ? `<nav class="quick-nav no-print">${navItems}</nav>` : ''}
    ${topologySection}
    ${narrativeSection}
    ${directionsSection}
    ${questionsSection}
    ${nodesSection}
    ${refsSection}

    <footer class="footer">
      由 Serendip Lab（生物科研灵感侦探）自动整理生成 · ${escapeHtml(generatedAt)}
    </footer>
  </main>

  <script>
    (function () {
      var activeKind = 'all';
      var buttons = document.querySelectorAll('#kindFilters .filter-btn');
      var searchInput = document.getElementById('nodeSearch');
      var cards = document.querySelectorAll('#evGrid .ev-card');

      function applyFilter() {
        var q = (searchInput && searchInput.value ? searchInput.value : '').trim().toLowerCase();
        cards.forEach(function (card) {
          var matchKind = activeKind === 'all' || card.getAttribute('data-kind') === activeKind;
          var matchText = !q || (card.getAttribute('data-search') || '').indexOf(q) !== -1;
          card.classList.toggle('hidden', !(matchKind && matchText));
        });
      }

      buttons.forEach(function (btn) {
        btn.addEventListener('click', function () {
          activeKind = btn.getAttribute('data-kind') || 'all';
          buttons.forEach(function (b) { b.classList.toggle('active', b === btn); });
          applyFilter();
        });
      });

      if (searchInput) {
        searchInput.addEventListener('input', applyFilter);
      }

      var refSearch = document.getElementById('refSearch');
      var refItems = document.querySelectorAll('#refList .ref-item');
      if (refSearch) {
        refSearch.addEventListener('input', function () {
          var q = (refSearch.value || '').trim().toLowerCase();
          refItems.forEach(function (item) {
            var hit = !q || (item.getAttribute('data-search') || '').indexOf(q) !== -1;
            item.classList.toggle('hidden', !hit);
          });
        });
      }
    })();
  </script>
</body>
</html>`;
}

export function briefFilename(title: string): string {
  const safe = (title || '未命名调查')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .trim()
    .slice(0, 32);
  return `Serendip简报-${safe || '调查'}.html`;
}

export function downloadBriefHtml(title: string, html: string): void {
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = briefFilename(title);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
