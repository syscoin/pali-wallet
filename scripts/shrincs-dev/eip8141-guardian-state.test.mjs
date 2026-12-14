import assert from 'node:assert/strict';
import test from 'node:test';
import { ZeroHash, toBeHex } from 'ethers';
import { guardianSession } from '../../source/wallet/guardianSession.mjs';
import { guardianProposal } from '../../source/wallet/guardianRecovery.mjs';
import { recoveryProgress } from '../../source/wallet/guardianRecoveryState.mjs';
import { pairPrivateGuardianFrameRpc } from '../../source/wallet/eip8141PrivateRpc.mjs';
import { block, header } from './eip8141-rpc-fixture.mjs';
import { bytes, call, config, details, fixture, pins, user } from './eip8141-guardian-recovery-fixture.mjs';

const active = { frozen: true, requireKey: false, delay: 60n, current: details, retireAt: 1050n, ready: 1120n };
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
    retireAt: 1050n, approveAt: 1060n, fallbackAt: 1120n, expiresAt: 4720n, consent: ZeroHash,
  });
  assert.deepEqual(calls.filter(v => v === clock || v === current), [clock, current]);
  assert.equal(calls.at(-1), 'eth_getBlockByNumber');
  assert.deepEqual((await read()).recoveryState, state.recoveryState);
});

test('no clock lookup on ordinary accounts or idle modules, retired epoch is receipt-only', async () => {
  for (const installed of [true, false]) {
    const { calls, read } = reader({ installed, epoch: 8n });
    assert.equal((await read()).recoveryState, undefined);
    assert.ok(!calls.includes(clock) && !calls.includes(current));
    if (!installed) {
      assert.ok(!calls.includes(call('recoveryEpoch()')));
      assert.equal((await read(true)).guardian.recoveryEpoch, 8n);
    }
  }
  const { read, calls } = reader({ ...active, current: null, ready: 0n, now: 1050n });
  const state = await read();
  assert.equal(state.recoveryState.details, null);
  assert.deepEqual(recoveryProgress(state), { approvalOpen:false, retirementOpen:true, completionOpen:false, expired:false });
  assert.ok(!calls.includes(current));
});

test('clock boundaries are inclusive except expiry, consent and fallback are alternatives', async () => {
  const { read, s } = reader(active);
  const at = async now => { s.now = now; return recoveryProgress(await read()); };
  assert.equal((await at(1049n)).retirementOpen, false);
  assert.equal((await at(1050n)).retirementOpen, true);
  assert.equal((await at(1059n)).approvalOpen, false);
  assert.equal((await at(1060n)).approvalOpen, true);
  s.consent = (await read()).recoveryState.proposal;
  assert.equal((await at(1061n)).completionOpen, true);
  assert.equal((await at(1061n)).approvalOpen, false);
  s.consent = bytes(43);
  assert.equal((await at(1119n)).completionOpen, false);
  assert.equal((await at(1120n)).approvalOpen, false);
  assert.equal((await at(1120n)).completionOpen, true);
  assert.equal((await at(4719n)).completionOpen, true);
  assert.deepEqual(await at(4720n), { approvalOpen:false, retirementOpen:true, completionOpen:false, expired:true });
  const required = await reader({ ...active, ready: 1060n, requireKey: true, consent: bytes(43) }).read();
  assert.equal(required.recoveryState.expiresAt, 4660n);
  assert.equal(required.recoveryState.consent, bytes(43));
  assert.equal(recoveryProgress(required), null);
});

test('reject invalid clock, proposal, unavailable getters and a changed canonical block', async () => {
  const replace = (raw, i, val) => raw.slice(0, 2 + i*64) + toBeHex(val, 32).slice(2) + raw.slice(66 + i*64);
  for (const [selector, mutate] of [
    [clock, () => '0x'], [clock, x => replace(x, 0, 8n)], [clock, x => replace(x, 3, 1059n)],
    [clock, x => replace(x, 2, 1n << 96n)], [current, x => replace(x, 1, 1n << 64n)],
    [current, x => replace(x, 4, 123n)], [current, x => x + '00'],
  ]) {
    const { read } = reader(active, (name, raw) => name === selector ? mutate(raw) : raw);
    await assert.rejects(read(), /recovery/i);
  }
  const { read, calls } = reader({ ...active, canonical: { ...header, hash: bytes(45) } });
  await assert.rejects(read(), /block changed/);
  assert.ok(calls.includes(current));
});
