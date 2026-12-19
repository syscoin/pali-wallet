---
title: Глоссарий
---

## Семейство аккаунта

Модель аккаунта кошелька, используемая сетью. EVM accounts являются account-based. Syscoin UTXO и Bitcoin-style accounts являются UTXO-based.

## EIP-1193

Стандартный JavaScript provider interface, используемый Ethereum wallets через `provider.request()`.

## EIP-6963

Стандарт multi-wallet discovery, позволяющий dapps обнаруживать providers, не полагаясь только на `window.ethereum`.

## PSBT

Partially Signed Bitcoin Transaction. Распространенный формат для координации подписания UTXO транзакций.

## SPT

Syscoin Platform Token, актив на стороне Syscoin UTXO.

## UTXO

Unspent Transaction Output. Модель аккаунта, используемая Bitcoin-like chains и Syscoin UTXO.

## WebAuthn

Браузерный стандарт, лежащий в основе passkeys. Он позволяет пользователям подтверждать криптографические действия через platform authenticators, hardware keys или synced passkey providers.

## Транзакции Frame

Frame разделяет авторизацию аккаунта, оплату комиссии и исполнение. Pali может читать квитанции в поддерживаемых сетях. В этой версии подпись Frame в публичных сетях недоступна через кнопку отправки, встроенный провайдер для приложений и WalletConnect.

[Frames и уведомления о восстановлении](../users/frames-and-guardians.md)
