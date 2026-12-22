---
title: Testes com a Pali
---

Use a dapp de teste da Syscoin para testes manuais de integração e seus próprios testes automatizados para a lógica da aplicação.

## Dapp de teste hospedada

A dapp de teste da Syscoin está hospedada em:

```text
https://syscoin-test-dapp.vercel.app/
```

## Dapp de teste local

Use o Yarn 1.22.22 com a versão do Node.js indicada no arquivo `.nvmrc` de cada repositório. Os exemplos usam o nvm. O dapp de teste precisa de `yarn setup` para executar os scripts de instalação necessários.

```bash
git clone https://github.com/syscoin/test-dapp.git
cd test-dapp
nvm use
yarn setup
yarn start
```

Mantenha o servidor em execução e abra `http://localhost:9011`.

## Extensão Pali local

Execute os comandos a seguir em outro terminal.

```bash
git clone https://github.com/syscoin/pali-wallet.git
cd pali-wallet
nvm use
yarn install --frozen-lockfile
yarn dev:chrome
```

Depois carregue `build/chrome` pela página de desenvolvedor de extensões do navegador.

## Solicitações EVM

Use uma conta comum na Ethereum (1) ou na NEVM (57 ou 5700). Para enviar pela Ethereum Sepolia (11155111), adicione primeiro essa rede de teste pela lista de redes.

Contas ECDSA comuns não podem enviar transações por dapps em nenhuma das duas redes zkSYS. A assinatura com Frame para sites ainda não está disponível ao público. Na 5757, sites configurados podem solicitar assinaturas e transferências a contas Frame compatíveis pelos métodos padrão. Na 57057, não há assinador para sites.

Use `eth_sendTransaction` para uma transação, `personal_sign` para uma mensagem e `eth_signTypedData_v4` para dados estruturados. Confirme separadamente a autorização do token e a transferência pela ponte.

Nos testes em dispositivos móveis, a permissão de recebimento na NEVM (5700) só permite revisar e confirmar o endereço de destino. Ela não permite gastar fundos nem alterar a origem selecionada. Sem essa permissão, insira e confira manualmente o endereço de recebimento separado.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
