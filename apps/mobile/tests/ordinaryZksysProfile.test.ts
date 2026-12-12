import assert from 'node:assert/strict';
import test from 'node:test';
import { ownerCommitment } from '../../../scripts/shrincs-dev/payment-frame.mjs';
import { pairOrdinaryProfile } from '../../../source/wallet/ordinaryZksysProfile.ts';

const word = (n: string) => '0x' + n.repeat(32);
const sender = '0x' + '31'.repeat(20);
const manifest = {
  schema: 'ordinary-private-v1',
  chainId: '0x7a69',
  profileMarker:
    '0x758b3df79f0fdb1b63c5f8c924843ff083a27571457689eea1633e4e2d93f9f3',
  genesisStateRoot: word('12'),
  guestSha256: word('34'),
};
const profile = {
  ...manifest,
  blockNumber: '0x7',
  blockHash: word('56'),
  baseFeePerGas: '0x1',
};
const id = word('78');
const sealed = {
  type: '0x6',
  transactionHash: id,
  from: sender,
  to: '0x' + '12'.repeat(20),
  status: '0x0',
  blockNumber: '0x6',
  blockHash: word('89'),
  gasUsed: '0x300',
  effectiveGasPrice: '0x11',
};
const snapshot = {
  address: sender,
  blockNumber: sealed.blockNumber,
  blockHash: sealed.blockHash,
  nonce: '0x1',
  rotation: '0x1',
  balance: '0x10',
  installedCommitment: word('ab'),
};
function paired(
  answer: (method: string, params: unknown[]) => unknown,
  account = { sender } as Parameters<typeof pairOrdinaryProfile>[1]
) {
  return pairOrdinaryProfile(
    {
      current() {},
      crypto: globalThis.crypto,
      run: async () => {
        throw Error('Unexpected signing');
      },
      fetch: async (url, options) => {
        assert.equal(url, 'http://127.0.0.1:3070/');
        assert.equal(options?.redirect, 'error');
        assert.deepEqual(options?.headers, {
          'Content-Type': 'application/json',
        });
        const request = JSON.parse(String(options?.body));
        return Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: answer(request.method, request.params),
        });
      },
    },
    account,
    JSON.stringify(manifest),
    '3070'
  );
}

test('ordinary wallet rejects a different guest or genesis before receipt and account reads', async () => {
  for (const replacement of [
    { guestSha256: word('ff') },
    { genesisStateRoot: word('fe') },
    { profileMarker: word('77') },
    { chainId: '0x1' },
  ]) {
    const p = paired((method) => {
      assert.equal(method, 'zks_getPrivatePaymentProfile');
      return { ...profile, ...replacement };
    });
    await assert.rejects(p.lookup(id), /identity/);
  }
});

test('ordinary receipt lookup verifies the sealed block and distinguishes pending from a revert', async () => {
  let receipt: typeof sealed | null = null,
    state = snapshot;
  const p = paired((method, params) => {
    if (method === 'zks_getPrivatePaymentProfile') return profile;
    if (method === 'eth_getTransactionReceipt') {
      assert.deepEqual(params, [id]);
      return receipt;
    }
    assert.equal(method, 'zks_getPrivatePaymentAccount');
    assert.deepEqual(params, [sender, sealed.blockNumber]);
    return state;
  });
  assert.match(await p.lookup(id), /no sealed receipt/);
  receipt = sealed;
  assert.match(await p.lookup(id), /Action reverted · Fee 13056/);
  state = { ...snapshot, blockHash: word('cc') };
  await assert.rejects(p.lookup(id), /sealed block/);
});

test('ordinary oversized calldata and unbounded fee are rejected before requesting a signature', async () => {
  const p = paired(() => assert.fail('No RPC expected'));
  await assert.rejects(
    p.review(sender, '0', '0x' + '11'.repeat(513), '1'),
    /512 bytes/
  );
  await assert.rejects(
    p.review(sender, '0', '0x', String(1n << 256n)),
    /integer amount/
  );
});

test('stored approval checks both standard and compact sealed receipts', async () => {
  const expected = {
    guestSha256: manifest.guestSha256,
    sender,
    recipient: sealed.to,
    rotation: 0,
    feeLimit: '13056',
    successor: snapshot.installedCommitment,
  };
  for (const large of [false, true]) {
    let compact = 0;
    const p = paired((method, params) => {
      if (method === 'zks_getPrivatePaymentProfile') return profile;
      if (method === 'zks_getPrivatePaymentAccount') return snapshot;
      assert.deepEqual(params, [id]);
      if (method === 'eth_getTransactionReceipt')
        return large
          ? { ...sealed, logs: [{ data: '0x' + '65'.repeat(39000) }] }
          : sealed;
      assert.equal(method, 'zks_getPrivatePaymentReceipt');
      compact++;
      return sealed;
    });
    assert.equal((await p.lookupStatus(id, expected)).sealed, true);
    assert.equal(compact, large ? 1 : 0);
    for (const wrong of [
      { guestSha256: word('fc') },
      { successor: word('21') },
      { feeLimit: '13055' },
      { recipient: sender },
    ]) {
      await assert.rejects(p.lookup(id, { ...expected, ...wrong }), /differs/);
    }
  }
});
test('ordinary wallet accepts a valid EIP-55 recipient and rejects an incorrect checksum locally', async () => {
  let requests = 0;
  const p = paired(() => {
    requests++;
    throw Error('Reached the pinned node');
  });
  const checksummed = '0x5Aeda56215b167893e80B4fE645BA6d5Bab767DE';
  await assert.rejects(p.review(checksummed, '0', '0x', '1'), /checksum/);
  assert.equal(requests, 0);
  const { getAddress } = await import('ethers');
  await assert.rejects(
    p.review(getAddress(checksummed.toLowerCase()), '0', '0x', '1'),
    /Reached the pinned node/
  );
  assert.equal(requests, 1);
});

test('confirmation checks current pool capacity at the same sealed block before signing or recording', async () => {
  let admitted = true,
    quotes = 0,
    signatures = 0,
    records = 0;
  const publicKey = '0x' + '28'.repeat(48),
    salt = word('19');
  const opening = ownerCommitment(31337n, 0n, salt, publicKey);
  const account = {
    sender: '0x' + opening.slice(-40),
    owner: async (rotation: number) => ({
      publicKey,
      salt: rotation ? word('20') : salt,
      sign: async () => {
        signatures++;
        throw Error('Unexpected signing');
      },
    }),
    reserve: async () => null,
  } as unknown as Parameters<typeof pairOrdinaryProfile>[1];
  const client = paired((method) => {
    if (method === 'zks_getPrivatePaymentProfile') return profile;
    if (method === 'zks_getPrivatePaymentAccount')
      return {
        ...snapshot,
        address: account.sender,
        nonce: '0x0',
        rotation: '0x0',
        installedCommitment: null,
        balance: '0x1234567890abcdef',
        blockNumber: profile.blockNumber,
        blockHash: profile.blockHash,
      };
    if (method === 'eth_getTransactionCount') return '0x0';
    assert.equal(method, 'zks_checkPrivatePaymentBudget');
    quotes++;
    return { ok: admitted, blockHash: profile.blockHash };
  }, account);
  const review = await client.review(sealed.to, '0', '0x', '1000000000000');
  assert.equal(quotes, 1);
  admitted = false;
  await assert.rejects(
    review.confirm(async () => {
      records++;
    }),
    /cannot admit/
  );
  assert.deepEqual(
    { quotes, signatures, records },
    { quotes: 2, signatures: 0, records: 0 }
  );
});
