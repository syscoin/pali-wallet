---
title: Privacidade e segurança
---

A Pali foi projetada para minimizar o que dapps podem aprender sem ação explícita do usuário.

## O que a Pali não expõe

A Pali não expõe seed phrases, chaves privadas, material privado de passkey, senhas da carteira ou listas irrestritas de contas a páginas web.

## O que dapps podem solicitar

Dapps podem solicitar endereços públicos de conta, estado do provider, estado de rede, assinaturas, aprovações de transação, assinatura PSBT, aprovações de observação de ativos, troca de chain, criação de conta inteligente e execução em lote.

## Segurança de conexão

Conecte-se apenas a dapps em que você confia. Uma dapp conectada pode ver a conta que você aprovou para aquela origem e pode solicitar ações futuras. Você pode revogar o acesso do site na carteira.

## Dados públicos da blockchain

A atividade na blockchain é pública. Seu endereço, histórico de transações, aprovações de token, atividade UTXO, implantação de smart account e atividade de smart account podem ficar visíveis em explorers e indexers.

## Provedores de serviços de rede

Os provedores RPC e Blockbook selecionados recebem os endereços das contas e as consultas ou transmissões de transações necessárias para suas ações. Consultas de contas UTXO podem incluir uma chave pública estendida (xpub). Serviços de descoberta de tokens, exploradores, preços, descoberta de redes e suporte de hardware recebem solicitações conforme a operação. Esses serviços também podem ver seu endereço IP e os horários das solicitações. Dapps conectadas recebem as contas públicas que você aprovar e as assinaturas que autorizar.

## Privacidade de contas inteligentes

Os módulos e as execuções de contas inteligentes são públicos na blockchain. Se uma dapp solicitar a instalação de um proprietário ECDSA ou de um módulo de recuperação, revise os endereços dos proprietários e as configurações de recuperação antes de aprovar.
