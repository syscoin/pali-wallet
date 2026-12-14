import assert from 'node:assert/strict';
import test from 'node:test';
import { ZeroHash, concat, decodeBase64, decodeRlp, encodeBase64, encodeRlp, id, keccak256 } from 'ethers';
import {
  createGuardianRescueReader,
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

async function read(client, text) {
  let result;
  const reader = createGuardianRescueReader(
    client,
    () => true,
    (r) => {
      assert.equal(result, undefined);
      result = r;
    }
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
