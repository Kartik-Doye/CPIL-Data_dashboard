import ExcelJS from 'exceljs';
import type { ExecutiveTelemetry } from '../types.js';

export interface WeeklyExecutiveDigestSummary {
  anchor_date: string;
  this_week_range: string;
  prev_week_range: string;
  this_7d_litres: number;
  prev_7d_litres: number;
  wow_litres_pct: number | null;
  this_7d_collection: number;
  prev_7d_collection: number;
  wow_collection_pct: number | null;
  this_7d_digital_pct: number;
  prev_7d_digital_pct: number;
  digital_shift_pts: number;
  avg_active_stations: number;
  mtd_achieved_litres: number;
  monthly_target_litres: number;
  mtd_achieved_pct: number;
  projected_eom_pct: number;
  next_7d_forecast_litres: number;
  latest_weekly_forecast_accuracy_pct: number | null;
  chronic_zero_count_3d_plus: number;
  chronic_lost_revenue_rs: number;
  top_tms: Array<{ tm: string; sale_qty: number; efficiency_pct: number; mtd_pct: number }>;
  lagging_tms: Array<{ tm: string; sale_qty: number; efficiency_pct: number; mtd_pct: number }>;
  chronic_zero_top5: Array<{
    erp_code: string;
    alds_name: string;
    state: string;
    tm: string;
    streak_days: number;
    lost_revenue_rs: number;
  }>;
}

const fmtInr = (n: number) => Math.round(n).toLocaleString('en-IN');

export function computeWeeklyExecutiveDigest(
  telemetry: ExecutiveTelemetry,
): WeeklyExecutiveDigestSummary {
  const sortedHist = [...(telemetry.history_30d || [])].sort((a, b) => a.date.localeCompare(b.date));
  const this7 = sortedHist.slice(-7);
  const prev7 = sortedHist.slice(-14, -7);

  const sum = <T>(arr: T[], fn: (x: T) => number) => arr.reduce((acc, item) => acc + fn(item), 0);

  const this7Litres = Math.round(sum(this7, (d) => d.sale_qty));
  const prev7Litres = Math.round(sum(prev7, (d) => d.sale_qty));
  const wowLitresPct =
    prev7.length >= 4 && prev7Litres > 0
      ? Number((((this7Litres - prev7Litres) / prev7Litres) * 100).toFixed(1))
      : null;

  const this7Coll = Math.round(sum(this7, (d) => d.collection));
  const prev7Coll = Math.round(sum(prev7, (d) => d.collection));
  const wowCollPct =
    prev7.length >= 4 && prev7Coll > 0
      ? Number((((this7Coll - prev7Coll) / prev7Coll) * 100).toFixed(1))
      : null;

  const this7Paytm = sum(this7, (d) => d.paytm_collection || 0);
  const prev7Paytm = sum(prev7, (d) => d.paytm_collection || 0);
  const thisDigPct = this7Coll > 0 ? Number(((this7Paytm / this7Coll) * 100).toFixed(1)) : 0;
  const prevDigPct = prev7Coll > 0 ? Number(((prev7Paytm / prev7Coll) * 100).toFixed(1)) : 0;

  const avgActive =
    this7.length > 0 ? Math.round(sum(this7, (d) => d.active_stations) / this7.length) : telemetry.stations_with_sale;

  const stations = telemetry.all_stations || [];
  const mtdLitres = Math.round(sum(stations, (s) => s.mtd_sale_qty ?? s.sale_qty));
  const monthlyTarget = Math.round(sum(stations, (s) => s.monthly_target ?? (s.daily_target || 0) * 30));
  const projEomLitres = Math.round(sum(stations, (s) => s.projected_eom_sale_qty ?? 0));
  const mtdPct = monthlyTarget > 0 ? Number(((mtdLitres / monthlyTarget) * 100).toFixed(1)) : 0;
  const projEomPct = monthlyTarget > 0 ? Number(((projEomLitres / monthlyTarget) * 100).toFixed(1)) : 0;

  const tms = [...(telemetry.tm_summary || [])].filter((t) => t.stations > 0);
  const byEffDesc = [...tms].sort((a, b) => (b.efficiency_pct || 0) - (a.efficiency_pct || 0));
  const topTms = byEffDesc.slice(0, 5).map((t) => ({
    tm: t.tm,
    sale_qty: Math.round(t.total_sale_qty),
    efficiency_pct: Number((t.efficiency_pct || 0).toFixed(1)),
    mtd_pct: Number((t.monthly_target_achieved_pct || 0).toFixed(1)),
  }));
  const laggingTms = [...byEffDesc]
    .reverse()
    .slice(0, 5)
    .map((t) => ({
      tm: t.tm,
      sale_qty: Math.round(t.total_sale_qty),
      efficiency_pct: Number((t.efficiency_pct || 0).toFixed(1)),
      mtd_pct: Number((t.monthly_target_achieved_pct || 0).toFixed(1)),
    }));

  const chronicZeroStations = stations
    .filter((s) => s.sale_qty === 0 && (s.zero_sale_streak_days || 1) >= 3)
    .sort((a, b) => (b.zero_sale_streak_days || 0) - (a.zero_sale_streak_days || 0));

  const chronicLostRevenue = Math.round(
    sum(chronicZeroStations, (s) => s.estimated_lost_revenue_rs || 0),
  );

  const latestWkAcc = telemetry.forecast?.weekly_accuracy?.at(-1)?.accuracy_pct ?? null;

  return {
    anchor_date: telemetry.date,
    this_week_range: this7.length > 0 ? `${this7[0].date} to ${this7[this7.length - 1].date}` : telemetry.date,
    prev_week_range: prev7.length > 0 ? `${prev7[0].date} to ${prev7[prev7.length - 1].date}` : 'Prior 7d',
    this_7d_litres: this7Litres,
    prev_7d_litres: prev7Litres,
    wow_litres_pct: wowLitresPct,
    this_7d_collection: this7Coll,
    prev_7d_collection: prev7Coll,
    wow_collection_pct: wowCollPct,
    this_7d_digital_pct: thisDigPct,
    prev_7d_digital_pct: prevDigPct,
    digital_shift_pts: Number((thisDigPct - prevDigPct).toFixed(1)),
    avg_active_stations: avgActive,
    mtd_achieved_litres: mtdLitres,
    monthly_target_litres: monthlyTarget,
    mtd_achieved_pct: mtdPct,
    projected_eom_pct: projEomPct,
    next_7d_forecast_litres: Math.round(telemetry.forecast?.predicted_total_7d || 0),
    latest_weekly_forecast_accuracy_pct: latestWkAcc,
    chronic_zero_count_3d_plus: chronicZeroStations.length,
    chronic_lost_revenue_rs: chronicLostRevenue,
    top_tms: topTms,
    lagging_tms: laggingTms,
    chronic_zero_top5: chronicZeroStations.slice(0, 5).map((s) => ({
      erp_code: s.erp_code,
      alds_name: s.alds_name,
      state: s.state,
      tm: s.tm,
      streak_days: s.zero_sale_streak_days || 1,
      lost_revenue_rs: Math.round(s.estimated_lost_revenue_rs || 0),
    })),
  };
}

export function buildWeeklyWhatsAppDigest(summary: WeeklyExecutiveDigestSummary): string {
  const wowVol =
    summary.wow_litres_pct !== null
      ? `${summary.wow_litres_pct >= 0 ? '↑' : '↓'}${Math.abs(summary.wow_litres_pct)}% WoW`
      : 'WoW N/A';
  const topTmStr = summary.top_tms.slice(0, 2).map((t) => `${t.tm} (${t.efficiency_pct}%)`).join(', ');
  const lagTmStr = summary.lagging_tms.slice(0, 2).map((t) => `${t.tm} (${t.efficiency_pct}%)`).join(', ');

  return [
    `🙏 *GO GAS WEEKLY BOARD DIGEST (${summary.this_week_range})*`,
    `📊 *7d Sales:* ${fmtInr(summary.this_7d_litres)} L (${wowVol}) | *7d Coll:* ₹${(summary.this_7d_collection / 10_000_000).toFixed(2)} Cr (Digital ${summary.this_7d_digital_pct}%)`,
    `🎯 *MTD Pace:* ${summary.mtd_achieved_pct}% achieved | *EOM Landing:* ${summary.projected_eom_pct}% | *Next 7d Forecast:* ${fmtInr(summary.next_7d_forecast_litres)} L`,
    `🏆 *Top TMs:* ${topTmStr || 'N/A'} | ⚠️ *Focus TMs:* ${lagTmStr || 'N/A'}`,
    `🚨 *Chronic Zero-Sale (≥3d):* ${summary.chronic_zero_count_3d_plus} stns (~₹${(summary.chronic_lost_revenue_rs / 100_000).toFixed(1)} L est. impact)`,
    `Warm regards, *GO Gas Executive Analytics Desk*`,
  ].join('\n');
}

export async function buildWeeklyBoardWorkbookBuffer(
  telemetry: ExecutiveTelemetry,
): Promise<Buffer> {
  const summary = computeWeeklyExecutiveDigest(telemetry);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'GO Gas Executive Suite';

  // Sheet 1: Weekly Executive Summary
  const s1 = wb.addWorksheet('Weekly Board Summary');
  s1.columns = [
    { header: 'Metric', key: 'metric', width: 38 },
    { header: 'This 7-Day Window', key: 'current', width: 26 },
    { header: 'Prior 7-Day Window / Benchmark', key: 'prior', width: 28 },
    { header: 'WoW / Status Variance', key: 'variance', width: 26 },
  ];
  s1.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  s1.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEA580C' } };

  s1.addRows([
    { metric: 'Reporting Window', current: summary.this_week_range, prior: summary.prev_week_range, variance: `As of ${summary.anchor_date}` },
    { metric: '7-Day Total Volume (Litres)', current: summary.this_7d_litres, prior: summary.prev_7d_litres, variance: summary.wow_litres_pct !== null ? `${summary.wow_litres_pct}% WoW` : 'N/A' },
    { metric: '7-Day Net Collections (₹)', current: summary.this_7d_collection, prior: summary.prev_7d_collection, variance: summary.wow_collection_pct !== null ? `${summary.wow_collection_pct}% WoW` : 'N/A' },
    { metric: 'Digital Paytm Share (%)', current: `${summary.this_7d_digital_pct}%`, prior: `${summary.prev_7d_digital_pct}%`, variance: `${summary.digital_shift_pts >= 0 ? '+' : ''}${summary.digital_shift_pts} pts` },
    { metric: 'Avg Active Stations / Day', current: summary.avg_active_stations, prior: telemetry.stations_total, variance: `${telemetry.zero_sale_count} Zero-Sale on latest date` },
    { metric: 'Month-to-Date Volume vs Monthly Target', current: summary.mtd_achieved_litres, prior: summary.monthly_target_litres, variance: `${summary.mtd_achieved_pct}% Achieved (EOM Proj: ${summary.projected_eom_pct}%)` },
    { metric: 'Next 7-Day Ensemble Forecast (L)', current: summary.next_7d_forecast_litres, prior: summary.this_7d_litres, variance: summary.latest_weekly_forecast_accuracy_pct !== null ? `Latest Wk Accuracy: ${summary.latest_weekly_forecast_accuracy_pct}%` : 'Adaptive Ensemble' },
    { metric: 'Chronic Zero-Sale Stations (≥3 Days)', current: summary.chronic_zero_count_3d_plus, prior: 0, variance: `Est. Lost Revenue: ₹${fmtInr(summary.chronic_lost_revenue_rs)}` },
  ]);

  // Sheet 2: TM Weekly & MTD Scorecard
  const s2 = wb.addWorksheet('TM MTD & Weekly Scorecard');
  s2.columns = [
    { header: 'TM Name', key: 'tm', width: 22 },
    { header: 'Coordinator', key: 'coord', width: 18 },
    { header: 'Stations', key: 'stns', width: 12 },
    { header: 'Latest Day Sale (L)', key: 'sale', width: 18 },
    { header: 'Daily Target (L)', key: 'tgt', width: 18 },
    { header: 'Daily Achievement %', key: 'eff', width: 18 },
    { header: 'MTD Sold (L)', key: 'mtd', width: 18 },
    { header: 'Monthly Target (L)', key: 'mtgt', width: 18 },
    { header: 'Projected EOM %', key: 'eom', width: 16 },
    { header: 'Digital %', key: 'dig', width: 14 },
    { header: 'Zero-Sale Stns', key: 'zero', width: 15 },
  ];
  s2.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  s2.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
  for (const t of telemetry.tm_summary || []) {
    s2.addRow({
      tm: t.tm,
      coord: t.coordinator,
      stns: t.stations,
      sale: Math.round(t.total_sale_qty),
      tgt: Math.round(t.daily_target || 0),
      eff: t.efficiency_pct,
      mtd: Math.round(t.mtd_sale_qty || 0),
      mtgt: Math.round(t.monthly_target || 0),
      eom: t.projected_eom_achievement_pct || 0,
      dig: t.digital_pct || 0,
      zero: t.zero_sale_count,
    });
  }

  // Sheet 3: Chronic Zero-Sale SLA Matrix
  const s3 = wb.addWorksheet('Chronic Zero-Sale SLA');
  s3.columns = [
    { header: 'ERP Code', key: 'code', width: 14 },
    { header: 'Station Name', key: 'name', width: 28 },
    { header: 'State', key: 'state', width: 10 },
    { header: 'TM', key: 'tm', width: 18 },
    { header: 'Consecutive Zero Days', key: 'streak', width: 20 },
    { header: 'SLA Escalation Tier', key: 'tier', width: 28 },
    { header: 'Prior Active Burn (L/d)', key: 'burn', width: 20 },
    { header: 'Est. Lost Volume (L)', key: 'lost_l', width: 18 },
    { header: 'Est. Lost Revenue (₹)', key: 'lost_rs', width: 20 },
    { header: 'Remark', key: 'remark', width: 34 },
  ];
  s3.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  s3.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF991B1B' } };
  const zeroSorted = [...(telemetry.all_stations || [])]
    .filter((st) => st.sale_qty === 0)
    .sort((a, b) => (b.zero_sale_streak_days || 1) - (a.zero_sale_streak_days || 1));
  for (const st of zeroSorted) {
    s3.addRow({
      code: st.erp_code,
      name: st.alds_name,
      state: st.state,
      tm: st.tm,
      streak: st.zero_sale_streak_days || 1,
      tier: st.zero_sale_sla_tier || 'Tier 1: Field / SS Check (24h SLA)',
      burn: Math.round(st.prior_active_burn_lpd || 0),
      lost_l: Math.round(st.estimated_lost_litres || 0),
      lost_rs: Math.round(st.estimated_lost_revenue_rs || 0),
      remark: st.remark || '',
    });
  }

  const rawBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(rawBuf);
}
