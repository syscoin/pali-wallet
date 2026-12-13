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

이 버전은 dapp의 EVM 서명, 트랜잭션 및 일괄 호출 요청을 거절합니다. 오류 `4200`이 발생하면 재시도하거나 다른 서명 방식으로 전환하지 마세요.

[Frame과 가디언 알림](../users/frames-and-guardians.md)
