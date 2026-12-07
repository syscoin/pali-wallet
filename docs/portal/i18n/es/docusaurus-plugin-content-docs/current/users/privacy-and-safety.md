---
title: Privacidad y seguridad
---

Pali está diseñado para minimizar lo que las dapps pueden aprender sin una acción explícita del usuario.

## Qué no expone Pali

Pali no expone frases semilla, claves privadas, material privado passkey, contraseñas de billetera ni listas de cuentas sin restricciones a páginas web.

## Qué pueden solicitar las dapps

Las dapps pueden solicitar direcciones públicas de cuenta, estado del proveedor, estado de red, firmas, aprobaciones de transacciones, firma PSBT, aprobaciones de observación de activos, cambio de cadena, creación de cuentas inteligentes y ejecución por lotes.

## Seguridad de conexión

Conéctate solo a dapps en las que confíes. Una dapp conectada puede ver la cuenta que aprobaste para ese origen y puede solicitar acciones futuras. Puedes revocar el acceso del sitio desde la billetera.

## Datos públicos de blockchain

La actividad de blockchain es pública. Tu dirección, historial de transacciones, aprobaciones de tokens, actividad UTXO, despliegue de cuenta inteligente y actividad de cuenta inteligente pueden ser visibles en exploradores e indexadores.

## Proveedores de servicios de red

Los proveedores RPC y Blockbook seleccionados reciben las direcciones de cuenta y las consultas o difusiones de transacciones necesarias para tus acciones. Las consultas de cuentas UTXO pueden incluir una clave pública extendida (xpub). Los servicios de descubrimiento de tokens, exploradores, precios, descubrimiento de redes y asistencia de hardware reciben solicitudes según la operación. Estos servicios también pueden ver tu dirección IP y el momento de las solicitudes. Las dapps conectadas reciben las cuentas públicas que apruebas y las firmas que autorizas.

## Privacidad de las cuentas inteligentes

Los módulos y las ejecuciones de las cuentas inteligentes son públicos en la cadena. Si una dapp solicita instalar un propietario ECDSA o un módulo de recuperación, revisa las direcciones de los propietarios y la configuración de recuperación antes de aprobar.
