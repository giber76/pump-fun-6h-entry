// Ignition sniper for the pump.fun 6H paper sprint (agent-fun/replay/v2).
// Strategy in strategy.ts; the SDK shim is the kit's sdk/ts/makefun-bot.ts,
// vendored byte for byte. Entry point: wires the default tuned params
// into the replay runner and hands it the strategy callback.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot({ onBatch: createStrategy(DEFAULT_PARAMS) });
