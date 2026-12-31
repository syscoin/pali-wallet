import {
  Interface,
  ZeroHash,
  getBytes,
  getAddress,
  id,
  keccak256,
  toQuantity,
  toBeHex,
} from 'ethers';
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  decodeFrameTransaction,
  frameSigningHash,
  frameTransactionId,
  maxFrameGas,
} from '../../source/wallet/eip8141Frame.mjs';
import { prepareNativeAccountDeployment } from '../../source/wallet/eip8141NativeAccount.mjs';
import { projectNativeFrameIntent } from '../../source/wallet/nativeFrameIntent.mjs';
import {
  pairNevmFrameRpc,
  pairNevmSiteRpc,
  pairNevmWalletRpc,
} from '../../source/wallet/nevmFrame.mjs';

import { nevmFixture } from './nevm-frame-fixture.mjs';

const proxy = '0x600100';
const manager = '0x600200';
const relayLogic = '0x600300';
const managerAddress = '0x' + '12'.repeat(20);
const relayAddress = '0x' + '34'.repeat(20);
const relay = '0x' + '56'.repeat(20);
const word = (n) => toBeHex(n, 32);

function simulated({ fixture, owners, userSalt, profile }) {
  const {
    chainId,
    genesisHash,
    vault,
    sender,
    factory,
    factoryCode,
    implementation,
    implementationCode,
    transactions,
  } = fixture;
  const pins = {
    enabled: true,
    chainId,
    genesisHash,
    vault,
    relay,
    vaultCodeHash: keccak256(proxy),
    relayCodeHash: keccak256(proxy),
    vaultImplementationHash: keccak256(manager),
    relayImplementationHash: keccak256(relayLogic),
  };
  const blockHash = '0x' + '42'.repeat(32);
  const status = {
    chainId: toQuantity(chainId),
    genesisHash,
    active: true,
    blockHash,
    blockNumber: '0x1',
    type: '0x6',
    frameProfile: 'eip8141',
    frameFeeAsset: { kind: 'nativeSys' },
  };
  const header = {
    number: '0x1',
    hash: blockHash,
    baseFeePerGas: '0x3b9aca00',
  };
  const code = new Map([
    [factory, factoryCode],
    [implementation, implementationCode],
    [managerAddress, manager],
    [relayAddress, relayLogic],
    [vault, proxy],
    [relay, proxy],
    [
      sender,
      '0x363d3d373d3d3d363d73' +
        profile.implementation.slice(2) +
        '5af43d82803e903d91602b57fd5bf3',
    ],
  ]);
  const views = new Map([
    [
      vault,
      {
        'frameDepositsOnly()': word(1),
        'paused()': ZeroHash,
        'SYSAssetGuid()': word(123456),
        'trustedRelayerContract()': word(relay),
      },
    ],
    [relay, { 'syscoinVaultManager()': word(vault) }],
    [
      sender,
      {
        'ownerCommitment()': transactions[1].nextCommitment,
        'ownerRotation()': word(2),
        'validator()': ZeroHash,
        'recoveryModule()': ZeroHash,
        'approvalCommitment()': ZeroHash,
      },
    ],
  ]);
  const state = {
    nonce: '0x3',
    balance: toQuantity(BigInt(fixture.initialBalance)),
    sent: [],
    pending: undefined,
  };
  const request = async (method, args) => {
    switch (method) {
      case 'eth_chainId':
        return toQuantity(chainId);
      case 'eth_getBlockByNumber':
        return args[0] === '0x0'
          ? { number: '0x0', hash: genesisHash }
          : header;
      case 'eth_getFrameStatus':
        return status;
      case 'eth_sendRawTransaction':
        state.sent.push(args[0]);
        return frameTransactionId(decodeFrameTransaction(args[0]));
    }
    if (method === 'eth_getTransactionCount' && args.at(-1) === 'pending')
      return state.pending ?? state.nonce;
    assert.deepEqual(args.at(-1), { blockHash, requireCanonical: true });
    const [address] = args;
    switch (method) {
      case 'eth_getCode':
        return code.get(address);
      case 'eth_getStorageAt':
        return word(address === vault ? managerAddress : relayAddress);
      case 'eth_getTransactionCount':
        return state.nonce;
      case 'eth_getBalance':
        return state.balance;
      case 'eth_call': {
        const { to, data } = address;
        return Object.entries(views.get(to)).find(
          ([signature]) => id(signature).slice(0, 10) === data
        )?.[1];
      }
      default:
        assert.fail(method);
    }
  };
  const keys = { initialOwner: owners[0].opening, userSalt };
  const options = {
    ...keys,
    owner: owners[2].opening,
    nextOwner: owners[3].opening,
    signatureBytes: 5777,
    fees: { maxFee: 4000000000000000n, tip: 100000000n },
    transaction: {
      from: sender,
      to: vault,
      data: transactions[2].data,
      value: toQuantity(10n ** 18n),
    },
  };
  return { request, pins, state, status, header, views, code, keys, options };
}

const vectors = new Map(
  await Promise.all(
    [57, 5700].map(async (chain) => [chain, await nevmFixture(chain)])
  )
);

for (const [chainId, vector] of vectors) {
  test(
    'NEVM ' +
      chainId +
      ' signs one stateless atomic site batch and keeps rotation independent',
    async () => {
      const { request, options, pins, header, state } = simulated(vector);
      const { owner, nextOwner, initialOwner, userSalt } = options;
      const from = vector.fixture.sender;
      const calls = [
        { from, to: relayAddress, value: '0x2', data: '0x1234' },
        { from, to: managerAddress, value: '0x3' },
        { from, to: relayAddress, data: '0x5678' },
      ];
      const input = { owner, nextOwner, initialOwner, userSalt, calls };
      const client = await pairNevmSiteRpc(request, pins);
      await assert.rejects(client.prepare(input), /block gas/);
      header.gasLimit = toQuantity(30000000n);
      for (const change of [
        { call: calls[0] },
        { payment: {} },
        { signatureBytes: 548 },
        { calls: [] },
        { calls: Array(9).fill(calls[0]) },
        { calls: [{ from, to: from }] },
        { calls: [{ from, to: relayAddress, flags: 4 }] },
        {
          calls: calls.map((call) => ({
            ...call,
            data: '0x' + 'ff'.repeat(8193),
          })),
        },
      ])
        await assert.rejects(client.prepare({ ...input, ...change }));
      await assert.rejects(
        (
          await pairNevmFrameRpc(request, pins)
        ).prepare({
          ...options,
          calls,
        }),
        /batch/
      );
      const { review, authorize } = await client.prepare(input, true);
      assert.equal(review.action.kind, 'batch');
      assert.equal(review.action.value, 5n);
      assert.equal(review.signatureBytes, 5777);
      assert.equal(review.intent.actions.length, calls.length);
      const balance = state.balance;
      state.balance = toQuantity(review.maxFee + 4n);
      await assert.rejects(client.prepare(input), /Not enough/);
      state.balance = balance;
      calls[0].data = '0xdead';
      const { signer } = vector.owners[2];
      const signed = await authorize({
        approve: (r) => r === review,
        sign: (digest) => signer.sign(getBytes(digest)),
        verify: (digest, proof) =>
          signer.verifyProof(getBytes(digest), getBytes(proof)),
      });
      const tx = decodeFrameTransaction(signed.raw);
      assert.equal(maxFrameGas(tx), review.maxGas);
      assert.deepEqual(
        tx.frames.map((f) => f.flags),
        [0, 3, 0, 4, 4, 0]
      );
      assert.equal(tx.frames[3].data, '0x1234');
      const project = (statuses) =>
        projectNativeFrameIntent({
          account: from,
          transaction: tx,
          profile: { chainId: BigInt(chainId), verifier: review.verifier },
          receipt: {
            type: '0x6',
            from,
            transactionHash: signed.id,
            blockHash: header.hash,
            status: statuses.every((s) => s === 1) ? '0x1' : '0x0',
            frameReceipts: [1, 1, 1, ...statuses].map((s) => ({
              status: '0x' + s,
            })),
          },
        });
      assert.equal(project([1, 1, 1]).status, 'success');
      for (const statuses of [
        [0, 2, 2],
        [1, 0, 2],
        [1, 1, 0],
      ]) {
        const result = project(statuses);
        assert.equal(result.status, 'failed');
        assert.equal(result.rotationStatus, 'success');
        assert.ok(result.actions.every((call) => call.status !== 'success'));
      }
      for (const statuses of [
        [0, 1, 1],
        [1, 2, 2],
        [0, 0, 2],
      ])
        assert.equal(project(statuses).status, 'unknown');
      tx.frames[3].flags = 0;
      assert.equal(project([1, 1, 1]).kind, 'unknown');
      header.gasLimit = '0x100';
      await assert.rejects(client.broadcast(signed.raw), /block gas/);
      assert.deepEqual(state.sent, []);
    }
  );

  test(
    'NEVM ' +
      chainId +
      ' wallet Send uses only the native owner and rechecks policy',
    async () => {
      const { request, options, pins, views, state, header } =
        simulated(vector);
      const { owner, nextOwner, initialOwner, userSalt, signatureBytes } =
        options;
      const payment = { recipient: relayAddress, value: 123456789n };
      const input = {
        initialOwner,
        userSalt,
        owner,
        nextOwner,
        signatureBytes,
        payment,
      };
      const client = await pairNevmWalletRpc(request, {
        enabled: true,
        chainId,
        genesisHash: pins.genesisHash,
      });
      const { review, authorize } = await client.prepare(input);
      assert.deepEqual(review.action, {
        kind: 'payment',
        target: relayAddress,
        value: payment.value,
        data: '0x',
      });
      assert.equal(review.sender, vector.fixture.sender);
      assert.equal(review.tip, 1000000000n);
      assert.equal(review.maxFee, 3000000000n * review.maxGas);
      assert.equal(review.rotation, 2n);
      for (const change of [
        { fees: options.fees },
        { signatureBytes: 548 },
        { transaction: options.transaction },
        { payment: { ...payment, data: '0xffff' } },
        { payment: { ...payment, value: 0n } },
        { payment: { ...payment, recipient: review.sender } },
      ])
        await assert.rejects(client.prepare({ ...input, ...change }));
      await assert.rejects(
        (await pairNevmFrameRpc(request, pins)).prepare(input)
      );
      state.balance = toQuantity(payment.value + review.maxFee - 1n);
      await assert.rejects(
        client.prepare(input),
        chainId === 5700 ? /Not enough tSYS/ : /Not enough SYS/
      );
      state.balance = toQuantity(payment.value + review.maxFee);
      state.pending = '0x4';
      await assert.rejects(client.prepare(input), /pending/);
      state.pending = state.nonce;
      const again = await client.prepare(input);
      const price = header.baseFeePerGas;
      header.baseFeePerGas = toQuantity(2000000001n);
      await assert.rejects(
        again.authorize({
          approve: () => true,
          sign: () => assert.fail('unexpected signature'),
          verify: () => true,
        }),
        /fees changed/
      );
      header.baseFeePerGas = price;
      const policy = views.get(review.sender);
      policy['approvalCommitment()'] = word(10);
      let signed = false;
      await assert.rejects(
        authorize({
          approve: () => true,
          sign: () => {
            signed = true;
          },
          verify: () => true,
        }),
        /Unsupported NEVM account state/
      );
      assert.equal(signed, false);
      assert.deepEqual(state.sent, []);
    }
  );

  test(
    'NEVM ' + chainId + ' uses the paired block only for HD key selection',
    async () => {
      const { request, pins, state, keys, options, views } = simulated(vector);
      const methods = [];
      const client = await pairNevmFrameRpc((method, params) => {
        methods.push(method);
        return request(method, params);
      }, pins);
      const { account, rotation } = await client.pairedOwner(keys);
      assert.equal(account.sender, vector.fixture.sender);
      assert.equal(rotation, 2n);
      assert.equal(methods.length, 12);
      assert.ok(!methods.includes('eth_getStorageAt'));

      views.get(pins.vault)['paused()'] = word(1);
      await assert.rejects(client.prepare(options), /bridge is unavailable/);
      views.get(pins.vault)['paused()'] = ZeroHash;
      const prepared = await client.prepare(options);
      assert.equal(prepared.review.rotation, rotation);
      assert.equal(
        prepared.review.signingHash,
        vector.fixture.transactions[2].signatureHash
      );
      views.get(account.sender)['approvalCommitment()'] = word(1);
      await assert.rejects(
        client.prepare(options),
        /Unsupported NEVM account state/
      );
      assert.equal(state.sent.length, 0);
    }
  );

  test(
    'NEVM ' +
      chainId +
      ' signs the exact VM vectors and commits to a single funded vault call',
    async () => {
      const { fixture, owners } = vector;
      const { request, pins, state, keys, options } = simulated(vector);
      const client = await pairNevmFrameRpc(request, pins);
      const account = await client.account(keys);
      assert.equal(account.sender, fixture.sender);
      assert.equal(account.genesisHash, fixture.genesisHash);
      assert.deepEqual((await client.state(keys)).account, account);
      for (const row of fixture.transactions) {
        const tx = decodeFrameTransaction(row.raw);
        assert.equal(tx.chainId, BigInt(chainId));
        assert.equal(tx.nonce, BigInt(row.nonce));
        assert.equal(frameTransactionId(tx), row.txID);
        assert.equal(frameSigningHash(tx), row.signatureHash);
        assert.equal(maxFrameGas(tx), BigInt(row.maxGas));
        assert.equal(
          owners[row.rotation].signer.verifyProof(
            getBytes(row.signatureHash),
            getBytes(tx.frames[0].data).subarray(64)
          ),
          true
        );
      }
      const { review, authorize } = await client.prepare(options);
      const { signer } = owners[2];
      const funded = state.balance;
      state.balance = '0x0';
      await assert.rejects(
        client.prepare(options),
        chainId === 5700 ? /Not enough tSYS/ : /Not enough SYS/
      );
      state.balance = funded;
      assert.equal(review.action.kind, 'deposit');
      assert.equal(review.action.commitment, fixture.commitment.slice(2));
      assert.equal(review.action.target, fixture.vault);
      assert.equal(review.action.value, 10n ** 18n);
      assert.equal(review.expectedFeeAsset, 'SYS');
      assert.equal(review.reservation, 1100000000n * review.maxGas);
      assert.equal(review.signingHash, fixture.transactions[2].signatureHash);
      assert.equal(review.genesisHash, fixture.genesisHash);
      assert.ok(Object.isFrozen(review) && Object.isFrozen(review.action));
      options.transaction.to = relay;
      const signed = await authorize({
        approve: (approved) => review === approved,
        sign: (digest, size) =>
          signer.signPrepared((actual) => {
            assert.equal(size, actual);
            return getBytes(digest);
          }),
        verify: (digest, proof) =>
          signer.verifyProof(getBytes(digest), getBytes(proof)),
      });
      assert.equal(signed.raw, fixture.transactions[2].raw);
      await assert.rejects(
        client.broadcast(fixture.transactions[1].raw),
        /authorization/
      );
      const sending = client.broadcast(signed.raw);
      await assert.rejects(client.broadcast(signed.raw), /authorization/);
      assert.equal(await sending, fixture.transactions[2].txID);
      assert.deepEqual(state.sent, [signed.raw]);
      await assert.rejects(client.broadcast(signed.raw), /authorization/);
      await assert.rejects(authorize({}), /already consumed/);
    }
  );
}

test('NEVM refuses bare profiles, copied capabilities and implicit activation', async () => {
  const vector = vectors.get(57);
  const { request, pins, keys } = simulated(vector);
  for (const profile of [{ ...vector.profile }, vector.profile]) {
    assert.throws(
      () =>
        prepareNativeAccountDeployment(
          profile,
          keys.userSalt,
          keys.initialOwner,
          5700n
        ),
      /Unsupported/
    );
  }
  assert.throws(
    () =>
      prepareNativeAccountDeployment(
        { ...vector.profile },
        keys.userSalt,
        keys.initialOwner,
        57n
      ),
    /Unsupported/
  );
  for (const config of [
    undefined,
    { ...pins, enabled: false },
    { ...pins, chainId: 5757 },
    { ...pins, chainId: 5700 },
    { ...pins, genesisHash: ZeroHash },
  ])
    await assert.rejects(pairNevmFrameRpc(request, config));
});

const invalidations = {
  activation: (x) => {
    x.status.active = false;
  },
  type: (x) => {
    x.status.type = '0x2';
  },
  profile: (x) => {
    x.status.frameProfile = 'other';
  },
  'mixed fee asset': (x) => {
    x.status.frameFeeAsset.tank = relay;
  },
  'fee asset': (x) => {
    x.status.frameFeeAsset.kind = 'prepaidZkSys';
  },
  genesis: (x) => {
    x.status.genesisHash = ZeroHash;
  },
  header: (x) => {
    x.header.hash = ZeroHash;
  },
  'vault paused': (x) => {
    x.views.get(x.pins.vault)['paused()'] = word(1);
  },
  'legacy vault': (x) => {
    x.views.get(x.pins.vault)['frameDepositsOnly()'] = ZeroHash;
  },
  asset: (x) => {
    x.views.get(x.pins.vault)['SYSAssetGuid()'] = word(1);
  },
  relay: (x) => {
    x.views.get(x.pins.vault)['trustedRelayerContract()'] = ZeroHash;
  },
  implementation: (x) => {
    x.code.set(managerAddress, '0x600400');
  },
  owner: (x) => {
    x.views.get(x.options.transaction.from)['ownerCommitment()'] = word(1);
  },
  policy: (x) => {
    x.views.get(x.options.transaction.from)['approvalCommitment()'] = word(1);
  },
  'fee rise': (x) => {
    x.header.baseFeePerGas = toQuantity(10n ** 11n);
  },
  'insufficient fee balance': (x) => {
    x.state.balance = toQuantity(10n ** 18n);
  },
};
for (const [label, change] of Object.entries(invalidations)) {
  test(
    'NEVM rechecks ' + label + ' after review and before signing',
    async () => {
      const simulatedChain = simulated(vectors.get(57));
      const { request, pins, options, state } = simulatedChain;
      const client = await pairNevmFrameRpc(request, pins);
      const { authorize } = await client.prepare(options);
      let signed = false;
      await assert.rejects(
        authorize({
          approve: () => {
            change(simulatedChain);
            return true;
          },
          sign: () => {
            signed = true;
          },
          verify: () => true,
        })
      );
      assert.equal(signed, false);
      assert.equal(state.sent.length, 0);
    }
  );
}

test('NEVM rejects arbitrary, mixed-domain, unbacked and malformed calls before review', async () => {
  const { request, pins, options, state } = simulated(vectors.get(57));
  const client = await pairNevmFrameRpc(request, pins);
  const tx = options.transaction;
  for (const override of [
    { action: 'execute' },
    { chainId: '0x1644' },
    { genesisHash: ZeroHash },
    { from: relay },
    { to: relay },
    { value: '0x0' },
    { data: tx.data + '00' },
    { data: '0x' },
    { asset: 'zkSYS' },
  ])
    await assert.rejects(
      client.prepare({ ...options, transaction: { ...tx, ...override } })
    );
  await assert.rejects(
    client.prepare({ ...options, fees: { maxFee: 1n, tip: 0n } }),
    /fee cap/
  );
  assert.equal(state.sent.length, 0);
});

test('NEVM computes a native aggregate cap on a counterfactual account', async () => {
  const vector = vectors.get(5700);
  const { request, pins, options, state, code } = simulated(vector);
  state.nonce = '0x0';
  code.set(vector.fixture.sender, '0x');
  const client = await pairNevmFrameRpc(request, pins);
  const { review } = await client.prepare({
    ...options,
    owner: options.initialOwner,
    nextOwner: vector.owners[1].opening,
    fees: undefined,
  });
  assert.equal(review.rotation, 0n);
  assert.equal(review.factory, getAddress(vector.fixture.factory));
  assert.equal(review.maxFee, 3000000000n * review.maxGas);
  assert.equal(review.reservation, 2000000000n * review.maxGas);
});

test('NEVM never turns a bridge registration into a paid transaction', async () => {
  const { request, pins, options, state } = simulated(vectors.get(57));
  const client = await pairNevmFrameRpc(request, pins);
  const registration = {
    from: options.transaction.from,
    to: '0x0000000000000000000000000000000000000004',
    data: id('Syscoin Bridge transfer'),
    value: '0x0',
  };
  for (const transaction of [
    registration,
    { ...registration, action: 'authorize', message: 'Syscoin Bridge transfer' },
    { ...options.transaction, action: 'deposit' },
    { ...options.transaction, genesisHash: pins.genesisHash },
  ]) {
    await assert.rejects(client.prepare({ ...options, transaction }), /Invalid NEVM Frame bridge request/);
  }
  assert.deepEqual(state.sent, []);
});

for (const [chainId, vector] of vectors) {
  test(`NEVM ${chainId} only offers relay for an exact v141 burn to this account`, () =>
    checkRelay(chainId, vector)
  );
}

async function checkRelay(chainId, vector) {
  const { request, pins, options, state } = simulated(vector);
  const client = await pairNevmFrameRpc(request, pins);
  // One stripped v141 transaction with a single 1 SYSX allocation. The
  // header and branch are placeholders, not evidence of on-chain inclusion.
  const stripped =
    '0x8d00000001' +
    '07'.repeat(32) +
    '0000000000ffffffff0100000000000000001e6a1c0186c34001000914' +
    vector.fixture.sender.slice(2).toLowerCase() +
    '00000000';
  const abi = new Interface([
    'function relayTx(uint64,bytes,uint256,uint256[],bytes,bytes,uint256[])',
  ]);
  const build = (raw) =>
    abi.encodeFunctionData('relayTx', [
      1,
      raw,
      1,
      [1],
      '0x' + '55'.repeat(80),
      '0x0100000001' + '00'.repeat(32) + 'ffffffff',
      [1],
    ]);
  const relayCall = (raw) =>
    client.prepare({
      ...options,
      fees: undefined,
      transaction: {
        ...options.transaction,
        to: relay,
        value: '0x0',
        data: build(raw),
      },
    });
  await assert.rejects(relayCall(stripped.replace('0x8d', '0x8a')));
  await assert.rejects(
    relayCall(
      stripped.replace(
        vector.fixture.sender.slice(2).toLowerCase(),
        relay.slice(2)
      )
    )
  );
  const funded = state.balance;
  state.balance = '0x0';
  await assert.rejects(
    relayCall(stripped),
    chainId === 5700 ? /Not enough tSYS/ : /Not enough SYS/
  );
  state.balance = funded;
  const { review, authorize } = await relayCall(stripped);
  assert.equal(review.action.kind, 'relay');
  assert.equal(review.action.satoshis, 100000000n);
  assert.equal(review.action.value, 0n);
  const { signer } = vector.owners[2];
  const signed = await authorize({
    approve: (approved) => approved === review,
    sign: (digest) => signer.sign(getBytes(digest)),
    verify: (digest, proof) =>
      signer.verifyProof(getBytes(digest), getBytes(proof)),
  });
  const frame = decodeFrameTransaction(signed.raw).frames.at(-1);
  assert.equal(frame.target, relay);
  assert.equal(frame.value, 0n);
  assert.equal(frame.data, build(stripped));
  assert.equal(frame.mode, 2);
}

test('NEVM rechecks deployment after signing and refuses an unrelated broadcast', async () => {
  const vector = vectors.get(5700);
  const { request, pins, options, status, state } = simulated(vector);
  const client = await pairNevmFrameRpc(request, pins);
  const { authorize } = await client.prepare(options);
  const { signer } = vector.owners[2];
  const { raw } = await authorize({
    approve: () => true,
    sign: (digest) => signer.sign(getBytes(digest)),
    verify: (digest, proof) =>
      signer.verifyProof(getBytes(digest), getBytes(proof)),
  });
  status.active = false;
  await assert.rejects(client.broadcast(raw), /domain/);
  await assert.rejects(
    client.broadcast(vector.fixture.transactions[0].raw),
    /authorization/
  );
  assert.deepEqual(state.sent, []);
});
