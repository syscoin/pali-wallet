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

Na Ethereum (1) e na NEVM (57 ou 5700), um site conectado pode solicitar a uma conta comum que envie uma transação ou assine uma mensagem. Revise cada solicitação separadamente. Na zkSYS (5757 e 57057), contas comuns não podem assinar nem retransmitir transações por meio de dapps. Os perfis Frame ativados nas redes 57, 5700 e 5757 aceitam chamadas revisadas, SIWE e determinadas mensagens com dados estruturados. Antes da implantação da conta, o verificador precisa ser compatível com o ERC-6492. Após a implantação, use o ERC-1271. A rotação de chaves invalida as assinaturas pendentes.

Use `eth_sendTransaction` para uma transação, `personal_sign` para uma mensagem e `eth_signTypedData_v4` para dados estruturados. Confirme separadamente a autorização do token e a transferência pela ponte.

Na Ethereum e na NEVM, uma dapp conectada pode usar `eth_sendRawTransaction` na extensão da Pali para retransmitir uma transação já assinada. A Pali não acrescenta nenhuma assinatura. O nó ainda pode rejeitar a transação.

A Pali não aceita `eth_sign` nem `eth_signTransaction`. Use [`wallet_sendCalls`](../evm-api/wallet-send-calls.md) somente quando a conta Frame conectada indicar que aceita a execução atômica. Ao receber o erro `4200`, interrompa o processo e mostre o erro ao usuário.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
