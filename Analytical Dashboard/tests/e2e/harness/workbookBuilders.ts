import ExcelJS from 'exceljs';

export const SALE_WORKBOOK_HEADERS = [
  'Type',
  'Coordinator',
  'STATE',
  'TM',
  'Cost Code',
  'ALDS NAME',
  'TANK CAP',
  'SALE QTY',
  'COLLECTION',
  'NEW RATE',
  'OTHER',
  'DIFF',
  'ERP RATE',
  'RET TEST/CAL',
  'FREE SALE LITRES',
  'FREE SALE RUPEES',
  'SCHEME',
  'PAYTM',
  'NET CASH COLLECTION',
  'CLOSING DIP IN LTR',
  'REMARK',
  'Net Total Collection',
  'Effective RSP',
  'Collection Check',
  'Scheme as per H.O',
  'Free Sale %',
  'date',
] as const;

export interface SyntheticSaleRowInput {
  type?: string;
  coordinator?: string;
  state: string;
  tm: string;
  erpCode: string;
  aldsName: string;
  tankCap?: string;
  saleQty: number;
  collection?: number;
  newRate?: number;
  other?: number;
  diff?: number;
  erpRate?: number;
  retTestCal?: number;
  freeSaleLitres?: number;
  freeSaleRupees?: number;
  scheme?: number | string;
  paytm?: number;
  netCashCollection?: number;
  closingDipInLtr?: number;
  remark?: string;
  netTotalCollection?: number;
  effectiveRsp?: number;
  collectionCheck?: number;
  schemeAsPerHo?: number | string;
  freeSalePct?: number | string;
  date: string;
}

export type SalesScenarioPreset =
  | 'day1'
  | 'day2'
  | 'day3'
  | 'missing_data'
  | 'duplicate_code'
  | 'multiple_dates'
  | 'negative_qty'
  | 'bad_scheme'
  | 'elango_raw_state';

export function getPresetSaleRows(preset: SalesScenarioPreset, baseDate = '2026-12-01'): SyntheticSaleRowInput[] {
  const day1Date = baseDate;
  const day2Date = '2026-12-02';
  const day3Date = '2026-12-03';

  if (preset === 'day1') {
    return [
      {
        type: 'DODO',
        coordinator: 'Bhavna',
        state: 'TN',
        tm: 'Elango R',
        erpCode: 'DODO4',
        aldsName: 'Erode Bypass ALDS',
        tankCap: '10KL',
        saleQty: 1800,
        collection: 140400,
        newRate: 78,
        erpRate: 78,
        scheme: '5%',
        paytm: 80000,
        netCashCollection: 60400,
        closingDipInLtr: 6200,
        remark: 'Normal',
        schemeAsPerHo: 1200,
        date: day1Date,
      },
      {
        type: 'COCO',
        coordinator: 'Bhavna',
        state: 'MH',
        tm: 'Ravi Salvi',
        erpCode: 'Z001',
        aldsName: 'Pune West Zero ALDS',
        tankCap: '10KL',
        saleQty: 0,
        collection: 0,
        newRate: 78,
        erpRate: 78,
        scheme: 'NA',
        paytm: 0,
        netCashCollection: 0,
        closingDipInLtr: 120,
        remark: 'No Stock',
        schemeAsPerHo: 0,
        date: day1Date,
      },
      {
        type: 'LOCO',
        coordinator: 'Amit',
        state: 'KA',
        tm: 'Suresh Nair',
        erpCode: 'LOW1',
        aldsName: 'Mysore Ring ALDS',
        tankCap: '10KL',
        saleQty: 1200,
        collection: 93600,
        newRate: 78,
        erpRate: 78,
        scheme: 250,
        paytm: 50000,
        netCashCollection: 43600,
        closingDipInLtr: 900,
        remark: 'Low Tank',
        schemeAsPerHo: 250,
        date: day1Date,
      },
      {
        type: 'LOCO',
        coordinator: 'Amit',
        state: 'AP',
        tm: 'Kiran Rao',
        erpCode: 'CASH1',
        aldsName: 'Hyderabad East ALDS',
        tankCap: '10KL',
        saleQty: 1600,
        collection: 124800,
        newRate: 78,
        erpRate: 78,
        scheme: 100,
        paytm: 70000,
        netCashCollection: 54800,
        closingDipInLtr: 5100,
        remark: 'Normal',
        schemeAsPerHo: 100,
        date: day1Date,
      },
      {
        type: 'COCO',
        coordinator: 'Bhavna',
        state: 'MH',
        tm: 'Ravi Salvi',
        erpCode: 'JUMP1',
        aldsName: 'Nashik Highway ALDS',
        tankCap: '20KL',
        saleQty: 2000,
        collection: 156000,
        newRate: 78,
        erpRate: 78,
        scheme: 100,
        paytm: 90000,
        netCashCollection: 66000,
        closingDipInLtr: 8500,
        remark: 'Normal',
        schemeAsPerHo: 100,
        date: day1Date,
      },
      {
        type: 'COCO',
        coordinator: 'Bhavna',
        state: 'TN',
        tm: 'Elango R',
        erpCode: 'REC1',
        aldsName: 'Coimbatore Prime ALDS',
        tankCap: '20KL',
        saleQty: 2400,
        collection: 187200,
        newRate: 78,
        erpRate: 78,
        scheme: 0,
        paytm: 110000,
        netCashCollection: 77200,
        closingDipInLtr: 9000,
        remark: 'High Flow',
        schemeAsPerHo: 0,
        date: day1Date,
      },
      {
        type: 'DODO',
        coordinator: 'Amit',
        state: 'KA',
        tm: 'Suresh Nair',
        erpCode: 'CRASH1',
        aldsName: 'Hubli South ALDS',
        tankCap: '10KL',
        saleQty: 2000,
        collection: 156000,
        newRate: 78,
        erpRate: 78,
        scheme: 0,
        paytm: 80000,
        netCashCollection: 76000,
        closingDipInLtr: 5500,
        remark: 'Normal',
        schemeAsPerHo: 0,
        date: day1Date,
      },
    ];
  }

  if (preset === 'day2') {
    return [
      {
        type: 'DODO',
        coordinator: 'Bhavna',
        state: 'TN',
        tm: 'Elango R',
        erpCode: 'DODO4',
        aldsName: 'Erode Bypass ALDS',
        tankCap: '10KL',
        saleQty: 2200,
        collection: 171600,
        newRate: 78,
        erpRate: 78,
        scheme: 200,
        paytm: 105000,
        netCashCollection: 66600,
        closingDipInLtr: 5000,
        remark: 'Normal',
        schemeAsPerHo: 200,
        date: day2Date,
      },
      {
        type: 'COCO',
        coordinator: 'Bhavna',
        state: 'MH',
        tm: 'Ravi Salvi',
        erpCode: 'Z001',
        aldsName: 'Pune West Zero ALDS',
        tankCap: '10KL',
        saleQty: 0,
        collection: 0,
        newRate: 78,
        erpRate: 78,
        scheme: 'NA',
        paytm: 0,
        netCashCollection: 0,
        closingDipInLtr: 120,
        remark: 'No Stock',
        schemeAsPerHo: 0,
        date: day2Date,
      },
      {
        type: 'LOCO',
        coordinator: 'Amit',
        state: 'KA',
        tm: 'Suresh Nair',
        erpCode: 'LOW1',
        aldsName: 'Mysore Ring ALDS',
        tankCap: '10KL',
        saleQty: 1350,
        collection: 105300,
        newRate: 78,
        erpRate: 78,
        scheme: 150,
        paytm: 60000,
        netCashCollection: 45300,
        closingDipInLtr: 6500,
        remark: 'Tanker Received',
        schemeAsPerHo: 150,
        date: day2Date,
      },
      {
        type: 'LOCO',
        coordinator: 'Amit',
        state: 'TG',
        tm: 'Kiran Rao',
        erpCode: 'CASH1',
        aldsName: 'Hyderabad East ALDS',
        tankCap: '10KL',
        saleQty: 1500,
        collection: 117000,
        newRate: 78,
        erpRate: 78,
        scheme: 100,
        paytm: 11700,
        netCashCollection: 105300,
        closingDipInLtr: 4200,
        remark: 'Cash Spike',
        schemeAsPerHo: 100,
        date: day2Date,
      },
      {
        type: 'COCO',
        coordinator: 'Bhavna',
        state: 'MH',
        tm: 'Ravi Salvi',
        erpCode: 'JUMP1',
        aldsName: 'Nashik Highway ALDS',
        tankCap: '20KL',
        saleQty: 2050,
        collection: 159900,
        newRate: 78,
        erpRate: 78,
        scheme: 2500,
        paytm: 90000,
        netCashCollection: 69900,
        closingDipInLtr: 7200,
        remark: 'High Discount',
        schemeAsPerHo: 200,
        date: day2Date,
      },
      {
        type: 'COCO',
        coordinator: 'Bhavna',
        state: 'TN',
        tm: 'Elango R',
        erpCode: 'REC1',
        aldsName: 'Coimbatore Prime ALDS',
        tankCap: '20KL',
        saleQty: 4800,
        collection: 374400,
        newRate: 78,
        erpRate: 78,
        scheme: 0,
        paytm: 220000,
        netCashCollection: 154400,
        closingDipInLtr: 6800,
        remark: 'Record Sale',
        schemeAsPerHo: 0,
        date: day2Date,
      },
      {
        type: 'DODO',
        coordinator: 'Amit',
        state: 'KA',
        tm: 'Suresh Nair',
        erpCode: 'CRASH1',
        aldsName: 'Hubli South ALDS',
        tankCap: '10KL',
        saleQty: 700,
        collection: 54600,
        newRate: 78,
        erpRate: 78,
        scheme: 0,
        paytm: 25000,
        netCashCollection: 29600,
        closingDipInLtr: 4900,
        remark: 'Drop',
        schemeAsPerHo: 0,
        date: day2Date,
      },
    ];
  }

  if (preset === 'day3') {
    return [
      {
        type: 'DODO',
        coordinator: 'Bhavna',
        state: 'TN',
        tm: 'Elango R',
        erpCode: 'DODO4',
        aldsName: 'Erode Bypass ALDS',
        tankCap: '10KL',
        saleQty: 2300,
        collection: 179400,
        newRate: 78,
        erpRate: 78,
        scheme: 150,
        paytm: 110000,
        netCashCollection: 69400,
        closingDipInLtr: 5500,
        remark: 'Normal',
        schemeAsPerHo: 150,
        date: day3Date,
      },
      {
        type: 'COCO',
        coordinator: 'Bhavna',
        state: 'MH',
        tm: 'Ravi Salvi',
        erpCode: 'Z001',
        aldsName: 'Pune West Zero ALDS',
        tankCap: '10KL',
        saleQty: 1100,
        collection: 85800,
        newRate: 78,
        erpRate: 78,
        scheme: 0,
        paytm: 45000,
        netCashCollection: 40800,
        closingDipInLtr: 7000,
        remark: 'Recovered',
        schemeAsPerHo: 0,
        date: day3Date,
      },
      {
        type: 'LOCO',
        coordinator: 'Amit',
        state: 'KA',
        tm: 'Suresh Nair',
        erpCode: 'LOW1',
        aldsName: 'Mysore Ring ALDS',
        tankCap: '10KL',
        saleQty: 1450,
        collection: 113100,
        newRate: 78,
        erpRate: 78,
        scheme: 0,
        paytm: 65000,
        netCashCollection: 48100,
        closingDipInLtr: 5200,
        remark: 'Normal',
        schemeAsPerHo: 0,
        date: day3Date,
      },
    ];
  }

  if (preset === 'missing_data') {
    return [
      {
        type: 'DODO',
        coordinator: 'Bhavna',
        state: 'TN',
        tm: 'Elango R',
        erpCode: 'MISS1',
        aldsName: 'Salem Missing Inputs ALDS',
        tankCap: '10KL',
        saleQty: 1000,
        collection: 78000,
        newRate: 0,
        erpRate: 0,
        scheme: 500,
        paytm: 0,
        netCashCollection: 0,
        closingDipInLtr: 3500,
        remark: 'Missing payment & rate',
        schemeAsPerHo: '',
        date: day1Date,
      },
    ];
  }

  if (preset === 'duplicate_code') {
    const rows = getPresetSaleRows('day1', baseDate).slice(0, 2);
    rows[1].erpCode = rows[0].erpCode;
    return rows;
  }

  if (preset === 'multiple_dates') {
    const rows = getPresetSaleRows('day1', baseDate).slice(0, 2);
    rows[1].date = day2Date;
    return rows;
  }

  if (preset === 'negative_qty') {
    const rows = getPresetSaleRows('day1', baseDate).slice(0, 1);
    rows[0].saleQty = -50;
    return rows;
  }

  if (preset === 'bad_scheme') {
    const rows = getPresetSaleRows('day1', baseDate).slice(0, 1);
    rows[0].scheme = 'SPECIAL OFFER';
    return rows;
  }

  // elango_raw_state
  return [
    {
      type: 'DODO',
      coordinator: 'Bhavna',
      state: 'ELANGO R',
      tm: 'Elango R',
      erpCode: 'DODO4',
      aldsName: 'Erode Bypass ALDS',
      tankCap: '10KL',
      saleQty: 1950,
      collection: 152100,
      newRate: 78,
      erpRate: 78,
      scheme: 0,
      paytm: 85000,
      netCashCollection: 67100,
      closingDipInLtr: 6000,
      remark: 'Raw state label test',
      schemeAsPerHo: 0,
      date: day1Date,
    },
  ];
}

export async function buildDailySalesWorkbookBuffer(
  rowsOrPreset: SyntheticSaleRowInput[] | SalesScenarioPreset,
  baseDate = '2026-12-01',
): Promise<Buffer> {
  const rows = typeof rowsOrPreset === 'string'
    ? getPresetSaleRows(rowsOrPreset, baseDate)
    : rowsOrPreset;

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow([...SALE_WORKBOOK_HEADERS]);

  for (const r of rows) {
    const collection = r.collection ?? r.saleQty * (r.newRate ?? 78);
    const netTotal = r.netTotalCollection ?? collection;
    const effRsp = r.effectiveRsp ?? (r.saleQty > 0 ? Number((netTotal / r.saleQty).toFixed(2)) : (r.newRate ?? r.erpRate ?? 0));
    ws.addRow([
      r.type ?? 'LOCO',
      r.coordinator ?? 'Unassigned',
      r.state,
      r.tm,
      r.erpCode,
      r.aldsName,
      r.tankCap ?? '10KL',
      r.saleQty,
      collection,
      r.newRate ?? 78,
      r.other ?? 0,
      r.diff ?? 0,
      r.erpRate ?? 78,
      r.retTestCal ?? 0,
      r.freeSaleLitres ?? 0,
      r.freeSaleRupees ?? 0,
      r.scheme ?? 0,
      r.paytm ?? 0,
      r.netCashCollection ?? 0,
      r.closingDipInLtr ?? 4000,
      r.remark ?? '',
      netTotal,
      effRsp,
      r.collectionCheck ?? 0,
      r.schemeAsPerHo ?? '',
      r.freeSalePct ?? '',
      r.date,
    ]);
  }

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}

export interface SyntheticContactRowInput {
  erpCode: string;
  stationName: string;
  state: string;
  region: string;
  tm: string;
  tmPhone?: string;
  ssName?: string;
  ssPhone?: string;
  coordinator?: string;
  coordinatorPhone?: string;
  type?: string;
}

export const DEFAULT_SYNTHETIC_CONTACTS: SyntheticContactRowInput[] = [
  {
    erpCode: 'DODO4',
    stationName: 'Erode Bypass ALDS',
    state: 'TN',
    region: 'South',
    type: 'DODO',
    tm: 'Elango R',
    tmPhone: '+91 98765 43210',
    ssName: 'Karthik',
    ssPhone: '9765923895 / 9588439072',
    coordinator: 'Bhavna',
    coordinatorPhone: '9811122233',
  },
  {
    erpCode: 'Z001',
    stationName: 'Pune West Zero ALDS',
    state: 'MH',
    region: 'West',
    type: 'COCO',
    tm: 'Ravi Salvi',
    tmPhone: '9325555560',
    ssName: 'Mahesh',
    ssPhone: '9822001122',
    coordinator: 'Bhavna',
    coordinatorPhone: '9811122233',
  },
  {
    erpCode: 'LOW1',
    stationName: 'Mysore Ring ALDS',
    state: 'KA',
    region: 'South',
    type: 'LOCO',
    tm: 'Suresh Nair',
    tmPhone: '09845012345',
    ssName: 'Deepak',
    ssPhone: '9845098450',
    coordinator: 'Amit',
    coordinatorPhone: '91-9833445566',
  },
  {
    erpCode: 'JODO9',
    stationName: 'Solapur Bypass ALDS',
    state: 'MH',
    region: 'West',
    type: 'JODO',
    tm: 'Ravi Salvi',
    tmPhone: '9325555560',
    ssName: 'Prakash',
    ssPhone: '9823012345',
    coordinator: 'Bhavna',
    coordinatorPhone: '9811122233',
  },
];

export async function buildContactWorkbookBuffer(
  rows: SyntheticContactRowInput[] = DEFAULT_SYNTHETIC_CONTACTS,
  options?: { sheetName?: string; omitMetadataRow1?: boolean },
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(options?.sheetName ?? 'contact');

  if (!options?.omitMetadataRow1) {
    ws.addRow([rows.length, rows.length, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  }

  ws.addRow([
    'Sr. No.',
    'ERP Code',
    'Station Name',
    'State',
    'Region',
    'Type',
    'TM',
    'TM Contact No.',
    'SS',
    'Mobile No.',
    'Coordinator',
    'Coordinator Contact No.',
  ]);

  rows.forEach((r, idx) => {
    ws.addRow([
      idx + 1,
      r.erpCode,
      r.stationName,
      r.state,
      r.region,
      r.type ?? 'LOCO',
      r.tm,
      r.tmPhone ?? '',
      r.ssName ?? '',
      r.ssPhone ?? '',
      r.coordinator ?? '',
      r.coordinatorPhone ?? '',
    ]);
  });

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}

export interface SyntheticTmTargetRowInput {
  erpCode: string;
  stationName: string;
  state: string;
  tm: string;
  ss?: string;
  type?: string;
  avgDailyTarget: number;
  monthlyTarget: number;
  hist1Ach?: number;
  hist1Avg?: number;
  hist2Ach?: number;
  hist2Avg?: number;
  hist3Ach?: number;
  hist3Avg?: number;
}

export async function buildTmTargetDailyWorkbookBuffer(
  monthLabel = 'Dec. 2026',
  rows: SyntheticTmTargetRowInput[] = [
    { erpCode: 'DODO4', stationName: 'Erode Bypass ALDS', state: 'TN', tm: 'Elango R', type: 'DODO', avgDailyTarget: 2000, monthlyTarget: 62000 },
    { erpCode: 'Z001', stationName: 'Pune West Zero ALDS', state: 'MH', tm: 'Ravi Salvi', type: 'COCO', avgDailyTarget: 1500, monthlyTarget: 46500 },
    { erpCode: 'LOW1', stationName: 'Mysore Ring ALDS', state: 'KA', tm: 'Suresh Nair', type: 'LOCO', avgDailyTarget: 1400, monthlyTarget: 43400 },
  ],
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow([
    'ERP Code',
    'Sr. No.',
    'Station Name',
    'State',
    'TM',
    'SS',
    'Type',
    'Sep. 26 Ach.',
    'Sep. 26 Avg. Daily Ach.',
    'Oct. 26 Ach.',
    'Oct. 26 Avg. Daily Ach.',
    'Nov. 26 Ach.',
    'Nov. 26 Avg. Daily Ach.',
    `${monthLabel} Avg. daily Tgt.`,
    `${monthLabel} Mnth. Tgt.`,
  ]);

  rows.forEach((r, idx) => {
    ws.addRow([
      r.erpCode,
      idx + 1,
      r.stationName,
      r.state,
      r.tm,
      r.ss ?? '',
      r.type ?? 'LOCO',
      r.hist1Ach ?? r.monthlyTarget * 0.85,
      r.hist1Avg ?? r.avgDailyTarget * 0.85,
      r.hist2Ach ?? r.monthlyTarget * 0.9,
      r.hist2Avg ?? r.avgDailyTarget * 0.9,
      r.hist3Ach ?? r.monthlyTarget * 0.95,
      r.hist3Avg ?? r.avgDailyTarget * 0.95,
      r.avgDailyTarget,
      r.monthlyTarget,
    ]);
  });

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}
