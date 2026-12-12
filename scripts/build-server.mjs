import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

async function buildServerBundles() {
  const commonOptions = {
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    packages: 'external',
    sourcemap: true,
    logLevel: 'info',
  };

  await esbuild.build({
    ...commonOptions,
    entryPoints: [path.join(repoRoot, 'Analytical Dashboard', 'server.ts')],
    outfile: path.join(repoRoot, 'dist-server', 'server.mjs'),
  });

  await esbuild.build({
    ...commonOptions,
    entryPoints: [path.join(repoRoot, 'Analytical Dashboard', 'whatsappWorker.ts')],
    outfile: path.join(repoRoot, 'dist-server', 'whatsappWorker.mjs'),
  });
}

buildServerBundles().catch((err) => {
  console.error('[build-server] Build failed:', err);
  process.exit(1);
});
