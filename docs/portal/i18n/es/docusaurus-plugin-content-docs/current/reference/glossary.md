---
title: Glosario
---

## Familia de cuenta

El modelo de cuenta de billetera usado por una red. Las cuentas EVM están basadas en cuentas. Las cuentas Syscoin UTXO y de estilo Bitcoin están basadas en UTXO.

## EIP-1193

La interfaz estándar de proveedor JavaScript usada por billeteras Ethereum mediante `provider.request()`.

## EIP-6963

Un estándar de descubrimiento multi-wallet que permite a las dapps descubrir proveedores sin depender solo de `window.ethereum`.

## PSBT

Partially Signed Bitcoin Transaction. Un formato común para coordinar la firma de transacciones UTXO.

## SPT

Syscoin Platform Token, un activo en el lado Syscoin UTXO.

## UTXO

Unspent Transaction Output. El modelo de cuenta usado por cadenas tipo Bitcoin y Syscoin UTXO.

## WebAuthn

El estándar de navegador detrás de las passkeys. Permite a los usuarios aprobar acciones criptográficas mediante autenticadores de plataforma, llaves hardware o proveedores de passkey sincronizadas.

## Transacciones Frame

Un Frame separa la autorización de la cuenta, el pago de comisiones y la ejecución. Pali puede consultar recibos en redes compatibles. Esta versión no ofrece firma de Frames en redes públicas desde Enviar, las dapps inyectadas ni WalletConnect.

[Frames y avisos de guardianes](../users/frames-and-guardians.md)
