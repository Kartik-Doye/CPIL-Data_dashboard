import React, { useState, useEffect, useMemo } from 'react';
import {
  Sparkles,
  ShieldCheck,
  RefreshCw,
  KeyRound,
  TrendingUp,
  Truck,
  BarChart3,
  Briefcase,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
  Search,
  ChevronDown,
  ChevronUp,
  Award,
  MapPin,
  Users,
  Fuel,
  FileCheck2,
  Languages,
  Info,
  Clock,
  Flame,
} from 'lucide-react';
import { ActionLedgerItem, ExecutiveTelemetry, StationRecord } from '../types';
import type {
  AiAdvisorConfigStatus,
  AiProviderChoice,
  ExecutiveRecommendationReport,
} from '../engine/recommendationAdvisor';
import type {
  EvidenceRecord,
  PersonaRecommendation,
  RecommendationPersona,
} from '../engine/recommendationEvidence';

interface AIRecommendationsReportProps {
  telemetry: ExecutiveTelemetry;
  onSelectStation?: (station: StationRecord) => void;
}

type ReportSectionTab = 'decisions' | 'states' | 'tms' | 'stations' | 'evidence';
type UiLanguage = 'en' | 'hi';

const PERSONA_META: Record<
  RecommendationPersona | 'all',
  { labelEn: string; labelHi: string; badgeClass: string }
> = {
  all: {
    labelEn: 'All Perspectives',
    labelHi: 'सभी दृष्टिकोण',
    badgeClass: 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-700',
  },
  cmd: {
    labelEn: 'CMD / Board Direction',
    labelHi: 'CMD / बोर्ड दिशा',
    badgeClass: 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300 border-amber-300 dark:border-amber-700',
  },
  sales: {
    labelEn: 'Sales Head (State / TM / Station)',
    labelHi: 'सेल्स हेड (राज्य / TM / स्टेशन)',
    badgeClass: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700',
  },
  logistics: {
    labelEn: 'Logistics Hub & Tank Supply',
    labelHi: 'लॉजिस्टिक्स हब व टैंक आपूर्ति',
    badgeClass: 'bg-sky-50 text-sky-800 dark:bg-sky-950/50 dark:text-sky-300 border-sky-300 dark:border-sky-700',
  },
  analyst: {
    labelEn: 'Data Analyst & Proof Audit',
    labelHi: 'डेटा एनालिस्ट व प्रमाण ऑडिट',
    badgeClass: 'bg-indigo-50 text-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300 border-indigo-300 dark:border-indigo-700',
  },
};

export const AIRecommendationsReport: React.FC<AIRecommendationsReportProps> = ({
  telemetry,
  onSelectStation,
}) => {
  const [report, setReport] = useState<ExecutiveRecommendationReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [lang, setLang] = useState<UiLanguage>('en');
  const [sectionTab, setSectionTab] = useState<ReportSectionTab>('decisions');
  const [personaFilter, setPersonaFilter] = useState<RecommendationPersona | 'all'>('all');
  const [expandedEvidenceCardId, setExpandedEvidenceCardId] = useState<string | null>(null);
  const [stationSearch, setStationSearch] = useState('');
  const [evidenceSearch, setEvidenceSearch] = useState('');

  // Gemini AI Engine & Quota Settings Drawer
  const [showKeySettings, setShowKeySettings] = useState(false);
  const [configStatus, setConfigStatus] = useState<AiAdvisorConfigStatus | null>(null);
  const [providerPrefDraft, setProviderPrefDraft] = useState<AiProviderChoice>('gemini');
  const [geminiKeyDraft, setGeminiKeyDraft] = useState('');
  const [geminiModelDraft, setGeminiModelDraft] = useState('gemini-2.5-flash');
  const [dailyLimitDraft, setDailyLimitDraft] = useState<number>(40);
  const [autoGenDraft, setAutoGenDraft] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [configNotice, setConfigNotice] = useState<{ text: string; ok: boolean } | null>(null);

  const stationByErp = useMemo(() => {
    const map = new Map<string, StationRecord>();
    for (const s of telemetry.all_stations || []) {
      map.set(String(s.erp_code).toUpperCase(), s);
    }
    return map;
  }, [telemetry.all_stations]);

  const evidenceById = useMemo(() => {
    const map = new Map<string, EvidenceRecord>();
    for (const ev of report?.evidence_ledger || []) {
      map.set(ev.id, ev);
    }
    return map;
  }, [report]);

  const loadConfig = async () => {
    try {
      const res = await fetch('/api/recommendations/config');
      if (!res.ok) return;
      const cfg = (await res.json()) as AiAdvisorConfigStatus;
      setConfigStatus(cfg);
      setProviderPrefDraft(cfg.providerPreference);
      setGeminiModelDraft(cfg.geminiModel || 'gemini-2.5-flash');
      setDailyLimitDraft(cfg.dailyCallLimit || 40);
      setAutoGenDraft(cfg.autoGenerateOnLoad);
    } catch {
      // ignore
    }
  };

  const fetchRecommendations = async (forceRefresh = false) => {
    if (forceRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (telemetry.date) params.set('date', telemetry.date);
      if (forceRefresh) params.set('refresh', 'true');
      const res = await fetch(`/api/recommendations?${params.toString()}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || `Failed to load recommendations (HTTP ${res.status})`);
      setReport(json as ExecutiveRecommendationReport);
      void loadConfig();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void loadConfig();
  }, []);

  useEffect(() => {
    void fetchRecommendations(false);
  }, [telemetry.date, telemetry.total_sale_qty]);

  const handleSaveApiConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    setConfigNotice(null);
    try {
      const res = await fetch('/api/recommendations/config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-go-gas-email-request': 'authorized-client',
        },
        body: JSON.stringify({
          providerPreference: providerPrefDraft,
          geminiApiKey: geminiKeyDraft.trim() ? geminiKeyDraft.trim() : undefined,
          geminiModel: geminiModelDraft.trim() || 'gemini-2.5-flash',
          dailyCallLimit: dailyLimitDraft,
          autoGenerateOnLoad: autoGenDraft,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || 'Failed to save Gemini configuration.');
      setConfigStatus(json as AiAdvisorConfigStatus);
      setGeminiKeyDraft('');
      setConfigNotice({
        text: 'Saved Google Gemini configuration. Generating fresh proof-verified recommendations...',
        ok: true,
      });
      await fetchRecommendations(true);
      setShowKeySettings(false);
    } catch (err) {
      setConfigNotice({
        text: err instanceof Error ? err.message : String(err),
        ok: false,
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const fmtInt = (n: number | null | undefined) =>
    n === null || n === undefined ? '—' : Math.round(n).toLocaleString('en-IN');

  const filteredDecisions = useMemo(() => {
    if (!report) return [];
    if (personaFilter === 'all') {
      // Hide Low-confidence (<50) cards from the default combined board view; keep them in Analyst view
      return report.recommendations.filter((r) => r.confidence !== 'Low' || r.persona === 'analyst');
    }
    return report.recommendations.filter((r) => r.persona === personaFilter);
  }, [report, personaFilter]);

  const filteredStationPotentials = useMemo(() => {
    const list = report?.station_potentials || [];
    const q = stationSearch.trim().toLowerCase();
    if (!q) return list.slice(0, 60);
    return list
      .filter(
        (s) =>
          s.erp_code.toLowerCase().includes(q) ||
          s.alds_name.toLowerCase().includes(q) ||
          s.state.toLowerCase().includes(q) ||
          s.tm.toLowerCase().includes(q) ||
          s.driver.toLowerCase().includes(q),
      )
      .slice(0, 60);
  }, [report, stationSearch]);

  const filteredEvidence = useMemo(() => {
    const list = report?.evidence_ledger || [];
    const q = evidenceSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (e) =>
        e.id.toLowerCase().includes(q) ||
        e.subject.toLowerCase().includes(q) ||
        e.category.toLowerCase().includes(q) ||
        e.proof_statement.toLowerCase().includes(q),
    );
  }, [report, evidenceSearch]);

  const openStationDrawer = (erpCode?: string) => {
    if (!erpCode || !onSelectStation) return;
    const found = stationByErp.get(erpCode.toUpperCase());
    if (found) onSelectStation(found);
  };

  const findLedgerMatch = (rec: PersonaRecommendation): ActionLedgerItem | undefined => {
    const items = telemetry.action_ledger?.items || [];
    if (items.length === 0) return undefined;
    const byId = items.find((item) => item.recommendation_id && item.recommendation_id === rec.id);
    if (byId) return byId;
    if (rec.erp_code) {
      const code = rec.erp_code.trim().toUpperCase();
      const byErp = items.find((item) => (item.erp_code || '').trim().toUpperCase() === code);
      if (byErp) return byErp;
    }
    if (rec.scope_type === 'TM' && rec.tm) {
      const tmLower = rec.tm.trim().toLowerCase();
      const byTm = items.find(
        (item) => item.scope_type === 'TM' && (item.tm || '').trim().toLowerCase() === tmLower,
      );
      if (byTm) return byTm;
    }
    if (rec.scope_type === 'State' && rec.state) {
      const stUpper = rec.state.trim().toUpperCase();
      const byState = items.find(
        (item) => item.scope_type === 'State' && (item.state || '').trim().toUpperCase() === stUpper,
      );
      if (byState) return byState;
    }
    return undefined;
  };

  const renderDecisionCard = (rec: PersonaRecommendation) => {
    const pMeta = PERSONA_META[rec.persona];
    const isExpanded = expandedEvidenceCardId === rec.id;
    const useHi = lang === 'hi' && Boolean(rec.hi);

    const title = useHi ? rec.hi!.decision_title : rec.decision_title;
    const actionPlan = useHi ? rec.hi!.action_plan : rec.action_plan;
    const reasonWhy = useHi ? rec.hi!.reason_why : rec.reason_why;
    const explanation = useHi ? rec.hi!.explanation : rec.explanation;
    const proofSummary = useHi ? rec.hi!.proof_summary : rec.proof_summary;
    const projNarrative = useHi ? rec.hi!.projection_narrative : rec.what_happens_if_done.narrative;
    const ifIgnored = useHi ? rec.hi!.what_happens_if_ignored : rec.what_happens_if_ignored;
    const sopText = useHi
      ? rec.hi!.standard_operating_practice || rec.standard_operating_practice
      : rec.standard_operating_practice;

    const prioColor = rec.priority.startsWith('P1')
      ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800'
      : rec.priority.startsWith('P2')
        ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800'
        : 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';

    const cb = rec.confidence_breakdown;
    const confTooltip = `Score ${cb.score}/100 = Peers (${cb.peers_count}) + History (${cb.history_days}d) + Backtest MAPE (${cb.backtest_mape_pct !== null ? `${cb.backtest_mape_pct}%` : 'N/A'})`;
    const ledgerMatch = findLedgerMatch(rec);
    const ledgerText =
      ledgerMatch?.counter_label ||
      (ledgerMatch
        ? ledgerMatch.status === 'CLOSED'
          ? `Closed — ${fmtInt(ledgerMatch.recovered_litres)} L (₹${fmtInt(ledgerMatch.recovered_rs)}) recovered`
          : ledgerMatch.ignored_days >= 2
            ? `Ignored for ${ledgerMatch.ignored_days} days — ₹${fmtInt(ledgerMatch.cumulative_loss_rs)} lost`
            : `Day 1 Open — ₹${fmtInt(ledgerMatch.daily_impact_rs)}/day at risk`
        : null);

    return (
      <div
        key={rec.id}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 shadow-xs space-y-4 transition-all"
      >
        {/* Top Metadata & Fact/Projection Tags */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${pMeta.badgeClass}`}>
              {lang === 'hi' ? pMeta.labelHi : pMeta.labelEn}
            </span>
            <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${prioColor}`}>
              {rec.priority}
            </span>
            {ledgerMatch && ledgerText && (
              <span
                className={`inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${
                  ledgerMatch.status === 'CLOSED'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-700'
                    : ledgerMatch.ignored_days >= 2
                      ? 'bg-rose-50 text-rose-700 border-rose-300 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-700'
                      : 'bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-700'
                }`}
              >
                {ledgerMatch.status === 'CLOSED' ? (
                  <CheckCircle2 className="w-3 h-3" />
                ) : ledgerMatch.ignored_days >= 2 ? (
                  <Flame className="w-3 h-3" />
                ) : (
                  <Clock className="w-3 h-3" />
                )}
                <span>
                  {ledgerMatch.status}: {ledgerText}
                </span>
              </span>
            )}
            <span
              className={`text-[10px] font-mono font-bold uppercase px-2 py-0.5 rounded border ${
                rec.what_happens_if_done.projection_available
                  ? 'bg-violet-50 text-violet-800 border-violet-300 dark:bg-violet-950/50 dark:text-violet-300 dark:border-violet-700'
                  : 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
              }`}
            >
              {rec.what_happens_if_done.projection_available
                ? lang === 'hi'
                  ? 'तथ्य + बैकटेस्ट अनुमान (Fact + Projection)'
                  : 'Fact + Backtested Projection'
                : lang === 'hi'
                  ? 'केवल प्रमाणित तथ्य (Fact Only)'
                  : 'Measured Fact Only'}
            </span>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
              {rec.scope_type}: {rec.target_entity}
            </span>
            {rec.erp_code && stationByErp.has(rec.erp_code.toUpperCase()) && (
              <button
                type="button"
                onClick={() => openStationDrawer(rec.erp_code)}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-orange-600 dark:text-orange-400 hover:underline cursor-pointer"
              >
                <span>{lang === 'hi' ? 'स्टेशन 360° खोलें' : 'Open Station 360°'}</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            )}
          </div>

          <div
            title={confTooltip}
            className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-[11px] font-semibold cursor-help"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>
              {rec.confidence} ({rec.confidence_score}/100)
            </span>
            <Info className="w-3 h-3 opacity-75" />
          </div>
        </div>

        {/* Decision Title & Action Plan */}
        <div>
          <h3 className="text-base font-bold text-slate-900 dark:text-white leading-snug">{title}</h3>
          <div className="mt-2 p-3 rounded-lg bg-orange-50/70 dark:bg-orange-950/20 border border-orange-200/80 dark:border-orange-900/50 text-xs text-slate-800 dark:text-slate-200">
            <span className="font-bold uppercase tracking-wider text-[10px] text-orange-700 dark:text-orange-400 block mb-0.5">
              {lang === 'hi'
                ? `क्या करें (कार्ययोजना • ज़िम्मेदार: ${rec.owner})`
                : `What To Do (Data-Backed Action • Owner: ${rec.owner})`}
            </span>
            {actionPlan}
          </div>

          {sopText && (
            <div className="mt-2 px-3 py-2 rounded-lg bg-slate-100/80 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300">
              <strong className="text-slate-700 dark:text-slate-200">
                {lang === 'hi'
                  ? 'मानक परिचालन प्रक्रिया (डेटा-जनित नहीं): '
                  : 'Standard operating practice (not data-derived): '}
              </strong>
              {sopText}
            </div>
          )}
        </div>

        {/* Why, Explanation & Measured Fact Proof */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
          <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-1.5">
            <div>
              <span className="font-bold uppercase tracking-wider text-[10px] text-slate-500 dark:text-slate-400 block">
                {lang === 'hi' ? 'क्यों (तथ्य आधारित कारण)' : 'Why Now (Measured Fact)'}
              </span>
              <p className="text-slate-800 dark:text-slate-200 mt-0.5">{reasonWhy}</p>
            </div>
            <div>
              <span className="font-bold uppercase tracking-wider text-[10px] text-slate-500 dark:text-slate-400 block">
                {lang === 'hi' ? 'व्याख्या' : 'Explanation'}
              </span>
              <p className="text-slate-600 dark:text-slate-300 mt-0.5">{explanation}</p>
            </div>
          </div>

          <div className="p-3 rounded-lg bg-indigo-50/60 dark:bg-indigo-950/25 border border-indigo-200/80 dark:border-indigo-800/60 space-y-2">
            <div>
              <span className="font-bold uppercase tracking-wider text-[10px] text-indigo-700 dark:text-indigo-300 block">
                {lang === 'hi' ? 'प्रमाण (Fact — डेटाबेस से सत्यापित)' : 'Proof (Fact — Verified Against PostgreSQL)'}
              </span>
              <p className="text-slate-800 dark:text-slate-200 mt-0.5 font-medium">{proofSummary}</p>
              <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">
                Confidence basis: {cb.peers_count} peers • {cb.history_days}d history •{' '}
                {cb.backtest_mape_pct !== null ? `MAPE ${cb.backtest_mape_pct}%` : 'MAPE N/A'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[10px] font-semibold text-slate-500">Evidence IDs:</span>
              {rec.evidence_ids.map((evId) => (
                <button
                  key={evId}
                  type="button"
                  onClick={() => setExpandedEvidenceCardId(isExpanded ? null : rec.id)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono text-[10px] font-semibold bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 border border-indigo-300 dark:border-indigo-700 hover:bg-indigo-100 dark:hover:bg-indigo-900/40 cursor-pointer"
                >
                  <span>{evId}</span>
                  {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Expanded Raw Evidence Proof Drawer */}
        {isExpanded && (
          <div className="p-3 rounded-lg bg-slate-900 text-slate-100 text-xs space-y-2 border border-slate-700">
            <div className="text-[10px] font-mono uppercase tracking-wider text-emerald-400 font-semibold">
              Audited PostgreSQL Evidence Records Backing This Decision
            </div>
            {rec.evidence_ids.map((evId) => {
              const ev = evidenceById.get(evId);
              if (!ev) return null;
              return (
                <div key={ev.id} className="p-2.5 rounded bg-slate-800/90 border border-slate-700 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-bold text-amber-300">
                      {ev.id} [{ev.fact_or_projection}] — {ev.subject}
                    </span>
                    <span className="text-[10px] text-slate-400">{ev.sample_size}</span>
                  </div>
                  <p className="text-slate-200 leading-relaxed">{ev.proof_statement}</p>
                </div>
              );
            })}
          </div>
        )}

        {/* Explicit Projection vs Fact Box */}
        <div className="p-3.5 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/70 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="md:col-span-2 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-emerald-700 text-white">
                {rec.what_happens_if_done.projection_available
                  ? lang === 'hi'
                    ? 'अनुमान (Projection — तथ्य नहीं)'
                    : 'Projection (Not Guaranteed Fact)'
                  : lang === 'hi'
                    ? 'वर्तमान मापा गया प्रभाव (Fact)'
                    : 'Measured Impact Scope'}
              </span>
              <span className="text-[11px] font-mono text-emerald-800 dark:text-emerald-300">
                [{rec.what_happens_if_done.capture_evidence_id}] • {rec.what_happens_if_done.timeline}
              </span>
            </div>
            <p className="text-slate-800 dark:text-slate-200 font-medium pt-0.5">{projNarrative}</p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              <strong>Basis:</strong> {rec.what_happens_if_done.projection_basis}
            </p>
          </div>
          <div className="border-t md:border-t-0 md:border-l border-emerald-200 dark:border-emerald-800/70 pt-2 md:pt-0 md:pl-3 flex flex-col justify-between space-y-1.5">
            <div>
              <span className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400 block">
                {lang === 'hi' ? '30-दिन अनुमानित रेंज (P25–P75)' : '30-Day Projection Range (P25–P75)'}
              </span>
              {rec.what_happens_if_done.projection_available ? (
                <>
                  <div className="font-mono font-bold text-slate-900 dark:text-white text-xs">
                    +{fmtInt(rec.what_happens_if_done.conservative_litres_30d)} –{' '}
                    {fmtInt(rec.what_happens_if_done.stretch_litres_30d)} L
                  </div>
                  <div className="font-mono font-bold text-emerald-700 dark:text-emerald-300 text-sm">
                    ₹{fmtInt(rec.what_happens_if_done.conservative_rs_30d)} – ₹
                    {fmtInt(rec.what_happens_if_done.stretch_rs_30d)}
                  </div>
                </>
              ) : (
                <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                  {lang === 'hi' ? 'रेंज उपलब्ध नहीं (तथ्य कार्ड)' : 'Range not shown (see basis)'}
                </div>
              )}
            </div>
            <div className="text-[11px] text-rose-700 dark:text-rose-400">
              <strong>{lang === 'hi' ? 'कार्रवाई न होने पर: ' : 'If Ignored: '}</strong>
              {ifIgnored}
            </div>
          </div>
        </div>
      </div>
    );
  };

  const captureBt = report?.methodology?.capture_backtest;

  return (
    <div className="space-y-6">
      {/* Explicit Status Banners for Evidence-Only Mode or Daily Quota Exhaustion */}
      {report?.no_ai_key_mode && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 rounded-xl px-4 py-3 text-xs text-amber-900 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <strong>No Gemini API key — Evidence-Only Mode:</strong> Showing 100% deterministic PostgreSQL recommendations in English &amp; हिंदी. Add <code className="font-mono">GEMINI_API_KEY</code> in <code className="font-mono">.env</code> or Gemini Settings to enable LLM synthesis.
          </div>
          <button
            type="button"
            onClick={() => setShowKeySettings(true)}
            className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold shrink-0 cursor-pointer"
          >
            Add Gemini Key
          </button>
        </div>
      )}

      {report?.quota_exhausted_mode && (
        <div className="bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 rounded-xl px-4 py-3 text-xs text-rose-900 dark:text-rose-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <strong>Daily Gemini Quota Reached:</strong> All configured daily Gemini calls ({report.quota_status.dailyLimit}/day) have been used today. Serving verified evidence-only recommendations until midnight IST reset.
          </div>
          <button
            type="button"
            onClick={() => setShowKeySettings(true)}
            className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold shrink-0 cursor-pointer"
          >
            Adjust Quota Limit
          </button>
        </div>
      )}

      {/* Top Executive Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="p-3 rounded-xl bg-gradient-to-br from-indigo-600 to-orange-500 text-white shadow-sm shrink-0">
              <Sparkles className="w-6 h-6" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                  {lang === 'hi'
                    ? 'AI रणनीतिक निर्णय एवं बिक्री क्षमता सलाहकार'
                    : 'AI Strategic Decision & Growth Potential Advisor'}
                </h2>
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Strict All-Numbers Verifier v2
                </span>
                {report && (
                  <span className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                    {report.engine_used === 'gemini'
                      ? `Google Gemini (${report.model_used})`
                      : 'Evidence-Only Engine v2'}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                {lang === 'hi'
                  ? `तारीख ${telemetry.date} के लिए CMD, सेल्स हेड, लॉजिस्टिक्स हब और डेटा एनालिस्ट रिपोर्ट। प्रत्येक आँकड़ा PostgreSQL से गणना कर प्रमाणित किया गया है।`
                  : `CMD, Sales Head, Logistics Hub, and Data Analyst intelligence for ${telemetry.date}. Every number is computed from PostgreSQL history and checked before display.`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* English / हिंदी Toggle */}
            <div className="inline-flex rounded-lg border border-slate-300 dark:border-slate-700 overflow-hidden text-xs font-semibold">
              <button
                type="button"
                onClick={() => setLang('en')}
                className={`inline-flex items-center gap-1 px-3 py-2 cursor-pointer ${
                  lang === 'en'
                    ? 'bg-slate-900 text-white dark:bg-orange-600'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
                }`}
              >
                <Languages className="w-3.5 h-3.5" />
                <span>English</span>
              </button>
              <button
                type="button"
                onClick={() => setLang('hi')}
                className={`px-3 py-2 cursor-pointer ${
                  lang === 'hi'
                    ? 'bg-slate-900 text-white dark:bg-orange-600'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
                }`}
              >
                हिंदी
              </button>
            </div>

            <button
              type="button"
              onClick={() => fetchRecommendations(true)}
              disabled={loading || refreshing}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-orange-600 hover:bg-orange-500 disabled:bg-slate-400 text-white transition-colors cursor-pointer shadow-xs"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{refreshing ? 'Verifying...' : lang === 'hi' ? 'पुनः विश्लेषण' : 'Regenerate'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowKeySettings((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                configStatus?.hasGeminiKey
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                  : 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border-indigo-300 dark:border-indigo-800'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>
                {configStatus?.hasGeminiKey ? 'Gemini Key Active' : 'Setup Gemini Key'}
              </span>
            </button>
          </div>
        </div>

        {/* Inline Google Gemini API Key + Daily Quota Configuration */}
        {showKeySettings && (
          <form
            onSubmit={handleSaveApiConfig}
            className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3 text-xs"
          >
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="text-[11px] text-slate-600 dark:text-slate-300">
                <strong>Google Gemini &amp; Quota Guard:</strong> Supports both AI Studio (<code className="font-mono">AIza...</code>) and Vertex AI Express (<code className="font-mono">AQ....</code>) keys from root <code className="font-mono">.env</code>. Zero personal phone/email data is sent, 429 rate-limits retry with 2s/8s back-off, and daily calls are capped (Today: {configStatus?.quota.geminiCallsUsed ?? 0}/{configStatus?.quota.dailyLimit ?? 40}).
              </div>
              <label className="inline-flex items-center gap-2 shrink-0 font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoGenDraft}
                  onChange={(e) => setAutoGenDraft(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Auto-generate on startup &amp; upload</span>
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="space-y-1">
                <span className="font-semibold text-slate-700 dark:text-slate-300 block">Engine Mode</span>
                <select
                  value={providerPrefDraft}
                  onChange={(e) => setProviderPrefDraft(e.target.value as AiProviderChoice)}
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs"
                >
                  <option value="gemini">Google Gemini + Strict Proof Verifier</option>
                  <option value="deterministic">Evidence-Only Mode (No API Call)</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className="font-semibold text-slate-700 dark:text-slate-300 block">
                  Gemini API Key {configStatus?.hasGeminiKey ? `(${configStatus.geminiKeyMasked})` : ''}
                </span>
                <input
                  type="password"
                  placeholder={configStatus?.hasGeminiKey ? 'Active in .env • enter to override' : 'AIza... or AQ....'}
                  value={geminiKeyDraft}
                  onChange={(e) => setGeminiKeyDraft(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white font-mono text-xs"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold text-slate-700 dark:text-slate-300 block">Gemini Model</span>
                <input
                  type="text"
                  value={geminiModelDraft}
                  onChange={(e) => setGeminiModelDraft(e.target.value)}
                  placeholder="gemini-2.5-flash"
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white font-mono text-xs"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold text-slate-700 dark:text-slate-300 block">Daily Call Cap</span>
                <div className="flex gap-2">
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={dailyLimitDraft}
                    onChange={(e) => setDailyLimitDraft(Number(e.target.value) || 40)}
                    className="min-w-0 flex-1 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white font-mono text-xs"
                  />
                  <button
                    type="submit"
                    disabled={savingConfig}
                    className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer shrink-0"
                  >
                    {savingConfig ? 'Saving...' : 'Save'}
                  </button>
                </div>
              </label>
            </div>
          </form>
        )}

        {configNotice && (
          <div
            className={`text-xs px-3 py-2 rounded-lg border ${
              configNotice.ok
                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
            }`}
          >
            {configNotice.text}
          </div>
        )}

        {/* Board Memo */}
        {report && (
          <div className="p-4 rounded-xl bg-slate-900 text-white space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono uppercase tracking-wider text-orange-400">
              <span>
                {lang === 'hi'
                  ? `CMD एवं बोर्ड कार्यकारी सारांश (${report.date})`
                  : `CMD & Board Executive Synthesis (${report.date})`}
              </span>
              <span>
                {report.cache_hit ? 'Cached • ' : ''}
                {new Date(report.generated_at).toLocaleString('en-IN')}
              </span>
            </div>
            <p className="text-xs sm:text-sm text-slate-100 leading-relaxed">
              {lang === 'hi' ? report.executive_board_memo_hi : report.executive_board_memo}
            </p>
          </div>
        )}
      </div>

      {loading && !report && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-12 flex flex-col items-center justify-center gap-3">
          <RefreshCw className="w-7 h-7 animate-spin text-orange-500" />
          <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
            Backtesting 120-Day Capture Rates &amp; Verifying Multi-Persona Proofs...
          </p>
        </div>
      )}

      {error && (
        <div className="bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-xl p-4 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {report && (
        <>
          {/* 4 Quantified Fact & Projection KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 shadow-xs">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span className="font-semibold">Measured Daily Gap [Fact]</span>
                <TrendingUp className="w-4 h-4 text-emerald-500" />
              </div>
              <div className="mt-2 text-2xl font-extrabold text-slate-900 dark:text-white font-mono">
                +{fmtInt(report.network_summary.total_verified_daily_upside_lpd)} L/d
              </div>
              <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Chronic zero-sale lost: ₹{fmtInt(report.network_summary.chronic_zero_lost_revenue_rs)}
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 shadow-xs">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span className="font-semibold">30-Day Range [Projection]</span>
                <Award className="w-4 h-4 text-orange-500" />
              </div>
              {report.network_summary.projection_available ? (
                <>
                  <div className="mt-2 text-lg font-extrabold text-orange-600 dark:text-orange-400 font-mono">
                    ₹{fmtInt(report.network_summary.total_conservative_30d_rs)} – ₹
                    {fmtInt(report.network_summary.total_stretch_30d_rs)}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                    Backtested P25–P75 capture (n={captureBt?.sample_count ?? 0})
                  </div>
                </>
              ) : (
                <>
                  <div className="mt-2 text-sm font-bold text-slate-600 dark:text-slate-300">
                    Range not shown (n={captureBt?.sample_count ?? 0} &lt; 20)
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">Zero-assumption history guard</div>
                </>
              )}
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 shadow-xs">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span className="font-semibold">Urgent Refill Risk [Fact]</span>
                <Truck className="w-4 h-4 text-sky-500" />
              </div>
              <div className="mt-2 text-2xl font-extrabold text-sky-700 dark:text-sky-400 font-mono">
                ₹{fmtInt(report.network_summary.urgent_daily_revenue_at_risk_rs)}/d
              </div>
              <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                {report.network_summary.urgent_refill_stations_count} active stations &le;2.2d cover
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 shadow-xs">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span className="font-semibold">Proof &amp; Quota Audit</span>
                <FileCheck2 className="w-4 h-4 text-indigo-500" />
              </div>
              <div className="mt-2 text-2xl font-extrabold text-indigo-700 dark:text-indigo-300 font-mono">
                {report.evidence_ledger.length} Proofs
              </div>
              <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                {report.verification_audit.rejected_unbacked_cards} unbacked blocked • Gemini Quota{' '}
                {report.quota_status.geminiCallsUsed}/{report.quota_status.dailyLimit}
              </div>
            </div>
          </div>

          {/* Primary Section Tabs */}
          <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
            {[
              { id: 'decisions' as const, label: `Executive Decisions (${report.recommendations.length})`, icon: <Briefcase className="w-3.5 h-3.5" /> },
              { id: 'states' as const, label: `State Potential (${report.state_potentials.length})`, icon: <MapPin className="w-3.5 h-3.5" /> },
              { id: 'tms' as const, label: `TM Potential & Recovery (${report.tm_potentials.length})`, icon: <Users className="w-3.5 h-3.5" /> },
              { id: 'stations' as const, label: `Station & Tank Ceilings (${report.station_potentials.length})`, icon: <Fuel className="w-3.5 h-3.5" /> },
              { id: 'evidence' as const, label: `Analyst Method & Proof Ledger (${report.evidence_ledger.length})`, icon: <BarChart3 className="w-3.5 h-3.5" /> },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSectionTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  sectionTab === tab.id
                    ? 'bg-slate-900 text-white dark:bg-orange-600'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          {/* SECTION 1: MULTI-PERSONA EXECUTIVE DECISIONS */}
          {sectionTab === 'decisions' && (
            <div className="space-y-4">
              {telemetry.action_ledger && (
                <div className="rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="font-bold text-slate-800 dark:text-slate-200">
                      Action Memory Ledger ({telemetry.action_ledger.asOfDate}):
                    </span>
                    <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                      {telemetry.action_ledger.closedCount} Closed (₹{fmtInt(telemetry.action_ledger.closedRecoveredRs)} / {fmtInt(telemetry.action_ledger.closedRecoveredLitres)} L recovered)
                    </span>
                    <span className="font-mono font-semibold text-rose-700 dark:text-rose-400">
                      {telemetry.action_ledger.ignoredCount} Open ({telemetry.action_ledger.day2PlusIgnoredCount} Day 2+, ₹{fmtInt(telemetry.action_ledger.dailyBledRs)}/day at risk)
                    </span>
                  </div>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                {(['all', 'cmd', 'sales', 'logistics', 'analyst'] as const).map((pKey) => {
                  const count =
                    pKey === 'all'
                      ? report.recommendations.filter((r) => r.confidence !== 'Low' || r.persona === 'analyst').length
                      : report.recommendations.filter((r) => r.persona === pKey).length;
                  const active = personaFilter === pKey;
                  return (
                    <button
                      key={pKey}
                      type="button"
                      onClick={() => setPersonaFilter(pKey)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                        active
                          ? 'bg-orange-600 text-white border-orange-600 shadow-xs'
                          : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:border-orange-400'
                      }`}
                    >
                      {lang === 'hi' ? PERSONA_META[pKey].labelHi : PERSONA_META[pKey].labelEn} ({count})
                    </button>
                  );
                })}
              </div>

              <div className="space-y-4">{filteredDecisions.map(renderDecisionCard)}</div>
            </div>
          )}

          {/* SECTION 2: STATE POTENTIAL MATRIX (WITH FORECAST VS TARGET %) */}
          {sectionTab === 'states' && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-xs">
              <div className="p-4 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  State-Wise Potential, 7d Forecast vs Target %, &amp; Elasticity Matrix
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                      <th className="p-3 font-semibold">State</th>
                      <th className="p-3 font-semibold text-right">Active / Total</th>
                      <th className="p-3 font-semibold text-right">Current vs Target (L/d)</th>
                      <th className="p-3 font-semibold text-right">7d Forecast vs Target</th>
                      <th className="p-3 font-semibold text-right">RSP Gap / Elasticity</th>
                      <th className="p-3 font-semibold text-right">Measured Gap (L/d)</th>
                      <th className="p-3 font-semibold text-right">30d Projection (₹)</th>
                      <th className="p-3 font-semibold">Primary Driver &amp; Proof</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {report.state_potentials.map((st) => (
                      <tr key={st.state} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                        <td className="p-3 font-bold text-slate-900 dark:text-white">{st.state}</td>
                        <td className="p-3 text-right font-mono">
                          {st.active_stations}/{st.stations_count}
                          {st.zero_sale_count > 0 && (
                            <span className="ml-1 text-[10px] text-rose-600 dark:text-rose-400">
                              ({st.zero_sale_count} zero)
                            </span>
                          )}
                        </td>
                        <td className="p-3 text-right font-mono">
                          <div className="font-semibold">{fmtInt(st.current_sale_lpd)} L</div>
                          <div className="text-[10px] text-slate-500">Tgt: {fmtInt(st.daily_target_lpd)} L</div>
                        </td>
                        <td className="p-3 text-right font-mono">
                          {st.forecast_vs_target_pct !== null ? (
                            <>
                              <span
                                className={
                                  st.forecast_vs_target_pct >= 100
                                    ? 'font-bold text-emerald-600'
                                    : 'font-bold text-amber-600'
                                }
                              >
                                {st.forecast_vs_target_pct}%
                              </span>
                              <span className="block text-[10px] text-slate-500">
                                {fmtInt(st.next_7d_forecast_lpd)} L/d fcst
                              </span>
                            </>
                          ) : (
                            <span className="text-slate-400">N/A</span>
                          )}
                        </td>
                        <td className="p-3 text-right font-mono">
                          <div>₹{st.collection_gap_per_l.toFixed(2)}/L</div>
                          <div className="text-[10px] text-slate-500">
                            Elast: {st.price_elasticity !== null ? st.price_elasticity : 'N/A'}
                          </div>
                        </td>
                        <td className="p-3 text-right font-mono font-bold text-emerald-700 dark:text-emerald-400">
                          +{fmtInt(st.verified_upside_lpd)} L/d
                        </td>
                        <td className="p-3 text-right font-mono font-bold text-orange-600 dark:text-orange-400">
                          {st.projection_available
                            ? `₹${fmtInt(st.conservative_30d_rs)} – ₹${fmtInt(st.stretch_30d_rs)}`
                            : 'Range not shown'}
                        </td>
                        <td className="p-3">
                          <span className="font-medium text-slate-800 dark:text-slate-200">{st.primary_driver}</span>
                          <span className="ml-1.5 font-mono text-[10px] text-indigo-600 dark:text-indigo-400">
                            [{st.evidence_id}]
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SECTION 3: TM POTENTIAL + ZERO-SALE RECOVERY SPEED */}
          {sectionTab === 'tms' && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-xs">
              <div className="p-4 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Territory Manager Potential, Zero-Sale Recovery Speed &amp; Target Revisions
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                      <th className="p-3 font-semibold">Territory Manager</th>
                      <th className="p-3 font-semibold text-right">Stns</th>
                      <th className="p-3 font-semibold text-right">Current vs Target</th>
                      <th className="p-3 font-semibold text-right">Ach % / 3M</th>
                      <th className="p-3 font-semibold text-right">Zero-Sale Recovery Speed</th>
                      <th className="p-3 font-semibold text-right">Measured Gap</th>
                      <th className="p-3 font-semibold text-right">New Benchmark</th>
                      <th className="p-3 font-semibold text-right">30d Projection (₹)</th>
                      <th className="p-3 font-semibold">Priority Stations</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {report.tm_potentials.map((tm) => (
                      <tr key={tm.tm} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                        <td className="p-3">
                          <div className="font-bold text-slate-900 dark:text-white">{tm.tm}</div>
                          <div className="text-[10px] text-slate-500">
                            Coord: {tm.coordinator} • {tm.evidence_id}
                          </div>
                        </td>
                        <td className="p-3 text-right font-mono">
                          {tm.stations_count}
                          {tm.zero_sale_count > 0 && (
                            <span className="block text-[10px] text-rose-600">({tm.zero_sale_count} zero)</span>
                          )}
                        </td>
                        <td className="p-3 text-right font-mono">
                          <div className="font-semibold text-slate-900 dark:text-white">
                            {fmtInt(tm.current_sale_lpd)} L
                          </div>
                          <div className="text-[10px] text-slate-500">Tgt: {fmtInt(tm.daily_target_lpd)} L</div>
                        </td>
                        <td className="p-3 text-right font-mono">
                          <span
                            className={
                              tm.achievement_pct >= 100
                                ? 'text-emerald-600 font-bold'
                                : 'text-amber-600 font-bold'
                            }
                          >
                            {tm.achievement_pct.toFixed(1)}%
                          </span>
                          <span className="block text-[10px] text-slate-500">
                            3M: {tm.three_month_change_pct >= 0 ? '+' : ''}
                            {tm.three_month_change_pct}%
                          </span>
                        </td>
                        <td className="p-3 text-right font-mono">
                          {tm.median_zero_recovery_days !== null ? (
                            <>
                              <span className="font-bold text-slate-900 dark:text-white">
                                {tm.median_zero_recovery_days}d median
                              </span>
                              <span className="block text-[10px] text-slate-500">
                                ({tm.zero_recovery_episodes} episodes)
                              </span>
                            </>
                          ) : (
                            <span className="text-slate-400">No episodes</span>
                          )}
                        </td>
                        <td className="p-3 text-right font-mono font-bold text-emerald-700 dark:text-emerald-400">
                          +{fmtInt(tm.verified_upside_lpd)} L/d
                        </td>
                        <td className="p-3 text-right font-mono">
                          <div className="font-bold text-indigo-700 dark:text-indigo-300">
                            {fmtInt(tm.recommended_new_target_lpd)} L/d
                          </div>
                          <span
                            className={`inline-block text-[10px] px-1.5 rounded font-sans font-semibold ${
                              tm.can_raise_target
                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                                : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                            }`}
                          >
                            {tm.can_raise_target ? 'Raise Target' : 'Recover Gap'}
                          </span>
                        </td>
                        <td className="p-3 text-right font-mono font-bold text-orange-600 dark:text-orange-400">
                          {tm.projection_available
                            ? `₹${fmtInt(tm.conservative_30d_rs)} – ₹${fmtInt(tm.stretch_30d_rs)}`
                            : 'Range not shown'}
                        </td>
                        <td className="p-3">
                          <div className="flex flex-wrap gap-1">
                            {tm.top_station_codes.map((code) => (
                              <button
                                key={code}
                                type="button"
                                onClick={() => openStationDrawer(code)}
                                className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px] font-semibold text-orange-600 dark:text-orange-400 hover:underline cursor-pointer"
                              >
                                {code}
                              </button>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SECTION 4: STATION POTENTIAL & OBSERVED THROUGHPUT CEILINGS */}
          {sectionTab === 'stations' && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-xs">
              <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Station-Wise Untapped Potential &amp; Observed 7-Day Ceilings
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Ceiling = max(station best 7d avg, same-tank peer P90 best 7d avg), bounded by physical tank volume.
                  </p>
                </div>
                <div className="relative w-full sm:w-64">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={stationSearch}
                    onChange={(e) => setStationSearch(e.target.value)}
                    placeholder="Filter ERP, station, state, TM..."
                    className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                  />
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                      <th className="p-3 font-semibold">Station (ERP)</th>
                      <th className="p-3 font-semibold">Peer Cohort</th>
                      <th className="p-3 font-semibold text-right">Tank / Dip / Ullage</th>
                      <th className="p-3 font-semibold text-right">Current / 7d Avg</th>
                      <th className="p-3 font-semibold text-right">Peer P50 / Observed Ceiling</th>
                      <th className="p-3 font-semibold text-right">Measured Gap</th>
                      <th className="p-3 font-semibold text-right">30d Projection (₹)</th>
                      <th className="p-3 font-semibold">Confidence &amp; Driver</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredStationPotentials.map((sp) => (
                      <tr
                        key={sp.erp_code}
                        onClick={() => openStationDrawer(sp.erp_code)}
                        className="hover:bg-orange-50/50 dark:hover:bg-slate-800/60 cursor-pointer"
                      >
                        <td className="p-3">
                          <div className="font-bold text-slate-900 dark:text-white">
                            {sp.erp_code} — {sp.alds_name}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {sp.state} • TM: {sp.tm} • {sp.evidence_id}
                          </div>
                        </td>
                        <td className="p-3">
                          <div className="font-medium text-slate-700 dark:text-slate-300">
                            {sp.peer_cohort_label}
                          </div>
                          <div className="text-[10px] text-slate-500">n = {sp.peer_count} peers</div>
                        </td>
                        <td className="p-3 text-right font-mono">
                          <div className="font-semibold">{sp.tank_cap_label}</div>
                          <div className="text-[10px] text-slate-500">
                            Dip {fmtInt(sp.closing_dip_ltr)} L • Ullage {fmtInt(sp.available_ullage_ltr)} L
                          </div>
                        </td>
                        <td className="p-3 text-right font-mono">
                          <div className={sp.current_sale_lpd === 0 ? 'text-rose-600 font-bold' : 'font-semibold'}>
                            {fmtInt(sp.current_sale_lpd)} L
                          </div>
                          <div className="text-[10px] text-slate-500">7d: {fmtInt(sp.rolling_7d_lpd)} L/d</div>
                        </td>
                        <td className="p-3 text-right font-mono">
                          <div>P50: {fmtInt(sp.peer_median_lpd)} L/d</div>
                          <div className="text-[10px] text-indigo-600 dark:text-indigo-400">
                            Ceiling: {fmtInt(sp.observed_ceiling_lpd)} L/d
                          </div>
                        </td>
                        <td className="p-3 text-right font-mono font-bold text-emerald-700 dark:text-emerald-400">
                          +{fmtInt(sp.upside_lpd)} L/d
                        </td>
                        <td className="p-3 text-right font-mono font-bold text-orange-600 dark:text-orange-400">
                          {sp.projection_available
                            ? `₹${fmtInt(sp.conservative_30d_rs)} – ₹${fmtInt(sp.stretch_30d_rs)}`
                            : 'Range not shown'}
                        </td>
                        <td className="p-3">
                          <span className="font-semibold text-slate-800 dark:text-slate-200 block">
                            {sp.driver}
                          </span>
                          <span className="text-[10px] text-slate-500">
                            Conf: {sp.confidence} ({sp.confidence_breakdown.score}/100)
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SECTION 5: ANALYST METHODOLOGY PANEL, CHECKER REJECTION LOG & PROOF LEDGER */}
          {sectionTab === 'evidence' && (
            <div className="space-y-4">
              {/* Dedicated Method & Proof Governance Panel */}
              <div className="bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800/70 rounded-xl p-5 space-y-3 text-xs">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    Data Analyst Methodology &amp; Strict Checker Governance
                  </h3>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1">
                    <div className="font-bold text-indigo-700 dark:text-indigo-300">
                      1. Measured Capture Rate [EV-METHOD-CAPTURE]
                    </div>
                    <p className="text-slate-700 dark:text-slate-300">
                      Sample size: <strong>n = {captureBt?.sample_count ?? 0}</strong> across anchors{' '}
                      <span className="font-mono">{captureBt?.anchors_tested.join(', ') || 'none'}</span>.
                    </p>
                    {captureBt?.sufficient_history ? (
                      <p className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                        P25 = {((captureBt.conservative_p25 || 0) * 100).toFixed(1)}% • P50 ={' '}
                        {((captureBt.median_p50 || 0) * 100).toFixed(1)}% • P75 ={' '}
                        {((captureBt.stretch_p75 || 0) * 100).toFixed(1)}%
                      </p>
                    ) : (
                      <p className="text-amber-700 dark:text-amber-400 font-semibold">
                        n &lt; 20: 30-day projection ranges suppressed.
                      </p>
                    )}
                  </div>

                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1">
                    <div className="font-bold text-indigo-700 dark:text-indigo-300">
                      2. Observed Ceiling &amp; Confidence Rules
                    </div>
                    <p className="font-mono text-[11px] text-slate-700 dark:text-slate-300">
                      {report.methodology.ceiling_rule}
                    </p>
                    <p className="font-mono text-[11px] text-slate-500">
                      {report.methodology.confidence_formula}
                    </p>
                  </div>

                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1">
                    <div className="font-bold text-indigo-700 dark:text-indigo-300">
                      3. Strict All-Fields Checker Audit
                    </div>
                    <p className="text-slate-700 dark:text-slate-300">
                      AI evaluated: <strong>{report.verification_audit.ai_candidates_evaluated}</strong> • Accepted:{' '}
                      <strong>{report.verification_audit.verified_ai_cards_accepted}</strong> • Rejected:{' '}
                      <strong>{report.verification_audit.rejected_unbacked_cards}</strong> • Hindi fallbacks:{' '}
                      <strong>{report.verification_audit.hindi_fallbacks_triggered}</strong>
                    </p>
                  </div>
                </div>

                {report.verification_audit.rejection_reasons.length > 0 && (
                  <div className="p-3 rounded-lg bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 space-y-1">
                    <div className="font-bold text-rose-800 dark:text-rose-300">
                      Checker Rejection &amp; Fallback Log:
                    </div>
                    <ul className="list-disc pl-5 text-[11px] text-rose-700 dark:text-rose-300 space-y-0.5">
                      {report.verification_audit.rejection_reasons.map((reason, idx) => (
                        <li key={idx}>{reason}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-3">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Complete Evidence Ledger ({filteredEvidence.length})
                </h4>
                <div className="relative w-full sm:w-64">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={evidenceSearch}
                    onChange={(e) => setEvidenceSearch(e.target.value)}
                    placeholder="Search EV-ID, state, station..."
                    className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {filteredEvidence.map((ev) => (
                  <div
                    key={ev.id}
                    className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-bold text-indigo-700 dark:text-indigo-300 px-2 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800">
                        {ev.id} [{ev.fact_or_projection}]
                      </span>
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        {ev.category}
                      </span>
                    </div>
                    <div className="font-bold text-slate-900 dark:text-white">{ev.subject}</div>
                    <div className="text-[11px] text-slate-500">{ev.sample_size}</div>
                    <p className="text-slate-700 dark:text-slate-300 leading-relaxed">{ev.proof_statement}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
