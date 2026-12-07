---
title: Testes com a Pali
---

Use a dapp de teste da Syscoin para testes manuais de integração e seus próprios testes automatizados para a lógica da aplicação.

## Dapp de teste hospedada

A dapp de teste da Syscoin está hospedada em:

```text
https://syscoin-test-dapp.vercel.app/
```

Ela inclui `wallet_prepareSmartAccount`, `wallet_sendCalls`, geração de lote de allowance ERC-20 e solicitações comuns de carteira.

## Dapp de teste local

Se você precisa testar mudanças não publicadas:

```bash
git clone https://github.com/syscoin/test-dapp.git
cd test-dapp
yarn install
yarn start
```

## Extensão Pali local

```bash
git clone https://github.com/syscoin/pali-wallet.git
cd pali_wallet
yarn install
yarn dev:chrome
```

Depois carregue `build/chrome` pela página de desenvolvedor de extensões do navegador.

## Testes de contas inteligentes

1. Conecte a Pali pelo seletor de provider padrão.
2. Crie ou recupere uma conta inteligente.
3. Implante a conta e adicione saldo se o teste exigir.
4. Construa um lote ERC-20 approve mais `transferFrom`.
5. Envie o lote com `wallet_sendCalls`.
6. Confira as chamadas decodificadas e confirme o lote inteiro de uma só vez na Pali.
