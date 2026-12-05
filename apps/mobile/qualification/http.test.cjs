const assert = require('node:assert/strict');
const test = require('node:test');
const { EventEmitter, once } = require('node:events');
const { Buffer } = require('node:buffer');
const { createHash, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork, spawnSync } = require('node:child_process');
const { HTTP_CASES, httpBuild, httpLaunch, assertHttpReport, httpDiagnosticCase, validHttpSnapshotFailureDetail, PUBLIC_SNAPSHOT_FIXTURE_BODY } = require('./http-contract.ts');
const { createCommandRunner } = require('./command-runner.cjs');
const { createHttpFixture, ROUTES, HELD_ROUTES, snapshotFixtureControl } = require('./http-server.cjs');
const { startHttpCompanion, assertAudit } = require('./http-companion.cjs');
const { qualifyNativeHttp, qualifyNativeSnapshotBridge, qualifyNativeSnapshot } = require('./http-native.ts');
const { createNativeCoinQuoteReader } = require('../src/portfolio/nativeCoinQuote.ts');
const { qualifyNativePost } = require('./post-native.ts');
const { paliHttpHeaders } = require('../../../source/shared/paliHttpIdentity.ts');

test('snapshot bridge diagnostics preserve exact failing substage without payloads or raw errors', async () => {
  const bytes = new TextEncoder().encode(PUBLIC_SNAPSHOT_FIXTURE_BODY);
  for (const scenario of ['success', 'start', 'metadata', 'first-type', 'first-bytes', 'last-size', 'eof', 'release']) {
    let pulls = 0, releases = 0, detail;
    const transport = { prepareSnapshot() { return {
      async start(check) {
        check();
        if (scenario === 'start') throw Object.assign(Error('DO_NOT_EXPORT_RAW_ERROR'), { code: 'PUBLIC_SNAPSHOT_UNAVAILABLE' });
        return { status: scenario === 'metadata' ? 503 : 200, byteCount: bytes.length };
      },
      async pull(check) {
        check(); pulls++;
        if (pulls === 3) return scenario === 'eof' ? undefined : null;
        const chunk = pulls === 1 ? bytes.slice(0, 65536) : bytes.slice(65536);
        if (scenario === 'first-type' && pulls === 1) return chunk.buffer;
        if (scenario === 'first-bytes' && pulls === 1) chunk[5] ^= 1;
        return scenario === 'last-size' && pulls === 2 ? chunk.slice(1) : chunk;
      },
      async release() { releases++; if (scenario === 'release') throw Error('DO_NOT_EXPORT_RAW_ERROR'); },
    }; } };
    const work = qualifyNativeSnapshotBridge(transport, 'https://DO_NOT_EXPORT_ORIGIN', new AbortController().signal, () => undefined);
    if (scenario === 'success') { await work; assert.equal(pulls, 3); }
    else await assert.rejects(work, error => {
      assert.equal(error.failedCase, 'public-snapshot-bridge'); detail = error.failureDetail;
      assert.equal(validHttpSnapshotFailureDetail(detail), true);
      assert(!JSON.stringify(detail).includes('DO_NOT_EXPORT'));
      return true;
    });
    assert.equal(releases, 1);
    if (scenario === 'start') assert.deepEqual([detail.stage, detail.rejection], ['start', 'PUBLIC_SNAPSHOT_UNAVAILABLE']);
    if (scenario === 'metadata') assert.deepEqual([detail.stage, detail.status, detail.byteCount], ['metadata', 503, bytes.length]);
    if (scenario === 'first-type') assert.deepEqual([detail.stage, detail.chunkKind, detail.chunkBytes], ['first-pull', 'arraybuffer', 65536]);
    if (scenario === 'first-bytes') assert.deepEqual([detail.stage, detail.mismatchIndex], ['first-pull', 5]);
    if (scenario === 'last-size') assert.deepEqual([detail.stage, detail.chunkBytes], ['last-pull', bytes.length - 65537]);
    if (scenario === 'eof') assert.deepEqual([detail.stage, detail.chunkKind], ['eof', 'undefined']);
    if (scenario === 'release') assert.deepEqual([detail.stage, detail.rejection], ['release', 'other']);
  }
});

test('snapshot primary failure remains observable while release waits or fails', async () => {
  for (const failRelease of [false, true]) {
    let releaseStarted;
    const releasing = new Promise(resolve => { releaseStarted = resolve; });
    let finishRelease;
    const heldRelease = new Promise((resolve, reject) => { finishRelease = () => failRelease ? reject(Error('CLEANUP_ERROR')) : resolve(); });
    let observed;
    const transport = { prepareSnapshot() { return {
      async start() { throw Object.assign(Error('PRIVATE_PRIMARY_ERROR'), { code: 'PUBLIC_SNAPSHOT_UNAVAILABLE' }); },
      async pull() { throw Error('Unexpected pull'); },
      release() { releaseStarted(); return heldRelease; },
    }; } };
    const result = qualifyNativeSnapshotBridge(transport, 'https://DO_NOT_EXPORT_ORIGIN', new AbortController().signal,
      detail => { observed = detail; });
    const rejected = assert.rejects(result, error => {
      assert.deepEqual([error.failureDetail.stage, error.failureDetail.rejection], ['start', 'PUBLIC_SNAPSHOT_UNAVAILABLE']);
      assert(!JSON.stringify(error.failureDetail).includes('PRIVATE_PRIMARY_ERROR'));
      assert(!JSON.stringify(error.failureDetail).includes('CLEANUP_ERROR'));
      return true;
    });
    await releasing;
    const pending = observed;
    finishRelease();
    await rejected;
    assert.deepEqual([pending.stage, pending.rejection], ['start', 'PUBLIC_SNAPSHOT_UNAVAILABLE']);
  }
});

test('aborted snapshot start stays distinct from a stalled successful release', async () => {
  for (const mode of ['abort', 'timeout', 'healthy']) {
    const abortedStart = mode !== 'healthy';
    const controller = new AbortController();
    let releaseStarted;
    const releasing = new Promise(resolve => { releaseStarted = resolve; });
    let finishRelease;
    const heldRelease = new Promise(resolve => { finishRelease = resolve; });
    let observed, pulls = 0;
    const bytes = new TextEncoder().encode(PUBLIC_SNAPSHOT_FIXTURE_BODY);
    const transport = { prepareSnapshot() { return {
      start() { return abortedStart ? new Promise(() => undefined) : Promise.resolve({ status: 200, byteCount: bytes.length }); },
      async pull() { return ++pulls === 1 ? bytes.slice(0, 65536) : pulls === 2 ? bytes.slice(65536) : null; },
      release() { releaseStarted(); return heldRelease; },
    }; } };
    const result = qualifyNativeSnapshotBridge(transport, 'https://DO_NOT_EXPORT_ORIGIN', controller.signal,
      detail => { observed = detail; });
    const settled = abortedStart ? assert.rejects(result, error => {
      assert.deepEqual([error.failureDetail.stage, error.failureDetail.rejection], ['start', mode]);
      return true;
    }) : result;
    if (abortedStart) controller.abort(mode === 'timeout' ? Error('HTTP_QUALIFICATION_TIMEOUT') : undefined);
    await releasing;
    const pending = observed;
    finishRelease();
    await settled;
    assert.equal(pending.stage, abortedStart ? 'start' : 'release');
    if (abortedStart) assert.equal(pending.rejection, mode);
  }
});

async function flushSnapshotTasks() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}
function delayedSnapshotFixture(delay, nativeTimeout = false, holdRelease = false) {
  const bytes = new TextEncoder().encode(PUBLIC_SNAPSHOT_FIXTURE_BODY);
  let pulls = 0, releases = 0, signal;
  return { get releases() { return releases; }, get signal() { return signal; }, transport: { prepareSnapshot(_pool, _origin, owner) {
    signal = owner;
    return {
      start() { return new Promise((resolve, reject) => setTimeout(() => nativeTimeout
        ? reject(Object.assign(Error('native deadline'), { code: 'PUBLIC_SNAPSHOT_TIMEOUT' }))
        : resolve({ status: 200, byteCount: bytes.length }), delay)); },
      async pull() { return ++pulls === 1 ? bytes.slice(0, 65536) : pulls === 2 ? bytes.slice(65536) : null; },
      release() { releases++; return holdRelease ? new Promise(() => undefined) : Promise.resolve(); },
    };
  } } };
}

test('snapshot harness accepts healthy completion beyond the ordinary read deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fixture = delayedSnapshotFixture(9000);
  let state = 'pending';
  const work = qualifyNativeSnapshot(fixture.transport, 'https://fixture.invalid', () => undefined)
    .then(() => { state = 'passed'; }, () => { state = 'failed'; });
  t.mock.timers.tick(8000); await flushSnapshotTasks();
  assert.equal(state, 'pending');
  t.mock.timers.tick(1000); await work;
  assert.equal(state, 'passed'); assert.equal(fixture.releases, 1);
});

test('snapshot native deadline still fails before the outer guard', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fixture = delayedSnapshotFixture(25000, true);
  let error;
  const work = qualifyNativeSnapshot(fixture.transport, 'https://fixture.invalid', () => undefined)
    .then(() => assert.fail('native timeout cannot pass'), value => { error = value; });
  t.mock.timers.tick(24999); await flushSnapshotTasks();
  assert.equal(error, undefined);
  t.mock.timers.tick(1); await work;
  assert.deepEqual([error.failureDetail.stage, error.failureDetail.rejection], ['start', 'PUBLIC_SNAPSHOT_TIMEOUT']);
  assert.equal(fixture.releases, 1);
});

for (const holdRelease of [false, true]) test(`snapshot outer guard rejects hung ${holdRelease ? 'release' : 'start'} and late success`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fixture = delayedSnapshotFixture(holdRelease ? 0 : 35000, false, holdRelease);
  let state = 'pending', error, observed;
  const work = qualifyNativeSnapshot(fixture.transport, 'https://fixture.invalid', detail => { observed = detail; })
    .then(() => { state = 'passed'; }, value => { state = 'failed'; error = value; });
  if (holdRelease) { t.mock.timers.tick(0); await flushSnapshotTasks(); }
  t.mock.timers.tick(29999); await flushSnapshotTasks();
  assert.equal(state, 'pending');
  t.mock.timers.tick(1); await work;
  assert.equal(state, 'failed'); assert.match(error.message, /HTTP_QUALIFICATION_TIMEOUT/);
  assert.equal(observed.stage, holdRelease ? 'release' : 'start');
  assert.equal(fixture.signal.aborted, true); assert.equal(fixture.releases, 1);
  t.mock.timers.tick(5000); await flushSnapshotTasks();
  assert.equal(state, 'failed');
});

test('snapshot diagnostic schema refuses arbitrary text, unknown fields and unbounded numbers', () => {
  const detail = { stage: 'metadata', status: 200, byteCount: 65550, chunkKind: 'unobserved', chunkBytes: null, mismatchIndex: null, rejection: 'assertion' };
  assert.equal(validHttpSnapshotFailureDetail(detail), true);
  for (const patch of [{ stage: 'https://untrusted.example' }, { rejection: 'raw native error' }, { body: 'secret' },
    { byteCount: Infinity }, { chunkBytes: 16 * 1024 * 1024 + 1 }, { status: -1 }, { mismatchIndex: 0.5 }])
    assert.equal(validHttpSnapshotFailureDetail({ ...detail, ...patch }), false);
});
const { createNativeHttpFetch } = require('../src/platform/httpPolicy.ts');
const { POST_CASES } = require('./post-contract.ts');
const { POST_BODIES, POST_CONTROLS, POST_ROUTES, POST_RETRY_PAYLOAD } = require('./post-fixtures.ts');
const build = { version: 1, sourceRevision: 'a'.repeat(40), lockfileSha256: 'b'.repeat(64) };
const expected = { ...build, token: 'c'.repeat(32), phase: 'create', scenario: 'import', platform: 'ios' };
delete expected.version;
const report = () => ({ version: 1, kind: 'native-http', status: 'passed', nativeHttpQualified: true,
  ...expected, sessionId: '11111111-1111-1111-1111-111111111111', networkCalls: 0, cases: [...HTTP_CASES] });
const audit = () => ({ token: expected.token, port: 45454, invalid: 0,
  counts: Object.fromEntries(ROUTES.map((route) => [route, route === 'target' ? 0 : 1])),
  closed: Object.fromEntries(HELD_ROUTES.map((route) => [route, true])) });
const digest = value => createHash('sha256').update(value).digest('hex');
const postAudit = token => ({ version: 1, token, port: 45454, invalid: 0, lostResponses: 1,
  counts: Object.fromEntries(POST_ROUTES.map(route => { const n = POST_CONTROLS.includes(route) ? 1 : POST_BODIES[route].length; return [route, { started: n, completed: n }]; })),
  closed: { declared: true, stream: true, abort: true },
  requests: Object.entries(POST_BODIES).flatMap(([route, bodies]) => bodies.map((body, i) => ({ route, ordinal: i + 1, id: JSON.parse(body).id,
    bytes: Buffer.byteLength(body), bodySha256: digest(body), payloadSha256: route === 'post-lost' ? digest(Buffer.from(POST_RETRY_PAYLOAD.slice(2), 'hex')) : null }))) });
const readBoth = value => name => JSON.stringify(name.includes('native-post-')
  ? { ...value, kind: 'native-post', nativeHttpQualified: undefined, nativePostQualified: true, cases: [...POST_CASES] } : value);

test('HTTP launch/build identity cannot choose hosts, secrets or arbitrary parameters', () => {
  assert.deepEqual(httpLaunch('45454', expected.token), { port: 45454, token: expected.token });
  assert.deepEqual(httpBuild(build), build);
  for (const port of ['0', '80', '045454', '65536', 'http://127.0.0.1', 45454, null]) assert.throws(() => httpLaunch(port, expected.token));
  for (const token of ['', expected.token + 'c', 'G'.repeat(32), 'https://example.invalid']) assert.throws(() => httpLaunch('45454', token));
  for (const input of [{}, { ...build, host: 'elsewhere' }, { ...build, sourceRevision: 'a' }, { ...build, version: 2 }]) assert.throws(() => httpBuild(input));
});
test('HTTP report and server audit require every current-run field, case and close proof', () => {
  assert.doesNotThrow(() => assertHttpReport(report(), expected));
  assert.doesNotThrow(() => assertAudit(audit(), expected.token, 45454));
  for (const key of Object.keys(report())) { const value = report(); delete value[key]; assert.throws(() => assertHttpReport(value, expected)); }
  for (const value of [{ ...report(), token: 'd'.repeat(32) }, { ...report(), nativeHttpQualified: false },
    { ...report(), networkCalls: 1 }, { ...report(), cases: [...HTTP_CASES].reverse() },
    { ...report(), sourceRevision: 'd'.repeat(40) }, { ...report(), rawBody: 'unexpected' }]) assert.throws(() => assertHttpReport(value, expected));
  for (const value of [{ ...audit(), port: 45455 }, { ...audit(), invalid: 1 }, { ...audit(), token: 'd'.repeat(32) },
    { ...audit(), counts: { ...audit().counts, target: 1 } },
    ...HELD_ROUTES.map((route) => ({ ...audit(), closed: { ...audit().closed, [route]: false } }))])
    assert.throws(() => assertAudit(value, expected.token, 45454));
});

function cookieControl() {
  let cookie;
  return async (url, init) => {
    const headers = paliHttpHeaders(init.headers);
    if (init.credentials === 'include' && cookie) headers.set('Cookie', cookie);
    const result = await fetch(url, { ...init, headers });
    if (init.credentials === 'include') {
      const set = result.headers.get('set-cookie');
      if (set) cookie = set.includes('Max-Age=0') ? undefined : set.split(';')[0];
    }
    return result;
  };
}
test('a delayed close acknowledgment still proves every HTTP case and the stalled quote deadline', async () => {
  const fixture = await createHttpFixture(); fixture.begin(expected.token);
  try {
    const value = await qualifyNativeHttp({ snapshotTransport: snapshotFixtureControl, launch: { port: fixture.port, token: expected.token }, build,
      walletFetch: async (url, init) => {
        const response = await fetch(url, { ...init, headers: paliHttpHeaders(init.headers), credentials: 'omit', redirect: 'error' });
        // iOS may deliver the independent close response after the quote's own deadline has passed.
        if (url.includes('/quote-stalled-closed?')) await new Promise(resolve => setTimeout(resolve, 4000));
        return response;
      }, cookieFetch: cookieControl(),
      phase: 'create', scenario: 'import', platform: 'ios', sessionId: report().sessionId, networkCalls: () => 0 });
    assertHttpReport(value, expected);
    assertAudit(fixture.snapshot(expected.token), expected.token, fixture.port);
  } finally { await fixture.close(); }
});
test('early quote close evidence remains available across asynchronous native cancellation', async () => {
  const fixture = await createHttpFixture(); fixture.begin(expected.token);
  const physical = new AbortController();
  let cancelTimer;
  try {
    const endpoint = `http://127.0.0.1:${fixture.port}/${expected.token}/quote-oversize`;
    const owner = new AbortController();
    let requestSignal;
    const read = createNativeCoinQuoteReader(async (url, init) => {
      requestSignal = init.signal;
      init.signal.addEventListener('abort', () => {
        cancelTimer = setTimeout(() => physical.abort(), 1800);
      }, { once: true });
      const response = await fetch(url, { ...init, signal: physical.signal, headers: paliHttpHeaders(init.headers) });
      // The native bridge delivers headers asynchronously and dispatches native
      // cancellation after the JS signal. Both fit the existing client budget.
      await new Promise(resolve => setTimeout(resolve, 5500));
      return {
        ok: response.ok, status: response.status, url: response.url,
        redirected: response.redirected, headers: response.headers,
        body: { cancel: async () => undefined },
      };
    });
    const started = performance.now();
    assert.equal(await read({ kind: 'utxo', endpoint }, 'usd', owner.signal), null);
    assert(performance.now() - started < 6000);
    assert(requestSignal.aborted && !owner.signal.aborted);
    const closed = await fetch(`http://127.0.0.1:${fixture.port}/${expected.token}/quote-oversize-closed?q=exact`, { headers: paliHttpHeaders() });
    assert.equal(closed.status, 200);
    const evidence = fixture.inspect(expected.token);
    assert.equal(evidence.closed['quote-oversize'], true);
    assert.equal(evidence.invalid, 0);
  } finally {
    clearTimeout(cancelTimer);
    physical.abort();
    await fixture.close();
  }
});

test('server retirement cannot count as early quote cancellation', async () => {
  const fixture = await createHttpFixture(); fixture.begin(expected.token);
  const physical = new AbortController();
  try {
    const endpoint = `http://127.0.0.1:${fixture.port}/${expected.token}/quote-oversize`;
    const read = createNativeCoinQuoteReader(async (url, init) => {
      const response = await fetch(url, { ...init, signal: physical.signal, headers: paliHttpHeaders(init.headers) });
      return { ok: response.ok, status: response.status, url: response.url,
        redirected: response.redirected, headers: response.headers,
        body: { cancel: async () => undefined } };
    });
    assert.equal(await read({ kind: 'utxo', endpoint }, 'usd', new AbortController().signal), null);
    const closed = await fetch(`http://127.0.0.1:${fixture.port}/${expected.token}/quote-oversize-closed?q=exact`, { headers: paliHttpHeaders() });
    assert.equal(closed.status, 408);
    const evidence = fixture.inspect(expected.token);
    assert.equal(evidence.closed['quote-oversize'], false);
    assert.equal(evidence.invalid, 1);
  } finally {
    physical.abort();
    await fixture.close();
  }
});

test('a transport failure after opening the stalled quote cannot prove the production deadline', async () => {
  const fixture = await createHttpFixture(); fixture.begin(expected.token);
  try {
    const walletFetch = async (url, init) => {
      const response = await fetch(url, { ...init, headers: paliHttpHeaders(init.headers), credentials: 'omit', redirect: 'error' });
      if (url.includes('/quote-stalled/')) throw Error('transport failed before deadline');
      return response;
    };
    await assert.rejects(qualifyNativeHttp({ snapshotTransport: snapshotFixtureControl, launch: { port: fixture.port, token: expected.token }, build,
      walletFetch, cookieFetch: cookieControl(), phase: 'create', scenario: 'import', platform: 'ios',
      sessionId: report().sessionId, networkCalls: () => 0 }), (error) => error.failedCase === 'quote-stalled-deadline');
    const evidence = fixture.snapshot(expected.token);
    assert.equal(evidence.counts['quote-stalled'], 1);
    assert.equal(evidence.counts['quote-stalled-closed'], 0);
    assert.equal(evidence.counts.healthy, 0);
  } finally { await fixture.close(); }
});
test('redirect-following adapter fails; fixture sees forbidden target rather than claiming privacy', async () => {
  const fixture = await createHttpFixture(); fixture.begin(expected.token);
  try {
    await assert.rejects(qualifyNativeHttp({ snapshotTransport: snapshotFixtureControl, launch: { port: fixture.port, token: expected.token }, build,
      walletFetch: (url, init) => fetch(url, { ...init, headers: paliHttpHeaders(init.headers), redirect: 'follow' }), cookieFetch: cookieControl(),
      phase: 'create', scenario: 'import', platform: 'ios', sessionId: report().sessionId, networkCalls: () => 0 }));
    assert.equal(fixture.snapshot(expected.token).counts.target, 1);
  } finally { await fixture.close(); }
});
test('late successful completion after abort cannot be reported as native HTTP qualification', async () => {
  const fixture = await createHttpFixture(); fixture.begin(expected.token);
  try {
    const walletFetch = (url, init) => fetch(url, { ...init, headers: paliHttpHeaders(init.headers), credentials: 'omit', redirect: 'error' }).catch((error) => {
      if (url.includes('/before?') && init.signal.aborted) return new Response('{"ok":true}');
      throw error;
    });
    await assert.rejects(qualifyNativeHttp({ snapshotTransport: snapshotFixtureControl, launch: { port: fixture.port, token: expected.token }, build,
      walletFetch, cookieFetch: cookieControl(), phase: 'create', scenario: 'import', platform: 'ios',
      sessionId: report().sessionId, networkCalls: () => 0 }), /HTTP_QUALIFICATION_FAILED/);
    const evidence = fixture.snapshot(expected.token);
    assert.equal(evidence.counts.before, 1); assert.equal(evidence.counts.body, 0);
  } finally { await fixture.close(); }
});
for (const [name, chunks, complete, passes] of [
  ['fragmented', ['st', 'a', 'rt'], false, true],
  ['single-byte', ['s', 't', 'a', 'r', 't'], false, true],
  ['extra in prefix', ['start!'], false, false],
  ['extra after prefix', ['start', '!'], false, false],
  ['missing prefix', ['sta'], true, false],
  ['wrong prefix', ['stark'], false, false],
  ['bounded empty chunks', Array(17).fill(''), false, false],
]) test(`native abort case handles ${name} stream boundaries`, async () => {
  const fixture = await createHttpFixture(); fixture.begin(expected.token);
  try {
    const walletFetch = async (url, init) => {
      const response = await fetch(url, { ...init, headers: paliHttpHeaders(init.headers), credentials: 'omit', redirect: 'error' });
      if (!url.includes('/body?')) return response;
      return new Response(new ReadableStream({ start(controller) {
        for (const text of chunks) controller.enqueue(new TextEncoder().encode(text));
        if (complete) controller.close();
        init.signal.addEventListener('abort', () => { try { controller.error(Error('cancelled')); } catch { /* Already closed. */ } }, { once: true });
      } }), { status: 200 });
    };
    const operation = qualifyNativeHttp({ snapshotTransport: snapshotFixtureControl, launch: { port: fixture.port, token: expected.token }, build,
      walletFetch, cookieFetch: cookieControl(), phase: 'create', scenario: 'import', platform: 'ios',
      sessionId: report().sessionId, networkCalls: () => 0 });
    if (passes) { await operation; assertAudit(fixture.snapshot(expected.token), expected.token, fixture.port); }
    else await assert.rejects(operation, (error) => error.failedCase === 'abort-stream');
  } finally { await fixture.close(); }
});
test('cache-busting, foreign-token and aliased quote URLs fail closed without a generic proxy', async () => {
  const fixture = await createHttpFixture(); fixture.begin(expected.token);
  try {
    for (const route of [`/${expected.token}/exact?q=exact&_=1`, `/${'d'.repeat(32)}/exact?q=exact`,
      `/${expected.token}/quote-non-ok?q=exact`, `/${expected.token}/quote-oversize/api/v2/tickers/currency?_=1`]) {
      const response = await fetch(`http://127.0.0.1:${fixture.port}${route}`); assert.equal(response.status, 400);
    }
    assert.equal(fixture.snapshot(expected.token).invalid, 4);
  } finally { await fixture.close(); }
});

function childControl(snapshot = (value) => value) {
  const child = new EventEmitter(); child.exitCode = null; child.signalCode = null;
  child.send = (message, callback) => {
    callback?.();
    if (message.kind === 'begin') child.token = message.token;
    let value = ['snapshot', 'inspect', 'snapshotAll', 'inspectAll'].includes(message.kind) ? { ...audit(), token: child.token } : undefined;
    if (message.kind === 'snapshot' || message.kind === 'snapshotAll') child.lastSnapshot = value = snapshot(value);
    if (message.kind === 'snapshotAll' || message.kind === 'inspectAll') value = { get: value, post: postAudit(child.token) };
    queueMicrotask(() => child.emit('message', { id: message.id, ok: true, value }));
  };
  child.kill = () => { child.signalCode = 'SIGTERM'; queueMicrotask(() => child.emit('exit')); return true; };
  queueMicrotask(() => child.emit('message', { kind: 'ready', port: 45454 }));
  return child;
}
test('Android companion verifies one reverse mapping and all three custody cases by phase and session', async () => {
  const commands = []; let child, mapped = false;
  const companion = await startHttpCompanion({ platform: 'android', sourceRevision: build.sourceRevision,
    run: (command, args) => {
      commands.push([command, args]);
      if (args.includes('get-serialno')) return 'emulator-5554';
      if (args.includes('ro.kernel.qemu')) return '1';
      if (args.includes('--no-rebind')) mapped = true;
      return args.includes('--list') && mapped ? 'emulator-5554 tcp:45454 tcp:45454' : '';
    }, spawn: () => (child = childControl()) });
  try {
    assert.throws(() => companion.assertComplete(['import:create']));
    const suffix = await companion.begin('create', 'import');
    const token = new URLSearchParams(suffix).get('httpToken');
    const value = { ...report(), token, platform: 'android', lockfileSha256: createHash('sha256').update(readFileSync(require.resolve('../package-lock.json'))).digest('hex') };
    await assert.rejects(companion.verify(() => undefined, value.sessionId));
    await assert.rejects(companion.verify(readBoth(value), '22222222-2222-2222-2222-222222222222'));
    await assert.rejects(companion.verify(name => name.includes('native-post-') ? undefined : JSON.stringify(value), value.sessionId), /POST_QUALIFICATION_REPORT_INVALID/);
    await companion.verify(readBoth(value), value.sessionId);
    companion.assertComplete(['import:create']);
    const phases = ['import:create', 'import:restart', 'generate:create:12',
      'generate:restart:12', 'generate:create:24', 'generate:restart:24'];
    for (const key of phases.slice(1)) {
      assert.throws(() => companion.assertComplete(phases), /HTTP_QUALIFICATION_INCOMPLETE/);
      const [scenario, phase, length] = key.split(':');
      const token = new URLSearchParams(await companion.begin(phase, scenario)).get('httpToken');
      const sidecar = { ...value, scenario, phase, token, sessionId: randomUUID() };
      await companion.verify(readBoth(sidecar), sidecar.sessionId, length ? Number(length) : undefined);
    }
    companion.assertComplete(phases);
    companion.records.at(-1).mnemonicWordCount = 12;
    assert.throws(() => companion.assertComplete(phases), /HTTP_QUALIFICATION_INCOMPLETE/);
  } finally { await companion.close(); }
  assert.deepEqual(commands.map(([, args]) => args), [['get-serialno'], ['-s', 'emulator-5554', 'shell', 'getprop', 'ro.kernel.qemu'],
    ['-s', 'emulator-5554', 'reverse', '--list'], ['-s', 'emulator-5554', 'reverse', '--no-rebind', 'tcp:45454', 'tcp:45454'],
    ['-s', 'emulator-5554', 'reverse', '--list'], ['-s', 'emulator-5554', 'reverse', '--remove', 'tcp:45454']]);
  assert.equal(child.signalCode, 'SIGTERM');
});
test('final snapshot is authoritative when traffic changes after a clean inspect', async () => {
  let child;
  const companion = await startHttpCompanion({ platform: 'ios', sourceRevision: build.sourceRevision,
    run() { throw Error('No device commands'); },
    spawn: () => (child = childControl((value) => ({ ...value, invalid: 1, counts: { ...value.counts, target: 1 } }))) });
  try {
    const token = new URLSearchParams(await companion.begin('create', 'import')).get('httpToken');
    const value = { ...report(), token, lockfileSha256: createHash('sha256').update(readFileSync(require.resolve('../package-lock.json'))).digest('hex') };
    await assert.rejects(companion.verify(readBoth(value), value.sessionId), /AUDIT_FAILED/);
    assert.equal(child.lastSnapshot.counts.target, 1);
    assert.equal(companion.records.length, 0); assert.throws(() => companion.assertComplete(['import:create']));
    assert.equal((await companion.diagnostics()).http.server.counts.target, 1);
  } finally { await companion.close(); }
});
test('a valid final snapshot is the exact audit recorded for qualification', async () => {
  let child;
  const companion = await startHttpCompanion({ platform: 'ios', sourceRevision: build.sourceRevision,
    run() { throw Error('No device commands'); }, spawn: () => (child = childControl()) });
  try {
    const token = new URLSearchParams(await companion.begin('create', 'import')).get('httpToken');
    const value = { ...report(), token, lockfileSha256: createHash('sha256').update(readFileSync(require.resolve('../package-lock.json'))).digest('hex') };
    const recorded = await companion.verify(readBoth(value), value.sessionId);
    assert.equal(recorded.audit, child.lastSnapshot);
    companion.assertComplete(['import:create']);
  } finally { await companion.close(); }
});
test('reverse collision never removes someone else mapping; cleanup error still terminates child', async () => {
  let child; const commands = [];
  await assert.rejects(startHttpCompanion({ platform: 'android', sourceRevision: build.sourceRevision,
    run: (_command, args) => {
      commands.push(args);
      if (args.includes('get-serialno')) return 'emulator-5554';
      if (args.includes('ro.kernel.qemu')) return '1';
      return 'serial tcp:45454 tcp:9000';
    }, spawn: () => (child = childControl()) }));
  assert.equal(child.signalCode, 'SIGTERM'); assert.equal(commands.length, 3);
  let mapped = false;
  const companion = await startHttpCompanion({ platform: 'android', sourceRevision: build.sourceRevision,
    run: (_command, args) => {
      if (args.includes('--remove')) throw Error('cleanup-failed');
      if (args.includes('get-serialno')) return 'emulator-5554';
      if (args.includes('ro.kernel.qemu')) return '1';
      if (args.includes('--no-rebind')) mapped = true;
      return args.includes('--list') && mapped ? 'emulator-5554 tcp:45454 tcp:45454' : '';
    }, spawn: () => (child = childControl()) });
  await assert.rejects(companion.close(), /cleanup-failed/); assert.equal(child.signalCode, 'SIGTERM');
});
test('physical or unverified Android targets are rejected before any reverse mapping', async () => {
  for (const [serial, qemu] of [['real-device', '1'], ['emulator-5554', '0']]) {
    const commands = []; let child;
    await assert.rejects(startHttpCompanion({ platform: 'android', sourceRevision: build.sourceRevision,
      run: (_command, args) => { commands.push(args); return args.includes('get-serialno') ? serial : qemu; },
      spawn: () => (child = childControl()) }), /REQUIRES_CI_EMULATOR/);
    assert.equal(commands.some((args) => args.includes('reverse')), false); assert.equal(child.signalCode, 'SIGTERM');
  }
});
for (const [name, result, readback, removed] of [
  ['lost timeout acknowledgement', { status: null, error: { code: 'ETIMEDOUT' } }, 'emulator-5554 tcp:45454 tcp:45454', true],
  ['lost transport acknowledgement', { status: null, error: { code: 'ECONNRESET' } }, 'emulator-5554 tcp:45454 tcp:45454', true],
  ['normal collision', { status: 1, stderr: 'cannot rebind existing socket' }, 'emulator-5554 tcp:45454 tcp:45454', false],
  ['untyped failure', Error('unknown failure'), 'emulator-5554 tcp:45454 tcp:45454', false],
  ['AOSP reverse transport label', { status: null, error: { code: 'ETIMEDOUT' } }, '(reverse) tcp:45454 tcp:45454', true],
  ['foreign destination', { status: null, error: { code: 'ETIMEDOUT' } }, '(reverse) tcp:45454 tcp:9000', false],
  ['unknown readback', { status: null, error: { code: 'ETIMEDOUT' } }, 'unparseable', false],
  ['absent readback', { status: null, error: { code: 'ETIMEDOUT' } }, '', false],
]) test(`reverse cleanup distinguishes ${name}`, async () => {
  let installed = false, child, original;
  const calls = [];
  const command = createCommandRunner((_command, args) => {
    calls.push(args);
    if (args.includes('get-serialno')) return { status: 0, stdout: 'emulator-5554' };
    if (args.includes('ro.kernel.qemu')) return { status: 0, stdout: '1' };
    if (args.includes('--list')) return { status: 0, stdout: installed ? readback : '' };
    if (args.includes('--no-rebind')) { installed = true; if (result instanceof Error) throw result; return result; }
    return { status: 0, stdout: '' };
  });
  const run = (...args) => { try { return command(...args); } catch (error) { if (args[1].includes('--no-rebind')) original = error; throw error; } };
  await assert.rejects(startHttpCompanion({ platform: 'android', sourceRevision: build.sourceRevision, run,
    spawn: () => (child = childControl()) }), (error) => error === original);
  assert.equal(calls.some((args) => args.includes('--remove')), removed);
  assert.equal(child.signalCode, 'SIGTERM');
  if (removed) assert.deepEqual(calls.at(-1), ['-s', 'emulator-5554', 'reverse', '--remove', 'tcp:45454']);
});
test('lost acknowledgement preserves its primary error when readback or cleanup also fails', async () => {
  for (const failReadback of [true, false]) {
    let installed = false, original, child;
    const command = createCommandRunner((_command, args) => {
      if (args.includes('get-serialno')) return { status: 0, stdout: 'emulator-5554' };
      if (args.includes('ro.kernel.qemu')) return { status: 0, stdout: '1' };
      if (args.includes('--list')) return installed && failReadback ? { status: 1 } : { status: 0, stdout: installed ? 'emulator-5554 tcp:45454 tcp:45454' : '' };
      if (args.includes('--no-rebind')) { installed = true; return { status: null, error: { code: 'ETIMEDOUT' } }; }
      return { status: 1, stderr: 'cleanup failure' };
    });
    const run = (...args) => { try { return command(...args); } catch (error) { if (args[1].includes('--no-rebind')) original = error; throw error; } };
    await assert.rejects(startHttpCompanion({ platform: 'android', sourceRevision: build.sourceRevision, run,
      spawn: () => (child = childControl()) }), (error) => error === original);
    assert.equal(child.signalCode, 'SIGTERM');
  }
});
test('unknown prior reverse output cannot establish absence or permit any mutation', async () => {
  const calls = []; let child;
  await assert.rejects(startHttpCompanion({ platform: 'android', sourceRevision: build.sourceRevision,
    run: (_command, args) => {
      calls.push(args);
      return args.includes('get-serialno') ? 'emulator-5554' : args.includes('ro.kernel.qemu') ? '1' : 'unknown mapping format';
    }, spawn: () => (child = childControl()) }), /REVERSE_LIST_INVALID/);
  assert.equal(calls.some((args) => args.includes('--no-rebind') || args.includes('--remove')), false);
  assert.equal(child.signalCode, 'SIGTERM');
});
test('real child IPC, same-source sidecar, server audit and shutdown compose without device commands', async () => {
  const companion = await startHttpCompanion({ platform: 'ios', sourceRevision: build.sourceRevision,
    run() { throw Error('No device commands belong in this control'); } });
  let endpoint;
  try {
    const suffix = new URLSearchParams(await companion.begin('create', 'import'));
    const launch = httpLaunch(suffix.get('httpPort'), suffix.get('httpToken'));
    endpoint = `http://127.0.0.1:${launch.port}/${launch.token}/exact?q=exact`;
    const value = await qualifyNativeHttp({ snapshotTransport: snapshotFixtureControl, launch, build: { ...build,
      lockfileSha256: createHash('sha256').update(readFileSync(require.resolve('../package-lock.json'))).digest('hex') },
      walletFetch: (url, init) => fetch(url, { ...init, headers: paliHttpHeaders(init.headers), credentials: 'omit', redirect: 'error' }), cookieFetch: cookieControl(),
      phase: 'create', scenario: 'import', platform: 'ios', sessionId: report().sessionId, networkCalls: () => 0 });
    const post = await qualifyNativePost({ launch, build: { ...build, lockfileSha256: value.lockfileSha256 },
      walletFetch: createNativeHttpFetch(fetch), phase: 'create', scenario: 'import', platform: 'ios', sessionId: value.sessionId, networkCalls: () => 0 });
    await companion.verify(name => JSON.stringify(name.includes('native-post-') ? post : value), value.sessionId);
    companion.assertComplete(['import:create']);
  } finally { await companion.close(); }
  await assert.rejects(fetch(endpoint));
});
test('real child partial diagnostics are bounded, source-bound and never pass evidence', async () => {
  const companion = await startHttpCompanion({ platform: 'ios', sourceRevision: build.sourceRevision,
    run() { throw Error('No device commands'); } });
  try {
    const suffix = new URLSearchParams(await companion.begin('create', 'import'));
    const launch = httpLaunch(suffix.get('httpPort'), suffix.get('httpToken'));
    await (await fetch(`http://127.0.0.1:${launch.port}/${launch.token}/exact?q=exact`)).text();
    const failed = { ...build, lockfileSha256: createHash('sha256').update(readFileSync(require.resolve('../package-lock.json'))).digest('hex'),
      kind: 'native-http-diagnostic', status: 'failed', diagnosticOnly: true, failedCase: 'abort-stream', failureDetail: null,
      token: launch.token, phase: 'create', scenario: 'import', platform: 'ios', sessionId: report().sessionId };
    const { http: diagnostic } = await companion.diagnostics(() => JSON.stringify(failed));
    assert.equal(diagnostic.failedCase, 'abort-stream'); assert.equal(diagnostic.status, 'failed'); assert.equal(diagnostic.diagnosticOnly, true);
    assert.equal(diagnostic.server.counts.exact, 1); assert.equal(diagnostic.server.counts.target, 0); assert.equal(diagnostic.server.closed.body, false);
    assert(Buffer.byteLength(JSON.stringify(diagnostic)) < 8192);
    assert.throws(() => companion.assertComplete(['import:create'])); assert.throws(() => assertHttpReport(failed, expected));
    assert.equal(httpDiagnosticCase({ ...failed, failedCase: 'untrusted arbitrary text' }, { ...expected, token: launch.token }), undefined);
    const failureDetail = { stage: 'eof', status: 200, byteCount: 65550, chunkKind: 'undefined', chunkBytes: null, mismatchIndex: null, rejection: 'assertion' };
    const snapshotFailed = { ...failed, failedCase: 'public-snapshot-bridge', failureDetail };
    const projected = await companion.diagnostics(() => JSON.stringify(snapshotFailed));
    assert.equal(projected.http.failedCase, 'public-snapshot-bridge');
    assert.deepEqual(projected.http.failureDetail, failureDetail);
    assert.equal(httpDiagnosticCase({ ...snapshotFailed, failureDetail: { ...failureDetail, rawError: 'unsafe' } }, { ...expected, token: launch.token }), undefined);
  } finally { await companion.close(); }
});
test('one owned inspection distinguishes unavailable counters from confirmed zero requests', async () => {
  const child = childControl();
  const send = child.send;
  let inspectCalls = 0, failInspect = false;
  child.send = (message, callback) => {
    if (message.kind !== 'inspectAll') { send(message, callback); return; }
    inspectCalls++;
    callback();
    const value = { get: { ...audit(), token: message.token, counts: Object.fromEntries(ROUTES.map((route) => [route, 0])) },
      post: { ...postAudit(message.token), counts: Object.fromEntries(POST_ROUTES.map((route) => [route, { started: 0, completed: 0 }])),
        closed: { declared: false, stream: false, abort: false }, lostResponses: 0, requests: [] } };
    queueMicrotask(() => child.emit('message', { id: message.id, ok: !failInspect, value }));
  };
  const companion = await startHttpCompanion({ platform: 'ios', sourceRevision: build.sourceRevision,
    run() { throw Error('No device commands'); }, spawn: () => child });
  try {
    await companion.begin('create', 'import');
    const zero = await companion.diagnostics();
    assert.equal(inspectCalls, 1);
    assert.equal(zero.http.serverStatus, 'available'); assert.equal(zero.http.server.counts.exact, 0);
    assert.equal(zero.post.serverStatus, 'available'); assert.equal(zero.post.server.counts[POST_ROUTES[0]].started, 0);
    failInspect = true;
    const missing = await companion.diagnostics(() => { throw Error('private read failure'); });
    assert.equal(inspectCalls, 2);
    for (const diagnostic of [missing.http, missing.post]) {
      assert.equal(diagnostic.diagnosticOnly, true);
      assert.equal(diagnostic.serverStatus, 'unavailable');
      assert.equal(diagnostic.server, null);
      assert(!JSON.stringify(diagnostic).includes('private read failure'));
    }
    assert.throws(() => companion.assertComplete(['import:create']));
  } finally { await companion.close(); }
});
test('diagnostics recognize a real fixture child that exited before inspection', async () => {
  let child;
  const companion = await startHttpCompanion({ platform: 'ios', sourceRevision: build.sourceRevision,
    run() { throw Error('No device commands'); }, spawn: (...args) => (child = fork(...args)) });
  try {
    await companion.begin('create', 'import');
    const exited = once(child, 'exit');
    assert.equal(child.kill('SIGTERM'), true);
    await exited;
    const { http, post } = await companion.diagnostics();
    for (const diagnostic of [http, post]) {
      assert.equal(diagnostic.serverStatus, 'exited');
      assert.equal(diagnostic.server, null);
      assert.equal(diagnostic.diagnosticOnly, true);
    }
    assert.throws(() => companion.assertComplete(['import:create']));
  } finally { await companion.close(); }
});
test('late or wrong-token server evidence cannot satisfy a new native phase', () => {
  const old = audit();
  assert.throws(() => assertAudit(old, 'd'.repeat(32), 45454));
  const late = { ...old, closed: { ...old.closed, before: false } };
  assert.throws(() => assertAudit(late, expected.token, 45454));
  assert.equal(Buffer.byteLength(JSON.stringify(report())) < 8192, true);
});
test('HTTP build gate is source-bound, fixture-only and leaves production configuration bytes unchanged', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pali-http-config-'));
  const originalApp = readFileSync(require.resolve('../app.json'));
  try {
    const keyringVersion = '3.9.7';
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.mkdirSync(path.join(root, 'node_modules/@sidhujag/sysweb3-keyring'), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules/@sidhujag/sysweb3-keyring/package.json'), JSON.stringify({ name: '@sidhujag/sysweb3-keyring', version: keyringVersion }));
    for (const script of ['configure-native-qualification.cjs', 'qualification-sdk.cjs', 'qualificationSdkIdentity.ts'])
      fs.copyFileSync(require.resolve(`../scripts/${script}`), path.join(root, 'scripts', script));
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ main: 'index.ts', dependencies: { '@sidhujag/sysweb3-keyring': keyringVersion } }));
    fs.writeFileSync(path.join(root, 'package-lock.json'), '{}');
    fs.writeFileSync(path.join(root, 'app.json'), originalApp);
    fs.writeFileSync(path.join(root, 'index.ts'), 'public production entry');
    const env = { CI: 'true', PALI_NATIVE_QUALIFICATION: '1', PALI_NATIVE_HTTP_QUALIFICATION: '1', GITHUB_SHA: build.sourceRevision };
    const run = (extra) => spawnSync(process.execPath, [path.join(root, 'scripts/configure-native-qualification.cjs')], { env: { ...env, ...extra } });
    assert.notEqual(run({ GITHUB_SHA: '' }).status, 0);
    assert.notEqual(run({ PALI_PHYSICAL_QUALIFICATION: 'import' }).status, 0);
    assert.notEqual(run({ PALI_NATIVE_PUBLIC_POOL_QUALIFICATION: '1' }).status, 0);
    assert.equal(run({}).status, 0);
    const configured = JSON.parse(readFileSync(path.join(root, 'app.json'))).expo;
    assert.equal(configured.android.package, 'com.paliwallet.qualification');
    assert.equal(configured.ios.bundleIdentifier, 'com.paliwallet.qualification');
    assert.deepEqual(configured.extra.paliHttpQualification, { ...build, lockfileSha256: createHash('sha256').update('{}').digest('hex') });
    assert.equal(configured.plugins.at(-1), './qualification/withHttpFixture.cjs');
    assert.equal(readFileSync(path.join(root, 'index.ts'), 'utf8'), 'public production entry');
    assert.deepEqual(readFileSync(require.resolve('../app.json')), originalApp);
    assert.equal(JSON.parse(originalApp).expo.plugins.some((plugin) => String(plugin).includes('withHttpFixture')), false);
    const safety = readFileSync(require.resolve('../plugins/withMobileSafety.cjs'), 'utf8');
    assert(safety.includes("app.$['android:usesCleartextTraffic'] = 'false'"));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('fixture native configuration permits only the explicit loopback exception', () => {
  const plugin = require('./withHttpFixture.cjs');
  assert.throws(() => plugin({ ios: { bundleIdentifier: 'com.paliwallet.mobile' }, android: { package: 'com.paliwallet.mobile' } }));
  const config = plugin({ ios: { bundleIdentifier: 'com.paliwallet.qualification' },
    android: { package: 'com.paliwallet.qualification' }, extra: { paliHttpQualification: build } });
  assert.deepEqual(config.ios.infoPlist.NSAppTransportSecurity, {
    NSExceptionDomains: { '127.0.0.1': { NSExceptionAllowsInsecureHTTPLoads: true } },
  });
});
