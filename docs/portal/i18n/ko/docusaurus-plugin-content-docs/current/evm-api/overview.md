---
title: EVM API 개요
---

Pali는 dapp의 EVM 메시지 또는 트랜잭션 서명 요청과 일괄 호출 전송 요청을 거부합니다. 오류 `4200`이 발생하면 재시도하거나 서명 방식을 바꾸지 마세요.

Pali의 EVM provider는 `window.ethereum`을 통해 노출되며 표준 MetaMask-style dapp integration과 호환됩니다.

## 일반 method

| 영역 | Method |
| --- | --- |
| Connect | `eth_requestAccounts`, `eth_accounts` |
| Network | `eth_chainId`, `net_version`, `wallet_switchEthereumChain`, `wallet_addEthereumChain` |
| RPC | `eth_call`, `eth_estimateGas`, `eth_sendRawTransaction`, `eth_getTransactionReceipt` |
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
