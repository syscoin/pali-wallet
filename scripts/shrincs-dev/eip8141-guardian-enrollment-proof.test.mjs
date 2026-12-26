import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ZeroAddress, ZeroHash, concat, dataLength, decodeRlp, encodeRlp, getBytes, hexlify } from 'ethers';

import { guardianEnrollment } from '../../source/wallet/guardianEnrollment.mjs';
import {
  enrollmentChallenge, readEnrollmentChallenge, verifyEnrollmentProof,
} from '../../source/wallet/guardianEnrollmentProof.mjs';
import { createFixtureSigner } from './development-signer.mjs';
import { bytes, fees, fixture, limits, opening, user } from './eip8141-guardian-recovery-fixture.mjs';
import { ownerCommitment } from './payment-frame.mjs';

const challenge = bytes(34);
const { pair } = fixture({ approval: ZeroHash, requireKey: false });
const state = await pair.client.readAccount(user.address);
const current = opening(11);
const local = { current, rotation: state.nonce };
const policy = (approvalRotation = local.rotation) => ({
  kind: 'setGuardianPolicy', recovery: pair.recovery, requireSpendingKey: true,
  approver: current, approvalRotation, delay: 172800n, maxSingleFee: fees.maxFee,
  approvalCommitment: ownerCommitment(5757n, approvalRotation, current.salt, current.publicKey),
});

test('a real stateless signature proves first enrollment only for the exact reviewed policy', async () => {
  const wasm = await WebAssembly.compile(readFileSync(new URL('./private-signer.wasm', import.meta.url)));
  const signer = await createFixtureSigner(wasm, Buffer.alloc(48, 41), false, 'zksys');
  const key = { ...current, publicKey: hexlify(signer.publicKey) };
  const account = {
    guardianOpening: (role, _, n) =>
      role === 'owner' ? opening(1 + Number(n)) : n === state.nonce ? key : opening(12),
  };
  const setup = await guardianEnrollment(pair.client, {
    ...user, owner: { account, generation: 0n },
    approver: { account, generation: 0n, rotation: state.nonce },
  });
  const plan = await setup.prepare({
    protected: true, recovery: pair.recovery, requireSpendingKey: true,
    delay: 172800n, maxSingleFee: 24_000_000_000n, fees, limits,
  });
  const raw = enrollmentChallenge(user, state, plan.action, challenge);
  const independent = await fixture({ approval: ZeroHash, requireKey: false }).pair.client.readAccount(user.address);
  const result = readEnrollmentChallenge(user, independent, { current: key, rotation: independent.nonce }, getBytes(raw));
  // Both CREATE2 addresses and the account init code hash bind this vector to the pinned proxy.
  assert.equal(result.digest, '0x09df4171b09d72d7f0d81d21bb58552415a381f729f8a93c72d83f7ec0dfdc76');
  assert.notEqual(result.digest, plan.expectedSigningHash);
  assert.deepEqual(result.action, plan.action);
  assert.equal(result.summary.requireSpendingKey, true);
  assert.equal(result.summary.sender, user.address);
  assert.equal(result.challenge, challenge);
  assert.ok(Object.isFrozen(result.summary) && Object.isFrozen(result.action.approver));
  const sig = signer.sign(getBytes(result.digest));
  assert.equal(sig.length, 5777);
  const verify = (digest, proof) => signer.verifyProof(getBytes(digest), getBytes(proof));
  const check = (id, s, a, c) => verifyEnrollmentProof(id, s, a, c, sig, verify);
  assert.equal(await check(user, state, plan.action, challenge), true);
  for (const change of [{ delay: 1n }, { maxSingleFee: 1n }, { requireSpendingKey: false }])
    await assert.rejects(check(user, state, { ...plan.action, ...change }, challenge));
  await assert.rejects(check(user, state, plan.action, bytes(35)));
  await assert.rejects(check(user, { ...state, nonce: 2n }, plan.action, challenge));
  for (const change of [{ genesis: bytes(22) }, { address: bytes(7, 20) }, { initCodeHash: bytes(14) }])
    await assert.rejects(check({ ...user, ...change }, state, plan.action, challenge));
  const recovery = bytes(9, 20);
  await assert.rejects(check(user, { ...state, guardian: { ...state.guardian, recovery } },
    { ...plan.action, recovery }, challenge));
  sig[100] ^= 1;
  await assert.rejects(check(user, state, plan.action, challenge));
});

test('independent identity, state, opening and canonical wire bytes must agree', () => {
  const raw = enrollmentChallenge(user, state, policy(), challenge);
  const read = (input = raw, device = local, id = user, s = state) =>
    readEnrollmentChallenge(id, s, device, input);
  for (const change of [
    { chainId: 31337n }, { genesis: bytes(25) }, { address: bytes(7, 20) }, { initCodeHash: bytes(14) },
  ]) assert.throws(() => read(raw, local, { ...user, ...change }));
  for (const change of [{ rotation: 0n }, { current: opening(14) }, { current: { ...current, salt: bytes(15) } }])
    assert.throws(() => read(raw, { ...local, ...change }));
  for (const change of [{ recovery: ZeroAddress }, { frozen: true }, { approvalCommitment: bytes(8), maxSingleFee: 1n }])
    assert.throws(() => read(raw, local, user, { ...state, guardian: { ...state.guardian, ...change } }));
  for (const change of [{ validator: bytes(9, 20) }, { nonce: 2n }])
    assert.throws(() => read(raw, local, user, { ...state, ...change }));
  for (const change of [
    { kind: 'execute' }, { approver: opening(10) }, { approvalRotation: 2n },
    { requireSpendingKey: 1 }, { delay: -1n }, { maxSingleFee: 0n },
  ]) assert.throws(() => enrollmentChallenge(user, state, { ...policy(), ...change }, challenge));
  const fields = decodeRlp(raw);
  for (const [i, value] of [
    [0, bytes(33)], [6, ZeroHash], [7, [current.publicKey]], [10, bytes(9)], [12, '0x00'], [12, '0x02'],
    [13, concat(['0x00', fields[13]])], [13, bytes(1, 7)], [14, '0x'], [14, bytes(1, 17)],
  ]) assert.throws(() => read(encodeRlp(fields.with(i, value))));
  for (const bad of [encodeRlp(fields.slice(1)), encodeRlp([...fields, '0x']), bytes(1, 339)])
    assert.throws(() => read(bad));
});

test('combined protection and recovery enrollment requires a matching local module', () => {
  const initial = { ...state, guardian: { ...state.guardian, recovery: ZeroAddress } };
  const id = { ...user, pinnedRecovery: pair.recovery };
  const raw = enrollmentChallenge(id, initial, policy(), challenge);
  assert.equal(readEnrollmentChallenge(id, initial, local, raw).summary.recovery, pair.recovery);
  assert.throws(() => readEnrollmentChallenge(user, initial, local, raw));
  assert.throws(() => readEnrollmentChallenge({ ...id, pinnedRecovery: bytes(8, 20) }, initial, local, raw));
  assert.throws(() => readEnrollmentChallenge(id,
    { ...state, guardian: { ...state.guardian, recovery: bytes(11, 20) } }, local, raw));
});

test('zero integers and maximum policy widths round-trip without truncation', () => {
  for (const high of [false, true]) {
    const rotation = high ? (1n << 64n) - 2n : 0n;
    const s = { ...state, nonce: rotation, guardian: { ...state.guardian, recovery: ZeroAddress } };
    const a = { ...policy(rotation), requireSpendingKey: false, recovery: ZeroAddress,
      delay: high ? (1n << 48n) - 1n : 0n, maxSingleFee: high ? (1n << 128n) - 1n : 1n };
    const raw = enrollmentChallenge(user, s, a, challenge);
    if (high) assert.equal(dataLength(raw), 338);
    const checked = readEnrollmentChallenge(user, s, { current, rotation }, raw);
    assert.equal(checked.summary.approvalRotation, rotation);
    assert.equal(checked.summary.delay, a.delay);
    assert.equal(checked.summary.maxSingleFee, a.maxSingleFee);
  }
});

test('the verifier requires the stateless format and an explicit success', async () => {
  let calls = 0;
  const check = sig => verifyEnrollmentProof(user, state, policy(), challenge, sig, () => { calls++; return 1; });
  for (const size of [548, 564, 580, 5776, 5778]) await assert.rejects(check(bytes(255, size)));
  await assert.rejects(check(bytes(0, 5777)));
  assert.equal(calls, 0);
  await assert.rejects(check(bytes(255, 5777)));
  assert.equal(calls, 1);
});
