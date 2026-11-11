import {
  Difficulty,
  PlayerInfo,
  PlayerType,
  UnitType,
} from "@openfront/engine-api/game/GameTypes";
import { PseudoRandom } from "@openfront/engine-lib/PseudoRandom";
import { NationAllianceBehavior } from "@openfront/engine/execution/nation/NationAllianceBehavior";
import { NationAttackBehavior } from "@openfront/engine/execution/nation/NationAttackBehavior";
import { NationEmojiBehavior } from "@openfront/engine/execution/nation/NationEmojiBehavior";
import { NationStructureBehavior } from "@openfront/engine/execution/nation/NationStructureBehavior";
import { NationWarshipBehavior } from "@openfront/engine/execution/nation/NationWarshipBehavior";
import { TribeAttackBehavior } from "@openfront/engine/execution/TribeAttackBehavior";
import { Game, Player } from "@openfront/engine/game/Game";
import { setup } from "./util/Setup";
import { executeTicks } from "./util/utils";

function territoryNineByNine(
  game: Game,
  player: Player,
  cx: number,
  cy: number,
) {
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      player.conquer(game.ref(cx + dx, cy + dy));
    }
  }
}

// A bigger blob so a garrison can satisfy structureMinDist (15) from the
// nation's first city while staying inside own territory.
function territorySquare(
  game: Game,
  player: Player,
  cx: number,
  cy: number,
  r: number,
) {
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      player.conquer(game.ref(cx + dx, cy + dy));
    }
  }
}

describe("Bot attack gating on visible garrisons", () => {
  test("tribe bot declines a strongly garrisoned frontier", async () => {
    const game = await setup(
      "big_plains",
      { infiniteGold: true, instantBuild: true },
      [
        new PlayerInfo("bot", PlayerType.Bot, null, "bot_id"),
        new PlayerInfo("human", PlayerType.Human, null, "human_id"),
      ],
    );
    const bot = game.player("bot_id");
    const human = game.player("human_id");
    executeTicks(game, 2);
    territoryNineByNine(game, bot, 45, 50);
    territoryNineByNine(game, human, 54, 50);
    bot.addTroops(5_000);

    const behavior = new TribeAttackBehavior(
      new PseudoRandom(42),
      game,
      bot,
      0.5,
      0.5,
      0.2,
    );

    expect(behavior.shouldAttack(human)).toBe(true);

    // Publicly visible garrison stock near the shared frontier: a frontier
    // section stocked with ≥ half the bot's troops holds the bot back.
    const garrison = human.buildUnit(UnitType.Garrison, game.ref(54, 50), {});
    garrison.setTroops(20_000);
    expect(behavior.shouldAttack(human)).toBe(false);

    // Once the stock is spent, the frontier looks soft again.
    garrison.setTroops(0);
    expect(behavior.shouldAttack(human)).toBe(true);
  });

  test("nation declines the garrisoned frontier at Hard (no dice gate)", async () => {
    const game = await setup(
      "big_plains",
      { infiniteGold: true, instantBuild: true, difficulty: Difficulty.Hard },
      [
        new PlayerInfo("nation", PlayerType.Nation, null, "nation_id"),
        new PlayerInfo("human", PlayerType.Human, null, "human_id"),
      ],
    );
    const nation = game.player("nation_id");
    const human = game.player("human_id");
    executeTicks(game, 2);
    territoryNineByNine(game, nation, 45, 50);
    territoryNineByNine(game, human, 54, 50);
    nation.addTroops(5_000);

    const emoji = new NationEmojiBehavior(new PseudoRandom(42), game, nation);
    const behavior = new NationAttackBehavior(
      new PseudoRandom(42),
      game,
      nation,
      0.5,
      0.5,
      0.2,
      new NationAllianceBehavior(new PseudoRandom(42), game, nation, emoji),
      emoji,
      new NationWarshipBehavior(new PseudoRandom(42), game, nation, emoji),
    );

    const garrison = human.buildUnit(UnitType.Garrison, game.ref(54, 50), {});
    garrison.setTroops(20_000);
    expect(behavior.shouldAttack(human)).toBe(false);
    garrison.setTroops(0);
    expect(behavior.shouldAttack(human)).toBe(true);
  });
});

describe("Bot garrison stationing", () => {
  test("nation builds a garrison at the hostile frontier and fills it from the pool", async () => {
    const game = await setup(
      "big_plains",
      { infiniteGold: true, instantBuild: true, difficulty: Difficulty.Hard },
      [
        new PlayerInfo("nation", PlayerType.Nation, null, "nation_id"),
        new PlayerInfo("human", PlayerType.Human, null, "human_id"),
      ],
    );
    const nation = game.player("nation_id");
    const human = game.player("human_id");
    executeTicks(game, 2);
    territorySquare(game, nation, 45, 50, 12);
    territorySquare(game, human, 62, 50, 4);
    nation.addTroops(10_000);
    human.addTroops(20_000);
    nation.addGold(100_000_000n);

    const behavior = new NationStructureBehavior(
      new PseudoRandom(42),
      game,
      nation,
    );

    // Economy first: the nation builds and upgrades cities before it
    // fortifies. Drive handleStructures until the first garrison shows up.
    let garrisonAppeared = false;
    for (let i = 0; i < 15 && !garrisonAppeared; i++) {
      behavior.handleStructures();
      // Let queued ConstructionExecutions complete (instantBuild: 1 tick).
      executeTicks(game, 3);
      garrisonAppeared = nation
        .units(UnitType.Garrison)
        .some((g) => !g.isUnderConstruction() && g.isActive());
    }
    expect(garrisonAppeared).toBe(true);
    // Let the queued ConstructionExecution complete (instantBuild: 1 tick).
    executeTicks(game, 3);
    const garrisons = nation
      .units(UnitType.Garrison)
      .filter((g) => !g.isUnderConstruction() && g.isActive());
    expect(garrisons.length).toBeGreaterThanOrEqual(1);
    const garrison = garrisons[0];

    // Stationing moves pool troops in, but the mobile pool keeps ≥ 60%.
    const before = nation.troops();
    expect(nation.units(UnitType.Garrison)[0].troops()).toBe(0);
    behavior.handleStructures();
    expect(garrison.troops()).toBeGreaterThan(0);
    // Cap: 5000/level * fill 0.5 — this pass moved at most 40% of the pool.
    expect(before - nation.troops()).toBeLessThanOrEqual(10_000 * 0.4 + 1e-6);
    expect(nation.troops()).toBeGreaterThanOrEqual(before * 0.6 - 1e-6);

    // Repeated passes drive the garrison toward its fill target (50% cap).
    for (let i = 0; i < 10; i++) {
      nation.addTroops(1_000);
      behavior.handleStructures();
    }
    expect(garrison.troops()).toBe(2_500 + 0);
  });
});
