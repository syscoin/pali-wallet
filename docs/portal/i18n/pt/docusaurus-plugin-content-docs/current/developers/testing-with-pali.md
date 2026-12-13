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

## Solicitações EVM

Esta versão rejeita solicitações de assinaturas, transações e lotes EVM feitas por dapps. Ao receber o erro `4200`, não repita a solicitação nem troque o método de assinatura.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
