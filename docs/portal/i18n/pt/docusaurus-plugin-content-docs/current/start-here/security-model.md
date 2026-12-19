---
title: Modelo de segurança
---

A Pali é uma carteira não custodial. Ela não expõe chaves privadas a dapps. Dapps enviam solicitações ao provider injetado, a Pali valida e roteia essas solicitações, e os usuários aprovam ações sensíveis na UI da extensão.

## Princípios centrais

- **Conexões por origem:** as conexões são armazenadas por host da dapp.
- **Uma conta ativa por dapp:** um site conectado tem uma conta ativa por vez, embora muitos sites possam estar conectados.
- **Aprovações serializadas:** solicitações bloqueantes que abrem popups são coordenadas para que os usuários não fiquem soterrados por aprovações concorrentes.
- **Verificações de família de rede:** métodos EVM e métodos UTXO são separados. Chamadas da família errada devem ser tratadas como erros recuperáveis da dapp.
- **Isolamento de provider:** a Pali injeta providers na página de nível superior. Ela não injeta em iframes.

## O que dapps recebem

Dapps recebem identificadores públicos de conta, estado do provider, assinaturas, hashes de transação e resultados RPC explícitos. Elas nunca recebem seed phrases, chaves privadas, material privado de passkey ou segredos do authenticator.

Faça uma cópia separada das chaves importadas. A frase de recuperação restaura as contas derivadas dela.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
