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

Usa Yarn 1.22.22 con la versión de Node.js indicada en el archivo `.nvmrc` de cada repositorio. Los ejemplos usan nvm. La dapp de prueba necesita `yarn setup` para ejecutar los scripts de instalación requeridos.

```bash
git clone https://github.com/syscoin/test-dapp.git
cd test-dapp
nvm use
yarn setup
yarn start
```

Deja el servidor en ejecución y abre `http://localhost:9011`.

## Extensión Pali local

Ejecuta los siguientes comandos en otra terminal.

```bash
git clone https://github.com/syscoin/pali-wallet.git
cd pali-wallet
nvm use
yarn install --frozen-lockfile
yarn dev:chrome
```

Luego carga `build/chrome` mediante la página de desarrollo de extensiones del navegador.

## Solicitudes EVM

Usa una cuenta normal en Ethereum (1) o NEVM (57 o 5700). Para enviar desde Ethereum Sepolia (11155111), añade primero la red de prueba desde la lista de redes.

Las cuentas ECDSA normales no pueden enviar transacciones mediante dapps en ninguna de las dos redes zkSYS. La firma con Frame para sitios web aún no está habilitada al público. En 5757, los sitios configurados pueden solicitar firmas y envíos a cuentas Frame compatibles mediante los métodos estándar. En 57057 no hay firmante para sitios web.

Usa `eth_sendTransaction` para una transacción, `personal_sign` para un mensaje y `eth_signTypedData_v4` para datos estructurados. Debes confirmar por separado la autorización del token y la transferencia a través del puente.

En las pruebas móviles, el permiso de recepción de NEVM (5700) solo permite revisar y confirmar la dirección de destino. No permite gastar fondos ni cambiar el origen seleccionado. Sin ese permiso, introduce y verifica manualmente la dirección de recepción independiente.

[Frames y avisos de guardianes](../users/frames-and-guardians.md)
