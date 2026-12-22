/** @jest-environment jsdom */
import { act, renderHook, waitFor } from '@testing-library/react';

import { UnverifiedFrameInclusion } from './frameReceiptStatus.mjs';
import {
  lookupPrivateWalletFrame,
  retryPrivateWalletFrame,
} from './privateFrameSigning';
import { pairNativeFrameNode } from './privateNativeFrameProfile';
import { reviewPrivateFrameReplacement } from './privateNativeFrameProfile';
import type { PrivateReceiptRef } from './privateReceiptJournal';
import { usePrivateZksysProfile } from './usePrivateZksysProfile';

const mockAddress = '0x' + '11'.repeat(20);
const mockGenesis = '0x' + '22'.repeat(32);
const mockBackup = '33'.repeat(108);
jest.mock('./privateFrameSigning', () => ({
  privateWalletFrameAddress: async () => mockAddress,
  lookupPrivateWalletFrame: jest.fn(),
  retryPrivateWalletFrame: jest.fn(),
}));
jest.mock('./privateNativeFrameProfile', () => ({
  privateFrameGenesis: (manifest: string) =>
    manifest === 'frames' ? mockGenesis : undefined,
  reviewPrivateFrameReplacement: jest.fn(),
  pairNativeFrameNode: jest.fn(),
}));
jest.mock('./privateZksysProfile', () => ({
  unlockPrivateProfile: async () => ({ backup: mockBackup, close: jest.fn() }),
  usesPrivateWalletManifest: () => false,
}));
jest.mock('./ordinaryZksysProfile', () => ({ usesOrdinaryNode: () => false }));

test.each(['speed-up', 'cancel'] as const)(
  'requires explicit %s approval for the selected pending frame',
  async (kind) => {
    const earlierId = '0x' + 'aa'.repeat(32);
    const signed: PrivateReceiptRef = {
      id: '0x' + '44'.repeat(32),
      genesis: mockGenesis,
      encryptedFrame: '0x' + '55'.repeat(40),
      frame: {
        sender: mockAddress,
        currentOwner: '0x' + '66'.repeat(32),
        replaces: [earlierId],
        signingHash: '0x' + '77'.repeat(32),
        successor: '0x' + '88'.repeat(32),
        deployment: false,
        maxFee: '100',
        rotation: 2,
        nonce: '2',
      },
    };
    const earlier = {
      ...signed,
      id: earlierId,
      frame: { ...signed.frame!, replaces: undefined },
    };
    const sealed = { ...signed, sealed: true as const };
    let latest: PrivateReceiptRef = sealed;
    const storage = {
      legacy: jest.fn(),
      list: async () => [earlier, latest],
      read: async () => mockBackup,
      save: jest.fn(),
      coordinate: jest.fn(),
      pendingFrame: jest.fn(),
      guardianVault: jest.fn(),
      settled: jest.fn(),
      signed: jest.fn(),
    };
    const ports = async () => ({ crypto, fetch: jest.fn(), run: jest.fn() });
    const subscribeLock = () => jest.fn();
    const view = renderHook(() =>
      usePrivateZksysProfile(ports, subscribeLock, storage)
    );
    const state = () => view.result.current;
    await waitFor(() => expect(state().busy).toBe(false));
    await act(async () => state().unlock(false));
    act(() => state().set('manifest', 'frames'));
    await waitFor(() => expect(state().canRetry(sealed)).toBe(true));
    expect(state().canReplace(sealed)).toBe(false);
    (retryPrivateWalletFrame as jest.Mock).mockImplementationOnce(async () => {
      latest = signed;
      throw Error('underpriced');
    });
    await act(async () => state().retry(sealed));
    expect(state().error).toBe('underpriced');
    expect(state().canReplace(state().entries[1])).toBe(true);
    expect(state().canRetry(signed)).toBe(true);
    expect(state().canRetry(earlier)).toBe(false);
    expect(state().canReplace(earlier)).toBe(false);
    expect(state().canReplace({ ...signed, sealed: true })).toBe(false);
    expect(
      state().canReplace({ ...signed, genesis: '0x' + '99'.repeat(32) })
    ).toBe(false);

    act(() => state().set('feeCap', '90'));
    act(() => state().beginReplacement(signed, kind));
    expect(state().fields.feeCap).toBe('');
    expect(state().connectionFields).toEqual(['feeCap', 'tip']);
    expect(state().canRetry(signed)).toBe(false);
    act(() => state().set('manifest', 'another-chain'));
    expect(state().fields.manifest).toBe('frames');
    act(() => state().set('feeCap', '150'));
    act(() => state().set('tip', '5'));

    const review = { signingHash: 'replacement-signing-hash' };
    const submit = jest.fn(async (_store, approve) => {
      expect(approve({ ...review })).toBe(false);
      expect(approve(review)).toBe(true);
      return { genesis: mockGenesis, id: 'replacementId' };
    });
    (reviewPrivateFrameReplacement as jest.Mock).mockResolvedValue({
      kind: 'native-frame-replacement',
      prepared: { review, submit },
      replacement: {
        kind,
        competingIds: [earlierId, signed.id],
        originalId: signed.id,
      },
      summary: { signingHash: review.signingHash },
    });
    await act(async () => state().prepare());
    expect(reviewPrivateFrameReplacement).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ feeCap: '150', tip: '5' }),
      storage,
      { genesis: mockGenesis, id: signed.id },
      kind
    );
    expect(state().reviewedReplacement?.kind).toBe(kind);
    expect(state().replacements).toEqual([earlierId, signed.id]);
    expect(submit).not.toHaveBeenCalled();
    await act(async () => state().confirm());
    expect(submit).not.toHaveBeenCalled();
    await act(async () => state().confirm(true));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(state().receipt?.id).toBe('replacementId');
    expect(state().replacementDraft).toBeUndefined();
    expect(state().fields.feeCap).toBe('90');

    const target = { ...signed, id: 'replacementId' };
    latest = target;
    const lookup = lookupPrivateWalletFrame as jest.Mock;
    const verified = {
      action: '0x2',
      rotation: BigInt(3),
      fee: null,
      paidAsset: null,
    };
    lookup.mockResolvedValueOnce(verified);
    await act(async () => state().lookup(signed));
    expect(state().receipt?.id).toBe(target.id);
    expect(state().lookupResult).toContain('Application skipped');
    expect(storage.settled).toHaveBeenCalledWith(signed);
    expect(state().canRetry(target)).toBe(true);

    const refresh = () =>
      kind === 'speed-up' ? state().retry(target) : state().lookup(target);
    (pairNativeFrameNode as jest.Mock).mockReturnValue({
      genesis: mockGenesis,
    });
    const unresolved = new UnverifiedFrameInclusion(
      Error('Unverified successor'),
      {
        transactionHash: target.id,
        from: mockAddress,
        blockNumber: '0x2a',
        blockHash: '0x' + '05'.repeat(32),
      },
      '0x1',
      undefined
    );
    if (kind === 'speed-up')
      (retryPrivateWalletFrame as jest.Mock).mockRejectedValueOnce(unresolved);
    else lookup.mockRejectedValueOnce(unresolved);
    await act(async () => refresh());
    expect(state().receipt).toBeUndefined();
    expect(state().lookupResult).toContain('Included in block 42');
    expect(state().lookupResult).toContain('Do not resend or sign again');
    expect(state().canReplace(target)).toBe(false);
    expect(state().canRetry(target)).toBe(false);
    expect(storage.settled).not.toHaveBeenCalledWith(target);
    lookup.mockResolvedValueOnce(null);
    await act(async () => state().lookup(target));
    expect(state().canRetry(target)).toBe(true);
    expect(state().lookupResult).toContain('Awaiting inclusion');
    lookup.mockResolvedValueOnce(verified);
    await act(async () => refresh());
    expect(state().canRetry(target)).toBe(false);
    expect(state().lookupResult).toContain('Application skipped');
    expect(storage.settled).toHaveBeenCalledWith(target);
  }
);

test.each([
  ['zkSYS', 'Fee 0.000000000000000009 zkSYS'],
  ['SYS', 'Fee 0.000000000000000009 SYS'],
  [null, 'Fee not verified'],
] as const)(
  'both Frame views share the confirmed fee presentation for %s',
  async (paidAsset, feeText) => {
    const signed: PrivateReceiptRef = {
      genesis: mockGenesis,
      id: '0x' + '77'.repeat(32),
      frame: {
        sender: mockAddress,
        deployment: true,
        signingHash: '0x' + '55'.repeat(32),
        successor: '0x' + '88'.repeat(32),
        maxFee: '20',
        rotation: 0,
        nonce: '0',
      },
    };
    const storage = {
      legacy: jest.fn(),
      list: async () => [signed],
      read: async () => mockBackup,
      save: jest.fn(),
      coordinate: jest.fn(),
      pendingFrame: jest.fn(),
      guardianVault: jest.fn(),
      settled: jest.fn(),
      signed: jest.fn(),
    };
    (lookupPrivateWalletFrame as jest.Mock).mockResolvedValue({
      fee: BigInt(9),
      paidAsset,
      rotation: BigInt(1),
      action: '0x0',
    });
    const { result } = renderHook(() =>
      usePrivateZksysProfile(
        async () => ({ crypto, fetch: jest.fn(), run: jest.fn() }),
        () => jest.fn(),
        storage
      )
    );
    await waitFor(() => expect(result.current.busy).toBe(false));
    await act(async () => result.current.unlock(false));
    act(() => result.current.set('manifest', 'frames'));
    await act(async () => result.current.lookup(signed));
    expect(storage.settled).toHaveBeenCalledWith(signed);
    expect(result.current.lookupResult).toBe(
      signed.id + ' · Application reverted · Owner rotation 1 · ' + feeText
    );
  }
);
