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

/**
 * GarrisonStockExecution — stations pool troops into one of the player's own
 * garrisons. Unlike redeploy this is immediate: the troops come from the
 * player's home pool, the same place bots station from. Anything beyond the
 * garrison's level capacity stays in the pool.
 */
export class GarrisonStockExecution implements Execution {
  private active = true;
  private mg: Game | undefined;

  constructor(
    private ownerPlayer: Player,
    private garrisonID: number,
    private requestedTroops: number,
  ) {}

  owner(): Player {
    return this.ownerPlayer;
  }

  init(mg: Game, _ticks: number): void {
    this.mg = mg;
    this.active = false;
    const player = this.ownerPlayer;
    const garrison = player
      .units(UnitType.Garrison)
      .find(
        (u) =>
          u.id() === this.garrisonID &&
          u.isActive() &&
          !u.isUnderConstruction() &&
          !u.isMarkedForDeletion(),
      );
    if (garrison === undefined) {
      return;
    }
    const cap = mg.config().garrisonMaxTroopsPerLevel() * garrison.level();
    const share = Math.max(
      0,
      Math.min(this.requestedTroops, player.troops(), cap - garrison.troops()),
    );
    if (share <= 0) {
      return;
    }
    player.removeTroops(share);
    garrison.setTroops(garrison.troops() + share);
  }

  tick(_ticks: number): void {
    this.active = false;
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }

  snapshot(w: SnapshotWriter): ExecRecord {
    return GarrisonStockSnapshot.write({
      initialized: this.mg !== undefined,
      owner: w.player(this.ownerPlayer),
      garrisonID: this.garrisonID,
      requestedTroops: this.requestedTroops,
    });
  }

  restoreSnapshot(s: GarrisonStockState, r: SnapshotReader): void {
    if (s.initialized) this.mg = r.game;
    this.ownerPlayer = r.player(s.owner);
    this.garrisonID = s.garrisonID;
    this.requestedTroops = s.requestedTroops;
    this.active = false;
  }
}

const GarrisonStockStateSchema = z.object({
  initialized: z.boolean(),
  owner: zPlayerRef(),
  garrisonID: zInt(),
  requestedTroops: zNum(),
});
type GarrisonStockState = z.infer<typeof GarrisonStockStateSchema>;

export const GarrisonStockSnapshot = execSnapshotType({
  name: "GarrisonStock",
  version: 1,
  schema: GarrisonStockStateSchema,
  cls: () => GarrisonStockExecution,
});
