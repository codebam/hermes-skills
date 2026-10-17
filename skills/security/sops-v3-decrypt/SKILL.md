---
name: sops-v3-decrypt
description: Use when decrypting sops v3 files in pure JS/TS.
version: 1.0.0
author: Hermes Agent
license: MIT
metadata:
  hermes:
    tags: [sops, age, cryptography, react-native, expo]
    related_skills: []
---

# Decrypting getsops/sops v3 files in pure JS/TS

For environments with no sops binary (React Native/Expo Go, browsers). Reference
implementation: `~/Documents/git/sops-pass-mobile/src/lib/sops.ts` (+ `scripts/make-fixtures.sh`, `src/lib/__tests__/sops.test.ts`).

## When to use

- Building a client that decrypts a SOPS-encrypted YAML store on-device.
- Debugging `MAC mismatch` / GCM auth failures in a port.

## File format (YAML store)

- Top-level `sops:` metadata: `version`, `lastmodified` (RFC3339), `mac`, `unencrypted_suffix` (default `_unencrypted`), `mac_only_encrypted`, and recipient stanzas (`age:`, `kms:`, `piv-p256:`, `gcp_kms:`…).
- Encrypted scalars look like `ENC[AES256_GCM,data:<b64>,iv:<b64>,tag:<b64>,type:<str|bytes|int|float|bool>]`; empty `data:` = empty string.
- Leaves whose key ends in `unencrypted_suffix` are plaintext by design.

## Algorithm (verified against sops v3.13.x)

1. **Unwrap the file key**: for each `age` stanza, the stanza body is the file key
   wrapped in age format — unwrap with the `age-encryption` JS lib and the device
   identity. (YubiKey `age1yubikey1…` recipients show up as `piv-p256` stanzas and
   need hardware; mirror only the X25519 path on-device.)
2. **Decrypt values**: AES-256-GCM per value. sops uses **32-byte nonces** — noble
   (`@noble/ciphers`) accepts them; WebCrypto does NOT (throws), so use noble.
3. **AAD per value** = the value's path with components joined by `:` plus a
   trailing `:` (e.g. `nested:service.com:password:`).
4. **MAC** = SHA-512 over the concatenated plaintext leaf values in **document
   order** (when `mac_only_encrypted: true`, only the encrypted leaves; skip
   unencrypted-suffix keys). The stored `mac` is itself an `ENC[...]` value whose
   GCM **AAD is the RFC3339 `lastmodified` timestamp**. Verify before returning data;
   tampered files must fail closed.
5. Types: `type:str` → UTF-8 string; `int`/`float` → parse the plaintext; `bytes` →
   raw (base64 of decrypted bytes).

## Testing strategy (non-negotiable)

Generate fixtures with the real CLI and assert byte-exact parity with `sops -d`:

```sh
# age-keygen throwaway keys; write .sops.yaml with 2 recipients; then:
SOPS_AGE_KEY_FILE=key-a.txt sops -e plain.yaml > encrypted.yaml
SOPS_AGE_KEY_FILE=key-a.txt sops -d encrypted.yaml > expected.yaml
```

Cover: multi-recipient stanzas, `--mac-only-encrypted`, unicode/multiline/empty/
int/float/bool values, tamper (flip one b64 byte → MAC or GCM must fail), wrong
identity (must fail cleanly). **Also run the whole suite once with `crypto`
stubbed to `{ getRandomValues }` only** (vitest `vi.stubGlobal('crypto', …)`) —
that is the Hermes/Expo Go simulation and the regression test for the WebCrypto
trap above; and strip `crypto.subtle` in browser E2E via
`page.evaluateOnNewDocument` before any app code loads.

## Gotchas

- **Nonce 32 bytes** — the #1 port bug; also GCM tag is separate (`tag:` field).
- **Document order** matters for the MAC — parse with an order-preserving YAML lib
  (`yaml` npm) and walk the parsed tree in insertion order.
- **age-encryption's X25519 prefers WebCrypto — it breaks on Hermes/Expo Go.**
  Where `crypto` exists but `crypto.subtle` does not (Hermes: Expo provides
  `crypto.getRandomValues` only), `crypto.subtle.importKey` access throws a plain
  **TypeError**, and the library's internal noble fallback only catches
  ReferenceError/NotSupportedError — so both `identityToRecipient` (keygen side)
  and stanza unwrap crash with "Cannot read property 'importKey' of undefined".
  Fix: never let the library touch WebCrypto — do X25519 with @noble directly
  (`x25519.scalarMultBase` for recipients, `x25519.scalarMult` + HKDF-SHA256 +
  ChaCha20-Poly1305 for unwrap) and pass a custom `Identity` object
  (`{ unwrapFileKey(stanzas) }`, a documented `Decrypter.addIdentity` extension
  point). Bech32 for identity/recipient strings via `@scure/base`
  (`bech32.encodeFromBytes`/`decodeToBytes`). `forceWebCryptoOff(true)` exists in
  the lib's x25519.js but is not exported from the package root.
- Randomness: Hermes lacks WebCrypto → polyfill `globalThis.crypto.getRandomValues`
  from `expo-crypto` before anything crypto loads.
- `TextEncoder` is native in Hermes ≥ RN 0.74 but `TextDecoder` only since RN 0.85 —
  ship a guarded pure-JS fallback (and make its malformed-input semantics match the
  WHATWG maximal-subpart rule, or native-vs-polyfill diffs will bite).
- Onboarding a new recipient: add the public key to `.sops.yaml`, run
  `sops updatekeys <file>` (re-wraps the file key only — values are untouched),
  commit + push. Updatekeys needs exactly one identity that can decrypt today.
- GitHub sync for private vault repos: contents API + fine-grained PAT
  (Contents: Read) is enough — no git plumbing on-device.
