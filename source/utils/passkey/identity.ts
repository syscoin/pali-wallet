import { defaultAbiCoder } from '../ethersV6Compat.ts';
import { keccak256 } from '../ethersV6Compat.ts';
import { getSmartAccountAuthHash } from '../smartAccount/account.ts';

import type { PaliRecoveryTarget } from '../smartAccount/account.ts';

export { encodeRecoveryTargetExecution } from '../smartAccount/account.ts';
export type { PaliRecoveryTarget } from '../smartAccount/account.ts';

export const getPaliRecoveryTargetHash = (
  recovery: PaliRecoveryTarget
): string =>
  keccak256(
    defaultAbiCoder.encode(
      ['bytes32'],
      [getSmartAccountAuthHash(recovery.auth)]
    )
  );
