/**
 * GarrisonBannerController — garrison troop-count labels over the WebGL
 * WorldTextPass.
 *
 * Garrisoned troops are public information: every player can read how many
 * soldiers are stationed at each garrison. The engine bakes the posted count
 * of every garrison into its unit updates, so this is just a rendering pass:
 * per frame, collect every player's garrisons and push one label per stocked
 * garrison.
 */
import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { renderTroops } from "@openfront/engine-lib/Format";
import { Controller } from "../Controller";
import { MapRenderer } from "../render/gl";
import type { AttackTroopLabel } from "../render/gl/passes/WorldTextPass";
import { GameView } from "../view";

// Warm gold (#ffd166) — reads as "posted troops" against territory colors.
const BANNER_R = 1.0;
const BANNER_G = 209 / 255;
const BANNER_B = 102 / 255;

/** Label sits this far below the banner structure (in tiles). */
const Y_OFFSET = 1.2;

export class GarrisonBannerController implements Controller {
  /** Reused buffer pushed to the view each frame. */
  private labelBuf: AttackTroopLabel[] = [];

  constructor(
    private readonly game: GameView,
    private readonly view: MapRenderer,
  ) {}

  init() {
    const drive = () => {
      this.pushLabels();
      requestAnimationFrame(drive);
    };
    requestAnimationFrame(drive);
  }

  private pushLabels(): void {
    let idx = 0;
    for (const player of this.game.players()) {
      if (!player.isAlive()) continue;
      for (const garrison of player.units(UnitType.Garrison)) {
        const troops = garrison.troops();
        if (troops < 1) continue;
        const tile = garrison.tile();
        let item = this.labelBuf[idx];
        if (!item) {
          item = { x: 0, y: 0, text: "", colorR: 0, colorG: 0, colorB: 0 };
          this.labelBuf.push(item);
        }
        item.x = this.game.x(tile) + 0.5;
        item.y = this.game.y(tile) + 0.5 + Y_OFFSET;
        item.text = renderTroops(troops);
        item.colorR = BANNER_R;
        item.colorG = BANNER_G;
        item.colorB = BANNER_B;
        idx++;
      }
    }
    while (this.labelBuf.length > idx) {
      this.labelBuf.pop();
    }
    this.view.setGarrisonLabels(this.labelBuf);
  }
}
