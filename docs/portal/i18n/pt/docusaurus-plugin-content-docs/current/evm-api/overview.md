---
title: Visão geral da API EVM
---

A Pali recusa pedidos de dapps para assinar mensagens ou transações EVM e para enviar lotes de chamadas. Se receber o erro `4200`, não repita o pedido nem mude de método de assinatura.

O provider EVM da Pali é exposto por meio de `window.ethereum` e é compatível com integrações de dapp padrão no estilo MetaMask.

## Métodos comuns

| Área | Métodos |
| --- | --- |
| Conectar | `eth_requestAccounts`, `eth_accounts` |
| Rede | `eth_chainId`, `net_version`, `wallet_switchEthereumChain`, `wallet_addEthereumChain` |
| RPC | `eth_call`, `eth_estimateGas`, `eth_sendRawTransaction`, `eth_getTransactionReceipt` |
| Permissões | `wallet_requestPermissions`, `wallet_getPermissions`, `wallet_revokePermissions` |
| Ativos | `wallet_watchAsset` |
| EIP-5792 | `wallet_getCapabilities`, `wallet_getCallsStatus`, `wallet_showCallsStatus` |

## Formato de solicitação do provider

```js
const result = await window.ethereum.request({
  method: 'eth_chainId',
  params: [],
});
```

## Proxy de RPC somente leitura

A Pali encaminha muitos métodos Ethereum JSON-RPC somente leitura para o provider RPC ativo, incluindo consultas de bloco, transação, recibo, log, taxa, saldo, código, storage e proof.

## Subscriptions sem suporte

`eth_subscribe` e `eth_unsubscribe` não são compatíveis com o provider dentro da carteira. Use seu próprio provider RPC WebSocket para estado de aplicação com uso intenso de subscriptions.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
