---
title: Boas-vindas à Pali
slug: /
---

A Pali é uma carteira em extensão de navegador para pessoas e aplicações que precisam de acesso a blockchains baseadas em contas e baseadas em UTXO a partir de uma única camada de segurança.

Conecte um site, troque de rede e consulte saldos ou recibos com `window.ethereum`.

## Escolha seu caminho

- **Usuários** devem começar por [Primeiros passos](./users/getting-started.md).
- **Desenvolvedores EVM** devem começar por [Descoberta de provider](./developers/provider-discovery.md) e [Visão geral da API EVM](./evm-api/overview.md).
- **Desenvolvedores UTXO e Syscoin** devem começar por [Visão geral da API UTXO e Syscoin](./utxo-syscoin-api/overview.md).
- [Frames e alertas de guardiões](./users/frames-and-guardians.md)

## Superfícies de provider

| Provider | Família de chain | Uso principal |
| --- | --- | --- |
| `window.ethereum` | EVM | Acesso a contas, permissões e seleção de rede |
| `window.pali` | UTXO / Syscoin | Contas Syscoin UTXO, assinatura PSBT, fluxos de xpub/endereço de troco e auxiliares de ativos. |

## Modelo de segurança importante

A Pali é intencionalmente conservadora. Dapps se conectam por host, aprovações bloqueantes são serializadas, incompatibilidades de tipo de rede são tratadas explicitamente, e usuários aprovam ações sensíveis na UI da extensão. Muitos sites podem estar conectados, mas cada site tem uma conta conectada ativa por vez.
