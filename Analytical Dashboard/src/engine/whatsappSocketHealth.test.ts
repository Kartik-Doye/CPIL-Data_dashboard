import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySocketState } from './whatsappService.js';

test('classifies stalled WhatsApp sockets so the keep-alive restarts them instead of reporting Ready', () => {
  assert.equal(classifySocketState('CONNECTED'), 'healthy');
  assert.equal(classifySocketState(''), 'healthy');
  for (const s of ['TIMEOUT', 'CLOSED', 'OPENING', 'PAIRING', 'timeout']) {
    assert.equal(classifySocketState(s), 'stalled', s);
  }
  for (const s of ['UNPAIRED', 'CONFLICT', 'TOS_BLOCK']) {
    assert.equal(classifySocketState(s), 'unlinked', s);
  }
});
