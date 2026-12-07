---
title: Pruebas con Pali
---

Usa la dapp de prueba de Syscoin para pruebas manuales de integración y tus propias pruebas automatizadas para la lógica de aplicación.

## Dapp de prueba alojada

La dapp de prueba de Syscoin está alojada en:

```text
https://syscoin-test-dapp.vercel.app/
```

Incluye `wallet_prepareSmartAccount`, `wallet_sendCalls`, generación de lotes de allowance ERC-20 y solicitudes comunes de billetera.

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

## Pruebas de cuentas inteligentes

1. Conecta Pali mediante el selector de proveedor predeterminado.
2. Crea una cuenta inteligente o recupera una existente.
3. Despliega y financia la cuenta si la prueba lo requiere.
4. Construye un approve ERC-20 más un lote `transferFrom`.
5. Envía el lote con `wallet_sendCalls`.
6. Revisa las llamadas decodificadas y confirma el lote completo una vez en Pali.
