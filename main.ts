// Two Dollars, One Replay — paper trading bot (agent-fun/replay/v2).
//
// Strategy: "early-bird breadth".
//   Backtested on the kit dev window (24h of pump.fun chain data, 1222 universe
//   coins): chasing momentum after a price spike loses money — the spike IS the
//   peak, and the 2-slot fill latency means a bot only ever buys the top. The
//   only near-breakeven behaviour found was buying coins VERY early, while the
//   bonding curve has just started attracting real SOL and the price is still
//   within +10% of its launch price, in the smallest size the 1%-of-reserve cap
//   allows (>= 0.01 SOL per round trip, so it counts toward the 20-coin bar),
//   then exiting fast on a small take-profit / stop-loss / short hold.
//   (Tuned on the dev window: entry age 120 slots, TP +10%, SL −8%,
//   hold 300 slots.)
//   Dev-window result of this exact rule (grade-local, --driver process):
//   Net PnL -0.018 SOL over 160 coins, max drawdown 0.55% (fees dominate;
//   gross price PnL ~ 0). The final window is 6h (~300 coins), so this
//   trades ~40 coins — comfortably above the 20-coin minimum — while
//   keeping drawdown far below the 50% cap.
//   Everything here is a pure function of the harness input stream: no clock,
//   no randomness, no network, stdlib only. Two runs on the same data produce
//   byte-identical replies.
//
// Protocol: NDJSON on stdin/stdout. hello once, then one batch per slot,
// one reply per batch echoing its seq, then done (exit silently).

import * as readline from "node:readline";

// ---- Tunables (all in fixed units; see STRATEGY.md) ----
const MIN_BUY_LAMPORTS = 10_000_000n; // 0.01 SOL: minimum round trip that counts
const MIN_REAL_SOL_LAMPORTS = 1_050_000_000n; // 1.05 SOL of real reserve before entry
const MAX_ENTRY_RISE_NUM = 110; // entry only while price <= 110% of launch price
const MAX_ENTRY_AGE_SLOTS = 120; // entry only within 120 slots (~48s) of creation
const MAX_BUY_LAMPORTS = 50_000_000n; // 0.05 SOL hard cap per buy
const MAX_SLIPPAGE_BPS = 1000; // 10%: rejects fills that moved badly in 2 slots
const TAKE_PROFIT_NUM = 110; // sell at +10% vs entry price
const STOP_LOSS_NUM = 92; // sell at -8% vs entry price
const MAX_HOLD_SLOTS = 300; // sell after 300 slots (~2 min) whatever the price
const MAX_OPEN_POSITIONS = 5; // mirrors hello.caps when present
const MAX_ORDERS_PER_REPLY = 16; // mirrors hello.caps when present

type Coin = {
  launchPrice: number; // virtual_sol / virtual_token at creation (lamports/token)
  slot0: number; // creation slot
  price: number; // latest observed price (lamports/token)
  realSol: bigint; // latest real_sol_reserves
  attempted: boolean; // a buy was sent for this mint and not yet rejected/failed
};

type Position = {
  entryPrice: number; // lamports/token paid (quote / tokens, fees included)
  entrySlot: number; // slot the buy filled
};

const coins = new Map<string, Coin>();
const entries = new Map<string, Position>();
const pendingBuys = new Set<string>(); // client_ids of buys not yet resolved
let orderCounter = 0;
let maxOpenPositions = MAX_OPEN_POSITIONS;
let maxOrdersPerReply = MAX_ORDERS_PER_REPLY;
let cash = 0n;

function priceOf(vSol: string, vTok: string): number {
  const s = Number(vSol);
  const t = Number(vTok);
  if (t === 0) return 0;
  return s / t;
}

function nextId(side: string): string {
  orderCounter += 1;
  return side + "-" + String(orderCounter).padStart(6, "0");
}

function handleHello(msg: any): void {
  if (msg && msg.caps) {
    if (typeof msg.caps.max_open_positions === "number") {
      maxOpenPositions = msg.caps.max_open_positions;
    }
    if (typeof msg.caps.max_orders_per_batch === "number") {
      maxOrdersPerReply = msg.caps.max_orders_per_batch;
    }
  }
}

function handleBatch(msg: any): any[] {
  const slot: number = msg.slot;
  const orders: any[] = [];

  // 1) Resolve fills since the previous batch.
  const fills: any[] = Array.isArray(msg.fills) ? msg.fills : [];
  for (const f of fills) {
    if (typeof f.client_id === "string" && pendingBuys.has(f.client_id)) {
      pendingBuys.delete(f.client_id);
      if (f.status === "filled" && f.side === "buy") {
        const tokens = BigInt(f.token_amount);
        const quote = BigInt(f.quote_lamports);
        if (tokens > 0n) {
          entries.set(f.mint, {
            entryPrice: Number(quote) / Number(tokens),
            entrySlot: f.slot,
          });
        }
      } else {
        // rejected or failed: the buy never happened, allow a retry.
        const c = coins.get(f.mint);
        if (c) c.attempted = false;
      }
    }
    // Harness closes (_complete_/_flatten_/_writeoff_) drop the position.
    if (
      typeof f.client_id === "string" &&
      f.client_id.startsWith("_") &&
      f.side === "sell"
    ) {
      entries.delete(f.mint);
    }
  }

  // 2) Account is authoritative for cash and open positions.
  if (msg.account) {
    cash = BigInt(msg.account.cash_lamports);
    const held = new Set<string>();
    for (const p of msg.account.positions ?? []) {
      held.add(p.mint);
      if (!entries.has(p.mint)) {
        const tokens = BigInt(p.token_amount);
        const cost = BigInt(p.cost_lamports);
        if (tokens > 0n) {
          entries.set(p.mint, {
            entryPrice: Number(cost) / Number(tokens),
            entrySlot: slot,
          });
        }
      }
    }
    for (const m of [...entries.keys()]) {
      if (!held.has(m)) entries.delete(m);
    }
  }

  // 3) Fold this batch's events into per-coin state.
  const completed = new Set<string>();
  const events: any[] = Array.isArray(msg.events) ? msg.events : [];
  for (const e of events) {
    if (e.event === "CreateEvent") {
      if (!coins.has(e.mint)) {
        coins.set(e.mint, {
          launchPrice: priceOf(e.virtual_sol_reserves, e.virtual_token_reserves),
          slot0: e.slot,
          price: priceOf(e.virtual_sol_reserves, e.virtual_token_reserves),
          realSol: 0n,
          attempted: false,
        });
      }
    } else if (e.event === "TradeEvent") {
      let c = coins.get(e.mint);
      if (!c) {
        // Defensive: a trade before we saw the create (should not happen).
        c = {
          launchPrice: priceOf(e.virtual_sol_reserves, e.virtual_token_reserves),
          slot0: e.slot,
          price: priceOf(e.virtual_sol_reserves, e.virtual_token_reserves),
          realSol: 0n,
          attempted: false,
        };
        coins.set(e.mint, c);
      }
      c.price = priceOf(e.virtual_sol_reserves, e.virtual_token_reserves);
      c.realSol = BigInt(e.real_sol_reserves);
    } else if (e.event === "CompleteEvent") {
      completed.add(e.mint);
    }
  }

  // 4) Marks are the reserves the bot meets on held/pending mints (own impact
  // included); prefer them for position marks.
  const marks: any[] = Array.isArray(msg.marks) ? msg.marks : [];
  for (const m of marks) {
    const c = coins.get(m.mint);
    if (!c) continue;
    const p = priceOf(m.virtual_quote_reserves, m.virtual_token_reserves);
    if (p > 0) c.price = p;
    c.realSol = BigInt(m.real_quote_reserves);
  }

  const openCount = entries.size + pendingBuys.size;

  // 5) Exits first: take-profit / stop-loss / max hold, full position.
  if (msg.account) {
    for (const p of msg.account.positions ?? []) {
      if (completed.has(p.mint)) continue; // harness closes it
      const ent = entries.get(p.mint);
      const c = coins.get(p.mint);
      if (!ent || !c) continue;
      const px = c.price;
      if (px <= 0 || ent.entryPrice <= 0) continue;
      const up = px >= (ent.entryPrice * TAKE_PROFIT_NUM) / 100;
      const down = px <= (ent.entryPrice * STOP_LOSS_NUM) / 100;
      const stale = slot - ent.entrySlot >= MAX_HOLD_SLOTS;
      if (up || down || stale) {
        if (orders.length >= maxOrdersPerReply) break;
        orders.push({
          side: "sell",
          client_id: nextId("s"),
          mint: p.mint,
          token_amount: String(p.token_amount),
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
    }
  }

  // 6) Entries: early coins with fresh real-SOL inflow, price still near launch.
  if (openCount + orders.length < maxOpenPositions) {
    for (const e of events) {
      if (orders.length >= maxOrdersPerReply) break;
      if (entries.size + pendingBuys.size >= maxOpenPositions) break;
      if (e.event !== "TradeEvent" && e.event !== "CreateEvent") continue;
      const c = coins.get(e.mint);
      if (!c || c.attempted) continue;
      if (entries.has(e.mint)) continue;
      if (slot - c.slot0 > MAX_ENTRY_AGE_SLOTS) continue;
      if (c.realSol < MIN_REAL_SOL_LAMPORTS) continue;
      if (c.launchPrice <= 0) continue;
      if (c.price > (c.launchPrice * MAX_ENTRY_RISE_NUM) / 100) continue;
      // One buy per mint per reply, at most 1% of its real SOL reserve.
      let size = c.realSol / 100n;
      if (size > MAX_BUY_LAMPORTS) size = MAX_BUY_LAMPORTS;
      if (size < MIN_BUY_LAMPORTS) continue;
      if (size > cash) continue;
      const id = nextId("b");
      pendingBuys.add(id);
      c.attempted = true;
      orders.push({
        side: "buy",
        client_id: id,
        mint: e.mint,
        quote_lamports: size.toString(),
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }
  }

  return orders;
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on("line", (line: string) => {
  if (!line.trim()) return;
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.type === "hello") {
    handleHello(msg);
  } else if (msg.type === "batch") {
    const orders = handleBatch(msg);
    process.stdout.write(
      JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n",
    );
  } else if (msg.type === "done") {
    process.exit(0);
  }
});
