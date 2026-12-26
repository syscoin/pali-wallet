import {
  Interface,
  ZeroAddress,
  getAddress,
  getBytes,
  hexlify,
  keccak256,
  toQuantity,
} from 'ethers';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  prepareNativeAccountAction,
  prepareNativeAccountDeployment,
} from '../../source/wallet/eip8141NativeAccount.mjs';
import { loadNevmProfile } from '../../source/wallet/nevmFrameProfile.mjs';
import { createFixtureSigner } from './development-signer.mjs';

// Offline integration only. These public test seeds and the simulated active
// block must never supply a wallet or an activation setting.
export async function nevmFixture(chainId) {
  const [genesisHash, commitment] = new Map([
    [
      57,
      [
        '0x2112327cad6deec6ada8bd7e5d33d263b57742a8495f3b641faa326b55b1c666',
        '0x7722fe7de9f92a06f66e9d53cb8a4cb5265821ef50a120c409fa61e96d8c3c29',
      ],
    ],
    [
      5700,
      [
        '0x5fb22cd4425cea75d2ddaf5fbafb247bb682f407575c599d954b811214c3617c',
        '0x0a663ca51980c426cac50729924f5eb2a2255fe3e4c90699c9f7a84b0b905460',
      ],
    ],
  ]).get(chainId);
  const blockHash = '0x' + '42'.repeat(32);
  const profile = await loadNevmProfile(
    async (method, params) => {
      if (method === 'eth_chainId') return toQuantity(chainId);
      if (method === 'eth_getFrameStatus')
        return {
          chainId: toQuantity(chainId),
          genesisHash,
          active: true,
          blockHash,
          blockNumber: '0x1',
          frameProfile: 'eip8141',
          type: '0x6',
          frameFeeAsset: { kind: 'nativeSys' },
        };
      assert.equal(method, 'eth_getBlockByNumber');
      return params[0] === '0x0'
        ? { number: '0x0', hash: genesisHash }
        : {
            number: '0x1',
            hash: blockHash,
            baseFeePerGas: toQuantity(10n ** 9n),
          };
    },
    { enabled: true, chainId, genesisHash }
  );
  const factoryCode =
    '0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3';
  const implementationCode = readFileSync(
    new URL('./eip8141-guardian-implementation.hex', import.meta.url),
    'utf8'
  ).trim();
  assert.equal(keccak256(implementationCode), profile.implementationHash);
  const module = await WebAssembly.compile(
    readFileSync(new URL('./private-signer.wasm', import.meta.url))
  );
  const derive = (label, n) =>
    createHash('sha512')
      .update(
        'Pali/public-nevm-frame-fixture/v2/' +
          chainId +
          '/' +
          genesisHash +
          '/' +
          label
      )
      .digest()
      .subarray(0, n);
  const owners = await Promise.all(
    [0, 1, 2, 3].map(async (index) => {
      const signer = await createFixtureSigner(
        module,
        derive('key/' + index, 48),
        index === 0,
        'zksys'
      );
      return {
        signer,
        opening: {
          publicKey: hexlify(signer.publicKey),
          salt: hexlify(derive('salt/' + index, 32)),
        },
      };
    })
  );
  const userSalt = hexlify(derive('deployment', 32));
  const initialOwner = owners[0].opening;
  const deployment = prepareNativeAccountDeployment(
    profile,
    userSalt,
    initialOwner,
    profile.chainId
  );
  const { sender, factory } = deployment;
  const recipient = getAddress('0xaaaa000000000000000000000000000000000070');
  const vault = getAddress('0x28bd37c0926575f2568ea8f297c0745ef16174ab');
  const deposit = new Interface([
    'function freezeBurnP2MR(uint256,address,uint256,bytes32)',
  ]).encodeFunctionData('freezeBurnP2MR', [
    10n ** 18n,
    ZeroAddress,
    0n,
    commitment,
  ]);
  assert.ok(deposit.startsWith('0xbb456cb8'));
  const transactions = [];
  for (const [kind, target, value, data] of [
    ['birth', recipient, 0n, '0x'],
    ['payment', recipient, 12345n, '0x'],
    ['deposit', vault, 10n ** 18n, deposit],
  ]) {
    const index = transactions.length;
    const state = {
      deployed: index > 0,
      nonce: BigInt([0, 2, 3][index]),
      rotation: BigInt(index),
      commitment: transactions.at(-1)?.nextCommitment ?? null,
    };
    const { signer, opening: owner } = owners[index];
    const signatureBytes = index === 0 ? 548 : 5777;
    const prepared = prepareNativeAccountAction(
      {
        profile,
        initialOwner,
        userSalt,
        owner,
        nextOwner: owners[index + 1].opening,
        state,
        signatureBytes,
        fees: { maxFee: 4n * 10n ** 15n, tip: 100000000n },
        limits: {
          deploy: { execution: 64000n, state: 300000n },
          proof: {
            execution: signatureBytes === 548 ? 10100n : 80100n,
            state: 0n,
          },
          verify: { execution: 65536n, state: 0n },
          rotate: { execution: 64000n, state: 100000n },
          send: { execution: 300000n, state: 400000n },
        },
        action: { kind: 'execute', target, value, data },
      },
      profile.chainId
    );
    assert.ok(
      prepared.review.maxGas * (profile.baseFee + prepared.review.tip) <=
        prepared.review.maxFee
    );
    const signed = await prepared.authorize({
      approve: (review) =>
        review.sender === sender &&
        review.action.target === target &&
        review.action.data === data &&
        review.action.value === value,
      observe: () => state,
      sign: (digest, size) =>
        signer.signPrepared((actual) => {
          assert.equal(actual, size);
          return getBytes(digest);
        }),
      verify: (digest, proof) =>
        signer.verifyProof(getBytes(digest), getBytes(proof)),
    });
    transactions.push({
      kind,
      sender,
      nonce: Number(state.nonce),
      rotation: index,
      nextCommitment: prepared.review.nextOwner,
      signatureHash: signed.digest,
      txID: signed.id,
      raw: signed.raw,
      signatureBytes,
      publicKey: owner.publicKey,
      target,
      value: value.toString(),
      data,
      maxGas: prepared.review.maxGas.toString(),
    });
  }
  const fixture = {
    chainId,
    genesisHash,
    sender,
    factory,
    factoryCode,
    implementation: profile.implementation,
    implementationCode,
    creationCodeHash: profile.creationCodeHash,
    initialCommitment: deployment.initialOwner,
    initialBalance: (10n ** 20n).toString(),
    recipient,
    vault,
    commitment,
    transactions,
  };
  return { fixture, owners, userSalt, profile };
}
if (import.meta.main) {
  const { fixture } = await nevmFixture(Number(process.argv[2]));
  process.stdout.write(JSON.stringify(fixture, null, 2) + '\n');
}
