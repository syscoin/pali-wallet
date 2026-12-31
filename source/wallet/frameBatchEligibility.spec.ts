import { ZeroAddress, ZeroHash, getAddress, id, toBeHex } from 'ethers';

import { frameBatchEligible } from './frameBatchEligibility';
import { fixture } from './frameRpc.fixture';
import { guardianDeployment } from './guardianDeployment.mjs';

const sender = getAddress('0x' + 'ab'.repeat(20));
const one = toBeHex(1, 32);
type Read = { method: string; params: unknown[] };

function setup(chainId: 57 | 5700 | 5757) {
  const rpc = fixture(chainId);
  const { options, state } = rpc;
  state.deployed = true;
  state.commitment = id('current owner');
  const reads: Read[] = [];
  const probe = (override?: (read: Read) => unknown) =>
    frameBatchEligible(options.network, sender, async (url, init) => {
      const input = JSON.parse(init.body as string);
      const batch: Read[] = Array.isArray(input) ? input : [input];
      const response = await options.fetch(url, init);
      const output = await response.json();
      const replies = Array.isArray(output) ? output : [output];
      batch.forEach((read, i) => {
        reads.push(read);
        const result = override?.(read);
        if (result !== undefined) replies[i].result = result;
      });
      return new Response(JSON.stringify(output), {
        headers: response.headers,
      });
    });
  return { ...rpc, probe, reads };
}

afterEach(() => jest.restoreAllMocks());

describe.each([57, 5700, 5757] as const)(
  'Frame batch eligibility on %s',
  (chainId) => {
    it('checks a new projection and a rotated ordinary owner without signing', async () => {
      const { probe, reads, state, jobs, broadcasts } = setup(chainId);
      state.deployed = false;
      state.commitment = ZeroHash;
      expect(await probe()).toBe(true);
      state.deployed = true;
      state.rotation = 3;
      state.commitment = id('rotated owner');
      expect(await probe()).toBe(true);
      state.approved = true;
      expect(await probe()).toBe(false);
      expect(jobs).toEqual([]);
      expect(broadcasts).toEqual([]);
      for (const { method, params } of reads) {
        if (
          [
            'eth_call',
            'eth_getCode',
            'eth_getStorageAt',
            'eth_getBalance',
            'eth_getTransactionCount',
          ].includes(method)
        )
          expect(params.at(-1)).toEqual({
            blockHash: state.block.hash,
            requireCanonical: true,
          });
      }
    });

    it.each([
      ['approvalCommitment()', id('protected')],
      ['recoveryModule()', one],
      ['validator()', one],
      ['frozen()', one],
      ['requiresSpendingKey()', one],
      ['ownerCommitment()', ZeroHash],
      ['ownerRotation()', toBeHex((BigInt(1) << BigInt(64)) - BigInt(1), 32)],
      ['frozen()', '0x'],
    ])('declines disallowed or malformed %s', async (signature, value) => {
      const { probe } = setup(chainId);
      expect(
        await probe(({ method, params }) =>
          method === 'eth_call' &&
          (params[0] as { data: string }).data === id(signature).slice(0, 10)
            ? value
            : undefined
        )
      ).toBe(false);
    });

    it('declines an occupied address and unexpected proxy, factory or implementation code', async () => {
      const { probe, state } = setup(chainId);
      for (const address of [
        sender,
        guardianDeployment.implementation,
        '0x4e59b44847b379578588920ca78fbf26c0b4956c',
      ]) {
        expect(
          await probe(({ method, params }) =>
            method === 'eth_getCode' &&
            String(params[0]).toLowerCase() === address.toLowerCase()
              ? '0x00'
              : undefined
          )
        ).toBe(false);
      }
      state.deployed = false;
      expect(
        await probe(({ method }) =>
          method === 'eth_getTransactionCount' ? '0x1' : undefined
        )
      ).toBe(false);
    });

    it('declines a mismatched genesis or unavailable Frame profile', async () => {
      const { probe } = setup(chainId);
      expect(
        await probe(({ method, params }) =>
          method === 'eth_getBlockByNumber' && params[0] === '0x0'
            ? { number: '0x0', hash: id('wrong genesis') }
            : undefined
        )
      ).toBe(false);
      expect(
        await probe(({ method }) => {
          if (chainId === 5757 && method === 'eth_getStorageAt')
            return ZeroHash;
          if (chainId !== 5757 && method === 'eth_getFrameStatus')
            return { active: false };
        })
      ).toBe(false);
    });

    it('declines a changed canonical block, wrong network or failed RPC', async () => {
      const { probe, state, options } = setup(chainId);
      let observed = false;
      expect(
        await probe(({ method, params }) => {
          if (method === 'eth_getCode') observed = true;
          if (
            observed &&
            method === 'eth_getBlockByNumber' &&
            params[0] === state.block.number
          )
            return { ...state.block, hash: id('other fork') };
        })
      ).toBe(false);
      expect(observed).toBe(true);
      expect(
        await probe(({ method }) =>
          method === 'eth_chainId' ? '0x1' : undefined
        )
      ).toBe(false);
      expect(
        await frameBatchEligible(options.network, sender, async () => {
          throw Error('offline');
        })
      ).toBe(false);
    });

    it('rejects invalid senders or unregistered networks before RPC', async () => {
      const { options } = setup(chainId);
      for (const address of [ZeroAddress, '0x1', 'not a Frame address'])
        expect(
          await frameBatchEligible(options.network, address, options.fetch)
        ).toBe(false);
      expect(
        await frameBatchEligible(
          { ...options.network, url: 'https://unregistered.invalid' },
          sender,
          options.fetch
        )
      ).toBe(false);
      expect(options.fetch).not.toHaveBeenCalled();
    });
  }
);
