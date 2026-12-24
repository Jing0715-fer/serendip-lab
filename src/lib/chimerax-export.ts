/**
 * ChimeraX (.cxc) 场景脚本生成器与残基位点提取工具
 *
 * 将证据墙中的 PDB / EMDB / AlphaFold 结构条目以及文本中提及的关键残基突变/位点
 * 转化为可直接在 UCSF ChimeraX 中一键打开、着重高亮并标注的 `.cxc` 脚本。
 */

export interface ExtractedResidueSite {
  /** 标准化展示标签，如 "G22S"、"D528N"、"Asp528" */
  label: string;
  /** 残基序号（用于 ChimeraX 选区 `:<resNum>`） */
  resNum: number;
  /** 野生型氨基酸（单字母或三字母） */
  wildType?: string;
  /** 突变型氨基酸（单字母） */
  mutant?: string;
}

export interface ChimeraXExportTarget {
  type: 'pdb' | 'emdb' | 'alphafold';
  id: string;
  label?: string;
  title?: string;
  linkedIds?: string[];
  /** 已提取或手动指定的残基/突变标签列表，如 ["G22S", "D528N", "Glu528"] */
  residues?: string[];
  /** 来源卡片标题，用于脚本注释 */
  noteTitle?: string;
}

const THREE_LETTER_AA = new Set([
  'Ala', 'Arg', 'Asn', 'Asp', 'Cys',
  'Gln', 'Glu', 'Gly', 'His', 'Ile',
  'Leu', 'Lys', 'Met', 'Phe', 'Pro',
  'Ser', 'Thr', 'Trp', 'Tyr', 'Val',
]);

// 常见科研缩写/型号黑名单（避免把 H2O / M13 / S100 / T4 等误识别为点突变）
const RESIDUE_FALSE_POSITIVES = new Set([
  'H2O', 'D2O', 'CO2', 'O2', 'N2', 'P2X', 'P2Y', 'G2M', 'S1P', 'C5A',
  'T1D', 'T2D', 'F18', 'C14', 'P32', 'S35', 'I125', 'M13', 'T7', 'A20',
  'V1A', 'V1B', 'K10', 'K20', 'G12V', // 保留常见真实突变不放黑名单，这里仅放明确非残基缩写
]);
// 移除 G12V（KRAS G12V 是经典真实点突变）
RESIDUE_FALSE_POSITIVES.delete('G12V');

/**
 * 从生物医学文本中提取残基点突变与位点（如 G22S, D528N, R528H, Asp528, Glu528, residue 528）
 */
export function extractResidueSites(text: string): ExtractedResidueSite[] {
  if (!text) return [];
  const results: ExtractedResidueSite[] = [];
  const seenLabels = new Set<string>();

  // 1. 单字母点突变格式：如 G22S, D528N, K412A, E528Q（2~4 位数字，排除常见假阳性）
  const pointMutationRegex = /\b([ACDEFGHIKLMNPQRSTVWY])(\d{2,4})([ACDEFGHIKLMNPQRSTVWY])\b/g;
  for (const match of text.matchAll(pointMutationRegex)) {
    const wt = match[1];
    const numStr = match[2];
    const mut = match[3];
    const label = `${wt}${numStr}${mut}`;
    const resNum = Number.parseInt(numStr, 10);
    if (!Number.isFinite(resNum) || resNum < 1 || resNum > 9999) continue;
    if (wt === mut) continue; // 非突变（如 A10A 多为同义或编号）
    if (RESIDUE_FALSE_POSITIVES.has(label.toUpperCase())) continue;
    if (seenLabels.has(label)) continue;
    seenLabels.add(label);
    results.push({ label, resNum, wildType: wt, mutant: mut });
  }

  // 2. 三字母氨基酸+位点格式：如 Asp528, Glu528, Gly22, Lys412（可选突变后缀如 Asp528Asn）
  const threeLetterRegex = /\b(Ala|Arg|Asn|Asp|Cys|Gln|Glu|Gly|His|Ile|Leu|Lys|Met|Phe|Pro|Ser|Thr|Trp|Tyr|Val)[- ]?(\d{1,4})(?:(Ala|Arg|Asn|Asp|Cys|Gln|Glu|Gly|His|Ile|Leu|Lys|Met|Phe|Pro|Ser|Thr|Trp|Tyr|Val))?\b/g;
  for (const match of text.matchAll(threeLetterRegex)) {
    const wt = match[1];
    const numStr = match[2];
    const mut = match[3];
    if (!THREE_LETTER_AA.has(wt)) continue;
    const resNum = Number.parseInt(numStr, 10);
    if (!Number.isFinite(resNum) || resNum < 1 || resNum > 9999) continue;
    const label = mut ? `${wt}${numStr}${mut}` : `${wt}${numStr}`;
    if (seenLabels.has(label)) continue;
    seenLabels.add(label);
    results.push({ label, resNum, wildType: wt, mutant: mut });
  }

  // 3. 明确 "residue(s) 528" / "site 528" / "残基 528" 格式
  const explicitSiteRegex = /(?:residues?|sites?|position|残基|位点)\s*#?(\d{1,4})\b/gi;
  for (const match of text.matchAll(explicitSiteRegex)) {
    const numStr = match[1];
    const resNum = Number.parseInt(numStr, 10);
    if (!Number.isFinite(resNum) || resNum < 1 || resNum > 9999) continue;
    if (results.some((r) => r.resNum === resNum)) continue;
    const label = `Res${numStr}`;
    if (seenLabels.has(label)) continue;
    seenLabels.add(label);
    results.push({ label, resNum });
  }

  return results.slice(0, 16);
}

/**
 * 将残基字符串列表（如 ["G22S", "D528N", "Glu528"]）解析为去重后的结构化位点
 */
export function parseResidueLabels(residues?: string[]): ExtractedResidueSite[] {
  if (!residues?.length) return [];
  return extractResidueSites(residues.join(' '));
}

/**
 * 生成可直接拖入或 `open` 于 UCSF ChimeraX 的 `.cxc` 命令脚本
 */
export function buildChimeraXScript(target: ChimeraXExportTarget): string {
  const cleanId = target.id.trim();
  const lines: string[] = [
    `# Serendip Lab — ChimeraX Quick-Inspect Script`,
    `# Target: ${target.label || `${target.type.toUpperCase()} ${cleanId}`}`,
  ];

  if (target.title) {
    lines.push(`# Title: ${target.title.replace(/\r?\n/g, ' ').slice(0, 140)}`);
  }
  if (target.noteTitle) {
    lines.push(`# Evidence Note: ${target.noteTitle.replace(/\r?\n/g, ' ').slice(0, 120)}`);
  }
  if (target.linkedIds?.length) {
    lines.push(`# Linked IDs: ${target.linkedIds.join(', ')}`);
  }

  lines.push(
    '',
    '# 1. Scene reset & publication-friendly lighting',
    'close all',
    'set bgColor white',
    'lighting soft',
    'graphics silhouettes true',
    '',
    '# 2. Fetch primary structure / map',
  );

  if (target.type === 'pdb') {
    lines.push(`open ${cleanId.toUpperCase()}`);
    lines.push('hide atoms');
    lines.push('show cartoons');
    lines.push('color bychain');
    lines.push('show ligand');
    lines.push('style ligand stick');
    lines.push('color ligand byhetero');
  } else if (target.type === 'emdb') {
    const numericId = cleanId.replace(/^EMD-/i, '');
    lines.push(`open emdb:${numericId}`);
    lines.push('volume #1 style surface level 0.05 transparency 0.35 color #6baed6');
    // 若关联了拟合 PDB 坐标，自动同时拉取并叠加显示
    const linkedPdb = target.linkedIds?.find((x) => /^PDB:/i.test(x) || /^[1-9][A-Z0-9]{3}$/i.test(x));
    if (linkedPdb) {
      const pdbCode = linkedPdb.replace(/^PDB:/i, '').toUpperCase();
      lines.push(`open ${pdbCode}`);
      lines.push('show #2 cartoons');
      lines.push('color #2 bychain');
    }
  } else {
    // AlphaFold DB
    lines.push(`open ${cleanId.toUpperCase()} from alphafold`);
    lines.push('hide atoms');
    lines.push('show cartoons');
    lines.push('color bfactor palette alphafold');
  }

  const parsedSites = parseResidueLabels(target.residues);
  if (parsedSites.length > 0) {
    const resSpec = parsedSites.map((s) => `:${s.resNum}`).join(',');
    lines.push(
      '',
      `# 3. Highlight & label key residues/mutations (${parsedSites.map((s) => s.label).join(', ')})`,
      `select ${resSpec}`,
      'show sel atoms',
      'style sel stick',
      'color sel #d92d20',
      'color sel byhetero',
      'label sel residues height 1.2 bgColor white',
      'view sel pad 0.25',
    );
  } else {
    lines.push(
      '',
      '# 3. Center view on loaded structure',
      'view',
    );
  }

  lines.push('');
  return lines.join('\n');
}

/**
 * 浏览器端触发 `.cxc` 文件下载
 */
export function downloadChimeraXScript(target: ChimeraXExportTarget): void {
  const script = buildChimeraXScript(target);
  const safeId = target.id.replace(/[^A-Za-z0-9_-]/g, '_');
  const filename = `serendip_${target.type}_${safeId}.cxc`;
  const blob = new Blob([script], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
