---
title: Frames y avisos de guardianes
---

## Transacciones Frame

Un Frame separa la autorización de la cuenta, el pago de comisiones y la ejecución. Pali puede consultar recibos en redes compatibles. Esta versión no ofrece firma de Frames en redes públicas desde Enviar, las dapps inyectadas ni WalletConnect.

Para mover fondos de una cuenta ECDSA antigua, usa Enviar en la billetera en una red compatible. Verifica el destino por separado y revisa la red y la comisión. La cuenta antigua firma la transferencia.

El contrato opcional de recuperación de Frames de zkSYS permite a los guardianes votar desde sus cuentas. Cuando se alcanza el umbral de votos para el mismo compromiso del nuevo propietario, comienza un plazo de espera. La recuperación solo puede completarse durante el período posterior habilitado. Sustituye el compromiso del propietario sin transferir fondos.

## Avisos de guardianes

En una cuenta existente con recuperación por guardianes, Pali puede seguir los cambios de las reglas y las solicitudes de recuperación en redes compatibles. Comprueba en la cadena la cuenta, la red, la operación y el plazo de espera. Los avisos pueden llegar tarde.

Una solicitud puede estar pendiente, completada, cancelada o vencida. Un aviso no permite aprobar ni cancelar solicitudes. Mantén en secreto tu frase de recuperación.
