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

Esta versión rechaza las solicitudes de firmas, transacciones y lotes EVM de las dapps. Si recibes el error `4200`, no repitas la solicitud ni cambies de método de firma.

[Frames y avisos de guardianes](../users/frames-and-guardians.md)
