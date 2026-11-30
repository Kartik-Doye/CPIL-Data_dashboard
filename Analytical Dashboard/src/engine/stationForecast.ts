export interface StationDayForecastPoint {
  date: string;
  day_short: string;
  is_weekend: boolean;
  predicted_burn: number;
  opening_dip: number;
  ending_dip: number;
}

export interface StationDryOutForecast {
  smart_days_left: number;
  expected_dryout_date: string | null;
  expected_dryout_shift:
    | 'Immediate (Empty)'
    | 'Morning Shift (06:00–14:00)'
    | 'Afternoon/Evening Shift (14:00–22:00)'
    | 'Night Shift (22:00–06:00)'
    | '>14 Days Cover';
  expected_dryout_label: string;
  forecast_7d: StationDayForecastPoint[];
}

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Computes empirical day-of-week demand multipliers (0=Sun..6=Sat) from historical network series.
 */
export function computeNetworkDowMultipliers(
  historySeries: Array<{ date: string; sale_qty: number }>,
): Record<number, number> {
  const valid = historySeries.filter((r) => r.sale_qty > 0);
  if (valid.length < 7) {
    return { 0: 0.85, 1: 1.04, 2: 1.04, 3: 1.03, 4: 1.04, 5: 1.05, 6: 0.95 };
  }
  const overallMean = valid.reduce((s, r) => s + r.sale_qty, 0) / valid.length;
  const byDow: Record<number, number[]> = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
  for (const row of valid) {
    const dow = new Date(`${row.date}T00:00:00Z`).getUTCDay();
    if (byDow[dow]) byDow[dow].push(row.sale_qty);
  }
  const result: Record<number, number> = {};
  for (let d = 0; d <= 6; d++) {
    const arr = byDow[d];
    if (arr.length > 0 && overallMean > 0) {
      const avg = arr.reduce((s, v) => s + v, 0) / arr.length;
      result[d] = Math.max(0.65, Math.min(1.3, avg / overallMean));
    } else {
      result[d] = d === 0 ? 0.86 : d === 6 ? 0.94 : 1.03;
    }
  }
  return result;
}

/**
 * Generates a weekday-aware 7-day station burn forecast and predicts exact dry-out date & operating shift.
 * Shift share weights reflect urban AutoLPG dispensing cadence:
 *  - Morning Shift (06:00–14:00): 38% of daily volume
 *  - Afternoon/Evening Shift (14:00–22:00): 47% of daily volume (cumulative 85%)
 *  - Night Shift (22:00–06:00): 15% of daily volume (cumulative 100%)
 */
export function predictStation7dAndDryOut(
  anchorDate: string,
  closingDipLtr: number,
  baselineDailyBurnLtr: number,
  recentSales: Array<{ date: string; sale_qty: number }> = [],
  networkDowMultipliers?: Record<number, number>,
): StationDryOutForecast {
  const safeDip = Math.max(0, closingDipLtr || 0);
  const activeRecent = recentSales.filter((r) => r.sale_qty > 0);
  const baseBurn = Math.max(0, baselineDailyBurnLtr || 0);

  if (baseBurn <= 0) {
    return {
      smart_days_left: 99,
      expected_dryout_date: null,
      expected_dryout_shift: '>14 Days Cover',
      expected_dryout_label: '>14d Cover',
      forecast_7d: [],
    };
  }

  // Station-specific weekday vs weekend adjustment blended with network DOW multipliers
  const netMult = networkDowMultipliers || { 0: 0.86, 1: 1.03, 2: 1.03, 3: 1.03, 4: 1.03, 5: 1.05, 6: 0.94 };
  const stWeekday = activeRecent.filter((r) => {
    const d = new Date(`${r.date}T00:00:00Z`).getUTCDay();
    return d >= 1 && d <= 5;
  });
  const stWeekend = activeRecent.filter((r) => {
    const d = new Date(`${r.date}T00:00:00Z`).getUTCDay();
    return d === 0 || d === 6;
  });
  const stMean = activeRecent.length > 0
    ? activeRecent.reduce((s, r) => s + r.sale_qty, 0) / activeRecent.length
    : baseBurn;

  const getDayBurn = (dow: number): number => {
    const isWknd = dow === 0 || dow === 6;
    let stMult = netMult[dow] ?? 1;
    if (isWknd && stWeekend.length >= 1 && stMean > 0) {
      const wkndAvg = stWeekend.reduce((s, r) => s + r.sale_qty, 0) / stWeekend.length;
      const rawRatio = Math.max(0.55, Math.min(1.35, wkndAvg / stMean));
      stMult = rawRatio * 0.6 + (netMult[dow] ?? 0.9) * 0.4;
    } else if (!isWknd && stWeekday.length >= 2 && stMean > 0) {
      const wkdayAvg = stWeekday.reduce((s, r) => s + r.sale_qty, 0) / stWeekday.length;
      const rawRatio = Math.max(0.7, Math.min(1.35, wkdayAvg / stMean));
      stMult = rawRatio * 0.6 + (netMult[dow] ?? 1.03) * 0.4;
    }
    return Math.max(1, Math.round(baseBurn * stMult));
  };

  if (safeDip <= 0) {
    const anchorMs = Date.parse(`${anchorDate}T00:00:00Z`);
    const forecast7d: StationDayForecastPoint[] = [];
    if (Number.isFinite(anchorMs)) {
      for (let step = 1; step <= 7; step++) {
        const dt = new Date(anchorMs + step * 86400000);
        const dow = dt.getUTCDay();
        forecast7d.push({
          date: dt.toISOString().slice(0, 10),
          day_short: WEEKDAY_SHORT[dow],
          is_weekend: dow === 0 || dow === 6,
          predicted_burn: getDayBurn(dow),
          opening_dip: 0,
          ending_dip: 0,
        });
      }
    }
    return {
      smart_days_left: 0,
      expected_dryout_date: anchorDate,
      expected_dryout_shift: 'Immediate (Empty)',
      expected_dryout_label: 'Empty Now (0 L Dip)',
      forecast_7d: forecast7d,
    };
  }

  const anchorMs = Date.parse(`${anchorDate}T00:00:00Z`);
  if (!Number.isFinite(anchorMs)) {
    return {
      smart_days_left: Number((safeDip / baseBurn).toFixed(1)),
      expected_dryout_date: null,
      expected_dryout_shift: '>14 Days Cover',
      expected_dryout_label: `${(safeDip / baseBurn).toFixed(1)}d Cover`,
      forecast_7d: [],
    };
  }

  let remainingStock = safeDip;
  let smartDaysAccum = 0;
  let dryoutDate: string | null = null;
  let dryoutShift: StationDryOutForecast['expected_dryout_shift'] = '>14 Days Cover';
  let dryoutShortDay = '';
  const forecast7d: StationDayForecastPoint[] = [];

  for (let step = 1; step <= 14; step++) {
    const dt = new Date(anchorMs + step * 86400000);
    const iso = dt.toISOString().slice(0, 10);
    const dow = dt.getUTCDay();
    const dayBurn = getDayBurn(dow);
    const opening = remainingStock;

    if (!dryoutDate) {
      if (remainingStock <= dayBurn) {
        const fractionOfDay = remainingStock / dayBurn;
        smartDaysAccum += fractionOfDay;
        dryoutDate = iso;
        dryoutShortDay = `${WEEKDAY_SHORT[dow]} ${dt.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' })}`;
        if (fractionOfDay <= 0.38) {
          dryoutShift = 'Morning Shift (06:00–14:00)';
        } else if (fractionOfDay <= 0.85) {
          dryoutShift = 'Afternoon/Evening Shift (14:00–22:00)';
        } else {
          dryoutShift = 'Night Shift (22:00–06:00)';
        }
        remainingStock = 0;
      } else {
        smartDaysAccum += 1;
        remainingStock -= dayBurn;
      }
    }

    if (step <= 7) {
      forecast7d.push({
        date: iso,
        day_short: WEEKDAY_SHORT[dow],
        is_weekend: dow === 0 || dow === 6,
        predicted_burn: dayBurn,
        opening_dip: Math.round(opening),
        ending_dip: Math.round(remainingStock),
      });
    }
  }

  if (!dryoutDate) {
    // Remaining beyond 14 days
    smartDaysAccum = 14 + remainingStock / baseBurn;
    return {
      smart_days_left: Number(smartDaysAccum.toFixed(1)),
      expected_dryout_date: null,
      expected_dryout_shift: '>14 Days Cover',
      expected_dryout_label: '>14d Safe Cover',
      forecast_7d: forecast7d,
    };
  }

  const shortShift =
    dryoutShift === 'Morning Shift (06:00–14:00)'
      ? 'Morning'
      : dryoutShift === 'Afternoon/Evening Shift (14:00–22:00)'
        ? 'Afternoon/Eve'
        : 'Night';

  return {
    smart_days_left: Number(smartDaysAccum.toFixed(1)),
    expected_dryout_date: dryoutDate,
    expected_dryout_shift: dryoutShift,
    expected_dryout_label: `${dryoutShortDay} • ${shortShift}`,
    forecast_7d: forecast7d,
  };
}
