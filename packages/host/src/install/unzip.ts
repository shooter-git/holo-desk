/**
 * One file out of a zip, with Node's own zlib: HO[LO] Engine for Linux and macOS comes zipped (a zip keeps
 * a program a program), and a fresh Linux desktop may have no `unzip`. Stored and deflated entries, read
 * through the zip's central directory; the file's size and CRC are checked. Only Node's own modules here.
 */
import { crc32, inflateRawSync } from 'node:zlib';

/** The zip's entries: name, how stored, sizes, CRC, and where its local header is. */
interface Entry {
  name: string;
  method: number;
  crc: number;
  compressed: number;
  size: number;
  local: number;
}

function entries(zip: Buffer): Entry[] {
  // the end of central directory record: its signature, searched for from the end (a comment may follow it)
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('Not a zip');
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const out: Entry[] = [];
  for (let n = 0; n < count; n++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) throw new Error('A damaged zip');
    const nameLength = zip.readUInt16LE(at + 28);
    const extra = zip.readUInt16LE(at + 30);
    const comment = zip.readUInt16LE(at + 32);
    out.push({
      method: zip.readUInt16LE(at + 10),
      crc: zip.readUInt32LE(at + 16),
      compressed: zip.readUInt32LE(at + 20),
      size: zip.readUInt32LE(at + 24),
      local: zip.readUInt32LE(at + 42),
      name: zip.subarray(at + 46, at + 46 + nameLength).toString('utf8'),
    });
    at += 46 + nameLength + extra + comment;
  }
  return out;
}

/** The zip's one file (not a folder), or the one `name` picks: its name and contents. */
export function unzipOne(zip: Buffer, name?: (n: string) => boolean): { name: string; data: Buffer } {
  const files = entries(zip).filter((e) => !e.name.endsWith('/') && (!name || name(e.name)));
  if (files.length !== 1) throw new Error(`The zip has ${files.length} files where one was expected`);
  const e = files[0] as Entry;
  if (e.local + 30 > zip.length || zip.readUInt32LE(e.local) !== 0x04034b50) throw new Error('A damaged zip');
  const start = e.local + 30 + zip.readUInt16LE(e.local + 26) + zip.readUInt16LE(e.local + 28);
  const raw = zip.subarray(start, start + e.compressed);
  if (start + e.compressed > zip.length) throw new Error('A damaged zip');
  // (never inflated past the size the zip says it has)
  const data =
    e.method === 0
      ? Buffer.from(raw)
      : e.method === 8
        ? inflateRawSync(raw, { maxOutputLength: Math.max(1, e.size) })
        : null;
  if (!data) throw new Error(`The zip stores ${e.name} in a way this can't read (method ${e.method})`);
  if (data.length !== e.size || crc32(data) !== e.crc) throw new Error(`${e.name} in the zip is damaged`);
  return { name: e.name, data };
}
