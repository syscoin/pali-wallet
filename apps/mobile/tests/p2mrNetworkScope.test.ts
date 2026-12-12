import assert from 'node:assert/strict';
import test from 'node:test';
import { stageInitialWallet } from '../../../source/wallet/accountRecovery.ts';
import { getUtxoNetwork, getUtxoSdkNetwork } from '../src/core/utxoNetworks.ts';
import { readNativeP2MRPaymentActive } from '../src/core/utxoReadSession.ts';
import { previewNativeNetworkSelection, recoveryVerificationRecords } from '../src/custody/walletCatalogue.ts';
import { ACCOUNT_FIXTURE_PASSWORD, ACCOUNT_FIXTURE_PHRASE, createAccountRecordTestFixture } from './accountRecordTestFixture.ts';

test('a pending Syscoin account selects the separate Bitcoin or Ethereum signer when switching networks', async () => {
  const fixture = await createAccountRecordTestFixture();
  try {
    const binding = 'ab'.repeat(32);
    const base = fixture.record(binding);
    const groups = await Promise.all((['syscoin', 'bitcoin'] as const).map(async id => {
      const network = getUtxoSdkNetwork(getUtxoNetwork(id));
      const staged = await stageInitialWallet({ key: String(network.slip44), phrase: ACCOUNT_FIXTURE_PHRASE,
        password: ACCOUNT_FIXTURE_PASSWORD, network }, { assertCurrent() {} });
      return staged.groups[0]!;
    }));
    const [syscoin, bitcoin] = groups;
    assert.equal(syscoin!.accounts.HDAccount[0]!.paymentProfile, 'shrincs-pending');
    assert.equal(bitcoin!.accounts.HDAccount[0]!.paymentProfile, undefined);
    const record = recoveryVerificationRecords({
      ...base, groups: [...base.groups, ...groups], active: { accountId: 'hd:57:0', networkId: 'syscoin' },
    }, binding);
    assert.deepEqual(previewNativeNetworkSelection(record, 'bitcoin', null), {
      accountId: 'hd:0:0', address: bitcoin!.accounts.HDAccount[0]!.address, networkId: 'bitcoin',
    });
    assert.deepEqual(previewNativeNetworkSelection(record, 'ethereum', null), {
      accountId: 'hd:60:0', address: fixture.identity.address, networkId: 'ethereum',
    });
    const misplaced = structuredClone(record);
    misplaced.groups.find(group => group.key === '0')!.accounts.HDAccount[0] = syscoin!.accounts.HDAccount[0]!;
    assert.throws(() => recoveryVerificationRecords(misplaced, binding));
  } finally { await fixture.close(); }
});

test('P2MR activation reads require the expected Syscoin chain and genesis before reaching Blockbook', async () => {
  const syscoin = getUtxoNetwork('syscoin');
  const bitcoin = getUtxoNetwork('bitcoin');
  for (const network of [bitcoin, { ...syscoin, genesisHash: bitcoin.genesisHash }]) {
    let requests = 0;
    const active = await readNativeP2MRPaymentActive(network, undefined, new AbortController().signal, () => {}, async () => {
      requests++;
      throw new Error('Unexpected request');
    });
    assert.equal(active, false);
    assert.equal(requests, 0);
  }
});
