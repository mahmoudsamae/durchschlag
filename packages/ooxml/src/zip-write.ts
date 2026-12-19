import { createWriteStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { crc32, deflateRawSync } from 'node:zlib';

// Deterministic ZIP writer (ADR-0013 fixtures, ADR-0018 exports). No timestamps (DOS time 0, date 1980-01-01),
// entries in the given order, so the same input has the same bytes on every machine.

export type ZipEntry =
  | { readonly name: string; readonly data: string | Buffer }
  | { readonly name: string; readonly path: string };

function localHeader(name: Buffer, crc: number, compressed: number, raw: number): Buffer {
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(0, 10);
  local.writeUInt16LE(0x21, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(compressed, 18);
  local.writeUInt32LE(raw, 22);
  local.writeUInt16LE(name.length, 26);
  return local;
}

function centralHeader(
  name: Buffer,
  crc: number,
  compressed: number,
  raw: number,
  offset: number,
): Buffer {
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(8, 10);
  central.writeUInt16LE(0, 12);
  central.writeUInt16LE(0x21, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(compressed, 20);
  central.writeUInt32LE(raw, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(offset, 42);
  return central;
}

function endRecord(count: number, cdSize: number, cdOffset: number): Buffer {
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(cdOffset, 16);
  return end;
}

function rawOf(entry: ZipEntry): Buffer {
  if ('path' in entry) throw new TypeError('buildZip needs entry data, not a path');
  return Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
}

function encode(
  entry: ZipEntry,
  raw: Buffer,
): { name: Buffer; raw: Buffer; body: Buffer; crc: number } {
  const name = Buffer.from(entry.name, 'utf8');
  return { name, raw, body: deflateRawSync(raw, { level: 9 }), crc: crc32(raw) };
}

/** Builds a ZIP in memory. Used by fixture writers; exports stream to a file instead. */
export function buildZip(entries: readonly ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const { name, raw, body, crc } = encode(entry, rawOf(entry));
    locals.push(localHeader(name, crc, body.length, raw.length), name, body);
    centrals.push(centralHeader(name, crc, body.length, raw.length, offset), name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  return Buffer.concat([...locals, cd, endRecord(entries.length, cd.length, offset)]);
}

async function writeChunk(stream: NodeJS.WritableStream, chunk: Buffer): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    stream.write(chunk, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

/** Writes a ZIP to `path` one entry at a time, so a large export is never held as one buffer. */
export async function writeZipFile(
  path: string,
  entries: AsyncIterable<ZipEntry> | Iterable<ZipEntry>,
): Promise<void> {
  const stream = createWriteStream(path, { flags: 'wx' });
  const centrals: Buffer[] = [];
  let offset = 0;
  let count = 0;
  try {
    for await (const entry of entries) {
      const raw = 'path' in entry ? await readFile(entry.path) : rawOf(entry);
      const { name, body, crc } = encode(entry, raw);
      await writeChunk(stream, localHeader(name, crc, body.length, raw.length));
      await writeChunk(stream, name);
      await writeChunk(stream, body);
      centrals.push(centralHeader(name, crc, body.length, raw.length, offset), name);
      offset += 30 + name.length + body.length;
      count += 1;
    }
    const cd = Buffer.concat(centrals);
    await writeChunk(stream, cd);
    await writeChunk(stream, endRecord(count, cd.length, offset));
    await new Promise<void>((resolve, reject) => {
      stream.end((error: Error | null | undefined) => {
        if (error) reject(error);
        else resolve();
      });
    });
  } catch (error) {
    stream.destroy();
    throw error;
  }
}
