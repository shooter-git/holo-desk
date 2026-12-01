/**
 * The latest of each key's jobs (a space made in a worker, say): one asked for before another for the
 * same key, or before the key was let go of, is known for what it is when it comes back.
 */
export class Latest {
  private made = new Map<string, number>();
  private count = 0;

  /** A new job for the key: it's the latest now. */
  next(key: string): number {
    this.count++;
    this.made.set(key, this.count);
    return this.count;
  }

  /** Whether a job is still the key's latest. */
  is(key: string, job: number): boolean {
    return this.made.get(key) === job;
  }

  /** The key let go of: none of its jobs so far is its latest. */
  forget(key: string): void {
    this.made.delete(key);
  }
}
