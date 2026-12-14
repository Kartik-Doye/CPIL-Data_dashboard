import React, { useState, useEffect, useMemo, useRef, Suspense, lazy } from 'react';
import { Navbar } from './components/Navbar';
import { Navigation, ReportTab } from './components/Navigation';
import { FilterBar, FilterState } from './components/FilterBar';
import { MasterDashboard } from './components/MasterDashboard';
import { DailyBriefing } from './components/DailyBriefing';
import { StateAnalysis } from './components/StateAnalysis';
import { StationDirectory } from './components/StationDirectory';
import { StationTypeAnalysis } from './components/StationTypeAnalysis';
import { StationHeatmap } from './components/StationHeatmap';
import { AdHocExplorer } from './components/AdHocExplorer';
import { ReportsSideDrawer } from './components/ReportsSideDrawer';
import { RSPDisparityReport } from './components/RSPDisparityReport';
import { FreeSaleLeakageAudit } from './components/FreeSaleLeakageAudit';
import { TMLeaderboard } from './components/TMLeaderboard';
import { CustomerChurnPredictor } from './components/CustomerChurnPredictor';
import { AccountabilityBanner } from './components/AccountabilityBanner';
import { MorningStoriesCarousel } from './components/MorningStoriesCarousel';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginScreen } from './components/LoginScreen';
import { ChangePasswordModal } from './components/ChangePasswordModal';
import { UserManagementModal } from './components/UserManagementModal';
import { FrontendAuthUser, onApiUnauthorized, setApiCsrfToken } from './lib/apiClient';
import { ExecutiveTelemetry, StationRecord, DatabaseDiagnostics, DailyHistoricalPoint } from './types';
import { getStatePeriodView, getTMPeriodView, getTypePeriodView } from './engine/analyticsViews';
import { Loader2, Database, RefreshCw, AlertTriangle, Upload } from 'lucide-react';
import productConfig from '../../product-config.json';

const VALID_REPORT_TABS = new Set<ReportTab>([
  'master',
  'ai_advisor',
  'briefing',
  'dispatch',
  'period_compare',
  'forecast',
  'whatif',
  'analysis',
  'rsp',
  'free_sale_leakage',
  'churn_ai',
  'states',
  'stations',
  'team',
  'types',
  'heatmap',
  'targets',
  'adhoc',
  'all_reports',
]);

function readUrlRouteState(): { tab: ReportTab; date: string; station: string } {
  if (typeof window === 'undefined') return { tab: 'master', date: '', station: '' };
  const params = new URLSearchParams(window.location.search);
  const rawTab = params.get('tab') as ReportTab | null;
  const rawDate = params.get('date') || '';
  const rawStation = params.get('station') || '';
  return {
    tab: rawTab && VALID_REPORT_TABS.has(rawTab) ? rawTab : 'master',
    date: /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : '',
    station: rawStation.trim().toUpperCase(),
  };
}

const AIMLForecast = lazy(() => import('./components/AIMLForecast').then((m) => ({ default: m.AIMLForecast })));
const AIRecommendationsReport = lazy(() => import('./components/AIRecommendationsReport').then((m) => ({ default: m.AIRecommendationsReport })));
const WhatIfSimulator = lazy(() => import('./components/WhatIfSimulator').then((m) => ({ default: m.WhatIfSimulator })));
const DataAnalysisSuite = lazy(() => import('./components/DataAnalysisSuite').then((m) => ({ default: m.DataAnalysisSuite })));
const TargetTracker = lazy(() => import('./components/TargetTracker').then((m) => ({ default: m.TargetTracker })));
const AllReportsDirectory = lazy(() => import('./components/AllReportsDirectory').then((m) => ({ default: m.AllReportsDirectory })));
const TankerDispatchReport = lazy(() => import('./components/TankerDispatchReport').then((m) => ({ default: m.TankerDispatchReport })));
const PeriodComparisonSuite = lazy(() => import('./components/PeriodComparisonSuite').then((m) => ({ default: m.PeriodComparisonSuite })));
const DatabaseInspectorModal = lazy(() => import('./components/DatabaseInspectorModal').then((m) => ({ default: m.DatabaseInspectorModal })));
const WhatsAppModal = lazy(() => import('./components/WhatsAppModal').then((m) => ({ default: m.WhatsAppModal })));
const SalesUploadModal = lazy(() => import('./components/SalesUploadModal').then((m) => ({ default: m.SalesUploadModal })));
const Station360Drawer = lazy(() => import('./components/Station360Drawer').then((m) => ({ default: m.Station360Drawer })));

export function App() {
  const initialRoute = useMemo(() => readUrlRouteState(), []);
  const pendingStationCodeRef = useRef<string>(initialRoute.station);
  const isApplyingPopStateRef = useRef(false);

  const [authChecking, setAuthChecking] = useState(true);
  const [authUser, setAuthUser] = useState<FrontendAuthUser | null>(null);
  const [dbAuthMigrated, setDbAuthMigrated] = useState(true);
  const [isUserMgmtOpen, setIsUserMgmtOpen] = useState(false);
  const [isChangePasswordOpen, setIsChangePasswordOpen] = useState(false);

  const [data, setData] = useState<ExecutiveTelemetry | null>(null);
  const [dbDiagnostics, setDbDiagnostics] = useState<DatabaseDiagnostics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ReportTab>(initialRoute.tab);
  const [isDbInspectorOpen, setIsDbInspectorOpen] = useState(false);
  const [isWhatsAppOpen, setIsWhatsAppOpen] = useState(false);
  const [isSalesUploadOpen, setIsSalesUploadOpen] = useState(false);
  const [selectedStationFor360, setSelectedStationFor360] = useState<StationRecord | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [isCompact, setIsCompact] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string>(initialRoute.date);
  const [chartHistoryRange, setChartHistoryRange] = useState<'30d' | 'all'>('30d');
  const fetchDataRequestIdRef = useRef(0);

  useEffect(() => {
    const unsubscribe = onApiUnauthorized(() => {
      setAuthUser(null);
      setData(null);
      setLoading(false);
    });
    let active = true;
    fetch('/api/auth/session')
      .then((res) => res.json())
      .then((payload) => {
        if (!active) return;
        setDbAuthMigrated(Boolean(payload?.dbAuthMigrated ?? true));
        if (payload?.authenticated && payload?.user) {
          setApiCsrfToken(payload.csrfToken || null);
          setAuthUser(payload.user as FrontendAuthUser);
        } else {
          setApiCsrfToken(null);
          setAuthUser(null);
        }
      })
      .catch(() => {
        if (!active) return;
        setApiCsrfToken(null);
        setAuthUser(null);
      })
      .finally(() => {
        if (active) setAuthChecking(false);
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore logout network error
    }
    setApiCsrfToken(null);
    setAuthUser(null);
    setData(null);
    setIsUserMgmtOpen(false);
    setIsChangePasswordOpen(false);
    setIsDbInspectorOpen(false);
    setIsWhatsAppOpen(false);
    setIsSalesUploadOpen(false);
  };

  // Sync theme with document element
  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [theme]);

  const toggleTheme = () => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  const toggleCompact = () => setIsCompact((prev) => !prev);

  const [filters, setFilters] = useState<FilterState>({
    state: 'ALL',
    type: 'ALL',
    tm: 'ALL',
    coordinator: 'ALL',
    search: '',
  });

  /**
   * Fetches /api/telemetry for the signed-in user role and selected operating date.
   */
  const fetchData = async (
    forceRefresh = false,
    retryCount = 0,
    targetDate = selectedDate,
    requestId?: number,
  ) => {
    const activeRequestId = requestId ?? ++fetchDataRequestIdRef.current;
    if (activeRequestId !== fetchDataRequestIdRef.current) return;
    setLoading(true);
    setError(null);
    let shouldRetry = false;
    try {
      const params = new URLSearchParams();
      if (forceRefresh) params.set('refresh', 'true');
      if (targetDate) params.set('date', targetDate);
      const qs = params.toString();
      const url = `/api/telemetry${qs ? `?${qs}` : ''}`;
      const res = await fetch(url);
      
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json.error || `Server error (HTTP ${res.status})`);
        }
        if (activeRequestId !== fetchDataRequestIdRef.current) return;
        if (json.db_diagnostics) {
          setDbDiagnostics(json.db_diagnostics);
        }
        setData(json);
        if (targetDate && json.date !== targetDate) {
          setSelectedDate(json.date);
        }

        if (forceRefresh) {
          if (json.db_diagnostics?.connected && json.db_diagnostics.engine === 'external') {
            showToast('Database connection and query audit re-verified successfully!');
          } else if (authUser?.role === 'ADMIN') {
            showToast('External PostgreSQL is unavailable. Dashboard data is not being served.');
          } else {
            showToast('Telemetry refreshed.');
          }
        }
        return;
      }

      // If response is HTML (e.g. cloud container startup splash screen or Vite building)
      const text = await res.text();
      const isStartupScreen = text.includes('Starting Server...') || text.includes('<!doctype html') || text.includes('<title>');
      
      if (isStartupScreen && retryCount < productConfig.ui.startupMaxRetries) {
        shouldRetry = true;
        setTimeout(() => {
          void fetchData(forceRefresh, retryCount + 1, targetDate, activeRequestId);
        }, productConfig.ui.retryDelayMs);
        return;
      }

      if (!res.ok) {
        if (authUser?.role === 'ADMIN') {
          try {
            const verifyRes = await fetch(`/api/db-verify${forceRefresh ? '?refresh=true' : ''}`);
            if (verifyRes.ok) {
              const verifyJson = await verifyRes.json();
              setDbDiagnostics(verifyJson);
            }
          } catch {
            // Ignore secondary failure
          }
        }
        throw new Error(`Server returned HTTP ${res.status}. Please ensure the server is running.`);
      }

      throw new Error('Server returned an unexpected format. Please refresh in a few moments.');
    } catch (err: any) {
      if (activeRequestId !== fetchDataRequestIdRef.current) return;
      if (
        retryCount < productConfig.ui.networkMaxRetries &&
        (err.name === 'TypeError' || err.message?.includes('fetch'))
      ) {
        shouldRetry = true;
        setTimeout(() => {
          void fetchData(forceRefresh, retryCount + 1, targetDate, activeRequestId);
        }, productConfig.ui.retryDelayMs);
        return;
      }
      if (authUser?.role === 'ADMIN') {
        try {
          const verifyRes = await fetch(`/api/db-verify${forceRefresh ? '?refresh=true' : ''}`);
          if (verifyRes.ok) {
            const verifyJson = await verifyRes.json();
            setDbDiagnostics(verifyJson);
          }
        } catch {
          // Ignore fallback error
        }
      }
      setData(null);
      setError(err.message || 'Error connecting to server');
    } finally {
      if (!shouldRetry && activeRequestId === fetchDataRequestIdRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    if (!authChecking && authUser && !authUser.mustChangePassword) {
      void fetchData(false, 0, selectedDate);
    }
  }, [authChecking, authUser?.id, authUser?.mustChangePassword]);

  // Resolve deep-linked ?station=... once telemetry stations load
  useEffect(() => {
    if (!data?.all_stations || !pendingStationCodeRef.current) return;
    const code = pendingStationCodeRef.current;
    pendingStationCodeRef.current = '';
    const found = data.all_stations.find((s) => s.erp_code.trim().toUpperCase() === code);
    if (found) {
      setSelectedStationFor360(found);
    }
  }, [data?.all_stations]);

  // Browser back/forward popstate listener for ?tab=&date=&station=
  useEffect(() => {
    const onPopState = () => {
      const next = readUrlRouteState();
      isApplyingPopStateRef.current = true;
      setActiveTab(next.tab);
      if (next.date !== selectedDate && authUser && !authUser.mustChangePassword) {
        setData(null);
        void fetchData(false, 0, next.date);
      }
      setSelectedDate(next.date);
      if (next.station) {
        const found = data?.all_stations?.find((s) => s.erp_code.trim().toUpperCase() === next.station);
        if (found) {
          setSelectedStationFor360(found);
        } else {
          pendingStationCodeRef.current = next.station;
        }
      } else {
        pendingStationCodeRef.current = '';
        setSelectedStationFor360(null);
      }
      setTimeout(() => {
        isApplyingPopStateRef.current = false;
      }, 0);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [authUser, data?.all_stations, selectedDate]);

  // Sync route state to URL query string (?tab=...&date=...&station=...)
  useEffect(() => {
    if (typeof window === 'undefined' || !authUser || isApplyingPopStateRef.current) return;
    const params = new URLSearchParams(window.location.search);
    if (activeTab !== 'master') {
      params.set('tab', activeTab);
    } else {
      params.delete('tab');
    }
    if (selectedDate) {
      params.set('date', selectedDate);
    } else {
      params.delete('date');
    }
    const stationCode = selectedStationFor360?.erp_code?.trim().toUpperCase();
    if (stationCode) {
      params.set('station', stationCode);
    } else {
      params.delete('station');
    }
    const nextSearch = params.toString();
    const targetUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (targetUrl !== currentUrl) {
      window.history.pushState({ tab: activeTab, date: selectedDate, station: stationCode || '' }, '', targetUrl);
    }
  }, [activeTab, selectedDate, selectedStationFor360?.erp_code, authUser]);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), productConfig.ui.toastDurationMs);
  };

  const handleSelectStationByCode = (erpCode: string) => {
    const normalized = (erpCode || '').trim().toUpperCase();
    if (!normalized) return;
    const found = data?.all_stations?.find((s) => s.erp_code.trim().toUpperCase() === normalized);
    if (found) {
      setSelectedStationFor360(found);
    }
  };

  const filteredStations = useMemo(() => {
    if (!data?.all_stations) return [];

    return data.all_stations.filter((s: StationRecord) => {
      if (filters.state !== 'ALL' && s.state !== filters.state) return false;
      if (filters.type !== 'ALL' && s.type !== filters.type) return false;
      if (filters.tm !== 'ALL' && s.tm !== filters.tm) return false;
      if (filters.coordinator !== 'ALL' && s.coordinator !== filters.coordinator) return false;

      if (filters.search.trim() !== '') {
        const query = filters.search.toLowerCase();
        const matchCode = s.erp_code.toLowerCase().includes(query);
        const matchName = s.alds_name.toLowerCase().includes(query);
        const matchState = s.state.toLowerCase().includes(query);
        const matchTm = (s.tm || '').toLowerCase().includes(query);
        const matchCoord = (s.coordinator || '').toLowerCase().includes(query);
        const matchType = (s.type || '').toLowerCase().includes(query);
        const matchRemark = (s.remark || '').toLowerCase().includes(query);
        const matchSs = (s.ss_name || '').toLowerCase().includes(query);
        if (!matchCode && !matchName && !matchState && !matchTm && !matchCoord && !matchType && !matchRemark && !matchSs) return false;
      }

      return true;
    });
  }, [data, filters]);

  const chartHistory = useMemo<DailyHistoricalPoint[]>(
    () => chartHistoryRange === 'all'
      ? data?.history_all ?? data?.history_30d ?? []
      : data?.history_30d ?? [],
    [chartHistoryRange, data],
  );

  const coordinators = useMemo(() => {
    if (!data?.all_stations) return [];
    const set = new Set<string>();
    for (const s of data.all_stations) {
      if (s.coordinator && s.coordinator !== 'Unassigned') {
        set.add(s.coordinator);
      }
    }
    return Array.from(set).sort();
  }, [data]);

  const filteredZeroSaleCount = useMemo(
    () => filteredStations.filter((s) => s.sale_qty === 0).length,
    [filteredStations]
  );

  const filteredStockoutCount = useMemo(
    () =>
      filteredStations.filter(
        (s) =>
          s.days_left <= 2 ||
          ((s.closing_dip_in_ltr ?? s.closing_dip ?? 0) < productConfig.analytics.stockoutDipThresholdLitres &&
            (s.rolling_7d_burn || s.sale_qty) > 0)
      ).length,
    [filteredStations]
  );

  const filteredStatesSummary = useMemo(
    () => getStatePeriodView(filteredStations),
    [filteredStations]
  );
  const filteredTmSummary = useMemo(
    () =>
      getTMPeriodView(
        filteredStations,
        data?.tm_target_meta?.tm_avg_targets,
        data?.tm_target_meta?.tm_total_targets
      ),
    [filteredStations, data?.tm_target_meta]
  );
  const filteredTypeSummary = useMemo(
    () => getTypePeriodView(filteredStations),
    [filteredStations]
  );
  const filteredTotalVolume = useMemo(
    () => filteredStations.reduce((sum, s) => sum + s.sale_qty, 0),
    [filteredStations]
  );

  const buildExportQueryString = () => {
    const params = new URLSearchParams();
    const targetDate = selectedDate || data?.date;
    if (targetDate) params.set('date', targetDate);
    if (filters.state !== 'ALL') params.set('state', filters.state);
    if (filters.type !== 'ALL') params.set('type', filters.type);
    if (filters.tm !== 'ALL') params.set('tm', filters.tm);
    if (filters.coordinator !== 'ALL') params.set('coordinator', filters.coordinator);
    if (filters.search.trim()) params.set('search', filters.search.trim());
    const qs = params.toString();
    return qs ? `?${qs}` : '';
  };

  const handleExportCSV = () => {
    window.location.href = `/api/export/csv${buildExportQueryString()}`;
  };

  const handleExportXLSX = () => {
    window.location.href = `/api/export/xlsx${buildExportQueryString()}`;
  };

  const handleExportPDF = () => {
    window.location.href = `/api/export/pdf${buildExportQueryString()}`;
  };

  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col items-center justify-center gap-3 text-slate-500">
        <Loader2 className="w-8 h-8 animate-spin text-orange-500" />
        <p className="text-sm font-medium">Verifying session...</p>
      </div>
    );
  }

  if (!authUser) {
    return (
      <LoginScreen
        dbAuthMigrated={dbAuthMigrated}
        onLoginSuccess={(loggedInUser, migrated) => {
          setAuthUser(loggedInUser);
          setDbAuthMigrated(migrated);
        }}
      />
    );
  }

  if (authUser.mustChangePassword) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950">
        <ChangePasswordModal
          isOpen={true}
          forced={true}
          username={authUser.username}
          onClose={() => {}}
          onSuccess={() => setAuthUser({ ...authUser, mustChangePassword: false })}
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col antialiased selection:bg-orange-500/30 selection:text-orange-900 dark:selection:text-orange-200 transition-colors duration-200">
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-5 right-5 z-50 bg-emerald-600 text-white text-xs font-semibold px-4 py-2.5 rounded-xl shadow-xl flex items-center gap-2 border border-emerald-400/30">
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Reports Navigation Side Drawer */}
      <ReportsSideDrawer
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        activeTab={activeTab}
        onChangeTab={setActiveTab}
        zeroSaleCount={filteredZeroSaleCount}
        stockoutCount={filteredStockoutCount}
        totalStations={data?.stations_total}
      />

      {/* Navbar */}
      <Navbar
        data={data}
        dbDiagnostics={dbDiagnostics || data?.db_diagnostics}
        loading={loading}
        theme={theme}
        onToggleTheme={toggleTheme}
        onRefresh={() => fetchData(true, 0, selectedDate)}
        onExportCSV={handleExportCSV}
        onExportXLSX={handleExportXLSX}
        onExportPDF={handleExportPDF}
        onOpenDrawer={() => setIsDrawerOpen(true)}
        onOpenDbInspector={() => setIsDbInspectorOpen(true)}
        onOpenWhatsApp={() => setIsWhatsAppOpen(true)}
        onOpenSalesUpload={() => setIsSalesUploadOpen(true)}
        authUser={authUser}
        onOpenUserManagement={() => setIsUserMgmtOpen(true)}
        onOpenChangePassword={() => setIsChangePasswordOpen(true)}
        onLogout={() => void handleLogout()}
      />

      {/* Navigation Tabs */}
      <Navigation
        activeTab={activeTab}
        onChangeTab={setActiveTab}
        zeroSaleCount={filteredZeroSaleCount}
        stockoutCount={filteredStockoutCount}
      />

      {/* Global Filter Bar */}
      {data && (
        <FilterBar
          filters={filters}
          onChangeFilters={setFilters}
          states={data.states_summary || []}
          types={data.type_summary || []}
          tms={data.tm_summary || []}
          coordinators={coordinators}
          availableDates={data.available_dates}
          selectedDate={selectedDate || data.date}
          chartHistoryRange={chartHistoryRange}
          onChangeChartHistoryRange={setChartHistoryRange}
          onChangeDate={(d) => {
            setSelectedDate(d);
            setData(null);
            void fetchData(false, 0, d);
          }}
          totalMatches={filteredStations.length}
          totalStations={data.stations_total}
          isCompact={isCompact}
          onToggleCompact={toggleCompact}
        />
      )}

      {/* T-1 Stale Sales Data Banner (only triggers when DB is >=2 days behind today) */}
      {data?.data_freshness?.is_stale && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border-b border-amber-300 dark:border-amber-500/40 px-4 lg:px-6 py-2.5">
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>
                <strong>Stale Data Warning:</strong> Latest sales sheet in PostgreSQL is{' '}
                <code className="font-mono font-bold">{data.data_freshness.latest_db_date}</code> (
                {data.data_freshness.lag_days} days behind today{' '}
                <code className="font-mono">{data.data_freshness.current_ist_date}</code>). Upload{' '}
                <code className="font-mono font-bold">{data.data_freshness.expected_operating_date}</code>{' '}
                sales so today&apos;s forecasts and 02:15 PM / 06:30 PM briefings reflect yesterday&apos;s actuals.
              </span>
            </div>
            {authUser.role === 'ADMIN' && (
              <button
                type="button"
                onClick={() => setIsSalesUploadOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold shrink-0 cursor-pointer shadow-2xs transition-colors"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Upload {data.data_freshness.expected_operating_date} Sales (.xlsx)</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <main className={`flex-1 max-w-7xl w-full mx-auto ${isCompact ? 'p-3 lg:p-4' : 'p-4 lg:p-6'}`}>
        {loading && !data && (
          <div className="py-24 flex flex-col items-center justify-center gap-3 text-slate-400">
            <Loader2 className="w-8 h-8 animate-spin text-orange-500" />
            <p className="text-sm font-medium">Initializing GO Gas Operational Telemetry Engine...</p>
          </div>
        )}

        {!loading && error && !data && (
          <div className="py-12 max-w-xl mx-auto space-y-6">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm text-center space-y-4">
              <div className="p-3 bg-amber-500/10 text-amber-500 border border-amber-500/20 rounded-xl inline-block">
                <Database className="w-8 h-8 mx-auto" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">PostgreSQL Database Connection Required</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md mx-auto">
                  The dashboard is configured in strict database mode to pull directly from PostgreSQL (<code className="font-mono text-orange-600 dark:text-orange-400">sale_tracker</code>).
                </p>
              </div>

              <div className="bg-slate-50 dark:bg-slate-950 p-4 rounded-xl border border-slate-200 dark:border-slate-800 text-left text-xs space-y-2">
                <div className="font-semibold text-slate-700 dark:text-slate-300">Quick Connection Checklist:</div>
                <ul className="space-y-1.5 text-slate-600 dark:text-slate-400 list-disc list-inside">
                  <li><strong>Start PostgreSQL:</strong> {productConfig.ui.databaseServiceStartHelp}</li>
                  <li><strong>Check Credentials:</strong> Open <code className="font-mono text-orange-600 dark:text-orange-400">.env</code> in the project root and enter your password for <code className="font-mono">BOT_READER_PASSWORD</code>.</li>
                  <li><strong>Run 1-Click Tester:</strong> Double-click <code className="font-mono text-indigo-600 dark:text-indigo-400 font-bold">run-test-db.bat</code> to verify your table and row count.</li>
                </ul>
              </div>

              <div className="flex items-center justify-center gap-3 pt-2">
                <button
                  onClick={() => fetchData(true)}
                  className="text-xs font-semibold px-4 py-2 rounded-lg bg-orange-600 hover:bg-orange-500 text-white transition-colors cursor-pointer shadow-sm flex items-center gap-2"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry DB Connection</span>
                </button>
                {authUser.role === 'ADMIN' && (
                  <button
                    onClick={() => setIsDbInspectorOpen(true)}
                    className="text-xs font-semibold px-4 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer flex items-center gap-2"
                  >
                    <Database className="w-3.5 h-3.5" />
                    <span>Open DB Inspector</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {data && (
          <>
            {data.action_ledger && (
              <div className={isCompact ? 'mb-4' : 'mb-5'}>
                <AccountabilityBanner
                  summary={data.action_ledger}
                  isCompact={isCompact}
                  onSelectStationCode={handleSelectStationByCode}
                  onOpenAdvisor={() => setActiveTab('ai_advisor')}
                />
              </div>
            )}

            <ErrorBoundary
              key={activeTab}
              scopeLabel={activeTab}
              onResetToOverview={() => setActiveTab('master')}
            >
              <Suspense
                fallback={
                  <div className="py-16 flex flex-col items-center justify-center gap-3 text-slate-400">
                    <Loader2 className="w-6 h-6 animate-spin text-orange-500" />
                    <p className="text-xs font-medium">Loading report module...</p>
                  </div>
                }
              >
              {activeTab === 'master' && (
                <div className={isCompact ? 'space-y-4' : 'space-y-6'}>
                  <MorningStoriesCarousel
                    stories={data.morning_stories || []}
                    date={data.date}
                    isCompact={isCompact}
                    onSelectStationCode={handleSelectStationByCode}
                  />
                  <MasterDashboard
                    data={data}
                    history={chartHistory}
                    filteredStations={filteredStations}
                    isCompact={isCompact}
                    onSelectStation={setSelectedStationFor360}
                    onNavigateToTab={setActiveTab}
                  />
                </div>
              )}

            {activeTab === 'ai_advisor' && (
              <AIRecommendationsReport
                telemetry={data}
                onSelectStation={setSelectedStationFor360}
              />
            )}

            {activeTab === 'dispatch' && (
              <TankerDispatchReport
                stations={filteredStations}
                telemetry={data}
                isCompact={isCompact}
                onSelectStation={setSelectedStationFor360}
              />
            )}

            {activeTab === 'period_compare' && (
              <PeriodComparisonSuite
                data={data}
                history={chartHistory}
                stations={filteredStations}
                isCompact={isCompact}
                onSelectStation={setSelectedStationFor360}
              />
            )}

            {activeTab === 'briefing' && (
              <DailyBriefing
                data={data}
                onOpenWhatsApp={() => setIsWhatsAppOpen(true)}
              />
            )}

            {activeTab === 'forecast' && (
              <AIMLForecast
                forecast={data.forecast}
                stateForecasts={data.state_forecasts || []}
                rspElasticity={data.rsp_elasticity}
                currentSale={data.total_sale_qty}
                historyRange={chartHistoryRange}
                onRefreshTelemetry={() => fetchData(true, 0, selectedDate)}
              />
            )}

            {activeTab === 'whatif' && <WhatIfSimulator data={data} stations={filteredStations} />}

            {activeTab === 'analysis' && (
              <DataAnalysisSuite
                stations={filteredStations}
                data={data}
              />
            )}

            {activeTab === 'rsp' && (
              <RSPDisparityReport
                stations={filteredStations}
                telemetry={data}
                isCompact={isCompact}
              />
            )}

            {activeTab === 'free_sale_leakage' && (
              <FreeSaleLeakageAudit
                stations={filteredStations}
                telemetry={data}
                isCompact={isCompact}
              />
            )}

            {activeTab === 'churn_ai' && (
              <CustomerChurnPredictor
                stations={filteredStations}
                telemetry={data}
                isCompact={isCompact}
              />
            )}

            {activeTab === 'states' && (
              <StateAnalysis
                states={filteredStatesSummary}
                totalVolume={filteredTotalVolume}
              />
            )}

            {activeTab === 'stations' && (
              <StationDirectory
                stations={filteredStations}
                isCompact={isCompact}
                onSelectStation={setSelectedStationFor360}
              />
            )}

            {activeTab === 'team' && (
              <TMLeaderboard
                tms={filteredTmSummary}
                stations={filteredStations}
                date={data.date}
                isCompact={isCompact}
                tmTargetMeta={data.tm_target_meta}
                tmGamification={data.tm_gamification}
              />
            )}

            {activeTab === 'types' && (
              <StationTypeAnalysis
                types={filteredTypeSummary}
                totalVolume={filteredTotalVolume}
              />
            )}

            {activeTab === 'heatmap' && (
              <StationHeatmap
                stations={filteredStations}
                recentDates={data.recent_7d_dates}
              />
            )}

            {activeTab === 'targets' && (
              <TargetTracker
                stations={filteredStations}
                date={data.date}
                history={chartHistory}
                tmTargetMeta={data.tm_target_meta}
                onRefreshTelemetry={() => fetchData(true, 0, selectedDate)}
              />
            )}

            {activeTab === 'adhoc' && <AdHocExplorer stations={filteredStations} />}

            {activeTab === 'all_reports' && (
              <AllReportsDirectory
                data={data}
                onSelectTab={setActiveTab}
              />
            )}
              </Suspense>
            </ErrorBoundary>
          </>
        )}
      </main>

      <Suspense fallback={null}>
        {/* PostgreSQL Database Inspector Modal */}
        <DatabaseInspectorModal
          isOpen={isDbInspectorOpen}
          onClose={() => setIsDbInspectorOpen(false)}
          diagnostics={dbDiagnostics || data?.db_diagnostics}
          telemetry={data}
          onReverify={() => fetchData(true, 0, selectedDate)}
          loading={loading}
        />

        {/* WhatsApp Automation Center Modal */}
        <WhatsAppModal
          isOpen={isWhatsAppOpen}
          onClose={() => setIsWhatsAppOpen(false)}
        />

        {/* In-App Daily Sales Excel Uploader Modal */}
        <SalesUploadModal
          isOpen={isSalesUploadOpen}
          onClose={() => setIsSalesUploadOpen(false)}
          onUploadSuccess={(ingestedDate, message) => {
            setSelectedDate(ingestedDate);
            showToast(message);
            void fetchData(true, 0, ingestedDate);
          }}
        />

        {/* Station 360° Drill-Down Drawer */}
        <Station360Drawer
          station={selectedStationFor360}
          onClose={() => setSelectedStationFor360(null)}
          monthlySales={data?.station_monthly_sales}
        />
      </Suspense>

      <ChangePasswordModal
        isOpen={isChangePasswordOpen}
        forced={false}
        username={authUser.username}
        onClose={() => setIsChangePasswordOpen(false)}
        onSuccess={() => {
          showToast('Password updated. Other active sessions were signed out.');
        }}
      />

      {authUser.role === 'ADMIN' && (
        <UserManagementModal
          isOpen={isUserMgmtOpen}
          onClose={() => setIsUserMgmtOpen(false)}
          availableStates={(data?.states_summary || []).map((s) => s.state)}
          availableTms={(data?.tm_summary || []).map((t) => t.tm)}
        />
      )}
    </div>
  );
}

export default App;
