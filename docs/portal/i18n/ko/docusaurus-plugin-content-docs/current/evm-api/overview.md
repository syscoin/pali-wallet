---
title: EVM API 개요
---

Ethereum(1)과 NEVM(57 또는 5700)에서는 연결된 사이트가 일반 계정에 트랜잭션 전송이나 메시지 서명을 요청할 수 있습니다. 각 요청을 개별적으로 검토하세요. zkSYS(5757 및 57057)에서는 Pali가 dapp의 메시지 및 트랜잭션 서명 요청과 서명된 트랜잭션의 중계 요청을 거부합니다.

Pali의 EVM provider는 `window.ethereum`을 통해 노출되며 표준 MetaMask-style dapp integration과 호환됩니다.

## 일반 method

| 영역 | Method |
| --- | --- |
| Connect | `eth_requestAccounts`, `eth_accounts` |
| Network | `eth_chainId`, `net_version`, `wallet_switchEthereumChain`, `wallet_addEthereumChain` |
| RPC | `eth_call`, `eth_estimateGas`, `eth_sendRawTransaction`, `eth_getTransactionReceipt` |
| 사용자 승인 | `eth_sendTransaction`, `personal_sign`, `eth_signTypedData`, `eth_signTypedData_v3`, `eth_signTypedData_v4` |
| Permissions | `wallet_requestPermissions`, `wallet_getPermissions`, `wallet_revokePermissions` |
| Assets | `wallet_watchAsset` |
| EIP-5792 | `wallet_getCapabilities`, `wallet_getCallsStatus`, `wallet_showCallsStatus` |

## Provider request 형태

```js
const result = await window.ethereum.request({
  method: 'eth_chainId',
  params: [],
});
```

## Read-only RPC proxying

Pali는 block, transaction, receipt, log, fee, balance, code, storage, proof query를 포함한 많은 read-only Ethereum JSON-RPC method를 active RPC provider로 forward합니다.

## 지원되지 않는 subscription

`eth_subscribe`와 `eth_unsubscribe`는 in-wallet provider에서 지원되지 않습니다. subscription이 많은 application state에는 자체 WebSocket RPC provider를 사용하세요.

[Frame과 가디언 알림](../users/frames-and-guardians.md)
