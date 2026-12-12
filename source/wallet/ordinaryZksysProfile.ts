import { getAddress, toQuantity } from 'ethers';

import { boundedStreamResponseText } from '../shared/boundedHttp.ts';

import {
  preparePrivateOwnerSignature,
  type PrivateWalletAccount,
  type PrivateWalletHost,
} from './privateZksysProfile.ts';

const schema = 'ordinary-private-v1';
const chainId = '0x7a69';
const marker =
  '0x758b3df79f0fdb1b63c5f8c924843ff083a27571457689eea1633e4e2d93f9f3';
const word = /^0x[0-9a-f]{64}$/;
const address = /^0x[0-9a-f]{40}$/;
export type OrdinaryApproval = {
  feeLimit: string;
  guestSha256: string;
  maxFeePerGas?: string;
  recipient: string;
  rotation: number;
  sender: string;
  successor: string;
  tipPerGas?: string;
};
type OrdinaryReceipt =
  | { id: string; pending: true }
  | {
      blockHash: string;
      fee: string;
      id: string;
      rotation: number;
      success: boolean;
    };
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}
function quantity(value: unknown) {
  check(
    typeof value === 'string' && /^0x(0|[1-9a-f][0-9a-f]{0,63})$/.test(value),
    'Invalid RPC quantity.'
  );
  return BigInt(value);
}
function inputAmount(value: string) {
  check(
    /^(0|[1-9][0-9]{0,77})$/.test(value) &&
      BigInt(value) < BigInt(1) << BigInt(256),
    'Enter an integer amount in base units.'
  );
  return BigInt(value);
}
export function usesOrdinaryNode(manifest: string) {
  try {
    return JSON.parse(manifest)?.schema === schema;
  } catch {
    return false;
  }
}
export function pairOrdinaryProfile(
  host: PrivateWalletHost,
  account: PrivateWalletAccount,
  manifest: string,
  port: string
) {
  const pins = JSON.parse(manifest);
  check(
    pins?.schema === schema &&
      pins.chainId === chainId &&
      pins.profileMarker === marker &&
      [pins.genesisStateRoot, pins.guestSha256].every(
        (v) => typeof v === 'string' && word.test(v) && BigInt(v) !== BigInt(0)
      ),
    'Enter the ordinary node descriptor with its approved genesis and guest hashes.'
  );
  check(
    /^[1-9][0-9]{0,4}$/.test(port) && Number(port) <= 65535,
    'Invalid loopback port.'
  );
  const url = new URL('http://127.0.0.1:' + port + '/').href;
  const genesis = pins.genesisStateRoot as string;
  async function rpc(method: string, params: unknown[]) {
    host.current();
    const body = JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 });
    let raw: string;
    if (host.nativePost) {
      // Empty credentials select the ordinary bounded loopback transport.
      raw = (await host.nativePost(Number(port), '', '', body)).raw;
    } else {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      try {
        const response = await host.fetch(url, {
          method: 'POST',
          credentials: 'omit',
          redirect: 'error',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body,
        });
        check(
          response.ok &&
            !response.redirected &&
            (!response.url || response.url === url),
          'Ordinary node refused the request.'
        );
        raw = await boundedStreamResponseText(
          response,
          controller.signal,
          65536
        );
      } finally {
        clearTimeout(timer);
      }
    }
    host.current();
    check(raw.length <= 65536, 'RPC reply exceeded its size limit.');
    const reply = JSON.parse(raw);
    check(
      reply?.jsonrpc === '2.0' &&
        reply.id === 1 &&
        !reply.error &&
        'result' in reply,
      'Ordinary node rejected ' + method + '.'
    );
    return reply.result;
  }
  async function head() {
    const p = await rpc('zks_getPrivatePaymentProfile', []);
    check(
      p?.schema === schema &&
        p.chainId === chainId &&
        p.profileMarker === marker &&
        p.genesisStateRoot === genesis &&
        p.guestSha256 === pins.guestSha256 &&
        typeof p.blockHash === 'string' &&
        word.test(p.blockHash),
      'Ordinary node identity differs from the approved descriptor.'
    );
    quantity(p.blockNumber);
    quantity(p.baseFeePerGas);
    return p;
  }
  async function snapshot(blockNumber: string, blockHash: string) {
    const s = await rpc('zks_getPrivatePaymentAccount', [
      account.sender,
      blockNumber,
    ]);
    check(
      s?.address === account.sender &&
        s.blockNumber === blockNumber &&
        s.blockHash === blockHash &&
        (s.installedCommitment === null ||
          (typeof s.installedCommitment === 'string' &&
            word.test(s.installedCommitment))),
      'Unexpected account or sealed block.'
    );
    const n = quantity(s.nonce);
    check(
      n === quantity(s.rotation) && n < BigInt(Number.MAX_SAFE_INTEGER),
      'Unsupported account rotation.'
    );
    return {
      nonce: Number(n),
      balance: quantity(s.balance),
      installed: s.installedCommitment as string | null,
    };
  }
  async function hasPendingSpend(rotation: number) {
    const pending = quantity(
      await rpc('eth_getTransactionCount', [account.sender, 'pending'])
    );
    check(
      pending >= BigInt(rotation),
      'Pending and sealed owner state disagree.'
    );
    return pending > BigInt(rotation);
  }
  async function receipt(id: string, expected?: OrdinaryApproval) {
    if (expected) {
      check(
        expected.guestSha256 === pins.guestSha256 &&
          expected.sender === account.sender &&
          address.test(expected.recipient) &&
          word.test(expected.successor) &&
          Number.isSafeInteger(expected.rotation) &&
          expected.rotation >= 0,
        'Approved guest or sender differs from the saved payment.'
      );
    }
    let r;
    try {
      r = await rpc('eth_getTransactionReceipt', [id]);
    } catch {
      // Event logs can exceed the mobile response budget. The compact endpoint reads the same sealed receipt.
      r = await rpc('zks_getPrivatePaymentReceipt', [id]);
    }
    if (r === null) return null;
    check(
      r?.transactionHash === id &&
        r.type === '0x6' &&
        r.from === account.sender &&
        typeof r.to === 'string' &&
        address.test(r.to) &&
        typeof r.blockHash === 'string' &&
        word.test(r.blockHash) &&
        (r.status === '0x0' || r.status === '0x1'),
      'Invalid native payment receipt.'
    );
    quantity(r.blockNumber);
    const fee = quantity(r.gasUsed) * quantity(r.effectiveGasPrice);
    const after = await snapshot(r.blockNumber, r.blockHash);
    if (expected) {
      const next = expected.rotation + 1;
      check(
        r.to === expected.recipient &&
          fee <= inputAmount(expected.feeLimit) &&
          after.nonce >= next &&
          (after.nonce > next || after.installed === expected.successor),
        'Receipt differs from the approved call.'
      );
    }
    return { r, fee };
  }
  async function lookupStatus(id: string, expected?: OrdinaryApproval) {
    check(word.test(id), 'Invalid signed transaction ID.');
    await head();
    const stored = await receipt(id, expected);
    if (!stored)
      return {
        sealed: false,
        text: 'The ordinary node has no sealed receipt for this transaction.',
      };
    const { r, fee } = stored;
    const report =
      'Sealed at block ' +
      quantity(r.blockNumber) +
      ' · Action ' +
      (r.status === '0x1' ? 'succeeded' : 'reverted') +
      ' · Fee ' +
      fee +
      ' · Block ' +
      r.blockHash;
    return {
      sealed: true,
      text: expected
        ? report
        : report + ' · Earlier record contains only the signed ID.',
    };
  }
  return {
    genesis,
    lookupStatus,
    async lookup(id: string, expected?: OrdinaryApproval) {
      return (await lookupStatus(id, expected)).text;
    },
    async review(
      recipient: string,
      amount: string,
      calldata: string,
      cap: string,
      priorOffers?: (
        genesis: string,
        sender: string,
        rotation: number
      ) => Promise<{ expected: OrdinaryApproval; id: string }[]>
    ) {
      check(
        /^0x[0-9a-fA-F]{40}$/.test(recipient),
        'Invalid native call recipient.'
      );
      recipient = getAddress(recipient).toLowerCase();
      check(
        address.test(recipient) && !/^0x0{36}/.test(recipient),
        'Invalid native call recipient.'
      );
      check(
        /^0x(?:[0-9a-f]{2}){0,512}$/.test(calldata),
        'Enter at most 512 bytes of hexadecimal call data.'
      );
      const value = inputAmount(amount),
        maxFee = inputAmount(cap);
      check(maxFee > BigInt(0), 'Enter a positive maximum total fee.');
      const parent = await head();
      const before = await snapshot(parent.blockNumber, parent.blockHash);
      const pending = await hasPendingSpend(before.nonce);
      const offers =
        (await priorOffers?.(genesis, account.sender, before.nonce)) ?? [];
      check(
        offers.every(
          ({ expected }) =>
            expected.guestSha256 === pins.guestSha256 &&
            expected.sender.toLowerCase() === account.sender.toLowerCase() &&
            expected.rotation === before.nonce
        ),
        'Stored payment terms do not match this account and guest.'
      );
      async function knownPooledOffer() {
        for (const offer of offers) {
          const pooled = await rpc('eth_getTransactionByHash', [offer.id]);
          if (
            pooled?.hash === offer.id &&
            pooled.blockHash == null &&
            pooled.from?.toLowerCase() === account.sender.toLowerCase() &&
            quantity(pooled.nonce) === BigInt(before.nonce)
          )
            return true;
        }
        return false;
      }
      check(
        !pending || (await knownPooledOffer()),
        'A payment from another session is pending. Wait for it to seal or leave the pool before signing.'
      );
      let tip = BigInt(1),
        minPrice = BigInt(0);
      // Earlier ordinary wallet records omitted prices. Their fixed SEND
      // execution budget gives a conservative lower bound on total gas.
      for (const { expected } of pending ? offers : []) {
        const oldPrice =
          expected.maxFeePerGas === undefined
            ? BigInt(expected.feeLimit) / BigInt(120000)
            : BigInt(expected.maxFeePerGas);
        const oldTip = BigInt(expected.tipPerGas ?? '1');
        const bumpedPrice = (oldPrice * BigInt(110) + BigInt(99)) / BigInt(100);
        const bumpedTip = (oldTip * BigInt(110) + BigInt(99)) / BigInt(100);
        if (bumpedPrice > minPrice) minPrice = bumpedPrice;
        if (bumpedTip > tip) tip = bumpedTip;
      }

      check(
        before.balance >= value + maxFee,
        'Balance does not cover the value and maximum fee.'
      );
      const tx = {
        chainId: BigInt(chainId),
        sender: account.sender,
        nonce: BigInt(before.nonce),
        recipient,
        value,
        calldata,
        maxFee,
        tip,
        verifyStateGas: BigInt(183600),
        sendExecutionGas: BigInt(120000),
      };
      const reviewQuotes = new Map<string, boolean>();
      const checkFee = async (
        at: Awaited<ReturnType<typeof head>>,
        limits: bigint[],
        quotes?: Map<string, boolean>
      ) => {
        const base = quantity(at.baseFeePerGas);
        if (
          minPrice > BigInt(0) &&
          !limits.some((limit) => maxFee / limit >= minPrice)
        ) {
          const minimum = limits.reduce((a, b) => (a < b ? a : b)) * minPrice;
          throw Error(
            'Replacement needs a maximum total fee of at least ' +
              minimum +
              ' base units for the quoted gas.'
          );
        }
        const eligible = limits.filter(
          (limit) =>
            maxFee / limit >= minPrice &&
            maxFee / limit >= base &&
            maxFee / limit >= tx.tip
        );
        check(
          eligible.length,
          'Maximum total fee is too low for the current block.'
        );
        for (const limit of eligible) {
          const key = at.blockHash + '/' + limit;
          let admitted = quotes?.get(key);
          if (admitted === undefined) {
            const budget = await rpc('zks_checkPrivatePaymentBudget', [
              at.blockNumber,
              toQuantity(limit),
              toQuantity(maxFee),
              toQuantity(tx.tip),
              toQuantity((calldata.length - 2) / 2),
            ]);
            check(
              budget?.blockHash === at.blockHash &&
                typeof budget.ok === 'boolean',
              'Unexpected block for payment resource quote.'
            );
            admitted = budget.ok;
            quotes?.set(key, budget.ok);
          }
          if (admitted) return;
        }
        throw Error('The current fee schedule cannot admit this call.');
      };
      const authorization = await preparePrivateOwnerSignature(
        host,
        account,
        before.nonce,
        before.installed,
        tx,
        (limit) => checkFee(parent, limit, reviewQuotes)
      );
      await checkFee(parent, [authorization.gasLimit], reviewQuotes);
      const summary = {
        ...(pending
          ? { pendingPayment: 'Another payment already uses this rotation.' }
          : {}),
        guestSha256: pins.guestSha256 as string,
        sender: account.sender,
        recipient,
        amount,
        calldata,
        genesis,
        parent: parent.blockHash as string,
        rotation: before.nonce,
        feeLimit: cap,
        gasLimit: authorization.gasLimit.toString(),
        maxFeePerGas: (maxFee / authorization.gasLimit).toString(),
        tipPerGas: tip.toString(),
        sendExecutionGas: '120000',
        signatureBytes: authorization.signatureBytes,
        successor: authorization.successor,
      };
      return {
        replacementIds: offers.map((offer) => offer.id),
        summary,
        async confirm(
          onSigned?: (id: string) => Promise<void>,
          allowPendingReplacement = false
        ): Promise<OrdinaryReceipt> {
          const latest = await head();
          // Unrelated blocks can seal while the user reviews the signed call.
          const current = await snapshot(latest.blockNumber, latest.blockHash);
          check(
            current.nonce === before.nonce &&
              current.installed === before.installed &&
              current.balance >= value + maxFee,
            'Account changed. Review the payment again.'
          );
          check(
            !(await hasPendingSpend(current.nonce)) ||
              (pending &&
                allowPendingReplacement &&
                (await knownPooledOffer())),
            'A payment already uses this rotation. Wait for it to seal or review a replacement.'
          );
          // Pool capacity can change while the sealed block stays the same.
          await checkFee(latest, [authorization.gasLimit]);
          const signed = await authorization.sign();
          await onSigned?.(signed.id);
          host.current();
          const id = await rpc('eth_sendRawTransaction', [signed.raw]);
          check(
            id === signed.id,
            'Ordinary node returned a different transaction ID.'
          );
          const stored = await receipt(id, summary);
          if (!stored) return { pending: true as const, id: signed.id };
          const { r, fee } = stored;
          return {
            id: signed.id,
            success: r.status === '0x1',
            rotation: before.nonce + 1,
            fee: fee.toString(),
            blockHash: r.blockHash as string,
          };
        },
      };
    },
  };
}
