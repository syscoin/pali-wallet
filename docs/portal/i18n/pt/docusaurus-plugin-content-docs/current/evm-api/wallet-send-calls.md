---
title: EIP-5792
---

Para um lote com ID conhecido, consulte `wallet_getCallsStatus` ou abra `wallet_showCallsStatus`. A carteira informa que não aceita novos lotes nem execução atômica.

```js
const [account] = await window.ethereum.request({ method: 'eth_accounts' });
if (account) {
  const capabilities = await window.ethereum.request({
    method: 'wallet_getCapabilities',
    params: [account],
  });
  console.log(capabilities);
}
```

A Pali recusa pedidos de dapps para assinar mensagens ou transações EVM e para enviar lotes de chamadas. Se receber o erro `4200`, não repita o pedido nem mude de método de assinatura.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
