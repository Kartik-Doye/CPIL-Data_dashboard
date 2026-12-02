import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StationFieldNote, StationRecord, TMSummary } from '../types.js';
import {
  buildAuthorizedPhoneDirectory,
  type AuthorizedContactEntry,
  type StationContactMapping,
} from './stationContactMapping.js';
import {
  computeMyRankReply,
  formatStationFieldNotesSection,
  handleInboundWhatsAppMessage,
  loadStationFieldNotesForEmail,
  parseInboundCommand,
  resolveAuthorizedSender,
  resolveTargetStationForSender,
  type InboundAuditLogInput,
  type StationActionStore,
  type StationFieldNoteInsertInput,
} from './whatsappInbound.js';

function makeStation(overrides: Partial<StationRecord> = {}): StationRecord {
  return {
    id: 'st-1',
    erp_code: 'AY144',
    alds_name: 'Ayodhya Bypass',
    type: 'LOCO',
    coordinator: 'Vikram',
    state: 'MH',
    tm: 'Suresh',
    tank_cap: '10KL',
    sale_qty: 2000,
    collection: 154000,
    new_rate: 77,
    other: 0,
    diff: 0,
    erp_rate: 77,
    ret_test_cal: 0,
    free_sale_litres: 0,
    free_sale_rupees: 0,
    scheme: 0,
    paytm: 50000,
    net_cash_collection: 104000,
    closing_dip_in_ltr: 4000,
    remark: '',
    net_total_collection: 154000,
    effective_rsp: 77,
    collection_check: 0,
    scheme_as_per_ho: 0,
    free_sale_pct: 0,
    sale_date: '2026-12-01',
    days_left: 2.0,
    trend_slope: 0,
    status_band: 'On track',
    daily_target: 2500,
    mtd_sale_qty: 20000,
    mtd_achievement_pct: 88.5,
    monthly_target_achieved_pct: 45.0,
    ...overrides,
  };
}

function makeTmSummary(overrides: Partial<TMSummary> = {}): TMSummary {
  return {
    tm: 'Suresh',
    coordinator: 'Vikram',
    stations: 2,
    total_sale_qty: 10000,
    total_collection: 770000,
    avg_daily_sale: 5000,
    zero_sale_count: 0,
    efficiency_pct: 100,
    daily_target: 10000,
    mtd_achievement_pct: 95.0,
    monthly_target_achieved_pct: 50.0,
    ...overrides,
  };
}

function makeDirectory() {
  const mappings: StationContactMapping[] = [
    {
      erpCode: 'AY144',
      stationName: 'Ayodhya Bypass',
      state: 'MH',
      region: 'West',
      tm: 'Suresh',
      tmPhone: '919876543210',
      coordinator: 'Vikram',
      coordinatorPhone: '919811112222',
      ssName: 'Raju',
      ssPhone: '919700001111',
      ssPhones: ['919700001111'],
    },
    {
      erpCode: 'KA04',
      stationName: 'Kayrambedu',
      state: 'KA',
      region: 'South',
      tm: 'Suresh',
      tmPhone: '919876543210',
      coordinator: 'Vikram',
      coordinatorPhone: '919811112222',
    },
    {
      erpCode: 'TN09',
      stationName: 'Chennai South',
      state: 'TN',
      region: 'South',
      tm: 'Elango R',
      tmPhone: '919942013336',
    },
  ];
  return buildAuthorizedPhoneDirectory(mappings);
}

test('parseInboundCommand parses 1, 1 <ERP>, 2 <reason>, 2 <ERP> <reason>, MY, and rejects empty 2', () => {
  assert.deepEqual(parseInboundCommand('1'), { type: '1' });
  assert.deepEqual(parseInboundCommand('  1  ay144 '), { type: '1', erpCode: 'AY144' });
  assert.deepEqual(parseInboundCommand('2 Tanker delayed at depot'), {
    type: '2',
    reason: 'Tanker delayed at depot',
  });
  assert.deepEqual(parseInboundCommand('2: Dispenser power outage'), {
    type: '2',
    reason: 'Dispenser power outage',
  });
  assert.deepEqual(parseInboundCommand('2 AY144 Compressor trip'), {
    type: '2',
    erpCode: 'AY144',
    reason: 'Compressor trip',
  });
  assert.deepEqual(parseInboundCommand('2 ka04 Low pressure', ['AY144', 'KA04']), {
    type: '2',
    erpCode: 'KA04',
    reason: 'Low pressure',
  });
  // Must not eat normal English words as ERP code
  assert.deepEqual(parseInboundCommand('2 Tanker delayed', ['AY144', 'KA04']), {
    type: '2',
    reason: 'Tanker delayed',
  });
  // Empty / whitespace-only reason after 2 is rejected as UNKNOWN
  assert.equal(parseInboundCommand('2').type, 'UNKNOWN');
  assert.equal(parseInboundCommand('2   ').type, 'UNKNOWN');
  assert.equal(parseInboundCommand('2:   ').type, 'UNKNOWN');

  assert.deepEqual(parseInboundCommand('my'), { type: 'MY' });
  assert.deepEqual(parseInboundCommand('  MY  '), { type: 'MY' });
  assert.equal(parseInboundCommand('100').type, 'UNKNOWN');
  assert.equal(parseInboundCommand('hello team').type, 'UNKNOWN');
});

test('strict authorization ignores unmapped, SS-only, @g.us, and @lid senders with zero mutations', async () => {
  const directory = makeDirectory();
  assert.equal(resolveAuthorizedSender('+91 98765 43210', directory).authorized, true);
  assert.equal(resolveAuthorizedSender('09876543210', directory).authorized, true);
  assert.equal(resolveAuthorizedSender('919876543210@c.us', directory).authorized, true);
  const coordAuth = resolveAuthorizedSender('919811112222', directory);
  assert.equal(coordAuth.authorized, true);
  if (coordAuth.authorized) {
    assert.equal(coordAuth.role, 'COORDINATOR');
  }

  // SS-only phone, unmapped phone, group JID, and raw @lid must all be rejected
  assert.equal(resolveAuthorizedSender('919700001111', directory).authorized, false);
  assert.equal(resolveAuthorizedSender('919999999999', directory).authorized, false);
  assert.equal(resolveAuthorizedSender('120363000111@g.us', directory).authorized, false);
  assert.equal(resolveAuthorizedSender('919876543210@lid', directory).authorized, false);
  assert.equal(resolveAuthorizedSender('', directory).authorized, false);

  let savedStoreCalls = 0;
  const fieldNotes: StationFieldNoteInsertInput[] = [];
  const auditLogs: InboundAuditLogInput[] = [];
  const replies: string[] = [];

  for (const badSender of ['919700001111', '919999999999', '120363000111@g.us', '919876543210@lid']) {
    const res = await handleInboundWhatsAppMessage({
      fromPhone: badSender,
      body: '1',
      now: new Date('2026-12-01T05:30:00Z'),
      deps: {
        directory,
        saveActionStore: async () => {
          savedStoreCalls++;
        },
        insertFieldNote: async (note) => {
          fieldNotes.push(note);
        },
        insertInboundLog: async (entry) => {
          auditLogs.push(entry);
        },
        sendReply: async (text) => {
          replies.push(text);
        },
      },
    });
    assert.equal(res.authorized, false);
    assert.equal(res.mutatedDb, false);
    assert.equal(res.replySent, undefined);
  }

  assert.equal(savedStoreCalls, 0);
  assert.equal(fieldNotes.length, 0);
  assert.equal(replies.length, 0);
  assert.equal(auditLogs.length, 4);
  assert.ok(auditLogs.every((l) => l.authorized === false));
});

test('command 1 and 1 <ERP> mark Tanker Dispatched with timestamp & TM name and reject unowned ERP', async () => {
  const directory = makeDirectory();
  const stations: StationRecord[] = [
    makeStation({ erp_code: 'AY144', alds_name: 'Ayodhya Bypass', days_left: 2.5, sale_qty: 2000 }),
    makeStation({ erp_code: 'KA04', alds_name: 'Kayrambedu', state: 'KA', days_left: 0.6, sale_qty: 1200 }),
    makeStation({ erp_code: 'TN09', alds_name: 'Chennai South', state: 'TN', tm: 'Elango R', days_left: 0.2 }),
  ];

  let actionStore: StationActionStore = {};
  const fieldNotes: StationFieldNoteInsertInput[] = [];
  const replies: string[] = [];

  // Without explicit ERP, picks highest-urgency station for Suresh (KA04 with 0.6d left)
  const res1 = await handleInboundWhatsAppMessage({
    fromPhone: '919876543210@c.us',
    body: '1',
    now: new Date('2026-12-01T06:00:00Z'),
    deps: {
      directory,
      saleDate: '2026-12-01',
      stations,
      tmSummaries: [makeTmSummary()],
      loadActionStore: async () => actionStore,
      saveActionStore: async (next) => {
        actionStore = next;
      },
      insertFieldNote: async (note) => {
        fieldNotes.push(note);
      },
      insertInboundLog: async () => {},
      sendReply: async (text) => {
        replies.push(text);
      },
    },
  });

  assert.equal(res1.authorized, true);
  assert.equal(res1.mutatedDb, true);
  assert.equal(res1.commandType, '1');
  assert.equal(res1.erpCode, 'KA04');
  assert.equal(actionStore['2026-12-01'].KA04.status, 'Tanker Dispatched');
  assert.match(actionStore['2026-12-01'].KA04.note, /Suresh/);
  assert.equal(actionStore['2026-12-01'].KA04.updatedAt, '2026-12-01T06:00:00.000Z');
  assert.equal(fieldNotes.length, 1);
  assert.equal(fieldNotes[0].command_type, '1');
  assert.equal(fieldNotes[0].action_status, 'Tanker Dispatched');
  assert.equal(replies.length, 1);
  assert.match(replies[0], /\*Kayrambedu\* \(KA04\)/);
  assert.match(replies[0], /Suresh/);

  // Explicit owned ERP code targets AY144
  const resExplicit = await handleInboundWhatsAppMessage({
    fromPhone: '+919876543210',
    body: '1 AY144',
    now: new Date('2026-12-01T06:15:00Z'),
    deps: {
      directory,
      saleDate: '2026-12-01',
      stations,
      tmSummaries: [makeTmSummary()],
      loadActionStore: async () => actionStore,
      saveActionStore: async (next) => {
        actionStore = next;
      },
      insertFieldNote: async (note) => {
        fieldNotes.push(note);
      },
      insertInboundLog: async () => {},
      sendReply: async (text) => {
        replies.push(text);
      },
    },
  });
  assert.equal(resExplicit.erpCode, 'AY144');
  assert.equal(resExplicit.mutatedDb, true);
  assert.equal(actionStore['2026-12-01'].AY144.status, 'Tanker Dispatched');

  // Unowned explicit ERP code (TN09 belongs to Elango R, not Suresh) is rejected safely
  const notesBefore = fieldNotes.length;
  const resUnowned = await handleInboundWhatsAppMessage({
    fromPhone: '919876543210',
    body: '1 TN09',
    now: new Date('2026-12-01T06:20:00Z'),
    deps: {
      directory,
      saleDate: '2026-12-01',
      stations,
      tmSummaries: [makeTmSummary()],
      loadActionStore: async () => actionStore,
      saveActionStore: async () => {
        throw new Error('Should not mutate action store for unowned ERP code');
      },
      insertFieldNote: async () => {
        throw new Error('Should not insert field note for unowned ERP code');
      },
      insertInboundLog: async () => {},
    },
  });
  assert.equal(resUnowned.authorized, true);
  assert.equal(resUnowned.mutatedDb, false);
  assert.equal(fieldNotes.length, notesBefore);
});

test('command 2 <reason> and 2 <ERP> <reason> log field reasons and preserve existing non-Open status', async () => {
  const directory = makeDirectory();
  const stations: StationRecord[] = [
    makeStation({ erp_code: 'AY144', alds_name: 'Ayodhya Bypass', sale_qty: 0, days_left: 2.0 }),
    makeStation({ erp_code: 'KA04', alds_name: 'Kayrambedu', state: 'KA', sale_qty: 1200, days_left: 4.0 }),
  ];

  let actionStore: StationActionStore = {
    '2026-12-01': {
      KA04: { status: 'Tanker Dispatched', note: 'Earlier dispatch', updatedAt: '2026-12-01T05:00:00Z' },
    },
  };
  const fieldNotes: StationFieldNoteInsertInput[] = [];
  const replies: string[] = [];

  const res2 = await handleInboundWhatsAppMessage({
    fromPhone: '919876543210',
    body: '2 KA04 Tanker stuck at toll plaza',
    now: new Date('2026-12-01T07:00:00Z'),
    deps: {
      directory,
      saleDate: '2026-12-01',
      stations,
      tmSummaries: [makeTmSummary()],
      loadActionStore: async () => actionStore,
      saveActionStore: async (next) => {
        actionStore = next;
      },
      insertFieldNote: async (note) => {
        fieldNotes.push(note);
      },
      insertInboundLog: async () => {},
      sendReply: async (text) => {
        replies.push(text);
      },
    },
  });

  assert.equal(res2.authorized, true);
  assert.equal(res2.mutatedDb, true);
  assert.equal(res2.commandType, '2');
  assert.equal(res2.erpCode, 'KA04');
  // Existing Tanker Dispatched status is preserved
  assert.equal(actionStore['2026-12-01'].KA04.status, 'Tanker Dispatched');
  assert.match(actionStore['2026-12-01'].KA04.note, /Tanker stuck at toll plaza/);
  assert.equal(fieldNotes.length, 1);
  assert.equal(fieldNotes[0].command_type, '2');
  assert.equal(fieldNotes[0].reason_text, 'Tanker stuck at toll plaza');
  assert.match(replies[0], /Field Reason Logged/);
  assert.match(replies[0], /Tanker stuck at toll plaza/);
});

test('command MY returns accurate rank, MTD %, exact litres/station to #1, and handles leader/tie/coordinator', async () => {
  const directory = makeDirectory();
  const stations: StationRecord[] = [
    makeStation({ erp_code: 'TN09', tm: 'Elango R', coordinator: 'Anil', state: 'TN', sale_qty: 6000, daily_target: 5000 }),
    makeStation({ erp_code: 'AY144', tm: 'Suresh', coordinator: 'Vikram', state: 'MH', sale_qty: 5000, daily_target: 5000 }),
    makeStation({ erp_code: 'KA04', tm: 'Suresh', coordinator: 'Vikram', state: 'KA', sale_qty: 5000, daily_target: 5000 }),
  ];
  const tmSummaries: TMSummary[] = [
    makeTmSummary({
      tm: 'Elango R',
      stations: 1,
      total_sale_qty: 6000,
      daily_target: 5000,
      efficiency_pct: 120.0,
      mtd_achievement_pct: 110.2,
    }),
    makeTmSummary({
      tm: 'Suresh',
      stations: 2,
      total_sale_qty: 10000,
      daily_target: 10000,
      efficiency_pct: 100.0,
      mtd_achievement_pct: 94.5,
    }),
    makeTmSummary({
      tm: 'Praveen Kumar',
      stations: 3,
      total_sale_qty: 10800,
      daily_target: 12000,
      efficiency_pct: 90.0,
      mtd_achievement_pct: 88.0,
    }),
  ];

  // 1. Runner-up TM (#2 / 3): needs 20% of 10,000 = 2,000 L total = 1,000 L/station extra (6,000 L/stn)
  const replies: string[] = [];
  const resMy = await handleInboundWhatsAppMessage({
    fromPhone: '919876543210',
    body: 'MY',
    deps: {
      directory,
      saleDate: '2026-12-01',
      stations,
      tmSummaries,
      insertInboundLog: async () => {},
      sendReply: async (text) => {
        replies.push(text);
      },
    },
  });

  assert.equal(resMy.authorized, true);
  assert.equal(resMy.commandType, 'MY');
  assert.equal(resMy.mutatedDb, false);
  assert.match(replies[0], /#2 \/ 3/);
  assert.match(replies[0], /94\.5%/);
  assert.match(replies[0], /\+1,000 L\/station tomorrow/);
  assert.match(replies[0], /6,000 L\/stn/);

  // 2. Leader (#1 / 3)
  const leaderRes = await handleInboundWhatsAppMessage({
    fromPhone: '919942013336',
    body: 'my',
    deps: {
      directory,
      saleDate: '2026-12-01',
      stations,
      tmSummaries,
      insertInboundLog: async () => {},
    },
  });
  assert.match(leaderRes.replySent || '', /#1 \/ 3/);
  assert.match(leaderRes.replySent || '', /You are #1!/);

  // 3. Tied-at-#1 efficiency edge case + 0-station guard
  const tiedSender: AuthorizedContactEntry = {
    normalizedPhone: '919800000001',
    role: 'TM',
    primaryName: 'Suresh',
    tmNames: ['Suresh'],
    coordinatorNames: [],
    erpCodes: [],
    stations: [],
  };
  const tiedReply = computeMyRankReply(
    tiedSender,
    [
      makeTmSummary({ tm: 'Elango R', stations: 1, efficiency_pct: 100.0, mtd_achievement_pct: 105.0, daily_target: 5000, total_sale_qty: 5000 }),
      makeTmSummary({ tm: 'Suresh', stations: 0, efficiency_pct: 100.0, mtd_achievement_pct: 95.0, daily_target: 10000, total_sale_qty: 10000 }),
    ],
    [],
    '2026-12-01',
  );
  assert.equal(tiedReply.tmBreakdowns[0].rank, 2);
  assert.equal(tiedReply.tmBreakdowns[0].extraLitresTotalToFirst, 1);
  assert.equal(tiedReply.tmBreakdowns[0].extraLitresPerStationTomorrow, 0);

  // 4. Coordinator role resolves portfolio TMs via station coordinator field
  const coordAuth = resolveAuthorizedSender('919811112222', directory);
  assert.equal(coordAuth.authorized, true);
  if (coordAuth.authorized) {
    const coordRank = computeMyRankReply(coordAuth.entry, tmSummaries, stations, '2026-12-01');
    assert.equal(coordRank.tmBreakdowns.length, 1);
    assert.equal(coordRank.tmBreakdowns[0].tm, 'Suresh');
  }
});

test('resolveTargetStationForSender prefers critical not-dispatched stations deterministically', () => {
  const directory = makeDirectory();
  const auth = resolveAuthorizedSender('919876543210', directory);
  assert.equal(auth.authorized, true);
  if (!auth.authorized) return;

  const stations = [
    makeStation({ erp_code: 'KA04', days_left: 0.5, sale_qty: 1000 }),
    makeStation({ erp_code: 'AY144', days_left: 4.0, sale_qty: 0 }),
  ];

  // When KA04 is already Tanker Dispatched, falls back to zero-sale AY144
  const selected = resolveTargetStationForSender(auth.entry, stations, {
    KA04: { status: 'Tanker Dispatched' },
  });
  assert.equal(selected?.erp_code, 'AY144');
});

test('formatStationFieldNotesSection handles empty, avoids bullet char, and escapes HTML', async () => {
  assert.deepEqual(formatStationFieldNotesSection([]), { text: '', html: '', count: 0 });
  assert.deepEqual(await loadStationFieldNotesForEmail([]), []);

  const loaded = await loadStationFieldNotesForEmail(['2026-12-01'], async (dates) => [
    {
      id: 1,
      note_date: dates[0],
      erp_code: 'AY144',
      station_name: 'Ayodhya Bypass',
      tm: 'Suresh',
      sender_phone: '919876543210',
      sender_role: 'TM',
      command_type: '2',
      action_status: 'Open',
      reason_text: 'Power cut <script>alert(1)</script>',
      created_at: '2026-12-01T07:00:00Z',
    },
    {
      id: 2,
      note_date: dates[0],
      erp_code: 'KA04',
      station_name: 'Kayrambedu',
      tm: 'Suresh',
      sender_phone: '919876543210',
      sender_role: 'TM',
      command_type: '1',
      action_status: 'Tanker Dispatched',
      reason_text: 'Tanker Dispatched via WhatsApp',
      created_at: '2026-12-01T06:00:00Z',
    },
  ]);

  const section = formatStationFieldNotesSection(loaded, { dateLabel: '01 Dec 2026' });
  assert.equal(section.count, 2);
  assert.equal((section.text.match(/•/g) || []).length, 0);
  assert.match(section.text, /▸ \*Ayodhya Bypass \(AY144\)\*/);
  assert.match(section.text, /Tanker Dispatched/);
  assert.doesNotMatch(section.html, /<script>/);
  assert.match(section.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(section.html, /<table /);
});
