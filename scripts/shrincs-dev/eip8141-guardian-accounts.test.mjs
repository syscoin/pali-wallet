import assert from 'node:assert/strict';
import { createCipheriv, scryptSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  formatEther,
  HDNodeWallet,
  Mnemonic,
  ZeroAddress,
  ZeroHash,
  concat,
  dataSlice,
  decodeRlp,
  getBytes,
  id as hashText,
  sha256,
  toBeHex,
  toQuantity,
} from 'ethers';
import { createGuardianFlow } from '../../source/wallet/guardianFlow.mjs';
import { guardianProposal, guardianProposalTypes } from '../../source/wallet/guardianRecoveryState.mjs';
import { guardianAccount } from '../../source/wallet/guardianFrame.mjs';
import { ownerCommitment } from './payment-frame.mjs';
import { guardianHdAccess } from '../../source/wallet/guardianHd.mjs';
import { guardianHdSlots, rememberGuardianCreation, takeGuardianCreation } from '../../source/wallet/guardianOrigin.ts';
import { encodeGuardianRescue, prepareGuardianRescue } from '../../source/wallet/guardianRescue.mjs';
import { guardianRescueScreens } from '../../source/wallet/guardianRescueScreens.mjs';
import { guardianSession, guardianToken } from '../../source/wallet/guardianSession.mjs';
import { guardianHostFor } from '../../source/wallet/guardianHost.ts';
import { localPaymentLock, privateReceiptJournal } from '../../source/wallet/privateReceiptJournal.ts';
import { prepareGuardianRequest, matchGuardianRequest } from '../../source/wallet/guardianRequest.mjs';
import { fixture as requestFixture, input } from './eip8141-guardian-payment-fixture.mjs';
import { createGuardianQrReader, encodeGuardianQr } from '../../source/wallet/guardianQr.mjs';
import { guardianEnrollment } from '../../source/wallet/guardianEnrollment.mjs';
import { prepareGuardianDevice } from '../../source/wallet/guardianDevice.mjs';
import { pairPrivateGuardianFrameRpc } from '../../source/wallet/eip8141PrivateRpc.mjs';
import { unlockPrivateProfile } from '../../source/wallet/privateZksysProfile.ts';
import { PRIVATE_SHRINCS_VERIFIER, prepareNativeAccountDeployment } from '../../source/wallet/eip8141NativeAccount.mjs';
import { maxFrameGas, decodeFrameTransaction, encodeFrameTransaction, frameSigningHash, frameTransactionId } from '../../source/wallet/eip8141Frame.mjs';
import { createFixtureSigner } from './development-signer.mjs';
import { block, genesis, header } from './eip8141-rpc-fixture.mjs';
import { abi, bytes, call, commit, config, contact, details as rescueDetails, fees, fixture, limits, pins, user } from './eip8141-guardian-recovery-fixture.mjs';

const password = 'synthetic account session';
const wasm = await WebAssembly.compile(readFileSync(new URL('./private-signer.wasm', import.meta.url)));
const verifier = await createFixtureSigner(wasm, Buffer.alloc(48, 15), false, 'zksys');

// Same test master, different envelope. Comparing the ciphertext alone would miss this.
function backup(master, nonce) {
  const salt = Buffer.alloc(32, nonce);
  const iv = Buffer.alloc(12, nonce);
  const key = scryptSync(password, salt, 32);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from('shrincs-private-v1'));
  return Buffer.concat([salt, iv, cipher.update(Buffer.alloc(48, master)), cipher.final(), cipher.getAuthTag()]).toString('hex');
}

async function session(t, master = 1, records = new Map()) {
  const controller = new AbortController();
  let signatures = 0;
  const host = {
    crypto, signal: controller.signal, current() {}, fetch: assert.fail,
    async run({ type, secretKey, digest, signature, publicKey, domain, reservedSlot, expectedPublicKey }) {
      const compact = type === 'signGuardianFrame';
      if (!compact) assert.equal(domain, 'private-zksys');
      if (type === 'verifyRegtestShrincsPayment') {
        const proof = getBytes('0x' + publicKey + signature);
        return { verified: verifier.verifyProof(getBytes('0x' + digest), proof) };
      }
      const signer = await createFixtureSigner(wasm, Buffer.from(secretKey, 'hex'), compact, 'zksys');
      if (type === 'deriveRegtestShrincsPayment') return { publicKey: signer.publicKey.toString('hex') };
      if (compact) {
        assert.equal(reservedSlot, 0);
        assert.equal(signer.publicKey.toString('hex'), expectedPublicKey);
      } else assert.equal(type, 'signRegtestShrincsPayment');
      signatures++;
      return { signature: signer.sign(Buffer.from(digest, 'hex')).toString('hex') };
    },
  };
  const primary = await unlockPrivateProfile(host, password, backup(master, 2));
  let save = (key, value) => records.set(key, value);
  const journal = privateReceiptJournal(
    async () => [...records.keys()], async (key, value) => save(key, value),
    async key => records.get(key) ?? null, localPaymentLock()
  );
  const connect = (account, port = '19043', options = {}) => guardianHostFor({
    ...host, createFresh: assert.fail,
    frameSlots: { isEnrolled: assert.fail, save: assert.fail, guardianNext: assert.fail },
    ...options,
  }, account, port, journal, () => {});
  const connected = connect(primary);
  const { accounts } = connected;
  t.after(() => { accounts.close(); primary.close(); });
  return {
    accounts, controller, primary, connected, journal, records, connect, host,
    signatures: () => signatures,
    ignoreWrites() {
      const resume = save;
      save = () => {};
      return () => { save = resume; };
    },
  };
}

function qrFields(frames, ...successors) {
  const packet = Buffer.from(frames.map(frame => frame.split(':').at(-1)).join(''), 'base64');
  for (const { publicKey, salt } of successors) {
    assert.equal(packet.includes(getBytes(publicKey)), false);
    assert.equal(packet.includes(getBytes(salt)), false);
  }
  return decodeRlp(packet.subarray(32));
}

test('a different encrypted Pali account approves the selected sender, never using the primary slot store', async t => {
  const { accounts, primary, connected } = await session(t);
  const [a] = await accounts.list();
  assert.equal(a.userSalt, ZeroHash);
  assert.equal(a.id, 'primary');
  assert.throws(() => accounts.get('companion'), /unlocked/);
  const b = await accounts.unlock(backup(2, 3), password);
  assert.deepEqual(await accounts.list(), [a, b]);
  assert.notEqual(a.address, b.address);
  assert.equal(b.id, 'companion');
  for (const descriptor of [a, b]) {
    assert.deepEqual(Object.keys(descriptor).sort(), ['address','id','initCodeHash','initialOwner','userSalt']);
    assert.deepEqual(Object.keys(descriptor.initialOwner).sort(), ['publicKey','salt']);
  }

  const owner = accounts.get();
  const approver = accounts.get('companion');
  assert.deepEqual(Object.keys(approver).sort(), ['guardianDevice','guardianOpening']);
  const opening = await approver.guardianOpening('approver', 0n, 0n);
  assert.notEqual(opening.publicKey, b.initialOwner.publicKey);
  assert.equal(opening.nextSignatureBytes, 5777);
  const { transport } = fixture(
    { approval: commit(opening), installed: false },
    { ...config, account: a.address, guardian: b.address }
  );
  const client = pairPrivateGuardianFrameRpc((method, params) =>
    method === 'eth_call' && params[0].to === a.address && params[0].data === '0x91ee7961'
      ? commit(a.initialOwner) : transport(method, params), pins);
  const identity = { ...a, chainId: 5757n, genesis };
  const setup = await guardianEnrollment(client, {
    ...identity, owner: { account: owner, generation: 0n }, approver: { account: approver, generation: 0n },
  });
  const action = { kind: 'execute', target: bytes(8,20), value: 42n, data: '0x' };
  const plan = await setup.prepare({ action, fees, limits });
  const device = (account, role) => account.guardianDevice(client, {
    ...identity, generation: 0n, role,
    current: (scope) => scope.address === a.address && scope.role === role,
    approve: (summary) => summary.sender === a.address && summary.recipient === action.target,
    verify: connected.verify,
  });
  const sender = { client, device: device(approver, 'approver'), current: () => true };
  const receiver = { client, device: device(owner, 'owner'), current: () => true };
  const codes = await encodeGuardianQr(sender, 'pair', await setup.card('approver'));
  assert.equal(codes.length, 1);
  let reviewedPair;
  await createGuardianQrReader(receiver, 'pair', read => { reviewedPair = read; }).push(codes[0]);
  assert.equal(reviewedPair.summary.sender, a.address);
  assert.deepEqual(reviewedPair.value.current, opening);
  const next = await approver.guardianOpening('approver', 0n, 1n);
  assert.equal('next' in reviewedPair.value, false);
  assert.equal(reviewedPair.value.nextCommitment, ownerCommitment(5757n, 1n, next.salt, next.publicKey));
  const scanned = await guardianEnrollment(client, {
    ...identity, owner: { account: owner, generation: 0n }, approver: { reviewedPair },
  });
  assert.deepEqual(await scanned.prepare({ action, fees, limits }), {
    ...plan, nextApprover: reviewedPair.value.nextCommitment,
  });
  for (const [role, account, field] of [['owner', owner, 'nextOwner'], ['approver', approver, 'nextApprover']]) {
    await assert.rejects(prepareGuardianDevice(client, {
      ...plan, [field]: bytes(91), expectedSigningHash: undefined,
    }, device(account, role)), /permission/);
  }
  await assert.rejects(prepareGuardianDevice(client, plan, device(owner, 'approver')), /permission/);
  const first = await prepareGuardianDevice(client, plan, device(owner, 'owner'));
  const second = await prepareGuardianDevice(client, first.plan, device(approver, 'approver'));
  const signed = await second.authorize(await first.authorize());
  assert.equal(frameSigningHash(decodeFrameTransaction(signed.raw)), plan.expectedSigningHash);
  const detached = await prepareGuardianDevice(client, plan, device(owner, 'owner'));
  accounts.close();
  await assert.rejects(detached.authorize(), /session ended/);
  await assert.rejects(approver.guardianOpening('approver', 0n, 0n), /session ended/);
  assert.equal((await primary.guardianOpening('owner', 0n, 0n)).publicKey, a.initialOwner.publicKey);
});

test('same public account, concurrent unlock and closing during unlock never replace the primary', async t => {
  const { accounts, controller } = await session(t);
  const initial = await accounts.list();
  await assert.rejects(accounts.unlock('',password), /encrypted/);
  await assert.rejects(accounts.unlock(backup(1, 3),password), /primary/);
  await assert.rejects(accounts.unlock(backup(2, 4),'invalid password for a synthetic fixture'));
  assert.deepEqual(await accounts.list(), initial);
  const ciphertext = backup(4,5);
  const add = accounts.unlock(ciphertext, password);
  await assert.rejects(accounts.unlock(ciphertext, password), /already/);
  controller.abort();
  await assert.rejects(add, /session ended/);
  await assert.rejects(accounts.list(), /session ended/);
  assert.throws(() => accounts.get('companion'), /session ended/);
});

test('a queued review is authenticated after unlock, scoped to the primary and separate from payment history', async t => {
  const { connected, records, journal, connect, host } = await session(t);
  const { client, device, state } = requestFixture();
  const { vault } = connected;
  assert.equal(JSON.stringify(connected).includes(connected.primary.backup), false);
  const request = await prepareGuardianRequest(client, input, device, vault);
  await request.authorize();
  assert.equal(records.size, 1);
  const [[key, sealed]] = records;
  assert.match(key, /^pali\.guardian\.v1\.0x[0-9a-f]{64}$/);
  assert.match(sealed, /^0x[0-9a-f]+$/);
  assert.ok(!sealed.includes(request.summary.release.signingHash.slice(2)));
  assert.deepEqual(await journal.list(), []);
  Object.assign(state, { nonce: 4n, rotation: 2n, commitment: request.review.nextOwner, timestamp: 560n });
  Object.assign(state.guardian, { queuedHash: request.summary.release.signingHash, readyAt: 560n });
  connected.accounts.close();
  await assert.rejects(matchGuardianRequest(client, device, vault), /session ended/);

  const other = await unlockPrivateProfile(host, password, backup(8, 9));
  const independent = connect(other);
  t.after(() => { independent.accounts.close(); other.close(); });
  assert.equal((await matchGuardianRequest(client, device, independent.vault)).status, 'unrecognized');
  const reopened = await unlockPrivateProfile(host, password, backup(1, 2));
  const next = connect(reopened);
  t.after(() => { next.accounts.close(); reopened.close(); });
  assert.equal((await matchGuardianRequest(client, device, next.vault)).status, 'matched');
  await next.vault.writeSealed('unrelated', 'Different review');
  records.set(key, [...records.values()][1]);
  await assert.rejects(matchGuardianRequest(client, device, next.vault));
});

test('a missing storage acknowledgment prevents the queued signature; stale transport cannot return a reply', async t => {
  const { primary, connected, connect, ignoreWrites, controller } = await session(t);
  ignoreWrites();
  const { client, device } = requestFixture();
  const queue = await prepareGuardianRequest(client, input, { ...device, sign: assert.fail }, connected.vault);
  await assert.rejects(queue.authorize(), /not saved/);
  assert.equal(connect(primary, '65536'), null);
  assert.equal(connect(primary, 'https://example.invalid'), null);
  const local = connect(primary, '20123', {
    async nativePost(port, nonce, auth, body) {
      assert.deepEqual([port, nonce, auth], [20123, '', '']);
      assert.equal(JSON.parse(body).method, 'eth_chainId');
      controller.abort();
      return { raw: JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x167d' }) };
    },
  });
  await assert.rejects(local.request('eth_chainId', []), /session ended/);
  assert.equal(local.current(), false);
  await assert.rejects(local.verify('0x', '0x'), /session ended/);
});

// Only the RPC is simulated. Advance the fixture using the actual signed
// rollover words so that receipt lookup checks both stored commitments.
const transfer = { action: { kind: 'execute', target: bytes(8, 20), data: '0x', value: 42n } };
async function onChain(local, approving, delay = 0n, settings = config, guardianChain) {
  const [primary] = await local.accounts.list();
  const other = approving && await approving.guardianOpening('approver', 0n, 0n);
  const { s, transport, pair } = fixture({
    installed: false, commitment: commit(primary.initialOwner), approval: other ? commit(other) : ZeroHash,
    delay, approvalRotation: 0n, queuedHash: ZeroHash, readyAt: 0n, sends: 0, tokenReads: 0,
  }, { ...settings, account: primary.address });
  async function request(method, params) {
    const target = method === 'eth_call' ? params[0].to : params[0];
    if (guardianChain && target === settings.guardian && s.contact !== '0x')
      return guardianChain.request(method, params);
    const remote = s.remote;
    if (remote && [remote.account, remote.pair.recovery, remote.s.previous?.pair.recovery].includes(target))
      return remote.transport(method, params);
    if (method === 'eth_call' && target === guardianToken.address) {
      assert.deepEqual(params[1], { blockHash: block, requireCanonical: true });
      assert.equal(params[0].data, call('balanceOf(address)') + toBeHex(primary.address, 32).slice(2));
      ++s.tokenReads;
      return toBeHex(s.liquid ?? 10n ** 18n, 32);
    }
    if (method === 'eth_call' && target === primary.address) {
      if (params[0].data === '0x91ee7961') return s.commitment;
      for (const key of ['approvalRotation', 'readyAt', 'queuedHash'])
        if (params[0].data === call(key + '()')) return toBeHex(s[key], 32);
    }
    if (method !== 'eth_sendRawTransaction') return transport(method, params);
    const tx = decodeFrameTransaction(params[0]);
    assert.equal(tx.sender.toLowerCase(), primary.address.toLowerCase());
    assert.equal(tx.nonce, BigInt(s.nonce));
    const rollover = tx.frames.at(-2).data;
    s.sends++;
    s.nonce = toQuantity(tx.nonce + 1n);
    s.rotation++;
    s.commitment = dataSlice(rollover, 4, 36);
    const data = tx.frames.at(-1).data;
    if (data.startsWith(guardianAccount.getFunction('setGuardianPolicy').selector)) {
      const policy = guardianAccount.decodeFunctionData('setGuardianPolicy', data);
      s.approval = policy.approvalCommitment;
      s.approvalRotation = policy.approvalRotation;
      s.delay = policy.delay;
      s.singleFee = policy.maxSingleFee;
      s.requireKey = policy.requireSpendingKey;
      s.installed = policy.recovery !== ZeroAddress;
      Object.assign(s, { epoch: s.epoch + 1n, ready: 0n, current: null, freezeUntil: 0n,
        queuedHash: ZeroHash, readyAt: 0n });
    } else if (dataSlice(rollover, 0, 4) === call('rotateBoth(bytes32,bytes32)')) {
      s.approval = dataSlice(rollover, 36);
      s.approvalRotation++;
      s.queuedHash = ZeroHash;
      s.readyAt = 0n;
      if (data.startsWith(call('replaceFrozenGuardian(address,uint256,uint96)'))) {
        s.previous = null;
        s.freezeUntil = 0n;
        s.epoch++;
      } else if (data.startsWith(guardianAccount.getFunction('decideRecovery').selector)) {
        assert.equal(guardianAccount.decodeFunctionData('decideRecovery', data).approve, false);
        Object.assign(s, { installed: false, epoch: s.epoch + 1n, freezeUntil: 0n,
          current: null, ready: 0n, requireKey: false });
      }
    } else if (s.token && tx.frames.at(-1).target?.toLowerCase() === s.token) {
      assert.equal(dataSlice(data, 0, 4), call('transfer(address,uint256)'));
    } else {
      assert.equal(dataSlice(data, 0, 4), call('queueProtected(bytes32)'));
      s.queuedHash = dataSlice(data, 4);
      s.readyAt = s.now + s.delay;
    }
    s.accepted = frameTransactionId(tx);
    s.transactions = [s.accepted];
    s.raw = params[0];
    s.receipt = {
      type: '0x6', status: '0x1', transactionHash: s.accepted, transactionIndex: '0x0',
      from: primary.address, payer: primary.address, blockHash: block, blockNumber: header.number,
      frameReceipts: tx.frames.map(() => ({ status: '0x1' })),
    };
    if (s.dropReply) throw Error('Synthetic lost reply');
    return s.accepted;
  }
  const panel = (connected = local.connected) =>
    guardianSession({ ...connected, request }, genesis, () => true);
  return { panel, s, request, pair };
}

for (const compact of [false, true]) {
  test('Guardian Send from compose pays fees in prepaid zkSYS with zero SYS, compact=' + compact, async t => {
    const local = await session(t);
    const phrase = Mnemonic.fromEntropy(bytes(0, 16)).phrase;
    const access = await guardianHdAccess({
      phrase, index: 0, crypto, run: local.host.run, current() {},
      slotsFor: compact ? await enrollHd(phrase, new Map()) : undefined,
      accounts: [{ index: 0, address: HDNodeWallet.fromPhrase(phrase).address }],
    });
    const { request, s } = await onChain(access);
    s.balance = '0x0';
    const token = '0x6ebb170f69d886916d9ee9e585ce39e626cbc35d';
    const cap = 8_000_000_000n;
    s.token = token;
    const rpc = async (method, params) => {
      if (method === 'eth_call' && params[0].to.toLowerCase() === pins.gasTank.address) {
        assert.deepEqual(params[1], { blockHash: block, requireCanonical: true });
        const { data } = params[0];
        if (data !== call('totalCredits()'))
          assert.equal(data, call('creditOf(address)') + abi.encode(['address'], [access.primary.address]).slice(2));
        return toBeHex(cap, 32);
      }
      return request(method, params);
    };
    const flow = await createGuardianFlow(access, local.journal, { request: rpc, genesis });
    t.after(flow.close);
    const counts = () => [local.signatures(), s.sends];
    const row = name => flow.view().rows.find(r => r.label === name)?.value;
    async function click(label, values) {
      const { rev, actions } = flow.view();
      const index = actions.findIndex(a => a.label === label);
      assert.notEqual(index, -1, flow.view().title + ' missing ' + label);
      const page = await flow.act({ rev, op: 'action', index, values });
      assert.equal(page.error, undefined);
      return page.title;
    }
    const payment = { recipient: bytes(8, 20), amount: '0.000000000000000077' };
    assert.equal(row('Prepaid fee credit'), '0.000000008 zkSYS');
    const draft = await flow.act({ op: 'compose', rev: flow.view().rev, asset: 'zkSYS', ...payment });
    assert.equal(row('Prepaid fee credit'), '0.000000008 zkSYS');
    assert.equal(row('Native balance'), '0.0 SYS');
    assert.deepEqual(draft.fields.map(f => f.value), Object.values(payment));
    assert.equal(s.tokenReads, 0);
    s.liquid = 76n;
    const index = draft.actions.findIndex(a => a.label === 'Review payment');
    const short = await flow.act({ op: 'action', rev: draft.rev, index, values: payment });
    assert.match(short.error, /spendable zkSYS/);
    assert.deepEqual(short.fields, draft.fields);
    assert.deepEqual(counts(), [0, 0]);
    s.liquid = 77n;
    assert.equal(await click('Review payment', payment), 'Send');
    assert.equal(s.tokenReads, 2);
    assert.equal(row('Recipient'), payment.recipient);
    assert.equal(row('Amount'), payment.amount + ' zkSYS');
    assert.equal(row('Estimated fee source'), 'zkSYS');
    const reserve = row('Estimated fee reserve');
    assert.equal(row('Maximum fee'), '0.000000008 SYS or zkSYS');
    assert.equal(row('Fee paid'), undefined);
    assert.deepEqual(counts(), [0, 0]);
    assert.equal(await click('Sign and send'), 'Transaction submitted');
    assert.deepEqual(counts(), [1, 1]);
    assert.ok(s.raw.startsWith('0x06'));
    const tx = decodeFrameTransaction(s.raw);
    assert.equal(tx.chainId, 5757n);
    assert.equal(tx.maxFee, cap);
    assert.equal(reserve, formatEther(1000n * maxFrameGas(tx)) + ' zkSYS');
    assert.equal(getBytes(tx.frames[0].data).length - 112, compact ? 548 : 5777);
    const transfer = tx.frames.at(-1);
    assert.equal(transfer.target.toLowerCase(), token);
    assert.equal(transfer.value, 0n);
    assert.equal(transfer.data, call('transfer(address,uint256)') + abi.encode(['address','uint256'], [payment.recipient,77n]).slice(2));
    assert.equal(tx.tip, 0n);
    Object.assign(s.receipt, {
      gasUsed: toQuantity(500000n), effectiveGasPrice: toQuantity(1000n), frameFeePaid: toQuantity(500000000n),
      frameFeeAsset: { kind: 'prepaidZkSys', tank: pins.gasTank.address },
    });
    assert.equal(await click('Check receipt'), 'Transaction confirmed');
    assert.equal(s.tokenReads, 3);
    assert.equal(row('Fee paid'), '0.0000000005 zkSYS');
    assert.equal(row('Estimated fee reserve'), undefined);
    assert.deepEqual(counts(), [1, 1]);
  });
}

for (const delay of [0n, 60n]) {
  test('Guardian keeps the SYS draft on a funding shortfall, delay=' + delay, async t => {
    const local = await session(t);
    const phrase = Mnemonic.fromEntropy(bytes(0, 16)).phrase;
    const access = await guardianHdAccess({
      phrase, index: 0, crypto, run: local.host.run, current() {},
      accounts: [{ index: 0, address: HDNodeWallet.fromPhrase(phrase).address }],
    });
    const { request, s } = await onChain(access, delay ? access.accounts.get('primary') : undefined, delay);
    s.balance = '0x0';
    const flow = await createGuardianFlow(access, local.journal, { request, genesis });
    t.after(flow.close);
    const payment = { recipient: bytes(8, 20), amount: formatEther(42n) };
    const draft = await flow.act({ op: 'compose', rev: flow.view().rev, asset: 'SYS', recipient: bytes(7, 20), amount: '1' });
    const index = draft.actions.findIndex(a => a.label === 'Review payment');
    const review = values => flow.act({ op: 'action', rev: flow.view().rev, index, values });
    const records = new Map(local.records);
    async function reject(message) {
      const short = await review(payment);
      assert.match(short.error, message);
      assert.equal(short.title, 'Send SYS');
      assert.equal(short.subtitle, 'From zkSYS Frame ' + access.primary.address);
      assert.deepEqual(short.fields.map(f => f.value), Object.values(payment));
      assert.deepEqual(local.records, records);
    }
    if (!delay) await reject(/SYS for this amount/);
    s.balance = toQuantity(42n);
    await reject(/SYS.*maximum fee/);
    s.balance = toQuantity(8_000_000_000n + 41n);
    const corrected = await review({ ...payment, amount: formatEther(41n) });
    assert.equal(corrected.title, delay ? 'Queue · Send' : 'Send');
    assert.equal(corrected.rows.find(r => r.label === 'Amount').value, formatEther(41n) + ' SYS');
    assert.deepEqual([local.signatures(), s.sends, s.tokenReads], [0, 0, 0]);
  });
}

test('Guardian checks spendable zkSYS when queueing, releasing and approving', async t => {
  const local = await session(t);
  const phrase = Mnemonic.fromEntropy(bytes(0, 16)).phrase;
  const access = await guardianHdAccess({
    phrase, index: 0, crypto, run: local.host.run, current() {},
    accounts: [{ index: 0, address: HDNodeWallet.fromPhrase(phrase).address }],
  });
  const { s, request } = await onChain(access, access.accounts.get('primary'), 60n);
  const flow = await createGuardianFlow(access, local.journal, { request, genesis });
  t.after(flow.close);
  async function click(label, values) {
    const { rev, actions } = flow.view();
    const index = actions.findIndex(a => a.label === label);
    assert.notEqual(index, -1, label);
    return flow.act({ op: 'action', rev, index, values });
  }
  const payment = { recipient: bytes(8, 20), amount: '0.000000000000000042' };
  await click('Send');
  const native = await click('Review payment', payment);
  assert.equal(native.title, 'Queue · Send');
  assert.equal(s.tokenReads, 0);
  await flow.act({ op: 'back', rev: native.rev });
  await click('Send zkSYS instead', payment);
  s.liquid = 41n;
  assert.match((await click('Review payment', payment)).error, /spendable zkSYS/);
  s.liquid = 42n;
  assert.equal((await click('Review payment', payment)).title, 'Queue · Send');
  await click('Sign and queue');
  await click('Return to Guardian');
  assert.equal((await click('Review queued request')).title, 'Waiting for the delay');
  assert.equal(s.tokenReads, 3);
  s.now = s.readyAt;
  s.liquid = 0n;
  const short = await click('Check again');
  assert.match(short.notice, /spendable zkSYS/);
  assert.deepEqual(short.actions.map(a => a.label), ['Check again', 'Cancel request']);
  s.liquid = 42n;
  s.balance = '0x0';
  assert.match((await click('Check again')).notice, /SYS.*maximum fee/);
  s.balance = toQuantity(8_000_000_000n);
  const release = await click('Check again');
  assert.equal(release.rows.find(r => r.label === 'Transaction digest').value, s.queuedHash);
  s.liquid = 41n;
  assert.match((await click('Sign as owner')).notice, /spendable zkSYS/);
  assert.deepEqual([local.signatures(), s.sends, s.tokenReads], [1, 1, 7]);
});

for (const separate of [false, true]) {
  test('Guardian flow: protect, ' + (separate ? 'cancel and release with another HD account' : 'send with one HD account') + ', reopen and retry', async t => {
    const local = await session(t);
    const phrase = Mnemonic.fromEntropy(bytes(0, 16)).phrase;
    const unlock = () => guardianHdAccess({
      phrase, index: 0, crypto, run: local.host.run, current() {},
      accounts: (separate ? [0, 1] : [0]).map(index => ({
        index, address: HDNodeWallet.fromPhrase(phrase, '', "m/44'/60'/0'/0/" + index).address,
      })),
    });
    const access = await unlock();
    const { request, s } = await onChain(access);
    const open = identity => createGuardianFlow(identity, local.journal, { request, genesis });
    let flow = await open(access);
    t.after(() => flow.close());
    async function reopen() {
      flow.close();
      flow = await open(await unlock());
    }
    const row = label => flow.view().rows.find(r => r.label === label)?.value;
    async function click(label, values, op = 'action') {
      const page = flow.view();
      const index = page[op + 's'].findIndex(item => item.label === label);
      assert.notEqual(index, -1, page.title + ' missing ' + label);
      const next = await flow.act({ rev: page.rev, op, index, values });
      assert.equal(next.error, undefined);
      return next;
    }
    assert.equal(flow.view().badge, 'One spending key');
    assert.deepEqual(flow.view().actions.filter(a => a.style === 'primary').map(a => a.label), ['Send']);
    assert.deepEqual(flow.view().actions.filter(a => a.style === 'menu').map(a => a.label),
      ['Protect spending', 'Recovery', 'Approve for another account', 'Recent transaction']);
    assert.ok(flow.view().actions.filter(a => a.style === 'menu').every(a => a.detail));
    const payment = { recipient: bytes(8, 20), amount: '0.123456789012345678' };
    const asset = separate ? 'SYS' : 'zkSYS';
    const compose = () => flow.act({ rev: flow.view().rev, op: 'compose', asset, ...payment });
    assert.equal(row('Prepaid fee credit'), '0.0 zkSYS');
    const form = await compose();
    assert.equal(row('Prepaid fee credit'), '0.0 zkSYS');
    assert.equal(form.title, 'Send ' + asset);
    assert.ok(form.subtitle.includes(access.primary.address));
    assert.deepEqual(form.fields.map(f => f.value), [payment.recipient, payment.amount]);
    await click('Review payment', payment);
    assert.equal(row('Recipient'), payment.recipient);
    assert.equal(row('Amount'), payment.amount + ' ' + asset);
    assert.equal(row('Estimated fee source'), 'SYS');
    assert.match(row('Estimated fee reserve'), /^0\.\d+ SYS$/);
    assert.equal(row('Fee paid'), undefined);
    if (!separate) assert.equal(row('Token contract').toLowerCase(), '0x6ebb170f69d886916d9ee9e585ce39e626cbc35d');
    const edited = await flow.act({ rev: flow.view().rev, op: 'back' });
    assert.deepEqual(edited.fields, form.fields);
    const returned = await flow.act({ rev: edited.rev, op: 'back' });
    assert.deepEqual(await compose(), returned);
    assert.deepEqual([local.signatures(), s.sends], [0, 0]);
    const standalone = await click('Recovery');
    assert.ok(standalone.actions.some(a => a.label === 'Set up recovery'));
    assert.ok(standalone.actions.some(a => a.label === 'Recover or freeze an account'));
    assert.equal(local.signatures(), 0);
    await flow.act({ op: 'back', rev: standalone.rev });
    await click('Protect spending');
    await click(separate ? 'Account 2' : 'This account · separate key', undefined, 'choice');
    await click('Review protection', { fee: '0.000001', delay: separate ? '1' : '0' });
    assert.equal(row('Two spending keys'), 'Yes');
    const approval = row('Approval key commitment');
    assert.equal(local.signatures(), 0);
    assert.ok(!flow.view().actions.some(a => a.label === 'Sign and send'));
    await click('Confirm approval key');
    assert.equal(local.signatures(), 1);
    assert.equal(s.sends, 0);
    await click('Sign and send');
    assert.equal(s.approval, approval);
    const key = access.accounts.get(separate ? 'hd-1' : 'primary');
    const { salt, publicKey } = await key.guardianOpening('approver', 0n, s.approvalRotation);
    assert.equal(approval, ownerCommitment(5757n, s.approvalRotation, salt, publicKey));
    assert.equal(s.delay, separate ? 3600n : 0n);
    assert.equal(s.singleFee, 1_000_000_000_000n);
    assert.equal((await click('Check receipt')).title, 'Transaction confirmed');
    await reopen();
    assert.equal(flow.view().badge, 'Protected');
    assert.ok(!flow.view().actions.some(a => a.label === 'Turn off protection'));
    const spending = await click('Spending protection');
    assert.equal(row('Approval key'), separate ? 'Account 2' : 'Separate key in this account');
    assert.ok(spending.actions.some(a => a.label === 'Turn off protection'));
    await flow.act({ op: 'back', rev: spending.rev });
    // A release from another client can carry a sub-hour policy.
    if (separate) {
      s.delay = 60n;
      await reopen();
      await click('Spending protection');
      const edit = await click('Edit protection');
      const delay = edit.fields.find(f => f.id === 'delay');
      assert.equal(delay.label, 'Spending delay in seconds');
      await click('Review protection', { fee: '0.000002', delay: delay.value });
      assert.equal(row('Spending delay'), '60 seconds');
      s.delay = 3600n;
      await reopen();
    }
    async function prepare() {
      await click('Send');
      await click('Review payment', payment);
      assert.equal(row('Recipient'), payment.recipient);
      assert.equal(row('Amount'), payment.amount + ' SYS');
      assert.match(row('Maximum fee'), / SYS or zkSYS$/);
      for (const item of flow.view().rows.filter(r => r.technical)) {
        assert.ok(['Release digest', 'Transaction digest'].includes(item.label));
        assert.match(item.value, /^0x[\da-f]{64}$/i);
      }
      assert.ok(flow.view().rows.some(r => r.label === 'Transaction digest' && r.technical));
    }
    if (separate) {
      await prepare();
      await click('Sign and queue');
      const queuedReceipt = await click('Check receipt');
      assert.equal(row('Action'), 'Queue · Send');
      assert.match(queuedReceipt.notice, /No payment was sent/);
      await reopen();
      const pending = flow.view();
      assert.deepEqual(await compose(), pending);
      assert.equal((await click('Review queued request')).title, 'Waiting for the delay');
      const queued = s.queuedHash;
      await click('Cancel request');
      assert.equal(row('Cancels'), s.queuedHash);
      await click('Sign as owner');
      await click('Review as approver');
      await click('Sign and send');
      assert.equal(decodeFrameTransaction(s.raw).frames.at(-1).data, call('cancelProtected(bytes32)') + queued.slice(2));
      assert.equal(s.queuedHash, ZeroHash);
      await reopen();

      // The contract retains queuedHash after expiry, but allows a new request.
      await prepare();
      await click('Sign and queue');
      await reopen();
      assert.equal(flow.view().badge, 'Queued');
      await click('Review queued request');
      const priorTime = s.readyAt;
      s.readyAt += 10n;
      assert.equal((await click('Check again')).title, 'Waiting for the delay');
      assert.equal(row('Available'), new Date(Number(priorTime + 10n) * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC'));
      s.now = s.readyAt + 604800n;
      assert.equal((await click('Check again')).badge, 'Protected');
      assert.ok(!flow.view().actions.some(item => item.label === 'Cancel request'));
    }
    await prepare();
    if (separate) {
      const release = row('Release digest');
      await click('Sign and queue');
      assert.equal(s.queuedHash, release);
      await reopen();
      s.now = s.readyAt;
      await click('Review queued request');
      assert.equal(row('Transaction digest'), release);
    }
    const digest = row('Transaction digest');
    const priorKeys = new Set(local.records.keys());
    const before = { ...s };
    await click('Sign as owner');
    assert.equal(row('Action'), 'Send');
    assert.equal(s.sends, before.sends);
    if (!separate) {
      const key = [...local.records.keys()].find(k => !priorKeys.has(k));
      const saved = local.records.get(key);
      assert.ok(saved);
      local.records.set(key, 'unreadable');
      await reopen();
      const home = flow.view();
      assert.equal(home.badge, 'Protected');
      assert.deepEqual(await compose(), home);
      local.records.set(key, saved);
    }
    await reopen();
    const waiting = flow.view();
    assert.deepEqual(await compose(), waiting);
    const resumed = await click('Continue approval');
    assert.deepEqual(resumed.actions.map(a => a.label), ['Review as approver']);
    assert.ok(!resumed.scan && !resumed.display);
    assert.equal(row('Approval key'), separate ? 'Account 2' : 'Separate key in this account');
    await click('Review as approver');
    assert.match(row('Maximum fee'), / SYS or zkSYS$/);
    assert.equal(row('Signing as'), 'Approver');
    assert.equal(row('Transaction digest'), digest);
    s.dropReply = true;
    await click('Sign and send');
    const { raw, accepted } = s;
    const count = local.signatures();
    assert.equal(count, separate ? 9 : 4);
    const tx = decodeFrameTransaction(raw);
    assert.equal(frameSigningHash(tx), digest);
    assert.equal(tx.frames.at(-1).target, payment.recipient);
    assert.equal(tx.frames.at(-1).value, 123456789012345678n);
    assert.equal(s.sends, before.sends + 1);
    await reopen();
    assert.equal((await click('Recent transaction')).title, 'Transaction confirmed');
    assert.equal(row('Hash'), accepted);
    assert.equal(row('Action'), 'Send');
    assert.equal(flow.view().notice, undefined);
    // Roll back the inclusion, leaving only the signed, encrypted wallet record.
    Object.assign(s, before, { sends: s.sends, accepted, raw: undefined, receipt: null, transactions: [] });
    await reopen();
    assert.ok(!flow.view().actions.some(item => item.label === 'Continue approval'));
    if (separate && flow.view().actions.some(item => item.label === 'Review queued request')) {
      const next = await click('Review queued request');
      assert.ok(!next.actions.some(item => item.label === 'Sign as owner'));
      await reopen();
    }
    assert.equal((await click('Recent transaction')).title, 'No receipt yet');
    await click('Resend signed transaction');
    assert.equal(s.raw, raw);
    assert.equal(s.sends, before.sends + 2);
    assert.equal(local.signatures(), count);
    assert.equal((await click('Check receipt')).title, 'Transaction confirmed');
  });
}

test('session routes primary and independent local approvals, and finds a receipt after a lost reply', async t => {
  for (const choice of ['primary', 'companion']) {
    const local = await session(t);
    if (choice === 'companion') await local.accounts.unlock(backup(2, 3), password);
    const { panel, s } = await onChain(local, local.accounts.get(choice));
    const wallet = await panel();
    const view = await wallet.open(wallet.primary, undefined, choice);
    const first = await view.prepare(transfer);
    const partial = await first.authorize();
    assert.equal(s.sends, 0);
    const next = await partial.second();
    assert.equal(next.summary.role, 'approver');
    assert.equal(s.sends, 0);
    s.dropReply = choice === 'companion';
    if (s.dropReply) await assert.rejects(next.authorize(next.grant), /lost reply/);
    else assert.equal((await next.authorize(next.grant)).id, s.accepted);
    const receipt = await (await (await panel()).open()).lookup();
    assert.equal(receipt.id, s.accepted);
    assert.equal(receipt.result.rotation, 1n);
    assert.equal(receipt.result.guardian.approvalRotation, 1n);
    assert.equal(s.sends, 1);
    assert.equal(local.signatures(), 2);
  }
});

test('the encrypted request survives panel close until a separate two-key release at chain time', async t => {
  const local = await session(t);
  const { panel, s } = await onChain(local, local.accounts.get(), 60n);
  const view = await (await panel()).open();
  const start = { ...s };
  const pending = await view.prepare(transfer);
  const queue = await pending.authorize();
  assert.equal(s.queuedHash, pending.summary.release.signingHash);
  assert.equal(s.sends, 1);
  local.accounts.close();
  const connected = local.connect(local.primary);
  t.after(() => connected.accounts.close());
  const reopen = async () => (await panel(connected)).open();
  assert.equal((await (await reopen()).pending()).status, 'waiting');
  s.now = s.readyAt;
  const release = await (await reopen()).pending();
  assert.equal(release.summary.signingHash, s.queuedHash);
  const partial = await release.authorize();
  const second = await partial.second();
  assert.equal(s.sends, 1);
  const queued = { ...s };
  const sent = await second.authorize(second.grant);
  assert.equal((await (await reopen()).lookup()).result.rotation, 2n);

  // The screen can outlive a rewind and a re-inclusion of the queue.
  Object.assign(s, start, { sends: s.sends, receipt: null, accepted: queue.id });
  const held = await reopen();
  Object.assign(s, queued, { sends: s.sends, receipt: null, accepted: sent.id });
  assert.equal((await held.lookup()).id, sent.id);
  const recent = await reopen();
  Object.assign(s, start, { sends: s.sends, receipt: null, accepted: queue.id });
  assert.equal((await recent.lookup(undefined, true)).id, queue.id);
  assert.equal(s.sends, 2);
  assert.equal(local.signatures(), 3);
});

for (const [paired, refresh] of [
  [false, false],
  [true, false],
  [true, true],
])
  test(
    refresh
      ? 'An open QR receipt follows local approval of the same request'
      : 'Recent transaction follows a concurrent local approval, paired=' +
          paired,
    async (t) => {
      const a = await session(t),
        b = await session(t, 1, a.records);
      const { panel, request, s } = await onChain(a, a.accounts.get());
      const app = await panel(),
        owner = await app.open(
          app.primary,
          undefined,
          paired ? 'paired' : 'primary'
        );
      if (paired) {
        const local = await (await panel(b.connected)).open();
        let pair;
        const reader = owner.scanPair((value) => {
          pair = value;
        });
        for (const frame of (await local.showCard('approver')).frames)
          await reader.push(frame);
        await owner.rememberPair(pair);
      }
      const partial = await (await owner.prepare(transfer)).authorize();
      const frames = paired ? await partial.share() : undefined;

      let historyMode = 'empty';
      let receiptOffline = false;
      function open(wallet, vault = wallet.connected.vault) {
        return createGuardianFlow(
          {
            ...wallet.connected,
            primary: app.primary,
            vault: () => vault,
            check() {
              assert.ok(wallet.connected.current());
            },
            close() {
              wallet.accounts.close();
            },
          },
          wallet.journal,
          {
            genesis,
            async request(method, params) {
              if (method === 'eth_getTransactionBySenderAndNonce') {
                if (historyMode === 'index offline')
                  throw Error('Sender index unavailable');
                if (historyMode === 'empty') return null;
                return { hash: s.accepted, blockHash: block };
              }
              if (method === 'eth_getRawTransactionByHash') {
                assert.deepEqual(params, [s.accepted]);
                if (historyMode === 'raw offline')
                  throw Error('Raw transaction unavailable');
                return null;
              }
              if (receiptOffline && method === 'eth_getTransactionReceipt')
                throw Error('Receipt unavailable');
              return request(method, params);
            },
          }
        );
      }
      async function click(flow, label) {
        const { rev, actions } = flow.view();
        const index = actions.findIndex((action) => action.label === label);
        assert.notEqual(index, -1, flow.view().title + ' missing ' + label);
        return flow.act({ rev, op: 'action', index });
      }
      const second = await open(b);
      t.after(second.close);
      await click(second, 'Continue approval');
      await click(second, 'Review as approver');
      const receiptKey = hashText(
        [
          'guardian.v1',
          genesis,
          app.primary.address,
          'receipt',
          app.primary.address,
        ].join('/')
      );
      let submit = false;
      const first = await open(a, {
        ...a.connected.vault,
        async readSealed(key) {
          const text = await a.connected.vault.readSealed(key);
          // The read has completed but the first window hasn't rendered it yet.
          if (submit && key === receiptKey) {
            submit = false;
            assert.equal(
              (await click(second, 'Sign and send')).title,
              'Transaction submitted'
            );
          }
          return text;
        },
      });
      t.after(first.close);
      if (refresh) {
        const waiting = await click(first, 'Recent transaction');
        const digest = partial.summary.signingHash;
        assert.equal(waiting.title, 'No receipt yet');
        assert.equal(
          waiting.rows.find((row) => row.label === 'Transaction digest').value,
          digest
        );
        const key = 'receipt/' + app.primary.address;
        const marker = await app.read(key);
        const before = { ...s };
        await click(second, 'Sign and send');
        const confirmed = { ...s };
        const hidden = { handoff: true, unavailable: true };
        assert.deepEqual(
          await owner.handoffReceipt(false, undefined, bytes(87)),
          { ...hidden, id: undefined }
        );
        assert.deepEqual(await owner.handoffReceipt(false, bytes(88), digest), {
          ...hidden,
          id: bytes(88),
        });

        // The open QR is a read-only view, even when this device can resend
        // from Recent transaction after a local submission.
        Object.assign(s, before, {
          sends: s.sends,
          accepted: s.accepted,
          receipt: null,
        });
        const pending = await click(first, 'Check again');
        assert.equal(pending.title, 'No receipt yet');
        assert.equal(
          pending.rows.find((row) => row.label === 'Hash').value,
          s.accepted
        );
        assert.deepEqual(
          pending.actions.map((item) => item.label),
          ['Check again']
        );
        // Reopening the QR while pending must preserve the local transaction ID.
        assert.deepEqual(await partial.share(), frames);
        assert.equal(await app.read(key), s.accepted);
        Object.assign(s, confirmed);

        // A QR write already in flight can still finish last. The sender index
        // is missing, but the receipt by hash is now confirmed.
        await app.save(key, marker);

        // The account can advance again in the inclusion block. A delayed QR
        // must preserve the same warning shown by the local transaction ID.
        s.commitment = bytes(79);
        const direct = await owner.lookup(s.accepted);
        assert.equal(direct.inclusion.id, s.accepted);
        const warningView = await (await panel()).open();
        const warning = await warningView.lookup(undefined, true);
        assert.deepEqual(warning.inclusion, direct.inclusion);
        assert.equal(warning.result, undefined);
        assert.equal(warning.handoff, true);
        // The sender index can catch up before raw transaction history does.
        for (const mode of [
          'empty',
          'index offline',
          'raw missing',
          'raw offline',
        ]) {
          historyMode = mode;
          const page = await click(first, 'Check again');
          const value = (label) =>
            page.rows.find((row) => row.label === label)?.value;
          assert.equal(page.title, 'Included · Account state unverified');
          assert.match(page.notice, /Do not resend or sign again/);
          assert.equal(value('Owner account'), app.primary.address);
          assert.equal(value('Hash'), s.accepted);
          assert.equal(value('Application'), 'Succeeded');
          assert.deepEqual(
            page.actions.map((item) => item.label),
            ['Check again']
          );
        }
        historyMode = 'empty';
        assert.equal(
          (await owner.handoffReceipt(false, bytes(88), digest)).inclusion,
          undefined
        );
        assert.equal(
          (await owner.handoffReceipt(false, s.accepted, bytes(87))).inclusion,
          undefined
        );
        await assert.rejects(
          owner.retry(s.accepted),
          /Review the saved Guardian transaction again/
        );
        s.commitment = confirmed.commitment;
        async function checkReceipt(title, label = 'Check again') {
          const page = await click(first, label);
          assert.equal(page.title, title);
          assert.equal(
            page.rows.find((row) => row.label === 'Hash').value,
            s.accepted
          );
          assert.deepEqual(
            page.actions.map((item) => item.label),
            ['Check again']
          );
        }
        receiptOffline = true;
        await checkReceipt('Receipt unavailable');
        receiptOffline = false;
        await checkReceipt('Transaction confirmed');

        // A local envelope supplies bytes only. Keep checking the indexed
        // receipt and require the matching Guardian activity before success.
        historyMode = 'raw offline';
        await checkReceipt('Receipt unavailable');
        s.receipt.logs = [
          {
            address: app.primary.address,
            blockHash: block,
            transactionHash: s.accepted,
            topics: [
              hashText('GuardianActivity(uint8,bytes32,uint256)'),
              toBeHex(3, 32),
              digest,
            ],
            data: ZeroHash,
          },
        ];
        await checkReceipt('Transaction confirmed');
        receiptOffline = true;
        await checkReceipt('Receipt unavailable');
        receiptOffline = false;
        s.receipt = null;
        await checkReceipt('No receipt yet');
        historyMode = 'empty';
        await checkReceipt('No receipt yet');
        s.receipt = confirmed.receipt;
        historyMode = 'raw missing';
        s.canonical = { ...header, transactions: s.transactions };
        await first.act({ rev: first.view().rev, op: 'back' });
        await checkReceipt('Transaction confirmed', 'Recent transaction');
        delete s.canonical;
        historyMode = 'empty';

        const fresh = await (await panel()).open();
        const recent = await fresh.lookup(undefined, true);
        assert.equal(recent.id, s.accepted);
        assert.equal(recent.result.action, '0x1');
        assert.equal(recent.handoff, true);
        assert.deepEqual(await app.read(key), marker);
        assert.equal(
          (await owner.handoffReceipt(false, s.accepted, digest)).result.action,
          '0x1'
        );
        // An unrelated submission must not replace the displayed transaction.
        await app.save(key, bytes(88));
        const changed = await click(first, 'Check again');
        assert.equal(changed.title, 'Receipt unavailable');
        assert.equal(
          changed.rows.find((row) => row.label === 'Hash').value,
          s.accepted
        );
        await app.save(key, s.accepted);
      } else submit = true;
      const selected = await click(
        first,
        refresh ? 'Check again' : 'Recent transaction'
      );
      assert.equal(s.sends, 1);
      assert.equal(selected.title, 'Transaction confirmed');
      assert.equal(
        selected.rows.find((row) => row.label === 'Hash').value,
        s.accepted
      );
      assert.equal((await click(first, 'Check again')).title, selected.title);
      await first.act({ rev: first.view().rev, op: 'back' });
      const reopened = await click(first, 'Recent transaction');
      assert.equal(reopened.title, 'Transaction confirmed');
      assert.equal(
        reopened.rows.find((row) => row.label === 'Hash').value,
        s.accepted
      );
      assert.deepEqual([a.signatures(), b.signatures(), s.sends], [1, 1, 1]);
    }
  );

for (const delayed of [false, true]) test(delayed
  ? 'a pending paired receipt stays on the selected payment before its hash is known'
  : 'a paired receipt never mixes its pinned hash with the next payment', async t => {
  const a = await session(t), b = await session(t, 2);
  const { panel, s, request } = await onChain(a, b.accounts.get());
  const owner = await panel(), approver = await panel(b.connected);
  const { address, initCodeHash } = owner.primary;
  async function scan(reader, codes) {
    let record;
    const live = reader(value => { record = value; });
    for (const code of codes) await live.push(code);
    return record;
  }
  async function share(target, value) {
    const sender = await owner.open(owner.primary, undefined, 'paired');
    const peer = await approver.open({ address, initCodeHash });
    await sender.rememberPair(await scan(sender.scanPair, (await peer.showCard('approver')).frames));
    const payment = await sender.prepare({ action: { ...transfer.action, target, value } });
    const partial = await payment.authorize();
    return { peer, grant: await partial.share(), partial, digest: payment.summary.signingHash };
  }
  const first = await share(transfer.action.target, 42n);
  const record = await scan(done => first.peer.scanTransfer('plan', done), first.grant);
  await (await first.peer.importTransfer(record)).authorize(record.grant);
  const id = s.accepted;
  s.receipt.logs = [{ address, transactionHash: id, blockHash: block, data: ZeroHash,
    topics: ['0x23ee1e819117f96581d1919c1e508bd1ad5df4e8cc728a68aef5b5b9133d72d2', toBeHex(3, 32), first.digest] }];
  s.canonical = { ...header, transactions: s.transactions };
  const mined = { hash: id, blockHash: block, raw: s.raw };
  let indexed = delayed ? null : mined;
  const flow = await createGuardianFlow({
    ...a.connected, primary: owner.primary, vault: () => a.connected.vault,
    check() { assert.ok(a.connected.current()); }, close() { a.accounts.close(); },
  }, a.journal, { genesis, async request(method, params) {
    if (method === 'eth_getTransactionBySenderAndNonce') return params[1] === '0x1' ? indexed : null;
    return request(method, params);
  } });
  t.after(flow.close);
  const row = label => flow.view().rows.find(r => r.label === label)?.value;
  async function click(label) {
    const { rev, actions } = flow.view();
    const index = actions.findIndex(a => a.label === label);
    assert.notEqual(index, -1, flow.view().title + ' missing ' + label);
    return flow.act({ rev, op: 'action', index });
  }
  const unavailable = async hash => {
    const page = await click('Check again');
    assert.deepEqual([row('Hash'), row('Recipient'), row('Amount')], [hash, undefined, undefined]);
    assert.equal(page.title, 'Receipt unavailable');
    assert.equal(row('Owner account'), address);
    assert.deepEqual(page.actions.map(a => a.label), ['Check again']);
  };
  // The sender index may lag even after the account has advanced to the next nonce.
  assert.equal((await click('Recent transaction')).title, delayed ? 'No receipt yet' : 'Transaction confirmed');
  assert.deepEqual([row('Hash'), row('Recipient'), row('Amount')],
    [delayed ? undefined : id, transfer.action.target, formatEther(42n) + ' SYS']);
  const original = await owner.read('receipt/' + address);
  const later = bytes(9, 20);
  await share(later, 77n);
  const newer = await owner.read('receipt/' + address);
  // A previous window can still try to show its QR after the account has advanced.
  await assert.rejects(first.partial.share(), /Owner opening does not match the reviewed account state/);
  assert.deepEqual(await owner.read('receipt/' + address), newer);
  if (delayed) {
    await unavailable();
    await unavailable();
    await owner.save('receipt/' + address, null);
    await unavailable();
    await owner.save('receipt/' + address, original);
    assert.equal((await click('Check again')).title, 'No receipt yet');
    assert.equal(row('Recipient'), transfer.action.target);
    indexed = mined;
    assert.equal((await click('Check again')).title, 'Transaction confirmed');
    assert.equal(row('Hash'), id);
    assert.equal(row('Recipient'), transfer.action.target);
    await owner.save('receipt/' + address, newer);
  }
  await unavailable(id);
  await unavailable(id);
  await owner.save('receipt/' + address, original);
  indexed = null;
  assert.equal((await click('Check again')).title, 'No receipt yet');
  assert.deepEqual([row('Hash'), row('Recipient'), row('Amount')], [id, transfer.action.target, formatEther(42n) + ' SYS']);
  await owner.save('receipt/' + address, newer);
  await flow.act({ rev: flow.view().rev, op: 'back' });
  assert.equal((await click('Recent transaction')).title, 'No receipt yet');
  assert.deepEqual([row('Hash'), row('Recipient'), row('Amount')], [undefined, later, formatEther(77n) + ' SYS']);
  assert.deepEqual([a.signatures(), b.signatures(), s.sends], [2, 1, 1]);
});

for (const asset of ['SYS', 'zkSYS']) test('two account controllers exchange a grant and confirm ' + asset + ' without a return scan', async t => {
  const a = await session(t);
  const b = await session(t, 2);
  const { panel, s, request } = await onChain(a, b.accounts.get());
  const first = await panel();
  const second = await panel(b.connected);
  async function scan(reader, codes) {
    let result;
    const live = reader(record => { result = record; });
    for (const code of codes) await live.push(code);
    return result;
  }
  const sender = await first.open(first.primary, undefined, 'paired');
  const nextOwner = await a.accounts.get().guardianOpening('owner', 0n, 1n);
  const nextApprover = await b.accounts.get().guardianOpening('approver', 0n, 1n);
  const ownerCard = await sender.showCard('owner');
  const invite = await scan(second.scanInvitation, ownerCard.frames);
  assert.equal(invite.summary.invitation, true);
  const peer = await second.open({ address: invite.summary.sender, initCodeHash: invite.summary.initCodeHash });
  const approverCard = await peer.showCard('approver');
  const pair = await scan(sender.scanPair, approverCard.frames);
  for (const [card, scanned, next] of [[ownerCard, invite, nextOwner], [approverCard, pair, nextApprover]]) {
    const fields = qrFields(card.frames, next);
    const { current, nextCommitment } = scanned.value;
    assert.equal(fields.length, 10);
    assert.deepEqual(fields.slice(6, 9), [current.publicKey, current.salt, nextCommitment]);
    assert.equal(nextCommitment, ownerCommitment(5757n, 1n, next.salt, next.publicKey));
    assert.equal('next' in scanned.value, false);
  }
  assert.equal(a.records.size, 0);
  assert.equal(b.records.size, 0);
  await sender.rememberPair(pair);
  const commitments = [invite.value.nextCommitment, pair.value.nextCommitment];
  const policy = await sender.prepare({ ...protection, delay: 60n });
  const policyCodes = await policy.share();
  const fields = qrFields(policyCodes, nextOwner, nextApprover);
  assert.deepEqual(fields.slice(5, 7), commitments);
  assert.equal(fields[12].length, 6);
  assert.equal(fields[12][2], pair.value.nextCommitment);
  const change = await scan(done => peer.scanTransfer('plan', done), policyCodes);
  assert.equal('approver' in JSON.parse(change.value).action, false);
  const token = asset === 'zkSYS';
  const owner = await sender.prepare(!token ? transfer : {
    action: { kind: 'execute', target: guardianToken.address, value: 0n,
      data: concat(['0xa9059cbb', toBeHex(transfer.action.target, 32), toBeHex(42, 32)]) },
  });
  assert.equal(s.sends, 0);
  assert.deepEqual([a.signatures(), b.signatures()], [0, 0]);
  const partial = await owner.authorize();
  const resume = a.ignoreWrites();
  await assert.rejects(partial.share(), /record was not saved/);
  resume();
  const original = await partial.share();
  a.accounts.close();
  const fresh = a.connect(a.primary);
  t.after(() => fresh.accounts.close());
  const reopened = await panel(fresh);
  const restored = await (await reopened.open(reopened.primary, undefined, 'paired')).resumeGrant();
  const codes = await restored.share();
  assert.deepEqual(codes, original);
  assert.deepEqual(qrFields(codes, nextOwner, nextApprover).slice(5, 7), commitments);
  const record = await scan(done => peer.scanTransfer('plan', done), codes);
  const approver = await peer.importTransfer(record);
  assert.deepEqual([a.signatures(), b.signatures()], [1, 0]);
  assert.equal(s.sends, 0);
  assert.equal(b.records.size, 0);
  await approver.authorize(record.grant);
  assert.deepEqual([a.signatures(), b.signatures()], [1, 1]);
  assert.equal(s.sends, 1);
  assert.deepEqual([s.commitment, s.approval], commitments);
  assert.equal((await peer.lookup()).id, s.accepted);

  // The owner never received the companion's transaction ID.
  fresh.accounts.close();
  const next = a.connect(a.primary);
  t.after(() => next.accounts.close());
  let index;
  const view = await (await guardianSession({ ...next, async request(method, params) {
    if (method === 'eth_getTransactionBySenderAndNonce') {
      assert.deepEqual(params, [first.primary.address, '0x1']);
      return index;
    }
    return request(method, params);
  } }, genesis, () => true)).open();
  const pending = { handoff: true, summary: partial.summary };
  const unavailable = async () => assert.deepEqual(await view.handoffReceipt(), { ...pending, unavailable: true });
  assert.deepEqual(await view.handoffReceipt(), pending);
  index = { hash: s.accepted, blockHash: block };
  const log = (address, topics, data) => ({ address, topics, data, blockHash: block, transactionHash: s.accepted });
  s.receipt.logs = [log(first.primary.address, [
    '0x23ee1e819117f96581d1919c1e508bd1ad5df4e8cc728a68aef5b5b9133d72d2', toBeHex(3, 32), partial.summary.signingHash,
  ], ZeroHash)];
  if (token) {
    await unavailable();
    s.receipt.logs.push(log(guardianToken.address, [
      '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
      toBeHex(first.primary.address, 32), toBeHex(transfer.action.target, 32),
    ], toBeHex(42, 32)));
  }
  const seen = await view.handoffReceipt();
  assert.equal(seen.id, s.accepted);
  assert.equal(seen.result.action, '0x1');
  index.raw = s.raw;
  s.canonical = { ...header, transactions: s.transactions };
  const recent = () => view.lookup(undefined, true);
  s.requests.length = 0;
  assert.equal((await recent()).id, seen.id);
  // Select at the canonical nonce, then reuse the verified handoff without reloading code.
  assert.deepEqual(s.requests.sort(), [
    'eth_chainId', 'eth_chainId', ...Array(5).fill('eth_getBlockByNumber'),
    'eth_getTransactionCount', 'eth_getTransactionReceipt',
  ]);
  for (const [object, key, value] of [
    [index, 'hash', bytes(77)], [index, 'blockHash', bytes(78)], [index, 'raw', '0x'],
    [s, 'receipt', null], [s.receipt.logs[0], 'removed', true], [s, 'genesis', bytes(88)], [s, 'chain', '0x1'],
    [s.canonical, 'hash', bytes(91)], [s.canonical, 'transactions', [bytes(77)]],
    [s.canonical, 'transactions', { 0: s.accepted }],
  ]) {
    const previous = object[key];
    object[key] = value;
    if (object === s && (key === 'genesis' || key === 'chain') || object === s.canonical && key === 'hash') {
      assert.deepEqual(await recent(), { unavailable: true }, key);
      assert.deepEqual(await view.handoffReceipt(true), { ...pending, unavailable: true }, key);
    } else assert.deepEqual(await recent(), key === 'receipt' ? pending : { ...pending, unavailable: true }, key);
    object[key] = previous;
  }
  const saved = [...a.records];
  a.records.clear();
  assert.equal(await recent(), undefined);
  for (const [key, value] of saved) a.records.set(key, value);
  delete index.raw;
  s.requests.length = 0;
  assert.equal((await view.lookup()).id, seen.id);
  assert.ok(s.requests.includes('eth_getRawTransactionByHash') && s.requests.includes('eth_getCode'));
  await assert.rejects(view.retry(seen.id), /Review the saved/);
  for (const [object, field, value] of [
    [s, 'approval', bytes(85)], [s, 'commitment', bytes(79)], [s, 'raw', null],
    [s.receipt.logs[0], 'removed', true], [s.receipt.logs[0].topics, 2, bytes(67)],
    [s.receipt.logs.at(-1), 'data', toBeHex(45, 32)],
    [s.receipt, 'transactionIndex', '0x1'],
    [s.receipt.frameReceipts[1], 'status', '0x0'],
  ]) {
    const prior = object[field];
    object[field] = value;
    if (field === 'approval' || field === 'commitment') {
      const unresolved = await view.handoffReceipt();
      assert.equal(unresolved.result, undefined);
      assert.equal(unresolved.inclusion.id, seen.id);
      assert.equal(unresolved.inclusion.hash, block);
    } else await unavailable();
    object[field] = prior;
  }
  assert.equal((await view.lookup()).id, seen.id);
  s.canonical = { ...header, hash: bytes(91) };
  await unavailable();
  s.canonical = header;
  s.receipt.status = s.receipt.frameReceipts.at(-1).status = '0x0';
  assert.equal((await view.lookup()).result.action, '0x0');
  s.receipt.status = s.receipt.frameReceipts.at(-1).status = '0x1';
  const raw = s.raw;
  for (const position of [0, 4]) {
    const tx = decodeFrameTransaction(raw);
    const frames = tx.frames.map((frame, i) => i !== position ? frame : position
      ? { ...frame, value: frame.value + 1n }
      : { ...frame, data: frame.data.slice(0, -2) + (frame.data.endsWith('00') ? '01' : '00') });
    s.raw = encodeFrameTransaction({ ...tx, frames });
    index.hash = s.accepted = frameTransactionId({ ...tx, frames });
    s.transactions = [s.accepted];
    s.receipt.transactionHash = s.accepted;
    for (const item of s.receipt.logs) item.transactionHash = s.accepted;
    s.requests.length = 0;
    await unavailable();
    assert.ok(!s.requests.includes('eth_getTransactionReceipt'));
  }
  assert.deepEqual([a.signatures(), b.signatures(), s.sends], [1, 1, 1]);
});

for (const role of ['owner', 'approver']) {
  test('Guardian flow: interrupted compact ' + role + ' release offers a reviewed cancellation', async t => {
    const local = await session(t);
    const phrase = Mnemonic.fromEntropy(bytes(0, 16)).phrase;
    const vaultId = 'a'.repeat(32);
    const store = {
      async update(key, change) {
        const next = change(local.records.get(key));
        if (next === undefined) return false;
        local.records.set(key, next);
        return true;
      },
    };
    rememberGuardianCreation(store, phrase);
    await takeGuardianCreation(store, phrase, true)(store, vaultId, () => {});
    let interrupt = false;
    const unlock = () => guardianHdAccess({
      phrase, index: 0, crypto, current() {},
      slotsFor: guardianHdSlots(store, vaultId, phrase, () => {}),
      accounts: [{ index: 0, address: HDNodeWallet.fromPhrase(phrase).address }],
      run(job) {
        if (interrupt && job.type === 'signGuardianFrame') {
          interrupt = false;
          throw Error('Interrupted after durable reservation');
        }
        return local.host.run(job);
      },
    });
    const access = await unlock();
    const { request, s } = await onChain(access, access.accounts.get('primary'), 3600n);
    const open = identity => createGuardianFlow(identity, local.journal, { request, genesis });
    let flow = await open(access);
    t.after(() => flow.close());
    async function click(label, values) {
      const { rev, title, actions } = flow.view();
      const index = actions.findIndex(action => action.label === label);
      assert.notEqual(index, -1, title + ' missing ' + label);
      return flow.act({ rev, op: 'action', index, values });
    }
    async function reopen() {
      flow.close();
      flow = await open(await unlock());
    }
    await click('Send');
    await click('Review payment', { recipient: bytes(8, 20), amount: '1' });
    await click('Sign and queue');
    const digest = s.queuedHash;
    assert.notEqual(digest, ZeroHash);
    s.now = s.readyAt;
    await reopen();
    await click('Review queued request');
    if (role === 'approver') {
      await click('Sign as owner');
      await click('Review as approver');
    }
    const sign = role === 'owner' ? 'Sign as owner' : 'Sign and send';
    const count = local.signatures();
    interrupt = true;
    assert.equal((await click(sign)).title, 'Check your account');
    assert.equal(interrupt, false);
    await reopen();
    if (role === 'approver') {
      await click('Continue approval');
      await click('Review as approver');
    } else await click('Review queued request');
    const page = await click(sign);
    assert.equal(page.title, 'Check queued request');
    assert.equal(page.rows.find(row => row.label === 'Queued digest').value, digest);
    assert.match(page.notice, /cancel with both keys and queue it again/i);
    assert.equal(s.queuedHash, digest);
    assert.equal(s.sends, 1);
    assert.equal(local.signatures(), count);
    await click('Cancel request');
    assert.equal(flow.view().rows.find(row => row.label === 'Cancels').value, digest);
    assert.equal(local.signatures(), count);
    await click('Sign as owner');
    await click('Review as approver');
    await click('Sign and send');
    assert.equal(s.queuedHash, ZeroHash);
    assert.equal(s.sends, 2);
    const proofs = decodeFrameTransaction(s.raw).frames.slice(0, 2);
    assert.equal(getBytes(proofs[role === 'owner' ? 0 : 1].data).length - 64 - 48, 5777);
  });
}

async function enrollHd(phrase, records) {
  const vaultId = 'a'.repeat(32);
  const store = {
    async update(key, change) {
      const next = change(records.get(key));
      if (next === undefined) return false;
      records.set(key, next);
      return true;
    },
  };
  rememberGuardianCreation(store, phrase);
  await takeGuardianCreation(store, phrase, true)(store, vaultId, () => {});
  return guardianHdSlots(store, vaultId, phrase, () => {});
}

// Close every signer and rebuild from the encrypted journal. In the HD case
// the queue and release consume distinct nonces and both are later orphaned.
for (const hd of [false, true]) {
  test('exact retry after restart and reorg, ' + (hd ? 'two HD accounts' : 'encrypted profile'), async t => {
    const records = new Map();
    const phrase = Mnemonic.fromEntropy(bytes(0, 16)).phrase;
    const slotsFor = hd ? await enrollHd(phrase, records) : undefined;
    async function unlock() {
      const local = await session(t, 1, records);
      if (!hd) return {
        ...local.connected, signatures: local.signatures,
        close() { local.accounts.close(); local.primary.close(); },
      };
      const access = await guardianHdAccess({
        phrase, index: 0, crypto, run: local.host.run, current() {},
        slotsFor,
        accounts: [0, 1].map(index => ({
          index, address: HDNodeWallet.fromPhrase(phrase, '', "m/44'/60'/0'/0/" + index).address,
        })),
      });
      t.after(access.close);
      return {
        ...access, vault: access.vault(local.journal), signatures: local.signatures,
        current() { access.check(); return true; },
      };
    }
    const first = await unlock();
    const choice = hd ? 'hd-1' : 'companion';
    if (!hd) await first.accounts.unlock(backup(2, 3), password);
    const { panel, s } = await onChain(first, first.accounts.get(choice), hd ? 60n : 0n);
    const start = { ...s };
    const wallet = await panel(first);
    const open = () => wallet.open(wallet.primary, undefined, choice);
    let owner = await (await open()).prepare(transfer);
    if (hd) {
      await owner.authorize();
      s.now = s.readyAt;
      owner = await (await open()).pending();
    }
    const before = { ...s };
    const second = await (await owner.authorize()).second();
    s.dropReply = true;
    await assert.rejects(second.authorize(second.grant), /lost reply/);
    const { raw, accepted: id } = s;
    assert.equal(first.signatures(), hd ? 3 : 2);
    const proofs = decodeFrameTransaction(raw).frames.slice(0, 2);
    for (const proof of proofs) assert.equal(getBytes(proof.data).length - 64 - 48, hd ? 548 : 5777);
    first.close();

    const durable = new Map(records);
    const restored = await unlock();
    const restarted = await panel(restored);
    const reopen = () => restarted.open();
    const confirmed = await reopen();
    const saved = await confirmed.lookup();
    assert.equal(saved.id, id);
    assert.deepEqual(saved.summary, second.summary);
    assert.equal(saved.result.rotation, before.rotation + 1n);
    assert.equal(saved.result.guardian.approvalRotation, before.approvalRotation + 1n);
    await assert.rejects(confirmed.retry(id), /already included/);
    const wrong = await restarted.open({ ...restarted.primary, initCodeHash: bytes(77) });
    await assert.rejects(wrong.retry(id), /match this account/);
    function rewind(state, accepted) {
      Object.assign(s, state, {
        sends: s.sends, accepted, raw: undefined, receipt: null, transactions: [], dropReply: false,
      });
    }
    if (hd) {
      for (const [name, role, position] of [['primary', 'owner', 1n], [choice, 'approver', 0n]]) {
        const used = await restored.accounts.get(name).guardianOpening(role, 0n, position);
        assert.equal(used.nextSignatureBytes, 5777);
      }
    }

    for (const shift of hd ? [0n, -1n, 1n] : [0n]) {
      const previous = s.sends;
      rewind(before, id);
      if (hd) {
        const stale = shift !== 0n && await (await reopen()).pending();
        rewind(start, id);
        s.now += shift;
        const queue = await reopen();
        assert.equal((await queue.lookup(id)).currentAttempt, false);
        s.accepted = before.accepted;
        assert.equal((await queue.lookup()).id, before.accepted);
        await assert.rejects(queue.retry(id), /review/i);
        assert.equal(await queue.retry(before.accepted), before.accepted);
        assert.equal(s.raw, before.raw);
        assert.equal(s.readyAt, before.readyAt + shift);
        rewind(s, id);
        // Only the original bytes may use the intersection of the two windows.
        const restoredQueue = await reopen();
        const later = shift > 0n ? s.readyAt : before.readyAt;
        const earlier = shift < 0n ? s.readyAt : before.readyAt;
        for (const time of [later - 1n, earlier + 7n * 86400n]) {
          s.now = time;
          await assert.rejects(restoredQueue.retry(id), /release window/);
        }
        s.now = later;
        if (stale) await assert.rejects(stale.authorize(), /review changed/);
      }
      const release = await reopen();
      assert.deepEqual(await release.lookup(), { id, result: null, summary: saved.summary, currentAttempt: true });
      for (const key of hd ? ['approval', 'commitment', 'queuedHash'] : ['approval', 'commitment']) {
        s[key] = bytes(88);
        await assert.rejects(release.retry(id), /state changed/i);
        s[key] = before[key];
      }
      assert.equal(s.sends, previous + Number(hd));
      s.dropReply = hd;
      assert.equal(await release.retry(id), id);
      assert.equal(s.sends, previous + Number(hd) + 1);
      assert.equal(s.raw, raw);
      assert.equal((await release.lookup()).result.guardian.approvalRotation, saved.result.guardian.approvalRotation);
      assert.equal(restored.signatures(), 0);
      assert.deepEqual(records, durable);
    }
  });
}

async function withContact(t, local, approving, delay, dual = false) {
  const wallet = await session(t, 3);
  const [card] = await wallet.accounts.list();
  const contact = await onChain(wallet, dual && wallet.accounts.get());
  contact.s.nonce = '0x6';
  const route = { ...config, guardian: card.address };
  const chain = await onChain(local, approving, delay, route, contact);
  async function accept(prepared) {
    const peer = await (await chain.panel(wallet.connected)).open();
    async function scan(begin, frames) {
      let record;
      const reader = begin(value => { record = value; });
      for (const part of frames) await reader.push(part);
      return record.value;
    }
    const sends = chain.s.sends;
    let count = 0;
    let prior;
    for (const role of dual ? ['owner', 'approver'] : ['owner']) {
      const step = prepared.acceptance;
      assert.ok(step, 'Missing guardian ' + role + ' acceptance before signing');
      assert.equal(step.guardian, card.address);
      assert.equal(step.role, role);
      assert.equal(step.local, undefined);
      await assert.rejects(prepared.authorize(), /Confirm the new guardian/);
      if (prior) await assert.rejects(step.confirm(prior), /Check the guardian invitation/);
      const invitation = await scan(peer.scanGuardianInvite, await step.share());
      const nonce = chain.s.nonce;
      chain.s.nonce = toQuantity(BigInt(nonce) + 1n);
      await assert.rejects(peer.acceptGuardianInvite(invitation, role), /Check the guardian invitation/);
      chain.s.nonce = nonce;
      const review = await peer.acceptGuardianInvite(invitation, role);
      assert.equal(review.summary.sender, prepared.summary.sender);
      assert.equal(review.summary.signingHash, prepared.summary.signingHash);
      assert.equal(wallet.signatures(), count);
      const reply = await scan(step.scan, await review.confirm());
      assert.equal(getBytes(reply).length, 48 + 32 + 5777);
      assert.equal(dataSlice(reply, 80, 81), '0xff');
      assert.equal(wallet.signatures(), ++count);
      await step.confirm(reply);
      prior = reply;
    }
    assert.equal(prepared.acceptance, undefined);
    assert.equal(chain.s.sends, sends);
    assert.equal(contact.s.sends, 0);
    contact.s.nonce = '0x7';
    await assert.rejects(prepared.authorize(), /Check the guardian invitation/);
    contact.s.nonce = '0x6';
  }
  return { ...chain, route, accept };
}

test('a protected guardian can confirm one invitation with both local keys and two explicit reviews', async t => {
  const owner = await session(t), guardian = await session(t, 3);
  const phrase = Mnemonic.fromEntropy(bytes(3, 16)).phrase;
  const access = await guardianHdAccess({
    phrase, index: 0, crypto, current() {}, run: guardian.host.run,
    accounts: [{ index: 0, address: HDNodeWallet.fromPhrase(phrase).address }],
  });
  const contact = await onChain(access, access.accounts.get());
  contact.s.nonce = '0x6';
  const route = { ...config, guardian: access.primary.address };
  const { request, panel, s } = await onChain(owner, undefined, 0n, route, contact);
  const app = await panel(), sender = await app.open(app.primary, route);
  const plan = await sender.prepare({}, await sender.recovery.prepare('enable'));
  const flow = await createGuardianFlow(access, guardian.journal, { request, genesis });
  t.after(flow.close);
  const click = label => flow.act({ rev: flow.view().rev, op: 'action',
    index: flow.view().actions.findIndex(a => a.label === label) });
  await click('Recovery');
  await click('Confirm guardian role');
  for (const part of await plan.acceptance.share())
    await flow.act({ rev: flow.view().rev, op: 'scan', part });
  let first;
  for (const role of ['owner', 'approver']) {
    if (first) {
      await assert.rejects(plan.acceptance.confirm(first), /invitation/);
      await click('Review with approval key');
    }
    assert.equal(guardian.signatures(), first ? 1 : 0);
    assert.equal(plan.acceptance.role, role);
    assert.equal(flow.view().rows.find(r => r.label === 'Confirm with').value,
      first ? 'Guardian approval key' : 'Guardian owner key');
    const reply = await click('Accept guardian role');
    let proof;
    const reader = plan.acceptance.scan(record => { proof = record.value; });
    for (const code of reply.display.frames) await reader.push(code);
    await plan.acceptance.confirm(proof);
    first ??= proof;
  }
  assert.equal(plan.acceptance, undefined);
  assert.deepEqual([guardian.signatures(), owner.signatures(), contact.s.sends, s.sends], [2, 0, 0, 0]);
});

test('a protected local guardian uses its own selected approval key without pairing', async t => {
  const local = await session(t);
  const phrase = Mnemonic.fromEntropy(bytes(6, 16)).phrase;
  const access = await guardianHdAccess({
    phrase, index: 0, crypto, current() {}, run: local.host.run,
    accounts: [0, 1].map(index => ({
      index, address: HDNodeWallet.fromPhrase(phrase, '', "m/44'/60'/0'/0/" + index).address,
    })),
  });
  const b = await access.accounts.describe('hd-1');
  const guardian = await onChain({ accounts: { list: () => [b] } }, access.accounts.get(b.id));
  guardian.s.nonce = '0x6';
  const route = { ...config, guardian: b.address, delay: 7200n, window: 10800n };
  const { request, s, pair } = await onChain(access, undefined, 0n, route, guardian);
  const flow = await createGuardianFlow(access, local.journal, { request, genesis });
  t.after(flow.close);
  const click = (label, values, op = 'action') => {
    const page = flow.view();
    const index = page[op + 's']?.findIndex(item => item.label === label) ?? -1;
    assert.ok(index >= 0, page.title + ' missing ' + label);
    return flow.act({ rev: page.rev, op, index, values });
  };
  await click('Recovery');
  await click('Set up recovery');
  await click(b.label, undefined, 'choice');
  await click('Check setup', { delay: '2', window: '3' });
  await click('Review protection');
  const key = await click('Confirm guardian role');
  assert.ok(key.actions.some(a => a.label === 'Scan guardian confirmation'));
  assert.ok(!key.actions.some(a => a.label === 'Sign and send'));
  assert.match((await click(access.primary.label, undefined, 'choice')).error, /approval key/);
  const selected = await click(b.label, undefined, 'choice');
  assert.ok(selected.rows.some(r => r.label === 'Approval account' && r.value === b.address));
  assert.deepEqual([local.signatures(), s.sends], [1, 0]);
  await click('Confirm guardian role');
  assert.deepEqual([local.signatures(), s.sends], [2, 0]);
  await click('Sign and send');
  assert.deepEqual([local.signatures(), s.sends, guardian.s.sends], [3, 1, 0]);
  assert.equal(guardianAccount.decodeFunctionData('setGuardianPolicy',
    decodeFrameTransaction(s.raw).frames.at(-1).data).recovery, pair.recovery);
});

test('a locally known undeployed guardian must explicitly confirm its own account before installation', async t => {
  const local = await session(t, 4);
  const phrase = Mnemonic.fromEntropy(bytes(4, 16)).phrase;
  const access = await guardianHdAccess({
    phrase, index: 0, crypto, current() {}, run: local.host.run,
    accounts: [0, 1].map(index => ({
      index, address: HDNodeWallet.fromPhrase(phrase, '', "m/44'/60'/0'/0/" + index).address,
    })),
  });
  t.after(access.close);
  const guardianBirth = await access.accounts.describe('hd-1');
  const route = { ...config, guardian: guardianBirth.address };
  const { request, pair, s } = await onChain(access, undefined, 0n, route);
  s.contact = '0x';
  const app = await guardianSession({
    ...access, current: () => true, request, vault: access.vault(local.journal),
  }, genesis, () => true);
  const view = await app.open(app.primary, { ...route, guardianBirth });
  const setup = await view.prepare({}, await view.recovery.prepare('enable'));
  const step = setup.acceptance;
  assert.ok(step, 'Missing local guardian acceptance before signing');
  assert.equal(step.local, guardianBirth.label);
  assert.equal(step.guardian, guardianBirth.address);
  assert.equal(step.role, 'owner');
  await assert.rejects(setup.authorize(), /Confirm the new guardian/);
  assert.deepEqual([local.signatures(), s.sends], [0, 0]);
  await step.confirm();
  assert.equal(setup.acceptance, undefined);
  assert.deepEqual([local.signatures(), s.sends], [1, 0]);
  await setup.authorize();
  assert.deepEqual([local.signatures(), s.sends], [2, 1]);
  assert.equal(guardianAccount.decodeFunctionData('setGuardianPolicy',
    decodeFrameTransaction(s.raw).frames.at(-1).data).recovery, pair.recovery);
});

async function recoverySetup(t, kind, delay, existing = false) {
  const local = await session(t);
  const { panel, s, route, accept } = await withContact(t, local, local.accounts.get(), delay);
  if (kind === 'deploy') s.module = '0x';
  const app = await panel();
  if (existing) {
    s.installed = true;
    s.previous = fixture({}, { ...config, account: app.primary.address, guardian: bytes(29, 20) });
  }
  const view = await app.open(app.primary, route);
  const request = kind === 'deploy'
    ? await view.prepare({}, await view.recovery.prepare(kind))
    : await view.prepare({
      protected: true, recovery: view.recovery.recovery, requireSpendingKey: true,
      delay: 3600n, maxSingleFee: fees.maxFee,
    });
  const reopen = async () => {
    const unlocked = await session(t, 1, local.records);
    return { app: await panel(unlocked.connected), signatures: unlocked.signatures };
  };
  return { s, request, reopen, accept };
}

for (const kind of ['deploy', 'enable']) {
  for (const delay of [0n, 60n]) {
    test('rebuilds recovery ' + kind + ' permission on unlock with delay ' + delay, async t => {
      const { s, request, reopen, accept } = await recoverySetup(t, kind, delay);
      let owner = request;
      if (delay) {
        assert.equal(request.acceptance, undefined);
        await request.authorize();
        const { app } = await reopen();
        s.now = s.readyAt;
        owner = await (await app.open()).pending();
      }
      if (kind === 'enable') await accept(owner);
      else assert.equal(owner.acceptance, undefined);
      const partial = await owner.authorize();
      const qr = await partial.share();
      const { app, signatures } = await reopen();
      const fresh = await app.open();
      const contact = s.contact;
      s.contact = '0x';
      await assert.rejects(fresh.resumeGrant(), /contact/);
      s.contact = contact;
      if (!delay && kind === 'enable') {
        const name = 'partial/' + app.primary.address + '/' + partial.summary.nonce;
        const saved = await app.read(name);
        assert.deepEqual(Object.keys(saved.terms).sort(), ['action', 'summary']);
        const summary = { ...saved.terms.summary, threshold: 2n };
        await app.save(name, { ...saved, terms: { ...saved.terms, summary } });
        await assert.rejects(fresh.resumeGrant(), /configuration/);
        await app.save(name, { ...saved, grant: { ...saved.grant, signingHash: ZeroHash } });
        await assert.rejects(fresh.resumeGrant(), /request changed/);
        await app.save(name, { ...saved, plan: saved.plan + ' ' });
        await assert.rejects(fresh.resumeGrant(), /request changed/);
        await app.save(name, saved);
      }
      const resumed = await fresh.resumeGrant();
      assert.deepEqual(await resumed.share(), qr);
      const second = await resumed.second();
      assert.equal(second.acceptance, undefined);
      assert.equal(second.summary.recoveryAction, kind);
      assert.equal(second.summary.signingHash, partial.summary.signingHash);
      assert.equal(signatures(), 0);
      await second.authorize(second.grant);
      assert.equal(signatures(), 1);
      assert.equal(s.sends, delay ? 2 : 1);
    });
  }

  test('cancel binds the queued ' + kind + ' request independently of recovery permission', async t => {
    const { s, request, reopen } = await recoverySetup(t, kind, 60n);
    await request.authorize();
    const original = s.queuedHash;
    const { app } = await reopen();
    const cancel = await (await app.open()).prepare({ action: { kind: 'cancelProtected' } });
    const partial = await cancel.authorize();
    const qr = await partial.share();
    s.contact = '0x';
    const next = await reopen();
    const view = await next.app.open();
    const resumed = await view.resumeGrant();
    assert.deepEqual(await resumed.share(), qr);
    const second = await resumed.second();
    assert.equal(second.summary.queuedHash, original);
    let scanned;
    const reader = view.scanTransfer('plan', record => { scanned = record; });
    for (const code of await partial.share()) await reader.push(code);
    assert.equal((await view.importTransfer(scanned)).summary.queuedHash, original);
    s.queuedHash = bytes(77);
    await assert.rejects(view.importTransfer(scanned), /request changed/);
    await assert.rejects(view.resumeGrant(), /request changed/);
    await assert.rejects(partial.second(), /request changed/);
    await assert.rejects(resumed.second(), /request changed/);
    await assert.rejects(second.authorize(second.grant), /state changed/);
    assert.equal(next.signatures(), 0);
    assert.equal(s.sends, 1);
    s.queuedHash = original;
    const retry = await (await view.resumeGrant()).second();
    await retry.authorize(retry.grant);
    assert.equal(next.signatures(), 1);
    assert.equal(s.sends, 2);
  });
}

test('only the exact cancellation can replay through a queue timestamp change', async t => {
  const local = await session(t);
  const { panel, s } = await onChain(local, local.accounts.get(), 60n);
  const app = await panel();
  await (await (await app.open()).prepare(transfer)).authorize();
  const cancel = { action: { kind: 'cancelProtected' } };
  const queued = { ...s };
  const view = await app.open();
  s.queuedHash = bytes(99);
  await assert.rejects(view.prepare(cancel), /request changed/);
  s.queuedHash = queued.queuedHash;
  const owner = await view.prepare(cancel);
  const next = await (await owner.authorize()).second();
  const { id } = await next.authorize(next.grant);
  const raw = s.raw;
  assert.equal(decodeFrameTransaction(raw).frames.at(-1).data, '0x8066b4f7' + queued.queuedHash.slice(2));
  const name = 'signed/' + app.primary.address + '/' + id;
  const saved = await app.read(name);
  const { review } = saved;
  // Even if the saved description matches the new queue, the signed call must too.
  const queuedHash = bytes(70);
  Object.assign(s, queued, { sends: s.sends, queuedHash, receipt: null, accepted: id, raw: undefined, transactions: [] });
  await app.save(name, { ...saved, review: {
    ...review, action: { ...review.action, queuedHash }, guardian: { ...review.guardian, queuedHash },
  } });
  await assert.rejects(view.retry(id), /saved cancellation/i);
  await app.save(name, { ...saved, review: { ...review, maxFee: review.maxFee + 1n } });
  await assert.rejects(view.retry(id), /matching guardian review/);
  await app.save(name, saved);
  for (const shift of [0n, 1n, -1n]) {
    const sends = s.sends;
    Object.assign(s, queued, { sends, receipt: null, accepted: id, raw: undefined, transactions: [] });
    const live = await app.open();
    const fresh = await live.prepare(cancel);
    s.readyAt += shift;
    if (shift) await assert.rejects(fresh.authorize(), /review changed/);
    for (const [key, value] of [
      ['queuedHash', bytes(45)], ['nonce', '0x5'], ['delay', 65n], ['approval', bytes(49)],
    ]) {
      s[key] = value;
      await assert.rejects(live.retry(id), /state changed/);
      s[key] = queued[key];
    }
    s.now = (shift < 0n ? s.readyAt : queued.readyAt) + 604800n;
    await assert.rejects(live.retry(id), /release window/);
    assert.equal(s.sends, sends);
    s.now = queued.now + 2n;
    assert.equal(await live.retry(id), id);
    assert.equal(s.sends, sends + 1);
    assert.equal(s.raw, raw);
    assert.equal(local.signatures(), 3);
  }
});

test('a retired guardian is not offered as unfinished setup', async t => {
  const local = await session(t);
  const { s, panel } = await onChain(local);
  const app = await panel();
  const target = await app.open(app.primary, config);
  await target.rememberRecovery();
  assert.equal((await app.open()).stored.guardian, config.guardian);
  s.installed = true;
  s.epoch++;
  assert.equal((await app.open()).stored.guardian, config.guardian);
  s.installed = false;
  s.epoch++;
  assert.equal((await app.open()).recovery, undefined);
  assert.equal(local.signatures(), 0);
});

test('without wallet records the installed guardian is discovered and a fresh cancellation needs no contact', async t => {
  const first = await session(t);
  const { panel, s } = await onChain(first, first.accounts.get(), 60n);
  s.installed = true;
  await (await (await (await panel()).open()).prepare(transfer)).authorize();
  const hash = s.queuedHash;
  s.contact = '0x';
  const fresh = await session(t);
  const view = await (await panel(fresh.connected)).open();
  assert.equal(view.stored.guardian, config.guardian);
  assert.equal(view.recovery.recovery, view.state.guardian.recovery);
  assert.equal((await view.pending()).status, 'unrecognized');
  const cancel = await view.prepare({ action: { kind: 'cancelProtected' } });
  assert.equal(cancel.summary.queuedHash, hash);
  const second = await (await cancel.authorize()).second();
  await second.authorize(second.grant);
  assert.equal(s.queuedHash, ZeroHash);
  const { frames } = decodeFrameTransaction(s.raw);
  assert.equal(frames.at(-1).data, call('cancelProtected(bytes32)') + hash.slice(2));
  for (const proof of frames.slice(0, 2)) assert.equal(getBytes(proof.data).length - 112, 5777);
});

test('replacement reopens against the old guardian, preserves both reviews and retries only the exact signed call', async t => {
  const local = await session(t);
  const { panel, s, route, accept } = await withContact(t, local, local.accounts.get(), 60n, true);
  const first = await panel();
  const previous = fixture({}, { ...config, account: first.primary.address, guardian: bytes(29, 20) });
  Object.assign(s, { installed: true, previous, freezeUntil: 1001n, singleFee: 1n });
  const candidate = await first.open(first.primary, { guardian: route.guardian });
  s.now++;
  await assert.rejects(candidate.recoveryPermission('replace'), /unavailable/);
  s.now--;
  const owner = await candidate.prepare({}, await candidate.recoveryPermission('replace'));
  assert.equal(owner.summary.authorization, 'dual');
  assert.equal(owner.summary.recoveryAction, 'replace');
  assert.equal(owner.summary.previousModule, previous.pair.recovery);
  await accept(owner);
  const saved = await owner.authorize();
  const codes = await saved.share();
  assert.equal(s.sends, 0);
  const before = { ...s };
  local.accounts.close();
  const next = await session(t, 1, local.records);
  const app = await panel(next.connected);
  const restart = await app.open();
  assert.equal(restart.recovery.recovery, previous.pair.recovery);
  const wrong = await app.open(app.primary, { guardian: bytes(46, 20) });
  await assert.rejects(wrong.resumeGrant(), /Verify the recovery account/);
  s.epoch++;
  await assert.rejects(restart.resumeGrant(), /configuration/);
  s.epoch--;
  const resumed = await restart.resumeGrant();
  assert.deepEqual(await resumed.share(), codes);
  const approve = await resumed.second();
  assert.equal(next.signatures(), 0);
  const { id } = await approve.authorize(approve.grant);
  assert.equal(next.signatures(), 1);
  const raw = s.raw;
  const after = await app.open();
  assert.equal(after.stored.guardian, route.guardian);
  assert.equal((await after.lookup()).result.guardian.recoveryEpoch, before.epoch + 1n);
  Object.assign(s, before, { receipt: null, accepted: id, raw: undefined, transactions: [], sends: 1 });
  const restored = await (await panel((await session(t, 1, local.records)).connected)).open();
  s.freezeUntil++;
  await assert.rejects(restored.retry(id), /configuration/);
  assert.equal(s.sends, 1);
  s.freezeUntil--;
  assert.equal(await restored.retry(id), id);
  assert.equal(s.raw, raw);
  assert.equal(s.sends, 2);
});

test('a new guardian deploys for the frozen account under its own delayed policy, even across unlock', async t => {
  const local = await session(t);
  const { panel, s } = await onChain(local, local.accounts.get(), 60n);
  const app = await panel();
  const previous = fixture();
  const account = config.account;
  const target = fixture({ previous, moduleNonce: '0x0', freezeUntil: 5000n }, {
    ...config, guardian: app.primary.address,
  });
  target.s.module = '0x';
  Object.assign(s, { installed: true, remote: { account, ...target } });
  const actor = await app.open();
  const permission = await actor.recoveryPermission('deployReplacement', { account });
  assert.equal(permission.sender, app.primary.address);
  const queue = await actor.prepare({}, permission);
  assert.equal(queue.summary.recoveryModule, target.pair.recovery);
  assert.notEqual(queue.summary.recoveryModule, actor.recovery.recovery);
  assert.equal(queue.summary.kind, 'queueProtected');
  await queue.authorize();
  assert.equal(s.sends, 1);
  const restart = async () => (await panel((await session(t, 1, local.records)).connected)).open();
  s.now = s.readyAt;
  const pending = await (await restart()).pending();
  assert.equal(pending.summary.recoveryAccount, account);
  assert.equal(pending.summary.authorization, 'dual');
  await pending.authorize();
  const view = await restart();
  target.s.epoch++;
  await assert.rejects(view.resumeGrant(), /configuration/);
  target.s.epoch--;
  const second = await (await view.resumeGrant()).second();
  await second.authorize(second.grant);
  assert.equal(s.sends, 2);
  const send = decodeFrameTransaction(s.raw).frames.at(-1);
  assert.equal(send.data, permission.action.data);
  assert.equal(send.value, 0n);
});

for (const kind of ['deploy', 'enable']) {
  test('a queued ' + kind + ' replays the signed request and release separately without signing again', async t => {
    const { s, request, reopen, accept } = await recoverySetup(t, kind, 60n, kind === 'enable');
    const start = { ...s };
    const { id: queue } = await request.authorize();
    s.now = s.readyAt;
    const queued = { ...s };
    const first = await (await (await reopen()).app.open()).pending();
    if (kind === 'enable') await accept(first);
    const second = await (await first.authorize()).second();
    const { id: release } = await second.authorize(second.grant);
    const raw = s.raw;
    const { app, signatures } = await reopen();
    const rewind = (state, accepted) => Object.assign(s, state, {
      sends: s.sends, receipt: null, transactions: [], raw: undefined, accepted,
    });
    rewind(start, queue);
    const restored = await app.open();
    await assert.rejects(restored.retry(release), /review/i);
    await restored.retry(queue);
    assert.equal(s.raw, queued.raw);
    rewind(queued, release);
    const live = await app.open();
    const contact = s.contact;
    s.contact = '0x';
    await assert.rejects(live.retry(release), /contact/);
    s.contact = contact;
    await live.retry(release);
    assert.equal(s.raw, raw);
    assert.equal(s.sends, 4);
    assert.equal(signatures(), 0);
  });
}

test('two devices independently pair the replacement before sharing a resumed owner grant', async t => {
  const owner = await session(t);
  const approver = await session(t, 2);
  const { panel, s, route, accept } = await withContact(t, owner, approver.accounts.get(), 60n);
  const a = await panel(), b = await panel(approver.connected);
  const previous = fixture({}, { ...config, account: a.primary.address, guardian: bytes(29,20) });
  Object.assign(s, { installed: true, previous, freezeUntil: s.now + 604800n });
  const source = await a.open(a.primary, route, 'paired');
  const remote = await b.open({ address: a.primary.address, initCodeHash: a.primary.initCodeHash }, route);
  async function scan(begin, codes) {
    let record;
    const reader = begin(result => { record = result; });
    for (const code of codes) await reader.push(code);
    return record;
  }
  await source.rememberPair(await scan(source.scanPair, (await remote.showCard('approver')).frames));
  const first = await source.prepare({}, await source.recoveryPermission('replace'));
  await accept(first);
  await first.authorize();
  const again = await panel((await session(t, 1, owner.records)).connected);
  const restored = await (await again.open(again.primary, undefined, 'paired')).resumeGrant();
  const codes = await restored.share();
  await assert.rejects(scan(done => remote.scanTransfer('plan', done), codes), /permission/);
  const permit = await remote.recoveryPermission('replace');
  const card = await scan(done => remote.scanTransfer('plan', done, permit), codes);
  const second = await remote.importTransfer(card, permit);
  assert.equal(second.acceptance, undefined);
  assert.equal(approver.signatures(), 0);
  assert.equal(s.sends, 0);
  await second.authorize(card.grant);
  assert.equal(s.sends, 1);
  assert.equal(approver.signatures(), 1);
  assert.equal(owner.signatures(), 1);
});

async function prepareLocal(device) {
  await device.click('Prepare replacement keys');
  if (device.page().title === 'Choose approval key') await device.click('In this wallet');
}

async function recoverViews(t, survivor, payer) {
  const dual = !!survivor;
  const owner = await session(t, 11);
  const guardian = payer ?? await session(t, 12);
  const fresh = await session(t, 13);
  const [original] = await owner.accounts.list(), [contact] = await guardian.accounts.list();
  const surviving = survivor === 'approver' ? await session(t, 14) : owner;
  const approval = dual ? commit(await surviving.accounts.get().guardianOpening('approver', 0n, 0n)) : ZeroHash;
  const { s, transport, pair } = fixture({ approval, requireKey: dual }, {
    ...config, account: original.address, guardian: contact.address,
  });
  const slots = new Map();
  const writes = [];
  async function request(method, params) {
    const address = method === 'eth_call' ? params[0].to : params[0];
    const account = slots.get(address);
    if (account) {
      if (method === 'eth_getTransactionCount') return toQuantity(account.nonce);
      if (method === 'eth_call') {
        const { data } = params[0];
        if (data === '0x91ee7961') return account.commitment;
        if (data === '0xc5dbd5a7') return toBeHex(account.rotation, 32);
        if (data === call('approvalRotation()')) return toBeHex(account.approvalRotation, 32);
      }
    }
    if (method !== 'eth_sendRawTransaction') return transport(method, params);
    const tx = decodeFrameTransaction(params[0]);
    const who = tx.sender === original.address.toLowerCase() ? original : contact;
    assert.equal(tx.sender, who.address.toLowerCase());
    const entry = slots.get(who.address);
    assert.equal(tx.nonce, entry.nonce++);
    const roll = tx.frames.at(-2).data;
    if (roll.startsWith(call('rotateBoth(bytes32,bytes32)'))) {
      entry.commitment = dataSlice(roll, 4, 36);
      entry.rotation++;
      s.approval = dataSlice(roll, 36);
      entry.approvalRotation++;
    } else if (roll.startsWith(call('rotateApproval(bytes32)'))) {
      assert.equal(survivor, 'approver');
      s.approval = dataSlice(roll, 4);
      entry.approvalRotation++;
    } else {
      assert.equal(dataSlice(roll, 0, 4), call('rotateCommitment(bytes32)'));
      entry.commitment = dataSlice(roll, 4);
      entry.rotation++;
    }
    const application = tx.frames.at(-1);
    if (application.data === '0x') {
      assert.equal(application.target, transfer.action.target);
      assert.equal(application.value, transfer.action.value);
    } else {
      assert.equal(application.value, 0n);
      const selector = dataSlice(application.data, 0, 4);
      writes.push(selector);
      const args = dataSlice(application.data, 4);
      if (selector === call('vote(bytes32,uint64,bytes32,uint64,uint256,bytes32)')) {
        const [nextCommitment, newRotation, nextApproval, approvalRotation, epoch, salt] =
          abi.decode(guardianProposalTypes, args);
        assert.equal(epoch, s.epoch);
        s.current = { nextCommitment, newRotation, nextApproval, approvalRotation, epoch, salt };
        s.ready = s.now + (s.delay ?? 0n) + config.delay;
      } else if (selector === call('freeze(uint256)')) {
        assert.equal(BigInt(args), s.epoch);
        assert.equal(s.freezeUntil, 0n);
        assert.notEqual(s.approval, ZeroHash);
        Object.assign(s, { freezeUntil: s.now + 604800n, queuedHash: ZeroHash, readyAt: 0n });
      } else {
        const decision = selector === guardianAccount.getFunction('decideRecovery').selector;
        if (!decision) assert.equal(selector, call('execute(bytes32)'));
        const { approve, proposal } = decision
          ? guardianAccount.decodeFunctionData('decideRecovery', application.data)
          : { approve: true, proposal: args };
        const d = s.current;
        assert.equal(proposal, d ? guardianProposal(5757n, pair.recovery, original.address, d) : ZeroHash);
        if (approve) {
          assert.ok(s.now >= s.ready && s.now < s.ready + config.window);
          assert.equal(decision, s.requireKey);
          const live = slots.get(original.address);
          assert.ok(d.newRotation > live.rotation);
          if (dual) assert.ok(d.approvalRotation > live.approvalRotation);
          Object.assign(slots.get(original.address), {
            commitment: d.nextCommitment, rotation: d.newRotation, approvalRotation: d.approvalRotation,
          });
          s.approval = d.nextApproval;
        }
        const retained = approve && dual;
        Object.assign(s, {
          installed: retained, epoch: s.epoch + 1n, requireKey: retained && s.requireKey,
          freezeUntil: retained ? (s.freezeUntil > s.now ? s.now : s.freezeUntil) : 0n,
          current: null, ready: 0n, queuedHash: ZeroHash, readyAt: 0n,
        });
      }
    }
    return frameTransactionId(tx);
  }
  async function screen(wallet, rpc = request, paired = false) {
    const app = await guardianSession({ ...wallet.connected, request: rpc }, genesis, () => true);
    const info = app.primary;
    if (!slots.has(info.address)) slots.set(info.address, {
      nonce: 1n, rotation: 0n, approvalRotation: 0n, commitment: commit(info.initialOwner),
    });
    let page, confirmed, activated, pairedReview;
    const origin = paired ? { address: original.address, initCodeHash: original.initCodeHash } : info;
    const screens = guardianRescueScreens({
      session: app, current: () => true, account: await app.open(origin), info: origin, open: app.open,
      approve: paired ? (_, permission) => { pairedReview = permission; } : undefined,
      action: (label, run) => ({ label, run }), row: (label,value) => ({ label, value }),
      show: (title, options) => { page = { title, ...options }; },
      display: (_, codes) => { page = { codes }; },
      scan: (_, __, reader, accept) => { page = { reader, accept }; },
      home: assert.fail, when: String, choose: (_, __, done) => done('primary'),
      review: prepared => { confirmed = prepared; },
      activate: target => { activated = target; },
    });
    const click = async (label, values) => {
      const item = page.actions.find(a => a.label === label);
      assert.ok(item, label + ' unavailable on ' + page.title);
      await item.run(values);
    };
    async function feed(codes) {
      let record;
      const reader = page.reader(value => { record = value; });
      for (const code of codes) await reader.push(code);
      await page.accept(record);
    }
    return {
      app, ...screens, click, pairedReview: () => pairedReview, page: () => page, prepared: () => confirmed, activated: () => activated,
      feed, read(codes) { screens.scan(); return feed(codes); },
    };
  }
  return { owner, guardian, fresh, original, contact, s, slots, writes, screen, surviving, request };
}

test('Guardian receipt: a paired approver alone recovers, then rechecks and retries the exact decision', async t => {
  const { owner, fresh, original, s, slots, screen, surviving, request } = await recoverViews(t, 'approver');
  const a = await screen(owner), c = await screen(fresh);
  await a.start();
  await a.click('Show account card');
  await c.read(a.page().codes);
  await prepareLocal(c);
  await c.click('Save and share proposal');
  const saved = await c.app.read('rescue/' + original.address);
  s.current = saved.details;
  s.ready = s.now;
  const before = { ...slots.get(original.address) };
  const phrase = Mnemonic.fromEntropy(bytes(14, 16)).phrase;
  const positions = new Map();
  const slotsFor = await enrollHd(phrase, positions);
  const unlock = index => guardianHdAccess({
    phrase, index, crypto, current() {}, run: surviving.host.run, slotsFor,
    accounts: [0, 1].map(index => ({
      index, address: HDNodeWallet.fromPhrase(phrase, '', "m/44'/60'/0'/0/" + index).address,
    })),
  });
  const first = await unlock(0);
  s.approval = commit(await first.accounts.get().guardianOpening('approver', 0n, 0n));
  const prior = { approval: s.approval, current: s.current, epoch: s.epoch, ready: s.ready };

  // The signing device's own transaction is unrelated to the account in recovery.
  const own = await onChain(first, first.accounts.get(), 60n);
  const wallet = await own.panel({ ...first, current: () => true, vault: first.vault(surviving.journal) });
  const local = await wallet.open();
  const other = (await (await local.prepare(transfer)).authorize()).id;
  const sent = [];
  let ownerOffline = false, nonceOffline = false;
  const receiptReplies = [];
  async function rpc(method, params) {
    if (method === 'eth_getTransactionReceipt' && params[0] === s.accepted && receiptReplies.length) {
      const reply = receiptReplies.shift();
      if (reply instanceof Error) throw reply;
      return reply;
    }
    const to = method === 'eth_call' ? params[0].to : params[0];
    if (to === first.primary.address || to === other) return own.request(method, params);
    if (ownerOffline && method === 'eth_getBalance' && to === original.address ||
        nonceOffline && method === 'eth_getTransactionCount' && to === original.address)
      throw Error('Owner account unavailable');
    const reply = await request(method, params);
    if (method === 'eth_sendRawTransaction') {
      const tx = decodeFrameTransaction(params[0]);
      sent.push(params[0]);
      s.accepted = reply;
      s.transactions = [other, reply];
      s.raw = params[0];
      s.receipt = {
        type: '0x6', status: '0x1', transactionHash: reply, transactionIndex: '0x1',
        from: original.address, payer: original.address, blockHash: block, blockNumber: header.number,
        frameReceipts: tx.frames.map(() => ({ status: '0x1' })),
        frameFeePaid: toQuantity(600000000n), gasUsed: toQuantity(600000n), effectiveGasPrice: toQuantity(1000n),
        frameFeeAsset: { kind: 'prepaidZkSys', tank: pins.gasTank.address },
      };
    }
    return reply;
  }
  const start = access => createGuardianFlow(access, surviving.journal, { request: rpc, genesis });
  await wallet.save('companion', { address: original.address, initCodeHash: original.initCodeHash });
  await wallet.save('rescue/' + original.address, { info: saved.info, config: saved.config });
  assert.equal(owner.signatures(), 0);
  owner.accounts.close();
  owner.primary.close();
  let flow = await start(first);
  t.after(() => flow.close());
  const row = label => flow.view().rows.find(r => r.label === label)?.value;
  async function click(label) {
    const { rev, title, actions } = flow.view();
    const index = actions.findIndex(a => a.label === label);
    assert.notEqual(index, -1, title + ' missing ' + label);
    return flow.act({ rev, op: 'action', index });
  }
  await click('Approve for another account');
  await click('Continue with saved owner');
  await click('Review recovery');
  assert.equal((await click('Use approval key')).title, 'Approve and recover');
  assert.equal(sent.length, 0);
  const beforeSign = new Map(positions);
  assert.equal(row('Account'), original.address);
  assert.equal(row('Estimated fee source'), 'SYS');
  await click('Sign and send');
  const id = s.accepted;
  const afterSign = new Map(positions);
  assert.notDeepEqual(afterSign, beforeSign);
  assert.equal(getBytes(decodeFrameTransaction(s.raw).frames[0].data).length - 112, 548);
  assert.equal(owner.signatures(), 0);
  assert.equal(slots.get(original.address).commitment, saved.details.nextCommitment);
  assert.equal(s.approval, saved.details.nextApproval);
  assert.notEqual(id, other);
  assert.equal(row('Transaction hash'), id);
  await click('Check receipt');
  assert.equal(row('Hash'), id);
  assert.equal(row('Account'), original.address);
  assert.equal(row('Fee paid'), '0.0000000006 zkSYS');
  assert.equal(row('Estimated fee source'), undefined);
  assert.equal(row('Estimated fee reserve'), undefined);

  // The receipt can arrive after the pending page rendered, before the user taps resend.
  const signedCount = surviving.signatures();
  async function raceResend(title, beforeResend = () => {}) {
    const confirmed = s.receipt;
    const included = slots.get(original.address);
    s.receipt = null;
    slots.set(original.address, before);
    assert.equal((await click('Check again')).title, 'No receipt yet');
    slots.set(original.address, included);
    s.receipt = confirmed;
    beforeResend();
    const page = await click('Resend signed transaction');
    assert.equal(sent.length, 1);
    assert.equal(surviving.signatures(), signedCount);
    assert.deepEqual(positions, afterSign);
    assert.equal(row('Hash'), id);
    assert.deepEqual(page.actions.map(a => a.label), ['Check again']);
    assert.equal(page.title, title);
    assert.deepEqual(receiptReplies, []);
  }
  // A null follow-up cannot establish that the failed resend is safe to repeat.
  async function conflictingReads(first = s.receipt) {
    await raceResend('Receipt unavailable', () => receiptReplies.push(first, null));
    assert.equal(row('Owner account'), original.address);
  }
  const offline = new Error('Receipt unavailable');
  await raceResend('Transaction confirmed');
  await conflictingReads();
  await conflictingReads(offline);
  await raceResend('Transaction confirmed', () => receiptReplies.push(offline));
  await raceResend('Receipt unavailable', () => receiptReplies.push(offline, offline));
  assert.equal(row('Owner account'), original.address);
  const confirmedSlot = slots.get(original.address);
  await raceResend('Included · Account state unverified', () => {
    slots.set(original.address, { ...confirmedSlot, commitment: bytes(79) });
  });
  await conflictingReads();
  slots.set(original.address, confirmedSlot);
  assert.equal(row('Owner account'), original.address);

  // A different latest entry cannot redirect the open receipt.
  const attempt = 'attempt/' + original.address + '/' + before.nonce;
  await wallet.save(attempt, other);
  Object.assign(s, prior, { approval: dataSlice(decodeFrameTransaction(s.raw).frames.at(-2).data, 4) });
  Object.assign(slots.get(original.address), before, { nonce: before.nonce + 1n, approvalRotation: 1n });
  s.receipt.frameFeeAsset = { kind: 'nativeSys' };
  s.receipt.status = s.receipt.frameReceipts.at(-1).status = '0x0';
  const reverted = await click('Check again');
  assert.equal(reverted.title, 'Action reverted');
  assert.match(reverted.notice, /failed/);
  assert.equal(row('Effect'), undefined);
  assert.equal(row('Cancels queued request'), undefined);
  assert.equal(row('Hash'), id);
  assert.equal(row('Fee paid'), '0.0000000006 SYS');
  delete s.receipt.frameFeeAsset;
  await click('Check again');
  assert.equal(row('Fee paid'), 'Not verified');
  await wallet.save(attempt, id);
  await raceResend('Action reverted');
  await conflictingReads();
  s.receipt.frameReceipts.at(-1).status = '0x2';
  await raceResend('Action skipped');
  await conflictingReads();
  assert.equal((await click('Check again')).title, 'Action skipped');
  flow.close();

  // A reorg restores the original authorization. Retry only its saved bytes.
  Object.assign(slots.get(original.address), before);
  Object.assign(s, prior, { receipt: null, transactions: [other] });
  const count = surviving.signatures();
  const reopened = await unlock(0);
  const journal = await own.panel({ ...reopened, current: () => true, vault: reopened.vault(surviving.journal) });
  flow = await start(reopened);
  await click('Recent transaction');
  assert.equal(row('Hash'), other);
  await flow.act({ rev: flow.view().rev, op: 'back' });

  // Recent transaction selects when tapped, even after waiting in Approvals.
  const live = slots.get(original.address);
  const approvals = async () => {
    await click('Approve for another account');
    assert.equal((await click('Continue with saved owner')).title, 'Approvals');
  };
  await journal.save('receipt/' + original.address, null);
  await approvals();
  live.nonce++;
  assert.equal((await click('Recent transaction')).title, 'No saved transaction');
  await flow.act({ rev: flow.view().rev, op: 'back' });
  await approvals();
  live.nonce = before.nonce;
  nonceOffline = true;
  const missing = await click('Recent transaction');
  assert.equal(missing.title, 'Receipt unavailable');
  assert.equal(row('Owner account'), original.address);
  assert.equal(row('Hash'), undefined);
  assert.deepEqual(missing.actions.map(a => a.label), ['Check again']);
  nonceOffline = false;
  assert.equal((await click('Check again')).title, 'No receipt yet');
  assert.equal(row('Hash'), id);
  assert.equal(sent.length, 1);
  await journal.save('receipt/' + original.address, id);
  await flow.act({ rev: flow.view().rev, op: 'back' });
  await click('Recovery');
  ownerOffline = true;
  for (const label of ['Recovery decision receipt', 'Check again']) {
    const page = await click(label);
    assert.equal(page.title, 'Receipt unavailable');
    assert.equal(row('Owner account'), original.address);
    assert.equal(row('Hash'), id);
    assert.deepEqual(page.actions.map(a => a.label), ['Check again']);
  }
  ownerOffline = false;
  assert.equal((await click('Check again')).title, 'No receipt yet');

  // The current attempt can change while a decision receipt is open.
  // A refresh must keep the old hash without offering an impossible retry.
  await journal.save(attempt, other);
  assert.equal((await click('Resend signed transaction')).title, 'Receipt unavailable');
  const olderReceipt = async (label = 'Check again') => {
    const page = await click(label);
    assert.deepEqual(page.actions.map(a => a.label), ['Check again']);
    assert.equal(row('Account'), original.address);
    assert.equal(row('Hash'), id);
    assert.match(page.notice, /no longer the current attempt/);
  };
  await olderReceipt();
  await olderReceipt();
  // Without a nonce-specific entry, the owner's latest receipt is authoritative.
  await journal.save('receipt/' + original.address, other);
  await journal.save(attempt, null);
  await olderReceipt();
  // Advancing the nonce while this page is open must match reopening it.
  await journal.save(attempt, id);
  live.nonce++;
  await olderReceipt();
  await journal.save('receipt/' + original.address, id);
  // The latest hash alone cannot make a consumed nonce eligible.
  await olderReceipt();
  await journal.save('attempt/' + original.address + '/' + live.nonce, other);
  await olderReceipt();
  await flow.act({ rev: flow.view().rev, op: 'back' });
  await click('Recovery');
  await olderReceipt('Recovery decision receipt');
  ownerOffline = true;
  const unavailable = await click('Check again');
  assert.equal(unavailable.title, 'Receipt unavailable');
  assert.equal(row('Owner account'), original.address);
  assert.equal(row('Hash'), id);
  assert.deepEqual(unavailable.actions.map(a => a.label), ['Check again']);
  ownerOffline = false;
  await olderReceipt();
  // A rewind can select this exact attempt again despite a later saved receipt.
  await journal.save('receipt/' + original.address, other);
  live.nonce = before.nonce;
  const pending = await click('Check again');
  assert.equal(pending.title, 'No receipt yet');
  assert.deepEqual(pending.actions.map(a => a.label), ['Check again', 'Resend signed transaction']);
  assert.equal(sent.length, 1);
  assert.equal(surviving.signatures(), count);
  assert.deepEqual(positions, afterSign);
  assert.equal(row('Hash'), id);
  assert.equal(row('Estimated fee source'), 'SYS');
  assert.equal(row('Fee paid'), undefined);
  await click('Resend signed transaction');
  assert.equal((await click('Check receipt')).title, 'Transaction confirmed');
  assert.equal(row('Hash'), id);
  assert.equal(surviving.signatures(), count);
  assert.deepEqual(positions, afterSign);
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  flow.close();

  flow = await start(await unlock(1));
  assert.ok(!(await click('Recovery')).actions.some(a => a.label === 'Recovery decision receipt'));
});

for (const [survivor, required] of [
  ['owner', true], ['approver', true], [null, true], ['owner', false], [null, false],
]) {
  const dual = !!survivor;
  test('rescue keeps the account and verifies the fresh keys, survivor=' + survivor + ', required=' + required, async t => {
    const { owner, guardian, fresh, original, contact, s, slots, writes, screen, surviving, request } = await recoverViews(t, survivor);
    s.requireKey = required;
    const a = await screen(owner), b = await screen(guardian), c = await screen(fresh);
    await a.start();
    await a.click('Show account card');
    const card = a.page().codes;
    await b.read(card);
    if (dual) {
      await b.click('Review freeze');
      assert.equal(b.prepared().summary.recoveryAction, 'freeze');
    } else assert.ok(!b.page().actions.some(x => x.label === 'Review freeze'));
    await c.read(card);
    await prepareLocal(c);
    assert.equal(await c.app.read('rescue'), undefined);
    await c.click('Save and share proposal');
    const proposal = c.page().codes;
    const { details, info } = await c.app.read('rescue/' + original.address);
    assert.equal(await c.app.read('rescue'), original.address);
    assert.equal(info.address, original.address);
    await b.read(proposal);
    await b.click('Review recovery request');
    const vote = b.prepared();
    assert.equal(vote.summary.recoveryAccount, original.address);
    assert.equal(vote.summary.sender, contact.address);
    assert.equal(vote.summary.recoveryAction, 'vote');
    assert.equal(vote.summary.nextCommitment, details.nextCommitment);
    assert.deepEqual(writes, []);
    assert.deepEqual([owner.signatures(), guardian.signatures(), fresh.signatures()], [0, 0, dual ? 2 : 1]);
    await vote.authorize();
    assert.equal(s.ready, s.now + config.delay);
    assert.equal(s.freezeUntil, 0n);
    assert.deepEqual(s.current, details);
    const spending = await screen(surviving);
    const reviewer = required ? spending : b;
    const label = required ? survivor === 'approver' ? 'Use approval key' : 'Review and recover' : 'Review completion';
    await reviewer.read(proposal);
    const hidden = () => assert.ok(!reviewer.page().actions.some(x => x.label === label));
    hidden();
    const deadline = s.ready + config.window;
    assert.ok(reviewer.page().rows.some(x => x.label === 'Recovery opens' && x.value === String(s.ready)));
    assert.ok(reviewer.page().rows.some(x => x.label === 'Recovery expires' && x.value === String(deadline)));
    s.now = deadline;
    await reviewer.click('Refresh');
    hidden();
    s.now = s.ready;
    await reviewer.click('Refresh');
    if (required) {
      await b.read(proposal);
      assert.ok(!b.page().actions.some(x => x.label === 'Review completion'));
    }
    if (survivor === 'approver') {
      assert.ok(!spending.page().actions.some(x => x.label === 'Review and recover'));
      assert.equal(surviving.signatures(), 0);
    }
    await reviewer.click(label);
    const completion = reviewer.prepared();
    assert.equal(completion.summary.recoveryAction, required ? 'approve' : 'execute');
    if (required) assert.equal(completion.summary.role, survivor ?? 'owner');
    assert.equal(completion.summary.proposal, vote.summary.proposal);
    await completion.authorize();
    assert.deepEqual(writes, [
      call('vote(bytes32,uint64,bytes32,uint64,uint256,bytes32)'),
      required ? guardianAccount.getFunction('decideRecovery').selector : call('execute(bytes32)'),
    ]);
    assert.equal(s.installed, dual);
    const active = slots.get(original.address);
    assert.equal(active.commitment, details.nextCommitment);
    assert.equal(active.approvalRotation, details.approvalRotation);
    if (!dual) s.contact = '0x';
    const again = await screen(await session(t, 13, fresh.records));
    await again.reopen();
    active.commitment = bytes(81);
    await assert.rejects(again.click('Open recovered account'), /changed/);
    assert.equal(again.activated(), undefined);
    active.commitment = details.nextCommitment;
    await again.click('Open recovered account');
    const recovered = await again.app.open(again.activated());
    assert.equal(recovered.info.initCodeHash, original.initCodeHash);
    const outgoing = await recovered.prepare(transfer);
    assert.equal(outgoing.summary.sender, original.address);
    assert.equal(outgoing.summary.authorization, dual ? 'dual' : 'owner');
    const first = await outgoing.authorize();
    if (dual) {
      const second = await first.second();
      await second.authorize(second.grant);
    }
    assert.equal(active.rotation, details.newRotation + 1n);
    assert.equal(active.approvalRotation, dual ? details.approvalRotation + 1n : 0n);
    const restored = await session(t, 13, fresh.records);
    const next = await screen(restored);
    await next.reopen();
    await next.click('Open recovered account');
    const after = await next.app.open(next.activated());
    assert.equal((await after.prepare(transfer)).summary.sender, original.address);

    const { accounts, connected } = restored;
    const flow = await createGuardianFlow({
      accounts: { ...accounts, describe: async () => next.app.primary },
      primary: next.app.primary, verify: connected.verify, vault: () => connected.vault,
      check() { assert.ok(connected.current()); },
      close() { accounts.close(); restored.primary.close(); },
    }, restored.journal, { request, genesis });
    async function click(label) {
      const { rev, title, actions } = flow.view();
      const index = actions.findIndex(a => a.label === label);
      assert.notEqual(index, -1, title + ' missing ' + label);
      return flow.act({ rev, op: 'action', index });
    }
    for (let i = 0; i < 2; i++) {
      assert.equal(flow.view().rows[0].value, next.app.primary.address);
      await click('Recovery');
      await click('Recover or freeze an account');
      await click('Open saved recovery');
      const target = await click('Open recovered account');
      assert.equal(target.rows[0].value, original.address);
      assert.equal(target.badge, dual ? 'Protected' : 'One spending key');
      const settings = await click('Recovery');
      assert.equal(settings.rows.find(r => r.label === 'Guardian')?.value, dual ? contact.address : undefined);
      const qr = await click('Show my guardian QR');
      assert.deepEqual(qr.display.frames, await next.app.contact(original));
      assert.notDeepEqual(qr.display.frames, await next.app.contact());
      const returned = await flow.act({ op: 'back', rev: qr.rev });
      await flow.act({ op: 'back', rev: returned.rev });
      await click('Back to my account');
    }
    const previous = flow.view();
    flow.close();
    await assert.rejects(flow.act({ rev: previous.rev, op: 'action', index: 0 }), /Unlock Guardian again/);
    assert.equal(restored.signatures(), 0);
    assert.equal(fresh.signatures(), dual ? 2 : 1);
  });
}

for (const delay of [0n, 3600n]) {
  test('Guardian QR: protect, send, deploy and enable recovery with delay ' + delay, async t => {
    async function device(seed) {
      const { host, journal, signatures, records } = await session(t, seed);
      const phrase = Mnemonic.fromEntropy(bytes(seed, 16)).phrase;
      let active = true;
      const unlock = () => guardianHdAccess({
        phrase, index: 0, crypto, current() { if (!active) throw Error('Account changed'); }, run: host.run,
        accounts: [{ index: 0, address: HDNodeWallet.fromPhrase(phrase).address }],
      });
      return { access: await unlock(), unlock, journal, signatures, records, select(on) { active = on; } };
    }
    const a = await device(1), b = await device(2), c = await device(3);
    const d = delay ? await device(4) : undefined;
    const contact = c.access.primary;
    const guardianChain = await onChain(c.access, d?.access.accounts.get());
    guardianChain.s.nonce = '0x6';
    const settings = { ...config, guardian: contact.address, delay: 7200n, window: 10800n };
    const { s, pair, request } = await onChain(a.access, undefined, 0n, settings, guardianChain);
    s.now += settings.delay;
    const remote = new Map();
    for (const side of [b, d].filter(Boolean))
      remote.set(side.access.primary.address, (await onChain(side.access)).request);
    const sender = a.access.primary.address, local = b.access.primary.address;
    let offline = false;
    const rpc = (method, params) =>
      offline && method === 'eth_getTransactionReceipt' ? Promise.reject(Error('RPC offline')) :
      method === 'eth_getTransactionBySenderAndNonce'
        ? Promise.resolve(s.receipt && { hash: s.accepted, raw: s.raw, blockHash: block }) :
      (remote.get(method === 'eth_call' ? params[0].to : params[0]) ?? request)(method, params);
    async function open(side, previous) {
      previous?.close();
      const access = previous ? await side.unlock() : side.access;
      const flow = await createGuardianFlow(access, side.journal, { request: rpc, genesis });
      t.after(flow.close);
      return flow;
    }
    const counts = () => [a.signatures(), b.signatures(), s.sends];
    const row = (view, name) => view.rows.find(r => r.label === name).value;
    const back = flow => flow.act({ rev: flow.view().rev, op: 'back' });
    async function click(flow, label, values) {
      const { rev, title, actions } = flow.view();
      const index = actions.findIndex(a => a.label === label);
      assert.notEqual(index, -1, title + ' missing ' + label);
      const page = await flow.act({ rev, op: 'action', index, values });
      assert.equal(page.error, undefined);
      return page;
    }
    async function scan(flow, { display }, mismatch = false) {
      const before = counts(), { rev } = flow.view();
      let result;
      for (const part of display.frames) {
        result = await flow.act({ rev, op: 'scan', part });
        assert.deepEqual(counts(), before);
      }
      if (mismatch) return assert.match(result.error, /does not match/);
      assert.equal(result.error, undefined);
      assert.notEqual(flow.view().rev, rev);
      return flow.view();
    }
    let owner = await open(a), approver = await open(b);
    async function confirmGuardian(page) {
      const guardian = await open(c);
      const digest = row(page, 'Transaction digest');
      const signers = [[guardian, c, 'Guardian owner key']];
      if (d) {
        const peer = await open(d);
        await click(guardian, 'Spending protection');
        await click(guardian, 'Choose approval key');
        const pairing = await click(guardian, 'Show pairing QR');
        await click(peer, 'Approve for another account');
        await click(peer, 'Scan owner invitation');
        assert.equal(row(await scan(peer, pairing), 'Owner'), contact.address);
        await click(peer, 'Use this account');
        await back(guardian);
        await click(guardian, 'Scan approval card');
        await scan(guardian, await click(peer, 'Show approval card'));
        await click(guardian, 'Use this key');
        await back(peer);
        signers.push([peer, d, 'Guardian approval key']);
      }
      await click(guardian, 'Recovery');
      for (const [flow, side, label] of signers) {
        assert.equal(page.title, 'Confirm guardian');
        assert.equal(row(page, 'Confirm with'), label);
        assert.equal(row(page, 'Transaction digest'), digest);
        assert.ok(!page.actions.some(action => action.label === 'Sign as owner'));
        if (flow !== guardian) await click(flow, 'Help someone else');
        await click(flow, 'Confirm guardian role');
        const checked = await scan(flow, await click(owner, 'Show guardian invite'));
        assert.equal(checked.title, 'Confirm guardian role');
        assert.deepEqual(checked.rows, page.rows);
        assert.equal(side.signatures(), 0);
        const reply = await click(flow, 'Accept guardian role');
        assert.equal(side.signatures(), 1);
        await back(owner);
        assert.equal((await click(owner, 'Scan guardian confirmation')).scan.liveOnly, true);
        page = await scan(owner, reply);
      }
      assert.equal(row(page, 'Transaction digest'), digest);
      assert.equal(guardianChain.s.sends, 0);
      return page;
    }
    async function resumeCompanion() {
      approver = await open(b, approver);
      await click(approver, 'Approve for another account');
      await click(approver, 'Continue with saved owner');
    }
    async function exchangeCard() {
      const card = await click(approver, 'Show approval card');
      await click(owner, 'Scan approval card');
      const result = await scan(owner, card);
      assert.equal(row(card, 'Owner account'), sender);
      assert.equal(row(card, 'Key commitment'), row(result, 'Key commitment'));
      await click(owner, 'Use this key');
      return card;
    }
    await click(owner, 'Protect spending');
    const typed = delay ? local : undefined;
    const invite = typed
      ? await click(owner, 'Use approval account', { address: typed.toLowerCase() })
      : await click(owner, 'Show pairing QR');
    await click(approver, 'Approve for another account');
    await click(approver, 'Scan owner invitation');
    assert.equal(row(await scan(approver, invite), 'Owner'), sender);
    const start = await click(approver, 'Use this account');
    assert.equal(start.title, 'Set up approval');
    assert.deepEqual(start.actions.filter(a => a.style === 'primary').map(a => a.label), ['Show approval card']);
    assert.ok(!start.actions.some(a => a.label === 'Scan request'));
    const details = await click(approver, start.actions[0].label);
    assert.equal(row(details, 'Owner account'), sender);
    assert.equal(row(details, 'This device'), local);
    assert.equal((await back(approver)).title, start.title);
    assert.equal((await back(owner)).fields[0].value, typed ?? '');
    const initial = await exchangeCard();
    const terms = { delay: String(delay / 3600n), fee: '0.000000024' };
    const setup = await click(owner, 'Review protection', terms);
    assert.equal(row(setup, 'Approval key commitment'), row(initial, 'Key commitment'));
    assert.deepEqual(counts(), [0, 0, 0]);
    assert.ok(!setup.actions.some(a => a.label === 'Sign and send'));
    const challenge = await click(owner, 'Show setup QR');
    await back(approver);
    assert.ok(!(await click(approver, 'Confirm protection')).scan.liveOnly);
    const enrolled = await scan(approver, challenge);
    for (const field of ['Approval key commitment', 'Spending delay', 'Single-key fee limit'])
      assert.equal(row(setup, field), row(enrolled, field));
    for (const view of [setup, enrolled])
      assert.equal(view.rows.find(r => r.label === 'Approval account')?.value, typed);
    const proof = await click(approver, 'Confirm approval key');
    assert.deepEqual(counts(), [0, typed ? 2 : 1, 0]);
    await back(owner);
    assert.equal((await click(owner, 'Scan confirmation')).scan.liveOnly, true);
    const review = await scan(owner, proof);
    assert.equal(review.rows.find(r => r.label === 'Approval account')?.value, typed);
    await click(owner, 'Sign and send');
    assert.deepEqual(counts(), [1, typed ? 2 : 1, 1]);
    assert.equal((await click(owner, 'Check receipt')).title, 'Transaction confirmed');
    const frames = await encodeGuardianQr({
      client: pair.client, current: () => true, device: { ...contact, chainId: 5757n, genesis, role: 'guardian' },
    }, 'contact');
    const code = s.module;
    const rescueActions = {
      freeze: 'Review freeze', vote: 'Review recovery request', execute: 'Review completion',
      deployReplacement: 'Review deployment',
    };
    for (const kind of ['send', ...Object.keys(rescueActions), 'deploy', 'enable', 'disable']) {
      const disable = kind === 'disable';
      const deploying = kind === 'deploy';
      const payment = kind === 'send';
      const guardian = rescueActions[kind];
      const replacement = kind === 'deployReplacement';
      const route = { ...settings, guardian: sender };
      const proposed = kind === 'vote' || kind === 'execute'
        ? { ...rescueDetails, newRotation: 2n, approvalRotation: 3n } : undefined;
      if (guardian) {
        const target = fixture({
          now: s.now, ready: kind === 'execute' ? s.now : 0n, requireKey: false,
          current: kind === 'execute' ? proposed : null,
          ...(kind === 'freeze' && { delay: 60n, readyAt: s.now + 60n, queuedHash: bytes(45) }),
          ...(replacement && { module: '0x', previous: fixture({}, settings), freezeUntil: s.now + 86400n }),
        }, route);
        s.remote = { account: user.address, ...target };
      }
      const start = counts();
      function expectCounts(ownerSigns, approvals, sends) {
        assert.deepEqual(counts(), [start[0] + ownerSigns, start[1] + approvals, start[2] + sends]);
      }
      async function configure(flow, mismatch = false) {
        if (flow !== owner) await click(flow, guardian ? 'Help someone else' : 'Account settings');
        if (guardian) {
          if (flow === owner) await click(flow, 'Recovery');
          if (replacement) {
            await click(flow, flow === owner ? 'Deploy for a frozen account' : 'Review deployment for a frozen account');
            return click(flow, guardian, { account: user.address });
          }
          if (flow === owner) {
            await click(flow, 'Recover or freeze an account');
            await click(flow, 'Scan recovery card');
          } else await click(flow, 'Review as guardian');
          const candidate = mismatch ? { ...proposed, salt: bytes(34) } : proposed;
          if (kind === 'execute') s.remote.s.current = candidate;
          const codes = encodeGuardianRescue(pair.client, user, route, candidate);
          await scan(flow, { display: { frames: codes } });
          return click(flow, guardian);
        }
        if (disable) {
          await click(flow, 'Review turning off protection');
          if (mismatch) await click(flow, 'Allow guardian-only recovery');
          return click(flow, 'Review protection');
        }
        await click(flow, flow === owner ? 'Set up recovery' : 'Review recovery setup');
        await click(flow, 'Scan guardian QR');
        assert.equal(row(await scan(flow, { display: { frames } }), 'Guardian'), contact.address);
        await click(flow, 'Check setup', { delay: deploying && mismatch ? '4' : '2', window: '3' });
        if (deploying) return click(flow, 'Review deployment');
        if (mismatch) {
          const warning = await click(flow, 'Allow guardian-only recovery', terms);
          assert.match(warning.notice, /take control without a spending key/);
          assert.equal(row(warning, 'Which key is needed after the wait?'), 'No spending key');
          assert.equal(row(warning, 'Who can stop recovery?'), 'Both spending keys together');
        }
        return click(flow, 'Review protection', terms);
      }
      owner = await open(a, owner);
      let review;
      if (payment || deploying) {
        await click(owner, 'Send');
        review = await click(owner, 'Review payment', { recipient: transfer.action.target, amount: '0.000000000000000042' });
        if (payment) assert.equal(row(review, 'Recipient'), transfer.action.target);
        else assert.equal(review.title, 'Scan a fresh approval card');
      }
      if (!payment) {
        if (owner.view().title === 'Guardian') await click(owner, 'Spending protection');
        await click(owner, 'Choose approval key');
        if (deploying) {
          s.module = '0x';
          s.previous = fixture({ module: '0x' }, { ...settings, account: sender, delay: 14400n });
        }
        await resumeCompanion();
        await exchangeCard();
        // The remote deployment is no longer available in this fixture.
        if (deploying) assert.equal(row(owner.view(), 'Paired request'), 'Receipt unavailable');
        if (guardian) {
          review = await configure(owner);
          assert.equal(row(review, 'Account'), sender);
          assert.equal(row(review, 'Account in recovery'), user.address);
        } else if (disable) {
          await click(owner, 'Spending protection');
          await click(owner, 'Turn off protection');
          review = await click(owner, 'Review protection');
          assert.equal(row(review, 'Two spending keys'), 'No');
        } else if (deploying) {
          await click(owner, 'Recovery');
          review = await configure(owner);
        } else {
          await click(owner, 'Recovery');
          await click(owner, 'Continue setup');
          const edits = { delay: '7', fee: '0.000000099' };
          const choices = await click(owner, 'Compare recovery options', edits);
          assert.equal(choices.title, 'Recovery options');
          assert.equal(choices.badge, 'Protected');
          assert.equal(row(choices, 'Which key is needed after the wait?'), 'Either spending key');
          assert.equal(row(choices, 'Who can stop recovery?'), 'Both spending keys together');
          assert.match(choices.notice, /lose both/);
          const alternate = await click(owner, 'Preview without a spending key');
          assert.equal(row(alternate, 'Which key is needed after the wait?'), 'No spending key');
          assert.equal(row(alternate, 'Who can stop recovery?'), 'Both spending keys together');
          const restored = await back(owner);
          assert.deepEqual(restored.fields.map(f => f.value), [edits.delay, edits.fee]);
          review = await click(owner, 'Review protection', terms);
          if (!delay) review = await confirmGuardian(review);
        }
        assert.equal(row(review, 'Guardian'), guardian ? sender : contact.address);
        assert.equal(row(review, 'Recovery module'), guardian ? s.remote.pair.recovery : pair.recovery);
        assert.equal(row(review, 'Recovery delay'), '2 hours');
        assert.equal(row(review, 'Recovery window'), '3 hours');
        if (!deploying && !guardian) {
          assert.equal(row(review, 'Which key is needed after the wait?'),
            disable ? 'Your owner key' : 'Either spending key');
          assert.equal(row(review, 'Who can stop recovery?'), disable ? 'Your owner key' : 'Both spending keys together');
          assert.equal(review.rows.some(item => item.label === 'One 7-day freeze'), !disable);
        }
      }
      expectCounts(0, 0, 0);
      if (delay) {
        await click(owner, 'Sign and queue');
        assert.equal(row(review, 'Release digest'), s.queuedHash);
        owner = await open(a, owner);
        assert.equal((await click(owner, 'Review queued request')).title, 'Waiting for the delay');
        s.now = s.readyAt;
        if (guardian) s.remote.s.now = s.now;
        review = await click(owner, 'Check again');
        if (kind === 'enable') review = await confirmGuardian(review);
        assert.equal(row(review, 'Transaction digest'), s.queuedHash);
      }
      const pending = { ...s };
      await click(owner, 'Sign as owner');
      const first = await click(owner, 'Show request QR');
      owner = await open(a, owner);
      const resumed = await click(owner, 'Continue approval');
      assert.deepEqual(resumed.actions.map(a => a.label), ['Show request QR']);
      const plan = await click(owner, 'Show request QR');
      await resumeCompanion();
      const labels = approver.view().actions;
      assert.equal(labels.find(a => a.label === 'Scan request').icon, 'device-approval');
      assert.equal(labels.find(a => a.label === 'Show approval card').icon, 'qr');
      assert.deepEqual(labels.filter(a => a.style === 'primary').map(a => a.label), ['Scan request']);
      assert.deepEqual(labels.slice(2).map(a => a.label), [
        'Show approval card', 'Recent transaction', 'Account settings', 'Help someone else',
      ]);
      await click(approver, 'Scan request');
      if (payment) {
        const [first, second] = plan.display.frames;
        assert.match(first, delay ? /^PG1:request:/ : /^PG1:plan:/);
        const push = part => approver.act({ rev: approver.view().rev, op: 'scan', part });
        if (delay) {
          assert.ok(second);
          assert.equal((await push(first.replace('PG1:request:', 'PG1:plan:'))).received, 1);
          assert.match((await push(second)).error, /does not match/);
        } else {
          assert.match((await push(first.replace('PG1:plan:', 'PG1:request:'))).error, /does not match/);
        }
      }
      if (!payment) {
        await scan(approver, plan, true);
        await back(approver);
        if (!guardian || proposed) {
          await configure(approver, true);
          await scan(approver, plan, true);
          await back(approver);
        }
        await configure(approver);
      }
      const checked = await scan(approver, plan);
      const details = page => page.rows.filter(r => r.label !== 'Signing as');
      assert.deepEqual(details(checked), details(review));
      assert.deepEqual(plan.display.frames, first.display.frames);
      assert.equal(row(checked, 'Signing as'), 'Approver');
      expectCounts(delay ? 2 : 1, 0, delay ? 1 : 0);
      await click(approver, 'Sign and send');
      expectCounts(delay ? 2 : 1, 1, delay ? 2 : 1);
      const tx = decodeFrameTransaction(s.raw);
      assert.equal(frameSigningHash(tx), row(review, 'Transaction digest'));
      const app = tx.frames.at(-1);
      const activity = (address, type, digest, data = 0n) => ({ address, transactionHash: s.accepted, blockHash: block,
        data: toBeHex(data, 32), topics: ['0x23ee1e819117f96581d1919c1e508bd1ad5df4e8cc728a68aef5b5b9133d72d2',
          toBeHex(type, 32), digest] });
      s.receipt.logs = [activity(sender, 3, frameSigningHash(tx))];
      if (payment) assert.equal(app.value, 42n);
      else if (guardian) {
        const { action, summary } = await s.remote.pair.prepare(kind, proposed);
        assert.equal(app.target, action.target.toLowerCase());
        assert.equal(app.data, action.data);
        if (proposed) assert.equal(row(review, 'Proposal'), summary.proposal);
        owner = await open(a, owner);
        assert.equal(row(owner.view(), 'Paired request'), 'Receipt unavailable', kind);
        if (replacement) s.remote.s.module = fixture({}, route).s.module;
        else if (kind === 'freeze') {
          assert.equal(row(review, 'Queued at review'), bytes(45));
          s.receipt.logs.push(activity(user.address, 5, delay ? ZeroHash : bytes(46), s.now + 604800n));
        }
        else if (kind === 'vote') s.receipt.logs.push(activity(user.address, 6, summary.proposal, s.now + settings.delay));
        else s.receipt.logs.push(activity(user.address, 8, summary.proposal));
      } else if (deploying) {
        assert.equal(app.data, (await pair.prepare('deploy')).action.data);
        Object.assign(s, { module: code, previous: undefined });
      } else {
        const policy = guardianAccount.decodeFunctionData('setGuardianPolicy', app.data);
        assert.equal(policy.recovery, pair.recovery);
        assert.equal(policy.requireSpendingKey, true);
        assert.equal(policy.delay, disable ? 0n : delay);
        assert.equal(policy.approvalCommitment === ZeroHash, disable);
        Object.assign(s, { installed: true, queuedHash: ZeroHash, readyAt: 0n });
      }
      const submitted = await click(approver, 'Check receipt');
      assert.equal(submitted.title, 'Transaction confirmed');
      owner = await open(a, owner);
      assert.equal(row(owner.view(), 'Paired request'), 'Confirmed', kind);
      if (kind === 'freeze') {
        s.canonical = { ...header, transactions: s.transactions };
        for (const page of [submitted, await click(owner, 'Recent transaction')]) {
          assert.equal(page.title, 'Transaction confirmed');
          assert.equal(page.rows.find(r => r.label === 'Cancelled queued request')?.value, delay ? undefined : bytes(46));
          assert.ok(!page.rows.some(r => r.value === bytes(45)));
        }
        delete s.canonical;
      }
      delete s.remote;
      if (payment) {
        assert.equal(row(await back(approver), 'Account'), local);
        assert.equal((await click(approver, 'Recent transaction')).title, 'No saved transaction');

        // The first payment rotated both keys. Only a live, uninterrupted
        // reconnect on the same account may restore the second payment.
        const draft = { recipient: bytes(9, 20), amount: formatEther(43n) };
        const asset = delay ? 'zkSYS' : 'SYS';
        async function reconnect() {
          assert.deepEqual((await click(owner, 'Send')).fields.map(f => f.value), ['', '']);
          if (delay) await click(owner, 'Send zkSYS instead', draft);
          assert.equal((await click(owner, 'Review payment', draft)).title, 'Scan a fresh approval card');
          await click(owner, 'Choose approval key');
        }
        const records = new Map(a.records);
        await reconnect();
        assert.equal((await back(owner)).title, 'Guardian');
        await reconnect();
        await resumeCompanion();
        await click(owner, 'Scan approval card');
        const interrupted = await scan(owner, await click(approver, 'Show approval card'));
        const index = interrupted.actions.findIndex(a => a.label === 'Use this key');
        assert.notEqual(index, -1);
        a.select(false);
        await assert.rejects(owner.act({ rev: interrupted.rev, op: 'action', index }), /Unlock Guardian again/);
        assert.deepEqual(a.records, records);
        a.select(true);
        owner = await open(a, owner);
        await reconnect();
        await back(approver);
        await exchangeCard();
        const resumed = owner.view();
        assert.equal(resumed.title, 'Send ' + asset);
        assert.equal(resumed.subtitle, 'From zkSYS Frame ' + sender);
        assert.deepEqual(resumed.fields.map(f => f.value), Object.values(draft));
        assert.ok(!resumed.actions.some(a => a.label.startsWith('Sign')));
        const fresh = await click(owner, 'Review payment', { ...draft, amount: formatEther(44n) });
        assert.equal(row(fresh, 'Amount'), formatEther(44n) + ' ' + asset);
        assert.equal(row(fresh, 'Recipient'), draft.recipient);
        expectCounts(delay ? 2 : 1, 1, delay ? 2 : 1);
        await back(owner);
        await back(owner);

        const { accepted, raw, sends } = s;
        s.canonical = { ...header, transactions: s.transactions };
        s.requests.length = 0;
        const receipt = await click(owner, 'Recent transaction');
        assert.equal(receipt.title, 'Transaction confirmed');
        assert.equal(row(receipt, 'Hash'), accepted);
        assert.ok(!s.requests.includes('eth_getCode'));
        assert.equal((await click(owner, 'Check again')).title, 'Transaction confirmed');
        assert.ok(s.requests.includes('eth_getCode'));
        await resumeCompanion();
        assert.equal((await click(approver, 'Recent transaction')).title, 'Transaction confirmed');
        const initial = counts();
        for (const side of [owner, approver]) {
          offline = true;
          const failed = await click(side, 'Check again');
          offline = false;
          assert.equal(failed.title, 'Receipt unavailable');
          assert.equal(row(failed, 'Owner account'), sender);
          assert.deepEqual(failed.actions.map(a => a.label), ['Check again']);
          const before = s.commitment;
          s.commitment = bytes(79);
          const included = await click(side, 'Check again');
          s.commitment = before;
          assert.equal(included.title, 'Included · Account state unverified');
          assert.match(included.notice, /Included in block [0-9]+.*Do not resend or sign again/);
          assert.equal(row(included, 'Hash'), accepted);
          assert.deepEqual(included.actions.map(a => a.label), ['Check again']);
          s.canonical.hash = bytes(91);
          assert.equal((await click(side, 'Check again')).title, 'Receipt unavailable');
          s.canonical.hash = block;
          const valid = await click(side, 'Check again');
          assert.equal(valid.title, 'Transaction confirmed');
          assert.equal(row(valid, 'Hash'), accepted);
          assert.equal(row(valid, 'Account'), sender);
          assert.deepEqual(counts(), initial);
        }
        delete s.canonical;
        Object.assign(s, pending, { accepted, raw: undefined, sends, receipt: null, transactions: [] });
        const rewound = await click(owner, 'Check again');
        assert.equal(rewound.title, 'No receipt yet');
        assert.ok(!rewound.actions.some(item => item.label === 'Resend signed transaction'));
        await resumeCompanion();
        assert.equal((await click(approver, 'Recent transaction')).title, 'No receipt yet');
        await click(approver, 'Resend signed transaction');
        assert.equal(s.raw, raw);
        expectCounts(delay ? 2 : 1, 1, delay ? 3 : 2);
        assert.equal((await click(approver, 'Check receipt')).title, 'Transaction confirmed');
      }
    }
    owner = await open(a, owner);
    assert.equal(owner.view().badge, 'One spending key');
    assert.equal(row(await click(owner, 'Recovery'), 'Guardian'), contact.address);
    await click(owner, 'Change guardian');
    await click(owner, 'Scan guardian QR');
    const again = await scan(owner, { display: { frames } });
    assert.deepEqual(again.fields.map(f => f.value), ['2', '3']);
  });
}

for (const paired of [false, true]) {
  test('guardian selectors use the protected address for self-exclusion, paired=' + paired, async t => {
    const local = await session(t, 26);
    const phrase = Mnemonic.fromEntropy(bytes(26, 16)).phrase;
    const unlock = index => guardianHdAccess({
      phrase, index, crypto, current() {}, run: local.host.run,
      accounts: [0, 1].map(index => ({
        index, address: HDNodeWallet.fromPhrase(phrase, '', "m/44'/60'/0'/0/" + index).address,
      })),
    });
    const access = await unlock(0), prior = await unlock(1);
    t.after(prior.close);
    const original = prior.primary;
    const { request, s, pair } = await onChain(prior, access.accounts.get());
    const primary = await onChain(access);
    const rpc = (method, params) =>
      ((method === 'eth_call' ? params[0].to : params[0]) === access.primary.address ? primary.request : request)(method, params);
    const app = await guardianSession({
      ...access, current: () => true, request: rpc, vault: access.vault(local.journal),
    }, genesis, () => true);
    if (paired) await app.save('companion', { address: original.address, initCodeHash: original.initCodeHash });
    else {
      s.installed = true;
      const details = await prepareGuardianRescue(pair, access.accounts.get());
      Object.assign(s, { epoch: s.epoch + 1n, commitment: details.nextCommitment, rotation: details.newRotation,
        approval: details.nextApproval, approvalRotation: details.approvalRotation });
      await app.save('rescue/' + original.address, { info: original, config, details });
      await app.save('rescue', original.address);
    }
    const flow = await createGuardianFlow(access, local.journal, { request: rpc, genesis });
    t.after(flow.close);
    const click = (label, address = '') => {
      const page = flow.view();
      const index = page.actions.findIndex(a => a.label === label);
      assert.notEqual(index, -1, page.title + ' missing ' + label);
      return flow.act({ rev: page.rev, op: 'action', index, values: { address } });
    };
    const scan = async info => flow.act({ rev: flow.view().rev, op: 'scan', part: (await app.contact(info))[0] });
    const path = paired ? ['Approve for another account', 'Continue with saved owner'] :
      ['Recovery', 'Recover or freeze an account', 'Open saved recovery', 'Open recovered account', 'Recovery'];
    for (const label of path) await click(label);
    const setup = paired ? 'Review recovery setup' : 'Change guardian';
    if (paired) await click('Account settings');
    await click(setup);
    assert.match((await click('Choose Pali account', original.address)).error, /different account/);
    const timing = await click('Choose Pali account', access.primary.address.toLowerCase());
    assert.equal(timing.rows[0].value, access.primary.address);
    await flow.act({ rev: timing.rev, op: 'back' });
    if (paired) await click('Account settings');
    await click(setup);
    const { scan: scanner } = await click('Scan guardian QR');
    assert.match((await scan(original)).error, /does not match/);
    assert.deepEqual((await scan(access.primary)).rows, timing.rows);
    assert.equal(scanner.scope.split('/')[2], original.address);
    await flow.act({ rev: flow.view().rev, op: 'back' });
    if (paired) await click('Account settings');
    await click(setup);
    const typed = await click('Scan guardian QR', contact.address.toLowerCase());
    assert.notEqual(typed.scan.scope, scanner.scope);
    assert.match((await scan(access.primary)).error, /does not match/);
    assert.equal((await scan(contact)).rows[0].value, contact.address);
    assert.deepEqual([local.signatures(), s.sends, primary.s.sends], [0, 0, 0]);
  });
}

for (const mode of ['local', 'second HD', 'remove', 'freeze']) {
  test('recovered HD account follows its current spending policy: ' + mode, async t => {
    const protectedAtRecovery = mode === 'remove' || mode === 'freeze';
    const prior = await session(t, 24);
    const local = await session(t, 25);
    const phrase = Mnemonic.fromEntropy(bytes(25, 16)).phrase;
    const unlock = () => guardianHdAccess({
      phrase, index: 0, crypto, current() {}, run: local.host.run,
      accounts: [0, 1].map(index => ({
        index, address: HDNodeWallet.fromPhrase(phrase, '', "m/44'/60'/0'/0/" + index).address,
      })),
    });
    const { s, panel, pair, request } = await onChain(prior, protectedAtRecovery && prior.accounts.get());
    const original = (await panel()).primary;
    let access = await unlock();
    const primary = await onChain(access);
    const rpc = (method, params) =>
      ((method === 'eth_call' ? params[0].to : params[0]) === access.primary.address ? primary.request : request)(method, params);
    s.installed = true;
    const details = await prepareGuardianRescue(pair, access.accounts.get());
    const openApp = () => guardianSession({
      ...access, current: () => true, request: rpc, vault: access.vault(local.journal),
    }, genesis, () => true);
    const app = await openApp();
    await app.save('rescue/' + original.address, { info: original, config, details });
    await app.save('rescue', original.address);
    Object.assign(s, {
      epoch: s.epoch + 1n, installed: protectedAtRecovery, commitment: details.nextCommitment,
      rotation: details.newRotation, approval: details.nextApproval, approvalRotation: details.approvalRotation,
    });
    let flow;
    t.after(() => flow?.close());
    async function click(label, values, op = 'action') {
      const page = flow.view();
      const index = page[op + 's'].findIndex(a => a.label === label);
      assert.notEqual(index, -1, page.title + ' missing ' + label);
      return flow.act({ rev: page.rev, op, index, values });
    }
    async function reopen() {
      if (flow) {
        flow.close();
        access = await unlock();
      }
      flow = await createGuardianFlow(access, local.journal, { request: rpc, genesis });
      await click('Recovery');
      await click('Recover or freeze an account');
      await click('Open saved recovery');
      const target = await click('Open recovered account');
      assert.equal(target.rows[0].value, original.address);
      return target;
    }
    const first = await reopen();
    assert.equal(first.badge, protectedAtRecovery ? 'Protected' : 'One spending key');
    if (mode === 'remove') {
      await click('Recovery');
      await click('Change guardian');
      await click('Choose Pali account');
      const timing = await click('Account 2', undefined, 'choice');
      assert.deepEqual(timing.fields.map(({ label, value }) => [label, value]), [
        ['Recovery delay in seconds', '60'], ['Execution window in seconds', '3600'],
      ]);
      await reopen();
    }
    if (mode === 'freeze') {
      s.freezeUntil = s.now + 604800n;
      const again = await reopen();
      assert.equal(again.badge, 'Frozen');
      assert.deepEqual(await flow.act({ rev: again.rev, op: 'compose', asset: 'SYS' }), again);
      assert.equal(again.rows.find(r => r.label === 'Frozen until').value,
        new Date(Number(s.freezeUntil) * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC'));
      assert.match(again.notice, /Both keys can remove or replace the guardian/);
      assert.ok(!again.actions.some(a => a.label === 'Send'));
      const frozen = await (await openApp()).open(original);
      await assert.rejects(frozen.prepare(transfer), /Guardian action unavailable/);
      await click('Recovery');
      assert.equal((await click('Replace guardian')).title, 'Choose a guardian');
      s.now = s.freezeUntil;
      const resumed = await reopen();
      assert.equal(resumed.badge, 'Protected');
      assert.ok(resumed.actions.some(a => a.label === 'Send'));
      const recovery = await click('Recovery');
      assert.equal(recovery.rows.find(r => r.label === 'Emergency freeze').value, 'Used');
      assert.ok(!recovery.actions.some(a => a.label === 'Replace guardian'));
      // Changing the fee also restores the freeze, but needs a full policy review.
      await click('Recovery rules');
      const edit = await click('Review protection', { delay: '0', fee: '0.000002' });
      assert.equal(edit.title, 'Update protection');
      assert.ok(edit.rows.some(r => r.label === 'Rearm freeze'));
      assert.ok(edit.actions.some(a => a.label === 'Sign as owner'));
      assert.deepEqual([local.signatures(), s.sends], [0, 0]);
      await reopen();
      await click('Recovery');
      const rearm = await click('Rearm freeze');
      assert.equal(rearm.title, 'Rearm freeze');
      assert.ok(rearm.rows.some(r => r.label === 'Rearm freeze'));
      assert.ok(rearm.rows.some(r => r.label === 'Recovery change' && r.value.includes('Cancels')));
      assert.ok(rearm.actions.some(a => a.label === 'Approve rearm as owner'));
      assert.deepEqual([local.signatures(), s.sends], [0, 0]);
      const epoch = s.epoch;
      const signed = await click('Approve rearm as owner');
      assert.equal(signed.rows.find(r => r.label === 'Action').value, 'Rearm freeze');
      assert.equal(s.sends, 0);
      assert.equal(s.freezeUntil, s.now);
      const approval = await click('Review as approver');
      assert.equal(approval.title, 'Rearm freeze');
      assert.match(approval.notice, /another 7-day freeze/);
      await click('Rearm and send');
      assert.deepEqual([local.signatures(), s.sends], [2, 1]);
      assert.equal(s.epoch, epoch + 1n);
      assert.equal(s.freezeUntil, 0n);
      assert.equal((await reopen()).badge, 'Protected');
      const armed = await click('Recovery');
      assert.equal(armed.rows.find(r => r.label === 'Emergency freeze').value, 'Once for 7 days');
      assert.ok(!armed.actions.some(a => a.label === 'Rearm freeze'));
      return;
    }
    const other = mode === 'second HD';
    if (protectedAtRecovery) {
      await click('Spending protection');
      await click('Turn off protection');
      await click('Review protection');
      await click('Sign as owner');
      await click('Review as approver');
    } else {
      await click('Protect spending');
      await click(other ? 'Account 2' : 'This account · separate key', undefined, 'choice');
      await click('Review protection', { delay: '0', fee: '0.000001' });
      await click('Confirm approval key');
    }
    await click('Sign and send');
    assert.equal(s.sends, 1);
    assert.equal(s.approval === ZeroHash, protectedAtRecovery);
    const saved = await reopen();
    assert.equal(saved.badge, protectedAtRecovery ? 'One spending key' : 'Protected');
    if (other) {
      const management = await click('Spending protection');
      assert.equal(management.rows.find(r => r.label === 'Approval key').value, 'Account 2');
      await flow.act({ op: 'back', rev: management.rev });
      const wrong = await (await openApp()).open(original);
      await assert.rejects(wrong.prepare(transfer), /opening does not match the installed role/);
    }
    await click('Send');
    const review = await click('Review payment', { recipient: transfer.action.target, amount: '0.000000000000000042' });
    assert.equal(review.title, 'Send');
    assert.equal(review.rows[0].value, original.address);
    if (protectedAtRecovery) {
      assert.ok(review.actions.some(a => a.label === 'Sign and send'));
      assert.deepEqual([local.signatures(), s.sends], [2, 1]);
      return;
    }
    await click('Sign as owner');
    assert.equal(s.sends, 1);
    assert.equal((await click('Review as approver')).title, 'Send');
    await click('Sign and send');
    assert.deepEqual([local.signatures(), s.sends], [4, 2]);
    assert.equal((await reopen()).badge, 'Protected');
  });
}

for (const choice of ['hd-1', 'paired']) {
  test('Guardian payer retains its own ' + choice + ' approval during recovery', async t => {
    const local = await session(t, 20), remote = await session(t, 21);
    const phrase = Mnemonic.fromEntropy(bytes(20, 16)).phrase;
    const unlock = () => guardianHdAccess({
      phrase, index: 0, crypto, run: local.host.run, current() {},
      accounts: [0, 1].map(index => ({
        index, address: HDNodeWallet.fromPhrase(phrase, '', "m/44'/60'/0'/0/" + index).address,
      })),
    });
    const access = await unlock();
    const { owner, fresh, original, contact, s, slots, request, screen, writes } =
      await recoverViews(t, 'owner', access);
    s.requireKey = false;
    slots.set(contact.address, { nonce: 1n, rotation: 0n, approvalRotation: 0n, commitment: commit(contact.initialOwner) });
    const key = choice === 'paired' ? remote.accounts.get() : access.accounts.get(choice);
    s.guardianApproval = commit(await key.guardianOpening('approver', 0n, 0n));
    const a = await screen(owner), c = await screen(fresh);
    await a.start();
    await a.click('Show account card');
    const card = a.page().codes;
    await c.read(card);
    await prepareLocal(c);
    await c.click('Save and share proposal');
    const open = wallet => createGuardianFlow(wallet, local.journal, { request, genesis });
    let flow = await open(access);
    t.after(() => flow.close());
    async function click(label, op = 'action') {
      const { rev, title, ...page } = flow.view();
      const index = page[op + 's'].findIndex(item => item.label === label);
      assert.notEqual(index, -1, title + ' missing ' + label);
      return flow.act({ rev, op, index });
    }
    async function scan(label, frames) {
      const { rev } = await click(label);
      for (const part of frames) assert.equal((await flow.act({ rev, op: 'scan', part })).error, undefined);
    }
    await click('Spending protection');
    const chooser = await click('Choose approval key');
    assert.ok(!chooser.fields?.length);
    assert.deepEqual(chooser.choices.map(p => p.selected), [false, false]);
    if (choice === 'paired') {
      const device = await screen(remote);
      const peer = await device.app.open({ address: contact.address, initCodeHash: contact.initCodeHash });
      await scan('Scan approval card', (await peer.showCard('approver')).frames);
      await click('Use this key');
    } else await click('Account 2', 'choice');
    flow.close();
    flow = await open(await unlock());
    const row = (page, name) => page.rows.find(r => r.label === name).value;
    const approvals = await click('Spending protection');
    assert.equal(row(approvals, 'Approval key'), choice === 'paired' ? 'Another device' : 'Account 2');
    await flow.act({ op: 'back', rev: approvals.rev });
    await click('Recovery');
    await click('Recover or freeze an account');
    for (const [action, title] of [
      ['Review freeze', 'Freeze account'], ['Review recovery request', 'Start recovery'], ['Review completion', 'Complete recovery'],
    ]) {
      if (action === 'Review completion') Object.assign(s, {
        ready: s.now, current: (await c.app.read('rescue/' + original.address)).details,
      });
      await scan('Scan recovery card', action === 'Review freeze' ? card : c.page().codes);
      const review = await click(action);
      assert.equal(review.title, title);
      assert.equal(row(review, 'Account'), contact.address);
      assert.equal(row(review, 'Account in recovery'), original.address);
      assert.ok(review.actions.some(a => a.label === 'Sign as owner'));
      await flow.act({ rev: review.rev, op: 'back' });
      await flow.act({ rev: flow.view().rev, op: 'back' });
    }
    assert.deepEqual([local.signatures(), remote.signatures(), writes.length], [0, 0, 0]);
  });
}

test('in-window recovery approval uses just the selected surviving key and retries only the original decision', async t => {
  const { owner, surviving, original, slots, s, request } = await recoverViews(t, 'approver');
  Object.assign(s, {
    requireKey: true, delay: 60n, singleFee: 7000000000n,
    current: rescueDetails, ready: s.now, queuedHash: bytes(79), readyAt: s.now + 60n,
  });
  const before = { commitment: commit(original.initialOwner), nonce: 1n, rotation: 0n, approvalRotation: 0n };
  const pending = { ...s }, sent = [];
  slots.set(original.address, { ...before });
  const app = wallet => guardianSession({
    ...wallet.connected,
    async request(method, params) {
      const id = await request(method, params);
      if (method === 'eth_sendRawTransaction') {
        const tx = decodeFrameTransaction(params[0]);
        sent.push(params[0]);
        s.accepted = id;
        s.raw = params[0];
        s.transactions = [id];
        s.receipt = {
          type: '0x6', status: '0x1', transactionHash: id, transactionIndex: '0x0',
          from: original.address, payer: original.address, blockHash: block, blockNumber: header.number,
          frameReceipts: tx.frames.map(() => ({ status: '0x1' })),
        };
      }
      return id;
    },
  }, genesis, () => true);
  async function prepare(wallet, role) {
    const target = await (await app(wallet)).open(original);
    const live = target.state.recoveryState;
    const permission = await target.recovery.prepare('approve', live.details, role);
    const plan = await target.prepare({}, permission);
    assert.equal(plan.summary.approve, true);
    assert.equal(plan.summary.authorization, role);
    assert.equal(plan.summary.proposal, live.proposal);
    assert.equal(plan.summary.maximumFee, String(s.singleFee));
    await assert.rejects(plan.share());
    return plan;
  }
  const first = await prepare(owner, 'owner');
  s.now = s.ready + config.window;
  await assert.rejects(first.authorize());
  assert.equal(owner.signatures(), 0);
  s.now = s.ready;
  const second = await prepare(surviving, 'approver');
  const { id, lookup } = await second.authorize();
  assert.equal((await lookup(id)).result.intent.actions[0].authorization, 'approver');
  assert.equal(slots.get(original.address).rotation, rescueDetails.newRotation);
  assert.equal(slots.get(original.address).commitment, rescueDetails.nextCommitment);
  assert.equal(s.approval, rescueDetails.nextApproval);
  assert.equal(s.queuedHash, ZeroHash);
  const reopened = await session(t, 14, surviving.records);
  const fresh = await app(reopened);
  const receipt = await fresh.read('decisionReceipt');
  assert.equal(receipt.id, id);
  assert.equal(receipt.address, original.address);
  slots.set(original.address, before);
  Object.assign(s, pending, { receipt: null });
  const review = await fresh.open(receipt);
  s.current = { ...rescueDetails, salt: bytes(53) };
  await assert.rejects(review.retry(id));
  s.current = rescueDetails;
  await review.retry(id);
  assert.deepEqual(sent, [s.raw, s.raw]);
  assert.equal(surviving.signatures(), 1);
  assert.equal(reopened.signatures(), 0);
});

test('retirement resumes the exact owner grant and requires a separately reviewed approval device', async t => {
  const owner = await session(t), approver = await session(t, 2);
  const { panel, s } = await onChain(owner, approver.accounts.get(), 60n);
  Object.assign(s, {
    installed: true, requireKey: false,
    current: rescueDetails, ready: s.now + config.delay,
  });
  const a = await panel(), b = await panel(approver.connected);
  const local = await a.open(a.primary, undefined, 'paired');
  const remote = await b.open({ address: a.primary.address, initCodeHash: a.primary.initCodeHash });
  async function scan(begin, codes) {
    let record;
    const reader = begin(result => { record = result; });
    for (const code of codes) await reader.push(code);
    return record;
  }
  await local.rememberPair(await scan(local.scanPair, (await remote.showCard('approver')).frames));
  const first = await local.prepare({}, await local.recovery.prepare('retire', s.current));
  assert.equal(first.summary.authorization, 'dual');
  assert.equal(first.summary.approve, false);
  assert.equal(first.summary.module, local.state.guardian.recovery);
  const originalGrant = await (await first.authorize()).share();
  const reopened = await panel((await session(t, 1, owner.records)).connected);
  const same = await reopened.open(reopened.primary, undefined, 'paired');
  s.ready--;
  await assert.rejects(same.resumeGrant());
  s.ready++;
  const saved = await same.resumeGrant();
  const codes = await saved.share();
  assert.deepEqual(codes, originalGrant);
  const read = permission => scan(done => remote.scanTransfer('plan', done, permission), codes);
  await assert.rejects(read(), /permission/);
  await assert.rejects(remote.recovery.prepare('approve', s.current, 'approver'));
  s.ready++;
  await assert.rejects(read(await remote.recovery.prepare('retire', s.current)));
  s.ready--;
  const permission = await remote.recovery.prepare('retire', remote.state.recoveryState.details);
  const card = await read(permission);
  const changed = JSON.parse(card.value);
  changed.action.details.salt = bytes(53);
  await assert.rejects(remote.importTransfer({ ...card, value: JSON.stringify(changed) }, permission), /decision no longer available/);
  const second = await remote.importTransfer(card, permission);
  for (const key of ['signingHash', 'module', 'epoch', 'proposal', 'opensAt', 'approve', 'nextCommitment', 'nextApproval'])
    assert.equal(second.summary[key], first.summary[key]);
  assert.equal(approver.signatures(), 0);
  assert.equal(s.sends, 0);
  const { id, lookup } = await second.authorize(card.grant);
  assert.equal(s.installed, false);
  assert.equal((await lookup(id)).result.intent.actions[0].approve, false);
  assert.equal(s.sends, 1);
  assert.equal(approver.signatures(), 1);
  assert.equal(owner.signatures(), 1);
});

test('a regular owner can reject a named request immediately, without an approval key', async t => {
  const { owner, original, slots, s, request, writes } = await recoverViews(t);
  slots.set(original.address, { commitment: commit(original.initialOwner), nonce: 1n, rotation: 0n, approvalRotation: 0n });
  Object.assign(s, {
    current: { ...rescueDetails, nextApproval: ZeroHash, approvalRotation: 0n }, ready: s.now + config.delay,
  });
  const local = await (await guardianSession({ ...owner.connected, request }, genesis, () => true)).open();
  await assert.rejects(local.recovery.prepare('retire'));
  const first = await local.prepare({}, await local.recovery.prepare('retire', s.current));
  assert.equal(first.summary.authorization, 'owner');
  assert.equal(first.summary.proposal, local.state.recoveryState.proposal);
  assert.equal(first.summary.approve, false);
  await assert.rejects(first.share());
  await first.authorize();
  assert.equal(s.installed, false);
  assert.deepEqual(writes, [guardianAccount.getFunction('decideRecovery').selector]);
});

test('emergency freeze is separate, cancels the queue once and stays spent at expiry', async t => {
  const { owner, guardian, s, screen, writes } = await recoverViews(t, 'owner');
  Object.assign(s, { delay: 60n, queuedHash: bytes(43), readyAt: s.now + 60n });
  const a = await screen(owner), b = await screen(guardian);
  await a.start();
  await a.click('Show account card');
  const card = a.page().codes;
  await b.read(card);
  await b.click('Review freeze');
  const freeze = b.prepared();
  assert.equal(freeze.summary.cancelledQueuedHash, s.queuedHash);
  await freeze.authorize();
  assert.deepEqual(writes, [call('freeze(uint256)')]);
  assert.equal(s.queuedHash, ZeroHash);
  assert.equal(s.ready, 0n);
  for (const now of [s.freezeUntil - 1n, s.freezeUntil]) {
    s.now = now;
    await b.read(card);
    assert.ok(!b.page().actions.some(x => x.label === 'Review freeze'));
    assert.equal(b.page().rows.find(x => x.label === 'Spending').value, now < s.freezeUntil ? 'Frozen' : 'Active');
  }
  assert.equal(owner.signatures(), 0);
  assert.equal(guardian.signatures(), 1);
});

test('local recovery keeps the other HD approval account after installation and reopen', async t => {
  const { owner, guardian, fresh, original, screen, s, request, writes } = await recoverViews(t, 'owner');
  const phrase = Mnemonic.fromEntropy(bytes(13, 16)).phrase;
  const unlock = (indices = [0, 1]) => guardianHdAccess({
    phrase, index: 0, crypto, current() {}, run: fresh.host.run,
    accounts: indices.map(index => ({
      index, address: HDNodeWallet.fromPhrase(phrase, '', "m/44'/60'/0'/0/" + index).address,
    })),
  });
  let access = await unlock();
  const primary = await onChain(access);
  const rpc = (method, params) =>
    ((method === 'eth_call' ? params[0].to : params[0]) === access.primary.address ? primary.request : request)(method, params);
  const open = () => createGuardianFlow(access, fresh.journal, { request: rpc, genesis });
  let flow = await open();
  t.after(() => flow.close());
  function click(label, op = 'action') {
    const page = flow.view();
    const index = page[op + 's'].findIndex(a => a.label === label);
    assert.notEqual(index, -1, page.title + ' missing ' + label);
    return flow.act({ rev: page.rev, op, index });
  }
  const a = await screen(owner), g = await screen(guardian);
  await a.start();
  await a.click('Show account card');
  await click('Recovery');
  await click('Recover or freeze an account');
  const { rev } = await click('Scan recovery card');
  for (const part of a.page().codes) await flow.act({ rev, op: 'scan', part });
  await click('Prepare replacement keys');
  await click('In this wallet');
  const second = await access.accounts.describe('hd-1');
  const review = await click(second.label, 'choice');
  assert.ok(!review.scan && !review.display);
  assert.equal(review.rows.find(r => r.label === 'Approval account').value, second.address);
  const proposal = (await click('Save and share proposal')).display.frames;
  assert.deepEqual([fresh.signatures(), writes.length], [2, 0]);
  flow.close();
  const pending = new Map(fresh.records);
  access = await unlock([0]);
  flow = await open();
  await click('Recovery');
  await click('Recover or freeze an account');
  const missing = await click('Open saved recovery');
  assert.match(missing.notice, /wallet with the new approval account/);
  assert.ok(!missing.actions.some(a => a.label === 'Save and share proposal'));
  assert.deepEqual(fresh.records, pending);
  assert.deepEqual([fresh.signatures(), writes.length], [2, 0]);
  flow.close();
  await g.read(proposal);
  await g.click('Review recovery request');
  await g.prepared().authorize();
  s.now = s.ready;
  await a.read(proposal);
  await a.click('Review and recover');
  await a.prepared().authorize();
  async function reopen(indices) {
    access = await unlock(indices);
    flow = await open();
    for (const item of ['Recovery', 'Recover or freeze an account', 'Open saved recovery', 'Open recovered account'])
      await click(item);
    return click('Spending protection');
  }
  const partial = await reopen([0]);
  assert.equal(partial.rows.find(r => r.label === 'Account').value, original.address);
  assert.equal(partial.rows.find(r => r.label === 'Approval key').value, 'Choose the enrolled account');
  assert.deepEqual((await click('Choose approval key')).choices.map(p => p.selected), [false]);
  flow.close();
  const management = await reopen();
  assert.equal(management.rows.find(r => r.label === 'Account').value, original.address);
  assert.equal(management.rows.find(r => r.label === 'Approval key').value, second.label);
  const choices = (await click('Choose approval key')).choices;
  assert.deepEqual(choices.filter(p => p.selected).map(p => p.detail), [second.address]);
  const restored = await guardianSession({
    ...access, current: () => true, request: rpc, vault: access.vault(fresh.journal),
  }, genesis, () => true);
  assert.equal(await restored.read('approval/' + original.address), 'hd-1');
  assert.equal((await restored.read('rescue/' + original.address)).approval, undefined);
  assert.deepEqual([fresh.signatures(), writes.length], [2, 2]);
});

test('split recovery proves the remote approval key before sharing and reconnects only after installation', async t => {
  const { owner, fresh, original, s, screen, guardian, contact, request, writes } = await recoverViews(t, 'owner');
  const phone = await session(t, 16);
  const phrase = Mnemonic.fromEntropy(bytes(16, 16)).phrase;
  const unlock = () => guardianHdAccess({
    phrase, index: 0, crypto, current() {}, run: phone.host.run,
    accounts: [{ index: 0, address: HDNodeWallet.fromPhrase(phrase).address }],
  });
  const access = await unlock();
  const a = await screen(owner), b = await screen(fresh);
  const c = await screen({ connected: { ...access, current: () => true, vault: access.vault(phone.journal) } });
  const prior = { address: contact.address, initCodeHash: contact.initCodeHash };
  await c.app.save('companion', prior);
  await a.start();
  await a.click('Show account card');
  await b.read(a.page().codes);
  await b.click('Prepare replacement keys');
  assert.equal(b.page().title, 'Choose approval key');
  await b.click('On another device');
  const invitation = b.page().display.frames;
  assert.ok(invitation.length > 1 && invitation.every(p => p.startsWith('PG1:receive:') && p.length <= 920));
  await c.read([...invitation].reverse());
  assert.equal(b.page().rows[0].value, c.page().rows[0].value);
  const digest = c.page().rows.find(r => r.label === 'Proposal').value;
  assert.equal(phone.signatures(), 0);
  await c.click('Confirm approval key');
  const reply = c.page().display.frames;
  assert.ok(reply.length > 1 && reply.every(p => p.startsWith('PG1:received:') && p.length <= 920));
  assert.deepEqual([fresh.signatures(), phone.signatures()], [0, 1]);
  assert.deepEqual(await c.app.read('companion'), prior);
  await b.click('Scan confirmation');
  await b.feed([...reply].reverse());
  assert.equal(b.page().rows.find(r => r.label === 'Proposal').value, digest);
  assert.equal(await b.app.read('rescue'), undefined);
  assert.equal(await b.app.read('approval/' + original.address), undefined);
  await b.click('Save and share proposal');
  const proposal = b.page().codes;
  const { approval: pending, details: d } = await b.app.read('rescue/' + original.address);
  assert.equal(pending.proposal, digest);
  const approval = await access.accounts.get().guardianOpening('approver', 0n, d.approvalRotation);
  const local = await fresh.accounts.get().guardianOpening('approver', 0n, d.approvalRotation);
  const receiver = await fresh.accounts.get().guardianOpening('owner', 0n, d.newRotation);
  assert.equal(ownerCommitment(5757n, d.approvalRotation, approval.salt, approval.publicKey), d.nextApproval);
  assert.notEqual(approval.publicKey, local.publicKey);
  assert.deepEqual(pending.pair.value.current, approval);
  qrFields(proposal, receiver, approval);
  for (const codes of [invitation, reply]) {
    const raw = Buffer.from(codes.map(p => p.split(':').at(-1)).join(''), 'base64');
    for (const key of [approval, receiver]) {
      assert.equal(raw.includes(getBytes(key.publicKey)), false);
      assert.equal(raw.includes(getBytes(key.salt)), false);
    }
  }
  assert.deepEqual([fresh.signatures(), phone.signatures(), writes.length], [1, 1, 0]);
  const reconnect = await session(t, 16, new Map(phone.records));
  const open = key => createGuardianFlow(key, phone.journal, { request, genesis });
  let flow = await open(access);
  t.after(() => flow.close());
  async function click(label) {
    const { rev, title, actions } = flow.view();
    const index = actions.findIndex(a => a.label === label);
    assert.notEqual(index, -1, title + ' missing ' + label);
    const page = await flow.act({ rev, op: 'action', index });
    assert.equal(page.error, undefined);
    return page;
  }
  await click('Approve for another account');
  const waiting = await click('Check recovered account');
  assert.equal(waiting.title, 'Recovery not confirmed');
  assert.deepEqual(waiting.actions.map(a => a.label), ['Check again']);
  assert.deepEqual(await c.app.read('companion'), prior);
  const reloaded = await screen(await session(t, 13, fresh.records));
  await reloaded.reopen();
  assert.ok(reloaded.page().actions.some(a => a.label === 'Save and share proposal'));
  assert.equal(await reloaded.app.read('approval/' + original.address), undefined);
  const g = await screen(guardian);
  await g.read(proposal);
  await g.click('Review recovery request');
  assert.equal(g.prepared().summary.proposal, digest);
  await g.prepared().authorize();
  s.now = s.ready;
  await a.read(proposal);
  await a.click('Review and recover');
  await a.prepared().authorize();
  await reloaded.reopen();
  await reloaded.click('Open recovered account');
  assert.equal(reloaded.activated().address, original.address);
  assert.equal(await reloaded.app.read('approval/' + original.address), 'paired');
  assert.deepEqual(await reloaded.app.read('pair/' + original.address), pending.pair);
  assert.equal((await reloaded.app.read('rescue/' + original.address)).approval, undefined);
  assert.equal((await click('Check again')).title, 'Connect recovered account');
  assert.deepEqual(await c.app.read('companion'), prior);
  // A different approval key at the same rotation invalidates the reviewed recovery.
  s.approval = ownerCommitment(5757n, d.approvalRotation, local.salt, local.publicKey);
  assert.equal((await click('Use this account')).title, 'Approval device');
  assert.deepEqual(await c.app.read('companion'), prior);
  s.approval = d.nextApproval;
  await click('Check recovered account');
  assert.equal((await click('Use this account')).title, 'Approvals');
  assert.equal(await c.app.read('receiving-companion'), null);
  flow.close();
  flow = await open(await unlock());
  const saved = await click('Approve for another account');
  assert.equal(saved.rows.find(r => r.label === 'Saved owner').value, original.address);
  const approvals = await click('Continue with saved owner');
  assert.ok(approvals.actions.some(a => a.label === 'Scan request'));
  const card = await click('Show approval card');
  assert.equal(card.rows.find(r => r.label === 'Owner account').value, original.address);
  assert.equal(card.rows.find(r => r.label === 'Key commitment').value, d.nextApproval);

  // A new owner invitation can also reconnect the device after recovery.
  flow.close();
  const again = await unlock();
  const alternate = await guardianSession({
    ...again, current: () => true, request, vault: again.vault(reconnect.journal),
  }, genesis, () => true);
  flow = await createGuardianFlow(again, reconnect.journal, { request, genesis });
  async function pairWith(peer) {
    await click('Approve for another account');
    const { rev } = await click('Scan owner invitation');
    for (const part of (await peer.showCard('owner')).frames) await flow.act({ rev, op: 'scan', part });
    await click('Use this account');
    await flow.act({ rev: flow.view().rev, op: 'back' });
  }
  const savedSetup = await alternate.read('receiving-companion');
  assert.equal(savedSetup.proposal, digest);
  await pairWith(await g.app.open());
  assert.deepEqual(await alternate.read('receiving-companion'), savedSetup);
  const recovered = await reloaded.app.open(reloaded.activated());
  const installed = s.approval;
  s.approval = ownerCommitment(5757n, d.approvalRotation, local.salt, local.publicKey);
  await pairWith(recovered);
  assert.deepEqual(await alternate.read('receiving-companion'), savedSetup);
  s.approval = installed;
  await pairWith(recovered);
  assert.equal(await alternate.read('receiving-companion'), null);
  assert.equal((await alternate.read('companion')).address, original.address);
  assert.deepEqual([fresh.signatures(), phone.signatures(), writes.length], [1, 1, 2]);
});

test('split recovery rejects a reply from another invitation, changed policy, or closed scanner', async t => {
  const { owner, fresh, s, screen, writes } = await recoverViews(t, 'owner');
  const phone = await session(t, 16);
  const a = await screen(owner), b = await screen(fresh), c = await screen(phone);
  await a.start();
  await a.click('Show account card');
  async function begin() {
    await b.read(a.page().codes);
    await b.click('Prepare replacement keys');
    await b.click('On another device');
    const codes = b.page().display.frames;
    await b.click('Scan confirmation');
    return codes;
  }
  const first = await begin();
  await c.read(first);
  await c.click('Confirm approval key');
  const reply = c.page().display.frames;
  await c.read(await begin());
  await assert.rejects(b.feed(reply));
  await c.click('Confirm approval key');
  assert.equal(c.page().title, 'Replace pending approval?');
  s.requireKey = false;
  await assert.rejects(c.click('Replace and confirm'), /changed/);
  s.requireKey = true;
  await c.click('Replace and confirm');
  const freshReply = c.page().display.frames;
  s.epoch++;
  await assert.rejects(b.feed(freshReply), /changed/);
  s.epoch--;
  b.app.receiving.close();
  await assert.rejects(b.feed(freshReply), /changed/);
  assert.equal(await b.app.read('rescue'), undefined);
  assert.deepEqual([fresh.signatures(), writes.length], [0, 0]);
});

test('a receiving wallet checks both replacement keys locally before saving or sharing', async t => {
  const { owner, fresh, s, screen, original, writes } = await recoverViews(t, 'owner');
  const sender = await screen(owner);
  await sender.start();
  await sender.click('Show account card');
  const phrase = Mnemonic.fromEntropy(bytes(17, 16)).phrase;
  const slots = new Map();
  const access = await guardianHdAccess({
    phrase, index: 0, crypto, run: fresh.host.run, current() {}, slotsFor: await enrollHd(phrase, slots),
    accounts: [{ index: 0, address: HDNodeWallet.fromPhrase(phrase).address }],
  });
  t.after(access.close);
  const before = new Map(slots);
  const proofs = [];
  const recipient = await screen({ ...fresh, connected: {
    ...access, current: () => true, vault: access.vault(fresh.journal),
    async verify(digest, witness) {
      assert.equal(getBytes(witness).length, 48 + 5777);
      assert.equal(dataSlice(witness, 48, 49), '0xff');
      assert.equal(await access.verify(digest, witness), true);
      proofs.push({ digest, witness });
      return proofs.length !== 2;
    },
  } });
  await recipient.read(sender.page().codes);
  await prepareLocal(recipient);
  assert.equal(fresh.signatures(), 0);
  await assert.rejects(recipient.click('Save and share proposal'), /replacement key/i);
  assert.equal(await recipient.app.read('rescue/' + original.address), undefined);
  assert.equal(recipient.page().codes, undefined);
  assert.notEqual(proofs[0].digest, proofs[1].digest);
  assert.notEqual(dataSlice(proofs[0].witness, 0, 48), dataSlice(proofs[1].witness, 0, 48));
  s.epoch++;
  await assert.rejects(recipient.click('Save and share proposal'), /changed/);
  assert.equal(proofs.length, 2);
  s.epoch--;
  s.requireKey = false;
  await assert.rejects(recipient.click('Save and share proposal'), /changed/);
  assert.equal(proofs.length, 2);
  s.requireKey = true;
  await recipient.click('Save and share proposal');
  assert.notEqual(proofs[2].digest, proofs[0].digest);
  const { codes } = recipient.page();
  assert.equal(codes.length, 1);
  const saved = await recipient.app.read('rescue/' + original.address);
  assert.deepEqual(codes, encodeGuardianRescue(recipient.app.base, saved.info, saved.config, saved.details));
  const ownerKey = await access.accounts.get().guardianOpening('owner', 0n, saved.details.newRotation);
  const approvalKey = await access.accounts.get().guardianOpening('approver', 0n, saved.details.approvalRotation);
  qrFields(codes, ownerKey, approvalKey);
  assert.deepEqual([ownerKey.nextSignatureBytes, approvalKey.nextSignatureBytes], [548, 548]);
  assert.deepEqual(slots, before);
  assert.deepEqual(writes, []);
});

test('guardian saves a verified account card and reopens it without the owner or a proposal', async t => {
  const { owner, guardian, fresh, surviving, original, contact, s, writes, screen } = await recoverViews(t, 'approver');
  const a = await screen(owner), b = await screen(guardian), c = await screen(fresh);
  await a.start();
  await a.click('Show account card');
  const card = a.page().codes;
  await b.read(card);
  assert.equal(await b.app.read('rescue'), undefined);
  s.epoch++;
  await assert.rejects(b.click('Save account card'), /no longer active/);
  assert.equal(await b.app.read('rescue'), undefined);
  s.epoch--;
  await b.read(card);
  await b.click('Save account card');
  const key = 'rescue/' + original.address;
  const saved = await b.app.read(key);
  assert.equal(saved.config.guardian, contact.address);
  assert.equal(saved.details, undefined);
  assert.deepEqual(Object.keys(saved.info.initialOwner), ['publicKey', 'salt']);
  assert.ok(!JSON.stringify([...guardian.records]).includes(original.address));
  s.freezeUntil = s.now + 604800n;
  const ownerOnly = await screen(owner);
  await ownerOnly.start();
  await ownerOnly.click('Show account card');
  assert.deepEqual(ownerOnly.page().codes, card);
  owner.accounts.close();
  owner.primary.close();

  const noRecords = await screen(await session(t, 12));
  await noRecords.start();
  assert.ok(!noRecords.page().actions.some(x => x.label === 'Open saved recovery'));
  const again = await session(t, 12, guardian.records);
  const restored = await screen(again);
  await restored.start();
  await restored.click('Open saved recovery');
  await restored.click('Show account card');
  assert.deepEqual(restored.page().codes, card);
  await c.read(restored.page().codes);
  assert.ok(!c.page().actions.some(x => x.label === 'Save account card'));
  await prepareLocal(c);
  await c.click('Save and share proposal');
  await restored.read(c.page().codes);
  await restored.click('Save proposal');
  const proposal = await restored.app.read(key);
  assert.ok(proposal.details);
  s.current = proposal.details;
  s.ready = s.now + config.delay;
  const approver = await screen(surviving);
  await approver.read(c.page().codes);
  assert.ok(!approver.page().actions.some(x => ['Review and recover', 'Use approval key'].includes(x.label)));
  s.now = s.ready;
  await approver.click('Refresh');
  await approver.click('Use approval key');
  assert.equal(approver.prepared().summary.role, 'approver');
  await restored.read(card);
  await restored.click('Save account card');
  assert.deepEqual(await restored.app.read(key), proposal);
  await restored.reopen();
  await restored.click('Show account card');
  assert.deepEqual(restored.page().codes, card);
  s.freezeUntil = 0n;
  s.installed = false;
  await assert.rejects(restored.reopen(), /no longer active/);
  assert.deepEqual([owner, guardian, again, fresh, surviving].map(x => x.signatures()), [0, 0, 0, 2, 0]);
  assert.deepEqual(writes, []);
});

test('a second local proposal needs confirmation and cannot replace an active on-chain request', async t => {
  const { owner, guardian, fresh, original, s, screen, writes } = await recoverViews(t, 'owner');
  const a = await screen(owner), b = await screen(guardian), c = await screen(fresh);
  await a.start();
  await a.click('Show account card');
  const card = a.page().codes;
  const draft = async () => {
    await c.read(card);
    await prepareLocal(c);
    await c.click('Save and share proposal');
  };
  await draft();
  const first = c.page().codes;
  const key = 'rescue/' + original.address;
  const saved = await c.app.read(key);
  await b.read(first);
  const approved = b.page().rows.find(r => r.label === 'Proposal').value;
  await b.click('Save proposal');
  await c.reopen();
  await c.click('Save and share proposal');
  assert.deepEqual(c.page().codes, first);
  await draft();
  assert.equal(c.page().title, 'Replace saved proposal?');
  assert.deepEqual(await c.app.read(key), saved);
  await c.page().back();
  await c.click('Continue on another device');
  if (c.page().title === 'Choose an action') await c.click('Start recovery');
  assert.equal(c.page().title, 'Replace saved proposal?');
  assert.deepEqual(await c.app.read(key), saved);
  await c.page().back();
  await c.click('Save and share proposal');
  await c.click('Replace saved proposal');
  const next = c.page().codes;
  assert.notDeepEqual(next, first);
  await b.read(next);
  await b.click('Save proposal');
  assert.equal(b.page().title, 'Replace saved proposal?');
  await b.page().back();
  Object.assign(s, { ready: s.now, current: saved.details });
  await b.read(next);
  assert.ok(!b.page().actions.some(x => ['Review recovery request', 'Save proposal'].includes(x.label)));
  const publicCard = ({ info, config, details }) => ({ info, config, details });
  assert.ok(saved.approval);
  assert.deepEqual(await b.app.read(key), publicCard(saved));
  await b.click('Review current request');
  assert.equal(b.page().rows.find(r => r.label === 'Proposal').value, approved);
  assert.ok(!b.page().actions.some(x => x.label === 'Review completion'));
  s.now = s.ready + config.window;
  await b.read(next);
  await b.click('Save proposal');
  await b.click('Replace saved proposal');
  assert.deepEqual(await b.app.read(key), publicCard(await c.app.read(key)));
  assert.deepEqual([guardian.signatures(), fresh.signatures(), writes.length], [0, 6, 0]);
});

test('changing the recovery shortcut preserves proposals by address', async t => {
  const { owner, guardian, fresh, original, screen } = await recoverViews(t);
  const a = await screen(owner), b = await screen(guardian), c = await screen(fresh);
  await a.start();
  await a.click('Show account card');
  await c.read(a.page().codes);
  await prepareLocal(c);
  await c.click('Save and share proposal');
  const other = { info: user, config, details: { ...rescueDetails, newRotation: 2n, approvalRotation: 2n } };
  await b.app.save('rescue/' + user.address, other);
  await b.app.save('rescue', user.address);
  await b.read(c.page().codes);
  await b.click('Save proposal');
  assert.equal(b.page().title, 'Replace saved proposal?');
  assert.equal(await b.app.read('rescue'), user.address);
  assert.equal(await b.app.read('rescue/' + original.address), undefined);
  await b.click('Replace saved proposal');
  assert.equal(await b.app.read('rescue'), original.address);
  assert.deepEqual(await b.app.read('rescue/' + user.address), other);
  await b.app.save('rescue', user.address);
  await b.start();
  await b.click('Find by address');
  await b.click('Check address', { address: original.address });
  await b.click('Open saved proposal');
  assert.ok(b.page().actions.some(a => a.label === 'Review recovery request'));
});

test('recover by address reconstructs the original public card after rotation or falls back to a scan', async t => {
  const { owner, fresh, original, s, slots, screen, request, writes } = await recoverViews(t, null);
  const a = await screen(owner);
  await a.start();
  await a.click('Show account card');
  const expected = a.page().codes;
  const { address, initialOwner: { salt, publicKey }, userSalt } = original;
  const birth = prepareNativeAccountDeployment(pins, userSalt, original.initialOwner, 5757n);
  const next = bytes(8);
  const f = (mode, flags, target, data) =>
    ({ mode, flags, target, data, executionGas: 200000n, stateGas: 0n, value: 0n });
  // Synthetic public history. The reader never requests a signature.
  const tx = {
    nonce: 0n, chainId: 5757n, sender: address, ...fees, frames: [
      f(3, 0, PRIVATE_SHRINCS_VERIFIER, concat([sha256(publicKey), ZeroHash, publicKey, bytes(0, 548)])),
      f(0, 0, birth.factory, birth.data),
      f(1, 3, null, concat([salt, publicKey, next])),
      f(2, 0, null, concat([call('rotateCommitment(bytes32)'), next])),
      f(2, 0, bytes(7, 20), '0x'),
    ],
  };
  slots.set(address, { rotation: 3n, commitment: next, nonce: 4n, approvalRotation: 0n });
  owner.accounts.close();
  owner.primary.close();
  let raw = encodeFrameTransaction(tx);
  const found = { hash: frameTransactionId(tx), blockHash: bytes(3), blockNumber: '0x2', transactionIndex: '0x0' };
  let index = found;
  const history = [];
  function historical(method, params) {
    if (method === 'eth_getTransactionBySenderAndNonce') { history.push(params); return index; }
    if (method === 'eth_getRawTransactionByBlockNumberAndIndex') { history.push(params); return raw; }
    return request(method, params);
  }
  const app = await guardianSession({ ...fresh.connected, request: historical }, genesis, () => true);
  const lookup = () => app.lookupRecovery(address);
  const card = await lookup();
  assert.deepEqual(history, [[address, '0x0'], ['0x2', '0x0']]);
  assert.deepEqual(encodeGuardianRescue(app.base, card.info, card.config), expected);
  assert.equal(await app.read('rescue'), undefined);
  for (index of [null, { ...found, blockHash: null }, { ...found, hash: bytes(9) }])
    await assert.rejects(lookup(), /Scan its recovery card/);
  index = found;
  // A new vault knows its restored seed and the old address, but has no proposal.
  const restored = await session(t, 13);
  const page = await screen(restored, historical);
  async function find(view = page) {
    await view.start();
    await view.click('Find by address');
    await view.click('Check address', { address: address.toLowerCase() });
  }
  const active = slots.get(address);
  const key = await restored.accounts.get().guardianOpening('owner', 0n, active.rotation);
  const current = ownerCommitment(5757n, active.rotation, key.salt, key.publicKey);
  s.installed = false;
  await find();
  assert.ok(!page.page().actions.some(a => ['Open recovered account', 'Prepare replacement keys'].includes(a.label)));
  active.commitment = current;
  await find();
  active.commitment = next;
  await assert.rejects(page.click('Open recovered account'), /changed/);
  assert.equal(page.activated(), undefined);
  assert.equal(await page.app.read('rescue'), undefined);
  active.commitment = current;
  await page.click('Open recovered account');
  assert.equal(page.activated().initCodeHash, original.initCodeHash);
  await page.reopen();
  await page.click('Open recovered account');
  index = null;
  await page.app.save('rescue', bytes(66, 20));
  await find();
  await page.click('Open recovered account');
  assert.equal(page.activated().address, address);
  const fallback = await screen(await session(t, 13), historical);
  await find(fallback);
  assert.equal(fallback.page().title, 'Could not verify account');
  await fallback.read(expected);
  await fallback.click('Open recovered account');
  assert.equal(fallback.activated().address, address);
  s.installed = true;
  s.approval = bytes(91);
  await find();
  await page.click('Open recovered account');
  assert.equal((await page.app.open(page.activated())).state.guardian.approvalCommitment, s.approval);
  assert.equal(restored.signatures(), 0);
  index = found;
  // The current owner can also be selected as the guardian after recovery.
  const payer = await session(t, 12);
  const both = await screen(payer, historical);
  const recovered = await payer.accounts.get().guardianOpening('owner', 0n, active.rotation);
  active.commitment = ownerCommitment(5757n, active.rotation, recovered.salt, recovered.publicKey);
  await both.app.save('rescue', user.address);
  await find(both);
  assert.ok(both.page().actions.some(a => a.label === 'Review freeze'));
  assert.ok(!both.page().actions.some(a => a.label === 'Prepare replacement keys'));
  await both.click('Open recovered account');
  assert.equal(both.activated().address, address);
  assert.equal(await both.app.read('rescue'), user.address);
  await both.read(expected);
  await both.click('Review freeze');
  assert.equal(both.prepared().summary.sender, both.app.primary.address);
  await both.read(expected);
  active.commitment = next;
  await assert.rejects(both.click('Open recovered account'), /changed/);
  assert.equal(payer.signatures(), 0);
  raw = null;
  await assert.rejects(lookup(), /Scan its recovery card/);
  tx.frames[2].data = concat([bytes(2), publicKey, next]);
  index.hash = frameTransactionId(tx);
  raw = encodeFrameTransaction(tx);
  await assert.rejects(lookup(), /Scan its recovery card/);

  assert.deepEqual([fresh.signatures(), owner.signatures(), writes.length], [0, 0, 0]);
});

test('typed recovery QR routes to another local HD approval account without signing', async t => {
  const { owner, fresh, original, screen, s, slots, writes, request } = await recoverViews(t, 'approver');
  const phrase = Mnemonic.fromEntropy(bytes(0, 16)).phrase;
  const access = await guardianHdAccess({
    phrase, index: 0, crypto, run: fresh.host.run, current() {},
    accounts: [0, 1].map(index => ({
      index, address: HDNodeWallet.fromPhrase(phrase, '', "m/44'/60'/0'/0/" + index).address,
    })),
  });
  slots.set(access.primary.address, { commitment: commit(access.primary.initialOwner), nonce: 1n, rotation: 0n, approvalRotation: 0n });
  Object.assign(s, {
    current: { ...rescueDetails, newRotation: 2n, approvalRotation: 2n }, ready: s.now,
    approval: commit(await access.accounts.get('hd-1').guardianOpening('approver', 0n, 0n)),
  });
  const a = await screen(owner);
  await a.active();
  await a.click('Continue on another device');
  await a.click('Approve and recover');
  const flow = await createGuardianFlow(access, fresh.journal, { request, genesis });
  t.after(() => flow.close());
  const click = async (label, op = 'action') => {
    const page = flow.view(), index = page[op + 's'].findIndex(item => item.label === label);
    assert.ok(index >= 0, page.title + ' missing ' + label);
    const next = await flow.act({ op, rev: page.rev, index });
    assert.equal(next.error, undefined);
    return next;
  };
  await click('Recovery');
  await click('Recover or freeze an account');
  const scan = await click('Scan recovery card');
  const selected = await flow.act({ rev: scan.rev, op: 'scan', part: a.page().codes[0] });
  assert.equal(selected.title, 'Switch accounts');
  await click('Choose approval account');
  assert.equal((await click('Account 1', 'choice')).title, 'Switch accounts');
  await click('Choose approval account');
  const review = await click('Account 2', 'choice');
  assert.equal(review.title, 'Approve and recover');
  assert.ok(review.rows.some(row => row.value === original.address));
  assert.ok(review.rows.some(row => row.value === s.current.nextCommitment));
  assert.ok(review.actions.some(row => row.label === 'Sign and send'));
  assert.deepEqual([owner.signatures(), fresh.signatures(), writes.length], [0, 0, 0]);
});

for (const required of [true, false]) {
  test('typed recovery QR only prepares the exact action for the current role, required=' + required, async t => {
    const { owner, guardian, fresh, surviving, original, screen, s, writes } =
      await recoverViews(t, required ? 'approver' : 'owner');
    s.requireKey = required;
    const a = await screen(owner), b = await screen(guardian), c = await screen(fresh);
    const d = required ? await screen(surviving) : a;
    const counts = () => [owner.signatures(), guardian.signatures(), fresh.signatures(), surviving.signatures(), writes.length];
    await a.start();
    await a.click('Show account card');
    await c.read(a.page().codes);
    await prepareLocal(c);
    await c.click('Save and share proposal');
    const proposal = c.page().codes;
    const { details } = await c.app.read('rescue/' + original.address);
    async function handoff(label) {
      await c.read(proposal);
      await c.click('Continue on another device');
      if (c.page().title === 'Choose an action') await c.click(label);
      const codes = c.page().codes;
      assert.equal(codes.length, 1);
      assert.match(codes[0], /^PG1:handoff:/);
      return codes;
    }
    async function forward(view, codes, label) {
      await view.read(codes);
      assert.equal(view.page().title, 'Switch accounts');
      assert.equal(view.page().rows.find(r => r.label === 'Action').value, label);
      if (label === 'Approve and recover') {
        await view.click('Choose approval account');
        assert.equal(view.prepared(), undefined);
      }
      await view.click('Continue on another device');
      assert.deepEqual(view.page().codes, codes);
    }
    const freeze = await handoff('Freeze account');
    await forward(a, freeze, 'Freeze account');
    await b.read(freeze);
    assert.equal(b.prepared().summary.recoveryAction, 'freeze');
    const vote = await handoff('Start recovery');
    await forward(a, vote, 'Start recovery');
    assert.equal(a.prepared(), undefined);
    await b.read(vote);
    assert.equal(b.prepared().summary.recoveryAction, 'vote');
    const hash = b.prepared().summary.proposal;
    assert.equal(b.prepared().summary.nextCommitment, details.nextCommitment);
    assert.equal(b.prepared().summary.nextApproval, details.nextApproval);
    Object.assign(s, { current: details, ready: s.now + config.delay });
    await assert.rejects(b.read(vote), /handoff|changed/);
    s.now = s.ready;
    const finish = await handoff(required ? 'Approve and recover' : 'Complete recovery');
    const recipient = required ? d : b;
    await forward(c, finish, required ? 'Approve and recover' : 'Complete recovery');
    if (required) {
      const paired = await screen(guardian, undefined, true);
      await paired.active();
      assert.match(paired.page().notice, /Continue on another device/);
      await paired.click('Continue on another device');
      await paired.click('Approve and recover');
      assert.equal(paired.page().title, 'Verify owner account');
      await paired.click('Scan recovery card');
      await paired.feed(proposal);
      assert.deepEqual(paired.page().codes, finish);
      assert.equal(paired.prepared(), undefined);
    }
    await recipient.read(finish);
    const reviewed = recipient.prepared();
    assert.equal(reviewed.summary.recoveryAction, required ? 'approve' : 'execute');
    assert.equal(reviewed.summary.role, required ? 'approver' : 'owner');
    assert.equal(reviewed.summary.proposal, hash);
    assert.equal(reviewed.summary.nextCommitment, details.nextCommitment);
    assert.equal(reviewed.summary.nextApproval, details.nextApproval);
    assert.deepEqual(counts(), [0, 0, 4, 0, 0]);
    if (!required) {
      const reject = await handoff('Reject and remove guardian');
      await forward(b, reject, 'Reject and remove guardian');
      await a.read(reject);
      const plan = a.prepared();
      assert.equal(plan.summary.recoveryAction, 'retire');
      assert.equal(plan.summary.authorization, 'dual');
      assert.equal(plan.summary.proposal, hash);
      assert.deepEqual(counts(), [0, 0, 4, 0, 0]);
      const saved = await (await plan.authorize()).share();
      const reopened = await screen(await session(t, 11, owner.records));
      await reopened.read(reject);
      assert.equal(reopened.prepared(), undefined);
      assert.match(reopened.page().notice, /Continue approval/);
      const pending = await (await reopened.app.open()).resumeGrant();
      assert.deepEqual(await pending.share(), saved);
      assert.deepEqual([owner.signatures(), writes.length], [1, 0]);
    }
    const before = counts();
    await c.read(finish);
    s.current = { ...details, salt: bytes(50) };
    await assert.rejects(c.click('Continue on another device'), /handoff|changed/);
    await assert.rejects(recipient.read(finish), /handoff|changed/);
    await assert.rejects(reviewed.authorize());
    assert.deepEqual(counts(), before);
  });
}

test('same-seed rescue keeps only usable consent roles after payments and preserves veto', async t => {
  const { owner, original, screen, slots, s, writes } = await recoverViews(t, 'owner');
  const restored = await session(t, 11);
  const page = await screen(owner);
  const target = await page.app.open(original);
  const details = await prepareGuardianRescue(target.recovery, restored.accounts.get());
  const live = slots.get(original.address);
  const commitment = async (role, rotation) => {
    const key = await owner.accounts.get().guardianOpening(role, 0n, rotation);
    return ownerCommitment(5757n, rotation, key.salt, key.publicKey);
  };
  assert.equal(details.nextCommitment, await commitment('owner', 2n));
  assert.equal(details.nextApproval, await commitment('approver', 2n));
  Object.assign(s, { current: details, ready: s.now });
  const has = label => page.page().actions.some(item => item.label === label);
  await page.active();
  assert.ok(has('Review and recover') && has('Use approval key'));
  await page.click('Review and recover');
  const before = page.prepared();
  Object.assign(live, { rotation: 1n, nonce: live.nonce + 1n, commitment: await commitment('owner', 1n) });
  await assert.rejects(before.authorize());
  await page.click('Refresh');
  assert.ok(!has('Review and recover') && has('Use approval key'));
  assert.match(page.page().notice, /The approval key can complete/);
  await page.click('Use approval key');
  assert.equal(page.prepared().summary.authorization, 'approver');
  live.approvalRotation++;
  live.nonce++;
  s.approval = await commitment('approver', 1n);
  await assert.rejects(page.prepared().authorize());
  await page.click('Refresh');
  assert.ok(!has('Review and recover') && !has('Use approval key'));
  assert.match(page.page().notice, /Wait for this request to expire/);
  await page.click('Reject and remove guardian');
  assert.equal(page.prepared().summary.recoveryAction, 'retire');
  assert.deepEqual([owner.signatures(), restored.signatures(), writes.length], [0, 0, 0]);
});

test('a stale guardian-only proposal cannot start or finish and the receiver can replace it at expiry', async t => {
  const { owner, guardian, fresh, original, screen, slots, s, writes } = await recoverViews(t);
  const local = await screen(owner), payer = await screen(guardian), receiver = await screen(fresh);
  await local.start();
  await local.click('Show account card');
  await receiver.read(local.page().codes);
  await prepareLocal(receiver);
  await receiver.click('Save and share proposal');
  const card = receiver.page().codes;
  const { details } = await receiver.app.read('rescue/' + original.address);
  const next = await owner.accounts.get().guardianOpening('owner', 0n, 1n);
  Object.assign(slots.get(original.address), {
    rotation: 1n, nonce: 2n, commitment: ownerCommitment(5757n, 1n, next.salt, next.publicKey),
  });
  const has = (view, label) => view.page().actions.some(item => item.label === label);
  await receiver.reopen();
  assert.ok(!has(receiver, 'Save and share proposal') && has(receiver, 'Prepare replacement keys'));
  const key = await owner.accounts.get().guardianOpening('owner', 0n, details.newRotation);
  Object.assign(slots.get(original.address), {
    rotation: details.newRotation, nonce: 3n,
    commitment: ownerCommitment(5757n, details.newRotation, key.salt, key.publicKey),
  });
  await payer.read(card);
  assert.ok(!has(payer, 'Review recovery request'));
  assert.match(payer.page().notice, /new proposal/);
  Object.assign(s, { current: details, ready: s.now });
  await payer.read(card);
  assert.ok(!has(payer, 'Review completion'));
  await receiver.reopen();
  assert.ok(!has(receiver, 'Prepare replacement keys'));
  assert.match(receiver.page().notice, /Wait for this request to expire/);
  s.now = s.ready + config.window;
  await receiver.click('Refresh');
  assert.match(receiver.page().notice, /expired/);
  await prepareLocal(receiver);
  assert.ok(has(receiver, 'Save and share proposal'));
  assert.deepEqual([owner.signatures(), guardian.signatures(), writes.length], [0, 0, 0]);
});

test('approval cannot outlive the reviewed proposal, even when its replacement is already open', async t => {
  const { owner, s, screen, writes } = await recoverViews(t, 'owner');
  Object.assign(s, { current: { ...rescueDetails, newRotation: 2n, approvalRotation: 2n }, ready: s.now });
  const page = await screen(owner);
  await page.active();
  await page.click('Review and recover');
  const first = page.prepared();
  s.now += config.window + config.delay;
  s.current = { ...s.current, salt: bytes(70) };
  s.ready = s.now;
  await assert.rejects(first.authorize());
  await page.click('Refresh');
  await page.click('Review and recover');
  assert.equal(page.prepared().summary.recoveryAction, 'approve');
  assert.notEqual(page.prepared().summary.proposal, first.summary.proposal);
  assert.deepEqual([owner.signatures(), writes.length], [0, 0]);
});

for (const required of [false, true]) {
  test('paired device verifies the account and offers only permitted decisions, required=' + required, async t => {
    const { owner, original, surviving, contact, s, screen, request, writes } = await recoverViews(t, 'approver');
    const account = await screen(owner);
    Object.assign(s, {
      current: { ...rescueDetails, newRotation: 2n, approvalRotation: 2n },
      ready: s.now + config.delay, requireKey: required,
    });
    const page = await screen(surviving, request, true);
    const enrolled = s.approval;
    const noApproval = () => assert.ok(!page.page().actions.some(a => a.label === 'Use approval key'));
    await page.active();
    noApproval();
    s.now = s.ready;
    s.approval = bytes(19);
    await page.click('Refresh');
    noApproval();
    s.approval = enrolled;
    await page.click('Refresh');
    await page.click('Review owner request');
    assert.equal(page.pairedReview().summary.recoveryAction, 'retire');
    if (required) {
      await page.click('Use approval key');
      assert.equal(page.page().title, 'Verify owner account');
      assert.match(page.page().notice, /public account card or the proposal card/);
      await account.start();
      await account.click('Show account card');
      await page.click('Scan recovery card');
      await page.feed(account.page().codes);
      const scanned = page.prepared().summary;
      assert.equal(scanned.role, 'approver');
      assert.equal(scanned.sender, original.address);
      assert.equal(scanned.nextCommitment, s.current.nextCommitment);
      const configForAccount = { guardian: contact.address, delay: config.delay, window: config.window };
      await page.app.save('rescue/' + original.address, { info: original, config: configForAccount });
      await page.active();
      await page.click('Use approval key');
      const { summary } = page.prepared();
      assert.equal(summary.signingHash, scanned.signingHash);
      assert.equal(summary.sender, original.address);
      assert.equal(summary.role, 'approver');
      assert.equal(summary.recoveryAction, 'approve');
      assert.equal(summary.authorization, 'approver');
      assert.equal(summary.proposal, page.page().rows.find(r => r.label === 'Proposal').value);
    } else noApproval();
    assert.deepEqual([owner.signatures(), surviving.signatures(), writes.length], [0, 0, 0]);
  });
}

for (const protectedMode of [false, true]) for (const required of [false, true]) {
  test('Guardian home reads a live proposal without an alert or QR, protected=' + protectedMode + ', required=' + required, async t => {
    const { owner, original, s, slots, request, writes } = await recoverViews(t, protectedMode ? 'owner' : null);
    slots.set(original.address, { commitment: commit(original.initialOwner), nonce: 1n, rotation: 0n, approvalRotation: 0n });
    const details = {
      ...rescueDetails, newRotation: 2n, nextApproval: protectedMode ? rescueDetails.nextApproval : ZeroHash,
      approvalRotation: protectedMode ? 2n : 0n,
    };
    const delay = protectedMode ? 120n : 0n;
    Object.assign(s, {
      current: details, requireKey: required, delay,
      ready: s.now + delay + config.delay, singleFee: protectedMode ? 7000000000n : 0n,
    });
    const flow = await createGuardianFlow({
      primary: original, accounts: { ...owner.accounts, describe: async () => original },
      verify: owner.connected.verify, vault: () => owner.connected.vault, check() {}, close() {},
    }, owner.journal, { request, genesis });
    t.after(() => flow.close());
    const page = () => flow.view();
    const button = label => page().actions.findIndex(a => a.label === label);
    async function click(label) {
      const index = button(label);
      assert.ok(index >= 0, label + ' missing on ' + page().title);
      const next = await flow.act({ rev: page().rev, op: 'action', index });
      assert.equal(next.error, undefined);
      return next;
    }
    const back = () => flow.act({ rev: page().rev, op: 'back' });
    const row = label => page().rows.find(r => r.label === label)?.value;
    assert.equal(page().badge, protectedMode ? 'Protected' : 'One spending key');
    const home = page();
    assert.deepEqual(await flow.act({ rev: home.rev, op: 'compose', asset: 'SYS' }), home);
    assert.ok(button('Send') >= 0);
    assert.equal(Date.parse(row('Recovery opens')), Number(s.ready) * 1000);
    assert.equal(Date.parse(row('Recovery expires')), Number(s.ready + config.window) * 1000);
    await click('Recovery');
    assert.equal(page().badge, protectedMode ? 'Protected' : 'Regular');
    assert.equal(row('Who starts recovery?'), 'Your guardian');
    assert.equal(row('Which key is needed after the wait?'), !required ? 'No spending key' :
      protectedMode ? 'Either spending key' : 'Your owner key');
    assert.equal(row('Who can stop recovery?'), protectedMode ? 'Both spending keys together' : 'Your owner key');
    await back();
    const stop = 'Reject and remove guardian';
    await click('Review recovery');
    assert.equal(page().title, 'Review recovery');
    assert.ok(button(stop) >= 0);
    assert.equal(button('Review and recover'), -1);
    assert.equal(button('Use approval key'), -1);
    const proposal = row('Proposal');
    const decline = await click(stop);
    assert.equal(decline.title, 'Remove guardian');
    assert.equal(row('Proposal'), proposal);
    assert.equal(Date.parse(row('Recovery opens')), Number(s.ready) * 1000);
    assert.equal(Date.parse(row('Recovery expires')), Number(s.ready + config.window) * 1000);
    assert.ok(button(protectedMode ? 'Sign as owner' : 'Sign and send') >= 0);
    await back();
    s.now = s.ready;
    await click('Refresh');
    if (required) {
      const yes = await click('Review and recover');
      assert.equal(yes.title, 'Approve and recover');
      assert.equal(row('Proposal'), proposal);
      assert.ok(button('Sign and send') >= 0);
      await back();
    } else {
      assert.equal(button('Review and recover'), -1);
      assert.equal(button('Use approval key'), -1);
      assert.match(page().notice, /only works if it confirms first/);
    }
    s.now += config.window;
    await click('Refresh');
    assert.match(page().notice, /expired/);
    assert.equal(button('Review and recover'), -1);
    assert.ok(button(stop) >= 0);
    if (protectedMode && required) {
      Object.assign(s, { ready: 0n, current: null, freezeUntil: s.now + 604800n });
      await click('Refresh');
      const idle = await click('Remove guardian and unfreeze');
      assert.equal(Date.parse(row('Remove before')), Number(s.freezeUntil) * 1000);
      assert.ok(!idle.rows.some(r => r.label === 'Proposal' || r.value === 'undefined'));
    } else await click(stop);
    await click(protectedMode ? 'Sign as owner' : 'Sign and send');
    if (protectedMode) {
      assert.deepEqual(writes, []);
      await click('Review as approver');
      await click('Sign and send');
    }
    assert.deepEqual(writes, [guardianAccount.getFunction('decideRecovery').selector]);
    assert.equal(s.installed, false);
    assert.equal(owner.signatures(), protectedMode ? 2 : 1);
  });
}

const protection = {
  protected: true, recovery: bytes(0, 20), requireSpendingKey: false, delay: 0n, maxSingleFee: fees.maxFee,
};

test('first enrollment needs a fresh proof even with a saved approval card and an unchanged nonce', async t => {
  const owner = await session(t), approver = await session(t, 2);
  const { panel, s } = await onChain(owner);
  const app = await panel();
  const { address, initCodeHash } = app.primary;
  const peer = await (await panel(approver.connected)).open({ address, initCodeHash });
  async function scan(begin, frames) {
    let result;
    const reader = begin(record => { result = record; });
    for (const frame of frames) await reader.push(frame);
    return result;
  }
  const sender = await app.open(app.primary, undefined, 'paired');
  const card = await peer.showCard('approver');
  const read = await scan(sender.scanPair, card.frames);
  await sender.rememberPair(read);
  const first = await sender.prepare(protection);
  await assert.rejects(first.authorize(), /Confirm the approval key/);
  const challengeFrames = await first.enrollment.share();
  const { current, rotation } = read.value;
  const fields = qrFields(challengeFrames,
    await owner.accounts.get().guardianOpening('owner', 0n, 1n),
    await approver.accounts.get().guardianOpening('approver', 0n, rotation + 1n));
  assert.deepEqual(fields.slice(7, 9), [current.publicKey, current.salt]);
  assert.equal(fields[10], card.commitment);
  const challenge = await scan(peer.scanEnrollment, challengeFrames);
  const review = await peer.confirmKey(challenge.value);
  assert.deepEqual([owner.signatures(), approver.signatures(), s.sends], [0, 0, 0]);
  assert.equal(review.summary.approvalCommitment, card.commitment);
  const signature = await review.confirm();
  assert.equal(getBytes(signature).length, 5777);
  const frames = await review.share(signature);
  await first.enrollment.confirm((await scan(first.enrollment.scan, frames)).value);
  const changed = await sender.prepare({ ...protection, delay: 60n });
  await assert.rejects(changed.enrollment.confirm(signature), /Invalid Guardian enrollment/);
  await assert.rejects(changed.authorize(), /Confirm the approval key/);
  owner.accounts.close();
  const restored = await session(t, 1, owner.records);
  const next = await panel(restored.connected);
  const reopened = await next.open(next.primary, undefined, 'paired');
  const retry = await reopened.prepare(protection);
  assert.equal(retry.summary.signingHash, first.summary.signingHash);
  await assert.rejects(scan(retry.enrollment.scan, frames), /Invalid Guardian QR/);
  await assert.rejects(retry.enrollment.confirm(signature), /Invalid Guardian enrollment/);
  await assert.rejects(retry.authorize(), /Confirm the approval key/);
  assert.deepEqual([owner.signatures(), restored.signatures(), approver.signatures(), s.sends], [0, 0, 1, 0]);
  const fresh = await scan(peer.scanEnrollment, await retry.enrollment.share());
  assert.notEqual(fresh.value, challenge.value);
  await retry.enrollment.confirm(await (await peer.confirmKey(fresh.value)).confirm());
  await retry.authorize();
  assert.equal(s.approval, card.commitment);
  assert.deepEqual([restored.signatures(), approver.signatures(), s.sends], [1, 2, 1]);
});

test('first enrollment checks the HD approval key without consuming its compact payment slot', async t => {
  const local = await session(t);
  const phrase = Mnemonic.fromEntropy(bytes(0, 16)).phrase, vault = 'a'.repeat(32);
  const store = { async update(key, change) {
    const value = change(local.records.get(key));
    if (value === undefined) return false;
    local.records.set(key, value);
    return true;
  } };
  rememberGuardianCreation(store, phrase);
  await takeGuardianCreation(store, phrase, true)(store, vault, () => {});
  const access = await guardianHdAccess({
    phrase, index: 0, crypto, run: local.host.run, current() {},
    slotsFor: guardianHdSlots(store, vault, phrase, () => {}),
    accounts: [{ index: 0, address: HDNodeWallet.fromPhrase(phrase).address }],
  });
  t.after(access.close);
  const { panel, s } = await onChain(access);
  const app = await panel({ ...access, vault: access.vault(local.journal), current: () => true });
  const setup = await (await app.open()).prepare(protection);
  const rotation = BigInt(s.nonce);
  const slot = () => access.accounts.get().guardianOpening('approver', 0n, rotation);
  const before = await slot();
  assert.equal(before.nextSignatureBytes, 548);
  await assert.rejects(setup.authorize(), /Confirm the approval key/);
  await setup.enrollment.confirm();
  assert.deepEqual(await slot(), before);
  assert.deepEqual([local.signatures(), s.sends], [1, 0]);
  await setup.authorize();
  const first = await (await app.open()).prepare(transfer);
  const second = await (await first.authorize()).second();
  await second.authorize(second.grant);
  assert.equal(getBytes(decodeFrameTransaction(s.raw).frames[1].data).length - 112, 548);
  assert.equal((await slot()).nextSignatureBytes, 5777);
});
