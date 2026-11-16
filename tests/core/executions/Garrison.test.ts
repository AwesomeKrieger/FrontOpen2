import {
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { AttackExecution } from "@openfront/engine/execution/AttackExecution";
import { PlayerExecution } from "@openfront/engine/execution/PlayerExecution";
import { SpawnExecution } from "@openfront/engine/execution/SpawnExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { setup } from "../../util/Setup";
import { executeTicks } from "../../util/utils";

function territory(game: Game, player: Player, cx: number, cy: number) {
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -3; dx <= 3; dx++) {
      player.conquer(game.ref(cx + dx, cy + dy));
    }
  }
}

describe("Garrison", () => {
  let game: Game;
  let player: Player;
  let otherPlayer: Player;

  beforeEach(async () => {
    game = await setup(
      "big_plains",
      { infiniteGold: true, instantBuild: true },
      [
        new PlayerInfo("player", PlayerType.Human, "client_id1", "player_id"),
        new PlayerInfo("other", PlayerType.Human, "client_id2", "other_id"),
      ],
    );
    player = game.player("player_id");
    otherPlayer = game.player("other_id");
    executeTicks(game, 2); // SpawnExecution needs 2 ticks before player alive
  });

  test("is constructable and counts its stock", () => {
    territory(game, player, 50, 50);
    const garrison = player.buildUnit(UnitType.Garrison, game.ref(50, 50), {});
    executeTicks(game, 2);

    expect(garrison.level()).toBe(1);
    expect(player.units(UnitType.Garrison)).toHaveLength(1);
    expect(garrison.troops()).toBe(0);

    garrison.setTroops(4321);
    expect(garrison.troops()).toBe(4321);
  });

  test("ornament: garrison defends its border tile — attacker troops drain stock first", async () => {
    territory(game, player, 50, 50);
    territory(game, otherPlayer, 57, 50);
    const garrison = player.buildUnit(UnitType.Garrison, game.ref(56, 50), {});
    garrison.setTroops(10_000);
    otherPlayer.addTroops(500_000);

    const stockBefore = garrison.troops();
    const poolBefore = player.troops();
    game.addExecution(
      new AttackExecution(50_000, otherPlayer, player.id(), null),
    );
    executeTicks(game, 5);

    // The stocked garrison defends the border: some of the defender's losses
    // come out of the stationed stock before the global pool pays anything.
    expect(garrison.troops()).toBeLessThan(stockBefore);
    expect(garrison.troops()).toBeGreaterThanOrEqual(0);
    // Player pool only shrinks by the share the garrison could not cover.
    expect(poolBefore - player.troops()).toBeLessThanOrEqual(10_000);
  });

  test("attacks draw from own garrisons near the front and refund the pool", () => {
    territory(game, player, 50, 50);
    const garrison = player.buildUnit(UnitType.Garrison, game.ref(52, 50), {});
    garrison.setTroops(8_000);
    player.addTroops(100_000);

    const poolBefore = player.troops();
    const stockBefore = garrison.troops();
    const draw = 50_000;
    game.addExecution(
      new AttackExecution(draw, player, game.terraNullius().id(), null),
    );
    executeTicks(game, 1);

    // Init: the pool paid the full attack, then the nearby garrison covered
    // what it could — pool refunded, garrison drained by the same amount.
    const garrisonDraw = Math.min(stockBefore, draw);
    expect(poolBefore - player.troops()).toBe(draw - garrisonDraw);
    expect(garrison.troops()).toBe(stockBefore - garrisonDraw);
  });

  test("players start with one free garrison at their spawn", async () => {
    const spawnGame = await setup(
      "big_plains",
      { infiniteGold: true, instantBuild: true },
      [new PlayerInfo("spawner", PlayerType.Human, "client_sp", "spawner_id")],
    );
    executeTicks(spawnGame, 2);
    const spawner = spawnGame.player("spawner_id");

    // Find a spawnable land tile.
    let spawnTile: ReturnType<Game["ref"]> | undefined;
    for (let x = 0; x < spawnGame.width() && spawnTile === undefined; x++) {
      for (let y = 0; y < spawnGame.height(); y++) {
        const t = spawnGame.ref(x, y);
        if (spawnGame.isLand(t)) {
          spawnTile = t;
          break;
        }
      }
    }
    expect(spawnTile).toBeDefined();
    const goldBefore = spawner.gold();

    const exec = new SpawnExecution(
      "test-game",
      new PlayerInfo("spawner", PlayerType.Human, "client_sp", "spawner_id"),
      spawnTile,
    );
    exec.init(spawnGame, 0);
    exec.tick(0);

    const garrisons = spawner.units(UnitType.Garrison);
    expect(garrisons).toHaveLength(1);
    // The starting garrison is on the spawn tile and did not cost gold.
    expect(garrisons[0].tile()).toBe(spawnTile);
    expect(spawner.gold()).toBe(goldBefore);
  });

  test("a stocked garrison raids nearby territory and spends its stock", async () => {
    game.addExecution(new PlayerExecution(player));
    territory(game, player, 50, 50);
    const garrison = player.buildUnit(UnitType.Garrison, game.ref(50, 50), {});
    const stockBefore = 6_000;
    garrison.setTroops(stockBefore);
    const tilesBefore = player.numTilesOwned();

    // Raid passes run every 50 ticks at a per-player offset; 200 ticks
    // guarantee at least one pass. Survivors may trickle back into the
    // garrison, so assert on net effect: stock shrinks (or respawns via
    // retreat) and terra nullius is annexed.
    executeTicks(game, 200);

    expect(garrison.troops()).toBeLessThan(stockBefore);
    expect(player.numTilesOwned()).toBeGreaterThan(tilesBefore);
  });

  test("capturing the garrison tile alone does not flip the garrison", () => {
    game.addExecution(new PlayerExecution(otherPlayer));
    game.addExecution(new PlayerExecution(player));
    territory(game, otherPlayer, 55, 50);
    const garrison = otherPlayer.buildUnit(
      UnitType.Garrison,
      game.ref(55, 50),
      {},
    );
    garrison.setTroops(3_000);

    // Player conquers the tile the garrison stands on — not enough: half of
    // the district is the capture bar, not the garrison's own tile.
    player.conquer(game.ref(55, 50));
    executeTicks(game, 15);

    expect(garrison.owner()).toBe(otherPlayer);
    expect(garrison.troops()).toBe(3_000);
  });

  test("controlling half of the district captures the garrison with its stock", () => {
    game.addExecution(new PlayerExecution(otherPlayer));
    game.addExecution(new PlayerExecution(player));
    territory(game, otherPlayer, 55, 50);
    const garrison = otherPlayer.buildUnit(
      UnitType.Garrison,
      game.ref(55, 50),
      {},
    );
    garrison.setTroops(3_000);
    executeTicks(game, 2);

    const districts = game.garrisonDistricts();
    districts.sync();
    const district = districts.districtOfGarrison(garrison);
    expect(district).toBeGreaterThanOrEqual(0);
    const tiles = [...districts.districtTiles(district)];
    expect(tiles.length).toBeGreaterThan(0);

    // Player conquers exactly half of the district's land tiles (>= 50%).
    const half = Math.ceil(tiles.length / 2);
    for (let i = 0; i < half; i++) {
      player.conquer(tiles[i]);
    }

    // The owner's execution checks district majorities every 10 ticks.
    executeTicks(game, 15);

    expect(garrison.owner()).toBe(player);
    // The captor takes the garrison with its stationed stock.
    expect(garrison.troops()).toBe(3_000);
    expect(player.units(UnitType.Garrison)).toContain(garrison);
  });
});
