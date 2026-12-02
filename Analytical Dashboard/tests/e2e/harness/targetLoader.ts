import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getRepoRoot } from './envGuard.js';

export type TargetModuleKey =
  | 'actionLedger'
  | 'unitEconomics'
  | 'morningStories'
  | 'whatsappInbound'
  | 'tmGamification'
  | 'ingestionVerdict'
  | 'stationContactMapping'
  | 'analyticsViews'
  | 'salesIngest'
  | 'emailReport'
  | 'whatsappBriefing'
  | 'whatsappService'
  | 'recommendationAdvisor'
  | 'recommendationEvidence'
  | 'executiveBriefing'
  | 'AccountabilityBanner'
  | 'MorningStoriesCarousel'
  | 'Station360Drawer'
  | 'TMLeaderboard'
  | 'SalesUploadModal'
  | 'AIRecommendationsReport'
  | 'Navigation'
  | 'MasterDashboard';

const TARGET_PATHS: Record<TargetModuleKey, string> = {
  actionLedger: 'Analytical Dashboard/src/engine/actionLedger.ts',
  unitEconomics: 'Analytical Dashboard/src/engine/unitEconomics.ts',
  morningStories: 'Analytical Dashboard/src/engine/morningStories.ts',
  whatsappInbound: 'Analytical Dashboard/src/engine/whatsappInbound.ts',
  tmGamification: 'Analytical Dashboard/src/engine/tmGamification.ts',
  ingestionVerdict: 'Analytical Dashboard/src/engine/ingestionVerdict.ts',
  stationContactMapping: 'Analytical Dashboard/src/engine/stationContactMapping.ts',
  analyticsViews: 'Analytical Dashboard/src/engine/analyticsViews.ts',
  salesIngest: 'Analytical Dashboard/src/engine/salesIngest.ts',
  emailReport: 'Analytical Dashboard/src/engine/emailReport.ts',
  whatsappBriefing: 'Analytical Dashboard/src/engine/whatsappBriefing.ts',
  whatsappService: 'Analytical Dashboard/src/engine/whatsappService.ts',
  recommendationAdvisor: 'Analytical Dashboard/src/engine/recommendationAdvisor.ts',
  recommendationEvidence: 'Analytical Dashboard/src/engine/recommendationEvidence.ts',
  executiveBriefing: 'Analytical Dashboard/src/engine/executiveBriefing.ts',
  AccountabilityBanner: 'Analytical Dashboard/src/components/AccountabilityBanner.tsx',
  MorningStoriesCarousel: 'Analytical Dashboard/src/components/MorningStoriesCarousel.tsx',
  Station360Drawer: 'Analytical Dashboard/src/components/Station360Drawer.tsx',
  TMLeaderboard: 'Analytical Dashboard/src/components/TMLeaderboard.tsx',
  SalesUploadModal: 'Analytical Dashboard/src/components/SalesUploadModal.tsx',
  AIRecommendationsReport: 'Analytical Dashboard/src/components/AIRecommendationsReport.tsx',
  Navigation: 'Analytical Dashboard/src/components/Navigation.tsx',
  MasterDashboard: 'Analytical Dashboard/src/components/MasterDashboard.tsx',
};

export function resolveRepoFile(relPath: string): string {
  const fullPath = path.resolve(getRepoRoot(), relPath);
  if (!fs.existsSync(fullPath)) {
    throw new assert.AssertionError({
      message: `Required workspace file does not exist yet: ${relPath}`,
      actual: false,
      expected: true,
      operator: 'exists',
    });
  }
  return fullPath;
}

export async function loadTargetModule<T = Record<string, any>>(key: TargetModuleKey): Promise<T> {
  const relPath = TARGET_PATHS[key];
  const fullPath = path.resolve(getRepoRoot(), relPath);
  if (!fs.existsSync(fullPath)) {
    throw new assert.AssertionError({
      message: `Target M1-M4 module "${key}" is not implemented yet at ${relPath}`,
      actual: 'missing_module',
      expected: relPath,
      operator: 'module_exists',
    });
  }
  try {
    return (await import(pathToFileURL(fullPath).href)) as T;
  } catch (err: any) {
    throw new assert.AssertionError({
      message: `Failed to dynamically import target "${key}" (${relPath}): ${err?.message || String(err)}`,
      actual: 'import_error',
      expected: 'valid_esm_module',
      operator: 'import',
    });
  }
}

export function requireExport<T = (...args: any[]) => any>(
  mod: Record<string, any>,
  exportName: string,
  moduleLabel: string,
): T {
  const value = mod?.[exportName];
  if (value === undefined || value === null) {
    throw new assert.AssertionError({
      message: `Target module "${moduleLabel}" does not export "${exportName}" yet`,
      actual: typeof value,
      expected: 'defined_export',
      operator: 'export_exists',
    });
  }
  return value as T;
}

export function pickExport<T = (...args: any[]) => any>(
  mod: Record<string, any>,
  candidates: string[],
  moduleLabel: string,
): T {
  for (const name of candidates) {
    if (mod?.[name] !== undefined && mod?.[name] !== null) {
      return mod[name] as T;
    }
  }
  throw new assert.AssertionError({
    message: `Target module "${moduleLabel}" is missing expected export (${candidates.join(' | ')})`,
    actual: Object.keys(mod || {}),
    expected: candidates,
    operator: 'export_exists',
  });
}
