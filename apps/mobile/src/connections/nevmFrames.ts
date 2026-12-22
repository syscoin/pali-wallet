import type { NevmFrameReview } from '../../../../source/wallet/nevmFrameService.ts';
import type { createDappSigningApproval } from '../../../../source/wallet/dappSigningApproval.ts';
import type { NativePrivateAuthentication } from '../custody/privateAuthentication.ts';

export const NEVM_FRAME_METHODS = ['pali_getFrameAccount', 'pali_sendFrameTransaction'] as const;
type BridgeMethod = typeof NEVM_FRAME_METHODS[number];
type FrameSigning = 'personal_sign' | 'eth_signTypedData_v4';
export type NevmFrameMethod = BridgeMethod | FrameSigning | 'eth_sendTransaction' | 'eth_requestAccounts';

export type NevmFrameRequest =
  | Readonly<{ method: BridgeMethod; params: unknown[] }>
  | Readonly<{ method: FrameSigning; sender: string; params: unknown[] }>
  | Readonly<{ method: 'eth_sendTransaction'; sender: string; params: unknown[] }>;
export type NativeFrameApproval = Readonly<{
  view: NevmFrameReview;
  confirm(): Promise<unknown>;
  close(): void;
}>;

/** The HD index stays local. A registered chain can expose a reviewed Frame sender. */
export type NativeFrameHost = Readonly<{
  supportsBridge: boolean;
  supportsMessages: boolean;
  available(origin: string, method?: NevmFrameMethod): boolean;
  prepare(input: Readonly<{
    request: NevmFrameRequest | Readonly<{method:'eth_requestAccounts'; params: []}>;
    origin: string;
    accountId: string;
    networkId: string;
    approval: ReturnType<typeof createDappSigningApproval>;
    authentication: NativePrivateAuthentication;
    checkDocument(): Promise<void>;
    onBroadcast(hash: string): void;
  }>): Promise<NativeFrameApproval>;
}>;
