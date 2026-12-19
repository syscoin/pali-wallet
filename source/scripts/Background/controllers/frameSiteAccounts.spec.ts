import { fixture, network } from '../../../wallet/frameRpc.fixture';

import { approveFrameAddress, projectFrameAccount } from './frameSiteAccounts';
import type { DappGrant } from '../../../shared/dappTypes';

const owner = {
  address: '0x' + '31'.repeat(20),
  xpub: 'HD account',
  balances: { SYS: 3 },
};
const sender = '0x' + '47'.repeat(20);
function grantFor(chainId: number): DappGrant {
  return {
    accountId: 0,
    accountType: 'HDAccount' as DappGrant['accountType'],
    chain: 'ethereum' as DappGrant['chain'],
    chainId,
    date: 1,
    host: 'https://bridge.invalid',
  };
}
afterEach(() => jest.restoreAllMocks());

it.each([57, 5700, 5757] as const)(
  'only publishes the %d Frame address after separate consent for this grant',
  (chainId) => {
    fixture(chainId);
    const profile = network(chainId);
    const grant = grantFor(chainId);
    expect(projectFrameAccount(owner, grant, profile, 2)).toBeNull();
    approveFrameAddress(grant, profile, owner, 2, sender);
    expect(projectFrameAccount(owner, grant, profile, 2)).toEqual({
      address: sender,
      xpub: '',
      balances: {},
    });
    expect(projectFrameAccount(owner, { ...grant }, profile, 2)).toBeNull();
    expect(projectFrameAccount(owner, grant, profile, 3)).toBeNull();
    expect(
      projectFrameAccount(
        { ...owner, xpub: 'other account' },
        grant,
        profile,
        2
      )
    ).toBeNull();
    expect(
      projectFrameAccount({ ...owner, address: sender }, grant, profile, 2)
    ).toBeNull();
    const other = chainId === 5757 ? 57 : 5757;
    expect(projectFrameAccount(owner, grant, network(other), 2)).toBeNull();
    expect(projectFrameAccount(owner, grant, network(1), 2)).toBe(owner);
  }
);

it('keeps the base address on unregistered networks and never substitutes it for a Frame sender', () => {
  const grant = grantFor(57);
  const profile = network(57);
  expect(projectFrameAccount(owner, grant, profile, 1)).toBe(owner);
  expect(() => approveFrameAddress(grant, profile, owner, 1, sender)).toThrow();
  fixture(57);
  expect(() =>
    approveFrameAddress(grant, profile, owner, 1, owner.address)
  ).toThrow();
  expect(() =>
    approveFrameAddress(grant, profile, owner, 1, '0x' + '00'.repeat(20))
  ).toThrow();
  expect(() =>
    approveFrameAddress(
      { ...grant, host: 'http://bridge.invalid' },
      profile,
      owner,
      1,
      sender
    )
  ).toThrow();
  expect(projectFrameAccount(owner, grant, profile, 1)).toBeNull();
});
