---
title: EIP-5792
---

Para un lote con ID conocido, consulta `wallet_getCallsStatus` o abre `wallet_showCallsStatus`. La billetera indica que no admite nuevos lotes ni ejecución atómica.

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

Esta versión rechaza las solicitudes de firmas, transacciones y lotes EVM de las dapps. Si recibes el error `4200`, no repitas la solicitud ni cambies de método de firma.

[Frames y avisos de guardianes](../users/frames-and-guardians.md)
