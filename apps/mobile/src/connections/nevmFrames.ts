import type { CallsBundleStatus } from '../../../../source/wallet/dappCallsBundles.ts';
import type { NativeNetworkRegistration } from '../custody/networkContext.ts';
import type { NevmFrameReview } from '../../../../source/wallet/nevmFrameService.ts';
import type { createDappSigningApproval } from '../../../../source/wallet/dappSigningApproval.ts';
import type { NativePrivateAuthentication } from '../custody/privateAuthentication.ts';

type FramePayment = 'eth_sendTransaction' | 'wallet_sendCalls';
type FrameSigning = 'personal_sign' | 'eth_signTypedData_v4';
export type NevmFrameMethod = FrameSigning | FramePayment | 'eth_requestAccounts';

export type NevmFrameRequest =
  | Readonly<{ method: FrameSigning; sender: string; params: unknown[] }>
  | Readonly<{ method: FramePayment; sender: string; params: unknown[] }>;
export type NativeFrameApproval = Readonly<{
  view: NevmFrameReview;
  confirm(): Promise<unknown>;
  close(): void;
}>;

export type NativeFrameRead = Readonly<{
  origin: string;
  sender: string;
  networkId: string;
  accountId: string;
  check(): void;
}>;

/** The HD index stays local. A registered chain can expose a reviewed Frame sender. */
export type NativeFrameHost = Readonly<{
  supportsMessages: boolean;
  batchEligible?(input: NativeFrameRead): Promise<boolean>;
  readBatchStatus?(input: NativeFrameRead & Readonly<{ id: string }>): Promise<CallsBundleStatus | undefined>;
  /** Only locally installed receiving profiles may be offered during pairing. */
  receiverNetworks?(origin: string): readonly NativeNetworkRegistration[];
  available(origin: string, method?: NevmFrameMethod, receiverNetworkId?: string): boolean;
  prepare(input: Readonly<{
    request: NevmFrameRequest | Readonly<{method:'eth_requestAccounts'; params: []}>;
    origin: string;
    accountId: string;
    networkId: string;
    receiverNetworkId?: string;
    approval: ReturnType<typeof createDappSigningApproval>;
    authentication: NativePrivateAuthentication;
    checkDocument(): Promise<void>;
    onBroadcast(hash: string): void;
  }>): Promise<NativeFrameApproval>;
}>;

export const RECEIVER_METHODS = ['eth_signTypedData_v4', 'eth_accounts', 'eth_requestAccounts', 'eth_chainId', 'net_version'];

export function isFrameReceiverRoute(source: number, destination: number): boolean {
  return source !== destination && (destination === 5700
    ? source === 11155111 || source === 57057
    : (destination === 57 || destination === 5757) && [1, 57, 5757].includes(source));
}
