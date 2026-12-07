import assert from 'node:assert/strict';
import test from 'node:test';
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
function paired(answer: (method: string, params: unknown[]) => unknown) {
  const account = { sender } as Parameters<typeof pairOrdinaryProfile>[1];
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
