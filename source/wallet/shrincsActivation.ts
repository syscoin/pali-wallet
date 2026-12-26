import {
  readShrincsOwnerReleaseProfile,
  readShrincsPaymentReleaseProfile,
} from '@sidhujag/sysweb3-sentry/p2mr';

type ReadJson = (path: string) => Promise<any>;

/** Match the selected Core network and next-block rules to Blockbook's indexed tip. */
export async function readIndexedShrincsStatus(
  chainId: number,
  read: ReadJson,
  check: () => void
) {
  const status = await read('/api/v2/');
  check();
  const backend = status?.backend;
  const profile = readShrincsPaymentReleaseProfile(chainId, backend);
  if (
    !profile ||
    status.blockbook?.error ||
    status.blockbook?.inSync !== true ||
    status.blockbook.bestHeight !== backend.blocks ||
    typeof backend.bestBlockHash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(backend.bestBlockHash)
  )
    return undefined;
  const indexed = await read('/api/v2/block-index/' + backend.blocks);
  check();
  if (indexed?.blockHash !== backend.bestBlockHash) return undefined;
  return Object.freeze({
    chain: profile.chainId === 57 ? 'main' : 'test',
    blocks: profile.nextBlockHeight - 1,
    bestBlockHash: backend.bestBlockHash as string,
    p2mr: Object.freeze({
      genesisHash: profile.genesisHash,
      nextBlockHeight: profile.nextBlockHeight,
      preparationActive: true,
      shrincsPaymentActive: true,
      paymentSignatureSuite: 'shrincs-sha256-v1',
      ...(typeof backend.p2mr.shrincsOwnerActive === 'boolean' && {
        shrincsOwnerActive: backend.p2mr.shrincsOwnerActive as boolean,
      }),
    }),
  });
}

export async function readSentryOwnerActivation(
  chainId: number,
  read: ReadJson,
  check: () => void
) {
  return readShrincsOwnerReleaseProfile(
    chainId,
    await readIndexedShrincsStatus(chainId, read, check)
  );
}
