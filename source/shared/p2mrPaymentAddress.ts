import { bech32m } from 'bech32';

export const p2mrPaymentNetwork = (network?: {
  chainId: number;
  slip44: number;
}) =>
  network?.chainId === 57 && network.slip44 === 57
    ? 'mainnet'
    : network?.chainId === 5700 && network.slip44 === 1
    ? 'testnet'
    : undefined;

export function usesP2MRPaymentSigner(
  type: string,
  account: { address: string; xpub?: string } | undefined,
  network: { chainId: number; kind?: string; slip44: number }
): boolean {
  const chain = p2mrPaymentNetwork(network);
  if (
    network.kind !== 'syscoin' ||
    !chain ||
    type !== 'Imported' ||
    !account?.address ||
    account.xpub !== account.address
  )
    return false;
  try {
    const { prefix, words } = bech32m.decode(account.address);
    return (
      prefix === (chain === 'mainnet' ? 'sys' : 'tsys') &&
      words[0] === 2 &&
      bech32m.fromWords(words.slice(1)).length === 32
    );
  } catch {
    return false;
  }
}
