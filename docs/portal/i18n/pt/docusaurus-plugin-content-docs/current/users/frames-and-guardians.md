---
title: Frames e alertas de guardiões
---

## Transações Frame

Um Frame separa a autorização, o pagamento de taxas e a execução. A Pali pode consultar recibos nas redes compatíveis. A assinatura de Frames da zkSYS e a configuração do Guardian ainda não estão disponíveis em redes públicas. Você só pode gerenciar o Guardian e as chaves de pagamento dentro da Pali. As dapps não podem solicitar alterações.

Para mover fundos de uma conta ECDSA antiga, use Enviar na carteira em uma rede compatível. Confirme o destino por outro meio e confira a rede e a taxa. A conta antiga assina a transferência.

## Proteção de pagamentos

Você mantém seu endereço na zkSYS e seu saldo. A proteção de pagamentos e a recuperação podem ser configuradas separadamente.

No modo **Normal**, basta a chave do titular para pagar. No modo **Protegido**, os pagamentos sempre exigem as duas chaves, mesmo sem espera. Se definir um prazo de espera, coloque o pagamento na fila. Ao fim da espera, você terá 7 dias para aprová-lo com as duas chaves.

Se você colocar **1 SYS para Alice** na fila, só poderá aprovar esse pagamento. Para mudar o valor ou o destinatário, cancele o pedido com as duas chaves ou aguarde o vencimento. Ao colocar o novo pagamento na fila, a espera recomeça.

<details>
<summary>“Transaction confirmed” quer dizer que o pagamento foi feito?</summary>

Confira a ação no recibo. Estas telas do Pali em inglês mostram um pagamento de teste.

<figure className="payment-receipts">
  <figcaption><strong lang="en">Queue · Send</strong> O titular colocou o pedido na fila. Alice ainda não recebeu nada.</figcaption>
  <img src="/img/screens/protected-queued.png" width="410" height="221" alt="" loading="lazy" />
</figure>

<figure className="payment-receipts">
  <figcaption><strong lang="en">Available → Release by</strong> Aprove o pagamento com as duas chaves dentro desse prazo. O dinheiro não sai automaticamente.</figcaption>
  <img src="/img/screens/protected-window.png" width="410" height="253" alt="" loading="lazy" />
</figure>

<figure className="payment-receipts">
  <figcaption><strong lang="en">Send</strong> O pagamento foi feito. Confira o destinatário e o valor neste recibo.</figcaption>
  <img src="/img/screens/protected-sent.png" width="410" height="149" alt="" loading="lazy" />
</figure>

Em **Detalhes da verificação**, compare o valor completo de <span lang="en">Release digest</span> em <span lang="en">Queue · Send</span> com <span lang="en">Queued digest</span> durante a espera e com <span lang="en">Transaction digest</span> em <span lang="en">Send</span>. Se os valores forem diferentes, não aprove o pagamento. O <span lang="en">Transaction digest</span> de <span lang="en">Queue · Send</span> identifica a solicitação de inclusão na fila.

</details>

**Perdeu o celular que usava para aprovar pagamentos?** No modo Protegido, se você exige uma chave para recuperar a conta, seu guardião propõe duas chaves novas. Após a espera, a chave do titular em outro dispositivo permite concluir a recuperação no mesmo endereço. Sozinha, ela não permite pagar.

[Compare as quatro opções sem conectar a carteira (em inglês)](https://docs.syscoin.org/tools/guardian.html)

- **Nesta carteira** — Escolha uma chave separada desta conta ou outra conta local da Pali. Elas compartilham sua frase de recuperação.
- **Com outra pessoa** — Mostre o QR code de pareamento. Na carteira Pali dela, a pessoa escolhe **Aprovar para outra conta** e lê o código. Em seguida, leia o cartão de aprovação que ela mostrar. Comparem o endereço e a chave nas duas telas. Depois, mostre o QR code de configuração e leia a confirmação da outra pessoa. Você precisará da ajuda dela para cada pagamento protegido.

Nos dois casos, a Pali exige uma nova assinatura SHRINCS sem estado com a chave de aprovação para confirmar as configurações. Essa verificação gratuita não autoriza pagamentos, não exporta chaves privadas nem adiciona provas à blockchain. A ativação é uma transação separada com taxa de rede.

## Opções de recuperação

Escolha outra conta Pali de confiança ou leia o QR code do guardião. O guardião inicia a recuperação propondo novas chaves.

<div className="guardian-matrix">

| Ação | Normal | Protegido |
| --- | --- | --- |
| Concluir com chave obrigatória | Titular | Uma das duas chaves |
| Concluir sem chave de pagamento | Guardião | Guardião |
| Rejeitar | Titular | As duas chaves |

</div>

Se você fizer um pagamento durante a recuperação, as chaves de assinatura podem mudar. Confira qual chave o Pali ainda permite usar. Se o Pali indicar que as chaves de substituição estão desatualizadas, espere a solicitação expirar e prepare uma nova proposta na carteira de destino.

Com **Chave obrigatória**, perder todas as chaves de pagamento impede a recuperação. Com **Apenas o guardião**, o guardião pode assumir o controle sem sua aprovação. Depois da espera, qualquer pessoa pode enviar a mesma solicitação sem alterações antes do vencimento.

## Prazos e bloqueio de emergência

A solicitação permite continuar pagando e mantém os pagamentos na fila. No modo normal não é possível bloquear pagamentos. Quem roubar a chave do titular poderá continuar gastando.

Primeiro passa o prazo de espera para pagamentos, se houver, e depois o de recuperação. Duas esperas de 48 horas somam 4 dias. Compare as chaves propostas com as da carteira de destino. Após a espera, conclua a recuperação antes do vencimento do prazo. As novas chaves serão instaladas e a fila será limpa. Se for preciso usar uma chave, **Aprovar e recuperar** faz as duas coisas em uma única transação. Depois da recuperação, a conta protegida mantém o guardião. Em uma conta normal, configure a recuperação novamente.

No modo **Protegido**, o guardião pode bloquear os pagamentos em uma ação separada, uma única vez, por 7 dias. O bloqueio limpa a fila. Com as duas chaves, você pode substituir ou remover o guardião durante o bloqueio. O bloqueio não pode ser prorrogado. Para disponibilizá-lo novamente, autorize **Reativar bloqueio** com as duas chaves. A reativação cancela qualquer pedido de recuperação pendente.

Se as duas ações começarem no dia 0 com os prazos padrão do modo Protegido, você pode concluir a recuperação do dia 4 até o início do dia 11. O bloqueio termina no dia 7. Se a recuperação começar três dias após o bloqueio, os períodos não se sobrepõem.

O bloqueio de 7 dias e o pedido de recuperação têm prazos independentes. Ao fim do bloqueio, voltam a valer as regras de pagamento habituais. Se o pedido expirar, o guardião terá de fazer outro. Em ambos os casos, suas chaves permanecem as mesmas e o bloqueio não volta a ficar disponível automaticamente.

Para trocar de guardião no modo Protegido, use as duas chaves e respeite a espera habitual. Com ambas, você pode recusar uma recuperação imediatamente. No modo Normal basta a chave do titular. Cancelar um pagamento não cancela a recuperação.

Recusar a solicitação remove o guardião e encerra qualquer bloqueio. A recusa precisa entrar em vigor antes da conclusão da recuperação.

## Alertas do Guardian

Os alertas opcionais do Sysnode podem chegar atrasados. O Sysnode não pode aprovar solicitações, bloquear pagamentos nem recuperar sua conta. Confira os prazos na Pali. Mantenha sua frase de recuperação em segredo.
