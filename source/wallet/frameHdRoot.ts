import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { mnemonicToSeedSync } from 'bip39';
import { HDNodeWallet, getAddress } from 'ethers';

export const zksysHdScope = 'Pali/zkSYS/Frame/v1';

export function zksysHdRoot(seed: Uint8Array, index: number) {
  return hkdf(sha256, seed, zksysHdScope, 'account/60/5757/' + index, 48);
}

export function frameHdRoot(
  phrase: string,
  index: number,
  address: string,
  chainId: number,
  genesis: string
) {
  if (
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= 0x80000000 ||
    !phrase.trim()
  )
    throw Error('Select a software HD wallet.');
  const seed = mnemonicToSeedSync(phrase);
  try {
    // The EVM account identifies the selected HD index only. An address from
    // another wallet must never choose which owner can answer the request.
    const account = HDNodeWallet.fromSeed(seed)
      .derivePath("m/44'/60'/0'/0")
      .deriveChild(index);
    if (account.address !== getAddress(address))
      throw Error('Wallet account changed.');
    if (chainId === 5757) return zksysHdRoot(seed, index);
    if (chainId !== 57 && chainId !== 5700)
      throw Error('Unknown Frame network.');
    return hkdf(
      sha256,
      seed,
      'Pali/NEVM/Frame/v1',
      'account/60/' + chainId + '/' + genesis.toLowerCase() + '/' + index,
      48
    );
  } finally {
    seed.fill(0);
  }
}
