/**
 * A log file that keeps to a size: past `max` bytes it's moved to `.1` (and `.1` to `.2`, …, the oldest
 * dropped), and a new one begins. Each line is stamped with the time. The supervisor owns its files, so
 * this works on Windows too, where a file held open by another process can't be moved.
 */
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';

export class RotatingLog {
  readonly file: string;
  private readonly max: number;
  private readonly keep: number;
  private readonly now: () => Date;
  private fd: number;
  private size: number;
  private partial = '';

  constructor(file: string, max = 5 * 1024 * 1024, keep = 3, now: () => Date = () => new Date()) {
    this.file = file;
    this.max = max;
    this.keep = keep;
    this.now = now;
    mkdirSync(dirname(file), { recursive: true });
    this.fd = openSync(file, 'a');
    this.size = fstatSync(this.fd).size;
  }

  /** One line, stamped. */
  line(text: string): void {
    this.put(`${this.now().toISOString()} ${text}\n`);
  }

  /** Output as it comes (a child's stdout): each whole line stamped, a partial one kept for the next. */
  chunk(data: string | Buffer): void {
    const text = this.partial + data.toString();
    const lines = text.split(/\r?\n/);
    this.partial = lines.pop() ?? '';
    for (const l of lines) this.line(l);
    if (this.partial.length > 64 * 1024) {
      this.line(this.partial);
      this.partial = '';
    }
  }

  close(): void {
    if (this.partial) this.line(this.partial);
    this.partial = '';
    closeSync(this.fd);
  }

  private put(text: string): void {
    const bytes = Buffer.byteLength(text);
    if (this.size > 0 && this.size + bytes > this.max) this.rotate();
    writeSync(this.fd, text);
    this.size += bytes;
  }

  private rotate(): void {
    closeSync(this.fd);
    rmSync(`${this.file}.${this.keep}`, { force: true });
    for (let i = this.keep - 1; i >= 1; i--) {
      if (existsSync(`${this.file}.${i}`)) renameSync(`${this.file}.${i}`, `${this.file}.${i + 1}`);
    }
    renameSync(this.file, `${this.file}.1`);
    this.fd = openSync(this.file, 'a');
    this.size = 0;
  }
}
