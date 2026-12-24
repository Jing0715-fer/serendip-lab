// lab-export.ts — 待执行实验记录单（SOP）与组会汇报 Markdown / Marp 提纲导出
import { selectContradictionSubgraph } from './dedup';
import {
  NODE_KIND_LABEL,
  type BoardEdge,
  type BoardNode,
  type ExperimentDesignRow,
  type ExperimentVerifyStatus,
  type ResearchDirection,
  type ResearchDirections,
} from './types';

const STATUS_LABEL: Record<ExperimentVerifyStatus, string> = {
  pending: '待验证',
  running: '进行中',
  confirmed: '已证实',
  falsified: '已证伪',
};

const STATUS_CHECKBOX: Record<ExperimentVerifyStatus, string> = {
  pending: '[ ]',
  running: '[/]',
  confirmed: '[x]',
  falsified: '[-]',
};

function sanitizeFilename(title: string, fallback = 'case'): string {
  const safe = (title || fallback)
    .replace(/[\\/:*?"<>|]+/g, '_')
    .trim()
    .slice(0, 42);
  return safe || fallback;
}

function escCell(s: string): string {
  return (s || '—').replace(/\|/g, '\\|').replace(/\r?\n+/g, ' ').trim();
}

function triggerDownload(filename: string, content: string, mime = 'text/markdown;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 兼容旧案件历史方向：若未显式生成 experimentMatrix，则从关键问题与实施路线推导 */
export function resolveDirectionMatrixRows(d: ResearchDirection): ExperimentDesignRow[] {
  if (d.plan?.experimentMatrix && d.plan.experimentMatrix.length > 0) {
    return d.plan.experimentMatrix;
  }
  const qs = d.plan?.keyQuestions ?? [];
  if (!qs.length) return [];
  const methodsText = (d.plan?.methods ?? []).slice(0, 3).join(' / ') || '结合文献与实验体系设计';
  return qs.slice(0, 3).map((q, idx) => ({
    hypothesis: q,
    assay: d.plan?.approach?.[idx]?.detail || methodsText,
    controls: '阳性对照 + 阴性/载体对照 + 排除混杂因素对照',
    readout: idx === 0 && d.plan?.expectedOutcome ? d.plan.expectedOutcome : '定量功能/结构读出指标',
    falsification: d.plan?.risks || '关键指标无显著差异或被混杂对照解释即证伪',
  }));
}

export type ExperimentSopBuildResult = {
  markdown: string;
  actionableCount: number;
  totalCount: number;
  includedAllFallback: boolean;
};

/**
 * 构建「待执行实验记录单（SOP）」Markdown：
 * 默认优先导出「待验证 / 进行中」条目；若全部已结项则自动回退导出全量实验记录。
 */
export function buildExperimentSopMarkdown(opts: {
  sessionTitle: string;
  directions: ResearchDirections;
  onlyActionable?: boolean;
}): ExperimentSopBuildResult {
  const { sessionTitle, directions, onlyActionable = true } = opts;
  const nowStr = new Date().toLocaleString('zh-CN', { hour12: false });

  const counts: Record<ExperimentVerifyStatus, number> = {
    pending: 0,
    running: 0,
    confirmed: 0,
    falsified: 0,
  };

  const allEntries: { dirIndex: number; dir: ResearchDirection; rowIndex: number; row: ExperimentDesignRow; status: ExperimentVerifyStatus }[] = [];
  directions.directions.forEach((dir, dirIndex) => {
    const rows = resolveDirectionMatrixRows(dir);
    rows.forEach((row, rowIndex) => {
      const status: ExperimentVerifyStatus = row.verifyStatus ?? 'pending';
      counts[status] += 1;
      allEntries.push({ dirIndex, dir, rowIndex, row, status });
    });
  });

  const actionable = allEntries.filter((e) => e.status === 'pending' || e.status === 'running');
  const includedAllFallback = onlyActionable && actionable.length === 0 && allEntries.length > 0;
  const targetEntries = onlyActionable && actionable.length > 0 ? actionable : allEntries;

  const lines: string[] = [];
  lines.push(`# 实验验证执行记录单（SOP）— ${sessionTitle}`);
  lines.push('');
  lines.push(`> 导出时间：${nowStr} | 来源：Serendip Lab 深研方向`);
  lines.push(
    `> 总计 ${allEntries.length} 项实验：待验证 **${counts.pending}** · 进行中 **${counts.running}** · 已证实 **${counts.confirmed}** · 已证伪 **${counts.falsified}**`
  );
  if (onlyActionable && !includedAllFallback) {
    lines.push(`> 筛选范围：仅包含 **待验证 / 进行中** 实验（共 ${targetEntries.length} 项）`);
  } else if (includedAllFallback) {
    lines.push(`> 注：当前所有实验均已标记为已证实/已证伪，已自动导出全部 ${targetEntries.length} 项归档记录。`);
  }
  lines.push('');

  // 一、总览勾选清单
  lines.push('## 一、实验执行勾选清单');
  lines.push('');
  if (targetEntries.length === 0) {
    lines.push('- 暂无实验设计矩阵条目，请先在深研方向页提炼方向。');
  } else {
    targetEntries.forEach((e) => {
      const code = `D${e.dirIndex + 1}-E${e.rowIndex + 1}`;
      lines.push(
        `- ${STATUS_CHECKBOX[e.status]} **${code}**（${STATUS_LABEL[e.status]}）${e.row.hypothesis} — *${e.dir.title}*`
      );
    });
  }
  lines.push('');

  // 二、分方向详细 SOP 卡片
  lines.push('## 二、分方向实验方案与记录栏');
  lines.push('');

  const byDir = new Map<number, typeof targetEntries>();
  for (const e of targetEntries) {
    const arr = byDir.get(e.dirIndex);
    if (arr) arr.push(e);
    else byDir.set(e.dirIndex, [e]);
  }

  for (const [dirIndex, entries] of byDir.entries()) {
    const d = entries[0].dir;
    lines.push(`### 方向 ${dirIndex + 1}：${d.title}`);
    lines.push('');
    lines.push(
      `- **评估维度**：新颖 ${d.scores.novelty}/5 · 可行 ${d.scores.feasibility}/5 · 影响 ${d.scores.impact}/5`
    );
    if (d.plan?.objective) lines.push(`- **研究目标**：${d.plan.objective}`);
    if (d.plan?.methods?.length) lines.push(`- **主要方法与资源**：${d.plan.methods.join('、')}`);
    if (d.plan?.risks) lines.push(`- **风险与对策**：${d.plan.risks}`);
    lines.push('');

    for (const item of entries) {
      const code = `D${item.dirIndex + 1}-E${item.rowIndex + 1}`;
      lines.push(`#### ${code}｜${item.row.hypothesis}`);
      lines.push('');
      lines.push(`- **当前状态**：${STATUS_CHECKBOX[item.status]} ${STATUS_LABEL[item.status]}`);
      lines.push(`- **实验体系与处理**：${item.row.assay}`);
      lines.push(`- **核心对照设计**：${item.row.controls}`);
      lines.push(`- **定量读出指标**：${item.row.readout}`);
      lines.push(`- **证伪判据 / 止损线**：${item.row.falsification}`);
      if (item.row.resultNote) {
        lines.push(`- **已有实测备注**：${item.row.resultNote}`);
      }
      lines.push('');
      lines.push('| 执行日期 | 批次 / 样本量 | 关键实测读出 | 对照质控结果 | 判定（证实/证伪/复测） |');
      lines.push('|---|---|---|---|---|');
      lines.push('|  |  |  |  |  |');
      lines.push('');
    }

    if (d.literature?.length) {
      lines.push('**关联参考文献**：');
      for (const l of d.literature) {
        lines.push(`- \`${l.ref}\`${l.note ? ` — ${l.note}` : ''}`);
      }
      lines.push('');
    }
  }

  return {
    markdown: lines.join('\n'),
    actionableCount: actionable.length,
    totalCount: allEntries.length,
    includedAllFallback,
  };
}

export function downloadExperimentSopMarkdown(opts: {
  sessionTitle: string;
  directions: ResearchDirections;
  onlyActionable?: boolean;
}): ExperimentSopBuildResult {
  const res = buildExperimentSopMarkdown(opts);
  const safe = sanitizeFilename(opts.sessionTitle);
  triggerDownload(`Serendip实验SOP-${safe}.md`, res.markdown);
  return res;
}

/** 提取文本中的 PDB / EMDB / AlphaFold / UniProt 结构标识符 */
function extractStructureRefs(node: BoardNode): string[] {
  const text = `${node.title} ${node.sourceRef ?? ''} ${node.content} ${node.tags.join(' ')}`;
  const found = new Set<string>();
  const patterns: [RegExp, (m: RegExpExecArray) => string][] = [
    [/\bPDB[:\s#-]*([0-9][A-Za-z0-9]{3})\b/gi, (m) => `PDB:${m[1].toUpperCase()}`],
    [/\bEMD-(\d{4,6})\b/gi, (m) => `EMD-${m[1]}`],
    [/\bAF-([A-Z0-9]{6,10})-F\d+\b/gi, (m) => `AF-${m[1].toUpperCase()}`],
    [/\bUniProt[:\s#-]*([OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9](?:[A-Z][A-Z0-9]{2}[0-9]){1,2})\b/gi, (m) => `UniProt:${m[1].toUpperCase()}`],
  ];
  for (const [re, fmt] of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      found.add(fmt(m));
    }
  }
  return Array.from(found);
}

/** 从叙事 Markdown 提取前若干核心要点，适配幻灯片阅读密度 */
function extractNarrativeHighlights(narrative: string, maxItems = 5): string[] {
  if (!narrative?.trim()) return [];
  const lines = narrative
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#') && !l.startsWith('```') && !l.startsWith('|') && !/^[-*]{3,}$/.test(l));

  const bullets: string[] = [];
  for (const l of lines) {
    const clean = l.replace(/^[-*•\d.)\s]+/, '').trim();
    if (clean.length < 12) continue;
    bullets.push(clean.length > 140 ? `${clean.slice(0, 138)}…` : clean);
    if (bullets.length >= maxItems) break;
  }
  return bullets;
}

/**
 * 构建「组会汇报 Markdown / Marp 提纲」：
 * 带标准 Marp frontmatter（可直接用 Marp CLI / VS Code Marp 渲染成 16:9 PPT/PDF），同时纯 Markdown 可直接阅读。
 */
export function buildLabMeetingMarpMarkdown(opts: {
  sessionTitle: string;
  nodes: BoardNode[];
  edges: BoardEdge[];
  narrative: string;
  directions: ResearchDirections | null;
}): string {
  const { sessionTitle, nodes, edges, narrative, directions } = opts;
  const dateStr = new Date().toLocaleDateString('zh-CN');
  const conflicts = selectContradictionSubgraph(nodes, edges);

  const questions = nodes.filter((n) => n.kind === 'question');
  const hypotheses = nodes
    .filter((n) => n.kind === 'hypothesis' || n.kind === 'insight')
    .sort((a, b) => Number(Boolean(b.starred)) - Number(Boolean(a.starred)) || (b.confidence ?? 0) - (a.confidence ?? 0));
  const evidences = nodes
    .filter((n) => n.kind === 'evidence' || n.kind === 'source')
    .sort((a, b) => Number(Boolean(b.starred)) - Number(Boolean(a.starred)) || (b.confidence ?? 0) - (a.confidence ?? 0));
  const gaps = nodes.filter((n) => n.kind === 'gap');

  const structureCards = nodes
    .map((n) => ({ node: n, refs: extractStructureRefs(n) }))
    .filter((x) => x.refs.length > 0)
    .slice(0, 6);

  const supportCounts = new Map<string, number>();
  const contradictCounts = new Map<string, number>();
  for (const e of edges) {
    if (e.relation === 'supports') supportCounts.set(e.target, (supportCounts.get(e.target) ?? 0) + 1);
    if (e.relation === 'contradicts') {
      contradictCounts.set(e.target, (contradictCounts.get(e.target) ?? 0) + 1);
      contradictCounts.set(e.source, (contradictCounts.get(e.source) ?? 0) + 1);
    }
  }

  const slides: string[] = [];

  // Marp Frontmatter + 封面页
  slides.push(
    [
      '---',
      'marp: true',
      'theme: default',
      'paginate: true',
      'size: 16:9',
      '---',
      '',
      `# ${sessionTitle}`,
      '',
      '### Serendip Lab 科研调研组会汇报',
      '',
      `- 汇报日期：${dateStr}`,
      `- 证据图谱规模：**${nodes.length}** 张证据卡片 · **${edges.length}** 条关系边 · **${conflicts.clusters.length}** 组矛盾争议簇`,
      directions ? `- 深研方向：**${directions.directions.length}** 个候选课题与可执行实验矩阵` : '- 深研方向：待提炼',
    ].join('\n')
  );

  // Slide 2: 核心问题与阶段性结论
  const narrativeBullets = extractNarrativeHighlights(narrative, 4);
  const slide2: string[] = ['## 1. 核心科学问题与当前结论', ''];
  if (questions.length > 0) {
    slide2.push('**核心研究问题**');
    for (const q of questions.slice(0, 4)) {
      slide2.push(`- ${q.title}`);
    }
    slide2.push('');
  }
  if (narrativeBullets.length > 0) {
    slide2.push('**核心结论摘要**');
    for (const b of narrativeBullets) {
      slide2.push(`- ${b}`);
    }
  } else if (hypotheses.length > 0) {
    slide2.push('**主要假说与洞见**');
    for (const h of hypotheses.slice(0, 4)) {
      slide2.push(`- **${h.title}**：${h.content.slice(0, 90)}${h.content.length > 90 ? '…' : ''}`);
    }
  }
  slides.push(slide2.join('\n'));

  // Slide 3: 核心假说与证据强度
  if (hypotheses.length > 0) {
    const slide3: string[] = [
      '## 2. 核心假说与证据支撑强度',
      '',
      '| 类型 | 核心假说 / 洞见 | 置信度 | 支持/反驳边 | 核心摘要 |',
      '|---|---|---|---|---|',
    ];
    for (const h of hypotheses.slice(0, 6)) {
      const conf = h.confidence != null ? `${Math.round(h.confidence * 100)}%` : '—';
      const sup = supportCounts.get(h.id) ?? 0;
      const con = contradictCounts.get(h.id) ?? 0;
      slide3.push(
        `| ${NODE_KIND_LABEL[h.kind]} | ${escCell(h.title)} | ${conf} | +${sup} / -${con} | ${escCell(h.content.slice(0, 72))} |`
      );
    }
    slides.push(slide3.join('\n'));
  }

  // Slide 4: 关键一手证据与结构信息
  if (evidences.length > 0) {
    const slide4: string[] = ['## 3. 关键一手证据与结构数据', ''];
    for (const ev of evidences.slice(0, 5)) {
      const ref = ev.sourceRef ? ` \`${ev.sourceRef}\`` : '';
      const star = ev.starred ? '★ ' : '';
      slide4.push(`- ${star}**${ev.title}**${ref}：${ev.content.slice(0, 95)}${ev.content.length > 95 ? '…' : ''}`);
    }
    if (structureCards.length > 0) {
      slide4.push('');
      slide4.push('**关联三维结构 / 蛋白标识**');
      for (const sc of structureCards.slice(0, 4)) {
        slide4.push(`- ${sc.refs.map((r) => `\`${r}\``).join(' ')} — ${sc.node.title}`);
      }
    }
    slides.push(slide4.join('\n'));
  }

  // Slide 5: 矛盾争议与待解缺口
  if (conflicts.clusters.length > 0 || gaps.length > 0) {
    const slide5: string[] = ['## 4. 矛盾争议焦点与认知缺口', ''];
    if (conflicts.clusters.length > 0) {
      slide5.push(`**核心矛盾簇（共 ${conflicts.clusters.length} 组 / ${conflicts.contradictEdgeCount} 条反驳线索）**`);
      conflicts.clusters.slice(0, 4).forEach((c, i) => {
        slide5.push(`- **冲突 #${i + 1} · ${c.title}**：涉及 ${c.coreIds.length} 张核心争议卡、${c.contradictEdges} 条反驳边`);
      });
      slide5.push('');
    }
    if (gaps.length > 0) {
      slide5.push('**待补齐的关键缺口**');
      for (const g of gaps.slice(0, 4)) {
        slide5.push(`- **${g.title}**：${g.content.slice(0, 85)}${g.content.length > 85 ? '…' : ''}`);
      }
    }
    slides.push(slide5.join('\n'));
  }

  // Slide 6 & 7: 深研方向与下一步实验计划
  if (directions && directions.directions.length > 0) {
    const slide6: string[] = [
      '## 5. 候选深研方向评估',
      '',
      '| # | 深研方向 | 新颖 | 可行 | 影响 | 核心研究目标 |',
      '|---|---|---|---|---|---|',
    ];
    directions.directions.forEach((d, i) => {
      slide6.push(
        `| ${i + 1} | ${escCell(d.title)} | ${d.scores.novelty}/5 | ${d.scores.feasibility}/5 | ${d.scores.impact}/5 | ${escCell(d.plan?.objective || d.why).slice(0, 68)} |`
      );
    });
    slides.push(slide6.join('\n'));

    const allMatrix: { dirIdx: number; row: ExperimentDesignRow }[] = [];
    directions.directions.forEach((d, i) => {
      for (const row of resolveDirectionMatrixRows(d)) {
        allMatrix.push({ dirIdx: i + 1, row });
      }
    });
    const priorityMatrix = allMatrix.filter((x) => {
      const st = x.row.verifyStatus ?? 'pending';
      return st === 'running' || st === 'pending';
    });
    const shownMatrix = (priorityMatrix.length > 0 ? priorityMatrix : allMatrix).slice(0, 6);

    if (shownMatrix.length > 0) {
      const slide7: string[] = [
        '## 6. 下一步实验验证计划（可执行矩阵）',
        '',
        '| 方向 | 状态 | 待验证假说 | 核心对照 | 证伪判据 / 止损线 |',
        '|---|---|---|---|---|',
      ];
      for (const item of shownMatrix) {
        const st = STATUS_LABEL[item.row.verifyStatus ?? 'pending'];
        slide7.push(
          `| D${item.dirIdx} | ${st} | ${escCell(item.row.hypothesis).slice(0, 46)} | ${escCell(item.row.controls).slice(0, 42)} | ${escCell(item.row.falsification).slice(0, 46)} |`
        );
      }
      slides.push(slide7.join('\n'));
    }
  }

  // Slide 8: 核心参考文献
  const refSet = new Map<string, string>();
  for (const n of nodes) {
    if (n.sourceRef?.trim() && !refSet.has(n.sourceRef.trim())) {
      refSet.set(n.sourceRef.trim(), n.title);
    }
  }
  for (const d of directions?.directions ?? []) {
    for (const l of d.literature ?? []) {
      if (l.ref?.trim() && !refSet.has(l.ref.trim())) {
        refSet.set(l.ref.trim(), l.note || d.title);
      }
    }
  }
  if (refSet.size > 0) {
    const slide8: string[] = ['## 7. 核心参考文献与数据源', ''];
    for (const [ref, note] of Array.from(refSet.entries()).slice(0, 12)) {
      slide8.push(`- \`${ref}\` — ${note.slice(0, 72)}`);
    }
    slides.push(slide8.join('\n'));
  }

  return slides.join('\n\n---\n\n') + '\n';
}

export function downloadLabMeetingMarpMarkdown(opts: {
  sessionTitle: string;
  nodes: BoardNode[];
  edges: BoardEdge[];
  narrative: string;
  directions: ResearchDirections | null;
}): void {
  const md = buildLabMeetingMarpMarkdown(opts);
  const safe = sanitizeFilename(opts.sessionTitle);
  triggerDownload(`Serendip组会汇报-${safe}.marp.md`, md);
}
