declare module 'syscointx-js' {
  interface SyscoinMint {
    allocation: unknown[];
    ethtxid: Uint8Array;
    blockhash: Uint8Array;
    txpos: number;
    txparentnodes: Uint8Array;
    txpath: Uint8Array;
    receiptpos: number;
    receiptparentnodes: Uint8Array;
    txroot: Uint8Array;
    receiptroot: Uint8Array;
  }
  export function getSyscoinTxType(version: number): string;
  export const utils: {
    isPoDATx(version: number): boolean;
  };
  export const bufferUtils: {
    deserializeMintSyscoin(payload: Uint8Array): SyscoinMint;
    serializeMintSyscoin(mint: SyscoinMint): Uint8Array;
    deserializeAssetAllocations(payload: Uint8Array): unknown[];
    serializeAssetAllocations(allocations: unknown[]): Uint8Array;
    deserializeAllocationBurn(payload: Uint8Array): {
      allocation: unknown[];
      ethaddress: Uint8Array;
    };
    serializeAllocationBurn(burn: { ethaddress: Uint8Array }): Uint8Array;
  };
  export const coinSelect: {
    utils: {
      dustThreshold(output: { scriptPubKey: Uint8Array }): {
        toString(): string;
      };
    };
  };
}
