import * as guardian from '../shared/guardianNetworkConfig';

import { openWeb3FrameMessage } from './frameMessageService';
import { fixture, network, origin } from './frameRpc.fixture';
import { openFrameSite } from './frameSiteService';

afterEach(() => jest.restoreAllMocks());

async function login(chainId: 57 | 5700 | 5757) {
  const f = fixture(chainId);
  const sender = await (await openFrameSite(f.options)).confirm();
  const text = [
    'bridge.invalid wants you to sign in with your Ethereum account:',
    sender,
    '',
    'Sync history.',
    '',
    'URI: ' + origin,
    'Version: 1',
    'Chain ID: ' + chainId,
    'Nonce: ABCDEFGH1234',
    'Issued At: ' + new Date().toISOString(),
  ].join('\n');
  const args = {
    ...f.options,
    method: 'personal_sign',
    params: [text, sender],
    sender,
  };
  return { ...f, args };
}

it.each([57, 5700, 5757] as const)(
  'does not issue a single-key login after protection is enabled on %d',
  async (chainId) => {
    const { args, rotate, state, jobs } = await login(chainId);
    await rotate();
    const session = await openWeb3FrameMessage(args);
    state.approved = true;
    await expect(session.confirm()).rejects.toThrow();
    await expect(openWeb3FrameMessage(args)).rejects.toThrow();
    expect(jobs.filter((job) => job.startsWith('sign'))).toHaveLength(0);
  },
  30000
);

it.each([57, 5700, 5757] as const)(
  'requires a fresh review if the owner changes or the page closes on %d',
  async (chainId) => {
    const { args, jobs, rotate } = await login(chainId);
    const a = await openWeb3FrameMessage(args);
    await rotate();
    await expect(a.confirm()).rejects.toThrow(/owner changed/);
    const b = await openWeb3FrameMessage(args);
    b.close();
    await expect(b.confirm()).rejects.toThrow();
    const c = await openWeb3FrameMessage(args);
    args.checkDocument.mockRejectedValueOnce(Error('Site closed'));
    await expect(c.confirm()).rejects.toThrow('Site closed');
    expect(jobs.filter((job) => job.startsWith('sign'))).toHaveLength(0);
  },
  30000
);

it('requires the selected account, registered destination and a standard signer request', async () => {
  const { args, jobs } = await login(5757);
  for (const patch of [
    { method: 'pali_signFrameMessage' },
    { sender: undefined },
    { sender: args.address },
    { network: network(57) },
    { network: network(5700) },
    { network: network(57057) },
    { params: ['plain text', args.sender] },
    { origin: 'https://other.invalid' },
  ])
    await expect(openWeb3FrameMessage({ ...args, ...patch })).rejects.toThrow();
  jest.spyOn(guardian, 'guardianNetworkConfig').mockReturnValue(undefined);
  await expect(openWeb3FrameMessage(args)).rejects.toThrow();
  expect(jobs.filter((job) => job.startsWith('sign'))).toHaveLength(0);
});
