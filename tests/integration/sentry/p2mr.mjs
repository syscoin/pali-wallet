import assert from 'node:assert/strict';
import { utils } from 'syscoinjs-lib';
import {
  buildSentryRegistration,
  buildSentryRegistrarUpdate,
  sentryCollateralRootFromCommitment,
  sentryP2MRRoot,
  sentryP2MRAddress,
  decodeSentryTransaction,
  verifySentryManagementOperation,
  matchesSentryManagementIntent,
} from '@sidhujag/sysweb3-sentry';
import { SharedSentryOperationApprovals } from '../../../source/wallet/sentryOperationApprovals.ts';
import { executeSentryCryptoJob } from '../../../source/wallet/sentryCryptoExecution.ts';
import { SENTRY_NETWORKS } from '../../../source/shared/sentryNetworks.ts';
const script = '0014' + '12'.repeat(20),
  payout = '0014' + '13'.repeat(20);
const network = SENTRY_NETWORKS.testnet,
  chain = { genesisHash: network.genesisHash, era: 'pq-v4' };
const tx = new utils.bitcoinjs.Transaction();
tx.addInput(
  Buffer.alloc(32),
  0xffffffff,
  0xffffffff,
  Buffer.from('0102', 'hex')
);
tx.addOutput(
  Buffer.from(script, 'hex'),
  BigInt(network.collateralSatoshis) + 1200n
);
const prev = tx.toHex(),
  inputs = [{ txid: tx.getId(), vout: 0 }];
const cold =
  '5220' + sentryP2MRRoot(chain.genesisHash, 'collateral', '45'.repeat(32));
const request = buildSentryRegistration({
  chain,
  inputs,
  outputs: [{ valueSatoshis: network.collateralSatoshis, scriptHex: cold }],
  collateralOutpoint: { txid: '00'.repeat(32), vout: 0 },
  service: '127.0.0.1:8369',
  pqOwnerCommitment: '50'.repeat(32),
  pqVotingCommitment: '51'.repeat(32),
  operatorRewardBasisPoints: 0,
  payoutScript: payout,
});
const scope = {
    identity: 'local',
    rootPublicIdentity: 'local',
    network: { url: 'https://fixture.example' },
    assertRequestCurrent() {},
  },
  lifetime = { assertCurrent() {}, signal: new AbortController().signal };
const nodeId = '43'.repeat(32),
  metadata = {};
const host = {
  captureScope: () => scope,
  assertCurrent() {},
  getSettings: async () => ({
    network: 'testnet',
    serviceUrl: 'https://nodes.example',
    maxFeeSatoshis: '2000',
    keys: metadata.keys ?? [],
  }),
  network: () => 'testnet',
  runCrypto: executeSentryCryptoJob,
  captureCollateralAdmission: async () => ({ key: 'a', generation: 0 }),
  readJson: async (url) =>
    url.includes('/api/v2/tx/')
      ? { hex: prev }
      : { chain, node: metadata.node },
  runExclusive: async (work) => work(),
  withSigningMaterial: async (info, work) => {
    assert.equal(info.authentication, 'fixture');
    return work({ seed: 'fixture' });
  },
  ownsCollateral: async () => false,
  hasWalletAuthority: async () => false,
  loadKey: async () => ({ ...metadata.key }),
  reserveCollateral: async (_s, { reservation }) => {
    metadata.reserved = reservation;
  },
};
const wallet = new SharedSentryOperationApprovals(host),
  origin = 'https://node.example';
const id = await wallet.prepare(request, origin, scope, lifetime),
  review = wallet.getApproval(id);
assert.equal(review.fundingOnly, true);
assert.equal(
  review.review.fields.collateralAddress,
  sentryP2MRAddress(cold.slice(4), 'tsys')
);
assert.equal(
  review.review.fields.collateralSatoshis,
  network.collateralSatoshis
);
await assert.rejects(
  wallet.sign({ id, keyId: 'dapp-key', password: 'fixture' })
);
const result = await wallet.sign({ id, keyId: '', password: 'fixture' });
assert.equal(result.transactionHex, request.transactionHex);
assert.equal(result.signedAuthorization, null);
assert.deepEqual(metadata.reserved, {
  txid: decodeSentryTransaction(result.transactionHex).txid,
  vout: 0,
  pendingRegistration: true,
});
wallet.publishFeeAuthorization(id);
const fid = wallet.prepareFeePsbt(result.transactionHex, origin);
assert.equal(
  (await wallet.reviewFeePsbt(fid, result.transactionHex, lifetime)).operation,
  'register'
);
const master =
  '77'.repeat(32) +
  Buffer.from(chain.genesisHash, 'hex').reverse().toString('hex');
metadata.key = await executeSentryCryptoJob(
  {
    type: 'importOwnerMaster',
    secretKey: master,
    genesisHash: chain.genesisHash,
  },
  () => {}
);
const summary = {
  role: metadata.key.role,
  scheme: metadata.key.scheme,
  publicKey: metadata.key.publicKey,
  ownerMaster: true,
};
metadata.keys = [
  { ...summary, id: 'master', network: 'testnet', label: 'My owner' },
];
metadata.node = {
  proTxHash: nodeId,
  service: '127.0.0.1:8369',
  operatorPublicKey: '31'.repeat(32),
  operatorPayoutScript: '',
  ownerKeyId: '00'.repeat(20),
  votingKeyId: '00'.repeat(20),
  payoutScript: payout,
  pqVotingCommitment: '63'.repeat(32),
  collateralOutpoint: { txid: '65'.repeat(32), vout: 0 },
  pqOwnerRecord: {
    commitment: sentryP2MRRoot(
      chain.genesisHash,
      'owner',
      metadata.key.publicKey
    ),
    keyVersion: 1,
    activatedHeight: 102,
  },
};
const boundContext = {
  chain,
  network: network.encoding,
  node: metadata.node,
  previousTransactions: [prev],
  maxFeeSatoshis: '2000',
};
const draft = buildSentryRegistrarUpdate({
  chain,
  node: metadata.node,
  inputs,
  outputs: [{ valueSatoshis: network.collateralSatoshis, scriptHex: payout }],
});
const ownerId = await wallet.prepare(draft, origin, scope, lifetime);
assert.equal(
  wallet.getApproval(ownerId).review.fields.ownerSuccessorMode,
  'automatic'
);
assert.equal(wallet.getApproval(ownerId).keys[0].id, 'master');
const signed = await wallet.sign({
  id: ownerId,
  keyId: 'master',
  authorizationId: 'owner',
  password: 'fixture',
});
assert.equal(signed.complete, true);
assert.ok(
  matchesSentryManagementIntent(draft, {
    ...draft,
    transactionHex: signed.transactionHex,
  })
);
assert.ok(
  await verifySentryManagementOperation(
    { ...draft, transactionHex: signed.transactionHex },
    boundContext
  )
);
console.log(
  'Pali PQ internal registration, reservation, fee grant, and blinded owner rotation verified'
);

const prior = new utils.bitcoinjs.Transaction();
prior.addInput(
  Buffer.alloc(32),
  0xffffffff,
  0xffffffff,
  Buffer.from('0103', 'hex')
);
prior.addOutput(Buffer.from(script, 'hex'), BigInt(network.collateralSatoshis));
const priorId = prior.getId(),
  priorOut = { txid: priorId, vout: 0 };
metadata.node.collateralOutpoint = priorOut;
host.readJson = async (url) =>
  url.includes('/api/v2/tx/')
    ? { hex: url.endsWith(priorId) ? prior.toHex() : prev }
    : { chain, node: metadata.node };
const keyCommitment = 'ba'.repeat(32);
const dest =
  '5220' + sentryCollateralRootFromCommitment(chain.genesisHash, keyCommitment);
const roll = buildSentryRegistrarUpdate({
  chain,
  node: metadata.node,
  inputs: [...inputs, priorOut],
  outputs: [
    { valueSatoshis: network.collateralSatoshis, scriptHex: payout },
    { valueSatoshis: network.collateralSatoshis, scriptHex: dest },
  ],
  collateralRollover: { outputIndex: 1, keyCommitment },
});
const rid = await wallet.prepare(roll, origin, scope, lifetime);
assert.equal(
  wallet.getApproval(rid).review.fields.collateralAddress,
  sentryP2MRAddress(dest.slice(4), 'tsys')
);
const rolled = await wallet.sign({
  id: rid,
  keyId: 'master',
  authorizationId: 'owner',
  password: 'fixture',
});
assert.equal(rolled.complete, true);
assert.equal(metadata.reserved.rolloverFor, nodeId);
assert.equal(
  metadata.reserved.txid,
  decodeSentryTransaction(rolled.transactionHex).txid
);
wallet.publishFeeAuthorization(rid);
const token = wallet.prepareFeePsbt(rolled.transactionHex, origin);
assert.deepEqual(
  (await wallet.reviewFeePsbt(token, rolled.transactionHex, lifetime))
    .authorizedCollateralInput,
  priorOut
);
console.log(
  'Pali blinded native-witness collateral rollover verified through replacement reservation and original-input fee authorization'
);
