/* eslint-disable camelcase -- Explorer receipt field uses txreceipt_status. */
import { KeyringAccountType } from 'types/network';
import { EVM_TRANSACTION_HISTORY_SOURCE } from 'utils/evmNonce';
import {
  buildEvmMinedNonceIndex,
  getEvmSettlementStatus,
  hasEvmCancellationIntent,
} from 'utils/evmReplacement';

import reducer, {
  setAccountTransactions,
  setSingleTransactionToState,
} from './index';
import { TransactionsType } from './types';

const CHAIN = 5700;
const SENDER = `0x${'11'.repeat(20)}`;
const RECIPIENT = `0x${'22'.repeat(20)}`;
const SMART = `0x${'33'.repeat(20)}`;
const hash = (byte: string) => `0x${byte.repeat(64)}`;
const ROOT = hash('a');
const PARENT = hash('b');
const WINNER = hash('c');
const tx = (txHash: string, fields: any = {}) => ({
  hash: txHash,
  chainId: CHAIN,
  from: SENDER,
  to: RECIPIENT,
  nonce: 8,
  value: '1000000000000000000',
  type: 2,
  r: '0xabc',
  s: '0xdef',
  v: 1,
  blockNumber: null,
  confirmations: 0,
  ...fields,
});
const initial = () => reducer(undefined, { type: 'test/init' });
const rows = (
  state: ReturnType<typeof reducer>,
  accountType = KeyringAccountType.HDAccount
) => state.accountTransactions[accountType][0].ethereum[CHAIN] as any[];
const insert = (
  state: ReturnType<typeof reducer>,
  transaction: any,
  accountType = KeyringAccountType.HDAccount
) =>
  reducer(
    state,
    setSingleTransactionToState({
      accountId: 0,
      accountType,
      chainId: CHAIN,
      networkType: TransactionsType.Ethereum,
      transaction,
    })
  );
const refresh = (
  state: ReturnType<typeof reducer>,
  transactions: any[],
  accountType = KeyringAccountType.HDAccount
) =>
  reducer(
    state,
    setAccountTransactions({
      accountId: 0,
      accountType,
      chainId: CHAIN,
      networkType: TransactionsType.Ethereum,
      transactions,
    })
  );
const root = (fields: any = {}) =>
  tx(ROOT, { isReplaced: true, status: 'replaced', ...fields });
const localWinner = (fields: any = {}) =>
  tx(WINNER, {
    to: SENDER,
    value: '0',
    isCancel: true,
    isSpeedUp: true,
    replacesHash: PARENT,
    replacementRootHash: ROOT,
    ...fields,
  });
// Explorer refreshes may omit local intent and previously verified type/signature.
const incomingWinner = (fields: any = {}) => ({
  hash: WINNER,
  chainId: CHAIN,
  from: SENDER,
  to: SENDER,
  nonce: '0x8',
  value: '0',
  blockNumber: 123,
  confirmations: 2,
  txreceipt_status: '1',
  historySource: EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTransaction,
  ...fields,
});
const settlement = (
  transaction: any,
  state: ReturnType<typeof reducer>,
  accountType = KeyringAccountType.HDAccount
) =>
  getEvmSettlementStatus(
    transaction,
    CHAIN,
    buildEvmMinedNonceIndex(rows(state, accountType), CHAIN)
  );

describe('replacement history reducer refresh', () => {
  it.each([undefined, SMART])(
    'preserves the original own mined receipt when a duplicate single pending RPC read arrives (AA owner %s)',
    (owner) => {
      const accountType = owner
        ? KeyringAccountType.SmartAccount
        : KeyringAccountType.HDAccount;
      const metadata = owner ? { smartAccountExecutionFrom: owner } : {};
      const minedFields = {
        blockNumber: '0x7b',
        blockHash: hash('d'),
        confirmations: 5,
        success: true,
        isError: '0',
        txreceipt_status: '0x1',
        logs: [{ address: SENDER, topics: [hash('f')], data: '0x01' }],
      };
      let state = insert(
        initial(),
        root({ ...minedFields, ...metadata }),
        accountType
      );
      // A delayed provider read carries the same outer hash/hex nonce, but no
      // receipt or wallet-purpose metadata. It cannot demote the known receipt.
      state = insert(
        state,
        tx(ROOT, {
          nonce: '0x8',
          blockNumber: null,
          blockHash: null,
          confirmations: 0,
          success: null,
          isError: null,
          txreceipt_status: null,
          logs: [],
        }),
        accountType
      );
      expect(rows(state, accountType)).toHaveLength(1);
      const original = rows(state, accountType)[0];
      expect(original).toMatchObject({ ...minedFields, ...metadata });
      expect(settlement(original, state, accountType)).toBe('confirmed');
    }
  );

  it.each([undefined, SMART])(
    'drops a stale pending descendant after its parent mines and never revives the root when that winner leaves the history window (AA owner %s)',
    (owner) => {
      const accountType = owner
        ? KeyringAccountType.SmartAccount
        : KeyringAccountType.HDAccount;
      const metadata = owner ? { smartAccountExecutionFrom: owner } : {};
      const winner = localWinner({
        replacesHash: ROOT,
        ...metadata,
      });
      const staleChild = tx(PARENT, {
        to: SENDER,
        value: '0',
        nonce: '0x8',
        isCancel: true,
        isSpeedUp: true,
        replacesHash: WINNER,
        replacementRootHash: ROOT,
        ...metadata,
      });
      let state = insert(initial(), root(metadata), accountType);
      state = insert(state, winner, accountType);
      state = insert(state, staleChild, accountType);
      // Explorer refresh omits both the child's known wallet link and AA owner.
      const incomingChild = tx(PARENT, {
        to: SENDER,
        value: '0',
        nonce: '0x8',
        historySource: EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTransaction,
      });
      state = refresh(state, [incomingWinner(), incomingChild], accountType);
      const replacedOriginal = rows(state, accountType).find(
        (row) => row.hash === ROOT
      );
      expect(replacedOriginal).toBeDefined();
      expect(settlement(replacedOriginal, state, accountType)).toBe('replaced');
      const retainedStaleChild = rows(state, accountType).some(
        (row) => row.hash === PARENT
      );

      // Rehydrate actual reducer state before the next shortened history page.
      state = JSON.parse(JSON.stringify(state));
      const unrelated = tx(hash('d'), {
        nonce: '0x9',
        blockNumber: 124,
        confirmations: 1,
        txreceipt_status: '1',
      });
      state = refresh(state, [incomingChild, unrelated], accountType);
      expect(rows(state, accountType).map((row) => row.hash)).toEqual([
        unrelated.hash,
      ]);
      expect(retainedStaleChild).toBe(false);
    }
  );

  it('keeps a valid pending row when only a different outer payer has a higher mined nonce', () => {
    const pending = tx(ROOT, { nonce: '0x8' });
    let state = insert(initial(), pending);
    state = refresh(state, [
      pending,
      tx(WINNER, {
        from: RECIPIENT,
        nonce: '0x9',
        blockNumber: 124,
        confirmations: 1,
        txreceipt_status: '1',
      }),
    ]);
    const preserved = rows(state).find((row) => row.hash === ROOT);
    expect(preserved).toMatchObject(pending);
    expect(settlement(preserved, state)).toBe('pending');
  });

  it.each([
    { historySource: EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTokenTransfer },
    { type: '0x7f' },
  ])(
    'keeps a valid pending row when a higher mined nonce comes only from an untrusted history placeholder %j',
    (fields) => {
      const pending = tx(ROOT, { nonce: '0x8' });
      let state = insert(initial(), pending);
      state = refresh(state, [
        pending,
        tx(WINNER, {
          nonce: '0x9',
          blockNumber: 124,
          confirmations: 1,
          txreceipt_status: '1',
          ...fields,
        }),
      ]);
      const preserved = rows(state).find((row) => row.hash === ROOT);
      expect(preserved).toMatchObject(pending);
      expect(settlement(preserved, state)).toBe('pending');
    }
  );

  it('does not retain a mined original with a stale replacement marker solely because an unmined child remains', () => {
    const original = root({
      blockNumber: 124,
      confirmations: 1,
      txreceipt_status: '1',
    });
    let state = insert(
      insert(initial(), original),
      localWinner({ replacesHash: ROOT })
    );
    expect(settlement(original, state)).toBe('confirmed');
    state = refresh(state, []);
    expect(rows(state).some((row) => row.hash === WINNER)).toBe(true);
    expect(rows(state).some((row) => row.hash === ROOT)).toBe(false);
  });

  it('retains the original as replacement pending when its child has only weak confirmation and default block-hash hints', () => {
    let state = insert(
      insert(initial(), root()),
      localWinner({ replacesHash: ROOT })
    );
    state = refresh(state, [
      incomingWinner({
        blockNumber: null,
        confirmations: 1,
        blockHash: hash('0'),
      }),
    ]);
    const original = rows(state).find((row) => row.hash === ROOT);
    const child = rows(state).find((row) => row.hash === WINNER);
    expect(original).toBeDefined();
    expect(buildEvmMinedNonceIndex(rows(state), CHAIN).size).toBe(0);
    expect(settlement(original, state)).toBe('replacementPending');
    expect(settlement(child, state)).toBe('pending');
  });

  it('retains the original across child-only pending and mined refreshes with the correct settlement', () => {
    let state = insert(
      insert(initial(), root()),
      localWinner({ replacesHash: ROOT })
    );
    state = refresh(state, [
      incomingWinner({ blockNumber: null, confirmations: 0 }),
    ]);
    let original = rows(state).find((row) => row.hash === ROOT);
    expect(original).toBeDefined();
    expect(settlement(original, state)).toBe('replacementPending');
    expect(
      settlement(
        rows(state).find((row) => row.hash === WINNER),
        state
      )
    ).toBe('pending');
    state = refresh(state, [incomingWinner()]);
    original = rows(state).find((row) => row.hash === ROOT);
    expect(original).toBeDefined();
    expect(settlement(original, state)).toBe('replaced');
    expect(
      settlement(
        rows(state).find((row) => row.hash === WINNER),
        state
      )
    ).toBe('confirmed');
  });

  it('carries recorded cancellation intent through child-only refreshes and removes a mined-losing legacy ancestor', () => {
    const recordedCancel = tx(PARENT, {
      isCancel: true,
      isReplaced: true,
      status: 'replaced',
      replacesHash: ROOT,
      to: SENDER,
      value: '0',
    });
    const legacySpeedup = localWinner({
      isCancel: undefined,
      replacementRootHash: undefined,
    });
    let state = insert(
      insert(insert(initial(), root()), recordedCancel),
      legacySpeedup
    );
    for (const incoming of [
      incomingWinner({ blockNumber: null, confirmations: 0 }),
      incomingWinner({ blockNumber: null, confirmations: 0 }),
      incomingWinner(),
    ]) {
      state = refresh(state, [incoming]);
      const speedup = rows(state).find((row) => row.hash === WINNER);
      expect(speedup.replacesHash).toBe(PARENT);
      expect(speedup.isCancel).toBe(true);
      expect(hasEvmCancellationIntent(speedup, rows(state), CHAIN)).toBe(true);
      expect(rows(state).some((row) => row.hash === ROOT)).toBe(true);
      if (incoming.blockNumber)
        expect(rows(state).some((row) => row.hash === PARENT)).toBe(false);
    }
    const original = rows(state).find((row) => row.hash === ROOT);
    expect(original).toBeDefined();
    expect(settlement(original, state)).toBe('replaced');
  });

  it.each([
    [undefined, 'intermediate cancellation'],
    [SMART, 'intermediate cancellation'],
    [undefined, 'latest speedup'],
    [SMART, 'latest speedup'],
  ])(
    'retains pending cancellation metadata across popup rehydration until %s owner / %s wins',
    (owner, winningAttempt) => {
      const accountType = owner
        ? KeyringAccountType.SmartAccount
        : KeyringAccountType.HDAccount;
      const metadata = owner ? { smartAccountExecutionFrom: owner } : {};
      const cancellationHash = hash('d');
      const cancellation = tx(cancellationHash, {
        to: SENDER,
        value: '0',
        isCancel: true,
        isReplaced: true,
        status: 'replaced',
        replacesHash: PARENT,
        replacementRootHash: ROOT,
        ...metadata,
      });
      const pendingSpeedup = incomingWinner({
        blockNumber: null,
        confirmations: 0,
      });
      let state = insert(initial(), root(metadata), accountType);
      state = insert(
        state,
        tx(PARENT, {
          isSpeedUp: true,
          isReplaced: true,
          status: 'replaced',
          replacesHash: ROOT,
          replacementRootHash: ROOT,
          ...metadata,
        }),
        accountType
      );
      state = insert(state, cancellation, accountType);
      state = insert(
        state,
        localWinner({ replacesHash: cancellationHash, ...metadata }),
        accountType
      );

      // The provider only returns the newest pending attempt; another attempt
      // with this nonce can still mine. Closing the popup must preserve intent.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        state = refresh(state, [pendingSpeedup], accountType);
        state = JSON.parse(JSON.stringify(state));
        const retainedCancel = rows(state, accountType).find(
          (row) => row.hash === cancellationHash
        );
        expect(retainedCancel).toMatchObject({
          isCancel: true,
          replacesHash: PARENT,
          replacementRootHash: ROOT,
          type: 2,
          r: '0xabc',
          s: '0xdef',
          v: 1,
          ...metadata,
        });
        expect(settlement(retainedCancel, state, accountType)).toBe(
          'replacementPending'
        );
      }

      const cancellationWon = winningAttempt === 'intermediate cancellation';
      const minedHash = cancellationWon ? cancellationHash : WINNER;
      const losingHash = cancellationWon ? WINNER : cancellationHash;
      // Both explorer rows omit wallet intent, type and signatures. Previously
      // recorded metadata must bind to the winning hash, never to its sibling.
      state = refresh(
        state,
        [
          incomingWinner({ hash: minedHash }),
          incomingWinner({
            hash: losingHash,
            blockNumber: null,
            confirmations: 0,
          }),
        ],
        accountType
      );
      expect(
        rows(state, accountType)
          .map((row) => row.hash)
          .sort()
      ).toEqual([ROOT, minedHash].sort());
      const winner = rows(state, accountType).find(
        (row) => row.hash === minedHash
      );
      expect(winner).toMatchObject({
        isCancel: true,
        replacementRootHash: ROOT,
        type: 2,
        r: '0xabc',
        s: '0xdef',
        v: 1,
        ...metadata,
      });
      expect(Boolean(winner.isSpeedUp)).toBe(!cancellationWon);
      expect(settlement(winner, state, accountType)).toBe('confirmed');
      expect(
        settlement(
          rows(state, accountType).find((row) => row.hash === ROOT),
          state,
          accountType
        )
      ).toBe('replaced');
    }
  );

  it.each([undefined, SMART])(
    'retains the public root and metadata when a strong outer winner refresh omits intent/type/signature (AA owner %s)',
    (owner) => {
      const metadata = owner ? { smartAccountExecutionFrom: owner } : {};
      const old = root(metadata);
      let state = insert(insert(initial(), old), localWinner(metadata));
      for (let attempt = 0; attempt < 2; attempt += 1) {
        state = refresh(state, [incomingWinner()]);
        expect(rows(state)).toHaveLength(2);
        const preservedRoot = rows(state).find((row) => row.hash === ROOT);
        const winner = rows(state).find((row) => row.hash === WINNER);
        expect(preservedRoot).toMatchObject({ hash: ROOT, isReplaced: true });
        expect(winner).toMatchObject({
          isCancel: true,
          isSpeedUp: true,
          replacesHash: PARENT,
          replacementRootHash: ROOT,
          type: 2,
          r: '0xabc',
          s: '0xdef',
          v: 1,
          replacementIndexed: true,
          blockNumber: 123,
          ...(owner ? { smartAccountExecutionFrom: owner } : {}),
        });
        expect(settlement(preservedRoot, state)).toBe('replaced');
        expect(settlement(winner, state)).toBe('confirmed');
      }
    }
  );

  it.each([undefined, SMART])(
    'removes the root tombstone when its indexed winner leaves the refreshed history (AA owner %s)',
    (owner) => {
      const metadata = owner ? { smartAccountExecutionFrom: owner } : {};
      let state = insert(
        insert(initial(), root(metadata)),
        localWinner(metadata)
      );
      state = refresh(state, [incomingWinner()]);
      expect(rows(state).some((row) => row.hash === ROOT)).toBe(true);
      state = refresh(state, []);
      expect(rows(state).some((row) => row.hash === WINNER)).toBe(false);
      expect(rows(state).some((row) => row.hash === ROOT)).toBe(false);
    }
  );

  it.each([
    { from: RECIPIENT },
    { nonce: 9 },
    { chainId: 57 },
    { historySource: EVM_TRANSACTION_HISTORY_SOURCE.ExplorerTokenTransfer },
    { type: '0x7f' },
    { r: '0x0', s: '0x0', v: '0x0' },
  ])(
    'does not prove nonce replacement from an incompatible mined row %j',
    (fields) => {
      const old = root();
      let state = insert(insert(initial(), old), localWinner());
      state = refresh(state, [incomingWinner(fields)]);
      const trackedRoot = rows(state).find((row) => row.hash === ROOT) || old;
      expect(settlement(trackedRoot, state)).toBe('replacementPending');
    }
  );

  it.each(['1', '0'])(
    'uses the original mined receipt %s despite the earlier replacement marker',
    (receipt) => {
      let state = insert(initial(), root());
      state = insert(
        state,
        tx(WINNER, {
          isCancel: true,
          replacesHash: ROOT,
          replacementRootHash: ROOT,
        })
      );
      state = refresh(state, [
        tx(ROOT, {
          blockNumber: 124,
          confirmations: 2,
          txreceipt_status: receipt,
        }),
      ]);
      expect(rows(state)).toHaveLength(1);
      expect(rows(state)[0].isReplaced).toBe(false);
      expect(rows(state)[0].status).not.toBe('replaced');
      expect(settlement(rows(state)[0], state)).toBe(
        receipt === '1' ? 'confirmed' : 'failed'
      );
    }
  );

  it('prioritizes the original own mined receipt and drops a losing attempt included in the incoming history', () => {
    const attemptedCancel = tx(WINNER, {
      isCancel: true,
      replacesHash: ROOT,
      replacementRootHash: ROOT,
    });
    let state = insert(insert(initial(), root()), attemptedCancel);
    state = refresh(state, [
      tx(ROOT, { blockNumber: 124, confirmations: 1, txreceipt_status: '1' }),
      attemptedCancel,
    ]);
    expect(
      settlement(
        rows(state).find((row) => row.hash === ROOT),
        state
      )
    ).toBe('confirmed');
    expect(rows(state).some((row) => row.hash === WINNER)).toBe(false);
  });
});

it.each([30, 35, 60])(
  'caps a new insertion at 30 when the existing history contains %s rows',
  (count) => {
    const existing = Array.from({ length: count }, (_value, index) =>
      tx(`0x${(index + 100).toString(16).padStart(64, '0')}`, {
        nonce: index + 10,
        blockNumber: index + 100,
        confirmations: 1,
      })
    );
    let state = refresh(initial(), existing);
    expect(rows(state)).toHaveLength(count);
    const newRow = tx(ROOT);
    state = insert(state, newRow);
    expect(rows(state)).toHaveLength(30);
    expect(rows(state)[0].hash).toBe(ROOT);
    expect(
      rows(state)
        .slice(1)
        .map((row) => row.hash)
    ).toEqual(existing.slice(0, 29).map((row) => row.hash));
    state = insert(state, { ...newRow, isCancel: true });
    expect(rows(state)).toHaveLength(30);
    expect(rows(state)[0].isCancel).toBe(true);
  }
);

it.each([
  ['confirmed', '1'],
  ['failed', '0'],
] as const)(
  'retains an older Smart-account %s outcome beyond 30 sends, refresh and reopen',
  (status, receiptStatus) => {
    const oldest = tx(ROOT, {
      smartAccountExecutionFrom: SMART,
      blockNumber: 100,
      blockHash: hash('d'),
      confirmations: 1,
      txreceipt_status: receiptStatus,
      input: '0x1234',
    });
    let state = insert(initial(), oldest, KeyringAccountType.SmartAccount);
    for (let index = 0; index < 50; index++)
      state = insert(
        state,
        tx(`0x${(index + 100).toString(16).padStart(64, '0')}`, {
          nonce: index + 10,
          smartAccountExecutionFrom: SMART,
          blockNumber: index + 101,
          confirmations: 1,
          txreceipt_status: '1',
        }),
        KeyringAccountType.SmartAccount
      );

    expect(rows(state, KeyringAccountType.SmartAccount)).toHaveLength(51);
    expect(rows(state, KeyringAccountType.SmartAccount).at(-1)).toEqual(oldest);

    // The existing log cursor only returns recent rows; reopening restores
    // the persisted public history before the older saved page is requested.
    state = structuredClone(state);
    state = refresh(
      state,
      rows(state, KeyringAccountType.SmartAccount).slice(0, 30),
      KeyringAccountType.SmartAccount
    );
    const retained = rows(state, KeyringAccountType.SmartAccount).find(
      (row) => row.hash === ROOT
    );
    expect(retained).toEqual(oldest);
    expect(settlement(retained, state, KeyringAccountType.SmartAccount)).toBe(
      status
    );

    // Preserving a row never overrides a new observation of the same hash.
    state = refresh(
      state,
      [
        {
          ...oldest,
          blockNumber: null,
          blockHash: null,
          confirmations: 0,
          txreceipt_status: null,
        },
      ],
      KeyringAccountType.SmartAccount
    );
    expect(
      settlement(
        rows(state, KeyringAccountType.SmartAccount).find(
          (row) => row.hash === ROOT
        ),
        state,
        KeyringAccountType.SmartAccount
      )
    ).toBe('pending');
  }
);

it('preserves Smart history when an ordinary incoming row advances the recent window', () => {
  const oldest = tx(ROOT, {
    smartAccountExecutionFrom: SMART,
    blockNumber: 100,
    confirmations: 1,
    txreceipt_status: '1',
  });
  const recent = Array.from({ length: 30 }, (_value, index) =>
    tx(`0x${(index + 100).toString(16).padStart(64, '0')}`)
  );
  const state = insert(refresh(initial(), [...recent, oldest]), tx(WINNER));
  expect(rows(state)).toHaveLength(31);
  expect(rows(state).at(-1)).toEqual(oldest);
  expect(
    rows(state).filter((row) => !row.smartAccountExecutionFrom)
  ).toHaveLength(30);
});

const inboundPending = (length: number) =>
  Array.from({ length }, (_, i) => ({
    from: RECIPIENT,
    to: SENDER,
    nonce: i,
    confirmations: 0,
    hash: '0x' + (i + 1).toString(16).padStart(64, '0'),
    historySource: EVM_TRANSACTION_HISTORY_SOURCE.ExplorerPending,
  }));

it.each([true, false])(
  'keeps one observed winner with its root when explorer pending rows fill the page (cancel=%s)',
  (cancel) => {
    const child = localWinner({
      replacesHash: ROOT,
      isCancel: cancel,
      to: cancel ? SENDER : RECIPIENT,
    });
    const pending = inboundPending(30);
    const incoming = incomingWinner({ to: child.to });
    let state = insert(insert(initial(), root()), child);
    for (let i = 0; i < 2; i++) {
      state = refresh(state, [...pending, incoming]);
      const page = rows(state);
      const original = page.find((row) => row.hash === ROOT);
      const winner = page.find((row) => row.hash === WINNER);
      expect(page).toHaveLength(30);
      expect(new Set(page.map((row) => row.hash)).size).toBe(30);
      expect(settlement(original, state)).toBe('replaced');
      expect(settlement(winner, state)).toBe('confirmed');
      expect(winner).toMatchObject({
        isSpeedUp: true,
        replacesHash: ROOT,
        type: 2,
      });
      expect(Boolean(winner.isCancel)).toBe(cancel);
      state = structuredClone(state);
    }
  }
);

it('keeps a Smart outcome exactly once if a local send displaces it on insertion', () => {
  const pending = inboundPending(28);
  const smart = tx(PARENT, {
    smartAccountExecutionFrom: SMART,
    blockNumber: 20,
    confirmations: 1,
    txreceipt_status: '1',
  });
  const legacy = tx(ROOT, {
    data: '0x',
    historySource: EVM_TRANSACTION_HISTORY_SOURCE.ExplorerPending,
  });
  const state = insert(
    refresh(initial(), [...pending, smart, legacy]),
    tx(WINNER, { nonce: 9 })
  );
  expect(rows(state)).toHaveLength(31);
  expect(rows(state).filter((row) => row.hash === PARENT)).toEqual([smart]);
  expect(rows(state).find((row) => row.hash === ROOT)).toEqual(legacy);
  expect(rows(state)[0].hash).toBe(WINNER);
});
