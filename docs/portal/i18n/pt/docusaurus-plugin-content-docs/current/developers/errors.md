---
title: Erros
---

```js
try {
  await paliEvm.request({
    method: 'eth_requestAccounts',
  });
} catch (error) {
  switch (error.code) {
    case 4001:
      console.log('User rejected the request.');
      break;
    case 4100:
      console.log('The dapp is not authorized.');
      break;
    case 4200:
      console.log('The method is unsupported.');
      break;
    default:
      console.error(error);
  }
}
```

## Categorias comuns

| Código | Significado |
| --- | --- |
| `4001` | Usuário rejeitou a solicitação. |
| `4100` | Conta ou método não autorizado. |
| `4101` | O método está disponível apenas para uma família de chain diferente. |
| `4200` | Método sem suporte. |
| `4900` | Provider desconectado. |
| `4901` | Provider desconectado da chain solicitada. |
| `5710` | A chain do bundle EIP-5792 não tem RPC configurado na wallet (`wallet_getCallsStatus` / `wallet_showCallsStatus`). |
| `5720` | ID de lote duplicado. Confira o envio anterior. |
| `5730` | Id de bundle EIP-5792 desconhecido em `wallet_getCallsStatus` / `wallet_showCallsStatus`. |

Veja [Códigos de erro](../reference/error-codes.md) para a referência mais longa.

## Repetir solicitações interrompidas

Um tempo limite excedido, uma janela de aprovação fechada ou uma conexão perdida nem sempre provam que uma transação nunca foi enviada. Antes de solicitar outra assinatura ou outro envio, confira qualquer hash de transação conhecido, o histórico de transações ou o status do lote. Um broadcast reconhecido pelo provedor continua sendo um envio bem-sucedido mesmo se uma atualização posterior do histórico local falhar.

A Pali não aceita `eth_sign` nem `eth_signTransaction`. Use [`wallet_sendCalls`](../evm-api/wallet-send-calls.md) somente quando a conta Frame conectada indicar que aceita a execução atômica. Ao receber o erro `4200`, interrompa o processo e mostre o erro ao usuário.
