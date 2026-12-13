---
title: EVM API overview
---

Pali declines dapp requests to sign EVM messages or transactions and to submit batches of calls. If you receive error `4200`, do not retry the request or switch signing methods.

Pali's EVM provider is exposed through `window.ethereum` and is compatible with standard MetaMask-style dapp integrations.

## Common methods

| Area | Methods |
| --- | --- |
| Connect | `eth_requestAccounts`, `eth_accounts` |
| Network | `eth_chainId`, `net_version`, `wallet_switchEthereumChain`, `wallet_addEthereumChain` |
| RPC | `eth_call`, `eth_estimateGas`, `eth_sendRawTransaction`, `eth_getTransactionReceipt` |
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
