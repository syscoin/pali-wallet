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

Подключённое приложение может передать уже подписанную транзакцию через `eth_sendRawTransaction`. Pali пересылает подписанные данные выбранному узлу EVM, не добавляя свою подпись. Узел может отклонить транзакцию.

Pali отклоняет запросы dapp на подпись сообщений или транзакций EVM и на отправку пакетов вызовов. При ошибке `4200` не повторяйте запрос и не меняйте метод подписи.

[Frames и уведомления о восстановлении](../users/frames-and-guardians.md)
