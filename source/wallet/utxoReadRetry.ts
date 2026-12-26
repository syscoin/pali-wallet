import { utils as syscoinUtils } from 'syscoinjs-lib';

import {
  abortable,
  cancelResponseBody,
  checkAborted,
} from '../shared/boundedHttp.ts';

export const UTXO_RAW_TX_BATCH_SIZE = 25;

class RetryableBlockbookRead extends Error {
  readonly status: 429 | 503;
  constructor(status: 429 | 503) {
    super('Blockbook temporarily unavailable');
    this.status = status;
  }
}

function retryNotBefore(value: string | null): number {
  if (!value) return 0;
  const text = value.trim();
  if (/^\d+$/.test(text)) {
    const seconds = Number(text);
    return Number.isSafeInteger(seconds) &&
      seconds <= Number.MAX_SAFE_INTEGER / 1000
      ? Date.now() + seconds * 1000
      : Infinity;
  }
  if (
    !/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(
      text
    )
  )
    return 0;
  const date = Date.parse(text);
  return Number.isFinite(date) ? Math.max(Date.now(), date) : 0;
}

// Blockbook charges funding reads and sendtx to the same client bucket.
// Keep its observed refill interval only while the wallet is actively using it.
const throttledOrigins = new Map<
  string,
  {
    expires: number;
    interval: number;
    lastLimit: number;
    next: number;
    successfulReads: number;
  }
>();
const IDLE_EXPIRY_MS = 60_000;

export function isUtxoOriginPaced(origin: string) {
  const state = throttledOrigins.get(origin);
  return state !== undefined && Date.now() < state.expires;
}

function observeFundingRateLimit(url: string, retryAt: number) {
  const now = Date.now();
  for (const [origin, state] of throttledOrigins) {
    if (state.expires <= now) throttledOrigins.delete(origin);
  }
  const origin = new URL(url).origin;
  const previous = throttledOrigins.get(origin);
  const remaining = Math.max(retryAt - now, 1000);
  // The first successful retry followed by another 429 is evidence that our
  // cadence is too fast. Once multiple reads succeed, treat a new 429 as fresh
  // pressure and honor its cooldown without accumulating earlier cooldowns.
  const interval =
    previous?.successfulReads === 1 &&
    now - previous.lastLimit >= previous.interval
      ? previous.interval + remaining
      : Math.max(previous?.interval ?? 0, remaining);
  throttledOrigins.set(origin, {
    interval,
    lastLimit: now,
    successfulReads: 0,
    next: Math.max(previous?.next ?? 0, now + interval),
    expires: now + IDLE_EXPIRY_MS,
  });
}

async function waitUntil(time: number, signal: AbortSignal) {
  const wait = time - Date.now();
  if (wait <= 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await abortable(
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, wait);
      }),
      signal
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function waitForUtxoRequestSlot(
  url: string,
  signal: AbortSignal,
  assertCurrent: () => void,
  deadline: number
) {
  const origin = new URL(url).origin;
  // Recheck at wake-up: two waiting parents must not spend the same slot.
  for (;;) {
    checkAborted(signal);
    assertCurrent();
    const now = Date.now();
    const state = throttledOrigins.get(origin);
    if (now >= deadline) throw new Error('Blockbook request timed out');
    if (!state || now >= state.expires) return;
    if (state.next >= deadline) throw new Error('Blockbook request timed out');
    if (state.next <= now) {
      state.next = now + state.interval;
      state.expires = now + IDLE_EXPIRY_MS;
      return;
    }
    await waitUntil(state.next, signal);
  }
}

/** Retry only read responses, inside the caller's existing ownership and time budget. */
export async function fetchUtxoRead(
  transport: (input: string, initOptions: RequestInit) => Promise<Response>,
  url: string,
  init: RequestInit,
  assertCurrent: () => void,
  deadline = Date.now() + 12_000,
  retry = true,
  retryNetworkFailure = false,
  paceFunding = false
): Promise<Response> {
  const signal = init.signal;
  if (
    typeof url !== 'string' ||
    init.method !== 'GET' ||
    !signal ||
    (init.body !== undefined && init.body !== null) ||
    !Number.isFinite(deadline)
  )
    throw new Error('Invalid Blockbook read request');
  return retryRead(
    transport,
    url,
    { ...init, method: 'GET', signal },
    assertCurrent,
    deadline,
    retry,
    retryNetworkFailure,
    paceFunding
  );
}

// A raw-parent lookup is idempotent. Submission POSTs cannot enter this retry policy.
export function fetchUtxoRawTxPage(
  transport: (input: string, initOptions: RequestInit) => Promise<Response>,
  base: string,
  txids: readonly string[],
  init: RequestInit & { signal: AbortSignal },
  assertCurrent: () => void,
  deadline: number
) {
  if (
    !txids.length ||
    txids.length > UTXO_RAW_TX_BATCH_SIZE ||
    new Set(txids).size !== txids.length ||
    !txids.every(
      (txid) => typeof txid === 'string' && /^[a-f0-9]{64}$/.test(txid)
    )
  )
    throw new Error('Invalid Blockbook parent transaction batch');
  return retryRead(
    transport,
    base + '/api/v2/rawtxs',
    {
      ...init,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ txids }),
    },
    assertCurrent,
    deadline,
    true,
    false,
    true
  );
}

async function retryRead(
  transport: (input: string, initOptions: RequestInit) => Promise<Response>,
  url: string,
  init: RequestInit & { signal: AbortSignal },
  assertCurrent: () => void,
  deadline: number,
  retry: boolean,
  retryNetworkFailure: boolean,
  paceFunding: boolean
): Promise<Response> {
  const { signal } = init;
  const request = Object.freeze(init);
  let notBefore = 0;
  let retriedNetworkFailure = false;
  const check = () => {
    checkAborted(signal);
    assertCurrent();
    checkAborted(signal);
  };
  try {
    const origin = paceFunding ? new URL(url).origin : undefined;
    return await syscoinUtils.retryWithBackoff(
      async () => {
        try {
          check();
          if (Date.now() >= deadline || notBefore >= deadline)
            throw new Error('Blockbook read unavailable');
          if (notBefore > Date.now()) await waitUntil(notBefore, signal);
          if (origin && throttledOrigins.has(origin))
            await waitForUtxoRequestSlot(url, signal, check, deadline);
          const pacing = origin && throttledOrigins.get(origin);
          check();
          if (Date.now() >= deadline)
            throw new Error('Blockbook read unavailable');
          const pending = transport(url, request).then(
            (response) => {
              try {
                check();
                return response;
              } catch (error) {
                cancelResponseBody(response);
                throw error;
              }
            },
            (error) => {
              check();
              if (
                retry &&
                retryNetworkFailure &&
                !retriedNetworkFailure &&
                error instanceof TypeError
              ) {
                retriedNetworkFailure = true;
                // Use a slot from the existing SDK backoff budget.
                throw new RetryableBlockbookRead(503);
              }
              throw error;
            }
          );
          // A transport may synchronously abort before abortable can observe it.
          void pending.catch(() => undefined);
          const response = await abortable(pending, signal);
          try {
            check();
          } catch (error) {
            cancelResponseBody(response);
            throw error;
          }
          if (retry && (response.status === 429 || response.status === 503)) {
            notBefore = retryNotBefore(response.headers.get('retry-after'));
            cancelResponseBody(response);
            if (notBefore >= deadline)
              throw new Error('Blockbook read unavailable');
            if (paceFunding && response.status === 429)
              observeFundingRateLimit(url, notBefore);
            throw new RetryableBlockbookRead(response.status);
          }
          if (response.ok && pacing && pacing.successfulReads < 2)
            pacing.successfulReads++;
          return response;
        } catch (error) {
          // Only explicitly classified failures may reach the SDK retry policy.
          if (error instanceof RetryableBlockbookRead) throw error;
          throw new Error('Blockbook read unavailable');
        }
      },
      0,
      signal
    );
  } catch {
    check();
    // Do not let an enclosing SDK read restart an exhausted four-attempt budget.
    throw new Error('Blockbook read unavailable');
  }
}
