jest.unmock('syscoinjs-lib');

import { utils as syscoinUtils } from 'syscoinjs-lib';

import { createOwnedUtxoBlockbookRead } from './utxoBlockbookReads';
import { fetchUtxoRead, waitForUtxoRequestSlot } from './utxoReadRetry';

const url = 'https://blockbook.invalid/api/v2/utxo/captured-address';
const current = () => undefined;
const options = (signal = new AbortController().signal) => ({
  method: 'GET',
  signal,
});

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('paces distinct funding parents and the first broadcast on the throttled host', async () => {
  const base = 'https://fragmented.invalid/api/v2';
  const owner = new AbortController();
  const init = options(owner.signal);
  const started = Date.now();
  const deadline = started + 12_000;
  const transport = jest
    .fn()
    .mockResolvedValueOnce(
      new Response('', { status: 429, headers: { 'Retry-After': '2' } })
    )
    .mockImplementation(async () => Response.json({}));
  const read = (path: string) =>
    fetchUtxoRead(
      transport,
      base + path,
      init,
      current,
      deadline,
      true,
      false,
      true
    );
  const first = read('/tx/first');
  await jest.advanceTimersByTimeAsync(2000);
  await first;
  const others = Promise.all([read('/tx/second'), read('/utxo/account')]);
  await jest.advanceTimersByTimeAsync(3999);
  expect(transport).toHaveBeenCalledTimes(3);
  await jest.advanceTimersByTimeAsync(1);
  await others;
  const next = jest.fn();
  const sending = waitForUtxoRequestSlot(
    base + '/sendtx/',
    owner.signal,
    current,
    deadline
  ).then(next);
  await waitForUtxoRequestSlot(
    'https://healthy.invalid/api/v2/sendtx/',
    owner.signal,
    current,
    deadline
  );
  await jest.advanceTimersByTimeAsync(1999);
  expect(next).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  await sending;
  expect(next).toHaveBeenCalledTimes(1);
  expect(transport).toHaveBeenCalledTimes(4);
});

it('honors fresh rate limits without adding old cooldowns after the cadence worked', async () => {
  const base = 'https://renewed-pressure.invalid/api/v2/tx/';
  const started = Date.now();
  const calls: number[] = [];
  const transport = async () => {
    calls.push(Date.now() - started);
    return [1, 5, 9].includes(calls.length)
      ? new Response(null, { status: 429, headers: { 'Retry-After': '4' } })
      : Response.json({});
  };
  const result = (async () => {
    for (let index = 0; index < 7; index++) {
      await fetchUtxoRead(
        transport,
        base + index,
        options(),
        current,
        Date.now() + 12_000,
        true,
        false,
        true
      );
    }
  })().catch((error) => error);
  await jest.advanceTimersByTimeAsync(60_000);
  expect(await result).toBeUndefined();
  expect(calls).toEqual([
    0, 4000, 8000, 12000, 16000, 20000, 24000, 28000, 32000, 36000,
  ]);
});

it('learns the full refill time when Retry-After reports only the remaining second', async () => {
  const base = 'https://partial-refill.invalid/api/v2';
  const started = Date.now();
  const calls: number[] = [];
  let nextToken = started + 2000;
  const owner = new AbortController();
  const deadline = started + 20_000;
  const transport = async () => {
    const now = Date.now();
    calls.push(now - started);
    if (now < nextToken) {
      return new Response('', {
        status: 429,
        headers: { 'Retry-After': String(Math.ceil((nextToken - now) / 1000)) },
      });
    }
    nextToken = now + 3000;
    return Response.json({});
  };
  const run = async () => {
    for (const path of ['/tx/first', '/tx/second', '/utxo/account']) {
      await fetchUtxoRead(
        transport,
        base + path,
        options(owner.signal),
        current,
        deadline,
        true,
        false,
        true
      );
    }
    await waitForUtxoRequestSlot(
      base + '/sendtx/',
      owner.signal,
      current,
      deadline
    );
    expect(Date.now()).toBeGreaterThanOrEqual(nextToken);
  };
  const done = run();
  await jest.advanceTimersByTimeAsync(16_000);
  await done;
  expect(calls).toEqual([0, 2000, 4000, 7000, 10000]);
});

it('retiring a queued funding request leaves the next slot free', async () => {
  const base = 'https://cancel-queue.invalid/api/v2';
  const owner = new AbortController();
  const deadline = Date.now() + 12_000;
  const transport = jest
    .fn()
    .mockResolvedValueOnce(
      new Response('', { status: 429, headers: { 'Retry-After': '2' } })
    )
    .mockResolvedValue(Response.json({}));
  const first = fetchUtxoRead(
    transport,
    base + '/tx/first',
    options(),
    current,
    deadline,
    true,
    false,
    true
  );
  await jest.advanceTimersByTimeAsync(2000);
  await first;
  const waiting = waitForUtxoRequestSlot(
    base + '/sendtx/',
    owner.signal,
    current,
    deadline
  );
  const rejected = expect(waiting).rejects.toHaveProperty('name', 'AbortError');
  owner.abort();
  await rejected;
  const next = fetchUtxoRead(
    transport,
    base + '/utxo/account',
    options(),
    current,
    deadline,
    true,
    false,
    true
  );
  await jest.advanceTimersByTimeAsync(2000);
  await next;
  expect(transport).toHaveBeenCalledTimes(3);
});

it.each(['60', new Date(Date.now() + 60_000).toUTCString()])(
  'does not retry an advertised cooldown beyond the owner deadline (%s)',
  async (retryAfter) => {
    const transport = jest.fn(
      async () =>
        new Response('busy', {
          status: 429,
          headers: { 'Retry-After': retryAfter },
        })
    );
    await expect(
      fetchUtxoRead(transport, url, options(), current, Date.now() + 12_000)
    ).rejects.toThrow('Blockbook read unavailable');
    await jest.advanceTimersByTimeAsync(60_000);
    expect(transport).toHaveBeenCalledTimes(1);
  }
);

it.each(['3', 'date'])(
  'waits for a cooldown within the existing deadline (%s)',
  async (format) => {
    jest.setSystemTime(new Date('2026-11-16T12:00:00Z'));
    const retryAfter =
      format === 'date' ? new Date(Date.now() + 3000).toUTCString() : '3';
    const transport = jest
      .fn()
      .mockResolvedValueOnce(
        new Response('busy', {
          status: 503,
          headers: { 'Retry-After': retryAfter },
        })
      )
      .mockResolvedValue(new Response('{}'));
    const pending = fetchUtxoRead(
      transport,
      url,
      options(),
      current,
      Date.now() + 12_000
    );
    await jest.advanceTimersByTimeAsync(2999);
    expect(transport).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await pending;
    expect(transport).toHaveBeenCalledTimes(2);
  }
);

it.each(['invalid', '1.5', '-1', 'Wed, 01 Jan 2020 00:00:00 GMT'])(
  'uses existing backoff for an unusable cooldown (%s)',
  async (retryAfter) => {
    const transport = jest
      .fn()
      .mockResolvedValueOnce(
        new Response('busy', {
          status: 503,
          headers: { 'Retry-After': retryAfter },
        })
      )
      .mockResolvedValue(new Response('{}'));
    const pending = fetchUtxoRead(transport, url, options(), current);
    await jest.advanceTimersByTimeAsync(1000);
    await pending;
    expect(transport).toHaveBeenCalledTimes(2);
  }
);

it('cancels during a server cooldown without starting another read', async () => {
  const owner = new AbortController();
  const transport = jest.fn(
    async () =>
      new Response('busy', { status: 503, headers: { 'Retry-After': '5' } })
  );
  const pending = fetchUtxoRead(transport, url, options(owner.signal), current);
  const rejected = expect(pending).rejects.toMatchObject({
    name: 'AbortError',
  });
  await jest.advanceTimersByTimeAsync(1001);
  owner.abort();
  await rejected;
  await jest.advanceTimersByTimeAsync(6000);
  expect(transport).toHaveBeenCalledTimes(1);
});

it('observes a response when transport aborts synchronously during dispatch', async () => {
  const controller = new AbortController();
  const response = new Response('{}');
  const cancel = jest.spyOn(response.body!, 'cancel');
  const transport = jest.fn(async () => {
    controller.abort();
    return response;
  });
  await expect(
    fetchUtxoRead(transport, url, options(controller.signal), current)
  ).rejects.toMatchObject({ name: 'AbortError' });
  await jest.advanceTimersByTimeAsync(0);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(transport).toHaveBeenCalledTimes(1);
});

it.each([429, 503])(
  'retries only the same GET after HTTP %s and cancels its body',
  async (status) => {
    const refused = new Response('unavailable', { status });
    const cancel = jest.spyOn(refused.body!, 'cancel');
    const success = new Response('{}');
    const transport = jest
      .fn()
      .mockResolvedValueOnce(refused)
      .mockResolvedValue(success);
    const init = options();
    const pending = fetchUtxoRead(transport, url, init, current);
    await jest.advanceTimersByTimeAsync(999);
    expect(transport).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toBe(success);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls).toEqual([
      [url, init],
      [url, init],
    ]);
  }
);

it('recovers one Fetch connection failure on the same owned SDK quote route', async () => {
  const transport = jest
    .fn(async (request: string) => {
      const response = new Response('[]');
      Object.defineProperty(response, 'url', { value: request });
      return response;
    })
    .mockRejectedValueOnce(new TypeError('Failed to fetch'));
  const signal = options().signal;
  const owned = createOwnedUtxoBlockbookRead(
    {
      kind: 'wallet',
      url: 'https://blockbook.invalid',
      address: 'captured-address',
      xpub: '',
    },
    signal,
    current,
    transport
  );
  const pending = syscoinUtils.fetchBackendUTXOS(
    'https://blockbook.invalid',
    'captured-address',
    undefined,
    owned
  );
  await jest.advanceTimersByTimeAsync(1000);
  await expect(pending).resolves.toMatchObject({
    addressOrXpub: 'captured-address',
  });
  expect(transport.mock.calls.map(([request]) => request)).toEqual([url, url]);
});

it('exhausts four attempts once even inside an actual SDK funding read', async () => {
  const cancelled: jest.SpyInstance[] = [];
  const transport = jest.fn(async () => {
    const response = new Response('busy', { status: 503 });
    cancelled.push(jest.spyOn(response.body!, 'cancel'));
    return response;
  });
  const init = options();
  const owned = createOwnedUtxoBlockbookRead(
    {
      kind: 'wallet',
      url: 'https://blockbook.invalid',
      address: 'captured-address',
      xpub: '',
    },
    init.signal,
    current,
    transport
  );
  const pending = syscoinUtils.fetchBackendUTXOS(
    'https://blockbook.invalid',
    'captured-address',
    undefined,
    owned
  );
  const rejected = expect(pending).rejects.toMatchObject({
    code: 'UTXO_FUNDING_UNAVAILABLE',
  });
  await jest.advanceTimersByTimeAsync(7_000);
  await rejected;
  expect(transport).toHaveBeenCalledTimes(4);
  expect(cancelled.every((cancel) => cancel.mock.calls.length === 1)).toBe(
    true
  );
  await jest.advanceTimersByTimeAsync(30_000);
  expect(transport).toHaveBeenCalledTimes(4);
});

it.each([
  new Error('503 Service Unavailable'),
  Object.assign(new Error('Too many requests'), {
    status: 429,
    response: { status: 503 },
  }),
])(
  'does not interpret a thrown transport error as an HTTP retry response',
  async (error) => {
    const transport = jest.fn().mockRejectedValue(error);
    const init = options();
    await expect(
      syscoinUtils.retryWithBackoff(
        () => fetchUtxoRead(transport, url, init, current),
        0,
        init.signal
      )
    ).rejects.toThrow('Blockbook read unavailable');
    expect(transport).toHaveBeenCalledTimes(1);
  }
);

it('does not retry parsing errors or other HTTP statuses', async () => {
  for (const status of [200, 400, 401, 500, 502]) {
    const response = new Response('{', { status });
    const transport = jest.fn().mockResolvedValue(response);
    await expect(
      (await fetchUtxoRead(transport, url, options(), current)).json()
    ).rejects.toThrow();
    expect(transport).toHaveBeenCalledTimes(1);
  }
});

it('refuses POST, a missing signal, or a GET body without invoking transport', async () => {
  const transport = jest.fn();
  for (const init of [
    { ...options(), method: 'POST' },
    { method: 'GET' },
    { ...options(), body: 'raw bytes' },
  ])
    await expect(fetchUtxoRead(transport, url, init, current)).rejects.toThrow(
      'Invalid'
    );
  expect(transport).not.toHaveBeenCalled();
});

it('cancels a backoff at the existing owner deadline without restarting a timer', async () => {
  const controller = new AbortController();
  const transport = jest.fn(async () => new Response('busy', { status: 503 }));
  setTimeout(() => controller.abort(), 1_500);
  const pending = fetchUtxoRead(
    transport,
    url,
    options(controller.signal),
    current
  );
  const rejected = expect(pending).rejects.toMatchObject({
    name: 'AbortError',
  });
  await jest.advanceTimersByTimeAsync(1_500);
  await rejected;
  await jest.advanceTimersByTimeAsync(10_000);
  expect(transport).toHaveBeenCalledTimes(2);
});

it('checks retirement before the next attempt without sending another request', async () => {
  let active = true;
  const transport = jest.fn(async () => new Response('busy', { status: 429 }));
  const pending = fetchUtxoRead(transport, url, options(), () => {
    if (!active) throw new Error('Owner retired');
  });
  const rejected = expect(pending).rejects.toThrow('Owner retired');
  await jest.advanceTimersByTimeAsync(0);
  active = false;
  await jest.advanceTimersByTimeAsync(1_000);
  await rejected;
  expect(transport).toHaveBeenCalledTimes(1);
});

it.each(['abort', 'retire'])(
  'discards a late response after %s',
  async (operation) => {
    const controller = new AbortController();
    let active = true,
      resolve!: (response: Response) => void;
    const transport = jest.fn(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        })
    );
    const pending = fetchUtxoRead(
      transport,
      url,
      options(controller.signal),
      () => {
        if (!active) throw new Error('Owner retired');
      }
    );
    const rejected = expect(pending).rejects.toThrow();
    if (operation === 'abort') controller.abort();
    else active = false;
    const late = new Response('{}');
    const cancel = jest.spyOn(late.body!, 'cancel');
    resolve(late);
    await rejected;
    await jest.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledTimes(1);
  }
);
