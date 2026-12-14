import type { guardianHdAccess } from './guardianHd.mjs';
import type { RunSentryCrypto } from './sentryCryptoJobs';

export type GuardianHdOptions = {
  accounts: ReadonlyArray<{ address: string; index: number; label: string }>;
  crypto: Crypto;
  current(): void;
  index: number;
  phrase: string;
  run: RunSentryCrypto;
  slotsFor?: ReturnType<typeof import('./guardianOrigin').guardianHdSlots>;
};
export type GuardianAccess = Awaited<ReturnType<typeof guardianHdAccess>>;
