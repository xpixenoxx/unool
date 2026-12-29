// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { deflateRawSync, deflateSync } from 'node:zlib';
import { extractDocumentText, MAX_KNOWLEDGE_FILE_BYTES } from '../documentExtractor';

function buildZip(entries: Array<{ name: string; data: Uint8Array; compressed?: boolean }>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = new TextEncoder().encode(entry.name);
    const method = entry.compressed ? 8 : 0;
    const payload = entry.compressed ? new Uint8Array(deflateRawSync(entry.data)) : entry.data;

    const local = new Uint8Array(30 + nameBytes.length + payload.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, entry.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(payload, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, entry.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length;
  }

  const cdSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let ptr = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, ptr);
    ptr += part.length;
  }
  return out;
}

function buildPdfWithFlateStreams(streams: string[]): Uint8Array {
  const parts: Uint8Array[] = [new TextEncoder().encode('%PDF-1.4\n')];
  streams.forEach((raw, idx) => {
    const compressed = new Uint8Array(deflateSync(new TextEncoder().encode(raw)));
    const header = new TextEncoder().encode(
      `${idx + 1} 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`
    );
    const footer = new TextEncoder().encode('\nendstream\nendobj\n');
    parts.push(header, compressed, footer);
  });
  parts.push(new TextEncoder().encode('%%EOF\n'));

  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let ptr = 0;
  for (const p of parts) {
    out.set(p, ptr);
    ptr += p.length;
  }
  return out;
}

describe('extractDocumentText', () => {
  it('extracts TXT, MD, JSON, and HTML documents cleanly', async () => {
    const txtRes = await extractDocumentText({
      fileName: 'guide.txt',
      mimeType: 'text/plain',
      bytes: new TextEncoder().encode('Hello Pixenox\r\n\r\nServices guide'),
    });
    expect(txtRes).toEqual({ ok: true, format: 'text', text: 'Hello Pixenox\n\nServices guide' });

    const mdRes = await extractDocumentText({
      fileName: 'README.md',
      mimeType: 'text/markdown',
      bytes: new TextEncoder().encode('# Overview\nAutonomous AI systems.'),
    });
    expect(mdRes.ok).toBe(true);
    if (mdRes.ok) expect(mdRes.text).toContain('# Overview');

    const jsonRes = await extractDocumentText({
      fileName: 'faq.json',
      mimeType: 'application/json',
      bytes: new TextEncoder().encode('{"company":"Pixenox","product":"Unool"}'),
    });
    expect(jsonRes.ok).toBe(true);
    if (jsonRes.ok) {
      expect(jsonRes.format).toBe('json');
      expect(jsonRes.text).toContain('"company": "Pixenox"');
    }

    const htmlRes = await extractDocumentText({
      fileName: 'help.html',
      mimeType: 'text/html',
      bytes: new TextEncoder().encode(
        '<html><head><style>.x{color:red}</style><script>alert(1)</script></head><body><h1>Help Center</h1><p>Q&amp;A docs</p></body></html>'
      ),
    });
    expect(htmlRes.ok).toBe(true);
    if (htmlRes.ok) {
      expect(htmlRes.text).toContain('Help Center');
      expect(htmlRes.text).toContain('Q&A docs');
      expect(htmlRes.text).not.toContain('alert(1)');
    }
  });

  it('extracts text from DOCX archives with stored and deflate-raw XML entries', async () => {
    const headerXml = new TextEncoder().encode(
      '<w:hdr><w:p><w:r><w:t>Pixenox Handbook</w:t></w:r></w:p></w:hdr>'
    );
    const docXml = new TextEncoder().encode(
      '<w:document><w:body><w:p><w:r><w:t>AI Systems &amp; Enterprise Intelligence</w:t></w:r></w:p><w:p><w:r><w:t>Built with Engenox &amp; Unool.</w:t></w:r></w:p></w:body></w:document>'
    );
    const zipBytes = buildZip([
      { name: 'word/header1.xml', data: headerXml, compressed: false },
      { name: 'word/document.xml', data: docXml, compressed: true },
    ]);

    const res = await extractDocumentText({
      fileName: 'company_guide.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      bytes: zipBytes,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.format).toBe('docx');
      expect(res.text).toContain('Pixenox Handbook');
      expect(res.text).toContain('AI Systems & Enterprise Intelligence');
      expect(res.text).toContain('Built with Engenox & Unool.');
    }
  });

  it('extracts text from FlateDecode PDFs including ToUnicode CMap hex strings', async () => {
    const cmap = `
      /CIDInit /ProcSet findresource begin
      1 beginbfchar
      <0041> <0050>
      <0042> <0069>
      <0043> <0078>
      endbfchar
      end
    `;
    const contentStream = `
      BT
      (Pixenox Services Overview: AI Systems Engineering) Tj
      0 -14 Td
      <004100420043> Tj
      ET
    `;
    const pdfBytes = buildPdfWithFlateStreams([cmap, contentStream]);
    const res = await extractDocumentText({
      fileName: 'services.pdf',
      mimeType: 'application/pdf',
      bytes: pdfBytes,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.format).toBe('pdf');
      expect(res.text).toContain('Pixenox Services Overview: AI Systems Engineering');
      expect(res.text).toContain('Pix');
    }
  });

  it('returns clear error for scanned/image-only PDFs, unsupported files, and >5MB files', async () => {
    const emptyPdf = buildPdfWithFlateStreams(['BT ET']);
    const pdfRes = await extractDocumentText({
      fileName: 'scan.pdf',
      mimeType: 'application/pdf',
      bytes: emptyPdf,
    });
    expect(pdfRes.ok).toBe(false);
    if (!pdfRes.ok) expect(pdfRes.error).toContain('scanned or image-only');

    const badExt = await extractDocumentText({
      fileName: 'archive.exe',
      mimeType: 'application/octet-stream',
      bytes: new TextEncoder().encode('hello'),
    });
    expect(badExt.ok).toBe(false);
    if (!badExt.ok) expect(badExt.error).toContain('Unsupported file type');

    const tooBig = await extractDocumentText({
      fileName: 'big.txt',
      mimeType: 'text/plain',
      bytes: new Uint8Array(MAX_KNOWLEDGE_FILE_BYTES + 1),
    });
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) expect(tooBig.error).toContain('5 MB limit');
  });
});
