import { randomBytes, webcrypto } from 'crypto';
import { HDNodeWallet, Mnemonic, dataLength, toQuantity } from 'ethers';

import { decodeFrameTransaction } from './eip8141Frame.mjs';
import { fixture } from './frameRpc.fixture';
import { openFrameSite } from './frameSiteService';
import {
  frameOwnerSlots,
  guardianHdSlots,
  rememberGuardianCreation,
  takeGuardianCreation,
} from './guardianOrigin';
import { localPaymentLock } from './privateReceiptJournal';
import type { UtxoCompactStore } from './utxoCompactSuccessor';

const chains = [57, 5700, 5757] as const;
const key = {
  role: 'owner' as const,
  generation: BigInt(0),
  rotation: BigInt(1),
};

async function deployed(chain: (typeof chains)[number]) {
  const { options, state, broadcasts, jobs } = fixture(chain);
  // Do not exercise a one-time signing position on two different vectors.
  const phrase = Mnemonic.fromEntropy(randomBytes(16)).phrase;
  const account = {
    ...options,
    address: HDNodeWallet.fromPhrase(phrase).address,
    phrase,
  };
  Object.assign(state.block, { gasLimit: toQuantity(100000000) });
  state.balance = toQuantity(BigInt('1000000000000000000000'));
  const sender = await (await openFrameSite(account)).confirm();
  const entries = new Map<string, string>();
  const store: UtxoCompactStore = {
    async update(row, change) {
      const next = change(entries.get(row));
      if (next === undefined) return false;
      entries.set(row, next);
      return true;
    },
  };
  const generator = {};
  const vault = '03'.repeat(16);
  rememberGuardianCreation(generator, phrase);
  await takeGuardianCreation(generator, phrase, true)!(
    store,
    vault,
    options.current
  );
  const history = new Map<string, string>();
  const journal = {
    crypto: webcrypto as unknown as Crypto,
    lock: localPaymentLock(),
    read: async (id: string) => history.get(id) ?? null,
    write: async (id: string, sealed: string) => {
      history.set(id, sealed);
    },
  };
  const guardian = () =>
    guardianHdSlots(store, vault, phrase, options.current)(0);
  const nevm = frameOwnerSlots(store, vault, phrase, options.current);
  let position: ReturnType<typeof nevm> | undefined;
  const grant = () =>
    chain === 5757
      ? { guardianSlots: guardian() }
      : {
          slotsFor(...args: Parameters<typeof nevm>) {
            position = nevm(...args);
            return position;
          },
        };
  const available = () =>
    chain === 5757 ? guardian().guardianNext(undefined, key) : position!.next();
  const displace = () =>
    chain === 5757
      ? guardian().consumeGuardian(undefined, key, 0)
      : position!.reserve();
  const prepare = (id: string, data = '0x1100') =>
    openFrameSite({
      ...account,
      transaction: {
        method: 'wallet_sendCalls',
        sender,
        journal,
        ...grant(),
        params: [
          {
            version: '2.0.0',
            id,
            chainId: toQuantity(chain),
            from: sender,
            atomicRequired: true,
            calls: [
              { to: '0x' + '11'.repeat(20), data },
              { to: '0x' + '12'.repeat(20), value: '0x2' },
            ],
          },
        ],
      },
    });
  const size = (raw: string) =>
    dataLength(decodeFrameTransaction(raw).frames[0].data) - 112;
  const compact = (session: Awaited<ReturnType<typeof prepare>>) =>
    session.view.rows.some((row) => row.value === 'Compact · 548 bytes');
  const birth = await prepare('0x01');
  expect(compact(birth)).toBe(false);
  await birth.confirm();
  expect(size(broadcasts[0])).toBe(5777);
  const first = decodeFrameTransaction(broadcasts[0]);
  Object.assign(state, {
    deployed: true,
    rotation: 1,
    commitment: '0x' + first.frames[3].data.slice(-64),
  });
  return {
    available,
    displace,
    entries,
    history,
    account,
    state,
    prepare,
    broadcasts,
    jobs,
    size,
    compact,
  };
}

afterEach(() => jest.restoreAllMocks());

it.each(chains)(
  'reserves a shared compact position and retries identical signed batch bytes on %s',
  async (chain) => {
    const {
      available,
      state,
      prepare,
      broadcasts,
      jobs,
      size,
      compact,
      history,
    } = await deployed(chain);
    const first = await prepare('0x02');
    const other = await prepare('0x03', '0x22');
    expect(compact(first)).toBe(true);
    expect(compact(other)).toBe(true);
    expect(await available()).toBe(0);
    state.lost = true;
    await expect(first.confirm()).rejects.toThrow();
    expect(await available()).toBeNull();
    await expect(other.confirm()).rejects.toThrow(/another submission/i);
    state.lost = false;
    expect(size(broadcasts[1])).toBe(548);
    const fee = state.block.baseFeePerGas;
    state.block.baseFeePerGas = toQuantity(4000000000);
    const repriced = await prepare('0x07');
    expect(repriced.view.button).toBe('Replace');
    expect(compact(repriced)).toBe(false);
    repriced.close();
    state.block.baseFeePerGas = fee;
    const retry = await prepare('0x04');
    expect(retry.view.button).toBe('Resubmit');
    await retry.confirm();
    expect(broadcasts[2]).toBe(broadcasts[1]);
    const retry2 = await prepare('0x05');
    const saved = new Map(history);
    history.clear();
    await expect(retry2.confirm()).rejects.toThrow(/another submission/i);
    for (const [k, v] of saved) history.set(k, v);
    const changed = await prepare('0x06', '0x22');
    expect(changed.view.button).toBe('Replace');
    expect(compact(changed)).toBe(false);
    await changed.confirm();
    expect(size(broadcasts[3])).toBe(5777);
    expect(jobs.filter((j) => j.startsWith('sign'))).toEqual([
      'signRegtestShrincsPayment',
      'signGuardianFrame',
      'signRegtestShrincsPayment',
    ]);
  },
  45000
);

it.each(chains)(
  'burns the batch slot before worker dispatch even on a lost signature reply on %s',
  async (chain) => {
    const { account, prepare, available, broadcasts, compact, size } =
      await deployed(chain);
    const run = account.run;
    account.run = async (job, check) => {
      if (job.type === 'signGuardianFrame') {
        expect(await available()).toBeNull();
        await run(job, check);
        throw Error('Worker stopped after signing.');
      }
      return run(job, check);
    };
    const first = await prepare('0x02');
    expect(compact(first)).toBe(true);
    await expect(first.confirm()).rejects.toThrow(/worker stopped/i);
    expect(broadcasts).toHaveLength(1);
    const fresh = await prepare('0x02');
    expect(compact(fresh)).toBe(false);
    await fresh.confirm();
    expect(size(broadcasts[1])).toBe(5777);
  },
  45000
);

it.each(chains)(
  'requires finalized owners and the same unspent wallet slot at confirmation on %s',
  async (chain) => {
    const {
      account,
      displace,
      prepare,
      available,
      broadcasts,
      compact,
      jobs,
      entries,
    } = await deployed(chain);
    let finality = false;
    const fetch = account.fetch;
    const transport = async (url: string, init: RequestInit) => {
      if (!finality && String(init.body).includes('"finalized"'))
        throw Error('No finalized block');
      return fetch(url, init);
    };
    account.fetch = Object.assign(transport, fetch);
    const early = await prepare('0x02');
    expect(compact(early)).toBe(false);
    early.close();
    finality = true;
    const good = await prepare('0x03');
    expect(compact(good)).toBe(true);
    finality = false;
    await expect(good.confirm()).rejects.toThrow();
    expect(await available()).toBe(0);
    finality = true;
    const stale = await prepare('0x04');
    await displace();
    await expect(stale.confirm()).rejects.toThrow(/slot changed/i);
    expect(broadcasts).toHaveLength(1);
    expect(jobs.filter((j) => j.startsWith('sign'))).toEqual([
      'signRegtestShrincsPayment',
    ]);
    entries.clear();
    const restored = await prepare('0x05');
    expect(compact(restored)).toBe(false);
    restored.close();
  },
  45000
);

it('preserves the zkSYS slot if the finalized height disagrees with the hash lookup or exceeds the tip', async () => {
  const { prepare, available, compact, broadcasts, state } = await deployed(
    5757
  );
  const good = await prepare('0x02');
  expect(compact(good)).toBe(true);
  state.finalizedHeight = '0x2';
  await expect(good.confirm()).rejects.toThrow();
  const inconsistent = await prepare('0x03');
  expect(compact(inconsistent)).toBe(false);
  inconsistent.close();
  state.resolvedHeight = '0x2';
  const future = await prepare('0x04');
  expect(compact(future)).toBe(false);
  future.close();
  expect(await available()).toBe(0);
  expect(broadcasts).toHaveLength(1);
}, 45000);
