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

Pali отклоняет запросы dapp на подпись сообщений или транзакций EVM и на отправку пакетов вызовов. При ошибке `4200` не повторяйте запрос и не меняйте метод подписи.

[Frames и уведомления о восстановлении](../users/frames-and-guardians.md)
