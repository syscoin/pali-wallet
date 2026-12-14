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
const timed = ['retire-solo', 'retire-dual', 'early-solo', 'early', 'timeout-solo', 'timeout-dual'].includes(surviving);
const solo = surviving.endsWith('-solo');
assert.ok(timed || ['approver', 'owner', 'birth', 'replace'].includes(surviving));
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
  'function freeze()',
  ...['vote', 'execute'].map(
    (k) => 'function ' + k + '(' + args.join(',') + ')'
  ),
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
const idle = {
  queuedHash: ZeroHash,
  readyAt: 0n,
  recoveryConsent: ZeroHash,
  frozen: false,
};
const blank = { ...noPolicy, ...idle };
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
async function key(role, generation, index, compact) {
  const path = guardianRolePath(chainId, role, generation, BigInt(index));
  const signer = await createFixtureSigner(
    wasm,
    derive(path.key, 48),
    compact,
    'zksys'
  );
  return {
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
// The dropped transfer and the later consent share the same on-chain key.
// Use the stateless path for both of those messages.
function keys(role, count, generation = 0n, portable = []) {
  return Promise.all(
    Array.from({ length: count }, (_, i) =>
      key(role, generation, i, !portable.includes(i))
    )
  );
}
const owners = await keys('owner', 10, 0n, [8]);
const approvers = await keys('approver', 6, 0n, timed ? [] : [0, 4]);
const restored = await keys('owner', 4, 1n);
const second = await keys('approver', 2, 1n);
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
async function send(label, keys, i, action, opts = {}) {
  const voting = keys === voters;
  const { pair = [], signatureRole = '', dry = false, revert = false } = opts;
  const [approval, nextApproval] = pair;
  const who = voting ? voter : main;
  const stateNonce = voting ? voterNonce : nonce;
  const prior = voting ? blank : guardian;
  const key = keys[i];
  const secondaryOnly = signatureRole === 'approver';
  const state = {
    nonce: stateNonce,
    rotation: BigInt(i),
    commitment: stateNonce ? openingHash(key, BigInt(i)) : null,
    deployed: stateNonce !== 0n,
    guardian: prior,
    recoveryState: opts.recoveryState,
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
  if (voting) voterNonce += voterNonce ? 1n : 2n;
  else {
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
          guardian = { ...guardian, recoveryConsent: action.proposal };
          break;
        }
        guardian = { ...guardian, ...idle, recovery: ZeroAddress };
        epoch++;
        break;
      case 'replaceFrozenGuardian':
        guardian = { ...guardian, ...idle, recovery: action.recovery, replacementAt: 0n };
        epoch++;
        break;
      case 'approveRecovery':
        guardian = { ...guardian, recoveryConsent: action.proposal };
        break;
      default:
        guardian = { ...guardian, ...idle };
    }
  }
  transactions.push({
    label,
    ...signed,
    time,
    voting,
    revert,
    expectedOwner: review.nextOwner,
    rotation: state.rotation + (secondaryOnly ? 0n : 1n),
    nonce: voting ? voterNonce : nonce,
    paid: !revert && action.target === recipient ? action.value : 0n,
    approval: guardian.approvalCommitment,
    index: guardian.approvalRotation,
    readyAt: guardian.readyAt,
    queued: guardian.queuedHash,
    consent: guardian.recoveryConsent,
    epoch,
    frozen: guardian.frozen,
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
const delay = 48n * 3600n;
const values = [
  openingHash(restored[0], 0n),
  0n,
  solo || surviving === 'birth' ? ZeroHash : openingHash(second[0], 0n),
  0n,
  timed ? 1n : 2n,
  hexlify(bytes('recovery-salt')),
];
const proposal = keccak256(
  AbiCoder.defaultAbiCoder().encode(
    ['uint256', 'address', 'address', ...args],
    [chainId, accountModule, main.sender, ...values]
  )
);
let stale, releaseAt;
if (timed) {
  const policy = (key) => solo
    ? { ...noPolicy, recovery: accountModule }
    : { ...enable(key, 0n, delay), requireSpendingKey: false };
  await send('enable-at-birth', owners, 0, policy(approvers[0]));
  const opensAt = time + guardian.delay;
  const fallbackAt = opensAt + 60n;
  const recoveryState = {
    epoch, proposal, retireAt: opensAt, approveAt: opensAt,
    fallbackAt, expiresAt: fallbackAt + 3600n, consent: ZeroHash,
  };
  guardian = { ...guardian, frozen: true, recoveryEpoch: epoch };
  await send('vote', voters, 0, manage('vote', values));
  if (time < opensAt) time = opensAt;
  const retire = surviving.startsWith('retire');
  const timeout = surviving.startsWith('timeout');
  if (timeout) {
    // This failed application consumes a voter nonce, not an owner or approval key.
    time = fallbackAt - 1n;
    await send('too-soon', voters, 1, manage('execute', values), { revert: true });
  } else {
    const signer = retire ? undefined : solo ? 'owner' : 'approver';
    await send(retire ? 'retire' : 'early', owners, 1, {
      kind: 'decideRecovery', module: accountModule, epoch, proposal, opensAt,
      approve: !retire, signer,
    }, { recoveryState, signatureRole: signer, ...(!solo && pair(0)) });
  }
  if (!retire) {
    guardian = solo ? { ...blank } : { ...policy(second[0]), ...idle };
    epoch++;
    await send('recover', voters, timeout ? 2 : 1, manage('execute', values));
  }
  const spending = retire ? owners : restored;
  const index = retire ? 2 : 0;
  if (solo) {
    await send('ordinary-again', spending, index, pay(11n));
  } else {
    const approval = retire ? pair(1) : { pair: second };
    await send('queue', spending, index, queued(pay(11n), spending[index + 2]), approval);
    time = guardian.readyAt;
    await send('release', spending, index + 1, pay(11n), approval);
  }
} else if (surviving === 'replace') {
  const replacement = getAddress('0xaaaa000000000000000000000000000000000089');
  await send('enable-at-birth', owners, 0, enable(approvers[0], 0n, delay));
  await send('queue-payment', owners, 1, queued(pay(29n), owners[3]), pair(0));
  const deadline = time + delay;
  guardian = { ...guardian, ...idle, frozen: true, recoveryEpoch: epoch, replacementAt: deadline };
  await send('freeze', voters, 0, manage('freeze', []));
  time = deadline;
  await send('replace', owners, 2, {
    kind: 'replaceFrozenGuardian', recovery: replacement, epoch, deadline,
  }, pair(0));
  await send('queue', owners, 3, queued(pay(11n), owners[5]), pair(1));
  time = guardian.readyAt;
  await send('release', owners, 4, pay(11n), pair(1));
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
  assert.equal(epoch, values[4]);
  guardian = { ...guardian, frozen: true };
  await send('vote', voters, 0, manage('vote', values));
  time += 59n;
  guardian = { ...blank };
  epoch++;
  await send('recover', voters, 1, manage('execute', values));
  await send('ordinary-again', restored, 0, pay(11n));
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
  guardian = { ...guardian, ...idle, frozen: true };
  await send('freeze', voters, 0, manage('freeze', []));
  time = releaseAt;
  assert.equal(epoch, values[4]);
  await send('vote', voters, 1, manage('vote', values));
  time += 59n;
  await send('missing-consent', voters, 2, manage('execute', values), {
    revert: true,
  });
  guardian = { ...guardian, consentProposal: proposal };
  await send(
    'consent',
    owners,
    8,
    { kind: 'approveRecovery', signer: surviving, proposal },
    { ...pair(4), signatureRole: surviving }
  );
  guardian = { ...enable(second[0], 0n, delay), ...idle };
  epoch++;
  await send('recover', voters, 3, manage('execute', values));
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
      ...(timed && { proposal, proposalValues: values }),
      stale,
      releaseAt,
      transactions,
    },
    (_, v) => (typeof v === 'bigint' ? v.toString() : v)
  )
);
