---
title: Primeiros passos para usuários
---

Pali para EVM, Syscoin e Bitcoin

## Configuração básica

1. Instale a extensão Pali.
2. Crie uma nova carteira ou importe uma seed phrase existente.
3. Defina uma senha forte.
4. Faça backup da sua seed phrase offline.
5. Escolha a rede que deseja usar.
6. Conecte-se apenas a dapps em que você confia.

## Configuração e carregamento

Mantenha a configuração inacabada aberta e visível. Sair dela, ocultá-la ou recarregá-la limpa os dados sensíveis inseridos e pode exigir que você recomece. Guarde a seed phrase da qual fez backup.

Se a Pali não conseguir confirmar que a criação da carteira terminou, deixe-a recarregar e verificar a carteira. Se aparecer uma tela de desbloqueio, use a senha que acabou de definir. Não presuma que uma resposta interrompida significa que nenhuma carteira foi criada, nem repita a criação imediatamente.

Durante uma operação lenta, a Pali pode mostrar opções de recuperação e manter a navegação disponível. As ações sensíveis ainda aguardam a conta e a rede se estabilizarem. Receber oculta temporariamente o endereço, o código QR e o controle de cópia; as solicitações ao faucet também aguardam. Confira novamente a conta e a rede antes de continuar.

## Conectar a uma dapp

Quando um site solicita acesso, a Pali abre um popup de conexão que mostra o site e permite escolher a conta. Uma dapp recebe apenas o endereço da conta conectada e o estado aprovado do provider.

A Pali armazena conexões por site. Você pode conectar sites diferentes a contas diferentes, mas cada site tem uma conta ativa por vez.

## Contas EVM

Conecte um site, troque de rede e consulte saldos ou recibos com `window.ethereum`.

Dapps EVM podem solicitar:

- acesso à conta
- solicitações de observação de token
- solicitações de adicionar/trocar chain

Para encontrar ou adicionar ativos, consulte [Descoberta de tokens e APIs de exploradores](./token-discovery-and-explorer-apis). O guia aborda a importação manual, os formatos de API compatíveis, as configurações de rede e os limites de acesso dos provedores.

## Contas UTXO

Use contas UTXO para fluxos de transação Syscoin UTXO e no estilo Bitcoin. Dapps UTXO podem solicitar estado ciente de xpub, endereços de troco, assinatura PSBT e broadcast de transação.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
