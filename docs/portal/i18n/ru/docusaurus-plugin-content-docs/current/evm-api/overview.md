---
title: Обзор EVM API
---

В Ethereum (1) и NEVM (57 или 5700) подключённый сайт может запросить отправку транзакции или подпись сообщения с обычного аккаунта. Проверяйте каждый запрос отдельно. В zkSYS (5757 и 57057) Pali отклоняет запросы приложений на подпись сообщений и транзакций, а также на отправку уже подписанных транзакций.

EVM provider Pali доступен через `window.ethereum` и совместим со стандартными MetaMask-style dapp integrations.

## Распространенные методы

| Область | Методы |
| --- | --- |
| Подключение | `eth_requestAccounts`, `eth_accounts` |
| Сеть | `eth_chainId`, `net_version`, `wallet_switchEthereumChain`, `wallet_addEthereumChain` |
| RPC | `eth_call`, `eth_estimateGas`, `eth_sendRawTransaction`, `eth_getTransactionReceipt` |
| Подтверждение пользователя | `eth_sendTransaction`, `personal_sign`, `eth_signTypedData`, `eth_signTypedData_v3`, `eth_signTypedData_v4` |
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
