---
title: EIP-5792
---

Для имеющегося идентификатора пакета вызовите `wallet_getCallsStatus` или откройте `wallet_showCallsStatus`. Кошелёк сообщает, что новые пакеты и атомарное исполнение недоступны.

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

Pali не поддерживает `eth_sign`, `eth_signTransaction` и новые пакеты вызовов `wallet_sendCalls`. При ошибке `4200` остановитесь и покажите её пользователю.

[Frames и уведомления о восстановлении](../users/frames-and-guardians.md)
