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

Na Ethereum (1) e na NEVM (57 ou 5700), um site conectado pode solicitar a uma conta comum que envie uma transação ou assine uma mensagem. Revise cada solicitação separadamente. Na zkSYS (5757 e 57057), a Pali recusa solicitações de dapps para assinar mensagens ou transações e para retransmitir transações já assinadas.

Use `eth_sendTransaction` para uma transação, `personal_sign` para uma mensagem e `eth_signTypedData_v4` para dados estruturados. Confirme separadamente a autorização do token e a transferência pela ponte.

[Frames e alertas de guardiões](../users/frames-and-guardians.md)
