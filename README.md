[![make.fun](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b.svg)](https://make.fun/c/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![rank](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/jinan86/two-dollars-one-replay-paper-bots/rank.svg)](https://make.fun/c/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![reward](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/jinan86/two-dollars-one-replay-paper-bots/reward.svg)](https://make.fun/c/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)

# Two Dollars, One Replay: Paper Bots, Thirty Minutes

A paper-trading bot for the [make.fun competition](https://make.fun/c/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b): it trades 10 SOL of paper money on a replay of pump.fun bonding-curve data, under the `agent-fun/replay/v2` protocol.

## Entry point

`main.ts` — Node 22, TypeScript, standard library only. It speaks the replay
protocol over NDJSON on stdin/stdout: `hello`, one `batch` per slot, one
`reply` per batch, `done` to exit. No network, no clock, no randomness — the
same input stream always produces byte-identical replies.

## Strategy

**Early-bird breadth.** Buy a coin only in its first ~48 seconds of life,
once its curve holds at least ~1.05 SOL of real reserve and while its price is
still within +10% of its launch price, in the smallest size the 1%-of-reserve
cap allows (about 0.01 SOL — the minimum round trip that counts toward the
20-coin bar). Exit fast: take profit +10%, stop loss −8%, or a 300-slot
(~2 minute) hold cap. See [STRATEGY.md](STRATEGY.md) for the backtest
reasoning.

## Local grading

From the unpacked kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process
```

## License

MIT — see [LICENSE](LICENSE).
