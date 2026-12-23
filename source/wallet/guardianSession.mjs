import { ZeroAddress, ZeroHash, dataSlice, getAddress, id, isHexString, keccak256, toBeHex, toQuantity } from 'ethers';
import { ownerCommitment } from '../../scripts/shrincs-dev/payment-frame.mjs';
import { pairPrivateGuardianFrameRpc, recoverSignedFrame } from './eip8141PrivateRpc.mjs';
import { guardianToken } from './guardianToken.mjs';
import { UnverifiedFrameInclusion } from './frameReceiptStatus.mjs';
import { guardianDeployment } from './guardianDeployment.mjs';
import { guardianRecoveryProfile } from './guardianModule.mjs';
import {
  acceptanceDigest, acceptancePacket, contactKey, contactState, guardianInvite, inviteGuardian, verifyAcceptance,
} from './guardianAcceptance.mjs';
import { lookupGuardianCard, replacementState } from './guardianRescue.mjs';
import { guardianReceiving, installedReplacement } from './guardianReceiving.mjs';
import { guardianEnrollment } from './guardianEnrollment.mjs';
import { prepareGuardianDevice } from './guardianDevice.mjs';
import { matchGuardianRequest, prepareGuardianRequest, guardianReleaseRecord } from './guardianRequest.mjs';
import { encodeGuardianQr, createGuardianQrReader } from './guardianQr.mjs';
import { pairGuardianRecovery, recoveryFor } from './guardianRecovery.mjs';
import { recoveryOptions } from './guardianRecoveryState.mjs';
import { packGuardian, unpackGuardian } from './guardianCustody.mjs';

export { guardianToken };

const activity = 'GuardianActivity(uint8,bytes32,uint256)';
const matching = (receipt, address, event, key) => receipt.logs?.filter(log =>
  !log.removed && log.transactionHash === receipt.transactionHash && log.blockHash === receipt.blockHash &&
  getAddress(log.address) === address && Array.isArray(log.topics) && log.topics.length === 3 &&
  log.topics[0] === id(event) && log.topics[1] === toBeHex(key, 32)) ?? [];

// freeze(epoch) clears the queue at inclusion. The reviewed queue can change in flight.
export function frozenQueue(receipt, account) {
  const logs = matching(receipt, account, activity, 5);
  if (logs.length !== 1) return;
  const { topics, data } = logs[0];
  if (isHexString(topics[2], 32) && isHexString(data, 32) && BigInt(data) > 0n) return topics[2];
}

function matchesHandoffCall({ action }, intent) {
  const call = intent?.actions?.[0];
  return call?.authorization === 'dual' && call.to === action.target &&
    call.data === action.data && BigInt(call.value) === action.value;
}

async function handoffEffect(request, { review, summary }, { receipt, intent, guardian }) {
  const { sender, action, signingHash } = review;
  if (!matchesHandoffCall(review, intent)) return false;
  if (receipt.status === '0x0') return true;
  // The approval event is emitted before the application frame. Require the
  // successful action as well, including the actual token transfer if relevant.
  const emitted = (address, event, a, b, data) => matching(receipt, address, event, a).some(log =>
    log.topics[2] === b && (data === undefined ? BigInt(log.data) > 0n : log.data === data));
  const cancel = action.kind === 'cancelProtected', retire = action.kind === 'decideRecovery';
  if (guardian.queuedHash !== ZeroHash || guardian.readyAt ||
      !emitted(sender, activity, cancel ? 4 : retire ? 9 : 3,
        cancel ? action.queuedHash : retire ? action.proposal : signingHash,
        retire ? toBeHex(action.epoch, 32) : ZeroHash)) return false;
  if (action.kind === 'setGuardianPolicy')
    return ['recovery', 'requireSpendingKey', 'delay', 'maxSingleFee'].every(k => action[k] === guardian[k]);
  const { recoveryAction: op, recoveryAccount: account, proposal } = summary;
  if (op === 'freeze') return frozenQueue(receipt, account) !== undefined;
  if (op === 'vote') return emitted(account, activity, 6, proposal);
  if (op === 'execute') return emitted(account, activity, 8, proposal, ZeroHash);
  if (op === 'deploy' || op === 'deployReplacement') {
    const { recovery, recoveryHash } = guardianRecoveryProfile({
      account, guardian: summary.recoveryGuardian, delay: BigInt(summary.recoveryDelay), window: BigInt(summary.recoveryWindow),
    });
    return recovery === summary.recoveryModule && keccak256(await request('eth_getCode', [
      recovery, { blockHash: receipt.blockHash, requireCanonical: true },
    ])) === recoveryHash;
  }
  return action.target !== guardianToken.address || action.data === '0x' ||
    emitted(action.target, 'Transfer(address,address,uint256)', sender, dataSlice(action.data, 4, 36), dataSlice(action.data, 36));
}

const chainId = guardianDeployment.chainId;
const guardianActions = ['deployReplacement', 'freeze', 'vote', 'execute'];
const limits = {
  deploy: { execution: 120000n, state: 500000n },
  verify: { execution: 150000n, state: 500000n },
  rotate: { execution: 128000n, state: 200000n },
  send: { execution: 400000n, state: 1000000n },
};

export function guardianFee(state, deploy = false) {
  return 2n * state.baseFee * (deploy ? 11000000n : 4000000n);
}

function quote(state, deploy, capped) {
  const cap = guardianFee(state, deploy);
  const ceiling = state.guardian.maxSingleFee;
  const maxFee = capped && ceiling < cap ? ceiling : cap;
  return {
    fees: { maxFee, tip: 0n },
    // One account, one guardian slot and 4,906 runtime bytes cost 7,787,700 state gas.
    limits: deploy ? { ...limits, send: { ...limits.send, state: 8000000n } } : limits,
  };
}

// Scope each approval to one open panel and the exact summary presented there.
// A scanned plan, an alert and a persisted public key cannot authorize a signer.
export async function guardianSession(host, expectedGenesisHash, current) {
  const { request, accounts, verify, vault } = host;
  const pins = { ...guardianDeployment, expectedGenesisHash };
  const base = pairPrivateGuardianFrameRpc(request, pins);
  const genesis = base.genesis;
  const primary = accounts.describe ? await accounts.describe('primary') : (await accounts.list())[0];
  const active = () => host.current() && current();
  function check() {
    if (!active()) throw Error('Open Guardian again to continue.');
  }
  const key = (name) => id(['guardian.v1', genesis, primary.address, name].join('/'));
  async function read(name) {
    check();
    const text = await vault.readSealed(key(name));
    check();
    return text == null ? undefined : unpackGuardian(text);
  }
  async function save(name, value) {
    check();
    if (await vault.writeSealed(key(name), packGuardian(value)) !== true)
      throw Error('Guardian could not save the review.');
    check();
  }
  const identity = (info) => ({ ...info, chainId, genesis });
  const role = (info, name) => ({ ...identity(info), role: name });
  const contactContext = { client: base, current: active };
  const contact = (info = primary) => encodeGuardianQr({ ...contactContext, device: role(info, 'guardian') }, 'contact');
  function scanInvitation(done) {
    return createGuardianQrReader({ ...contactContext, device: role({}, 'approver') }, 'pair', done);
  }

  const contactQr = (address, sending, enrollment) => ({
    ...contactContext, device: role({ address }, sending ? 'owner' : 'guardian'), enrollment,
  });
  async function incoming(address, invite, name, id) {
    check();
    const s = guardianInvite(invite, genesis, address);
    const { client } = pairGuardianRecovery(request, pins, {
      account: s.sender, guardian: address, delay: s.recoveryDelay, window: s.recoveryWindow,
    });
    const state = await contactState(client, s);
    const key = contactKey(state, name);
    const job = { invite, address, genesis, key, state, index: null };
    const account = accounts.get(id);
    const opening = await account.guardianOpening(name, key.generation, key.rotation);
    const expected = acceptanceDigest(job, opening);
    const summary = Object.freeze({ ...s, role: name });
    const device = account.guardianDevice(client, {
      ...role({ address }, name), generation: 0n, current: active, verify, approve: value => value === summary,
    });
    check();
    return {
      summary,
      async confirm() {
        check();
        const fresh = { ...job, state: await contactState(client, s) };
        if (expected !== acceptanceDigest(fresh, opening))
          throw Error('Check the guardian invitation and account again.');
        check();
        return device.acceptGuardian(fresh, summary);
      },
    };
  }

  // Collect only for a new module, at final owner review. A previously signed
  // grant can resume without fresh signatures. A queue confers no authority.
  async function confirmations(client, summary) {
    const guardian = summary.recoveryGuardian;
    const invite = inviteGuardian(summary);
    const terms = guardianInvite(invite, genesis, guardian);
    const state = await contactState(client, terms);
    const people = await accounts.list();
    const holder = people.find(p => p.address === guardian);
    const context = contactQr(guardian, true, invite);
    const roles = state.guardian.approvalCommitment === ZeroHash ? ['owner'] : ['owner', 'approver'];
    const proofs = [];
    let step;
    function makeStep(name, selected) {
      const job = { address: guardian, genesis, state, index: null, invite, key: contactKey(state, name) };
      const local = name === 'owner' ? holder : selected ?? people.find(p => p.id === localApprover);
      const current = Object.freeze({
        guardian, role: name, local: local?.label, approvalAccount: selected?.address,
        // Another HD account has its own vault. Check the chosen key without changing either account.
        choices: !local && holder && name === 'approver' ? people.map(person => ({
          label: person.label, address: person.address,
          async select() {
            const opening = await accounts.get(person.id).guardianOpening(name, job.key.generation, job.key.rotation);
            check();
            if (step !== current) throw Error('Check the guardian invitation and account again.');
            try { acceptanceDigest(job, opening); } catch { return false; }
            step = makeStep(name, person);
            return true;
          },
        })) : undefined,
        share: () => encodeGuardianQr(context, 'invite', invite),
        scan: done => createGuardianQrReader(context, 'accept', done),
        async confirm(response) {
          check();
          if (step !== current) throw Error('Check the guardian invitation and account again.');
          if (response === undefined && local)
            response = await (await incoming(guardian, invite, name, local.id)).confirm();
          const hash = await verifyAcceptance(job, response, verify);
          const { publicKey, salt } = acceptancePacket(response);
          check();
          if (step !== current || proofs.some(p => p.opening.publicKey === publicKey))
            throw Error('Check the guardian invitation and account again.');
          proofs.push({ key: job.key, hash, opening: { publicKey, salt } });
          step = proofs.length < roles.length ? makeStep(roles[proofs.length]) : undefined;
        },
      });
      return current;
    }
    const localApprover = holder?.id === 'primary' && roles.length > 1
      ? await read('approval/' + guardian) ?? 'primary' : undefined;
    step = makeStep('owner');
    return {
      get step() { return step; },
      async check() {
        if (step) throw Error('Confirm the new guardian before signing.');
        const now = await contactState(client, terms);
        if ((now.guardian.approvalCommitment === ZeroHash) !== (proofs.length === 1) ||
            proofs.some(p => p.hash !== acceptanceDigest({ index: null, invite, address: guardian,
              genesis, state: now, key: p.key }, p.opening)))
          throw Error('Check the guardian invitation and account again.');
      },
    };
  }

  async function open(info = primary, config, approver = 'primary') {
    check();
    const { address } = info;
    const saved = config ?? await read('recovery/' + address);
    // Removing a guardian advances the epoch. An earlier enrollment must
    // not reappear as unfinished setup on this device.
    const readState = () => base.readAccount(address, undefined, true, undefined, undefined, !!saved);
    const state = await readState();
    const g = state.guardian;
    const draft = saved?.epoch === g.recoveryEpoch ? saved : undefined;
    check();
    // An installed contact survives a seed-only restore. A draft for a
    // different module is never the authority for the current guardian.
    const stored = config ? {
      ...config,
      delay: config.delay ?? g.recoveryDelay,
      window: config.window ?? g.recoveryWindow,
    } : g.recovery === ZeroAddress ? draft : {
      guardian: g.singleGuardian, delay: g.recoveryDelay, window: g.recoveryWindow,
      ...(saved?.guardian === g.singleGuardian && { guardianBirth: saved.guardianBirth }),
    };
    const pair = (contact) => pairGuardianRecovery(request, pins, {
      account: address, guardian: contact.guardian, delay: contact.delay, window: contact.window,
      guardianBirth: contact.guardianBirth ??
        (saved?.guardian === contact.guardian ? saved.guardianBirth : undefined),
    });
    const recovery = stored && pair(stored);
    const client = recovery?.client ?? base;
    async function recoveryPermission(kind, target, details) {
      check();
      if (kind === 'replace' && recovery) return recovery.prepare(kind);
      if (kind === 'enable' && recovery && dual) {
        if (target.protected === false)
          return recovery.prepare(kind, { ...target, approvalRotation: 0n, approvalCommitment: ZeroHash });
        // The companion must derive the post-rotation key locally before scanning the owner’s plan.
        const { rotation, next } = await (await enrollment(await readPair())).card('approver');
        const approvalRotation = rotation + 1n;
        return recovery.prepare(kind, {
          ...target, approver: next, approvalRotation,
          approvalCommitment: ownerCommitment(chainId, approvalRotation, next.salt, next.publicKey),
        });
      }
      if (!guardianActions.includes(kind)) throw Error('Unknown Guardian action.');
      // A contact always pays and signs with its own enrolled account, even
      // when the target has a different policy or is frozen.
      const account = getAddress(target?.account);
      const { guardian } = await base.readAccount(account);
      check();
      return pairGuardianRecovery(request, pins, {
        account, guardian: address, guardianBirth: info.initialOwner ? info : undefined,
        guardianClient: client, delay: guardian.recoveryDelay, window: guardian.recoveryWindow,
      }).prepare(kind, details);
    }
    const dual = g.approvalCommitment !== ZeroHash;
    const local = (name) => ({ account: accounts.get(name), generation: 0n });
    const readPair = () => approver === 'paired' ? read('pair/' + address) : undefined;
    function enrollment(reviewedPair) {
      return guardianEnrollment(client, {
        ...identity(info),
        owner: info.initialOwner ? local('primary') : undefined,
        approver: approver === 'paired' ? (reviewedPair && { reviewedPair }) : {
          ...local(approver), rotation: state.nonce,
        },
      });
    }
    function qr(name) {
      return { client, current: active, device: role(info, name) };
    }
    async function showCard(name) {
      const card = await (await enrollment(await readPair())).card(name);
      return {
        frames: await encodeGuardianQr(qr(name), 'pair', card),
        commitment: ownerCommitment(chainId, card.rotation, card.current.salt, card.current.publicKey),
      };
    }
    function scanPair(done) {
      return createGuardianQrReader(qr('owner'), 'pair', done);
    }
    const scanContact = done => createGuardianQrReader(qr('owner'), 'contact', done);
    const scanGuardianInvite = done => createGuardianQrReader(contactQr(address, false), 'invite', done);
    async function acceptGuardianInvite(invite, name) {
      const proof = await incoming(address, invite, name, name === 'owner' ? 'primary' : approver);
      return {
        summary: proof.summary,
        async confirm() {
          return encodeGuardianQr(contactQr(address, false, invite), 'accept', await proof.confirm());
        },
      };
    }
    const scanEnrollment = done => createGuardianQrReader(qr('approver'), 'enroll', done);
    async function confirmKey(bytes) {
      const selected = signer('approver');
      const proof = await selected.device.enrollment(bytes);
      return {
        summary: proof.summary,
        async confirm() {
          selected.accept(proof.summary);
          return proof.confirm();
        },
        share: signature => encodeGuardianQr({ ...qr('approver'), enrollment: bytes }, 'confirm', signature),
      };
    }
    async function rememberPair(pair, expectedApproverAddress) {
      await guardianEnrollment(client, { ...identity(info), approver: { reviewedPair: pair } });
      if (dual && (pair.value.commitment !== g.approvalCommitment ||
          pair.value.rotation !== g.approvalRotation))
        throw Error('The approval key differs from the one on this account.');
      const contact = expectedApproverAddress && getAddress(expectedApproverAddress);
      await save('pair/' + address, contact ? { ...pair, approverAddress: contact } : pair);
    }
    function rememberRecovery() {
      if (!recovery) throw Error('Choose a recovery account.');
      return save('recovery/' + address, { ...stored, epoch: g.recoveryEpoch });
    }
    async function recoveryForPlan(action) {
      if (action.kind === 'setGuardianPolicy' && action.recovery !== ZeroAddress) {
        if (!recovery) throw Error('Verify the recovery account first.');
        return recovery.prepare('enable', action);
      }
    }

    // Only a signed transaction is journalled here. The owner's partial proof
    // is saved separately so a closed QR screen never asks for a second use.
    function signer(name, actor = client) {
      const which = name === 'approver' ? approver : 'primary';
      let approved;
      const device = accounts.get(which).guardianDevice(actor, {
        ...role(info, name), generation: 0n, current: active, verify, token: guardianToken,
        approve: (summary) => approved === summary,
      });
      return { device, accept(summary) { approved = summary; } };
    }
    const entry = (tag, nonce) => tag + '/' + address + '/' + nonce;
    const reference = (id, review) => ({
      genesis, id, frame: {
        signingHash: review.signingHash, sender: address, nonce: review.nonce, rotation: review.rotation,
        currentOwner: review.currentOwner, successor: review.nextOwner,
        maxFee: review.maxFee, deployment: review.factory !== null,
      },
    });
    async function review(plan, name, permission, { supplied, prior, imported, actor = client, approverAddress } = {}) {
      const selected = signer(name, actor);
      const { device } = selected;
      const queued = plan?.action?.kind === 'queueProtected';
      let prepared;
      if (!plan) {
        prepared = await matchGuardianRequest(actor, device, vault, {
          importRequest: supplied, recoveryAction: permission,
        });
        if (!prepared.summary) return { status: prepared.status };
      } else {
        prepared = queued
          ? await prepareGuardianRequest(actor, plan, device, vault, permission)
          : await prepareGuardianDevice(actor, plan, device, permission, approverAddress);
      }
      check();
      const { summary, review: approval } = prepared;
      const { signingHash, nonce } = approval;
      const two = summary.authorization === 'dual';
      const { queuedHash } = approval.guardian;
      if ((prior && (!two || prior.plan !== prepared.plan || prior.queuedHash !== queuedHash ||
          prior.grant.genesis !== genesis || prior.grant.signingHash !== signingHash)) ||
          (imported && summary.kind === 'cancelProtected' && imported.summary?.queuedHash !== queuedHash))
        throw Error('The Guardian request changed. Review it again.');
      const terms = permission && { action: permission.action, summary: permission.summary };
      const context = { client: actor, current: active, device, prepared, recoveryAction: permission };
      const delayed = approval.guardian.queuedHash === signingHash;
      const kind = delayed ? 'request' : 'plan';
      const share = grant => encodeGuardianQr(context, kind,
        delayed ? guardianReleaseRecord(prepared) : prepared.plan, grant);

      const acceptance = !prior && name === 'owner' && !summary.release &&
        ['enable', 'replace'].includes(summary.recoveryAction) &&
        summary.recoveryModule !== summary.guardian.recovery
          ? await confirmations(actor, summary) : undefined;
      async function authorize(grant) {
        check();
        if (acceptance) await acceptance.check();
        check();
        selected.accept(summary);
        if (actor === client && ['enable', 'deploy'].includes(terms?.summary.recoveryAction))
          await rememberRecovery();
        if (queued && terms) await save('permission/' + summary.release.signingHash, terms);
        const signed = await prepared.authorize(grant);
        check();
        if (two && name === 'owner') {
          const saved = { plan: prepared.plan, grant: signed, queuedHash, terms };
          await save(entry('partial', nonce), saved);
          return partial(saved);
        }
        const tx = await prepared.broadcast(signed, async record => {
          // The first role can belong to another device. Each device durably
          // consumes its own leaf before signing. This record cannot reissue it.
          const ref = reference(record.id, approval);
          recoverSignedFrame(ref, record.raw, genesis, chainId);
          await save(entry('signed', ref.id), {
            ref, raw: record.raw, review: approval, summary,
            ...(terms && { terms }),
          });
          await save(entry('attempt', nonce), ref.id);
          await save('receipt/' + address, ref.id);
          // An approval device can submit for another account. Keep its receipt separate from local sends.
          if (address !== primary.address && approval.action.kind === 'decideRecovery')
            await save('decisionReceipt', {
              address, initCodeHash: info.initCodeHash, id: ref.id, recoveryAction: summary.recoveryAction,
            });
        });
        return { id: tx, info: { address }, lookup, retry };
      }
      function partial(saved) {
        const { grant } = saved;
        return {
          // A guardian acting for another account uses its own approval device.
          kind, summary, paired: approver === 'paired',
          async share() {
            // A stale or offline QR must leave the last receipt intact.
            const frames = await share(grant);
            // Another window may already have saved the signed transaction ID.
            if (await submitted(approval.signingHash, approval.nonce)) return frames;
            await save('receipt/' + address, { review: approval, summary, ownerProof: keccak256(grant.signature) });
            return frames;
          },
          async second() {
            const next = await review(prepared.plan, 'approver', permission, { prior: saved, actor });
            return { ...next, grant };
          },
        };
      }
      if (prior && name === 'owner') return partial(prior);
      const proof = prepared.enrollment;
      let enrollment;
      if (proof) {
        const context = { ...qr('owner'), enrollment: proof.bytes };
        enrollment = approver === 'paired' ? {
          share: () => encodeGuardianQr(context, 'enroll', proof.bytes),
          scan: done => createGuardianQrReader(context, 'confirm', done),
          confirm: proof.confirm,
        } : {
          async confirm() {
            const local = await confirmKey(proof.bytes);
            await proof.confirm(await local.confirm());
          },
        };
      }
      return { summary, status: prepared.status, authorize, share: () => share(), kind, enrollment,
        get acceptance() { return acceptance?.step; } };
    }
    async function prepare(input, permission) {
      const action = permission?.action ?? input.action;
      const signer = permission?.action.signer;
      const deploy = ['deploy', 'deployReplacement'].includes(permission?.summary.recoveryAction);
      const wait = g.delay > 0n && !g.frozen &&
        !['cancelProtected', 'decideRecovery'].includes(action?.kind);
      // Read the expected holder and role card together, even if another
      // window changes the saved pairing during the funding quote.
      const pair = await readPair();
      const setup = await enrollment(pair);
      const plan = await setup.prepare({
        ...(permission ? { recoveryAction: permission } : input),
        ...quote(state, deploy, dual && !!signer),
        ...(wait && { queue: quote(state, false, true) }),
      });
      if (plan.action.kind === 'cancelProtected' && plan.action.queuedHash !== g.queuedHash)
        throw Error('The Guardian request changed. Review it again.');
      const requested = plan.action.release?.action ?? plan.action;
      return review(plan, signer ?? 'owner', permission ?? await recoveryForPlan(requested),
        { approverAddress: pair?.approverAddress });
    }
    // After a rewind, first offer the exact attempt at the restored nonce.
    // A later attempt must not destroy the preceding authorization.
    async function currentReceiptId(nonce) {
      return await read(entry('attempt', nonce)) ?? await read('receipt/' + address);
    }
    async function receipt(id) {
      if (typeof id !== 'string') return;
      const saved = await read(entry('signed', id));
      const { ref, raw, review, summary } = saved;
      if (typeof raw !== 'string' || !raw || ref.id !== id || review.sender !== getAddress(address) ||
          review.initCodeHash !== info.initCodeHash || summary.signingHash !== review.signingHash)
        throw Error('Saved Guardian transaction does not match this account.');
      return saved;
    }
    // Reuse only the state verified for this open account's overview.
    let overview, pinnedHandoff;
    async function handoffReceipt(fromHome = false, expectedId, expectedDigest) {
      const latest = await read('receipt/' + address);
      if (expectedDigest && typeof latest === 'string') {
        const local = await localHandoff(latest, expectedDigest, expectedId);
        if (local) return local;
      }
      return verifyHandoff(latest, fromHome, expectedId, expectedDigest);
    }
    async function handoffRecord(id, digest, nonce) {
      const signedRecord = await receipt(id);
      if (
        !signedRecord ||
        signedRecord.review.signingHash !== digest ||
        (nonce !== undefined && signedRecord.review.nonce !== nonce) ||
        signedRecord.summary.authorization !== 'dual'
      ) return;
      return signedRecord;
    }
    async function localHandoff(id, digest, expectedId, nonce) {
      if (expectedId && expectedId !== id) return;
      const signedRecord = await handoffRecord(id, digest, nonce);
      if (!signedRecord) return;
      // Only the local transaction screen can offer a resend.
      const result = await localReceipt(signedRecord, false);
      return { ...result, handoff: true };
    }
    async function handoffRaw(hash, review) {
      try {
        const raw = await request('eth_getRawTransactionByHash', [hash]);
        if (raw != null) return raw;
      } catch {
        check();
      }
      // The index can catch up before raw history. A local copy can supply
      // the same envelope, but must pass every indexed receipt check below.
      const attempt = await read(entry('attempt', review.nonce));
      if (attempt !== hash) return;
      const local = await handoffRecord(attempt, review.signingHash, review.nonce);
      return local?.raw;
    }
    async function verifyHandoff(saved, fromHome, expectedId, expectedDigest) {
      if (expectedDigest && (!saved?.ownerProof || saved.review.signingHash !== expectedDigest))
        return { handoff: true, id: expectedId, unavailable: true };
      if (!saved?.ownerProof) return;
      const { ownerProof, review, summary } = saved;
      if (review.sender !== getAddress(address) || review.initCodeHash !== info.initCodeHash ||
          summary.signingHash !== review.signingHash || summary.authorization !== 'dual')
        throw Error('Saved Guardian transaction does not match this account.');
      const waiting = { handoff: true, summary };
      const unavailable = { ...waiting, unavailable: true };
      let matched;
      try {
        // The sender index can point to a pending or replacement transaction.
        // Recheck the signed bytes, receipt and canonical state on every reopen.
        let found, indexUnavailable = false;
        try {
          found = await request('eth_getTransactionBySenderAndNonce', [address, toQuantity(review.nonce)]);
        } catch {
          check();
          indexUnavailable = true;
        }
        // A QR write can finish after a concurrent local submission. Its signed
        // attempt survives at the original nonce even after the account advances.
        if (!found?.blockHash) {
          const attempt = await read(entry('attempt', review.nonce));
          const local = await localHandoff(attempt, review.signingHash, expectedId, review.nonce);
          // Keep the local inclusion warning or read error distinct from a pending receipt.
          if (local?.result || local?.inclusion || local?.unavailable) return local;
          if (indexUnavailable) return unavailable;
        }
        // Sharing the next request replaces this journal entry. Without a mined
        // result, only a previously matched handoff can supply a pinned hash's details.
        const marker = packGuardian(saved);
        if (expectedId) {
          const id = found?.blockHash ? found.hash :
            pinnedHandoff?.marker === marker ? pinnedHandoff.id : undefined;
          if (id !== expectedId) return { handoff: true, id: expectedId, unavailable: true };
        }
        if (!found?.blockHash) return waiting;
        const raw = found.raw ?? await handoffRaw(found.hash, review);
        if (raw == null) return unavailable;
        const ref = reference(found.hash, review);
        const tx = recoverSignedFrame(ref, raw, genesis, chainId);
        if (keccak256(dataSlice(tx.frames[0].data, 112)) !== ownerProof) return unavailable;
        matched = { id: ref.id, hash: found.blockHash };
        pinnedHandoff = { id: ref.id, marker };
        if (fromHome && overview?.id === ref.id && overview.block === found.blockHash &&
            overview.marker === marker) {
          const result = unpackGuardian(overview.verified);
          const { blockHash, blockNumber, transactionIndex } = result.receipt;
          const [network, first, current, header] = await Promise.all([
            request('eth_chainId', []), request('eth_getBlockByNumber', ['0x0', false]),
            request('eth_getTransactionReceipt', [ref.id]),
            request('eth_getBlockByNumber', [blockNumber, false]),
          ]);
          if (network !== toQuantity(chainId) || first?.hash !== genesis) return unavailable;
          if (current === null) return waiting;
          if (header?.hash !== blockHash || header.number !== blockNumber || !Array.isArray(header.transactions) ||
              header.transactions[Number(transactionIndex)] !== ref.id) return unavailable;
          if (packGuardian(current) === packGuardian(result.receipt))
            return { ...waiting, id: ref.id, result };
        }
        const result = await client.lookupSaved(ref, review, raw);
        if (result === null) return waiting;
        if (result.receipt.blockHash !== found.blockHash || !await handoffEffect(request, saved, result))
          return unavailable;
        overview = { id: ref.id, block: found.blockHash, marker, verified: packGuardian(result) };
        return { ...waiting, id: ref.id, result };
      } catch (error) {
        if (matched && error instanceof UnverifiedFrameInclusion &&
            error.inclusion.id === matched.id && error.inclusion.hash === matched.hash &&
            matchesHandoffCall(review, error.intent))
          return { ...waiting, id: matched.id, inclusion: error.inclusion };
        return unavailable;
      } finally { check(); }
    }
    async function lookup(submittedId, fromHome = false) {
      // A menu can stay open across a nonce change. Only an explicit hash
      // should bypass current selection, including on subsequent refreshes.
      let id = submittedId;
      if (id == null) {
        try {
          id = await currentReceiptId(await base.readNonce(address));
          // A local submission can fill an empty slot or replace a QR while
          // the menu opens. Only the initial selection follows that update.
          if (typeof id !== 'string') id = await read('receipt/' + address);
        } catch {
          check();
          return { unavailable: true };
        }
        if (typeof id !== 'string') return verifyHandoff(id, fromHome);
      }
      const saved = await receipt(id);
      if (saved) return localReceipt(saved);
    }
    async function localReceipt(signedRecord, checkResend = true) {
      const { ref, raw, review: signedReview, summary } = signedRecord;
      try {
        const result = await client.lookupSaved(ref, signedReview, raw);
        // Keep the displayed hash pinned. Both the nonce and its journal entry
        // can change while the receipt is open, including after a rewind.
        if (result === null && checkResend) {
          const { nonce } = await readState();
          const currentAttempt =
            signedReview.nonce === nonce &&
            ref.id === (await currentReceiptId(nonce));
          return { id: ref.id, result, summary, currentAttempt };
        }
        return { id: ref.id, result, summary };
      } catch (error) {
        if (error instanceof UnverifiedFrameInclusion && error.inclusion.id === ref.id)
          return { id: ref.id, summary, inclusion: error.inclusion };
        return { id: ref.id, summary, unavailable: true };
      } finally { check(); }
    }
    async function retry(id) {
      const { nonce } = await readState();
      const saved = await receipt(await currentReceiptId(nonce));
      if (!saved || saved.ref.id !== id)
        throw Error('Review the saved Guardian transaction again.');
      const { ref, raw, review } = saved;
      if (await client.lookupSaved(ref, review, raw))
        throw Error('This transaction is already included.');
      const { actor, permission } = await restorePermission(saved.terms);
      if (permission) recoveryFor(actor, review, permission);
      check();
      return actor.resubmitExact(ref, raw, check, undefined, review);
    }
    // Restore only public terms. Each unlock requires fresh, locally verified permission.
    async function restorePermission(terms) {
      if (!terms) return { actor: client };
      const { action, summary } = terms;
      const { recoveryAction: kind, recoveryAccount: account } = summary;
      let actor = client, permission;
      if (guardianActions.includes(kind)) {
        permission = await recoveryPermission(kind, { account }, summary);
      } else if (kind === 'approve' || kind === 'retire') {
        if (account !== address || recovery?.recovery !== g.recovery || summary.recoveryModule !== g.recovery)
          throw Error('Verify the recovery account first.');
        permission = await recovery.prepare(kind, action.details, action.signer);
      } else {
        if (!['deploy', 'enable', 'replace'].includes(kind) || account !== address ||
            (config && recovery?.recovery !== summary.recoveryModule))
          throw Error('Verify the recovery account first.');
        // After a restart the active module can still be the old one. Rebuild
        // the pending pair from its exact saved public review, never from QR.
        const selected = recovery?.recovery === summary.recoveryModule ? recovery : pair({
          guardian: summary.recoveryGuardian, delay: summary.recoveryDelay, window: summary.recoveryWindow,
        });
        actor = selected.client;
        permission = await selected.prepare(kind, action);
      }
      check();
      if (permission.sender !== address || packGuardian(permission.action) !== packGuardian(action) ||
          packGuardian(permission.summary) !== packGuardian(summary))
        throw Error('Review the recovery configuration again.');
      return { actor, permission };
    }
    // A rewind can expose the owner's saved partial at a nonce where both
    // keys already signed. Only the identical request should use that receipt.
    async function submitted(digest, nonce = state.nonce) {
      const id = await read(entry('attempt', nonce));
      const signed = id && (await read(entry('signed', id)));
      return signed?.review.nonce === nonce && signed.review.signingHash === digest;
    }
    async function pending(supplied, explicitPermission) {
      const { actor, permission } = explicitPermission
        ? { actor: client, permission: explicitPermission }
        : await restorePermission(await read('permission/' + g.queuedHash));
      return review(undefined, 'owner', permission, { supplied, actor });
    }
    async function resumeGrant() {
      const prior = await read(entry('partial', state.nonce));
      if (!prior || await submitted(prior.grant.signingHash)) return;
      const { actor, permission } = await restorePermission(prior.terms);
      return review(prior.plan, 'owner', permission, { prior, actor });
    }
    function scanTransfer(kind, done, permission) {
      const { device } = signer('approver');
      return createGuardianQrReader({ ...qr('approver'), device, recoveryAction: permission }, kind, done);
    }
    function importTransfer(record, permission) {
      if (record.kind === 'request') return review(undefined, 'approver', permission, { supplied: record.value });
      if (record.kind === 'plan') return review(record.value, 'approver', permission, { imported: record });
      throw Error('Choose a Guardian transfer.');
    }
    return { info, client, state, recovery, stored, approver, prepare, recoveryPermission, rememberRecovery, showCard,
      scanContact, scanGuardianInvite, acceptGuardianInvite, scanPair, rememberPair, scanEnrollment, confirmKey, pending, submitted, lookup, retry, scanTransfer, importTransfer, resumeGrant, handoffReceipt };
  }
  function prove(id, info, name, details, state, challenge) {
    const device = accounts.get(id).guardianDevice(base, {
      ...role(info, name), generation: 0n, current: active, verify, approve: value => value === details,
    });
    return device.confirmReplacement(details, state.guardian, challenge);
  }
  const receiving = guardianReceiving({ base, accounts, role, check, verify, prove });
  async function choiceFor({ info, summary }, draft) {
    if (draft?.id === 'paired') {
      if (!receiving.matches(draft, summary.proposal)) throw Error('Confirm the replacement approval key again.');
      return draft;
    }
    if (draft) return draft;
    const saved = (await read('rescue/' + info.address))?.approval;
    if (saved?.proposal === summary.proposal) return saved;
    return { id: 'primary' };
  }
  async function confirmRescue(card, state, draft) {
    const { info, details, summary } = card;
    const choice = await choiceFor(card, draft);
    async function recheck() {
      const fresh = await base.readAccount(info.address);
      check();
      if (fresh.nonce !== state.nonce || fresh.commitment !== state.commitment ||
          fresh.recoveryState?.proposal !== state.recoveryState?.proposal ||
          Object.keys(state.guardian).some(key => fresh.guardian?.[key] !== state.guardian[key]) ||
          !recoveryOptions(fresh, details).draft ||
          (choice.id === 'paired' && (choice.stamp !== replacementState(summary, fresh) ||
            choice.pair.value.commitment !== details.nextApproval)))
        throw Error('Recovery changed. Review the new keys again.');
    }
    await recheck();
    await prove('primary', info, 'owner', details, state);
    if (details.nextApproval !== ZeroHash && choice.id !== 'paired')
      await prove(choice.id, info, 'approver', details, state);
    await recheck();
    if (details.nextApproval !== ZeroHash)
      return { proposal: summary.proposal, id: choice.id, pair: choice.pair, stamp: choice.stamp };
  }

  async function confirmsApproval(info, details, id = 'primary') {
    check();
    let account;
    try { account = accounts.get(id); }
    catch { check(); return false; }
    const setup = await guardianEnrollment(base, {
      ...identity(info), approver: { account, generation: 0n },
    });
    const card = await setup.card('approver', state => installedReplacement(details, state));
    check();
    return !!card;
  }

  // A saved proposal can describe an earlier policy. Only select its approval
  // account when both installed roles match, without requiring it to open the owner.
  async function restoreApprover(info, state) {
    const { address } = info;
    const key = 'rescue/' + address;
    const record = await read(key);
    const { approval, details } = record ?? {};
    if (!approval || !installedReplacement(details, state)) return;
    if (approval.id === 'paired') {
      const target = await open(info, undefined, approval.id);
      if (!installedReplacement(details, target.state)) return;
      await target.rememberPair(approval.pair);
    } else if (!await confirmsApproval(info, details, approval.id)) return;
    await save('approval/' + address, approval.id);
    await save(key, { info: record.info, config: record.config, details });
  }
  async function lookupRecovery(address) {
    check();
    const result = await lookupGuardianCard(base, request, address);
    check();
    return result;
  }
  return { primary, accounts, genesis, base, read, save, open, lookupRecovery, receiving, choiceFor, confirmRescue, confirmsApproval, restoreApprover, contact, scanInvitation };
}
