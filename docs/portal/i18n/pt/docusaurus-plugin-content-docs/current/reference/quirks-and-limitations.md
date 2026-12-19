---
title: Peculiaridades e limitações
---

Esta página documenta comportamentos que dapps devem considerar.

## Conexões e popups

- Muitos hosts de dapp podem estar conectados.
- Cada host tem uma conta conectada ativa por vez.
- Popups de aprovação bloqueante são serializados e enfileirados.
- Rotas de popup ativo duplicadas podem ser rejeitadas.
- Spam de popups pode ser temporariamente bloqueado.

## Separação entre UTXO e EVM

- `window.ethereum` é para EVM.
- `window.pali` é para UTXO/Syscoin.
- Chamar um método da família de chain errada pode falhar ou exigir uma troca de rede.
- Troca UTXO/EVM pode desconectar e exigir reconexão.

## Status de EIP-5792

- `wallet_getCapabilities` está implementado.
- `wallet_getCallsStatus` está implementado; ids de bundle desconhecidos falham com o erro `5730`.
- `wallet_showCallsStatus` está implementado e mostra o status do batch em um popup da wallet.

## Subscriptions

`eth_subscribe` e `eth_unsubscribe` não são compatíveis. Use um provider RPC WebSocket dedicado para subscriptions de chain em tempo real.

## Iframes

A Pali injeta providers em páginas de nível superior, não em iframes.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
