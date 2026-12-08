import { BPS, LAMPORTS_PER_SOL, type Bot, type OrderInput } from './vendor/makefun-bot.ts';

export const DEFAULT_PARAMS = {
  windowSlots: 36,
  minAge: 8,
  maxAge: 43,
  minReserveSol: 29,
  maxReserveSol: 61,
  minFlowSol: 1,
  minBuyers: 3,
  minRise: 0.025,
  maxRise: 10,
  initialSol: 0.45,
  addSol: 0.35,
  maxHold: 100,
  stop: 0.16,
  trail: 0.22,
  fadeSol: 12,
  entrySlippage: 550,
  impulseMinRise: 0.02,
  impulseMaxRise: 0.08,
};

export type Params = typeof DEFAULT_PARAMS;

type Tick = { slot: number; price: number; flow: number; buyer: string | null };
type Tape = { born: number; ticks: Tick[]; retryAt: number };
type Trade = {
  probe: boolean;
  opened: number;
  peakReturn: number;
  added: boolean;
  closing: boolean;
};

const toLamports = (sol: number) => BigInt(Math.round(sol * Number(LAMPORTS_PER_SOL)));
const min = (a: bigint, b: bigint) => a < b ? a : b;

function measure(tape: Tape, slot: number, window: number) {
  const ticks = tape.ticks;
  while (ticks.length > 1 && ticks[1].slot <= slot - 2 * window) ticks.shift();

  let recent = 0;
  let prior = 0;
  let buys = 0;
  let high = 0;
  let anchor = ticks[0].price;
  const buyers = new Set<string>();
  for (const tick of ticks) {
    if (tick.slot <= slot - window) {
      anchor = tick.price;
      if (tick.slot > slot - 2 * window) prior += tick.flow;
    } else {
      recent += tick.flow;
      high = Math.max(high, tick.price);
      if (tick.buyer !== null) {
        buyers.add(tick.buyer);
        buys += tick.flow;
      }
    }
  }
  const price = ticks[ticks.length - 1].price;
  return { recent, prior, buys, buyers: buyers.size, rise: price / anchor - 1, nearHigh: price >= 0.98 * high };
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<string, Tape>();
  const trades = new Map<string, Trade>();
  const qualifyingCoins = new Set<string>();
  let fills = 0;
  let firstSlot: number | undefined;
  let firstTime: number | undefined;
  let elapsed = 0;

  return {
    onBatch(state, batch) {
      const { slot } = batch;
      firstSlot ??= slot;
      const touched = new Map<string, Tape>();
      for (const event of batch.events) {
        if (event.block_time !== null) {
          firstTime ??= event.block_time;
          elapsed = Math.max(elapsed, event.block_time - firstTime);
        }
        if (event.event === 'CompleteEvent') {
          tapes.delete(event.mint);
          touched.delete(event.mint);
          continue;
        }
        if (event.event === 'CreateEvent') {
          const price = Number(event.virtual_quote_reserves) / Number(event.virtual_token_reserves);
          tapes.set(event.mint, { born: slot, ticks: [{ slot, price, flow: 0, buyer: null }], retryAt: slot });
          continue;
        }
        const tape = tapes.get(event.mint);
        if (!tape) continue;
        const price = Number(event.virtual_quote_reserves) / Number(event.virtual_token_reserves);
        const amount = Number(event.quote_amount) / Number(LAMPORTS_PER_SOL);
        if (!Number.isFinite(price) || price <= 0) continue;
        tape.ticks.push({ slot, price, flow: event.is_buy ? amount : -amount, buyer: event.is_buy ? event.user : null });
        touched.set(event.mint, tape);
      }
      for (const fill of batch.fills) {
        if (fill.status !== 'filled' || fill.client_id.startsWith('_')) continue;
        fills++;
        if (fill.side === 'buy' && BigInt(fill.quote_lamports) >= toLamports(0.01)) {
          qualifyingCoins.add(fill.mint);
        }
      }

      const orders: OrderInput[] = [];
      const busy = new Set<string>();
      let exposure = 0n;
      let cash = state.freeCashLamports() - toLamports(0.10);
      const txFee = state.txFeeLamports();
      for (const { order } of state.pending.values()) {
        busy.add(order.mint);
        if (order.side === 'buy') exposure += BigInt(order.quote_lamports) + txFee;
      }
      for (const position of state.positions.values()) exposure += position.cost_lamports;
      const orderCap = state.hello.caps.max_orders_per_batch;
      const positionCap = Math.min(4, state.hello.caps.max_open_positions);
      const buy = (mint: string, desired: bigint, minimum: bigint, slippage: number) => {
        const spend = min(min(desired, state.maxBuyLamports(mint)), min(cash - txFee, toLamports(2.4) - exposure - txFee));
        if (spend < minimum || orders.length >= orderCap) return false;
        orders.push({ mint, side: 'buy', quote_lamports: spend, max_slippage_bps: slippage });
        exposure += spend + txFee;
        cash -= spend + txFee;
        return true;
      };

      for (const [mint, trade] of trades) {
        if (busy.has(mint)) continue;
        const position = state.positions.get(mint);
        const curve = state.curves.get(mint);
        const tape = tapes.get(mint);
        if (!position || !curve || curve.complete || !tape) {
          trades.delete(mint);
          continue;
        }
        const mark = batch.marks.find((item) => item.mint === mint);
        const quote = mark ? BigInt(mark.virtual_quote_reserves) : curve.virtual_quote_reserves;
        const tokens = mark ? BigInt(mark.virtual_token_reserves) : curve.virtual_token_reserves;
        const real = mark ? BigInt(mark.real_quote_reserves) : curve.real_quote_reserves;
        const gross = quote * position.token_amount / (tokens + position.token_amount);
        const feeBps = BigInt(state.hello.fees.protocol_bps_fallback + state.hello.fees.creator_bps_fallback);
        const value = min(gross, real) * (BPS - feeBps) / BPS - txFee;
        const gain = Number(value) / Number(position.cost_lamports + txFee) - 1;
        trade.peakReturn = Math.max(trade.peakReturn, gain);
        const signal = measure(tape, slot, params.windowSlots);
        trade.closing ||= trade.probe || gain <= -params.stop ||
          gain <= trade.peakReturn - params.trail || signal.recent < -params.fadeSol ||
          slot - trade.opened >= params.maxHold;
        if (trade.closing) {
          // A drained curve cannot cover a full sell until real liquidity returns.
          if (orders.length < orderCap && gross > 0n && gross <= real) {
            orders.push({ mint, side: 'sell', token_amount: position.token_amount, max_slippage_bps: 10_000 });
            tape.retryAt = slot + params.maxHold;
          }
        } else if (!trade.added && gain >= 0.10 && touched.has(mint) && signal.nearHigh &&
                   signal.recent >= params.minFlowSol && signal.recent >= signal.prior) {
          const room = toLamports(0.80) - position.cost_lamports - 2n * txFee;
          if (buy(mint, min(room, toLamports(params.addSol)), toLamports(0.025), 450)) {
            trade.added = true;
            trade.peakReturn = 0;
          }
        }
      }

      for (const [mint, tape] of touched) {
        const age = slot - tape.born;
        const tail = tape.ticks.slice(-5);
        const signal = measure(tape, slot, params.windowSlots);
        if (trades.size >= positionCap || trades.has(mint) || slot < tape.retryAt ||
            age < params.minAge || age > params.maxAge || tail.length < 5) continue;
        const last = tail[4];
        const impulseBuyers = new Set(tail.slice(1).flatMap(tick => tick.buyer === null ? [] : [tick.buyer]));
        const impulse = last.price / tail[0].price - 1;
        if (last.buyer === null || impulseBuyers.size < 3 ||
            impulse < params.impulseMinRise || impulse > params.impulseMaxRise) continue;
        const cap = state.maxBuyLamports(mint);
        const curve = state.curves.get(mint)!;
        if (curve.real_quote_reserves < toLamports(params.minReserveSol) ||
            curve.real_quote_reserves > toLamports(params.maxReserveSol)) continue;
        if (signal.buyers < params.minBuyers || signal.recent < params.minFlowSol ||
            signal.recent < 1.15 * signal.prior || signal.recent < 0.58 * signal.buys ||
            signal.rise < params.minRise || signal.rise > params.maxRise || !signal.nearHigh) continue;
        if (buy(mint, min(toLamports(params.initialSol), cap * 9n / 10n), toLamports(0.035), params.entrySlippage)) {
          trades.set(mint, { probe: false, opened: slot, peakReturn: 0, added: false, closing: false });
          tape.retryAt = slot + 2 * params.windowSlots;
        }
      }

      const seconds = firstTime === undefined ? (slot - firstSlot) * 0.4 : elapsed;
      const progress = Math.min(1, seconds / (4.5 * 3600));
      const coinDue = qualifyingCoins.size < Math.floor(8 + 16 * progress);
      const fillDue = fills < Math.floor(12 + 200 * progress);
      if (trades.size < positionCap && (coinDue || fillDue)) {
        for (const [mint, tape] of touched) {
          if (trades.has(mint) || slot < tape.retryAt || slot - tape.born <= params.maxAge ||
              (coinDue && qualifyingCoins.has(mint))) continue;
          if (state.maxBuyLamports(mint) < toLamports(0.012)) continue;
          const amount = coinDue ? toLamports(0.011) : toLamports(0.0008);
          if (buy(mint, amount, amount, 500)) {
            trades.set(mint, { probe: true, opened: slot, peakReturn: 0, added: false, closing: false });
            tape.retryAt = slot + 2 * params.windowSlots;
            break;
          }
        }
      }
      return orders;
    },
  };
}
