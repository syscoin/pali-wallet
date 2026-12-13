---
title: O que é a Pali?
---

Conecte um site, troque de rede e consulte saldos ou recibos com `window.ethereum`.

## O que torna a Pali diferente

A maioria das carteiras de navegador expõe apenas um provider EVM. A Pali expõe duas superfícies complementares:

- `window.ethereum` para dapps EVM, intencionalmente compatível com fluxos comuns da MetaMask.
- `window.pali` para fluxos Syscoin UTXO e no estilo Bitcoin.

Isso permite que uma dapp construa experiências que atravessam chains baseadas em contas e baseadas em UTXO sem pedir que os usuários instalem carteiras diferentes.

- **Leituras rápidas com fallbacks seguros.** Quando a Pali precisa de muitas leituras de contratos EVM, ela tenta primeiro Multicall3 `aggregate3`: um `eth_call` on-chain, uma visão do mesmo bloco e isolamento de falha por chamada. Se Multicall3 não estiver implantado ou o RPC rejeitar, a Pali usa batch JSON-RPC; se batch não estiver disponível, volta para chamadas individuais.
- **Duas famílias de chains em uma carteira.** A Pali expõe `window.ethereum` compatível com MetaMask para dapps EVM e `window.pali` para fluxos Syscoin UTXO / estilo Bitcoin. Uma dapp pode trabalhar com ativos baseados em conta, UTXOs, PSBTs e xpubs em uma única extensão.

## Compatibilidade em resumo

| Capacidade | Superfície compatível |
| --- | --- |
| Solicitações de provider EIP-1193 | `window.ethereum` |
| Descoberta de carteira EIP-6963 | anúncio de provider `window.ethereum` |
| Permissões de conta | `wallet_requestPermissions`, `wallet_getPermissions`, `wallet_revokePermissions` |
| Estado de conta UTXO e xpub | `window.pali` e métodos `sys_*` |
| Assinatura e broadcast de PSBT | `sys_sign`, `sys_signAndSend` |

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
