---
title: Запросы EVM
---

Подключайте сайт, меняйте сеть и проверяйте балансы и квитанции через `window.ethereum`.

```js
const chainId = await window.ethereum.request({ method: 'eth_chainId' });
const receipt = await window.ethereum.request({
  method: 'eth_getTransactionReceipt',
  params: [transactionHash],
});
```

Эта версия отклоняет запросы приложений на подписи, транзакции и пакеты вызовов EVM. При ошибке `4200` не повторяйте запрос и не меняйте метод подписи.

[Frames и уведомления о восстановлении](../users/frames-and-guardians.md)
