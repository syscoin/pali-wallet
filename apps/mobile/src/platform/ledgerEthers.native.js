// Preserve the mapper's ethers.Transaction access without loading providers or wallets.
import { Transaction } from 'ethers/transaction';

export const ethers = { Transaction };
export { TypedDataEncoder } from 'ethers/hash';
export { decodeRlp, encodeRlp, getBytes } from 'ethers/utils';
