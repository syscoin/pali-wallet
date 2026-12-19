---
title: Тестирование с Pali
---

Используйте Syscoin test dapp для ручного integration testing и собственные automated tests для логики приложения.

## Размещенный test dapp

Syscoin test dapp размещен по адресу:

```text
https://syscoin-test-dapp.vercel.app/
```

## Локальный test dapp

Если вам нужно протестировать неопубликованные изменения:

```bash
git clone https://github.com/syscoin/test-dapp.git
cd test-dapp
yarn install
yarn start
```

## Локальное расширение Pali

```bash
git clone https://github.com/syscoin/pali-wallet.git
cd pali_wallet
yarn install
yarn dev:chrome
```

Затем загрузите `build/chrome` через developer page браузерных расширений.

## Запросы EVM

В Ethereum (1) и NEVM (57 или 5700) подключённый сайт может запросить отправку транзакции или подпись сообщения с обычного аккаунта. Проверяйте каждый запрос отдельно. В zkSYS (5757 и 57057) Pali отклоняет запросы приложений на подпись сообщений и транзакций, а также на отправку уже подписанных транзакций.

Используйте `eth_sendTransaction` для одной транзакции, `personal_sign` для сообщения и `eth_signTypedData_v4` для структурированных данных. Разрешение на использование токена и перевод через мост требуют отдельных подтверждений.

[Frames и уведомления о восстановлении](../users/frames-and-guardians.md)
