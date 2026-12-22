import assert from 'node:assert/strict';
import test from 'node:test';
import { ZeroHash, concat, decodeBase64, decodeRlp, encodeBase64, encodeRlp, id, keccak256 } from 'ethers';
import {
  checkGuardianHandoff,
  createGuardianRescueReader,
  encodeGuardianHandoff,
  encodeGuardianRescue,
  prepareGuardianRescue,
  matchesGuardianRescue,
} from '../../source/wallet/guardianRescue.mjs';
import { pairGuardianRecovery, recoveryActionFor } from '../../source/wallet/guardianRecovery.mjs';
import { createGuardianQrReader } from '../../source/wallet/guardianQr.mjs';
import {
  bytes,
  config,
  contact,
  fixture,
  opening,
  pins,
  user,
} from './eip8141-guardian-recovery-fixture.mjs';

function replacement(seed = 16) {
  const calls = [];
  return {
    calls,
    async guardianOpening(role, generation, rotation) {
      calls.push([role, generation, rotation]);
      return opening(seed + (role === 'owner' ? 0 : 32) + Number(rotation));
    },
    sign: assert.fail,
  };
}

async function read(client, text, handoff = false) {
  let result;
  const reader = createGuardianRescueReader(
    client,
    () => true,
    (r) => {
      assert.equal(result, undefined);
      result = r;
    },
    handoff
  );
  assert.deepEqual(await reader.push(text), { received: 1, total: 1 });
  assert.equal(await reader.push(text), undefined);
  assert.ok(text.length <= 920);
  return result;
}

test('owner rescue template includes the original public opening only and can be checked offline', async () => {
  const { pair, s } = fixture();
  const info = { ...user, initialOwner: { ...user.initialOwner, secret: 'local-only' }, sign: assert.fail };
  const [text] = encodeGuardianRescue(pair.client, info, {
    ...config,
    guardianBirth: contact,
    rpc: 'untrusted',
  });
  assert.match(text, /^PG1:rescue:[0-9a-f]{64}:1\/1:/);
  const r = await read(pair.client, text);
  assert.equal(r.kind, 'rescue');
  assert.equal(r.info.address, user.address);
  assert.equal(r.info.userSalt, user.userSalt);
  assert.equal(r.info.initCodeHash, user.initCodeHash);
  assert.deepEqual(Object.keys(r.info.initialOwner), ['publicKey', 'salt']);
  assert.equal(r.summary.recovery, pair.recovery);
  assert.equal(r.details, undefined);
  assert.deepEqual(r.config, { guardian: config.guardian, delay: 60n, window: 3600n });
  assert.deepEqual(encodeGuardianRescue(pair.client, r.info, r.config), [text]);
  assert.ok(Object.isFrozen(r.info.initialOwner));
  assert.throws(() => recoveryActionFor(pair.client, r), /permission/);
  assert.deepEqual(s.requests, []);
});

test('the replacement backup and guardian agree on the exact vote through a public card', async () => {
  const { pair, s } = fixture({ rotation: 9n });
  const backup = replacement();
  const details = await prepareGuardianRescue(pair, backup);
  assert.deepEqual(backup.calls, [
    ['owner', 0n, 11n],
    ['approver', 0n, 2n],
  ]);
  assert.equal(details.epoch, 7n);
  assert.equal(await matchesGuardianRescue(details, backup), true);
  assert.equal(await matchesGuardianRescue(details, replacement(17)), false);
  const other = await prepareGuardianRescue(pair, backup);
  assert.notEqual(other.salt, details.salt);
  const count = s.requests.length;
  const [text] = encodeGuardianRescue(pair.client, user, config, details);
  const scanned = await read(pair.client, text);
  assert.deepEqual(scanned.details, details);
  assert.equal(s.requests.length, count);
  const vote = await pair.prepare('vote', scanned.details);
  assert.equal(scanned.summary.proposal, vote.summary.proposal);
  assert.equal(scanned.summary.recovery, vote.summary.recoveryModule);
  assert.notEqual(scanned.summary.signingHash, scanned.summary.proposal);
  Object.assign(s, { current: scanned.details, ready: 1060n, now: 1060n });
  const approved = await pair.prepare('approve', scanned.details, 'approver');
  assert.equal(approved.action.proposal, scanned.summary.proposal);
  assert.deepEqual(approved.action.details, details);
  await assert.rejects(pair.prepare('execute', scanned.details), /unavailable/);
  assert.ok(!s.requests.includes('eth_sendRawTransaction'));
});

test('a single-key proposal derives no approval key and checks the epoch again', async () => {
  const { pair, s } = fixture({ approval: ZeroHash, requireKey: false });
  const backup = replacement();
  const d = await prepareGuardianRescue(pair, backup);
  assert.equal(d.nextApproval, ZeroHash);
  assert.equal(d.approvalRotation, 0n);
  assert.deepEqual(backup.calls, [['owner', 0n, 2n]]);
  assert.equal(await matchesGuardianRescue(d, backup), true);
  assert.deepEqual(
    (await read(pair.client, encodeGuardianRescue(pair.client, user, config, d)[0])).details,
    d
  );
  await assert.rejects(
    prepareGuardianRescue(pair, {
      async guardianOpening() {
        s.epoch++;
        return opening(77);
      },
    }),
    /changed/
  );
  s.installed = false;
  await assert.rejects(prepareGuardianRescue(pair, backup), /not installed/);
});

test('QR identities, deployment, generation and cancellation are checked before review', async () => {
  const { pair, transport } = fixture();
  const [text] = encodeGuardianRescue(pair.client, user, config);
  const other = pairGuardianRecovery(transport, { ...pins, expectedGenesisHash: bytes(71) }, config);
  await assert.rejects(read(other.client, text));
  for (const bad of [
    { ...user, userSalt: bytes(37) },
    { ...user, address: contact.address },
    { ...user, initCodeHash: bytes(73) },
    { ...user, genesis: bytes(34) },
  ])
    assert.throws(() => encodeGuardianRescue(pair.client, bad, config));
  for (const bad of [
    { ...config, window: 0n },
    { ...config, guardian: user.address },
    { ...config, threshold: 2n },
  ])
    assert.throws(() => encodeGuardianRescue(pair.client, user, bad));
  const make = (r) => createGuardianRescueReader(pair.client, r, assert.fail);
  const open = make(() => true);
  const pending = open.push(text);
  open.close();
  await pending;
  let active = true;
  const pending2 = make(() => active).push(text);
  active = false;
  await assert.rejects(pending2);
  await assert.rejects(make(() => false).push(text));
  const qr = createGuardianQrReader(
    { client: pair.client, device: { ...user, role: 'owner' }, current: () => true },
    'contact',
    assert.fail
  );
  await assert.rejects(qr.push(text));
});

test('rejects malformed and retagged public fields, extra payloads and exhausted rotations', async () => {
  const { pair } = fixture();
  const d = await prepareGuardianRescue(pair, replacement());
  const [text] = encodeGuardianRescue(pair.client, user, config, d);
  const fields = decodeRlp(decodeBase64(text.split(':').at(-1)).slice(32));
  const scope = id(JSON.stringify(['PG1', 'rescue', '5757', pair.client.genesis]));
  const rewrite = (list) => {
    const raw = encodeRlp(list);
    const packet = concat([keccak256(raw), raw]);
    return 'PG1:rescue:' + keccak256(concat([scope, packet])).slice(2) + ':1/1:' + encodeBase64(packet);
  };
  for (const input of [
    text + ' ',
    text.replace('1/1', '1/2'),
    text.replace('rescue', 'plan'),
    'x'.repeat(921),
    rewrite([...fields, bytes(2)]),
    rewrite(fields.with(2, contact.address)),
    rewrite(fields.with(3, bytes(17, 48))),
    rewrite(fields.with(8, '0x003c')),
    rewrite(fields.with(11, '0x01')),
    rewrite(fields.with(12, fields[10])),
  ])
    await assert.rejects(read(pair.client, input));
  const end = fixture({ rotation: (1n << 64n) - 3n });
  await assert.rejects(prepareGuardianRescue(end.pair, { guardianOpening: assert.fail }), /Invalid/);
});

test('one typed recovery handoff preserves the exact request without granting authority', async () => {
  const { pair, s } = fixture();
  const details = await prepareGuardianRescue(pair, replacement());
  const request = { info: user, config, details };
  const state = () => pair.client.readAccount(user.address);
  const encode = async (kind) => encodeGuardianHandoff(pair.client, request, kind, await state())[0];
  const vote = await encode('vote');
  assert.match(vote, /^PG1:handoff:[a-f0-9]{64}:1\/1:/);
  await assert.rejects(read(pair.client, vote));
  await assert.rejects(read(pair.client, vote.replace('handoff', 'rescue'), true));
  const scanned = await read(pair.client, vote, true);
  assert.equal(scanned.kind, 'handoff');
  assert.equal(scanned.handoff.kind, 'vote');
  assert.deepEqual(scanned.details, details);
  assert.throws(() => recoveryActionFor(pair.client, scanned), /permission/);
  const initial = await state();
  assert.throws(() => checkGuardianHandoff(scanned, initial, 'freeze'));
  assert.throws(() => encodeGuardianHandoff(pair.client, request, 'payment', initial));

  Object.assign(s, { current: details, ready: 1060n });
  await assert.rejects(read(pair.client, vote, true));
  const decline = await encode('retire');
  assert.equal((await read(pair.client, decline, true)).handoff.kind, 'retire');
  await assert.rejects(encode('approve'));
  s.now = 1060n;
  const approve = await encode('approve');
  s.now++;
  const approval = await read(pair.client, approve, true);
  assert.equal(checkGuardianHandoff(approval, await state(), 'approve'), true);
  await assert.rejects(encode('execute'));
  s.requireKey = false;
  await assert.rejects(read(pair.client, approve, true));
  const execute = await encode('execute');
  assert.equal((await read(pair.client, execute, true)).handoff.kind, 'execute');
  s.now = 4660n;
  await assert.rejects(read(pair.client, execute, true));
  assert.ok(!s.requests.includes('eth_sendRawTransaction'));
});

test('typed handoffs block stale votes and completion but can veto the exact stale request', async () => {
  const { pair, s } = fixture();
  const details = await prepareGuardianRescue(pair, replacement());
  const encode = async (kind, request = details) => encodeGuardianHandoff(
    pair.client, { info: user, config, details: request }, kind, await pair.client.readAccount(user.address)
  )[0];
  const original = await encode('vote');
  Object.assign(s, { rotation: 1n, approvalRotation: 1n });
  await assert.rejects(read(pair.client, original, true), /handoff/);
  await assert.rejects(encode('vote'), /handoff/);
  Object.assign(s, { current: details, ready: s.now });
  await assert.rejects(encode('approve'), /handoff/);
  s.requireKey = false;
  await encode('execute');
  s.approvalRotation++;
  await assert.rejects(encode('execute'), /handoff/);
  for (const current of [details, { ...details, newRotation: 0n, approvalRotation: 1n }]) {
    s.current = current;
    const veto = await read(pair.client, await encode('retire', current), true);
    assert.deepEqual(veto.details, current);
    assert.equal(veto.handoff.kind, 'retire');
  }
});

test('emergency handoffs bind the current queue and freeze-only deadline without a proposal', async () => {
  const { pair, s } = fixture({ delay: 60n, queuedHash: bytes(86), readyAt: 1050n });
  const encode = async kind => encodeGuardianHandoff(pair.client, { info: user, config }, kind,
    await pair.client.readAccount(user.address))[0];
  const freeze = await encode('freeze');
  assert.equal((await read(pair.client, freeze, true)).summary.proposal, ZeroHash);
  s.queuedHash = bytes(87);
  await assert.rejects(read(pair.client, freeze, true));
  Object.assign(s, { queuedHash: ZeroHash, readyAt: 0n, freezeUntil: 1200n });
  const retire = await encode('retire');
  assert.equal((await read(pair.client, retire, true)).details, undefined);
  s.epoch++;
  await assert.rejects(read(pair.client, retire, true));
  s.epoch--;
  s.freezeUntil++;
  await assert.rejects(read(pair.client, retire, true));
  s.freezeUntil--;
  s.now = 1200n;
  await assert.rejects(read(pair.client, retire, true));
  await assert.rejects(encode('freeze'));
});
