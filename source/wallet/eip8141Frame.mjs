import {
  concat,
  encodeRlp,
  decodeRlp,
  getAddress,
  getBytes,
  hexlify,
  keccak256,
  toBeHex,
} from 'ethers';

// EIP-8141 d44d2fd4. The private zkSYS payment profile has its own wire format.
const TYPE = '0x06';
const PROOF = 3;
const CLAIM_BYTES = 64;
// Syscoin's opt-in return check is part of the signed frame, independent of
// the target's selector. The base EIP-8141 draft does not define this bit.
export const FRAME_REQUIRE_TRUE = 8;

/**
 * @typedef {import('ethers').BytesLike} Bytes
 * @typedef {{
 *   mode: number,
 *   flags: number,
 *   target: Bytes | null,
 *   executionGas: bigint,
 *   stateGas: bigint,
 *   value: bigint,
 *   data: Bytes,
 *   proofLength?: bigint
 * }} Frame
 * @typedef {{
 *   chainId: bigint,
 *   nonceKeys?: [],
 *   nonce: bigint,
 *   sender: Bytes,
 *   frames: Frame[],
 *   maxFee: bigint,
 *   tip: bigint,
 *   blobVersionedHashes?: Bytes[]
 * }} FrameTransaction
 */
const UINT64 = 1n << 64n;
const UINT256 = 1n << 256n;

function uint(value, bound, field) {
  if (typeof value !== 'bigint' || value < 0n || value >= bound) {
    throw new RangeError(`Invalid frame transaction ${field}`);
  }
  return value === 0n ? '0x' : toBeHex(value);
}

function address(value) {
  if (getBytes(value).length !== 20)
    throw new Error('Expected 20-byte address');
  return value;
}

function typed(payload) {
  return concat([TYPE, encodeRlp(payload)]);
}

// The signed cap covers execution, the calldata floor, and separately budgeted
// state. Include the reserved witness even before it is available to the signer.
/** @param {FrameTransaction} tx */
export function maxFrameGas(tx) {
  const nonce = getBytes(
    concat([
      encodeRlp([]),
      encodeRlp(tx.nonce === 0n ? '0x' : toBeHex(tx.nonce)),
    ])
  );
  const tokens = (bytes) =>
    BigInt(bytes.length + 3 * bytes.reduce((n, b) => n + Number(b !== 0), 0));
  let intrinsic = 12000n + 4n * tokens(nonce),
    floor = 12000n + 64n * BigInt(nonce.length),
    execution = 0n,
    state = 0n;
  for (const f of tx.frames) {
    const bytes = getBytes(f.data);
    const claim = f.mode === 3 ? bytes.subarray(0, 64) : bytes;
    const witness = f.proofLength ?? BigInt(bytes.length - claim.length);
    const externalValue =
      f.value !== 0n &&
      f.target !== null &&
      getAddress(f.target) !== getAddress(tx.sender);
    const overhead = externalValue ? 6475n : 475n;
    intrinsic += overhead + 4n * tokens(claim) + 16n * witness;
    floor += overhead + 64n * (BigInt(claim.length) + witness);
    execution += f.executionGas;
    state += f.stateGas;
  }
  execution += intrinsic;
  const charged = execution > floor ? execution : floor;
  if (tx.chainId === 5757n && charged > 1n << 24n)
    throw new Error('Frame exceeds the execution gas cap');
  return charged + state;
}

/** @param {FrameTransaction} tx */
function fields(tx, elideProofs) {
  const {
    chainId,
    nonceKeys = [],
    nonce,
    sender,
    frames,
    maxFee,
    tip,
    blobVersionedHashes = [],
  } = tx;
  if (!Array.isArray(nonceKeys) || nonceKeys.length !== 0)
    throw new Error('Nonce keys are reserved');
  if (frames.length < 1 || frames.length > 64) {
    throw new RangeError('Expected between 1 and 64 frames');
  }
  let totalGas = 0n;
  const encodedFrames = frames.map((frame, index) => {
    const {
      mode,
      flags,
      target,
      executionGas,
      stateGas,
      value,
      data,
      proofLength,
    } = frame;
    if (!Number.isInteger(mode) || mode < 0 || mode > PROOF) {
      throw new RangeError('Invalid frame mode');
    }
    if (
      !Number.isInteger(flags) ||
      flags < 0 ||
      flags > 15 ||
      (mode === PROOF && flags !== 0) ||
      (mode === 1 && flags & 4) ||
      (flags & FRAME_REQUIRE_TRUE &&
        (mode !== 2 ||
          flags & 3 ||
          target === null ||
          hexlify(target) === hexlify(sender)))
    ) {
      throw new RangeError('Invalid frame flags');
    }
    if (flags & 2 && target !== null && hexlify(target) !== hexlify(sender)) {
      throw new Error('Execution approval target must be the sender');
    }
    if (flags & 4 && (!frames[index + 1] || frames[index + 1].mode === 1)) {
      throw new Error('Atomic batch requires a following non-VERIFY frame');
    }
    if ((flags | (frames[index - 1]?.flags ?? 0)) & 4 && flags & 3) {
      throw new Error('Atomic batch frames cannot approve');
    }
    if (mode !== 2 && value !== 0n)
      throw new Error('Only SENDER frames can transfer value');
    const limits = [
      uint(executionGas, UINT64, 'execution gas'),
      uint(stateGas, UINT64, 'state gas'),
    ];
    totalGas += executionGas + stateGas;
    if (totalGas >= UINT64)
      throw new RangeError('Frame gas sum exceeds uint64');

    const bytes = getBytes(data);
    let encodedData = bytes;
    if (mode === PROOF) {
      if (
        stateGas !== 0n ||
        (index > 0 && frames[index - 1].mode !== PROOF) ||
        bytes.length < CLAIM_BYTES ||
        bytes.subarray(0, 32).every((byte) => byte === 0)
      ) {
        throw new Error('Invalid proof frame');
      }
      if (
        proofLength !== undefined &&
        (!elideProofs || bytes.length !== CLAIM_BYTES)
      ) {
        throw new Error(
          'Reserved proof length requires an unsigned claim without proof bytes'
        );
      }
      if (elideProofs) {
        const length = proofLength ?? BigInt(bytes.length - CLAIM_BYTES);
        encodedData = [
          bytes.subarray(0, CLAIM_BYTES),
          uint(length, UINT64, 'proof length'),
        ];
      }
    } else if (proofLength !== undefined) {
      throw new Error('Only PROOF frames can reserve proof length');
    }
    return [
      uint(BigInt(mode), 4n, 'mode'),
      uint(BigInt(flags), 16n, 'flags'),
      target === null ? '0x' : address(target),
      limits,
      uint(value, UINT256, 'value'),
      encodedData,
    ];
  });
  const blobs = blobVersionedHashes.map((hash) => {
    const bytes = getBytes(hash);
    if (bytes.length !== 32 || bytes[0] !== 1)
      throw new Error('Invalid blob versioned hash');
    return hash;
  });
  return [
    uint(chainId, UINT256, 'chain ID'),
    [],
    uint(nonce, UINT64 - 1n, 'nonce'),
    address(sender),
    encodedFrames,
    [uint(maxFee, UINT256, 'max fee'), uint(tip, UINT256, 'priority fee')],
    blobs,
  ];
}

/**
 * PROOF data may contain only the 64-byte claim when proofLength is reserved.
 * @param {FrameTransaction} tx
 */
export function frameSigningPreimage(tx) {
  return typed(fields(tx, true));
}

/** @param {FrameTransaction} tx */
export function frameSigningHash(tx) {
  return keccak256(frameSigningPreimage(tx));
}

/** @param {FrameTransaction} tx */
export function encodeFrameTransaction(tx) {
  return typed(fields(tx, false));
}

// Re-encoding checks canonical RLP integers, exact field counts and the frame rules.
export function decodeFrameTransaction(raw) {
  if (typeof raw !== 'string' || !raw.startsWith(TYPE))
    throw new Error('Invalid frame transaction type');
  const tuple = (value, arity) => {
    if (!Array.isArray(value) || value.length !== arity)
      throw new Error('Invalid frame transaction tuple');
    return value;
  };
  const integer = (hex) => {
    if (typeof hex !== 'string' || hex.length > 66)
      throw new Error('Invalid frame integer');
    return hex === '0x' ? 0n : BigInt(hex);
  };
  const [chain, nonceKeys, nonce, sender, frames, fees, blobs] = tuple(
    decodeRlp('0x' + raw.slice(4)),
    7
  );
  const [maxFee, tip] = tuple(fees, 2);
  if (!Array.isArray(frames) || frames.length > 64 || !Array.isArray(blobs))
    throw new Error('Invalid frame list');
  const tx = {
    chainId: integer(chain),
    nonceKeys,
    nonce: integer(nonce),
    sender,
    maxFee: integer(maxFee),
    tip: integer(tip),
    blobVersionedHashes: blobs,
    frames: frames.map((entry) => {
      const [mode, flags, target, limits, value, data] = tuple(entry, 6);
      const [execution, state] = tuple(limits, 2);
      return {
        mode: Number(integer(mode)),
        flags: Number(integer(flags)),
        target: target === '0x' ? null : target,
        executionGas: integer(execution),
        stateGas: integer(state),
        value: integer(value),
        data,
      };
    }),
  };
  if (encodeFrameTransaction(tx) !== raw)
    throw new Error('Noncanonical frame transaction');
  return tx;
}

/** @param {FrameTransaction} tx */
export function frameTransactionId(tx) {
  // Pending claim-only frames cannot produce a transaction identity.
  const payload = fields(tx, false);
  const proofDigests = payload[4]
    .filter((frame) => frame[0] === '0x03')
    .map((frame) => keccak256(getBytes(frame[5]).subarray(CLAIM_BYTES)));
  return keccak256(
    typed([frameSigningHash(tx), keccak256(concat(proofDigests))])
  );
}
