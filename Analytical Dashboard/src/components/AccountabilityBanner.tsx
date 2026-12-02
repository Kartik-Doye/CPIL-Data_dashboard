import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Flame,
  ShieldAlert,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import type { ActionLedgerItem, ActionLedgerSummary } from '../types';
import { fmtCompactCurrency, fmtQty } from '../engine/formatting';

export interface AccountabilityBannerProps {
  summary?: ActionLedgerSummary | null;
  isCompact?: boolean;
  onSelectStationCode?: (erpCode: string) => void;
  onOpenAdvisor?: () => void;
}

type LedgerFilterTab = 'all' | 'day2plus' | 'open' | 'closed';

const FILTER_TABS: Array<{ id: LedgerFilterTab; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'day2plus', label: 'Day 2+' },
  { id: 'open', label: 'Open' },
  { id: 'closed', label: 'Closed' },
];

function formatCompactRupees(rs: number): string {
  if (!Number.isFinite(rs)) return '₹0';
  const abs = Math.abs(rs);
  if (abs >= 100_000 && abs < 10_000_000) {
    const sign = rs < 0 ? '-' : '';
    return `${sign}₹${(abs / 100_000).toFixed(1)}L`;
  }
  return fmtCompactCurrency(rs);
}

export const AccountabilityBanner: React.FC<AccountabilityBannerProps> = ({
  summary,
  isCompact = false,
  onSelectStationCode,
  onOpenAdvisor,
}) => {
  const [activeTab, setActiveTab] = useState<LedgerFilterTab>('all');
  const [isExpanded, setIsExpanded] = useState<boolean>(false);

  const items = summary?.items ?? [];

  const counts = useMemo(() => {
    const day2Plus = items.filter((i) => i.status === 'OPEN' && i.ignored_days >= 2).length;
    const open = items.filter((i) => i.status === 'OPEN').length;
    const closed = items.filter((i) => i.status === 'CLOSED').length;
    return {
      all: items.length,
      day2plus: day2Plus,
      open,
      closed,
    };
  }, [items]);

  const filteredItems = useMemo<ActionLedgerItem[]>(() => {
    switch (activeTab) {
      case 'day2plus':
        return items.filter((i) => i.status === 'OPEN' && i.ignored_days >= 2);
      case 'open':
        return items.filter((i) => i.status === 'OPEN');
      case 'closed':
        return items.filter((i) => i.status === 'CLOSED');
      case 'all':
      default:
        return items;
    }
  }, [activeTab, items]);

  const topOpenOwners = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const item of items) {
      if (item.status !== 'OPEN') continue;
      const label = item.tm
        ? item.coordinator
          ? `${item.tm} / ${item.coordinator}`
          : item.tm
        : item.owner;
      if (label && !seen.has(label)) {
        seen.add(label);
        list.push(label);
      }
      if (list.length >= 4) break;
    }
    return list;
  }, [items]);

  if (!summary) {
    return null;
  }

  const hasEscalations = summary.day2PlusIgnoredCount > 0;
  const hasOpenItems = summary.ignoredCount > 0;

  const containerBorder = hasEscalations
    ? 'border-rose-200 dark:border-rose-900/60'
    : hasOpenItems
      ? 'border-amber-200 dark:border-amber-900/60'
      : 'border-emerald-200 dark:border-emerald-900/60';

  const handleSelectTab = (tab: LedgerFilterTab) => {
    setActiveTab(tab);
    if (!isExpanded && items.length > 0) {
      setIsExpanded(true);
    }
  };

  return (
    <section
      aria-label="Action Memory and Accountability Ledger"
      className={`bg-white dark:bg-slate-900 border ${containerBorder} rounded-xl shadow-xs transition-colors ${
        isCompact ? 'p-3.5 space-y-2.5' : 'p-4 space-y-3'
      }`}
    >
      {/* Top Summary Strip */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <div
            className={`p-2 rounded-lg border shrink-0 ${
              hasEscalations
                ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 border-rose-200 dark:border-rose-800/60'
                : hasOpenItems
                  ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-800/60'
                  : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800/60'
            }`}
          >
            {hasEscalations ? (
              <ShieldAlert className="w-5 h-5" />
            ) : hasOpenItems ? (
              <AlertTriangle className="w-5 h-5" />
            ) : (
              <CheckCircle2 className="w-5 h-5" />
            )}
          </div>

          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white tracking-tight">
                Promises vs. Reality — P1 Action Accountability
              </h2>
              {summary.asOfDate && (
                <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                  As of {summary.asOfDate}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              {/* Closed / Recovered Pill */}
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 font-medium tabular-nums">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>
                  <strong className="font-bold">{summary.closedCount}</strong>{' '}
                  {summary.asOfDate ? `Closed (${summary.asOfDate})` : 'Closed today'}
                </span>
                <span className="text-emerald-600/80 dark:text-emerald-400/80">•</span>
                <span>
                  {fmtQty(summary.closedRecoveredLitres)} L ({formatCompactRupees(summary.closedRecoveredRs)}) recovered
                </span>
              </span>

              {/* Ignored / Bleeding Pill */}
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border font-medium tabular-nums ${
                  hasEscalations
                    ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                    : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                }`}
              >
                <Flame className="w-3.5 h-3.5 shrink-0" />
                <span>
                  <strong className="font-bold">{summary.ignoredCount}</strong> Ignored
                </span>
                {summary.day2PlusIgnoredCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold">
                    {summary.day2PlusIgnoredCount} Day-2+
                  </span>
                )}
                <span>•</span>
                <span>{formatCompactRupees(summary.dailyBledRs)}/day bled</span>
                <span>•</span>
                <span>{formatCompactRupees(summary.cumulativeLossRs)} cumulative lost</span>
              </span>

              {/* Named Owners Preview */}
              {topOpenOwners.length > 0 && (
                <span className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300">
                  <UserCheck className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="font-medium">Owners:</span>
                  <span className="truncate max-w-xs sm:max-w-md">
                    {topOpenOwners.join(', ')}
                  </span>
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Right Controls: Filter Tabs + Actions */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {items.length > 0 && (
            <div
              role="tablist"
              aria-label="Filter accountability ledger items"
              className="inline-flex items-center gap-0.5 bg-slate-100 dark:bg-slate-950 p-1 rounded-lg border border-slate-200 dark:border-slate-800"
            >
              {FILTER_TABS.map((tab) => {
                const isSelected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => handleSelectTab(tab.id)}
                    className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
                      isSelected
                        ? 'bg-slate-900 dark:bg-indigo-600 text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {tab.label} ({counts[tab.id]})
                  </button>
                );
              })}
            </div>
          )}

          {onOpenAdvisor && (
            <button
              type="button"
              onClick={onOpenAdvisor}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>AI Advisor</span>
            </button>
          )}

          {items.length > 0 && (
            <button
              type="button"
              aria-expanded={isExpanded}
              onClick={() => setIsExpanded((prev) => !prev)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer"
            >
              <span>{isExpanded ? 'Hide Ledger' : `Details (${items.length})`}</span>
              {isExpanded ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Expandable Item List */}
      {isExpanded && (
        <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
          {filteredItems.length === 0 ? (
            <div className="text-xs text-slate-500 dark:text-slate-400 py-3 text-center">
              No ledger items match the selected filter.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-96 overflow-y-auto pr-1">
              {filteredItems.map((item) => {
                const isClosed = item.status === 'CLOSED';
                const isDay2Plus = !isClosed && item.ignored_days >= 2;
                const badgeClass = isClosed
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                  : isDay2Plus
                    ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                    : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800';

                return (
                  <div
                    key={item.action_key}
                    className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 flex flex-col justify-between gap-2"
                  >
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold border tabular-nums ${badgeClass}`}
                        >
                          {isClosed ? (
                            <CheckCircle2 className="w-3 h-3 shrink-0" />
                          ) : (
                            <Clock className="w-3 h-3 shrink-0" />
                          )}
                          <span>{item.counter_label}</span>
                        </span>

                        {item.state && (
                          <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                            {item.state}
                          </span>
                        )}
                      </div>

                      <p className="text-xs font-semibold text-slate-900 dark:text-white leading-snug">
                        {item.decision_title}
                      </p>

                      {item.closed_reason && isClosed && (
                        <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
                          Resolution: {item.closed_reason}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/70 dark:border-slate-800/70 text-[11px]">
                      <div className="flex flex-wrap items-center gap-1.5 text-slate-600 dark:text-slate-300">
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-medium">
                          <UserCheck className="w-3 h-3 text-slate-400" />
                          <span>{item.owner}</span>
                        </span>
                        {item.tm && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                            TM: {item.tm}
                          </span>
                        )}
                        {item.coordinator && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                            Coord: {item.coordinator}
                          </span>
                        )}
                      </div>

                      {item.erp_code && onSelectStationCode && (
                        <button
                          type="button"
                          onClick={() => onSelectStationCode(item.erp_code!)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 transition-colors cursor-pointer"
                        >
                          <span>{item.erp_code}</span>
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
