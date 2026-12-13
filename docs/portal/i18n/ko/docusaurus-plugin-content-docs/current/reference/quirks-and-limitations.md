---
title: Quirk 및 제한 사항
---

이 page는 dapp이 고려해야 할 behavior를 document합니다.

## Connection 및 popup

- 여러 dapp host가 connected 상태일 수 있습니다.
- 각 host는 한 번에 하나의 active connected account를 가집니다.
- Blocking approval popup은 직렬화되고 queue됩니다.
- 중복 active popup route는 거부될 수 있습니다.
- Popup spam은 일시적으로 차단될 수 있습니다.

## UTXO 및 EVM 분리

- `window.ethereum`은 EVM용입니다.
- `window.pali`는 UTXO/Syscoin용입니다.
- 잘못된 chain family의 method를 호출하면 실패하거나 network switch가 필요할 수 있습니다.
- UTXO/EVM switching은 disconnect를 유발하고 reconnect가 필요할 수 있습니다.

## EIP-5792 status

- `wallet_getCapabilities`가 구현되어 있습니다.
- `wallet_getCallsStatus`는 구현되어 있습니다. 알 수 없는 bundle id는 오류 `5730`으로 실패합니다.
- `wallet_showCallsStatus`는 구현되어 있으며 배치 상태를 지갑 팝업으로 표시합니다.

## Subscription

`eth_subscribe`와 `eth_unsubscribe`는 지원되지 않습니다. realtime chain subscription에는 전용 WebSocket RPC provider를 사용하세요.

## Iframe

Pali는 provider를 iframe이 아니라 top-level page에 inject합니다.

[Frame과 가디언 알림](../users/frames-and-guardians.md)
