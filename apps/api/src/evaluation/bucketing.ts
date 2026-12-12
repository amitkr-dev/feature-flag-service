/**
 * Deterministic user bucketing via MurmurHash3 x86 32-bit.
 *
 * No-user-key behavior:
 * If `userContext.key` is missing or empty, the user is NEVER bucketed.
 * Any rollout step (rule-level rollout or flag-level rollout) treats the user
 * as outside the rollout and returns the off value with reason `DEFAULT`.
 * Targeting rules without a rollout percentage still evaluate normally.
 */

const C1 = 0xcc9e2d51;
const C2 = 0x1b873593;
const FMIX_C1 = 0x85ebca6b;
const FMIX_C2 = 0xc2b2ae35;
const textEncoder = new TextEncoder();

function rotl32(value: number, bits: number): number {
  return (value << bits) | (value >>> (32 - bits));
}

export function murmurHash3_x86_32(input: string, seed = 0): number {
  const bytes = textEncoder.encode(input);
  const length = bytes.length;
  const nBlocks = Math.floor(length / 4);
  let hash = seed | 0;

  for (let i = 0; i < nBlocks; i++) {
    const offset = i * 4;
    let k1 =
      (bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24);

    k1 = Math.imul(k1, C1);
    k1 = rotl32(k1, 15);
    k1 = Math.imul(k1, C2);

    hash ^= k1;
    hash = rotl32(hash, 13);
    hash = (Math.imul(hash, 5) + 0xe6546b64) | 0;
  }

  const tailOffset = nBlocks * 4;
  const tailLength = length & 3;
  if (tailLength > 0) {
    let k1 = 0;
    if (tailLength === 3) {
      k1 ^= (bytes[tailOffset + 2] ?? 0) << 16;
    }
    if (tailLength >= 2) {
      k1 ^= (bytes[tailOffset + 1] ?? 0) << 8;
    }
    k1 ^= bytes[tailOffset] ?? 0;
    k1 = Math.imul(k1, C1);
    k1 = rotl32(k1, 15);
    k1 = Math.imul(k1, C2);
    hash ^= k1;
  }

  hash ^= length;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, FMIX_C1);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, FMIX_C2);
  hash ^= hash >>> 16;

  return hash >>> 0;
}

export function getBucket(flagKey: string, userKey: string): number {
  const hash = murmurHash3_x86_32(`${flagKey}:${userKey}`, 0);
  return hash % 100;
}
