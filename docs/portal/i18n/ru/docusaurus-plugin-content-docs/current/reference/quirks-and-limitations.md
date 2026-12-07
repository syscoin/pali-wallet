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

- `wallet_sendCalls` реализован.
- `wallet_getCapabilities` реализован.
- `wallet_getCallsStatus` реализован; неизвестные bundle id завершаются ошибкой `5730`.
- `wallet_showCallsStatus` реализован и показывает статус batch в popup кошелька.

## Атомарность

- Пользователь одобряет или отклоняет весь пакет; отдельные вызовы исключить нельзя. Смарт-аккаунт Pali может выполнить пакет за одно исполнение.
- Обычные EOA batch calls являются последовательными wallet sends и не должны рассматриваться как настоящее atomic execution.

## Подписки

`eth_subscribe` и `eth_unsubscribe` не поддерживаются. Используйте dedicated WebSocket RPC provider для realtime chain subscriptions.

## Смарт-аккаунты

- Сеть должна поддерживать нужную фабрику и необходимые аккаунту модули.
- `wallet_sendCalls` не поддерживает развёртывание контрактов.
- `policyText` — wallet metadata и display text, а не on-chain enforcement.
- Текущий smart-account execution использует wallet-paid gas, если будущая capability явно не сообщает sponsorship.

## Iframes

Pali внедряет providers в top-level pages, а не в iframes.
