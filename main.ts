// Entry point for the pump.fun 6H paper sprint.
//
// The harness speaks agent-fun/replay/v2 over stdin/stdout; this file only
// wires the ignition-sniper strategy from strategy.ts into the vendored
// SDK shim's run loop. The shim itself is vendored from the kit in
// ./vendor/makefun-bot.ts, and the bot trades paper money only — no real
// funds ever move. Run it with `node main.ts`.

import { runBot } from "./vendor/makefun-bot.ts";
import { createStrategy, DEFAULT_PARAMS } from "./strategy.ts";

await runBot({
  onBatch: createStrategy(DEFAULT_PARAMS),
});
