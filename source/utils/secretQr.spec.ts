import { parseSecretQr } from './secretQr';

const key = `0x${'1'.repeat(64)}`;
const words = 'abandon '.repeat(11) + 'about';

test('keeps raw wallet secrets compatible with manual import', () => {
  expect(parseSecretQr(key, 'privateKey')).toBe(key);
  expect(parseSecretQr(key.slice(2), 'privateKey')).toBe(key.slice(2));
  expect(parseSecretQr(`xprv${'A'.repeat(107)}`, 'privateKey')).toMatch(
    /^xprv/
  );
  expect(parseSecretQr('K'.repeat(52), 'privateKey')).toBe('K'.repeat(52));
  expect(parseSecretQr(words.replaceAll(' ', '\n'), 'recoveryPhrase')).toBe(
    words
  );
});

test('refuses addresses, URLs, oversized values and mismatched secrets', () => {
  expect(parseSecretQr(`0x${'1'.repeat(40)}`, 'privateKey')).toBeNull();
  expect(parseSecretQr(`ethereum:${key}`, 'privateKey')).toBeNull();
  expect(parseSecretQr(`https://example.com/${key}`, 'privateKey')).toBeNull();
  expect(parseSecretQr('A'.repeat(513), 'privateKey')).toBeNull();
});
