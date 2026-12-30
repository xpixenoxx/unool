/**
 * Cloudflare-Workers-compatible document text extractor for Discord AI Knowledge Base.
 * Supports PDF, DOCX, TXT, MD, CSV, JSON, and HTML using pure Web APIs (zero Node fs/native deps).
 */

export const MAX_KNOWLEDGE_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_EXTRACTED_CHARS = 120_000;
const MAX_DECOMPRESSED_ENTRY_BYTES = 20 * 1024 * 1024;
const MAX_PDF_STREAMS = 200;

export const SUPPORTED_KNOWLEDGE_EXTENSIONS = [
  '.pdf',
  '.docx',
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.json',
  '.html',
  '.htm',
] as const;

export type ExtractDocumentResult =
  | { ok: true; text: string; format: string }
  | { ok: false; error: string };

type DetectedFormat = 'pdf' | 'docx' | 'html' | 'json' | 'text';

function getExtension(fileName: string): string {
  const lower = (fileName || '').toLowerCase().trim();
  const idx = lower.lastIndexOf('.');
  return idx >= 0 ? lower.slice(idx) : '';
}

function detectFormat(fileName: string, mimeType?: string | null): DetectedFormat | null {
  const ext = getExtension(fileName);
  const mime = (mimeType || '').toLowerCase().split(';')[0].trim();

  if (ext === '.pdf' || mime === 'application/pdf') return 'pdf';
  if (
    ext === '.docx' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return 'docx';
  }
  if (ext === '.html' || ext === '.htm' || mime === 'text/html') return 'html';
  if (ext === '.json' || mime === 'application/json') return 'json';
  if (
    ext === '.txt' ||
    ext === '.md' ||
    ext === '.markdown' ||
    ext === '.csv' ||
    mime === 'text/plain' ||
    mime === 'text/markdown' ||
    mime === 'text/csv'
  ) {
    return 'text';
  }
  return null;
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'");
}

function stripHtmlMarkup(html: string): string {
  return decodeXmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(br|hr)\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6]|tr|section|article|blockquote|pre)>/gi, '\n')
      .replace(/<\/(td|th)>/gi, ' | ')
      .replace(/<[^>]+>/g, ' ')
  );
}

function normalizeExtractedText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_EXTRACTED_CHARS);
}

async function decompressBytes(
  data: Uint8Array,
  format: 'deflate' | 'deflate-raw'
): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream(format));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > MAX_DECOMPRESSED_ENTRY_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error('Decompressed document exceeds safety limit (20 MB).');
      }
      chunks.push(value);
    }
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function findZipEocdOffset(view: DataView, length: number): number {
  const minOffset = Math.max(0, length - 65557);
  for (let i = length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      return i;
    }
  }
  return -1;
}

function extractXmlTextFromDocx(xml: string): string {
  return decodeXmlEntities(
    xml
      .replace(/<w:tab\b[^>]*\/?>/gi, '\t')
      .replace(/<w:(br|cr)\b[^>]*\/?>/gi, '\n')
      .replace(/<\/w:(p|tr|tc)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  );
}

async function extractDocxText(bytes: Uint8Array): Promise<ExtractDocumentResult> {
  if (bytes.byteLength < 22) {
    return { ok: false, error: 'Invalid or corrupted DOCX file.' };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findZipEocdOffset(view, bytes.byteLength);
  if (eocdOffset < 0) {
    return {
      ok: false,
      error: 'Could not read DOCX archive structure. Please ensure this is a valid .docx file (not legacy .doc).',
    };
  }

  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const decoder = new TextDecoder('utf-8', { fatal: false });

  interface ZipEntry {
    name: string;
    compressionMethod: number;
    compressedSize: number;
    uncompressedSize: number;
    localHeaderOffset: number;
  }

  const entries: ZipEntry[] = [];
  let ptr = cdOffset;
  for (let i = 0; i < totalEntries && ptr + 46 <= bytes.byteLength; i++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) break;
    const compressionMethod = view.getUint16(ptr + 10, true);
    const compressedSize = view.getUint32(ptr + 20, true);
    const uncompressedSize = view.getUint32(ptr + 24, true);
    const fileNameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localHeaderOffset = view.getUint32(ptr + 42, true);
    const nameEnd = ptr + 46 + fileNameLen;
    if (nameEnd > bytes.byteLength) break;
    const name = decoder.decode(bytes.subarray(ptr + 46, nameEnd));
    entries.push({ name, compressionMethod, compressedSize, uncompressedSize, localHeaderOffset });
    ptr = nameEnd + extraLen + commentLen;
  }

  const targetEntries = entries
    .filter(
      (e) =>
        e.name === 'word/document.xml' ||
        /^word\/header\d*\.xml$/i.test(e.name) ||
        /^word\/footer\d*\.xml$/i.test(e.name)
    )
    .sort((a, b) => {
      const rank = (name: string) =>
        /^word\/header/i.test(name) ? 0 : name === 'word/document.xml' ? 1 : 2;
      return rank(a.name) - rank(b.name) || a.name.localeCompare(b.name);
    });

  if (targetEntries.length === 0) {
    return { ok: false, error: 'Could not find document content inside this DOCX file.' };
  }

  const sections: string[] = [];
  for (const entry of targetEntries) {
    if (entry.uncompressedSize > MAX_DECOMPRESSED_ENTRY_BYTES) {
      return { ok: false, error: 'DOCX content exceeds the maximum allowed size.' };
    }
    const lh = entry.localHeaderOffset;
    if (lh + 30 > bytes.byteLength || view.getUint32(lh, true) !== 0x04034b50) {
      continue;
    }
    const nameLen = view.getUint16(lh + 26, true);
    const extraLen = view.getUint16(lh + 28, true);
    const dataStart = lh + 30 + nameLen + extraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > bytes.byteLength) continue;

    const rawSlice = bytes.subarray(dataStart, dataEnd);
    let xmlBytes: Uint8Array;
    if (entry.compressionMethod === 0) {
      xmlBytes = rawSlice;
    } else if (entry.compressionMethod === 8) {
      xmlBytes = await decompressBytes(rawSlice, 'deflate-raw');
    } else {
      continue;
    }

    const xmlStr = decoder.decode(xmlBytes);
    const text = extractXmlTextFromDocx(xmlStr).trim();
    if (text) sections.push(text);
  }

  const normalized = normalizeExtractedText(sections.join('\n\n'));
  if (!normalized) {
    return { ok: false, error: 'No readable text found in this DOCX document.' };
  }
  return { ok: true, text: normalized, format: 'docx' };
}

function decodeHexToUnicode(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  if (!clean) return '';
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < padded.length; i += 2) {
    bytes[i / 2] = parseInt(padded.slice(i, i + 2), 16) || 0;
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be', { fatal: false }).decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes.length % 2 === 0) {
    return new TextDecoder('utf-16be', { fatal: false }).decode(bytes);
  }
  return new TextDecoder('latin1', { fatal: false }).decode(bytes);
}

function parseToUnicodeCMap(content: string, cmap: Map<string, string>): void {
  if (!content.includes('beginbfchar') && !content.includes('beginbfrange')) return;

  const bfcharRegex = /beginbfchar([\s\S]*?)endbfchar/g;
  let m: RegExpExecArray | null;
  while ((m = bfcharRegex.exec(content)) !== null) {
    const pairRegex = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
    let p: RegExpExecArray | null;
    while ((p = pairRegex.exec(m[1])) !== null) {
      cmap.set(p[1].toUpperCase(), decodeHexToUnicode(p[2]));
    }
  }

  const bfrangeRegex = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((m = bfrangeRegex.exec(content)) !== null) {
    const rangeRegex = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([\s\S]*?)\])/g;
    let r: RegExpExecArray | null;
    while ((r = rangeRegex.exec(m[1])) !== null) {
      const startCode = parseInt(r[1], 16);
      const endCode = parseInt(r[2], 16);
      const keyWidth = r[1].length;
      if (!Number.isFinite(startCode) || !Number.isFinite(endCode) || endCode < startCode) continue;
      if (endCode - startCode > 1024) continue;

      if (r[3]) {
        const destStart = parseInt(r[3], 16);
        const destWidth = r[3].length;
        for (let c = startCode; c <= endCode; c++) {
          const srcKey = c.toString(16).toUpperCase().padStart(keyWidth, '0');
          const dstHex = (destStart + (c - startCode))
            .toString(16)
            .toUpperCase()
            .padStart(destWidth, '0');
          cmap.set(srcKey, decodeHexToUnicode(dstHex));
        }
      } else if (r[4]) {
        const items = r[4].match(/<([0-9a-fA-F]+)>/g) || [];
        for (let i = 0; i < items.length && startCode + i <= endCode; i++) {
          const srcKey = (startCode + i).toString(16).toUpperCase().padStart(keyWidth, '0');
          cmap.set(srcKey, decodeHexToUnicode(items[i].slice(1, -1)));
        }
      }
    }
  }
}

function decodePdfLiteralString(raw: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') {
      bytes.push(raw.charCodeAt(i) & 0xff);
      continue;
    }
    const next = raw[++i];
    if (next === undefined) break;
    if (next === 'n') bytes.push(10);
    else if (next === 'r') bytes.push(13);
    else if (next === 't') bytes.push(9);
    else if (next === 'b') bytes.push(8);
    else if (next === 'f') bytes.push(12);
    else if (next === '\r') {
      if (raw[i + 1] === '\n') i++;
    } else if (next === '\n') {
      // line continuation
    } else if (next >= '0' && next <= '7') {
      let oct = next;
      if (raw[i + 1] >= '0' && raw[i + 1] <= '7') oct += raw[++i];
      if (raw[i + 1] >= '0' && raw[i + 1] <= '7') oct += raw[++i];
      bytes.push(parseInt(oct, 8) & 0xff);
    } else {
      bytes.push(next.charCodeAt(0) & 0xff);
    }
  }

  const arr = new Uint8Array(bytes);
  if (arr.length >= 2 && arr[0] === 0xfe && arr[1] === 0xff) {
    return new TextDecoder('utf-16be', { fatal: false }).decode(arr.subarray(2));
  }
  return new TextDecoder('latin1', { fatal: false }).decode(arr);
}

function decodePdfHexString(hex: string, cmap: Map<string, string>): string {
  const clean = hex.replace(/\s+/g, '').toUpperCase();
  if (!clean) return '';
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;

  if (cmap.size > 0) {
    let out = '';
    let matchedAny = false;
    let i = 0;
    while (i < padded.length) {
      if (i + 4 <= padded.length) {
        const key4 = padded.slice(i, i + 4);
        const mapped4 = cmap.get(key4);
        if (mapped4 !== undefined) {
          out += mapped4;
          matchedAny = true;
          i += 4;
          continue;
        }
      }
      const key2 = padded.slice(i, i + 2);
      const mapped2 = cmap.get(key2);
      if (mapped2 !== undefined) {
        out += mapped2;
        matchedAny = true;
        i += 2;
        continue;
      }
      out += String.fromCharCode(parseInt(key2, 16) || 0);
      i += 2;
    }
    if (matchedAny) return out;
  }

  return decodeHexToUnicode(padded);
}

function extractTextFromPdfContentStream(content: string, cmap: Map<string, string>): string {
  const out: string[] = [];
  const btRegex = /BT([\s\S]*?)ET/g;
  let block: RegExpExecArray | null;

  while ((block = btRegex.exec(content)) !== null) {
    const src = block[1];
    let i = 0;
    const len = src.length;
    const lineParts: string[] = [];

    const flushLine = () => {
      if (lineParts.length > 0) {
        const joined = lineParts.join('');
        if (joined.trim()) out.push(joined);
        lineParts.length = 0;
      }
    };

    const readLiteral = (): string => {
      // assumes src[i] === '('
      i++;
      let depth = 1;
      let buf = '';
      while (i < len && depth > 0) {
        const c = src[i++];
        if (c === '\\') {
          buf += c;
          if (i < len) buf += src[i++];
        } else if (c === '(') {
          depth++;
          buf += c;
        } else if (c === ')') {
          depth--;
          if (depth > 0) buf += c;
        } else {
          buf += c;
        }
      }
      return decodePdfLiteralString(buf);
    };

    const readHex = (): string => {
      // assumes src[i] === '<'
      i++;
      const start = i;
      while (i < len && src[i] !== '>') i++;
      const hex = src.slice(start, i);
      if (i < len) i++;
      return decodePdfHexString(hex, cmap);
    };

    while (i < len) {
      const ch = src[i];
      if (ch === '%') {
        while (i < len && src[i] !== '\n' && src[i] !== '\r') i++;
        continue;
      }
      if (ch === '(') {
        lineParts.push(readLiteral());
        continue;
      }
      if (ch === '<' && src[i + 1] !== '<') {
        lineParts.push(readHex());
        continue;
      }
      if (ch === '[') {
        i++;
        while (i < len && src[i] !== ']') {
          if (src[i] === '(') {
            lineParts.push(readLiteral());
          } else if (src[i] === '<' && src[i + 1] !== '<') {
            lineParts.push(readHex());
          } else if (src[i] === '-' || (src[i] >= '0' && src[i] <= '9') || src[i] === '.') {
            const numStart = i;
            while (
              i < len &&
              (src[i] === '-' || (src[i] >= '0' && src[i] <= '9') || src[i] === '.')
            ) {
              i++;
            }
            const num = parseFloat(src.slice(numStart, i));
            if (Number.isFinite(num) && num <= -150) {
              lineParts.push(' ');
            }
          } else {
            i++;
          }
        }
        if (i < len) i++;
        continue;
      }
      if (ch === 'T' && (src[i + 1] === 'd' || src[i + 1] === 'D' || src[i + 1] === '*')) {
        const nextAfter = src[i + 2];
        if (!nextAfter || /[\s/<([]/.test(nextAfter)) {
          flushLine();
          i += 2;
          continue;
        }
      }
      if (ch === "'" || ch === '"') {
        flushLine();
        i++;
        continue;
      }
      i++;
    }
    flushLine();
  }

  return out.join('\n');
}

function findSequence(haystack: Uint8Array, needle: number[], fromIndex: number): number {
  outer: for (let i = fromIndex; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function isReadableExtractedText(text: string): boolean {
  const compact = text.replace(/\s+/g, '');
  if (compact.length < 20) return false;
  let readableCount = 0;
  for (let i = 0; i < compact.length; i++) {
    const code = compact.charCodeAt(i);
    if (
      (code >= 33 && code <= 126) ||
      (code >= 0x00a0 && code <= 0x024f) ||
      (code >= 0x0900 && code <= 0x0d7f) || // Indic scripts
      (code >= 0x2000 && code <= 0x206f) // general punctuation
    ) {
      readableCount++;
    }
  }
  return readableCount / compact.length >= 0.65;
}

async function extractPdfText(bytes: Uint8Array): Promise<ExtractDocumentResult> {
  const header = new TextDecoder('latin1').decode(bytes.subarray(0, 16));
  if (!header.includes('%PDF-')) {
    return { ok: false, error: 'Invalid PDF header. Please upload a valid .pdf file.' };
  }

  const streamToken = [115, 116, 114, 101, 97, 109]; // "stream"
  const endStreamToken = [101, 110, 100, 115, 116, 114, 101, 97, 109]; // "endstream"
  const latin1 = new TextDecoder('latin1', { fatal: false });
  const decodedStreams: string[] = [];

  let pos = 0;
  let count = 0;
  while (pos < bytes.length && count < MAX_PDF_STREAMS) {
    const sIdx = findSequence(bytes, streamToken, pos);
    if (sIdx < 0) break;

    // Ensure "stream" is not part of "endstream"
    if (sIdx >= 3 && bytes[sIdx - 3] === 101 && bytes[sIdx - 2] === 110 && bytes[sIdx - 1] === 100) {
      pos = sIdx + 6;
      continue;
    }

    let dataStart = sIdx + 6;
    if (bytes[dataStart] === 13 && bytes[dataStart + 1] === 10) dataStart += 2;
    else if (bytes[dataStart] === 10 || bytes[dataStart] === 13) dataStart += 1;
    else {
      pos = sIdx + 6;
      continue;
    }

    const eIdx = findSequence(bytes, endStreamToken, dataStart);
    if (eIdx < 0) break;

    let dataEnd = eIdx;
    if (dataEnd > dataStart && bytes[dataEnd - 1] === 10) dataEnd--;
    if (dataEnd > dataStart && bytes[dataEnd - 1] === 13) dataEnd--;

    const dictStart = Math.max(0, sIdx - 512);
    const dictText = latin1.decode(bytes.subarray(dictStart, sIdx));
    const isFlate = /\/FlateDecode\b|\/Fl\b/.test(dictText);
    const slice = bytes.subarray(dataStart, dataEnd);
    pos = eIdx + endStreamToken.length;
    count++;

    if (slice.byteLength === 0) continue;

    if (isFlate) {
      let inflated: Uint8Array | null = null;
      try {
        inflated = await decompressBytes(slice, 'deflate');
      } catch {
        try {
          inflated = await decompressBytes(slice, 'deflate-raw');
        } catch {
          inflated = null;
        }
      }
      if (inflated) {
        decodedStreams.push(latin1.decode(inflated));
      }
    } else {
      decodedStreams.push(latin1.decode(slice));
    }
  }

  // Pass 1: build global ToUnicode CMap lookup across all streams
  const cmap = new Map<string, string>();
  for (const s of decodedStreams) {
    parseToUnicodeCMap(s, cmap);
  }

  // Pass 2: extract text blocks from all decoded streams
  const textParts: string[] = [];
  for (const s of decodedStreams) {
    if (!s.includes('BT')) continue;
    const part = extractTextFromPdfContentStream(s, cmap).trim();
    if (part) textParts.push(part);
  }

  const normalized = normalizeExtractedText(textParts.join('\n\n'));
  if (!isReadableExtractedText(normalized)) {
    return {
      ok: false,
      error:
        'Could not extract selectable text from this PDF (it may be scanned or image-only). Please upload a text-based PDF, DOCX, TXT, or Markdown file, or paste the text directly.',
    };
  }

  return { ok: true, text: normalized, format: 'pdf' };
}

export async function extractDocumentText(input: {
  fileName: string;
  mimeType?: string | null;
  bytes: Uint8Array;
}): Promise<ExtractDocumentResult> {
  const { fileName, mimeType, bytes } = input;
  if (!bytes || bytes.byteLength === 0) {
    return { ok: false, error: 'The selected file is empty.' };
  }
  if (bytes.byteLength > MAX_KNOWLEDGE_FILE_BYTES) {
    return {
      ok: false,
      error: 'File exceeds the 5 MB limit. Please upload a smaller document or paste the text directly.',
    };
  }

  const format = detectFormat(fileName, mimeType);
  if (!format) {
    return {
      ok: false,
      error: 'Unsupported file type. Supported formats: PDF, DOCX, TXT, MD, CSV, JSON, HTML.',
    };
  }

  try {
    if (format === 'docx') {
      return await extractDocxText(bytes);
    }
    if (format === 'pdf') {
      return await extractPdfText(bytes);
    }

    const rawText = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    if (format === 'html') {
      const stripped = normalizeExtractedText(stripHtmlMarkup(rawText));
      if (!stripped) return { ok: false, error: 'No readable text found in this HTML file.' };
      return { ok: true, text: stripped, format: 'html' };
    }
    if (format === 'json') {
      let formatted = rawText;
      try {
        formatted = JSON.stringify(JSON.parse(rawText), null, 2);
      } catch {
        // Keep raw JSON text if slightly malformed
      }
      const normalized = normalizeExtractedText(formatted);
      if (!normalized) return { ok: false, error: 'No readable text found in this JSON file.' };
      return { ok: true, text: normalized, format: 'json' };
    }

    const normalized = normalizeExtractedText(rawText);
    if (!normalized) {
      return { ok: false, error: 'No readable text found in this document.' };
    }
    return { ok: true, text: normalized, format: 'text' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Failed to extract text from document: ${msg}` };
  }
}
