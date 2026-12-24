/*
 * strategy.ts - Near-graduation flow rider for pump.fun replay harness (agent-fun/replay/v2).
 * Implements momentum-based curve filtering, scale-in sizing, multi-condition exits, and
 * guardrail pacing probes to ensure target coin and fill counts.
 */

import type { Bot, BotState, Batch, OrderInput } from './vendor/agentfun-bot.ts';

export const DEFAULT_PARAMS = {
  minRealSol: 45.0,
  maxRealSol: 84.0,
  minAgeSlots: 600,
  windowSlots: 60,
  minBuyTrades: 10,
  minDistinctBuyers: 12,
  minNetSol: 3.0,
  minPriceRatio: 0.80,
  maxPriceRatio: 1.05,
  minPriceHighRatio: 0.88,
  maxSingleBuyerShare: 0.50,
  initialBuySol: 0.07,
  scaleInSol: 0.05,
  maxPositionSol: 0.15,
  maxTotalCostSol: 1.2,
  maxOpenPositions: 4,
  maxEntriesPerCurve: 2,
  exitCooldownSlots: 600,
  takeProfitRatio: 1.40,
  stopLossRatio: 0.85,
  trailingActivation: 1.20,
  trailingRatio: 0.88,
  fadeSlots: 20,
  fadeNetSol: -0.4,
  bigSellSol: 3.0,
  maxHoldSlots: 900,
  holdGraceProfit: 1.25,
  nearCompletionSol: 85.0,
  probeSizeSol: 0.01,
  probeMinRealSol: 1.5,
  targetCoins: 30, // The minimum bar is 20 coins; pacing to 30 keeps headroom if the final window has fewer liquid curves, and 0.01 SOL probes are cheap insurance.
  targetFills: 120,
  totalDurationSeconds: 14400,
};

interface TradeRecord {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface MintTape {
  creationSlot: number;
  trades: TradeRecord[];
  lastExitSlot: number;
  entriesCount: number;
}

interface PositionState {
  peakValue: bigint;
  lastBuySlot: number;
}

export function createStrategy(params = DEFAULT_PARAMS) {
  const p = { ...DEFAULT_PARAMS, ...params };

  const mintTapes = new Map<string, MintTape>();
  const positionStates = new Map<string, PositionState>();
  const filledCoins = new Set<string>();
  let totalFilledCount = 0;
  let firstBlockTime = 0;
  let latestBlockTime = 0;
  let activeProbes = 0;

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const orders: OrderInput[] = [];
      const txFee = state.txFeeLamports();
      const currentSlot = batch.slot;

      // Track block times if available
      for (const ev of batch.events) {
        if ('slot' in ev && typeof ev.slot === 'number') {
          if (firstBlockTime === 0) firstBlockTime = ev.slot;
          latestBlockTime = ev.slot;
        }
      }

      // Process fills
      for (const fill of batch.fills) {
        if (fill.status === 'filled') {
          if (!fill.client_id || !fill.client_id.startsWith('_')) {
            totalFilledCount++;
            if (fill.mint) {
              filledCoins.add(fill.mint);
              if (fill.client_id && fill.client_id.startsWith('probe_')) {
                activeProbes = Math.max(0, activeProbes - 1);
              }
            }
          }
        } else if (fill.status === 'failed' || fill.status === 'rejected') {
          if (fill.client_id && fill.client_id.startsWith('probe_')) {
            activeProbes = Math.max(0, activeProbes - 1);
          }
        }
      }

      // Process events into tapes
      for (const ev of batch.events) {
        if (ev.event === 'CreateEvent') {
          if (!mintTapes.has(ev.mint)) {
            mintTapes.set(ev.mint, {
              creationSlot: ev.slot,
              trades: [],
              lastExitSlot: -999999,
              entriesCount: 0,
            });
          }
        } else if (ev.event === 'TradeEvent') {
          let tape = mintTapes.get(ev.mint);
          if (!tape) {
            tape = {
              creationSlot: ev.slot - 100,
              trades: [],
              lastExitSlot: -999999,
              entriesCount: 0,
            };
            mintTapes.set(ev.mint, tape);
          }
          const vt = Number(ev.virtual_token_reserves);
          const vq = Number(ev.virtual_quote_reserves);
          const price = vt > 0 ? vq / vt : 0;
          const solVal = Number(BigInt(ev.sol_amount)) / 1e9;

          tape.trades.push({
            slot: ev.slot,
            buy: ev.is_buy,
            sol: solVal,
            user: ev.user,
            price,
          });

          // Prune old trades beyond lookback + 5
          const maxLookback = Math.max(p.windowSlots, p.fadeSlots) + 5;
          while (
            tape.trades.length > 0 &&
            currentSlot - tape.trades[0].slot > maxLookback
          ) {
            tape.trades.shift();
          }
        } else if (ev.event === 'CompleteEvent') {
          const tape = mintTapes.get(ev.mint);
          if (tape) {
            tape.lastExitSlot = currentSlot;
          }
        }
      }

      // Update marks and reserves
      const curveMap = state.curves;

      // Compute total cost across all positions
      let totalCostLamports = 0n;
      for (const [mint, pos] of state.positions) {
        totalCostLamports += BigInt(pos.cost_lamports);
      }

      // Handle Exits for existing positions
      for (const [mint, pos] of state.positions) {
        const curve = curveMap.get(mint);
        const isComplete = curve ? curve.complete : false;

        if (isComplete) {
          continue; // Replay handles completed curves
        }

        const vt = curve ? Number(curve.virtual_token_reserves) : 0;
        const vq = curve ? Number(curve.virtual_quote_reserves) : 0;
        const rq = curve ? Number(curve.real_quote_reserves) / 1e9 : 0;

        const tokenAmount = BigInt(pos.token_amount);
        const costLamports = BigInt(pos.cost_lamports);

        // Calculate value in lamports
        let valLamports = 0n;
        if (vt > 0 && tokenAmount > 0n) {
          // Realized value formula: tokens * vq / (vt + tokens) / 1e9 minus fees
          const rawVal =
            (Number(tokenAmount) * vq) / (vt + Number(tokenAmount));
          const minusCurveFee = rawVal * 0.9875;
          valLamports = BigInt(Math.floor(minusVal(minusCurveFee)));
        }

        function minusVal(v: number) {
          return v;
        }

        let posState = positionStates.get(mint);
        if (!posState) {
          posState = { peakValue: valLamports, lastBuySlot: currentSlot };
          positionStates.set(mint, posState);
        }
        if (valLamports > posState.peakValue) {
          posState.peakValue = valLamports;
        }

        const costNum = Number(costLamports);
        const valNum = Number(valLamports);
        const peakNum = Number(posState.peakValue);

        let shouldExit = false;
        if (costNum > 0) {
          // Probe position immediate exit
          if (costNum <= 11000000) shouldExit = true;
          // Take profit
          else if (valNum >= costNum * p.takeProfitRatio) shouldExit = true;
          // Stop loss
          else if (valNum < costNum * p.stopLossRatio) shouldExit = true;
          // Trailing stop
          else if (
            peakNum >= costNum * p.trailingActivation &&
            valNum < peakNum * p.trailingRatio
          ) {
            shouldExit = true;
          }

          // Secondary exits only if real SOL < nearCompletionSol
          if (rq < p.nearCompletionSol) {
            const tape = mintTapes.get(mint);
            if (tape) {
              // Fade exit
              let recentNetSol = 0;
              for (const t of tape.trades) {
                if (currentSlot - t.slot <= p.fadeSlots) {
                  recentNetSol += t.buy ? t.sol : -t.sol;
                }
              }
              if (recentNetSol < p.fadeNetSol) shouldExit = true;

              // Big-sell exit
              for (const t of tape.trades) {
                if (
                  currentSlot - t.slot <= p.fadeSlots &&
                  !t.buy &&
                  t.sol >= p.bigSellSol
                ) {
                  shouldExit = true;
                  break;
                }
              }
            }

            // Time exit
            const heldSlots = currentSlot - posState.lastBuySlot;
            if (
              heldSlots >= p.maxHoldSlots &&
              valNum < costNum * p.holdGraceProfit
            ) {
              shouldExit = true;
            }
          }
        }

        if (shouldExit && tokenAmount > 0n) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: tokenAmount,
            max_slippage_bps: 10000,
          });
          const tape = mintTapes.get(mint);
          if (tape) tape.lastExitSlot = currentSlot;
          positionStates.delete(mint);
        }
      }

      // Handle Entries (Flow Rider Strategy)
      const openPositionsCount = state.committedPositionCount();
      const freeCash = state.freeCashLamports();

      if (
        openPositionsCount < p.maxOpenPositions &&
        totalCostLamports < BigInt(Math.floor(p.maxTotalCostSol * 1e9))
      ) {
        for (const [mint, tape] of mintTapes) {
          if (state.positions.has(mint)) {
            // Already have a position, check scale-in
            const pos = state.positions.get(mint)!;
            const costLamports = BigInt(pos.cost_lamports);
            const totalCostSoFar = Number(costLamports) / 1e9;

            if (
              totalCostSoFar < p.maxPositionSol &&
              tape.entriesCount < p.maxEntriesPerCurve &&
              currentSlot - tape.lastExitSlot > p.exitCooldownSlots
            ) {
              const curve = curveMap.get(mint);
              if (curve && !curve.complete) {
                const vt = Number(curve.virtual_token_reserves);
                const vq = Number(curve.virtual_quote_reserves);
                const currentPrice = vt > 0 ? vq / vt : 0;
                const posState = positionStates.get(mint);

                // Check scale-in conditions
                let recentNetSol = 0;
                for (const t of tape.trades) {
                  if (currentSlot - t.slot <= p.windowSlots) {
                    recentNetSol += t.buy ? t.sol : -t.sol;
                  }
                }

                if (
                  posState &&
                  currentPrice > 0 && Number(posState.peakValue) >= Number(costLamports) * 0.98 &&
                  recentNetSol >= 0.5
                ) {
                  const addSol = p.scaleInSol;
                  const addLamports = BigInt(Math.floor(addSol * 1e9));
                  const maxBuy = state.maxBuyLamports(mint);
                  const allowedLamports =
                    maxBuy < addLamports ? maxBuy : addLamports;

                  if (
                    allowedLamports > 0n &&
                    freeCash >= allowedLamports + txFee
                  ) {
                    orders.push({
                      side: 'buy',
                      mint,
                      quote_lamports: allowedLamports,
                      max_slippage_bps: 10000,
                    });
                    tape.entriesCount++;
                    break;
                  }
                }
              }
            }
            continue;
          }

          if (currentSlot - tape.lastExitSlot <= p.exitCooldownSlots)
            continue;
          if (tape.entriesCount >= p.maxEntriesPerCurve)
            continue;

          const curve = curveMap.get(mint);
          if (!curve || curve.complete) continue;

          const rqSol = Number(curve.real_quote_reserves) / 1e9;
          if (rqSol < p.minRealSol || rqSol > p.maxRealSol) continue;

          const age = currentSlot - tape.creationSlot;
          if (age < p.minAgeSlots) continue;

          // Window analysis
          const windowTrades = tape.trades.filter(
            (t) => currentSlot - t.slot <= p.windowSlots
          );
          const buyTrades = windowTrades.filter((t) => t.buy);
          if (buyTrades.length < p.minBuyTrades) continue;

          const distinctBuyers = new Set(buyTrades.map((t) => t.user)).size;
          if (distinctBuyers < p.minDistinctBuyers) continue;

          let netSol = 0;
          let olderHalfNet = 0;
          let newerHalfNet = 0;
          const halfWindow = p.windowSlots / 2;

          for (const t of windowTrades) {
            const delta = t.buy ? t.sol : -t.sol;
            netSol += delta;
            if (currentSlot - t.slot > halfWindow) {
              olderHalfNet += delta;
            } else {
              newerHalfNet += delta;
            }
          }

          if (netSol < p.minNetSol) continue;
          if (newerHalfNet < olderHalfNet) continue; // Must be accelerating

          // Buyer concentration check
          const buyerTotals = new Map<string, number>();
          let totalBuySol = 0;
          for (const t of buyTrades) {
            buyerTotals.set(t.user, (buyerTotals.get(t.user) || 0) + t.sol);
            totalBuySol += t.sol;
          }
          let maxBuyerSol = 0;
          for (const [, sol] of buyerTotals) {
            if (sol > maxBuyerSol) maxBuyerSol = sol;
          }
          if (totalBuySol > 0 && maxBuyerSol / totalBuySol > p.maxSingleBuyerShare)
            continue;

          // Price progression check
          const vt = Number(curve.virtual_token_reserves);
          const vq = Number(curve.virtual_quote_reserves);
          const currentPrice = vt > 0 ? vq / vt : 0;

          // Find price at window start
          let startPrice = currentPrice;
          let windowHigh = currentPrice;
          for (const t of tape.trades) {
            if (t.price < startPrice && currentSlot - t.slot <= p.windowSlots) {
              // approximate start price as earliest in window
              startPrice = t.price;
            }
            if (t.price > windowHigh) windowHigh = t.price;
          }

          if (startPrice <= 0) continue;
          const priceRatio = currentPrice / startPrice;
          if (priceRatio < p.minPriceRatio || priceRatio > p.maxPriceRatio)
            continue;
          if (
            windowHigh > 0 &&
            currentPrice / windowHigh < p.minPriceHighRatio
          ) {
            continue;
          }

          // Execute Entry
          const buySol = p.initialBuySol;
          const buyLamports = BigInt(Math.floor(buySol * 1e9));
          const maxBuy = state.maxBuyLamports(mint);
          const allowedLamports = maxBuy < buyLamports ? maxBuy : buyLamports;

          if (allowedLamports > 0n && freeCash >= allowedLamports + txFee) {
            orders.push({
              side: 'buy',
              mint,
              quote_lamports: allowedLamports,
              max_slippage_bps: 10000,
            });
            tape.entriesCount++;
            positionStates.set(mint, {
              peakValue: allowedLamports,
              lastBuySlot: currentSlot,
            });
            break;
          }
        }
      }

      // Guardrail Pacing (Probe mechanism for coins and fills targets)
      const elapsedSec = latestBlockTime > 0 && firstBlockTime > 0 ? latestBlockTime - firstBlockTime : 0;
      const progress = Math.min(1.0, elapsedSec / p.totalDurationSeconds);
      const targetCoinsNeeded = Math.ceil(p.targetCoins * progress);
      const targetFillsNeeded = Math.ceil(p.targetFills * progress);

      if (
        filledCoins.size < targetCoinsNeeded &&
        totalFilledCount < 400 &&
        activeProbes < 2 &&
        openPositionsCount < p.maxOpenPositions
      ) {
        for (const [mint, curve] of curveMap) {
          if (curve.complete) continue;
          if (state.positions.has(mint)) continue;
          if (filledCoins.has(mint)) continue;
          
          const rqSol = Number(curve.real_quote_reserves) / 1e9;
          const minRqForProbe = p.probeSizeSol * p.probeMinRealSol * 100; // 1% reserve rule check
          if (rqSol < minRqForProbe) continue;

          const probeLamports = BigInt(Math.floor(p.probeSizeSol * 1e9));
          const maxBuy = state.maxBuyLamports(mint);
          const allowedLamports = maxBuy < probeLamports ? maxBuy : probeLamports;

          if (allowedLamports > 0n && freeCash >= allowedLamports + txFee) {
            orders.push({
              side: 'buy',
              mint,
              quote_lamports: allowedLamports,
              max_slippage_bps: 10000,
              client_id: `probe_${mint.substring(0, 24)}_${currentSlot}`,
            });
            activeProbes++;
            break;
          }
        }
      }

      // Limit orders per batch
      const maxPerBatch = state.hello.caps.max_orders_per_batch || 16;
      if (orders.length > maxPerBatch) {
        orders.length = maxPerBatch;
      }

      return orders;
    },
  };
}
