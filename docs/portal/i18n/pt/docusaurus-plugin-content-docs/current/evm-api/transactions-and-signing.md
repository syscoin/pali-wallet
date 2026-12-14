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

Na Ethereum (1) e na NEVM (57 ou 5700), um site conectado pode solicitar a uma conta comum que envie uma transação ou assine uma mensagem. Revise cada solicitação separadamente. Esse fluxo de assinatura ECDSA não está disponível na zkSYS.

Use `eth_sendTransaction` para uma transação, `personal_sign` para uma mensagem e `eth_signTypedData_v4` para dados estruturados. Confirme separadamente a autorização do token e a transferência pela ponte.

Uma dapp conectada pode usar `eth_sendRawTransaction` para transmitir uma transação já assinada. A Pali encaminha os dados assinados ao nó EVM selecionado sem assiná-los. O nó ainda pode rejeitar a transação.

A Pali não aceita `eth_sign`, `eth_signTransaction` nem novos lotes de `wallet_sendCalls`. Ao receber o erro `4200`, interrompa o processo e mostre o erro ao usuário.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
