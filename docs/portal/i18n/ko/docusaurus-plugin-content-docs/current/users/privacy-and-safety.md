---
title: 개인정보 및 안전
---

Pali는 명시적인 사용자 작업 없이 dapp이 알 수 있는 정보를 최소화하도록 설계되었습니다.

## Pali가 노출하지 않는 것

Pali는 seed phrase, private key, passkey private material, wallet password 또는 제한 없는 account list를 web page에 노출하지 않습니다.

## dapp이 요청할 수 있는 것

dapp은 public account address, provider state, network state, signature, transaction approval, PSBT signing, asset watch approval, chain switching, smart account creation, batch execution을 요청할 수 있습니다.

## 연결 안전

신뢰하는 dapp에만 연결하세요. 연결된 dapp은 해당 origin에 대해 승인한 계정을 볼 수 있고 향후 action을 요청할 수 있습니다. wallet에서 site access를 revoke할 수 있습니다.

## 공개 blockchain data

Blockchain activity는 공개됩니다. address, transaction history, token approval, UTXO activity, smart account deployment, Pali smart account activity가 explorer와 indexer에 표시될 수 있습니다.

## 네트워크 서비스 제공자

선택한 RPC 및 Blockbook 제공자는 작업에 필요한 계정 주소와 트랜잭션 조회 또는 전송을 받습니다. UTXO 계정 조회에는 확장 공개 키(xpub)가 포함될 수 있습니다. 토큰 검색, 탐색기, 가격, 네트워크 검색 및 하드웨어 지원 서비스에도 작업에 따라 요청이 전달됩니다. 이러한 서비스는 IP 주소와 요청 시각도 볼 수 있습니다. 연결된 dapp은 사용자가 승인한 공개 계정과 허용한 서명을 받습니다.

## 스마트 계정 개인정보

스마트 계정 모듈과 실행은 온체인에서 공개됩니다. dapp이 ECDSA 소유자나 복구 모듈 설치를 요청하면 승인하기 전에 소유자 주소와 복구 설정을 확인하세요.
