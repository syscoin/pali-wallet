import { frameMessageMethod } from '../../../../source/shared/frameMessage.ts';
import type { NevmFrameReview } from '../../../../source/wallet/nevmFrameService.ts';
import type { createDappSigningApproval } from '../../../../source/wallet/dappSigningApproval.ts';
import type { NativePrivateAuthentication } from '../custody/privateAuthentication.ts';

export const NEVM_FRAME_METHODS = ['pali_getFrameAccount', 'pali_sendFrameTransaction'] as const;
export type NevmFrameMethod = typeof NEVM_FRAME_METHODS[number] | typeof frameMessageMethod;

export type NevmFrameRequest = Readonly<{ method: NevmFrameMethod; params: unknown[] }>;
export type NativeFrameApproval = Readonly<{
  view: NevmFrameReview;
  confirm(): Promise<unknown>;
  close(): void;
}>;

/** Session grants expose the HD account only. Each Frame disclosure needs its own consent. */
export type NativeFrameHost = Readonly<{
  supportsBridge: boolean;
  supportsMessages: boolean;
  available(origin: string, method?: NevmFrameMethod): boolean;
  prepare(input: Readonly<{
    request: NevmFrameRequest;
    origin: string;
    accountId: string;
    networkId: string;
    approval: ReturnType<typeof createDappSigningApproval>;
    authentication: NativePrivateAuthentication;
    checkDocument(): Promise<void>;
    onBroadcast(hash: string): void;
  }>): Promise<NativeFrameApproval>;
}>;
