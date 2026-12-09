/**
 * ============================================================================
 * PIPTRADER AI — SHARED CORE STRATEGY MODULE (src/engine/pipScalperCore.ts)
 * ============================================================================
 * Single source of truth for BOTH live sub-second parallel burst trading and
 * historical broker-synced backtesting:
 *   - Hybrid M5 EMA(9)/EMA(21) + M1 ATR(14) background context (refreshed 10s)
 *   - Fast 500ms rolling 8-tick impulse detector (0.25 * M1_ATR(14) surge)
 *   - Optional Aggressive Both-Ways Scalper mode for high-volatility reversals
 *   - Parallel burst sizing (3..10 orders) with staggered TPs (1.0x, 1.5x, 2.0x,
 *     2.6x, 3.2x... ATR), protective SL (2.0x ATR, min 20 pips Gold),
 *     free-margin safety cap (<= 65%), and maxOpenBasket guard
 *   - Fast Break-Even protection trigger (+0.9x ATR or TP1 hit)
 *   - Full bar-by-bar historical backtester executing the exact same core logic
 * ============================================================================
 */

export interface Candle {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume?: number;
}

export interface TickPoint {
    bid: number;
    ask: number;
    mid: number;
    spread: number;
    timestamp: number;
}

export interface SymbolMeta {
    decimals: number;
    pipSize: number;
    isGold: boolean;
    minSlPips: number;
}

export interface BackgroundContext {
    symbol: string;
    m5Bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    m5Ema9: number;
    m5Ema21: number;
    m1Bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    m1Ema5: number;
    m1Ema13: number;
    m1Atr14: number;
    updatedAt: number;
}

export interface TickImpulseSignal {
    signal: 'BUY' | 'SELL' | 'WAIT';
    reason: string;
    surge: number;
    threshold: number;
    windowTicks: number;
    alignedWithM5: boolean;
    reversalTrigger: boolean;
    m5Bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    m1Bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    m1Atr14: number;
}

export interface BurstOrderSpec {
    index: number;
    symbol: string;
    side: 'BUY' | 'SELL';
    lotSize: number;
    slPrice: number;
    tpPrice: number;
    slPips: number;
    tpPips: number;
    tpMultiplier: number;
    comment: string;
}

export interface BurstOrderPlan {
    ok: boolean;
    skipReason: string;
    symbol: string;
    side: 'BUY' | 'SELL';
    lotSize: number;
    count: number;
    slDistance: number;
    slPrice: number;
    tp1Distance: number;
    requiredMargin: number;
    maxAllowedMargin: number;
    orders: BurstOrderSpec[];
}

export interface OpenPositionRef {
    ticket: string;
    symbol: string;
    side: 'BUY' | 'SELL';
    lot: number;
    entry: number;
    sl: number;
    tp: number;
}

export interface BreakEvenAction {
    ticket: string;
    symbol: string;
    newSl: number;
    tp: number;
    reason: string;
}

export interface BacktestTradeRecord {
    id: number;
    burstId: number;
    symbol: string;
    side: 'BUY' | 'SELL';
    lot: number;
    entry: number;
    exit: number;
    sl: number;
    tp: number;
    pnl: number;
    openTime: number;
    closeTime: number;
    reason: string;
}

export interface BacktestResult {
    symbol: string;
    timeframe: string;
    barsTested: number;
    startingBalance: number;
    endingBalance: number;
    netProfit: number;
    accountGrowthPct: number;
    winRatePct: number;
    totalBurstTrades: number;
    totalBursts: number;
    wins: number;
    losses: number;
    grossProfit: number;
    grossLoss: number;
    profitFactor: number;
    maxDrawdownPct: number;
    currency: string;
    equityCurve: number[];
    trades: BacktestTradeRecord[];
}

export const STAGGERED_TP_MULTIPLIERS: number[] = [1.0, 1.5, 2.0, 2.6, 3.2, 3.8, 4.4, 5.0, 5.6, 6.2];

export const USD_TO_ACCOUNT_FX: Record<string, number> = {
    USD: 1.0,
    GBP: 0.78,
    EUR: 0.92,
    CHF: 0.88,
    AUD: 1.52,
    CAD: 1.38,
    NZD: 1.66,
    JPY: 150.0,
    ZAR: 18.2,
    KES: 129.0
};

export function isGoldSymbol(code: string): boolean {
    const u = String(code || '').toUpperCase();
    return u.includes('XAU') || u.includes('GOLD');
}

export function inferSymbolMeta(symbolCode: string): SymbolMeta {
    const u = String(symbolCode || '').toUpperCase();
    if (isGoldSymbol(u)) {
        return { decimals: 2, pipSize: 0.1, isGold: true, minSlPips: 20 };
    }
    if (u.includes('BTC') || u.includes('ETH') || u.includes('US30') || u.includes('NAS') || u.includes('US100')) {
        return { decimals: 2, pipSize: 1.0, isGold: false, minSlPips: 15 };
    }
    if (u.includes('JPY')) {
        return { decimals: 3, pipSize: 0.01, isGold: false, minSlPips: 10 };
    }
    if (u.includes('XAG') || u.includes('SILVER')) {
        return { decimals: 3, pipSize: 0.01, isGold: false, minSlPips: 15 };
    }
    return { decimals: 5, pipSize: 0.0001, isGold: false, minSlPips: 10 };
}

export function computeEmaSeries(values: number[], period: number): number[] {
    const out: number[] = new Array(values.length);
    if (!values.length) return out;
    const k = 2 / (Math.max(1, period) + 1);
    out[0] = values[0];
    for (let i = 1; i < values.length; i++) {
        out[i] = values[i] * k + out[i - 1] * (1 - k);
    }
    return out;
}

export function computeAtrSeries(candles: Candle[], period: number = 14): number[] {
    const n = candles.length;
    const out: number[] = new Array(n);
    if (!n) return out;
    const p = Math.max(2, period);
    const tr: number[] = new Array(n);
    for (let i = 0; i < n; i++) {
        const c = candles[i];
        const hl = Math.max(0, c.high - c.low);
        if (i === 0) {
            tr[i] = hl;
        } else {
            const prevClose = candles[i - 1].close;
            tr[i] = Math.max(hl, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
        }
    }
    let sum = 0;
    for (let j = 0; j < n; j++) {
        if (j < p) {
            sum += tr[j];
            out[j] = sum / (j + 1);
        } else {
            out[j] = ((out[j - 1] * (p - 1)) + tr[j]) / p;
        }
    }
    return out;
}

export function estimateMarginForBurst(params: {
    symbol: string;
    lotSize: number;
    ordersCount: number;
    quotePrice: number;
    currency?: string;
    leverage?: number;
}): { totalLots: number; requiredMargin: number; leverageUsed: number; currency: string } {
    const symbol = String(params.symbol || 'XAUUSD').trim().toUpperCase();
    const lotSize = Math.max(0.01, Number(params.lotSize || 0.01));
    const ordersCount = Math.max(1, Math.round(Number(params.ordersCount || 1)));
    const totalLots = lotSize * ordersCount;
    const price = Number(params.quotePrice || 0);
    const currency = String(params.currency || 'USD').trim().toUpperCase() || 'USD';

    let notionalUsdPerLot = 100000;
    let defaultLev = 500;
    if (isGoldSymbol(symbol)) {
        notionalUsdPerLot = (price > 100 ? price : 2650) * 100;
        defaultLev = 200;
    } else if (symbol.includes('XAG') || symbol.includes('SILVER')) {
        notionalUsdPerLot = (price > 5 ? price : 30) * 5000;
        defaultLev = 200;
    } else if (symbol.includes('BTC')) {
        notionalUsdPerLot = price > 1000 ? price : 90000;
        defaultLev = 50;
    } else if (symbol.includes('ETH')) {
        notionalUsdPerLot = price > 100 ? price : 3000;
        defaultLev = 50;
    } else if (symbol.includes('US30') || symbol.includes('NAS') || symbol.includes('US100')) {
        notionalUsdPerLot = price > 1000 ? price : 20000;
        defaultLev = 200;
    } else if (symbol.startsWith('GBP')) {
        notionalUsdPerLot = 128000;
        defaultLev = 500;
    } else if (symbol.startsWith('EUR')) {
        notionalUsdPerLot = 108000;
        defaultLev = 500;
    }

    const lev = Math.max(10, Number(params.leverage || defaultLev));
    const fx = USD_TO_ACCOUNT_FX[currency] || 1.0;
    const requiredMargin = (notionalUsdPerLot * totalLots / lev) * fx;
    return {
        totalLots: Number(totalLots.toFixed(2)),
        requiredMargin: Number(requiredMargin.toFixed(2)),
        leverageUsed: lev,
        currency
    };
}

export function priceMoveToAccountPnl(params: {
    symbol: string;
    priceDelta: number;
    lotSize: number;
    quotePrice: number;
    currency?: string;
}): number {
    const symbol = String(params.symbol || 'XAUUSD').toUpperCase();
    const lot = Math.max(0.01, Number(params.lotSize || 0.01));
    const currency = String(params.currency || 'USD').toUpperCase() || 'USD';
    let usdPerUnitPerLot = 100000;
    if (isGoldSymbol(symbol)) usdPerUnitPerLot = 100;
    else if (symbol.includes('XAG') || symbol.includes('SILVER')) usdPerUnitPerLot = 5000;
    else if (symbol.includes('BTC') || symbol.includes('ETH') || symbol.includes('US30') || symbol.includes('NAS') || symbol.includes('US100')) usdPerUnitPerLot = 1;
    else if (symbol.includes('JPY')) usdPerUnitPerLot = 100000 / (params.quotePrice > 20 ? params.quotePrice : 150);

    const fx = USD_TO_ACCOUNT_FX[currency] || 1.0;
    return Number((params.priceDelta * usdPerUnitPerLot * lot * fx).toFixed(2));
}

export function computeBackgroundContext(
    m5Candles: Candle[],
    m1Candles: Candle[],
    symbolCode: string
): BackgroundContext {
    const meta = inferSymbolMeta(symbolCode);
    let m5Bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
    let m5Ema9 = 0;
    let m5Ema21 = 0;

    if (Array.isArray(m5Candles) && m5Candles.length >= 21) {
        const m5Closes = m5Candles.map(c => c.close);
        const e9 = computeEmaSeries(m5Closes, 9);
        const e21 = computeEmaSeries(m5Closes, 21);
        const idx = m5Candles.length >= 2 ? m5Candles.length - 2 : m5Candles.length - 1;
        m5Ema9 = e9[idx];
        m5Ema21 = e21[idx];
        m5Bias = m5Ema9 > m5Ema21 ? 'BULLISH' : (m5Ema9 < m5Ema21 ? 'BEARISH' : 'NEUTRAL');
    }

    let m1Bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
    let m1Ema5 = 0;
    let m1Ema13 = 0;
    let m1Atr14 = 10 * meta.pipSize;

    if (Array.isArray(m1Candles) && m1Candles.length >= 14) {
        const m1Closes = m1Candles.map(c => c.close);
        const e5 = computeEmaSeries(m1Closes, 5);
        const e13 = computeEmaSeries(m1Closes, 13);
        const atr = computeAtrSeries(m1Candles, 14);
        const idx = m1Candles.length >= 2 ? m1Candles.length - 2 : m1Candles.length - 1;
        m1Ema5 = e5[idx];
        m1Ema13 = e13[idx];
        m1Bias = m1Ema5 > m1Ema13 ? 'BULLISH' : (m1Ema5 < m1Ema13 ? 'BEARISH' : 'NEUTRAL');
        if (atr[idx] > 0) m1Atr14 = atr[idx];
    }

    return {
        symbol: symbolCode,
        m5Bias,
        m5Ema9: Number(m5Ema9.toFixed(5)),
        m5Ema21: Number(m5Ema21.toFixed(5)),
        m1Bias,
        m1Ema5: Number(m1Ema5.toFixed(5)),
        m1Ema13: Number(m1Ema13.toFixed(5)),
        m1Atr14: Number(m1Atr14.toFixed(meta.decimals + 1)),
        updatedAt: Date.now()
    };
}

export function pushTickToBuffer(buffer: TickPoint[], quote: { bid?: number; ask?: number; timestamp?: number }, maxLen: number = 8): TickPoint[] {
    const bid = Number(quote?.bid || 0);
    const ask = Number(quote?.ask || 0);
    if (!(bid > 0 || ask > 0)) return buffer.slice(-maxLen);
    const safeBid = bid > 0 ? bid : ask;
    const safeAsk = ask > 0 ? ask : bid;
    const next = buffer.slice(-(maxLen - 1));
    next.push({
        bid: safeBid,
        ask: safeAsk,
        mid: (safeBid + safeAsk) * 0.5,
        spread: Math.abs(safeAsk - safeBid),
        timestamp: Number(quote?.timestamp || Date.now())
    });
    return next;
}

export function evaluateTickImpulseSignal(params: {
    ticks: TickPoint[];
    context: BackgroundContext;
    symbolCode: string;
    tickSensitivity?: number;
    aggressiveBothWays?: boolean;
}): TickImpulseSignal {
    const ticks = Array.isArray(params.ticks) ? params.ticks.slice(-8) : [];
    const ctx = params.context || computeBackgroundContext([], [], params.symbolCode);
    const meta = inferSymbolMeta(params.symbolCode);
    const sensitivity = Math.max(0.1, Math.min(1.0, Number(params.tickSensitivity ?? 0.25)));
    const aggressive = Boolean(params.aggressiveBothWays);
    const atr = ctx.m1Atr14 > 0 ? ctx.m1Atr14 : (10 * meta.pipSize);
    const threshold = Math.max(sensitivity * atr, 2 * meta.pipSize);

    if (ticks.length < 4) {
        return {
            signal: 'WAIT',
            reason: `Warming tick buffer (${ticks.length}/4 ticks)`,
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

    // Evaluate surge across rolling 3, 4, and 5 tick windows; pick strongest clean impulse
    const lastIdx = ticks.length - 1;
    let bestWindow = 3;
    let bestSurge = 0;
    const windows = [3, 4, 5].filter(w => lastIdx - w >= 0);
    for (const w of windows) {
        const delta = ticks[lastIdx].mid - ticks[lastIdx - w].mid;
        if (Math.abs(delta) > Math.abs(bestSurge)) {
            bestSurge = delta;
            bestWindow = w;
        }
    }

    const latestStep = ticks[lastIdx].mid - ticks[lastIdx - 1].mid;
    let alignedSteps = 0;
    for (let i = lastIdx - bestWindow + 1; i <= lastIdx; i++) {
        const step = ticks[i].mid - ticks[i - 1].mid;
        if ((bestSurge > 0 && step >= 0) || (bestSurge < 0 && step <= 0)) alignedSteps++;
    }
    const cleanMomentum = alignedSteps >= Math.ceil(bestWindow * 0.6) &&
        ((bestSurge > 0 && latestStep >= 0) || (bestSurge < 0 && latestStep <= 0));

    if (Math.abs(bestSurge) < threshold || !cleanMomentum) {
        return {
            signal: 'WAIT',
            reason: `Tick delta ${bestSurge.toFixed(meta.decimals)} < ${threshold.toFixed(meta.decimals)} (${Math.round(sensitivity * 100)}% ATR)`,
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

    const dir: 'BUY' | 'SELL' = bestSurge > 0 ? 'BUY' : 'SELL';
    const wantBias = dir === 'BUY' ? 'BULLISH' : 'BEARISH';
    const alignedM5 = ctx.m5Bias === wantBias || ctx.m5Bias === 'NEUTRAL';
    const alignedM1 = ctx.m1Bias === wantBias || ctx.m1Bias === 'NEUTRAL';

    if (alignedM5 && alignedM1) {
        return {
            signal: dir,
            reason: `Tick ${dir} surge ${Math.abs(bestSurge).toFixed(meta.decimals)} (${bestWindow}t) aligned with M5/M1 ${wantBias}`,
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
            reason: `Aggressive Both-Ways ${dir} tick impulse ${Math.abs(bestSurge).toFixed(meta.decimals)} (${bestWindow}t reversal)`,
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
        reason: `${dir} tick surge counter to M5(${ctx.m5Bias})/M1(${ctx.m1Bias}) — enable Aggressive Both-Ways for reversals`,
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

export function buildBurstOrderPlan(params: {
    symbolCode: string;
    side: 'BUY' | 'SELL';
    entryPrice: number;
    m1Atr14: number;
    burstCount: number;
    lotSize: number;
    autoScaleLot?: boolean;
    sessionProfitTarget?: string;
    equity?: number;
    freeMargin: number;
    openCount: number;
    maxOpenBasket?: number;
    currency?: string;
    slPips?: number;
}): BurstOrderPlan {
    const meta = inferSymbolMeta(params.symbolCode);
    const maxOpen = Math.max(3, Math.min(20, Math.round(Number(params.maxOpenBasket || 10))));
    const openCount = Math.max(0, Math.round(Number(params.openCount || 0)));
    const availableSlots = maxOpen - openCount;
    const requestedBurst = Math.max(1, Math.min(10, Math.round(Number(params.burstCount || 5))));
    let count = Math.min(requestedBurst, availableSlots);

    let lot = Math.max(0.01, Number(params.lotSize || 0.01));
    if (params.autoScaleLot && Number(params.equity || 0) > 0) {
        const div = params.sessionProfitTarget === '100' ? 1200 : (params.sessionProfitTarget === '50' ? 1600 : 1800);
        const scaled = Math.floor((Number(params.equity) / div) * 100) / 100;
        lot = Math.max(lot, Math.min(Number((lot * 3).toFixed(2)), Math.max(0.01, scaled)));
    }
    lot = Number(lot.toFixed(2));

    const atr = params.m1Atr14 > 0 ? params.m1Atr14 : (10 * meta.pipSize);
    const minSlDist = Math.max(meta.minSlPips, Number(params.slPips || meta.minSlPips)) * meta.pipSize;
    const slDistance = Number(Math.max(2.0 * atr, minSlDist).toFixed(meta.decimals));
    const slPrice = Number((params.side === 'BUY' ? (params.entryPrice - slDistance) : (params.entryPrice + slDistance)).toFixed(meta.decimals));
    const tp1Distance = Number(Math.max(STAGGERED_TP_MULTIPLIERS[0] * atr, 6 * meta.pipSize).toFixed(meta.decimals));

    if (availableSlots <= 0 || count <= 0) {
        return {
            ok: false,
            skipReason: `Max open basket reached (${openCount}/${maxOpen})`,
            symbol: params.symbolCode,
            side: params.side,
            lotSize: lot,
            count: 0,
            slDistance,
            slPrice,
            tp1Distance,
            requiredMargin: 0,
            maxAllowedMargin: 0,
            orders: []
        };
    }

    const freeMargin = Math.max(0, Number(params.freeMargin || 0));
    const maxAllowedMargin = Number((freeMargin * 0.65).toFixed(2));
    let requiredMargin = 0;

    if (freeMargin > 0) {
        let check = estimateMarginForBurst({
            symbol: params.symbolCode,
            lotSize: lot,
            ordersCount: count,
            quotePrice: params.entryPrice,
            currency: params.currency
        });
        if (check.requiredMargin > maxAllowedMargin) {
            // First try reducing lot down to 0.01
            const fittedLot = Math.floor((lot * (maxAllowedMargin / Math.max(0.01, check.requiredMargin))) * 100) / 100;
            if (fittedLot >= 0.01) {
                lot = Number(fittedLot.toFixed(2));
            } else {
                lot = 0.01;
                // Cap burst count to what free margin can safely open
                while (count > 0) {
                    check = estimateMarginForBurst({
                        symbol: params.symbolCode,
                        lotSize: lot,
                        ordersCount: count,
                        quotePrice: params.entryPrice,
                        currency: params.currency
                    });
                    if (check.requiredMargin <= maxAllowedMargin) break;
                    count--;
                }
            }
        }
        if (count <= 0) {
            return {
                ok: false,
                skipReason: `Insufficient free margin (${freeMargin.toFixed(2)} ${params.currency || 'USD'}) for even 1 order`,
                symbol: params.symbolCode,
                side: params.side,
                lotSize: lot,
                count: 0,
                slDistance,
                slPrice,
                tp1Distance,
                requiredMargin: check.requiredMargin,
                maxAllowedMargin,
                orders: []
            };
        }
        requiredMargin = estimateMarginForBurst({
            symbol: params.symbolCode,
            lotSize: lot,
            ordersCount: count,
            quotePrice: params.entryPrice,
            currency: params.currency
        }).requiredMargin;
    }

    const slPipsVal = Math.max(meta.minSlPips, Math.round(slDistance / meta.pipSize));
    const orders: BurstOrderSpec[] = [];
    for (let i = 0; i < count; i++) {
        const mult = STAGGERED_TP_MULTIPLIERS[i] || (1.0 + i * 0.6);
        const tpDist = Math.max(mult * atr, (6 + i * 3) * meta.pipSize);
        const tpPrice = Number((params.side === 'BUY' ? (params.entryPrice + tpDist) : (params.entryPrice - tpDist)).toFixed(meta.decimals));
        orders.push({
            index: i + 1,
            symbol: params.symbolCode,
            side: params.side,
            lotSize: lot,
            slPrice,
            tpPrice,
            slPips: slPipsVal,
            tpPips: Math.max(6, Math.round(tpDist / meta.pipSize)),
            tpMultiplier: mult,
            comment: `PipScalperAI_P${i + 1}`
        });
    }

    return {
        ok: true,
        skipReason: '',
        symbol: params.symbolCode,
        side: params.side,
        lotSize: lot,
        count,
        slDistance,
        slPrice,
        tp1Distance,
        requiredMargin,
        maxAllowedMargin,
        orders
    };
}

export function evaluateBreakEvenUpdates(params: {
    positions: OpenPositionRef[];
    quote: { bid: number; ask: number };
    atr14: number;
    basketInitialCount?: number;
    symbolCode: string;
    alreadyLockedTickets?: Record<string, boolean>;
}): BreakEvenAction[] {
    const positions = Array.isArray(params.positions) ? params.positions : [];
    const bid = Number(params.quote?.bid || 0);
    const ask = Number(params.quote?.ask || 0);
    if (!positions.length || !(bid > 0 && ask > 0)) return [];

    const meta = inferSymbolMeta(params.symbolCode);
    const atr = params.atr14 > 0 ? params.atr14 : (10 * meta.pipSize);
    const locked = params.alreadyLockedTickets || {};
    const triggerDist = 0.9 * atr;

    const tp1HitByBasketShrink = Boolean(
        params.basketInitialCount &&
        positions.length < params.basketInitialCount &&
        positions.some(p => {
            const cur = p.side === 'BUY' ? bid : ask;
            return p.side === 'BUY' ? cur > p.entry : cur < p.entry;
        })
    );

    const anyReachedTrigger = tp1HitByBasketShrink || positions.some(p => {
        const cur = p.side === 'BUY' ? bid : ask;
        const move = p.side === 'BUY' ? (cur - p.entry) : (p.entry - cur);
        return move >= triggerDist;
    });

    if (!anyReachedTrigger) return [];

    const actions: BreakEvenAction[] = [];
    for (const pos of positions) {
        if (!pos || !pos.ticket || !pos.entry || locked[pos.ticket]) continue;
        const cur = pos.side === 'BUY' ? bid : ask;
        const move = pos.side === 'BUY' ? (cur - pos.entry) : (pos.entry - cur);
        if (move <= 0) continue;
        const beSl = Number(pos.entry.toFixed(meta.decimals));
        const alreadyAtBe = pos.side === 'BUY' ? (pos.sl >= beSl) : (pos.sl > 0 && pos.sl <= beSl);
        if (!alreadyAtBe) {
            actions.push({
                ticket: pos.ticket,
                symbol: pos.symbol,
                newSl: beSl,
                tp: pos.tp,
                reason: tp1HitByBasketShrink ? 'TP1 hit — basket Break-Even lock' : '+0.9x ATR profit — Break-Even lock'
            });
        }
    }
    return actions;
}

export function runHistoricalBacktest(params: {
    candles: Candle[];
    m5Candles?: Candle[];
    symbolCode: string;
    timeframe?: string;
    startingBalance?: number;
    lotSize?: number;
    burstCount?: number;
    maxOpenBasket?: number;
    burstCooldownSec?: number;
    tickSensitivity?: number;
    aggressiveBothWays?: boolean;
    slPips?: number;
    spreadPips?: number;
    currency?: string;
}): BacktestResult {
    const candles = Array.isArray(params.candles) ? params.candles : [];
    const symbolCode = String(params.symbolCode || 'XAUUSD');
    const timeframe = String(params.timeframe || 'M1').toUpperCase();
    const meta = inferSymbolMeta(symbolCode);
    const currency = String(params.currency || 'USD').toUpperCase() || 'USD';
    const startBal = Math.max(10, Number(params.startingBalance || 200));
    const lotSize = Math.max(0.01, Number(params.lotSize || 0.01));
    const burstCount = Math.max(1, Math.min(10, Math.round(Number(params.burstCount || 5))));
    const maxOpenBasket = Math.max(3, Math.min(20, Math.round(Number(params.maxOpenBasket || 10))));
    const cooldownMs = Math.max(2, Number(params.burstCooldownSec ?? 5)) * 1000;
    const tickSensitivity = Number(params.tickSensitivity ?? 0.25);
    const aggressiveBothWays = Boolean(params.aggressiveBothWays);
    const spreadDist = Math.max(0.5, Number(params.spreadPips ?? (meta.isGold ? 2.5 : 1.5))) * meta.pipSize;

    const m5Source = Array.isArray(params.m5Candles) && params.m5Candles.length >= 21
        ? params.m5Candles
        : candles;

    let balance = startBal;
    let peakEquity = startBal;
    let maxDrawdownPct = 0;
    let tradeSeq = 0;
    let burstSeq = 0;
    let lastBurstTime = 0;
    let tickBuffer: TickPoint[] = [];

    interface SimPos extends OpenPositionRef {
        burstId: number;
        openTime: number;
        beLocked: boolean;
    }

    let openPositions: SimPos[] = [];
    let basketInitialCount = 0;
    const closedTrades: BacktestTradeRecord[] = [];
    const equityCurve: number[] = [Number(startBal.toFixed(2))];

    const warmup = Math.min(22, Math.max(14, Math.floor(candles.length * 0.15)));

    for (let i = warmup; i < candles.length; i++) {
        const bar = candles[i];
        const m1Slice = candles.slice(Math.max(0, i - 60), i + 1);
        const m5Slice = m5Source === candles
            ? m1Slice
            : m5Source.filter(c => c.time <= bar.time).slice(-40);
        const ctx = computeBackgroundContext(m5Slice.length >= 21 ? m5Slice : m1Slice, m1Slice, symbolCode);

        // Synthesize realistic 4-point intra-bar micro-tick path from broker OHLC
        const bullBar = bar.close >= bar.open;
        const path = bullBar
            ? [bar.open, bar.low, (bar.open + bar.high) * 0.5, bar.high, bar.close]
            : [bar.open, bar.high, (bar.open + bar.low) * 0.5, bar.low, bar.close];
        const stepMs = timeframe === 'M5' ? 60000 : 12000;

        for (let pIdx = 0; pIdx < path.length; pIdx++) {
            const mid = path[pIdx];
            const bid = mid - spreadDist * 0.5;
            const ask = mid + spreadDist * 0.5;
            const ts = bar.time + pIdx * stepMs;
            tickBuffer = pushTickToBuffer(tickBuffer, { bid, ask, timestamp: ts }, 8);

            // 1. Check SL / TP fills on open positions
            const stillOpen: SimPos[] = [];
            for (const pos of openPositions) {
                const exitMark = pos.side === 'BUY' ? bid : ask;
                let closed = false;
                let closePx = exitMark;
                let closeReason = '';

                if (pos.side === 'BUY') {
                    if (exitMark <= pos.sl) {
                        closed = true;
                        closePx = pos.sl;
                        closeReason = pos.beLocked ? 'Break-Even' : 'Stop-Loss';
                    } else if (exitMark >= pos.tp) {
                        closed = true;
                        closePx = pos.tp;
                        closeReason = 'Take-Profit';
                    }
                } else {
                    if (exitMark >= pos.sl) {
                        closed = true;
                        closePx = pos.sl;
                        closeReason = pos.beLocked ? 'Break-Even' : 'Stop-Loss';
                    } else if (exitMark <= pos.tp) {
                        closed = true;
                        closePx = pos.tp;
                        closeReason = 'Take-Profit';
                    }
                }

                if (closed) {
                    const priceDelta = pos.side === 'BUY' ? (closePx - pos.entry) : (pos.entry - closePx);
                    const pnl = priceMoveToAccountPnl({
                        symbol: symbolCode,
                        priceDelta,
                        lotSize: pos.lot,
                        quotePrice: closePx,
                        currency
                    });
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
                        pnl,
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

            // 2. Evaluate trailing Break-Even (+0.9x ATR or TP1 hit)
            if (openPositions.length > 0) {
                const lockedMap: Record<string, boolean> = {};
                openPositions.forEach(p => { if (p.beLocked) lockedMap[p.ticket] = true; });
                const beUpdates = evaluateBreakEvenUpdates({
                    positions: openPositions,
                    quote: { bid, ask },
                    atr14: ctx.m1Atr14,
                    basketInitialCount,
                    symbolCode,
                    alreadyLockedTickets: lockedMap
                });
                beUpdates.forEach(u => {
                    const target = openPositions.find(p => p.ticket === u.ticket);
                    if (target) {
                        target.sl = u.newSl;
                        target.beLocked = true;
                    }
                });
            }

            // 3. Evaluate fast tick impulse & fire parallel burst if slots & cooldown allow
            if (openPositions.length < maxOpenBasket && (ts - lastBurstTime) >= cooldownMs && balance > 0) {
                const evalRes = evaluateTickImpulseSignal({
                    ticks: tickBuffer,
                    context: ctx,
                    symbolCode,
                    tickSensitivity,
                    aggressiveBothWays
                });
                if (evalRes.signal === 'BUY' || evalRes.signal === 'SELL') {
                    const entryPrice = evalRes.signal === 'BUY' ? ask : bid;
                    const usedMargin = openPositions.reduce((sum, p) => sum + estimateMarginForBurst({
                        symbol: symbolCode,
                        lotSize: p.lot,
                        ordersCount: 1,
                        quotePrice: p.entry,
                        currency
                    }).requiredMargin, 0);
                    const floating = openPositions.reduce((sum, p) => {
                        const mk = p.side === 'BUY' ? bid : ask;
                        return sum + priceMoveToAccountPnl({
                            symbol: symbolCode,
                            priceDelta: p.side === 'BUY' ? (mk - p.entry) : (p.entry - mk),
                            lotSize: p.lot,
                            quotePrice: mk,
                            currency
                        });
                    }, 0);
                    const freeMargin = Math.max(0, (balance + floating) - usedMargin);

                    const plan = buildBurstOrderPlan({
                        symbolCode,
                        side: evalRes.signal,
                        entryPrice,
                        m1Atr14: ctx.m1Atr14,
                        burstCount,
                        lotSize,
                        equity: balance + floating,
                        freeMargin,
                        openCount: openPositions.length,
                        maxOpenBasket,
                        currency,
                        slPips: params.slPips
                    });

                    if (plan.ok && plan.orders.length > 0) {
                        burstSeq++;
                        lastBurstTime = ts;
                        plan.orders.forEach(o => {
                            openPositions.push({
                                ticket: `SIM-${burstSeq}-${o.index}`,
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

        // Mark-to-market equity at bar close for equity curve & max drawdown
        const lastClose = bar.close;
        const unrealized = openPositions.reduce((sum, p) => {
            const delta = p.side === 'BUY' ? (lastClose - p.entry) : (p.entry - lastClose);
            return sum + priceMoveToAccountPnl({ symbol: symbolCode, priceDelta: delta, lotSize: p.lot, quotePrice: lastClose, currency });
        }, 0);
        const eq = Number(Math.max(0, balance + unrealized).toFixed(2));
        equityCurve.push(eq);
        if (eq > peakEquity) peakEquity = eq;
        if (peakEquity > 0) {
            const dd = Math.min(100, ((peakEquity - eq) / peakEquity) * 100);
            if (dd > maxDrawdownPct) maxDrawdownPct = dd;
        }
    }

    // Close any remaining positions at final candle close
    if (candles.length && openPositions.length) {
        const endBar = candles[candles.length - 1];
        openPositions.forEach(pos => {
            const delta = pos.side === 'BUY' ? (endBar.close - pos.entry) : (pos.entry - endBar.close);
            const pnl = priceMoveToAccountPnl({ symbol: symbolCode, priceDelta: delta, lotSize: pos.lot, quotePrice: endBar.close, currency });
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
                pnl,
                openTime: pos.openTime,
                closeTime: endBar.time,
                reason: 'End of Window'
            });
        });
        equityCurve[equityCurve.length - 1] = balance;
    }

    let wins = 0;
    let losses = 0;
    let grossProfit = 0;
    let grossLoss = 0;
    closedTrades.forEach(t => {
        if (t.pnl >= 0) {
            wins++;
            grossProfit += t.pnl;
        } else {
            losses++;
            grossLoss += Math.abs(t.pnl);
        }
    });

    const totalBurstTrades = closedTrades.length;
    const netProfit = Number((balance - startBal).toFixed(2));
    const accountGrowthPct = Number((((balance - startBal) / startBal) * 100).toFixed(1));
    const winRatePct = totalBurstTrades > 0 ? Number(((wins / totalBurstTrades) * 100).toFixed(1)) : 0;
    const profitFactor = grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : (grossProfit > 0 ? 99.9 : 0);

    return {
        symbol: symbolCode,
        timeframe,
        barsTested: candles.length,
        startingBalance: Number(startBal.toFixed(2)),
        endingBalance: Number(balance.toFixed(2)),
        netProfit,
        accountGrowthPct,
        winRatePct,
        totalBurstTrades,
        totalBursts: burstSeq,
        wins,
        losses,
        grossProfit: Number(grossProfit.toFixed(2)),
        grossLoss: Number(grossLoss.toFixed(2)),
        profitFactor,
        maxDrawdownPct: Number(maxDrawdownPct.toFixed(1)),
        currency,
        equityCurve,
        trades: closedTrades.reverse()
    };
}
