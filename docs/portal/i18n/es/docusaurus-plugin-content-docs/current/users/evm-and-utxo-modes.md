---
title: Modos EVM y UTXO
---

Pali admite redes EVM basadas en cuentas y redes basadas en UTXO. La extensión usa superficies de proveedor separadas porque los modelos de cuenta son fundamentalmente diferentes.

## Modo EVM

Conecta un sitio, cambia de red y consulta saldos o recibos con `window.ethereum`.

Ejemplos:

- dapps en la red principal de Ethereum y en Syscoin NEVM
- interacciones ERC-20, ERC-721 y ERC-1155

Puedes consultar saldos y recibos en zkSYS y en su red de pruebas (zkTanenbaum). En ambas redes, Pali bloquea por ahora las solicitudes de sitios web para firmar mensajes o enviar transacciones, incluidas las de Earn.

## Modo UTXO

El modo UTXO es para dapps que usan `window.pali`. Admite estado de cuenta Syscoin UTXO, integraciones con xpub, firma PSBT, transmisión de transacciones y flujos de activos SPT.

Ejemplos:

- aplicaciones de activos Syscoin UTXO
- flujos PSBT similares a Bitcoin
- dapps que necesitan una dirección de cambio
- dapps que leen historial de transacciones UTXO

## Cambiar modos

Si una dapp solicita un método para la familia de cadena incorrecta, Pali puede requerir un cambio de red. Las dapps deben manejar estos errores limpiamente y guiar a los usuarios a la red correcta.

```js
await window.ethereum.request({
  method: 'eth_changeUTXOEVM',
  params: [{ chainId: 57 }],
});

await window.pali.request({
  method: 'sys_changeUTXOEVM',
  params: [{ chainId: 57 }],
});
```

Cambiar entre contextos UTXO y EVM puede requerir reconectar la dapp porque cambia la familia de cuenta activa.

[Frames y avisos de guardianes](../users/frames-and-guardians.md)
