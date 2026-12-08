import { getBytes, hexlify } from 'ethers';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  prepareNativeAccountAction,
  prepareNativeAccountDeployment,
} from '../../source/wallet/eip8141NativeAccount.mjs';

import { createFixtureSigner } from './development-signer.mjs';

const [accountInitHex, creationCodeHash, profileName] = process.argv.slice(2);
if (profileName !== undefined && profileName !== '--proxy')
  throw new Error('Unknown native account fixture profile');
const proxy = profileName === '--proxy';
if (!accountInitHex || !creationCodeHash) {
  throw new Error(
    'Usage: node eip8141-native-account-fixture.mjs ACCOUNT_INIT_HEX CREATION_CODE_HASH [--proxy]'
  );
}
const code = readFileSync(accountInitHex, 'utf8').trim();
const creationCode = code.startsWith('0x') ? code : '0x' + code;
const profile = { creationCode, creationCodeHash };
const userSalt = '0x' + '44'.repeat(32);
const limits = {
  // The prefunded sender in this reference block deploys its ERC-1167
  // account before payment approval, which therefore allocates no new state.
  deploy: proxy
    ? { execution: 64000n, state: 300000n }
    : { execution: 1200000n, state: 3200000n },
  proof: { execution: proxy ? 250100n : 500000n, state: 0n },
  verify: { execution: 65536n, state: proxy ? 0n : 183600n },
  rotate: { execution: 64000n, state: 100000n },
  send: { execution: 120000n, state: 250000n },
};
const fees = { maxFee: 10n ** 18n, tip: 1n };
const module = await WebAssembly.compile(
  readFileSync(new URL('./private-signer.wasm', import.meta.url))
);
const owners = await Promise.all(
  [0, 1, 2].map(async (index) => {
    // Public deterministic test seeds, separate from all live wallet keys.
    const signer = await createFixtureSigner(
      module,
      Buffer.alloc(48, 0xa0 + index),
      index === 0,
      'zksys'
    );
    return {
      signer,
      opening: {
        publicKey: signer.publicKey,
        salt: Buffer.alloc(32, 0xb0 + index),
      },
    };
  })
);
const initialOwner = owners[0].opening;
const deployment = prepareNativeAccountDeployment(
  profile,
  userSalt,
  initialOwner
);
let commitment = null;
const specs = [
  {
    signatureBytes: 548,
    action: {
      kind: 'setRecoveryModule',
      module: '0xaaaa000000000000000000000000000000000088',
    },
  },
  {
    signatureBytes: 5777,
    action: {
      kind: 'execute',
      target: '0xaaaa000000000000000000000000000000000099',
      value: 0n,
      data: '0x01',
    },
  },
];
const transactions = [];
for (const [index, spec] of specs.entries()) {
  const { opening: owner, signer } = owners[index];
  const nextOwner = owners[index + 1].opening;
  const state = {
    nonce: index === 0 ? 0n : BigInt(index + 1),
    rotation: BigInt(index),
    commitment,
    deployed: index !== 0,
  };
  const preparation = prepareNativeAccountAction({
    profile,
    userSalt,
    initialOwner,
    owner,
    nextOwner,
    state,
    fees,
    limits,
    ...spec,
  });
  const signed = await preparation.authorize({
    approve: (review) =>
      review.sender === deployment.sender &&
      review.action.kind === spec.action.kind,
    observe: () => state,
    sign: (digest, size) =>
      signer.signPrepared((actual) => {
        assert.equal(actual, size);
        return getBytes(digest);
      }),
    verify: (digest, proof) =>
      signer.verifyProof(getBytes(digest), getBytes(proof)),
  });
  assert.equal(preparation.review.sender, deployment.sender);
  commitment = preparation.review.nextOwner;
  transactions.push({
    raw: signed.raw,
    sender: deployment.sender,
    rotation: index,
    nextCommitment: commitment,
    signatureHash: signed.digest,
    txID: signed.id,
    publicKey: hexlify(owner.publicKey),
    signatureBytes: spec.signatureBytes,
  });
}
process.stdout.write(
  JSON.stringify(
    {
      chainId: 31337,
      creationCodeHash,
      factory: deployment.factory,
      initialCommitment: deployment.initialOwner,
      sender: deployment.sender,
      transactions,
    },
    null,
    2
  ) + '\n'
);
