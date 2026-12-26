---
title: EVM API overview
---

On Ethereum (1) and NEVM (57 or 5700), a connected site can ask an ordinary account to send a transaction or sign a message. Review each request separately. On zkSYS (5757 and 57057), dapps cannot use Pali to sign messages, sign transactions or relay signed transactions.

Pali's EVM provider is exposed through `window.ethereum` and is compatible with standard MetaMask-style dapp integrations.

## Common methods

| Area | Methods |
| --- | --- |
| Connect | `eth_requestAccounts`, `eth_accounts` |
| Network | `eth_chainId`, `net_version`, `wallet_switchEthereumChain`, `wallet_addEthereumChain` |
| RPC | `eth_call`, `eth_estimateGas`, `eth_sendRawTransaction`, `eth_getTransactionReceipt` |
| User approval | `eth_sendTransaction`, `personal_sign`, `eth_signTypedData`, `eth_signTypedData_v3`, `eth_signTypedData_v4` |
| Permissions | `wallet_requestPermissions`, `wallet_getPermissions`, `wallet_revokePermissions` |
| Assets | `wallet_watchAsset` |
| EIP-5792 | `wallet_getCapabilities`, `wallet_getCallsStatus`, `wallet_showCallsStatus` |

## Provider request shape

```js
const result = await window.ethereum.request({
  method: 'eth_chainId',
  params: [],
});
```

## Read-only RPC proxying

Pali forwards many read-only Ethereum JSON-RPC methods to the active RPC provider, including block, transaction, receipt, log, fee, balance, code, storage, and proof queries.

## Unsupported subscriptions

`eth_subscribe` and `eth_unsubscribe` are not supported by the in-wallet provider. Use your own WebSocket RPC provider for subscription-heavy application state.

[Frames and guardian alerts](../users/frames-and-guardians.md)
