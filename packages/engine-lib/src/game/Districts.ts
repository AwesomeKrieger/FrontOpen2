/**
 * Districts — the shared pure math behind garrison "Landkreise".
 *
 * Every garrison is the seat of one irregular district: a jittered Voronoi
 * cell around the garrison site. The outline is deliberately lumpy and
 * asymmetric (like a real administrative district):
 *
 *  - a coarse per-block radius factor (DISTRICT_LUMP_BLOCK) stretches and
 *    shrinks the cell in 6×6-tile regions — the big lobes and notches,
 *  - a finer per-block wiggle (DISTRICT_WIGGLE_BLOCK) adds jaggedness on
 *    3×3-tile regions so the border reads as "verwinkelt", not round.
 *
 * A tile belongs to the district of the site with the LOWEST score, capped by
 * `districtBoundDistSq` so far-away tiles belong to no district at all.
 *
 * Membership depends ONLY on the site positions and their seeds — never on
 * tile ownership — so the engine cache and the client renderer compute
 * identical districts from these same functions. `computeDistrictMembership`
 * is the one implementation both sides call.
 */

/** A garrison site in tile coordinates. `seed` is the garrison's unit id. */
export interface DistrictSite {
  x: number;
  y: number;
  seed: number;
}

/**
 * Coarse block (in tiles) whose hashed radius factor shapes the silhouette.
 * Larger = broader lobes; 6 keeps lobes readable at the default 25-tile radius.
 */
export const DISTRICT_LUMP_BLOCK = 6;

/** Fine block (in tiles) for the jagged edge wiggle. */
export const DISTRICT_WIGGLE_BLOCK = 3;

/** Min/max radius factor per lump block — the source of the asymmetry. */
export const DISTRICT_LUMP_MIN = 0.62;
export const DISTRICT_LUMP_MAX = 1.32;

/**
 * Edge wiggle: fraction of R² added to (or subtracted from) the squared
 * distance per wiggle block. ~0.2 R² swings the boundary by roughly ±10% R.
 */
export const DISTRICT_WIGGLE = 0.2;

/**
 * A tile can only belong to a district if its squared distance to the site is
 * within (FACTOR·R)². Worst case: score = d²/lump² + wiggle < R² needs
 * d² < (R² + 0.2R²)·1.32² ≈ 2.09 R², i.e. d ≤ 1.447 R. 1.45 covers it.
 */
export const DISTRICT_BOUND_FACTOR = 1.45;

/**
 * Integer hash → [0, 1). Deterministic on every platform and in both the
 * engine and the client (no Math.random anywhere near districts).
 */
export function districtHash01(a: number, b: number, c: number): number {
  let h =
    Math.imul(a | 0, 0x27d4eb2d) ^
    Math.imul(b | 0, 0x9e3779b1) ^
    Math.imul(c | 0, 0x85ebca6b);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/** Squared distance between the site center and the tile center. */
export function districtCenterDistSq(
  site: DistrictSite,
  tx: number,
  ty: number,
): number {
  const dx = tx + 0.5 - (site.x + 0.5);
  const dy = ty + 0.5 - (site.y + 0.5);
  return dx * dx + dy * dy;
}

/** Radius factor of the coarse lump block containing the tile. */
export function districtLumpFactor(
  site: DistrictSite,
  tx: number,
  ty: number,
): number {
  const bx = Math.floor(tx / DISTRICT_LUMP_BLOCK);
  const by = Math.floor(ty / DISTRICT_LUMP_BLOCK);
  return (
    DISTRICT_LUMP_MIN +
    districtHash01(site.seed, bx, by) * (DISTRICT_LUMP_MAX - DISTRICT_LUMP_MIN)
  );
}

/**
 * District claim score of `tile` for `site` under base radius `radius` —
 * lower is a stronger claim. The lumped denominator makes the cell lumpy and
 * asymmetric; the wiggle term adds the jagged staircase on fine blocks.
 */
export function districtScore(
  site: DistrictSite,
  tx: number,
  ty: number,
  radius: number,
): number {
  const d2 = districtCenterDistSq(site, tx, ty);
  const lump = districtLumpFactor(site, tx, ty);
  let score = d2 / (lump * lump);
  const wx = Math.floor(tx / DISTRICT_WIGGLE_BLOCK);
  const wy = Math.floor(ty / DISTRICT_WIGGLE_BLOCK);
  score +=
    (districtHash01(site.seed + 1, wx, wy) * 2 - 1) *
    DISTRICT_WIGGLE *
    radius *
    radius;
  return score;
}

/** Max squared site distance at which a tile may belong to a district. */
export function districtBoundDistSq(radius: number): number {
  const r = DISTRICT_BOUND_FACTOR * radius;
  return r * r;
}

/** Integer radius (plus margin) of the tile bounding box around a site. */
export function districtBoundRadius(radius: number): number {
  return Math.ceil(DISTRICT_BOUND_FACTOR * radius) + 1;
}

/**
 * Sites within this distance of each other can compete for the same tile:
 * both may score < R² there, so the argmin must consider them. A competitor
 * beating site i at tile t must itself be within the bound of t, so
 * dist(i, j) ≤ 2·√2.1·R ≈ 2.9 R; 3 covers the float margin.
 */
export function districtCompetitorDistSq(radius: number): number {
  return 9 * radius * radius;
}

/**
 * Computes district membership for a whole map.
 *
 * `out` (or a fresh Int16Array) maps tileIndex = y * width + x to
 * districtIndex + 1, with 0 = "no district" (outside every bound, or water —
 * `isLand` gates which tiles are eligible at all).
 *
 * The exact same function runs in the engine (authoritative) and the client
 * (renderer), so both agree tile for tile.
 */
export function computeDistrictMembership(
  sites: readonly DistrictSite[],
  width: number,
  height: number,
  radius: number,
  isLand: (x: number, y: number) => boolean,
  out?: Int16Array,
): Int16Array {
  const membership = out ?? new Int16Array(width * height);
  membership.fill(0);
  if (sites.length === 0) {
    return membership;
  }

  const boundR = districtBoundRadius(radius);
  const boundSq = districtBoundDistSq(radius);
  const radiusSq = radius * radius;
  const competitorSq = districtCompetitorDistSq(radius);

  // Per-site competitor lists: only nearby sites can contest the same tile.
  const competitors: number[][] = new Array(sites.length);
  for (let i = 0; i < sites.length; i++) {
    const list: number[] = [];
    for (let j = 0; j < sites.length; j++) {
      if (i === j) continue;
      if (
        districtCenterDistSq(sites[i], sites[j].x, sites[j].y) <= competitorSq
      ) {
        list.push(j);
      }
    }
    competitors[i] = list;
  }

  for (let i = 0; i < sites.length; i++) {
    const site = sites[i];
    const minX = Math.max(0, site.x - boundR);
    const maxX = Math.min(width - 1, site.x + boundR);
    const minY = Math.max(0, site.y - boundR);
    const maxY = Math.min(height - 1, site.y + boundR);
    for (let ty = minY; ty <= maxY; ty++) {
      for (let tx = minX; tx <= maxX; tx++) {
        if (!isLand(tx, ty)) continue;
        const score = districtScore(site, tx, ty, radius);
        if (score >= radiusSq) continue;
        let best = score;
        let bestSite = i;
        for (const j of competitors[i]) {
          const other = districtScore(sites[j], tx, ty, radius);
          // Strictly lower wins; equal scores fall to the earlier site.
          if (other < best || (other === best && j < bestSite)) {
            best = other;
            bestSite = j;
          }
        }
        if (bestSite === i) {
          membership[ty * width + tx] = i + 1;
        }
      }
    }
  }

  return membership;
}
