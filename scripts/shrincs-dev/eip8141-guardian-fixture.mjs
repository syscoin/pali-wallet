// Offline regression sequence for one prefunded Pali address on zkSYS.
import assert from 'node:assert/strict';
import { createHash, hkdfSync } from 'node:crypto';
import { guardianRolePath } from '../../source/wallet/guardianRole.mjs';
import { readFileSync } from 'node:fs';
import {
  AbiCoder,
  Interface,
  ZeroAddress,
  ZeroHash,
  getAddress,
  getBytes,
  hexlify,
  keccak256,
} from 'ethers';
import { createFixtureSigner } from './development-signer.mjs';
import { ownerCommitment } from './payment-frame.mjs';
import {
  NATIVE_ACCOUNT_FACTORY,
  prepareNativeAccountAction,
  prepareNativeAccountDeployment,
} from '../../source/wallet/eip8141NativeAccount.mjs';

const [template, surviving = 'approver', tariff = 'reference'] =
  process.argv.slice(2);
const requiredDual = ['owner', 'approver'].includes(surviving);
const duringNotice = surviving === 'notice-approver';
const solo = surviving.endsWith('-solo') || surviving === 'birth';
const retire = surviving.startsWith('retire-');
const timeout = surviving.startsWith('timeout-');
assert.ok(requiredDual || duringNotice || [
  'birth', 'replace', 'retire-solo', 'retire-dual', 'required-solo',
  'freeze-only', 'timeout-solo', 'timeout-dual',
].includes(surviving));
assert.ok(['reference', 'native'].includes(tariff));
const chainId = 5757n;
const creationCode = readFileSync(template, 'utf8').trim();
const profile = { creationCode, creationCodeHash: keccak256(creationCode) };
const wasm = await WebAssembly.compile(
  readFileSync(new URL('./private-signer.wasm', import.meta.url))
);
const fees = { maxFee: 5000000000000n, tip: 0n };
const limits = {
  deploy: { execution: 120000n, state: 500000n },
  ...(tariff === 'reference' && { proof: { execution: 250100n, state: 0n } }),
  verify: { execution: 150000n, state: 500000n },
  rotate: { execution: 128000n, state: 200000n },
  send: { execution: 400000n, state: 1000000n },
};
const accountModule = getAddress('0xaaaa000000000000000000000000000000000088');
const recipient = getAddress('0xaaaa000000000000000000000000000000000070');
const reverter = getAddress('0xaaaa000000000000000000000000000000000099');
const args = ['bytes32', 'uint64', 'bytes32', 'uint64', 'uint256', 'bytes32'];
const recovery = new Interface([
  'function freeze(uint256)',
  'function execute(bytes32)',
  'function vote(' + args.join(',') + ')',
]);
const pay = (value) => ({
  kind: 'execute',
  target: recipient,
  value,
  data: '0x',
});
const manage = (op, values) => ({
  kind: 'execute',
  target: accountModule,
  value: 0n,
  data: recovery.encodeFunctionData(op, values),
});
const noPolicy = {
  kind: 'setGuardianPolicy',
  recovery: ZeroAddress,
  requireSpendingKey: false,
  approvalCommitment: ZeroHash,
  approvalRotation: 0n,
  delay: 0n,
  maxSingleFee: 0n,
};
const emptyQueue = { queuedHash: ZeroHash, readyAt: 0n };
const idle = { ...emptyQueue, freezeUntil: 0n };
const blank = { ...noPolicy, ...idle, frozen: false };
const delay = 48n * 3600n;
const freezePeriod = 7n * 86400n;
const recoveryDelay = 60n;
const recoveryWindow = 3600n;
const bytes = (name, alg = 'sha256') =>
  createHash(alg)
    .update(
      ['guardian-fixture', creationCode, surviving, tariff, name].join(':')
    )
    .digest();
const openingHash = (key, rotation) =>
  ownerCommitment(chainId, rotation, key.opening.salt, key.opening.publicKey);
// Start all three roles from the same synthetic master, including rotations
// where the owner and the approver have the same numeric index.
const master = bytes('root', 'sha384');
function derive(label, size) {
  return Buffer.from(
    hkdfSync('sha256', master, 'shrincs-private-v1', label, size)
  );
}
async function key(role, rotation, compact) {
  const path = guardianRolePath(chainId, role, 0n, rotation);
  const signer = await createFixtureSigner(
    wasm,
    derive(path.key, 48),
    compact,
    'zksys'
  );
  return {
    rotation,
    opening: { publicKey: signer.publicKey, salt: derive(path.salt, 32) },
    size: compact ? 548 : 5777,
    sign: (digest, size) =>
      signer.signPrepared((actual) => {
        assert.equal(actual, size);
        return getBytes(digest);
      }),
    verify: (digest, witness) =>
      signer.verifyProof(getBytes(digest), getBytes(witness)),
  };
}
// The dropped transfer and the later decision share the same on-chain key.
// Use the stateless path for both of those messages.
function keys(role, count, start = 0, portable = []) {
  return Promise.all(
    Array.from({ length: count }, (_, i) =>
      key(role, BigInt(start + i), !portable.includes(i))
    )
  );
}
const owners = await keys('owner', duringNotice ? 3 : 10, 0, requiredDual ? [8] : []);
const approvers = await keys('approver', duringNotice ? 2 : 6, 0, requiredDual ? [0, 4] : []);
// Continue both same-seed paths beyond every ordinary key and consent successor.
const restored = await keys('owner', 4, owners.length);
const second = await keys('approver', 2, approvers.length);
const voters = await keys('guardian', 5);
master.fill(0);
const allRoles = [...owners, ...approvers, ...restored, ...second, ...voters];
assert.equal(
  new Set(allRoles.map(({ opening }) => hexlify(opening.publicKey))).size,
  allRoles.length
);
function identity(name, first) {
  const userSalt = hexlify(bytes(name));
  const initialOwner = first.opening;
  return {
    userSalt,
    initialOwner,
    sender: prepareNativeAccountDeployment(
      profile,
      userSalt,
      initialOwner,
      chainId
    ).sender,
  };
}
const main = identity('main', owners[0]);
const voter = identity('voter', voters[0]);
const enable = (key, rotation, delay) => ({
  ...noPolicy,
  recovery: accountModule,
  requireSpendingKey: true,
  approver: key.opening,
  approvalRotation: rotation,
  approvalCommitment: openingHash(key, rotation),
  delay,
  maxSingleFee: fees.maxFee,
});
const queued = (action, next, signatureBytes = 548) => ({
  kind: 'queueProtected',
  release: { action, nextOwner: next.opening, signatureBytes, fees, limits },
});
const transactions = [];
let guardian = { ...blank };
let nonce = 0n;
let voterNonce = 0n;
let epoch = 0n;
let time = 1000n;
let readyAt = 0n;
function observed() {
  const active = guardian.recovery !== ZeroAddress;
  return {
    ...guardian,
    recoveryEpoch: epoch,
    frozen: time < guardian.freezeUntil,
    singleGuardian: active ? guardian.recovery === accountModule
      ? voter.sender : getAddress('0x0000000000000000000000000000000000000043') : ZeroAddress,
    recoveryDelay: active ? recoveryDelay : 0n,
    recoveryWindow: active ? recoveryWindow : 0n,
  };
}
function recoveryState() {
  return {
    epoch,
    proposal: readyAt ? proposal : ZeroHash,
    readyAt,
    expiresAt: readyAt ? readyAt + recoveryWindow : 0n,
    details: readyAt ? details : null,
  };
}
function recovered() {
  // Installing the replacement keys is part of this transaction. Never
  // resume with the intermediate keys from the signature rotation.
  guardian = solo ? { ...blank } : {
    ...guardian,
    ...emptyQueue,
    approvalCommitment: details.nextApproval,
    approvalRotation: details.approvalRotation,
    freezeUntil: time < guardian.freezeUntil ? time : guardian.freezeUntil,
  };
  epoch++;
  readyAt = 0n;
}
async function send(label, keys, i, action, opts = {}) {
  const voting = keys === voters;
  const { pair = [], signatureRole = '', dry = false, revert = false } = opts;
  const [approval, nextApproval] = pair;
  const who = voting ? voter : main;
  const stateNonce = voting ? voterNonce : nonce;
  const prior = voting ? blank : observed();
  const key = keys[i];
  const secondaryOnly = signatureRole === 'approver';
  const state = {
    nonce: stateNonce,
    rotation: key.rotation,
    commitment: stateNonce ? openingHash(key, key.rotation) : null,
    deployed: stateNonce !== 0n,
    guardian: prior,
    recoveryState: prior.recovery === ZeroAddress ? null : recoveryState(),
    timestamp: time,
    balance: 10n ** 18n,
    ...(tariff === 'native' && { tankCredit: 0n }),
  };
  const signing = prepareNativeAccountAction(
    {
      profile,
      ...who,
      owner: secondaryOnly ? undefined : key.opening,
      nextOwner: keys[i + 1]?.opening,
      signatureBytes: key.size,
      approver: approval?.opening,
      nextApprover: nextApproval?.opening,
      approvalSignatureBytes: approval?.size,
      state,
      action,
      limits,
      fees,
    },
    chainId
  );
  const { review } = signing;
  assert.equal(review.sender, who.sender);
  const signed = await signing.authorize({
    approve: () => true,
    observe: () => state,
    sign: key.sign,
    verify: key.verify,
    signApproval: approval?.sign,
    verifyApproval: approval?.verify,
  });
  if (dry) return signed;
  if (voting) {
    voterNonce += voterNonce ? 1n : 2n;
    if (!revert) {
      if (label === 'vote') readyAt = time + guardian.delay + recoveryDelay;
      else if (label === 'recover') recovered();
      else guardian = { ...guardian, ...emptyQueue, freezeUntil: time + freezePeriod };
    }
  } else {
    nonce += nonce ? 1n : 2n;
    if (review.approvalSignatureBytes)
      guardian = {
        ...guardian,
        approvalCommitment: review.nextApproval,
        approvalRotation: guardian.approvalRotation + 1n,
      };
    switch (action.kind) {
      case 'setGuardianPolicy':
        guardian = { ...action, ...idle };
        epoch++;
        readyAt = 0n;
        break;
      case 'queueProtected':
        guardian = {
          ...guardian,
          queuedHash: review.action.signingHash,
          readyAt: time + guardian.delay,
        };
        break;
      case 'decideRecovery':
        if (action.approve) {
          recovered();
        } else {
          guardian = { ...guardian, ...idle, recovery: ZeroAddress, requireSpendingKey: false };
          epoch++;
          readyAt = 0n;
        }
        break;
      case 'replaceFrozenGuardian':
        guardian = { ...guardian, ...idle, recovery: action.recovery };
        epoch++;
        readyAt = 0n;
        break;
      default:
        guardian = { ...guardian, ...emptyQueue };
    }
  }
  const installed = action.kind === 'decideRecovery' && action.approve;
  transactions.push({
    label,
    ...signed,
    time,
    voting,
    revert,
    expectedOwner: installed ? details.nextCommitment : review.nextOwner,
    rotation: installed ? details.newRotation : state.rotation + (secondaryOnly ? 0n : 1n),
    nonce: voting ? voterNonce : nonce,
    paid: !revert && action.target === recipient ? action.value : 0n,
    approval: guardian.approvalCommitment,
    index: guardian.approvalRotation,
    readyAt: guardian.readyAt,
    queued: guardian.queuedHash,
    freezeUntil: guardian.freezeUntil,
    epoch,
    frozen: time < guardian.freezeUntil,
    delay: guardian.delay,
    required: guardian.requireSpendingKey,
    module: guardian.recovery,
    singleFee: guardian.maxSingleFee,
    app: action.kind,
    proofs: review.approvalSignatureBytes && !secondaryOnly ? 2 : 1,
  });
  time++;
  return signed;
}
const pair = (i) => ({ pair: approvers.slice(i, i + 2) });
const values = [
  openingHash(restored[0], restored[0].rotation),
  restored[0].rotation,
  solo ? ZeroHash : openingHash(second[0], second[0].rotation),
  solo ? 0n : second[0].rotation,
  requiredDual || surviving === 'birth' ? 2n : 1n,
  hexlify(bytes('recovery-salt')),
];
const proposal = keccak256(
  AbiCoder.defaultAbiCoder().encode(
    ['uint256', 'address', 'address', ...args],
    [chainId, accountModule, main.sender, ...values]
  )
);
const details = {
  nextCommitment: values[0], newRotation: values[1],
  nextApproval: values[2], approvalRotation: values[3],
  epoch: values[4], salt: values[5],
};
const vote = (i) => {
  assert.equal(epoch, details.epoch);
  return send('vote', voters, i, manage('vote', values));
};
const freeze = (i, label = 'freeze', revert = false) =>
  send(label, voters, i, manage('freeze', [epoch]), { revert });
const execute = (i, label = 'recover', revert = false) =>
  send(label, voters, i, manage('execute', [proposal]), { revert });
const decide = (i, signer, approval) =>
  send(signer ? 'approve' : 'retire', owners, i, {
    kind: 'decideRecovery', module: accountModule, epoch,
    proposal: readyAt ? proposal : ZeroHash, opensAt: readyAt || guardian.freezeUntil,
    approve: Boolean(signer), signer, details: readyAt ? details : null,
  }, { signatureRole: signer, ...approval });
async function again(spending, index, approval) {
  if (solo) {
    await send('ordinary-again', spending, index, pay(11n));
    return;
  }
  await send('queue', spending, index, queued(pay(11n), spending[index + 2]), approval);
  time = guardian.readyAt;
  await send('release', spending, index + 1, pay(11n), approval);
}
let stale, releaseAt;
if (duringNotice) {
  // From (1, 0), the signed queue rolls only the owner. Consent rolls only
  // the approver, leaving both proposed same-seed +2 replacements fresh.
  await send('enable-at-birth', owners, 0, enable(approvers[0], 0n, delay));
  await vote(0);
  await send('queue-payment', owners, 1, queued(pay(29n), restored[0]), pair(0));
  time = readyAt;
  await decide(2, 'approver', pair(0));
  await again(restored, 0, { pair: second });
} else if (retire || timeout || surviving === 'required-solo') {
  const policy = solo ? { ...noPolicy, recovery: accountModule } : enable(approvers[0], 0n, delay);
  policy.requireSpendingKey = surviving === 'required-solo' || surviving === 'retire-dual';
  await send('enable-at-birth', owners, 0, policy);
  if (timeout && !solo)
    await send('queue-payment', owners, 1, queued(pay(29n), owners[3]), pair(0));
  if (timeout && solo) await freeze(0, 'unprotected-freeze', true);
  await vote(timeout && solo ? 1 : 0);
  if (retire) {
    await decide(1, undefined, !solo && pair(0));
    await again(owners, 2, pair(1));
  } else {
    if (timeout) {
      time = readyAt - 1n;
      await execute(solo ? 2 : 1, 'too-soon', true);
      await execute(solo ? 3 : 2);
    } else {
      // A request by itself cannot interrupt a regular account's payment.
      await send('during-notice', owners, 1, pay(17n));
      time = readyAt;
      await execute(1, 'required-key', true);
      await decide(2, 'owner');
    }
    await again(restored, 0, { pair: second });
  }
} else if (surviving === 'freeze-only') {
  await send('enable-at-birth', owners, 0, enable(approvers[0], 0n, delay));
  await freeze(0);
  await freeze(1, 'repeat-freeze', true);
  time = guardian.freezeUntil;
  await send('queue-payment', owners, 1, queued(pay(3n), owners[3]), pair(0));
  time = guardian.readyAt;
  await send('release-after-thaw', owners, 2, pay(3n), pair(0));
  await freeze(2, 'spent-freeze', true);
  const samePolicy = enable(approvers[2], 2n, delay);
  await send('queue-rearm', owners, 3, queued(samePolicy, owners[5]), pair(1));
  time = guardian.readyAt;
  await send('rearm', owners, 4, samePolicy, pair(1));
  await freeze(3, 'refreeze');
  await decide(5, undefined, pair(2));
  await again(owners, 6, pair(3));
} else if (surviving === 'replace') {
  const replacement = getAddress('0xaaaa000000000000000000000000000000000089');
  await send('enable-at-birth', owners, 0, enable(approvers[0], 0n, delay));
  await send('queue-payment', owners, 1, queued(pay(29n), owners[3]), pair(0));
  await freeze(0);
  await send('replace', owners, 2, {
    kind: 'replaceFrozenGuardian', recovery: replacement, epoch, deadline: guardian.freezeUntil,
  }, pair(0));
  await again(owners, 3, pair(1));
} else if (surviving === 'birth') {
  const protectedOnly = {
    ...enable(approvers[0], 0n, delay),
    recovery: ZeroAddress,
    requireSpendingKey: false,
  };
  const recoverOnly = { ...noPolicy, recovery: accountModule };
  await send('enable-at-birth', owners, 0, protectedOnly);
  await send('queue-payment', owners, 1, queued(pay(29n), owners[3]), pair(0));
  await send('cancel', owners, 2, { kind: 'cancelProtected', queuedHash: guardian.queuedHash }, pair(0));
  await send(
    'queue-recovery',
    owners,
    3,
    queued(recoverOnly, owners[5]),
    pair(1)
  );
  time = guardian.readyAt;
  await send('recovery-only', owners, 4, recoverOnly, pair(1));
  await vote(0);
  time = readyAt;
  await execute(1);
  await again(restored, 0);
} else {
  await send('ordinary', owners, 0, pay(7n));
  await send('enable', owners, 1, enable(approvers[0], 0n, 0n));
  await send('dual', owners, 2, pay(13n), pair(0));
  await send(
    'reverted-call',
    owners,
    3,
    { ...pay(1n), target: reverter },
    { ...pair(1), revert: true }
  );
  await send('add-delay', owners, 4, enable(approvers[3], 3n, delay), pair(2));
  await send('queue', owners, 5, queued(pay(29n), owners[7]), pair(3));
  time = guardian.readyAt;
  await send('release', owners, 6, pay(29n), pair(3));
  await send(
    'second-request',
    owners,
    7,
    queued(pay(37n), owners[9], owners[8].size),
    pair(4)
  );
  releaseAt = guardian.readyAt;
  const now = time;
  time = releaseAt;
  stale = await send('frozen-release', owners, 8, pay(37n), {
    ...pair(4),
    dry: true,
  });
  time = now;
  await freeze(0);
  time = releaseAt;
  await vote(1);
  time = readyAt;
  await execute(2, 'required-key', true);
  await decide(8, surviving, pair(4));
  await freeze(3, 'spent-freeze', true);
  const after = { pair: second };
  await send(
    'queue-removal',
    restored,
    0,
    queued(noPolicy, restored[2]),
    after
  );
  time = guardian.readyAt;
  await send('remove', restored, 1, noPolicy, after);
  await send('ordinary-again', restored, 2, pay(11n));
}
process.stdout.write(
  JSON.stringify(
    {
      suite: 'guardian',
      scenario: surviving,
      factory: NATIVE_ACCOUNT_FACTORY,
      sender: main.sender,
      voter: voter.sender,
      chainId,
      tariff,
      recipient,
      accountModule,
      creationCodeHash: profile.creationCodeHash,
      restoredOwner: values[0],
      ...(duringNotice && { consentSuccessor: openingHash(approvers[1], 1n) }),
      proposal, proposalValues: values,
      stale,
      releaseAt,
      transactions,
    },
    (_, v) => (typeof v === 'bigint' ? v.toString() : v)
  )
);
