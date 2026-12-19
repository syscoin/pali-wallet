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

Na Ethereum (1) e na NEVM (57 ou 5700), um site conectado pode solicitar a uma conta comum que envie uma transação ou assine uma mensagem. Revise cada solicitação separadamente. Na zkSYS (5757 e 57057), a Pali recusa solicitações de dapps para assinar mensagens ou transações e para retransmitir transações já assinadas.

Use `eth_sendTransaction` para uma transação, `personal_sign` para uma mensagem e `eth_signTypedData_v4` para dados estruturados. Confirme separadamente a autorização do token e a transferência pela ponte.

Na Ethereum e na NEVM, uma dapp conectada pode usar `eth_sendRawTransaction` na extensão da Pali para retransmitir uma transação já assinada. A Pali não acrescenta nenhuma assinatura. O nó ainda pode rejeitar a transação.

A Pali não aceita `eth_sign`, `eth_signTransaction` nem novos lotes de `wallet_sendCalls`. Ao receber o erro `4200`, interrompa o processo e mostre o erro ao usuário.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
