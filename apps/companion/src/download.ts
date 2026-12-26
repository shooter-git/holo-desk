/**
 * A file the build needs, whole. A server now and then answers with an error, or not at all, for a
 * minute or two: it's asked again a few times (after 2, 4, 8, 16, then every 30 seconds). Whoever asked
 * checks what came against the release it expects.
 */
export async function download(
  url: string,
  { tries = 8, wait = 2000, get = fetch }: { tries?: number; wait?: number; get?: typeof fetch } = {},
): Promise<Buffer> {
  for (let n = 1; ; n++) {
    let why: string;
    try {
      const res = await get(url);
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      await res.body?.cancel();
      why = `the server answered ${res.status}`;
      // (it isn't there, or isn't for us: asking again changes nothing)
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) n = tries;
    } catch (err) {
      why = err instanceof Error ? err.message : String(err);
    }
    if (n >= tries) throw new Error(`${url} couldn’t be fetched: ${why}`);
    console.log(`${url}: ${why}; trying again`);
    await new Promise((done) => setTimeout(done, Math.min(30_000, wait * 2 ** (n - 1))));
  }
}
