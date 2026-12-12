import React, { useState, useEffect } from 'react';
import { io } from 'socket.io-client';
import { Flame, RefreshCw, Download, CheckCircle, AlertTriangle, Sun, Moon, PanelLeft, Database, Upload, Shield, KeyRound, LogOut } from 'lucide-react';
import { ExecutiveTelemetry, DatabaseDiagnostics } from '../types';
import { getDbConnectionHealth } from '../engine/dbHealth';
import type { FrontendAuthUser } from '../lib/apiClient';

interface NavbarProps {
  data: ExecutiveTelemetry | null;
  loading: boolean;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onRefresh: () => void;
  onExportCSV: () => void;
  onExportXLSX?: () => void;
  onExportPDF?: () => void;
  onOpenDrawer?: () => void;
  onOpenDbInspector?: () => void;
  onOpenWhatsApp?: () => void;
  onOpenSalesUpload?: () => void;
  dbDiagnostics?: DatabaseDiagnostics | null;
  authUser?: FrontendAuthUser | null;
  onOpenUserManagement?: () => void;
  onOpenChangePassword?: () => void;
  onLogout?: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  data,
  loading,
  theme,
  onToggleTheme,
  onRefresh,
  onExportCSV,
  onExportXLSX,
  onExportPDF,
  onOpenDrawer,
  onOpenDbInspector,
  onOpenWhatsApp,
  onOpenSalesUpload,
  dbDiagnostics,
  authUser,
  onOpenUserManagement,
  onOpenChangePassword,
  onLogout,
}) => {
  const isAdmin = !authUser || authUser.role === 'ADMIN';
  const canViewWhatsAppStatus = !authUser || authUser.role === 'ADMIN' || authUser.role === 'EXECUTIVE' || authUser.role === 'LOGISTICS';
  const health = getDbConnectionHealth(dbDiagnostics || data?.db_diagnostics, loading);
  const [waConnected, setWaConnected] = useState<boolean | null>(null);

  useEffect(() => {
    if (!canViewWhatsAppStatus) {
      setWaConnected(null);
      return;
    }
    let active = true;
    const checkWa = () => {
      fetch('/api/whatsapp/status')
        .then((r) => (r.ok ? r.json() : null))
        .then((s) => {
          if (active && s) setWaConnected(Boolean(s.connected));
        })
        .catch(() => {});
    };
    checkWa();

    // Subscribe to real-time Socket.IO status updates instead of aggressive HTTP polling
    const socket = io({ path: '/socket.io', withCredentials: true });
    socket.on('status-update', (latestStatus: string) => {
      if (active) setWaConnected(latestStatus === 'Ready');
    });

    // Low-frequency fallback sync (every 2 minutes) only in case tab slept
    const timer = setInterval(checkWa, 120_000);
    return () => {
      active = false;
      clearInterval(timer);
      socket.disconnect();
    };
  }, [canViewWhatsAppStatus]);

  return (
    <header className="sticky top-0 z-40 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 transition-colors">
      {/* 1. PostgreSQL Visual Health Top Indicator Stripe */}
      <div
        data-testid="navbar-pg-health-stripe"
        className={`h-1.5 w-full bg-linear-to-r ${health.barGradient} transition-all duration-500`}
        title={`PostgreSQL Connection Health: ${health.label}`}
        role="status"
        aria-label={`PostgreSQL Connection Health: ${health.label}`}
      />

      <div className="px-4 lg:px-6 py-2.5">
        <div className="flex items-center justify-between gap-4">
          {/* Brand & Drawer Toggle */}
          <div className="flex items-center gap-3">
            {onOpenDrawer && (
              <button
                onClick={onOpenDrawer}
                className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
                title="Open Reports Navigation Drawer"
              >
                <PanelLeft className="w-5 h-5 text-orange-600 dark:text-orange-400" />
              </button>
            )}

            <div className="h-10 w-10 rounded-xl bg-linear-to-tr from-amber-600 to-orange-500 flex items-center justify-center shadow-xs ring-1 ring-white/10 shrink-0">
              <Flame className="w-6 h-6 text-white" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-1.5">
                  <span>GO Gas</span>
                  <span className="text-orange-600 dark:text-orange-400 font-semibold text-xs tracking-wider uppercase px-1.5 py-0.5 rounded bg-orange-50 dark:bg-orange-500/10 border border-orange-200 dark:border-orange-500/20">
                    Executive Suite
                  </span>
                </h1>

                {/* Top Visual Status Indicator Badge based on db_diagnostics */}
                <button
                  type="button"
                  onClick={isAdmin ? onOpenDbInspector : undefined}
                  data-testid="navbar-pg-health-badge"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border transition-all ${isAdmin ? 'cursor-pointer hover:opacity-90' : 'cursor-default'} shadow-2xs ${health.badgeBg} ${health.badgeText} ${health.badgeBorder}`}
                  title={isAdmin ? health.tooltip : `PostgreSQL Status: ${health.label}`}
                  aria-label={`PostgreSQL Status: ${health.label}${isAdmin ? '. Click to inspect database.' : ''}`}
                >
                  <span className="relative flex h-2 w-2">
                    {health.status === 'healthy' && (
                      <span className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${health.pingColor}`} />
                    )}
                    <span className={`relative inline-flex rounded-full h-2 w-2 ${health.dotColor}`} />
                  </span>
                  <Database className="w-3 h-3 shrink-0 opacity-80" />
                  <span className="font-semibold">{health.shortLabel}</span>
                  {isAdmin && (
                    <span className="hidden sm:inline font-mono text-[10px] opacity-75">
                      ({health.host}:{health.port})
                    </span>
                  )}
                </button>

                {data && (
                  <span className="hidden md:inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.5 rounded-full border border-emerald-200 dark:border-emerald-500/30">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                    Live ALDS Telemetry
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
                <span>AutoLPG Distribution Network</span>
                <span className="text-slate-300 dark:text-slate-600">•</span>
                <span className="font-mono text-slate-700 dark:text-slate-300">
                  {data?.date ? `Data: ${data.date}` : 'Awaiting DB Connection'}
                </span>
                {isAdmin && (
                  <>
                    <span className="text-slate-300 dark:text-slate-600">•</span>
                    <button
                      type="button"
                      onClick={onOpenDbInspector}
                      className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 underline decoration-dotted transition-colors cursor-pointer"
                      title="Open PostgreSQL Database Inspector"
                    >
                      <span>DB: {health.database}</span>
                    </button>
                  </>
                )}
              </p>
            </div>
          </div>

        {/* Network Status Quick Stats */}
        {data && (
          <div className="hidden md:flex items-center gap-4 bg-slate-50 dark:bg-slate-950/60 px-3.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800">
            <div className="text-xs">
              <span className="text-slate-500 dark:text-slate-400">Total Stations: </span>
              <span className="font-mono font-semibold text-slate-900 dark:text-white">{data.stations_total}</span>
            </div>
            <div className="w-px h-3 bg-slate-200 dark:bg-slate-800" />
            <div className="text-xs flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
              <CheckCircle className="w-3.5 h-3.5" />
              <span>{data.stations_with_sale} Active</span>
            </div>
            <div className="w-px h-3 bg-slate-200 dark:bg-slate-800" />
            <div className="text-xs flex items-center gap-1 text-rose-600 dark:text-rose-400">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>{data.zero_sale_count} Zero Sale</span>
            </div>
          </div>
        )}

        {/* Actions */}
        <div className="flex items-center gap-2">
          {/* In-App Sales Workbook Uploader Button */}
          {isAdmin && onOpenSalesUpload && (
            <button
              onClick={onOpenSalesUpload}
              className="flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1.5 rounded-lg border transition-colors shadow-xs cursor-pointer bg-orange-50 hover:bg-orange-100 text-orange-700 border-orange-300 dark:bg-orange-950/50 dark:hover:bg-orange-900/60 dark:text-orange-300 dark:border-orange-800"
              title="Upload & Validate Daily Sales Excel (.xlsx) Workbook"
            >
              <Upload className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Upload Sales</span>
            </button>
          )}

          {/* WhatsApp Automation Center Button */}
          {isAdmin && onOpenWhatsApp && (
            <button
              onClick={onOpenWhatsApp}
              className={`flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1.5 rounded-lg border transition-colors shadow-xs cursor-pointer ${
                waConnected === false
                  ? 'bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-400 dark:bg-amber-950/60 dark:hover:bg-amber-900/60 dark:text-amber-300 dark:border-amber-600'
                  : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-300 dark:bg-emerald-950/50 dark:hover:bg-emerald-900/60 dark:text-emerald-300 dark:border-emerald-800'
              }`}
              title={
                waConnected === false
                  ? 'WhatsApp requires QR pairing — click to scan QR code'
                  : 'WhatsApp Connected & Ready — click to view Automation Center & Logs'
              }
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  waConnected === true
                    ? 'bg-emerald-500'
                    : waConnected === false
                      ? 'bg-amber-500 animate-ping'
                      : 'bg-slate-400'
                }`}
              />
              <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24">
                <path d="M12.031 6.172c-3.181 0-5.767 2.586-5.768 5.766-.001 1.298.38 2.27 1.019 3.287l-.711 2.598 2.664-.698c.97.534 1.769.813 2.796.813h.005c3.18 0 5.767-2.586 5.768-5.766 0-3.18-2.587-5.767-5.77-5.771zm3.392 8.244c-.144.405-.837.774-1.17.824-.312.045-.634.072-1.802-.411-.979-.406-1.636-1.393-1.685-1.458-.048-.065-.399-.533-.399-1.018 0-.485.253-.724.343-.823.09-.099.196-.124.262-.124.066 0 .132.001.19.004.061.003.143-.023.223.17.082.198.28.684.305.733.025.049.041.107.008.172-.033.065-.05.105-.099.163-.049.058-.103.13-.147.175-.049.049-.1.102-.043.2.057.098.256.422.548.683.376.335.693.438.791.488.098.049.156.041.214-.025.058-.066.246-.288.312-.386.066-.099.132-.082.222-.049.09.033.57.269.668.318.098.049.164.074.188.115.024.041.024.239-.12.644z" />
              </svg>
              <span className="hidden sm:inline">{waConnected === false ? 'Scan QR' : 'WhatsApp'}</span>
            </button>
          )}

          {/* PostgreSQL DB Inspector Button */}
          {isAdmin && (
            <button
              onClick={onOpenDbInspector}
              className={`flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1.5 rounded-lg border transition-colors shadow-xs cursor-pointer ${health.badgeBg} ${health.badgeText} ${health.badgeBorder} hover:opacity-90`}
              title={`Inspect PostgreSQL Database Connection (${health.label})`}
            >
              <span className={`w-2 h-2 rounded-full ${health.dotColor}`} />
              <Database className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">DB Inspector</span>
            </button>
          )}

          {/* Light / Dark Mode Toggle Button */}
          <button
            onClick={onToggleTheme}
            className="flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
            title={`Switch to ${theme === 'light' ? 'Dark' : 'Light'} Mode`}
          >
            {theme === 'light' ? (
              <>
                <Moon className="w-4 h-4 text-indigo-600" />
                <span className="hidden sm:inline">Dark</span>
              </>
            ) : (
              <>
                <Sun className="w-4 h-4 text-amber-400" />
                <span className="hidden sm:inline">Light</span>
              </>
            )}
          </button>

          <button
            onClick={onExportCSV}
            disabled={!data}
            className="hidden sm:flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
            title={data ? "Export filtered station data to CSV" : "Data unavailable for export"}
          >
            <Download className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
            <span>Export CSV</span>
          </button>

          {onExportXLSX && (
            <button
              onClick={onExportXLSX}
              disabled={!data}
              className="hidden sm:flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-500 disabled:opacity-40 disabled:cursor-not-allowed text-white transition-colors cursor-pointer shadow-xs"
              title={data ? "Download 4-Sheet Executive Excel Workbook (.xlsx) for active date & filters" : "Data unavailable for export"}
            >
              <Download className="w-3.5 h-3.5" />
              <span>Workbook (.xlsx)</span>
            </button>
          )}

          {onExportPDF && (
            <button
              onClick={onExportPDF}
              disabled={!data}
              className="hidden sm:flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed text-white transition-colors cursor-pointer shadow-xs"
              title={data ? "Download Daily Executive Dossier (.pdf) for active date & filters" : "Data unavailable for export"}
            >
              <Download className="w-3.5 h-3.5" />
              <span>PDF Dossier</span>
            </button>
          )}

          <button
            onClick={onRefresh}
            disabled={loading}
            className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 transition-colors disabled:opacity-50 cursor-pointer"
            title="Refresh Telemetry"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-orange-500' : ''}`} />
          </button>

          {authUser && (
            <div className="flex items-center gap-1.5 pl-1.5 border-l border-slate-200 dark:border-slate-700">
              <div className="hidden xl:flex flex-col items-end leading-tight mr-1">
                <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-100">
                  {authUser.displayName}
                </span>
                <span className="text-[9px] font-bold uppercase tracking-wider text-orange-600 dark:text-orange-400">
                  {authUser.role}
                </span>
              </div>

              {authUser.role === 'ADMIN' && onOpenUserManagement && (
                <button
                  type="button"
                  onClick={onOpenUserManagement}
                  className="flex items-center gap-1 text-xs font-semibold px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
                  title="Manage Users & Audit Logs"
                >
                  <Shield className="w-3.5 h-3.5 text-orange-500" />
                  <span className="hidden md:inline">Users &amp; Audit</span>
                </button>
              )}

              {onOpenChangePassword && (
                <button
                  type="button"
                  onClick={onOpenChangePassword}
                  className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
                  title="Change Password"
                >
                  <KeyRound className="w-4 h-4" />
                </button>
              )}

              {onLogout && (
                <button
                  type="button"
                  onClick={onLogout}
                  className="flex items-center gap-1 text-xs font-semibold px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 dark:hover:bg-rose-900/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 transition-colors cursor-pointer"
                  title="Sign Out"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span className="hidden md:inline">Sign Out</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  </header>
);
};
