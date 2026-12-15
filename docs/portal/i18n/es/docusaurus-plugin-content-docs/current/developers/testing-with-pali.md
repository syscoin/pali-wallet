---
title: Pruebas con Pali
---

Usa la dapp de prueba de Syscoin para pruebas manuales de integración y tus propias pruebas automatizadas para la lógica de aplicación.

## Dapp de prueba alojada

La dapp de prueba de Syscoin está alojada en:

```text
https://syscoin-test-dapp.vercel.app/
```

## Dapp de prueba local

Si necesitas probar cambios no publicados:

```bash
git clone https://github.com/syscoin/test-dapp.git
cd test-dapp
yarn install
yarn start
```

## Extensión Pali local

```bash
git clone https://github.com/syscoin/pali-wallet.git
cd pali_wallet
yarn install
yarn dev:chrome
```

Luego carga `build/chrome` mediante la página de desarrollo de extensiones del navegador.

## Solicitudes EVM

En Ethereum (1) y NEVM (57 o 5700), un sitio conectado puede pedir a una cuenta normal que envíe una transacción o firme un mensaje. Revisa cada solicitud por separado. En zkSYS (5757 y 57057), Pali rechaza las solicitudes de las dapps para firmar mensajes o transacciones y para retransmitir transacciones firmadas.

Usa `eth_sendTransaction` para una transacción, `personal_sign` para un mensaje y `eth_signTypedData_v4` para datos estructurados. Debes confirmar por separado la autorización del token y la transferencia a través del puente.

[Frames y avisos de guardianes](../users/frames-and-guardians.md)
