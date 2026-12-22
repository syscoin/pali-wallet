const assert = require('node:assert/strict');
const { join } = require('node:path');
const test = require('node:test');
const { preparePaymentEmulator } = require('./payment-android-readiness.cjs');

const closed = { status: 1, stdout: '', stderr: 'adb: unable to connect for root: closed\n' };
const ok = (stdout = '') => ({ status: 0, stdout });
function fixture(response, uid = '0', reconnect = ok()) {
  const calls = [], saved = [];
  const config = { sdk: '/test/sdk', serial: 'emulator-5578', port: 5057, record: entry => saved.push(entry) };
  function invoke(overrides) {
    preparePaymentEmulator({ ...config, ...overrides }, (command, args, { timeout }) => {
      assert.equal(command, join(config.sdk, 'platform-tools', 'adb'));
      assert.deepEqual(args.slice(0, 6), ['-H', '127.0.0.1', '-P', '5057', '-s', config.serial]);
      const action = args.slice(6).join(' ');
      assert.equal(timeout, action === 'shell id -u' ? 10000 : 30000);
      calls.push(action);
      if (action === 'root') return response;
      if (action === 'shell id -u') return ok(uid);
      return calls.length === 1 ? ok() : reconnect;
    });
  }
  return { invoke, calls, saved };
}

for (const response of [ok(), closed]) {
  test(`payment emulator verifies uid after a single root request, status ${response.status}`, () => {
    const f = fixture(response);
    f.invoke();
    assert.deepEqual(f.calls, ['wait-for-device', 'root', 'wait-for-device', 'shell id -u']);
    assert.equal(f.saved.length, 1);
    assert.equal(f.saved[0].status, 'ready');
    assert.equal(f.saved[0].rootTransportRecovered, response === closed);
    if (response === closed) assert.deepEqual(f.saved[0].rootFailure.args, ['-s', 'emulator-5578', 'root']);
  });
}

for (const [stage, f] of [
  ['root', fixture({ ...closed, stderr: 'error: device unauthorized' })],
  ['reconnection', fixture(closed, '0', { status: 1, stderr: 'offline' })],
  ['uid', fixture(closed, '2000')],
]) test(`payment emulator stops on failure at ${stage}`, () => {
  assert.throws(f.invoke);
  assert.equal(f.calls.filter(c => c === 'root').length, 1);
  assert.equal(f.saved.length, 1);
  assert.equal(f.saved[0].status, 'failed');
  assert.equal(f.saved[0].stage, stage);
  assert.equal(f.saved[0].rootTransportRecovered, false);
});

test('payment setup does not select an implicit device or server', () => {
  const f = fixture(ok());
  for (const override of [{ serial: 'phone' }, { port: 0 }, { port: 65536 }, { sdk: '' }])
    assert.throws(() => f.invoke(override));
  assert.deepEqual(f.calls, []);
});
