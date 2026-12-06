---
title: Recuperación y respaldos
---

Los respaldos importan porque Pali es no custodial. La billetera no puede recuperar por ti una frase semilla, contraseña, clave privada ni secreto de autenticador passkey.

## Respaldo de frase semilla

Anota la frase semilla de tu billetera y mantenla offline. Cualquiera con la frase semilla puede controlar las cuentas derivadas.

## Contraseña de desbloqueo

La opción **Sugerir una contraseña fácil de recordar** crea una contraseña de desbloqueo, no tu Frase Secreta de Recuperación. Guárdala en tu gestor de contraseñas.

## Respaldo de notas privadas

Antes de recuperar, olvidar, borrar o sustituir una billetera, respalda cada nota privada por separado mientras esté desbloqueada y aún conozcas la contraseña. En Privacidad, elige **Mostrar para respaldo** para cada nota guardada y mantén secreto el respaldo: quien lo tenga puede retirar. La frase de recuperación no recrea notas generadas aleatoriamente y la recuperación elimina las notas privadas guardadas. Si ya olvidaste la contraseña, no puedes usar Pali para revelar las notas cifradas anteriores y crear un respaldo nuevo antes de la recuperación.

## Si olvidas la contraseña

En la pantalla bloqueada, selecciona **¿Olvidaste la contraseña? Recupera con la semilla**, introduce la Frase Secreta de Recuperación de esta billetera y elige una nueva contraseña. No necesitas la contraseña anterior. Una frase diferente se rechaza antes de restablecer la billetera.

El flujo actual vuelve a crear la primera cuenta HD derivada de la semilla. Vuelve a añadir las demás cuentas derivadas de la semilla en su orden de derivación original. La recuperación no mueve tus fondos.

Tu semilla no puede descifrar las claves importadas por separado y cifradas con la contraseña olvidada; conserva sus propias copias de seguridad. Vuelve a conectar las billeteras de hardware. Los ajustes personalizados y la configuración de cuentas inteligentes necesitan sus propios registros o copias de seguridad y no se garantizan solo con la recuperación mediante la semilla.

Si la recuperación falla, comprueba tu frase y vuelve a intentarlo. Si sigue fallando, reinicia tu navegador. Nunca borres los datos de almacenamiento de la billetera para solucionar un error operativo.

## Desbloqueo local con passkey

Un servicio del navegador no disponible, un problema de almacenamiento o una función criptográfica no compatible pueden impedir el desbloqueo sin que la contraseña sea incorrecta. Lee el error, restablece el servicio o la conexión necesarios y vuelve a intentar desbloquear. No elimines ni reimportes la billetera para solucionar un error operativo. Los errores operativos no cuentan como intentos fallidos de contraseña.

Después de crear una contraseña, puedes usar una passkey para desbloquear esta instalación de la extensión Pali. Para restaurar la billetera en otro dispositivo, guarda la frase de recuperación y copias separadas de las claves importadas y las notas privadas.

## Recuperar cuentas inteligentes

Si no puedes verificar el número total de firmas hechas con una clave SLH-DSA restaurada, [cambia a una clave nueva](./post-quantum-signer) antes de volver a firmar operaciones normales con SLH-DSA.

La recuperación de cuentas inteligentes de Pali depende de los módulos instalados. Un módulo de recuperación mediante guardianes puede reemplazar el validador activo tras el bloqueo temporal configurado si el umbral requerido de guardianes firma la intención de recuperación. El flujo de recuperación puede:

1. Reconstruir registros deterministas de cuentas Pali a partir de los metadatos de la billetera.
2. Usar la recuperación mediante guardianes cuando sea necesario reemplazar el validador activo.
3. Omitir cuentas que ya están en la billetera.
4. Mostrar cuentas recuperables con indicaciones de saldo y actividad cuando estén disponibles.
5. Importar las cuentas que seleccione el usuario.

## Creación desde dapps y recuperación de la billetera

Cuando una dapp llama `wallet_prepareSmartAccount`, Pali crea una cuenta inteligente y guarda metadatos duraderos localmente una vez completados el despliegue y la configuración de validadores solicitada.

Si una cuenta inteligente existe on-chain pero no aparece localmente, usa el flujo de recuperación de la billetera de Pali. Pali omite las cuentas que ya están presentes y permite al usuario elegir cuáles de las restantes desea importar.

:::tip Guía actual de recuperación con guardianes

La [guía completa](./smart-account-validators#guardian-recovery-guide) explica la configuración, el inicio, la finalización y **Disable guardian recovery**. Las políticas nuevas ofrecen esperas de 3 o 7 días; 10 minutos se limita a testnets conocidas. La desactivación confirmada requiere el método de aprobación actual y gas, invalida las recuperaciones pendientes y elimina esa vía de recuperación, pero no revierte una recuperación ya finalizada. Si una transacción es incierta, comprueba primero su estado on-chain.

Para recibir alertas opcionales por correo del servicio externo Sysnode, inicia sesión en [Cuenta de Sysnode → Alertas de recuperación](https://sysnode.info/account#recovery-alerts) con un correo verificado, conecta la cuenta inteligente desplegada y aprueba la firma en la wallet. Las claves de firma permanecen en tu wallet. El correo no puede cancelar una recuperación.

Las alertas por correo pueden llegar tarde o no llegar. Puedes consultar el estado de la recuperación directamente en Pali.

:::

## Pantallas de recuperación

Estas capturas muestran la interfaz en inglés y cuentas de ejemplo. Las etiquetas y las redes pueden ser distintas en tu wallet.

### Elegir un guardián

<figure>
  <a className="pali-media-link" href="/img/screens/settings-smart-account-recover.png" target="_blank" rel="noreferrer">
    <img src="/img/screens/settings-smart-account-recover.png" alt="Dirección del guardián y opciones del periodo de espera de recuperación en Pali" />
  </a>
  <figcaption>Elige la dirección del guardián y el periodo de espera antes de aprobar la configuración. La opción de 10 minutos que aparece es para testnets; las políticas nuevas de producción ofrecen 3 o 7 días.</figcaption>
</figure>

### Revisar la eliminación de la recuperación

<figure>
  <a className="pali-media-link" href="/img/screens/guardian-recovery-disable.png" target="_blank" rel="noreferrer" style={{ maxWidth: 400, margin: '0 auto' }}>
    <img src="/img/screens/guardian-recovery-disable.png" alt="Confirmación de Pali para desactivar la recuperación con guardianes" />
  </a>
  <figcaption>Revisa la cuenta, la red y la advertencia antes de confirmar. Esta acción elimina la recuperación con guardianes on-chain; no se limita a desactivar correos.</figcaption>
</figure>

### Verificar la supervisión de alertas

<figure>
  <a className="pali-media-link" href="/img/screens/sysnode-recovery-enrollment.png" target="_blank" rel="noreferrer" style={{ maxWidth: 400, margin: '0 auto' }}>
    <img src="/img/screens/sysnode-recovery-enrollment.png" alt="Cuenta vinculada a alertas de recuperación de Sysnode esperando las comprobaciones iniciales de la cadena" />
  </a>
  <figcaption>Sysnode muestra el estado de recuperación y supervisión de cada cuenta vinculada. En este ejemplo todavía se está comprobando el historial de la cadena.</figcaption>
</figure>
