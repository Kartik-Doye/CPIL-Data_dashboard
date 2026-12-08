import type { IngestionVerdict, IngestionVerdictAlert } from '../types.js';
import { normalizeStateCode } from './analyticsViews.js';
import { query } from './db.js';
import { fmtQty } from './formatting.js';

export interface SaleRowForVerdict {
  erp_code: string;
  alds_name: string;
  state: string;
  tm: string;
  sale_qty: number;
  scheme: number;
  daily_target?: number;
}

export interface PriorSaleRowForVerdict {
  erp_code: string;
  alds_name?: string;
  state?: string;
  tm?: string;
  sale_qty: number;
  scheme: number;
}

export interface BuildIngestionVerdictInput {
  saleDate: string;
  insertedRows: number;
  totalSaleQty?: number;
  currentRows: SaleRowForVerdict[];
  priorRows?: PriorSaleRowForVerdict[];
  mtdByErp?: Record<string, number>;
  tmTargets?: Record<string, number>;
  startedAtMs?: number;
}

export interface VerdictDbContext {
  priorRows: PriorSaleRowForVerdict[];
  mtdByErp: Record<string, number>;
}

const MTD_MILESTONES = [50, 75, 90, 100, 110, 125] as const;

function getDaysInMonth(dateStr: string): number {
  const year = Number(dateStr.slice(0, 4)) || 2026;
  const month = Number(dateStr.slice(5, 7)) || 11;
  return new Date(Date.UTC(year, month, 0)).getUTCDate() || 30;
}

function resolveState(rawState: string, tm: string): string {
  if (/elango/i.test(tm)) return 'TN';
  return normalizeStateCode(rawState);
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export function buildIngestionVerdict(input: BuildIngestionVerdictInput): IngestionVerdict {
  const start = input.startedAtMs ?? Date.now();
  const currentRows = input.currentRows || [];
  const priorRows = input.priorRows || [];
  const mtdByErp = input.mtdByErp || {};
  const tmTargets = input.tmTargets || {};
  const daysInMonth = getDaysInMonth(input.saleDate);

  const totalLitres =
    typeof input.totalSaleQty === 'number' && Number.isFinite(input.totalSaleQty)
      ? Number(input.totalSaleQty.toFixed(2))
      : Number(currentRows.reduce((sum, r) => sum + (Number(r.sale_qty) || 0), 0).toFixed(2));

  // Normalize mtdByErp lookup case-insensitively
  const mtdLookup = new Map<string, number>();
  for (const [erp, val] of Object.entries(mtdByErp)) {
    mtdLookup.set(erp.trim().toUpperCase(), Number(val) || 0);
  }

  // Normalize tmTargets lookup case-insensitively & trimmed
  const tmTargetLookup = new Map<string, number>();
  for (const [tmKey, val] of Object.entries(tmTargets)) {
    const cleanKey = tmKey.trim().toLowerCase();
    const numVal = Number(val) || 0;
    if (cleanKey && numVal > 0) {
      tmTargetLookup.set(cleanKey, numVal);
    }
  }

  // Index prior day rows by normalized ERP code
  const priorByErp = new Map<string, PriorSaleRowForVerdict>();
  for (const pr of priorRows) {
    const key = (pr.erp_code || '').trim().toUpperCase();
    if (key) priorByErp.set(key, pr);
  }

  const day1ZeroSaleStations: IngestionVerdict['day1ZeroSaleStations'] = [];
  const schemeJumps: IngestionVerdict['schemeJumps'] = [];

  // Aggregate TM MTD volumes + fallback monthly target + primary state
  const tmAgg = new Map<
    string,
    {
      tm: string;
      stateCounts: Map<string, number>;
      mtdLitres: number;
      fallbackMonthlyTarget: number;
      priorMtdLitres: number;
    }
  >();

  for (const row of currentRows) {
    const erpKey = (row.erp_code || '').trim().toUpperCase();
    const tmName = (row.tm || '').trim() || 'No TM';
    const state = resolveState(row.state, tmName);
    const saleQty = Number(row.sale_qty) || 0;
    const scheme = Number(row.scheme) || 0;
    const prior = priorByErp.get(erpKey);

    if (prior) {
      const priorSale = Number(prior.sale_qty) || 0;
      const priorScheme = Number(prior.scheme) || 0;

      // Day-1 Zero Sale: sold > 0 yesterday, 0 today
      if (saleQty === 0 && priorSale > 0) {
        day1ZeroSaleStations.push({
          erp_code: row.erp_code,
          alds_name: row.alds_name || prior.alds_name || row.erp_code,
          state,
          tm: tmName,
          prior_sale_qty: Number(priorSale.toFixed(2)),
        });
      }

      // Scheme Jump: >= 500 Rs and (prior == 0 OR (+500 Rs AND >= 1.5x prior))
      const jumpRs = Number((scheme - priorScheme).toFixed(2));
      const isJump =
        scheme >= 500 &&
        (priorScheme <= 0 || (jumpRs >= 500 && scheme >= priorScheme * 1.5));
      if (isJump) {
        schemeJumps.push({
          erp_code: row.erp_code,
          alds_name: row.alds_name || prior.alds_name || row.erp_code,
          state,
          tm: tmName,
          current_scheme: Number(scheme.toFixed(2)),
          prior_scheme: Number(priorScheme.toFixed(2)),
          jump_rs: jumpRs,
        });
      }
    }

    if (tmName !== 'No TM') {
      const tmKey = tmName.trim().toLowerCase();
      let agg = tmAgg.get(tmKey);
      if (!agg) {
        agg = {
          tm: tmName,
          stateCounts: new Map<string, number>(),
          mtdLitres: 0,
          fallbackMonthlyTarget: 0,
          priorMtdLitres: 0,
        };
        tmAgg.set(tmKey, agg);
      }
      agg.stateCounts.set(state, (agg.stateCounts.get(state) ?? 0) + 1);
      const erpMtd = mtdLookup.has(erpKey) ? mtdLookup.get(erpKey)! : saleQty;
      agg.mtdLitres += erpMtd;
      agg.priorMtdLitres += Math.max(0, erpMtd - saleQty);
      if ((row.daily_target ?? 0) > 0) {
        agg.fallbackMonthlyTarget += (row.daily_target ?? 0) * daysInMonth;
      }
    }
  }

  day1ZeroSaleStations.sort((a, b) => b.prior_sale_qty - a.prior_sale_qty);
  schemeJumps.sort((a, b) => b.jump_rs - a.jump_rs);

  const tmMtdMilestones: IngestionVerdict['tmMtdMilestones'] = [];
  const newlyCrossedTms = new Set<string>();

  for (const agg of tmAgg.values()) {
    const explicitTarget = tmTargetLookup.get(agg.tm.trim().toLowerCase()) ?? 0;
    const monthlyTarget = explicitTarget > 0 ? explicitTarget : agg.fallbackMonthlyTarget;
    if (monthlyTarget <= 0) continue;

    const mtdPct = Number(((agg.mtdLitres / monthlyTarget) * 100).toFixed(1));
    const priorMtdPct = (agg.priorMtdLitres / monthlyTarget) * 100;

    let highestMilestone = 0;
    for (const m of MTD_MILESTONES) {
      if (mtdPct >= m) highestMilestone = m;
    }
    if (highestMilestone > 0) {
      const topState = /elango/i.test(agg.tm)
        ? 'TN'
        : [...agg.stateCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'OTHER';
      tmMtdMilestones.push({
        tm: agg.tm,
        state: topState,
        mtd_pct: mtdPct,
        milestone_pct: highestMilestone,
      });
      if (priorMtdPct < highestMilestone) {
        newlyCrossedTms.add(agg.tm);
      }
    }
  }

  tmMtdMilestones.sort((a, b) => {
    const aNew = newlyCrossedTms.has(a.tm) ? 1 : 0;
    const bNew = newlyCrossedTms.has(b.tm) ? 1 : 0;
    return (
      bNew - aNew ||
      b.milestone_pct - a.milestone_pct ||
      b.mtd_pct - a.mtd_pct ||
      a.tm.localeCompare(b.tm)
    );
  });

  const alerts: IngestionVerdictAlert[] = [];

  for (const st of day1ZeroSaleStations.slice(0, 8)) {
    alerts.push({
      type: 'day1_zero_sale',
      severity: 'critical',
      title: `Day-1 Zero Sale: ${st.alds_name} (${st.erp_code})`,
      detail: `Dropped to 0 L today after selling ${fmtQty(st.prior_sale_qty)} L yesterday (TM ${st.tm}, ${st.state}).`,
      erp_code: st.erp_code,
      tm: st.tm,
      state: st.state,
    });
  }

  for (const sj of schemeJumps.slice(0, 8)) {
    alerts.push({
      type: 'scheme_jump',
      severity: 'warning',
      title: `Scheme Jump: ${sj.alds_name} (+₹${fmtQty(sj.jump_rs)})`,
      detail: `Scheme jumped from ₹${fmtQty(sj.prior_scheme)} to ₹${fmtQty(sj.current_scheme)} (TM ${sj.tm}, ${sj.state}).`,
      erp_code: sj.erp_code,
      tm: sj.tm,
      state: sj.state,
    });
  }

  for (const ms of tmMtdMilestones.slice(0, 8)) {
    alerts.push({
      type: 'tm_mtd_milestone',
      severity: 'positive',
      title: `TM MTD Milestone ${ms.milestone_pct}%: ${ms.tm}`,
      detail: `${ms.tm} (${ms.state}) reached ${ms.mtd_pct}% of monthly target.`,
      tm: ms.tm,
      state: ms.state,
    });
  }

  const elapsedMs = Math.max(1, Date.now() - start);

  return {
    saleDate: input.saleDate,
    elapsedMs,
    insertedRows: input.insertedRows,
    totalLitres,
    day1ZeroSaleStations,
    schemeJumps,
    tmMtdMilestones,
    alerts,
  };
}

export async function loadVerdictContextFromDb(
  saleDate: string,
  queryFn: typeof query = query,
): Promise<VerdictDbContext> {
  try {
    const [priorRows, mtdRows] = await Promise.all([
      queryFn<{
        erp_code: string;
        alds_name: string | null;
        state: string | null;
        tm: string | null;
        sale_qty: number;
        scheme: number;
      }>(
        `SELECT
           erp_code,
           alds_name,
           state,
           tm,
           COALESCE(sale_qty, 0)::float AS sale_qty,
           COALESCE(scheme, 0)::float AS scheme
         FROM sale_tracker
         WHERE sale_date = (
           SELECT MAX(sale_date) FROM sale_tracker WHERE sale_date < $1::date
         )`,
        [saleDate],
      ),
      queryFn<{ erp_code: string; mtd_qty: number }>(
        `SELECT
           erp_code,
           SUM(COALESCE(sale_qty, 0))::float AS mtd_qty
         FROM sale_tracker
         WHERE sale_date >= DATE_TRUNC('month', $1::date)::date
           AND sale_date <= $1::date
         GROUP BY erp_code`,
        [saleDate],
      ),
    ]);

    const mtdByErp: Record<string, number> = {};
    for (const r of mtdRows) {
      if (r.erp_code) {
        mtdByErp[r.erp_code.trim().toUpperCase()] = Number(r.mtd_qty) || 0;
      }
    }

    return {
      priorRows: priorRows.map((r) => ({
        erp_code: r.erp_code,
        alds_name: r.alds_name ?? undefined,
        state: r.state ?? undefined,
        tm: r.tm ?? undefined,
        sale_qty: Number(r.sale_qty) || 0,
        scheme: Number(r.scheme) || 0,
      })),
      mtdByErp,
    };
  } catch {
    return { priorRows: [], mtdByErp: {} };
  }
}

export function formatIngestionVerdictWhatsApp(verdict: IngestionVerdict): string {
  const saleDate = String(verdict?.saleDate || '');
  const insertedRows = Number.isFinite(Number(verdict?.insertedRows)) ? Number(verdict.insertedRows) : 0;
  const totalLitres = Number.isFinite(Number(verdict?.totalLitres)) ? Number(verdict.totalLitres) : 0;
  const elapsedMs = Number.isFinite(Number(verdict?.elapsedMs)) ? Number(verdict.elapsedMs) : 0;
  const zeroStations = Array.isArray(verdict?.day1ZeroSaleStations) ? verdict.day1ZeroSaleStations : [];
  const schemeJumps = Array.isArray(verdict?.schemeJumps) ? verdict.schemeJumps : [];
  const tmMilestones = Array.isArray(verdict?.tmMtdMilestones) ? verdict.tmMtdMilestones : [];

  const lines: string[] = [
    `⚡ *GO GAS INSTANT UPLOAD VERDICT | ${saleDate}*`,
    `📦 *Loaded:* ${insertedRows} stations | *Total:* ${fmtQty(totalLitres)} L (${elapsedMs}ms)`,
  ];

  if (zeroStations.length > 0) {
    const topZero = zeroStations
      .slice(0, 3)
      .map((s) => `${s.alds_name} (${s.tm}, prev ${fmtQty(s.prior_sale_qty)} L)`)
      .join('; ');
    lines.push(
      `🚨 *Day-1 Zero Sale (${zeroStations.length}):* ${topZero}${zeroStations.length > 3 ? ` +${zeroStations.length - 3} more` : ''}`,
    );
  } else {
    lines.push(`✅ *Day-1 Zero Sale:* None`);
  }

  if (schemeJumps.length > 0) {
    const topScheme = schemeJumps
      .slice(0, 3)
      .map((s) => `${s.alds_name} (+₹${fmtQty(s.jump_rs)})`)
      .join('; ');
    lines.push(
      `⚠️ *Scheme Jumps (${schemeJumps.length}):* ${topScheme}${schemeJumps.length > 3 ? ` +${schemeJumps.length - 3} more` : ''}`,
    );
  }

  if (tmMilestones.length > 0) {
    const topMs = tmMilestones
      .slice(0, 3)
      .map((m) => `${m.tm} (${m.mtd_pct}% • ${m.milestone_pct}% milestone)`)
      .join('; ');
    lines.push(`🏆 *TM MTD Milestones (${tmMilestones.length}):* ${topMs}`);
  }

  return lines.join('\n');
}

export function formatIngestionVerdictEmailHtml(verdict: IngestionVerdict): string {
  const saleDate = String(verdict?.saleDate || '');
  const insertedRows = Number.isFinite(Number(verdict?.insertedRows)) ? Number(verdict.insertedRows) : 0;
  const totalLitres = Number.isFinite(Number(verdict?.totalLitres)) ? Number(verdict.totalLitres) : 0;
  const elapsedMs = Number.isFinite(Number(verdict?.elapsedMs)) ? Number(verdict.elapsedMs) : 0;
  const zeroStations = Array.isArray(verdict?.day1ZeroSaleStations) ? verdict.day1ZeroSaleStations : [];
  const schemeJumps = Array.isArray(verdict?.schemeJumps) ? verdict.schemeJumps : [];
  const tmMilestones = Array.isArray(verdict?.tmMtdMilestones) ? verdict.tmMtdMilestones : [];
  const alerts = Array.isArray(verdict?.alerts) ? verdict.alerts : [];

  const alertsHtml =
    alerts.length > 0
      ? `
        <table style="width:100%;border-collapse:collapse;font-size:12px;margin-top:10px">
          <thead>
            <tr style="background:#0f172a;color:#ffffff;text-align:left">
              <th style="padding:7px;border:1px solid #cbd5e1">Severity</th>
              <th style="padding:7px;border:1px solid #cbd5e1">Alert</th>
              <th style="padding:7px;border:1px solid #cbd5e1">Details</th>
            </tr>
          </thead>
          <tbody>
            ${alerts
              .map((a) => {
                const color =
                  a.severity === 'critical'
                    ? '#b91c1c'
                    : a.severity === 'warning'
                      ? '#b45309'
                      : '#047857';
                return `
                  <tr>
                    <td style="padding:6px 7px;border:1px solid #e2e8f0;font-weight:bold;color:${color}">${escapeHtml(a.severity.toUpperCase())}</td>
                    <td style="padding:6px 7px;border:1px solid #e2e8f0;font-weight:bold">${escapeHtml(a.title)}</td>
                    <td style="padding:6px 7px;border:1px solid #e2e8f0">${escapeHtml(a.detail)}</td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      `
      : '<p style="font-size:12px;color:#047857;margin:8px 0 0">No Day-1 Zero Sale or Scheme Jump anomalies flagged.</p>';

  return `
    <div style="margin:18px 0;padding:14px;border:1px solid #cbd5e1;border-radius:8px;background:#f8fafc">
      <h2 style="margin:0 0 6px;font-size:14px;color:#0f172a">⚡ Instant Sales Upload Verdict (${escapeHtml(saleDate)})</h2>
      <p style="margin:0 0 8px;font-size:12px;color:#334155">
        <strong>${insertedRows}</strong> stations committed • <strong>${escapeHtml(fmtQty(totalLitres))} L</strong> • Computed in <strong>${elapsedMs}ms</strong>
      </p>
      <p style="margin:0;font-size:12px;color:#475569">
        Day-1 Zero Sale: <strong>${zeroStations.length}</strong> • Scheme Jumps: <strong>${schemeJumps.length}</strong> • TM MTD Milestones: <strong>${tmMilestones.length}</strong>
      </p>
      ${alertsHtml}
    </div>
  `;
}
