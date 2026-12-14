---
title: EVM 요청
---

`window.ethereum`으로 사이트에 연결하고 네트워크를 전환하며 잔액과 영수증을 확인하세요.

```js
const chainId = await window.ethereum.request({ method: 'eth_chainId' });
const receipt = await window.ethereum.request({
  method: 'eth_getTransactionReceipt',
  params: [transactionHash],
});
```

Ethereum(1)과 NEVM(57 또는 5700)에서는 연결된 사이트가 일반 계정에 트랜잭션 전송이나 메시지 서명을 요청할 수 있습니다. 각 요청을 개별적으로 검토하세요. zkSYS에서는 이 ECDSA 서명 방식을 사용할 수 없습니다.

단일 트랜잭션에는 `eth_sendTransaction`, 메시지에는 `personal_sign`, 구조화된 데이터에는 `eth_signTypedData_v4`를 사용하세요. 토큰 사용 승인과 브리지를 통한 전송은 각각 확인해야 합니다.

연결된 dapp은 `eth_sendRawTransaction`으로 이미 서명된 트랜잭션을 전송할 수 있습니다. Pali는 직접 서명하지 않고 서명된 데이터를 선택한 EVM 노드로 전달합니다. 노드에서 트랜잭션을 거부할 수도 있습니다.

Pali는 `eth_sign`, `eth_signTransaction` 및 `wallet_sendCalls`를 통한 새 일괄 호출을 지원하지 않습니다. 오류 `4200`이 발생하면 처리를 중단하고 사용자에게 오류를 표시하세요.

[Frame과 가디언 알림](../users/frames-and-guardians.md)
