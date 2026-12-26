import assert from 'node:assert/strict';
import test from 'node:test';
import { Wallet } from 'ethers/wallet';
import { isEvmDappSigningKey, isLegacyEvmWalletKey } from '../../../source/wallet/legacyEvmWalletKey.ts';

import {
  canReviewEvmDappRequest,
  getPqFrameLaunchNetworkMode,
} from '../../../source/shared/syscoinNetworkPolicy.ts';
import {
  createNativeNetwork,
  getNativeNetwork,
  legacyEvmWalletEnabled,
  nativeSigningEnabled,
} from '../src/custody/networkContext.ts';

test('wallet migration and dapp signing have separate permissions on registered networks', () => {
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
  assert.equal(canReviewEvmDappRequest('eth_sendTransaction', network, 'HDAccount'), true);
  assert.equal(canReviewEvmDappRequest('eth_sendTransaction', foreign, 'HDAccount'), false);
  for (const method of ['eth_signTransaction', 'eth_sign', 'wallet_sendCalls'])
    assert.equal(canReviewEvmDappRequest(method, network, 'HDAccount'), false);
});

test('registered 5757 keeps Guardian and signing out of dapp requests', () => {
  const network = getNativeNetwork('zksys');
  assert.equal(network.chainId, '5757');
  assert.equal(getPqFrameLaunchNetworkMode(network), 'zkSYS-frames');
  for (const method of ['eth_sendTransaction', 'personal_sign', 'eth_signTypedData', 'eth_signTypedData_v3', 'eth_signTypedData_v4']) {
    assert.equal(canReviewEvmDappRequest(method, network, 'HDAccount'), false, method);
    for (const id of ['ethereum', 'syscoin-nevm'])
      assert.equal(canReviewEvmDappRequest(method, getNativeNetwork(id), 'HDAccount'), true, method);
  }
  for (const method of ['eth_signTransaction', 'eth_sign', 'wallet_sendCalls', 'wallet_requestGuardian'])
    assert.equal(canReviewEvmDappRequest(method, network, 'HDAccount'), false, method);
});

test('an encrypted key record must commit to the selected legacy address', () => {
  const wallet = Wallet.fromPhrase(
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
  );
  // Public BIP39 test vector, not a wallet import or network transaction.
  const record = { address: wallet.address, xpub: wallet.signingKey.publicKey, xprv: 'fixture ciphertext' };
  assert.equal(isLegacyEvmWalletKey('HDAccount', record), true);
  assert.equal(isEvmDappSigningKey('HDAccount', record), true);
  assert.equal(isEvmDappSigningKey('HDAccount', { ...record, paymentProfile: 'shrincs-pending' }), false);
  assert.equal(isEvmDappSigningKey('HDAccount', { ...record, xprv: undefined }), false);
  const ledger = { address: wallet.address, isLedgerWallet: true };
  assert.equal(isEvmDappSigningKey('Ledger', ledger), true);
  assert.equal(isEvmDappSigningKey('Trezor', ledger), false);
  assert.equal(isEvmDappSigningKey('Ledger', { ...ledger, paymentProfile: 'shrincs-pending' }), false);
  assert.equal(isLegacyEvmWalletKey('Imported', record), false);
  assert.equal(isLegacyEvmWalletKey('Imported', { ...record, isImported: true }), true);
  assert.equal(isLegacyEvmWalletKey('HDAccount', { ...record, xpub: wallet.address }), false);
  assert.equal(isLegacyEvmWalletKey('HDAccount', { ...record, paymentProfile: 'shrincs-pending' }), false);
  assert.equal(isLegacyEvmWalletKey('HDAccount', { ...record, address: '0x1111111111111111111111111111111111111111' }), false);
  assert.equal(isLegacyEvmWalletKey('Frame', record), false);
});
