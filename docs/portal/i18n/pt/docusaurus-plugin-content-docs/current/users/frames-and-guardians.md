---
title: Frames e alertas de guardiões
---

## Transações Frame

Um Frame separa a autorização da conta, o pagamento de taxas e a execução. A Pali pode consultar recibos nas redes compatíveis. Esta versão não permite assinar Frames em redes públicas pelo botão Enviar, por dapps via provedor injetado ou pelo WalletConnect.

Para mover fundos de uma conta ECDSA antiga, use Enviar na carteira em uma rede compatível. Confirme o destino por outro meio e confira a rede e a taxa. A conta antiga assina a transferência.

## Proteção planejada com o Guardian

O Guardian protegerá sua conta Frame na zkSYS sem mudar o endereço. Você poderá exigir uma segunda chave para pagamentos e definir um prazo de espera. Confirmar a nova chave é grátis e não movimenta fundos. Ativar a proteção é uma transação separada com taxa de rede.

O guardião que você escolher poderá bloquear os pagamentos imediatamente. A recuperação muda quem controla a conta sem movimentar os fundos. A recuperação deve terminar antes que a solicitação expire.

- **Consentimento obrigatório.** Você deve aprovar a solicitação com uma chave de pagamento ainda disponível. O guardião também precisa esperar o fim do prazo de recuperação.
- **Consentimento opcional.** Após o prazo de espera dos pagamentos, basta uma chave para aprovar. Os dois prazos correm em sequência a partir da solicitação. Ao fim de ambos, o guardião poderá concluir a recuperação sozinho, mesmo que você perca todas as chaves de pagamento.

Com o consentimento opcional, você poderá remover o guardião e desbloquear os pagamentos depois de cumprir o prazo de espera dos pagamentos, contado desde o bloqueio. Use a chave do titular ou ambas as chaves se tiver ativado a segunda. A remoção precisa entrar em vigor antes da conclusão da recuperação.

A Pali usa a conta do guardião para concluir a recuperação. Se o guardião ficar offline depois de iniciá-la, qualquer conta poderá pagar a taxa e enviar a mesma solicitação diretamente ao contrato assim que todos os requisitos forem atendidos e antes que a solicitação expire. Quem paga a taxa não pode alterar as novas chaves.

## Alertas de guardiões

Os alertas opcionais do Sysnode podem chegar atrasados. O Sysnode não pode aprovar solicitações, bloquear pagamentos nem recuperar sua conta. Confira o endereço e os prazos na Pali. Mantenha sua frase de recuperação em segredo.
