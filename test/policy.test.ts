import { describe, expect, it } from "vitest";
import { canDraft, canSend, DEFAULT_POLICY, isGroupJid, parsePolicy } from "../src/policy.js";

describe("policy", () => {
  it("defaults to read_only for empty, null or garbage input", () => {
    for (const v of [undefined, null, {}, "x", 42, { mode: "yolo" }]) {
      expect(parsePolicy(v)).toEqual(DEFAULT_POLICY);
    }
  });

  it("keeps valid modes and only confirm_send may send", () => {
    const d = parsePolicy({ mode: "draft_only" });
    const c = parsePolicy({ mode: "confirm_send" });
    expect([canDraft(d), canSend(d)]).toEqual([true, false]);
    expect([canDraft(c), canSend(c)]).toEqual([true, true]);
    expect([canDraft(DEFAULT_POLICY), canSend(DEFAULT_POLICY)]).toEqual([false, false]);
  });

  it("lets policy lower caps but never raise them above the ceiling", () => {
    expect(parsePolicy({ maxPerHour: 5, maxPerDay: 10 })).toMatchObject({
      maxPerHour: 5,
      maxPerDay: 10,
    });
    expect(parsePolicy({ maxPerHour: 999, maxPerDay: 999 })).toMatchObject({
      maxPerHour: 20,
      maxPerDay: 50,
    });
  });

  it("never allows groups, whatever the stored value", () => {
    expect(parsePolicy({ allowGroups: true }).allowGroups).toBe(false);
    expect(isGroupJid("123@g.us")).toBe(true);
    expect(isGroupJid("60123@s.whatsapp.net")).toBe(false);
  });
});
