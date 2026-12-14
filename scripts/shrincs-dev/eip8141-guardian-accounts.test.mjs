import assert from 'node:assert/strict';
import { createCipheriv, scryptSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { HDNodeWallet, Mnemonic, ZeroHash, concat, dataSlice, getBytes, sha256, toBeHex, toQuantity } from 'ethers';
import { createGuardianFlow } from '../../source/wallet/guardianFlow.mjs';
import { guardianAccount } from '../../source/wallet/guardianFrame.mjs';
import { ownerCommitment } from './payment-frame.mjs';
import { guardianHdAccess } from '../../source/wallet/guardianHd.mjs';
import { guardianHdSlots, rememberGuardianCreation, takeGuardianCreation } from '../../source/wallet/guardianOrigin.ts';
import { encodeGuardianRescue, prepareGuardianRescue } from '../../source/wallet/guardianRescue.mjs';
import { guardianRescueScreens } from '../../source/wallet/guardianRescueScreens.mjs';
import { guardianSession } from '../../source/wallet/guardianSession.mjs';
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
import { decodeFrameTransaction, encodeFrameTransaction, frameSigningHash, frameTransactionId } from '../../source/wallet/eip8141Frame.mjs';
import { createFixtureSigner } from './development-signer.mjs';
import { block, genesis, header } from './eip8141-rpc-fixture.mjs';
import { bytes, call, commit, config, contact, details as rescueDetails, fees, fixture, limits, pins, user } from './eip8141-guardian-recovery-fixture.mjs';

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
    ignoreWrites() { save = () => {}; },
  };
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
  assert.deepEqual(Object.keys(reviewedPair.value.next).sort(), ['publicKey', 'salt']);
  const scanned = await guardianEnrollment(client, {
    ...identity, owner: { account: owner, generation: 0n }, approver: { reviewedPair },
  });
  assert.deepEqual(await scanned.prepare({ action, fees, limits }), plan);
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
async function onChain(local, approving, delay = 0n, settings = config) {
  const [primary] = await local.accounts.list();
  const other = approving && await approving.guardianOpening('approver', 0n, 0n);
  const { s, transport, pair } = fixture({
    installed: false, commitment: commit(primary.initialOwner), approval: other ? commit(other) : ZeroHash,
    delay, approvalRotation: 0n, queuedHash: ZeroHash, readyAt: 0n, sends: 0,
  }, { ...settings, account: primary.address });
  async function request(method, params) {
    const remote = s.remote;
    if (remote && [remote.account, remote.pair.recovery, remote.s.previous?.pair.recovery]
      .includes(method === 'eth_call' ? params[0].to : params[0]))
      return remote.transport(method, params);
    if (method === 'eth_call') {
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
    } else if (dataSlice(rollover, 0, 4) === call('rotateBoth(bytes32,bytes32)')) {
      s.approval = dataSlice(rollover, 36);
      s.approvalRotation++;
      s.queuedHash = ZeroHash;
      s.readyAt = 0n;
      if (data.startsWith(call('replaceFrozenGuardian(address,uint256,uint96)'))) {
        s.previous = null;
        s.frozen = false;
        s.replacementAt = 0n;
        s.epoch++;
      }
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
    const payment = { recipient: bytes(8, 20), amount: '0.123456789012345678' };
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
    const before = { ...s };
    await click('Sign as owner');
    assert.equal(row('Action'), 'Send');
    assert.equal(s.sends, before.sends);
    await reopen();
    await click('Continue approval');
    await click('Review as approver');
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
  const pending = await view.prepare(transfer);
  await pending.authorize();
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
  await second.authorize(second.grant);
  assert.equal((await (await reopen()).lookup()).result.rotation, 2n);
  assert.equal(s.sends, 2);
  assert.equal(local.signatures(), 3);
});

test('two account controllers exchange invitation, role, plan and grant without signing on scan', async t => {
  const a = await session(t);
  const b = await session(t, 2);
  const { panel, s } = await onChain(a, b.accounts.get());
  const first = await panel();
  const second = await panel(b.connected);
  async function scan(reader, codes) {
    let result;
    const live = reader(record => { result = record; });
    for (const code of codes) await live.push(code);
    return result;
  }
  const sender = await first.open(first.primary, undefined, 'paired');
  const invite = await scan(second.scanInvitation, (await sender.showCard('owner')).frames);
  assert.equal(invite.summary.invitation, true);
  const peer = await second.open({ address: invite.summary.sender, initCodeHash: invite.summary.initCodeHash });
  const pair = await scan(sender.scanPair, (await peer.showCard('approver')).frames);
  assert.equal(a.records.size, 0);
  assert.equal(b.records.size, 0);
  await sender.rememberPair(pair);
  const owner = await sender.prepare(transfer);
  const record = await scan(done => peer.scanTransfer('plan', done), await owner.share());
  const approver = await peer.importTransfer(record);
  assert.equal(s.sends, 0);
  assert.deepEqual([a.signatures(), b.signatures()], [0, 0]);
  const partial = await owner.authorize();
  const original = await partial.showGrant();
  a.accounts.close();
  const fresh = a.connect(a.primary);
  t.after(() => fresh.accounts.close());
  const reopened = await panel(fresh);
  const restored = await (await reopened.open(reopened.primary, undefined, 'paired')).resumeGrant();
  const codes = await restored.showGrant();
  assert.deepEqual(codes, original);
  const grant = await scan(approver.scanGrant, codes);
  assert.deepEqual([a.signatures(), b.signatures()], [1, 0]);
  assert.equal(s.sends, 0);
  assert.equal(b.records.size, 0);
  await approver.authorize(grant.value);
  assert.deepEqual([a.signatures(), b.signatures()], [1, 1]);
  assert.equal(s.sends, 1);
  assert.equal((await peer.lookup()).id, s.accepted);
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

// Close every signer and rebuild from the encrypted journal. In the HD case
// the queue and release consume distinct nonces and both are later orphaned.
for (const hd of [false, true]) {
  test('exact retry after restart and reorg, ' + (hd ? 'two HD accounts' : 'encrypted profile'), async t => {
    const records = new Map();
    const phrase = Mnemonic.fromEntropy(bytes(0, 16)).phrase;
    const vaultId = 'a'.repeat(32);
    const store = {
      async update(key, change) {
        const next = change(records.get(key));
        if (next === undefined) return false;
        records.set(key, next);
        return true;
      },
    };
    if (hd) {
      rememberGuardianCreation(store, phrase);
      await takeGuardianCreation(store, phrase, true)(store, vaultId, () => {});
    }
    async function unlock() {
      const local = await session(t, 1, records);
      if (!hd) return {
        ...local.connected, signatures: local.signatures,
        close() { local.accounts.close(); local.primary.close(); },
      };
      const access = await guardianHdAccess({
        phrase, index: 0, crypto, run: local.host.run, current() {},
        slotsFor: guardianHdSlots(store, vaultId, phrase, () => {}),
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
        rewind(start, before.accepted);
        s.now += shift;
        const queue = await reopen();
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
      assert.deepEqual(await release.lookup(), { id, result: null, summary: saved.summary });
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

async function recoverySetup(t, kind, delay, existing = false) {
  const local = await session(t);
  const { panel, s } = await onChain(local, local.accounts.get(), delay);
  if (kind === 'deploy') s.module = '0x';
  const app = await panel();
  if (existing) {
    s.installed = true;
    s.previous = fixture({}, { ...config, account: app.primary.address, guardian: bytes(29, 20) });
  }
  const view = await app.open(app.primary, config);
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
  return { s, request, reopen };
}

for (const kind of ['deploy', 'enable']) {
  for (const delay of [0n, 60n]) {
    test('rebuilds recovery ' + kind + ' permission on unlock with delay ' + delay, async t => {
      const { s, request, reopen } = await recoverySetup(t, kind, delay);
      let owner = request;
      if (delay) {
        await request.authorize();
        const { app } = await reopen();
        s.now = s.readyAt;
        owner = await (await app.open()).pending();
      }
      const partial = await owner.authorize();
      const qr = await partial.showGrant();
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
      assert.deepEqual(await resumed.showGrant(), qr);
      const second = await resumed.second();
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
    const qr = await partial.showGrant();
    s.contact = '0x';
    const next = await reopen();
    const view = await next.app.open();
    const resumed = await view.resumeGrant();
    assert.deepEqual(await resumed.showGrant(), qr);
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
  const { panel, s } = await onChain(local, local.accounts.get(), 60n);
  const first = await panel();
  const previous = fixture({}, { ...config, account: first.primary.address, guardian: bytes(29, 20) });
  Object.assign(s, { installed: true, previous, frozen: true, replacementAt: 1001n, singleFee: 1n });
  const candidate = await first.open(first.primary, { guardian: config.guardian });
  await assert.rejects(candidate.recoveryPermission('replace'), /delay/);
  s.now++;
  const owner = await candidate.prepare({}, await candidate.recoveryPermission('replace'));
  assert.equal(owner.summary.authorization, 'dual');
  assert.equal(owner.summary.recoveryAction, 'replace');
  assert.equal(owner.summary.previousModule, previous.pair.recovery);
  const saved = await owner.authorize();
  const codes = await saved.showGrant();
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
  assert.deepEqual(await resumed.showGrant(), codes);
  const approve = await resumed.second();
  assert.equal(next.signatures(), 0);
  const { id } = await approve.authorize(approve.grant);
  assert.equal(next.signatures(), 1);
  const raw = s.raw;
  const after = await app.open();
  assert.equal(after.stored.guardian, config.guardian);
  assert.equal((await after.lookup()).result.guardian.recoveryEpoch, before.epoch + 1n);
  Object.assign(s, before, { receipt: null, accepted: id, raw: undefined, transactions: [], sends: 1 });
  const restored = await (await panel((await session(t, 1, local.records)).connected)).open();
  s.replacementAt--;
  await assert.rejects(restored.retry(id), /configuration/);
  assert.equal(s.sends, 1);
  s.replacementAt++;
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
  const target = fixture({ previous, moduleNonce: '0x0', frozen: true, replacementAt: 5000n }, {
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
    const { s, request, reopen } = await recoverySetup(t, kind, 60n, kind === 'enable');
    const start = { ...s };
    const { id: queue } = await request.authorize();
    s.now = s.readyAt;
    const queued = { ...s };
    const first = await (await (await reopen()).app.open()).pending();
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
  const { panel, s } = await onChain(owner, approver.accounts.get(), 60n);
  const a = await panel(), b = await panel(approver.connected);
  const previous = fixture({}, { ...config, account: a.primary.address, guardian: bytes(29,20) });
  Object.assign(s, { installed: true, previous, frozen: true, replacementAt: s.now });
  const route = { guardian: config.guardian };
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
  await first.authorize();
  const again = await panel((await session(t, 1, owner.records)).connected);
  const restored = await (await again.open(again.primary, undefined, 'paired')).resumeGrant();
  const codes = await restored.share();
  await assert.rejects(scan(done => remote.scanTransfer('plan', done), codes), /permission/);
  const permit = await remote.recoveryPermission('replace');
  const card = await scan(done => remote.scanTransfer('plan', done, permit), codes);
  const second = await remote.importTransfer(card, permit);
  const grant = await scan(second.scanGrant, await restored.showGrant());
  assert.equal(approver.signatures(), 0);
  assert.equal(s.sends, 0);
  await second.authorize(grant.value);
  assert.equal(s.sends, 1);
  assert.equal(approver.signatures(), 1);
  assert.equal(owner.signatures(), 1);
});

async function recoverViews(t, survivor, payer) {
  const dual = !!survivor;
  const owner = await session(t, 11);
  const guardian = payer ?? await session(t, 12);
  const fresh = await session(t, 13);
  const [original] = await owner.accounts.list(), [contact] = await guardian.accounts.list();
  const surviving = survivor === 'approver' ? await session(t, 14) : owner;
  const approval = dual ? commit(await surviving.accounts.get().guardianOpening('approver', 0n, 0n)) : ZeroHash;
  const { s, transport } = fixture({ approval, requireKey: dual }, {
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
      writes.push(dataSlice(application.data, 0, 4));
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
    return {
      app, ...screens, click, pairedReview: () => pairedReview, page: () => page, prepared: () => confirmed, activated: () => activated,
      async read(codes) {
        screens.scan();
        let record;
        const reader = page.reader(value => { record = value; });
        for (const code of codes) await reader.push(code);
        await page.accept(record);
      },
    };
  }
  return { owner, guardian, fresh, original, contact, s, slots, writes, screen, surviving, request };
}

test('Guardian receipt: a surviving approver checks and retries the original account consent', async t => {
  const { owner, fresh, original, s, slots, screen, surviving, request } = await recoverViews(t, 'approver');
  const a = await screen(owner), c = await screen(fresh);
  await a.start();
  await a.click('Show account card');
  await c.read(a.page().codes);
  await c.click('Prepare replacement keys');
  await c.click('Save and share proposal');
  s.frozen = true;
  s.ready = s.now + config.delay;
  const before = { ...slots.get(original.address) };
  const phrase = Mnemonic.fromEntropy(bytes(14, 16)).phrase;
  const unlock = index => guardianHdAccess({
    phrase, index, crypto, current() {}, run: surviving.host.run,
    accounts: [0, 1].map(index => ({
      index, address: HDNodeWallet.fromPhrase(phrase, '', "m/44'/60'/0'/0/" + index).address,
    })),
  });
  const first = await unlock(0);
  s.approval = commit(await first.accounts.get().guardianOpening('approver', 0n, 0n));
  const approval = s.approval;

  // The signing device's own transaction is unrelated to the frozen account.
  const own = await onChain(first, first.accounts.get(), 60n);
  const wallet = await own.panel({ ...first, current: () => true, vault: first.vault(surviving.journal) });
  const local = await wallet.open();
  const other = (await (await local.prepare(transfer)).authorize()).id;
  const sent = [];
  async function rpc(method, params) {
    const to = method === 'eth_call' ? params[0].to : params[0];
    if (to === first.primary.address || to === other) return own.request(method, params);
    const reply = await request(method, params);
    if (method === 'eth_sendRawTransaction') {
      const tx = decodeFrameTransaction(params[0]);
      sent.push(params[0]);
      s.accepted = reply;
      s.transactions = [other, reply];
      s.raw = params[0];
      s.consent = dataSlice(tx.frames.at(-1).data, 4);
      s.receipt = {
        type: '0x6', status: '0x1', transactionHash: reply, transactionIndex: '0x1',
        from: original.address, payer: original.address, blockHash: block, blockNumber: header.number,
        frameReceipts: tx.frames.map(() => ({ status: '0x1' })),
        frameFeePaid: '0xb', gasUsed: '0x3', effectiveGasPrice: '0x3',
        frameFeeAsset: { kind: 'prepaidZkSys', tank: pins.gasTank.address },
      };
    }
    return reply;
  }
  const start = access => createGuardianFlow(access, surviving.journal, { request: rpc, genesis });
  let flow = await start(first);
  t.after(() => flow.close());
  const row = label => flow.view().rows.find(r => r.label === label)?.value;
  async function click(label) {
    const { rev, title, actions } = flow.view();
    const index = actions.findIndex(a => a.label === label);
    assert.notEqual(index, -1, title + ' missing ' + label);
    return flow.act({ rev, op: 'action', index });
  }
  await click('Recovery');
  await click('Recover or freeze an account');
  await click('Scan recovery card');
  for (const part of c.page().codes) await flow.act({ rev: flow.view().rev, op: 'scan', part });
  await click('Use approval key');
  await flow.act({ rev: flow.view().rev, op: 'choice', index: 0 });
  assert.equal(row('Account'), original.address);
  assert.equal(row('Estimated fee source'), 'SYS');
  await click('Sign and send');
  const id = s.accepted;
  assert.notEqual(id, other);
  assert.equal(row('Transaction hash'), id);
  await click('Check receipt');
  assert.equal(row('Hash'), id);
  assert.equal(row('Account'), original.address);
  assert.equal(row('Fee paid'), '0.000000000000000011 zkSYS');
  assert.equal(row('Estimated fee source'), undefined);

  // A different latest entry cannot redirect the open receipt.
  const attempt = 'attempt/' + original.address + '/' + before.nonce;
  await wallet.save(attempt, other);
  s.receipt.frameFeeAsset = { kind: 'nativeSys' };
  s.receipt.status = s.receipt.frameReceipts.at(-1).status = '0x0';
  assert.equal((await click('Check again')).title, 'Action reverted');
  assert.equal(row('Hash'), id);
  assert.equal(row('Fee paid'), '0.000000000000000011 SYS');
  delete s.receipt.frameFeeAsset;
  await click('Check again');
  assert.equal(row('Fee paid'), 'Not verified');
  await wallet.save(attempt, id);
  flow.close();

  // A reorg restores the original authorization. Retry only its saved bytes.
  Object.assign(slots.get(original.address), before);
  Object.assign(s, { approval, receipt: null, consent: ZeroHash, transactions: [other] });
  const count = surviving.signatures();
  flow = await start(await unlock(0));
  await click('Recent transaction');
  assert.equal(row('Hash'), other);
  await flow.act({ rev: flow.view().rev, op: 'back' });
  await click('Recovery');
  assert.equal((await click('Recovery consent receipt')).title, 'No receipt yet');
  assert.equal(row('Hash'), id);
  assert.equal(row('Estimated fee source'), 'SYS');
  assert.equal(row('Fee paid'), undefined);
  await click('Resend signed transaction');
  assert.equal((await click('Check receipt')).title, 'Transaction confirmed');
  assert.equal(row('Hash'), id);
  assert.equal(surviving.signatures(), count);
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  flow.close();

  flow = await start(await unlock(1));
  assert.ok(!(await click('Recovery')).actions.some(a => a.label === 'Recovery consent receipt'));
});

for (const survivor of ['owner', 'approver', null]) {
  const dual = !!survivor;
  test('rescue screens keep the original address and verify the fresh local keys, consent=' + survivor, async t => {
    const { owner, guardian, fresh, original, contact, s, slots, writes, screen, surviving, request } = await recoverViews(t, survivor);
    const a = await screen(owner), b = await screen(guardian), c = await screen(fresh);
    await a.start();
    await a.click('Show account card');
    const card = a.page().codes;
    await b.read(card);
    await b.click('Review freeze');
    assert.equal(b.prepared().summary.recoveryAction, 'freeze');
    await c.read(card);
    await c.click('Prepare replacement keys');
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
    assert.deepEqual([owner.signatures(), guardian.signatures(), fresh.signatures()], [0, 0, 0]);
    await vote.authorize();
    s.current = details;
    s.frozen = true;
    s.ready = s.now + config.delay;
    if (dual) {
      const spending = await screen(surviving);
      await spending.read(proposal);
      if (survivor === 'approver') {
        assert.ok(!spending.page().actions.some(x => x.label === 'Review owner consent'));
        assert.equal(surviving.signatures(), 0);
      }
      await spending.click(survivor === 'owner' ? 'Review owner consent' : 'Use approval key');
      const consent = spending.prepared();
      assert.equal(consent.summary.role, survivor);
      assert.equal(consent.summary.recoveryAction, 'consent');
      assert.equal(consent.summary.proposal, vote.summary.proposal);
      await consent.authorize();
      s.consent = consent.summary.proposal;
    }
    await b.read(proposal);
    assert.ok(!b.page().actions.some(x => x.label === 'Review completion'));
    const deadline = s.ready + config.window;
    assert.ok(b.page().rows.some(x => x.value === String(deadline)));
    s.now = deadline;
    await b.click('Refresh');
    assert.ok(!b.page().actions.some(x => x.label === 'Review completion'));
    s.now = s.ready;
    await b.click('Refresh');
    await b.click('Review completion');
    const execute = b.prepared();
    assert.equal(execute.summary.recoveryAction, 'execute');
    assert.equal(execute.summary.proposal, vote.summary.proposal);
    await execute.authorize();
    const parameters = '(bytes32,uint64,bytes32,uint64,uint256,bytes32)';
    assert.deepEqual(writes, [
      call('vote' + parameters), ...(dual ? [call('approveRecovery(bytes32)')] : []), call('execute' + parameters),
    ]);
    // The single-key contract clears its recovery module on execution.
    Object.assign(s, { frozen: false, installed: dual, epoch: s.epoch + 1n, consent: ZeroHash, approval: details.nextApproval });
    const active = slots.get(original.address);
    Object.assign(active, { commitment: details.nextCommitment, rotation: details.newRotation,
      approvalRotation: details.approvalRotation });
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
    assert.equal(fresh.signatures(), 0);
  });
}

for (const delay of [0n, 3600n]) {
  test('Guardian QR: protect, send, deploy and enable recovery with delay ' + delay, async t => {
    async function device(seed) {
      const { host, journal, signatures } = await session(t, seed);
      const phrase = Mnemonic.fromEntropy(bytes(seed, 16)).phrase;
      const unlock = () => guardianHdAccess({
        phrase, index: 0, crypto, current() {}, run: host.run,
        accounts: [{ index: 0, address: HDNodeWallet.fromPhrase(phrase).address }],
      });
      return { access: await unlock(), unlock, journal, signatures };
    }
    const a = await device(1), b = await device(2);
    const settings = { ...config, delay: 7200n, window: 10800n };
    const { s, pair, request } = await onChain(a.access, undefined, 0n, settings);
    s.now += settings.delay;
    const remote = await onChain(b.access);
    const sender = a.access.primary.address, local = b.access.primary.address;
    const rpc = (method, params) =>
      ((method === 'eth_call' ? params[0].to : params[0]) === local ? remote.request : request)(method, params);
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
    const invite = await click(owner, 'Show pairing QR');
    await click(approver, 'Approve for another account');
    await click(approver, 'Scan owner invitation');
    assert.equal(row(await scan(approver, invite), 'Owner'), sender);
    await click(approver, 'Use this account');
    await back(owner);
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
    const proof = await click(approver, 'Confirm approval key');
    assert.deepEqual(counts(), [0, 1, 0]);
    await back(owner);
    assert.equal((await click(owner, 'Scan confirmation')).scan.liveOnly, true);
    await scan(owner, proof);
    await click(owner, 'Sign and send');
    assert.deepEqual(counts(), [1, 1, 1]);
    assert.equal((await click(owner, 'Check receipt')).title, 'Transaction confirmed');
    const frames = await encodeGuardianQr({
      client: pair.client, current: () => true, device: { ...contact, role: 'guardian' },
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
          frozen: replacement || kind === 'execute', current: kind === 'execute' ? proposed : null,
          ...(replacement && { module: '0x', previous: fixture({}, settings), replacementAt: s.now + 86400n }),
        }, route);
        s.remote = { account: user.address, ...target };
      }
      const start = counts();
      function expectCounts(ownerSigns, approvals, sends) {
        assert.deepEqual(counts(), [start[0] + ownerSigns, start[1] + approvals, start[2] + sends]);
      }
      async function configure(flow, mismatch = false) {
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
          review = await click(owner, 'Review protection', terms);
        }
        assert.equal(row(review, 'Guardian'), guardian ? sender : contact.address);
        assert.equal(row(review, 'Recovery module'), guardian ? s.remote.pair.recovery : pair.recovery);
        assert.equal(row(review, 'Recovery delay'), '2 hours');
        assert.equal(row(review, 'Recovery window'), '3 hours');
        if (!deploying && !guardian) {
          assert.equal(row(review, 'Spending key required to recover'), 'Yes');
          assert.equal(row(review, 'Key loss'), disable
            ? 'Losing the owner key prevents recovery.' : 'Keep either spending key. Losing both prevents recovery.');
          assert.equal(row(review, 'After a freeze'), disable
            ? 'Only completed recovery restores spending' : 'Both keys can replace the guardian after 5 hours');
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
        assert.equal(row(review, 'Transaction digest'), s.queuedHash);
      }
      const pending = { ...s };
      await click(owner, 'Sign as owner');
      const first = await click(owner, 'Show signature QR');
      owner = await open(a, owner);
      await click(owner, 'Continue approval');
      const plan = await click(owner, 'Show request QR');
      await resumeCompanion();
      await click(approver, delay ? 'Scan queued request' : 'Scan request');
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
      await back(owner);
      const grant = await click(owner, 'Show signature QR');
      assert.deepEqual(grant.display.frames, first.display.frames);
      await click(approver, 'Scan owner signature');
      assert.equal(row(await scan(approver, grant), 'Signing as'), 'Approver');
      expectCounts(delay ? 2 : 1, 0, delay ? 1 : 0);
      await click(approver, 'Sign and send');
      expectCounts(delay ? 2 : 1, 1, delay ? 2 : 1);
      const tx = decodeFrameTransaction(s.raw);
      assert.equal(frameSigningHash(tx), row(review, 'Transaction digest'));
      const app = tx.frames.at(-1);
      if (payment) assert.equal(app.value, 42n);
      else if (guardian) {
        const { action, summary } = await s.remote.pair.prepare(kind, proposed);
        assert.equal(app.target, action.target.toLowerCase());
        assert.equal(app.data, action.data);
        if (proposed) assert.equal(row(review, 'Proposal'), summary.proposal);
        delete s.remote;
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
      assert.equal((await click(approver, 'Check receipt')).title, 'Transaction confirmed');
      if (payment) {
        const { accepted, raw, sends } = s;
        assert.equal(row(await back(approver), 'Account'), local);
        assert.equal((await click(approver, 'Recent transaction')).title, 'No saved transaction');
        Object.assign(s, pending, { accepted, raw: undefined, sends, receipt: null, transactions: [] });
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
    const click = (label, op = 'action') => {
      const page = flow.view();
      const index = page[op + 's'].findIndex(a => a.label === label);
      assert.notEqual(index, -1, page.title + ' missing ' + label);
      return flow.act({ rev: page.rev, op, index });
    };
    const scan = async info => flow.act({ rev: flow.view().rev, op: 'scan', part: (await app.contact(info))[0] });
    const path = paired ? ['Approve for another account', 'Continue with saved owner'] :
      ['Recovery', 'Recover or freeze an account', 'Open saved recovery', 'Open recovered account', 'Recovery'];
    for (const label of path) await click(label);
    const setup = paired ? 'Review recovery setup' : 'Change guardian';
    await click(setup);
    await click('Choose Pali account');
    assert.match((await click('Account 2', 'choice')).error, /different account/);
    const timing = await click('Account 1', 'choice');
    assert.equal(timing.rows[0].value, access.primary.address);
    await flow.act({ rev: timing.rev, op: 'back' });
    await click(setup);
    const { scan: scanner } = await click('Scan guardian QR');
    assert.match((await scan(original)).error, /does not match/);
    assert.deepEqual((await scan(access.primary)).rows, timing.rows);
    assert.equal(scanner.scope.split('/')[2], original.address);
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
      s.frozen = true;
      s.replacementAt = s.now;
      const again = await reopen();
      assert.equal(again.badge, 'Frozen');
      assert.equal(again.rows.find(r => r.label === 'Replacement available').value,
        new Date(Number(s.replacementAt) * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC'));
      assert.match(again.notice, /both keys replace the guardian/);
      assert.ok(!again.actions.some(a => a.label === 'Send'));
      const frozen = await (await openApp()).open(original);
      await assert.rejects(frozen.prepare(transfer), /Guardian action unavailable/);
      await click('Recovery');
      assert.equal((await click('Replace guardian')).title, 'Choose a guardian');
      assert.deepEqual([local.signatures(), s.sends], [0, 0]);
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
    s.epoch++;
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
      await recoverViews(t, null, access);
    slots.set(contact.address, { nonce: 1n, rotation: 0n, approvalRotation: 0n, commitment: commit(contact.initialOwner) });
    const key = choice === 'paired' ? remote.accounts.get() : access.accounts.get(choice);
    s.guardianApproval = commit(await key.guardianOpening('approver', 0n, 0n));
    const a = await screen(owner), c = await screen(fresh);
    await a.start();
    await a.click('Show account card');
    const card = a.page().codes;
    await c.read(card);
    await c.click('Prepare replacement keys');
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
    await click('Choose approval key');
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
        frozen: true, ready: s.now, current: (await c.app.read('rescue/' + original.address)).details,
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

test('early recovery approval uses just the selected surviving key and retries only the original decision', async t => {
  const { owner, surviving, original, slots, s, request } = await recoverViews(t, 'approver');
  Object.assign(s, {
    frozen: true, requireKey: false, delay: 60n, singleFee: 7000000000n,
    current: rescueDetails, retireAt: s.now, ready: s.now + config.delay,
  });
  const before = { commitment: commit(original.initialOwner), nonce: 1n, rotation: 0n, approvalRotation: 0n };
  const approval = s.approval, sent = [];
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
        s.consent = guardianAccount.decodeFunctionData('decideRecovery', tx.frames.at(-1).data).proposal;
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
  s.now = s.ready;
  await assert.rejects(first.authorize());
  assert.equal(owner.signatures(), 0);
  s.now -= config.delay;
  const second = await prepare(surviving, 'approver');
  const { id, lookup } = await second.authorize();
  assert.equal((await lookup(id)).result.intent.actions[0].authorization, 'approver');
  assert.equal(slots.get(original.address).rotation, 0n);
  const fresh = await app(await session(t, 14, surviving.records));
  const receipt = await fresh.read('consentReceipt');
  assert.equal(receipt.id, id);
  assert.equal(receipt.address, original.address);
  slots.set(original.address, before);
  Object.assign(s, { approval, receipt: null, consent: ZeroHash });
  const review = await fresh.open(receipt);
  s.current = { ...rescueDetails, salt: bytes(53) };
  await assert.rejects(review.retry(id));
  s.current = rescueDetails;
  await review.retry(id);
  assert.deepEqual(sent, [s.raw, s.raw]);
  assert.equal(surviving.signatures(), 1);
});

test('retirement resumes the exact owner grant and requires a separately reviewed approval device', async t => {
  const owner = await session(t), approver = await session(t, 2);
  const { panel, s } = await onChain(owner, approver.accounts.get(), 60n);
  Object.assign(s, {
    installed: true, requireKey: false, frozen: true, retireAt: s.now,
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
  await first.authorize();
  const reopened = await panel((await session(t, 1, owner.records)).connected);
  const same = await reopened.open(reopened.primary, undefined, 'paired');
  s.retireAt--;
  await assert.rejects(same.resumeGrant());
  s.retireAt++;
  const saved = await same.resumeGrant();
  const codes = await saved.share();
  const read = permission => scan(done => remote.scanTransfer('plan', done, permission), codes);
  await assert.rejects(read(), /permission/);
  await assert.rejects(read(await remote.recovery.prepare('approve', s.current, 'approver')));
  s.ready++;
  await assert.rejects(read(await remote.recovery.prepare('retire', s.current)));
  s.ready--;
  const permission = await remote.recovery.prepare('retire', remote.state.recoveryState.details);
  const card = await read(permission);
  const changed = JSON.parse(card.value);
  changed.action.details.salt = bytes(53);
  await assert.rejects(remote.importTransfer({ ...card, value: JSON.stringify(changed) }, permission), /replacements/);
  const second = await remote.importTransfer(card, permission);
  for (const key of ['signingHash', 'module', 'epoch', 'proposal', 'opensAt', 'approve', 'nextCommitment', 'nextApproval'])
    assert.equal(second.summary[key], first.summary[key]);
  const grant = await scan(second.scanGrant, await saved.showGrant());
  assert.equal(approver.signatures(), 0);
  assert.equal(s.sends, 0);
  const { id, lookup } = await second.authorize(grant.value);
  Object.assign(s, { installed: false, frozen: false, epoch: s.epoch + 1n });
  assert.equal((await lookup(id)).result.intent.actions[0].approve, false);
  assert.equal(s.sends, 1);
  assert.equal(approver.signatures(), 1);
  assert.equal(owner.signatures(), 1);
});

test('an owner can retire an idle freeze without inventing a proposal or approval key', async t => {
  const { owner, original, slots, s, request, writes } = await recoverViews(t);
  slots.set(original.address, { commitment: commit(original.initialOwner), nonce: 1n, rotation: 0n });
  Object.assign(s, { frozen: true, current: null, retireAt: s.now });
  const local = await (await guardianSession({ ...owner.connected, request }, genesis, () => true)).open();
  const first = await local.prepare({}, await local.recovery.prepare('retire'));
  assert.equal(first.summary.authorization, 'owner');
  assert.equal(first.summary.proposal, ZeroHash);
  assert.equal(first.summary.approve, false);
  assert.equal(first.summary.nextCommitment, undefined);
  await assert.rejects(first.share());
  await first.authorize();
  assert.deepEqual(writes, [guardianAccount.getFunction('decideRecovery').selector]);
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
  s.frozen = true;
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
  await c.click('Prepare replacement keys');
  await c.click('Save and share proposal');
  await restored.read(c.page().codes);
  await restored.click('Save proposal');
  const proposal = await restored.app.read(key);
  assert.ok(proposal.details);
  s.current = proposal.details;
  s.ready = s.now + config.delay;
  const approver = await screen(surviving);
  await approver.read(c.page().codes);
  assert.ok(!approver.page().actions.some(x => x.label === 'Review owner consent'));
  await approver.click('Use approval key');
  assert.equal(approver.prepared().summary.role, 'approver');
  await restored.read(card);
  await restored.click('Save account card');
  assert.deepEqual(await restored.app.read(key), proposal);
  await restored.reopen();
  await restored.click('Show account card');
  assert.deepEqual(restored.page().codes, card);
  s.frozen = false;
  s.installed = false;
  await assert.rejects(restored.reopen(), /no longer active/);
  assert.deepEqual([owner, guardian, again, fresh, surviving].map(x => x.signatures()), [0, 0, 0, 0, 0]);
  assert.deepEqual(writes, []);
});

test('a second recovery proposal requires confirmation and preserves an earlier approved request', async t => {
  const { owner, guardian, fresh, original, s, screen, writes } = await recoverViews(t, 'owner');
  const a = await screen(owner), b = await screen(guardian), c = await screen(fresh);
  await a.start();
  await a.click('Show account card');
  const card = a.page().codes;
  const draft = async () => {
    await c.read(card);
    await c.click('Prepare replacement keys');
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
  await c.click('Save and share proposal');
  await c.click('Replace saved proposal');
  const next = c.page().codes;
  assert.notDeepEqual(next, first);
  await b.read(next);
  await b.click('Save proposal');
  assert.equal(b.page().title, 'Replace saved proposal?');
  Object.assign(s, { frozen: true, ready: s.now, current: (await c.app.read(key)).details, consent: approved });
  await b.click('Replace saved proposal');
  assert.equal(b.page().title, 'Approved proposal saved');
  assert.deepEqual(await b.app.read(key), saved);
  await b.click('Open saved proposal');
  await b.click('Review completion');
  assert.equal(b.prepared().summary.proposal, approved);
  s.now = s.ready + config.window;
  await b.read(next);
  await b.click('Save proposal');
  await b.click('Replace saved proposal');
  assert.deepEqual(await b.app.read(key), await c.app.read(key));
  assert.deepEqual([guardian.signatures(), fresh.signatures(), writes.length], [0, 0, 0]);
});

test('changing the recovery shortcut preserves proposals by address', async t => {
  const { owner, guardian, fresh, original, screen } = await recoverViews(t);
  const a = await screen(owner), b = await screen(guardian), c = await screen(fresh);
  await a.start();
  await a.click('Show account card');
  await c.read(a.page().codes);
  await c.click('Prepare replacement keys');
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

test('a live earlier consent does not offer a second approval for the latest request', async t => {
  const { owner, s, screen, request, writes } = await recoverViews(t, 'owner');
  const prior = bytes(47);
  Object.assign(s, { current: { ...rescueDetails, newRotation: 2n, approvalRotation: 2n }, frozen: true, ready: s.now + config.delay, consent: prior });
  let live = true;
  const page = await screen(owner, (method, params) => {
    if (method === 'eth_call' && params[0].data === call('readyForConsent(bytes32)') + prior.slice(2)) {
      assert.deepEqual(params[1], { blockHash: block, requireCanonical: true });
      return toBeHex(live ? 1n : 0n, 32);
    }
    return request(method, params);
  });
  await page.active();
  assert.equal(page.page().rows.find(r => r.label === 'Earlier approval')?.value, prior);
  assert.match(page.page().notice, /earlier request/);
  assert.ok(!page.page().actions.some(a => /consent|approval key/.test(a.label)));
  live = false;
  await page.click('Refresh');
  await page.click('Review owner consent');
  assert.equal(page.prepared().summary.recoveryAction, 'consent');
  assert.deepEqual([owner.signatures(), writes.length], [0, 0]);
});

for (const required of [false, true]) {
  test('paired approval device reviews a single surviving key, required=' + required, async t => {
    const { owner, original, surviving, contact, s, screen, request, writes } = await recoverViews(t, 'approver');
    await screen(owner);
    Object.assign(s, { current: { ...rescueDetails, newRotation: 2n, approvalRotation: 2n }, frozen: true, ready: s.now + config.delay, requireKey: required });
    const page = await screen(surviving, request, true);
    const enrolled = s.approval;
    s.approval = bytes(19);
    await page.active();
    assert.ok(!page.page().actions.some(a => a.label === 'Use approval key'));
    s.approval = enrolled;
    await page.click('Refresh');
    await page.click('Use approval key');
    assert.match(page.page().notice, /scan the proposal card/);
    const configForAccount = { guardian: contact.address, delay: config.delay, window: config.window };
    await page.app.save('rescue/' + original.address, { info: original, config: configForAccount });
    await page.click('Refresh');
    await page.click('Use approval key');
    const { summary } = page.prepared();
    assert.equal(summary.sender, original.address);
    assert.equal(summary.role, 'approver');
    assert.equal(summary.recoveryAction, required ? 'consent' : 'approve');
    assert.equal(summary.authorization, 'approver');
    assert.equal(summary.proposal, page.page().rows.find(r => r.label === 'Proposal').value);
    if (!required) {
      await page.click('Review owner request');
      assert.equal(page.pairedReview().summary.recoveryAction, 'retire');
    }
    assert.deepEqual([owner.signatures(), surviving.signatures(), writes.length], [0, 0, 0]);
  });
}

for (const protectedMode of [false, true]) {
  test('Guardian home reads the recovery window from zkSYS without an alert or QR, protected=' + protectedMode, async t => {
    const { owner, original, s, slots, request, writes } = await recoverViews(t, protectedMode ? 'owner' : null);
    slots.set(original.address, { commitment: commit(original.initialOwner), nonce: 1n, rotation: 0n, approvalRotation: 0n });
    const details = protectedMode ? rescueDetails : { ...rescueDetails, nextApproval: ZeroHash, approvalRotation: 0n };
    const delay = protectedMode ? 120n : 0n;
    Object.assign(s, {
      current: details, requireKey: false, frozen: true, delay, retireAt: s.now + delay,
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
    assert.equal(page().badge, 'Frozen');
    assert.equal(button('Send'), -1);
    const deadline = page().rows.find(r => r.label === 'Guardian can finish alone');
    assert.equal(Date.parse(deadline.value), Number(s.ready) * 1000);
    const stop = 'Reject and remove guardian';
    await click('Review recovery');
    assert.equal(page().title, 'Review recovery');
    if (protectedMode) {
      assert.equal(button(stop), -1);
      assert.equal(button('Review early approval'), -1);
      s.now = s.retireAt;
      await click('Refresh');
    }
    const proposal = page().rows.find(r => r.label === 'Proposal').value;
    const yes = await click('Review early approval');
    assert.equal(yes.title, 'Allow early recovery');
    assert.equal(yes.rows.find(r => r.label === 'Proposal').value, proposal);
    assert.ok(button('Sign and send') >= 0);
    await back();
    s.now = s.ready;
    await click('Refresh');
    assert.equal(button('Review early approval'), -1);
    assert.match(page().notice, /only works if it confirms first/);
    const decline = await click(stop);
    assert.equal(decline.title, 'Remove guardian and unfreeze');
    assert.equal(decline.rows.find(r => r.label === 'Proposal').value, proposal);
    assert.ok(button(protectedMode ? 'Sign as owner' : 'Sign and send') >= 0);
    await back();
    s.now += config.window;
    await click('Refresh');
    assert.match(page().notice, /expired/);
    assert.ok(button(stop) >= 0);
    Object.assign(s, { ready: 0n, current: null });
    await click('Refresh');
    const idle = await click('Remove guardian and unfreeze');
    assert.ok(!idle.rows.some(r => r.label === 'Proposal' || r.value === 'undefined'));
    await click(protectedMode ? 'Sign as owner' : 'Sign and send');
    if (protectedMode) {
      assert.deepEqual(writes, []);
      await click('Review as approver');
      await click('Sign and send');
    }
    assert.deepEqual(writes, [guardianAccount.getFunction('decideRecovery').selector]);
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
  await sender.rememberPair(await scan(sender.scanPair, card.frames));
  const first = await sender.prepare(protection);
  await assert.rejects(first.authorize(), /Confirm the approval key/);
  const challenge = await scan(peer.scanEnrollment, await first.enrollment.share());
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
