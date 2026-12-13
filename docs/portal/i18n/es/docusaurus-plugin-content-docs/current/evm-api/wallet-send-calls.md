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

Pali rechaza las solicitudes de las dapps para firmar mensajes o transacciones EVM y para enviar lotes de llamadas. Si recibes el error `4200`, no repitas la solicitud ni cambies de método de firma.

[Frames y avisos de guardianes](../users/frames-and-guardians.md)
