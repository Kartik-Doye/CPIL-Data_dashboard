import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Resolves the workspace root directory reliably whether executed via tsx from source
 * (`Analytical Dashboard/...`) or from compiled bundles (`dist-server/server.mjs`).
 */
export function resolveProjectRoot(importMetaUrl: string = import.meta.url): string {
  const candidates: string[] = [];
  try {
    candidates.push(path.dirname(fileURLToPath(importMetaUrl)));
  } catch {
    // ignore invalid import.meta.url
  }
  candidates.push(process.cwd());

  for (const startDir of candidates) {
    let current = path.resolve(startDir);
    for (let depth = 0; depth <= 6; depth += 1) {
      if (fs.existsSync(path.join(current, 'product-config.json'))) {
        return current;
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  return process.cwd();
}
