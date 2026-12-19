import { concat } from 'ethers';

import { ownerCommitment } from '../../scripts/shrincs-dev/payment-frame.mjs';
import { parseFrameMessage } from '../shared/frameMessage';

import { frameMessageDigest, openFrameMessage } from './frameMessageService';
import {
  origin,
  address,
  challenge,
  network,
  input,
  fixture,
} from './frameRpc.fixture';
import { guardianVerifier } from './guardianVerifier';
import { openNevmFrameReview } from './nevmFrameService';
import { runShrincsPaymentJob } from './regtestShrincsPayment';

afterEach(() => jest.restoreAllMocks());
it.each([57, 5700, 5757] as const)(
  'uses the destination HD key before deployment and after rotation on %d',
  async (chainId) => {
    const { options, genesis, methods, state, jobs, rotate } = fixture(chainId);
    const session = await openNevmFrameReview(options);
    expect(jobs).toEqual(['deriveRegtestShrincsPayment']);
    const result = await session.confirm();
    expect(session.view.rows).toContainEqual({
      label: 'Frame account',
      value: result.address,
    });
    expect(session.view.rows).toContainEqual({
      label: 'Signing key changes',
      value: '0 (original key)',
    });
    expect(result).toMatchObject({
      chainId,
      origin,
      genesis,
      challenge,
      rotation: '0',
      purpose: 'receive',
    });
    if (chainId === 5700)
      expect(session.view.rows).toContainEqual({
        label: 'Network',
        value: 'Tanenbaum NEVM · 5700',
      });
    expect(result.address).not.toEqual(address);
    expect(result.signature.length).toBe(2 + 5777 * 2);
    expect(result.signature.startsWith('0xff')).toBe(true);
    await expect(session.confirm()).rejects.toThrow(/already/);
    await rotate();
    const next = await openFrameMessage(options);
    expect(next.view.rows).toContainEqual({
      label: 'Signing key changes',
      value: '1',
    });
    const rotated = await next.confirm();
    expect(rotated.address).toBe(result.address);
    expect(rotated.rotation).toBe('1');
    expect(rotated.publicKey).not.toEqual(result.publicKey);
    expect(
      ownerCommitment(
        BigInt(chainId),
        BigInt(1),
        rotated.salt,
        rotated.publicKey
      )
    ).toBe(state.commitment);
    expect(jobs.filter((job) => job.startsWith('sign'))).toEqual([
      'signRegtestShrincsPayment',
      'signRegtestShrincsPayment',
    ]);
    expect(methods).not.toContain('eth_sendRawTransaction');
    expect(options.onBroadcast).not.toHaveBeenCalled();
  }
);
it.each([57, 5700, 5757] as const)(
  'signs the reviewed text on the selected network %d',
  async (chainId) => {
    const { options, genesis } = fixture(chainId);
    const params = [
      {
        ...input(chainId),
        purpose: 'message',
        message: 'Confirm my account with Example',
      },
    ];
    const session = await openFrameMessage({
      ...options,
      params,
      network: network(chainId),
    });
    expect(session.view.rows).toContainEqual({
      label: 'Message',
      value: params[0].message,
    });
    params[0].message = 'Updated note';
    const result = await session.confirm();
    expect(result).toMatchObject({
      message: 'Confirm my account with Example',
    });
    const parsed = parseFrameMessage(
      [{ ...params[0], message: 'Confirm my account with Example' }],
      network(chainId),
      origin
    );
    const digest = frameMessageDigest(parsed, origin, genesis, {
      address: result.address,
      rotation: BigInt(0),
      commitment: null,
    });
    expect(result.digest).toEqual(digest);
    expect(
      await guardianVerifier(runShrincsPaymentJob, () => undefined)(
        digest,
        concat([result.publicKey, result.signature])
      )
    ).toBe(true);
  }
);
it('separates Tanenbaum receipt requests from mainnet connections', () => {
  fixture(5700);
  for (const id of [1, 57, 5757]) {
    expect(() =>
      parseFrameMessage([input(5700)], network(id), origin)
    ).toThrow();
    expect(() =>
      parseFrameMessage([input(id)], network(5700), origin)
    ).toThrow();
  }
});
it('requires a fresh review if the owner changes or the page closes', async () => {
  const { options, jobs, rotate } = fixture(5757);
  const a = await openFrameMessage(options);
  await rotate();
  await expect(a.confirm()).rejects.toThrow(/owner changed/);
  const b = await openFrameMessage(options);
  b.close();
  await expect(b.confirm()).rejects.toThrow();
  const c = await openFrameMessage(options);
  options.checkDocument.mockRejectedValueOnce(Error('Site closed'));
  await expect(c.confirm()).rejects.toThrow('Site closed');
  expect(jobs.filter((job) => job.startsWith('sign'))).toHaveLength(0);
});
it('requires local registration and keeps a destination separate from ordinary site signing', () => {
  expect(() => parseFrameMessage([input(5757)], network(57), origin)).toThrow();
  fixture(5757);
  expect(() =>
    parseFrameMessage(
      [{ ...input(5757), purpose: 'message', message: 'Hello' }],
      network(57),
      origin
    )
  ).toThrow();
  expect(() =>
    parseFrameMessage([{ ...input(5757), expiresAt: 1 }], network(57), origin)
  ).toThrow();
});
