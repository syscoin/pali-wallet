import type { NativeWalletCatalogueSnapshot, NativeNetworkSelection } from './walletCatalogue.ts';
import type { NativeNetworkRegistration } from './networkContext.ts';
import type { UtxoNetwork } from '../core/utxoNetworks.ts';

export type NativeNetworkSelectionProof = Readonly<{
  sourceCatalogueRevision: number;
  target: NativeNetworkRegistration | UtxoNetwork;
  selection: NativeNetworkSelection;
  assertCurrent(): void;
}>;
export type NativeNetworkSelectionReceipt = NativeNetworkSelectionProof & Readonly<{
  sourceContextRevision: number;
  contextRevision: number;
  catalogueRevision: number;
}>;

/** UI requests contain no SDK records, private keys or arbitrary method names. */
export type NativeAccountRequest =
  | Readonly<{ kind: 'create'; label: string }>
  | Readonly<{ kind: 'refresh-payment'; id: string }>
  | Readonly<{ kind: 'create-legacy'; label: string }>
  | Readonly<{ kind: 'create-p2mr'; label: string }>
  | Readonly<{kind:'create-fresh-p2mr';label:string}>
  | Readonly<{ kind: 'create-smart'; label: string }>
  | Readonly<{ kind: 'import-ledger'; label: string }>
  | Readonly<{ kind: 'import-trezor'; label: string }>
  | Readonly<{ kind: 'select'; id: string }>
  | Readonly<{ kind: 'rename'; id: string; label: string }>
  | Readonly<{ kind: 'remove'; id: string }>;

export interface NativeAccountRuntime {
  /** Only private host-branded, precommit credential refusals can preserve browsing. */
  isAuthenticationRefusal(error: unknown): boolean;
  /** Synchronous admission excludes SDK authentication/signing before UI revocation. */
  reserve(request: NativeAccountRequest, expectedCatalogueRevision: number): {
    execute(assertCurrent: () => void): Promise<void>;
    cancel(): void;
  };
  supported(): boolean;
  supportsSmartAccounts?(): boolean;
  getSnapshot(): NativeWalletCatalogueSnapshot | null;
}

export interface NativeAccountView {
  getSnapshot(): NativeWalletCatalogueSnapshot | null;
  getContextRevision(): number;
  subscribe(listener: () => void): () => void;
  execute(request: NativeAccountRequest, contextRevision: number, catalogueRevision: number): Promise<void>;
  cancel(): void;
  issueReceivingAddress?(signal: AbortSignal): Promise<string>;
  getP2MRPaymentActive?(signal: AbortSignal, address?: string): Promise<boolean>;
  supportsSmartAccounts?(): boolean;
}

/** Verified registration conflicts are distinct from malformed or unavailable endpoints. */
export class NativeUtxoNetworkConflictError extends Error {
  readonly code = 'UTXO_NETWORK_CONFLICT';
  readonly networkType: 'testnet' | 'mainnet';
  readonly existingNetworkName: string;
  constructor(networkType: 'testnet' | 'mainnet', existingNetworkName: string) {
    super('UTXO_NETWORK_CONFLICT');
    this.name = 'NativeUtxoNetworkConflictError';
    this.networkType = networkType;
    this.existingNetworkName = existingNetworkName;
  }
}

export type NativeUtxoNetworkDraft = Readonly<{ endpoint: string; name: string; explorer: string }>;
export type NativeUtxoNetworkEditDraft = Readonly<Pick<NativeUtxoNetworkDraft, 'endpoint' | 'name'>>;
export type NativeUtxoNetworkChange =
  | Readonly<{ kind: 'edit-utxo-network'; id: string; draft: NativeUtxoNetworkEditDraft }>
  | Readonly<{ kind: 'remove-utxo-network'; id: string }>;
export type NativeUtxoNetworkApproval =
  | Readonly<{ kind: 'add-utxo-network' }>
  | Readonly<{ kind: 'edit-utxo-network' }>
  | Readonly<{ kind: 'remove-utxo-network' }>;

export type NativeNetworkRequest =
  | Readonly<{ kind: 'select-network'; id: string }>
  | Readonly<{ kind: 'save-network'; registration: import('./networkContext.ts').NativeNetworkRegistration;
    }>
  | NativeUtxoNetworkApproval
  | Readonly<{ kind: 'remove-network'; id: string }>;

/** Durable network selection consumed by the native network picker. */
export interface NativeNetworkRuntime {
  prepareUtxo?(draft: NativeUtxoNetworkDraft, expectedCatalogueRevision: number, signal: AbortSignal,
    assertCurrent: () => void): Promise<NativeUtxoNetworkApproval>;
  withUtxoChangeApproval?(request: NativeUtxoNetworkChange, expectedCatalogueRevision: number,
    signal: AbortSignal, assertCurrent: () => void, commit: (proof: NativeUtxoNetworkApproval) => Promise<void>): Promise<void>;
  reserve(id: string | NativeNetworkRequest, expectedCatalogueRevision: number): {
    execute(assertCurrent: () => void): Promise<NativeNetworkSelectionProof | null>;
    cancel(): void;
  };
  getSelectedId(): import('./networkContext.ts').EvmNetworkId | null;
}
