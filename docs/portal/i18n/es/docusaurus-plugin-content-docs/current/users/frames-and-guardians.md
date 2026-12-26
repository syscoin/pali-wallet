---
title: Frames y avisos de guardianes
---

## Transacciones Frame

Un Frame separa la autorización, el pago de comisiones y la ejecución. Pali puede consultar recibos en redes compatibles. La firma de Frames de zkSYS y la configuración de Guardian aún no están disponibles en redes públicas. Solo puedes gestionar Guardian y las claves de pago desde Pali. Las dapps no pueden solicitar cambios.

Para mover fondos de una cuenta ECDSA antigua, usa Enviar en la billetera en una red compatible. Verifica el destino por separado y revisa la red y la comisión. La cuenta antigua firma la transferencia.

## Protección de pagos

Conservas tu dirección de zkSYS y tu saldo. Puedes configurar la protección de pagos y la recuperación por separado.

En el modo **Normal** basta la clave del titular para pagar. El modo **Protegido** siempre exige las dos claves de pago, incluso sin espera. Si fijas un plazo de espera, primero pon el pago en cola. Al terminar la espera, dispones de 7 días para aprobarlo con ambas claves.

Si pones en cola **1 SYS para Alicia**, solo puedes aprobar ese pago. Para cambiar el importe o el destinatario, cancela la solicitud con ambas claves o deja que caduque. Al poner en cola el nuevo pago, el plazo de espera vuelve a empezar.

<details>
<summary>¿«Transaction confirmed» significa que ya pagué?</summary>

Comprueba la acción en el recibo. Estas pantallas de Pali muestran un pago de prueba en inglés.

<figure className="payment-receipts">
  <figcaption><strong lang="en">Queue · Send</strong> El titular puso la solicitud en cola. Alicia aún no ha recibido nada.</figcaption>
  <img src="/img/screens/protected-queued.png" width="410" height="221" alt="" loading="lazy" />
</figure>

<figure className="payment-receipts">
  <figcaption><strong lang="en">Available → Release by</strong> Debes aprobar el pago con ambas claves dentro de este plazo. El dinero no se envía automáticamente.</figcaption>
  <img src="/img/screens/protected-window.png" width="410" height="253" alt="" loading="lazy" />
</figure>

<figure className="payment-receipts">
  <figcaption><strong lang="en">Send</strong> El pago se ha realizado. Comprueba el destinatario y el importe en este recibo.</figcaption>
  <img src="/img/screens/protected-sent.png" width="410" height="149" alt="" loading="lazy" />
</figure>

En **Detalles de la verificación**, compara el valor completo de <span lang="en">Release digest</span> en <span lang="en">Queue · Send</span> con <span lang="en">Queued digest</span> durante la espera y con <span lang="en">Transaction digest</span> en <span lang="en">Send</span>. Si no coinciden, no apruebes el pago. El <span lang="en">Transaction digest</span> de <span lang="en">Queue · Send</span> corresponde a la solicitud de puesta en cola.

</details>

**¿Perdiste el teléfono con el que apruebas los pagos?** En modo Protegido, si exiges una clave para recuperar la cuenta, tu guardián propone dos claves nuevas. Tras la espera, puedes completar la recuperación con la clave del titular en otro dispositivo y conservar tu dirección. Esa clave por sí sola no permite pagar.

[Compara las cuatro opciones sin conectar tu billetera (en inglés)](https://docs.syscoin.org/tools/guardian.html)

- **En esta billetera** — Elige una clave distinta de esta cuenta u otra cuenta local de Pali. Comparten tu frase de recuperación.
- **Con otra persona** — Muéstrale tu código QR de vinculación. En su billetera Pali, esa persona elige **Aprobar para otra cuenta** y escanea el código. Luego escanea tú su tarjeta de aprobación. Comparen la dirección y la clave en ambas pantallas. Después, muestra el QR de configuración y escanea la confirmación de esa persona. Necesitarás su ayuda para cada pago protegido.

En ambos casos, Pali exige una nueva firma SHRINCS sin estado con la clave de aprobación para confirmar los ajustes. Esta comprobación gratuita no autoriza pagos, no exporta claves privadas ni añade pruebas a la cadena. La activación requiere una transacción aparte con comisión de red.

## Opciones de recuperación

Elige otra cuenta de Pali de confianza o escanea el QR del guardián. El guardián inicia la recuperación proponiendo nuevas claves.

<div className="guardian-matrix">

| Acción | Normal | Protegido |
| --- | --- | --- |
| Completar con clave obligatoria | Titular | Una de las dos claves |
| Completar sin clave de pago | Guardián | Guardián |
| Rechazar | Titular | Ambas claves |

</div>

Si haces un pago durante la recuperación, las claves de firma pueden cambiar. Comprueba qué clave te permite usar Pali. Si Pali indica que las claves de reemplazo están desactualizadas, deja que caduque la solicitud y prepara otra propuesta en la cartera receptora.

Con **Clave obligatoria**, si pierdes todas las claves de pago, no podrás recuperar la cuenta. Con **Solo el guardián**, el guardián puede tomar el control sin tu aprobación. Tras la espera, cualquiera puede enviar esa misma solicitud sin cambios antes de que venza.

## Plazos y bloqueo de emergencia

La solicitud permite seguir pagando y mantiene los pagos en cola. En el modo normal no se pueden bloquear los pagos. Quien robe la clave del titular podrá seguir gastando.

Primero transcurre la espera para pagos, si la hay, y después la de recuperación. Dos esperas de 48 horas suman 4 días. Compara las claves propuestas con las de la billetera de destino. Al terminar la espera, completa la recuperación antes de que venza el plazo. Se instalarán las nuevas claves y se vaciará la cola. Si hace falta una clave, **Aprobar y recuperar** hace ambas cosas en una sola transacción. Tras la recuperación, las cuentas protegidas conservan al guardián. En una cuenta normal, vuelve a configurar la recuperación.

En el modo **Protegido**, el guardián puede bloquear los pagos por separado una sola vez durante 7 días. El bloqueo vacía la cola. Con ambas claves puedes sustituir al guardián o eliminarlo mientras dure el bloqueo. El bloqueo no se puede prolongar. Para que vuelva a estar disponible, debes autorizar **Reactivar bloqueo** con ambas claves. La reactivación cancela cualquier solicitud de recuperación pendiente.

Si ambas acciones empiezan el día 0 con los plazos predeterminados del modo Protegido, puedes completar la recuperación desde el día 4 hasta el inicio del día 11. El bloqueo termina el día 7. Si solicitas la recuperación tres días después del bloqueo, los plazos ya no coinciden.

El bloqueo de 7 días y la solicitud de recuperación tienen plazos independientes. Al terminar el bloqueo, vuelven a aplicarse las reglas de pago habituales. Si vence la solicitud, el guardián debe presentar otra. Ninguno de los dos vencimientos cambia tus claves ni permite volver a usar el bloqueo.

Para cambiar de guardián en modo Protegido se necesitan ambas claves y la espera habitual. Con las dos claves puedes rechazar una recuperación de inmediato. En modo Normal basta la clave del titular. Cancelar un pago no cancela la recuperación.

Rechazar la solicitud elimina al guardián y levanta cualquier bloqueo. El rechazo debe surtir efecto antes de que termine la recuperación.

## Avisos de Guardian

Los avisos opcionales de Sysnode pueden llegar tarde. Sysnode no puede aprobar solicitudes, bloquear pagos ni recuperar tu cuenta. Comprueba los plazos en Pali. Mantén en secreto tu frase de recuperación.
