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

/** A widget and a command can run in separate processes. Never steal a slow writer's lock. */
export async function withLock<T>(dir: string, operation: () => Promise<T>) {
  const lock = join(dir, "spend.lock");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const until = Date.now() + 2000;
  while (true) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= until) throw new Error("The spending ledger is busy. Try again shortly.");
      await sleep(25);
    }
  }
  try {
    return await operation();
  } finally {
    await rmdir(lock);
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
