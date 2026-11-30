/**
 * A log file that keeps to a size: past `max` bytes it's moved to `.1` (and `.1` to `.2`, …, the oldest
 * dropped), and a new one begins. Each line is stamped with the time. The supervisor owns its files, so
 * this works on Windows too, where a file held open by another process can't be moved.
 *
 * Logging never takes the supervisor down: a full disk, or a log another program holds so it can't be
 * moved (Windows), loses lines or keeps the file growing, nothing more. Writes after close do nothing.
 */
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';

export class RotatingLog {
  readonly file: string;
  private readonly max: number;
  private readonly keep: number;
  private readonly now: () => Date;
  private fd: number | null = null;
  private size = 0;
  /** A partial line per stream (a child's stdout and stderr are kept apart). */
  private readonly partial = new Map<string, string>();

  constructor(file: string, max = 5 * 1024 * 1024, keep = 3, now: () => Date = () => new Date()) {
    this.file = file;
    this.max = max;
    this.keep = keep;
    this.now = now;
    try {
      mkdirSync(dirname(file), { recursive: true });
      this.open();
    } catch {
      // nowhere to write: lines are dropped
    }
  }

  private open(): void {
    this.fd = openSync(this.file, 'a');
    this.size = fstatSync(this.fd).size;
  }

  /** One line, stamped. */
  line(text: string): void {
    this.put(`${this.now().toISOString()} ${text}\n`);
  }

  /** Output as it comes (a child's stream): each whole line stamped, a partial one kept for the next. */
  chunk(data: string | Buffer, stream = 'out'): void {
    const text = (this.partial.get(stream) ?? '') + data.toString();
    const lines = text.split(/\r?\n/);
    let rest = lines.pop() ?? '';
    for (const l of lines) this.line(l);
    if (rest.length > 64 * 1024) {
      this.line(rest);
      rest = '';
    }
    this.partial.set(stream, rest);
  }

  /** What's left of a stream that ended (a child gone): written as it is. */
  flush(stream = 'out'): void {
    const rest = this.partial.get(stream);
    if (rest) this.line(rest);
    this.partial.delete(stream);
  }

  close(): void {
    if (this.fd === null) return;
    for (const stream of [...this.partial.keys()]) this.flush(stream);
    try {
      closeSync(this.fd);
    } catch {
      // closed already
    }
    this.fd = null;
  }

  private put(text: string): void {
    if (this.fd === null) return;
    const bytes = Buffer.byteLength(text);
    try {
      if (this.size > 0 && this.size + bytes > this.max) this.rotate();
      if (this.fd === null) return;
      writeSync(this.fd, text);
      this.size += bytes;
    } catch {
      // a full disk: the line is lost, the next may fit
    }
  }

  private rotate(): void {
    if (this.fd !== null) closeSync(this.fd);
    this.fd = null;
    try {
      rmSync(`${this.file}.${this.keep}`, { force: true });
      for (let i = this.keep - 1; i >= 1; i--) {
        if (existsSync(`${this.file}.${i}`)) renameSync(`${this.file}.${i}`, `${this.file}.${i + 1}`);
      }
      renameSync(this.file, `${this.file}.1`);
    } catch {
      // another program holds a log (Windows): this one goes on growing until it can be moved
    }
    try {
      this.open();
    } catch {
      this.fd = null;
    }
  }
}
