import {
  Interface,
  dataSlice,
  decodeRlp,
  getBytes,
  getCreate2Address,
  keccak256,
  sha256,
} from 'ethers';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  NATIVE_ACCOUNT_FACTORY,
  PRIVATE_SHRINCS_VERIFIER,
  confirmNativeAccountRotation,
  prepareNativeAccountAction,
  prepareNativeAccountDeployment,
} from '../../source/wallet/eip8141NativeAccount.mjs';

import { createFixtureSigner } from './development-signer.mjs';

const wasm = await WebAssembly.compile(
  readFileSync(new URL('./private-signer.wasm', import.meta.url))
);
// The wallet suite exercises authoring and the real signer. The OS integration
// suite supplies the deployed account artifact and executes its transactions.
const creationCode = '0x60006000f3';
const profile = { creationCode, creationCodeHash: keccak256(creationCode) };
const userSalt = '0x' + '44'.repeat(32);
const destination = '0x' + '66'.repeat(20);
const limits = {
  deploy: { execution: 300000n, state: 400000n },
  proof: { execution: 500000n, state: 0n },
  verify: { execution: 65536n, state: 183600n },
  rotate: { execution: 64000n, state: 100000n },
  send: { execution: 120000n, state: 183600n },
};
const accountAbi = new Interface([
  'function rotateCommitment(bytes32 successor)',
  'function setRecoveryModule(address module)',
]);
const birthState = {
  nonce: 0n,
  rotation: 0n,
  commitment: null,
  deployed: false,
};
const execute = {
  kind: 'execute',
  target: destination,
  value: 42n,
  data: '0x01',
};
const prepare = (
  initialOwner,
  owner,
  nextOwner,
  state,
  signatureBytes,
  action
) =>
  prepareNativeAccountAction({
    profile,
    userSalt,
    initialOwner,
    owner,
    nextOwner,
    state,
    signatureBytes,
    action,
    limits,
    fees: { maxFee: 10n ** 18n, tip: 10n ** 9n },
  });

async function fixtureOwner(index, fresh) {
  const signer = await createFixtureSigner(
    wasm,
    Buffer.alloc(48, 128 + index),
    fresh,
    'zksys'
  );
  return {
    opening: {
      publicKey: signer.publicKey,
      salt: Buffer.alloc(32, 64 + index),
    },
    sign: (digest, size) =>
      signer.signPrepared((actual) => {
        assert.equal(actual, size);
        return getBytes(digest);
      }),
    verify: (digest, proof) =>
      signer.verifyProof(getBytes(digest), getBytes(proof)),
  };
}

test('only the locally selected domain binds an account and its next owner', async () => {
  const first = (await fixtureOwner(3, false)).opening;
  const next = (await fixtureOwner(4, false)).opening;
  const args = {
    profile: { ...profile, chainId: 5757n },
    userSalt,
    initialOwner: first,
    owner: first,
    nextOwner: next,
    state: birthState,
    signatureBytes: 5777,
    action: execute,
    limits,
    fees: { maxFee: 10n ** 18n, tip: 10n ** 9n },
  };
  const local = prepareNativeAccountAction(args).review;
  const mainnet = prepareNativeAccountAction(args, 5757n).review;
  assert.equal(local.chainId, 31337n);
  assert.equal(mainnet.chainId, 5757n);
  assert.notEqual(mainnet.sender, local.sender);
  assert.notEqual(mainnet.currentOwner, local.currentOwner);
  assert.notEqual(mainnet.nextOwner, local.nextOwner);
  assert.throws(() => prepareNativeAccountAction(args, 57n), /Unsupported native account chain/);
});

test('birth and authorized module installation use the same account with real SHRINCS', async () => {
  const birth = await fixtureOwner(0, true);
  const next = await fixtureOwner(1, false);
  const successor = await fixtureOwner(2, true);
  const deployment = prepareNativeAccountDeployment(
    profile,
    userSalt,
    birth.opening
  );
  const initCode = creationCode + deployment.initialOwner.slice(2);
  assert.equal(deployment.data, userSalt + initCode.slice(2));
  assert.equal(
    deployment.sender,
    getCreate2Address(NATIVE_ACCOUNT_FACTORY, userSalt, keccak256(initCode))
  );
  assert.notEqual(
    prepareNativeAccountDeployment(profile, userSalt, next.opening).sender,
    deployment.sender
  );
  assert.throws(
    () =>
      prepareNativeAccountDeployment(
        { ...profile, creationCode: '0x6001' },
        userSalt,
        birth.opening
      ),
    /pinned artifact/
  );

  const first = prepare(
    birth.opening,
    birth.opening,
    next.opening,
    birthState,
    548,
    execute
  );
  const firstSigned = await first.authorize({
    ...birth,
    observe: () => birthState,
    approve: (review) => {
      assert.equal(review.sender, deployment.sender);
      assert.equal(review.currentOwner, deployment.initialOwner);
      assert.deepEqual(review.action, execute);
      assert.equal(review.factory, NATIVE_ACCOUNT_FACTORY);
      assert.ok(Object.isFrozen(review.gasBudgets));
      return true;
    },
  });
  const [, , , sender, frame] = decodeRlp(dataSlice(firstSigned.raw, 1));
  assert.equal(sender, deployment.sender.toLowerCase());
  assert.deepEqual(
    frame.map((item) => item[0]),
    ['0x03', '0x', '0x01', '0x02', '0x02']
  );
  assert.equal(frame[0][2], PRIVATE_SHRINCS_VERIFIER);
  assert.equal(dataSlice(frame[0][5], 0, 32), sha256(birth.opening.publicKey));
  assert.equal(getBytes(frame[0][5]).length, 64 + 48 + 548);
  assert.equal(frame[1][5], deployment.data);
  assert.equal(frame[2][1], '0x03');
  assert.equal(
    dataSlice(frame[2][5], 0, 32),
    '0x' + birth.opening.salt.toString('hex')
  );
  assert.equal(
    dataSlice(frame[2][5], 32, 80),
    '0x' + birth.opening.publicKey.toString('hex')
  );
  assert.equal(dataSlice(frame[2][5], 80), first.review.nextOwner);
  assert.deepEqual(frame[3].slice(0, 3), ['0x02', '0x', '0x']);
  assert.equal(
    accountAbi.decodeFunctionData('rotateCommitment', frame[3][5])[0],
    first.review.nextOwner
  );

  // A consumed transaction nonce is not proof that rollover happened.
  const later = {
    nonce: 2n,
    rotation: 1n,
    commitment: first.review.nextOwner,
    deployed: true,
  };
  const second = prepare(
    birth.opening,
    next.opening,
    successor.opening,
    later,
    5777,
    {
      kind: 'setRecoveryModule',
      module: destination,
    }
  );
  const secondSigned = await second.authorize({
    ...next,
    observe: () => later,
    approve: (review) =>
      review.action.kind === 'setRecoveryModule' &&
      review.action.module === destination,
  });
  const [, , nonce, secondSender, secondFrames] = decodeRlp(
    dataSlice(secondSigned.raw, 1)
  );
  assert.equal(nonce, '0x02');
  assert.equal(secondSender, sender);
  assert.deepEqual(
    secondFrames.map((item) => item[0]),
    ['0x03', '0x01', '0x02', '0x02']
  );
  assert.equal(getBytes(secondFrames[0][5]).length, 64 + 48 + 5777);
  assert.equal(
    accountAbi.decodeFunctionData('setRecoveryModule', secondFrames[3][5])[0],
    destination
  );
  assert.equal(second.review.currentOwner, first.review.nextOwner);
  assert.notEqual(second.review.nextOwner, second.review.currentOwner);
  assert.notEqual(secondSigned.id, firstSigned.id);
  const blockHash = '0x' + 'f0'.repeat(32);
  const receipt = {
    transactionHash: secondSigned.id,
    blockHash,
    status: '0x0',
  };
  const readAtBlock = (address, block) => {
    assert.equal(address, deployment.sender);
    assert.equal(block, blockHash);
    return {
      blockHash,
      nonce: 3n,
      rotation: 2n,
      commitment: second.review.nextOwner,
      deployed: true,
    };
  };
  assert.equal(
    await confirmNativeAccountRotation(
      second.review,
      secondSigned,
      receipt,
      readAtBlock
    ),
    2n
  );
  await assert.rejects(
    confirmNativeAccountRotation(
      second.review,
      secondSigned,
      receipt,
      (address, block) => ({
        ...readAtBlock(address, block),
        rotation: 1n,
        commitment: second.review.currentOwner,
      })
    ),
    /rotation was not confirmed/
  );

  const policy = {
    kind: 'setValidator',
    module: destination,
  };
  const replacement = prepare(
    birth.opening,
    next.opening,
    successor.opening,
    later,
    5777,
    policy
  );
  assert.equal(replacement.review.action.module, policy.module);
  assert.notEqual(replacement.review.signingHash, second.review.signingHash);
  const replacementSigned = await replacement.authorize({
    ...next,
    observe: () => later,
    approve: () => true,
  });
  const replacementReceipt = {
    ...receipt,
    transactionHash: replacementSigned.id,
  };
  const installedState = {
    ...readAtBlock(deployment.sender, blockHash),
    commitment: '0x' + '00'.repeat(32),
    validator: destination,
  };
  assert.equal(
    await confirmNativeAccountRotation(
      replacement.review,
      replacementSigned,
      replacementReceipt,
      () => installedState
    ),
    2n
  );
  await assert.rejects(
    confirmNativeAccountRotation(
      replacement.review,
      replacementSigned,
      replacementReceipt,
      () => ({ ...installedState, validator: deployment.sender })
    ),
    /rotation was not confirmed/
  );
  const firstReceipt = { transactionHash: firstSigned.id, blockHash };
  // Both transactions can be in this block. Its final state only confirms the
  // second rollover, even though the first transaction has a matching receipt.
  await assert.rejects(
    confirmNativeAccountRotation(
      first.review,
      firstSigned,
      firstReceipt,
      readAtBlock
    ),
    /Cannot reconcile native transaction at the receipt block/
  );
  const afterDeployment = { ...later, blockHash };
  assert.equal(
    await confirmNativeAccountRotation(
      first.review,
      firstSigned,
      firstReceipt,
      () => afterDeployment
    ),
    1n
  );
  await assert.rejects(
    confirmNativeAccountRotation(
      first.review,
      firstSigned,
      firstReceipt,
      () => ({ ...afterDeployment, nonce: 1n })
    ),
    /Cannot reconcile/
  );
  assert.throws(
    () =>
      prepare(birth.opening, next.opening, successor.opening, later, 5777, {
        ...execute,
        target: deployment.sender,
        data: replacement.review.action.data,
      }),
    /explicit policy review/
  );
});

test('declined and stale authorizations do not touch the signer', async () => {
  const birth = {
    publicKey: '0x' + '21'.repeat(48),
    salt: '0x' + '22'.repeat(32),
  };
  const next = {
    publicKey: '0x' + '23'.repeat(48),
    salt: '0x' + '24'.repeat(32),
  };
  const approved = () => prepare(birth, birth, next, birthState, 548, execute);
  const sign = () => assert.fail('signer was called');
  const declined = approved();
  await assert.rejects(
    declined.authorize({ approve: () => false, sign }),
    /declined/
  );
  await assert.rejects(
    declined.authorize({ approve: () => true, sign }),
    /already consumed/
  );
  await assert.rejects(
    approved().authorize({
      approve: () => true,
      observe: () => ({ ...birthState, nonce: 1n }),
      sign,
    }),
    /state changed/
  );
});
