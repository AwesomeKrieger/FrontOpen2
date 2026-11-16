/**
 * GarrisonDistricts — the engine's derived cache of garrison "Landkreise".
 *
 * Districts are pure functions of the garrison sites (id-seeded positions),
 * so this manager rebuilds lazily whenever the garrison id/position signature
 * changes — new garrison, redeploy, deletion. Tile ownership never changes
 * membership, so conquest does not trigger a rebuild (only the counts flip).
 *
 * NOT snapshotted: it is rebuilt on the first `sync()` after a load, and unit
 * ids survive snapshot restore (nextUnitID counter), so the rebuilt districts
 * are identical to the pre-save ones.
 */

import type { GameMap, TileRef } from "@openfront/engine-api/game/GameMap";
import { UnitType } from "@openfront/engine-api/game/GameTypes";
import type { DistrictSite } from "@openfront/engine-lib/game/Districts";
import { computeDistrictMembership } from "@openfront/engine-lib/game/Districts";
import type { Game, Player, Unit } from "./Game";
import {
  bumpTraversalGeneration,
  tileTraversalScratch,
  type TileTraversalScratch,
} from "./TileTraversalScratch";

interface District {
  /** Position in this array == district index == site index + 0. */
  garrison: Unit;
  /** Land tiles of the district's connected component, garrison tile first. */
  tiles: TileRef[];
}

export interface GarrisonDistricts {
  /** Rebuild the cache if the garrison set changed since the last build. */
  sync(): void;
  /** District index (0-based) of the tile, or -1 when it is in no district. */
  districtOf(tile: TileRef): number;
  /** District index of the garrison's own district, or -1. */
  districtOfGarrison(unit: Unit): number;
  /** The garrison seated in a district, or null (e.g. after a rebuild). */
  districtGarrison(index: number): Unit | null;
  /** Land tiles of the district's connected component (garrison tile first). */
  districtTiles(index: number): readonly TileRef[];
  /**
   * The player owning at least half of a district's land tiles (largest owner
   * count, deterministic tie-break by smallID) — the claimant entitled to
   * capture the garrison — or null. Does not exclude the current owner;
   * callers decide whether a friendly claimant acts.
   */
  majorityClaimant(index: number): Player | null;
}

export class GarrisonDistrictsImpl implements GarrisonDistricts {
  private mg: Game;
  private built = false;

  /** Signature the cache was built from: garrison id / x / y triples. */
  private sigIds: number[] = [];
  private sigX: number[] = [];
  private sigY: number[] = [];
  private sigWaterVersion = -1;

  private membership: Int16Array = new Int16Array(0);
  private districts: District[] = [];
  private scratch: TileTraversalScratch | null = null;
  /** Reused owner-count buffer (indexed by owner smallID) + touched list. */
  private counts: Int32Array = new Int32Array(0);
  private counted: number[] = [];

  constructor(mg: Game) {
    this.mg = mg;
  }

  sync(): void {
    const ids: number[] = [];
    const xs: number[] = [];
    const ys: number[] = [];
    const map = this.mg.map();
    for (const player of this.mg.players()) {
      for (const unit of player.units(UnitType.Garrison)) {
        if (unit.isMarkedForDeletion()) continue;
        const tile = unit.tile();
        ids.push(unit.id());
        xs.push(map.x(tile));
        ys.push(map.y(tile));
      }
    }
    if (
      this.built &&
      this.sigWaterVersion === map.waterVersion() &&
      sameTriples(this.sigIds, this.sigX, this.sigY, ids, xs, ys)
    ) {
      return;
    }
    this.sigIds = ids;
    this.sigX = xs;
    this.sigY = ys;
    this.sigWaterVersion = map.waterVersion();
    this.rebuild(map);
    this.built = true;
  }

  districtOf(tile: TileRef): number {
    return this.membership[tile] - 1;
  }

  districtOfGarrison(unit: Unit): number {
    // The garrison's own tile always lies in its district.
    return this.districtOf(unit.tile());
  }

  districtGarrison(index: number): Unit | null {
    return this.districts[index]?.garrison ?? null;
  }

  districtTiles(index: number): readonly TileRef[] {
    return this.districts[index]?.tiles ?? [];
  }

  majorityClaimant(index: number): Player | null {
    const district = this.districts[index];
    if (district === undefined) return null;
    const map = this.mg.map();
    const counts = this.counts;
    const counted = this.counted;
    const total = district.tiles.length;
    if (total === 0) return null;
    for (const tile of district.tiles) {
      const owner = map.ownerID(tile);
      if (owner === 0) continue; // terra nullius
      if (counts[owner] === 0) counted.push(owner);
      counts[owner]++;
    }
    let best: Player | null = null;
    let bestCount = 0;
    // Ascending smallID order = deterministic tie-break.
    counted.sort((a, b) => a - b);
    for (const smallID of counted) {
      const count = counts[smallID];
      counts[smallID] = 0;
      // "Die Hälfte davon": at least half of the district's land tiles.
      if (count * 2 >= total && count > bestCount) {
        const claimant = this.mg.playerBySmallID(smallID);
        if (claimant.isPlayer()) {
          bestCount = count;
          best = claimant as Player;
        }
      }
    }
    counted.length = 0;
    return best;
  }

  private rebuild(map: GameMap): void {
    const width = map.width();
    const height = map.height();
    const radius = this.mg.config().garrisonDistrictRadius();

    if (this.membership.length !== width * height) {
      this.membership = new Int16Array(width * height);
    }
    if (this.counts.length < 4096) {
      this.counts = new Int32Array(4096);
    }

    const garrisons: Unit[] = [];
    const sites: DistrictSite[] = [];
    for (const player of this.mg.players()) {
      for (const unit of player.units(UnitType.Garrison)) {
        if (unit.isMarkedForDeletion()) continue;
        garrisons.push(unit);
        const tile = unit.tile();
        sites.push({ x: map.x(tile), y: map.y(tile), seed: unit.id() });
      }
    }

    computeDistrictMembership(
      sites,
      width,
      height,
      radius,
      (x, y) => map.isLand(map.ref(x, y)),
      this.membership,
    );

    // Connected component per district: the operative area is the part of the
    // cell reachable from the garrison (8-neighbours, land only). Stray cells
    // cut off by water or a rival's district don't count.
    if (this.scratch === null) {
      this.scratch = tileTraversalScratch(this.mg);
    }
    this.districts = [];
    for (let i = 0; i < sites.length; i++) {
      const garrison = garrisons[i];
      const districtID = i + 1;
      const tiles: TileRef[] = [];
      const start = garrison.tile();
      if (this.membership[start] === districtID) {
        const scratch = this.scratch;
        const gen = bumpTraversalGeneration(scratch);
        scratch.visited[start] = gen;
        const queue: TileRef[] = [start];
        let head = 0;
        const nbuf = new Array<TileRef>(8);
        while (head < queue.length) {
          const t = queue[head++];
          tiles.push(t);
          const n = map.neighbors8(t, nbuf);
          for (let k = 0; k < n; k++) {
            const nt = nbuf[k];
            if (scratch.visited[nt] === gen) continue;
            scratch.visited[nt] = gen;
            if (this.membership[nt] !== districtID) continue;
            queue.push(nt);
          }
        }
      }
      this.districts.push({ garrison, tiles });
    }
  }
}

function sameTriples(
  aIds: number[],
  aX: number[],
  aY: number[],
  bIds: number[],
  bX: number[],
  bY: number[],
): boolean {
  if (aIds.length !== bIds.length) return false;
  for (let i = 0; i < aIds.length; i++) {
    if (aIds[i] !== bIds[i] || aX[i] !== bX[i] || aY[i] !== bY[i]) return false;
  }
  return true;
}
