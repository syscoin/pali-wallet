---
title: Pali로 테스트하기
---

수동 integration testing에는 Syscoin test dapp을 사용하고, application logic에는 자체 automated test를 사용하세요.

## Hosted test dapp

Syscoin test dapp은 다음 위치에 hosted되어 있습니다.

```text
https://syscoin-test-dapp.vercel.app/
```

## 로컬 테스트 dapp

각 저장소의 `.nvmrc`에 지정된 Node.js 버전과 Yarn 1.22.22를 사용하세요. 다음 예시에서는 nvm을 사용합니다. 테스트 dapp에 필요한 설치 스크립트를 실행하려면 `yarn setup`을 사용하세요.

```bash
git clone https://github.com/syscoin/test-dapp.git
cd test-dapp
nvm use
yarn setup
yarn start
```

서버를 실행한 상태로 `http://localhost:9011`을 여세요.

## 로컬 Pali 확장 프로그램

별도의 터미널에서 다음 명령을 실행하세요.

```bash
git clone https://github.com/syscoin/pali-wallet.git
cd pali-wallet
nvm use
yarn install --frozen-lockfile
yarn dev:chrome
```

그런 다음 브라우저의 확장 프로그램 개발자 페이지에서 `build/chrome`을 로드하세요.

## EVM 요청

Ethereum(1) 또는 NEVM(57 또는 5700)에서는 일반 계정을 사용하세요. Ethereum Sepolia(11155111)에서 보내려면 먼저 네트워크 목록에서 이 테스트넷을 추가하세요.

두 zkSYS 네트워크 모두 일반 ECDSA 계정으로는 dapp을 통해 트랜잭션을 보낼 수 없습니다. 사이트용 Frame 서명 기능은 아직 일반에 공개되지 않았습니다. 5757에서는 설정을 마친 사이트가 지원되는 Frame 계정에 표준 메서드로 서명과 전송을 요청할 수 있습니다. 57057에는 사이트용 서명 기능이 없습니다.

단일 트랜잭션에는 `eth_sendTransaction`, 메시지에는 `personal_sign`, 구조화된 데이터에는 `eth_signTypedData_v4`를 사용하세요. 토큰 사용 승인과 브리지를 통한 전송은 각각 확인해야 합니다.

모바일 테스트에서 NEVM(5700) 수신 권한은 수신 주소를 검토하고 확인하는 데만 사용됩니다. 자금을 쓰거나 선택한 출금 계정을 변경할 수 없습니다. 이 권한이 없으면 별도의 수신 주소를 직접 입력하고 확인하세요.

[Frame과 가디언 알림](../users/frames-and-guardians.md)
