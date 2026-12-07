import { regtestShrincsPaymentInWorker } from '../../../source/wallet/regtestShrincsPayment.ts';
import { parsePaymentWindow } from '@sidhujag/sysweb3-sentry/payment-window';
import { REGTEST_SHRINCS_GENESIS } from '../../../source/shared/p2mrPaymentAddress.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { stageAccountRecovery, stageInitialWallet } from '../../../source/wallet/accountRecovery.ts';
import { getSyscoinUTXOMainnetNetwork, getSyscoinUTXOTestnetNetwork } from '../../../source/utils/defaultNetworks.ts';

const phrase = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const password = 'Synthetic wallet recovery password 1!';
const options = { assertCurrent() {} };

for (const network of [getSyscoinUTXOMainnetNetwork(), getSyscoinUTXOTestnetNetwork()]) {
  test(`new and restored Syscoin HD wallet on ${network.chainId} retains its unpaid pending account`, async () => {
    const first = await stageInitialWallet({ key: String(network.slip44), network, password, phrase }, options);
    const root = first.groups[0]!.accounts.HDAccount[0]!;
    assert.equal(root.paymentProfile, 'shrincs-pending');
    assert.match(root.paymentIdentity!, /^[0-9a-f]{64}$/);
    assert.equal(root.address, '');
    assert.equal(root.xpub, '');
    const restored = await stageAccountRecovery({
      groups: first.groups, imported: [], password: password + '2', phrase,
    }, options);
    assert.deepEqual(restored.groups[0]!.accounts.HDAccount[0], root);
    await assert.rejects(stageAccountRecovery({
      groups: first.groups, imported: [], password, phrase: 'legal winner thank year wave sausage worth useful legal winner thank yellow',
    }, options));
  });
}


test('offline regtest restore reproduces the full receive and change watch page', async () => {
  const prior = process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST;
  process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST = '1';
  try {
    const network = { ...getSyscoinUTXOTestnetNetwork(), chainId: 31337, currency: 'rsys', utxoBackendChain: 'regtest' as const, url: 'http://127.0.0.1:9130' };
    const opts = { ...options, deriveRegtestShrincsPaymentPublicKey: async (secret: string, guard: () => void) => {
      const key = await regtestShrincsPaymentInWorker(secret);
      guard();
      return key.publicKey;
    } };
    const first = await stageInitialWallet({ key: '1', network, password, phrase }, opts);
    const root = first.groups[0]!.accounts.HDAccount[0]!;
    assert.equal(root.paymentProfile, 'shrincs-pending');
    assert.equal(root.address, '');
    const window = parsePaymentWindow(root.xpub, REGTEST_SHRINCS_GENESIS, 'bcrt');
    assert.equal(new Set([...window.receive,...window.change].map(child => child.address)).size, 40);
    const restored = await stageAccountRecovery({groups:first.groups, imported:[], password:password+'2', phrase}, opts);
    const recovered = restored.groups[0]!.accounts.HDAccount[0]!;
    assert.equal(recovered.xpub, root.xpub);
    assert.equal(recovered.paymentIdentity, root.paymentIdentity);
    assert.equal(recovered.paymentKeyDerivation, 'slip27-shrincs-v1');
    assert.equal(recovered.xprv, '');
    assert.equal(root.xprv, '');
  } finally {
    if (prior === undefined) delete process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST;
    else process.env.EXPO_PUBLIC_PALI_SHRINCS_REGTEST = prior;
  }
});
