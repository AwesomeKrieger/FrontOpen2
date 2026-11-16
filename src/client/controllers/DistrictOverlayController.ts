/**
 * DistrictOverlayController — computes the garrison "Landkreis" overlay on
 * the client and pushes it to the DistrictPass.
 *
 * District membership is a pure function of the garrison sites (unit-id
 * seeds + tile positions) and the terrain, so the client re-derives it from
 * the shared math in @openfront/engine-lib and gets exactly the districts
 * the engine plays by. Recomputed only when the garrison set changes
 * (ids/positions/owners), or when craters reshape the terrain — never per
 * tile-ownership change.
 */

import { UnitType } from "@openfront/engine-api/game/GameTypes";
import {
  computeDistrictMembership,
  type DistrictSite,
} from "@openfront/engine-lib/game/Districts";
import { Controller } from "../Controller";
import { MapRenderer } from "../render/gl";
import { GameView } from "../view";

export class DistrictOverlayController implements Controller {
  /** Reused RGBA buffer (R,G = district index+1, B,A = owner smallID). */
  private data: Uint8Array | null = null;
  /** Signature the buffer was built from. */
  private sig: number[] | null = null;

  constructor(
    private readonly game: GameView,
    private readonly view: MapRenderer,
  ) {}

  getTickIntervalMs(): number {
    // Membership only changes with the garrison set; a 500ms check is ample.
    return 500;
  }

  tick(): void {
    const game = this.game;
    const ids: number[] = [];
    const sites: DistrictSite[] = [];
    const owners: number[] = [];
    for (const player of game.players()) {
      if (!player.isAlive()) continue;
      const owner = player.smallID();
      for (const garrison of player.units(UnitType.Garrison)) {
        const tile = garrison.tile();
        ids.push(garrison.id());
        owners.push(owner);
        sites.push({
          x: game.x(tile),
          y: game.y(tile),
          seed: garrison.id(),
        });
      }
    }
    // Garrison count × (id, x, y, owner) + water version = signature.
    const sig: number[] = [game.waterVersion(), ids.length];
    for (let i = 0; i < ids.length; i++) {
      sig.push(ids[i], sites[i].x, sites[i].y, owners[i]);
    }
    if (
      this.sig !== null &&
      this.sig.length === sig.length &&
      this.sig.every((v, i) => v === sig[i])
    ) {
      return;
    }
    this.sig = sig;

    if (sites.length === 0) {
      if (this.data !== null) {
        this.data = null;
        this.view.setDistrictData(null);
      }
      return;
    }

    const w = game.width();
    const h = game.height();
    const radius = game.config().garrisonDistrictRadius();
    const membership = computeDistrictMembership(sites, w, h, radius, (x, y) =>
      game.isLand(game.ref(x, y)),
    );

    const data = this.data ?? new Uint8Array(w * h * 4);
    this.data = data;
    for (let t = 0; t < w * h; t++) {
      const idx = membership[t]; // 0 = none, else district index + 1
      const o = idx === 0 ? 0 : owners[idx - 1];
      const p = t * 4;
      data[p] = idx & 0xff;
      data[p + 1] = (idx >> 8) & 0xff;
      data[p + 2] = o & 0xff;
      data[p + 3] = (o >> 8) & 0xff;
    }
    this.view.setDistrictData(data);
  }
}
