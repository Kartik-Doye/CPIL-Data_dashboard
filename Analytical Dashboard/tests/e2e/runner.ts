import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type RunnerMode = 'self' | 'all';
type TierOption = '1' | '2' | '3' | '4' | '5' | '6' | 'all';

function parseArgs(argv: string[]): { mode: RunnerMode; tier: TierOption; live: boolean } {
  let mode: RunnerMode = 'all';
  let tier: TierOption = 'all';
  let live = process.env.E2E_LIVE_DB === '1';

  for (const arg of argv) {
    if (arg === '--mode=self') mode = 'self';
    else if (arg === '--mode=all') mode = 'all';
    else if (arg === '--tier=1') tier = '1';
    else if (arg === '--tier=2') tier = '2';
    else if (arg === '--tier=3') tier = '3';
    else if (arg === '--tier=4') tier = '4';
    else if (arg === '--tier=5') tier = '5';
    else if (arg === '--tier=6') tier = '6';
    else if (arg === '--tier=all') tier = 'all';
    else if (arg === '--live') live = true;
  }

  return { mode, tier, live };
}

async function main() {
  const { mode, tier, live } = parseArgs(process.argv.slice(2));
  const e2eDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(e2eDir, '../../..');
  const tsxCli = path.join(repoRoot, 'node_modules/tsx/dist/cli.mjs');

  const files: string[] = [];
  if (mode === 'self') {
    files.push(path.join(e2eDir, 'harness.self.test.ts'));
  } else {
    if (tier === 'all') {
      files.push(
        path.join(e2eDir, 'harness.self.test.ts'),
        path.join(e2eDir, 'tier1_features.e2e.test.ts'),
        path.join(e2eDir, 'tier2_boundaries.e2e.test.ts'),
        path.join(e2eDir, 'tier3_cross_feature.e2e.test.ts'),
        path.join(e2eDir, 'tier4_scenarios.e2e.test.ts'),
        path.join(e2eDir, 'tier5_adversarial.e2e.test.ts'),
        path.join(e2eDir, 'tier6_deployment_hardening.e2e.test.ts'),
      );
    } else if (tier === '1') {
      files.push(path.join(e2eDir, 'tier1_features.e2e.test.ts'));
    } else if (tier === '2') {
      files.push(path.join(e2eDir, 'tier2_boundaries.e2e.test.ts'));
    } else if (tier === '3') {
      files.push(path.join(e2eDir, 'tier3_cross_feature.e2e.test.ts'));
    } else if (tier === '4') {
      files.push(path.join(e2eDir, 'tier4_scenarios.e2e.test.ts'));
    } else if (tier === '5') {
      files.push(path.join(e2eDir, 'tier5_adversarial.e2e.test.ts'));
    } else if (tier === '6') {
      files.push(path.join(e2eDir, 'tier6_deployment_hardening.e2e.test.ts'));
    }
  }

  console.log(`[E2E RUNNER] mode=${mode} tier=${tier} live=${live}`);
  console.log(`[E2E RUNNER] suites:\n${files.map((f) => `  - ${path.relative(repoRoot, f)}`).join('\n')}`);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(live ? { E2E_LIVE_DB: '1' } : {}),
  };

  const childArgs = [tsxCli, '--test', ...files];
  const exitCode = await new Promise<number>((resolve, reject) => {
    const child = spawn(process.execPath, childArgs, {
      cwd: repoRoot,
      env,
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('exit', (code) => resolve(code ?? 1));
  });

  if (exitCode === 0) {
    console.log(`[E2E RUNNER] PASS (mode=${mode}, tier=${tier})`);
  } else {
    console.error(`[E2E RUNNER] FAIL (exitCode=${exitCode}, mode=${mode}, tier=${tier})`);
  }
  process.exit(exitCode);
}

void main();
