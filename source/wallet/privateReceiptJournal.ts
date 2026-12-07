export type PrivateReceiptRef = { genesis: string; id: string };
const prefix = 'pali.privatePayment.v1.';
const hash = /^0x[0-9a-f]{64}$/;
export function receiptStorageKey(ref: PrivateReceiptRef) {
  if (!hash.test(ref.genesis) || !hash.test(ref.id))
    throw Error('Invalid private receipt identity.');
  return prefix + ref.genesis + '.' + ref.id;
}
export function privateReceiptJournal(
  keys: () => Promise<readonly string[]>,
  write: (key: string) => Promise<void>
) {
  return {
    async list(): Promise<PrivateReceiptRef[]> {
      return (await keys())
        .filter((k) => k.startsWith(prefix))
        .flatMap((k) => {
          const [genesis, id, ...extra] = k.slice(prefix.length).split('.');
          return genesis &&
            id &&
            !extra.length &&
            hash.test(genesis) &&
            hash.test(id)
            ? [{ genesis, id }]
            : [];
        });
    },
    async signed(ref: PrivateReceiptRef) {
      await write(receiptStorageKey(ref));
    },
  };
}
