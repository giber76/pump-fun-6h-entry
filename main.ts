// Ignition sniper for the pump.fun 6H paper sprint (agent-fun/replay/v2).
// Strategy in strategy.ts; the SDK shim is the kit's sdk/ts/makefun-bot.ts,
// vendored byte for byte.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot({ onBatch: createStrategy(DEFAULT_PARAMS) });
