---
title: EIP-5792
---

En NEVM (57), Tanenbaum (5700) y zkSYS (5757), una cuenta Frame conectada con el perfil de red habilitado permite revisar una serie ordenada de llamadas en una sola transacción. Comprueba cada vez las funciones de la cuenta seleccionada. No puedes enviar un lote con una cuenta normal ni sin un perfil de Frame.

```js
async function sendBatch(account, calls, id) {
  const rpc = (method, params) => window.ethereum.request({ method, params });
  const chainId = await rpc('eth_chainId', []);
  const caps = await rpc('wallet_getCapabilities', [account, [chainId]]);
  if (caps[chainId]?.atomic?.status !== 'supported') {
    throw new Error('Atomic calls unavailable');
  }
  return rpc('wallet_sendCalls', [{
    version: '2.0.0', from: account, chainId, id, atomicRequired: true, calls,
  }]);
}
```

Incluye de una a ocho llamadas con direcciones de destino explícitas y un máximo de 24 KiB de datos de llamada en total. Los límites de gas pueden reducir la cantidad de llamadas. Cada llamada admite `to`, `data` y `value`. Pali gestiona las comisiones, el despliegue y la rotación de claves. Usa el flujo específico del puente de NEVM para las operaciones registradas.

## Resultados de las llamadas

Envía a Pali las llamadas originales al token. Para las siguientes llamadas con `value` nativo igual a cero, Pali usa internamente `executeChecked` de la cuenta Frame. La cuenta sigue siendo quien llama al contrato del token.

- `transfer(address,uint256)` y las llamadas a `approve` del token que conceden o retiran el permiso a Permit2.
- Ambas llamadas a `approve` para el mismo token en la secuencia consecutiva `approve(spender, n)` → llamada a `spender` → `approve(spender, 0)` con `n > 0`.

Las demás aprobaciones aisladas y `transferFrom` comparten selectores con ERC-721 y no se comprueban automáticamente. Las llamadas verificadas deben devolver exactamente 32 bytes que codifiquen `true` según la ABI. Si una llamada revierte o una llamada verificada devuelve `false`, datos vacíos o mal formados, se deshace todo el lote y se restauran las autorizaciones anteriores. Las comisiones y la rotación de claves pueden mantenerse.

## Permit2 y Universal Router

Para un intercambio con nuevas autorizaciones, incluye cinco llamadas consecutivas en este orden.

Autorizar a Permit2 en el token → autorizar al enrutador en Permit2 → intercambiar → revocar al enrutador en Permit2 → poner a cero la autorización del token.

Ambos permisos deben coincidir con el importe exacto de entrada. No hace falta firmar un permiso. Pali admite un único comando obligatorio V2 o V3 de entrada exacta con una salida mínima positiva para la cuenta que llama. Comprueba el plazo del intercambio y la caducidad en Permit2. Ambos deben quedar dentro de los 30 minutos siguientes al bloque actual. La autorización debe cubrir el plazo o usar `0` para la marca de tiempo del bloque de ejecución. Verifica las direcciones y los permisos restantes. Un enrutador puede ocultar un fallo interno.

## Estado

Proporciona un ID hexadecimal nuevo y guárdalo antes del envío. La versión 2 devuelve `{ id }`. Consulta periódicamente `wallet_getCallsStatus` con `params: [id]` desde el mismo origen, cuenta y red. El estado `100` indica que el lote está pendiente, `200` que se incluyó correctamente en un bloque y `500` que se revirtió el grupo de llamadas de la aplicación. La inclusión puede cambiar antes de que el bloque sea definitivo. Si se pierde la respuesta o aparece el error `5720` de ID duplicado, comprueba el estado antes de pedir otra firma. Consultar el estado nunca vuelve a enviar la transacción.

Aunque se elimine el estado, el mismo sitio y remitente no pueden reutilizar el ID en esta instalación. `400` indica que otra transacción Frame firmada localmente consumió el mismo nonce. Pali revisa hasta ocho alternativas y su finalidad mediante el proveedor RPC. Si faltan datos o el reemplazo se firmó en otro dispositivo, el estado puede seguir en `100`. Revisa el historial antes de volver a firmar.

Si después desaparece el recibo del reemplazo, el estado sigue en `400` mientras el bloque canónico confirme su inclusión. Si el bloque falta o contradice los datos guardados, la consulta falla.

Frame devuelve `500` si se revierten todas las llamadas solicitadas. [ERC-5792](https://eips.ethereum.org/EIPS/eip-5792) solo menciona los cargos de gas como excepción. En estas redes, el nonce avanza y la clave del propietario rota antes de las llamadas. También se conserva el despliegue inicial de la cuenta. La rotación invalida las firmas ERC-1271 pendientes. Comprueba los permisos existentes por separado.

[Frames y avisos de guardianes](../users/frames-and-guardians.md)
