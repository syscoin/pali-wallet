import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { mnemonicToSeedSync } from 'bip39';
import { HDNodeWallet, ZeroHash, getAddress, hexlify, id, isHexString } from 'ethers';

import { prepareNativeAccountDeployment } from './eip8141NativeAccount.mjs';
import { frameJournalCipher } from './frameJournalCipher.ts';
import { checkedGuardianJob, guardianCustody } from './guardianCustody.mjs';
import { guardianDeployment } from './guardianDeployment.mjs';
import { guardianRolePath } from './guardianRole.mjs';
import { guardianVerifier } from './guardianVerifier.ts';

const chainId = guardianDeployment.chainId;
const scope = 'Pali/zkSYS/Frame/v1';
const path = index => 'account/60/5757/' + index;

// No derivation path or role seed is accepted from an RPC or another device.
function hdKeys(root, run, check, slots) {
  async function withKey(key, use) {
    check();
    const label = guardianRolePath(chainId, key.role, key.generation, key.rotation);
    const secret = hkdf(sha256, root, 'shrincs-private-v1', label.key, 48);
    try {
      const result = await use(hexlify(secret).slice(2), label);
      check();
      return result;
    } finally {
      secret.fill(0);
    }
  }

  const opening = key => withKey(key, async (secretKey, label) => {
    const { publicKey } = await run({
      type: 'deriveRegtestShrincsPayment', domain: 'private-zksys', secretKey,
    }, check);
    if (!isHexString('0x' + publicKey, 48)) throw Error('Invalid Frame opening.');
    return {
      publicKey: '0x' + publicKey,
      salt: hexlify(hkdf(sha256, root, 'shrincs-private-v1', label.salt, 32)),
    };
  });

  return Object.freeze(guardianCustody({
    opening, active: check,
    // The per-account CAS, when available, is bound at wallet creation.
    backup: undefined, slots,
    async sign(job) {
      if (job.index !== null && (job.index !== 0 || !slots)) throw Error('No compact signing grant.');
      const { signingHash } = await checkedGuardianJob(job, opening);
      return withKey(job.key, async secretKey => {
        const digest = signingHash.slice(2);
        const { signature } = await run(job.index === 0 ? {
          type: 'signGuardianFrame', secretKey, digest, reservedSlot: 0,
          expectedPublicKey: (job.key.role === 'owner' ? job.plan.owner : job.plan.approver).publicKey.slice(2),
        } : {
          type: 'signRegtestShrincsPayment', domain: 'private-zksys', digest, secretKey,
        }, check);
        return '0x' + signature;
      });
    },
  }));
}

/** @param {import('./guardianHdAccess.ts').GuardianHdOptions} options */
export async function guardianHdAccess({ phrase, index, accounts, current, run, crypto, slotsFor }) {
  current();
  const chosen = accounts.find(entry => entry.index === index);
  if (!chosen || typeof phrase !== 'string' || !phrase.trim() ||
      accounts.some(entry => !Number.isInteger(entry.index) || entry.index < 0 || entry.index > 0x7fffffff) ||
      new Set(accounts.map(entry => entry.index)).size !== accounts.length)
    throw Error('Choose a Pali HD account.');
  // Derive only the registered accounts. Do not retain their shared BIP39 seed.
  const entries = [chosen, ...accounts.filter(entry => entry !== chosen)];
  const roots = new Map();
  const publicAccounts = new Map();
  let journal, closed = false;
  function close() {
    closed = true;
    journal?.close();
    for (const root of roots.values()) root.fill(0);
    roots.clear();
    publicAccounts.clear();
  }
  function check() {
    if (closed) throw Error('Unlock Guardian again.');
    try { current(); } catch (err) { close(); throw err; }
  }
  const keys = new Map();
  const names = new Map();
  const get = (name = 'primary') => {
    check();
    if (!keys.has(name)) throw Error('Select a Pali account.');
    return keys.get(name);
  };
  async function describe(name) {
    check();
    if (!publicAccounts.has(name)) {
      const { publicKey, salt } = await get(name).guardianOpening('owner', 0n, 0n);
      check();
      const initialOwner = Object.freeze({ publicKey, salt });
      const { sender: address, initCodeHash } = prepareNativeAccountDeployment(
        guardianDeployment, ZeroHash, initialOwner, chainId
      );
      publicAccounts.set(name, Object.freeze({
        id: name, label: names.get(name), address, initCodeHash, initialOwner, userSalt: ZeroHash,
      }));
    }
    return publicAccounts.get(name);
  }
  try {
    const seed = mnemonicToSeedSync(phrase);
    phrase = '';
    try {
      const evm = HDNodeWallet.fromSeed(seed).derivePath("m/44'/60'/0'/0");
      for (const entry of entries) {
        if (evm.deriveChild(entry.index).address !== getAddress(entry.address))
          throw Error('Saved account does not match this wallet.');
        const name = entry.index === index ? 'primary' : 'hd-' + entry.index;
        const root = hkdf(sha256, seed, scope, path(entry.index), 48);
        roots.set(name, root);
        keys.set(name, hdKeys(root, run, check, slotsFor?.(entry.index)));
        names.set(name, entry.label || 'Account ' + (entry.index + 1));
      }
    } finally { seed.fill(0); }
    const primary = await describe('primary');
    const journalId = id(scope + '/' + primary.address);
    journal = await frameJournalCipher({ crypto, current: check }, scope,
      hkdf(sha256, roots.get('primary'), scope, 'journal', 32));
    check();
    return Object.freeze({
      primary, close, check, verify: guardianVerifier(run, check),
      accounts: Object.freeze({
        get, describe,
        async list() {
          const people = [];
          // The mobile native signer accepts only one request at a time.
          for (const name of keys.keys()) people.push(await describe(name));
          return people;
        },
      }),
      vault: storage => {
        check();
        return storage.guardianVault({ journalId, ...journal }, check);
      },
    });
  } catch (err) {
    close();
    throw err;
  }
}
