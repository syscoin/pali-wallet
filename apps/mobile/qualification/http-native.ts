import { boundedResponseText, ResponseSizeLimitError } from '../src/platformRpc.ts';
import { createNativeCoinQuoteReader } from '../src/portfolio/nativeCoinQuote.ts';
import { BLOCKBOOK_TICKER_PATH } from '../../../source/shared/nativeCoinQuotes.ts';
import { HTTP_CASES, QUOTE_EARLY_REJECTIONS, STALLED_QUOTE_ROUTE, STALLED_CLOSE, reportsGetStep,
  type GetStep, type HttpBuild, type HttpDiagnosticCase, type HttpLaunch, type HttpReport } from './http-contract.ts';

type FetchPort = (url: string, init: RequestInit) => Promise<Response>;
function assert(condition: unknown): asserts condition { if (!condition) throw Error('HTTP_QUALIFICATION_FAILED'); }
const TIMEOUT = 8_000;
class HttpDeadline extends Error {}
export class HttpQualificationError extends Error {
  readonly failedCase: HttpDiagnosticCase;
  readonly failureDetail: GetStep | null;
  constructor(failedCase: HttpDiagnosticCase, step: GetStep) {
    super('HTTP_QUALIFICATION_FAILED'); this.failedCase = failedCase;
    this.failureDetail = reportsGetStep(failedCase) ? step : null;
  }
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
      const error = new HttpDeadline('HTTP_QUALIFICATION_TIMEOUT');
      controller.abort(error); reject(error);
    }, timeout);
  });
  try { return await Promise.race([fn(controller.signal, () => controller.abort()), deadline]); }
  finally { controller.abort(); clearTimeout(timer); }
};

/** Uses the production adapter and real Expo cookie jar, never global fetch. */
export async function qualifyNativeHttp(options: Readonly<{
  launch: HttpLaunch; build: HttpBuild; walletFetch: FetchPort; cookieFetch: FetchPort;
  phase: HttpReport['phase']; scenario: HttpReport['scenario']; platform: HttpReport['platform'];
  sessionId: string; networkCalls: () => number;
}>): Promise<HttpReport> {
  const { launch, walletFetch, cookieFetch } = options;
  const url = (route: string) => `http://127.0.0.1:${launch.port}/${launch.token}/${route}?q=exact`;
  let step: GetStep = 'fetch';
  const query = (route: string, fetcher = walletFetch, credentials: RequestCredentials = 'omit') => owned(async (signal) => {
    step = 'fetch';
    const response = await fetcher(url(route), { method: 'GET', signal, credentials, redirect: 'error', cache: 'no-store' });
    step = 'status'; assert(response.ok);
    step = 'url'; assert(response.url === url(route));
    step = 'redirect'; assert(!response.redirected);
    step = 'read';
    const text = await boundedResponseText(response, signal, 1024);
    step = text.length === 0 ? 'empty' : 'content';
    assert(text === '{"ok":true}');
  }, route === STALLED_CLOSE && options.platform === 'ios' ? 15_000 : TIMEOUT);
  let currentCase: HttpDiagnosticCase = 'exact-get-url';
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
  // Only this follow-up GET gets extra time on a busy iOS simulator. The quote,
  // owner deadline and server-side check of who closed the socket stay independent.
  currentCase = STALLED_CLOSE;
  await query(STALLED_CLOSE);
  currentCase = 'healthy-after-cancel';
  await query('healthy');
  assert(options.networkCalls() === 0);
  return Object.freeze({ ...options.build, kind: 'native-http', status: 'passed', nativeHttpQualified: true,
    token: launch.token, phase: options.phase, scenario: options.scenario,
    platform: options.platform, sessionId: options.sessionId, networkCalls: 0, cases: [...HTTP_CASES] });
  } catch (error) {
    throw new HttpQualificationError(currentCase, error instanceof HttpDeadline ? 'timeout' : step);
  }
}
