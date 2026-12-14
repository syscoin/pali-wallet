---
title: Frames y avisos de guardianes
---

## Transacciones Frame

Un Frame separa la autorización de la cuenta, el pago de comisiones y la ejecución. Pali puede consultar recibos en redes compatibles. Esta versión no ofrece firma de Frames en redes públicas desde Enviar, las dapps inyectadas ni WalletConnect.

Para mover fondos de una cuenta ECDSA antigua, usa Enviar en la billetera en una red compatible. Verifica el destino por separado y revisa la red y la comisión. La cuenta antigua firma la transferencia.

## Protección prevista con Guardian

Guardian protegerá tu cuenta Frame de zkSYS sin cambiar su dirección. Podrás exigir una segunda clave para los pagos y fijar un plazo de espera. Confirmar la nueva clave es gratis y no mueve fondos. Activar la protección es una transacción aparte con una comisión de red.

El guardián que elijas podrá bloquear los pagos de inmediato. La recuperación cambia quién controla la cuenta sin mover los fondos. La recuperación debe completarse antes de que venza la solicitud.

- **Consentimiento obligatorio.** El guardián necesita que apruebes la solicitud con una de las claves de pago que conserves y debe esperar a que termine el plazo de recuperación.
- **Consentimiento opcional.** Una sola clave permite aprobar la solicitud tras la espera para pagos. Desde la solicitud se suman los plazos de espera para pagos y para recuperación. Al terminar ambos, el guardián podrá completar la recuperación sin ayuda aunque hayas perdido todas las claves de pago.

Con consentimiento opcional, podrás retirar al guardián y reanudar los pagos tras el plazo de espera para pagos, contado desde el bloqueo. Necesitarás la clave del titular o ambas claves si activaste la segunda. La retirada debe hacerse efectiva antes de que se complete la recuperación.

Pali usa la cuenta del guardián para completar la recuperación. Si el guardián se desconecta después de iniciarla, cualquier cuenta puede pagar la comisión y enviar la misma solicitud directamente al contrato una vez cumplidos todos los requisitos y antes de que venza. Quien paga la comisión no puede cambiar las nuevas claves.

## Avisos de guardianes

Los avisos opcionales de Sysnode pueden llegar tarde. Sysnode no puede aprobar solicitudes, bloquear pagos ni recuperar tu cuenta. Comprueba la dirección y los plazos en Pali. Mantén en secreto tu frase de recuperación.
