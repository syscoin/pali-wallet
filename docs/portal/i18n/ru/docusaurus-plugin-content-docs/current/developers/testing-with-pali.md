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

Эта версия отклоняет запросы приложений на подписи, транзакции и пакеты вызовов EVM. При ошибке `4200` не повторяйте запрос и не меняйте метод подписи.

[Frames и уведомления о восстановлении](../users/frames-and-guardians.md)
