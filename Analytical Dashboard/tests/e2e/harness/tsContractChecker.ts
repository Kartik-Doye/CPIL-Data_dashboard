import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getRepoRoot } from './envGuard.js';

export interface TypeCheckResult {
  ok: boolean;
  diagnostics: Array<{ code: number; message: string }>;
}

export function checkVirtualTypeScriptSnippet(code: string): TypeCheckResult {
  const repoRoot = getRepoRoot();
  const tmpDir = path.join(repoRoot, 'Analytical Dashboard/tests/e2e/.contract_tmp');
  fs.mkdirSync(tmpDir, { recursive: true });

  const id = randomUUID();
  const snippetPath = path.join(tmpDir, `snippet_${id}.ts`);
  const tsconfigPath = path.join(tmpDir, `tsconfig_${id}.json`);
  const normalizedCode = code.replace(
    /['"]\.\/Analytical Dashboard\/src\/types['"]/g,
    "'../../../src/types.js'",
  );

  fs.writeFileSync(snippetPath, normalizedCode, 'utf-8');
  fs.writeFileSync(
    tsconfigPath,
    JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'bundler',
        noEmit: true,
        skipLibCheck: true,
        jsx: 'react-jsx',
        resolveJsonModule: true,
        allowJs: true,
      },
      files: [snippetPath],
    }),
    'utf-8',
  );

  try {
    const tscBin = path.join(repoRoot, 'node_modules/typescript/bin/tsc');
    const res = spawnSync(process.execPath, [tscBin, '--noEmit', '-p', tsconfigPath], {
      cwd: repoRoot,
      encoding: 'utf-8',
    });

    const output = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
    if (res.status === 0) {
      return { ok: true, diagnostics: [] };
    }

    const diagnostics = output
      .split(/\r?\n/)
      .filter((line) => /error TS\d+:/i.test(line))
      .map((line) => {
        const m = line.match(/error TS(\d+):\s*(.+)$/);
        return {
          code: m ? Number(m[1]) : 0,
          message: m ? m[2] : line,
        };
      });

    return {
      ok: false,
      diagnostics: diagnostics.length > 0 ? diagnostics : [{ code: res.status ?? 1, message: output || 'tsc failed' }],
    };
  } finally {
    try { fs.rmSync(snippetPath, { force: true }); } catch { /* ignore */ }
    try { fs.rmSync(tsconfigPath, { force: true }); } catch { /* ignore */ }
    try {
      if (fs.existsSync(tmpDir) && fs.readdirSync(tmpDir).length === 0) {
        fs.rmdirSync(tmpDir);
      }
    } catch {
      // ignore
    }
  }
}
