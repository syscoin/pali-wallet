import assert from 'node:assert/strict';
import { hkdfSync } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Transaction } from 'bitcoinjs-lib';
import { createFixtureSigner } from './development-signer.mjs';
import { paymentOpening, signP2mrPayment } from './p2mr-payment.mjs';

// This is a byte-level acceptance fixture, not a public address, recovery wire,
// wallet discovery implementation, or a production durable store.
const genesis = Buffer.from('01' + '00'.repeat(31), 'hex');
const phraseSeed = Buffer.alloc(64, 0x57);
const keyInfo = Buffer.from('Pali UTXO successor fixture v1');
const changeIndex = 1;
const full = 5777;
const compact = 548;
const initialSeed = () =>
  bytes(
    hkdfSync(
      'sha256',
      phraseSeed,
      genesis,
      'Pali UTXO initial fixture key v1',
      48
    )
  );
const nonce = (i) => Buffer.alloc(16, i);
const opReturn = (salt) => Buffer.concat([Buffer.of(0x6a, 16), salt]);
const bytes = (buf) => Buffer.from(buf);

function nextSeed(predecessor, vout, salt) {
  assert.equal(predecessor.length, 32);
  assert.equal(salt.length, 16);
  const outpoint = Buffer.alloc(4);
  outpoint.writeUInt32LE(vout);
  return bytes(
    hkdfSync(
      'sha256',
      phraseSeed,
      salt,
      Buffer.concat([
        keyInfo,
        genesis,
        predecessor,
        outpoint,
        Buffer.of(changeIndex),
      ]),
      48
    )
  );
}

function spend(predecessor, vout, successor, salt) {
  const tx = new Transaction();
  tx.version = 2;
  tx.addInput(predecessor, vout, 0xfffffffd);
  tx.addOutput(Buffer.of(0x51), 6000n);
  tx.addOutput(
    paymentOpening(genesis, successor.publicKey).scriptPubKey,
    23000n
  );
  // Fixture only: model authenticated, recoverable entropy in an ordinary
  // output. This fixture neither selects nor enables any production format.
  tx.addOutput(opReturn(salt), 0n);
  return tx;
}

function candidate(tx) {
  return {
    id: tx.getId(),
    vout: changeIndex,
    script: bytes(tx.outs[changeIndex].script).toString('hex'),
  };
}

// A local creator's record, simulated across reopen with JSON. Observation of
// an output cannot make an imported device the creator. The host must obtain
// canonical observations independently of the transaction planner.
function model(read, save) {
  return {
    admit(tx) {
      if (read()) throw Error('Already recorded');
      save({ ...candidate(tx), next: 0, active: false, retired: false });
    },
    observe(tx, canonical) {
      const row = read();
      if (!row || row.retired) return false;
      const out = tx && candidate(tx);
      const match =
        canonical &&
        out?.id === row.id &&
        out.vout === row.vout &&
        out.script === row.script;
      if (match) save({ ...row, active: true });
      else if (row.active) save({ ...row, active: false, retired: true });
      return !!match;
    },
    reserve(tx, index) {
      const row = read();
      const prevout = tx.ins[index];
      if (
        !row?.active ||
        row.retired ||
        row.next >= 3 ||
        !prevout ||
        Buffer.from(prevout.hash).reverse().toString('hex') !== row.id ||
        prevout.index !== row.vout
      )
        return null;
      save({ ...row, next: row.next + 1 });
      return row.next;
    },
  };
}

// Safe recovery reconstructs and checks the exact canonical committed output.
// Neither using the right seed nor finding the output admits a journal record.
async function recover(module, tx) {
  const marker = tx.outs[2];
  assert.equal(marker.value, 0n);
  assert.equal(marker.script.length, 18);
  assert.deepEqual(bytes(marker.script.subarray(0, 2)), Buffer.of(0x6a, 16));
  const signer = await createFixtureSigner(
    module,
    nextSeed(
      bytes(tx.ins[0].hash),
      tx.ins[0].index,
      bytes(marker.script.subarray(2))
    ),
    false,
    'p2mr'
  );
  assert.deepEqual(
    paymentOpening(genesis, signer.publicKey).scriptPubKey,
    bytes(tx.outs[changeIndex].script)
  );
  return signer;
}

const load = async () =>
  WebAssembly.compile(
    await readFile(new URL('./private-signer.wasm', import.meta.url))
  );

async function rotationFixture(module) {
  const imported = await createFixtureSigner(
    module,
    initialSeed(),
    false,
    'p2mr'
  );
  const funding = new Transaction();
  funding.version = 2;
  funding.addInput(Buffer.alloc(32, 0x3a), 0);
  const startScript = paymentOpening(genesis, imported.publicKey).scriptPubKey;
  funding.addOutput(startScript, 36000n);
  const old = bytes(funding.getHash());
  const successor = await createFixtureSigner(
    module,
    nextSeed(old, 0, nonce(1)),
    false,
    'p2mr'
  );
  const other = await createFixtureSigner(
    module,
    nextSeed(old, 0, nonce(2)),
    false,
    'p2mr'
  );
  const planned = spend(old, 0, successor, nonce(1));
  const alternative = spend(old, 0, other, nonce(2));
  alternative.outs[changeIndex].value = 27500n; // Earlier, lower-fee attempt.
  const competing = signP2mrPayment(
    alternative,
    0,
    [{ script: startScript, value: 36000n }],
    genesis,
    imported
  ).transaction;
  assert.notEqual(planned.getId(), competing.getId());
  assert.notDeepEqual(successor.publicKey, other.publicKey);
  const first = signP2mrPayment(
    planned,
    0,
    [
      {
        script: paymentOpening(genesis, imported.publicKey).scriptPubKey,
        value: 36000n,
      },
    ],
    genesis,
    imported
  );
  assert.equal(first.transaction.getId(), planned.getId());
  const canonical = Transaction.fromHex(first.transaction.toHex());
  const [sig, key] = canonical.ins[0].witness;
  assert.equal(sig[0], 0xff);
  assert.equal(sig.length, full);
  assert.ok(imported.verifyProof(first.digest, Buffer.concat([key, sig])));
  const parent = bytes(canonical.getHash());
  const secondSuccessor = await createFixtureSigner(
    module,
    nextSeed(parent, 1, nonce(3)),
    false,
    'p2mr'
  );
  const follow = spend(parent, 1, secondSuccessor, nonce(3));
  // The follow-up may choose its own distribution; spend less than its parent.
  follow.outs[changeIndex].value = 16000n;
  const prevouts = [{ script: bytes(canonical.outs[1].script), value: 23000n }];
  return { funding, canonical, competing, planned, follow, prevouts };
}

test('restored P2MR spend is stateless; confirmed locally generated change opens a new compact slot', async () => {
  const module = await load();
  const { canonical, competing, planned, follow, prevouts } =
    await rotationFixture(module);
  let persisted;
  const reopen = () =>
    model(
      () => persisted && JSON.parse(persisted),
      (row) => {
        persisted = JSON.stringify(row);
      }
    );
  const host = reopen();
  host.admit(planned);
  assert.equal(host.observe(planned, false), false);
  assert.equal(host.reserve(follow, 0), null);
  assert.equal(host.observe(competing, true), false);
  assert.equal(host.reserve(follow, 0), null);
  assert.equal(host.observe(canonical, true), true);
  // Closing and reopening does not turn ordinary local unlock into restore.
  assert.equal(reopen().reserve(follow, 0), 0);
  const salt = bytes(canonical.outs[2].script.subarray(2));
  const enrolled = await createFixtureSigner(
    module,
    nextSeed(bytes(canonical.ins[0].hash), canonical.ins[0].index, salt),
    true,
    'p2mr'
  );
  const compactSpend = signP2mrPayment(follow, 0, prevouts, genesis, enrolled);
  const [sig, key] = compactSpend.transaction.ins[0].witness;
  assert.equal(sig[0], 0xfe);
  assert.equal(sig.length, compact);
  assert.ok(
    enrolled.verifyProof(compactSpend.digest, Buffer.concat([key, sig]))
  );
  await recover(module, Transaction.fromHex(compactSpend.transaction.toHex()));
  // A reservation is spent even if its caller never broadcasts or signs.
  assert.equal(reopen().reserve(follow, 0), 1);
  assert.equal(reopen().reserve(follow, 0), 2);
  assert.equal(reopen().reserve(follow, 0), null);
});

test('restoring the same confirmed change reconstructs its key without opening compact slots', async () => {
  const module = await load();
  const { canonical, planned, competing, follow, prevouts } =
    await rotationFixture(module);
  const secondDevice = model(
    () => undefined,
    () => assert.fail('A restore cannot create a local grant')
  );
  assert.equal(secondDevice.observe(canonical, true), false);
  assert.equal(secondDevice.reserve(follow, 0), null);
  const portable = await recover(module, canonical);
  // Verify a separate transaction using its stateless path; the test never
  // creates a second compact signature under the first device's slot.
  follow.outs[0].value -= 5n;
  const next = signP2mrPayment(follow, 0, prevouts, genesis, portable);
  const [sig, key] = next.transaction.ins[0].witness;
  assert.equal(sig[0], 0xff);
  assert.equal(sig.length, full);
  assert.ok(portable.verifyProof(next.digest, Buffer.concat([key, sig])));

  let row;
  const originalDevice = model(
    () => row,
    (value) => {
      row = value;
    }
  );
  originalDevice.admit(planned);
  assert.equal(originalDevice.observe(canonical, true), true);
  assert.equal(originalDevice.reserve(follow, 0), 0);
  assert.equal(originalDevice.observe(competing, true), false);
  assert.equal(originalDevice.observe(canonical, true), false);
  assert.equal(originalDevice.reserve(follow, 0), null);
});

// The scanner below is fixture-only. Its view represents already verified
// canonical history; a backend confirmation number is not that verification.
async function restoreFromHistory(module, history) {
  let signer = await createFixtureSigner(module, initialSeed(), false, 'p2mr');
  for (let hops = 0; hops < 3; hops++) {
    const script = paymentOpening(genesis, signer.publicKey).scriptPubKey;
    const { funding, spending } = await history(script.toString('hex'));
    const parent = Transaction.fromHex(funding.raw);
    assert.equal(parent.getId(), funding.id);
    assert.deepEqual(bytes(parent.outs[funding.vout].script), script);
    // A mempool or replaced attempt is never a recovery edge.
    const mined = spending.filter((row) => row.canonical);
    assert.ok(mined.length <= 1);
    if (!mined.length) {
      assert.ok(funding.unspent);
      return { signer, parent, vout: funding.vout };
    }
    assert.equal(funding.unspent, false);
    const child = Transaction.fromHex(mined[0].raw);
    assert.equal(child.getId(), mined[0].id);
    assert.equal(child.ins.length, 1);
    assert.deepEqual(bytes(child.ins[0].hash), bytes(parent.getHash()));
    assert.equal(child.ins[0].index, funding.vout);
    signer = await recover(module, child);
  }
  throw Error('Fixture recovery traversal exceeded its bound');
}

test('clean phrase-only restore follows confirmed replacements through two spent addresses', async () => {
  const module = await load();
  const { funding, canonical, competing, follow, prevouts } =
    await rotationFixture(module);
  const middleSigner = await recover(module, canonical);
  const terminal = signP2mrPayment(
    follow,
    0,
    prevouts,
    genesis,
    middleSigner
  ).transaction;
  const row = (tx, vout, unspent) => ({
    id: tx.getId(),
    raw: tx.toHex(),
    vout,
    unspent,
  });
  const seen = [];
  const history = new Map([
    [
      bytes(funding.outs[0].script).toString('hex'),
      {
        funding: row(funding, 0, false),
        spending: [
          { ...row(competing, 0, false), canonical: false },
          { ...row(canonical, 0, false), canonical: true },
        ],
      },
    ],
    [
      bytes(canonical.outs[1].script).toString('hex'),
      {
        funding: row(canonical, 1, false),
        spending: [{ ...row(terminal, 1, false), canonical: true }],
      },
    ],
    [
      bytes(terminal.outs[1].script).toString('hex'),
      {
        funding: row(terminal, 1, true),
        spending: [],
      },
    ],
  ]);
  // No supplied txid, account journal, old balance, or change address.
  // Recovery begins with the phrase-derived root script and asks for history.
  const recovered = await restoreFromHistory(module, async (script) => {
    seen.push(script);
    return history.get(script);
  });
  assert.deepEqual(seen, [...history.keys()]);
  assert.equal(recovered.parent.getId(), terminal.getId());
  assert.equal(recovered.vout, 1);
  const withdraw = new Transaction();
  withdraw.version = 2;
  withdraw.addInput(bytes(recovered.parent.getHash()), recovered.vout);
  withdraw.addOutput(Buffer.of(0x51), 15000n);
  const result = signP2mrPayment(
    withdraw,
    0,
    [terminal.outs[1]],
    genesis,
    recovered.signer
  );
  const [sig, key] = result.transaction.ins[0].witness;
  assert.equal(sig[0], 0xff);
  assert.equal(sig.length, full);
  assert.ok(
    recovered.signer.verifyProof(result.digest, Buffer.concat([key, sig]))
  );
});
