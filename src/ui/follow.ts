/**
 * Follow mode for the Working list. While a request runs, the list selects the row that shows what is
 * happening now, so Raycast scrolls it into view. The user can take over: once they move the selection
 * themselves, the list stops following for the rest of this run.
 *
 * Everything here is pure. The screen keeps one `Follow` value and feeds it rows and selection events.
 */

/** The only row fields follow mode reads. */
export interface FollowRow {
  id: string;
  active: boolean;
}

export interface Follow {
  /** True until the user moves the selection. */
  following: boolean;
  /** The row id this screen last asked Raycast to select. */
  target?: string;
  /** Targets this screen moved away from, and when. A late selection event for one of them is still ours. */
  left: { id: string; at: number }[];
}

/**
 * How long a selection event for a target we already left still counts as ours.
 * Raycast reports a selection after it applies it, so an event can arrive after the next target was set.
 */
export const staleMs = 1000;

export function startFollow(): Follow {
  return { following: true, left: [] };
}

/**
 * The row to follow: the lowest row that is active, else the last row.
 * The target only moves down. If the previous target is still in the list below that row, it stays,
 * so calls that finish in a different order never pull the selection back up.
 */
export function followTarget(rows: readonly FollowRow[], previous?: string): string | undefined {
  if (!rows.length) return undefined;
  const active = rows.findLastIndex((row) => row.active);
  const newest = active >= 0 ? active : rows.length - 1;
  const kept = previous === undefined ? -1 : rows.findIndex((row) => row.id === previous);
  return rows[Math.max(newest, kept)].id;
}

/** Points the follow state at the current rows. A user who took over keeps their selection. */
export function aim(follow: Follow, rows: readonly FollowRow[], now: number): Follow {
  if (!follow.following) return follow;
  const target = followTarget(rows, follow.target);
  if (target === follow.target) return follow;
  const left = follow.target === undefined ? follow.left : [...follow.left, { id: follow.target, at: now }];
  return { following: true, target, left: left.filter((item) => now - item.at <= staleMs) };
}

/**
 * A selection event from Raycast. It is ours when it names the current target, or a target we left
 * less than `staleMs` ago. An empty selection means nothing. Any other row means the user moved
 * the selection, and following stops for this run.
 */
export function selected(follow: Follow, id: string | null | undefined, now: number): Follow {
  if (!follow.following || !id || id === follow.target) return follow;
  if (follow.left.some((item) => item.id === id && now - item.at <= staleMs)) return follow;
  return { following: false, target: follow.target, left: [] };
}
