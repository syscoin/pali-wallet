---
title: Privacidade e segurança
---

A Pali foi projetada para minimizar o que dapps podem aprender sem ação explícita do usuário.

## O que a Pali não expõe

A Pali não expõe seed phrases, chaves privadas, material privado de passkey, senhas da carteira ou listas irrestritas de contas a páginas web.

## Segurança de conexão

Conecte-se apenas a dapps em que você confia. Uma dapp conectada pode ver a conta que você aprovou para aquela origem e pode solicitar ações futuras. Você pode revogar o acesso do site na carteira.

## Provedores de serviços de rede

Os provedores RPC e Blockbook selecionados recebem os endereços das contas e as consultas ou transmissões de transações necessárias para suas ações. Consultas de contas UTXO podem incluir uma chave pública estendida (xpub). Serviços de descoberta de tokens, exploradores, preços, descoberta de redes e suporte de hardware recebem solicitações conforme a operação. Esses serviços também podem ver seu endereço IP e os horários das solicitações. Dapps conectadas recebem as contas públicas que você aprovar e as assinaturas que autorizar.

Uma solicitação pode estar pendente, concluída, cancelada ou expirada. Um alerta não permite aprovar nem cancelar uma solicitação. Mantenha sua frase de recuperação em segredo.
