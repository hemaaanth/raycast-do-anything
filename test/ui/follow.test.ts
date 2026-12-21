import { describe, expect, it } from "vitest";
import {
  aim,
  followTarget,
  selected,
  settleMs,
  staleMs,
  startFollow,
  type Follow,
  type FollowRow,
} from "../../src/ui/follow";

const row = (id: string, active = false): FollowRow => ({ id, active });

/** Feeds each frame of rows to follow mode and returns the target after each frame. */
function play(frames: FollowRow[][], start: Follow = startFollow(0)) {
  let follow = start;
  return frames.map((rows, index) => {
    follow = aim(follow, rows, index * 10);
    // Raycast echoes the selection it applied. That echo must never stop following.
    follow = selected(follow, follow.target, index * 10 + 5);
    return follow.following ? follow.target : undefined;
  });
}

describe("followTarget", () => {
  it("follows the newest row when nothing is active", () => {
    expect(followTarget([row("a"), row("b"), row("c")])).toBe("c");
  });

  it("follows the active row", () => {
    expect(followTarget([row("a"), row("b", true), row("c")])).toBe("b");
  });

  it("follows the lowest active row when several are active", () => {
    expect(followTarget([row("a", true), row("b", true), row("c")])).toBe("b");
  });

  it("never moves up to an active row above the previous target", () => {
    expect(followTarget([row("a", true), row("b"), row("c")], "c")).toBe("c");
  });

  it("moves down to a newer row", () => {
    expect(followTarget([row("a"), row("b"), row("planning", true)], "b")).toBe("planning");
  });

  it("falls back when the previous target left the list", () => {
    expect(followTarget([row("a"), row("b", true)], "gone")).toBe("b");
  });

  it("has no target for an empty list", () => {
    expect(followTarget([])).toBeUndefined();
  });

  it("stays on the last row once the run finished", () => {
    expect(followTarget([row("a"), row("b"), row("render")], "render")).toBe("render");
  });
});

describe("user moved the selection", () => {
  it("stops following when the user selects another row", () => {
    let follow = aim(startFollow(0), [row("a"), row("b", true)], 0);
    follow = selected(follow, "a", 1000);
    expect(follow.following).toBe(false);
    // New rows no longer move the selection.
    const next = aim(follow, [row("a"), row("b"), row("c", true)], 1100);
    expect(next).toBe(follow);
  });

  it("keeps following for the echo of its own selection", () => {
    const follow = aim(startFollow(0), [row("a"), row("b", true)], 0);
    expect(selected(follow, "b", 10)).toBe(follow);
  });

  it("keeps following for an empty selection", () => {
    const follow = aim(startFollow(0), [row("a", true)], 0);
    expect(selected(follow, null, 10).following).toBe(true);
    expect(selected(follow, undefined, 10).following).toBe(true);
  });

  it("keeps following for a late echo of a target it just left", () => {
    let follow = aim(startFollow(0), [row("a", true)], 0);
    follow = aim(follow, [row("a"), row("b", true)], 100);
    expect(follow.target).toBe("b");
    expect(selected(follow, "a", 100 + staleMs).following).toBe(true);
  });

  it("treats an old target as the user's choice once the echo window passed", () => {
    let follow = aim(startFollow(0), [row("a", true)], 0);
    follow = aim(follow, [row("a"), row("b", true)], 100);
    expect(selected(follow, "a", 101 + staleMs).following).toBe(false);
  });

  it("stays stopped for the rest of the run", () => {
    let follow = aim(startFollow(0), [row("a"), row("b", true)], 0);
    follow = selected(follow, "a", 1000);
    follow = selected(follow, "b", 1010);
    expect(follow.following).toBe(false);
  });
});

describe("settle window after a target change", () => {
  it("ignores the first row Raycast reports at mount", () => {
    let follow = aim(startFollow(0), [row("s1"), row("s2"), row("planning", true)], 0);
    follow = selected(follow, "s1", 50);
    expect(follow.following).toBe(true);
    expect(follow.target).toBe("planning");
  });

  it("ignores another row 100 ms after a target change", () => {
    let follow = aim(startFollow(0), [row("a", true)], 0);
    follow = aim(follow, [row("a"), row("b"), row("c", true)], 5000);
    expect(selected(follow, "b", 5100).following).toBe(true);
  });

  it("treats another row 700 ms after a target change as a user move", () => {
    let follow = aim(startFollow(0), [row("a", true)], 0);
    follow = aim(follow, [row("a"), row("b"), row("c", true)], 5000);
    expect(5700 - 5000).toBeGreaterThan(settleMs);
    expect(selected(follow, "b", 5700).following).toBe(false);
  });

  it("keeps following to the next target after an ignored event", () => {
    let follow = aim(startFollow(0), [row("a"), row("b", true)], 0);
    follow = selected(follow, "a", 100);
    follow = aim(follow, [row("a"), row("b"), row("c", true)], 2000);
    expect(follow.following).toBe(true);
    expect(follow.target).toBe("c");
  });
});

describe("follow mode on real run shapes", () => {
  it("follows a 6-call script without jumping back while calls finish out of order", () => {
    const steps = [row("s1"), row("s2")];
    const targets = play([
      [...steps, row("planning", true)],
      // Approved: both tools wait for their first call.
      [...steps, row("c1:1", true), row("c1:2", true)],
      // Tool 1 call 1 and tool 2 call 1 run.
      [...steps, row("c1:1", true), row("c1:2", true)],
      // Tool 1 calls 2 and 3 arrive above tool 2.
      [...steps, row("c1:1", true), row("c1:1:2", true), row("c1:1:3", true), row("c1:2", true)],
      // Tool 2 call 1 finishes first, then call 2 and 3 arrive.
      [...steps, row("c1:1", true), row("c1:1:2", true), row("c1:1:3", true), row("c1:2"), row("c1:2:2", true)],
      [...steps, row("c1:1"), row("c1:1:2", true), row("c1:1:3"), row("c1:2"), row("c1:2:2"), row("c1:2:3", true)],
      // The last call finishes before an earlier one.
      [...steps, row("c1:1"), row("c1:1:2", true), row("c1:1:3"), row("c1:2"), row("c1:2:2"), row("c1:2:3")],
      [
        ...steps,
        row("c1:1"),
        row("c1:1:2"),
        row("c1:1:3"),
        row("c1:2"),
        row("c1:2:2"),
        row("c1:2:3"),
        row("planning", true),
      ],
      [
        ...steps,
        row("c1:1"),
        row("c1:1:2"),
        row("c1:1:3"),
        row("c1:2"),
        row("c1:2:2"),
        row("c1:2:3"),
        row("render", true),
      ],
    ]);
    expect(targets).toEqual(["planning", "c1:2", "c1:2", "c1:2", "c1:2:2", "c1:2:3", "c1:2:3", "planning", "render"]);
  });

  it("follows a 4-tool batch with plan rows", () => {
    const plan = [row("discover"), row("i1"), row("i2"), row("i3"), row("i4")];
    const runs = (done: string[]) => ["b:1", "b:2", "b:3", "b:4"].map((id) => row(id, !done.includes(id)));
    const targets = play([
      [row("discover", true)],
      [row("discover"), row("i1", true)],
      [...plan, row("planning", true)],
      [...plan, ...runs([])],
      [...plan, ...runs(["b:4"])],
      [...plan, ...runs(["b:4", "b:1"])],
      [...plan, ...runs(["b:4", "b:1", "b:3", "b:2"]), row("planning", true)],
    ]);
    expect(targets).toEqual(["discover", "i1", "planning", "b:4", "b:4", "b:4", "planning"]);
  });

  it("does nothing extra after the run ends", () => {
    let follow = startFollow(0);
    const rows = [row("a"), row("render")];
    follow = aim(follow, rows, 0);
    expect(aim(follow, rows, 50)).toBe(follow);
    expect(follow.target).toBe("render");
  });
});
