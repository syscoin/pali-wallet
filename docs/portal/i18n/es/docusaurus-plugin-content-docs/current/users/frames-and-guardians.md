---
title: Frames y avisos de guardianes
---

## Transacciones Frame

Un Frame separa la autorización, el pago de comisiones y la ejecución. Pali puede consultar recibos en redes compatibles. La firma de Frames de zkSYS y la configuración de Guardian aún no están disponibles en redes públicas. Solo puedes gestionar Guardian y las claves de pago desde Pali. Las dapps no pueden solicitar cambios.

Para mover fondos de una cuenta ECDSA antigua, usa Enviar en la billetera en una red compatible. Verifica el destino por separado y revisa la red y la comisión. La cuenta antigua firma la transferencia.

## Protección de pagos

Conservas tu dirección de zkSYS y tu saldo. Puedes configurar la protección de pagos y la recuperación por separado.

En el modo **Normal** basta la clave del titular para pagar. El modo **Protegido** siempre exige las dos claves de pago, incluso sin espera. Si fijas un plazo de espera, primero pon el pago en cola. Al terminar la espera, dispones de 7 días para aprobarlo con ambas claves.

- **En esta billetera** — Elige una clave distinta de esta cuenta u otra cuenta local de Pali. Comparten tu frase de recuperación.
- **Con otra persona** — Muéstrale tu código QR de vinculación. En su billetera Pali, esa persona elige **Aprobar para otra cuenta** y escanea el código. Luego escanea tú su tarjeta de aprobación. Comparen la dirección y la clave en ambas pantallas. Después, muestra el QR de configuración y escanea la confirmación de esa persona. Necesitarás su ayuda para cada pago protegido.

En ambos casos, Pali exige una nueva firma SHRINCS sin estado con la clave de aprobación para confirmar los ajustes. Esta comprobación gratuita no autoriza pagos, no exporta claves privadas ni añade pruebas a la cadena. La activación requiere una transacción aparte con comisión de red.

## Opciones de recuperación

Elige otra cuenta de Pali de confianza o escanea el QR del guardián. El guardián inicia la recuperación proponiendo nuevas claves.

| Modo | Quién puede completar la recuperación en Pali tras la espera | Quién puede rechazarla de inmediato |
| --- | --- | --- |
| Normal · Clave obligatoria | Titular | Titular |
| Normal · Solo el guardián | Guardián | Titular |
| Protegido · Clave obligatoria | Cualquiera de las dos claves de pago | Ambas claves |
| Protegido · Solo el guardián | Guardián | Ambas claves |

Con **Clave obligatoria**, si pierdes todas las claves de pago, no podrás recuperar la cuenta. Con **Solo el guardián**, el guardián puede tomar el control sin tu aprobación. Tras la espera, cualquiera puede enviar esa misma solicitud sin cambios antes de que venza.

## Plazos y bloqueo de emergencia

La solicitud permite seguir pagando y mantiene los pagos en cola. En el modo normal no se pueden bloquear los pagos. Quien robe la clave del titular podrá seguir gastando.

Primero transcurre la espera para pagos, si la hay, y después la de recuperación. Dos esperas de 48 horas suman 4 días. Compara las claves propuestas con las de la billetera de destino. Al terminar la espera, completa la recuperación antes de que venza el plazo. Se instalarán las nuevas claves y se vaciará la cola. Si hace falta una clave, **Aprobar y recuperar** hace ambas cosas en una sola transacción. Tras la recuperación, las cuentas protegidas conservan al guardián. En una cuenta normal, vuelve a configurar la recuperación.

Rechazar la solicitud elimina al guardián y levanta cualquier bloqueo. El rechazo debe surtir efecto antes de que termine la recuperación.

En el modo **Protegido**, el guardián puede bloquear los pagos por separado una sola vez durante 7 días. El bloqueo vacía la cola. Con ambas claves puedes sustituir al guardián o eliminarlo mientras dure el bloqueo. El bloqueo no se puede prolongar. Para que vuelva a estar disponible, debes autorizar **Reactivar bloqueo** con ambas claves. La reactivación cancela cualquier solicitud de recuperación pendiente.

El bloqueo de 7 días y la solicitud de recuperación tienen plazos independientes. Al terminar el bloqueo, vuelven a aplicarse las reglas de pago habituales. Si vence la solicitud, el guardián debe presentar otra. Ninguno de los dos vencimientos cambia tus claves ni permite volver a usar el bloqueo.

## Avisos de Guardian

Los avisos opcionales de Sysnode pueden llegar tarde. Sysnode no puede aprobar solicitudes, bloquear pagos ni recuperar tu cuenta. Comprueba los plazos en Pali. Mantén en secreto tu frase de recuperación.
