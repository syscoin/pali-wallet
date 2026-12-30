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

En Ethereum (1) y NEVM (57 o 5700), un sitio conectado puede pedir a una cuenta normal que envíe una transacción o firme un mensaje. Revisa cada solicitud por separado. En zkSYS (5757 y 57057), las cuentas normales no pueden firmar ni retransmitir transacciones mediante dapps. Los perfiles de Frame habilitados en 57, 5700 y 5757 admiten llamadas revisadas, SIWE y determinados mensajes de datos estructurados. Antes del despliegue de la cuenta, el verificador debe admitir ERC-6492. Después del despliegue, usa ERC-1271. La rotación de claves invalida las firmas pendientes.

Usa `eth_sendTransaction` para una transacción, `personal_sign` para un mensaje y `eth_signTypedData_v4` para datos estructurados. Debes confirmar por separado la autorización del token y la transferencia a través del puente.

En Ethereum y NEVM, una dapp conectada puede usar `eth_sendRawTransaction` en la extensión de Pali para transmitir una transacción ya firmada. Pali no añade ninguna firma. El nodo puede rechazar la transacción.

Pali no admite `eth_sign` ni `eth_signTransaction`. Usa [`wallet_sendCalls`](../evm-api/wallet-send-calls.md) solo cuando la cuenta Frame conectada indique que admite la ejecución atómica. Si recibes el error `4200`, detén el proceso y muestra el error al usuario.

[Frames y avisos de guardianes](../users/frames-and-guardians.md)
