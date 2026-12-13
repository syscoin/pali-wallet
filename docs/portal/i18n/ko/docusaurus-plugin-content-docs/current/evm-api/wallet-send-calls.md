---
title: EIP-5792
---

기존 배치 ID가 있다면 `wallet_getCallsStatus`로 상태를 확인하거나 `wallet_showCallsStatus`를 여세요. 지갑은 새 배치와 원자적 실행을 지원하지 않는다고 알립니다.

```js
const [account] = await window.ethereum.request({ method: 'eth_accounts' });
if (account) {
  const capabilities = await window.ethereum.request({
    method: 'wallet_getCapabilities',
    params: [account],
  });
  console.log(capabilities);
}
```

Pali는 dapp의 EVM 메시지 또는 트랜잭션 서명 요청과 일괄 호출 전송 요청을 거부합니다. 오류 `4200`이 발생하면 재시도하거나 서명 방식을 바꾸지 마세요.

[Frame과 가디언 알림](../users/frames-and-guardians.md)
