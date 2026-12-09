/**
 * ============================================================================
 * PIPTRADER AI — SHARED CORE STRATEGY RUNTIME (pipScalperCore.js)
 * ============================================================================
 * Browser/WebView runtime mirror of `src/engine/pipScalperCore.ts`.
 * Both live sub-second parallel burst execution and historical backtesting
 * invoke `window.PipScalperCore` so they run the exact same algorithm.
 * ============================================================================
 */
(function initPipScalperCore() {
    'use strict';

    var STAGGERED_TP_MULTIPLIERS = [1.0, 1.5, 2.0, 2.6, 3.2, 3.8, 4.4, 5.0, 5.6, 6.2];

    var USD_TO_ACCOUNT_FX = {
        USD: 1.0, GBP: 0.78, EUR: 0.92, CHF: 0.88,
        AUD: 1.52, CAD: 1.38, NZD: 1.66, JPY: 150.0, ZAR: 18.2, KES: 129.0
    };

    function isGoldSymbol(code) {
        var u = String(code || '').toUpperCase();
        return u.indexOf('XAU') !== -1 || u.indexOf('GOLD') !== -1;
    }

    function inferSymbolMeta(symbolCode) {
        var u = String(symbolCode || '').toUpperCase();
        if (isGoldSymbol(u)) {
            return { decimals: 2, pipSize: 0.1, isGold: true, minSlPips: 20 };
        }
        if (u.indexOf('BTC') !== -1 || u.indexOf('ETH') !== -1 || u.indexOf('US30') !== -1 || u.indexOf('NAS') !== -1 || u.indexOf('US100') !== -1) {
            return { decimals: 2, pipSize: 1.0, isGold: false, minSlPips: 15 };
        }
        if (u.indexOf('JPY') !== -1) {
            return { decimals: 3, pipSize: 0.01, isGold: false, minSlPips: 10 };
        }
        if (u.indexOf('XAG') !== -1 || u.indexOf('SILVER') !== -1) {
            return { decimals: 3, pipSize: 0.01, isGold: false, minSlPips: 15 };
        }
        return { decimals: 5, pipSize: 0.0001, isGold: false, minSlPips: 10 };
    }

    function computeEmaSeries(values, period) {
        var out = new Array(values.length);
        if (!values.length) return out;
        var k = 2 / (Math.max(1, period) + 1);
        out[0] = values[0];
        for (var i = 1; i < values.length; i++) {
            out[i] = values[i] * k + out[i - 1] * (1 - k);
        }
        return out;
    }

    function computeAtrSeries(candles, period) {
        var list = Array.isArray(candles) ? candles : [];
        var n = list.length;
        var out = new Array(n);
        if (!n) return out;
        var p = Math.max(2, Number(period || 14));
        var tr = new Array(n);
        for (var i = 0; i < n; i++) {
            var c = list[i];
            var hl = Math.max(0, c.high - c.low);
            if (i === 0) {
                tr[i] = hl;
            } else {
                var prevClose = list[i - 1].close;
                tr[i] = Math.max(hl, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
            }
        }
        var sum = 0;
        for (var j = 0; j < n; j++) {
            if (j < p) {
                sum += tr[j];
                out[j] = sum / (j + 1);
            } else {
                out[j] = ((out[j - 1] * (p - 1)) + tr[j]) / p;
            }
        }
        return out;
    }

    function estimateMarginForBurst(params) {
        var opts = params || {};
        var symbol = String(opts.symbol || 'XAUUSD').trim().toUpperCase();
        var lotSize = Math.max(0.01, Number(opts.lotSize || 0.01));
        var ordersCount = Math.max(1, Math.round(Number(opts.ordersCount || 1)));
        var totalLots = lotSize * ordersCount;
        var price = Number(opts.quotePrice || 0);
        var currency = String(opts.currency || 'USD').trim().toUpperCase() || 'USD';

        var notionalUsdPerLot = 100000;
        var defaultLev = 500;
        if (isGoldSymbol(symbol)) {
            notionalUsdPerLot = (price > 100 ? price : 2650) * 100;
            defaultLev = 200;
        } else if (symbol.indexOf('XAG') !== -1 || symbol.indexOf('SILVER') !== -1) {
            notionalUsdPerLot = (price > 5 ? price : 30) * 5000;
            defaultLev = 200;
        } else if (symbol.indexOf('BTC') !== -1) {
            notionalUsdPerLot = price > 1000 ? price : 90000;
            defaultLev = 50;
        } else if (symbol.indexOf('ETH') !== -1) {
            notionalUsdPerLot = price > 100 ? price : 3000;
            defaultLev = 50;
        } else if (symbol.indexOf('US30') !== -1 || symbol.indexOf('NAS') !== -1 || symbol.indexOf('US100') !== -1) {
            notionalUsdPerLot = price > 1000 ? price : 20000;
            defaultLev = 200;
        } else if (symbol.indexOf('GBP') === 0) {
            notionalUsdPerLot = 128000;
            defaultLev = 500;
        } else if (symbol.indexOf('EUR') === 0) {
            notionalUsdPerLot = 108000;
            defaultLev = 500;
        }

        var lev = Math.max(10, Number(opts.leverage || defaultLev));
        var fx = USD_TO_ACCOUNT_FX[currency] || 1.0;
        var requiredMargin = (notionalUsdPerLot * totalLots / lev) * fx;
        return {
            totalLots: Number(totalLots.toFixed(2)),
            requiredMargin: Number(requiredMargin.toFixed(2)),
            leverageUsed: lev,
            currency: currency
        };
    }

    function priceMoveToAccountPnl(params) {
        var symbol = String((params && params.symbol) || 'XAUUSD').toUpperCase();
        var lot = Math.max(0.01, Number((params && params.lotSize) || 0.01));
        var currency = String((params && params.currency) || 'USD').toUpperCase() || 'USD';
        var quotePrice = Number((params && params.quotePrice) || 0);
        var usdPerUnitPerLot = 100000;
        if (isGoldSymbol(symbol)) usdPerUnitPerLot = 100;
        else if (symbol.indexOf('XAG') !== -1 || symbol.indexOf('SILVER') !== -1) usdPerUnitPerLot = 5000;
        else if (symbol.indexOf('BTC') !== -1 || symbol.indexOf('ETH') !== -1 || symbol.indexOf('US30') !== -1 || symbol.indexOf('NAS') !== -1 || symbol.indexOf('US100') !== -1) usdPerUnitPerLot = 1;
        else if (symbol.indexOf('JPY') !== -1) usdPerUnitPerLot = 100000 / (quotePrice > 20 ? quotePrice : 150);

        var fx = USD_TO_ACCOUNT_FX[currency] || 1.0;
        return Number((Number(params.priceDelta || 0) * usdPerUnitPerLot * lot * fx).toFixed(2));
    }

    function computeBackgroundContext(m5Candles, m1Candles, symbolCode) {
        var meta = inferSymbolMeta(symbolCode);
        var m5Bias = 'NEUTRAL';
        var m5Ema9 = 0;
        var m5Ema21 = 0;

        if (Array.isArray(m5Candles) && m5Candles.length >= 21) {
            var m5Closes = m5Candles.map(function (c) { return c.close; });
            var e9 = computeEmaSeries(m5Closes, 9);
            var e21 = computeEmaSeries(m5Closes, 21);
            var idx5 = m5Candles.length >= 2 ? m5Candles.length - 2 : m5Candles.length - 1;
            m5Ema9 = e9[idx5];
            m5Ema21 = e21[idx5];
            m5Bias = m5Ema9 > m5Ema21 ? 'BULLISH' : (m5Ema9 < m5Ema21 ? 'BEARISH' : 'NEUTRAL');
        }

        var m1Bias = 'NEUTRAL';
        var m1Ema5 = 0;
        var m1Ema13 = 0;
        var m1Atr14 = 10 * meta.pipSize;

        if (Array.isArray(m1Candles) && m1Candles.length >= 14) {
            var m1Closes = m1Candles.map(function (c) { return c.close; });
            var e5 = computeEmaSeries(m1Closes, 5);
            var e13 = computeEmaSeries(m1Closes, 13);
            var atr = computeAtrSeries(m1Candles, 14);
            var idx1 = m1Candles.length >= 2 ? m1Candles.length - 2 : m1Candles.length - 1;
            m1Ema5 = e5[idx1];
            m1Ema13 = e13[idx1];
            m1Bias = m1Ema5 > m1Ema13 ? 'BULLISH' : (m1Ema5 < m1Ema13 ? 'BEARISH' : 'NEUTRAL');
            if (atr[idx1] > 0) m1Atr14 = atr[idx1];
        }

        return {
            symbol: symbolCode,
            m5Bias: m5Bias,
            m5Ema9: Number(m5Ema9.toFixed(5)),
            m5Ema21: Number(m5Ema21.toFixed(5)),
            m1Bias: m1Bias,
            m1Ema5: Number(m1Ema5.toFixed(5)),
            m1Ema13: Number(m1Ema13.toFixed(5)),
            m1Atr14: Number(m1Atr14.toFixed(meta.decimals + 1)),
            updatedAt: Date.now()
        };
    }

    function pushTickToBuffer(buffer, quote, maxLen) {
        var cap = maxLen || 8;
        var list = Array.isArray(buffer) ? buffer : [];
        var bid = Number((quote && quote.bid) || 0);
        var ask = Number((quote && quote.ask) || 0);
        if (!(bid > 0 || ask > 0)) return list.slice(-cap);
        var safeBid = bid > 0 ? bid : ask;
        var safeAsk = ask > 0 ? ask : bid;
        var next = list.slice(-(cap - 1));
        next.push({
            bid: safeBid,
            ask: safeAsk,
            mid: (safeBid + safeAsk) * 0.5,
            spread: Math.abs(safeAsk - safeBid),
            timestamp: Number((quote && quote.timestamp) || Date.now())
        });
        return next;
    }

    function evaluateTickImpulseSignal(params) {
        var opts = params || {};
        var ticks = Array.isArray(opts.ticks) ? opts.ticks.slice(-8) : [];
        var symbolCode = String(opts.symbolCode || 'XAUUSD');
        var ctx = opts.context || computeBackgroundContext([], [], symbolCode);
        var meta = inferSymbolMeta(symbolCode);
        var sensitivity = Math.max(0.1, Math.min(1.0, Number(opts.tickSensitivity != null ? opts.tickSensitivity : 0.25)));
        var aggressive = Boolean(opts.aggressiveBothWays);
        var atr = ctx.m1Atr14 > 0 ? ctx.m1Atr14 : (10 * meta.pipSize);
        var threshold = Math.max(sensitivity * atr, 2 * meta.pipSize);

        if (ticks.length < 4) {
            return {
                signal: 'WAIT',
                reason: 'Warming tick buffer (' + ticks.length + '/4 ticks)',
                surge: 0,
                threshold: Number(threshold.toFixed(meta.decimals)),
                windowTicks: 0,
                alignedWithM5: false,
                reversalTrigger: false,
                m5Bias: ctx.m5Bias,
                m1Bias: ctx.m1Bias,
                m1Atr14: atr
            };
        }

        var lastIdx = ticks.length - 1;
        var bestWindow = 3;
        var bestSurge = 0;
        var windows = [3, 4, 5];
        for (var wIdx = 0; wIdx < windows.length; wIdx++) {
            var w = windows[wIdx];
            if (lastIdx - w < 0) continue;
            var delta = ticks[lastIdx].mid - ticks[lastIdx - w].mid;
            if (Math.abs(delta) > Math.abs(bestSurge)) {
                bestSurge = delta;
                bestWindow = w;
            }
        }

        var latestStep = ticks[lastIdx].mid - ticks[lastIdx - 1].mid;
        var alignedSteps = 0;
        for (var i = lastIdx - bestWindow + 1; i <= lastIdx; i++) {
            var step = ticks[i].mid - ticks[i - 1].mid;
            if ((bestSurge > 0 && step >= 0) || (bestSurge < 0 && step <= 0)) alignedSteps++;
        }
        var cleanMomentum = alignedSteps >= Math.ceil(bestWindow * 0.6) &&
            ((bestSurge > 0 && latestStep >= 0) || (bestSurge < 0 && latestStep <= 0));

        if (Math.abs(bestSurge) < threshold || !cleanMomentum) {
            return {
                signal: 'WAIT',
                reason: 'Tick delta ' + bestSurge.toFixed(meta.decimals) + ' < ' + threshold.toFixed(meta.decimals) + ' (' + Math.round(sensitivity * 100) + '% ATR)',
                surge: Number(bestSurge.toFixed(meta.decimals)),
                threshold: Number(threshold.toFixed(meta.decimals)),
                windowTicks: bestWindow,
                alignedWithM5: false,
                reversalTrigger: false,
                m5Bias: ctx.m5Bias,
                m1Bias: ctx.m1Bias,
                m1Atr14: atr
            };
        }

        var dir = bestSurge > 0 ? 'BUY' : 'SELL';
        var wantBias = dir === 'BUY' ? 'BULLISH' : 'BEARISH';
        var alignedM5 = ctx.m5Bias === wantBias || ctx.m5Bias === 'NEUTRAL';
        var alignedM1 = ctx.m1Bias === wantBias || ctx.m1Bias === 'NEUTRAL';

        if (alignedM5 && alignedM1) {
            return {
                signal: dir,
                reason: 'Tick ' + dir + ' surge ' + Math.abs(bestSurge).toFixed(meta.decimals) + ' (' + bestWindow + 't) aligned with M5/M1 ' + wantBias,
                surge: Number(bestSurge.toFixed(meta.decimals)),
                threshold: Number(threshold.toFixed(meta.decimals)),
                windowTicks: bestWindow,
                alignedWithM5: true,
                reversalTrigger: false,
                m5Bias: ctx.m5Bias,
                m1Bias: ctx.m1Bias,
                m1Atr14: atr
            };
        }

        if (aggressive) {
            return {
                signal: dir,
                reason: 'Aggressive Both-Ways ' + dir + ' tick impulse ' + Math.abs(bestSurge).toFixed(meta.decimals) + ' (' + bestWindow + 't reversal)',
                surge: Number(bestSurge.toFixed(meta.decimals)),
                threshold: Number(threshold.toFixed(meta.decimals)),
                windowTicks: bestWindow,
                alignedWithM5: alignedM5,
                reversalTrigger: !alignedM5,
                m5Bias: ctx.m5Bias,
                m1Bias: ctx.m1Bias,
                m1Atr14: atr
            };
        }

        return {
            signal: 'WAIT',
            reason: dir + ' tick surge counter to M5(' + ctx.m5Bias + ')/M1(' + ctx.m1Bias + ') — enable Aggressive Both-Ways for reversals',
            surge: Number(bestSurge.toFixed(meta.decimals)),
            threshold: Number(threshold.toFixed(meta.decimals)),
            windowTicks: bestWindow,
            alignedWithM5: false,
            reversalTrigger: false,
            m5Bias: ctx.m5Bias,
            m1Bias: ctx.m1Bias,
            m1Atr14: atr
        };
    }

    function buildBurstOrderPlan(params) {
        var opts = params || {};
        var symbolCode = String(opts.symbolCode || 'XAUUSD');
        var side = String(opts.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
        var entryPrice = Number(opts.entryPrice || 0);
        var meta = inferSymbolMeta(symbolCode);
        var maxOpen = Math.max(3, Math.min(20, Math.round(Number(opts.maxOpenBasket || 10))));
        var openCount = Math.max(0, Math.round(Number(opts.openCount || 0)));
        var availableSlots = maxOpen - openCount;
        var requestedBurst = Math.max(1, Math.min(10, Math.round(Number(opts.burstCount || 5))));
        var count = Math.min(requestedBurst, availableSlots);

        var lot = Math.max(0.01, Number(opts.lotSize || 0.01));
        if (opts.autoScaleLot && Number(opts.equity || 0) > 0) {
            var div = opts.sessionProfitTarget === '100' ? 1200 : (opts.sessionProfitTarget === '50' ? 1600 : 1800);
            var scaled = Math.floor((Number(opts.equity) / div) * 100) / 100;
            lot = Math.max(lot, Math.min(Number((lot * 3).toFixed(2)), Math.max(0.01, scaled)));
        }
        lot = Number(lot.toFixed(2));

        var atr = Number(opts.m1Atr14 || 0) > 0 ? Number(opts.m1Atr14) : (10 * meta.pipSize);
        var minSlDist = Math.max(meta.minSlPips, Number(opts.slPips || meta.minSlPips)) * meta.pipSize;
        var slDistance = Number(Math.max(2.0 * atr, minSlDist).toFixed(meta.decimals));
        var slPrice = Number((side === 'BUY' ? (entryPrice - slDistance) : (entryPrice + slDistance)).toFixed(meta.decimals));
        var tp1Distance = Number(Math.max(STAGGERED_TP_MULTIPLIERS[0] * atr, 6 * meta.pipSize).toFixed(meta.decimals));

        if (availableSlots <= 0 || count <= 0) {
            return {
                ok: false,
                skipReason: 'Max open basket reached (' + openCount + '/' + maxOpen + ')',
                symbol: symbolCode,
                side: side,
                lotSize: lot,
                count: 0,
                slDistance: slDistance,
                slPrice: slPrice,
                tp1Distance: tp1Distance,
                requiredMargin: 0,
                maxAllowedMargin: 0,
                orders: []
            };
        }

        var freeMargin = Math.max(0, Number(opts.freeMargin || 0));
        var maxAllowedMargin = Number((freeMargin * 0.65).toFixed(2));
        var requiredMargin = 0;

        if (freeMargin > 0) {
            var check = estimateMarginForBurst({
                symbol: symbolCode,
                lotSize: lot,
                ordersCount: count,
                quotePrice: entryPrice,
                currency: opts.currency
            });
            if (check.requiredMargin > maxAllowedMargin) {
                var fittedLot = Math.floor((lot * (maxAllowedMargin / Math.max(0.01, check.requiredMargin))) * 100) / 100;
                if (fittedLot >= 0.01) {
                    lot = Number(fittedLot.toFixed(2));
                } else {
                    lot = 0.01;
                    while (count > 0) {
                        check = estimateMarginForBurst({
                            symbol: symbolCode,
                            lotSize: lot,
                            ordersCount: count,
                            quotePrice: entryPrice,
                            currency: opts.currency
                        });
                        if (check.requiredMargin <= maxAllowedMargin) break;
                        count--;
                    }
                }
            }
            if (count <= 0) {
                return {
                    ok: false,
                    skipReason: 'Insufficient free margin (' + freeMargin.toFixed(2) + ' ' + (opts.currency || 'USD') + ') for even 1 order',
                    symbol: symbolCode,
                    side: side,
                    lotSize: lot,
                    count: 0,
                    slDistance: slDistance,
                    slPrice: slPrice,
                    tp1Distance: tp1Distance,
                    requiredMargin: check.requiredMargin,
                    maxAllowedMargin: maxAllowedMargin,
                    orders: []
                };
            }
            requiredMargin = estimateMarginForBurst({
                symbol: symbolCode,
                lotSize: lot,
                ordersCount: count,
                quotePrice: entryPrice,
                currency: opts.currency
            }).requiredMargin;
        }

        var slPipsVal = Math.max(meta.minSlPips, Math.round(slDistance / meta.pipSize));
        var orders = [];
        for (var i = 0; i < count; i++) {
            var mult = STAGGERED_TP_MULTIPLIERS[i] || (1.0 + i * 0.6);
            var tpDist = Math.max(mult * atr, (6 + i * 3) * meta.pipSize);
            var tpPrice = Number((side === 'BUY' ? (entryPrice + tpDist) : (entryPrice - tpDist)).toFixed(meta.decimals));
            orders.push({
                index: i + 1,
                symbol: symbolCode,
                side: side,
                lotSize: lot,
                slPrice: slPrice,
                tpPrice: tpPrice,
                slPips: slPipsVal,
                tpPips: Math.max(6, Math.round(tpDist / meta.pipSize)),
                tpMultiplier: mult,
                comment: 'PipScalperAI_P' + (i + 1)
            });
        }

        return {
            ok: true,
            skipReason: '',
            symbol: symbolCode,
            side: side,
            lotSize: lot,
            count: count,
            slDistance: slDistance,
            slPrice: slPrice,
            tp1Distance: tp1Distance,
            requiredMargin: requiredMargin,
            maxAllowedMargin: maxAllowedMargin,
            orders: orders
        };
    }

    function evaluateBreakEvenUpdates(params) {
        var opts = params || {};
        var positions = Array.isArray(opts.positions) ? opts.positions : [];
        var bid = Number((opts.quote && opts.quote.bid) || 0);
        var ask = Number((opts.quote && opts.quote.ask) || 0);
        if (!positions.length || !(bid > 0 && ask > 0)) return [];

        var meta = inferSymbolMeta(opts.symbolCode || 'XAUUSD');
        var atr = Number(opts.atr14 || 0) > 0 ? Number(opts.atr14) : (10 * meta.pipSize);
        var locked = opts.alreadyLockedTickets || {};
        var triggerDist = 0.9 * atr;

        var tp1HitByBasketShrink = Boolean(
            opts.basketInitialCount &&
            positions.length < opts.basketInitialCount &&
            positions.some(function (p) {
                var cur = p.side === 'BUY' ? bid : ask;
                return p.side === 'BUY' ? cur > p.entry : cur < p.entry;
            })
        );

        var anyReachedTrigger = tp1HitByBasketShrink || positions.some(function (p) {
            var cur = p.side === 'BUY' ? bid : ask;
            var move = p.side === 'BUY' ? (cur - p.entry) : (p.entry - cur);
            return move >= triggerDist;
        });

        if (!anyReachedTrigger) return [];

        var actions = [];
        for (var i = 0; i < positions.length; i++) {
            var pos = positions[i];
            if (!pos || !pos.ticket || !pos.entry || locked[pos.ticket]) continue;
            var curP = pos.side === 'BUY' ? bid : ask;
            var moveP = pos.side === 'BUY' ? (curP - pos.entry) : (pos.entry - curP);
            if (moveP <= 0) continue;
            var beSl = Number(pos.entry.toFixed(meta.decimals));
            var alreadyAtBe = pos.side === 'BUY' ? (pos.sl >= beSl) : (pos.sl > 0 && pos.sl <= beSl);
            if (!alreadyAtBe) {
                actions.push({
                    ticket: pos.ticket,
                    symbol: pos.symbol,
                    newSl: beSl,
                    tp: Number(pos.tp || 0),
                    reason: tp1HitByBasketShrink ? 'TP1 hit — basket Break-Even lock' : '+0.9x ATR profit — Break-Even lock'
                });
            }
        }
        return actions;
    }

    function runHistoricalBacktest(params) {
        var opts = params || {};
        var candles = Array.isArray(opts.candles) ? opts.candles : [];
        var symbolCode = String(opts.symbolCode || 'XAUUSD');
        var timeframe = String(opts.timeframe || 'M1').toUpperCase();
        var meta = inferSymbolMeta(symbolCode);
        var currency = String(opts.currency || 'USD').toUpperCase() || 'USD';
        var startBal = Math.max(10, Number(opts.startingBalance || 200));
        var lotSize = Math.max(0.01, Number(opts.lotSize || 0.01));
        var burstCount = Math.max(1, Math.min(10, Math.round(Number(opts.burstCount || 5))));
        var maxOpenBasket = Math.max(3, Math.min(20, Math.round(Number(opts.maxOpenBasket || 10))));
        var cooldownMs = Math.max(2, Number(opts.burstCooldownSec != null ? opts.burstCooldownSec : 5)) * 1000;
        var tickSensitivity = Number(opts.tickSensitivity != null ? opts.tickSensitivity : 0.25);
        var aggressiveBothWays = Boolean(opts.aggressiveBothWays);
        var spreadDist = Math.max(0.5, Number(opts.spreadPips != null ? opts.spreadPips : (meta.isGold ? 2.5 : 1.5))) * meta.pipSize;

        var m5Source = Array.isArray(opts.m5Candles) && opts.m5Candles.length >= 21 ? opts.m5Candles : candles;

        var balance = startBal;
        var peakEquity = startBal;
        var maxDrawdownPct = 0;
        var tradeSeq = 0;
        var burstSeq = 0;
        var lastBurstTime = 0;
        var tickBuffer = [];
        var openPositions = [];
        var basketInitialCount = 0;
        var closedTrades = [];
        var equityCurve = [Number(startBal.toFixed(2))];

        var warmup = Math.min(22, Math.max(14, Math.floor(candles.length * 0.15)));

        for (var i = warmup; i < candles.length; i++) {
            var bar = candles[i];
            var m1Slice = candles.slice(Math.max(0, i - 60), i + 1);
            var m5Slice = m5Source === candles
                ? m1Slice
                : m5Source.filter(function (c) { return c.time <= bar.time; }).slice(-40);
            var ctx = computeBackgroundContext(m5Slice.length >= 21 ? m5Slice : m1Slice, m1Slice, symbolCode);

            var bullBar = bar.close >= bar.open;
            var path = bullBar
                ? [bar.open, bar.low, (bar.open + bar.high) * 0.5, bar.high, bar.close]
                : [bar.open, bar.high, (bar.open + bar.low) * 0.5, bar.low, bar.close];
            var stepMs = timeframe === 'M5' ? 60000 : 12000;

            for (var pIdx = 0; pIdx < path.length; pIdx++) {
                var mid = path[pIdx];
                var bid = mid - spreadDist * 0.5;
                var ask = mid + spreadDist * 0.5;
                var ts = bar.time + pIdx * stepMs;
                tickBuffer = pushTickToBuffer(tickBuffer, { bid: bid, ask: ask, timestamp: ts }, 8);

                var stillOpen = [];
                for (var oi = 0; oi < openPositions.length; oi++) {
                    var pos = openPositions[oi];
                    var exitMark = pos.side === 'BUY' ? bid : ask;
                    var closed = false;
                    var closePx = exitMark;
                    var closeReason = '';

                    if (pos.side === 'BUY') {
                        if (exitMark <= pos.sl) {
                            closed = true; closePx = pos.sl; closeReason = pos.beLocked ? 'Break-Even' : 'Stop-Loss';
                        } else if (exitMark >= pos.tp) {
                            closed = true; closePx = pos.tp; closeReason = 'Take-Profit';
                        }
                    } else {
                        if (exitMark >= pos.sl) {
                            closed = true; closePx = pos.sl; closeReason = pos.beLocked ? 'Break-Even' : 'Stop-Loss';
                        } else if (exitMark <= pos.tp) {
                            closed = true; closePx = pos.tp; closeReason = 'Take-Profit';
                        }
                    }

                    if (closed) {
                        var delta = pos.side === 'BUY' ? (closePx - pos.entry) : (pos.entry - closePx);
                        var pnl = priceMoveToAccountPnl({ symbol: symbolCode, priceDelta: delta, lotSize: pos.lot, quotePrice: closePx, currency: currency });
                        balance = Number((balance + pnl).toFixed(2));
                        closedTrades.push({
                            id: ++tradeSeq,
                            burstId: pos.burstId,
                            symbol: symbolCode,
                            side: pos.side,
                            lot: pos.lot,
                            entry: pos.entry,
                            exit: Number(closePx.toFixed(meta.decimals)),
                            sl: pos.sl,
                            tp: pos.tp,
                            pnl: pnl,
                            openTime: pos.openTime,
                            closeTime: ts,
                            reason: closeReason
                        });
                    } else {
                        stillOpen.push(pos);
                    }
                }
                openPositions = stillOpen;
                if (openPositions.length === 0) basketInitialCount = 0;

                if (openPositions.length > 0) {
                    var lockedMap = {};
                    openPositions.forEach(function (p) { if (p.beLocked) lockedMap[p.ticket] = true; });
                    var beUpdates = evaluateBreakEvenUpdates({
                        positions: openPositions,
                        quote: { bid: bid, ask: ask },
                        atr14: ctx.m1Atr14,
                        basketInitialCount: basketInitialCount,
                        symbolCode: symbolCode,
                        alreadyLockedTickets: lockedMap
                    });
                    beUpdates.forEach(function (u) {
                        var found = openPositions.find(function (p) { return p.ticket === u.ticket; });
                        if (found) { found.sl = u.newSl; found.beLocked = true; }
                    });
                }

                if (openPositions.length < maxOpenBasket && (ts - lastBurstTime) >= cooldownMs && balance > 0) {
                    var evalRes = evaluateTickImpulseSignal({
                        ticks: tickBuffer,
                        context: ctx,
                        symbolCode: symbolCode,
                        tickSensitivity: tickSensitivity,
                        aggressiveBothWays: aggressiveBothWays
                    });
                    if (evalRes.signal === 'BUY' || evalRes.signal === 'SELL') {
                        var entryPrice = evalRes.signal === 'BUY' ? ask : bid;
                        var usedMargin = openPositions.reduce(function (sum, p) {
                            return sum + estimateMarginForBurst({ symbol: symbolCode, lotSize: p.lot, ordersCount: 1, quotePrice: p.entry, currency: currency }).requiredMargin;
                        }, 0);
                        var floating = openPositions.reduce(function (sum, p) {
                            var mk = p.side === 'BUY' ? bid : ask;
                            return sum + priceMoveToAccountPnl({ symbol: symbolCode, priceDelta: p.side === 'BUY' ? (mk - p.entry) : (p.entry - mk), lotSize: p.lot, quotePrice: mk, currency: currency });
                        }, 0);
                        var freeMargin = Math.max(0, (balance + floating) - usedMargin);

                        var plan = buildBurstOrderPlan({
                            symbolCode: symbolCode,
                            side: evalRes.signal,
                            entryPrice: entryPrice,
                            m1Atr14: ctx.m1Atr14,
                            burstCount: burstCount,
                            lotSize: lotSize,
                            equity: balance + floating,
                            freeMargin: freeMargin,
                            openCount: openPositions.length,
                            maxOpenBasket: maxOpenBasket,
                            currency: currency,
                            slPips: opts.slPips
                        });

                        if (plan.ok && plan.orders.length > 0) {
                            burstSeq++;
                            lastBurstTime = ts;
                            plan.orders.forEach(function (o) {
                                openPositions.push({
                                    ticket: 'SIM-' + burstSeq + '-' + o.index,
                                    burstId: burstSeq,
                                    symbol: symbolCode,
                                    side: o.side,
                                    lot: o.lotSize,
                                    entry: Number(entryPrice.toFixed(meta.decimals)),
                                    sl: o.slPrice,
                                    tp: o.tpPrice,
                                    openTime: ts,
                                    beLocked: false
                                });
                            });
                            basketInitialCount = openPositions.length;
                        }
                    }
                }
            }

            var lastClose = bar.close;
            var unrealized = openPositions.reduce(function (sum, p) {
                var d = p.side === 'BUY' ? (lastClose - p.entry) : (p.entry - lastClose);
                return sum + priceMoveToAccountPnl({ symbol: symbolCode, priceDelta: d, lotSize: p.lot, quotePrice: lastClose, currency: currency });
            }, 0);
            var eq = Number(Math.max(0, balance + unrealized).toFixed(2));
            equityCurve.push(eq);
            if (eq > peakEquity) peakEquity = eq;
            if (peakEquity > 0) {
                var dd = Math.min(100, ((peakEquity - eq) / peakEquity) * 100);
                if (dd > maxDrawdownPct) maxDrawdownPct = dd;
            }
        }

        if (candles.length && openPositions.length) {
            var endBar = candles[candles.length - 1];
            openPositions.forEach(function (pos) {
                var d = pos.side === 'BUY' ? (endBar.close - pos.entry) : (pos.entry - endBar.close);
                var pnl = priceMoveToAccountPnl({ symbol: symbolCode, priceDelta: d, lotSize: pos.lot, quotePrice: endBar.close, currency: currency });
                balance = Number((balance + pnl).toFixed(2));
                closedTrades.push({
                    id: ++tradeSeq,
                    burstId: pos.burstId,
                    symbol: symbolCode,
                    side: pos.side,
                    lot: pos.lot,
                    entry: pos.entry,
                    exit: Number(endBar.close.toFixed(meta.decimals)),
                    sl: pos.sl,
                    tp: pos.tp,
                    pnl: pnl,
                    openTime: pos.openTime,
                    closeTime: endBar.time,
                    reason: 'End of Window'
                });
            });
            equityCurve[equityCurve.length - 1] = balance;
        }

        var wins = 0;
        var losses = 0;
        var grossProfit = 0;
        var grossLoss = 0;
        closedTrades.forEach(function (t) {
            if (t.pnl >= 0) { wins++; grossProfit += t.pnl; }
            else { losses++; grossLoss += Math.abs(t.pnl); }
        });

        var totalBurstTrades = closedTrades.length;
        var netProfit = Number((balance - startBal).toFixed(2));
        var accountGrowthPct = Number((((balance - startBal) / startBal) * 100).toFixed(1));
        var winRatePct = totalBurstTrades > 0 ? Number(((wins / totalBurstTrades) * 100).toFixed(1)) : 0;
        var profitFactor = grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : (grossProfit > 0 ? 99.9 : 0);

        return {
            symbol: symbolCode,
            timeframe: timeframe,
            barsTested: candles.length,
            startingBalance: Number(startBal.toFixed(2)),
            endingBalance: Number(balance.toFixed(2)),
            netProfit: netProfit,
            accountGrowthPct: accountGrowthPct,
            winRatePct: winRatePct,
            totalBurstTrades: totalBurstTrades,
            totalBursts: burstSeq,
            wins: wins,
            losses: losses,
            grossProfit: Number(grossProfit.toFixed(2)),
            grossLoss: Number(grossLoss.toFixed(2)),
            profitFactor: profitFactor,
            maxDrawdownPct: Number(maxDrawdownPct.toFixed(1)),
            currency: currency,
            equityCurve: equityCurve,
            trades: closedTrades.reverse()
        };
    }

    window.PipScalperCore = {
        STAGGERED_TP_MULTIPLIERS: STAGGERED_TP_MULTIPLIERS,
        isGoldSymbol: isGoldSymbol,
        inferSymbolMeta: inferSymbolMeta,
        computeEmaSeries: computeEmaSeries,
        computeAtrSeries: computeAtrSeries,
        estimateMarginForBurst: estimateMarginForBurst,
        priceMoveToAccountPnl: priceMoveToAccountPnl,
        computeBackgroundContext: computeBackgroundContext,
        pushTickToBuffer: pushTickToBuffer,
        evaluateTickImpulseSignal: evaluateTickImpulseSignal,
        buildBurstOrderPlan: buildBurstOrderPlan,
        evaluateBreakEvenUpdates: evaluateBreakEvenUpdates,
        runHistoricalBacktest: runHistoricalBacktest
    };
})();
