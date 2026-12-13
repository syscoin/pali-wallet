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

Una dapp conectada puede usar `eth_sendRawTransaction` para transmitir una transacción ya firmada. Pali reenvía los datos firmados al nodo EVM seleccionado sin firmarlos. El nodo puede rechazar la transacción.

Pali rechaza las solicitudes de las dapps para firmar mensajes o transacciones EVM y para enviar lotes de llamadas. Si recibes el error `4200`, no repitas la solicitud ni cambies de método de firma.

[Frames y avisos de guardianes](../users/frames-and-guardians.md)
