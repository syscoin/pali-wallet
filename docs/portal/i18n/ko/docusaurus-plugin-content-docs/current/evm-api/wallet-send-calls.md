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

Pali는 `eth_sign`, `eth_signTransaction` 및 `wallet_sendCalls`를 통한 새 일괄 호출을 지원하지 않습니다. 오류 `4200`이 발생하면 처리를 중단하고 사용자에게 오류를 표시하세요.

[Frame과 가디언 알림](../users/frames-and-guardians.md)
