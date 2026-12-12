import assert from 'node:assert/strict';
import test from 'node:test';
import { Wallet } from 'ethers/wallet';
import { isLegacyEvmWalletKey } from '../../../source/wallet/legacyEvmWalletKey.ts';

import {
  isLegacyEvmDappSigningMethod,
} from '../../../source/shared/syscoinNetworkPolicy.ts';
import {
  createNativeNetwork,
  getNativeNetwork,
  legacyEvmWalletEnabled,
  nativeSigningEnabled,
} from '../src/custody/networkContext.ts';

test('an old software account can migrate on the registered chain without re-enabling dapp ECDSA', () => {
  const network = getNativeNetwork('ethereum');
  const rpc = [network];
  assert.equal(legacyEvmWalletEnabled(network.id, rpc, 'HDAccount'), true);
  assert.equal(legacyEvmWalletEnabled(network.id, rpc, 'Imported'), true);
  for (const type of ['SmartAccount', 'Frame', 'Ledger', 'Trezor', 'watch', undefined])
    assert.equal(legacyEvmWalletEnabled(network.id, rpc, type), false);
  assert.equal(legacyEvmWalletEnabled(network.id, undefined, 'HDAccount'), false);
  const foreign = createNativeNetwork({ ...network, rpcUrl: 'https://foreign.example' });
  assert.equal(legacyEvmWalletEnabled(foreign.id, [foreign], 'HDAccount'), false);
  assert.equal(nativeSigningEnabled(network.id, rpc), false);
  for (const method of ['eth_sendTransaction', 'eth_signTransaction', 'personal_sign', 'wallet_sendCalls'])
    assert.equal(isLegacyEvmDappSigningMethod(method), true);
});

test('an encrypted key record must commit to the selected legacy address', () => {
  const wallet = Wallet.fromPhrase(
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
  );
  // Public BIP39 test vector, not a wallet import or network transaction.
  const record = { address: wallet.address, xpub: wallet.signingKey.publicKey, xprv: 'fixture ciphertext' };
  assert.equal(isLegacyEvmWalletKey('HDAccount', record), true);
  assert.equal(isLegacyEvmWalletKey('Imported', record), false);
  assert.equal(isLegacyEvmWalletKey('Imported', { ...record, isImported: true }), true);
  assert.equal(isLegacyEvmWalletKey('HDAccount', { ...record, xpub: wallet.address }), false);
  assert.equal(isLegacyEvmWalletKey('HDAccount', { ...record, paymentProfile: 'shrincs-pending' }), false);
  assert.equal(isLegacyEvmWalletKey('HDAccount', { ...record, address: '0x1111111111111111111111111111111111111111' }), false);
  assert.equal(isLegacyEvmWalletKey('Frame', record), false);
});
