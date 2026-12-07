import assert from 'node:assert/strict';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { decodeRlp, getBytes } from 'ethers';
import { createFixtureSigner } from './development-signer.mjs';
import { ownerCommitment, signOwnerPayment } from './payment-frame.mjs';
import { loadPrivateSigner } from './private-signer-pin.mjs';

const chain = 31337n;
const profile = 'shrincs-private-v1';
const hex32 = /^0x[0-9a-f]{64}$/;
const addr = /^0x[0-9a-f]{40}$/;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const log = (value) => console.log(JSON.stringify(value));

function decryptOrCreate(path, create) {
  const pass = readFileSync(3);
  assert.ok(
    pass.length >= 16 && pass.length <= 4096,
    'Pass a private wallet password on file descriptor 3'
  );
  let key;
  try {
    if (create) {
      const salt = randomBytes(32),
        iv = randomBytes(12),
        seed = randomBytes(48);
      key = scryptSync(pass, salt, 32);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(profile));
      const bytes = Buffer.concat([
        salt,
        iv,
        cipher.update(seed),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
      writeFileSync(path, bytes, { mode: 0o600, flag: 'wx' });
      return seed;
    }
    assert.equal(
      statSync(path).mode & 0o077,
      0,
      'Private profile must be accessible only to its owner'
    );
    const bytes = readFileSync(path);
    assert.equal(bytes.length, 108);
    key = scryptSync(pass, bytes.subarray(0, 32), 32);
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(32, 44));
    cipher.setAAD(Buffer.from(profile));
    cipher.setAuthTag(bytes.subarray(92));
    return Buffer.concat([
      cipher.update(bytes.subarray(44, 92)),
      cipher.final(),
    ]);
  } finally {
    pass.fill(0);
    key?.fill(0);
  }
}

async function owner(module, root, rotation) {
  assert.ok(Number.isSafeInteger(rotation) && rotation >= 0);
  const derive = (name, length) =>
    Buffer.from(
      hkdfSync('sha256', root, profile, name + '/' + rotation, length)
    );
  // Portable encrypted profiles always use the official stateless fallback.
  const signer = await createFixtureSigner(
    module,
    derive('owner', 48),
    false,
    'zksys'
  );
  return { signer, publicKey: signer.publicKey, salt: derive('salt', 32) };
}

function connect(genesisPath, portText, keyPath) {
  const manifest = JSON.parse(readFileSync(genesisPath, 'utf8'));
  const fields = [
    'balance',
    'chain_id',
    'guest_sha256',
    'native_sha256',
    'network_salt',
    'profile',
    'sender',
  ];
  assert.deepEqual(Object.keys(manifest).sort(), fields);
  assert.equal(manifest.profile, profile);
  assert.equal(manifest.chain_id, Number(chain));
  assert.match(manifest.sender, addr);
  assert.match(manifest.balance, /^(0|[1-9][0-9]{0,77})$/);
  for (const k of ['guest_sha256', 'native_sha256', 'network_salt'])
    assert.match(manifest[k], hex32);
  const genesis = '0x' + sha(JSON.stringify(manifest, fields));
  assert.match(portText, /^[1-9][0-9]{0,4}$/);
  const port = Number(portText);
  assert.ok(port <= 65535);
  assert.equal(statSync(keyPath).mode & 0o077, 0);
  const keyText = readFileSync(keyPath, 'utf8').replace(/\n$/, '');
  assert.match(keyText, /^[0-9a-f]{64}$/);
  const key = Buffer.from(keyText, 'hex');
  return {
    manifest,
    async call(method, params) {
      const nonce = randomBytes(32).toString('hex');
      const body = Buffer.from(
        JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
      );
      const mac = (direction, bytes) =>
        createHmac('sha256', key)
          .update(direction + '\n' + nonce + '\n')
          .update(bytes)
          .digest();
      // Numeric loopback HTTP with no proxy, DNS, redirects or ambient credentials.
      const { data, tag } = await new Promise((resolve, reject) => {
        const req = request(
          {
            host: '127.0.0.1',
            port,
            path: '/',
            method: 'POST',
            agent: false,
            headers: {
              'content-type': 'application/json',
              'content-length': body.length,
              'x-zks-nonce': nonce,
              'x-zks-auth': mac('request', body).toString('hex'),
            },
          },
          (res) => {
            if (res.statusCode !== 200) {
              res.resume();
              reject(Error('Private node refused request'));
              return;
            }
            const chunks = [];
            let length = 0;
            res.on('data', (chunk) => {
              length += chunk.length;
              if (length > 65536) {
                req.destroy(Error('Private response too large'));
                return;
              }
              chunks.push(chunk);
            });
            res.on('error', reject);
            res.on('end', () =>
              resolve({
                data: Buffer.concat(chunks),
                tag: res.headers['x-zks-auth'],
              })
            );
          }
        );
        req.setTimeout(30000, () =>
          req.destroy(Error('Private node timed out'))
        );
        req.on('error', reject);
        req.end(body);
      });
      assert.equal(typeof tag, 'string');
      assert.match(tag, /^[0-9a-f]{64}$/);
      assert.ok(
        timingSafeEqual(mac('response', data), Buffer.from(tag, 'hex')),
        'Unauthenticated private node'
      );
      const response = JSON.parse(data);
      assert.equal(response.jsonrpc, '2.0');
      assert.equal(response.id, 1);
      assert.ok(!response.error, 'Private node rejected the request');
      const result = response.result;
      if (result === null && method === 'zks_getPrivatePaymentReceipt')
        return null;
      assert.equal(result.profile, profile);
      assert.equal(result.chain_id, Number(chain));
      assert.equal(result.genesis_hash, genesis);
      assert.equal(result.guest_sha256, manifest.guest_sha256);
      assert.equal(result.native_sha256, manifest.native_sha256);
      return result;
    },
    close() {
      key.fill(0);
    },
  };
}

const [wasm, command, vault, genesisPath, port, key, recipient, valueText] =
  process.argv.slice(2);
assert.ok(['create', 'address', 'status', 'send', 'receipt'].includes(command));
const module = await loadPrivateSigner(wasm);
const root = decryptOrCreate(vault, command === 'create');
let rpc;
try {
  const birth = await owner(module, root, 0);
  const sender =
    '0x' + ownerCommitment(chain, 0n, birth.salt, birth.publicKey).slice(-40);
  if (command === 'create' || command === 'address') {
    log({ profile, chain_id: Number(chain), sender });
  } else {
    rpc = connect(genesisPath, port, key);
    assert.equal(rpc.manifest.sender, sender);
    await rpc.call('zks_getPrivatePaymentProfile', {});
    if (command === 'receipt') {
      assert.match(recipient, hex32);
      const receipt = await rpc.call('zks_getPrivatePaymentReceipt', {
        transaction_id: recipient,
      });
      if (receipt) assert.equal(receipt.transaction_id, recipient);
      log(receipt);
    } else {
      const snapshot = async (address) => {
        const row = await rpc.call('zks_getPrivatePaymentAccount', { address });
        assert.equal(row.address, address);
        assert.match(row.root, hex32);
        assert.ok(Number.isSafeInteger(row.height) && row.height >= 0);
        assert.ok(Number.isSafeInteger(row.nonce) && row.nonce >= 0);
        assert.equal(row.code_empty, true);
        assert.match(row.balance, /^(0|[1-9][0-9]{0,77})$/);
        return row;
      };
      const before = await snapshot(sender);
      const current =
        before.nonce === 0 ? birth : await owner(module, root, before.nonce);
      const opening = ownerCommitment(
        chain,
        BigInt(before.nonce),
        current.salt,
        current.publicKey
      );
      assert.equal(before.commitment, before.nonce === 0 ? null : opening);
      if (command === 'status') {
        log(before);
      } else {
        assert.match(recipient, addr);
        assert.notEqual(recipient, sender);
        assert.match(valueText, /^[1-9][0-9]{0,77}$/);
        const value = BigInt(valueText);
        assert.ok(value < 1n << 256n);
        assert.equal(before.base_fee, '1');
        assert.ok(before.block_gas_limit >= 1000000);
        const dest = await snapshot(recipient);
        assert.equal(dest.root, before.root);
        const next = await owner(module, root, before.nonce + 1);
        const tx = {
          chainId: chain,
          nonce: BigInt(before.nonce),
          sender,
          recipient,
          value,
          calldata: '0x',
          maxFee: 10n ** 18n,
          tip: 10n ** 9n,
          verifyStateGas: 183600n,
        };
        const signed = signOwnerPayment(
          tx,
          current.signer,
          current.salt,
          next,
          before.commitment ?? undefined
        );
        const proof = getBytes(
          decodeRlp('0x' + signed.raw.slice(4))[3][0][5]
        ).subarray(64);
        assert.equal(proof.length, 5825);
        assert.equal(proof[48], 255);
        assert.ok(current.signer.verifyProof(getBytes(signed.digest), proof));
        // Print the local transaction ID before submission so a dropped response is recoverable.
        process.stderr.write('Private payment ID ' + signed.id + '\n');
        const receipt = await rpc.call('zks_sendPrivatePayment', {
          parent: before.root,
          raw: signed.raw,
        });
        assert.equal(receipt.transaction_id, signed.id);
        assert.equal(receipt.parent, before.root);
        assert.equal(receipt.height, before.height + 1);
        assert.deepEqual(
          await rpc.call('zks_getPrivatePaymentReceipt', {
            transaction_id: signed.id,
          }),
          receipt
        );
        const after = await snapshot(sender),
          destAfter = await snapshot(recipient);
        assert.equal(after.root, receipt.root);
        assert.equal(destAfter.root, receipt.root);
        assert.equal(after.nonce, before.nonce + 1);
        assert.equal(after.commitment, signed.next);
        assert.equal(typeof receipt.action_success, 'boolean');
        const gas = BigInt(receipt.execution_gas) + BigInt(receipt.state_gas);
        assert.equal(BigInt(receipt.fee_burned), gas);
        assert.equal(BigInt(receipt.tip), gas * tx.tip);
        const moved = receipt.action_success ? value : 0n;
        assert.equal(
          BigInt(after.balance),
          BigInt(before.balance) - gas * (1n + tx.tip) - moved
        );
        assert.equal(BigInt(destAfter.balance), BigInt(dest.balance) + moved);
        log({ ...receipt, rotation: after.nonce, installed: after.commitment });
      }
    }
  }
} finally {
  root.fill(0);
  rpc?.close();
}
