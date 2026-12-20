import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { it, expect } from "vitest";
import { withLock } from "../../../src/core/storage";

it("recovers a dead or expired spending lock with one winner at a time", async () => {
  const dir = await mkdtemp(".lock-test-");
  try {
    const lock = join(dir, "spend.lock");
    for (const owner of [
      { pid: 2147483647, timestamp: Date.now() },
      { pid: process.pid, timestamp: Date.now() - 60000 },
    ]) {
      await mkdir(lock);
      await writeFile(join(lock, "stale.json"), JSON.stringify(owner));
      let active = 0,
        peak = 0;
      await Promise.all(
        Array.from({ length: 6 }, () =>
          withLock(dir, async () => {
            peak = Math.max(++active, peak);
            await sleep(5);
            active--;
          }),
        ),
      );
      expect(peak).toBe(1);
      expect(await readdir(dir)).toEqual([]);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it("leaves a live spending lock in place until release", async () => {
  const dir = await mkdtemp(".lock-test-");
  try {
    let second: Promise<unknown> | undefined;
    let entered = false;
    await withLock(dir, async () => {
      const lock = join(dir, "spend.lock");
      const [marker] = await readdir(lock);
      const metadata = JSON.parse(await readFile(join(lock, marker), "utf8"));
      expect(metadata.pid).toBe(process.pid);
      expect(metadata.timestamp).toBeGreaterThan(0);
      second = withLock(dir, async () => {
        entered = true;
      });
      await sleep(80);
      expect(entered).toBe(false);
    });
    await second;
    expect(entered).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
