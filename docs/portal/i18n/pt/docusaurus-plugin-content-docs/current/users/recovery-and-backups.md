---
title: Recuperação e backups
---

Backups importam porque a Pali é não custodial. A carteira não pode recuperar uma seed phrase, senha, chave privada ou segredo do authenticator de passkey para você.

## Backup da seed phrase

Anote a seed phrase da sua carteira e mantenha-a offline. Qualquer pessoa com a seed phrase pode controlar as contas derivadas.

## Senha de desbloqueio

A opção **Sugerir uma senha fácil de lembrar** cria uma senha de desbloqueio, não sua Frase de Recuperação Secreta. Salve-a no seu gerenciador de senhas.

## Backup de notas privadas

Antes de recuperar, esquecer, apagar ou substituir uma carteira, faça backup separado de cada nota privada enquanto ela estiver desbloqueada e você ainda souber a senha. Em Privacidade, escolha **Revelar para backup** em cada nota salva e mantenha o backup em segredo: quem o tiver pode sacar. A frase de recuperação não recria notas geradas aleatoriamente, e a recuperação apaga as notas privadas salvas. Se você já esqueceu a senha, não poderá usar a Pali para revelar as notas criptografadas antigas e criar um novo backup antes da recuperação.

## Se você esquecer a senha

Na tela bloqueada, selecione **Esqueceu a senha? Recupere com a seed**, digite a Frase de Recuperação Secreta desta carteira e escolha uma nova senha. A senha antiga não é necessária. Uma frase diferente é recusada antes de redefinir a carteira.

O fluxo atual recria a primeira conta HD derivada da seed. Adicione novamente as outras contas derivadas da seed na ordem de derivação original. A recuperação não movimenta seus fundos.

Sua seed não pode descriptografar chaves importadas separadamente e criptografadas com a senha esquecida; mantenha seus próprios backups. Reconecte as carteiras de hardware. As configurações personalizadas e a configuração de contas inteligentes precisam de seus próprios registros ou backups e não são garantidas apenas pela recuperação com a seed.

Se a recuperação falhar, confira sua frase e tente novamente. Se continuar falhando, reinicie seu navegador. Nunca apague os dados de armazenamento da carteira para contornar um erro operacional.

## Desbloqueio local com chave de acesso

Um serviço do navegador indisponível, um problema de armazenamento ou um recurso criptográfico sem suporte podem impedir o desbloqueio sem que a senha esteja errada. Leia o erro, restabeleça o serviço ou a conexão necessários e tente desbloquear novamente. Não exclua nem reimporte a carteira para contornar um erro operacional. Erros operacionais não contam como tentativas de senha malsucedidas.

Depois de definir uma senha, você pode usar uma chave de acesso para desbloquear esta instalação da extensão Pali. Para restaurar a carteira em outro dispositivo, guarde a frase de recuperação e cópias separadas das chaves importadas e notas privadas.

## Recuperar contas inteligentes

Se você não conseguir verificar o total de assinaturas feitas com uma chave SLH-DSA restaurada, [mude para uma nova chave](./post-quantum-signer) antes de voltar a assinar operações normais com SLH-DSA.

A recuperação de contas inteligentes da Pali depende dos módulos instalados. Um módulo de recuperação por guardiões pode substituir o validador ativo após o bloqueio temporal configurado se o número exigido de guardiões assinar a intenção de recuperação. O fluxo de recuperação pode:

1. Reconstruir registros determinísticos de contas Pali a partir dos metadados da carteira.
2. Usar a recuperação por guardiões quando for necessário substituir o validador ativo.
3. Ignorar contas que já estão na carteira.
4. Mostrar contas recuperáveis com indicações de saldo e atividade, quando disponíveis.
5. Importar as contas selecionadas pelo usuário.

## Criação por dapps e recuperação da carteira

Quando uma dapp chama `wallet_prepareSmartAccount`, a Pali cria uma conta inteligente e salva metadados duráveis localmente após a conclusão da implantação e de qualquer configuração de validador solicitada.

Se uma conta inteligente existe on-chain, mas está ausente localmente, use o fluxo de recuperação da carteira da Pali. A Pali ignora as contas já presentes e permite que o usuário escolha quais das restantes deseja importar.

:::tip Guia atual de recuperação com guardiões

O [guia completo](./smart-account-validators#guardian-recovery-guide) explica configuração, início, conclusão e **Disable guardian recovery**. Novas políticas oferecem espera de 3 ou 7 dias; 10 minutos é restrito a testnets conhecidas. A desativação confirmada exige o método de aprovação atual e gas, invalida recuperações pendentes e remove essa via de recuperação, mas não desfaz uma recuperação concluída. Se uma transação for incerta, confira primeiro o estado on-chain.

Para usar o monitoramento opcional por e-mail do serviço externo Sysnode, entre em [Conta Sysnode → Alertas de recuperação](https://sysnode.info/account#recovery-alerts) com um e-mail verificado, conecte a conta inteligente implantada e aprove a assinatura na carteira. As chaves de assinatura permanecem na sua carteira. O e-mail não pode cancelar uma recuperação.

Os alertas por e-mail podem atrasar ou não ser entregues. Você pode conferir o estado da recuperação diretamente no Pali.

:::

## Telas de recuperação

Estas capturas mostram a interface em inglês e contas de exemplo. Os rótulos e as redes podem ser diferentes na sua carteira.

### Escolher um guardião

<figure>
  <a className="pali-media-link" href="/img/screens/settings-smart-account-recover.png" target="_blank" rel="noreferrer">
    <img src="/img/screens/settings-smart-account-recover.png" alt="Endereço do guardião e opções do período de espera de recuperação no Pali" />
  </a>
  <figcaption>Escolha o endereço do guardião e o período de espera antes de aprovar a configuração. A opção de 10 minutos mostrada é para testnets; novas políticas de produção oferecem 3 ou 7 dias.</figcaption>
</figure>

### Revisar a remoção da recuperação

<figure>
  <a className="pali-media-link" href="/img/screens/guardian-recovery-disable.png" target="_blank" rel="noreferrer" style={{ maxWidth: 400, margin: '0 auto' }}>
    <img src="/img/screens/guardian-recovery-disable.png" alt="Confirmação do Pali para desativar a recuperação com guardiões" />
  </a>
  <figcaption>Revise a conta, a rede e o aviso antes de confirmar. Essa ação remove a recuperação com guardiões on-chain; não desativa apenas os e-mails.</figcaption>
</figure>

### Verificar o monitoramento de alertas

<figure>
  <a className="pali-media-link" href="/img/screens/sysnode-recovery-enrollment.png" target="_blank" rel="noreferrer" style={{ maxWidth: 400, margin: '0 auto' }}>
    <img src="/img/screens/sysnode-recovery-enrollment.png" alt="Conta vinculada aos alertas de recuperação do Sysnode aguardando as verificações iniciais da rede" />
  </a>
  <figcaption>O Sysnode mostra o estado de recuperação e de monitoramento de cada conta vinculada. Neste exemplo, o histórico da rede ainda está sendo verificado.</figcaption>
</figure>
