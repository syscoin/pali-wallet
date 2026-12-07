---
title: Assinador pós-quântico para contas inteligentes
---

O assinador local usa **SLH-DSA-SHA2-128-24**, um perfil experimental de assinaturas limitadas proposto no rascunho inicial [NIST SP 800-230](https://csrc.nist.gov/pubs/sp/800/230/ipd). Ele não é um conjunto de parâmetros de uso geral aprovado no FIPS 205.

Em termos simples: ele permite que uma conta inteligente aprove ações com uma assinatura projetada para resistir a ataques quânticos conhecidos contra assinaturas ECDSA atuais.

:::caution Nota alfa
As contas inteligentes da Pali e o validador SLH-DSA ainda são infraestrutura inicial. Comece em redes de teste compatíveis ou com pequenos saldos, mantenha uma rota de recuperação ou validador alternativo e espere configuração/assinatura mais lentas que uma assinatura normal.
:::

## O que muda

Em uma conta EVM normal, uma chave privada ECDSA controla o endereço. Em uma conta inteligente, o endereço é um contrato e um validador decide o que conta como aprovação. As contas inteligentes usam ECDSA, SLH-DSA ou uma combinação de validadores instalados com um limiar de aprovação.

O que continua igual:

- O endereço da conta inteligente permanece o mesmo.
- As dapps continuam vendo um único endereço EVM.
- A Pali ainda mostra uma solicitação para revisão antes de assinar.
- Recuperação por guardiões e rotação de validadores continuam disponíveis.

O que muda:

- A configuração leva mais tempo porque a Pali prepara um cache local.
- Assinar com SLH-DSA pode levar mais tempo do que com ECDSA.
- O estado local do assinador deve estar disponível no dispositivo, ou será preciso regenerá-lo.

## Como ativar

1. Abra a Pali e mude para uma rede EVM compatível.
2. Abra **Settings**.
3. Entre na tela de conta inteligente ou política.
4. Escolha **Post-quantum / SLH-DSA**.
5. Mantenha a Pali aberta enquanto o cache é preparado.
6. Revise e envie a transação de troca de validador.

Se a Pali disser que o assinador local está ausente ou não corresponde ao validador ativo, regenere o estado do assinador na tela de política.

## Limite de assinaturas

O limite de `2^24` assinaturas vale por toda a vida da chave, somando todos os usos e cópias. A Pali reserva `1,000` assinaturas para rotação; a assinatura normal para em `2^24 - 1,000` assinaturas registradas localmente. A regeneração preserva o histórico disponível localmente, mas uma restauração apenas da frase-semente ou de um backup antigo não recupera o histórico ausente, e dispositivos não sincronizam contadores. Portanto, o limite global não fica garantido nesses casos.

Se você não souber o número total de assinaturas feitas com essa chave, deixe de usá-la para assinar operações normais em todos os dispositivos. Antes de voltar a assinar, configure uma nova chave SLH-DSA em uma nova conta inteligente da Pali com um índice de conta nunca usado. Regenerar o assinador com a mesma frase-semente e o mesmo índice de conta produz a chave original.

Após uma restauração, a Pali pode sugerir um índice de conta que você já usou. Se não conseguir confirmar que um índice nunca foi usado com essa frase de recuperação, crie uma carteira separada com uma nova frase de recuperação gerada para ela e configure o assinador SLH-DSA nessa carteira. Use outro perfil de navegador ou outro dispositivo para manter o acesso à carteira original e aos seus meios de recuperação enquanto transfere os ativos e atualiza as permissões vinculadas à conta anterior.

Se o orçamento normal acabar, a Pali para de assinar operações normais com essa chave e preserva a reserva para tentativas de rotação do validador. Ela não assina silenciosamente com um assinador esgotado.

## Referências

- [NIST FIPS 205](https://csrc.nist.gov/pubs/fips/205/final)
- [NIST SP 800-230 draft](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-230.ipd.pdf)
- [Projeto pós-quântico do NIST](https://csrc.nist.gov/projects/post-quantum-cryptography)
- [ERC-4337](https://eips.ethereum.org/EIPS/eip-4337)
- [ERC-7579](https://eips.ethereum.org/EIPS/eip-7579)
