import { environment, getPreferenceValues, LocalStorage } from "@raycast/api";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import type { SharedKV } from "../contracts";
import { withLock } from "./index";

export const raycastKV: SharedKV = {
  exclusive: (fn) => withLock(environment.supportPath, fn),
  async get<T>(key: string): Promise<T | undefined> {
    const encoded = await LocalStorage.getItem<string>(key);
    return encoded === undefined ? undefined : JSON.parse(encoded);
  },
  async set(key, value) {
    await LocalStorage.setItem(key, JSON.stringify(value));
  },
  async remove(key) {
    await LocalStorage.removeItem(key);
  },
  async keys() {
    return Object.keys(await LocalStorage.allItems());
  },
};

export function getMonidApiKey(): string {
  const value = getPreferenceValues<{ monidApiKey?: string }>().monidApiKey?.trim();
  if (value) return value;
  try {
    return (
      parseEnv(readFileSync(join(homedir(), ".config/raycast-do-anything/env"), "utf8")).MONID_API_KEY?.trim() ?? ""
    );
  } catch {
    return "";
  }
}
