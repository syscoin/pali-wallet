import { frameActivity, framePaymentReview } from './framePaymentReview';

const sender = '0x1111111111111111111111111111111111111111';
const recipient = '0x2222222222222222222222222222222222222222';

it('focuses the existing send review on the application leg, not its authorization', () => {
  const review = framePaymentReview('native-frame', {
    sender,
    recipient,
    amount: '1000',
    calldata: '0x',
    totalFeeCap: '300',
    successor: '0xabc',
    signatureBytes: '548',
  });
  expect(review?.intent).toBe('Send native funds');
  expect(review?.primary).toEqual([
    { label: 'From', value: sender },
    { label: 'To', value: recipient },
    { label: 'Amount (base units)', value: '1000' },
    { label: 'Maximum fee (base units)', value: '300' },
  ]);
  expect(review?.details).toContainEqual({
    label: 'Proposed successor commitment',
    value: '0xabc',
  });
});

it('keeps actual calldata and distinguishes a cancellation from its original payment', () => {
  const summary = {
    sender,
    recipient: sender,
    amount: '0',
    calldata: '0x1234',
    originalRecipient: recipient,
    originalAmount: '1000',
    originalCalldata: '0x',
  };
  const review = framePaymentReview('native-frame-replacement', summary);
  expect(review?.intent).toBe('Cancel payment');
  expect(review?.primary).toContainEqual({
    label: 'Call data',
    value: '0x1234',
  });
  expect(review?.primary).toContainEqual({
    label: 'Original recipient',
    value: recipient,
  });
  expect(framePaymentReview('unrecognized', summary)).toBeUndefined();
});

it('shows prepaid fees separately from the application call', () => {
  const review = framePaymentReview('native-frame', {
    sender,
    recipient,
    amount: '0',
    calldata: '0xa9059cbb',
    totalFeeCap: '20',
    expectedFeeAsset: 'zkSYS',
  });
  expect(review?.primary).toContainEqual({
    label: 'Estimated fee source',
    value: 'zkSYS gas tank',
  });
  expect(review?.primary).toContainEqual({
    label: 'Call data',
    value: '0xa9059cbb',
  });
});

it.each([
  ['skipped', 'Action skipped'],
  ['failed', 'Action reverted'],
  ['success', 'Action succeeded'],
])(
  'renders the %s application outcome without inferring it from transaction status',
  (status, expected) => {
    expect(
      frameActivity({
        kind: 'native-frame',
        sender,
        actions: [
          {
            kind: 'native-transfer',
            status,
            to: recipient,
            value: '1',
            data: '0x',
          },
        ],
      })?.status
    ).toBe(expected);
  }
);
