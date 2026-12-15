import { Interface, getAddress } from 'ethers';

export const guardianToken = Object.freeze({
  address: getAddress('0x6ebb170f69d886916d9ee9e585ce39e626cbc35d'),
  symbol: 'zkSYS',
  decimals: 18,
});

export const guardianErc20 = new Interface([
  'function transfer(address,uint256)',
  'function balanceOf(address) view returns (uint256)',
]);

export function decodeGuardianTransfer(data) {
  const args = guardianErc20.decodeFunctionData('transfer', data);
  if (guardianErc20.encodeFunctionData('transfer', args) !== data)
    throw Error('Guardian requires an exact token transfer');
  return args;
}

export class GuardianTokenShortfall extends Error {}
