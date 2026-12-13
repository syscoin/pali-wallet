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

Esta versão rejeita solicitações de assinaturas, transações e lotes EVM feitas por dapps. Ao receber o erro `4200`, não repita a solicitação nem troque o método de assinatura.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
