---
title: Frames e alertas de guardiões
---

## Transações Frame

Um Frame separa a autorização da conta, o pagamento de taxas e a execução. A Pali pode consultar recibos nas redes compatíveis. Esta versão não permite assinar Frames em redes públicas pelo botão Enviar, por dapps via provedor injetado ou pelo WalletConnect.

Para mover fundos de uma conta ECDSA antiga, use Enviar na carteira em uma rede compatível. Confirme o destino por outro meio e confira a rede e a taxa. A conta antiga assina a transferência.

No contrato opcional de recuperação de Frames da zkSYS, os guardiões votam com suas próprias contas. Ao atingir o número exigido de votos para o mesmo compromisso do novo proprietário, começa o prazo de espera. A recuperação só pode ser concluída durante a janela seguinte. Ela substitui o compromisso do proprietário sem transferir fundos.

## Alertas de guardiões

Em uma conta existente com recuperação por guardiões, a Pali pode acompanhar mudanças nas regras e solicitações de recuperação nas redes compatíveis. Confira na cadeia a conta, a rede, a operação e o prazo de espera. Os alertas podem chegar atrasados.

Uma solicitação pode estar pendente, concluída, cancelada ou expirada. Um alerta não permite aprovar nem cancelar uma solicitação. Mantenha sua frase de recuperação em segredo.
