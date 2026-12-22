import {
  AbiCoder,
  TypedDataEncoder,
  ZeroHash,
  concat,
  dataSlice,
  getAddress,
  getCreate2Address,
  hashMessage,
  hexlify,
  id,
  keccak256,
  sha256,
  toBeHex,
  toUtf8Bytes,
} from 'ethers';

import { readFrameWeb3Message } from '../shared/frameWeb3';

import { openWeb3FrameMessage } from './frameMessageService';
import { fixture, network, origin, challenge } from './frameRpc.fixture';
import { openFrameSite } from './frameSiteService';
import { guardianVerifier } from './guardianVerifier';
import { runShrincsPaymentJob } from './regtestShrincsPayment';

const coder = AbiCoder.defaultAbiCoder();
const marker = '0x' + '6492'.repeat(16);
const factory = getAddress('0x4e59b44847b379578588920ca78fbf26c0b4956c');
const tag = sha256(toUtf8Bytes('Syscoin/Frame/SHRINCS/AccountKey/v1'));
const siwe = (sender: string, chain: number) =>
  [
    'bridge.invalid wants you to sign in with your Ethereum account:',
    sender,
    '',
    'I accept the ZKSys Bridge Terms of Service: https://bridge.invalid/tos',
    '',
    'URI: ' + origin,
    'Version: 1',
    'Chain ID: ' + chain,
    'Nonce: abc123Xy',
    'Issued At: ' + new Date(Date.now() - 5000).toISOString(),
    'Expiration Time: ' + new Date(Date.now() + 240000).toISOString(),
  ].join('\n');
const sourceAccount = '0x' + 'cd'.repeat(20);
const recipient = (sender: string, chainId: number, genesis: string) =>
  TypedDataEncoder.getPayload(
    { name: 'zkSYS Bridge', version: '1', chainId },
    {
      BridgeRecipient: [
        { name: 'origin', type: 'string' },
        { name: 'sourceChainId', type: 'uint256' },
        { name: 'sourceAccount', type: 'address' },
        { name: 'destinationChainId', type: 'uint256' },
        { name: 'destinationGenesis', type: 'bytes32' },
        { name: 'recipient', type: 'address' },
        { name: 'challenge', type: 'bytes32' },
        { name: 'expiresAt', type: 'uint64' },
      ],
    },
    {
      origin,
      sourceChainId: chainId === 5700 ? 11155111 : 1,
      sourceAccount,
      destinationChainId: chainId,
      destinationGenesis: genesis,
      recipient: sender,
      challenge,
      expiresAt: Math.floor(Date.now() / 1000) + 240,
    }
  );

afterEach(() => jest.restoreAllMocks());
it.each([57, 5700, 5757] as const)(
  'uses the same account for SIWE before deployment and typed confirmation after rotation on %d',
  async (chainId) => {
    const { options, state, rotate, jobs, methods, genesis } = fixture(chainId);
    const connected = { ...options, network: network(chainId) };
    const sender = await (await openFrameSite(connected)).confirm();
    const owner = { ...connected, sender };
    const message = siwe(sender, chainId);
    const session = await openWeb3FrameMessage({
      ...owner,
      method: 'personal_sign',
      params: [hexlify(toUtf8Bytes(message)), sender],
    });
    expect(session.view.rows).toContainEqual({
      label: 'Sign-in message',
      value: message,
    });
    expect(jobs.some((j) => j.startsWith('sign'))).toBe(false);
    const result = await session.confirm();
    expect(dataSlice(result, -32 + (result.length - 2) / 2)).toBe(marker);
    const [deploy, data, inner] = coder.decode(
      ['address', 'bytes', 'bytes'],
      dataSlice(result, 0, (result.length - 2) / 2 - 32)
    );
    expect(deploy).toBe(factory);
    expect(dataSlice(data, 0, 32)).toBe(ZeroHash);
    expect(
      getCreate2Address(factory, ZeroHash, keccak256(dataSlice(data, 32)))
    ).toBe(getAddress(sender));
    async function verify(proof: string, epoch: number, digest: string) {
      expect(proof).toHaveLength(2 + 5857 * 2);
      const payment = dataSlice(proof, 0, 32),
        credential = dataSlice(proof, 32, 80);
      expect(sha256(credential)).not.toBe(payment);
      const commitment = sha256(
        concat([
          tag,
          tag,
          toBeHex(chainId, 32),
          toBeHex(epoch, 8),
          sha256(credential),
          payment,
        ])
      );
      const signingHash = keccak256(
        coder.encode(
          ['bytes32', 'uint256', 'address', 'uint64', 'bytes32'],
          [
            id('Syscoin/Frame/SHRINCS/Message/v1'),
            chainId,
            sender,
            epoch,
            digest,
          ]
        )
      );
      expect(
        await guardianVerifier(runShrincsPaymentJob, () => undefined)(
          signingHash,
          dataSlice(proof, 32)
        )
      ).toBe(true);
      return commitment;
    }
    expect(await verify(inner, 0, hashMessage(message))).toBe(
      dataSlice(data, (data.length - 2) / 2 - 32)
    );
    await expect(session.confirm()).rejects.toThrow(/already/);
    await rotate();
    const typed = recipient(sender, chainId, genesis);
    const target = await openWeb3FrameMessage({
      ...owner,
      method: 'eth_signTypedData_v4',
      params: [sender, JSON.stringify(typed)],
    });
    expect(target.view.rows).toContainEqual({
      label: 'Frame account',
      value: sender,
    });
    expect(target.view.rows).toContainEqual({
      label: 'Sending account',
      value: sourceAccount,
    });
    expect(target.view.rows).toContainEqual({
      label: 'Destination genesis',
      value: genesis,
    });
    const signature = await target.confirm();
    expect(dataSlice(inner, 32, 80)).not.toBe(dataSlice(signature, 32, 80));
    const digest = TypedDataEncoder.hash(
      typed.domain,
      { BridgeRecipient: typed.types.BridgeRecipient },
      typed.message
    );
    expect(await verify(signature, 1, digest)).toBe(state.commitment);
    expect(jobs.filter((j) => j.startsWith('sign'))).toEqual([
      'signRegtestShrincsPayment',
      'signRegtestShrincsPayment',
    ]);
    expect(methods).not.toContain('eth_sendRawTransaction');
    expect(options.onBroadcast).not.toHaveBeenCalled();
  },
  30000
);
it('binds the displayed domain, chain, recipient, nonce and expiry before approval', () => {
  const sender = '0x' + 'ab'.repeat(20);
  const genesis = id('nevm');
  const message = siwe(sender, 57);
  const personal = (m: string) =>
    readFrameWeb3Message(
      'personal_sign',
      [m, sender],
      57,
      origin,
      sender,
      genesis
    );
  expect(personal(message).purpose).toBe('siwe');
  for (const m of [
    message.replace('bridge.invalid', 'other.invalid'),
    message.replace('URI: ' + origin, 'URI: https://other.invalid'),
    siwe(sender, 5757),
    siwe('0x' + 'bc'.repeat(20), 57),
    message.replace('abc123Xy', 'a'),
    message.replace(
      /Expiration Time: .*/,
      'Expiration Time: 2020-01-01T00:00:00Z'
    ),
    'just a message',
  ])
    expect(() => personal(m)).toThrow();
  const data = recipient(sender, 57, genesis);
  const typed = (p: unknown) =>
    readFrameWeb3Message(
      'eth_signTypedData_v4',
      [sender, JSON.stringify(p)],
      57,
      origin,
      sender,
      genesis
    );
  expect(typed(data).purpose).toBe('recipient');
  for (const m of [
    { origin: 'https://other.invalid' },
    { challenge: ZeroHash },
    { expiresAt: 1 },
    { extra: true },
    { sourceChainId: '11155111' },
    { sourceAccount: '0x' + '00'.repeat(20) },
    { destinationChainId: 5757 },
    { destinationGenesis: id('wrong') },
    { recipient: '0x' + '00'.repeat(20) },
  ])
    expect(() =>
      typed({ ...data, message: { ...data.message, ...m } })
    ).toThrow();
  expect(() => typed(recipient(sender, 5757, genesis))).toThrow();
  expect(() => typed({ ...data, primaryType: 'Permit' })).toThrow();
});
it('drops the pending review without signing if the controlling key changed', async () => {
  const { options, rotate, jobs } = fixture(57);
  const connected = { ...options, network: network(57) };
  const sender = await (await openFrameSite(connected)).confirm();
  const session = await openWeb3FrameMessage({
    ...connected,
    sender,
    method: 'personal_sign',
    params: [siwe(sender, 57), sender],
  });
  await rotate();
  await expect(session.confirm()).rejects.toThrow(/changed/);
  expect(jobs.some((j) => j.startsWith('sign'))).toBe(false);
});
