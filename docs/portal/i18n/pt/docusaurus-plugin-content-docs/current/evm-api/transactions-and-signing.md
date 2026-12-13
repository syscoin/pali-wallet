---
title: Solicitações EVM
---

Conecte um site, troque de rede e consulte saldos ou recibos com `window.ethereum`.

```js
const chainId = await window.ethereum.request({ method: 'eth_chainId' });
const receipt = await window.ethereum.request({
  method: 'eth_getTransactionReceipt',
  params: [transactionHash],
});
```

Uma dapp conectada pode usar `eth_sendRawTransaction` para transmitir uma transação já assinada. A Pali encaminha os dados assinados ao nó EVM selecionado sem assiná-los. O nó ainda pode rejeitar a transação.

A Pali recusa pedidos de dapps para assinar mensagens ou transações EVM e para enviar lotes de chamadas. Se receber o erro `4200`, não repita o pedido nem mude de método de assinatura.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
