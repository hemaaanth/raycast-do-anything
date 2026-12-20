import { vi } from "vitest";

const items = new Map<string, string | number | boolean>();
export const LocalStorage = {
  getItem: async (key: string) => items.get(key),
  setItem: async (key: string, value: string | number | boolean) => {
    items.set(key, value);
  },
  removeItem: async (key: string) => {
    items.delete(key);
  },
  allItems: async () => Object.fromEntries(items),
  clear: async () => items.clear(),
};
export const getPreferenceValues = vi.fn(() => ({}));
export const List = Object.assign("List", { EmptyView: "List.EmptyView", Item: "List.Item" });
export const Widget = { List: "Widget.List", EmptyState: "Widget.EmptyState" };
