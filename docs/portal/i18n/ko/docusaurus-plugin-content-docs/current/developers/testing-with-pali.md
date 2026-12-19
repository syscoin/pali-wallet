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

Ethereum(1)과 NEVM(57 또는 5700)에서는 연결된 사이트가 일반 계정에 트랜잭션 전송이나 메시지 서명을 요청할 수 있습니다. 각 요청을 개별적으로 검토하세요. zkSYS(5757 및 57057)에서는 Pali가 dapp의 메시지 및 트랜잭션 서명 요청과 서명된 트랜잭션의 중계 요청을 거부합니다.

단일 트랜잭션에는 `eth_sendTransaction`, 메시지에는 `personal_sign`, 구조화된 데이터에는 `eth_signTypedData_v4`를 사용하세요. 토큰 사용 승인과 브리지를 통한 전송은 각각 확인해야 합니다.

[Frame과 가디언 알림](../users/frames-and-guardians.md)
