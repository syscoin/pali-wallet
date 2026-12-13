---
title: Pali로 테스트하기
---

수동 integration testing에는 Syscoin test dapp을 사용하고, application logic에는 자체 automated test를 사용하세요.

## Hosted test dapp

Syscoin test dapp은 다음 위치에 hosted되어 있습니다.

```text
https://syscoin-test-dapp.vercel.app/
```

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

## EVM 요청

Pali는 dapp의 EVM 메시지 또는 트랜잭션 서명 요청과 일괄 호출 전송 요청을 거부합니다. 오류 `4200`이 발생하면 재시도하거나 서명 방식을 바꾸지 마세요.

[Frame과 가디언 알림](../users/frames-and-guardians.md)
