jest.unmock('syscoinjs-lib');

import { utils as syscoinUtils } from 'syscoinjs-lib';

import {
  bindVerifiedSyscoinBurn,
  getAssetReviewRows,
  getCanonicalOutputRecipient,
  getSyscoinPsbtReviewError,
} from './syscoinPsbtReview';

describe('verified Syscoin bridge burn binding', () => {
  const destination = `0x${'ab'.repeat(20)}`;
  it.each(['ab'.repeat(20), `0x${'AB'.repeat(20)}`])(
    'publishes only the matching canonical destination from legacy %s',
    (ethaddress) => {
      const legacy = { ethaddress, allocation: [{ assetGuid: 'decoy' }] };
      const bound = bindVerifiedSyscoinBurn(141, legacy, destination);
      expect(bound).toEqual({ ethaddress: destination });
      expect(Object.isFrozen(bound)).toBe(true);
      expect(legacy.allocation).toEqual([{ assetGuid: 'decoy' }]);
    }
  );
  it.each([
    undefined,
    null,
    {},
    { ethaddress: '' },
    { ethaddress: '11'.repeat(20) },
    { ethaddress: ` ${'ab'.repeat(20)}` },
    { ethaddress: 'ab'.repeat(21) },
    { ethaddress: `0X${'ab'.repeat(20)}` },
    { ethaddress: 'gg'.repeat(20) },
  ])(
    'rejects missing, malformed or disagreeing legacy metadata %j',
    (legacy) => {
      expect(() => bindVerifiedSyscoinBurn(141, legacy, destination)).toThrow(
        'Unable to verify Syscoin bridge burn destination'
      );
    }
  );
  it.each([undefined, '', 'ab'.repeat(20), `0x${'AB'.repeat(20)}`])(
    'requires the verified canonical destination %s',
    (verified) => {
      expect(() =>
        bindVerifiedSyscoinBurn(141, { ethaddress: destination }, verified)
      ).toThrow('Unable to verify Syscoin bridge burn destination');
    }
  );
  it('does not invoke a legacy address getter', () => {
    const get = jest.fn(() => destination);
    expect(() =>
      bindVerifiedSyscoinBurn(
        141,
        Object.defineProperty({}, 'ethaddress', { get }),
        destination
      )
    ).toThrow('Unable to verify Syscoin bridge burn destination');
    expect(get).not.toHaveBeenCalled();
  });
  it.each([138, 2])(
    'leaves version %s metadata to its existing publication path',
    (version) => {
      expect(
        bindVerifiedSyscoinBurn(version, { ethaddress: '' })
      ).toBeUndefined();
    }
  );
});

describe('P2MR recipient review', () => {
  it('shows the exact witness-v2 recipient and rejects mismatched metadata', () => {
    const bitcoin = syscoinUtils.bitcoinjs;
    const root = Buffer.alloc(32, 0x2a);
    const address = bitcoin.address.toBech32(root, 2, 'sys');
    const output = {
      n: 0,
      scriptPubKey: {
        addresses: [address],
        hex: `5220${root.toString('hex')}`,
        type: 'witness_unknown',
      },
    };
    expect(
      getCanonicalOutputRecipient(output, { chainId: 57, slip44: 57 })
    ).toBe(address);
    expect(
      getSyscoinPsbtReviewError(
        { feeSatoshis: '1', syscoin: { txtype: 'bitcoin' }, vout: [output] },
        {}
      )
    ).toBeNull();

    output.scriptPubKey.addresses = [
      bitcoin.address.toBech32(Buffer.alloc(32, 0x2b), 2, 'sys'),
    ];
    expect(
      getCanonicalOutputRecipient(output, { chainId: 57, slip44: 57 })
    ).toBeUndefined();
    output.scriptPubKey.addresses = [bitcoin.address.toBech32(root, 2, 'tsys')];
    expect(
      getCanonicalOutputRecipient(output, { chainId: 57, slip44: 57 })
    ).toBeUndefined();
    output.scriptPubKey.addresses = [bitcoin.address.toBech32(root, 1, 'sys')];
    expect(
      getCanonicalOutputRecipient(output, { chainId: 57, slip44: 57 })
    ).toBeUndefined();
  });
});

const decodedTransfer = (assetGuid: string, value: string) => ({
  feeSatoshis: '1000',
  syscoin: {
    allocations: { assets: [{ assetGuid, values: [{ n: 1, value }] }] },
    txtype: 'assetallocation_send',
  },
  vout: [
    {
      n: 1,
      scriptPubKey: {
        addresses: ['tsys1-recipient'],
        type: 'witness_v0_keyhash',
      },
    },
  ],
});

describe('Syscoin PSBT review', () => {
  it('allows only background-verified Sentry review with the same exact fee and no assets', () => {
    const decoded: any = {
      feeSatoshis: '1000',
      syscoin: { txtype: 'unknown' },
      vout: [],
    };
    expect(getSyscoinPsbtReviewError(decoded, {})).toContain('Unsupported');
    decoded.sentry = { operation: 'updateService', feeSatoshis: '1000' };
    expect(getSyscoinPsbtReviewError(decoded, {})).toBeNull();
    decoded.sentry.feeSatoshis = '1001';
    expect(getSyscoinPsbtReviewError(decoded, {})).toContain(
      'Unable to verify'
    );
    decoded.sentry.feeSatoshis = '1000';
    decoded.syscoin.allocations = { assets: [{ assetGuid: '123456' }] };
    expect(getSyscoinPsbtReviewError(decoded, {})).toContain(
      'cannot transfer assets'
    );
  });
  it('shows zero-decimal NFT and ERC-1155 quantities exactly', () => {
    const decoded = decodedTransfer('4294967297', '2');
    const metadata = {
      '4294967297': {
        assetType: 'ERC1155' as const,
        contract: '0x1111111111111111111111111111111111111111',
        decimals: 0,
        originDecimals: 0,
        symbol: 'NFT',
        assetGuid: '4294967297',
        tokenId: '7',
      },
    };

    expect(getSyscoinPsbtReviewError(decoded, metadata)).toBeNull();
    expect(getAssetReviewRows(decoded, metadata)).toEqual([
      {
        amount: '2',
        assetGuid: '4294967297',
        outputIndex: 1,
        rawAmount: '2',
        recipient: 'tsys1-recipient',
        isBurn: false,
        symbol: 'NFT',
      },
    ]);
  });

  it('shows fungible SPT amounts using eight decimals', () => {
    const decoded = decodedTransfer('123456', '123000000');
    const metadata = {
      '123456': {
        assetType: 'SYSX' as const,
        decimals: 8,
        symbol: 'SYSX',
        assetGuid: '123456',
      },
    };

    expect(getAssetReviewRows(decoded, metadata)[0].amount).toBe('1.23');
  });

  it('fails closed when bridged NFT metadata falls back to eight decimals', () => {
    expect(
      getSyscoinPsbtReviewError(decodedTransfer('4294967297', '1'), {
        '4294967297': {
          assetType: 'ERC1155',
          contract: '0x1111111111111111111111111111111111111111',
          decimals: 8,
          originDecimals: 0,
          symbol: '4294967297',
          tokenId: '7',
        },
      })
    ).toBe('NFT asset 4294967297 must use zero-decimal units');
  });

  it('fails closed on missing metadata, invalid amounts, and unknown types', () => {
    expect(getSyscoinPsbtReviewError(decodedTransfer('123', '1'), {})).toBe(
      'Unable to verify decimals for asset 123'
    );

    expect(
      getSyscoinPsbtReviewError(decodedTransfer('123', '-1'), {
        '123': {
          assetType: 'ERC20',
          contract: '0x1111111111111111111111111111111111111111',
          decimals: 8,
          originDecimals: 8,
          symbol: 'SPT',
        },
      })
    ).toBe('Asset 123 has an invalid output amount');

    expect(
      getSyscoinPsbtReviewError(
        { syscoin: { txtype: 'mystery_operation' }, vout: [] },
        {}
      )
    ).toBe('Unsupported Syscoin transaction type: mystery_operation');

    expect(
      getSyscoinPsbtReviewError(
        { syscoin: { txtype: 'bitcoin' }, vout: [] },
        {}
      )
    ).toBe('Unable to verify the transaction fee');
  });

  it('rejects a nonrepresentable low-decimal ERC20 bridge burn', () => {
    const decoded = {
      feeSatoshis: '1000',
      syscoin: {
        allocations: {
          assets: [
            { assetGuid: '123', values: [{ n: 1, value: '123000001' }] },
          ],
        },
        txtype: 'assetallocation_burn_to_ethereum',
      },
      vout: [{ n: 1, scriptPubKey: { hex: '6a0100', type: 'nulldata' } }],
    };
    const metadata = {
      '123': {
        assetType: 'ERC20' as const,
        contract: '0x1111111111111111111111111111111111111111',
        decimals: 8,
        originDecimals: 2,
        symbol: 'TWO',
      },
    };

    expect(getSyscoinPsbtReviewError(decoded, metadata)).toBe(
      'Burn amount for asset 123 is not representable with 2 origin decimals'
    );

    decoded.syscoin.allocations.assets[0].values[0].value = '123000000';
    expect(getSyscoinPsbtReviewError(decoded, metadata)).toBeNull();
  });

  it('fails closed when an asset transaction has no exact allocations', () => {
    expect(
      getSyscoinPsbtReviewError(
        {
          feeSatoshis: '1000',
          syscoin: { allocations: null, txtype: 'assetallocation_send' },
          vout: [],
        },
        {}
      )
    ).toBe('Unable to verify Syscoin asset allocations');
  });

  it('requires the exact script for addressless outputs', () => {
    const decoded = decodedTransfer('123456', '123000000');
    (decoded.vout[0] as any).scriptPubKey = {
      addresses: [],
      type: 'pubkey',
    };

    expect(
      getSyscoinPsbtReviewError(decoded, {
        '123456': { assetType: 'SYSX', decimals: 8 },
      })
    ).toBe('Unable to verify output 1 script');

    (decoded.vout[0] as any).scriptPubKey = {
      addresses: [],
      hex: '2102',
      type: 'pubkey',
    };
    expect(
      getSyscoinPsbtReviewError(decoded, {
        '123456': { assetType: 'SYSX', decimals: 8 },
      })
    ).toBeNull();
  });
});
