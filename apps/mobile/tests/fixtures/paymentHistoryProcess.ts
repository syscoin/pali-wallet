import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createQualificationCredentialPort } from '../../qualification/fixture-credentials.ts';
import { qualifyPaymentHistoryRestart } from '../../qualification/payment-history-restart.ts';
import { createKeyringRuntimeFactory, type KeyringRuntime } from '../../src/custody/keyringRuntime.ts';
import { NativeCustodyAuthority } from '../../src/custody/authority.ts';
import { loadNativeKeyringSdk } from '../../src/custody/keyringSdk.ts';
import { SqliteWalletStorage } from '../../src/storage/sqlite.ts';
import { nodeConnection, digest, INSTALLATION } from '../storageHelpers.ts';
import { execute } from './sentryWorker.ts';
import type { UtxoCompactStore } from '../../../../source/wallet/utxoCompactSuccessor.ts';

const [directory, phase, confirmed, pending] = process.argv.slice(2);
if (!directory || (phase !== 'first' && phase !== 'restart' && phase !== 'issue' && phase !== 'spend' &&
  phase !== 'speed-up' && phase !== 'cancel') || !process.send) throw Error('Requires isolated test process');
const fixture = new DatabaseSync(join(directory,'qualification.sqlite'));
fixture.exec('CREATE TABLE IF NOT EXISTS fixture(key TEXT PRIMARY KEY, value TEXT)');
const get = (key: string) => fixture.prepare('SELECT value FROM fixture WHERE key=?').get(key)?.value as string | undefined;
const set = (key: string, value: string) => { fixture.prepare('INSERT OR REPLACE INTO fixture VALUES(?,?)').run(key,value); };
const slot = (prefix: string): UtxoCompactStore => ({async update(key, apply) {
  const next = apply(get(prefix + key)); if (next === undefined) return false;
  set(prefix + key,next); return true;
}});
const credentials = createQualificationCredentialPort({async get(k){return get(k) ?? null;},async set(k,v){set(k,v);},
  async remove(k){fixture.prepare('DELETE FROM fixture WHERE key=?').run(k);}},'com.paliwallet.qualification','com.paliwallet.qualification');
try {
  const result = await qualifyPaymentHistoryRestart(phase, fetch => {
    const factory = createKeyringRuntimeFactory({credentialPort:credentials,utxoFetch:fetch,slhExecution:null,readEvmRetirement:null,
      isAuthenticationActive:()=>false,ensureCryptoReady:async()=>{},loadSdk:loadNativeKeyringSdk,runSentryCrypto:execute,
      compactPaymentStore:slot('grant-'),paymentWatchStore:slot('watch-'),openStorage:()=>SqliteWalletStorage.open(
        nodeConnection(join(directory,'wallet.sqlite')).connection,digest,INSTALLATION,true)});
    let runtime!: KeyringRuntime;
    return {owner:new NativeCustodyAuthority({async open(){runtime=await factory.open() as KeyringRuntime; return runtime;}}),runtime:()=>runtime};
  }, undefined, confirmed, pending);
  process.send({result});
  // Keep the database, keyring and IPC channel alive for a real SIGKILL.
  setInterval(()=>{},60_000);
} catch (error) { process.send({error:String(error),stack:(error as Error).stack}); }
