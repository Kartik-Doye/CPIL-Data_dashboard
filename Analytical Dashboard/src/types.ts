export interface StationRecord {
  id: string;
  erp_code: string; // Cost Code (e.g., AY046)
  alds_name: string;
  type: string; // LOCO, JODO, DODO, JOCO, COCO
  coordinator: string;
  state: string; // Consolidating MS -> MH, AP -> TG
  raw_state?: string;
  tm: string; // Territory Manager
  tank_cap: string;
  sale_qty: number;
  collection: number;
  new_rate: number; // RSP
  other: number;
  diff: number;
  erp_rate: number;
  ret_test_cal: number;
  free_sale_litres: number;
  free_sale_rupees: number;
  free_sale?: number;
  sale_amount?: number;
  scheme: number;
  paytm: number;
  net_cash_collection: number;
  closing_dip_in_ltr: number;
  closing_dip?: number;
  remark: string;
  remarks?: string;
  net_total_collection: number;
  effective_rsp: number;
  actual_rsp?: number;
  discount?: number;
  collection_check: number;
  scheme_as_per_ho: number;
  free_sale_pct: number;
  sale_date: string;
  district?: string;
  city?: string;
  latitude?: number;
  longitude?: number;
  days_left: number;
  rolling_7d_burn?: number;
  prev_day_sale_qty?: number | null;
  dod_delta_qty?: number | null;
  dod_delta_pct?: number | null;
  trend_slope: number;
  status_band: 'Achieved' | 'On track' | 'At risk' | 'Behind';
  recent_7d_sales?: Array<{ date: string; sale_qty: number }>;
  daily_target?: number;
  monthly_target?: number;
  target_achievement_pct?: number;
  target_variance_qty?: number;
  ss_name?: string;
  historical_months?: Array<{ monthLabel: string; totalAch: number; avgDailyAch: number }>;
  starting_month_label?: string;
  starting_month_avg_daily?: number;
  latest_month_label?: string;
  latest_month_avg_daily?: number;
  three_month_avg_daily?: number;
  three_month_change_litres?: number;
  three_month_change_pct?: number;
  target_vs_starting_month_pct?: number;
  is_consecutive_3m_decline?: boolean;
  digital_pct?: number;
  cash_pct?: number;
  mtd_sale_qty?: number;
  mtd_reporting_days?: number;
  mtd_pro_rata_target?: number;
  mtd_achievement_pct?: number;
  monthly_target_achieved_pct?: number;
  required_asking_rate_l_per_day?: number;
  projected_eom_sale_qty?: number;
  projected_eom_achievement_pct?: number;
  prior_7d_digital_pct?: number;
  cash_spike_pct?: number;
  smart_days_left?: number;
  expected_dryout_date?: string | null;
  expected_dryout_shift?: string;
  expected_dryout_label?: string;
  installed_tank_capacity_ltr?: number | null;
  available_ullage_ltr?: number | null;
  zero_sale_streak_days?: number;
  last_active_sale_date?: string | null;
  prior_active_burn_lpd?: number;
  zero_sale_sla_tier?: string;
  estimated_lost_litres?: number;
  estimated_lost_revenue_rs?: number;
}

export interface StateSummary {
  state: string;
  stations: number;
  total_sale_qty: number;
  total_collection: number;
  avg_sale_per_station: number;
  effective_rsp: number;
  nominal_rsp: number;
  collection_gap_per_l: number;
  zero_sale_count: number;
  free_sale_litres: number;
  revenue_at_risk: number;
}

export interface TMSummary {
  tm: string;
  coordinator: string;
  stations: number;
  total_sale_qty: number;
  total_collection: number;
  avg_daily_sale: number;
  zero_sale_count: number;
  efficiency_pct: number;
  daily_target?: number;
  monthly_target?: number;
  target_variance_qty?: number;
  stations_met_target?: number;
  historical_months?: Array<{ monthLabel: string; totalAch: number; avgDailyAch: number }>;
  starting_month_label?: string;
  starting_month_avg_daily?: number;
  latest_month_label?: string;
  latest_month_avg_daily?: number;
  three_month_avg_daily?: number;
  three_month_change_litres?: number;
  three_month_change_pct?: number;
  target_vs_starting_month_pct?: number;
  is_consecutive_3m_decline?: boolean;
  total_paytm?: number;
  total_cash?: number;
  digital_pct?: number;
  cash_pct?: number;
  mtd_sale_qty?: number;
  mtd_pro_rata_target?: number;
  mtd_achievement_pct?: number;
  monthly_target_achieved_pct?: number;
  required_asking_rate_l_per_day?: number;
  projected_eom_sale_qty?: number;
  projected_eom_achievement_pct?: number;
}

export interface TypeSummary {
  type: string;
  stations: number;
  total_sale_qty: number;
  total_collection: number;
  avg_sale_per_station: number;
  share_pct: number;
}

export interface ForecastDay {
  date: string;
  day_name: string;
  predicted_qty: number;
  lower_bound: number;
  upper_bound: number;
  linear_pred: number;
  holt_winters_pred: number;
}

export interface ForecastPoint {
  date: string;
  day_name: string;
  weekday: string;
  weekday_short: string;
  predicted: number; // Ensemble / P50
  predicted_qty: number;
  p10: number; // Downside floor (90% exceedance)
  p50: number; // Expected median
  p90: number; // Peak procurement buffer
  linear: number;
  linear_pred: number;
  holt_winters: number;
  holt_winters_pred: number;
  gradient_boosting_pred: number;
  naive_last_week: number;
  same_weekday_avg: number;
  ensemble: number;
  lower_bound: number;
  upper_bound: number;
  is_weekend: boolean;
  is_today: boolean;
  days_from_now: number;
  raw_ensemble?: number;
  adaptive_adjustment_litres?: number;
  festival_name?: string;
  festival_impact?: 'Dip' | 'Surge' | 'Uncertain';
  festival_adjustment_litres?: number;
  festival_note?: string;
  station_status_adjustment_litres?: number;
}

export interface ForecastResult {
  horizon_days: number;
  predicted_total_7d: number;
  mape_ensemble: number | null;
  mape_linear: number | null;
  mape_holt_winters: number | null;
  mape_naive: number | null;
  backtest_days?: number;
  backtest_diagnostics?: {
    first_scored_date: string | null;
    last_scored_date: string | null;
    ensemble_wape: number | null;
    ensemble_bias: number | null;
    naive_last_week_wape: number | null;
    same_weekday_3wk_wape: number | null;
    model_wape: Record<string, number | null>;
  };
  gradient_boosting_active?: boolean;
  learning_status?: string;
  forecast: ForecastPoint[];
  insufficient?: boolean;
  days_available?: number;
  dates?: string[];
  historical_actuals?: number[];
  models_metrics?: Record<string, { mape: number | null; rmse: number | null }>;
  weights?: Record<string, number>;
  insights?: string[];
  reasons?: string[];
  recent_forecast_outcomes?: Array<{
    date: string;
    day_name?: string;
    predicted: number;
    actual: number;
    difference: number;
    difference_pct: number;
    predicted_linear?: number;
    predicted_holt_winters?: number;
    predicted_naive?: number;
    predicted_weekday?: number;
    closest_model: string;
    closest_model_prediction: number;
    reason: string;
    adaptive_correction_litres?: number;
    source?: 'saved_feedback' | 'walk_forward';
    explanation: string;
  }>;
  adaptive_learning?: {
    window_days: number;
    mean_abs_diff_litres: number;
    mean_abs_diff_pct: number;
    net_signed_diff_litres: number;
    net_signed_diff_pct: number;
    ewma_bias_pct: number;
    next_day_adjustment_litres: number;
    best_recent_model: string;
    saturday_dip_pct?: number;
    sunday_dip_pct?: number;
  };
  weekly_accuracy?: Array<{
    week_label: string;
    start_date: string;
    end_date: string;
    scored_days: number;
    actual_litres: number;
    predicted_litres: number;
    wape_pct: number;
    accuracy_pct: number;
    bias_pct: number;
  }>;
  operational_adjustment?: {
    maintenance_stations: number;
    open_stockout_stations: number;
    dispatched_recovery_stations: number;
    day1_adjustment_litres: number;
    summary: string;
  };
  holiday_calendar_meta?: {
    source_file: string;
    total_holidays: number;
    years_covered: number[];
    updated_at: string;
  };
  data_quality?: {
    outages_imputed: number;
    gaps_filled: number;
    anomalies_detected: number;
    has_db_history: boolean;
  };
}

export interface DailyHistoricalPoint {
  date: string;
  day_name: string;
  sale_qty: number;
  collection: number;
  effective_rsp: number;
  active_stations: number;
  zero_sale_count: number;
  paytm_collection?: number;
  cash_collection?: number;
  digital_pct?: number;
  cash_pct?: number;
  nominal_rsp?: number;
}

export interface StockoutRiskStation {
  code: string;
  name: string;
  state: string;
  stock_ltr: number;
  daily_burn_ltr: number;
  days_left: number;
  remark: string;
}

export interface DecliningStation {
  code: string;
  name: string;
  state: string;
  drop_pct: number;
  drop_litres: number;
  current_sale: number;
  average_daily_sale?: number;
}

export interface DatabaseDiagnostics {
  connected: boolean;
  engine?: 'external';
  connection_string: string;
  host: string;
  port: number;
  database: string;
  user: string;
  active_source: 'PostgreSQL';
  total_rows?: number;
  min_date?: string;
  max_date?: string;
  distinct_days?: number;
  distinct_stations?: number;
  total_volume?: number;
  latest_date?: string;
  latest_date_stations?: number;
  latest_date_sale_qty?: number;
  latest_date_collection?: number;
  sample_records?: Array<{
    erp_code: string;
    alds_name: string;
    state: string;
    sale_qty: number;
    collection: number;
    closing_dip_in_ltr: number;
    sale_date: string;
  }>;
  error?: string | null;
  external_connection_error?: string | null;
  server_timestamp: string;
  discrepancy_analysis?: {
    has_discrepancy: boolean;
    reason?: string;
    ui_date: string;
    db_date?: string;
    ui_station_count: number;
    db_station_count?: number;
    ui_volume: number;
    db_volume?: number;
  };
}

export interface StateForecast {
  state: string;
  days_available: number;
  insufficient: boolean;
  predicted_total_7d: number;
  mape_ensemble: number | null;
  backtest_days: number;
  forecast: Array<Pick<ForecastPoint, 'date' | 'day_name' | 'predicted_qty' | 'lower_bound' | 'upper_bound'>>;
}

export interface StationMonthlySales {
  erp_code: string;
  month: string;
  sale_qty: number;
  reporting_days: number;
}

export interface ExecutiveTelemetry {
  date: string;
  available_dates?: string[];
  previous_date?: string | null;
  previous_date_sale_qty?: number | null;
  previous_date_collection?: number | null;
  dod_sale_change_pct?: number | null;
  is_live: boolean;
  source_file: string;
  stations_total: number;
  stations_with_sale: number;
  zero_sale_count: number;
  total_sale_qty: number;
  total_collection: number;
  average_rsp: number;
  effective_rsp: number;
  collection_gap_per_l: number;
  total_free_sale_litres: number;
  total_free_sale_rupees: number;
  total_paytm_collection: number;
  total_cash_collection: number;
  health_score: number;
  stockout_risk_stations: StockoutRiskStation[];
  zero_sale_stations: StationRecord[];
  top_declining_stations: DecliningStation[];
  top_performing_stations: StationRecord[];
  bottom_performing_stations: StationRecord[];
  forecast: ForecastResult;
  state_forecasts?: StateForecast[];
  history_30d: DailyHistoricalPoint[];
  recent_7d_dates?: string[];
  station_monthly_sales?: StationMonthlySales[];
  states_summary: StateSummary[];
  tm_summary: TMSummary[];
  type_summary: TypeSummary[];
  all_stations: StationRecord[];
  db_diagnostics?: DatabaseDiagnostics;
  data_freshness?: {
    latest_db_date: string;
    current_ist_date: string;
    expected_operating_date: string;
    lag_days: number;
    is_stale: boolean;
    status_label: string;
  };
  rsp_elasticity?: {
    events: Array<{
      date: string;
      scope: string;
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
    }>;
    median_elasticity: number | null;
    avg_volume_shift_per_rupee_pct: number | null;
    latest_network_rsp: number;
    rsp_30d_delta: number;
    narrative: string;
  };
  weekly_digest?: {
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
  };
  tm_target_meta?: {
    source_file: string;
    period_label: string;
    monthly_target_label?: string;
    historical_month_labels?: string[];
    updated_at: string;
    station_count: number;
    tm_count: number;
    total_network_daily_target: number;
    total_network_monthly_target?: number;
    tm_total_targets: Record<string, number>;
    tm_avg_targets: Record<string, number>;
    station_targets: Record<string, number>;
  };
}

export interface WhatIfInput {
  free_sale_reduction_pct: number;
  reopened_zero_sale_stations: number;
  collection_efficiency_gain_pct: number;
  market_demand_growth_pct: number;
}

export interface WhatIfOutput {
  baseline_sale_litres: number;
  projected_sale_litres: number;
  delta_sale_litres: number;
  baseline_collection_rs: number;
  projected_collection_rs: number;
  delta_collection_rs: number;
  free_sale_savings_rs: number;
  zero_sale_revenue_gain_rs: number;
  efficiency_recovery_rs: number;
  demand_gain_rs: number;
}

export interface DayAggregate {
  sale_date: string;
  total_qty: number;
  total_amount: number;
  total_collection: number;
  active_stations: number;
  avg_rsp: number;
  free_sale_total: number;
  stockout_stations: number;
}

export interface StateAggregate {
  state: string;
  station_count: number;
  total_qty: number;
  total_amount: number;
  total_collection: number;
  avg_daily_qty: number;
  volume_share_pct: number;
  active_ratio: number;
}

export interface TMAggregate {
  tm: string;
  state: string;
  station_count: number;
  total_qty: number;
  target_qty: number;
  achievement_pct: number;
  pacing_status: 'Ahead' | 'On Track' | 'At Risk' | 'Behind';
}

export interface CoordinatorAggregate {
  coordinator: string;
  station_count: number;
  total_qty: number;
  total_collection: number;
  avg_collection_pct: number;
}

export interface OperatingModelAggregate {
  type: string;
  station_count: number;
  total_qty: number;
  total_amount: number;
  avg_rsp: number;
  free_sale_pct: number;
  margin_per_litre: number;
}

export interface OutlierStation {
  erp_code: string;
  alds_name: string;
  state: string;
  sale_qty: number;
  lower_fence: number;
  upper_fence: number;
  status: 'Extreme High' | 'Severe Low' | 'Zero Sale';
  deviation_litres: number;
}

export interface DistributionStats {
  mean: number;
  median: number;
  std_dev: number;
  skewness: number;
  kurtosis: number;
  min: number;
  max: number;
  q1: number;
  q3: number;
  iqr: number;
  gini_coefficient: number;
}

export interface SimulationParams {
  free_sale_reduction_pct: number;
  zero_sale_recovery_pct: number;
  efficiency_improvement_pct: number;
  demand_growth_pct: number;
}

export interface SimulationResult {
  baseline_qty: number;
  baseline_revenue: number;
  simulated_qty: number;
  simulated_revenue: number;
  qty_gain: number;
  revenue_gain: number;
  breakdown: {
    free_sale_savings: number;
    zero_sale_gain: number;
    efficiency_gain: number;
    growth_gain: number;
  };
}
