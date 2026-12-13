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

연결된 dapp은 `eth_sendRawTransaction`으로 이미 서명된 트랜잭션을 전송할 수 있습니다. Pali는 직접 서명하지 않고 서명된 데이터를 선택한 EVM 노드로 전달합니다. 노드에서 트랜잭션을 거부할 수도 있습니다.

Pali는 dapp의 EVM 메시지 또는 트랜잭션 서명 요청과 일괄 호출 전송 요청을 거부합니다. 오류 `4200`이 발생하면 재시도하거나 서명 방식을 바꾸지 마세요.

[Frame과 가디언 알림](../users/frames-and-guardians.md)
