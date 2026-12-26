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

Pali no admite `eth_sign`, `eth_signTransaction` ni nuevos lotes de `wallet_sendCalls`. Si recibes el error `4200`, detén el proceso y muestra el error al usuario.

[Frames y avisos de guardianes](../users/frames-and-guardians.md)
