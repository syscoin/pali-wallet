import { boundedResponseText, ResponseSizeLimitError } from '../src/platformRpc.ts';
import { createNativeCoinQuoteReader } from '../src/portfolio/nativeCoinQuote.ts';
import { BLOCKBOOK_TICKER_PATH } from '../../../source/shared/nativeCoinQuotes.ts';
import { abortable } from '../../../source/shared/boundedHttp.ts';
import type { OwnedPrivacyPullTransport } from '../src/privacy/nativePrivacyPoolSync.ts';
import { HTTP_CASES, HTTP_SNAPSHOT_REJECTIONS, QUOTE_EARLY_REJECTIONS, STALLED_QUOTE_ROUTE, PUBLIC_SNAPSHOT_FIXTURE_BODY,
  type HttpBuild, type HttpCase, type HttpLaunch, type HttpReport, type HttpSnapshotFailureDetail } from './http-contract.ts';

type FetchPort = (url: string, init: RequestInit) => Promise<Response>;
function assert(condition: unknown): asserts condition { if (!condition) throw Error('HTTP_QUALIFICATION_FAILED'); }
const TIMEOUT = 8_000;
export class HttpQualificationError extends Error {
  readonly failedCase: HttpCase;
  readonly failureDetail: HttpSnapshotFailureDetail | null;
  constructor(failedCase: HttpCase, detail: HttpSnapshotFailureDetail | null) {
    super('HTTP_QUALIFICATION_FAILED'); this.failedCase = failedCase;
    this.failureDetail = detail && Object.freeze({ ...detail });
  }
}

type SnapshotObservation = Omit<HttpSnapshotFailureDetail, 'rejection'> &
  Readonly<{ rejection?: HttpSnapshotFailureDetail['rejection'] }>;
function snapshotRejection(error: unknown): HttpSnapshotFailureDetail['rejection'] {
  const code = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
  if (HTTP_SNAPSHOT_REJECTIONS.includes(code)) return code;
  if (error instanceof Error) {
    if (error.name === 'AbortError') return 'abort';
    if (error.message === 'HTTP_QUALIFICATION_TIMEOUT') return 'timeout';
    if (error.message === 'HTTP_QUALIFICATION_FAILED') return 'assertion';
  }
  return 'other';
}

/** Exact existing bridge checks; observations contain no body, URL or raw error. */
export async function qualifyNativeSnapshotBridge(
  transport: Pick<OwnedPrivacyPullTransport, 'prepareSnapshot'>, origin: string, signal: AbortSignal,
  observe: (detail: SnapshotObservation) => void
): Promise<void> {
  let detail: SnapshotObservation = { stage: 'prepare', status: null, byteCount: null,
    chunkKind: 'unobserved', chunkBytes: null, mismatchIndex: null };
  const update = (next: Partial<SnapshotObservation>) => { detail = { ...detail, ...next }; observe(Object.freeze(detail)); };
  const bounded = (value: unknown, maximum: number): number | null => typeof value === 'number' &&
    Number.isInteger(value) && value >= 0 && value <= maximum ? value : null;
  update({});
  try {
    const handle = transport.prepareSnapshot('eth-1', origin, signal);
    const check = () => assert(!signal.aborted);
    const expected = new TextEncoder().encode(PUBLIC_SNAPSHOT_FIXTURE_BODY);
    const chunkDetail = (chunk: unknown, offset: number): Pick<SnapshotObservation, 'chunkKind' | 'chunkBytes' | 'mismatchIndex'> => {
      const mismatch = chunk instanceof Uint8Array ? chunk.findIndex((byte, index) => byte !== expected[offset + index]) : -1;
      return { chunkKind: chunk === null ? 'null' : chunk === undefined ? 'undefined' : chunk instanceof Uint8Array ? 'uint8array' : chunk instanceof ArrayBuffer ? 'arraybuffer' : 'other',
        chunkBytes: bounded(chunk instanceof Uint8Array || chunk instanceof ArrayBuffer ? chunk.byteLength : null, 16 * 1024 * 1024),
        mismatchIndex: mismatch < 0 ? null : bounded(offset + mismatch, 16 * 1024 * 1024) };
    };
    let offset = 0;
    let operationFailed = false;
    try {
      update({ stage: 'start' });
      const info = await abortable(handle.start(check), signal);
      update({ stage: 'metadata', status: bounded(info?.status, 599), byteCount: bounded(info?.byteCount, 16 * 1024 * 1024) });
      assert(info.status === 200 && info.byteCount === expected.byteLength);
      for (const size of [64 * 1024, expected.byteLength - 64 * 1024]) {
        update({ stage: offset === 0 ? 'first-pull' : 'last-pull', chunkKind: 'unobserved', chunkBytes: null, mismatchIndex: null });
        const chunk = await abortable(handle.pull(check), signal);
        update(chunkDetail(chunk, offset));
        assert(chunk instanceof Uint8Array && chunk.byteLength === size && chunk.every((byte, index) => byte === expected[offset + index]));
        offset += size;
      }
      update({ stage: 'eof', chunkKind: 'unobserved', chunkBytes: null, mismatchIndex: null });
      const end = await abortable(handle.pull(check), signal);
      update(chunkDetail(end, offset));
      assert(end === null);
    } catch (error) {
      operationFailed = true;
      const rejection = snapshotRejection(error);
      update({ rejection: rejection === 'abort' && signal.aborted && snapshotRejection(signal.reason) === 'timeout' ? 'timeout' : rejection });
      throw error;
    } finally {
      const previous = detail;
      // Keep the primary failure visible while retirement drains. Only a
      // healthy operation can first fail in release itself.
      if (!operationFailed) update({ stage: 'release' });
      try { await handle.release(); }
      catch (error) { if (!operationFailed) throw error; }
      if (!operationFailed) { detail = previous; observe(Object.freeze(detail)); }
    }
  } catch (error) { throw new HttpQualificationError('public-snapshot-bridge', { ...detail, rejection: detail.rejection ?? snapshotRejection(error) }); }
}

/** Native streaming boundaries are arbitrary; consume exactly the public prefix. */
async function readStart(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal): Promise<void> {
  const expected = [115, 116, 97, 114, 116];
  let offset = 0;
  for (let reads = 0; offset < expected.length && reads < 16; reads++) {
    const chunk = await reader.read();
    assert(!signal.aborted && !chunk.done && chunk.value instanceof Uint8Array && chunk.value.byteLength <= expected.length - offset);
    for (const byte of chunk.value) assert(byte === expected[offset++]);
  }
  assert(offset === expected.length);
}

const owned = async <T>(fn: (signal: AbortSignal, abort: () => void) => Promise<T>, timeout = TIMEOUT): Promise<T> => {
  const controller = new AbortController();
  let timer!: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = Error('HTTP_QUALIFICATION_TIMEOUT');
      controller.abort(error); reject(error);
    }, timeout);
  });
  try { return await Promise.race([fn(controller.signal, () => controller.abort()), deadline]); }
  finally { controller.abort(); clearTimeout(timer); }
};

/** Allow the native 25s deadline to settle; a hung bridge still fails this 30s guard. */
export function qualifyNativeSnapshot(
  transport: Pick<OwnedPrivacyPullTransport, 'prepareSnapshot'>, origin: string,
  observe: (detail: SnapshotObservation) => void
): Promise<void> {
  return owned(signal => qualifyNativeSnapshotBridge(transport, origin, signal, observe), 30_000);
}

/** Uses the production adapter and real Expo cookie jar, never global fetch. */
export async function qualifyNativeHttp(options: Readonly<{
  launch: HttpLaunch; build: HttpBuild; walletFetch: FetchPort; cookieFetch: FetchPort;
  snapshotTransport: Pick<OwnedPrivacyPullTransport, 'prepareSnapshot'>;
  phase: HttpReport['phase']; scenario: HttpReport['scenario']; platform: HttpReport['platform'];
  sessionId: string; networkCalls: () => number;
}>): Promise<HttpReport> {
  const { launch, walletFetch, cookieFetch } = options;
  const url = (route: string) => `http://127.0.0.1:${launch.port}/${launch.token}/${route}?q=exact`;
  const query = (route: string, fetcher = walletFetch, credentials: RequestCredentials = 'omit') => owned(async (signal) => {
    const response = await fetcher(url(route), { method: 'GET', signal, credentials, redirect: 'error', cache: 'no-store' });
    assert(response.ok && response.url === url(route) && !response.redirected);
    const text = await boundedResponseText(response, signal, 1024);
    assert(text === '{"ok":true}');
  });
  let currentCase: HttpCase = 'exact-get-url';
  const snapshotObservation: { current: SnapshotObservation | null } = { current: null };
  try {
  await query('exact');
  currentCase = 'client-identification';
  await owned(async signal => {
    const response = await walletFetch(url('identify'), { method: 'POST', signal,
      headers: { Authorization: 'Bearer public-http-fixture' }, body: 'pali-http-identity-fixture' });
    assert(response.ok && await boundedResponseText(response, signal, 1024) === '{"ok":true}');
  });
  currentCase = 'redirect-refused';
  await owned(async (signal) => {
    let rejected = false;
    try { await walletFetch(url('redirect'), { method: 'GET', signal, redirect: 'error', credentials: 'omit' }); }
    catch { rejected = true; }
    assert(rejected && !signal.aborted);
  });
  // Positive control seeds a PUBLIC cookie through the same Expo native jar.
  // Production walletFetch always omits cookies and is used for the actual test.
  currentCase = 'seeded-cookie-omitted';
  await query('seed', cookieFetch, 'include');
  try {
    await query('cookie-present', cookieFetch, 'include');
    await query('cookie-omitted');
  } finally { await query('clear-cookie', cookieFetch, 'include'); }
  currentCase = 'abort-before-headers';
  await owned(async (signal, abort) => {
    const rejected = walletFetch(url('before'), { method: 'GET', signal }).then(() => false, () => true);
    await query('before-ready');
    assert(!signal.aborted);
    abort();
    assert(await rejected);
    await query('before-closed');
  });
  currentCase = 'abort-stream';
  await owned(async (signal, abort) => {
    const response = await walletFetch(url('body'), { method: 'GET', signal });
    const reader = response.body?.getReader();
    assert(response.ok && reader);
    try {
      await readStart(reader!, signal);
      const rejected = reader!.read().then(() => false, () => true);
      abort();
      assert(await rejected);
    } finally { await reader!.cancel().catch(() => undefined); }
    await query('body-closed');
  });
  currentCase = 'limit-stream';
  await owned(async (signal, abort) => {
    const response = await walletFetch(url('oversize'), { method: 'GET', signal });
    let limited = false;
    try { await boundedResponseText(response, signal, 4096); }
    catch (error) { limited = error instanceof ResponseSizeLimitError; }
    finally { abort(); }
    assert(limited);
    await query('oversize-closed');
  });
  currentCase = 'quote-early-rejection';
  for (const { route, status, length } of QUOTE_EARLY_REJECTIONS) {
    await owned(async (owner) => {
      const endpoint = `http://127.0.0.1:${launch.port}/${launch.token}/${route}`;
      let quoteSignal: AbortSignal | null | undefined;
      const read = createNativeCoinQuoteReader(async (target, init) => {
        assert(target === `${endpoint}/${BLOCKBOOK_TICKER_PATH}` && init.signal && !init.signal.aborted);
        const response = await walletFetch(target, init);
        assert(response.url === target && response.status === status && response.headers.get('content-length') === length);
        quoteSignal = init.signal;
        return response;
      });
      const started = performance.now();
      assert(await read({ kind: 'utxo', endpoint }, 'usd', owner) === null);
      // The quote must abort itself before the harness can abort its owner.
      assert(quoteSignal?.aborted && !owner.aborted && performance.now() - started < 6_000);
      await query(`${route}-closed`);
    });
  }
  currentCase = 'quote-stalled-deadline';
  await owned(async (owner) => {
    const endpoint = `http://127.0.0.1:${launch.port}/${launch.token}/${STALLED_QUOTE_ROUTE}`;
    let quoteSignal: AbortSignal | null | undefined;
    const read = createNativeCoinQuoteReader((target, init) => {
      assert(target === `${endpoint}/${BLOCKBOOK_TICKER_PATH}` && init.signal && !init.signal.aborted);
      quoteSignal = init.signal;
      return walletFetch(target, init);
    });
    const started = performance.now();
    assert(await read({ kind: 'utxo', endpoint }, 'usd', owner) === null);
    // A fast transport failure also aborts in cleanup, but proves no deadline.
    assert(quoteSignal?.aborted && !owner.aborted && performance.now() - started >= 7_500);
  }, 11_000);
  // The quote owns its deadline. Verify the socket close in a separately bounded request.
  await query(`${STALLED_QUOTE_ROUTE}-closed`);
  currentCase = 'public-snapshot-bridge';
  await qualifyNativeSnapshot(options.snapshotTransport, `http://127.0.0.1:${launch.port}`,
    detail => { snapshotObservation.current = detail; });
  currentCase = 'healthy-after-cancel';
  await query('healthy');
  assert(options.networkCalls() === 0);
  return Object.freeze({ ...options.build, kind: 'native-http', status: 'passed', nativeHttpQualified: true,
    token: launch.token, phase: options.phase, scenario: options.scenario,
    platform: options.platform, sessionId: options.sessionId, networkCalls: 0, cases: [...HTTP_CASES] });
  } catch (error) {
    if (error instanceof HttpQualificationError) throw error;
    throw new HttpQualificationError(currentCase, currentCase === 'public-snapshot-bridge' && snapshotObservation.current
      ? { ...snapshotObservation.current, rejection: snapshotObservation.current.rejection ?? snapshotRejection(error) } : null);
  }
}
