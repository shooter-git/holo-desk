/**
 * Reading a ZIP's entries from a file (stored or deflated, ZIP64 too) at offsets through a file
 * descriptor, so an archive of many gigabytes is never in memory: the list of entries, and one entry
 * copied out, streamed, never past the size its central directory says. A sample pack's ZIP is unpacked
 * whole (pack-import.ts's extractZip), a song file's (song-file.ts) only the entries it names.
 */
import { closeSync, createReadStream, createWriteStream, fstatSync, openSync, readSync } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createInflateRaw } from 'node:zlib';

export interface ZipEntry {
  /** As the archive names it ("/" between folders; a folder's ends with "/"). */
  name: string;
  /** 0: stored, 8: deflated (anything else is refused when it's read). */
  method: number;
  /** Bit 0: encrypted. */
  flags: number;
  /** The CRC-32 of its unpacked bytes. */
  crc: number;
  /** Its size in the archive, and unpacked. */
  compressed: number;
  length: number;
  /** Where its local header starts in the archive, and where its bytes start (they end at dataAt + compressed). */
  headerAt: number;
  dataAt: number;
}

export interface ZipLimits {
  /** Entries, at most: more and it's refused before any is read (a file made to tie the reader up). */
  maxEntries?: number;
  /** The central directory's bytes, at most: it's read in one piece. */
  maxDirectory?: number;
}

/** A reader of a ZIP file's bytes at offsets (from openZip). */
export interface ZipFile {
  size: number;
  read(at: number, length: number): Buffer;
  close(): void;
}

export function openZip(path: string): ZipFile {
  const fd = openSync(path, 'r');
  const size = fstatSync(fd).size;
  return {
    size,
    read(at, length) {
      const b = Buffer.alloc(length);
      let got = 0;
      while (got < length) {
        const n = readSync(fd, b, got, length - got, at + got);
        if (!n) throw new Error('Damaged ZIP file');
        got += n;
      }
      return b;
    },
    close: () => closeSync(fd),
  };
}

/** The archive's entries, from its central directory (refused past `limits`, before it's read). */
export function zipEntries(zip: ZipFile, limits: ZipLimits = {}): ZipEntry[] {
  const maxEntries = limits.maxEntries ?? Number.POSITIVE_INFINITY;
  const maxDirectory = limits.maxDirectory ?? Number.POSITIVE_INFINITY;
  const { size, read } = zip;
  // the end record: in the last 22 bytes and its comment (up to 64 KB)
  const tailLength = Math.min(size, 22 + 65535);
  if (tailLength < 22) throw new Error('Not a ZIP file');
  const tail = read(size - tailLength, tailLength);
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('Not a ZIP file');
  let count = tail.readUInt16LE(end + 10);
  let cdSize = tail.readUInt32LE(end + 12);
  let cdAt = tail.readUInt32LE(end + 16);
  // ZIP64: a locator just before the end record points to the 64-bit end record
  const locator = size - tailLength + end - 20;
  if (locator >= 0 && read(locator, 4).readUInt32LE(0) === 0x07064b50) {
    const record = read(Number(read(locator + 8, 8).readBigUInt64LE(0)), 56);
    if (record.readUInt32LE(0) !== 0x06064b50) throw new Error('Damaged ZIP file');
    count = Number(record.readBigUInt64LE(32));
    cdSize = Number(record.readBigUInt64LE(40));
    cdAt = Number(record.readBigUInt64LE(48));
  }
  if (count > maxEntries) throw new Error(`Too many files in the ZIP (${count})`);
  if (cdSize > maxDirectory) throw new Error('The ZIP’s list of files is too big');
  if (cdAt + cdSize > size) throw new Error('Damaged ZIP file');
  const cd = read(cdAt, cdSize);
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > cd.length || cd.readUInt32LE(at) !== 0x02014b50) throw new Error('Damaged ZIP file');
    const flags = cd.readUInt16LE(at + 8);
    const method = cd.readUInt16LE(at + 10);
    const crc = cd.readUInt32LE(at + 16);
    let compressed = cd.readUInt32LE(at + 20);
    let length = cd.readUInt32LE(at + 24);
    const nameLen = cd.readUInt16LE(at + 28);
    const extraLen = cd.readUInt16LE(at + 30);
    const commentLen = cd.readUInt16LE(at + 32);
    let local = cd.readUInt32LE(at + 42);
    const name = cd.toString('utf8', at + 46, at + 46 + nameLen);
    // ZIP64's extra field: the 64-bit size, compressed size and offset, each whose 32-bit field is full
    for (let x = at + 46 + nameLen; x + 4 <= at + 46 + nameLen + extraLen; ) {
      const id = cd.readUInt16LE(x);
      const len = cd.readUInt16LE(x + 2);
      if (id === 0x0001) {
        let p = x + 4;
        const next = () => {
          if (p + 8 > x + 4 + len) throw new Error('Damaged ZIP file');
          const v = Number(cd.readBigUInt64LE(p));
          p += 8;
          return v;
        };
        if (length === 0xffffffff) length = next();
        if (compressed === 0xffffffff) compressed = next();
        if (local === 0xffffffff) local = next();
      }
      x += 4 + len;
    }
    at += 46 + nameLen + extraLen + commentLen;
    if (local + 30 > size) throw new Error('Damaged ZIP file');
    const head = read(local, 30);
    if (head.readUInt32LE(0) !== 0x04034b50) throw new Error('Damaged ZIP file');
    const dataAt = local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
    if (dataAt + compressed > size) throw new Error('Damaged ZIP file');
    entries.push({ name, method, flags, crc, compressed, length, headerAt: local, dataAt });
  }
  return entries;
}

/**
 * One entry copied out to `out`, streamed (stored or deflated): refused when it's encrypted, packed
 * some other way, unpacks to anything but the size the archive says (a file can't unpack to more), or
 * its bytes aren't the ones its CRC says.
 */
export async function extractEntry(path: string, entry: ZipEntry, out: string): Promise<void> {
  if (entry.flags & 1) throw new Error(`${entry.name} is encrypted`);
  if (entry.method !== 0 && entry.method !== 8)
    throw new Error(`${entry.name} uses a ZIP compression HO[LO] doesn't read (method ${entry.method})`);
  if (entry.method === 0 && entry.compressed !== entry.length) throw new Error(`Damaged ZIP file (${entry.name})`);
  let written = 0;
  let crc = 0;
  // counts what comes out, and stops the moment it's more than the archive said
  const limit = new Transform({
    transform(chunk: Buffer, _enc, done) {
      written += chunk.length;
      crc = crc32(chunk, crc);
      if (written > entry.length) done(new Error(`Damaged ZIP file (${entry.name} is bigger than it says)`));
      else done(null, chunk);
    },
  });
  const source =
    entry.compressed > 0
      ? createReadStream(path, { start: entry.dataAt, end: entry.dataAt + entry.compressed - 1 })
      : Readable.from([]);
  if (entry.method === 8) await pipeline(source, createInflateRaw(), limit, createWriteStream(out));
  else await pipeline(source, limit, createWriteStream(out));
  if (written !== entry.length || crc >>> 0 !== entry.crc >>> 0) throw new Error(`Damaged ZIP file (${entry.name})`);
}
