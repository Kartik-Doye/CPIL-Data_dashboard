import fs from 'node:fs';
import path from 'node:path';
import { ExecutiveTelemetry } from '../types.js';
import { normalizeStateCode, VALID_INDIAN_STATES } from './analyticsViews.js';
import { parseTankCapacityLitres } from './tanker.js';
import {
  buildRecommendationEvidencePack,
  computeEvidenceConfidence,
  EvidencePack,
  EvidenceRecord,
  LocalizedCardText,
  MethodologySummary,
  PersonaRecommendation,
  RecommendationPersona,
} from './recommendationEvidence.js';
import {
  HistoricalRecommendationSummary,
  loadHistoricalRecommendationMetricsFromDb,
} from './recommendationHistory.js';
import { query, queryLoader, isLoaderConfigured } from './db.js';
import { atomicWriteJson } from './asyncFileStore.js';
import { getSettingSync, setSettingFireAndForget } from './runtimeSettingsStore.js';
import { resolveProjectRoot } from './projectRoot.js';

const RECOMMENDATIONS_CACHE_PATH = path.join(resolveProjectRoot(import.meta.url), '.ai_recommendations_cache.json');

export type AiProviderChoice = 'gemini' | 'deterministic';

export interface AiAdvisorRuntimeConfig {
  providerPreference?: AiProviderChoice;
  geminiApiKey?: string;
  geminiModel?: string;
  autoGenerateOnLoad?: boolean;
  dailyCallLimit?: number;
}

export interface DailyAiQuotaStatus {
  date: string;
  dailyLimit: number;
  geminiCallsUsed: number;
  geminiQuotaExhausted: boolean;
}

export interface AiAdvisorConfigStatus {
  providerPreference: AiProviderChoice;
  hasGeminiKey: boolean;
  geminiKeyMasked: string;
  geminiEndpointType: 'vertex_express' | 'ai_studio' | 'none';
  geminiModel: string;
  autoGenerateOnLoad: boolean;
  dailyCallLimit: number;
  quota: DailyAiQuotaStatus;
}

export interface VerificationAuditSummary {
  ai_candidates_evaluated: number;
  verified_ai_cards_accepted: number;
  rejected_unbacked_cards: number;
  hindi_fallbacks_triggered: number;
  deterministic_cards_included: number;
  rejection_reasons: string[];
  zero_assumption_enforced: boolean;
}

export interface ExecutiveRecommendationReport {
  date: string;
  generated_at: string;
  cache_hit: boolean;
  engine_used: 'gemini' | 'deterministic_evidence';
  model_used: string;
  no_ai_key_mode: boolean;
  quota_exhausted_mode: boolean;
  quota_status: DailyAiQuotaStatus;
  fallback_note?: string;
  executive_board_memo: string;
  executive_board_memo_hi: string;
  methodology: MethodologySummary;
  verification_audit: VerificationAuditSummary;
  network_summary: EvidencePack['network_summary'];
  recommendations: PersonaRecommendation[];
  state_potentials: EvidencePack['state_potentials'];
  tm_potentials: EvidencePack['tm_potentials'];
  station_potentials: EvidencePack['station_potentials'];
  logistics_opportunities: EvidencePack['logistics_opportunities'];
  evidence_ledger: EvidenceRecord[];
}

function maskApiKey(key: string): string {
  const clean = key.trim();
  if (!clean) return '';
  if (clean.length <= 8) return '••••••••';
  return `${clean.slice(0, 6)}••••••${clean.slice(-4)}`;
}

function detectGeminiEndpointType(key: string): 'vertex_express' | 'ai_studio' | 'none' {
  const clean = key.trim();
  if (!clean) return 'none';
  return clean.startsWith('AQ.') ? 'vertex_express' : 'ai_studio';
}

function currentIstDateStr(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

interface DiskQuotaRecord {
  date: string;
  geminiCalls: number;
}

function readDiskAdvisorConfig(): AiAdvisorRuntimeConfig {
  return getSettingSync<AiAdvisorRuntimeConfig>('ai_advisor_config', {});
}

function readDailyQuotaUsage(dailyLimit: number, hasGem: boolean): DailyAiQuotaStatus {
  const today = currentIstDateStr();
  const raw = getSettingSync<DiskQuotaRecord | undefined>('ai_advisor_daily_quota', undefined);
  const gemUsed = raw && raw.date === today ? Number(raw.geminiCalls) || 0 : 0;
  const gemEx = hasGem && gemUsed >= dailyLimit;

  return {
    date: today,
    dailyLimit,
    geminiCallsUsed: gemUsed,
    geminiQuotaExhausted: gemEx,
  };
}

function incrementDailyGeminiUsage(): void {
  const today = currentIstDateStr();
  const existing = getSettingSync<DiskQuotaRecord | undefined>('ai_advisor_daily_quota', undefined);
  const raw: DiskQuotaRecord =
    existing && existing.date === today
      ? { date: today, geminiCalls: (Number(existing.geminiCalls) || 0) + 1 }
      : { date: today, geminiCalls: 1 };
  setSettingFireAndForget('ai_advisor_daily_quota', raw, 'ai-advisor');
}

export function saveAiAdvisorRuntimeConfig(update: AiAdvisorRuntimeConfig, updatedBy = 'admin'): AiAdvisorConfigStatus {
  const existing = getSettingSync<AiAdvisorRuntimeConfig>('ai_advisor_config', {});

  const nextProvider: AiProviderChoice =
    update.providerPreference === 'deterministic'
      ? 'deterministic'
      : update.providerPreference === 'gemini'
        ? 'gemini'
        : existing.providerPreference === 'deterministic'
          ? 'deterministic'
          : 'gemini';

  const nextGeminiKey =
    update.geminiApiKey !== undefined
      ? update.geminiApiKey === '__CLEAR__'
        ? ''
        : update.geminiApiKey.trim()
      : existing.geminiApiKey || '';

  const nextLimit =
    update.dailyCallLimit !== undefined && Number(update.dailyCallLimit) >= 1
      ? Math.min(500, Math.round(Number(update.dailyCallLimit)))
      : existing.dailyCallLimit ?? 40;

  const nextCfg: AiAdvisorRuntimeConfig = {
    providerPreference: nextProvider,
    geminiApiKey: nextGeminiKey,
    geminiModel: (update.geminiModel ?? existing.geminiModel ?? 'gemini-2.5-flash').trim() || 'gemini-2.5-flash',
    autoGenerateOnLoad:
      update.autoGenerateOnLoad !== undefined
        ? Boolean(update.autoGenerateOnLoad)
        : existing.autoGenerateOnLoad !== undefined
          ? Boolean(existing.autoGenerateOnLoad)
          : true,
    dailyCallLimit: nextLimit,
  };

  setSettingFireAndForget('ai_advisor_config', nextCfg, updatedBy);
  return getAiAdvisorConfigStatus();
}

const RETIRED_GEMINI_MODELS = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-flash-latest',
  'gemini-1.5-pro',
  'gemini-1.5-pro-latest',
  'gemini-pro',
  'gemini-2.5-flash-lite',
]);

function normalizeGeminiModelName(rawModel?: string): string {
  const cleaned = (rawModel || '').trim();
  if (!cleaned || RETIRED_GEMINI_MODELS.has(cleaned.toLowerCase())) {
    return 'gemini-2.5-flash';
  }
  return cleaned;
}

function resolveAdvisorSecrets() {
  const disk = readDiskAdvisorConfig();
  const geminiKey = (disk.geminiApiKey || process.env.GEMINI_API_KEY || '').trim();
  const geminiModel = normalizeGeminiModelName(disk.geminiModel || process.env.GEMINI_MODEL || 'gemini-2.5-flash');
  const prefRaw = (disk.providerPreference || process.env.AI_PROVIDER_PREFERENCE || 'gemini').trim().toLowerCase();
  const providerPreference: AiProviderChoice = prefRaw === 'deterministic' ? 'deterministic' : 'gemini';
  const autoGenerateOnLoad = disk.autoGenerateOnLoad !== undefined ? Boolean(disk.autoGenerateOnLoad) : true;
  const dailyCallLimit =
    disk.dailyCallLimit && disk.dailyCallLimit >= 1
      ? disk.dailyCallLimit
      : Number(process.env.AI_DAILY_CALL_LIMIT) >= 1
        ? Number(process.env.AI_DAILY_CALL_LIMIT)
        : 40;

  return {
    providerPreference,
    geminiKey,
    geminiModel,
    autoGenerateOnLoad,
    dailyCallLimit,
  };
}

export function getAiAdvisorConfigStatus(): AiAdvisorConfigStatus {
  const cfg = resolveAdvisorSecrets();
  const quota = readDailyQuotaUsage(cfg.dailyCallLimit, Boolean(cfg.geminiKey));
  return {
    providerPreference: cfg.providerPreference,
    hasGeminiKey: Boolean(cfg.geminiKey),
    geminiKeyMasked: maskApiKey(cfg.geminiKey),
    geminiEndpointType: detectGeminiEndpointType(cfg.geminiKey),
    geminiModel: cfg.geminiModel,
    autoGenerateOnLoad: cfg.autoGenerateOnLoad,
    dailyCallLimit: cfg.dailyCallLimit,
    quota,
  };
}

/**
 * Strict All-Numbers Extractor (G5):
 * Extracts EVERY numeric claim (including small %, days, ₹/L, station counts < 100!) from text,
 * excluding ONLY:
 * - ISO dates (YYYY-MM-DD)
 * - Calendar years (2024..2030)
 * - Evidence IDs (EV-...), ERP station codes ([A-Za-z]+\d+...), Priority labels (P1/P2/P3),
 *   Percentile notation labels (P10/P25/P50/P75/P90), metric window tags (7d/30d/90d/120d/3M), and 360°
 * - Physical tank model labels (7.5 KL, 10 KL, 20 KL, 7500, 10000, 20000)
 */
export function extractAllClaimNumbers(text: string): number[] {
  const cleaned = String(text || '')
    .replace(/\b20\d{2}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\bEV-[A-Z0-9_-]+\b/gi, ' ')
    .replace(/\bP(?:1|2|3|10|25|50|75|90)\b/g, ' ')
    .replace(/\b(?:7d|30d|90d|120d|3M)\b/g, ' ')
    .replace(/360°/g, ' ')
    .replace(/\b(?:7\.5|10|20)\s*KL\b/gi, ' ')
    .replace(/\b[A-Za-z]+[0-9][A-Za-z0-9_-]*\b/g, ' ');

  const matches = cleaned.match(/\d[\d,]*(?:\.\d+)?/g) || [];
  const out: number[] = [];
  for (const token of matches) {
    const val = Number(token.replace(/,/g, ''));
    if (!Number.isFinite(val)) continue;
    if (val >= 2024 && val <= 2030 && Number.isInteger(val)) continue;
    if (val === 7500 || val === 10000 || val === 20000) continue;
    out.push(val);
  }
  return out;
}

export function collectAllowedNumbersForEvidence(records: EvidenceRecord[]): number[] {
  const pool = new Set<number>([0]);
  for (const r of records) {
    for (const v of Object.values(r.metrics)) {
      if (Number.isFinite(v)) {
        pool.add(v);
        pool.add(Math.abs(v));
        pool.add(Math.round(v));
        pool.add(Math.round(Math.abs(v)));
      }
    }
    for (const n of extractAllClaimNumbers(r.proof_statement)) {
      pool.add(n);
      pool.add(Math.round(n));
    }
  }
  return [...pool];
}

export function isClaimNumberGrounded(candidate: number, allowedPool: number[]): boolean {
  for (const allowed of allowedPool) {
    const absDiff = Math.abs(candidate - allowed);
    if (Math.abs(allowed) < 100 && Math.abs(candidate) < 100) {
      const tol = Number.isInteger(candidate) && Number.isInteger(allowed) ? 0.01 : 0.55;
      if (absDiff <= tol) return true;
    } else {
      const relTol = Math.max(2, Math.abs(allowed) * 0.015);
      if (absDiff <= relTol) return true;
    }
  }
  return false;
}

function findFirstUngroundedInFields(
  fields: Array<{ name: string; text: string }>,
  allowedPool: number[],
): { field: string; value: number } | null {
  for (const f of fields) {
    const nums = extractAllClaimNumbers(f.text);
    for (const n of nums) {
      if (!isClaimNumberGrounded(n, allowedPool)) {
        return { field: f.name, value: n };
      }
    }
  }
  return null;
}

export interface RawAiCard {
  persona?: string;
  priority?: string;
  scope_type?: string;
  target_entity?: string;
  erp_code?: string;
  state?: string;
  tm?: string;
  decision_title?: string;
  action_plan?: string;
  reason_why?: string;
  explanation?: string;
  proof_summary?: string;
  projection_narrative?: string;
  what_happens_if_ignored?: string;
  standard_operating_practice?: string;
  evidence_ids?: string[];
  timeline?: string;
  owner?: string;
  hi?: Partial<LocalizedCardText>;
}

export interface RawAiPayload {
  executive_board_memo?: string;
  executive_board_memo_hi?: string;
  recommendations?: RawAiCard[];
}

export function verifyAndGroundAiOutput(
  aiPayload: RawAiPayload | null,
  evidencePack: EvidencePack,
): {
  memoEn: string;
  memoHi: string;
  recommendations: PersonaRecommendation[];
  audit: VerificationAuditSummary;
} {
  const evidenceMap = new Map<string, EvidenceRecord>(
    evidencePack.evidence_ledger.map((e) => [e.id, e]),
  );
  const allAllowedNumbers = collectAllowedNumbersForEvidence(evidencePack.evidence_ledger);

  const validPersonas: RecommendationPersona[] = ['cmd', 'sales', 'logistics', 'analyst'];
  const accepted: PersonaRecommendation[] = [];
  const rejectionReasons: string[] = [];
  let hindiFallbacks = 0;

  const rawList = Array.isArray(aiPayload?.recommendations) ? aiPayload!.recommendations! : [];

  rawList.forEach((raw, idx) => {
    const personaRaw = String(raw.persona || '').toLowerCase().trim() as RecommendationPersona;
    if (!validPersonas.includes(personaRaw)) {
      rejectionReasons.push(`Card #${idx + 1}: invalid persona "${raw.persona || ''}".`);
      return;
    }

    const citedIds = (Array.isArray(raw.evidence_ids) ? raw.evidence_ids : [])
      .map((id) => String(id || '').trim())
      .filter((id) => evidenceMap.has(id));

    if (citedIds.length === 0) {
      rejectionReasons.push(
        `Card #${idx + 1} (${raw.decision_title || 'untitled'}): rejected — missing valid Evidence ID.`,
      );
      return;
    }

    const citedRecords = citedIds.map((id) => evidenceMap.get(id)!);
    const citedAllowedNumbers = collectAllowedNumbersForEvidence(citedRecords);

    const title = String(raw.decision_title || '').trim();
    const actionPlan = String(raw.action_plan || '').trim();
    const reasonWhy = String(raw.reason_why || '').trim();
    const explanation = String(raw.explanation || reasonWhy).trim();
    const proofSummary = String(raw.proof_summary || '').trim();
    const projNarrativeRaw = String(raw.projection_narrative || '').trim();
    const ignoredRaw = String(raw.what_happens_if_ignored || '').trim();
    const sopRaw = raw.standard_operating_practice
      ? String(raw.standard_operating_practice).trim()
      : '';

    if (!title || !actionPlan || !reasonWhy || !proofSummary) {
      rejectionReasons.push(`Card #${idx + 1}: rejected — missing required decision, action, reason, or proof text.`);
      return;
    }

    const enCheck = findFirstUngroundedInFields(
      [
        { name: 'decision_title', text: title },
        { name: 'action_plan', text: actionPlan },
        { name: 'reason_why', text: reasonWhy },
        { name: 'explanation', text: explanation },
        { name: 'proof_summary', text: proofSummary },
        { name: 'projection_narrative', text: projNarrativeRaw },
        { name: 'what_happens_if_ignored', text: ignoredRaw },
        ...(sopRaw ? [{ name: 'standard_operating_practice', text: sopRaw }] : []),
      ],
      citedAllowedNumbers,
    );

    if (enCheck) {
      rejectionReasons.push(
        `Card #${idx + 1} (${title.slice(0, 44)}): rejected — unbacked number ${enCheck.value} in ${enCheck.field} not in [${citedIds.join(', ')}].`,
      );
      return;
    }

    const primaryEv = citedRecords[0];
    const pm = primaryEv.metrics;
    const captureMeta = evidencePack.methodology.capture_backtest;
    const hasEvProjection =
      evidencePack.network_summary.projection_available &&
      (pm.conservative_30d_rs !== undefined || pm.total_conservative_30d_rs !== undefined);

    const consL = hasEvProjection
      ? Math.round(pm.conservative_30d_litres ?? pm.total_conservative_30d_litres ?? 0)
      : null;
    const stretchL = hasEvProjection
      ? Math.round(pm.stretch_30d_litres ?? pm.total_stretch_30d_litres ?? 0)
      : null;
    const consRs = hasEvProjection
      ? Math.round(pm.conservative_30d_rs ?? pm.total_conservative_30d_rs ?? 0)
      : null;
    const stretchRs = hasEvProjection
      ? Math.round(pm.stretch_30d_rs ?? pm.total_stretch_30d_rs ?? 0)
      : null;

    const finalCitedIds =
      hasEvProjection && !citedIds.includes('EV-METHOD-CAPTURE')
        ? [...citedIds, 'EV-METHOD-CAPTURE']
        : citedIds;

    const consPct = captureMeta.conservative_p25 !== null ? Number((captureMeta.conservative_p25 * 100).toFixed(1)) : 0;
    const stretchPct = captureMeta.stretch_p75 !== null ? Number((captureMeta.stretch_p75 * 100).toFixed(1)) : 0;

    const defaultProjNarrative = hasEvProjection
      ? `Projection (not guaranteed fact): at measured ${consPct}%–${stretchPct}% 30-day capture (n=${captureMeta.sample_count}), projected 30-day range is ${consL!.toLocaleString('en-IN')}–${stretchL!.toLocaleString('en-IN')} L and ₹${consRs!.toLocaleString('en-IN')}–₹${stretchRs!.toLocaleString('en-IN')}.`
      : !evidencePack.network_summary.projection_available
        ? `Insufficient history: 30-day projection range not shown (n=${captureMeta.sample_count} < 20).`
        : `Fact-based operational control backed by [${finalCitedIds.join(', ')}].`;

    const finalProjNarrative = projNarrativeRaw || defaultProjNarrative;

    let verifiedHi: LocalizedCardText | undefined;
    if (raw.hi && typeof raw.hi === 'object' && raw.hi.decision_title && raw.hi.reason_why && raw.hi.proof_summary) {
      const hiCandidate: LocalizedCardText = {
        decision_title: String(raw.hi.decision_title || '').trim(),
        action_plan: String(raw.hi.action_plan || actionPlan).trim(),
        reason_why: String(raw.hi.reason_why || '').trim(),
        explanation: String(raw.hi.explanation || raw.hi.reason_why || '').trim(),
        proof_summary: String(raw.hi.proof_summary || '').trim(),
        projection_narrative: String(raw.hi.projection_narrative || finalProjNarrative).trim(),
        what_happens_if_ignored: String(
          raw.hi.what_happens_if_ignored || ignoredRaw || 'प्रमाणित अंतर बिना कार्रवाई के बना रहेगा।',
        ).trim(),
        standard_operating_practice: raw.hi.standard_operating_practice
          ? String(raw.hi.standard_operating_practice).trim()
          : undefined,
      };

      const hiCheck = findFirstUngroundedInFields(
        [
          { name: 'hi.decision_title', text: hiCandidate.decision_title },
          { name: 'hi.action_plan', text: hiCandidate.action_plan },
          { name: 'hi.reason_why', text: hiCandidate.reason_why },
          { name: 'hi.explanation', text: hiCandidate.explanation },
          { name: 'hi.proof_summary', text: hiCandidate.proof_summary },
          { name: 'hi.projection_narrative', text: hiCandidate.projection_narrative },
          { name: 'hi.what_happens_if_ignored', text: hiCandidate.what_happens_if_ignored },
          ...(hiCandidate.standard_operating_practice
            ? [{ name: 'hi.standard_operating_practice', text: hiCandidate.standard_operating_practice }]
            : []),
        ],
        citedAllowedNumbers,
      );

      if (hiCheck) {
        hindiFallbacks++;
        rejectionReasons.push(
          `Card #${idx + 1} Hindi translation dropped (fell back to English) — unbacked number ${hiCheck.value} in ${hiCheck.field}.`,
        );
      } else {
        verifiedHi = hiCandidate;
      }
    }

    const peerSample =
      pm.peer_count ?? pm.stations_count ?? pm.active_stations ?? evidencePack.network_summary.active_stations;
    const conf = computeEvidenceConfidence(
      peerSample,
      evidencePack.network_summary.history_days_analyzed,
      evidencePack.network_summary.forecast_mape_pct,
    );
    const finalPersona: RecommendationPersona = conf.level === 'Low' ? 'analyst' : personaRaw;

    const prioRaw = String(raw.priority || '');
    const priority: PersonaRecommendation['priority'] = prioRaw.includes('P1')
      ? 'P1 - Immediate'
      : prioRaw.includes('P3')
        ? 'P3 - Monthly'
        : 'P2 - Weekly';

    const allowedScopes: PersonaRecommendation['scope_type'][] = [
      'Network',
      'State',
      'TM',
      'Station',
      'Supply Chain',
      'Pricing',
    ];
    let scopeType: PersonaRecommendation['scope_type'] = allowedScopes.includes(raw.scope_type as any)
      ? (raw.scope_type as PersonaRecommendation['scope_type'])
      : 'Station';

    // Guard against AI labeling TM as State or non-state string in state field
    let cardState: string | undefined = raw.state || primaryEv.state;
    let cardTm = raw.tm || primaryEv.tm;

    if (primaryEv.id.startsWith('EV-TM-') || (cardTm && /elango/i.test(cardTm)) || (cardState && /elango/i.test(cardState))) {
      if (scopeType === 'State') {
        scopeType = 'TM';
      }
      if (cardState && /elango/i.test(cardState)) {
        cardTm = 'Elango R';
        cardState = 'TN';
      }
    }
    if (cardState) {
      const normalized = normalizeStateCode(cardState, primaryEv.state);
      if (VALID_INDIAN_STATES.has(normalized)) {
        cardState = normalized;
      } else {
        const evState = primaryEv.state ? normalizeStateCode(primaryEv.state) : 'OTHER';
        cardState = VALID_INDIAN_STATES.has(evState) ? evState : undefined;
      }
    }

    const rawErpUpper = raw.erp_code ? String(raw.erp_code).trim().toUpperCase() : undefined;
    const verifiedErpCode = primaryEv.erp_code
      ? primaryEv.erp_code
      : rawErpUpper &&
          citedRecords.some((r) => r.erp_code && r.erp_code.trim().toUpperCase() === rawErpUpper)
        ? rawErpUpper
        : undefined;

    accepted.push({
      id: `AI-${finalPersona.toUpperCase()}-${idx + 1}`,
      persona: finalPersona,
      claim_type: hasEvProjection ? 'Fact + Projection' : 'Fact Only',
      priority,
      scope_type: scopeType,
      target_entity: String(raw.target_entity || primaryEv.subject).trim(),
      erp_code: verifiedErpCode,
      state: cardState,
      tm: cardTm,
      decision_title: title,
      action_plan: actionPlan,
      reason_why: reasonWhy,
      explanation,
      proof_summary: proofSummary,
      standard_operating_practice: sopRaw || undefined,
      evidence_ids: finalCitedIds,
      what_happens_if_done: {
        label: 'Projection',
        projection_available: hasEvProjection,
        capture_evidence_id: hasEvProjection ? 'EV-METHOD-CAPTURE' : primaryEv.id,
        timeline: String(raw.timeline || '30 Days').trim(),
        conservative_litres_30d: consL,
        stretch_litres_30d: stretchL,
        conservative_rs_30d: consRs,
        stretch_rs_30d: stretchRs,
        projection_basis: hasEvProjection
          ? `Measured ${consPct}% (P25) to ${stretchPct}% (P75) 30-day capture across n=${captureMeta.sample_count} samples [EV-METHOD-CAPTURE]`
          : `Insufficient historical capture samples (n=${captureMeta.sample_count}) or fact-only control`,
        narrative: finalProjNarrative,
      },
      what_happens_if_ignored: ignoredRaw || 'Measured gap in cited evidence remains unaddressed.',
      hi: verifiedHi,
      confidence: conf.level,
      confidence_score: conf.score,
      confidence_breakdown: conf,
      owner: String(raw.owner || 'Operations & Commercial Leadership').trim(),
      verified_by_guard: true,
    });
  });

  let deterministicAdded = 0;
  for (const persona of validPersonas) {
    if (!accepted.some((c) => c.persona === persona)) {
      const fallbacks = evidencePack.baseline_recommendations.filter((b) => b.persona === persona);
      for (const fb of fallbacks) {
        accepted.push(fb);
        deterministicAdded++;
      }
    }
  }

  let finalMemoEn = evidencePack.board_memo_en;
  if (aiPayload?.executive_board_memo && aiPayload.executive_board_memo.trim().length > 30) {
    const memoErr = findFirstUngroundedInFields(
      [{ name: 'executive_board_memo', text: aiPayload.executive_board_memo }],
      allAllowedNumbers,
    );
    if (!memoErr) {
      finalMemoEn = aiPayload.executive_board_memo.trim();
    } else {
      rejectionReasons.push(
        `Board memo reverted to deterministic summary — unbacked number ${memoErr.value}.`,
      );
    }
  }

  let finalMemoHi = evidencePack.board_memo_hi;
  if (aiPayload?.executive_board_memo_hi && aiPayload.executive_board_memo_hi.trim().length > 20) {
    const memoHiErr = findFirstUngroundedInFields(
      [{ name: 'executive_board_memo_hi', text: aiPayload.executive_board_memo_hi }],
      allAllowedNumbers,
    );
    if (!memoHiErr) {
      finalMemoHi = aiPayload.executive_board_memo_hi.trim();
    } else {
      hindiFallbacks++;
      rejectionReasons.push(
        `Hindi board memo reverted to deterministic Hindi summary — unbacked number ${memoHiErr.value}.`,
      );
    }
  }

  const cardRejectionsCount = rejectionReasons.filter((r) => !r.includes('Hindi')).length;

  return {
    memoEn: finalMemoEn,
    memoHi: finalMemoHi,
    recommendations: accepted,
    audit: {
      ai_candidates_evaluated: rawList.length,
      verified_ai_cards_accepted: accepted.length - deterministicAdded,
      rejected_unbacked_cards: cardRejectionsCount,
      hindi_fallbacks_triggered: hindiFallbacks,
      deterministic_cards_included: deterministicAdded,
      rejection_reasons: rejectionReasons,
      zero_assumption_enforced: true,
    },
  };
}

function buildAdvisorPrompt(evidencePack: EvidencePack): string {
  const compactEvidence = evidencePack.evidence_ledger.map((e) => ({
    id: e.id,
    category: e.category,
    type: e.fact_or_projection,
    subject: e.subject,
    erp_code: e.erp_code,
    state: e.state,
    tm: e.tm,
    sample_size: e.sample_size,
    metrics: e.metrics,
    proof: e.proof_statement,
  }));

  return [
    `You are the Proof-Only Strategic Decision Advisor for GO Gas (${evidencePack.network_summary.total_stations} Auto-LPG stations across India).`,
    `CRITICAL ENTITY DISCIPLINE:`,
    `- Territory Managers (TM, e.g. Elango R in State TN, Ruturaj G in State MH, Praveen Kumar in State KA) are PEOPLE managing stations in a State. They are NEVER states. NEVER refer to a TM name as a State, and NEVER set scope_type: "State" for a Territory Manager.`,
    `- Valid Indian States are: MH, KA, TN, TG, RJ, MP, WB. If a station or TM is in Tamil Nadu, the state is TN and the TM is Elango R (or another TM).`,
    `STRICT ZERO-ASSUMPTION RULES (ENFORCED BY SERVER-SIDE ALL-NUMBERS CHECKER):`,
    `1. THE AI NEVER DOES THE MATHS. Every single number (including %, days, ₹/L, station counts, litres, and ₹) in EVERY field (both English and Hindi "hi") MUST appear in the cited Evidence Record(s) in "evidence_ids". Even ONE invented number (e.g. "raise 18%" or "after 3 days") causes immediate card rejection.`,
    `2. Put general non-numeric operational advice (e.g. "verify physical dip gauge before decanting") ONLY inside "standard_operating_practice" (which contains NO numbers).`,
    `3. Cover ALL FOUR personas in "recommendations" ("cmd", "sales", "logistics", "analyst" — 6 to 8 cards total).`,
    `4. Provide BOTH English fields AND accurate Hindi translations inside "hi" using the exact same numbers from the cited Evidence Record(s).`,
    ``,
    `Return ONLY valid JSON matching this schema:`,
    `{`,
    `  "executive_board_memo": "English summary using ONLY numbers from EV-NET-01 and EV-METHOD-CAPTURE",`,
    `  "executive_board_memo_hi": "हिंदी सारांश केवल EV-NET-01 और EV-METHOD-CAPTURE के आँकड़ों के साथ",`,
    `  "recommendations": [`,
    `    {`,
    `      "persona": "cmd" | "sales" | "logistics" | "analyst",`,
    `      "priority": "P1 - Immediate" | "P2 - Weekly" | "P3 - Monthly",`,
    `      "scope_type": "Network" | "State" | "TM" | "Station" | "Supply Chain" | "Pricing",`,
    `      "target_entity": "string",`,
    `      "erp_code": "optional ERP code",`,
    `      "state": "optional state code",`,
    `      "tm": "optional TM name",`,
    `      "decision_title": "English title (only cited numbers)",`,
    `      "action_plan": "English action (only cited numbers)",`,
    `      "reason_why": "English reason (only cited numbers)",`,
    `      "explanation": "English explanation (only cited numbers)",`,
    `      "proof_summary": "English proof (only cited numbers)",`,
    `      "projection_narrative": "English projection or fact note (only cited numbers)",`,
    `      "what_happens_if_ignored": "English downside (only cited numbers)",`,
    `      "standard_operating_practice": "Optional non-numeric general operating practice",`,
    `      "evidence_ids": ["EV-..."],`,
    `      "owner": "Role / TM",`,
    `      "hi": {`,
    `        "decision_title": "हिंदी शीर्षक (समान प्रमाणित आँकड़े)",`,
    `        "action_plan": "हिंदी कार्ययोजना",`,
    `        "reason_why": "हिंदी कारण",`,
    `        "explanation": "हिंदी व्याख्या",`,
    `        "proof_summary": "हिंदी प्रमाण",`,
    `        "projection_narrative": "हिंदी अनुमान",`,
    `        "what_happens_if_ignored": "हिंदी जोखिम",`,
    `        "standard_operating_practice": "सामान्य परिचालन प्रक्रिया"`,
    `      }`,
    `    }`,
    `  ]`,
    `}`,
    ``,
    `EVIDENCE_LEDGER (${evidencePack.date}):`,
    JSON.stringify(compactEvidence),
  ].join('\n');
}

function parseJsonSafely(rawText: string): RawAiPayload {
  const trimmed = String(rawText || '').trim();
  const withoutFences = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const firstBrace = withoutFences.indexOf('{');
  const lastBrace = withoutFences.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace <= firstBrace) {
    throw new Error('Model response did not contain a valid JSON object.');
  }
  return JSON.parse(withoutFences.slice(firstBrace, lastBrace + 1)) as RawAiPayload;
}

const BACKOFF_DELAYS_MS = [2000, 8000];

async function fetchWithRateLimitBackoff(
  url: string,
  init: RequestInit,
  backoffDelaysMs = BACKOFF_DELAYS_MS,
): Promise<Response> {
  let attempt = 0;
  while (true) {
    const res = await fetch(url, init);
    if ((res.status === 429 || res.status === 503) && attempt < backoffDelaysMs.length) {
      const waitMs = backoffDelaysMs[attempt];
      attempt++;
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }
    return res;
  }
}

/**
 * Supports both Google Gemini key types seamlessly:
 * - Vertex AI Express Mode keys (`AQ....` -> `https://aiplatform.googleapis.com/v1/publishers/google/models/{model}:generateContent`)
 * - Google AI Studio keys (`AIza...` -> `https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent`)
 */
async function callGeminiApi(
  apiKey: string,
  preferredModel: string,
  prompt: string,
): Promise<{ payload: RawAiPayload; modelUsed: string }> {
  const isVertexExpress = apiKey.startsWith('AQ.');
  const endpointBases = isVertexExpress
    ? [
        (m: string) => `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(m)}:generateContent`,
        (m: string) => `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`,
      ]
    : [
        (m: string) => `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`,
        (m: string) => `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(m)}:generateContent`,
      ];

  const models = [
    ...new Set([normalizeGeminiModelName(preferredModel), 'gemini-2.5-flash', 'gemini-2.0-flash'].filter(Boolean)),
  ];
  let lastErr = 'Gemini API request failed.';

  for (const model of models) {
    for (let epIdx = 0; epIdx < endpointBases.length; epIdx++) {
      try {
        incrementDailyGeminiUsage();
        const url = endpointBases[epIdx](model);
        const res = await fetchWithRateLimitBackoff(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.1,
              responseMimeType: 'application/json',
            },
          }),
          signal: AbortSignal.timeout(45_000),
        });

        if (!res.ok) {
          const body = await res.text().catch(() => '');
          lastErr = `Gemini (${model}) HTTP ${res.status}: ${body.slice(0, 160)}`;
          // If first endpoint rejected key format (400/401/403), try the alternate Google Gemini endpoint once
          if (epIdx === 0 && (res.status === 400 || res.status === 401 || res.status === 403)) {
            continue;
          }
          break;
        }

        const data = (await res.json()) as any;
        const text = data?.candidates?.[0]?.content?.parts?.map((p: any) => p?.text || '').join('') || '';
        const parsed = parseJsonSafely(text);
        return { payload: parsed, modelUsed: model };
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }
  }

  throw new Error(lastErr);
}

interface DiskCacheStore {
  entries: Record<string, ExecutiveRecommendationReport>;
}

const memoryReportCache = new Map<string, ExecutiveRecommendationReport>();
const inFlightGenerations = new Map<string, Promise<ExecutiveRecommendationReport>>();

async function readCachedReport(
  cacheKey: string,
  currentQuota: DailyAiQuotaStatus,
): Promise<ExecutiveRecommendationReport | null> {
  const mem = memoryReportCache.get(cacheKey);
  if (mem) return { ...mem, cache_hit: true, quota_status: currentQuota };
  try {
    const rows = await query<{ report: ExecutiveRecommendationReport }>(
      'SELECT report FROM public.ai_recommendation_cache WHERE cache_key = $1 LIMIT 1',
      [cacheKey],
    );
    if (rows.length > 0 && rows[0].report) {
      const hit = { ...rows[0].report, cache_hit: true, quota_status: currentQuota };
      memoryReportCache.set(cacheKey, hit);
      return hit;
    }
  } catch {
    // Table may not be installed yet; fall back to disk
  }
  try {
    if (fs.existsSync(RECOMMENDATIONS_CACHE_PATH)) {
      const raw = await fs.promises.readFile(RECOMMENDATIONS_CACHE_PATH, 'utf-8');
      const store = JSON.parse(raw) as DiskCacheStore;
      if (store?.entries?.[cacheKey]) {
        const hit = { ...store.entries[cacheKey], cache_hit: true, quota_status: currentQuota };
        memoryReportCache.set(cacheKey, hit);
        return hit;
      }
    }
  } catch {
    // ignore cache read issue
  }
  return null;
}

function writeCachedReport(cacheKey: string, report: ExecutiveRecommendationReport): void {
  memoryReportCache.set(cacheKey, report);
  void (async () => {
    let savedToDb = false;
    if (isLoaderConfigured()) {
      try {
        await queryLoader(
          `INSERT INTO public.ai_recommendation_cache (cache_key, sale_date, report, created_at)
           VALUES ($1, $2::date, $3::jsonb, NOW())
           ON CONFLICT (cache_key) DO UPDATE SET
             sale_date = EXCLUDED.sale_date,
             report = EXCLUDED.report,
             created_at = NOW()`,
          [cacheKey, report.date || null, JSON.stringify(report)],
        );
        savedToDb = true;
      } catch {
        // Fallback to async disk cache
      }
    }
    if (!savedToDb && process.env.E2E_IPC_BRIDGE !== '1') {
      try {
        let store: DiskCacheStore = { entries: {} };
        if (fs.existsSync(RECOMMENDATIONS_CACHE_PATH)) {
          const parsed = JSON.parse(await fs.promises.readFile(RECOMMENDATIONS_CACHE_PATH, 'utf-8'));
          if (parsed?.entries && typeof parsed.entries === 'object') {
            store = parsed;
          }
        }
        store.entries[cacheKey] = report;
        const keys = Object.keys(store.entries);
        while (keys.length > 10) {
          const oldest = keys.shift();
          if (oldest) delete store.entries[oldest];
        }
        await atomicWriteJson(RECOMMENDATIONS_CACHE_PATH, store);
      } catch {
        // ignore disk cache write warning
      }
    }
  })();
}

export async function generateExecutiveRecommendations(
  telemetry: ExecutiveTelemetry,
  options?: {
    forceRefresh?: boolean;
    overrideProvider?: AiProviderChoice;
    injectedHistory?: HistoricalRecommendationSummary | null;
  },
): Promise<ExecutiveRecommendationReport> {
  const cfg = resolveAdvisorSecrets();
  const providerPref = options?.overrideProvider || cfg.providerPreference;
  const currentQuota = readDailyQuotaUsage(cfg.dailyCallLimit, Boolean(cfg.geminiKey));

  const providerSig = `v2-gem:${providerPref}:${Boolean(cfg.geminiKey)}:${cfg.geminiModel}`;
  const cacheKey = `${telemetry.date}:${Math.round(telemetry.total_sale_qty)}:${telemetry.stations_total}:${providerSig}`;

  if (!options?.forceRefresh) {
    const cached = await readCachedReport(cacheKey, currentQuota);
    if (cached) return cached;
  }

  const inflight = inFlightGenerations.get(cacheKey);
  if (inflight && !options?.forceRefresh) return inflight;

  const task = (async (): Promise<ExecutiveRecommendationReport> => {
    const stationMeta = new Map<
      string,
      { state: string; tm: string; type: string; tank_cap: string; installed_tank_ltr: number }
    >();
    for (const s of telemetry.all_stations || []) {
      const tankCap = s.tank_cap || '10 KL';
      stationMeta.set(String(s.erp_code || '').trim().toUpperCase(), {
        state: s.state || 'NA',
        tm: s.tm || 'No TM',
        type: s.type || 'LOCO',
        tank_cap: tankCap,
        installed_tank_ltr: s.installed_tank_capacity_ltr || parseTankCapacityLitres(tankCap) || 10000,
      });
    }

    const historySummary =
      options?.injectedHistory !== undefined
        ? options.injectedHistory
        : await loadHistoricalRecommendationMetricsFromDb(telemetry.date, stationMeta);

    const evidencePack = buildRecommendationEvidencePack(telemetry, historySummary);
    const prompt = buildAdvisorPrompt(evidencePack);

    const noAiKeyMode = providerPref !== 'deterministic' && !cfg.geminiKey;
    const quotaBefore = readDailyQuotaUsage(cfg.dailyCallLimit, Boolean(cfg.geminiKey));
    const quotaExhaustedMode = providerPref !== 'deterministic' && Boolean(cfg.geminiKey) && quotaBefore.geminiQuotaExhausted;

    let aiPayload: RawAiPayload | null = null;
    let modelUsed = 'Deterministic Evidence & Backtest Engine v2';
    let fallbackNote: string | undefined;

    if (providerPref === 'gemini' && cfg.geminiKey && !quotaBefore.geminiQuotaExhausted) {
      try {
        const out = await callGeminiApi(cfg.geminiKey, cfg.geminiModel, prompt);
        aiPayload = out.payload;
        modelUsed = out.modelUsed;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        fallbackNote = `Gemini API fallback (${msg}). Serving 100% verified deterministic evidence report.`;
      }
    }

    const quotaAfter = readDailyQuotaUsage(cfg.dailyCallLimit, Boolean(cfg.geminiKey));

    if (!aiPayload) {
      if (noAiKeyMode) {
        fallbackNote =
          'No Gemini API key configured — running in Verified Evidence-Only Mode (100% PostgreSQL proof, English + हिंदी). Add GEMINI_API_KEY in .env or AI Settings anytime.';
      } else if (quotaExhaustedMode) {
        fallbackNote = `Daily Gemini call quota reached (${cfg.dailyCallLimit} calls/day). Serving 100% verified deterministic evidence report until midnight IST reset.`;
      }

      const report: ExecutiveRecommendationReport = {
        date: evidencePack.date,
        generated_at: new Date().toISOString(),
        cache_hit: false,
        engine_used: 'deterministic_evidence',
        model_used: modelUsed,
        no_ai_key_mode: noAiKeyMode,
        quota_exhausted_mode: quotaExhaustedMode,
        quota_status: quotaAfter,
        fallback_note: fallbackNote,
        executive_board_memo: evidencePack.board_memo_en,
        executive_board_memo_hi: evidencePack.board_memo_hi,
        methodology: evidencePack.methodology,
        verification_audit: {
          ai_candidates_evaluated: 0,
          verified_ai_cards_accepted: 0,
          rejected_unbacked_cards: 0,
          hindi_fallbacks_triggered: 0,
          deterministic_cards_included: evidencePack.baseline_recommendations.length,
          rejection_reasons: [],
          zero_assumption_enforced: true,
        },
        network_summary: evidencePack.network_summary,
        recommendations: evidencePack.baseline_recommendations,
        state_potentials: evidencePack.state_potentials,
        tm_potentials: evidencePack.tm_potentials,
        station_potentials: evidencePack.station_potentials,
        logistics_opportunities: evidencePack.logistics_opportunities,
        evidence_ledger: evidencePack.evidence_ledger,
      };
      writeCachedReport(cacheKey, report);
      return report;
    }

    const verified = verifyAndGroundAiOutput(aiPayload, evidencePack);
    const report: ExecutiveRecommendationReport = {
      date: evidencePack.date,
      generated_at: new Date().toISOString(),
      cache_hit: false,
      engine_used: 'gemini',
      model_used: modelUsed,
      no_ai_key_mode: false,
      quota_exhausted_mode: false,
      quota_status: quotaAfter,
      fallback_note: fallbackNote,
      executive_board_memo: verified.memoEn,
      executive_board_memo_hi: verified.memoHi,
      methodology: evidencePack.methodology,
      verification_audit: verified.audit,
      network_summary: evidencePack.network_summary,
      recommendations: verified.recommendations,
      state_potentials: evidencePack.state_potentials,
      tm_potentials: evidencePack.tm_potentials,
      station_potentials: evidencePack.station_potentials,
      logistics_opportunities: evidencePack.logistics_opportunities,
      evidence_ledger: evidencePack.evidence_ledger,
    };

    writeCachedReport(cacheKey, report);
    return report;
  })().finally(() => {
    inFlightGenerations.delete(cacheKey);
  });

  inFlightGenerations.set(cacheKey, task);
  return task;
}

let lastAutoWarmupDateKey = '';

export function scheduleAutoRecommendationWarmup(telemetry: ExecutiveTelemetry, forceNewUpload = false): void {
  const cfg = resolveAdvisorSecrets();
  if (!cfg.autoGenerateOnLoad) return;
  const dateKey = `${telemetry.date}:${Math.round(telemetry.total_sale_qty)}:${Boolean(cfg.geminiKey)}`;
  if (!forceNewUpload && dateKey === lastAutoWarmupDateKey) return;
  lastAutoWarmupDateKey = dateKey;

  setTimeout(() => {
    void generateExecutiveRecommendations(telemetry, { forceRefresh: forceNewUpload }).catch((err) => {
      console.warn('[AI ADVISOR] Background recommendation warm-up note:', err instanceof Error ? err.message : err);
    });
  }, 1200);
}
