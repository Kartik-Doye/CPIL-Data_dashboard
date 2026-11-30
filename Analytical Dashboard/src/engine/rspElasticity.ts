export interface RspChangeEvent {
  date: string;
  scope: string; // 'Network' or state code e.g. 'MH'
  old_rsp: number;
  new_rsp: number;
  delta_rsp: number;
  pct_rsp_change: number;
  pre_7d_avg_qty: number;
  post_7d_avg_qty: number;
  volume_change_litres: number;
  volume_change_pct: number;
  implied_elasticity: number | null;
  litres_per_rupee_change: number | null;
}

export interface RspElasticitySummary {
  events: RspChangeEvent[];
  median_elasticity: number | null;
  avg_volume_shift_per_rupee_pct: number | null;
  latest_network_rsp: number;
  rsp_30d_delta: number;
  narrative: string;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function detectSeriesRspEvents(
  scope: string,
  series: Array<{ date: string; sale_qty: number; nominal_rsp?: number }>,
  minRateDelta = 0.35,
): RspChangeEvent[] {
  const valid = series
    .filter((pt) => pt.sale_qty > 0 && (pt.nominal_rsp || 0) > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  if (valid.length < 8) return [];
  const events: RspChangeEvent[] = [];
  let lastEventIdx = -7;

  for (let i = 3; i < valid.length - 2; i++) {
    if (i - lastEventIdx < 5) continue;
    const immediateStep = Math.abs((valid[i].nominal_rsp || 0) - (valid[i - 1].nominal_rsp || 0));
    if (immediateStep < minRateDelta * 0.5) continue;
    const prevSlice = valid.slice(Math.max(0, i - 7), i);
    const postSlice = valid.slice(i, Math.min(valid.length, i + 7));
    if (prevSlice.length < 3 || postSlice.length < 2) continue;

    const oldRsp = Number((prevSlice.reduce((s, r) => s + (r.nominal_rsp || 0), 0) / prevSlice.length).toFixed(2));
    const curRsp = Number((valid[i].nominal_rsp || 0).toFixed(2));
    const postRsp = Number((postSlice.reduce((s, r) => s + (r.nominal_rsp || 0), 0) / postSlice.length).toFixed(2));
    const deltaRsp = Number((postRsp - oldRsp).toFixed(2));

    // Require a sustained step-change in RSP of at least minRateDelta (₹0.35/L)
    if (Math.abs(deltaRsp) < minRateDelta || Math.abs(curRsp - oldRsp) < minRateDelta * 0.7) {
      continue;
    }

    const preAvgQty = prevSlice.reduce((s, r) => s + r.sale_qty, 0) / prevSlice.length;
    const postAvgQty = postSlice.reduce((s, r) => s + r.sale_qty, 0) / postSlice.length;
    if (preAvgQty <= 0 || oldRsp <= 0) continue;

    const pctRspChange = Number(((deltaRsp / oldRsp) * 100).toFixed(2));
    const volChangeLitres = Number((postAvgQty - preAvgQty).toFixed(2));
    const volChangePct = Number(((volChangeLitres / preAvgQty) * 100).toFixed(2));
    const rawElasticity = Math.abs(pctRspChange) >= 0.4 ? Number((volChangePct / pctRspChange).toFixed(2)) : null;
    const clampedElasticity =
      rawElasticity !== null && Number.isFinite(rawElasticity) && Math.abs(rawElasticity) <= 15
        ? rawElasticity
        : null;
    const litresPerRupee = Math.abs(deltaRsp) >= 0.25 ? Number((volChangeLitres / deltaRsp).toFixed(1)) : null;

    events.push({
      date: valid[i].date,
      scope,
      old_rsp: oldRsp,
      new_rsp: postRsp,
      delta_rsp: deltaRsp,
      pct_rsp_change: pctRspChange,
      pre_7d_avg_qty: Math.round(preAvgQty),
      post_7d_avg_qty: Math.round(postAvgQty),
      volume_change_litres: Math.round(volChangeLitres),
      volume_change_pct: volChangePct,
      implied_elasticity: clampedElasticity,
      litres_per_rupee_change: litresPerRupee,
    });
    lastEventIdx = i;
  }

  return events;
}

export function analyzeRspElasticity(
  networkHistory: Array<{ date: string; sale_qty: number; nominal_rsp?: number; effective_rsp?: number }>,
  stateHistory: Array<{ state: string; date: string; sale_qty: number; nominal_rsp?: number }> = [],
): RspElasticitySummary {
  const normalizedNet = networkHistory.map((h) => ({
    date: h.date,
    sale_qty: h.sale_qty,
    nominal_rsp: h.nominal_rsp || h.effective_rsp || 0,
  }));

  const netEvents = detectSeriesRspEvents('Network', normalizedNet, 0.35);

  const byState = new Map<string, Array<{ date: string; sale_qty: number; nominal_rsp?: number }>>();
  for (const row of stateHistory) {
    if (!row.state) continue;
    const list = byState.get(row.state) ?? [];
    list.push(row);
    byState.set(row.state, list);
  }

  const stateEvents: RspChangeEvent[] = [];
  for (const [st, rows] of byState.entries()) {
    stateEvents.push(...detectSeriesRspEvents(st, rows, 0.5));
  }

  const allEvents = [...netEvents, ...stateEvents]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 12);

  const validElasticities = allEvents
    .map((e) => e.implied_elasticity)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const medElasticity = median(validElasticities);

  const perRupeePctList = allEvents
    .filter((e) => Math.abs(e.delta_rsp) >= 0.35)
    .map((e) => e.volume_change_pct / e.delta_rsp);
  const avgPctPerRupee = median(perRupeePctList);

  const recentPriced = normalizedNet.filter((r) => r.nominal_rsp > 0);
  const latestRsp = recentPriced.at(-1)?.nominal_rsp ?? 0;
  const rsp30dAgo = recentPriced.at(-Math.min(30, recentPriced.length))?.nominal_rsp ?? latestRsp;
  const rsp30dDelta = Number((latestRsp - rsp30dAgo).toFixed(2));

  const narrative =
    allEvents.length === 0
      ? `Retail RSP held steady around ₹${latestRsp.toFixed(2)}/L across recent history (30d shift: ${rsp30dDelta >= 0 ? '+' : ''}₹${rsp30dDelta.toFixed(2)}/L); no major rate-step shocks detected.`
      : `Detected ${allEvents.length} RSP rate-change event(s) (30d net shift: ${rsp30dDelta >= 0 ? '+' : ''}₹${rsp30dDelta.toFixed(2)}/L). ${
          medElasticity !== null
            ? `Median observed price elasticity is ${medElasticity.toFixed(2)} (${avgPctPerRupee !== null ? `${avgPctPerRupee >= 0 ? '+' : ''}${avgPctPerRupee.toFixed(1)}% volume per ₹1/L change` : 'incorporated into forecast features'}).`
            : 'Rate shifts are fed directly into forecast regression features.'
        }`;

  return {
    events: allEvents,
    median_elasticity: medElasticity !== null ? Number(medElasticity.toFixed(2)) : null,
    avg_volume_shift_per_rupee_pct: avgPctPerRupee !== null ? Number(avgPctPerRupee.toFixed(2)) : null,
    latest_network_rsp: Number(latestRsp.toFixed(2)),
    rsp_30d_delta: rsp30dDelta,
    narrative,
  };
}
