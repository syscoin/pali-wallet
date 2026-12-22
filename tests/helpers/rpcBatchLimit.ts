import assert from 'node:assert/strict';

type Endpoint = { chainId: number; url: string };
type Read = (
  endpoint: Endpoint,
  requests: { method: 'eth_getBalance'; params: string[] }[],
  fetcher: (url: string, init: RequestInit) => Promise<Response>
) => Promise<PromiseSettledResult<unknown>[]>;

// Each call creates and disposes a real host reader. Only endpoint metadata survives.
export async function checkRpcBatchLimit(read: Read) {
  const endpoint = { url: 'https://rpc.invalid/', chainId: 31337 };
  const started = Promise.withResolvers<void>();
  const held = Promise.withResolvers<Response>();
  const refuse = (limit: number) =>
    Response.json({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'batch limit ' + limit },
    });
  const widths: number[] = [];
  let sequence = 0;
  const run = async (count: number, site = endpoint) => {
    const offset = ++sequence * 100;
    const requests = Array.from({ length: count }, (_, i) => ({
      method: 'eth_getBalance' as const,
      params: ['0x' + (offset + i).toString(16).padStart(40, '0'), 'latest'],
    }));
    const replies = await read(site, requests, async (url, init) => {
      assert.equal(url, site.url);
      const rows = JSON.parse(String(init.body));
      const ok = (id: number, n: number) => ({
        jsonrpc: '2.0',
        id,
        result: '0x' + n.toString(16),
      });
      if (!Array.isArray(rows)) {
        assert.equal(rows.method, 'eth_chainId');
        return Response.json(ok(rows.id, site.chainId));
      }
      widths.push(rows.length);
      if (widths.length === 1) {
        started.resolve();
        return held.promise;
      }
      if (widths.length === 2) return refuse(3);
      return Response.json(
        rows.map((row) => ok(row.id, Number(row.params[0]))).reverse()
      );
    });
    assert.deepEqual(
      Array.from(replies, (row) => row.status === 'fulfilled' && row.value),
      requests.map((_, i) => '0x' + (offset + i).toString(16))
    );
  };

  const original = Date.now;
  let now = 100000;
  Date.now = () => now;
  try {
    const older = run(18);
    await Promise.race([started.promise, older]);
    await run(18);
    now += 7000;
    held.resolve(refuse(6));
    await older;
    assert.deepEqual(widths, [18, 18, ...Array(12).fill(3)]);
    const before = widths.length;

    // The late hint renews the smaller restriction for a fresh reader.
    now += 29999;
    await run(6);
    await run(6, { ...endpoint, url: 'https://other.invalid/' });
    await run(6, { ...endpoint, chainId: 31338 });
    now++;
    await run(6);
    assert.deepEqual(widths.slice(before), [3, 3, 6, 6, 6]);
  } finally {
    held.resolve(refuse(6));
    Date.now = original;
  }
}
