// Deterministic PDF writer for tests and eval fixtures (`@durchschlag/worker/testing`; never used in production).
// Text is set in Helvetica with WinAnsiEncoding, so German umlauts, ß and € have a real text layer. A page can also
// be an image only (no text operators at all): that is what a scan looks like to a text extractor. No dates, no
// random ids: the same input gives the same bytes.

import { constants, deflateRawSync, deflateSync } from 'node:zlib';

export interface PdfText {
  readonly text: string;
  /** Left edge in points. */
  readonly x: number;
  /** Baseline, in points from the TOP of the page. */
  readonly y: number;
  readonly size?: number;
  readonly bold?: boolean;
  /** Test of hidden text (ADR-0015): `invisible` sets render mode 3 (neither fill nor stroke), `white` a white fill. */
  readonly hide?: 'invisible' | 'white';
}

export type PdfPage = { readonly texts: readonly PdfText[] } | { readonly image: true };

/** A file embedded in the PDF (/Names /EmbeddedFiles), as ZUGFeRD / Factur-X does it. */
export interface PdfAttachment {
  readonly name: string;
  readonly data: Buffer;
  readonly compress?: boolean;
  /** Attack test: a deflate stream of this many MiB of zeros instead of `data`. */
  readonly bombMiB?: number;
}

const A4 = { width: 595, height: 842 } as const;

/** WinAnsi (CP1252) bytes of a string; characters outside it become '?'. */
function winAnsi(text: string): Buffer {
  const special: Record<string, number> = {
    '€': 0x80,
    '–': 0x96,
    '—': 0x97,
    '„': 0x84,
    '“': 0x93,
    '”': 0x94,
    '‚': 0x82,
    '‘': 0x91,
    '’': 0x92,
  };
  const bytes = Array.from(text, (ch) => {
    const code = ch.codePointAt(0) ?? 0x3f;
    if (special[ch] !== undefined) return special[ch];
    return code < 0x100 && !(code >= 0x80 && code < 0xa0) ? code : 0x3f;
  });
  return Buffer.from(bytes);
}

function pdfString(text: string): Buffer {
  const raw = winAnsi(text);
  const out: number[] = [0x28];
  for (const b of raw) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) out.push(0x5c);
    out.push(b);
  }
  out.push(0x29);
  return Buffer.from(out);
}

const fmt = (n: number) => (Math.round(n * 100) / 100).toString();

function textStream(texts: readonly PdfText[]): Buffer {
  const parts: Buffer[] = [];
  for (const t of texts) {
    const size = t.size ?? 10;
    // q ... Q keeps the render mode and the fill colour of a hidden text from leaking into the next one.
    const state = t.hide === 'invisible' ? '3 Tr ' : t.hide === 'white' ? '1 1 1 rg ' : '';
    parts.push(
      Buffer.from(
        `${state ? 'q ' : ''}BT ${state}/${t.bold ? 'F2' : 'F1'} ${fmt(size)} Tf 1 0 0 1 ${fmt(t.x)} ${fmt(A4.height - t.y)} Tm `,
        'latin1',
      ),
      pdfString(t.text),
      Buffer.from(` Tj ET${state ? ' Q' : ''}\n`, 'latin1'),
    );
  }
  return Buffer.concat(parts);
}

/** A gray 16 × 16 image drawn over most of the page: a "scan" without a text layer. */
const IMAGE_SIDE = 16;
const imagePixels = () =>
  Buffer.from(Array.from({ length: IMAGE_SIDE * IMAGE_SIDE }, (_, i) => ((i * 37) % 200) + 40));

/** A zlib stream of `mib` MiB of zeros, built from one compressed block so that the test needs no gigabytes. */
function deflateBomb(mib: number): Buffer {
  // A raw deflate block flushed with Z_FULL_FLUSH ends on a byte boundary and can be repeated as it is.
  const block = deflateRawSync(Buffer.alloc(1024 * 1024), { finishFlush: constants.Z_FULL_FLUSH });
  const end = Buffer.from([0x03, 0x00]);
  // The Adler-32 trailer is left wrong: a reader inflates everything before it can notice.
  return Buffer.concat([
    Buffer.from([0x78, 0x9c]),
    ...Array.from({ length: mib }, () => block),
    end,
    Buffer.alloc(4),
  ]);
}

export function pdfFile(
  pages: readonly PdfPage[],
  options: { readonly attachments?: readonly PdfAttachment[] } = {},
): Buffer {
  const objects: Buffer[] = [];
  const add = (body: Buffer | string) => {
    objects.push(typeof body === 'string' ? Buffer.from(body, 'latin1') : body);
    return objects.length;
  };
  const stream = (dict: string, data: Buffer) =>
    Buffer.concat([
      Buffer.from(`<< ${dict} /Length ${String(data.length)} >>\nstream\n`, 'latin1'),
      data,
      Buffer.from('\nendstream', 'latin1'),
    ]);

  const catalog = add('<< /Type /Catalog /Pages 2 0 R >>');
  const pagesId = add(''); // filled below, once the kids are known
  const f1 = add(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  );
  const f2 = add(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  );
  const kids: number[] = [];
  for (const page of pages) {
    let content: Buffer;
    let resources: string;
    if ('image' in page) {
      const image = add(
        stream(
          `/Type /XObject /Subtype /Image /Width ${String(IMAGE_SIDE)} /Height ${String(IMAGE_SIDE)} /ColorSpace /DeviceGray /BitsPerComponent 8`,
          imagePixels(),
        ),
      );
      content = Buffer.from(`q 495 0 0 742 50 50 cm /Im1 Do Q\n`, 'latin1');
      resources = `<< /XObject << /Im1 ${String(image)} 0 R >> >>`;
    } else {
      content = textStream(page.texts);
      resources = `<< /Font << /F1 ${String(f1)} 0 R /F2 ${String(f2)} 0 R >> >>`;
    }
    const contents = add(stream('', content));
    kids.push(
      add(
        `<< /Type /Page /Parent ${String(pagesId)} 0 R /MediaBox [0 0 ${String(A4.width)} ${String(A4.height)}] /Resources ${resources} /Contents ${String(contents)} 0 R >>`,
      ),
    );
  }
  const names = (options.attachments ?? []).map((file) => {
    const compressed = file.bombMiB !== undefined || file.compress === true;
    const data =
      file.bombMiB !== undefined
        ? deflateBomb(file.bombMiB)
        : file.compress
          ? deflateSync(file.data)
          : file.data;
    const embedded = add(
      stream(`/Type /EmbeddedFile${compressed ? ' /Filter /FlateDecode' : ''}`, data),
    );
    const name = pdfString(file.name).toString('latin1');
    const spec = add(
      `<< /Type /Filespec /F ${name} /UF ${name} /EF << /F ${String(embedded)} 0 R >> >>`,
    );
    return { key: file.name, entry: `${name} ${String(spec)} 0 R` };
  });
  if (names.length > 0) {
    const sorted = [...names].sort((a, b) => (a.key < b.key ? -1 : 1)).map((n) => n.entry);
    objects[catalog - 1] = Buffer.from(
      `<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [${sorted.join(' ')}] >> >> >>`,
      'latin1',
    );
  }
  objects[pagesId - 1] = Buffer.from(
    `<< /Type /Pages /Kids [${kids.map((k) => `${String(k)} 0 R`).join(' ')}] /Count ${String(kids.length)} >>`,
    'latin1',
  );

  const out: Buffer[] = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let offset = out[0]?.length ?? 0;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(offset);
    const chunk = Buffer.concat([
      Buffer.from(`${String(i + 1)} 0 obj\n`, 'latin1'),
      body,
      Buffer.from('\nendobj\n', 'latin1'),
    ]);
    out.push(chunk);
    offset += chunk.length;
  });
  const xref =
    `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n` +
    offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${String(objects.length + 1)} /Root ${String(catalog)} 0 R >>\nstartxref\n${String(offset)}\n%%EOF\n`;
  out.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(out);
}
