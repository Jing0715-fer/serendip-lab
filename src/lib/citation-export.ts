// citation-export.ts — 将已解析的文献列表导出为 EndNote (.ris) 或 BibTeX (.bib)
import type { BriefCitationMeta } from './brief-html';

function safeBaseName(title: string): string {
  const safe = (title || 'Serendip')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .trim()
    .slice(0, 32);
  return `Serendip参考文献-${safe || '调查'}`;
}

function splitAuthors(authors?: string): string[] {
  if (!authors) return [];
  return authors
    .replace(/,?\s*et al\.?$/i, '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => Boolean(s) && !/^Organism:/i.test(s));
}

function buildBibKey(meta: BriefCitationMeta, idx: number): string {
  const firstAuthor = splitAuthors(meta.authors)[0] ?? 'ref';
  const surname = firstAuthor
    .split(/\s+/)[0]
    .replace(/[^A-Za-z0-9]/g, '')
    .toLowerCase() || 'ref';
  const year = meta.year || 'nd';
  const suffix = meta.idType === 'pmid' ? `pmid${meta.idValue}` : `r${idx + 1}`;
  return `${surname}${year}_${suffix}`;
}

function escapeBib(s: string): string {
  return s.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
}

export function buildRisContent(
  urls: string[],
  metaMap: Record<string, BriefCitationMeta>
): string {
  const blocks: string[] = [];

  for (const url of urls) {
    const m = metaMap[url];
    const lines: string[] = [];
    const isDb = m?.idType === 'pdb' || m?.idType === 'uniprot';
    lines.push(`TY  - ${isDb ? 'DATA' : 'JOUR'}`);
    lines.push(`TI  - ${m?.title || m?.idValue || url}`);
    for (const au of splitAuthors(m?.authors)) {
      lines.push(`AU  - ${au}`);
    }
    if (m?.journal) lines.push(`JO  - ${m.journal}`);
    if (m?.year) lines.push(`PY  - ${m.year}`);
    if (m?.doi) lines.push(`DO  - ${m.doi}`);
    if (m?.idType === 'pmid') lines.push(`AN  - PMID:${m.idValue}`);
    if (m?.idType === 'pmc') lines.push(`AN  - ${m.idValue}`);
    lines.push(`UR  - ${url}`);
    lines.push('ER  - ');
    blocks.push(lines.join('\r\n'));
  }

  return blocks.join('\r\n\r\n') + '\r\n';
}

export function buildBibtexContent(
  urls: string[],
  metaMap: Record<string, BriefCitationMeta>
): string {
  const entries: string[] = [];

  urls.forEach((url, idx) => {
    const m = metaMap[url];
    const isDb = m?.idType === 'pdb' || m?.idType === 'uniprot';
    const entryType = isDb ? 'misc' : 'article';
    const key = m ? buildBibKey(m, idx) : `serendip_ref_${idx + 1}`;
    const fields: string[] = [];

    fields.push(`  title = {${escapeBib(m?.title || m?.idValue || url)}}`);
    const authors = splitAuthors(m?.authors);
    if (authors.length > 0) {
      fields.push(`  author = {${escapeBib(authors.join(' and '))}}`);
    }
    if (m?.journal) {
      fields.push(`  ${isDb ? 'howpublished' : 'journal'} = {${escapeBib(m.journal)}}`);
    }
    if (m?.year) fields.push(`  year = {${m.year}}`);
    if (m?.doi) fields.push(`  doi = {${m.doi}}`);
    if (m?.idType === 'pmid') fields.push(`  note = {PMID: ${m.idValue}}`);
    fields.push(`  url = {${url}}`);

    entries.push(`@${entryType}{${key},\n${fields.join(',\n')}\n}`);
  });

  return entries.join('\n\n') + '\n';
}

function triggerDownload(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadRis(
  title: string,
  urls: string[],
  metaMap: Record<string, BriefCitationMeta>
): void {
  triggerDownload(
    `${safeBaseName(title)}.ris`,
    buildRisContent(urls, metaMap),
    'application/x-research-info-systems;charset=utf-8'
  );
}

export function downloadBibtex(
  title: string,
  urls: string[],
  metaMap: Record<string, BriefCitationMeta>
): void {
  triggerDownload(
    `${safeBaseName(title)}.bib`,
    buildBibtexContent(urls, metaMap),
    'application/x-bibtex;charset=utf-8'
  );
}
