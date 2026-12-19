---
title: Solicitudes EVM
---

Conecta un sitio, cambia de red y consulta saldos o recibos con `window.ethereum`.

```js
const chainId = await window.ethereum.request({ method: 'eth_chainId' });
const receipt = await window.ethereum.request({
  method: 'eth_getTransactionReceipt',
  params: [transactionHash],
});
```

En Ethereum (1) y NEVM (57 o 5700), un sitio conectado puede pedir a una cuenta normal que envíe una transacción o firme un mensaje. Revisa cada solicitud por separado. En zkSYS (5757 y 57057), Pali rechaza las solicitudes de las dapps para firmar mensajes o transacciones y para retransmitir transacciones firmadas.

Usa `eth_sendTransaction` para una transacción, `personal_sign` para un mensaje y `eth_signTypedData_v4` para datos estructurados. Debes confirmar por separado la autorización del token y la transferencia a través del puente.

En Ethereum y NEVM, una dapp conectada puede usar `eth_sendRawTransaction` en la extensión de Pali para transmitir una transacción ya firmada. Pali no añade ninguna firma. El nodo puede rechazar la transacción.

Pali no admite `eth_sign`, `eth_signTransaction` ni nuevos lotes de `wallet_sendCalls`. Si recibes el error `4200`, detén el proceso y muestra el error al usuario.

[Frames y avisos de guardianes](../users/frames-and-guardians.md)
