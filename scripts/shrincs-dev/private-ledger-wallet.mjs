import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { decodeRlp, getBytes, hexlify } from 'ethers';
import { createDevelopmentSigners } from './development-signer.mjs';
import { ownerCommitment, signOwnerPayment } from './payment-frame.mjs';

const chainId = 31337;
const genesisBalance = 10n ** 18n;
const hash = /^0x[0-9a-f]{64}$/;
const decimal = /^(0|[1-9][0-9]{0,77})$/;
function amount(value) {
  assert.equal(typeof value, 'string');
  assert.match(value, decimal);
  const n = BigInt(value);
  assert.ok(n < 1n << 256n);
  return n;
}

async function* replies(stream) {
  let pending = '';
  for await (const chunk of stream) {
    pending += chunk;
    if (pending.length > 65536)
      throw Error('Private ledger response exceeds the local protocol limit');
    let end;
    while ((end = pending.indexOf('\n')) !== -1) {
      yield JSON.parse(pending.slice(0, end));
      pending = pending.slice(end + 1);
    }
  }
  if (pending) throw Error('Truncated private ledger response');
}

// The caller pins an operator-owned executable. No RPC, dapp input, host wallet
// secrets or persistent chain state cross this disposable process boundary.
async function openLedger(path, expectedBinaryDigest) {
  assert.ok(
    isAbsolute(path),
    'Supply an absolute path to the local zkOS ledger'
  );
  assert.match(expectedBinaryDigest, /^[0-9a-f]{64}$/);
  const bytes = await readFile(path);
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    expectedBinaryDigest,
    'Private ledger executable differs from the operator pin'
  );
  const directory = await mkdtemp(join(tmpdir(), 'pali-private-ledger-'));
  const executable = join(directory, 'ledger');
  let proc;
  try {
    await writeFile(executable, bytes, { flag: 'wx', mode: 0o500 });
    proc = spawn(executable, [], {
      stdio: ['pipe', 'pipe', 'inherit'],
      shell: false,
      env: {},
    });
    await new Promise((resolve, reject) => {
      proc.once('spawn', resolve);
      proc.once('error', reject);
    });
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  const cleanup = new Promise((resolve) => proc.once('close', resolve)).then(
    () => rm(directory, { recursive: true, force: true })
  );
  proc.stdout.setEncoding('utf8');
  proc.stdin.on('error', () => {}); // A closed child also ends its reply stream.
  const stream = replies(proc.stdout);
  const failure = new Promise((_, reject) => proc.once('error', reject));
  return {
    async request(request) {
      const encoded = JSON.stringify(request);
      assert.ok(encoded.length <= 65536);
      let timer;
      try {
        proc.stdin.write(encoded + '\n');
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(Error('Private ledger timed out')),
            30000
          );
        });
        const { done, value } = await Promise.race([
          stream.next(),
          failure,
          timeout,
        ]);
        assert.ok(
          !done && value && value.ok === true,
          'Private ledger refused the request'
        );
        assert.equal(value.chain_id, chainId);
        assert.match(value.root, hash);
        assert.ok(Number.isSafeInteger(value.height) && value.height >= 0);
        return value;
      } finally {
        clearTimeout(timer);
      }
    },
    close() {
      proc.stdin.end();
      proc.kill();
      return cleanup;
    },
  };
}

async function owner(module) {
  const { zksys: signer } = await createDevelopmentSigners(module);
  return { signer, publicKey: signer.publicKey, salt: randomBytes(32) };
}

const [wasmPath, ledgerPath, ledgerDigest] = process.argv.slice(2);
const signerBytes = await readFile(wasmPath);
assert.equal(
  createHash('sha256').update(signerBytes).digest('hex'),
  'f43ff7c67fcf558d3b09726f4aac5e994969fff9dba82b1a47668cfc69e7a068',
  'Private ledger wallet requires the reviewed Rust 1.97.1 signer build'
);
const module = await WebAssembly.compile(signerBytes);
const ledger = await openLedger(ledgerPath, ledgerDigest);
try {
  let current = await owner(module);
  const birth = ownerCommitment(
    BigInt(chainId),
    0n,
    current.salt,
    current.publicKey
  );
  const sender = '0x' + birth.slice(-40);
  const recipient = hexlify(randomBytes(20));
  const initialized = await ledger.request({
    op: 'init',
    chain_id: chainId,
    sender,
    balance: genesisBalance.toString(),
  });
  assert.equal(initialized.height, 0);
  let parent = initialized.root;
  let installed = null;
  let balance = genesisBalance;
  let received = 0n;
  const snapshot = async (address, root, height) => {
    const result = await ledger.request({ op: 'snapshot', address });
    assert.equal(result.address, address);
    assert.equal(result.root, root);
    assert.equal(result.height, height);
    assert.equal(result.code_empty, true);
    assert.ok(Number.isSafeInteger(result.nonce) && result.nonce >= 0);
    amount(result.balance);
    return result;
  };
  for (const [nonce, shouldPay] of [true, true, false, true].entries()) {
    const source = await snapshot(sender, parent, nonce);
    const destination = await snapshot(recipient, parent, nonce);
    assert.equal(source.nonce, nonce);
    assert.equal(source.commitment, installed);
    assert.equal(amount(source.balance), balance);
    assert.equal(amount(destination.balance), received);
    assert.equal(amount(source.base_fee), 1n);
    assert.ok(
      Number.isSafeInteger(source.block_gas_limit) &&
        source.block_gas_limit >= 1_000_000
    );
    const proposed = nonce === 0 ? birth : installed;
    assert.equal(
      ownerCommitment(
        BigInt(chainId),
        BigInt(nonce),
        current.salt,
        current.publicKey
      ),
      proposed
    );
    // Exercise recovery using an intentionally forgotten leaf allocator.
    if (nonce === 1) current.signer.forgetLeafState();
    const next = await owner(module);
    const value = shouldPay ? 100n : balance + 1n;
    const tx = {
      chainId: BigInt(chainId),
      nonce: BigInt(nonce),
      sender,
      recipient,
      value,
      calldata: '0x',
      maxFee: 10n ** 18n,
      tip: 10n ** 9n,
      verifyStateGas: 183600n,
    };
    const signed = signOwnerPayment(
      tx,
      current.signer,
      current.salt,
      next,
      installed ?? undefined
    );
    assert.equal(
      signed.next,
      ownerCommitment(tx.chainId, tx.nonce + 1n, next.salt, next.publicKey)
    );
    const fields = decodeRlp('0x' + signed.raw.slice(4));
    const proof = getBytes(fields[3][0][5]).subarray(64);
    assert.ok(current.signer.verifyProof(getBytes(signed.digest), proof));
    assert.equal(proof.length, 48 + (nonce === 1 ? 5777 : 548));
    const result = await ledger.request({
      op: 'submit',
      parent,
      raw: signed.raw,
    });
    assert.equal(result.transaction_id, signed.id);
    assert.equal(result.action_success, shouldPay);
    assert.equal(result.height, nonce + 1);
    assert.notEqual(result.root, parent);
    const execution = amount(result.execution_gas),
      state = amount(result.state_gas);
    assert.ok(execution > 0n);
    const burn = amount(result.fee_burned),
      tip = amount(result.tip);
    assert.equal(burn, (execution + state) * amount(source.base_fee));
    assert.equal(tip, (execution + state) * tx.tip);
    const moved = shouldPay ? value : 0n;
    const after = await snapshot(sender, result.root, result.height);
    const recipientAfter = await snapshot(
      recipient,
      result.root,
      result.height
    );
    assert.equal(after.nonce, nonce + 1);
    assert.equal(after.commitment, signed.next);
    assert.equal(amount(after.balance), balance - burn - tip - moved);
    assert.equal(amount(recipientAfter.balance), received + moved);
    console.log(
      JSON.stringify({
        chainId,
        sender,
        recipient,
        transactionId: signed.id,
        parent,
        root: result.root,
        actionSucceeded: shouldPay,
        nonce: after.nonce,
        rotation: after.nonce,
        installed: signed.next,
        signatureBytes: proof.length - 48,
        balance: after.balance,
        recipientBalance: recipientAfter.balance,
      })
    );
    parent = result.root;
    installed = signed.next;
    current = next;
    balance = amount(after.balance);
    received = amount(recipientAfter.balance);
  }
} finally {
  await ledger.close();
}
