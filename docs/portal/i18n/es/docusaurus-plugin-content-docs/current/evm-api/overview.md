---
title: Resumen de la API EVM
---

Pali rechaza las solicitudes de las dapps para firmar mensajes o transacciones EVM y para enviar lotes de llamadas. Si recibes el error `4200`, no repitas la solicitud ni cambies de método de firma.

El proveedor EVM de Pali se expone mediante `window.ethereum` y es compatible con integraciones estándar de dapps de estilo MetaMask.

## Métodos comunes

| Área | Métodos |
| --- | --- |
| Conexión | `eth_requestAccounts`, `eth_accounts` |
| Red | `eth_chainId`, `net_version`, `wallet_switchEthereumChain`, `wallet_addEthereumChain` |
| RPC | `eth_call`, `eth_estimateGas`, `eth_sendRawTransaction`, `eth_getTransactionReceipt` |
| Permisos | `wallet_requestPermissions`, `wallet_getPermissions`, `wallet_revokePermissions` |
| Activos | `wallet_watchAsset` |
| EIP-5792 | `wallet_getCapabilities`, `wallet_getCallsStatus`, `wallet_showCallsStatus` |

## Forma de solicitud del proveedor

```js
const result = await window.ethereum.request({
  method: 'eth_chainId',
  params: [],
});
```

## Proxy RPC de solo lectura

Pali reenvía muchos métodos Ethereum JSON-RPC de solo lectura al proveedor RPC activo, incluidas consultas de bloques, transacciones, recibos, logs, comisiones, balances, código, almacenamiento y pruebas.

## Suscripciones no admitidas

`eth_subscribe` y `eth_unsubscribe` no están admitidos por el proveedor dentro de la billetera. Usa tu propio proveedor RPC WebSocket para estado de aplicación con muchas suscripciones.

[Frames y avisos de guardianes](../users/frames-and-guardians.md)
