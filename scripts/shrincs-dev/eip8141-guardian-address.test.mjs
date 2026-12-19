import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ZeroAddress, ZeroHash, dataLength, dataSlice, decodeRlp, encodeRlp, getBytes, hexlify, toBeHex, toQuantity,
} from 'ethers';
import { prepareNativeAccountDeployment } from '../../source/wallet/eip8141NativeAccount.mjs';
import { pairPrivateGuardianFrameRpc } from '../../source/wallet/eip8141PrivateRpc.mjs';
import { checkedGuardianJob, guardianCustody } from '../../source/wallet/guardianCustody.mjs';
import { prepareGuardianDevice } from '../../source/wallet/guardianDevice.mjs';
import { guardianEnrollment } from '../../source/wallet/guardianEnrollment.mjs';
import { enrollmentOwnerDigest } from '../../source/wallet/guardianEnrollmentProof.mjs';
import { createGuardianQrReader, encodeGuardianQr } from '../../source/wallet/guardianQr.mjs';
import { createFixtureSigner } from './development-signer.mjs';
import { bytes, config, fees, fixture, limits, opening, pins, proxy, user } from './eip8141-guardian-recovery-fixture.mjs';
import { block } from './eip8141-rpc-fixture.mjs';
import { ownerCommitment } from './payment-frame.mjs';

const wasm = await WebAssembly.compile(readFileSync(new URL('./private-signer.wasm', import.meta.url)));
const signer = n => createFixtureSigner(wasm, Buffer.alloc(48, n), false, 'zksys');
const keys = { owner: await signer(41), approver: await signer(42) };
const verify = (digest, proof) => keys.owner.verifyProof(getBytes(digest), getBytes(proof));
const linked = role => ({ publicKey: hexlify(keys[role].publicKey), salt: bytes(role === 'owner' ? 43 : 44) });
const approval = linked('approver'), externalOwner = linked('owner');
const address = prepareNativeAccountDeployment(pins, ZeroHash, externalOwner, 5757n).sender;

async function setup(deployed, expected = address) {
  const rotation = deployed ? 5n : 0n;
  const external = {
    nonce: deployed ? 7n : 0n, rotation, code: deployed ? proxy : '0x',
    commitment: ownerCommitment(5757n, rotation, externalOwner.salt, externalOwner.publicKey),
  };
  const { transport } = fixture({ approval: ZeroHash, installed: false }, { ...config, guardian: address });
  const client = pairPrivateGuardianFrameRpc((method, params) => {
    if (params[0] === address || params[0]?.to === address) {
      assert.deepEqual(params.at(-1), { blockHash: block, requireCanonical: true });
      if (method === 'eth_getCode') return external.code;
      if (method === 'eth_getTransactionCount') return toQuantity(external.nonce);
      if (params[0].data === '0x91ee7961') return external.commitment;
      if (params[0].data === '0xc5dbd5a7') return toBeHex(external.rotation, 32);
    }
    return transport(method, params);
  }, pins);
  const jobs = [];
  const read = ({ role, rotation: n }) => {
    assert.equal(n, role === 'owner' ? rotation : 1n);
    return linked(role);
  };
  const account = guardianCustody({
    active() {}, opening: read, slots: { guardianNext: assert.fail, consumeGuardian: assert.fail },
    async sign(job) {
      assert.equal(job.index, null);
      const { signingHash } = await checkedGuardianJob(job, read);
      jobs.push(job);
      return hexlify(keys[job.key.role].sign(getBytes(signingHash)));
    },
  });
  const source = { guardianOpening: (role, _, n) => role === 'owner'
    ? opening(1 + Number(n)) : n === 1n ? { ...approval, nextSignatureBytes: 5777 } : opening(12) };
  const enrollment = await guardianEnrollment(client, {
    ...user, owner: { account: source, generation: 0n },
    approver: { account: source, generation: 0n, rotation: 1n },
  });
  const plan = await enrollment.prepare({
    protected: true, recovery: ZeroAddress, requireSpendingKey: false, delay: 0n, maxSingleFee: fees.maxFee, fees, limits,
  });
  const options = { ...user, verify, generation: 0n, approve: () => true, current: () => true };
  const companion = account.guardianDevice(client, { ...options, role: 'approver' });
  const device = { ...options, role: 'owner', sign: assert.fail };
  const prepared = await prepareGuardianDevice(client, plan, device, undefined, expected);
  const context = device => ({ client, device, current: options.current, enrollment: prepared.enrollment.bytes });
  return { external, prepared, companion, owner: context(device), peer: context(companion), jobs, read };
}

for (const deployed of [false, true]) {
  test('typed approval verifies two independent stateless proofs for ' +
    (deployed ? 'the rotated owner' : 'the exact undeployed birth'), async () => {
    const { prepared, companion, owner, peer, jobs, read, external } = await setup(deployed);
    const proof = prepared.enrollment;
    assert.equal(prepared.summary.approverAddress, address);
    const review = await companion.enrollment(proof.bytes);
    assert.equal(review.summary.approverAddress, address);
    assert.deepEqual(jobs, []);
    const joined = await review.confirm();
    await assert.rejects(review.confirm(), /permission/);
    assert.equal(dataLength(joined), 11634);
    assert.equal(dataSlice(joined, 5777, 5825), externalOwner.publicKey);
    assert.deepEqual(jobs.map(job => job.key.role), ['approver', 'owner']);
    for (const job of jobs) await assert.rejects(checkedGuardianJob({ ...job, index: 0 }, read));
    await assert.rejects(checkedGuardianJob({ ...jobs[1], enrollment: encodeRlp(decodeRlp(proof.bytes).slice(0, 15)) }, read));
    const first = dataSlice(joined, 0, 5777);
    await assert.rejects(encodeGuardianQr(peer, 'confirm', first), /Invalid Guardian QR/);
    await assert.rejects(proof.confirm(first));
    const bad = getBytes(joined);
    bad[6000] ^= 1;
    await assert.rejects(proof.confirm(bad), /approval account/);
    await assert.rejects(prepared.authorize(), /Confirm the approval key/);
    const frames = await encodeGuardianQr(peer, 'confirm', joined);
    assert.equal(frames.length, 19);
    assert.ok(frames.every(text => text.length <= 920));
    let result;
    const reader = createGuardianQrReader(owner, 'confirm', accepted => { result = accepted; });
    for (const frame of frames.toReversed()) await reader.push(frame);
    assert.equal(result.value, joined);
    await proof.confirm(result.value);
    if (deployed) external.nonce++;
    else external.code = proxy;
    await assert.rejects(prepared.authorize(), /approval account changed/);
  });
}

test('typed pairing refuses changes before a companion signs or the owner enrolls', async () => {
  for (const bad of [ZeroAddress, user.address]) await assert.rejects(setup(false, bad), /approval account/);
  const { prepared, companion, jobs, external } = await setup(false);
  const fields = decodeRlp(prepared.enrollment.bytes);
  const wrong = encodeRlp(fields.with(15, bytes(55, 20)));
  const empty = { deployed: false, nonce: 0n, rotation: 0n, commitment: null, validator: ZeroAddress };
  assert.throws(() => enrollmentOwnerDigest(wrong, empty, externalOwner), /approval account/);
  assert.throws(() => enrollmentOwnerDigest(prepared.enrollment.bytes, empty, approval), /approval account/);
  await assert.rejects(companion.enrollment(wrong), /approval account/);
  const review = await companion.enrollment(prepared.enrollment.bytes);
  external.code = proxy;
  external.commitment = bytes(99);
  await assert.rejects(review.confirm(), /approval account/);
  assert.deepEqual(jobs, []);
  const second = await setup(true);
  const proof = second.prepared.enrollment;
  const signed = await (await second.companion.enrollment(proof.bytes)).confirm();
  second.external.commitment = bytes(99);
  await assert.rejects(proof.confirm(signed), /approval account changed/);
  await assert.rejects(second.prepared.authorize(), /Confirm the approval key/);
});
