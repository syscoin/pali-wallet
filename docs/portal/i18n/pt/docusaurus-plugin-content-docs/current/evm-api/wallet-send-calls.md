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

A Pali não aceita `eth_sign`, `eth_signTransaction` nem novos lotes de `wallet_sendCalls`. Ao receber o erro `4200`, interrompa o processo e mostre o erro ao usuário.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
