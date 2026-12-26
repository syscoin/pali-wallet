import { regtestShrincsPaymentInWorker } from '../../../source/wallet/regtestShrincsPayment.ts';
import { createKeyringHost, SoftwareKeyring } from '@sidhujag/sysweb3-keyring/cjs/software.js';
import { SENTRY_NETWORKS } from '../../../source/shared/sentryNetworks.ts';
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


for (const network of [getSyscoinUTXOMainnetNetwork(), getSyscoinUTXOTestnetNetwork()]) {
  test(`offline recovery on ${network.chainId} verifies both branches and the current receiving address`, async t => {
    const registered = network.chainId === 57 ? SENTRY_NETWORKS.mainnet : SENTRY_NETWORKS.testnet;
    const deriveRegtestShrincsPaymentPublicKey = async (secret: string, guard: () => void) => {
      guard();
      const {publicKey} = await regtestShrincsPaymentInWorker(secret);
      guard();
      return publicKey;
    };
    const first = await stageInitialWallet({key:String(network.slip44), network, password, phrase}, options);
    const group = first.groups[0]!;
    const data = new Map<string,unknown>();
    const wallet = new SoftwareKeyring(createKeyringHost({
      async get(key) { return data.get(key); },
      async set(key,value) { data.set(key,value); },
      async deleteItem(key) { data.delete(key); },
      async createManyIfAbsent(items) { for (const [key,value] of Object.entries(items)) data.set(key,value); return true; },
    }), {
      captureEvmSubmission: null, deriveRegtestShrincsPaymentPublicKey,
      async readPublicShrincsPaymentStatus() {
        return {chain: network.chainId === 57 ? 'main' : 'test', blocks: 123, p2mr: {
          genesisHash: registered.genesisHash, nextBlockHeight: 124, preparationActive: true,
          shrincsPaymentActive: true, paymentSignatureSuite: 'shrincs-sha256-v1',
        }};
      }
    });
    let extra;
    try {
      wallet.setVaultStateGetter(() => group);
      await wallet.initializeSession(phrase,password);
      group.accounts.HDAccount[0] = await wallet.activateP2MRPaymentAccount();
      extra = await wallet.deriveP2MRPaymentWindow({receiveStart:20,changeStart:20,count:2});
    } finally { await wallet.destroy(); }
    const active = group.accounts.HDAccount[0]!;
    active.address = extra.receive[1]!.address;
    active.paymentWatchPages = [extra.descriptor];
    const restore = (record = active, words = phrase) => stageAccountRecovery({
      groups: [{ ...group, accounts: { ...group.accounts, HDAccount: { 0: record } } }],
      imported: [], phrase: words, password: password + '2',
    }, {...options, deriveRegtestShrincsPaymentPublicKey});
    const requests = t.mock.method(globalThis, 'fetch', () => { throw Error('Recovery must remain offline'); });
    const recovered = await restore();
    assert.deepEqual(recovered.groups[0]!.accounts.HDAccount[0], active);
    assert.equal(requests.mock.callCount(),0);
    const corrupt = (descriptor: string, field: number) => {
      const parts = descriptor.split(':');
      const roots = parts[field]!;
      parts[field] = (roots[0] === 'a' ? 'b' : 'a') + roots.slice(1);
      return parts.join(':');
    };
    await assert.rejects(restore(active,'legal winner thank year wave sausage worth useful legal winner thank yellow'));
    await assert.rejects(restore({...active,xpub:corrupt(active.xpub,5)}));
    await assert.rejects(restore({...active,paymentWatchPages:[corrupt(extra.descriptor,4)]}));
    await assert.rejects(restore({...active,address:extra.change[0]!.address}));
    await assert.rejects(restore({...active,xpub:extra.descriptor}));
    assert.equal(requests.mock.callCount(),0);
  });
}
