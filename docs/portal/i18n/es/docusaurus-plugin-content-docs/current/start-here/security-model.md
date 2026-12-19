---
title: Modelo de seguridad
---

Pali es una billetera no custodial. No expone claves privadas a las dapps. Las dapps envían solicitudes al proveedor inyectado, Pali valida y enruta esas solicitudes, y los usuarios aprueban acciones sensibles en la UI de la extensión.

## Principios centrales

- **Conexiones limitadas por origen:** las conexiones se almacenan por host de dapp.
- **Una cuenta activa por dapp:** un sitio conectado tiene una cuenta activa a la vez, aunque muchos sitios puedan estar conectados.
- **Aprobaciones serializadas:** las solicitudes bloqueantes que abren popups se coordinan para que los usuarios no queden enterrados bajo aprobaciones en competencia.
- **Comprobaciones de familia de red:** los métodos EVM y los métodos UTXO están separados. Las llamadas a la familia incorrecta deben manejarse como errores recuperables de la dapp.
- **Aislamiento del proveedor:** Pali inyecta proveedores en la página de nivel superior. No los inyecta en iframes.

## Qué reciben las dapps

Las dapps reciben identificadores públicos de cuenta, estado del proveedor, firmas, hashes de transacción y resultados RPC explícitos. Nunca reciben frases semilla, claves privadas, material privado passkey ni secretos del autenticador.

Guarda copias independientes de las claves importadas. La frase de recuperación restaura las cuentas derivadas de ella.

[Frames y avisos de guardianes](../users/frames-and-guardians.md)
