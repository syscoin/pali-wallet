---
title: ¿Qué es Pali?
---

Conecta un sitio, cambia de red y consulta saldos o recibos con `window.ethereum`.

## Qué hace diferente a Pali

La mayoría de las billeteras de navegador exponen solo un proveedor EVM. Pali expone dos superficies complementarias:

- `window.ethereum` para dapps EVM, intencionalmente compatible con los flujos comunes de MetaMask.
- `window.pali` para flujos Syscoin UTXO y de estilo Bitcoin.

Esto permite que una dapp construya experiencias que atraviesan cadenas basadas en cuentas y basadas en UTXO sin pedir a los usuarios que instalen billeteras diferentes.

- **Lecturas rápidas con fallbacks seguros.** Cuando Pali necesita muchas lecturas de contratos EVM, primero intenta Multicall3 `aggregate3`: un `eth_call` on-chain, una vista del mismo bloque y aislamiento de fallos por llamada. Si Multicall3 no está desplegado o el RPC lo rechaza, Pali usa batch JSON-RPC; si el batch no está disponible, vuelve a llamadas individuales.
- **Dos familias de chains en una billetera.** Pali expone `window.ethereum` compatible con MetaMask para dapps EVM y `window.pali` para flujos Syscoin UTXO / estilo Bitcoin. Una dapp puede trabajar con activos basados en cuentas, UTXOs, PSBTs y xpubs desde una sola extensión en lugar de enviar a los usuarios a billeteras separadas.

## Compatibilidad de un vistazo

| Capacidad | Superficie admitida |
| --- | --- |
| Solicitudes de proveedor EIP-1193 | `window.ethereum` |
| Descubrimiento de billetera EIP-6963 | anuncio de proveedor `window.ethereum` |
| Permisos de cuenta | `wallet_requestPermissions`, `wallet_getPermissions`, `wallet_revokePermissions` |
| Estado de cuenta UTXO y xpub | `window.pali` y métodos `sys_*` |
| Firma y transmisión PSBT | `sys_sign`, `sys_signAndSend` |

[Frames y avisos de guardianes](../users/frames-and-guardians.md)
