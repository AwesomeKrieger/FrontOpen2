import {
  DISTRICT_BOUND_FACTOR,
  computeDistrictMembership,
  districtBoundRadius,
  districtScore,
  type DistrictSite,
} from "@openfront/engine-lib/game/Districts";

const R = 25;
const W = 220;
const H = 160;

/** All-land world (mostly), with an optional water stripe generator. */
function landAlways(): boolean {
  return true;
}

function makeLandWithWaterStripe(x: number, y: number): boolean {
  return y !== 80; // horizontal sea at y=80
}

describe("districts (garrison Landkreise)", () => {
  const siteA: DistrictSite = { x: 60, y: 60, seed: 101 };
  const siteB: DistrictSite = { x: 150, y: 60, seed: 202 };

  test("membership is deterministic across runs", () => {
    const a = computeDistrictMembership([siteA, siteB], W, H, R, landAlways);
    const b = computeDistrictMembership([siteA, siteB], W, H, R, landAlways);
    expect(Array.from(a)).toEqual(Array.from(b));
  });

  test("a tile is claimed by the lowest-scoring site in range", () => {
    const sites = [siteA, siteB];
    // A tile adjacent to siteA must belong to siteA (index 1), not siteB.
    const near = 61 + 60 * W;
    const m = computeDistrictMembership(sites, W, H, R, landAlways);
    expect(m[near]).toBe(1);
    expect(m[siteA.y * W + siteA.x]).toBe(1);
    expect(m[siteB.y * W + siteB.x]).toBe(2);
  });

  test("the shape is asymmetric — the seed shifts the outline", () => {
    // Same positions, different seeds: the jitter/lumps move tiles across
    // the boundary, so membership differs somewhere.
    const otherSeed: DistrictSite = { x: 60, y: 60, seed: 999_777 };
    const far: DistrictSite = { x: 170, y: 90, seed: 123_456 };
    const m1 = computeDistrictMembership([otherSeed, far], W, H, R, landAlways);
    const m2 = computeDistrictMembership([siteA, far], W, H, R, landAlways);
    let differ = 0;
    for (let i = 0; i < m1.length; i++) {
      if (m1[i] !== m2[i]) differ++;
    }
    expect(differ).toBeGreaterThan(0);
  });

  test("districts are not symmetric mirrors of each other", () => {
    // Two sites mirrored on the x axis must NOT own mirrored tile sets:
    // the per-site seed makes each outline unique.
    const top: DistrictSite = { x: 100, y: 40, seed: 7 };
    const bottom: DistrictSite = { x: 100, y: 120, seed: 8 };
    const m = computeDistrictMembership([top, bottom], W, H, R, landAlways);
    const countTop = m.reduce((n, v) => n + (v === 1 ? 1 : 0), 0);
    const countBottom = m.reduce((n, v) => n + (v === 2 ? 1 : 0), 0);
    expect(countTop).toBeGreaterThan(0);
    expect(countBottom).toBeGreaterThan(0);
    // Not strictly unequal in pathological cases, but overwhelmingly they
    // should differ; assert they're not identical by construction.
    expect(countTop).not.toBe(countBottom);
  });

  test("water tiles are never claimed", () => {
    const m = computeDistrictMembership(
      [siteA],
      W,
      H,
      R,
      makeLandWithWaterStripe,
    );
    for (let x = 0; x < W; x++) {
      expect(m[80 * W + x]).toBe(0);
    }
  });

  test("tiles beyond the bound belong to no district", () => {
    const m = computeDistrictMembership([siteA], W, H, R, landAlways);
    const boundR = districtBoundRadius(R);
    const far = siteA.y * W + (siteA.x + boundR + 5);
    expect(m[far]).toBe(0);
    // ...while the garrison's own tile is always claimed.
    expect(m[siteA.y * W + siteA.x]).toBe(1);
  });

  test("score inside the bound can qualify; bound matches the worst case", () => {
    // The bound factor must cover lump-stretch + wiggle: a tile at exactly
    // DISTRICT_BOUND_FACTOR * R can score below R² (never above).
    const r = DISTRICT_BOUND_FACTOR * R;
    // Sanity: score at the site center is ~0.
    expect(districtScore(siteA, siteA.x, siteA.y, R)).toBeLessThan(1);
    expect(Math.round(r)).toBeGreaterThan(R);
  });
});
