import React, { useState } from 'react';
import { ShieldAlert, Clock, AlertOctagon, Download, CheckCircle2 } from 'lucide-react';
import { StationRecord } from '../types';
import { fmtQty, fmtCurrency, classifyZeroSaleReason, escapeCsvCell } from '../engine/formatting';

interface ChronicZeroSaleMatrixProps {
  stations: StationRecord[];
  date: string;
  isCompact?: boolean;
  onSelectStation?: (station: StationRecord) => void;
}

type SlaFilter = 'all' | 'tier1' | 'tier2' | 'tier3' | 'tier4';

function getStreakDays(s: StationRecord): number {
  return Math.max(1, s.zero_sale_streak_days || 1);
}

function getTierKey(streak: number): 'tier1' | 'tier2' | 'tier3' | 'tier4' {
  if (streak <= 2) return 'tier1';
  if (streak <= 7) return 'tier2';
  if (streak <= 14) return 'tier3';
  return 'tier4';
}

export const ChronicZeroSaleMatrix: React.FC<ChronicZeroSaleMatrixProps> = ({
  stations,
  date,
  isCompact = false,
  onSelectStation,
}) => {
  const [tierFilter, setTierFilter] = useState<SlaFilter>('all');

  const zeroStations = stations
    .filter((s) => s.sale_qty === 0)
    .map((s) => {
      const streak = getStreakDays(s);
      const tierKey = getTierKey(streak);
      const priorBurn = s.prior_active_burn_lpd || s.rolling_7d_burn || s.daily_target || 800;
      const rsp = s.new_rate || s.erp_rate || 75;
      const lostLitres = s.estimated_lost_litres ?? Math.round(streak * priorBurn);
      const lostRev = s.estimated_lost_revenue_rs ?? Math.round(lostLitres * rsp);
      const reason = classifyZeroSaleReason(s.tm, s.remark);
      const tierLabel =
        s.zero_sale_sla_tier ||
        (tierKey === 'tier1'
          ? 'Tier 1: Field / SS Check (24h SLA)'
          : tierKey === 'tier2'
            ? 'Tier 2: TM Escalation (48h SLA)'
            : tierKey === 'tier3'
              ? 'Tier 3: Zonal / Coord Escalation'
              : 'Tier 4: HO / PESO Legal / Structural');
      return {
        station: s,
        streak,
        tierKey,
        tierLabel,
        priorBurn,
        lostLitres,
        lostRev,
        reason,
      };
    })
    .sort((a, b) => b.streak - a.streak || b.lostRev - a.lostRev);

  const tier1Count = zeroStations.filter((z) => z.tierKey === 'tier1').length;
  const tier2Count = zeroStations.filter((z) => z.tierKey === 'tier2').length;
  const tier3Count = zeroStations.filter((z) => z.tierKey === 'tier3').length;
  const tier4Count = zeroStations.filter((z) => z.tierKey === 'tier4').length;

  const totalLostLitres = zeroStations.reduce((sum, z) => sum + z.lostLitres, 0);
  const totalLostRev = zeroStations.reduce((sum, z) => sum + z.lostRev, 0);

  const visibleRows = zeroStations.filter((z) => (tierFilter === 'all' ? true : z.tierKey === tierFilter));

  const handleExportCsv = () => {
    const headers = [
      'ERP Code',
      'Station Name',
      'State',
      'TM',
      'Coordinator',
      'Consecutive Zero-Sale Days',
      'Last Active Sale Date',
      'SLA Escalation Tier',
      'Root Cause Category',
      'Prior Active Burn (L/d)',
      'Est. Cumulative Lost Volume (L)',
      'Est. Cumulative Lost Revenue (Rs)',
      'Station Remark',
    ];
    const rows = zeroStations.map((z) => [
      escapeCsvCell(z.station.erp_code),
      escapeCsvCell(z.station.alds_name),
      escapeCsvCell(z.station.state),
      escapeCsvCell(z.station.tm),
      escapeCsvCell(z.station.coordinator),
      z.streak,
      escapeCsvCell(z.station.last_active_sale_date || 'None in DB'),
      escapeCsvCell(z.tierLabel),
      escapeCsvCell(z.reason),
      Math.round(z.priorBurn),
      z.lostLitres,
      z.lostRev,
      escapeCsvCell(z.station.remark || ''),
    ]);
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `GO_Gas_Chronic_Zero_Sale_SLA_${date}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 shadow-xs space-y-4 transition-colors">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <AlertOctagon className="w-4 h-4 text-rose-600 dark:text-rose-400" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Chronic Zero-Sale Streak &amp; Compliance Escalation SLA Matrix
            </h3>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30">
              {zeroStations.length} Zero-Sale • Est. Impact: {fmtQty(totalLostLitres)} L ({fmtCurrency(totalLostRev)})
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Separates 1–2 day operational hiccups from chronic multi-week shutdowns (PESO license, manpower, commercial stop) with owner escalation tiers and cumulative lost revenue.
          </p>
        </div>

        <button
          type="button"
          onClick={handleExportCsv}
          disabled={zeroStations.length === 0}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 disabled:opacity-40 text-white text-xs font-semibold transition-colors cursor-pointer shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Export SLA Matrix</span>
        </button>
      </div>

      {/* 4 SLA Escalation Tier Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <button
          type="button"
          onClick={() => setTierFilter(tierFilter === 'tier1' ? 'all' : 'tier1')}
          className={`text-left p-3 rounded-xl border transition-all cursor-pointer ${
            tierFilter === 'tier1'
              ? 'ring-2 ring-sky-500 bg-sky-50 dark:bg-sky-950/40 border-sky-300 dark:border-sky-700'
              : 'bg-slate-50 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 hover:border-sky-300'
          }`}
        >
          <span className="text-[10px] font-semibold uppercase text-sky-600 dark:text-sky-400 block">
            Tier 1 • 1–2 Days
          </span>
          <span className="text-lg font-bold font-mono text-slate-900 dark:text-white">{tier1Count} Stns</span>
          <span className="text-[10px] text-slate-500 block mt-0.5">Field / SS Operational (24h SLA)</span>
        </button>

        <button
          type="button"
          onClick={() => setTierFilter(tierFilter === 'tier2' ? 'all' : 'tier2')}
          className={`text-left p-3 rounded-xl border transition-all cursor-pointer ${
            tierFilter === 'tier2'
              ? 'ring-2 ring-amber-500 bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-700'
              : 'bg-amber-50/50 dark:bg-amber-950/20 border-amber-200 dark:border-amber-800/50 hover:border-amber-400'
          }`}
        >
          <span className="text-[10px] font-semibold uppercase text-amber-700 dark:text-amber-400 block">
            Tier 2 • 3–7 Days
          </span>
          <span className="text-lg font-bold font-mono text-amber-800 dark:text-amber-300">{tier2Count} Stns</span>
          <span className="text-[10px] text-slate-500 block mt-0.5">Territory Manager Escalation (48h)</span>
        </button>

        <button
          type="button"
          onClick={() => setTierFilter(tierFilter === 'tier3' ? 'all' : 'tier3')}
          className={`text-left p-3 rounded-xl border transition-all cursor-pointer ${
            tierFilter === 'tier3'
              ? 'ring-2 ring-orange-500 bg-orange-50 dark:bg-orange-950/40 border-orange-300 dark:border-orange-700'
              : 'bg-orange-50/50 dark:bg-orange-950/20 border-orange-200 dark:border-orange-800/50 hover:border-orange-400'
          }`}
        >
          <span className="text-[10px] font-semibold uppercase text-orange-700 dark:text-orange-400 block">
            Tier 3 • 8–14 Days
          </span>
          <span className="text-lg font-bold font-mono text-orange-800 dark:text-orange-300">{tier3Count} Stns</span>
          <span className="text-[10px] text-slate-500 block mt-0.5">Zonal / Coordinator Escalation</span>
        </button>

        <button
          type="button"
          onClick={() => setTierFilter(tierFilter === 'tier4' ? 'all' : 'tier4')}
          className={`text-left p-3 rounded-xl border transition-all cursor-pointer ${
            tierFilter === 'tier4'
              ? 'ring-2 ring-rose-500 bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-700'
              : 'bg-rose-50/60 dark:bg-rose-950/25 border-rose-200 dark:border-rose-800/60 hover:border-rose-400'
          }`}
        >
          <span className="text-[10px] font-semibold uppercase text-rose-700 dark:text-rose-400 block">
            Tier 4 • 15+ Days Chronic
          </span>
          <span className="text-lg font-bold font-mono text-rose-700 dark:text-rose-300">{tier4Count} Stns</span>
          <span className="text-[10px] text-slate-500 block mt-0.5">HO / PESO Legal / Commercial</span>
        </button>
      </div>

      {zeroStations.length === 0 ? (
        <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" />
          <span>Zero stations reported 0 L sales in the current filter selection.</span>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 max-h-80">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 uppercase text-[10px] font-semibold border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className={`px-3 ${isCompact ? 'py-2' : 'py-2.5'}`}>Streak</th>
                <th className={`px-3 ${isCompact ? 'py-2' : 'py-2.5'}`}>Station</th>
                <th className={`px-3 ${isCompact ? 'py-2' : 'py-2.5'}`}>Owner (State / TM)</th>
                <th className={`px-3 ${isCompact ? 'py-2' : 'py-2.5'}`}>SLA Escalation Tier</th>
                <th className={`px-3 ${isCompact ? 'py-2' : 'py-2.5'}`}>Root Cause &amp; Remark</th>
                <th className={`px-3 ${isCompact ? 'py-2' : 'py-2.5'} text-right`}>Prior Burn</th>
                <th className={`px-3 ${isCompact ? 'py-2' : 'py-2.5'} text-right`}>Est. Lost Vol / ₹</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
              {visibleRows.map((z) => (
                <tr
                  key={z.station.erp_code}
                  onClick={() => onSelectStation?.(z.station)}
                  className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
                >
                  <td className="px-3 py-2 font-mono whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${
                        z.tierKey === 'tier4'
                          ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-300'
                          : z.tierKey === 'tier3'
                            ? 'bg-orange-100 text-orange-800 dark:bg-orange-900/50 dark:text-orange-300'
                            : z.tierKey === 'tier2'
                              ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300'
                              : 'bg-sky-100 text-sky-800 dark:bg-sky-900/50 dark:text-sky-300'
                      }`}
                    >
                      <Clock className="w-3 h-3" />
                      <span>{z.streak}d</span>
                    </span>
                    {z.station.last_active_sale_date && (
                      <div className="text-[10px] text-slate-400 mt-0.5">Last: {z.station.last_active_sale_date}</div>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <div className="font-mono font-bold text-slate-900 dark:text-white">{z.station.erp_code}</div>
                    <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate max-w-44">{z.station.alds_name}</div>
                  </td>
                  <td className="px-3 py-2">
                    <div className="font-semibold text-slate-800 dark:text-slate-200">{z.station.state} • {z.station.tm}</div>
                    <div className="text-[10px] text-slate-500">Coord: {z.station.coordinator}</div>
                  </td>
                  <td className="px-3 py-2 font-semibold text-[11px] text-slate-700 dark:text-slate-300">
                    {z.tierLabel}
                  </td>
                  <td className="px-3 py-2">
                    <div className="font-semibold text-[11px] text-amber-700 dark:text-amber-400">{z.reason}</div>
                    {z.station.remark && (
                      <div className="text-[10px] text-slate-500 truncate max-w-52">{z.station.remark}</div>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-slate-700 dark:text-slate-300">
                    {fmtQty(Math.round(z.priorBurn))} L/d
                  </td>
                  <td className="px-3 py-2 text-right font-mono">
                    <div className="font-bold text-rose-600 dark:text-rose-400">{fmtCurrency(z.lostRev)}</div>
                    <div className="text-[10px] text-slate-500">{fmtQty(z.lostLitres)} L lost</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
