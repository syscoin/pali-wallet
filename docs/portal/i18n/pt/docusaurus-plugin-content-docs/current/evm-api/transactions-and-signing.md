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

Esta versão rejeita solicitações de assinaturas, transações e lotes EVM feitas por dapps. Ao receber o erro `4200`, não repita a solicitação nem troque o método de assinatura.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
