---
title: Что такое Pali?
---

Подключайте сайт, меняйте сеть и проверяйте балансы и квитанции через `window.ethereum`.

## Чем Pali отличается

Большинство браузерных кошельков предоставляют только EVM-провайдер. Pali предоставляет две взаимодополняющие поверхности:

- `window.ethereum` для EVM dapps, намеренно совместимый с распространенными MetaMask flows.
- `window.pali` для Syscoin UTXO и Bitcoin-style flows.

Это позволяет dapp создавать сценарии, которые пересекают account-based и UTXO-based цепи, не заставляя пользователей устанавливать разные кошельки.

- **Быстрые чтения с надежными fallbacks.** Когда Pali нужны множественные EVM contract reads, он сначала пробует Multicall3 `aggregate3`: один on-chain `eth_call`, same-block view и изоляция ошибки для каждого call. Если Multicall3 не deployed или RPC его отклоняет, Pali переходит к JSON-RPC batching; если batching недоступен, возвращается к individual calls.
- **Две семьи chains в одном кошельке.** Pali предоставляет MetaMask-compatible `window.ethereum` для EVM dapps и `window.pali` для Syscoin UTXO / Bitcoin-style flows. Dapp может работать с account-based assets, UTXOs, PSBTs и xpubs из одной extension.

## Краткая совместимость

| Возможность | Поддерживаемая поверхность |
| --- | --- |
| EIP-1193 provider requests | `window.ethereum` |
| EIP-6963 wallet discovery | объявление провайдера `window.ethereum` |
| Разрешения аккаунтов | `wallet_requestPermissions`, `wallet_getPermissions`, `wallet_revokePermissions` |
| Состояние UTXO аккаунта и xpub | `window.pali` и методы `sys_*` |
| Подписание и broadcast PSBT | `sys_sign`, `sys_signAndSend` |

[Frames и уведомления о восстановлении](../users/frames-and-guardians.md)
