import { createRoutescanFetch } from '../../../../source/shared/evmExplorer.ts';
import {
  parseErc20Text,
  parseErc20Units,
  type Erc20Metadata,
} from '../../../../source/shared/erc20.ts';
import { projectOwnedNftRow } from '../../../../source/shared/ownedNftRow.ts';
import { fetchOwnedTokenRows } from '../../../../source/utils/tokenDiscovery.ts';
import {
  abortable,
  boundedResponseText,
  cancelResponseBody,
  ResponseSizeLimitError,
} from '../platformRpc.ts';
import type { WalletHttpFetch } from '../platform/httpPolicy.ts';
import { normalizeErc20Address, parseErc20Metadata } from './erc20Metadata.ts';

const MAX_PAGE_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024;
const MAX_ROWS = 1000;
const MAX_SUGGESTIONS = 20;

export type OwnedTokenSuggestions = Readonly<{
  tokens: readonly Pick<Erc20Metadata, 'contractAddress' | 'name' | 'symbol'>[];
  collectibles?: readonly OwnedCollectibleSuggestion[];
  limited: boolean;
}>;

export type OwnedCollectibleSuggestion = Readonly<{
  contractAddress: string;
  name: string;
  tokenStandard: 'ERC-721' | 'ERC-1155';
  tokenId?: string;
  units: string;
}>;

export type OwnedTokenReader = (
  scope: Readonly<{
    apiUrl: string;
    chainId: number;
    address: string;
    collectiblesOnly?: true;
  }>,
  saved: ReadonlySet<string>,
  signal: AbortSignal,
  assertCurrent: () => void
) => Promise<OwnedTokenSuggestions>;

function selectTokenSuggestions(
  rows: readonly Record<string, unknown>[],
  seen: Set<string>,
  tokens: OwnedTokenSuggestions['tokens'][number][]
): boolean {
  for (const row of rows) {
    if (
      !row ||
      (row.type !== undefined && row.type !== 'ERC-20') ||
      row.id !== undefined
    )
      continue;
    try {
      const balance = Number.isSafeInteger(row.balance)
        ? String(row.balance)
        : row.balance;
      if (parseErc20Units(balance) === '0') continue;
      const { contractAddress, name, symbol } = parseErc20Metadata({
        contractAddress: row.contractAddress,
        name: row.name,
        symbol: row.symbol,
        decimals:
          typeof row.decimals === 'string' &&
          /^[0-9]{1,3}$/.test(row.decimals)
            ? Number(row.decimals)
            : row.decimals,
      });
      if (seen.has(contractAddress)) continue;
      if (tokens.length === MAX_SUGGESTIONS) return true;
      seen.add(contractAddress);
      tokens.push(Object.freeze({ contractAddress, name, symbol }));
    } catch {
      // Malformed provider rows are not suggestions.
    }
  }
  return false;
}

function selectCollectibleSuggestions(
  rows: readonly Record<string, unknown>[],
  chainId: number,
  seen: Set<string>,
  collectibles: OwnedCollectibleSuggestion[]
): boolean {
  for (const row of rows) {
    const item = projectOwnedNftRow(row, chainId);
    if (!item || seen.has(item.id)) continue;
    try {
      const raw =
        item.tokenStandard === 'ERC-1155' ? item.rawBalance : row.balance;
      const units = parseErc20Units(
        typeof raw === 'number' && Number.isSafeInteger(raw)
          ? String(raw)
          : raw
      );
      if (units === '0') continue;
      const contractAddress = normalizeErc20Address(item.contractAddress);
      let name = 'Collectible';
      try {
        name = parseErc20Text(item.name, 'name');
      } catch {
        /* Local fallback. */
      }
      if (collectibles.length === MAX_SUGGESTIONS) return true;
      seen.add(item.id);
      collectibles.push(
        Object.freeze({
          contractAddress,
          name,
          tokenStandard: item.tokenStandard,
          tokenId: item.tokenId,
          units,
        })
      );
    } catch {
      /* Malformed provider rows are not suggestions. */
    }
  }
  return false;
}

/** One operation's indexer observations. Only its contract address can enter review. */
export function createOwnedTokenReader(
  fetcher: WalletHttpFetch
): OwnedTokenReader {
  // A stalled transport cannot hold the shared per-reader Routescan pacing queue.
  const routescan = createRoutescanFetch((url, init) => {
    const signal = init.signal!;
    if (signal.aborted) return Promise.reject(new Error('CANCELLED'));
    return abortable(fetcher(url, init), signal);
  });

  return async ({ apiUrl, address, chainId, collectiblesOnly }, saved, signal, assertCurrent) => {
    const api = new URL(apiUrl);
    if (api.protocol !== 'https:' || api.username || api.password || api.hash)
      throw new Error('Invalid explorer API');
    const current = () => {
      assertCurrent();
      if (signal.aborted) throw new Error('CANCELLED');
    };
    current();
    let bytes = 0, checked = 0, stopped = false;
    const seen = new Set(collectiblesOnly ? undefined : saved);
    const tokens: OwnedTokenSuggestions['tokens'][number][] = [];
    const collectibles: OwnedCollectibleSuggestion[] = [];
    const selectPage = (rows: readonly Record<string, unknown>[]) => {
      const page = checked ? rows.slice(checked) : rows;
      checked = rows.length;
      return collectiblesOnly
        ? selectCollectibleSuggestions(page, chainId, seen, collectibles)
        : selectTokenSuggestions(page, seen, tokens);
    };
    const rows = await fetchOwnedTokenRows(apiUrl, address, chainId, !!collectiblesOnly, {
      signal,
      collectiblesOnly,
      stopTokenPages(rows) {
        stopped = selectPage(rows) || tokens.length === MAX_SUGGESTIONS;
        return stopped;
      },
      async fetch(url, init, paced) {
        current();
        if (new URL(url).origin !== api.origin)
          throw new Error('Explorer API changed');
        const options: RequestInit = {
          ...init,
          method: 'GET',
          credentials: 'omit',
          redirect: 'error',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
        };
        const response = await abortable(
          paced ? routescan(url, options, current) : fetcher(url, options),
          signal
        );
        try {
          current();
          if (response.redirected || (response.url && response.url !== url))
            throw new Error('Explorer API changed');
        } catch (error) {
          cancelResponseBody(response);
          throw error;
        }
        if (!response.ok) cancelResponseBody(response);
        return response;
      },
      async readJson(response) {
        current();
        const text = await boundedResponseText(
          response,
          signal,
          MAX_PAGE_BYTES,
          (size) => {
            bytes += size;
            if (bytes > MAX_TOTAL_BYTES) throw new ResponseSizeLimitError();
          }
        );
        current();
        return JSON.parse(text);
      },
    });
    current();
    if (rows.length > MAX_ROWS) throw new Error('Too many token holdings');
    const limited = stopped || selectPage(rows);
    return Object.freeze({
      tokens: Object.freeze(tokens),
      ...(collectiblesOnly ? { collectibles: Object.freeze(collectibles) } : {}),
      limited,
    });
  };
}
