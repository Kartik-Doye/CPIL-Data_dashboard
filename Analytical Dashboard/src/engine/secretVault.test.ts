import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decryptSecret,
  encryptSecret,
  isEncryptedSecret,
} from './secretVault.js';

test('secretVault encrypts and decrypts secrets using AES-256-GCM and avoids double-encryption', () => {
  const plain = 'AIzaSyD-ExampleSecretKeyValue123456';
  assert.equal(isEncryptedSecret(plain), false);

  const encrypted = encryptSecret(plain);
  assert.equal(isEncryptedSecret(encrypted), true);
  assert.notEqual(encrypted, plain);
  assert.equal(encrypted.includes(plain), false);
  assert.equal(decryptSecret(encrypted), plain);

  // Already-encrypted secret is idempotent
  assert.equal(encryptSecret(encrypted), encrypted);
});

test('secretVault handles empty values, legacy plaintext, and rejects tampered ciphertext', () => {
  assert.equal(encryptSecret(''), '');
  assert.equal(decryptSecret(''), '');
  assert.equal(decryptSecret(null), '');
  assert.equal(decryptSecret('legacy-plaintext-password'), 'legacy-plaintext-password');

  const encrypted = encryptSecret('super-secret-smtp-password');
  const parts = encrypted.split(':');
  // Corrupt one hex char in the authTag
  const corruptedTag = `${parts[3][0] === 'a' ? 'b' : 'a'}${parts[3].slice(1)}`;
  const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:${corruptedTag}:${parts[4]}`;
  assert.throws(() => decryptSecret(tampered));

  assert.throws(() => decryptSecret('enc:v1:malformed'), /Malformed encrypted secret envelope/i);
});
