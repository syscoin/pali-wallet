import english from '../../source/scripts/ledger/locales/en.json';
import spanish from '../../source/scripts/ledger/locales/es.json';

it('renders the Ledger prompt in English before restoring the saved language', async () => {
  const original = chrome.storage.local.get;
  let restore!: (value: { language: string }) => void;
  const preference = new Promise<{ language: string }>((resolve) => {
    restore = resolve;
  });
  chrome.storage.local.get = jest.fn(() => preference) as any;
  try {
    const { i18next } = jest.requireActual<
      typeof import('../../source/scripts/ledger/i18n')
    >('../../source/scripts/ledger/i18n');
    expect(i18next.isInitialized).toBe(true);
    expect(i18next.t('ledgerHost.approve')).toBe(english.ledgerHost.approve);
    const changed = new Promise<string>((resolve) =>
      i18next.on('languageChanged', resolve)
    );
    restore({ language: 'es' });
    await expect(changed).resolves.toBe('es');
    expect(chrome.storage.local.get).toHaveBeenCalledWith('language');
    expect(i18next.t('ledgerHost.approve')).toBe(spanish.ledgerHost.approve);
  } finally {
    chrome.storage.local.get = original;
  }
});
