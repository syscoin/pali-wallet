---
title: Glossário
---

## Família de conta

O modelo de conta da carteira usado por uma rede. Contas EVM são baseadas em contas. Contas Syscoin UTXO e no estilo Bitcoin são baseadas em UTXO.

## EIP-1193

A interface padrão de provider JavaScript usada por carteiras Ethereum por meio de `provider.request()`.

## EIP-6963

Um padrão de descoberta multi-carteira que permite que dapps descubram providers sem depender apenas de `window.ethereum`.

## PSBT

Partially Signed Bitcoin Transaction. Um formato comum para coordenar assinatura de transações UTXO.

## SPT

Syscoin Platform Token, um ativo no lado Syscoin UTXO.

## UTXO

Unspent Transaction Output. O modelo de conta usado por chains semelhantes ao Bitcoin e por Syscoin UTXO.

## WebAuthn

O padrão de navegador por trás das passkeys. Ele permite que usuários aprovem ações criptográficas por meio de authenticators de plataforma, chaves de hardware ou provedores de passkey sincronizada.

## Transações Frame

Um Frame separa a autorização da conta, o pagamento de taxas e a execução. A Pali pode consultar recibos nas redes compatíveis. Esta versão não permite assinar Frames em redes públicas pelo botão Enviar, por dapps via provedor injetado ou pelo WalletConnect.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
