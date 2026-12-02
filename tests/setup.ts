import { vi } from 'vitest';

// Password hashing is tuned to be slow in production (argon2id, 64 MB, 3 iterations). In tests that costs ~0.3s per hash
// on CI runners and pushes tests that create several users over the timeout. Hash with minimal cost instead; the real
// argon2 code still runs, and verifying reads the parameters from the encoded hash.
vi.mock('hash-wasm', async (importOriginal) => {
  const original = await importOriginal<typeof import('hash-wasm')>();
  return {
    ...original,
    argon2id: (options: Parameters<typeof original.argon2id>[0]) =>
      original.argon2id({ ...options, memorySize: 1024, iterations: 1 })
  };
});
