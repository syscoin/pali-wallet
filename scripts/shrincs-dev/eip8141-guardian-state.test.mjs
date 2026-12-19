import assert from 'node:assert/strict';
import test from 'node:test';
import { ZeroHash, toBeHex } from 'ethers';
import { guardianSession } from '../../source/wallet/guardianSession.mjs';
import { guardianProposal } from '../../source/wallet/guardianRecovery.mjs';
import { recoveryProgress } from '../../source/wallet/guardianRecoveryState.mjs';
import { pairPrivateGuardianFrameRpc } from '../../source/wallet/eip8141PrivateRpc.mjs';
import { block, header } from './eip8141-rpc-fixture.mjs';
import { bytes, call, config, details, fixture, pins, user } from './eip8141-guardian-recovery-fixture.mjs';

const active = { requireKey: true, delay: 60n, current: details, ready: 1120n };
const clock = call('recoveryState()'), current = call('currentRequest()');
function reader(overrides, alter = (_, value) => value) {
  const { s, pair, transport } = fixture(overrides);
  const calls = [];
  const request = async (method, params) => {
    if (!['eth_chainId', 'eth_getBlockByNumber', 'eth_getBlockByHash'].includes(method))
      assert.deepEqual(params.at(-1), { blockHash: block, requireCanonical: true });
    const selector = method === 'eth_call' && params[0].data;
    calls.push(selector || method);
    return alter(selector, await transport(method, params));
  };
  const read = (retired = false) => pairPrivateGuardianFrameRpc(request, pins)
    .readAccount(user.address, block, false, undefined, undefined, retired);
  return { s, calls, request, read, recovery: pair.recovery };
}

test('new Guardian session reconstructs the exact recovery request with no local records', async () => {
  const { request, read, calls, recovery } = reader(active);
  const host = { request, current: () => true, accounts: { list: async () => [user] },
    vault: { readSealed: async () => undefined, writeSealed: assert.fail } };
  const { state, stored } = await (await guardianSession(host, pins.expectedGenesisHash, host.current)).open();
  assert.equal(stored.guardian, config.guardian);
  assert.deepEqual(state.recoveryState, {
    proposal: guardianProposal(5757n, recovery, user.address, details), details, epoch: details.epoch,
    readyAt: 1120n, expiresAt: 4720n,
  });
  assert.deepEqual(calls.filter(v => v === clock || v === current), [clock, current]);
  assert.equal(calls.at(-1), 'eth_getBlockByNumber');
  assert.deepEqual((await read()).recoveryState, state.recoveryState);
});

test('a recovery preview rechecks the block and contact without repeating the opened account', async () => {
  const { s, request, calls } = reader(active);
  const host = { request, current: () => true, accounts: { list: async () => [user] },
    vault: { readSealed: async () => undefined, writeSealed: assert.fail } };
  const target = await (await guardianSession(host, pins.expectedGenesisHash, host.current)).open();
  calls.length = 0;
  const preview = () => target.recovery.inspect(details, target);
  const { votes, readyAt } = await preview();
  assert.deepEqual([votes, readyAt], [1n, active.ready]);
  assert.ok(!calls.includes(clock) && !calls.includes(current));
  assert.deepEqual(calls.filter(v => v.startsWith('eth_')), [
    'eth_getBlockByNumber', 'eth_chainId', 'eth_getBlockByNumber', 'eth_getBlockByHash',
    'eth_getBlockByNumber', 'eth_getCode', 'eth_getBlockByNumber',
  ]);
  await target.recovery.inspect(details);
  assert.ok(calls.includes(clock) && calls.includes(current));
  s.canonical = { ...header, hash: bytes(45) };
  await assert.rejects(preview(), /block changed/);
});

test('read every installed module, even idle and thawed, without fetching an empty proposal', async () => {
  const { read, calls } = reader({ epoch: 8n });
  const state = await read();
  assert.deepEqual(state.recoveryState, {
    epoch: 8n, proposal: ZeroHash, readyAt: 0n, expiresAt: 0n, details: null,
  });
  assert.ok(calls.includes(clock) && !calls.includes(current));
  assert.deepEqual(recoveryProgress(state), {
    approvalOpen: false, retirementOpen: false, completionOpen: false, expired: false,
  });
  const empty = reader({ installed: false, epoch: 8n });
  const removed = await empty.read();
  assert.equal(removed.recoveryState, undefined);
  assert.equal(recoveryProgress(removed), null);
  assert.ok(!empty.calls.includes(clock) && !empty.calls.includes(call('recoveryEpoch()')));
  assert.equal((await empty.read(true)).guardian.recoveryEpoch, 8n);
});

test('required and optional recoveries use the same opening and exclusive expiry without a freeze', async () => {
  for (const requireKey of [false, true]) {
    const { read, s } = reader({ ...active, requireKey, queuedHash: bytes(34), readyAt: 1040n });
    for (const now of [1000n, 1119n, 1120n, 4719n, 4720n]) {
      s.now = now;
      const state = await read();
      const open = now >= 1120n && now < 4720n;
      assert.equal(state.guardian.frozen, false);
      assert.equal(state.guardian.queuedHash, s.queuedHash);
      assert.deepEqual(recoveryProgress(state), {
        approvalOpen: open && requireKey, retirementOpen: true,
        completionOpen: open && !requireKey, expired: now >= 4720n,
      });
    }
  }
});

test('emergency freeze alone is actionable until equality and then remains spent', async () => {
  const { read, s } = reader({ freezeUntil: 605800n });
  const before = await read();
  assert.equal(before.guardian.frozen, true);
  assert.equal(recoveryProgress(before).retirementOpen, true);
  s.now = s.freezeUntil;
  const after = await read();
  assert.equal(after.guardian.frozen, false);
  assert.equal(after.guardian.freezeUntil, 605800n);
  assert.equal(recoveryProgress(after).retirementOpen, false);
  await assert.rejects(reader({ freezeUntil: 605801n }).read(), /freeze/);
  await assert.rejects(reader({ freezeUntil: 999n }, (name, raw) => name === call('frozen()') ? toBeHex(1, 32) : raw).read(), /freeze/);
});

test('reject invalid clock, proposal, unavailable getters and a changed canonical block', async () => {
  const replace = (raw, i, val) => raw.slice(0, 2 + i*64) + toBeHex(val, 32).slice(2) + raw.slice(66 + i*64);
  for (const [selector, mutate] of [
    [clock, () => '0x'], [clock, x => replace(x, 0, 8n)], [clock, x => replace(x, 3, 1059n)],
    [clock, x => replace(x, 2, 1n << 96n)], [clock, x => replace(x, 1, 0n)], [current, x => replace(x, 1, 1n << 64n)],
    [current, x => replace(x, 4, 123n)], [current, x => x + '00'],
  ]) {
    const { read } = reader(active, (name, raw) => name === selector ? mutate(raw) : raw);
    await assert.rejects(read(), /recovery/i);
  }
  const { read, calls } = reader({ ...active, canonical: { ...header, hash: bytes(45) } });
  await assert.rejects(read(), /block changed/);
  assert.ok(calls.includes(current));
});
