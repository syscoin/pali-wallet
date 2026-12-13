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

Esta versión rechaza las solicitudes de firmas, transacciones y lotes EVM de las dapps. Si recibes el error `4200`, no repitas la solicitud ni cambies de método de firma.

[Frames y avisos de guardianes](../users/frames-and-guardians.md)
