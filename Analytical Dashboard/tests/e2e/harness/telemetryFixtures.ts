import type {
  ExecutiveTelemetry,
  StationRecord,
  StateSummary,
  TMSummary,
  TypeSummary,
} from '../../../src/types.js';

export function buildStationRecord(overrides: Partial<StationRecord> & { erp_code: string }): StationRecord {
  const saleQty = overrides.sale_qty ?? 1500;
  const newRate = overrides.new_rate ?? 78;
  const collection = overrides.collection ?? saleQty * newRate;
  const netTotal = overrides.net_total_collection ?? collection;
  const paytm = overrides.paytm ?? Math.round(netTotal * 0.5);
  const netCash = overrides.net_cash_collection ?? Math.max(0, netTotal - paytm);
  const effRsp = overrides.effective_rsp ?? (saleQty > 0 ? Number((netTotal / saleQty).toFixed(2)) : newRate);

  return {
    id: overrides.id ?? overrides.erp_code,
    alds_name: overrides.alds_name ?? `${overrides.erp_code} Station ALDS`,
    type: overrides.type ?? 'LOCO',
    coordinator: overrides.coordinator ?? 'Bhavna',
    state: overrides.state ?? 'MH',
    tm: overrides.tm ?? 'Ravi Salvi',
    tank_cap: overrides.tank_cap ?? '10KL',
    sale_qty: saleQty,
    collection,
    new_rate: newRate,
    other: overrides.other ?? 0,
    diff: overrides.diff ?? 0,
    erp_rate: overrides.erp_rate ?? newRate,
    ret_test_cal: overrides.ret_test_cal ?? 0,
    free_sale_litres: overrides.free_sale_litres ?? 0,
    free_sale_rupees: overrides.free_sale_rupees ?? 0,
    scheme: overrides.scheme ?? 0,
    paytm,
    net_cash_collection: netCash,
    closing_dip_in_ltr: overrides.closing_dip_in_ltr ?? 5000,
    remark: overrides.remark ?? '',
    net_total_collection: netTotal,
    effective_rsp: effRsp,
    collection_check: overrides.collection_check ?? 0,
    scheme_as_per_ho: overrides.scheme_as_per_ho ?? 0,
    free_sale_pct: overrides.free_sale_pct ?? 0,
    sale_date: overrides.sale_date ?? '2026-12-01',
    days_left: overrides.days_left ?? 4.2,
    smart_days_left: overrides.smart_days_left ?? overrides.days_left ?? 4.2,
    rolling_7d_burn: overrides.rolling_7d_burn ?? (saleQty > 0 ? saleQty : 1200),
    trend_slope: overrides.trend_slope ?? 0,
    status_band: overrides.status_band ?? 'On track',
    daily_target: overrides.daily_target ?? 1500,
    monthly_target: overrides.monthly_target ?? 46500,
    target_achievement_pct: overrides.target_achievement_pct ?? 100,
    mtd_sale_qty: overrides.mtd_sale_qty ?? saleQty * 10,
    mtd_pro_rata_target: overrides.mtd_pro_rata_target ?? (overrides.daily_target ?? 1500) * 10,
    mtd_achievement_pct: overrides.mtd_achievement_pct ?? 100,
    digital_pct: overrides.digital_pct ?? (netTotal > 0 ? Number(((paytm / netTotal) * 100).toFixed(1)) : 0),
    cash_pct: overrides.cash_pct ?? (netTotal > 0 ? Number(((netCash / totalDenom(netTotal)) * 100).toFixed(1)) : 0),
    prior_7d_digital_pct: overrides.prior_7d_digital_pct ?? 50,
    cash_spike_pct: overrides.cash_spike_pct ?? 0,
    ...overrides,
  };
}

function totalDenom(v: number): number {
  return v > 0 ? v : 1;
}

export function buildExecutiveTelemetryFixture(options?: {
  date?: string;
  previousDate?: string | null;
  stations?: StationRecord[];
  tmSummary?: TMSummary[];
  statesSummary?: StateSummary[];
  overrides?: Partial<ExecutiveTelemetry>;
}): ExecutiveTelemetry {
  const date = options?.date ?? '2026-12-01';
  const stations = options?.stations ?? [
    buildStationRecord({
      erp_code: 'DODO4',
      alds_name: 'Erode Bypass ALDS',
      state: 'TN',
      tm: 'Elango R',
      coordinator: 'Bhavna',
      type: 'DODO',
      sale_qty: 2200,
      daily_target: 2000,
      paytm: 110000,
      net_cash_collection: 61600,
      scheme: 200,
      scheme_as_per_ho: 200,
      sale_date: date,
    }),
    buildStationRecord({
      erp_code: 'Z001',
      alds_name: 'Pune West Zero ALDS',
      state: 'MH',
      tm: 'Ravi Salvi',
      coordinator: 'Bhavna',
      type: 'COCO',
      sale_qty: 0,
      collection: 0,
      net_total_collection: 0,
      paytm: 0,
      net_cash_collection: 0,
      closing_dip_in_ltr: 150,
      days_left: 0.1,
      smart_days_left: 0.1,
      remark: 'No Stock',
      zero_sale_streak_days: 2,
      prior_active_burn_lpd: 1200,
      estimated_lost_litres: 1200,
      estimated_lost_revenue_rs: 93600,
      daily_target: 1500,
      sale_date: date,
    }),
    buildStationRecord({
      erp_code: 'LOW1',
      alds_name: 'Mysore Ring ALDS',
      state: 'KA',
      tm: 'Suresh Nair',
      coordinator: 'Amit',
      type: 'LOCO',
      sale_qty: 1200,
      closing_dip_in_ltr: 900,
      days_left: 0.7,
      smart_days_left: 0.7,
      daily_target: 1400,
      sale_date: date,
    }),
  ];

  const totalSale = stations.reduce((s, x) => s + x.sale_qty, 0);
  const totalColl = stations.reduce((s, x) => s + (x.net_total_collection || x.collection), 0);
  const totalPaytm = stations.reduce((s, x) => s + (x.paytm || 0), 0);
  const totalCash = stations.reduce((s, x) => s + (x.net_cash_collection || 0), 0);
  const zeroStations = stations.filter((s) => s.sale_qty === 0);

  const tmSummary: TMSummary[] = options?.tmSummary ?? [
    {
      tm: 'Elango R',
      coordinator: 'Bhavna',
      primary_state: 'TN',
      stations: 1,
      total_sale_qty: 2200,
      total_collection: 171600,
      avg_daily_sale: 2200,
      zero_sale_count: 0,
      efficiency_pct: 110,
      daily_target: 2000,
      monthly_target: 62000,
      mtd_achievement_pct: 105,
      digital_pct: 64.1,
      cash_pct: 35.9,
      rank: 1,
    },
    {
      tm: 'Suresh Nair',
      coordinator: 'Amit',
      primary_state: 'KA',
      stations: 1,
      total_sale_qty: 1200,
      total_collection: 93600,
      avg_daily_sale: 1200,
      zero_sale_count: 0,
      efficiency_pct: 85.7,
      daily_target: 1400,
      monthly_target: 43400,
      mtd_achievement_pct: 85,
      digital_pct: 50,
      cash_pct: 50,
      rank: 2,
    },
    {
      tm: 'Ravi Salvi',
      coordinator: 'Bhavna',
      primary_state: 'MH',
      stations: 1,
      total_sale_qty: 0,
      total_collection: 0,
      avg_daily_sale: 0,
      zero_sale_count: 1,
      efficiency_pct: 0,
      daily_target: 1500,
      monthly_target: 46500,
      mtd_achievement_pct: 40,
      digital_pct: 0,
      cash_pct: 0,
      rank: 3,
    },
  ];

  const statesSummary: StateSummary[] = options?.statesSummary ?? [
    {
      state: 'TN',
      stations: 1,
      total_sale_qty: 2200,
      total_collection: 171600,
      avg_sale_per_station: 2200,
      effective_rsp: 78,
      nominal_rsp: 78,
      collection_gap_per_l: 0,
      zero_sale_count: 0,
      free_sale_litres: 0,
      revenue_at_risk: 0,
    },
    {
      state: 'KA',
      stations: 1,
      total_sale_qty: 1200,
      total_collection: 93600,
      avg_sale_per_station: 1200,
      effective_rsp: 78,
      nominal_rsp: 78,
      collection_gap_per_l: 0,
      zero_sale_count: 0,
      free_sale_litres: 0,
      revenue_at_risk: 0,
    },
    {
      state: 'MH',
      stations: 1,
      total_sale_qty: 0,
      total_collection: 0,
      avg_sale_per_station: 0,
      effective_rsp: 78,
      nominal_rsp: 78,
      collection_gap_per_l: 0,
      zero_sale_count: 1,
      free_sale_litres: 0,
      revenue_at_risk: 93600,
    },
  ];

  const typeSummary: TypeSummary[] = [
    {
      type: 'DODO',
      stations: 1,
      total_sale_qty: 2200,
      total_collection: 171600,
      avg_sale_per_station: 2200,
      share_pct: 64.7,
    },
    {
      type: 'LOCO',
      stations: 1,
      total_sale_qty: 1200,
      total_collection: 93600,
      avg_sale_per_station: 1200,
      share_pct: 35.3,
    },
  ];

  const prevDate = options?.previousDate === undefined ? '2026-11-30' : options.previousDate;
  const history30d = prevDate
    ? [
        {
          date: prevDate,
          day_name: 'Mon',
          sale_qty: 3100,
          collection: 241800,
          effective_rsp: 78,
          active_stations: 2,
          zero_sale_count: 1,
          digital_pct: 52,
          cash_pct: 48,
        },
        {
          date,
          day_name: 'Tue',
          sale_qty: totalSale,
          collection: totalColl,
          effective_rsp: 78,
          active_stations: stations.length - zeroStations.length,
          zero_sale_count: zeroStations.length,
          digital_pct: totalColl > 0 ? Number(((totalPaytm / totalColl) * 100).toFixed(1)) : 0,
          cash_pct: totalColl > 0 ? Number(((totalCash / totalColl) * 100).toFixed(1)) : 0,
        },
      ]
    : [
        {
          date,
          day_name: 'Tue',
          sale_qty: totalSale,
          collection: totalColl,
          effective_rsp: 78,
          active_stations: stations.length - zeroStations.length,
          zero_sale_count: zeroStations.length,
        },
      ];

  return {
    date,
    available_dates: history30d.map((h) => h.date),
    previous_date: prevDate,
    previous_date_sale_qty: prevDate ? 3100 : null,
    previous_date_collection: prevDate ? 241800 : null,
    dod_sale_change_pct: prevDate ? 9.7 : null,
    is_live: true,
    source_file: 'PostgreSQL',
    stations_total: stations.length,
    stations_with_sale: stations.length - zeroStations.length,
    zero_sale_count: zeroStations.length,
    total_sale_qty: totalSale,
    total_collection: totalColl,
    average_rsp: 78,
    effective_rsp: totalSale > 0 ? Number((totalColl / totalSale).toFixed(2)) : 78,
    collection_gap_per_l: 0,
    total_free_sale_litres: 0,
    total_free_sale_rupees: 0,
    total_paytm_collection: totalPaytm,
    total_cash_collection: totalCash,
    health_score: 76,
    stockout_risk_stations: stations
      .filter((s) => s.days_left < 3)
      .map((s) => ({
        code: s.erp_code,
        name: s.alds_name,
        state: s.state,
        stock_ltr: s.closing_dip_in_ltr,
        daily_burn_ltr: s.rolling_7d_burn || s.sale_qty || 1000,
        days_left: s.days_left,
        remark: s.remark || 'Low Buffer',
      })),
    zero_sale_stations: zeroStations,
    top_declining_stations: [],
    top_performing_stations: [...stations].sort((a, b) => b.sale_qty - a.sale_qty),
    bottom_performing_stations: [...stations].sort((a, b) => a.sale_qty - b.sale_qty),
    forecast: {
      horizon_days: 7,
      predicted_total_7d: 25200,
      mape_ensemble: 4.5,
      mape_linear: 5.2,
      mape_holt_winters: 4.9,
      mape_naive: 6.8,
      backtest_days: 14,
      forecast: [
        {
          date: '2026-12-02',
          day_name: 'Wed',
          weekday: 'Wednesday',
          weekday_short: 'Wed',
          predicted: 3600,
          predicted_qty: 3600,
          p10: 3200,
          p50: 3600,
          p90: 4000,
          linear: 3550,
          linear_pred: 3550,
          holt_winters: 3620,
          holt_winters_pred: 3620,
          gradient_boosting_pred: 3610,
          naive_last_week: 3500,
          same_weekday_avg: 3580,
          ensemble: 3600,
          lower_bound: 3200,
          upper_bound: 4000,
          is_weekend: false,
          is_today: false,
          days_from_now: 1,
        },
      ],
    },
    history_30d: history30d,
    states_summary: statesSummary,
    tm_summary: tmSummary,
    type_summary: typeSummary,
    all_stations: stations,
    ...(options?.overrides || {}),
  };
}
