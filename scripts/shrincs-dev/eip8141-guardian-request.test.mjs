import assert from 'node:assert/strict';
import test from 'node:test';
import { ZeroHash } from 'ethers';
import {
  matchGuardianRequest,
  prepareGuardianRequest,
} from '../../source/wallet/guardianRequest.mjs';
import { bytes, fixture, input, pay, storage } from './eip8141-guardian-payment-fixture.mjs';

test('owner must review and durably record exactly the next payment before signing', async () => {
  const { client, device, vault, queue, state } = fixture();
  const order = [];
  device.approve = (summary) => {
    order.push(summary.kind);
    return true;
  };
  device.sign = (_, size) => {
    assert.equal(vault.records.size, 1);
    order.push('sign');
    return bytes(12, size);
  };
  const record = await queue();
  assert.doesNotMatch(record, /seed|not exported/);
  assert.deepEqual(order, ['queueProtected', 'sign']);
  const release = await matchGuardianRequest(client, device, vault);
  assert.equal(release.status, 'matched');
  assert.equal(release.summary.signingHash, state.guardian.queuedHash);
  assert.equal(release.summary.recipient, pay.target);
  assert.equal(release.summary.amount, '1.000000000000000001');
  assert.equal(release.summary.maximumFee, String(input.fees.maxFee));
  assert.equal(release.summary.priorityFeePerGas, '12');
  assert.equal(release.summary.nonce, '4');
  assert.equal(release.summary.chainId, '5757');
  assert.equal(release.summary.role, 'owner');
  assert.equal((await release.authorize()).signingHash, state.guardian.queuedHash);
  assert.deepEqual(order, ['queueProtected', 'sign', 'execute', 'sign']);
});

test('restore needs a full explicit re-import and an independent approval on the second device', async () => {
  const { client, device, vault, state, queue } = fixture();
  const record = await queue();
  const restored = storage();
  const second = {
    ...device,
    role: 'approver',
    approve: (s) => s.recipient === pay.target && s.role === 'approver',
  };
  for (const [who, storage] of [
    [device, restored],
    [second, vault],
  ]) {
    const unknown = await matchGuardianRequest(client, who, storage);
    assert.deepEqual(unknown, { status: 'unrecognized', message: 'Not requested on this device' });
  }
  await assert.rejects(
    matchGuardianRequest(client, second, restored, { importRequest: state.guardian.queuedHash })
  );
  const grant = await (await matchGuardianRequest(client, device, vault)).authorize();
  const partner = await matchGuardianRequest(client, second, restored, { importRequest: record });
  assert.equal(restored.records.size, 0);
  assert.equal(partner.status, 'imported');
  assert.equal((await partner.authorize(grant)).digest, state.guardian.queuedHash);
  assert.equal((await matchGuardianRequest(client, second, restored)).status, 'matched');
});

test('declined review and failed durable save do not consume a signing slot', async () => {
  const { client, device, vault } = fixture();
  device.sign = assert.fail;
  const denied = await prepareGuardianRequest(
    client,
    input,
    { ...device, approve: () => false },
    vault
  );
  await assert.rejects(denied.authorize(), /declined/);
  const failed = await prepareGuardianRequest(client, input, device, { writeSealed: () => false });
  await assert.rejects(failed.authorize(), /not saved/);
  assert.equal(vault.records.size, 0);
});

test('a queued flag, digest or saved display cannot replace live account, fees and payment checks', async () => {
  const { client, device, state, queue } = fixture();
  const record = await queue();
  const restore = storage();
  const load = (saved, who = device) =>
    matchGuardianRequest(client, who, restore, { importRequest: JSON.stringify(saved) });
  const saved = JSON.parse(record);
  for (const wrong of [
    { chainId: 31337n },
    { genesis: bytes(9) },
    { address: pay.target },
    { initCodeHash: bytes(9) },
    { role: 'other' },
  ])
    await assert.rejects(load(saved, { ...device, ...wrong }));
  for (const change of [
    { recipient: bytes(99, 20) },
    { amount: '100' },
    { maximumFee: '1' },
    { priorityFeePerGas: '0' },
  ])
    await assert.rejects(load({ ...saved, ...change }), /differs/);
  for (const edit of [
    (p) => (p.action.value = '2'),
    (p) => (p.action.target = bytes(9, 20)),
    (p) => (p.fees.maxFee = '1'),
  ]) {
    const p = JSON.parse(saved.plan);
    edit(p);
    p.queued = false;
    delete p.expectedSigningHash;
    await assert.rejects(load({ ...saved, plan: JSON.stringify(p) }));
  }
  state.nonce++;
  await assert.rejects(load(saved), /account/);
  state.nonce--;
  state.guardian.queuedHash = bytes(77);
  await assert.rejects(load(saved), /account/);
  assert.equal(restore.records.size, 0);
});

test('chain time bounds eligibility and an expired grant cannot be signed after review', async () => {
  const { client, state, device, vault, queue } = fixture();
  const read = () => matchGuardianRequest(client, device, vault);
  assert.equal((await read()).status, 'none');
  await queue();
  state.timestamp--;
  assert.deepEqual(await read(), { status: 'waiting', readyAt: 560n });
  state.timestamp++;
  const release = await read();
  state.timestamp += 604800n;
  await assert.rejects(release.authorize(), /window/);
  await assert.rejects(read(), /window/);
  Object.assign(state.guardian, { freezeUntil: state.timestamp + 604800n, frozen: true });
  assert.equal((await read()).status, 'frozen');
});

test('a recovery request does not interrupt a queued payment, but quorum freeze clears it', async () => {
  const { client, state, device, vault, queue } = fixture();
  Object.assign(state.guardian, { recovery: bytes(18, 20), recoveryEpoch: 7n });
  await queue();
  const read = () => matchGuardianRequest(client, device, vault);
  state.recoveryState = { epoch: 7n, proposal: bytes(87), readyAt: 700n, expiresAt: 900n };
  const release = await read();
  assert.equal(release.status, 'matched');
  assert.equal((await release.authorize()).signingHash, state.guardian.queuedHash);
  const pending = await read();
  device.sign = assert.fail;
  Object.assign(state.guardian, {
    freezeUntil: state.timestamp + 604800n, frozen: true, queuedHash: ZeroHash, readyAt: 0n,
  });
  await assert.rejects(pending.authorize(), /changed|frozen|queue/);
  assert.equal((await read()).status, 'none');
  state.timestamp = state.guardian.freezeUntil;
  state.guardian.frozen = false;
  assert.equal((await read()).status, 'none');
});

test('a queue disappearing between canonical read and preparation cannot turn into a direct payment', async () => {
  const { client, state, device, queue } = fixture();
  const saved = JSON.parse(await queue());
  const plan = JSON.parse(saved.plan);
  plan.queued = false;
  saved.plan = JSON.stringify(plan);
  const read = client.readAccount;
  client.readAccount = async () => {
    const observed = await read();
    Object.assign(state.guardian, { queuedHash: ZeroHash, readyAt: 0n, delay: 0n });
    return observed;
  };
  await assert.rejects(
    matchGuardianRequest(client, device, storage(), { importRequest: JSON.stringify(saved) }),
    /differs/
  );
});

test('explicit restore still depends on enrollment, a fresh approval and acknowledged storage', async () => {
  const { client, device, queue } = fixture();
  const importRequest = await queue();
  const restore = storage();
  const match = (overrides) =>
    matchGuardianRequest(client, { ...device, sign: assert.fail, ...overrides }, restore, {
      importRequest,
    });
  await assert.rejects(match({ current: () => false }), /permission/);
  const denied = await match({ approve: () => false });
  await assert.rejects(denied.authorize(), /declined/);
  restore.writeSealed = () => false;
  const rejected = await match({});
  await assert.rejects(rejected.authorize(), /not saved/);
  assert.equal(restore.records.size, 0);
});
