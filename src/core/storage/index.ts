import { mkdir, readFile, writeFile, rename, readdir, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { KV, SharedKV } from "../contracts";

export class MemoryKV implements KV {
  private values = new Map<string, unknown>();
  async get<T>(key: string) {
    return structuredClone(this.values.get(key)) as T | undefined;
  }
  async set<T>(key: string, value: T) {
    this.values.set(key, structuredClone(value));
  }
  async keys() {
    return [...this.values.keys()];
  }
  async remove(key: string) {
    this.values.delete(key);
  }
}

const lockLifetimeMs = 10000;
function dead(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

async function clearAbandonedLock(lock: string) {
  try {
    const [marker] = await readdir(lock);
    if (!marker) return; // An empty directory can already be replaced by rename.
    const path = join(lock, marker);
    const { pid, timestamp } = JSON.parse(await readFile(path, "utf8"));
    if (dead(pid) || Date.now() - timestamp > lockLifetimeMs) {
      // Only unlink the generation we observed. A new owner has a different filename.
      await rm(path, { force: true });
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** Only local state changes belong here. Never hold the lock across a network call. */
export async function withLock<T>(dir: string, operation: () => Promise<T>) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, "spend.lock");
  const token = randomUUID();
  const candidate = join(dir, ".spend-" + token);
  const marker = token + ".json";
  await mkdir(candidate, { mode: 0o700 });
  const until = Date.now() + 2000;
  try {
    await writeFile(join(candidate, marker), JSON.stringify({ pid: process.pid, timestamp: Date.now() }));
    while (true) {
      try {
        // POSIX rename replaces an empty directory atomically, never a populated lock.
        await rename(candidate, lock);
        break;
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        if (Date.now() >= until) throw new Error("The spending ledger is busy. Try again shortly.");
        await clearAbandonedLock(lock);
        await sleep(25);
      }
    }
  } catch (error) {
    await rm(candidate, { recursive: true, force: true });
    throw error;
  }
  try {
    return await operation();
  } finally {
    await releaseLock(lock, marker);
  }
}

async function releaseLock(lock: string, marker: string) {
  await rm(join(lock, marker), { force: true });
  try {
    await rmdir(lock);
  } catch (error) {
    // The next writer can acquire immediately after we remove our marker.
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
}

export class FileKV implements SharedKV {
  constructor(private dir: string) {}
  exclusive<T>(fn: () => Promise<T>) {
    return withLock(this.dir, fn);
  }
  private path(key: string) {
    return join(this.dir, Buffer.from(key).toString("base64url") + ".json");
  }
  async get<T>(key: string): Promise<T | undefined> {
    try {
      return JSON.parse(await readFile(this.path(key), "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  async set<T>(key: string, value: T) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const tmp = join(this.dir, randomUUID() + ".tmp");
    await writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
    await rename(tmp, this.path(key));
  }
  async keys() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    return (await readdir(this.dir))
      .filter((k) => k.endsWith(".json"))
      .map((k) => Buffer.from(k.slice(0, -5), "base64url").toString());
  }
  async remove(key: string) {
    await rm(this.path(key), { force: true });
  }
}
