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

A Pali recusa pedidos de dapps para assinar mensagens ou transações EVM e para enviar lotes de chamadas. Se receber o erro `4200`, não repita o pedido nem mude de método de assinatura.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
