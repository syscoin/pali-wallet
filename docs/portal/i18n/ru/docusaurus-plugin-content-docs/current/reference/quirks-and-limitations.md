---
title: Особенности и ограничения
---

Эта страница документирует поведение, которое dapps должны учитывать.

## Подключения и popups

- Может быть подключено много dapp hosts.
- У каждого host одновременно есть один active connected account.
- Blocking approval popups сериализуются и ставятся в очередь.
- Duplicate active popup routes могут быть отклонены.
- Popup spam может быть временно заблокирован.

## Разделение UTXO и EVM

- `window.ethereum` предназначен для EVM.
- `window.pali` предназначен для UTXO/Syscoin.
- Вызов метода из неправильного семейства цепей может завершиться ошибкой или потребовать переключение сети.
- UTXO/EVM switching может отключить и потребовать повторное подключение.

## Статус EIP-5792

- `wallet_getCapabilities` реализован.
- `wallet_getCallsStatus` реализован; неизвестные bundle id завершаются ошибкой `5730`.
- `wallet_showCallsStatus` реализован и показывает статус batch в popup кошелька.

## Подписки

`eth_subscribe` и `eth_unsubscribe` не поддерживаются. Используйте dedicated WebSocket RPC provider для realtime chain subscriptions.

## Iframes

Pali внедряет providers в top-level pages, а не в iframes.

[Frames и уведомления о восстановлении](../users/frames-and-guardians.md)
