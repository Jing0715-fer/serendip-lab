// citation.ts — 引用标识 → 可点击原文链接的解析器（支持单条解析 + 正文行内提取 + Markdown 自动链接）
// 支持：PMID / PubMed / PMC / DOI / UniProt / PDB / EMDB / ChEMBL / OpenAlex / NCBI Gene / arXiv / EuropePMC / ClinicalTrials (NCT)

const EMDB_ENTRY_BASE = 'https://www.ebi.ac.uk/emdb';
const CHEMBL_CARD_BASE = 'https://www.ebi.ac.uk/chembl/compound_report_card';

export type CitationItem = {
  label: string;
  url: string;
};

export type CitationToken =
  | { type: 'text'; text: string }
  | { type: 'link'; text: string; url: string };

export function resolveCitationUrl(
  sourceRef: string | null | undefined,
  sourceUrl?: string | null | undefined
): string | null {
  if (sourceUrl && /^https?:\/\//i.test(sourceUrl)) return sourceUrl;
  if (!sourceRef) return null;
  const s = sourceRef.trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;

  let m: RegExpMatchArray | null;

  // PMID: 123456 / PMID 123456 / PubMed: 123456
  m = s.match(/(?:PMID|PubMed)[:\s#]*(\d{4,9})\b/i);
  if (m) return `https://pubmed.ncbi.nlm.nih.gov/${m[1]}/`;

  // PMC123456 / PMC: 123456
  m = s.match(/\bPMC[:\s]*(\d{4,9})\b/i);
  if (m) return `https://pmc.ncbi.nlm.nih.gov/articles/PMC${m[1]}/`;

  // DOI: 10.xxxx/yyy
  m =
    s.match(/\b(10\.\d{4,9}\/[^\s"'<>)\]}、，。；]+)[.,;]?\s*$/i) ??
    s.match(/\b(10\.\d{4,9}\/[^\s"'<>)\]}、，。；]+)/i);
  if (m) return `https://doi.org/${m[1].replace(/[.,;]+$/, '')}`;

  // UniProt: P04406 / Q8TDI8
  m = s.match(/UniProt(?:KB)?[:\s]*([OPQ]\d[A-Z0-9]{3}\d|[A-NR-Z]\d[A-Z][A-Z0-9]{2}\d|[A-NR-Z]\d\d[A-Z0-9]{2}\d)\b/i);
  if (m) return `https://www.uniprot.org/uniprotkb/${m[1].toUpperCase()}`;

  // PDB: 1ABC / PDB 7USW
  m = s.match(/\bPDB[:\s]*([0-9][0-9A-Za-z]{3})\b/i);
  if (m) return `https://www.rcsb.org/structure/${m[1].toUpperCase()}`;

  // ClinicalTrials: NCT01234567
  m = s.match(/\b(NCT\d{8})\b/i);
  if (m) return `https://clinicaltrials.gov/study/${m[1].toUpperCase()}`;

  // EMDB: EMD-12345 / EMDB:12345
  m = s.match(/\b(?:EMD[-:\s]?|EMDB[:\s#]?)(\d{4,6})\b/i);
  if (m) return `${EMDB_ENTRY_BASE}/EMD-${m[1]}`;

  // ChEMBL: CHEMBL25 / ChEMBL:25
  m = s.match(/\bCHEMBL[:\s#]?(\d{1,10})\b/i);
  if (m) return `${CHEMBL_CARD_BASE}/CHEMBL${m[1]}/`;

  // OpenAlex: W1234567890
  m = s.match(/(?:OpenAlex[:\s]*)?\b(W\d{6,14})\b/);
  if (m) return `https://openalex.org/works/${m[1]}`;

  // NCBI Gene: Gene: 5450
  m = s.match(/(?:GeneID|NCBI Gene|Gene)[:\s]*(\d{2,10})\b/i);
  if (m) return `https://www.ncbi.nlm.nih.gov/gene/${m[1]}`;

  // arXiv: 2401.12345
  m = s.match(/\barXiv[:\s]*([\d.]{5,12}|[a-z-]+\/\d{7})/i);
  if (m) return `https://arxiv.org/abs/${m[1]}`;

  // Europe PMC ID: 12345 / EPMC: 12345
  m = s.match(/(?:EuropePMC|EPMC)[:\s]*(\d{4,9})\b/i);
  if (m) return `https://europepmc.org/article/MED/${m[1]}`;

  return null;
}

/** 引用徽章的短文本：截断到适合一行的长度 */
export function citationLabel(sourceRef: string): string {
  const s = sourceRef.trim();
  return s.length > 44 ? `${s.slice(0, 42)}…` : s;
}

/**
 * 行内引用匹配正则（按优先级依次匹配 URL / PMID / PMC / DOI / UniProt / PDB / EMDB / ChEMBL / arXiv / NCT / EuropePMC）
 */
const INLINE_CITATION_RE =
  /(https?:\/\/[^\s"'<>)\]}、，。；]+|\b(?:PMID|PubMed)[:\s#]*\d{4,9}\b|\bPMC[:\s]*\d{4,9}\b|\b(?:doi[:\s]*)?10\.\d{4,9}\/[^\s"'<>)\]}、，。；]+|\bUniProt(?:KB)?[:\s]*(?:[OPQ]\d[A-Z0-9]{3}\d|[A-NR-Z]\d[A-Z0-9]{3}\d)\b|\bPDB[:\s]*[0-9][0-9A-Za-z]{3}\b|\b(?:EMD-\d{4,6}|EMDB[:\s#]*\d{4,6})\b|\bCHEMBL[:\s#]*\d{1,10}\b|\barXiv[:\s]*(?:[\d.]{5,12}|[a-z-]+\/\d{7})\b|\bNCT\d{8}\b|\b(?:EuropePMC|EPMC)[:\s]*\d{4,9}\b)/gi;

function trimTrailingPunct(raw: string): { core: string; trail: string } {
  const m = raw.match(/^(.*?)([.,;:!?）)】》]*)$/);
  if (!m) return { core: raw, trail: '' };
  return { core: m[1], trail: m[2] };
}

/** 将纯文本切分为普通文本与可点击引用链接 token */
export function tokenizeCitations(text: string): CitationToken[] {
  if (!text) return [];
  const tokens: CitationToken[] = [];
  const re = new RegExp(INLINE_CITATION_RE.source, 'gi');
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = re.exec(text)) !== null) {
    const start = match.index;
    const raw = match[0];
    const { core, trail } = trimTrailingPunct(raw);
    const url = resolveCitationUrl(core);

    if (!url) continue;
    if (start > lastIndex) {
      tokens.push({ type: 'text', text: text.slice(lastIndex, start) });
    }
    tokens.push({ type: 'link', text: core, url });
    if (trail) {
      tokens.push({ type: 'text', text: trail });
    }
    lastIndex = start + raw.length;
  }

  if (lastIndex < text.length) {
    tokens.push({ type: 'text', text: text.slice(lastIndex) });
  }
  return tokens;
}

/** 从一段文本中提取去重后的全部可点击引用（用于卡片底部「文内引用直达」） */
export function extractInlineCitations(text: string, excludeUrl?: string | null): CitationItem[] {
  if (!text) return [];
  const seen = new Set<string>();
  if (excludeUrl) seen.add(excludeUrl);
  const items: CitationItem[] = [];

  for (const tok of tokenizeCitations(text)) {
    if (tok.type !== 'link') continue;
    if (seen.has(tok.url)) continue;
    seen.add(tok.url);
    items.push({
      label: tok.text.length > 36 ? `${tok.text.slice(0, 34)}…` : tok.text,
      url: tok.url,
    });
  }
  return items;
}

/**
 * 将 Markdown 正文里裸露的 PMID / PMC / DOI / UniProt / PDB / arXiv / NCT 转为标准 Markdown 链接，
 * 跳过已有 [text](url) 链接和行内代码 `...`。
 */
export function linkifyMarkdownCitations(md: string): string {
  if (!md) return md;
  // 按已有 Markdown 链接或行内代码块分段，只对普通文本段执行自动链接
  const segments = md.split(/(`[^`]+`|\[[^\]]+\]\([^)]+\))/g);
  return segments
    .map((seg, idx) => {
      // 奇数段为保留的代码块或已有链接
      if (idx % 2 === 1) return seg;
      return tokenizeCitations(seg)
        .map((t) => (t.type === 'link' ? `[${t.text}](${t.url})` : t.text))
        .join('');
    })
    .join('');
}
