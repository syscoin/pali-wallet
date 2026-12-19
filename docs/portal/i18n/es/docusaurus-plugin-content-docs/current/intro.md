---
title: Bienvenido a Pali
slug: /
---

Pali es una billetera de extensión de navegador para personas y aplicaciones que necesitan acceso a blockchains basadas en cuentas y basadas en UTXO desde una sola capa de seguridad.

Conecta un sitio, cambia de red y consulta saldos o recibos con `window.ethereum`.

## Elige tu camino

- **Usuarios** deben comenzar con [Primeros pasos](./users/getting-started.md).
- **Desarrolladores EVM** deben comenzar con [Descubrimiento de proveedor](./developers/provider-discovery.md) y [Resumen de la API EVM](./evm-api/overview.md).
- **Desarrolladores UTXO y Syscoin** deben comenzar con [Resumen de la API UTXO y Syscoin](./utxo-syscoin-api/overview.md).
- [Frames y avisos de guardianes](./users/frames-and-guardians.md)

## Superficies de proveedor

| Proveedor | Familia de cadena | Uso principal |
| --- | --- | --- |
| `window.ethereum` | EVM | Acceso a cuentas, permisos y selección de red |
| `window.pali` | UTXO / Syscoin | Cuentas Syscoin UTXO, firma PSBT, flujos de xpub/dirección de cambio y helpers de activos. |

## Modelo de seguridad importante

Pali es intencionalmente conservador. Las dapps se conectan por host, las aprobaciones bloqueantes se serializan, las incompatibilidades de tipo de red se manejan explícitamente y los usuarios aprueban acciones sensibles en la UI de la extensión. Muchos sitios pueden estar conectados, pero cada sitio tiene una sola cuenta conectada activa a la vez.
