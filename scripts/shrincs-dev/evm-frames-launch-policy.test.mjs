import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canReviewEvmDappRequest,
  getPqFrameLaunchNetworkMode,
  isLegacyEvmDappSigningMethod,
  isSupportedSyscoinNetwork,
  rejectLegacyEvmSigning,
} from '../../source/shared/syscoinNetworkPolicy.ts';

test('the launch admits only the registered zkSYS, NEVM and Ethereum EVM chains', () => {
  for (const [chainId, url, mode] of [
    [5757, 'https://rpc-zk.syscoin.org', 'zkSYS-frames'],
    [57057, 'https://rpc-zk.tanenbaum.io', 'zkSYS-frames'],
    [57, 'https://rpc.syscoin.org', 'nevm-frames'],
    [5700, 'https://rpc.tanenbaum.io', 'nevm-frames'],
    [1, 'https://ethereum-rpc.publicnode.com', 'ethereum-frames'],
  ]) {
    const network = { kind: 'ethereum', chainId, url, slip44: 60 };
    const ordinary = mode === 'ethereum-frames' || mode === 'nevm-frames';
    for (const method of ['eth_sendTransaction', 'personal_sign', 'eth_signTypedData', 'eth_signTypedData_v3', 'eth_signTypedData_v4']) {
      for (const type of ['HDAccount', 'Imported', 'Ledger', 'Trezor'])
        assert.equal(canReviewEvmDappRequest(method, network, type), ordinary);
      for (const type of ['Frame', 'SmartAccount', 'watch', undefined])
        assert.equal(canReviewEvmDappRequest(method, network, type), false);
      assert.equal(canReviewEvmDappRequest(method, { ...network, slip44: 57 }, 'HDAccount'), false);
    }
    for (const method of ['eth_sign', 'eth_signTransaction', 'wallet_sendCalls', 'wallet_prepareSmartAccount'])
      assert.equal(canReviewEvmDappRequest(method, network, 'HDAccount'), false);
    assert.equal(getPqFrameLaunchNetworkMode(network), mode);
    assert.equal(isSupportedSyscoinNetwork(network), true);
    assert.throws(() => rejectLegacyEvmSigning(network), {
      transactionNotBroadcast: true,
      message: ordinary
        ? /post-quantum Frame account/
        : /Pali cannot sign public zkSYS requests yet/,
    });
    assert.equal(getPqFrameLaunchNetworkMode({ kind: 'evm', chainId: String(chainId), rpcUrl: url }), mode);
    assert.equal(getPqFrameLaunchNetworkMode({ ...network, url: `${url}/proxy` }), 'unsupported');
  }
  for (const [chainId, url] of [
    [8453, 'https://mainnet.base.org'],
    [42161, 'https://arb1.arbitrum.io/rpc'],
    [570, 'https://rpc.rollux.com'],
    [57570, 'https://rpc-gw.syscoin.org'],
    [31337, 'http://127.0.0.1:8545'],
    ['0x167d', 'https://rpc-zk.syscoin.org'],
  ]) assert.equal(isSupportedSyscoinNetwork({ kind: 'ethereum', chainId, url }), false);
});

test('the EVM signing policy leaves native UTXO and dapp reads unchanged', () => {
  assert.equal(isSupportedSyscoinNetwork({ kind: 'syscoin', chainId: 57, slip44: 57, backendChain: 'main' }), true);
  assert.equal(isSupportedSyscoinNetwork({ kind: 'utxo', chainId: 5700, slip44: 1, utxoBackendChain: 'test' }), true);
  for (const method of ['eth_accounts', 'eth_call', 'wallet_getCapabilities', 'wallet_getCallsStatus', 'sys_sign', 'sys_signAndSend', 'sys_signSentryVote'])
    assert.equal(isLegacyEvmDappSigningMethod(method), false);
  for (const method of ['eth_sendTransaction', 'wallet_sendCalls', 'personal_sign', 'eth_signTypedData_v4', 'wallet_prepareSmartAccount', 'wallet_requestSmartAccountModuleInstall'])
    assert.equal(isLegacyEvmDappSigningMethod(method), true);
});
