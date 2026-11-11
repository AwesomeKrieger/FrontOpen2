import { UnitType } from "@openfront/engine-api/game/GameTypes";
import {
  zInt,
  zNum,
  zPlayerRef,
} from "@openfront/engine-lib/snapshot/SnapshotType";
import { z } from "zod";
import { Execution, Game, Player, Unit } from "../game/Game";
import { execSnapshotType } from "../snapshot/ExecutionSnapshot";
import type {
  ExecRecord,
  SnapshotReader,
  SnapshotWriter,
} from "../snapshot/SnapshotContext";

export type GarrisonRedeployMode = "land" | "rail" | "air";

/**
 * GarrisonRedeployExecution — moves stationed troops from one garrison to
 * another at real travel cost:
 *
 *   land: slow baseline march (garrisonMarchTicksPerTile/frame per tile)
 *   rail: faster, but only when both garrisons share one rail cluster
 *   air:  fastest, but only while the owner has a live (built) Factory
 *
 * Troops are drained from the source at dispatch and defended nowhere while
 * in transit; at arrival they top up the destination, capping to its level
 * capacity. Anything the destination cannot take (it was destroyed or is
 * full) dissolves back into the owner's global pool.
 */
export class GarrisonRedeployExecution implements Execution {
  private active = true;
  private mg: Game | undefined;
  /** Resolved at init. */
  private source: Unit | null = null;
  private dest: Unit | null = null;
  /** Travel time. 0 between init's dispatch and the first tick(). */
  private ticksRemaining = 0;
  /** Troops actually dispatched (clamped to source stock + dest capacity). */
  private troops = 0;
  /** The speed actually used at dispatch (land/rail/air decay applied). */
  private effectiveMode: GarrisonRedeployMode = "land";

  constructor(
    private ownerPlayer: Player,
    private sourceID: number,
    private destID: number,
    private requestedTroops: number,
    private mode: GarrisonRedeployMode,
  ) {}

  owner(): Player {
    return this.ownerPlayer;
  }

  /** Stored mode from the intent — what the player asked for. */
  requestedMode(): GarrisonRedeployMode {
    return this.mode;
  }

  travelMode(): GarrisonRedeployMode {
    return this.effectiveMode;
  }

  troopsInFlight(): number {
    return this.troops;
  }

  destinationGarrisonID(): number {
    return this.destID;
  }

  sourceGarrisonID(): number {
    return this.sourceID;
  }

  private dispatched = false;

  private garrison(id: number): Unit | null {
    const unit = this.ownerPlayer
      .units(UnitType.Garrison)
      .find(
        (u) =>
          u.id() === id &&
          u.isActive() &&
          !u.isUnderConstruction() &&
          !u.isMarkedForDeletion(),
      );
    return unit ?? null;
  }

  /** Effective speed mode: a mode whose network isn't available decays to a
   *  land march (rail needs both ends on one connected rail cluster; air
   *  needs a live factory). */
  private resolveMode(): GarrisonRedeployMode {
    if (this.mode === "air") {
      if (
        this.ownerPlayer
          .units(UnitType.Factory)
          .some((f) => f.isActive() && !f.isUnderConstruction())
      ) {
        return "air";
      }
      return "land";
    }
    if (this.mode === "rail") {
      const stationManager = this.mg!.railNetwork().stationManager();
      const a = stationManager.findStation(this.source!);
      const b = stationManager.findStation(this.dest!);
      if (a && b) {
        const ca = a.getCluster();
        const cb = b.getCluster();
        if (ca !== null && ca === cb) {
          return "rail";
        }
      }
      return "land";
    }
    return "land";
  }

  init(mg: Game, _ticks: number): void {
    this.mg = mg;
    this.source = this.garrison(this.sourceID);
    this.dest = this.garrison(this.destID);
    if (this.source === null || this.dest === null) {
      console.warn(
        `GarrisonRedeployExecution: garrison ${this.sourceID} or ${this.destID} not found`,
      );
      this.active = false;
      return;
    }
    if (this.source === this.dest) {
      this.active = false;
      return;
    }

    const cfg = mg.config();
    const dist = Math.sqrt(
      mg.euclideanDistSquared(this.source.tile(), this.dest.tile()),
    );
    this.effectiveMode = this.resolveMode();
    const perTile =
      cfg.garrisonMarchTicksPerTile() *
      (this.effectiveMode === "rail"
        ? cfg.garrisonRailSpeedFactor()
        : this.effectiveMode === "air"
          ? cfg.garrisonAirSpeedFactor()
          : 1);
    this.ticksRemaining = Math.max(
      cfg.garrisonMinTravelTicks(),
      Math.ceil(dist * perTile),
    );

    // Dispatch: clamp to stock and destination capacity, drain the source
    // immediately — troops on the road defend nothing and attack nothing.
    const cap = cfg.garrisonMaxTroopsPerLevel() * this.dest.level();
    this.troops = Math.max(
      0,
      Math.min(
        this.requestedTroops,
        this.source.troops(),
        cap - this.dest.troops(),
      ),
    );
    if (this.troops <= 0) {
      this.active = false;
      return;
    }
    this.source.setTroops(this.source.troops() - this.troops);
  }

  tick(ticks: number): void {
    if (this.mg === undefined) {
      throw new Error("GarrisonRedeployExecution not initialized");
    }
    if (!this.dispatched) {
      // init rejected the transfer for reason of stock/capacity; if it was
      // rejected entirely it is inactive already.
      this.active = false;
      return;
    }
    this.ticksRemaining--;
    if (this.ticksRemaining > 0) return;

    const cfg = this.mg.config();
    // Re-resolve: the destination can die mid-flight.
    const dest =
      this.dest !== null &&
      this.dest.isActive() &&
      !this.dest.isMarkedForDeletion()
        ? this.dest
        : this.garrison(this.destID);
    if (dest !== null) {
      const cap = cfg.garrisonMaxTroopsPerLevel() * dest.level();
      const share = Math.max(0, Math.min(this.troops, cap - dest.troops()));
      if (share > 0) {
        dest.setTroops(dest.troops() + share);
      }
      this.ownerPlayer.addTroops(this.troops - share);
    } else {
      this.ownerPlayer.addTroops(this.troops);
    }
    this.active = false;
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return GarrisonRedeploySnapshot.write({
      active: this.active,
      initialized: this.mg !== undefined,
      owner: w.player(this.ownerPlayer),
      sourceID: this.sourceID,
      destID: this.destID,
      requestedTroops: this.requestedTroops,
      mode: this.mode,
      troops: this.troops,
      ticksRemaining: this.ticksRemaining,
      effectiveMode: this.effectiveMode,
    });
  }

  restoreSnapshot(s: GarrisonRedeployState, r: SnapshotReader): void {
    this.active = s.active;
    if (s.initialized) this.mg = r.game;
    this.ownerPlayer = r.player(s.owner);
    this.sourceID = s.sourceID;
    this.destID = s.destID;
    this.requestedTroops = s.requestedTroops;
    this.mode = s.mode;
    this.troops = s.troops;
    this.ticksRemaining = s.ticksRemaining;
    this.effectiveMode = s.effectiveMode;
    // Derive `dispatched` from state: init sets it after a successful
    // dispatch, which always leaves troops > 0 (0 troops deactivates).
    this.dispatched = s.troops > 0;
  }
}

const GarrisonRedeployStateSchema = z.object({
  active: z.boolean(),
  initialized: z.boolean(),
  owner: zPlayerRef(),
  sourceID: zInt(),
  destID: zInt(),
  requestedTroops: zNum(),
  mode: z.enum(["land", "rail", "air"]),
  troops: zNum(),
  ticksRemaining: zInt(),
  effectiveMode: z.enum(["land", "rail", "air"]),
});
type GarrisonRedeployState = z.infer<typeof GarrisonRedeployStateSchema>;

export const GarrisonRedeploySnapshot = execSnapshotType({
  name: "GarrisonRedeploy",
  version: 1,
  schema: GarrisonRedeployStateSchema,
  cls: () => GarrisonRedeployExecution,
});
