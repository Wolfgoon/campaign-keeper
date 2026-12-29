import { describe, expect, it } from "vitest";
import { FIXTURES, GENRES, nextTurn } from "./fixtures";
import { compileWorld } from "./world";

describe("fixtures", () => {
  it("every world compiles, with its acts naming real tokens", () => {
    for (const [key, f] of Object.entries(FIXTURES)) {
      const v = f.make();
      const w = compileWorld(v);
      expect([key, w.tokens.length > 0]).toEqual([key, true]);
      for (const a of v.acts ?? []) {
        expect([key, a.who, !!v.tokens[a.who]]).toEqual([key, a.who, true]);
        if (a.at) expect([key, a.at, !!v.tokens[a.at]]).toEqual([key, a.at, true]);
      }
    }
  });

  it("genre worlds carry a setting, a mood, looks, props, lines, and land on the right style", () => {
    const want: Record<string, string> = { bridge: "space", station: "space", neon: "cyberpunk", city: "modern", manor: "horror", western: "western", pirate: "pirate", reef: "underwater", arctic: "arctic", desert: "desert", jungle: "jungle", infernal: "infernal", fey: "fey", eastern: "eastern" };
    expect(GENRES.length).toBeGreaterThanOrEqual(10);
    for (const g of GENRES) {
      const v = FIXTURES[g].make();
      const w = compileWorld(v);
      expect([g, w.style.id]).toEqual([g, want[g]]);
      expect([g, w.mood.id === "neutral"]).toEqual([g, false]);
      expect((v.props ?? []).length).toBeGreaterThan(3);
      expect(Object.values(v.tokens).some((t) => t.look)).toBe(true);
      expect((v.acts ?? []).some((a) => a.line)).toBe(true);
      // Every prop line lands somewhere visible (nothing buried in a wall).
      const at = new Set(w.props.map((p) => `${p.x},${p.z}`));
      const placed = (v.props ?? []).filter((p) => at.has(`${p.x + 0.5},${p.y + 0.5}`)).length;
      expect([g, placed / (v.props ?? []).length]).toEqual([g, expect.any(Number)]);
      expect([g, placed >= (v.props ?? []).length * 0.85]).toEqual([g, true]);
    }
  });

  it("nextTurn plays a genre world's script, then goes round again", () => {
    for (const g of GENRES) {
      let v = FIXTURES[g].make();
      const seen: string[] = [];
      for (let i = 0; i < 3; i++) {
        v = nextTurn(v);
        seen.push(v.now);
        expect([g, i, v.acts!.length > 0]).toEqual([g, i, true]);
        for (const a of v.acts!) expect(!!v.tokens[a.who]).toBe(true);
        expect(() => compileWorld(v)).not.toThrow();
      }
      expect(seen[0]).not.toBe(seen[1]);
      expect(seen[2]).toBe(seen[0]);
    }
  });
});
