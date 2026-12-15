import { CustomJsonRpcProvider } from '@sidhujag/sysweb3-keyring';
import { INetworkType, retryableFetch } from '@sidhujag/sysweb3-network';

import { buildAccountHistoryUrl as accountApiUrl } from '../../../../shared/evmExplorer';
import {
  mapEvmAccountTransaction,
  mapEvmExplorerTransaction as mapApiTx,
  mapEvmExplorerTokenTransfer as mapTokenTransfer,
  mergeEvmExplorerTransactions,
  explorerApiError,
  belongsToEvmHistoryAccount,
  markEvmHistoryIncomplete,
  markEvmHistoryOrphaned,
  needsVisibleEvmPlacementCheck,
  markEvmExplorerHasMore,
  isEvmHistoryIncomplete,
} from '../../../../shared/evmHistory';
import { assertEvmReceiptCoherence } from '../../../../shared/evmTransactionObservation';
import store from 'state/store';
import { setActiveAccountProperty } from 'state/vault';
import { hasPositiveBalance } from 'utils/balance';
import { EVM_TRANSACTION_HISTORY_SOURCE } from 'utils/evmNonce';
import { fetchRoutescan, isRoutescanApiUrl } from 'utils/tokenDiscovery';

import { fetchSmartAccountUserOpTransactions } from './smartAccountHistory';
import { IEvmTransactionsController, IEvmTransactionResponse } from './types';
import {
  findUserTxsInProviderByBlocksRange,
  getAnchoredHistoryBlocks,
  validateAndManageUserTransactions,
} from './utils';

const fetchExplorerApi = (
  url: string,
  options?: RequestInit,
  assertCurrent?: () => void
) =>
  new URL(url).origin === 'https://api.routescan.io'
    ? fetchRoutescan(url, options, assertCurrent)
    : retryableFetch(url, options);

const EvmTransactionsController = (): IEvmTransactionsController => {
  const getUserTransactionByDefaultProvider = async (
    numBlocks: number,
    web3Provider: CustomJsonRpcProvider,
    isCurrentRead?: () => boolean,
    signal?: AbortSignal
  ) => {
    const providerUserTxs = await findUserTxsInProviderByBlocksRange(
      web3Provider,
      numBlocks,
      isCurrentRead,
      signal
    );

    // Just return the raw transactions - let the caller handle processing
    return providerUserTxs;
  };

  /**
   * Test if an explorer API is available and working
   * Works with both Etherscan and Blockscout APIs
   */
  const testExplorerApi = async (
    apiUrl: string
  ): Promise<{ error?: string; success: boolean }> => {
    try {
      const url = new URL(apiUrl);

      // Preserve existing API key if present
      const existingApiKey =
        url.searchParams.get('apikey') || url.searchParams.get('apiKey');

      // Try block module first (Blockscout specific)
      url.searchParams.set('module', 'block');
      url.searchParams.set('action', 'eth_block_number');

      if (existingApiKey) {
        url.searchParams.set('apikey', existingApiKey);
      }

      const blockResponse = await fetchExplorerApi(url.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
      });

      if (blockResponse.ok) {
        const blockData = await blockResponse.json();

        // Check for API error responses
        if (blockData.status === '0' || blockData.message === 'NOTOK') {
          const errorMsg =
            blockData.result || blockData.message || 'Explorer API error';
          // If we get a clear API error (like missing API key), return it immediately
          // Don't try proxy module because the same error will occur
          if (errorMsg && errorMsg.toLowerCase().includes('api key')) {
            return { success: false, error: 'settings.missingApiKey' };
          }
          // Etherscan-compatible APIs may reject Blockscout's block action
          // with HTTP 200. Try the standard proxy action in that case.
          if (
            !/invalid (?:action|module)|unknown (?:action|module)|unsupported/i.test(
              String(errorMsg)
            )
          ) {
            return { success: false, error: errorMsg };
          }
        } else if (blockData.result) {
          return { success: true };
        }
      } else {
        console.log('Block API request failed, trying proxy module...');
      }

      // If block module fails, try proxy module (Etherscan format)
      url.searchParams.set('module', 'proxy');
      url.searchParams.set('action', 'eth_blockNumber');

      const proxyResponse = await fetchExplorerApi(url.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
      });

      if (!proxyResponse.ok) {
        return {
          success: false,
          error: `API request failed with status ${proxyResponse.status}`,
        };
      }

      const proxyData = await proxyResponse.json();

      // Check for API error responses
      if (proxyData.status === '0' || proxyData.message === 'NOTOK') {
        const errorMsg =
          proxyData.result || proxyData.message || 'Explorer API error';
        // Check for specific API key error
        if (errorMsg && errorMsg.toLowerCase().includes('api key')) {
          return { success: false, error: 'settings.missingApiKey' };
        }
        return { success: false, error: errorMsg };
      }

      if (proxyData.result) {
        console.log('Proxy API success');
        return { success: true };
      }

      return {
        success: false,
        error: 'API did not return valid block number data',
      };
    } catch (error) {
      return {
        success: false,
        error: `Connection failed: ${error.message}`,
      };
    }
  };

  const fetchTransactionsFromAPI = async (
    address: string,
    chainId: number,
    apiUrl?: string,
    includePending = false,
    web3Provider?: CustomJsonRpcProvider,
    isCurrentRead?: () => boolean,
    signal?: AbortSignal
  ): Promise<{
    error?: string;
    hasMore?: boolean;
    pendingHashes?: ReadonlySet<string>;
    transactions: IEvmTransactionResponse[] | null;
  }> => {
    const owner = new AbortController();
    const abort = () => owner.abort(signal?.reason);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => owner.abort(), 30_000);
    const readSignal = owner.signal;
    try {
      const check = () => {
        if (readSignal.aborted || (isCurrentRead && !isCurrentRead()))
          throw new Error('History context changed');
      };
      const fetchFeed = async (endpoint: string) => {
        check();
        return fetchExplorerApi(endpoint, { signal: readSignal }, check);
      };
      check();
      // Routescan does not implement Blockscout's pendingtxlist action.
      const fetchPending =
        includePending && !isRoutescanApiUrl(apiUrl, chainId);
      if (!apiUrl) return { transactions: null, error: 'No API URL provided' };

      const { accounts, activeAccount } = store.getState().vault;
      let hintOwner = accounts[activeAccount.type]?.[activeAccount.id] as any;
      const persistCountHint = (count: number) => {
        const current = store.getState().vault;
        // The count is only a pagination hint. Discard it if another account or
        // a replaced/updated account record now owns this slot during the read.
        if (
          !hintOwner ||
          hintOwner.address?.toLowerCase() !== address.toLowerCase() ||
          current.activeAccount.type !== activeAccount.type ||
          current.activeAccount.id !== activeAccount.id ||
          readSignal.aborted ||
          (isCurrentRead && !isCurrentRead()) ||
          current.accounts[activeAccount.type]?.[activeAccount.id] !== hintOwner
        )
          return;
        store.dispatch(
          setActiveAccountProperty({
            property: 'evmTxCountByChainId',
            value: {
              ...(hintOwner.evmTxCountByChainId || {}),
              [chainId]: count,
            },
          })
        );
        hintOwner =
          store.getState().vault.accounts[activeAccount.type]?.[
            activeAccount.id
          ];
      };

      // Most block explorers (Etherscan, Polygonscan, Blockscout, etc.) use this same API format
      // Reference: https://docs.blockscout.com/devs/apis/rpc/account
      const url = accountApiUrl(apiUrl, address, 'txlist');

      // Decide whether to include paging using persisted or probed tx count
      let evmTxCount: number | undefined;
      let nativeBalanceHint = 0;
      try {
        const acc =
          hintOwner?.address?.toLowerCase() === address.toLowerCase()
            ? hintOwner
            : undefined;
        if (acc) {
          // Chain-specific hint takes precedence
          const byChain = acc.evmTxCountByChainId || {};
          if (typeof byChain[chainId] === 'number')
            evmTxCount = byChain[chainId];
        }
        // Use native balance as a secondary hint: if > 0, txlist almost certainly non-empty
        nativeBalanceHint = Number(acc?.balances?.ethereum || 0);
      } catch {}

      if ((evmTxCount === undefined || evmTxCount === 0) && web3Provider) {
        try {
          let count: unknown;
          if (typeof web3Provider.readMany === 'function') {
            const [result] = await web3Provider.readMany(
              [
                {
                  method: 'eth_getTransactionCount',
                  params: [address, 'latest'],
                },
              ],
              { signal: readSignal }
            );
            if (result.status === 'rejected') throw result.reason;
            count = result.value;
          } else count = await web3Provider.getTransactionCount(address);
          check();
          evmTxCount = Number(count || 0);
          persistCountHint(evmTxCount);
        } catch (e) {
          check();
          evmTxCount = 0; // safe default
        }
      }

      const shouldIncludeOffset =
        (evmTxCount || 0) > 0 || nativeBalanceHint > 0;

      if (shouldIncludeOffset) {
        url.searchParams.set('page', '1');
        url.searchParams.set('offset', '30');
      }

      // Prepare fetch promises for parallel execution
      const fetchPromises: Promise<Response>[] = [fetchFeed(url.toString())];

      // Add pending transactions fetch if requested
      let pendingUrl: URL | null = null;
      if (fetchPending) {
        pendingUrl = accountApiUrl(apiUrl, address, 'pendingtxlist');
        fetchPromises.push(fetchFeed(pendingUrl.toString()));
      }

      // Token transfer endpoint (use tokentx only for Blockscout compatibility)
      const token20Url = accountApiUrl(
        apiUrl,
        address,
        'tokentx',
        shouldIncludeOffset ? 1 : undefined
      );

      fetchPromises.push(fetchFeed(token20Url.toString()));

      // Execute all fetches in parallel (tolerate partial failures)
      const responses = await Promise.allSettled(fetchPromises);
      check();
      const response =
        responses[0]?.status === 'fulfilled'
          ? (responses[0] as PromiseFulfilledResult<Response>).value
          : (undefined as any as Response);

      // Correctly map optional responses based on whether includePending was requested
      let nextIndex = 1;
      const pendingResponse: Response | undefined = fetchPending
        ? responses[nextIndex]?.status === 'fulfilled'
          ? (responses[nextIndex] as PromiseFulfilledResult<Response>).value
          : undefined
        : undefined;
      if (fetchPending) {
        nextIndex += 1;
      }

      const token20Response: Response | undefined =
        responses[nextIndex]?.status === 'fulfilled'
          ? (responses[nextIndex] as PromiseFulfilledResult<Response>).value
          : undefined;

      if (!response || !response.ok) {
        // Graceful degradation: if tokentx succeeded, return token transfers only
        try {
          if (token20Response && token20Response.ok) {
            const token20Data = await token20Response.json();
            check();
            if (
              Array.isArray(token20Data?.result) &&
              !explorerApiError(token20Data, token20Response.status, 'tokentx')
            ) {
              return {
                transactions: token20Data.result.map((ev: any) =>
                  mapTokenTransfer(ev, chainId)
                ),
                error: 'Explorer transaction history unavailable',
                hasMore: false,
              };
            }
          }
        } catch {
          check();
          // A malformed token fallback is not a successful empty history read.
        }
        const errorStatus = response ? `${response.status}` : 'unknown';
        const errorMsg = `Explorer API request failed with status ${errorStatus}`;
        return { transactions: null, error: errorMsg };
      }

      // Parse all responses in parallel (gate optional ones by ok)
      const parsePromises: Promise<any>[] = [response.json()];
      if (pendingResponse)
        // Unsupported pending endpoints can return HTML instead of JSON. Their
        // optional failure must not reject healthy confirmed/token history.
        parsePromises.push(
          pendingResponse.ok
            ? pendingResponse.json().catch(() => null)
            : Promise.resolve(null)
        );
      if (token20Response && token20Response.ok)
        parsePromises.push(token20Response.json().catch(() => null));

      const parsed = await Promise.all(parsePromises);
      check();
      const data = parsed[0];
      let pendingData: any;
      let token20Data: any;
      let parsedIndex = 1;
      if (fetchPending && pendingResponse) {
        pendingData = parsed[parsedIndex++];
      }
      if (token20Response && token20Response.ok) {
        token20Data = parsed[parsedIndex++];
      }

      const apiError = explorerApiError(data, response.status, 'txlist');
      if (apiError) return { transactions: null, error: apiError };
      const tokenError =
        !token20Response?.ok || !Array.isArray(token20Data?.result)
          ? 'Explorer token history unavailable'
          : explorerApiError(token20Data, token20Response.status, 'tokentx');

      let allTransactions: IEvmTransactionResponse[] = [];
      let baseTxCount = 0; // Number of txs returned by txlist (exclude tokentx)

      // Both Etherscan and Blockscout use the same response format
      // Handle both status "1" (success) and status "0" with valid empty results
      if (
        (data.status === '1' ||
          (data.status === '0' && Array.isArray(data.result))) &&
        data.result &&
        Array.isArray(data.result)
      ) {
        // Note: txlist returns transactions that are in blocks (including those with 0 confirmations)
        // It does NOT return transactions that are only in the mempool (truly pending)
        // For mempool transactions, use pendingtxlist action
        baseTxCount = data.result.length;
        const transactions = data.result.map((tx: any) =>
          mapEvmAccountTransaction(tx, chainId, address)
        );

        allTransactions = transactions;
      }

      let pendingHashes: ReadonlySet<string> | undefined;
      // Process pending transactions if they were fetched
      if (
        fetchPending &&
        pendingResponse &&
        pendingResponse.ok &&
        pendingData
      ) {
        try {
          // Check for pending API errors too
          if (pendingData.status !== '0' && Array.isArray(pendingData.result)) {
            const pendingTxs = pendingData.result.map((tx: any) => ({
              ...mapApiTx(
                tx,
                chainId,
                undefined,
                EVM_TRANSACTION_HISTORY_SOURCE.ExplorerPending
              ),
              blockNumber: null, // Pending transactions don't have a block number
              blockHash: null,
              timestamp: tx.timeStamp
                ? parseInt(tx.timeStamp, 10)
                : Math.floor(Date.now() / 1000),
              confirmations: 0,
              // Add any other fields your UI expects as null/default
              contractAddress: tx.contractAddress || null,
              cumulativeGasUsed: tx.cumulativeGasUsed || null,
              gasUsed: tx.gasUsed || null,
              transactionIndex:
                tx.transactionIndex !== undefined ? tx.transactionIndex : null,
            }));

            // Combine pending with confirmed transactions
            allTransactions = [...pendingTxs, ...allTransactions];
            if (
              !explorerApiError(
                pendingData,
                pendingResponse.status,
                'txlist'
              ) &&
              pendingTxs.every(
                (tx: IEvmTransactionResponse) =>
                  /^0x[0-9a-f]{64}$/i.test(tx.hash) &&
                  belongsToEvmHistoryAccount(tx, address.toLowerCase())
              )
            )
              pendingHashes = new Set(
                pendingTxs.map((tx: IEvmTransactionResponse) =>
                  tx.hash.toLowerCase()
                )
              );
          } else if (
            !explorerApiError(pendingData, pendingResponse.status, 'txlist')
          ) {
            // Recognize the explorer's explicit empty-result envelope.
            pendingHashes = new Set();
          }
        } catch (pendingError) {
          // Not all APIs support pending transactions, so this is not a critical error
          console.log('Pending transactions not supported by this API');
        }
      }

      // Normalize token transfer events to transaction-like entries (tokentx only)
      const tokenEventResults: any[] = [];
      try {
        if (!tokenError && token20Data && Array.isArray(token20Data.result))
          tokenEventResults.push(...token20Data.result);
      } catch {}

      allTransactions = mergeEvmExplorerTransactions(
        allTransactions,
        tokenEventResults,
        chainId
      );

      // Cache whether this address has transactions (only if not already cached or cache expired)
      // Persist updated hint on account (0 or >=1)
      try {
        const hasTransactionsInTxList = baseTxCount > 0;
        const newCount = hasTransactionsInTxList
          ? Math.max(1, evmTxCount || 0)
          : 0;
        // Maintain only per-chain counts going forward
        persistCountHint(newCount);
      } catch {}

      // If we didn't use offset, limit to 30 for consistency
      // This applies to first-time requests and addresses with no transactions
      const finalTransactions = shouldIncludeOffset
        ? allTransactions
        : allTransactions.slice(0, 30);

      return {
        transactions: finalTransactions, // Return the array (even if empty) - empty array is valid
        error: tokenError,
        ...(pendingHashes !== undefined && { pendingHashes }),
        // Either feed can have another page independently. The wallet also
        // trims the combined first page to 30, even if both feeds fit.
        hasMore:
          baseTxCount >= 30 ||
          tokenEventResults.length >= 30 ||
          (allTransactions.length > 30 &&
            allTransactions.filter(
              (tx) =>
                tx.historySource !==
                EVM_TRANSACTION_HISTORY_SOURCE.ExplorerPending
            ).length > 30),
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  };

  const fetchTransactionsPageFromAPI = async (
    address: string,
    chainId: number,
    apiUrl: string,
    page: number,
    offset = 30
  ): Promise<{
    error?: string;
    hasMore?: boolean;
    transactions: IEvmTransactionResponse[] | null;
  }> => {
    try {
      // Explicit Load More also applies to accounts with only received tokens.
      const url = accountApiUrl(apiUrl, address, 'txlist', page, offset);
      // Token endpoint for the same page (tokentx only)
      const token20Url = accountApiUrl(
        apiUrl,
        address,
        'tokentx',
        page,
        offset
      );

      const [response, token20Resp] = await Promise.all([
        fetchExplorerApi(url.toString()),
        fetchExplorerApi(token20Url.toString()),
      ]);

      const [data, token20Data] = await Promise.all([
        response.ok ? response.json() : Promise.resolve(null),
        token20Resp.ok ? token20Resp.json() : Promise.resolve(null),
      ]);

      const baseError = explorerApiError(data, response.status, 'txlist');
      const tokenError = explorerApiError(
        token20Data,
        token20Resp.status,
        'tokentx'
      );
      const baseRows =
        !baseError && Array.isArray(data?.result) ? data.result : [];
      const tokenRows =
        !tokenError && Array.isArray(token20Data?.result)
          ? token20Data.result
          : [];
      if (baseError || tokenError)
        return { transactions: null, error: baseError || tokenError };
      const baseTxs: IEvmTransactionResponse[] = baseRows.map((tx: any) =>
        mapEvmAccountTransaction(tx, chainId, address)
      );

      const annotated = mergeEvmExplorerTransactions(
        baseTxs,
        tokenRows,
        chainId,
        true
      );
      const hasMore = baseRows.length >= offset || tokenRows.length >= offset;
      return { transactions: annotated, hasMore };
    } catch (err: any) {
      return { transactions: null, error: String(err?.message || err) };
    }
  };

  const fetchTransactionDetailsFromAPI = async (
    hash: string,
    apiUrl: string
  ): Promise<any> => {
    try {
      const url = new URL(apiUrl);
      const apiKey = url.searchParams.get('apikey') || '';
      url.search = '';

      const apiEndpoint = `${url.toString()}?module=transaction&action=gettxinfo&txhash=${hash}${
        apiKey ? `&apikey=${apiKey}` : ''
      }`;

      const response = await fetchExplorerApi(apiEndpoint);
      const data = await response.json();

      if (data.status === '1' && data.result) {
        return data.result;
      }
    } catch (error) {
      console.error('Failed to fetch transaction details from API:', error);
    }
    return null;
  };

  const pollingEvmTransactions = async (
    web3Provider: CustomJsonRpcProvider,
    isPolling?: boolean,
    isRapidPolling?: boolean,
    isCurrentRead?: () => boolean,
    signal?: AbortSignal,
    visiblePlacements = false
  ) => {
    const check = () => {
      if (signal?.aborted || (isCurrentRead && !isCurrentRead()))
        throw new Error('History context changed');
    };
    check();
    // Guard: ensure web3Provider is valid before polling
    if (!web3Provider) {
      console.warn(
        '[pollingEvmTransactions] No valid web3Provider, skipping polling'
      );
      return [];
    }
    const { activeAccount, accounts, activeNetwork, accountTransactions } =
      store.getState().vault;
    const currentAccount = accounts[activeAccount.type]?.[activeAccount.id];
    const currentNetworkChainId = activeNetwork?.chainId;
    const rpcForbiddenList = [10];

    // Check if account exists before proceeding
    if (!currentAccount) {
      console.warn('[pollingEvmTransactions] Active account not found');
      return [];
    }

    // Check if network chain ID exists before proceeding
    if (!currentNetworkChainId) {
      console.warn('[pollingEvmTransactions] No network chain ID found');
      return [];
    }

    let rawTransactions: IEvmTransactionResponse[] = [];
    let placementUpdates: IEvmTransactionResponse[] = [];
    const isSmartAccount = Boolean((currentAccount as any).isSmartAccount);
    let apiSucceeded = false;
    let explorerHasMore: boolean | undefined;
    let pendingHashes: ReadonlySet<string> | undefined;
    let incompleteHistory = false;

    // Try to fetch from external API first (more efficient)
    if (activeNetwork?.apiUrl) {
      const apiResult = await fetchTransactionsFromAPI(
        currentAccount.address,
        currentNetworkChainId,
        activeNetwork.apiUrl,
        true,
        web3Provider,
        isCurrentRead,
        signal
      );
      check();

      if (apiResult.transactions !== null) {
        rawTransactions = apiResult.transactions;
        apiSucceeded = true;
        explorerHasMore = apiResult.hasMore;
        pendingHashes = apiResult.pendingHashes;
        incompleteHistory = Boolean(apiResult.error);
      } else if (apiResult.error) {
        // Always throw when API is configured but fails
        // Let MainController decide how to handle based on isPolling
        throw new Error(
          `Transaction API error: ${apiResult.error}. Please check your API URL configuration.`
        );
      }
    }

    // Fallback to RPC scanning if API failed or no API configured.
    // Smart accounts skip this when the explorer answered (even with an
    // empty list): their 4337 executions are `gasPayer -> EntryPoint`
    // transactions, which a from/to block scan keyed on the smart-account
    // address can never match — EntryPoint logs below cover them instead.
    if (
      rawTransactions.length === 0 &&
      (!activeNetwork?.apiUrl ||
        !rpcForbiddenList.includes(currentNetworkChainId)) &&
      !(isSmartAccount && apiSucceeded)
    ) {
      // Smart block scanning based on account history
      const currentAccountTxs =
        accountTransactions[activeAccount.type]?.[activeAccount.id];

      // Check if account has any transaction history on current network
      const hasTransactionHistory =
        currentAccountTxs?.ethereum?.[currentNetworkChainId]?.length > 0;

      // Get current balance (native token) - balances are on the account object
      const currentBalance =
        currentAccount.balances?.[INetworkType.Ethereum] || '0';
      const hasBalance = hasPositiveBalance(currentBalance);
      const blocksToScan = hasTransactionHistory ? 30 : hasBalance ? 20 : 10;
      rawTransactions = [];
      // Skip expensive block scanning during rapid polling
      if (
        isPolling &&
        !isRapidPolling &&
        !rpcForbiddenList.includes(currentNetworkChainId)
      ) {
        rawTransactions = await getUserTransactionByDefaultProvider(
          blocksToScan,
          web3Provider,
          isCurrentRead,
          signal
        );
        check();
      }

      // ENHANCEMENT: When no API is available, also check specific pending transactions
      // This ensures pending transactions are tracked even if they fall outside the polling window.
      // Skipped during rapid polling: the rapid poller already does a targeted
      // getTransaction lookup for the just-sent hash every 4s, so re-checking
      // every pending transaction here would only duplicate those calls.
      if (
        !isRapidPolling &&
        !activeNetwork?.apiUrl &&
        currentAccountTxs?.ethereum?.[currentNetworkChainId]
      ) {
        const existingTxs = currentAccountTxs.ethereum[currentNetworkChainId];
        const pendingTxs = existingTxs.filter((tx: any) =>
          visiblePlacements
            ? needsVisibleEvmPlacementCheck(tx)
            : !tx.blockNumber || !tx.blockHash
        );

        if (pendingTxs.length > 0) {
          // Shared lookups across all pending transactions: one block-height
          // call and one getBlock per unique block instead of per tx. Both
          // are lazy so nothing fires when every tx is still pending.
          let latestBlockPromise: Promise<number> | undefined;
          const getLatestBlockOnce = () => {
            if (!latestBlockPromise) {
              latestBlockPromise = web3Provider.getBlockNumber();
            }
            return latestBlockPromise;
          };
          const blockFetchCache = new Map<number, Promise<any>>();
          const getBlockOnce = (blockNumber: number) => {
            let cached = blockFetchCache.get(blockNumber);
            if (!cached) {
              cached = web3Provider.getBlock(blockNumber).catch(() => null);
              blockFetchCache.set(blockNumber, cached);
            }
            return cached;
          };

          if (visiblePlacements) {
            const heights = new Set<number>(
              pendingTxs
                .filter((tx: any) => tx.blockHash && Number(tx.blockNumber) > 0)
                .map((tx: any) => Number(tx.blockNumber))
            );
            const blocks = await getAnchoredHistoryBlocks(
              web3Provider,
              heights,
              getBlockOnce,
              check
            );
            if (blocks)
              for (const height of heights) {
                const block = blocks.get(height);
                if (block) blockFetchCache.set(height, Promise.resolve(block));
              }
          }

          // Per-tx status lookups still run, but in parallel and without the
          // redundant per-tx block/height calls.
          const pendingTxPromises = pendingTxs.map(async (pendingTx: any) => {
            try {
              check();
              if (Number(pendingTx.blockNumber) > 0 && pendingTx.blockHash) {
                const header = await getBlockOnce(
                  Number(pendingTx.blockNumber)
                );
                check();
                if (
                  !header ||
                  Number(header.number) !== Number(pendingTx.blockNumber) ||
                  !/^0x[0-9a-f]{64}$/i.test(header.hash) ||
                  !/^0x[0-9a-f]{64}$/i.test(pendingTx.blockHash) ||
                  header.hash.toLowerCase() ===
                    pendingTx.blockHash.toLowerCase()
                )
                  return null;
                // Publish the disproved placement now. The next pending read
                // can establish a new one independently of this header.
                return markEvmHistoryOrphaned(pendingTx);
              }
              const tx = await web3Provider.getTransaction(pendingTx.hash);
              check();
              if (
                tx &&
                tx.hash?.toLowerCase() === pendingTx.hash.toLowerCase()
              ) {
                // If transaction is found and has a block number, it's confirmed
                if (tx.blockNumber) {
                  const [block, latestBlock] = await Promise.all([
                    getBlockOnce(tx.blockNumber),
                    getLatestBlockOnce(),
                  ]);
                  check();
                  const confirmations = Math.max(
                    0,
                    latestBlock - tx.blockNumber
                  );

                  // Get receipt to check transaction status
                  let receipt = null;
                  let isSuccess = null;
                  try {
                    receipt = await web3Provider.getTransactionReceipt(tx.hash);
                    check();
                    if (receipt) {
                      isSuccess =
                        receipt.status === 1 || receipt.status === '0x1';
                    }
                  } catch (receiptError) {
                    console.log(`Could not fetch receipt for ${tx.hash}`);
                  }
                  assertEvmReceiptCoherence(
                    {
                      hash: pendingTx.hash,
                      from: tx.from,
                      to: tx.to,
                      blockHash: tx.blockHash,
                      blockNumber: tx.blockNumber,
                    },
                    receipt,
                    block
                  );

                  return {
                    ...tx,
                    confirmations,
                    timestamp:
                      block?.timestamp || Math.floor(Date.now() / 1000),
                    chainId: currentNetworkChainId,
                    nonce:
                      tx.nonce !== undefined && tx.nonce !== null
                        ? typeof tx.nonce === 'string'
                          ? parseInt(tx.nonce, 16)
                          : Number(tx.nonce)
                        : undefined,
                    // Add status fields
                    // eslint-disable-next-line camelcase
                    txreceipt_status:
                      isSuccess === null ? null : isSuccess ? '1' : '0',
                    isError: isSuccess === null ? null : isSuccess ? '0' : '1',
                  };
                } else {
                  // Still pending
                  return {
                    ...tx,
                    confirmations: 0,
                    timestamp:
                      pendingTx.timestamp || Math.floor(Date.now() / 1000),
                    chainId: currentNetworkChainId,
                    nonce:
                      tx.nonce !== undefined && tx.nonce !== null
                        ? typeof tx.nonce === 'string'
                          ? parseInt(tx.nonce, 16)
                          : Number(tx.nonce)
                        : undefined,
                  };
                }
              }
            } catch (error) {
              console.error(
                `[pollingEvmTransactions] Error fetching pending tx ${pendingTx.hash}:`,
                error
              );
            }
            return null;
          });

          const updatedPendingTxs = await Promise.all(pendingTxPromises);
          placementUpdates = updatedPendingTxs.filter(
            (tx) => tx !== null
          ) as unknown as IEvmTransactionResponse[];
        }
      }
    }

    // Smart accounts: ERC-4337 executions are only visible through
    // EntryPoint UserOperationEvent logs (one eth_getLogs round trip from a
    // persisted block cursor).
    if (isSmartAccount) {
      try {
        check();
        const userOpTransactions = await fetchSmartAccountUserOpTransactions(
          web3Provider,
          currentAccount as any,
          activeAccount.type,
          currentNetworkChainId,
          isCurrentRead,
          signal
        );
        check();
        incompleteHistory ||= isEvmHistoryIncomplete(userOpTransactions);
        rawTransactions = [...rawTransactions, ...userOpTransactions];
      } catch (error) {
        incompleteHistory = true;
        console.warn(
          '[pollingEvmTransactions] Smart account user-op history fetch failed:',
          error
        );
      }
    }

    // Process all transactions consistently, regardless of source (API or RPC)
    check();
    const processedTransactions = validateAndManageUserTransactions(
      // Smart history also refreshes confirmations from stored rows. Apply
      // checked placements last so those copies cannot revive an orphan.
      [...rawTransactions, ...placementUpdates],
      incompleteHistory ? undefined : pendingHashes
    ) as IEvmTransactionResponse[];
    if (explorerHasMore !== undefined)
      markEvmExplorerHasMore(processedTransactions, explorerHasMore);
    return incompleteHistory
      ? markEvmHistoryIncomplete(processedTransactions)
      : processedTransactions;
  };

  return {
    getUserTransactionByDefaultProvider,
    pollingEvmTransactions,
    fetchTransactionsFromAPI,
    fetchTransactionsPageFromAPI,
    fetchTransactionDetailsFromAPI,
    testExplorerApi, // Export the test function
  };
};

export default EvmTransactionsController;
