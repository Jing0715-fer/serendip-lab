import { NextRequest, NextResponse } from 'next/server';
import { inflateRawSync, inflateSync } from 'node:zlib';

const MAX_PDF_BYTES = 25 * 1024 * 1024; // 25 MB
const UA = 'SerendipLab/1.0 (research-agent)';

function decodePdfLiteralString(raw: string): string {
  // Handle PDF escape sequences inside (...)
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = raw[++i];
    if (next === undefined) break;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === '\\' || next === '(' || next === ')') out += next;
    else if (next === '\r' || next === '\n') {
      if (next === '\r' && raw[i + 1] === '\n') i++;
    } else if (/[0-7]/.test(next)) {
      let oct = next;
      if (/[0-7]/.test(raw[i + 1] ?? '')) oct += raw[++i];
      if (/[0-7]/.test(raw[i + 1] ?? '')) oct += raw[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  return decodePdfEncodedBytes(out);
}

function decodePdfHexString(hex: string): string {
  const cleaned = hex.replace(/\s+/g, '');
  if (!cleaned) return '';
  const padded = cleaned.length % 2 === 1 ? `${cleaned}0` : cleaned;
  const bytes = Buffer.from(padded, 'hex');
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    // UTF-16BE
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out;
  }
  return bytes.toString('latin1');
}

function decodePdfEncodedBytes(s: string): string {
  if (s.length >= 2 && s.charCodeAt(0) === 0xfe && s.charCodeAt(1) === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < s.length; i += 2) {
      out += String.fromCharCode((s.charCodeAt(i) << 8) | s.charCodeAt(i + 1));
    }
    return out;
  }
  return s;
}

function extractReadableRunsFromContentStream(streamText: string): string[] {
  const chunks: string[] = [];
  // Extract BT ... ET text blocks
  const btRegex = /BT\b([\s\S]*?)\bET\b/g;
  let match: RegExpExecArray | null;
  while ((match = btRegex.exec(streamText)) !== null) {
    const block = match[1];
    const parts: string[] = [];

    // Match (...) Tj / ' / "  or [...] TJ  or <...> Tj
    const opRegex = /\((?:\\.|[^\\()])*\)\s*(?:Tj|'|")|\[(?:[^[\]]*)\]\s*TJ|<[0-9A-Fa-f\s]+>\s*Tj/g;
    let op: RegExpExecArray | null;
    while ((op = opRegex.exec(block)) !== null) {
      const token = op[0];
      if (token.startsWith('(')) {
        const end = token.lastIndexOf(')');
        parts.push(decodePdfLiteralString(token.slice(1, end)));
      } else if (token.startsWith('<')) {
        const end = token.lastIndexOf('>');
        parts.push(decodePdfHexString(token.slice(1, end)));
      } else if (token.startsWith('[')) {
        const inner = token.slice(1, token.lastIndexOf(']'));
        const itemRegex = /\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]+>|(-?\d+(?:\.\d+)?)/g;
        let item: RegExpExecArray | null;
        while ((item = itemRegex.exec(inner)) !== null) {
          const it = item[0];
          if (it.startsWith('(')) parts.push(decodePdfLiteralString(it.slice(1, -1)));
          else if (it.startsWith('<')) parts.push(decodePdfHexString(it.slice(1, -1)));
          else {
            const num = Number(it);
            if (Number.isFinite(num) && num < -120) parts.push(' ');
          }
        }
      }
    }
    const line = parts.join('').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ').trim();
    if (line) chunks.push(line);
  }
  return chunks;
}

function extractPdfInfo(latin: string): { infoTitle: string; infoAuthor: string; pages: number } {
  const pageMatches = latin.match(/\/Type\s*\/Page\b(?!s)/g);
  const pages = pageMatches ? pageMatches.length : 0;

  const readField = (key: string): string => {
    const lit = latin.match(new RegExp(`/${key}\\s*\\(((?:\\\\.|[^\\\\()])*)\\)`));
    if (lit?.[1]) return decodePdfLiteralString(lit[1]).trim();
    const hex = latin.match(new RegExp(`/${key}\\s*<([0-9A-Fa-f\\s]+)>`));
    if (hex?.[1]) return decodePdfHexString(hex[1]).trim();
    return '';
  };

  return {
    infoTitle: readField('Title'),
    infoAuthor: readField('Author'),
    pages,
  };
}

function extractPdfText(buf: Buffer): { text: string; infoTitle: string; infoAuthor: string; pages: number } {
  const latin = buf.toString('latin1');
  const { infoTitle, infoAuthor, pages } = extractPdfInfo(latin);

  const pieces: string[] = [];
  let cursor = 0;
  let streamsChecked = 0;

  while (cursor < buf.length && streamsChecked < 600) {
    const sIdx = buf.indexOf('stream', cursor, 'latin1');
    if (sIdx < 0) break;
    streamsChecked++;

    let dataStart = sIdx + 6;
    if (buf[dataStart] === 0x0d && buf[dataStart + 1] === 0x0a) dataStart += 2;
    else if (buf[dataStart] === 0x0a || buf[dataStart] === 0x0d) dataStart += 1;

    const eIdx = buf.indexOf('endstream', dataStart, 'latin1');
    if (eIdx < 0) break;
    cursor = eIdx + 9;

    const headerSlice = latin.slice(Math.max(0, sIdx - 320), sIdx);
    // Skip embedded image streams
    if (/\/Subtype\s*\/Image\b/.test(headerSlice)) continue;

    const rawStream = buf.subarray(dataStart, eIdx);
    if (rawStream.length === 0 || rawStream.length > 8 * 1024 * 1024) continue;

    let contentStr = '';
    if (/\/FlateDecode\b/.test(headerSlice)) {
      try {
        contentStr = inflateSync(rawStream).toString('latin1');
      } catch {
        try {
          contentStr = inflateRawSync(rawStream).toString('latin1');
        } catch {
          continue;
        }
      }
    } else if (!/\/DCTDecode|\/JPXDecode|\/JBIG2Decode|\/CCITTFaxDecode/.test(headerSlice)) {
      contentStr = rawStream.toString('latin1');
    }

    if (contentStr && contentStr.includes('BT') && contentStr.includes('ET')) {
      const runs = extractReadableRunsFromContentStream(contentStr);
      if (runs.length) pieces.push(runs.join('\n'));
    }

    if (pieces.join('\n').length > 60_000) break;
  }

  const text = pieces
    .join('\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { text, infoTitle, infoAuthor, pages };
}

function cleanDoi(raw: string): string {
  return raw.replace(/[.,;)\]}>"']+$/g, '').trim();
}

function detectIdentifiers(text: string, filename: string) {
  const combined = `${filename}\n${text.slice(0, 12000)}`;
  const pmidMatch = combined.match(/\bPMID[:\s#]*(\d{6,9})\b/i);
  const pmcMatch = combined.match(/\b(PMC\d{5,9})\b/i);
  const doiMatch = combined.match(/\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/);
  return {
    pmid: pmidMatch?.[1] ?? null,
    pmcid: pmcMatch?.[1]?.toUpperCase() ?? null,
    doi: doiMatch?.[1] ? cleanDoi(doiMatch[1]) : null,
  };
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 3500): Promise<any | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function enrichFromIdentifiers(ids: { pmid: string | null; pmcid: string | null; doi: string | null }) {
  if (ids.pmid) {
    const data = await fetchJsonWithTimeout(
      `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=${ids.pmid}&retmode=json`
    );
    const rec = data?.result?.[ids.pmid];
    if (rec?.title) {
      const authors = Array.isArray(rec.authors)
        ? rec.authors.slice(0, 4).map((a: any) => a?.name).filter(Boolean).join(', ')
        : '';
      const year = String(rec.pubdate || '').match(/\b(19|20)\d{2}\b/)?.[0] ?? '';
      return {
        title: String(rec.title).replace(/\.$/, '').trim(),
        authors,
        journal: String(rec.fulljournalname || rec.source || '').trim(),
        year,
        sourceUrl: `https://pubmed.ncbi.nlm.nih.gov/${ids.pmid}/`,
        sourceRef: `PMID:${ids.pmid}`,
      };
    }
  }
  if (ids.doi) {
    const data = await fetchJsonWithTimeout(
      `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(ids.doi)}`
    );
    if (data?.title) {
      const authors = Array.isArray(data.authorships)
        ? data.authorships.slice(0, 4).map((a: any) => a?.author?.display_name).filter(Boolean).join(', ')
        : '';
      const journal = String(data.primary_location?.source?.display_name || '').trim();
      const year = data.publication_year ? String(data.publication_year) : '';
      return {
        title: String(data.title).trim(),
        authors,
        journal,
        year,
        sourceUrl: `https://doi.org/${ids.doi}`,
        sourceRef: `DOI:${ids.doi}`,
      };
    }
  }
  return null;
}

function extractAbstractOrLead(text: string): string {
  if (!text) return '';
  const absMatch = text.match(/(?:^|\n)\s*(?:abstract|summary|摘要)\s*[:.\n]\s*([\s\S]{80,1600})/i);
  if (absMatch?.[1]) {
    const cleaned = absMatch[1]
      .split(/\n\s*(?:introduction|keywords|background|1\.\s+introduction|引言|关键词)\b/i)[0]
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length >= 60) return cleaned.slice(0, 380);
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, 380);
}

export async function POST(req: NextRequest) {
  try {
    const form = await req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ error: '请上传 PDF 文件' }, { status: 400 });
    }
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      return NextResponse.json({ error: '仅支持 .pdf 格式文件' }, { status: 400 });
    }
    if (file.size > MAX_PDF_BYTES) {
      return NextResponse.json({ error: 'PDF 文件超过 25 MB 限制' }, { status: 400 });
    }

    const buf = Buffer.from(await file.arrayBuffer());
    const { text, infoTitle, infoAuthor, pages } = extractPdfText(buf);
    const ids = detectIdentifiers(text, file.name);
    const enriched = await enrichFromIdentifiers(ids);

    const baseName = file.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim();
    const fallbackTitle =
      enriched?.title ||
      (infoTitle && infoTitle.length >= 4 && !/^microsoft word|^untitled/i.test(infoTitle) ? infoTitle : '') ||
      baseName;

    const lead = extractAbstractOrLead(text);
    const metaLine = [
      enriched?.authors || infoAuthor,
      enriched?.journal,
      enriched?.year,
      pages > 0 ? `${pages}页` : '',
    ]
      .filter(Boolean)
      .join(' · ');

    const content = lead
      ? `${metaLine ? `${metaLine}\n` : ''}${lead}`.slice(0, 395)
      : metaLine
        ? `${metaLine}（本地 PDF 一手文献：${file.name}）`
        : `本地上传 PDF 一手文献：${file.name}（未提取到纯文本，可能是扫描件或特殊字库编码，建议手动补充核心发现）`;

    const detail = text
      ? `[PDF原文摘录 · ${file.name}]\n${text.slice(0, 1150)}`
      : null;

    const sourceRef =
      enriched?.sourceRef ||
      (ids.pmid ? `PMID:${ids.pmid}` : ids.pmcid ? ids.pmcid : ids.doi ? `DOI:${ids.doi}` : `PDF:${file.name}`);
    const sourceUrl =
      enriched?.sourceUrl ||
      (ids.pmid
        ? `https://pubmed.ncbi.nlm.nih.gov/${ids.pmid}/`
        : ids.pmcid
          ? `https://pmc.ncbi.nlm.nih.gov/articles/${ids.pmcid}/`
          : ids.doi
            ? `https://doi.org/${ids.doi}`
            : '');

    const tags = ['PDF原文'];
    if (enriched?.year) tags.push(enriched.year);
    if (enriched?.journal) tags.push(enriched.journal.slice(0, 24));
    else if (ids.doi && /10\.1101\//.test(ids.doi)) tags.push('预印本');

    const warning =
      text.length < 80
        ? '该 PDF 正文较少或采用特殊字体编码/扫描件，已自动保留元数据与标识，请按需补充摘要。'
        : undefined;

    return NextResponse.json({
      ok: true,
      filename: file.name,
      pages,
      title: fallbackTitle.slice(0, 60),
      fullTitle: fallbackTitle,
      content,
      detail,
      sourceUrl,
      sourceRef,
      tags: tags.slice(0, 6),
      doi: ids.doi,
      pmid: ids.pmid,
      pmcid: ids.pmcid,
      warning,
    });
  } catch (err) {
    return NextResponse.json(
      { error: `PDF 解析失败：${err instanceof Error ? err.message : String(err)}` },
      { status: 500 }
    );
  }
}
