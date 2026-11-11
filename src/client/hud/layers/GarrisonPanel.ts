import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { renderTroops } from "@openfront/engine-lib/Format";
import { EventBus } from "@openfront/shared/EventBus";
import { css, html, LitElement, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { Controller } from "../../Controller";
import { CloseViewEvent, MouseDownEvent } from "../../InputHandler";
import {
  GarrisonRedeployIntentEvent,
  GarrisonStockIntentEvent,
} from "../../Transport";
import { translateText } from "../../Utils";
import { GameView } from "../../view";
import type { PlayerView } from "../../view/PlayerView";

interface GarrisonEntry {
  id: number;
  x: number;
  y: number;
  troops: number;
  capacity: number;
  level: number;
}

/**
 * The garrison panel: redeploy stationed troops between own garrisons.
 *
 * Redeploys take real travel time on the engine (land march / rail / airlift),
 * so troops sent here are non-combatant while on the road. Open by clicking
 * one of your garrison banners on the map.
 *
 * Follows the research tree's modal look and lifecycle: opened programmatically
 * from the game runner, closed by the backdrop, other views or Escape.
 */
@customElement("garrison-panel")
export class GarrisonPanel extends LitElement implements Controller {
  @state() public game!: GameView;
  @state() public eventBus!: EventBus;

  @state() private open = false;
  @state() private garrisons: GarrisonEntry[] = [];
  @state() private sourceID = 0;
  @state() private destID = 0;
  @state() private share = 1;
  @state() private mode: "land" | "rail" | "air" = "land";
  /** The garrison the pool may leave troops in ("reinforce"). */
  @state() private stockTargetID = 0;
  @state() private stockShare = 1;

  private escapeHandler = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !this.open) {
      return;
    }
    this.setOpen(false);
  };

  init() {
    window.addEventListener("keydown", this.escapeHandler);
    // Opening any other view closes this panel, so two modals never stack.
    this.eventBus.on(CloseViewEvent, () => this.setOpen(false));
    this.eventBus.on(MouseDownEvent, () => this.setOpen(false));
    this.requestUpdate();
  }

  connectedCallback() {
    super.connectedCallback();
    this.requestUpdate();
  }

  disconnectedCallback() {
    window.removeEventListener("keydown", this.escapeHandler);
    super.disconnectedCallback();
  }

  tick() {
    const player = this.game?.myPlayer();
    if (!player) {
      this.garrisons = [];
      return;
    }
    if (!this.open) return;
    this.refreshGarrisons(player);
  }

  private refreshGarrisons(player: PlayerView) {
    const cfg = this.game.config();
    // The client config view mirrors the engine's garrison capacity constant;
    // fall back to a level-only computation when unavailable.
    const perLevel = this.maxTroopsPerLevel(cfg);
    this.garrisons = player.units(UnitType.Garrison).map((u) => {
      const level = u.level();
      return {
        id: u.id(),
        x: this.game.x(u.tile()),
        y: this.game.y(u.tile()),
        troops: u.troops(),
        capacity: Math.max(0, perLevel * level),
        level,
      };
    });
    if (this.garrisons.length < 1) return;
    if (!this.garrisons.some((g) => g.id === this.sourceID)) {
      this.sourceID = this.garrisons[0].id;
    }
    if (!this.garrisons.some((g) => g.id === this.stockTargetID)) {
      this.stockTargetID = this.garrisons[0].id;
    }
    if (this.garrisons.length < 2) return;
    if (!this.garrisons.some((g) => g.id === this.destID)) {
      this.destID = this.garrisons[1].id;
    }
  }

  private maxTroopsPerLevel(cfg: unknown): number {
    const c = cfg as { garrisonMaxTroopsPerLevel?: () => number };
    return typeof c.garrisonMaxTroopsPerLevel === "function"
      ? c.garrisonMaxTroopsPerLevel()
      : 5_000;
  }

  /** Opened from the game runner; focus a garrison (e.g. the clicked one). */
  public openForGarrison(id: number) {
    const player = this.game?.myPlayer();
    if (player) {
      this.refreshGarrisons(player);
    }
    this.open = true;
    if (this.garrisons.some((g) => g.id === id)) {
      this.sourceID = id;
      this.stockTargetID = id;
      const other = this.garrisons.find((g) => g.id !== id);
      if (other) {
        this.destID = other.id;
      }
    }
  }

  private setOpen(open: boolean) {
    if (this.open === open) {
      return;
    }
    const player = this.game?.myPlayer();
    this.open = open && player !== null && player !== undefined;
    if (this.open && player) {
      // Preselect the clicked garrison if the click context suggests one.
      this.refreshGarrisons(player);
    }
  }

  private source(): GarrisonEntry | undefined {
    return this.garrisons.find((g) => g.id === this.sourceID);
  }

  private dest(): GarrisonEntry | undefined {
    return this.garrisons.find((g) => g.id === this.destID);
  }

  private pickTroops(): number {
    const src = this.source();
    if (!src) return 0;
    return Math.floor(src.troops * this.share);
  }

  private send() {
    const src = this.source();
    const dst = this.dest();
    if (!src || !dst || src.id === dst.id) return;
    const troops = this.pickTroops();
    if (troops < 1) return;
    this.eventBus.emit(
      new GarrisonRedeployIntentEvent(src.id, dst.id, troops, this.mode),
    );
    this.setOpen(false);
  }

  private stockTarget(): GarrisonEntry | undefined {
    return this.garrisons.find((g) => g.id === this.stockTargetID);
  }

  /** Pool troops the player could station, space permitting. */
  private stockPickTroops(): number {
    const target = this.stockTarget();
    const player = this.game?.myPlayer();
    if (!target || !player) return 0;
    const pool = player.troops();
    const space = Math.max(0, target.capacity - target.troops);
    return Math.min(Math.floor(pool * this.stockShare), space);
  }

  private sendStock() {
    const target = this.stockTarget();
    const troops = this.stockPickTroops();
    if (!target || troops < 1) return;
    this.eventBus.emit(new GarrisonStockIntentEvent(target.id, troops));
    this.setOpen(false);
  }

  static styles = css`
    :host {
      display: block;
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 10050;
      font-family: inherit;
    }
    .backdrop {
      position: fixed;
      inset: 0;
      z-index: 1;
      pointer-events: auto;
      background: rgba(0, 0, 0, 0.25);
    }
    .panel {
      position: fixed;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      z-index: 2;
      pointer-events: auto;
      display: flex;
      flex-direction: column;
      gap: 0.6rem;
      width: min(560px, 95vw);
      max-height: 88vh;
      overflow-y: auto;
      padding: 15px;
      color: #fff;
      background-color: #1e1e1e;
      border-radius: 10px;
      box-shadow: 0 0 20px rgba(0, 0, 0, 0.5);
    }
    .panel-header {
      display: flex;
      align-items: center;
      gap: 0.75rem;
    }
    .panel-title {
      font-size: 1.05rem;
      font-weight: 800;
      margin-right: auto;
    }
    .close {
      border: 1px solid #444;
      background: #2c2c2c;
      color: #fff;
      border-radius: 0.4rem;
      padding: 0.15rem 0.5rem;
      cursor: pointer;
      font-size: 0.8rem;
    }
    .close:hover {
      background: #3a3a3a;
    }
    .row {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      flex-wrap: wrap;
    }
    .label {
      font-size: 0.72rem;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      opacity: 0.65;
      min-width: 72px;
    }
    select {
      background: #26303c;
      color: #fff;
      border: 1px solid #475569;
      border-radius: 0.35rem;
      padding: 0.25rem 0.45rem;
      font-size: 0.78rem;
      max-width: 60%;
    }
    input[type="range"] {
      flex: 1;
      min-width: 140px;
    }
    .share-value {
      font-variant-numeric: tabular-nums;
      font-size: 0.78rem;
      opacity: 0.85;
    }
    .modes {
      display: flex;
      gap: 0.4rem;
    }
    .mode {
      border: 1px solid #475569;
      background: #26303c;
      color: #fff;
      border-radius: 0.35rem;
      padding: 0.25rem 0.6rem;
      font-size: 0.75rem;
      cursor: pointer;
    }
    .mode.active {
      border-color: #4ade80;
      color: #bbf7d0;
    }
    .send {
      align-self: flex-end;
      border: 1px solid #4ade80;
      background: #14532d;
      color: #bbf7d0;
      border-radius: 0.5rem;
      padding: 0.4rem 0.9rem;
      font-weight: 700;
      cursor: pointer;
      font-size: 0.85rem;
    }
    .send:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }
    .footer {
      font-size: 0.62rem;
      opacity: 0.6;
      text-align: center;
    }
    .empty {
      font-size: 0.8rem;
      opacity: 0.7;
    }
    .rule {
      width: 100%;
      border-top: 1px dashed #4b5563;
      opacity: 0.5;
      margin: 0.15rem 0;
    }
  `;

  render() {
    const player = this.game?.myPlayer();
    if (!player || !player.isAlive()) return nothing;
    if (this.garrisons.length === 0 && this.open) {
      this.refreshGarrisons(player);
    }
    return html` ${this.open ? this.renderPanel() : nothing} `;
  }

  private renderPanel() {
    if (this.garrisons.length === 0) {
      return html`
        <div
          class="backdrop"
          @click=${() => this.setOpen(false)}
          aria-hidden="true"
        ></div>
        <div class="panel" role="dialog">
          <div class="panel-header">
            <span class="panel-title"
              >${translateText("garrison.panel_title")}</span
            >
            <button class="close" @click=${() => this.setOpen(false)}>✕</button>
          </div>
          <div class="empty">${translateText("garrison.none_owned")}</div>
        </div>
      `;
    }

    const player = this.game.myPlayer();
    const stockTroops = this.stockPickTroops();
    const stockable = stockTroops >= 1 && this.stockTarget() !== undefined;
    const twoPlus = this.garrisons.length >= 2;
    const src = this.source();
    const dst = this.dest();
    const troops = this.pickTroops();
    const sendable =
      twoPlus &&
      src !== undefined &&
      dst !== undefined &&
      src.id !== dst.id &&
      troops >= 1;

    return html`
      <div
        class="backdrop"
        @click=${() => this.setOpen(false)}
        aria-hidden="true"
      ></div>
      <div
        class="panel"
        role="dialog"
        aria-label=${translateText("garrison.panel_title")}
        @contextmenu=${(e: MouseEvent) => e.preventDefault()}
      >
        <div class="panel-header">
          <span class="panel-title"
            >${translateText("garrison.panel_title")}</span
          >
          <button
            class="close"
            @click=${() => this.setOpen(false)}
            title=${translateText("common.close")}
          >
            ✕
          </button>
        </div>

        <div class="row">
          <span class="label">${translateText("garrison.stock_target")}</span>
          <select
            @change=${(e: Event) =>
              (this.stockTargetID = Number(
                (e.target as HTMLSelectElement).value,
              ))}
          >
            ${this.garrisons.map(
              (g) => html`
                <option value=${g.id} ?selected=${g.id === this.stockTargetID}>
                  ${translateText("garrison.garrison_at", {
                    x: g.x,
                    y: g.y,
                  })}
                  — ${renderTroops(g.troops)} / ${renderTroops(g.capacity)}
                </option>
              `,
            )}
          </select>
        </div>

        <div class="row">
          <span class="label">${translateText("garrison.stock_share")}</span>
          <input
            type="range"
            min="0"
            max="100"
            step="5"
            .value=${String(Math.round(this.stockShare * 100))}
            @input=${(e: Event) => {
              this.stockShare =
                Number((e.target as HTMLInputElement).value) / 100;
            }}
          />
          <span class="share-value"
            >${renderTroops(stockTroops)}
            ${translateText("garrison.troops")}</span
          >
          (${translateText("garrison.pool")}:
          ${renderTroops(player?.troops() ?? 0)})
        </div>

        <button
          class="send"
          ?disabled=${!stockable}
          @click=${() => this.sendStock()}
        >
          ${translateText("garrison.stock")}
        </button>

        ${
          twoPlus
            ? html`
                <div class="rule"></div>

                <div class="row">
                  <span class="label">${translateText("garrison.from")}</span>
                  <select
                    @change=${(e: Event) => (this.sourceID = Number((e.target as HTMLSelectElement).value))}
                  >
                    ${this.garrisons.map(
                      (g) => html`
                        <option
                          value=${g.id}
                          ?selected=${g.id === this.sourceID}
                        >
                          ${translateText("garrison.garrison_at", {
                            x: g.x,
                            y: g.y,
                          })}
                          — ${renderTroops(g.troops)}
                        </option>
                      `,
                    )}
                  </select>
                </div>

                <div class="row">
                  <span class="label">${translateText("garrison.to")}</span>
                  <select
                    @change=${(e: Event) => (this.destID = Number((e.target as HTMLSelectElement).value))}
                  >
                    ${this.garrisons
                      .filter((g) => g.id !== this.sourceID)
                      .map(
                        (g) => html`
                          <option
                            value=${g.id}
                            ?selected=${g.id === this.destID}
                          >
                            ${translateText("garrison.garrison_at", {
                              x: g.x,
                              y: g.y,
                            })}
                            — ${renderTroops(g.troops)}
                          </option>
                        `,
                      )}
                  </select>
                </div>

                <div class="row">
                  <span class="label">${translateText("garrison.share")}</span>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    step="5"
                    .value=${String(Math.round(this.share * 100))}
                    @input=${(e: Event) => {
                      this.share =
                        Number((e.target as HTMLInputElement).value) / 100;
                    }}
                  />
                  <span class="share-value"
                    >${renderTroops(troops)}
                    ${translateText("garrison.troops")}</span
                  >
                </div>

                <div class="row">
                  <span class="label">${translateText("garrison.mode")}</span>
                  <div class="modes">
                    <button
                      class="mode ${this.mode === "land" ? "active" : ""}"
                      @click=${() => (this.mode = "land")}
                    >
                      ${translateText("garrison.mode_land")}
                    </button>
                    <button
                      class="mode ${this.mode === "rail" ? "active" : ""}"
                      @click=${() => (this.mode = "rail")}
                    >
                      ${translateText("garrison.mode_rail")}
                    </button>
                    <button
                      class="mode ${this.mode === "air" ? "active" : ""}"
                      @click=${() => (this.mode = "air")}
                    >
                      ${translateText("garrison.mode_air")}
                    </button>
                  </div>
                </div>

                <button
                  class="send"
                  ?disabled=${!sendable}
                  @click=${() => this.send()}
                >
                  ${translateText("garrison.send")}
                </button>
              `
            : html`
                <div class="empty">${translateText("garrison.need_two")}</div>
              `
        }

        <div class="footer">${translateText("garrison.hint")}</div>
      </div>
    `;
  }
}
