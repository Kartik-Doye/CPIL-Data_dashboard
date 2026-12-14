import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

export interface AuthFileSnapshot {
  relativePath: string;
  size: number;
  sha256: string | null;
}

export interface WorkspaceIntegritySnapshot {
  repoRoot: string;
  rootEnvPath: string;
  rootEnvSha256: string;
  rootEnvSize: number;
  allEnvFiles: string[];
  nestedEnvFiles: string[];
  authDirPath: string;
  authSessionDirs: string[];
  activeClientIdSha256: string | null;
  authFiles: AuthFileSnapshot[];
  runtimeSettingsExisted: boolean;
  runtimeSettingsContent: Buffer | null;
  aiCacheExisted: boolean;
  aiCacheContent: Buffer | null;
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.wwebjs_cache']);

export function getRepoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
}

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath: string): string {
  return sha256Buffer(fs.readFileSync(filePath));
}

export function findEnvFiles(repoRoot = getRepoRoot()): {
  allEnvFiles: string[];
  actualEnvFiles: string[];
  nestedEnvFiles: string[];
} {
  const allEnvFiles: string[] = [];
  const actualEnvFiles: string[] = [];
  const nestedEnvFiles: string[] = [];

  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(path.join(dir, entry.name));
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name.startsWith('.env')) {
        const full = path.join(dir, entry.name);
        const rel = path.relative(repoRoot, full).replace(/\\/g, '/');
        allEnvFiles.push(rel);
        const isExample = entry.name === '.env.example' || entry.name.endsWith('.example');
        if (!isExample) {
          actualEnvFiles.push(rel);
          if (rel !== '.env') {
            nestedEnvFiles.push(rel);
          }
        }
      }
    }
  };

  walk(repoRoot);
  allEnvFiles.sort();
  actualEnvFiles.sort();
  nestedEnvFiles.sort();
  return { allEnvFiles, actualEnvFiles, nestedEnvFiles };
}

function snapshotAuthTree(authDirPath: string): {
  sessionDirs: string[];
  activeClientIdSha256: string | null;
  files: AuthFileSnapshot[];
} {
  if (!fs.existsSync(authDirPath)) {
    return { sessionDirs: [], activeClientIdSha256: null, files: [] };
  }

  const topEntries = fs.readdirSync(authDirPath, { withFileTypes: true });
  const sessionDirs = topEntries
    .filter((e) => e.isDirectory() && e.name.startsWith('session-'))
    .map((e) => e.name)
    .sort();

  const activeClientIdPath = path.join(authDirPath, '.active_client_id');
  const activeClientIdSha256 = fs.existsSync(activeClientIdPath)
    ? sha256File(activeClientIdPath)
    : null;

  const TRANSIENT_CHROME_RUNTIME =
    /^(?:\.chrome\.pid|\.owner\.lock|lockfile|LOCK|LOG(?:\.old)?|CURRENT|MANIFEST-.*|DevToolsActivePort|Singleton.*|BrowserMetrics.*|Crashpad.*|.*\.log|.*-journal|.*-wal|.*-shm|the-real-index|index|QuotaManager(?:-journal)?|DIPS(?:-wal)?|ukm_db(?:-wal)?|TransportSecurity|Variations.*|Preferences|Secure Preferences|Local State|Last Browser|BookmarkMergedSurfaceOrdering|Visited Links|Top Sites|Shortcuts|Favicons|History|Web Data|Reporting and NEL|Network Persistent State)$/i;
  const TRANSIENT_CHROME_DIRS =
    /^(?:Code Cache|Cache|GPUCache|GrShaderCache|ShaderCache|GraphiteDawnCache|DawnGraphiteCache|DawnWebGPUCache|Service Worker|Session Storage|Shared Dictionary|blob_storage|component_crx_cache|extensions_crx_cache|Safe Browsing|Safe Browsing Network|OptimizationGuidePredictionModels|optimization_guide_hint_cache_store|Crashpad|Network|Local Storage|WebStorage|Sessions|Sessions_Encrypted|segmentation_platform|https_web\.whatsapp\.com_0\.indexeddb\.leveldb|https_web\.whatsapp\.com_0\.indexeddb\.blob|Sync Data|AutofillStrikeDatabase|BudgetDatabase|Site Characteristics Database|VideoDecodeStats|shared_proto_db|Feature Engagement Tracker|Platform Notifications)$/i;

  const files: AuthFileSnapshot[] = [];
  const walkAuth = (dir: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (TRANSIENT_CHROME_RUNTIME.test(entry.name)) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (TRANSIENT_CHROME_DIRS.test(entry.name)) {
          continue;
        }
        const rel = path.relative(authDirPath, full).replace(/\\/g, '/');
        files.push({ relativePath: `${rel}/`, size: 0, sha256: null });
        walkAuth(full);
      } else if (entry.isFile()) {
        const rel = path.relative(authDirPath, full).replace(/\\/g, '/');
        let size = 0;
        try {
          size = fs.statSync(full).size;
        } catch {
          size = -1;
        }
        let sha256: string | null = null;
        try {
          sha256 = sha256File(full);
        } catch {
          sha256 = null;
        }
        files.push({ relativePath: rel, size, sha256 });
      }
    }
  };

  walkAuth(authDirPath);
  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return { sessionDirs, activeClientIdSha256, files };
}

export function snapshotWorkspaceIntegrity(repoRoot = getRepoRoot()): WorkspaceIntegritySnapshot {
  const rootEnvPath = path.join(repoRoot, '.env');
  assert.ok(fs.existsSync(rootEnvPath), `Root .env must exist at ${rootEnvPath}`);
  const rootEnvBytes = fs.readFileSync(rootEnvPath);

  const envScan = findEnvFiles(repoRoot);
  assert.deepEqual(
    envScan.actualEnvFiles,
    ['.env'],
    `Expected single root .env only, found: ${envScan.actualEnvFiles.join(', ')}`,
  );
  assert.deepEqual(
    envScan.nestedEnvFiles,
    [],
    `Nested .env files are forbidden by R5: ${envScan.nestedEnvFiles.join(', ')}`,
  );

  const authDirPath = path.join(repoRoot, '.wwebjs_auth');
  const authSnap = snapshotAuthTree(authDirPath);

  const runtimeSettingsPath = path.join(repoRoot, '.runtime_settings.json');
  const runtimeSettingsExisted = fs.existsSync(runtimeSettingsPath);
  const runtimeSettingsContent = runtimeSettingsExisted ? fs.readFileSync(runtimeSettingsPath) : null;

  const aiCachePath = path.join(repoRoot, '.ai_recommendations_cache.json');
  const aiCacheExisted = fs.existsSync(aiCachePath);
  const aiCacheContent = aiCacheExisted ? fs.readFileSync(aiCachePath) : null;

  return {
    repoRoot,
    rootEnvPath,
    rootEnvSha256: sha256Buffer(rootEnvBytes),
    rootEnvSize: rootEnvBytes.length,
    allEnvFiles: envScan.allEnvFiles,
    nestedEnvFiles: envScan.nestedEnvFiles,
    authDirPath,
    authSessionDirs: authSnap.sessionDirs,
    activeClientIdSha256: authSnap.activeClientIdSha256,
    authFiles: authSnap.files,
    runtimeSettingsExisted,
    runtimeSettingsContent,
    aiCacheExisted,
    aiCacheContent,
  };
}

export function restoreRuntimeArtifacts(snapshot: WorkspaceIntegritySnapshot): void {
  const runtimeSettingsPath = path.join(snapshot.repoRoot, '.runtime_settings.json');
  if (snapshot.runtimeSettingsExisted && snapshot.runtimeSettingsContent !== null) {
    fs.writeFileSync(runtimeSettingsPath, snapshot.runtimeSettingsContent);
  } else if (!snapshot.runtimeSettingsExisted && fs.existsSync(runtimeSettingsPath)) {
    fs.unlinkSync(runtimeSettingsPath);
  }

  const aiCachePath = path.join(snapshot.repoRoot, '.ai_recommendations_cache.json');
  if (snapshot.aiCacheExisted && snapshot.aiCacheContent !== null) {
    fs.writeFileSync(aiCachePath, snapshot.aiCacheContent);
  } else if (!snapshot.aiCacheExisted && fs.existsSync(aiCachePath)) {
    fs.unlinkSync(aiCachePath);
  }
}

export function verifyWorkspaceIntegrity(snapshot: WorkspaceIntegritySnapshot): void {
  assert.ok(fs.existsSync(snapshot.rootEnvPath), `Root .env disappeared: ${snapshot.rootEnvPath}`);
  const currentEnvBytes = fs.readFileSync(snapshot.rootEnvPath);
  assert.equal(
    sha256Buffer(currentEnvBytes),
    snapshot.rootEnvSha256,
    'Root .env SHA-256 changed during E2E execution (R5 violation)',
  );
  assert.equal(
    currentEnvBytes.length,
    snapshot.rootEnvSize,
    'Root .env byte length changed during E2E execution (R5 violation)',
  );

  const envScan = findEnvFiles(snapshot.repoRoot);
  assert.deepEqual(
    envScan.actualEnvFiles,
    ['.env'],
    `Unexpected .env files created during E2E execution: ${envScan.actualEnvFiles.join(', ')}`,
  );
  assert.deepEqual(
    envScan.nestedEnvFiles,
    [],
    `Nested .env files created during E2E execution: ${envScan.nestedEnvFiles.join(', ')}`,
  );

  const currentAuth = snapshotAuthTree(snapshot.authDirPath);
  assert.deepEqual(
    currentAuth.sessionDirs,
    snapshot.authSessionDirs,
    '.wwebjs_auth session directories changed during E2E execution (R5 violation)',
  );
  assert.equal(
    currentAuth.activeClientIdSha256,
    snapshot.activeClientIdSha256,
    '.wwebjs_auth/.active_client_id SHA-256 changed during E2E execution (R5 violation)',
  );
  assert.equal(
    currentAuth.files.length,
    snapshot.authFiles.length,
    `.wwebjs_auth file count changed (${snapshot.authFiles.length} -> ${currentAuth.files.length})`,
  );
  for (let i = 0; i < snapshot.authFiles.length; i++) {
    const before = snapshot.authFiles[i];
    const after = currentAuth.files[i];
    assert.equal(after.relativePath, before.relativePath, '.wwebjs_auth file list altered');
    assert.equal(after.size, before.size, `.wwebjs_auth/${before.relativePath} size altered`);
    if (before.sha256 !== null) {
      assert.equal(after.sha256, before.sha256, `.wwebjs_auth/${before.relativePath} hash altered`);
    }
  }
}

export async function withWorkspaceGuard<T>(fn: (snapshot: WorkspaceIntegritySnapshot) => Promise<T>): Promise<T> {
  const snapshot = snapshotWorkspaceIntegrity();
  try {
    return await fn(snapshot);
  } finally {
    restoreRuntimeArtifacts(snapshot);
    verifyWorkspaceIntegrity(snapshot);
  }
}
