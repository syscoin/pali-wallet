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

Эта версия отклоняет запросы приложений на подписи, транзакции и пакеты вызовов EVM. При ошибке `4200` не повторяйте запрос и не меняйте метод подписи.

[Frames и уведомления о восстановлении](../users/frames-and-guardians.md)
