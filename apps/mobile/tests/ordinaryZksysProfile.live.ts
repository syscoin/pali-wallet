// Start the ordinary server on an empty directory funded only for this test's public sender.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, webcrypto } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import {
  concat,
  decodeRlp,
  encodeRlp,
  getBytes,
  keccak256,
  sha256,
  toBeHex,
} from 'ethers';
import { createRetainedPrivateSigner } from '../../../source/wallet/privateFreshCapability.ts';
import { pairOrdinaryProfile } from '../../../source/wallet/ordinaryZksysProfile.ts';
import { unlockPrivateProfile } from '../../../source/wallet/privateZksysProfile.ts';
import type { RunSentryCrypto } from '../../../source/wallet/sentryCryptoJobs.ts';
import { openFreshChannel } from './fixtures/freshNativeSigner.ts';
import { execute } from './fixtures/sentryWorker.ts';

function inspectWire(raw: string, id: string) {
  const [chain, nonce, sender, frames, fees, blobHashes] = decodeRlp(
    '0x' + raw.slice(4)
  ) as [string, string, string, string[][], string[], string[]];
  const [proof, verify, send] = frames;
  assert.ok(
    proof &&
      verify &&
      send &&
      proof[5] &&
      verify[5] &&
      send[2] &&
      send[5] &&
      fees[0]
  );
  const proofData = proof[5];
  const claim = proofData.slice(0, 130);
  const witness = '0x' + proofData.slice(130);
  assert.equal(
    claim,
    '0x' + sha256('0x' + witness.slice(2, 98)).slice(2) + '00'.repeat(32)
  );
  const elided = [
    ...proof.slice(0, 5),
    [claim, toBeHex(getBytes(witness).length)],
  ];
  const digest = keccak256(
    concat([
      '0x06',
      encodeRlp([
        chain,
        nonce,
        sender,
        [elided, verify, send],
        fees,
        blobHashes,
      ]),
    ])
  );
  assert.equal(
    id,
    keccak256(
      concat(['0x06', encodeRlp([digest, keccak256(keccak256(witness))])])
    )
  );
  return {
    sender,
    nonce: nonce === '0x' ? 0 : Number(BigInt(nonce)),
    recipient: send[2],
    calldata: send[5],
    maxFee: BigInt(fees[0]).toString(),
    successor: '0x' + verify[5].slice(-64),
    signature: getBytes('0x' + witness.slice(98)),
  };
}

const [fixturePath, approvedHash, protocol = 'v32'] = process.argv.slice(2);
assert.ok(protocol === 'v32' || protocol === 'v33', 'Select v32 or v33');
assert.match(
  approvedHash ?? '',
  /^[a-f0-9]{64}$/,
  'Pass the ordinary fixture executable and its SHA256'
);
assert.ok(fixturePath);
const fixture = await realpath(fixturePath);
const hash = createHash('sha256');
for await (const chunk of createReadStream(fixture)) hash.update(chunk);
assert.equal(hash.digest('hex'), approvedHash);
const guestSha256 =
  protocol === 'v33'
    ? '0x27e3f0b3905621074951c8048ec6a30b5a754338855d80606569ce4ece2a5bfd'
    : '0x2888ad5ded852452e9764dc733300c97e66c6c5cd7d101c4e3fc8c225f5d945a';
const profileMarker =
  '0x758b3df79f0fdb1b63c5f8c924843ff083a27571457689eea1633e4e2d93f9f3';
const contract = '0x1500000000000000000000000000000000000001';
const cap = '1000000000000000';
const browser = await chromium.launch({ channel: 'chromium', headless: true });
const dir = await mkdtemp(join(tmpdir(), 'pali-ordinary-'));
let child: ReturnType<typeof spawn> | undefined;
let account: Awaited<ReturnType<typeof unlockPrivateProfile>> | undefined;
try {
  const { channel, calls } = await openFreshChannel(browser);
  const password = randomBytes(24).toString('hex');
  let savedId = '';
  let submits = 0;
  let transmitted: ReturnType<typeof inspectWire> | undefined;
  let holdReceipt = false;
  const host = {
    crypto: webcrypto as unknown as Crypto,
    current() {},
    run: execute as RunSentryCrypto,
    createFresh: (pw: string) => createRetainedPrivateSigner(pw, channel),
    fetch: async (input: RequestInfo | URL, options?: RequestInit) => {
      const request = JSON.parse(String(options?.body));
      if (request.method === 'eth_sendRawTransaction') {
        assert.match(
          savedId,
          /^0x[a-f0-9]{64}$/,
          'Wallet must retain ID before broadcasting'
        );
        assert.match(request.params[0], /^0x06/);
        transmitted = inspectWire(request.params[0], savedId);
        submits++;
      }
      if (holdReceipt && request.method === 'eth_getTransactionReceipt') {
        holdReceipt = false;
        return Response.json({ jsonrpc: '2.0', id: request.id, result: null });
      }
      return fetch(input, options);
    },
  };
  account = await unlockPrivateProfile(host, password, '');
  const { sender, backup } = account;
  child = spawn(fixture, [dir, '127.0.0.1:0', sender], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const stdout = createInterface({ input: child.stdout! });
  const started = await new Promise<RegExpMatchArray>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error('Fixture startup timed out')),
      60000
    );
    timer.unref();
    child!.once('error', reject);
    child!.once('exit', () => {
      clearTimeout(timer);
      reject(Error('Fixture exited'));
    });
    stdout.on('line', (line) => {
      const m = line.match(
        /^PRIVATE_FIXTURE 127\.0\.0\.1:([0-9]+) (0x[a-f0-9]{64})$/
      );
      if (m) {
        clearTimeout(timer);
        resolve(m);
      }
    });
  });
  const [, port, genesisStateRoot] = started;
  assert.ok(port && genesisStateRoot);
  const pins = {
    schema: 'ordinary-private-v1',
    chainId: '0x7a69',
    profileMarker,
    guestSha256,
    genesisStateRoot,
  };
  const url = 'http://127.0.0.1:' + port + '/';
  async function rpc(method: string, params: unknown[]) {
    const reply = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(10000),
    });
    const body = await reply.json();
    assert.equal(body.error, undefined, JSON.stringify(body.error));
    return body.result;
  }
  for (const field of ['guestSha256', 'genesisStateRoot']) {
    const mismatched = pairOrdinaryProfile(
      host,
      account,
      JSON.stringify({ ...pins, [field]: '0x' + '55'.repeat(32) }),
      port
    );
    await assert.rejects(
      mismatched.review(contract, '0', '0x01', cap),
      /identity/
    );
  }
  const pair = () =>
    pairOrdinaryProfile(host, account!, JSON.stringify(pins), port);
  await assert.rejects(
    pair().review(contract, '0', '0x01', (2n ** 255n).toString()),
    /Balance/
  );
  await assert.rejects(
    pair().review(contract, '0', '0x01', '1'),
    /fee is too low/
  );
  assert.equal(submits, 0);
  for (const rotation of [0, 1]) {
    if (rotation) {
      account.close();
      account = await unlockPrivateProfile(host, password, backup);
      assert.equal(account.sender, sender);
    }
    const client = pair();
    const expectedSuccess = rotation === 0;
    const before = await rpc('zks_getPrivatePaymentProfile', []);
    const old = await rpc('zks_getPrivatePaymentAccount', [
      sender,
      before.blockNumber,
    ]);
    assert.equal(BigInt(old.nonce), BigInt(rotation));
    const review = await client.review(
      contract,
      '0',
      expectedSuccess ? '0x01' : '0x00',
      cap
    );
    assert.equal(review.summary.sender, sender);
    assert.equal(review.summary.signatureBytes, rotation ? 5777 : 548);
    assert.equal(review.summary.rotation, rotation);
    assert.equal(review.summary.calldata, expectedSuccess ? '0x01' : '0x00');
    assert.equal(review.summary.feeLimit, cap);
    savedId = '';
    holdReceipt = rotation === 1;
    const report = await review.confirm(async (id) => {
      savedId = id;
    });
    assert.equal(report.id, savedId);
    assert.ok(transmitted);
    assert.equal(transmitted.sender, sender);
    assert.equal(transmitted.nonce, rotation);
    assert.equal(transmitted.recipient, contract);
    assert.equal(transmitted.maxFee, cap);
    assert.equal(transmitted.calldata, review.summary.calldata);
    assert.equal(transmitted.successor, review.summary.successor);
    assert.equal(transmitted.signature.length, review.summary.signatureBytes);
    assert.equal(transmitted.signature[0] === 255, rotation === 1);
    if (rotation) assert.ok('pending' in report && report.pending);
    let receipt;
    for (let attempt = 0; attempt < 100; attempt++) {
      receipt = await rpc('eth_getTransactionReceipt', [report.id]);
      if (receipt) break;
      await delay(100);
    }
    assert.ok(receipt, 'Sealed receipt missing');
    assert.equal(receipt.from, sender);
    assert.equal(receipt.to, contract);
    assert.equal(receipt.status, expectedSuccess ? '0x1' : '0x0');
    assert.equal(receipt.transactionHash, report.id);
    const after = await rpc('zks_getPrivatePaymentAccount', [
      sender,
      receipt.blockNumber,
    ]);
    assert.equal(after.blockHash, receipt.blockHash);
    assert.equal(after.installedCommitment, review.summary.successor);
    assert.equal(BigInt(after.nonce), BigInt(rotation + 1));
    const fee: bigint =
      BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice);
    assert.ok(fee > 0n && fee <= BigInt(cap));
    assert.equal(BigInt(old.balance) - BigInt(after.balance), fee);
    assert.equal(
      BigInt(
        await rpc('eth_getStorageAt', [contract, '0x0', receipt.blockNumber])
      ),
      1n
    );
    assert.match(
      await client.lookup(report.id),
      expectedSuccess ? /succeeded/ : /reverted/
    );
    console.log(
      JSON.stringify({
        rotation: rotation + 1,
        signatureBytes: review.summary.signatureBytes,
        id: report.id,
        blockHash: receipt.blockHash,
        fee: fee.toString(),
        success: expectedSuccess,
      })
    );
  }
  assert.equal(submits, 2);
  assert.deepEqual(calls, []);
  if (process.env.ORDINARY_PRIVATE_FIXTURE_SEAL_INTERVAL_MS) {
    const client = pair();
    const original = await client.review(contract, '0', '0x00', cap);
    const originalReport = await original.confirm(async (id) => {
      savedId = id;
    });
    assert.ok('pending' in originalReport);
    const offers = async () => [
      { id: originalReport.id, expected: original.summary },
    ];
    await assert.rejects(
      client.review(contract, '0', '0x01', cap, offers),
      /Replacement needs/
    );
    const replacement = await client.review(
      contract,
      '0',
      '0x01',
      (BigInt(cap) * 2n).toString(),
      offers
    );
    assert.deepEqual(replacement.replacementIds, [originalReport.id]);
    assert.equal(replacement.summary.tipPerGas, '2');
    assert.ok(
      BigInt(replacement.summary.maxFeePerGas) * 100n >=
        BigInt(original.summary.maxFeePerGas) * 110n
    );
    const submitted = await replacement.confirm(async (id) => {
      savedId = id;
    }, true);
    let winning;
    for (let i = 0; i < 150 && !winning; i++) {
      winning = await rpc('eth_getTransactionReceipt', [submitted.id]);
      if (!winning) await delay(100);
    }
    assert.equal(winning?.status, '0x1');
    assert.equal(
      await rpc('eth_getTransactionReceipt', [originalReport.id]),
      null
    );
    assert.match(
      await client.lookup(submitted.id, replacement.summary),
      /succeeded/
    );
    console.log(
      JSON.stringify({
        replaced: originalReport.id,
        sealed: submitted.id,
        oldPrice: original.summary.maxFeePerGas,
        newPrice: replacement.summary.maxFeePerGas,
        tip: replacement.summary.tipPerGas,
      })
    );
  }
} finally {
  account?.close();
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  }
  await browser.close();
  await rm(dir, { recursive: true, force: true });
}
