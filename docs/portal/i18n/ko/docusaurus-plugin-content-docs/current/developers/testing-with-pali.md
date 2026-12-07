---
title: Pali로 테스트하기
---

수동 integration testing에는 Syscoin test dapp을 사용하고, application logic에는 자체 automated test를 사용하세요.

## Hosted test dapp

Syscoin test dapp은 다음 위치에 hosted되어 있습니다.

```text
https://syscoin-test-dapp.vercel.app/
```

여기에는 `wallet_prepareSmartAccount`, `wallet_sendCalls`, ERC-20 allowance batch generation, 일반적인 wallet request가 포함되어 있습니다.

## Local test dapp

공개되지 않은 변경 사항을 테스트해야 하는 경우:

```bash
git clone https://github.com/syscoin/test-dapp.git
cd test-dapp
yarn install
yarn start
```

## Local Pali extension

```bash
git clone https://github.com/syscoin/pali-wallet.git
cd pali_wallet
yarn install
yarn dev:chrome
```

그런 다음 browser extension developer page를 통해 `build/chrome`을 로드하세요.

## 스마트 계정 테스트

1. 기본 provider selector를 통해 Pali에 연결합니다.
2. 스마트 계정을 만들거나 기존 계정을 복구하세요.
3. 테스트에 필요하면 계정을 배포하고 자금을 넣으세요.
4. ERC-20 approve와 `transferFrom` batch를 만듭니다.
5. `wallet_sendCalls`로 batch를 전송합니다.
6. 디코딩된 호출을 확인한 뒤 Pali에서 전체 배치를 한 번에 승인하세요.
