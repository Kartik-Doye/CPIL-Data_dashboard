import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hashPassword,
  isTrustedOriginHeader,
  parseCookies,
  verifyPassword,
} from './authService.js';

test('authService scrypt password hashing uses random salt and verifies accurately', () => {
  const pw = 'GoGas#Secure2026!';
  const hash1 = hashPassword(pw);
  const hash2 = hashPassword(pw);

  assert.ok(hash1.startsWith('scrypt$'));
  assert.notEqual(hash1, hash2, 'Each hashPassword call must generate a unique random salt');
  assert.equal(verifyPassword(pw, hash1), true);
  assert.equal(verifyPassword(pw, hash2), true);
  assert.equal(verifyPassword('WrongPassword', hash1), false);
  assert.equal(verifyPassword('', hash1), false);
  assert.equal(verifyPassword(pw, 'invalid-format'), false);
});

test('authService parseCookies decodes cookies safely and rejects malformed encoding without throwing', () => {
  const cookies = parseCookies('theme=dark; gogas_session=abc%2B123%3D%3D; malformed=%E0%A4%A');
  assert.equal(cookies.theme, 'dark');
  assert.equal(cookies.gogas_session, 'abc+123==');
  assert.equal(cookies.malformed, '%E0%A4%A');
  assert.deepEqual(parseCookies(undefined), {});
});

test('authService isTrustedOriginHeader allows matching host only and blocks foreign hosts', () => {
  assert.equal(isTrustedOriginHeader(undefined, 'localhost:5050'), true);
  assert.equal(isTrustedOriginHeader('http://localhost:5050', 'localhost:5050'), true);
  assert.equal(isTrustedOriginHeader('https://app.gogas.in', 'app.gogas.in'), true);
  assert.equal(isTrustedOriginHeader('http://localhost:9999', 'localhost:5050'), false);
  assert.equal(isTrustedOriginHeader('https://evil.example.com', 'localhost:5050'), false);
  assert.equal(isTrustedOriginHeader('not-a-url', 'localhost:5050'), false);
});
