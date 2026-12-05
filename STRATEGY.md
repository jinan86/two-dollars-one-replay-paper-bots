# Strategy note

## What the dev data says

The kit's dev window is 24h of pump.fun chain data (2 Nov 2026): 1,222
universe coins, 35 of which ever complete their bonding curve (median
completion price ~14.7x launch). I backtested a dozen strategy families
against it in Python before writing `main.ts`:

- **Momentum chasing loses hard.** Buying after a +10–30% rise loses
  3–6 SOL per day: the spike *is* the peak, and with 2 slots of fill
  latency a bot only ever buys the top. Trailing stops do not save it —
  these curves are so volatile that a 15–25% trail exits winners on the
  first wobble.
- **Pyramiding into rising real-SOL reserve loses harder** (−4 to −10 SOL):
  later rungs buy at 2–5x the launch price, and the coins still dump.
- **"Completer chasing" is uncapturable.** Coins that reach 40 SOL of real
  reserve complete 46–79% of the time — but 28 of 76 complete within 2 slots
  of crossing, i.e. before any order can fill, and the median post-fill peak
  is only ~1.06x the fill price. The run-up happens in the same slot as the
  signal.
- **Dip-buying loses** (−1.1 to −1.9 SOL): retraced coins keep falling.
- **Early tiny buys are ~breakeven.** Buying at ≥1 SOL real reserve while
  the price is still ≤+10% of launch, ~0.01 SOL per coin, exiting on
  +10% / −8% / 300 slots: −0.018 SOL over 160 coins in 24h (local grade),
  max drawdown 0.55%, win rate 27%. Fees (2 × 105,000 lamports tx +
  ~1.25% curve each way ≈ 4.6% of a 0.01 SOL round trip) are essentially
  the whole loss; gross price PnL is ~0. Filtering to coins that attract
  1 SOL within 120 slots of creation halves the loss versus unfiltered
  early buying. Neighbouring tunings (entry age 60 or 240 slots, exits
  +15%/−10%/600 or +8%/−6%/200) all score worse on the dev window
  (−0.03 to −0.06 SOL).

## The rule in `main.ts`

1. **Entry (once per mint):** age ≤ 120 slots since creation, real SOL
   reserve ≥ 1.05 SOL, price ≤ 110% of launch price, fewer than 5 open
   positions, cash available. Size = 1% of real reserve (about 0.01 SOL),
   capped at 0.05 SOL, never below the 0.01 SOL minimum round trip.
   `max_slippage_bps` 1000 rejects fills that moved >10% against us in
   the 2-slot latency window.
2. **Exit (whole position):** +10% take-profit, −8% stop-loss, or 300
   slots held. Harness closes on completion/flattening are respected
   (no duplicate sell).
3. **Guardrails:** ~40 coins expected in the 6h final window (dev rate
   160 qualifying coins/day), well above the 20-coin minimum; max
   drawdown 0.55% in dev, far below the 50% cap; at most 16 orders per
   reply, at most 5 open positions.

## Honest assessment

No strategy I tested has a large positive expectancy on this data — the
market is adversarial to a latency-2 bot and the winners' gains happen
faster than any order can fill. This entry is built to be the
*least-losing, guardrail-safe* bot: near-zero expected loss, tiny
drawdown, and a real chance of landing slightly positive on the final
window's fresh coins, which is what the winner-take-all $2 needs.
