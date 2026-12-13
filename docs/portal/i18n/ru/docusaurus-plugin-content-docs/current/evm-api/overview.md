---
title: Обзор EVM API
---

Pali отклоняет запросы dapp на подпись сообщений или транзакций EVM и на отправку пакетов вызовов. При ошибке `4200` не повторяйте запрос и не меняйте метод подписи.

EVM provider Pali доступен через `window.ethereum` и совместим со стандартными MetaMask-style dapp integrations.

## Распространенные методы

| Область | Методы |
| --- | --- |
| Подключение | `eth_requestAccounts`, `eth_accounts` |
| Сеть | `eth_chainId`, `net_version`, `wallet_switchEthereumChain`, `wallet_addEthereumChain` |
| RPC | `eth_call`, `eth_estimateGas`, `eth_sendRawTransaction`, `eth_getTransactionReceipt` |
| Разрешения | `wallet_requestPermissions`, `wallet_getPermissions`, `wallet_revokePermissions` |
| Активы | `wallet_watchAsset` |
| EIP-5792 | `wallet_getCapabilities`, `wallet_getCallsStatus`, `wallet_showCallsStatus` |

## Форма provider request

```js
const result = await window.ethereum.request({
  method: 'eth_chainId',
  params: [],
});
```

## Проксирование read-only RPC

Pali пересылает многие read-only Ethereum JSON-RPC методы активному RPC provider, включая запросы block, transaction, receipt, log, fee, balance, code, storage и proof.

## Неподдерживаемые subscriptions

`eth_subscribe` и `eth_unsubscribe` не поддерживаются in-wallet provider. Используйте собственный WebSocket RPC provider для состояния приложения, интенсивно использующего subscriptions.

[Frames и уведомления о восстановлении](../users/frames-and-guardians.md)
