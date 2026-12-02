import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import {
  buildAuthorizedPhoneDirectory,
  extractPhoneLast10,
  lookupAuthorizedPhone,
  mergeTmContactsWithMappings,
  normalizeIndianPhone,
  normalizeIndianPhones,
  parseStationContactMappings,
} from './stationContactMapping.js';

function makeWorkbook(rows: Array<Array<unknown>>, headers = ['ERP Code', 'Station Name', 'State', 'Region', 'TM']) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('contact');
  sheet.addRow(['Station contacts']);
  sheet.addRow(headers);
  for (const row of rows) sheet.addRow(row);
  return workbook;
}

test('parses ERP-keyed station mappings and skips rows without an assigned TM', () => {
  const workbook = makeWorkbook([
    ['ST001', 'Station One', 'TN', 'Chennai', 'TM One'],
    ['ST002', 'Station Two', 'KA', 'Bengaluru', ''],
  ]);

  const result = parseStationContactMappings(workbook);

  assert.deepEqual(result, {
    mappings: [{
      erpCode: 'ST001',
      stationName: 'Station One',
      state: 'TN',
      region: 'Chennai',
      tm: 'TM One',
    }],
    skippedMissingTm: 1,
  });
});

test('rejects conflicting TM or station assignments for the same ERP code', () => {
  const workbook = makeWorkbook([
    ['ST001', 'Station One', 'TN', 'Chennai', 'TM One'],
    ['ST001', 'Station Renamed', 'TN', 'Chennai', 'TM Two'],
  ]);

  assert.throws(
    () => parseStationContactMappings(workbook),
    /conflicting non-empty mappings for ERP code/,
  );
});

test('normalizeIndianPhone and normalizeIndianPhones normalize valid numbers and reject invalid or group/lid JIDs', () => {
  assert.equal(normalizeIndianPhone('9876543210'), '919876543210');
  assert.equal(normalizeIndianPhone(9325555560), '919325555560');
  assert.equal(normalizeIndianPhone('+91 (987) 654-3210'), '919876543210');
  assert.equal(normalizeIndianPhone('09876543210'), '919876543210');
  assert.equal(normalizeIndianPhone('0091-98765-43210'), '919876543210');
  assert.equal(normalizeIndianPhone('8072 853 741'), '918072853741');
  assert.equal(normalizeIndianPhone(9.87654321e9), '919876543210');
  assert.equal(normalizeIndianPhone('9.87654321E+09'), '919876543210');

  // ExcelJS cell objects
  assert.equal(normalizeIndianPhone({ result: 9876543210 }), '919876543210');
  assert.equal(normalizeIndianPhone({ text: '+91 9876543210' }), '919876543210');
  assert.equal(normalizeIndianPhone({ richText: [{ text: '98765' }, { text: ' 43210' }] }), '919876543210');
  assert.equal(normalizeIndianPhone({ error: '#N/A' }), null);

  // WhatsApp JID handling
  assert.equal(normalizeIndianPhone('919876543210@c.us'), '919876543210');
  assert.equal(normalizeIndianPhone('919876543210@s.whatsapp.net'), '919876543210');
  assert.equal(normalizeIndianPhone('919876543210:12@s.whatsapp.net'), '919876543210');
  assert.equal(normalizeIndianPhone('123456789012345@lid'), null);
  assert.equal(normalizeIndianPhone('120363012345678901@g.us'), null);

  // Multi-number cells & deduplication
  assert.equal(normalizeIndianPhone('9765923895 / 9588439072'), '919765923895');
  assert.deepEqual(
    normalizeIndianPhones('9765923895 / 9588439072, +91 9765923895; 09123456789'),
    ['919765923895', '919588439072', '919123456789'],
  );

  // Reject invalid values
  assert.equal(normalizeIndianPhone(''), null);
  assert.equal(normalizeIndianPhone(0), null);
  assert.equal(normalizeIndianPhone('0'), null);
  assert.equal(normalizeIndianPhone('930438055'), null);
  assert.equal(normalizeIndianPhone('5123456789'), null);
  assert.equal(normalizeIndianPhone('not-a-phone'), null);
  assert.equal(normalizeIndianPhone(null), null);
  assert.deepEqual(normalizeIndianPhones('0'), []);

  // Last 10 helper
  assert.equal(extractPhoneLast10('+91 98765-43210'), '9876543210');
  assert.equal(extractPhoneLast10('12345@lid'), null);
});

test('parses optional TM/Coordinator/SS phone columns, multi-number SS cells, and filters sentinel 0 rows', () => {
  const workbook = makeWorkbook(
    [
      ['AC008', 'Station A', 'MH', 'Pune', 'TM Alpha', 9325555560, 'Ramesh', '9765923895 / 9588439072', 'Chandu', '+91 9820011223'],
      ['ST002', 'Station B', 'KA', 'Hubli', '0', 0, 'Suresh', '930438055', '-', '0'],
      ['0', '0', '0', '0', '0', '', '', '', '', ''],
    ],
    ['ERP Code', 'Station Name', 'State', 'Region', 'TM', 'TM Contact No.', 'SS', 'Mobile No.', 'Coordinator', 'Coordinator Phone'],
  );

  const result = parseStationContactMappings(workbook);

  assert.equal(result.skippedMissingTm, 1);
  assert.equal(result.mappings.length, 1);
  assert.deepEqual(result.mappings[0], {
    erpCode: 'AC008',
    stationName: 'Station A',
    state: 'MH',
    region: 'Pune',
    tm: 'TM Alpha',
    tmPhone: '919325555560',
    coordinator: 'Chandu',
    coordinatorPhone: '919820011223',
    ssName: 'Ramesh',
    ssPhone: '919765923895',
    ssPhones: ['919765923895', '919588439072'],
  });
});

test('mergeTmContactsWithMappings and buildAuthorizedPhoneDirectory resolve TMs and Coordinators while excluding SS and unmapped phones', () => {
  const baseMappings = [
    {
      erpCode: 'AY144',
      stationName: 'Station One',
      state: 'TN',
      region: 'Chennai',
      tm: 'Elango R',
      tmPhone: '919942013336',
      coordinator: 'Kalyani',
      coordinatorPhone: '919811122233',
      ssName: 'SS One',
      ssPhone: '919765923895',
      ssPhones: ['919765923895', '919588439072'],
    },
    {
      erpCode: 'AY145',
      stationName: 'Station Two',
      state: 'TN',
      region: 'Madurai',
      tm: 'Arun K',
      tmPhone: '919942013336',
    },
    {
      erpCode: 'MH001',
      stationName: 'Station Three',
      state: 'MH',
      region: 'Pune',
      tm: 'Chinmay',
      coordinator: 'Chandu',
    },
  ];

  const merged = mergeTmContactsWithMappings(baseMappings, {
    Chinmay: '+91 98222-33344',
  });
  assert.equal(merged[2].tmPhone, '919822233344');
  assert.equal(merged[0].tmPhone, '919942013336');

  const directory = buildAuthorizedPhoneDirectory(
    merged,
    { Chinmay: '9822233344' },
    { Chandu: '9833344455' },
  );

  // Shared TM phone aggregates both TMs and both stations
  const sharedEntry = lookupAuthorizedPhone('919942013336@c.us', directory);
  assert.ok(sharedEntry);
  assert.equal(sharedEntry.role, 'TM');
  assert.deepEqual(sharedEntry.tmNames, ['Elango R', 'Arun K']);
  assert.deepEqual(sharedEntry.erpCodes, ['AY144', 'AY145']);

  // Merged TM contact lookup via 10-digit input
  const chinmayEntry = lookupAuthorizedPhone('09822233344', directory);
  assert.ok(chinmayEntry);
  assert.equal(chinmayEntry.role, 'TM');
  assert.deepEqual(chinmayEntry.erpCodes, ['MH001']);

  // Coordinator from Contact.xlsx and coordinatorContacts map
  const kalyaniEntry = lookupAuthorizedPhone('9811122233', directory);
  assert.ok(kalyaniEntry);
  assert.equal(kalyaniEntry.role, 'COORDINATOR');
  assert.deepEqual(kalyaniEntry.erpCodes, ['AY144']);

  const chanduEntry = lookupAuthorizedPhone('919833344455', directory);
  assert.ok(chanduEntry);
  assert.equal(chanduEntry.role, 'COORDINATOR');
  assert.deepEqual(chanduEntry.erpCodes, ['MH001']);

  // SS phones and unmapped phones MUST NOT be authorized
  assert.equal(lookupAuthorizedPhone('9765923895', directory), null);
  assert.equal(lookupAuthorizedPhone('9588439072', directory), null);
  assert.equal(lookupAuthorizedPhone('9999999999', directory), null);
  assert.equal(lookupAuthorizedPhone('1234567890@lid', directory), null);
});

test('Contact.xlsx smoke check parses real workbook without sentinel 0 rows', async (t) => {
  const candidates = [
    path.resolve(process.cwd(), 'Contact.xlsx'),
    path.resolve(process.cwd(), '..', 'Contact.xlsx'),
  ];
  const contactPath = candidates.find((candidate) => fs.existsSync(candidate));
  if (!contactPath) {
    t.skip('Contact.xlsx not present in workspace root');
    return;
  }

  const workbook = await new ExcelJS.Workbook().xlsx.readFile(contactPath);
  const result = parseStationContactMappings(workbook);

  assert.ok(result.mappings.length >= 315, `Expected >= 315 mappings, got ${result.mappings.length}`);
  assert.equal(result.mappings.some((m) => m.erpCode === '0' || m.tm === '0'), false);
  for (const mapping of result.mappings) {
    if (mapping.tmPhone) {
      assert.match(mapping.tmPhone, /^91[6-9]\d{9}$/);
    }
    if (mapping.ssPhone) {
      assert.match(mapping.ssPhone, /^91[6-9]\d{9}$/);
    }
  }
});
