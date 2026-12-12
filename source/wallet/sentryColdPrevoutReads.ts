import {
  readSentryCollateralOutput,
  stripSentryCollateralWitness,
} from '@sidhujag/sysweb3-sentry';
import {
  sentryP2MRAddress,
  shrincsBoundCollateralOpening,
} from '@sidhujag/sysweb3-sentry/p2mr';
import {
  abortable,
  boundedStreamResponseText,
  cancelResponseBody,
  checkAborted,
} from '../shared/boundedHttp.ts';
import {
  SENTRY_NETWORKS,
  type SentryNetwork,
} from '../shared/sentryNetworks.ts';
import {
  SENTRY_COLD_WITHDRAWAL_SUITE,
  type SentryColdMaterial,
  type SentryColdSelection,
} from './sentryColdWithdrawal.ts';

const hash = /^(?!0+$)[0-9a-f]{64}$/;
const TIMEOUT_MS = 12_000;
const MAX_TX_JSON = 10 * 1024 * 1024;
const MAX_SMALL_JSON = 128 * 1024;

/**
 * Wallet-private candidate for an exact prevout read. Does not ask Sysnode for
 * a currently registered proTx ID, or derive authority from that registry.
 * The host must supply the wallet-owned endpoint and a local cold descriptor.
 * Existing Core/Blockbook profiles do NOT advertise the dedicated cold flags.
 */
export function createOwnedSentryColdPrevoutRead(
  owned: Readonly<{ url: string; network: SentryNetwork }>,
  signal: AbortSignal,
  assertCurrent: () => void,
  fetchOwned: typeof globalThis.fetch
) {
  const endpoint = new URL(owned.url);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  if (
    (endpoint.protocol !== 'https:' &&
      !(local && endpoint.protocol === 'http:')) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  )
    throw new Error('Invalid wallet-owned cold collateral endpoint');
  const base = endpoint.href.replace(/\/$/, '');
  const network = owned.network;
  const chain = SENTRY_NETWORKS[network];
  const chainName = { mainnet: 'main', testnet: 'test', regtest: 'regtest' }[
    network
  ];

  return async function read(
    selection: SentryColdSelection,
    local: Readonly<
      Pick<
        SentryColdMaterial,
        | 'reservation'
        | 'keyId'
        | 'publicKey'
        | 'bootstrapOwnerRoot'
        | 'maxFeeSatoshis'
      >
    >
  ): Promise<SentryColdMaterial> {
    const selected = Object.freeze({ ...selection });
    const custody = Object.freeze({
      ...local,
      reservation: Object.freeze({ ...local.reservation }),
    });
    if (
      !hash.test(selected.txid) ||
      !hash.test(selected.proTxHash) ||
      !Number.isInteger(selected.vout) ||
      selected.vout < 0 ||
      selected.vout > 0xffffffff ||
      custody.reservation.txid !== selected.txid ||
      custody.reservation.vout !== selected.vout ||
      custody.reservation.proTxHash !== selected.proTxHash ||
      custody.reservation.rolloverFor !== undefined ||
      custody.reservation.pendingRegistration !== undefined
    )
      throw new Error('Exact local Sentry collateral reservation is required');

    const controller = new AbortController();
    const abort = () => controller.abort();
    const check = () => {
      assertCurrent();
      checkAborted(signal);
      checkAborted(controller.signal);
    };
    check();
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, TIMEOUT_MS);
    const opening = () =>
      shrincsBoundCollateralOpening(
        chain.genesisHash,
        custody.bootstrapOwnerRoot,
        custody.publicKey
      );
    const get = async (path: string, max = MAX_SMALL_JSON) => {
      check();
      const url = base + path;
      const response = await abortable(
        fetchOwned(url, {
          method: 'GET',
          cache: 'no-store',
          credentials: 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          signal: controller.signal,
        }),
        controller.signal
      );
      try {
        check();
        if (!response.ok || response.url !== url || response.redirected)
          throw new Error(
            'Cold collateral read does not match the wallet-owned endpoint'
          );
        const data = JSON.parse(
          await boundedStreamResponseText(response, controller.signal, max)
        );
        check();
        return data;
      } catch (error) {
        cancelResponseBody(response);
        throw error;
      }
    };
    const tip = async () => {
      const { backend, blockbook } = await get('/api/v2/');
      const rules = backend?.p2mr;
      const height = backend?.blocks;
      const blockHash = backend?.bestBlockHash;
      if (
        backend?.error ||
        backend?.chain !== chainName ||
        !Number.isSafeInteger(height) ||
        height < 0 ||
        height >= 0x7fffffff ||
        typeof blockHash !== 'string' ||
        !hash.test(blockHash) ||
        blockbook?.inSync !== true ||
        blockbook.bestHeight !== height ||
        rules?.genesisHash !== chain.genesisHash ||
        rules.nextBlockHeight !== height + 1 ||
        rules.preparationActive !== true ||
        rules.shrincsColdCollateralActive !== true ||
        rules.coldCollateralSignatureSuite !== SENTRY_COLD_WITHDRAWAL_SUITE
      )
        throw new Error('Exact cold collateral spend profile is unavailable');
      return { height: height as number, blockHash };
    };
    const requireCanonical = async (height: number, blockHash: string) => {
      const indexed = await get('/api/v2/block-index/' + height);
      if (indexed?.blockHash !== blockHash)
        throw new Error('Cold collateral chain evidence changed');
    };

    try {
      const first = await tip();
      await requireCanonical(first.height, first.blockHash);
      const expected = opening();
      const raw = await get('/api/v2/tx/' + selected.txid, MAX_TX_JSON);
      if (
        raw?.txid !== selected.txid ||
        typeof raw.hex !== 'string' ||
        !Number.isSafeInteger(raw.blockHeight) ||
        raw.blockHeight < 0 ||
        raw.blockHeight > first.height ||
        typeof raw.blockHash !== 'string' ||
        !hash.test(raw.blockHash)
      )
        throw new Error('Cold collateral parent must be confirmed');
      const parentHex = stripSentryCollateralWitness(raw.hex, selected);
      const output = readSentryCollateralOutput(parentHex, selected);
      if (
        output.valueSatoshis !== chain.collateralSatoshis ||
        output.scriptHex !== '5220' + expected.root
      )
        throw new Error(
          'Cold collateral parent does not match the original bootstrap authority'
        );

      await requireCanonical(raw.blockHeight, raw.blockHash);
      const collateralAddress = sentryP2MRAddress(
        expected.root,
        chain.encoding.bech32Hrp
      );
      const utxos = await get('/api/v2/utxo/' + collateralAddress);
      if (!Array.isArray(utxos))
        throw new Error('Cold collateral unspent status is unknown');
      const exact = utxos.filter(
        (row) => row?.txid === selected.txid && row.vout === selected.vout
      );
      if (
        exact.length !== 1 ||
        exact[0].value !== output.valueSatoshis ||
        exact[0].height !== raw.blockHeight ||
        exact[0].confirmations !== first.height - raw.blockHeight + 1 ||
        (exact[0].assetInfo !== undefined && exact[0].assetInfo !== null)
      )
        throw new Error(
          'The selected cold collateral is not confirmed unspent'
        );
      const last = await tip();
      if (first.height !== last.height || first.blockHash !== last.blockHash)
        throw new Error('Cold collateral chain evidence changed');
      await requireCanonical(last.height, last.blockHash);
      return Object.freeze({
        ...custody,
        suite: SENTRY_COLD_WITHDRAWAL_SUITE,
        genesisHash: chain.genesisHash,
        parentHex,
        unspent: true,
      });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      controller.abort();
    }
  };
}
