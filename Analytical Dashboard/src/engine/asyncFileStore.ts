import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const fileWriteQueues = new Map<string, Promise<unknown>>();

/**
 * Serializes asynchronous operations targeting the same file path so concurrent
 * read-modify-write callers cannot interleave or corrupt JSON files.
 */
export function enqueueFileOperation<T>(filePath: string, task: () => Promise<T>): Promise<T> {
  const key = path.resolve(filePath).toLowerCase();
  const prev = fileWriteQueues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  const tracked = next.finally(() => {
    if (fileWriteQueues.get(key) === tracked) {
      fileWriteQueues.delete(key);
    }
  });
  fileWriteQueues.set(key, tracked);
  return next;
}

/**
 * Atomically writes UTF-8 content to disk via a temporary file + rename with Windows retry handling.
 */
export async function atomicWriteFile(filePath: string, content: string | Buffer): Promise<void> {
  const resolved = path.resolve(filePath);
  await fs.promises.mkdir(path.dirname(resolved), { recursive: true });
  const tempPath = `${resolved}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;

  try {
    await fs.promises.writeFile(tempPath, content, typeof content === 'string' ? 'utf-8' : undefined);
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await fs.promises.rename(tempPath, resolved);
        return;
      } catch (err: any) {
        lastError = err;
        if (err?.code === 'EPERM' || err?.code === 'EACCES' || err?.code === 'EBUSY') {
          await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
          continue;
        }
        throw err;
      }
    }
    throw lastError;
  } finally {
    await fs.promises.unlink(tempPath).catch(() => undefined);
  }
}

/**
 * Atomically writes a serialized JSON object via per-file queue locking.
 */
export async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await enqueueFileOperation(filePath, async () => {
    await atomicWriteFile(filePath, JSON.stringify(data, null, 2));
  });
}

/**
 * Atomically mutates a JSON object on disk inside the per-file mutex queue.
 */
export async function updateJsonFile<T extends Record<string, any>>(
  filePath: string,
  updater: (current: T) => T | Promise<T>,
  defaultObj: T = {} as T,
): Promise<T> {
  return enqueueFileOperation(filePath, async () => {
    let current: T = { ...defaultObj };
    try {
      if (fs.existsSync(filePath)) {
        const raw = await fs.promises.readFile(filePath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          current = parsed as T;
        }
      }
    } catch {
      current = { ...defaultObj };
    }
    const next = await updater(current);
    await atomicWriteFile(filePath, JSON.stringify(next, null, 2));
    return next;
  });
}
