---
title: EIP-5792
---

NEVM(57), Tanenbaum(5700), zkSYS(5757)에서 네트워크 프로필이 활성화되어 있으면 연결된 Frame 계정으로 여러 호출을 실행 순서대로 묶어 하나의 트랜잭션으로 검토할 수 있습니다. 매번 선택한 계정의 지원 기능을 확인하세요. 일반 계정이거나 Frame 프로필이 없으면 배치를 제출할 수 없습니다.

```js
async function sendBatch(account, calls, id) {
  const rpc = (method, params) => window.ethereum.request({ method, params });
  const chainId = await rpc('eth_chainId', []);
  const caps = await rpc('wallet_getCapabilities', [account, [chainId]]);
  if (caps[chainId]?.atomic?.status !== 'supported') {
    throw new Error('Atomic calls unavailable');
  }
  return rpc('wallet_sendCalls', [{
    version: '2.0.0', from: account, chainId, id, atomicRequired: true, calls,
  }]);
}
```

대상 주소를 명시한 호출을 1~8개 지정하세요. 전체 호출 데이터는 최대 24 KiB입니다. 가스 한도에 따라 허용되는 호출 수가 줄어들 수 있습니다. 각 호출에는 `to`, `data`, `value`를 지정할 수 있습니다. 수수료, 배포 및 키 교체는 Pali가 처리합니다. 등록된 NEVM 브리지 작업에는 전용 절차를 사용하세요.

## 호출 반환값

원래 토큰 호출을 Pali에 보내세요. 네이티브 통화의 `value`가 0인 다음 호출에 대해 Pali는 Frame 계정의 `executeChecked`를 내부적으로 사용합니다. 토큰 계약을 호출하는 주체는 여전히 해당 계정입니다.

- `transfer(address,uint256)` 및 Permit2에 권한을 부여하거나 취소하는 토큰의 `approve` 호출
- 같은 토큰에서 `approve(spender, n)` → `spender` 호출 → `approve(spender, 0)`이 연속으로 실행될 때 양쪽의 승인 호출(`n > 0`)

그 외의 단독 승인과 `transferFrom`은 ERC-721과 선택자가 같아서 자동으로 확인하지 않습니다. 검사 대상 호출은 ABI 형식의 `true`를 정확히 32바이트로 반환해야 합니다. 호출이 리버트되거나 검사 대상 호출이 `false`, 빈 값 또는 잘못된 형식의 데이터를 반환하면 앱의 모든 호출이 취소되고 이전 승인 한도가 복원됩니다. 수수료 부과와 키 교체는 유지될 수 있습니다.

## Permit2와 Universal Router

새 승인이 필요한 스왑에는 다음 다섯 호출을 연속으로 지정하세요.

토큰에서 Permit2 승인 → Permit2에서 라우터 승인 → 스왑 → Permit2에서 라우터 승인 취소 → 토큰 승인 한도를 0으로 설정

두 승인 한도는 정확한 입력 수량과 일치해야 합니다. 별도의 허가 서명은 필요 없습니다. Pali는 입력 수량을 고정하고 최소 수령량을 양수로 지정하며 호출 계정을 수취인으로 설정한 V2 또는 V3 필수 명령 하나만 허용합니다. 스왑 기한과 Permit2 만료 시각이 모두 현재 블록 시각에서 30분 이내인지 확인하세요. 만료 시각은 스왑 기한 이상이거나 실행 블록 시각을 뜻하는 `0`이어야 합니다. 라우터가 내부 오류를 숨길 수 있으므로 컨트랙트 주소와 남은 승인 한도를 확인하세요.

## 상태

새 16진수 ID를 지정하고 제출 전에 저장하세요. 버전 2는 `{ id }`를 반환합니다. 동일한 출처, 계정, 네트워크에서 `wallet_getCallsStatus`를 `params: [id]`로 주기적으로 호출하세요. 상태 `100`은 대기 중, `200`은 블록에 포함되어 실행 성공, `500`은 애플리케이션 호출 그룹 전체가 되돌려졌음을 뜻합니다. 최종 확정 전에는 블록 포함 여부가 달라질 수 있습니다. 응답을 받지 못했거나 ID 중복 오류 `5720`이 발생하면 추가 서명을 요청하기 전에 상태를 확인하세요. 상태 조회 시 트랜잭션이 다시 전파되지 않습니다.

상태 기록이 사라진 뒤에도 같은 사이트와 발신자는 이 설치 환경에서 해당 ID를 재사용할 수 없습니다. `400`은 이 기기에서 서명한 다른 Frame 트랜잭션이 같은 논스를 사용했다는 뜻입니다. Pali는 RPC를 통해 최대 8개의 대체 후보와 확정 여부를 확인합니다. 정보가 부족하거나 다른 기기에서 대체한 경우 상태가 `100`으로 유지될 수 있습니다. 다시 서명하기 전에 계정 내역을 확인하세요.

대체 거래의 영수증이 나중에 사라져도 정식 블록에 포함된 것이 확인되면 상태는 `400`으로 유지됩니다. 블록을 찾을 수 없거나 저장된 기록과 일치하지 않으면 상태 확인에 실패합니다.

Frame은 요청한 호출이 모두 롤백되면 `500`을 반환합니다. [ERC-5792](https://eips.ethereum.org/EIPS/eip-5792)는 가스 요금만 예외로 명시합니다. 이 네트워크에서는 호출 전에 논스가 증가하고 소유자 키가 교체됩니다. 계정의 최초 배포도 유지됩니다. 키가 교체되면 미사용 ERC-1271 서명은 무효가 됩니다. 기존 토큰 사용 승인은 별도로 확인하세요.

[Frame과 가디언 알림](../users/frames-and-guardians.md)
