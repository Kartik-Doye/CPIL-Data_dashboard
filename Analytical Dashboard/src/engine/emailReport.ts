import fs from 'fs';
import path from 'path';
import nodemailer from 'nodemailer';
import ExcelJS from 'exceljs';
import { fileURLToPath } from 'node:url';
import type {
  ActionLedgerSummary,
  ExecutiveTelemetry,
  ForecastPoint,
  ForecastResult,
  StateSummary,
  StationFieldNote,
  StationMonthlySales,
  StationRecord,
  StockoutRiskStation,
  TMSummary,
  TmGamificationData,
} from '../types.js';
import {
  buildExecutiveBriefingBody,
  type ExecutiveBriefingRecommendationInput,
} from './executiveBriefing.js';
import { classifyZeroSaleReason } from './formatting.js';
import { getStatePeriodView, getTMPeriodView } from './analyticsViews.js';
import { recommendTanker } from './tanker.js';
import { generateExecutiveRecommendations } from './recommendationAdvisor.js';
import { isFridayOrMonday } from './tmGamification.js';
import {
  formatStationFieldNotesSection,
  loadStationFieldNotesForEmail,
} from './whatsappInbound.js';

type ExecutiveEmailTelemetry = Omit<
  Pick<
    ExecutiveTelemetry,
    | 'date'
    | 'stations_with_sale'
    | 'stations_total'
    | 'zero_sale_count'
    | 'total_sale_qty'
    | 'total_collection'
    | 'effective_rsp'
    | 'total_free_sale_litres'
    | 'total_paytm_collection'
    | 'stockout_risk_stations'
    | 'forecast'
  >,
  'forecast' | 'stockout_risk_stations'
> & {
  forecast: Pick<ForecastResult, 'predicted_total_7d' | 'mape_ensemble' | 'backtest_days'> & {
    forecast: Array<Pick<ForecastPoint, 'date' | 'predicted_qty'> & Partial<Pick<ForecastPoint, 'p10' | 'p90'>>>;
  };
  stockout_risk_stations: Array<Pick<StockoutRiskStation, 'code' | 'name' | 'days_left'> & Partial<Pick<StockoutRiskStation, 'stock_ltr'>>>;
  history_30d?: Array<Pick<ExecutiveTelemetry['history_30d'][number], 'date' | 'sale_qty'>>;
  zero_sale_stations?: StationRecord[];
  top_declining_stations?: ExecutiveTelemetry['top_declining_stations'];
  top_performing_stations?: StationRecord[];
  states_summary?: StateSummary[];
  tm_summary?: TMSummary[];
  all_stations?: StationRecord[];
  previous_date?: string | null;
  tm_gamification?: TmGamificationData;
  recent_field_notes?: StationFieldNote[];
  action_ledger?: ActionLedgerSummary;
};

const number = (value: number) => value.toLocaleString('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const escapeHtml = (value: string) => value
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

function formatReportDate(date: string): string {
  const parsedDate = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(parsedDate.getTime())
    ? date
    : parsedDate.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
}

function getOwner(station: Pick<StationRecord, 'tm' | 'coordinator'>): string {
  const tm = station.tm.trim();
  const coordinator = station.coordinator.trim();
  if (tm && tm !== 'No TM') return coordinator ? `${tm} / ${coordinator}` : tm;
  return coordinator || 'Unassigned';
}

function getZeroSaleAction(reason: string): string {
  switch (reason) {
    case 'No salesperson': return 'Assign/confirm salesperson and resume sales';
    case 'Stock unavailable': return 'Confirm stock and arrange replenishment';
    case 'License/compliance stop': return 'Confirm clearance and escalation owner';
    case 'Commercial stop': return 'Confirm restart decision with management';
    case 'Data/reporting gap': return 'Verify source sales and correct the report';
    default: return 'Verify station status and record the root cause';
  }
}

function stockCoverBand(daysLeft: number, stockLitres: number): string {
  if (stockLitres <= 0 || daysLeft < 1) return 'Critical (<1 day)';
  if (daysLeft < 2) return 'High risk (1–2 days)';
  if (daysLeft < 3) return 'Monitor (2–3 days)';
  return 'Not flagged';
}

export async function buildStationWorkbook(
  telemetry: Pick<ExecutiveTelemetry, 'stockout_risk_stations' | 'top_declining_stations' | 'station_monthly_sales'> & {
    states_summary?: StateSummary[];
    tm_summary?: TMSummary[];
    all_stations: Array<Pick<
      StationRecord,
      | 'erp_code'
      | 'alds_name'
      | 'state'
      | 'tm'
      | 'coordinator'
      | 'sale_qty'
      | 'collection'
      | 'closing_dip_in_ltr'
      | 'days_left'
      | 'remark'
    > & Partial<Pick<
      StationRecord,
      | 'type'
      | 'tank_cap'
      | 'net_total_collection'
      | 'new_rate'
      | 'erp_rate'
      | 'effective_rsp'
      | 'paytm'
      | 'free_sale_litres'
      | 'rolling_7d_burn'
    >>>;
  },
  recommendationReport?: ExecutiveBriefingRecommendationInput,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'GO Gas Executive Suite';
  const sheet = workbook.addWorksheet('Station Detail', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  const riskByCode = new Map(telemetry.stockout_risk_stations.map((station) => [station.code, station]));
  const declineByCode = new Map(telemetry.top_declining_stations.map((station) => [station.code, station]));
  if (telemetry.station_monthly_sales) {
    const salesByCode = new Map<string, StationMonthlySales[]>();
    for (const month of telemetry.station_monthly_sales) {
      const stationHistory = salesByCode.get(month.erp_code) || [];
      stationHistory.push(month);
      salesByCode.set(month.erp_code, stationHistory);
    }
    for (const [code, history] of salesByCode) {
      const reportingDays = history.reduce((sum, month) => sum + month.reporting_days, 0);
      const averageDailySale = reportingDays > 0
        ? history.reduce((sum, month) => sum + month.sale_qty, 0) / reportingDays
        : 0;
      const station = telemetry.all_stations.find((item) => item.erp_code === code);
      const dropLitres = station ? Math.max(0, averageDailySale - station.sale_qty) : 0;
      declineByCode.set(code, {
        code,
        name: station?.alds_name || code,
        state: station?.state || '',
        drop_pct: averageDailySale > 0 ? (dropLitres / averageDailySale) * 100 : 0,
        drop_litres: dropLitres,
        current_sale: station?.sale_qty || 0,
        average_daily_sale: averageDailySale,
      });
    }
  }
  sheet.columns = [
    { header: 'Station Code', key: 'code', width: 16 },
    { header: 'Station', key: 'name', width: 28 },
    { header: 'State', key: 'state', width: 12 },
    { header: 'TM', key: 'tm', width: 20 },
    { header: 'Coordinator', key: 'coordinator', width: 20 },
    { header: 'Sales (L)', key: 'sales', width: 16 },
    { header: 'Collections (₹)', key: 'collection', width: 18 },
    { header: 'Closing Stock (L)', key: 'stock', width: 18 },
    { header: 'Cover (days)', key: 'cover', width: 14 },
    { header: 'Stock Cover Status', key: 'risk', width: 22 },
    { header: 'Zero-Sale Reason', key: 'reason', width: 24 },
    { header: 'Decline vs Monthly Avg (%)', key: 'decline', width: 24 },
    { header: 'Remark', key: 'remark', width: 36 },
    { header: 'Proposed Action', key: 'action', width: 42 },
    { header: 'Proposed Owner (TM / Coordinator)', key: 'owner', width: 34 },
    { header: 'Proposed Deadline', key: 'deadline', width: 22 },
  ];
  sheet.autoFilter = { from: 'A1', to: 'P1' };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF17365D' } };

  for (const station of telemetry.all_stations) {
    const stockRisk = riskByCode.get(station.erp_code);
    const zeroSale = station.sale_qty === 0;
    const reason = zeroSale ? classifyZeroSaleReason(station.tm, station.remark) : '';
    const action = stockRisk
      ? stockRisk.days_left < 1 || stockRisk.stock_ltr <= 0
        ? 'Arrange immediate replenishment; confirm dispatch'
        : 'Schedule replenishment and confirm stock cover'
      : zeroSale
        ? getZeroSaleAction(reason)
        : 'No priority action flagged';
    const deadline = stockRisk
      ? stockRisk.days_left < 1 || stockRisk.stock_ltr <= 0
        ? 'Today, EOD'
        : 'Within 24 hours'
      : zeroSale
        ? 'Today, EOD'
        : '';
    const decline = declineByCode.get(station.erp_code);
    const hasRollingBurn = (station.rolling_7d_burn ?? 0) > 0;
    const assessCoverEvenOnZeroSale = zeroSale && hasRollingBurn && station.days_left > 0 && station.days_left < 99;

    sheet.addRow({
      code: station.erp_code,
      name: station.alds_name,
      state: station.state,
      tm: station.tm,
      coordinator: station.coordinator,
      sales: station.sale_qty,
      collection: station.net_total_collection ?? station.collection,
      stock: station.closing_dip_in_ltr,
      cover: station.sale_qty > 0 || assessCoverEvenOnZeroSale ? station.days_left : '',
      risk: station.sale_qty === 0 && !assessCoverEvenOnZeroSale
        ? 'Not assessed (zero sale)'
        : stockCoverBand(station.days_left, station.closing_dip_in_ltr),
      reason,
      decline: decline ? Number(decline.drop_pct.toFixed(1)) : '',
      remark: station.remark,
      action,
      owner: getOwner(station),
      deadline,
    });
  }

  sheet.getColumn('sales').numFmt = '#,##0.00';
  sheet.getColumn('collection').numFmt = '₹#,##0.00';
  sheet.getColumn('stock').numFmt = '#,##0.00';
  sheet.getColumn('cover').numFmt = '0.0';
  sheet.getColumn('decline').numFmt = '0.0';

  // Sheet 2: State MIS Summary
  const stateSheet = workbook.addWorksheet('State MIS Summary', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  stateSheet.columns = [
    { header: 'State', key: 'state', width: 14 },
    { header: 'Total Stations', key: 'stations', width: 16 },
    { header: 'Zero-Sale Stations', key: 'zero', width: 18 },
    { header: 'Total Sales (L)', key: 'sales', width: 18 },
    { header: 'Avg / Station (L)', key: 'avg', width: 18 },
    { header: 'Net Collections (₹)', key: 'collection', width: 20 },
    { header: 'Nominal RSP (₹/L)', key: 'nominal_rsp', width: 18 },
    { header: 'Effective RSP (₹/L)', key: 'effective_rsp', width: 18 },
    { header: 'Collection Gap (₹/L)', key: 'gap', width: 18 },
    { header: 'Free Sale (L)', key: 'free_sale', width: 16 },
    { header: 'Revenue at Risk (₹)', key: 'risk_rs', width: 20 },
  ];
  stateSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  stateSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };

  const statesSummary = telemetry.states_summary ?? getStatePeriodView(telemetry.all_stations as StationRecord[]);
  for (const st of statesSummary) {
    stateSheet.addRow({
      state: st.state,
      stations: st.stations,
      zero: st.zero_sale_count,
      sales: st.total_sale_qty,
      avg: st.avg_sale_per_station,
      collection: st.total_collection,
      nominal_rsp: st.nominal_rsp,
      effective_rsp: st.effective_rsp,
      gap: st.collection_gap_per_l,
      free_sale: st.free_sale_litres,
      risk_rs: st.revenue_at_risk,
    });
  }
  stateSheet.getColumn('sales').numFmt = '#,##0.00';
  stateSheet.getColumn('avg').numFmt = '#,##0.00';
  stateSheet.getColumn('collection').numFmt = '₹#,##0.00';
  stateSheet.getColumn('nominal_rsp').numFmt = '₹#,##0.00';
  stateSheet.getColumn('effective_rsp').numFmt = '₹#,##0.00';
  stateSheet.getColumn('gap').numFmt = '₹#,##0.00';
  stateSheet.getColumn('risk_rs').numFmt = '₹#,##0.00';

  // Sheet 3: TM Leaderboard
  const tmSheet = workbook.addWorksheet('TM Leaderboard', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  tmSheet.columns = [
    { header: 'Rank', key: 'rank', width: 10 },
    { header: 'Territory Manager', key: 'tm', width: 24 },
    { header: 'Coordinator', key: 'coordinator', width: 22 },
    { header: 'Stations', key: 'stations', width: 14 },
    { header: 'Daily Target (L)', key: 'daily_target', width: 18 },
    { header: 'Total Sales (L)', key: 'sales', width: 18 },
    { header: 'Variance (Act - Tgt L)', key: 'variance', width: 22 },
    { header: 'Avg Daily / Station (L)', key: 'avg', width: 22 },
    { header: 'Zero-Sale Stations', key: 'zero', width: 18 },
    { header: 'Target Achievement (%)', key: 'eff', width: 24 },
    { header: 'MTD Pace (%)', key: 'mtd_pace', width: 16 },
    { header: 'Projected EOM (%)', key: 'eom_proj', width: 18 },
    { header: 'MTD Sold (L)', key: 'mtd_sold', width: 18 },
    { header: 'Monthly Target (L)', key: 'monthly_target', width: 20 },
    { header: 'Required Asking Rate (L/d)', key: 'asking_rate', width: 24 },
    { header: '3-Month Trend (%)', key: 'trend_3m', width: 18 },
    { header: 'Digital Payment (%)', key: 'digital_pct', width: 20 },
    { header: 'Cash Payment (%)', key: 'cash_pct', width: 18 },
  ];
  tmSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  tmSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };

  const tmSummaryRaw = telemetry.tm_summary ?? getTMPeriodView(telemetry.all_stations as StationRecord[]);
  const tmSummary = [...tmSummaryRaw].sort(
    (a, b) =>
      (b.efficiency_pct ?? 0) - (a.efficiency_pct ?? 0) ||
      (b.mtd_achievement_pct ?? 0) - (a.mtd_achievement_pct ?? 0) ||
      b.total_sale_qty - a.total_sale_qty,
  );
  tmSummary.forEach((tmRow, idx) => {
    const dailyTarget = tmRow.daily_target ?? 0;
    const variance = tmRow.target_variance_qty ?? (tmRow.total_sale_qty - dailyTarget);
    tmSheet.addRow({
      rank: idx + 1,
      tm: tmRow.tm,
      coordinator: tmRow.coordinator,
      stations: tmRow.stations,
      daily_target: dailyTarget,
      sales: tmRow.total_sale_qty,
      variance,
      avg: tmRow.avg_daily_sale,
      zero: tmRow.zero_sale_count,
      eff: tmRow.efficiency_pct,
      mtd_pace: tmRow.mtd_achievement_pct ?? tmRow.efficiency_pct,
      eom_proj: tmRow.projected_eom_achievement_pct ?? tmRow.efficiency_pct,
      mtd_sold: tmRow.mtd_sale_qty ?? tmRow.total_sale_qty,
      monthly_target: tmRow.monthly_target ?? dailyTarget * 30,
      asking_rate: tmRow.required_asking_rate_l_per_day ?? 0,
      trend_3m: tmRow.three_month_change_pct ?? 0,
      digital_pct: tmRow.digital_pct ?? 0,
      cash_pct: tmRow.cash_pct ?? 0,
    });
  });

  // Sheet 4: Tanker Dispatch Manifest
  const dispatchSheet = workbook.addWorksheet('Tanker Dispatch Manifest', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  dispatchSheet.columns = [
    { header: 'Station Code', key: 'code', width: 16 },
    { header: 'Station Name', key: 'name', width: 28 },
    { header: 'State', key: 'state', width: 12 },
    { header: 'TM', key: 'tm', width: 20 },
    { header: 'Tank Capacity', key: 'tank_cap', width: 16 },
    { header: 'Closing Stock (L)', key: 'stock', width: 18 },
    { header: '7d Rolling Burn (L/d)', key: 'burn', width: 20 },
    { header: 'Cover (days)', key: 'days_left', width: 14 },
    { header: 'Recommended Tanker', key: 'tanker', width: 22 },
    { header: 'Refill Volume (L)', key: 'refill', width: 18 },
    { header: 'Remark', key: 'remark', width: 32 },
  ];
  dispatchSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  dispatchSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7C2D12' } };

  for (const station of telemetry.all_stations) {
    if (station.days_left <= 3.5 || station.sale_qty === 0) {
      const dailyBurn = station.rolling_7d_burn || station.sale_qty || 0;
      const rec = recommendTanker(dailyBurn, station.closing_dip_in_ltr, 3, station.tank_cap);
      dispatchSheet.addRow({
        code: station.erp_code,
        name: station.alds_name,
        state: station.state,
        tm: station.tm,
        tank_cap: station.tank_cap || '10KL',
        stock: station.closing_dip_in_ltr,
        burn: dailyBurn,
        days_left: station.days_left,
        tanker: rec.tankerLabel,
        refill: rec.requiredVolumeLtr,
        remark: station.remark,
      });
    }
  }

  // Sheet 5: AI Strategic Recommendations (when available)
  if (recommendationReport && recommendationReport.recommendations.length > 0) {
    const aiSheet = workbook.addWorksheet('AI Recommendations', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    aiSheet.columns = [
      { header: 'Persona', key: 'persona', width: 18 },
      { header: 'Priority', key: 'priority', width: 16 },
      { header: 'Scope', key: 'scope', width: 14 },
      { header: 'Target Entity', key: 'entity', width: 28 },
      { header: 'Decision Title', key: 'title', width: 38 },
      { header: 'Action Plan', key: 'action', width: 46 },
      { header: 'Reason Why', key: 'reason', width: 42 },
      { header: 'Proof Summary', key: 'proof', width: 42 },
      { header: 'Evidence IDs', key: 'evidence', width: 26 },
      { header: 'Expected 30-Day Impact (Projection)', key: 'impact', width: 44 },
      { header: 'Confidence', key: 'confidence', width: 16 },
      { header: 'Owner', key: 'owner', width: 26 },
    ];
    aiSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    aiSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF5B21B6' } };

    const personaMap: Record<string, string> = {
      cmd: 'CMD / Board',
      sales: 'Sales Head',
      logistics: 'Logistics Hub',
      analyst: 'Data Analyst',
    };
    for (const rec of recommendationReport.recommendations) {
      aiSheet.addRow({
        persona: personaMap[rec.persona] || rec.persona,
        priority: rec.priority,
        scope: rec.scope_type,
        entity: rec.target_entity,
        title: rec.decision_title,
        action: rec.action_plan,
        reason: rec.reason_why,
        proof: rec.proof_summary,
        evidence: (rec.evidence_ids || []).join(', '),
        impact: rec.what_happens_if_done.narrative,
        confidence: `${rec.confidence} (${rec.confidence_score}/100)`,
        owner: rec.owner,
      });
    }
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function formatActionLedgerEmailSection(
  ledger: ActionLedgerSummary | undefined,
  reportDateLabel: string,
): { text: string; html: string } | null {
  if (!ledger || !ledger.items || ledger.items.length === 0) return null;

  const sanitizeBullet = (val: string) => val.replace(/•/g, '-');
  const orderedItems = [...ledger.items]
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === 'OPEN' ? -1 : 1;
      if (a.status === 'OPEN') {
        return (b.ignored_days || 0) - (a.ignored_days || 0) || (b.cumulative_loss_rs || 0) - (a.cumulative_loss_rs || 0);
      }
      return (b.recovered_rs || 0) - (a.recovered_rs || 0);
    })
    .slice(0, 6);

  const headerDate = sanitizeBullet(ledger.asOfDate || reportDateLabel);
  const textLines: string[] = [
    `*ACTION MEMORY & ACCOUNTABILITY LEDGER (${headerDate})*`,
    `▸ Summary: *${ledger.closedCount} Closed* (recovered *${number(ledger.closedRecoveredLitres)} L* / *₹${number(ledger.closedRecoveredRs)}*) | *${ledger.ignoredCount} Open* (*${ledger.day2PlusIgnoredCount} Day-2+ ignored*, *₹${number(ledger.dailyBledRs)}/day* bled, *₹${number(ledger.cumulativeLossRs)}* cumulative loss).`,
    ...orderedItems.map((item) => {
      const statusTag = item.status === 'CLOSED' ? 'CLOSED' : `IGNORED D${item.ignored_days || 1}`;
      const title = sanitizeBullet(item.decision_title || '');
      const entity = sanitizeBullet(item.target_entity || '');
      const owner = sanitizeBullet(item.owner || 'Unassigned');
      const counter = sanitizeBullet(
        item.counter_label ||
          (item.status === 'CLOSED'
            ? `Recovered ₹${number(item.recovered_rs || 0)} (${number(item.recovered_litres || 0)} L)`
            : `Ignored ${item.ignored_days}d — ₹${number(item.cumulative_loss_rs || 0)} cumulative loss`),
      );
      return `▸ [${statusTag}] *${title}* (${entity}) — ${counter} | Owner: *${owner}*`;
    }),
  ];

  const html = `
    <h2 style="margin:24px 0 8px;font-size:13px;color:#991b1b;text-transform:uppercase;letter-spacing:0.5px">📌 Action Memory &amp; Accountability Ledger (${escapeHtml(ledger.asOfDate || reportDateLabel)})</h2>
    <div style="padding:10px 12px;border:1px solid #fecaca;border-radius:6px;background:#fef2f2;font-size:12px;color:#1f2937;margin-bottom:10px">
      <strong>Closed:</strong> ${ledger.closedCount} (${escapeHtml(number(ledger.closedRecoveredLitres))} L / ₹${escapeHtml(number(ledger.closedRecoveredRs))} recovered) &nbsp;|&nbsp;
      <strong>Ignored:</strong> ${ledger.ignoredCount} (${ledger.day2PlusIgnoredCount} Day-2+, ₹${escapeHtml(number(ledger.dailyBledRs))}/day bled, ₹${escapeHtml(number(ledger.cumulativeLossRs))} cumulative loss)
    </div>
    <table style="width:100%;border-collapse:collapse;font-size:11.5px;margin-bottom:18px">
      <thead>
        <tr style="background:#991b1b;color:#ffffff;text-align:left">
          <th style="padding:7px;border:1px solid #fecaca">Status</th>
          <th style="padding:7px;border:1px solid #fecaca">Action &amp; Entity</th>
          <th style="padding:7px;border:1px solid #fecaca">Accountability Counter</th>
          <th style="padding:7px;border:1px solid #fecaca">Owner</th>
        </tr>
      </thead>
      <tbody>
        ${orderedItems
          .map((item) => {
            const isClosed = item.status === 'CLOSED';
            const badgeText = isClosed ? 'CLOSED' : `IGNORED D${item.ignored_days || 1}`;
            const badgeColor = isClosed ? '#047857' : '#b91c1c';
            const badgeBg = isClosed ? '#ecfdf5' : '#fef2f2';
            const counter =
              item.counter_label ||
              (isClosed
                ? `Recovered ₹${number(item.recovered_rs || 0)} (${number(item.recovered_litres || 0)} L)`
                : `Ignored ${item.ignored_days}d — ₹${number(item.cumulative_loss_rs || 0)} cumulative loss`);
            return `
              <tr>
                <td style="padding:6px 7px;border:1px solid #e2e8f0"><span style="display:inline-block;padding:2px 6px;border-radius:4px;background:${badgeBg};color:${badgeColor};font-size:10.5px;font-weight:bold">${escapeHtml(badgeText)}</span></td>
                <td style="padding:6px 7px;border:1px solid #e2e8f0"><strong>${escapeHtml(item.decision_title)}</strong><div style="font-size:11px;color:#64748b">${escapeHtml(item.target_entity)}</div></td>
                <td style="padding:6px 7px;border:1px solid #e2e8f0;color:#334155">${escapeHtml(counter)}</td>
                <td style="padding:6px 7px;border:1px solid #e2e8f0;font-weight:bold">${escapeHtml(item.owner || 'Unassigned')}</td>
              </tr>
            `;
          })
          .join('')}
      </tbody>
    </table>
  `;

  return {
    text: textLines.join('\n'),
    html,
  };
}

export function buildExecutiveEmail(
  telemetry: ExecutiveEmailTelemetry,
  recommendationReport?: ExecutiveBriefingRecommendationInput,
) {
  const reportDate = formatReportDate(telemetry.date);
  const tmSummaryList = telemetry.tm_summary
    ?? (telemetry.all_stations && telemetry.all_stations.length > 0
      ? getTMPeriodView(telemetry.all_stations)
      : []);
  const telemetryWithTm = tmSummaryList.length > 0 && !telemetry.tm_summary
    ? { ...telemetry, tm_summary: tmSummaryList }
    : telemetry;

  const hasDedicatedTmGamificationHtml = Boolean(
    telemetryWithTm.tm_gamification && telemetryWithTm.tm_gamification.entries.length > 0,
  );
  const fullTextBriefing = buildExecutiveBriefingBody(telemetryWithTm, recommendationReport);
  const coreHtmlBriefing = buildExecutiveBriefingBody(
    hasDedicatedTmGamificationHtml
      ? { ...telemetryWithTm, tm_gamification: undefined }
      : telemetryWithTm,
  );
  const sectionHeadingColors = new Map([
    ['🟢 *PERFORMANCE*', '#15803d'],
    ['🟠 *EXCEPTIONS*', '#c2410c'],
    ['🔴 *TODAY’S ACTIONS*', '#b91c1c'],
    ['🔵 *NEXT-DAY FORECAST —', '#1d4ed8'],
  ]);
  const renderInline = (value: string, color: string) => escapeHtml(value).replace(
    /\*([^*]+)\*/g,
    `<strong style="color:${color}">$1</strong>`,
  );
  const lines = coreHtmlBriefing.text.split('\n');
  const htmlParts: string[] = [];
  let sectionColor = '#1d4ed8';
  let sectionRows: string[] = [];
  const flushSectionRows = () => {
    if (sectionRows.length === 0) return;
    htmlParts.push(`
      <table role="presentation" style="width:100%;border-collapse:collapse;font-size:13px;margin:0 0 16px">
        <thead><tr style="background:#f1f5f9;text-align:left">
          <th style="width:30%;padding:8px;border:1px solid #cbd5e1">Metric / Action</th>
          <th style="padding:8px;border:1px solid #cbd5e1">Details</th>
        </tr></thead>
        <tbody>${sectionRows.join('')}</tbody>
      </table>
    `);
    sectionRows = [];
  };
  lines.forEach((line, index) => {
    const headingColor = [...sectionHeadingColors].find(([heading]) =>
      heading.endsWith('*') ? line === heading : line.startsWith(heading),
    )?.[1];
    if (index === 0) {
      htmlParts.push(`<h1 style="margin:0 0 18px;font-size:20px;color:#0f172a">${renderInline(line, '#0f172a')}</h1>`);
      return;
    }
    if (headingColor) {
      flushSectionRows();
      sectionColor = headingColor;
      htmlParts.push(`<h2 style="margin:18px 0 6px;font-size:13px;color:${headingColor}">${escapeHtml(line.replace(/\*/g, ''))}</h2>`);
      return;
    }
    if (!line.trim()) {
      flushSectionRows();
      return;
    }

    const marker = line[0] === '•' || line[0] === '▸' ? line[0] : '';
    const content = marker ? line.slice(1).trim() : line;
    const separator = content.indexOf(':');
    const metric = separator > 0
      ? content.slice(0, separator).trim()
      : marker === '•' ? 'Action' : 'Details';
    const details = separator > 0 ? content.slice(separator + 1).trim() : content;
    sectionRows.push(`
      <tr>
        <td style="vertical-align:top;padding:7px 8px;border:1px solid #e2e8f0;font-weight:bold">${renderInline(metric, sectionColor)}</td>
        <td style="vertical-align:top;padding:7px 8px;border:1px solid #e2e8f0">${renderInline(details, sectionColor)}</td>
      </tr>
    `);
  });
  flushSectionRows();

  const statesSummary = telemetry.states_summary
    ?? (telemetry.all_stations && telemetry.all_stations.length > 0
      ? getStatePeriodView(telemetry.all_stations)
      : []);

  const stateTableHtml = statesSummary.length > 0
    ? `
      <h2 style="margin:24px 0 8px;font-size:13px;color:#0f172a;text-transform:uppercase;letter-spacing:0.5px">📊 State-wise MIS Summary</h2>
      <table style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:18px">
        <thead>
          <tr style="background:#0f172a;color:#ffffff;text-align:left">
            <th style="padding:8px;border:1px solid #cbd5e1">State</th>
            <th style="padding:8px;border:1px solid #cbd5e1;text-align:right">Stations</th>
            <th style="padding:8px;border:1px solid #cbd5e1;text-align:right">Zero Sale</th>
            <th style="padding:8px;border:1px solid #cbd5e1;text-align:right">Total Sales (L)</th>
            <th style="padding:8px;border:1px solid #cbd5e1;text-align:right">Collections (₹)</th>
            <th style="padding:8px;border:1px solid #cbd5e1;text-align:right">Eff RSP</th>
          </tr>
        </thead>
        <tbody>
          ${statesSummary.map((st) => `
            <tr>
              <td style="padding:6px 8px;border:1px solid #e2e8f0;font-weight:bold">${escapeHtml(st.state)}</td>
              <td style="padding:6px 8px;border:1px solid #e2e8f0;text-align:right">${st.stations}</td>
              <td style="padding:6px 8px;border:1px solid #e2e8f0;text-align:right;color:${st.zero_sale_count > 0 ? '#b91c1c' : '#15803d'}">${st.zero_sale_count}</td>
              <td style="padding:6px 8px;border:1px solid #e2e8f0;text-align:right;font-weight:bold">${number(st.total_sale_qty)}</td>
              <td style="padding:6px 8px;border:1px solid #e2e8f0;text-align:right">₹${number(st.total_collection)}</td>
              <td style="padding:6px 8px;border:1px solid #e2e8f0;text-align:right">₹${st.effective_rsp.toFixed(2)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `
    : '';

  const sortedTmSummary = [...tmSummaryList].sort(
    (a, b) =>
      (b.efficiency_pct ?? 0) - (a.efficiency_pct ?? 0) ||
      (b.mtd_achievement_pct ?? 0) - (a.mtd_achievement_pct ?? 0) ||
      b.total_sale_qty - a.total_sale_qty,
  );
  const fastestTargetTms = sortedTmSummary.filter((t) => t.tm && t.tm !== 'No TM' && (t.daily_target ?? 0) > 0).slice(0, 5);

  const fastestTmHtml = fastestTargetTms.length > 0
    ? `
      <h2 style="margin:24px 0 8px;font-size:13px;color:#065f46;text-transform:uppercase;letter-spacing:0.5px">🏆 Fastest Target-Achieving TMs (Daily &amp; Monthly Pace Leaders)</h2>
      <table style="width:100%;border-collapse:collapse;font-size:11.5px;margin-bottom:18px">
        <thead>
          <tr style="background:#065f46;color:#ffffff;text-align:left">
            <th style="padding:7px;border:1px solid #a7f3d0">Rank</th>
            <th style="padding:7px;border:1px solid #a7f3d0">TM Name</th>
            <th style="padding:7px;border:1px solid #a7f3d0;text-align:right">Stns Met Tgt</th>
            <th style="padding:7px;border:1px solid #a7f3d0;text-align:right">Actual / Daily Tgt (L)</th>
            <th style="padding:7px;border:1px solid #a7f3d0;text-align:right">Daily %</th>
            <th style="padding:7px;border:1px solid #a7f3d0;text-align:right">MTD Pace %</th>
            <th style="padding:7px;border:1px solid #a7f3d0;text-align:right">EOM Proj %</th>
          </tr>
        </thead>
        <tbody>
          ${fastestTargetTms.map((t, idx) => {
      const tgt = t.daily_target ?? 0;
      const pct = t.efficiency_pct ?? 0;
      const mtdPace = t.mtd_achievement_pct ?? pct;
      const eomProj = t.projected_eom_achievement_pct ?? mtdPace;
      const stnsMet = t.stations_met_target !== undefined ? `${t.stations_met_target}/${t.stations}` : `${t.stations}`;
      const badge = idx === 0 ? '🥇 #1' : idx === 1 ? '🥈 #2' : idx === 2 ? '🥉 #3' : `#${idx + 1}`;
      const rowBg = pct >= 100 ? '#ecfdf5' : '#ffffff';
      return `
            <tr style="background:${rowBg}">
              <td style="padding:6px 7px;border:1px solid #d1fae5;font-weight:bold;color:#065f46">${badge}</td>
              <td style="padding:6px 7px;border:1px solid #d1fae5;font-weight:bold">${escapeHtml(t.tm)}</td>
              <td style="padding:6px 7px;border:1px solid #d1fae5;text-align:right">${stnsMet}</td>
              <td style="padding:6px 7px;border:1px solid #d1fae5;text-align:right;font-weight:bold">${number(t.total_sale_qty)} / ${number(tgt)}</td>
              <td style="padding:6px 7px;border:1px solid #d1fae5;text-align:right;font-weight:bold;color:${pct >= 100 ? '#047857' : '#1d4ed8'}">${pct}%</td>
              <td style="padding:6px 7px;border:1px solid #d1fae5;text-align:right;font-weight:bold;color:${mtdPace >= 100 ? '#047857' : '#334155'}">${mtdPace}%</td>
              <td style="padding:6px 7px;border:1px solid #d1fae5;text-align:right;color:${eomProj >= 100 ? '#047857' : '#475569'}">${eomProj}%</td>
            </tr>
            `;
    }).join('')}
        </tbody>
      </table>
    `
    : '';

  const tmTableHtml = sortedTmSummary.length > 0
    ? `
      <h2 style="margin:24px 0 8px;font-size:13px;color:#0f172a;text-transform:uppercase;letter-spacing:0.5px">🎯 TM Daily Target &amp; 3-Month Trend Scorecard (Ranked by Target Pace)</h2>
      <table style="width:100%;border-collapse:collapse;font-size:11.5px;margin-bottom:18px">
        <thead>
          <tr style="background:#1e1b4b;color:#ffffff;text-align:left">
            <th style="padding:7px;border:1px solid #cbd5e1">Rank</th>
            <th style="padding:7px;border:1px solid #cbd5e1">TM Name</th>
            <th style="padding:7px;border:1px solid #cbd5e1;text-align:right">Daily Target (L)</th>
            <th style="padding:7px;border:1px solid #cbd5e1;text-align:right">Actual Sold (L)</th>
            <th style="padding:7px;border:1px solid #cbd5e1;text-align:right">% Achieved</th>
            <th style="padding:7px;border:1px solid #cbd5e1;text-align:right">MTD Pace %</th>
            <th style="padding:7px;border:1px solid #cbd5e1;text-align:right">3-Mo Trend</th>
            <th style="padding:7px;border:1px solid #cbd5e1;text-align:right">Digital / Cash %</th>
          </tr>
        </thead>
        <tbody>
          ${sortedTmSummary.map((t, idx) => {
      const tgt = t.daily_target ?? 0;
      const pct = t.efficiency_pct ?? 0;
      const mtdPace = t.mtd_achievement_pct ?? pct;
      const trend3m = t.three_month_change_pct ?? 0;
      return `
            <tr style="background:${pct >= 100 ? '#f0fdf4' : '#ffffff'}">
              <td style="padding:6px 7px;border:1px solid #e2e8f0;color:#475569">#${idx + 1}</td>
              <td style="padding:6px 7px;border:1px solid #e2e8f0;font-weight:bold">${escapeHtml(t.tm)}</td>
              <td style="padding:6px 7px;border:1px solid #e2e8f0;text-align:right">${number(tgt)}</td>
              <td style="padding:6px 7px;border:1px solid #e2e8f0;text-align:right;font-weight:bold">${number(t.total_sale_qty)}</td>
              <td style="padding:6px 7px;border:1px solid #e2e8f0;text-align:right;font-weight:bold;color:${pct >= 100 ? '#15803d' : pct >= 90 ? '#1d4ed8' : '#b91c1c'}">${pct}%</td>
              <td style="padding:6px 7px;border:1px solid #e2e8f0;text-align:right;color:${mtdPace >= 100 ? '#15803d' : '#334155'}">${mtdPace}%</td>
              <td style="padding:6px 7px;border:1px solid #e2e8f0;text-align:right;color:${trend3m < 0 ? '#b91c1c' : '#15803d'}">${trend3m > 0 ? '+' : ''}${trend3m}%</td>
              <td style="padding:6px 7px;border:1px solid #e2e8f0;text-align:right">${t.digital_pct ?? 0}% Dig / ${t.cash_pct ?? 0}% Cash</td>
            </tr>
            `;
    }).join('')}
        </tbody>
      </table>
    `
    : '';

  const personaMetaMap: Record<string, { label: string; color: string; bg: string }> = {
    cmd: { label: 'CMD / Board Direction', color: '#92400e', bg: '#fef3c7' },
    sales: { label: 'Sales Head (State / TM / Station)', color: '#065f46', bg: '#d1fae5' },
    logistics: { label: 'Logistics Hub & Tank Supply', color: '#075985', bg: '#e0f2fe' },
    analyst: { label: 'Data Analyst & Proof Audit', color: '#3730a3', bg: '#e0e7ff' },
  };

  const aiRecommendationsHtml =
    recommendationReport && recommendationReport.recommendations.length > 0
      ? `
      <h2 style="margin:26px 0 8px;font-size:13px;color:#5b21b6;text-transform:uppercase;letter-spacing:0.5px">✨ AI Strategic Recommendations (${recommendationReport.engine_used === 'gemini' ? `Google Gemini: ${escapeHtml(recommendationReport.model_used)} • Proof-Verified` : 'Verified Evidence Engine'})</h2>
      ${
        recommendationReport.executive_board_memo
          ? `<div style="background:#f5f3ff;border-left:4px solid #6d28d9;padding:10px 12px;margin:0 0 12px;font-size:12.5px;color:#1e1b4b"><strong>Executive Board Memo:</strong> ${escapeHtml(recommendationReport.executive_board_memo)}</div>`
          : ''
      }
      <table style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:18px">
        <thead>
          <tr style="background:#4c1d95;color:#ffffff;text-align:left">
            <th style="width:26%;padding:8px;border:1px solid #cbd5e1">Persona &amp; Decision</th>
            <th style="width:42%;padding:8px;border:1px solid #cbd5e1">Recommended Action &amp; Verified Proof</th>
            <th style="width:32%;padding:8px;border:1px solid #cbd5e1">Expected 30-Day Impact &amp; Owner</th>
          </tr>
        </thead>
        <tbody>
          ${recommendationReport.recommendations.map((rec) => {
        const pm = personaMetaMap[rec.persona] || { label: rec.persona.toUpperCase(), color: '#334155', bg: '#f1f5f9' };
        const evIds = (rec.evidence_ids || []).join(', ');
        return `
            <tr>
              <td style="vertical-align:top;padding:8px;border:1px solid #e2e8f0">
                <div style="display:inline-block;padding:2px 6px;border-radius:4px;background:${pm.bg};color:${pm.color};font-size:10.5px;font-weight:bold;margin-bottom:4px">${escapeHtml(pm.label)} • ${escapeHtml(rec.priority)}</div>
                <div style="font-weight:bold;color:#0f172a;margin-top:2px">${escapeHtml(rec.decision_title)}</div>
                <div style="font-size:11px;color:#64748b;margin-top:2px">${escapeHtml(rec.target_entity)}</div>
              </td>
              <td style="vertical-align:top;padding:8px;border:1px solid #e2e8f0">
                <div style="color:#0f172a;margin-bottom:4px"><strong>Action:</strong> ${escapeHtml(rec.action_plan)}</div>
                <div style="color:#334155;font-size:11.5px;margin-bottom:3px"><strong>Why:</strong> ${escapeHtml(rec.reason_why)}</div>
                <div style="color:#475569;font-size:11px"><strong>Proof:</strong> ${escapeHtml(rec.proof_summary)}${evIds ? ` <span style="color:#6d28d9;font-family:monospace">[${escapeHtml(evIds)}]</span>` : ''}</div>
              </td>
              <td style="vertical-align:top;padding:8px;border:1px solid #e2e8f0">
                <div style="color:#0f172a;font-size:11.5px;margin-bottom:4px">${escapeHtml(rec.what_happens_if_done.narrative)}</div>
                <div style="font-size:11px;color:#475569"><strong>Owner:</strong> ${escapeHtml(rec.owner)}</div>
                <div style="font-size:10.5px;color:#047857;margin-top:2px"><strong>Confidence:</strong> ${escapeHtml(rec.confidence)} (${rec.confidence_score}/100)</div>
              </td>
            </tr>
            `;
      }).join('')}
        </tbody>
      </table>
      `
      : '';

  const sanitizedFieldNotes = telemetry.recent_field_notes?.map((note) => ({
    ...note,
    station_name: note.station_name ? note.station_name.replace(/•/g, '-') : note.station_name,
    tm: note.tm ? note.tm.replace(/•/g, '-') : note.tm,
    action_status: note.action_status ? note.action_status.replace(/•/g, '-') : note.action_status,
    reason_text: note.reason_text ? note.reason_text.replace(/•/g, '-') : note.reason_text,
  }));

  const fieldNotesSection =
    sanitizedFieldNotes && sanitizedFieldNotes.length > 0
      ? formatStationFieldNotesSection(sanitizedFieldNotes, { dateLabel: reportDate })
      : null;

  const actionLedgerSection = formatActionLedgerEmailSection(telemetry.action_ledger, reportDate);

  const isTrophyAwardDay = Boolean(
    telemetry.tm_gamification && isFridayOrMonday(telemetry.tm_gamification.asOfDate).isAwardDay,
  );
  const tmGamificationHtml =
    telemetry.tm_gamification && telemetry.tm_gamification.entries.length > 0
      ? `
      <h2 style="margin:24px 0 8px;font-size:13px;color:#7c2d12;text-transform:uppercase;letter-spacing:0.5px">🏅 ${isTrophyAwardDay ? `${escapeHtml(telemetry.tm_gamification.trophyPeriodLabel)} &amp; ` : ''}Live TM Gamification</h2>
      ${
        isTrophyAwardDay && telemetry.tm_gamification.trophies.length > 0
          ? `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px">
              ${telemetry.tm_gamification.trophies
                .map(
                  (trophy) => `
                  <div style="flex:1 1 180px;background:#fffbeb;border:1px solid #fcd34d;border-radius:6px;padding:8px 10px;font-size:11.5px">
                    <div style="font-weight:bold;color:#92400e">🏆 ${escapeHtml(trophy.award)}</div>
                    <div style="font-weight:bold;color:#0f172a;margin-top:2px">${escapeHtml(trophy.tm)}${trophy.state ? ` (${escapeHtml(trophy.state)})` : ''}</div>
                    <div style="color:#475569;font-size:11px;margin-top:2px">${escapeHtml(trophy.metricLabel)}: <strong>${escapeHtml(trophy.metricValue)}</strong></div>
                  </div>`,
                )
                .join('')}
            </div>`
          : ''
      }
      <table style="width:100%;border-collapse:collapse;font-size:11.5px;margin-bottom:18px">
        <thead>
          <tr style="background:#7c2d12;color:#ffffff;text-align:left">
            <th style="padding:7px;border:1px solid #fed7aa">Rank</th>
            <th style="padding:7px;border:1px solid #fed7aa">Movement</th>
            <th style="padding:7px;border:1px solid #fed7aa">TM (State)</th>
            <th style="padding:7px;border:1px solid #fed7aa">Streak</th>
            <th style="padding:7px;border:1px solid #fed7aa">Next Rank Nudge</th>
          </tr>
        </thead>
        <tbody>
          ${telemetry.tm_gamification.entries
            .slice(0, 10)
            .map((entry) => {
              const deltaColor =
                (entry.rankDelta ?? 0) > 0
                  ? '#047857'
                  : (entry.rankDelta ?? 0) < 0
                    ? '#b91c1c'
                    : '#475569';
              return `
                <tr>
                  <td style="padding:6px 7px;border:1px solid #e2e8f0;font-weight:bold">#${entry.rank}</td>
                  <td style="padding:6px 7px;border:1px solid #e2e8f0;font-weight:bold;color:${deltaColor}">${escapeHtml(entry.rankDeltaLabel)}</td>
                  <td style="padding:6px 7px;border:1px solid #e2e8f0;font-weight:bold">${escapeHtml(entry.tm)} <span style="font-weight:normal;color:#64748b">(${escapeHtml(entry.primaryState)})</span></td>
                  <td style="padding:6px 7px;border:1px solid #e2e8f0">${escapeHtml(entry.streakLabel)}</td>
                  <td style="padding:6px 7px;border:1px solid #e2e8f0;color:#334155">${escapeHtml(entry.nextRankGapLabel || 'Leader (#1)')}</td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    `
      : '';

  return {
    subject: `GO Gas Daily Operations Brief | ${reportDate}`,
    text: `${fullTextBriefing.text}${actionLedgerSection ? `\n\n${actionLedgerSection.text}` : ''}${fieldNotesSection && fieldNotesSection.count > 0 ? `\n\n${fieldNotesSection.text}` : ''}\n\nThanks,\n`,
    html: `<div style="max-width:680px;margin:0 auto;font-family:Arial,sans-serif;color:#1f2937;font-size:14px;line-height:1.55"><p style="margin:0 0 18px"><img src="cid:company-logo" alt="Confidence Group" width="200" style="display:block;width:200px;max-width:100%;height:auto"></p>${htmlParts.join('')}${actionLedgerSection ? actionLedgerSection.html : ''}${aiRecommendationsHtml}${tmGamificationHtml}${fastestTmHtml}${stateTableHtml}${tmTableHtml}${fieldNotesSection ? fieldNotesSection.html : ''}<p style="margin:24px 0 8px">Thanks,</p><p style="margin:0"><img src="cid:kartik-signature" alt="Kartik Doye email signature" width="416" style="display:block;width:416px;max-width:100%;height:auto"></p></div>`,
  };
}

const EMAIL_RUNTIME_SETTINGS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../.runtime_settings.json',
);

export interface RuntimeEmailConfig {
  senderEmail?: string;
  recipientEmails?: string;
  ccEmails?: string;
  appPassword?: string;
}

function readDiskEmailConfig(): RuntimeEmailConfig {
  try {
    if (fs.existsSync(EMAIL_RUNTIME_SETTINGS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(EMAIL_RUNTIME_SETTINGS_PATH, 'utf-8'));
      if (parsed?.email_config && typeof parsed.email_config === 'object') {
        return parsed.email_config as RuntimeEmailConfig;
      }
    }
  } catch {
    // ignore
  }
  return {};
}

export function saveRuntimeEmailConfig(cfg: RuntimeEmailConfig): void {
  let current: Record<string, any> = {};
  try {
    if (fs.existsSync(EMAIL_RUNTIME_SETTINGS_PATH)) {
      current = JSON.parse(fs.readFileSync(EMAIL_RUNTIME_SETTINGS_PATH, 'utf-8')) || {};
    }
  } catch {
    current = {};
  }
  const existing = (current.email_config && typeof current.email_config === 'object') ? current.email_config : {};
  current.email_config = {
    senderEmail: cfg.senderEmail !== undefined ? cfg.senderEmail.trim() : existing.senderEmail || '',
    recipientEmails: cfg.recipientEmails !== undefined ? cfg.recipientEmails.trim() : existing.recipientEmails || '',
    ccEmails: cfg.ccEmails !== undefined ? cfg.ccEmails.trim() : existing.ccEmails || '',
    appPassword: cfg.appPassword ? cfg.appPassword.replace(/\s/g, '') : existing.appPassword || '',
  };
  fs.writeFileSync(EMAIL_RUNTIME_SETTINGS_PATH, JSON.stringify(current, null, 2), 'utf-8');
}

export function getEmailConfigStatus() {
  const disk = readDiskEmailConfig();
  const envSender = process.env.REPORT_SENDER_EMAIL || process.env.SMTP_USER || '';
  const envRecipients = process.env.REPORT_RECIPIENT_EMAILS || process.env.SMTP_TO || '';
  const envCc = process.env.REPORT_CC_EMAILS || process.env.SMTP_CC;
  const envPass = process.env.REPORT_SENDER_APP_PASSWORD || process.env.SMTP_PASS || '';

  const sender = (envSender || disk.senderEmail || '').trim();
  const recipientsRaw = (envRecipients || disk.recipientEmails || '').trim();
  const recipients = recipientsRaw.split(',').map((e) => e.trim()).filter(Boolean);
  const ccRaw = (
    envCc !== undefined
      ? envCc
      : disk.ccEmails !== undefined
        ? disk.ccEmails
        : ''
  ).trim();
  const ccList = ccRaw.split(',').map((e) => e.trim()).filter(Boolean);
  const hasPassword = Boolean((envPass || disk.appPassword || '').replace(/\s/g, ''));
  return {
    configured: Boolean(sender && recipients.length > 0 && hasPassword),
    senderEmail: sender,
    recipientEmails: recipients.join(', '),
    recipientCount: recipients.length,
    ccEmails: ccList.join(', '),
    ccCount: ccList.length,
    hasPassword,
  };
}

export function isEmailConfigured(): boolean {
  return getEmailConfigStatus().configured;
}

export function readEmailConfig() {
  const disk = readDiskEmailConfig();
  const envSender = process.env.REPORT_SENDER_EMAIL || process.env.SMTP_USER || '';
  const envRecipients = process.env.REPORT_RECIPIENT_EMAILS || process.env.SMTP_TO || '';
  const envCc = process.env.REPORT_CC_EMAILS || process.env.SMTP_CC;
  const envPass = process.env.REPORT_SENDER_APP_PASSWORD || process.env.SMTP_PASS || '';

  const sender = (envSender || disk.senderEmail || '').trim();
  const recipients = (envRecipients || disk.recipientEmails || '')
    .split(',')
    .map((email) => email.trim())
    .filter(Boolean);
  const ccSource = (
    envCc !== undefined
      ? envCc
      : disk.ccEmails !== undefined
        ? disk.ccEmails
        : ''
  ).trim();
  const cc = ccSource
    .split(',')
    .map((email) => email.trim())
    .filter(Boolean);
  const password = (envPass || disk.appPassword || '').replace(/\s/g, '');

  if (!sender || !recipients?.length || !password) {
    throw new Error(
      'Email is not configured. Configure Sender Gmail, 16-char Gmail App Password, and Recipients in the Morning Briefing panel (or in .env).',
    );
  }

  const addresses = [sender, ...recipients, ...cc];
  if (addresses.some((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    throw new Error('Email configuration contains an invalid sender, recipient, or CC address.');
  }

  return { sender, recipients, cc, password };
}

export async function sendExecutiveBriefing(telemetry: ExecutiveTelemetry) {
  const { sender, recipients, cc, password } = readEmailConfig();
  const [recommendationReport, fetchedFieldNotes] = await Promise.all([
    generateExecutiveRecommendations(telemetry).catch((err) => {
      console.warn(`[EMAIL] AI recommendation fallback during briefing dispatch: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }),
    telemetry.recent_field_notes
      ? Promise.resolve(telemetry.recent_field_notes)
      : loadStationFieldNotesForEmail([
          telemetry.date,
          ...(telemetry.previous_date ? [telemetry.previous_date] : []),
        ]).catch(() => []),
  ]);
  const enrichedTelemetry: ExecutiveTelemetry = {
    ...telemetry,
    recent_field_notes: fetchedFieldNotes,
  };
  const email = buildExecutiveEmail(enrichedTelemetry, recommendationReport);
  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: sender, pass: password },
  });

  await transporter.sendMail({
    from: `"GO Gas Operations Desk" <${sender}>`,
    to: recipients,
    ...(cc.length > 0 ? { cc } : {}),
    ...email,
    attachments: [{
      filename: 'company_logo.jpeg',
      path: fileURLToPath(new URL('../../company_logo.jpeg', import.meta.url)),
      cid: 'company-logo',
    }, {
      filename: 'email_signature.png',
      path: fileURLToPath(new URL('../../email_signature.png', import.meta.url)),
      cid: 'kartik-signature',
    }, {
      filename: `GO-Gas-Station-Detail-${telemetry.date}.xlsx`,
      content: await buildStationWorkbook(telemetry, recommendationReport),
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }],
  });

  return { recipientCount: recipients.length, ccCount: cc.length };
}

export async function sendWeeklyExecutiveDigest(
  telemetry: ExecutiveTelemetry,
  weeklyHtmlSummary: {
    this_week_range: string;
    prev_week_range: string;
    this_7d_litres: number;
    prev_7d_litres: number;
    wow_litres_pct: number | null;
    this_7d_collection: number;
    wow_collection_pct: number | null;
    this_7d_digital_pct: number;
    mtd_achieved_pct: number;
    projected_eom_pct: number;
    next_7d_forecast_litres: number;
    chronic_zero_count_3d_plus: number;
    chronic_lost_revenue_rs: number;
    top_tms?: Array<{ tm: string; sale_qty: number; efficiency_pct: number; mtd_pct: number }>;
  },
  weeklyWorkbookBuffer: Buffer,
  pdfBuffer?: Buffer,
) {
  const { sender, recipients, cc, password } = readEmailConfig();
  const recommendationReport = await generateExecutiveRecommendations(telemetry).catch(() => undefined);
  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: sender, pass: password },
  });

  const wowVol =
    weeklyHtmlSummary.wow_litres_pct !== null
      ? `${weeklyHtmlSummary.wow_litres_pct >= 0 ? '+' : ''}${weeklyHtmlSummary.wow_litres_pct}% WoW`
      : 'N/A';
  const wowColl =
    weeklyHtmlSummary.wow_collection_pct !== null
      ? `${weeklyHtmlSummary.wow_collection_pct >= 0 ? '+' : ''}${weeklyHtmlSummary.wow_collection_pct}% WoW`
      : 'N/A';

  const fastestWeeklyTms = (telemetry.tm_summary || [])
    .filter((t) => t.tm && t.tm !== 'No TM' && (t.daily_target ?? 0) > 0)
    .sort((a, b) => (b.efficiency_pct ?? 0) - (a.efficiency_pct ?? 0))
    .slice(0, 5);
  const fastestTmSummaryStr = fastestWeeklyTms.length > 0
    ? fastestWeeklyTms
        .map((t) => `${escapeHtml(t.tm)} (${t.efficiency_pct}% daily • ${t.mtd_achievement_pct ?? t.efficiency_pct}% MTD pace)`)
        .join(', ')
    : 'N/A';

  const weeklyAiHtml =
    recommendationReport && recommendationReport.recommendations.length > 0
      ? `
        <h3 style="margin:18px 0 8px;font-size:13px;color:#5b21b6;text-transform:uppercase">✨ AI Strategic Recommendations (${recommendationReport.engine_used === 'gemini' ? `Google Gemini: ${escapeHtml(recommendationReport.model_used)}` : 'Verified Evidence'})</h3>
        <table style="width:100%;border-collapse:collapse;font-size:12px">
          ${recommendationReport.recommendations.slice(0, 4).map((rec) => `
            <tr>
              <td style="padding:7px 8px;border:1px solid #e2e8f0;font-weight:600;width:34%">${escapeHtml(rec.decision_title)}<div style="font-size:10.5px;color:#6d28d9;font-weight:normal">${escapeHtml(rec.priority)} • ${escapeHtml(rec.owner)}</div></td>
              <td style="padding:7px 8px;border:1px solid #e2e8f0">${escapeHtml(rec.action_plan)}<div style="font-size:11px;color:#475569;margin-top:2px"><strong>Impact:</strong> ${escapeHtml(rec.what_happens_if_done.narrative)}</div></td>
            </tr>
          `).join('')}
        </table>
      `
      : '';

  const weeklyTrophyHtml =
    telemetry.tm_gamification && telemetry.tm_gamification.trophies.length > 0
      ? `<tr><td style="padding:8px;border:1px solid #e2e8f0;font-weight:600;color:#92400e">🏆 ${escapeHtml(telemetry.tm_gamification.trophyPeriodLabel)}</td><td style="padding:8px;border:1px solid #e2e8f0;color:#78350f">${telemetry.tm_gamification.trophies
          .map((tr) => `<strong>${escapeHtml(tr.award)}:</strong> ${escapeHtml(tr.tm)} (${escapeHtml(tr.metricValue)})`)
          .join(' • ')}</td></tr>`
      : '';
  const weeklyTrophyText =
    telemetry.tm_gamification && telemetry.tm_gamification.trophies.length > 0
      ? ` Trophies: ${telemetry.tm_gamification.trophies.map((tr) => tr.summaryLine).join(' | ')}.`
      : '';

  const html = `
    <div style="font-family:Segoe UI,Arial,sans-serif;max-width:680px;margin:0 auto;color:#0f172a">
      <div style="background:#0f172a;color:#ffffff;padding:18px 22px;border-radius:10px 10px 0 0">
        <h2 style="margin:0;font-size:18px">GO Gas Weekly Executive Board Digest</h2>
        <p style="margin:4px 0 0;font-size:12px;color:#cbd5e1">Window: ${escapeHtml(weeklyHtmlSummary.this_week_range)} vs ${escapeHtml(weeklyHtmlSummary.prev_week_range)}</p>
      </div>
      <div style="border:1px solid #cbd5e1;border-top:none;padding:18px 22px;border-radius:0 0 10px 10px">
        <table style="width:100%;border-collapse:collapse;font-size:13px">
          <tr><td style="padding:8px;border:1px solid #e2e8f0;font-weight:600">7-Day Total Sales</td><td style="padding:8px;border:1px solid #e2e8f0">${number(weeklyHtmlSummary.this_7d_litres)} L (${escapeHtml(wowVol)})</td></tr>
          <tr><td style="padding:8px;border:1px solid #e2e8f0;font-weight:600">7-Day Net Collections</td><td style="padding:8px;border:1px solid #e2e8f0">₹${number(weeklyHtmlSummary.this_7d_collection)} (${escapeHtml(wowColl)} • Digital ${weeklyHtmlSummary.this_7d_digital_pct}%)</td></tr>
          <tr><td style="padding:8px;border:1px solid #e2e8f0;font-weight:600">MTD Target Pace &amp; EOM Landing</td><td style="padding:8px;border:1px solid #e2e8f0">${weeklyHtmlSummary.mtd_achieved_pct}% Achieved • EOM Projected: ${weeklyHtmlSummary.projected_eom_pct}%</td></tr>
          <tr><td style="padding:8px;border:1px solid #e2e8f0;font-weight:600;color:#065f46">Fastest Target-Achieving TMs</td><td style="padding:8px;border:1px solid #e2e8f0;color:#065f46;font-weight:600">${fastestTmSummaryStr}</td></tr>
          ${weeklyTrophyHtml}
          <tr><td style="padding:8px;border:1px solid #e2e8f0;font-weight:600">Next 7-Day Demand Forecast</td><td style="padding:8px;border:1px solid #e2e8f0">${number(weeklyHtmlSummary.next_7d_forecast_litres)} L</td></tr>
          <tr><td style="padding:8px;border:1px solid #e2e8f0;font-weight:600">Chronic Zero-Sale Stations (&ge;3 Days)</td><td style="padding:8px;border:1px solid #e2e8f0;color:#b91c1c;font-weight:600">${weeklyHtmlSummary.chronic_zero_count_3d_plus} Stations (~₹${number(weeklyHtmlSummary.chronic_lost_revenue_rs)} est. lost revenue)</td></tr>
        </table>
        ${weeklyAiHtml}
        <p style="font-size:12px;color:#475569;margin-top:14px">Attached: 3-Sheet Weekly Executive Board Workbook (.xlsx)${pdfBuffer ? ' and Executive Dossier (.pdf)' : ''}.</p>
      </div>
    </div>
  `;

  const attachments: any[] = [
    {
      filename: `GO_Gas_Weekly_Board_Digest_${telemetry.date}.xlsx`,
      content: weeklyWorkbookBuffer,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    },
  ];
  if (pdfBuffer) {
    attachments.push({
      filename: `GO_Gas_Executive_Dossier_${telemetry.date}.pdf`,
      content: pdfBuffer,
      contentType: 'application/pdf',
    });
  }

  await transporter.sendMail({
    from: `"GO Gas Operations Desk" <${sender}>`,
    to: recipients,
    ...(cc.length > 0 ? { cc } : {}),
    subject: `GO Gas Weekly Executive Board Digest — ${weeklyHtmlSummary.this_week_range}`,
    text: `GO Gas Weekly Digest (${weeklyHtmlSummary.this_week_range}): 7d Total Sales ${number(weeklyHtmlSummary.this_7d_litres)} L (${wowVol}), 7d Collections ₹${number(weeklyHtmlSummary.this_7d_collection)}, MTD ${weeklyHtmlSummary.mtd_achieved_pct}% (EOM Proj ${weeklyHtmlSummary.projected_eom_pct}%).${weeklyTrophyText}`,
    html,
    attachments,
  });

  return { recipientCount: recipients.length, ccCount: cc.length };
}
