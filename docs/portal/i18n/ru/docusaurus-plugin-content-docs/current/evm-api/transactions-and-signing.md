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

В Ethereum (1) и NEVM (57 или 5700) подключённый сайт может запросить отправку транзакции или подпись сообщения с обычного аккаунта. Проверяйте каждый запрос отдельно. В zkSYS такой способ подписи ECDSA недоступен.

Используйте `eth_sendTransaction` для одной транзакции, `personal_sign` для сообщения и `eth_signTypedData_v4` для структурированных данных. Разрешение на использование токена и перевод через мост требуют отдельных подтверждений.

Подключённое приложение может передать уже подписанную транзакцию через `eth_sendRawTransaction`. Pali пересылает подписанные данные выбранному узлу EVM, не добавляя свою подпись. Узел может отклонить транзакцию.

Pali не поддерживает `eth_sign`, `eth_signTransaction` и новые пакеты вызовов `wallet_sendCalls`. При ошибке `4200` остановитесь и покажите её пользователю.

[Frames и уведомления о восстановлении](../users/frames-and-guardians.md)
