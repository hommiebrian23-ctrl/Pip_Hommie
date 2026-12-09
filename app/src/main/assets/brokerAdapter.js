/**
 * ============================================================================
 * PIPTRADER AI — TICKERALL PROXY BROKER ADAPTER (brokerAdapter.js)
 * ============================================================================
 * Connects to the TickerAll API via the Cloudflare Worker proxy:
 *   Base URL: https://tickerall-proxy.hommiebrian23.workers.dev
 *   Auth:     Injected server-side by the Cloudflare Worker (no frontend key)
 *
 * Endpoints:
 *   - Account Info & Open Positions: GET  /v1/accounts/{accountId}
 *   - Dedicated Positions Feed:      GET  /v1/accounts/{accountId}/positions
 *   - Place Market Order:            POST /v1/accounts/{accountId}/orders
 *       Headers: Content-Type: application/json, Idempotency-Key: <UUID>
 *   - Close / Modify Position:       DELETE/PATCH /v1/accounts/{accountId}/positions/{id}
 *   - Symbols / Quotes / Candles:    GET  /v1/accounts/{accountId}/symbols|quotes|candles
 *
 * Preserves the inbuilt trading strategy (`evaluateRobotSignalFromCandles`)
 * and `window.PipTraderBrokerAdapter` facade untouched.
 * ============================================================================
 */
(function initBrokerAdapter() {
    'use strict';

    var TICKERALL_BASE_URL = 'https://tickerall-proxy.hommiebrian23.workers.dev';
    var DEFAULT_ACCOUNT_ID = 'cmxfws57gaq2gtl01nofw8gk3';

    // Native Android HTTPS bridge promise map (avoids browser CORS issues inside APK)
    var pendingHttp = {};
    var httpSeq = 0;

    window.__onAndroidHttpResult = function (requestId, status, headersJson, bodyText, errorMsg) {
        var entry = pendingHttp[requestId];
        if (!entry) return;
        delete pendingHttp[requestId];
        if (errorMsg) {
            entry.reject(new Error(errorMsg));
            return;
        }
        var parsedHeaders = {};
        try {
            var raw = JSON.parse(headersJson || '{}');
            Object.keys(raw).forEach(function (k) {
                parsedHeaders[k.toLowerCase()] = raw[k];
            });
        } catch (_) {}
        entry.resolve({
            ok: status >= 200 && status < 300,
            status: status,
            headers: parsedHeaders,
            text: bodyText || ''
        });
    };

    function generateIdempotencyKey() {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return crypto.randomUUID();
        }
        var bytes = new Uint8Array(16);
        if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
            crypto.getRandomValues(bytes);
        } else {
            for (var i = 0; i < 16; i++) {
                bytes[i] = Math.floor(Math.random() * 256);
            }
        }
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        var hex = [];
        for (var j = 0; j < 16; j++) {
            hex.push((bytes[j] + 0x100).toString(16).slice(1));
        }
        return (
            hex[0] + hex[1] + hex[2] + hex[3] + '-' +
            hex[4] + hex[5] + '-' +
            hex[6] + hex[7] + '-' +
            hex[8] + hex[9] + '-' +
            hex[10] + hex[11] + hex[12] + hex[13] + hex[14] + hex[15]
        );
    }

    function httpRequest(method, url, headers, bodyObj) {
        var bodyStr = bodyObj != null ? JSON.stringify(bodyObj) : '';
        var hdrs = headers || {};

        if (window.AndroidAiBridge && typeof window.AndroidAiBridge.httpRequest === 'function') {
            return new Promise(function (resolve, reject) {
                var id = 'http_' + (++httpSeq);
                pendingHttp[id] = { resolve: resolve, reject: reject };
                window.AndroidAiBridge.httpRequest(id, method, url, JSON.stringify(hdrs), bodyStr);
            });
        }

        var fetchOpts = { method: method, headers: hdrs };
        if (bodyStr && method !== 'GET' && method !== 'HEAD') {
            fetchOpts.body = bodyStr;
        }
        return fetch(url, fetchOpts).then(function (res) {
            var outHeaders = {};
            res.headers.forEach(function (v, k) {
                outHeaders[k.toLowerCase()] = v;
            });
            return res.text().then(function (txt) {
                return { ok: res.ok, status: res.status, headers: outHeaders, text: txt };
            });
        });
    }

    function parseJsonSafe(txt) {
        try {
            return JSON.parse(txt);
        } catch (_) {
            return null;
        }
    }

    function pickField(obj, keys) {
        if (!obj || typeof obj !== 'object') return undefined;
        for (var i = 0; i < keys.length; i++) {
            if (obj[keys[i]] !== undefined && obj[keys[i]] !== null) {
                return obj[keys[i]];
            }
        }
        return undefined;
    }

    // Canonical symbol normalizer (handles XAUUSD, XAUUSD.m, XAUUSDm, GBPJPY.m, BTCUSD.m, EURUSD.m, GOLD, etc.)
    function canonicalizeSymbol(code, displayName) {
        var baseRaw = String(code || '').split('(')[0].trim().toUpperCase().replace(/^FRX|^CRY|^WLDAU/g, '');
        // Strip dotted/underscore broker suffixes like .m, .pro, .raw, .ecn, _SB
        var stripped = baseRaw.replace(/[._-](?:M|PRO|RAW|ECN|STD|CENT|MICRO|SB|I|C|Z|X)$/i, '');
        var cleaned = stripped.replace(/[^A-Z0-9]/g, '');
        // Also strip trailing lowercase/uppercase broker suffix 'M' or 'C' on 7-char FX/Metal/Crypto roots (e.g. XAUUSDM -> XAUUSD)
        if (/^[A-Z]{6}[MC]$/.test(cleaned)) {
            cleaned = cleaned.slice(0, 6);
        }
        var nameUpper = String(displayName || '').toUpperCase();
        if (cleaned.indexOf('XAU') !== -1 || nameUpper.indexOf('GOLD') !== -1) return 'XAUUSD';
        if (cleaned.indexOf('XAG') !== -1 || nameUpper.indexOf('SILVER') !== -1) return 'XAGUSD';
        if (cleaned.indexOf('EURUSD') !== -1) return 'EURUSD';
        if (cleaned.indexOf('GBPJPY') !== -1) return 'GBPJPY';
        if (cleaned.indexOf('GBPUSD') !== -1) return 'GBPUSD';
        if (cleaned.indexOf('USDJPY') !== -1) return 'USDJPY';
        if (cleaned.indexOf('EURJPY') !== -1) return 'EURJPY';
        if (cleaned.indexOf('AUDUSD') !== -1) return 'AUDUSD';
        if (cleaned.indexOf('USDCAD') !== -1) return 'USDCAD';
        if (cleaned.indexOf('USDCHF') !== -1) return 'USDCHF';
        if (cleaned.indexOf('BTC') !== -1 || nameUpper.indexOf('BITCOIN') !== -1) return 'BTCUSD';
        if (cleaned.indexOf('ETH') !== -1 || nameUpper.indexOf('ETHEREUM') !== -1) return 'ETHUSD';
        if (cleaned.indexOf('US30') !== -1 || nameUpper.indexOf('WALL STREET') !== -1 || nameUpper.indexOf('DOW') !== -1) return 'US30';
        if (cleaned.indexOf('NAS100') !== -1 || cleaned.indexOf('US100') !== -1 || cleaned.indexOf('USTEC') !== -1) return 'NAS100';
        if (cleaned === 'R75' || cleaned === '1HZ75V' || nameUpper.indexOf('VOLATILITY 75') !== -1) return 'V75';
        return cleaned.slice(0, 12) || String(code || '').toUpperCase();
    }

    function inferCategory(code, displayName, rawMarket) {
        var m = String(rawMarket || '').toLowerCase();
        var s = (String(code || '') + ' ' + String(displayName || '')).toUpperCase();
        if (s.indexOf('XAU') !== -1 || s.indexOf('XAG') !== -1 || s.indexOf('GOLD') !== -1 || s.indexOf('SILVER') !== -1 || m.indexOf('commod') !== -1 || m.indexOf('metal') !== -1) {
            return 'Metals';
        }
        if (s.indexOf('BTC') !== -1 || s.indexOf('ETH') !== -1 || m.indexOf('crypto') !== -1) {
            return 'Crypto';
        }
        if (s.indexOf('US30') !== -1 || s.indexOf('NAS') !== -1 || s.indexOf('US100') !== -1 || s.indexOf('SPX') !== -1 || s.indexOf('R_') !== -1 || s.indexOf('VOLATILITY') !== -1 || m.indexOf('ind') !== -1 || m.indexOf('synth') !== -1) {
            return 'Indices';
        }
        return 'Forex';
    }

    function isGoldSymbol(code) {
        var u = String(code || '').toUpperCase();
        return u.indexOf('XAU') !== -1 || u.indexOf('GOLD') !== -1;
    }

    function inferDecimalsAndPip(code, bid) {
        var u = String(code || '').toUpperCase();
        if (isGoldSymbol(u)) return { decimals: 2, pipSize: 0.1 };
        if (u.indexOf('BTC') !== -1 || u.indexOf('ETH') !== -1 || u.indexOf('US30') !== -1 || u.indexOf('NAS') !== -1 || u.indexOf('R_') !== -1 || u.indexOf('OIL') !== -1 || u.indexOf('WTI') !== -1 || u.indexOf('BRENT') !== -1) {
            return { decimals: 2, pipSize: 1.0 };
        }
        if (u.indexOf('JPY') !== -1) return { decimals: 3, pipSize: 0.01 };
        if (u.indexOf('XAG') !== -1 || u.indexOf('SILVER') !== -1) return { decimals: 3, pipSize: 0.01 };
        return { decimals: 5, pipSize: 0.0001 };
    }

    function normalizeCandles(rawList) {
        if (!Array.isArray(rawList)) return [];
        var out = [];
        for (var i = 0; i < rawList.length; i++) {
            var c = rawList[i];
            if (!c) continue;
            var o = Number(pickField(c, ['open', 'Open', 'o']) != null ? pickField(c, ['open', 'Open', 'o']) : (c.mid && c.mid.o));
            var h = Number(pickField(c, ['high', 'High', 'h']) != null ? pickField(c, ['high', 'High', 'h']) : (c.mid && c.mid.h));
            var l = Number(pickField(c, ['low', 'Low', 'l']) != null ? pickField(c, ['low', 'Low', 'l']) : (c.mid && c.mid.l));
            var cl = Number(pickField(c, ['close', 'Close', 'c']) != null ? pickField(c, ['close', 'Close', 'c']) : (c.mid && c.mid.c));
            if (!isFinite(o) || !isFinite(h) || !isFinite(l) || !isFinite(cl) || cl <= 0) continue;
            var rawTime = pickField(c, ['time', 'Time', 'timestamp', 'Timestamp', 'epoch', 't']);
            var ts = 0;
            if (typeof rawTime === 'number') {
                ts = rawTime < 1e12 ? rawTime * 1000 : rawTime;
            } else if (typeof rawTime === 'string' && rawTime) {
                var parsed = Date.parse(rawTime);
                ts = isNaN(parsed) ? Number(rawTime) * (Number(rawTime) < 1e12 ? 1000 : 1) : parsed;
            }
            out.push({
                time: ts || Date.now(),
                open: o,
                high: Math.max(h, o, cl),
                low: Math.min(l, o, cl),
                close: cl,
                volume: Number(pickField(c, ['volume', 'Volume', 'tick_volume', 'tickVolume', 'v']) || 0)
            });
        }
        out.sort(function (a, b) { return a.time - b.time; });
        return out;
    }

    // =========================================================================
    // TRADING ROBOT SIGNAL ENGINE (PRESERVED UNTOUCHED)
    // =========================================================================
    function computeEmaSeries(values, period) {
        var out = new Array(values.length);
        if (!values.length) return out;
        var k = 2 / (period + 1);
        out[0] = values[0];
        for (var i = 1; i < values.length; i++) {
            out[i] = values[i] * k + out[i - 1] * (1 - k);
        }
        return out;
    }

    function computeRsiSeries(values, period) {
        var out = new Array(values.length);
        for (var z = 0; z < values.length; z++) out[z] = 50;
        if (values.length <= period) return out;
        var gains = 0;
        var losses = 0;
        for (var i = 1; i <= period; i++) {
            var diff = values[i] - values[i - 1];
            if (diff >= 0) gains += diff;
            else losses -= diff;
        }
        var avgGain = gains / period;
        var avgLoss = losses / period;
        out[period] = avgLoss === 0 ? 100 : (100 - (100 / (1 + avgGain / avgLoss)));
        for (var j = period + 1; j < values.length; j++) {
            var d = values[j] - values[j - 1];
            var g = d > 0 ? d : 0;
            var l = d < 0 ? -d : 0;
            avgGain = ((avgGain * (period - 1)) + g) / period;
            avgLoss = ((avgLoss * (period - 1)) + l) / period;
            out[j] = avgLoss === 0 ? 100 : (100 - (100 / (1 + avgGain / avgLoss)));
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
            } else if (j === p) {
                var prevAvg = out[p - 1];
                out[j] = ((prevAvg * (p - 1)) + tr[j]) / p;
            } else {
                out[j] = ((out[j - 1] * (p - 1)) + tr[j]) / p;
            }
        }
        return out;
    }

    // Dynamic Account-Aware Lot Sizing:
    // Computes lot size from live balance/equity and SL distance so each trade risks at most
    // riskPct (default 1.5% = 0.015) of equity, floored to broker minLot (0.01).
    // Example: £200 balance + $3.00 Gold SL -> 1.5% = £3.00 max risk; 0.01 lot Gold @ $3.00 = $3.00 (~£2.34) -> 0.01 lot.
    function calculateRiskAdjustedLot(params) {
        var opts = params || {};
        var symbol = String(opts.symbol || 'XAUUSD').trim().toUpperCase();
        var balance = Number(opts.balance || 0);
        var equity = Number(opts.equity || 0);
        var accountBase = (isFinite(equity) && equity > 0)
            ? equity
            : ((isFinite(balance) && balance > 0) ? balance : 0);
        var slDistance = Math.abs(Number(opts.slDistance || 0));
        var quotePrice = Number(opts.quotePrice || 0);
        var currency = String(opts.currency || 'USD').trim().toUpperCase() || 'USD';
        var riskPct = Number(opts.riskPct);
        if (!isFinite(riskPct) || riskPct <= 0 || riskPct > 0.25) riskPct = 0.015;
        var minLot = Math.max(0.01, Number(opts.minLot || 0.01));
        var lotStep = Math.max(0.01, Number(opts.lotStep || 0.01));
        var maxLotCap = Number(opts.maxLot || 50);

        if (accountBase <= 0 || !isFinite(slDistance) || slDistance <= 0) {
            return {
                lot: minLot,
                riskAmount: accountBase > 0 ? Number((accountBase * riskPct).toFixed(2)) : 0,
                estimatedLossAtSl: 0,
                riskPct: riskPct,
                currency: currency
            };
        }

        // USD value per 1.0 price unit move on 1.00 standard lot
        var usdPerPriceUnitPerLot = 100000;
        if (isGoldSymbol(symbol)) {
            usdPerPriceUnitPerLot = 100; // 100 oz per 1.0 lot -> $1 move = $100
        } else if (symbol.indexOf('XAG') !== -1 || symbol.indexOf('SILVER') !== -1) {
            usdPerPriceUnitPerLot = 5000;
        } else if (symbol.indexOf('BTC') !== -1 || symbol.indexOf('ETH') !== -1) {
            usdPerPriceUnitPerLot = 1;
        } else if (symbol.indexOf('US30') !== -1 || symbol.indexOf('NAS') !== -1 || symbol.indexOf('US100') !== -1 || symbol.indexOf('SPX') !== -1 || symbol.indexOf('USTEC') !== -1) {
            usdPerPriceUnitPerLot = 1;
        } else if (symbol.indexOf('JPY') !== -1) {
            var jpyRate = (isFinite(quotePrice) && quotePrice > 20) ? quotePrice : 150;
            usdPerPriceUnitPerLot = 100000 / jpyRate;
        } else {
            usdPerPriceUnitPerLot = 100000;
        }

        // Approximate USD -> account currency conversion factor
        var usdToAccountFx = {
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
        var fx = usdToAccountFx[currency] || 1.0;
        var lossPerOneLotInAcctCurr = slDistance * usdPerPriceUnitPerLot * fx;
        var maxRiskInAcctCurr = accountBase * riskPct;

        var rawLot = lossPerOneLotInAcctCurr > 0 ? (maxRiskInAcctCurr / lossPerOneLotInAcctCurr) : minLot;
        // Floor down to lotStep so we NEVER exceed the 1.5% risk budget (except clamping at broker minLot)
        var stepped = Math.floor((rawLot + 1e-9) / lotStep) * lotStep;
        var finalLot = Math.max(minLot, Math.min(maxLotCap, Number(stepped.toFixed(2))));
        var estLoss = Number((finalLot * lossPerOneLotInAcctCurr).toFixed(2));

        return {
            lot: finalLot,
            riskAmount: Number(maxRiskInAcctCurr.toFixed(2)),
            estimatedLossAtSl: estLoss,
            riskPct: riskPct,
            currency: currency
        };
    }

    function evaluateRobotSignalFromCandles(candles) {
        if (!Array.isArray(candles) || candles.length < 24) {
            return {
                signal: 'WAIT',
                reason: 'Need at least 24 OHLCV candles (received ' + (candles ? candles.length : 0) + ')',
                emaFast: null,
                emaSlow: null,
                rsi14: null,
                lastClose: candles && candles.length ? candles[candles.length - 1].close : null
            };
        }

        var closes = candles.map(function (c) { return c.close; });
        var emaFast = computeEmaSeries(closes, 8);
        var emaSlow = computeEmaSeries(closes, 21);
        var rsi14 = computeRsiSeries(closes, 14);

        var idx = candles.length - 2; // latest completed bar
        var prev = candles[idx];
        var prev2 = candles[idx - 1];

        var ef = emaFast[idx];
        var es = emaSlow[idx];
        var rsi = rsi14[idx];

        var bullTrend = ef > es;
        var bearTrend = ef < es;
        var bullImpulse = prev.close > prev.open && rsi >= 52 && rsi <= 74;
        var bearImpulse = prev.close < prev.open && rsi <= 48 && rsi >= 26;
        var bullBreak = prev.close > prev2.high;
        var bearBreak = prev.close < prev2.low;

        var signal = 'WAIT';
        var reason = 'No breakout confirmation';
        if (bullTrend && bullImpulse && bullBreak) {
            signal = 'BUY';
            reason = 'EMA8 > EMA21 + bullish impulse + high breakout';
        } else if (bearTrend && bearImpulse && bearBreak) {
            signal = 'SELL';
            reason = 'EMA8 < EMA21 + bearish impulse + low breakout';
        } else if (bullTrend) {
            reason = 'Bullish trend (EMA8 > EMA21), waiting for impulse/breakout';
        } else if (bearTrend) {
            reason = 'Bearish trend (EMA8 < EMA21), waiting for impulse/breakout';
        }

        return {
            signal: signal,
            reason: reason,
            emaFast: Number(ef.toFixed(5)),
            emaSlow: Number(es.toFixed(5)),
            rsi14: Number(rsi.toFixed(1)),
            lastClose: prev.close
        };
    }

    // Rebuilt Dual-Direction Multi-Timeframe Trend + Pullback Scalping Engine (M15 + M5 + M1):
    // - M15 & M5 Higher-Timeframe Trend Alignment: EMA(20) vs EMA(50)
    // - Chop / Flat Market Filter: |EMA20 - EMA50| must be >= 0.5 * ATR(14) on BOTH M15 and M5
    // - BUY: M15 & M5 both bullish AND M1 RSI(14) pulled back into 35-48 before closing bullish (close > open) above M1 EMA(9)
    // - SELL: M15 & M5 both bearish AND M1 RSI(14) rallied into 52-65 before closing bearish (close < open) below M1 EMA(9)
    // - ATR-based SL/TP: SL = Math.max(2.5 * M1_ATR(14), 25 * pipSize) (>= $2.50 on XAUUSD), TP = 1.8 * SL (1:1.8 R:R)
    function evaluateMultiTimeframeScalpSignal(m1Candles, m5Candles, m15Candles, symbolCode) {
        var m1List = Array.isArray(m1Candles) ? m1Candles : [];
        var m5List = Array.isArray(m5Candles) ? m5Candles : [];
        var m15List = Array.isArray(m15Candles) ? m15Candles : [];
        var sym = String(symbolCode || 'XAUUSD');
        var meta = inferDecimalsAndPip(sym, m1List.length ? m1List[m1List.length - 1].close : 0);
        var pipSize = meta.pipSize;

        function makeWait(reason, extra) {
            return Object.assign({
                signal: 'WAIT',
                m15Bias: 'NEUTRAL',
                m5Bias: 'NEUTRAL',
                triggerType: 'NONE',
                chopFiltered: false,
                reason: reason,
                m15Ema20: null,
                m15Ema50: null,
                m15Atr: null,
                m5Ema20: null,
                m5Ema50: null,
                m5Atr: null,
                m1Ema9: null,
                m1Rsi: null,
                m1Atr: null,
                slDistance: Number((25 * pipSize).toFixed(meta.decimals)),
                tpDistance: Number((45 * pipSize).toFixed(meta.decimals)),
                lastM1Close: m1List.length ? m1List[m1List.length - 1].close : null,
                lastM1Time: m1List.length ? m1List[m1List.length - 1].time : 0
            }, extra || {});
        }

        if (m15List.length < 22) {
            return makeWait('Waiting for M15 candles (received ' + m15List.length + ', need >= 22)');
        }
        if (m5List.length < 22) {
            return makeWait('Waiting for M5 candles (received ' + m5List.length + ', need >= 22)');
        }
        if (m1List.length < 18) {
            return makeWait('Waiting for M1 candles (received ' + m1List.length + ', need >= 18)');
        }

        // M15 Trend & ATR(14)
        var m15Closes = m15List.map(function (c) { return c.close; });
        var m15Ema20Series = computeEmaSeries(m15Closes, 20);
        var m15Ema50Series = computeEmaSeries(m15Closes, 50);
        var m15AtrSeries = computeAtrSeries(m15List, 14);
        var m15Idx = m15List.length >= 2 ? m15List.length - 2 : m15List.length - 1;
        var m15Ema20 = m15Ema20Series[m15Idx];
        var m15Ema50 = m15Ema50Series[m15Idx];
        var m15Atr = m15AtrSeries[m15Idx] || 0;
        var m15Spread = Math.abs(m15Ema20 - m15Ema50);
        var m15Chop = m15Atr > 0 && m15Spread < 0.5 * m15Atr;
        var m15Bias = m15Chop ? 'CHOP' : (m15Ema20 > m15Ema50 ? 'BULLISH' : (m15Ema20 < m15Ema50 ? 'BEARISH' : 'NEUTRAL'));

        // M5 Trend & ATR(14)
        var m5Closes = m5List.map(function (c) { return c.close; });
        var m5Ema20Series = computeEmaSeries(m5Closes, 20);
        var m5Ema50Series = computeEmaSeries(m5Closes, 50);
        var m5AtrSeries = computeAtrSeries(m5List, 14);
        var m5Idx = m5List.length >= 2 ? m5List.length - 2 : m5List.length - 1;
        var m5Ema20 = m5Ema20Series[m5Idx];
        var m5Ema50 = m5Ema50Series[m5Idx];
        var m5Atr = m5AtrSeries[m5Idx] || 0;
        var m5Spread = Math.abs(m5Ema20 - m5Ema50);
        var m5Chop = m5Atr > 0 && m5Spread < 0.5 * m5Atr;
        var m5Bias = m5Chop ? 'CHOP' : (m5Ema20 > m5Ema50 ? 'BULLISH' : (m5Ema20 < m5Ema50 ? 'BEARISH' : 'NEUTRAL'));

        // M1 Indicators: EMA(9), RSI(14), ATR(14)
        var m1Closes = m1List.map(function (c) { return c.close; });
        var m1Ema9Series = computeEmaSeries(m1Closes, 9);
        var m1RsiSeries = computeRsiSeries(m1Closes, 14);
        var m1AtrSeries = computeAtrSeries(m1List, 14);
        var idx = m1List.length - 2; // latest completed M1 candle
        var c = m1List[idx];
        var m1Ema9 = m1Ema9Series[idx];
        var m1Rsi = m1RsiSeries[idx];
        var m1Atr = m1AtrSeries[idx] || 0;

        // Check RSI pullback/rally across the latest closed bar or the prior 2 pullback bars
        var recentRsis = [m1Rsi];
        if (idx - 1 >= 0) recentRsis.push(m1RsiSeries[idx - 1]);
        if (idx - 2 >= 0) recentRsis.push(m1RsiSeries[idx - 2]);

        var hadBullPullbackRsi = recentRsis.some(function (r) { return r >= 35 && r <= 48; });
        var hadBearRallyRsi = recentRsis.some(function (r) { return r >= 52 && r <= 65; });

        // ATR-based SL/TP with minimum 25 * pipSize ($2.50 on XAUUSD) and 1:1.8 R:R
        var minSlDist = 25 * pipSize;
        var slDistance = Math.max(2.5 * m1Atr, minSlDist);
        var tpDistance = 1.8 * slDistance;

        var baseMetrics = {
            m15Bias: m15Bias,
            m5Bias: m5Bias,
            m15Ema20: Number(m15Ema20.toFixed(5)),
            m15Ema50: Number(m15Ema50.toFixed(5)),
            m15Atr: Number(m15Atr.toFixed(5)),
            m5Ema20: Number(m5Ema20.toFixed(5)),
            m5Ema50: Number(m5Ema50.toFixed(5)),
            m5Atr: Number(m5Atr.toFixed(5)),
            m1Ema9: Number(m1Ema9.toFixed(5)),
            m1Rsi: Number(m1Rsi.toFixed(1)),
            m1Atr: Number(m1Atr.toFixed(5)),
            slDistance: Number(slDistance.toFixed(meta.decimals)),
            tpDistance: Number(tpDistance.toFixed(meta.decimals)),
            lastM1Close: c.close,
            lastM1Time: c.time
        };

        // Chop / Flat Market Filter
        if (m15Chop || m5Chop) {
            return makeWait(
                'Chop/Flat filter active (|EMA20-EMA50| < 0.5*ATR14 on ' + (m15Chop && m5Chop ? 'M15 & M5' : (m15Chop ? 'M15' : 'M5')) + ') — skipping whipsaw market',
                Object.assign({}, baseMetrics, { chopFiltered: true })
            );
        }

        // Higher-timeframe alignment check
        if (m15Bias !== m5Bias || (m15Bias !== 'BULLISH' && m15Bias !== 'BEARISH')) {
            return makeWait(
                'HTF misalignment (M15 ' + m15Bias + ' vs M5 ' + m5Bias + ') — waiting for M15+M5 trend confluence',
                baseMetrics
            );
        }

        var signal = 'WAIT';
        var triggerType = 'NONE';
        var reason = '';

        if (m15Bias === 'BULLISH' && m5Bias === 'BULLISH') {
            var bullishCloseAboveEma9 = c.close > c.open && c.close > m1Ema9;
            if (hadBullPullbackRsi && bullishCloseAboveEma9) {
                signal = 'BUY';
                triggerType = 'MTF_TREND_RSI_PULLBACK_BUY';
                reason = 'M15+M5 Bullish + M1 RSI(' + m1Rsi.toFixed(1) + ') pullback (35-48) + bullish close > EMA9';
            } else if (!hadBullPullbackRsi) {
                reason = 'M15+M5 Bullish, waiting for M1 RSI(14) pullback into 35-48 (now ' + m1Rsi.toFixed(1) + ')';
            } else {
                reason = 'M15+M5 Bullish & RSI pullback armed, waiting for bullish M1 close > EMA9';
            }
        } else if (m15Bias === 'BEARISH' && m5Bias === 'BEARISH') {
            var bearishCloseBelowEma9 = c.close < c.open && c.close < m1Ema9;
            if (hadBearRallyRsi && bearishCloseBelowEma9) {
                signal = 'SELL';
                triggerType = 'MTF_TREND_RSI_PULLBACK_SELL';
                reason = 'M15+M5 Bearish + M1 RSI(' + m1Rsi.toFixed(1) + ') rally (52-65) + bearish close < EMA9';
            } else if (!hadBearRallyRsi) {
                reason = 'M15+M5 Bearish, waiting for M1 RSI(14) rally into 52-65 (now ' + m1Rsi.toFixed(1) + ')';
            } else {
                reason = 'M15+M5 Bearish & RSI rally armed, waiting for bearish M1 close < EMA9';
            }
        }

        return Object.assign({}, baseMetrics, {
            signal: signal,
            triggerType: triggerType,
            chopFiltered: false,
            reason: reason
        });
    }

    // Fast Multi-Trade Burst Scalper Signal (M5 Trend + M1 Momentum Impulse):
    // - M5 Trend: EMA(9) vs EMA(21)
    // - M1 Momentum: EMA(5) crossing EMA(13) + RSI(7) (> 56 BUY, < 44 SELL)
    //   + candle range (high - low) >= 0.55 * M1_ATR(14)
    // - Staggered TPs: [1.2x, 1.8x, 2.4x, 3.0x, 3.6x] ATR(14)
    // - Protective SL: Math.max(2.0 * M1_ATR(14), gold ? 20 * pipSize : 10 * pipSize)
    function evaluateFastBurstSignal(m1Candles, m5Candles, symbolCode) {
        var m1List = Array.isArray(m1Candles) ? m1Candles : [];
        var m5List = Array.isArray(m5Candles) ? m5Candles : [];
        var sym = String(symbolCode || 'XAUUSD');
        var gold = isGoldSymbol(sym);
        var meta = inferDecimalsAndPip(sym, m1List.length ? m1List[m1List.length - 1].close : 0);
        var pipSize = meta.pipSize;
        var minSlDist = (gold ? 20 : 10) * pipSize;

        function makeWait(reason, extra) {
            return Object.assign({
                signal: 'WAIT',
                m5Trend: 'NEUTRAL',
                reason: reason,
                m5Ema9: null,
                m5Ema21: null,
                m1Ema5: null,
                m1Ema13: null,
                m1Rsi7: null,
                m1Atr14: null,
                candleRange: null,
                slDistance: Number(minSlDist.toFixed(meta.decimals)),
                tpDistances: [1.2, 1.8, 2.4, 3.0, 3.6].map(function (m) {
                    return Number((m * 10 * pipSize).toFixed(meta.decimals));
                }),
                lastM1Close: m1List.length ? m1List[m1List.length - 1].close : null,
                lastM1Time: m1List.length ? m1List[m1List.length - 1].time : 0
            }, extra || {});
        }

        if (m5List.length < 23) {
            return makeWait('Waiting for M5 candles (received ' + m5List.length + ', need >= 23)');
        }
        if (m1List.length < 18) {
            return makeWait('Waiting for M1 candles (received ' + m1List.length + ', need >= 18)');
        }

        // M5 Trend: EMA(9) vs EMA(21)
        var m5Closes = m5List.map(function (c) { return c.close; });
        var m5Ema9Series = computeEmaSeries(m5Closes, 9);
        var m5Ema21Series = computeEmaSeries(m5Closes, 21);
        var m5Idx = m5List.length >= 2 ? m5List.length - 2 : m5List.length - 1;
        var m5Ema9 = m5Ema9Series[m5Idx];
        var m5Ema21 = m5Ema21Series[m5Idx];
        var m5Trend = m5Ema9 > m5Ema21 ? 'BULLISH' : (m5Ema9 < m5Ema21 ? 'BEARISH' : 'NEUTRAL');

        // M1 Fast Momentum: EMA(5) crossing EMA(13) + RSI(7) + ATR(14) range filter
        var m1Closes = m1List.map(function (c) { return c.close; });
        var m1Ema5Series = computeEmaSeries(m1Closes, 5);
        var m1Ema13Series = computeEmaSeries(m1Closes, 13);
        var m1Rsi7Series = computeRsiSeries(m1Closes, 7);
        var m1Atr14Series = computeAtrSeries(m1List, 14);

        var idx = m1List.length - 2; // latest closed M1 bar
        var c = m1List[idx];
        var m1Ema5 = m1Ema5Series[idx];
        var m1Ema13 = m1Ema13Series[idx];
        var prevEma5 = m1Ema5Series[idx - 1];
        var prevEma13 = m1Ema13Series[idx - 1];
        var prev2Ema5 = idx >= 2 ? m1Ema5Series[idx - 2] : prevEma5;
        var prev2Ema13 = idx >= 2 ? m1Ema13Series[idx - 2] : prevEma13;
        var m1Rsi7 = m1Rsi7Series[idx];
        var m1Atr14 = m1Atr14Series[idx] || 0;
        var candleRange = Math.max(0, c.high - c.low);
        var rangeOk = m1Atr14 > 0 ? (candleRange >= 0.55 * m1Atr14) : true;

        var bullCross = (m1Ema5 > m1Ema13) && (prevEma5 <= prevEma13 || (prevEma5 > prevEma13 && prev2Ema5 <= prev2Ema13));
        var bearCross = (m1Ema5 < m1Ema13) && (prevEma5 >= prevEma13 || (prevEma5 < prevEma13 && prev2Ema5 >= prev2Ema13));

        var effAtr = m1Atr14 > 0 ? m1Atr14 : (10 * pipSize);
        var slDistance = Math.max(2.0 * effAtr, minSlDist);
        var tpMultipliers = [1.2, 1.8, 2.4, 3.0, 3.6];
        var tpDistances = tpMultipliers.map(function (mult) {
            return Number(Math.max(mult * effAtr, mult * 6 * pipSize).toFixed(meta.decimals));
        });

        var metrics = {
            m5Trend: m5Trend,
            m5Ema9: Number(m5Ema9.toFixed(5)),
            m5Ema21: Number(m5Ema21.toFixed(5)),
            m1Ema5: Number(m1Ema5.toFixed(5)),
            m1Ema13: Number(m1Ema13.toFixed(5)),
            m1Rsi7: Number(m1Rsi7.toFixed(1)),
            m1Atr14: Number(m1Atr14.toFixed(5)),
            candleRange: Number(candleRange.toFixed(meta.decimals)),
            slDistance: Number(slDistance.toFixed(meta.decimals)),
            tpDistances: tpDistances,
            lastM1Close: c.close,
            lastM1Time: c.time
        };

        var signal = 'WAIT';
        var reason = '';
        if (m5Trend === 'BULLISH') {
            if (bullCross && m1Rsi7 > 56 && rangeOk) {
                signal = 'BUY';
                reason = 'M5 EMA9>21 + M1 EMA5x13 bull cross + RSI7(' + m1Rsi7.toFixed(1) + ')>56 + range>=0.55*ATR';
            } else if (!bullCross) {
                reason = 'M5 Bullish — waiting for M1 EMA(5) bullish cross above EMA(13)';
            } else if (m1Rsi7 <= 56) {
                reason = 'M5 Bullish & M1 cross — RSI(7) ' + m1Rsi7.toFixed(1) + ' <= 56';
            } else {
                reason = 'M5 Bullish & M1 cross — candle range < 0.55 * ATR(14)';
            }
        } else if (m5Trend === 'BEARISH') {
            if (bearCross && m1Rsi7 < 44 && rangeOk) {
                signal = 'SELL';
                reason = 'M5 EMA9<21 + M1 EMA5x13 bear cross + RSI7(' + m1Rsi7.toFixed(1) + ')<44 + range>=0.55*ATR';
            } else if (!bearCross) {
                reason = 'M5 Bearish — waiting for M1 EMA(5) bearish cross below EMA(13)';
            } else if (m1Rsi7 >= 44) {
                reason = 'M5 Bearish & M1 cross — RSI(7) ' + m1Rsi7.toFixed(1) + ' >= 44';
            } else {
                reason = 'M5 Bearish & M1 cross — candle range < 0.55 * ATR(14)';
            }
        } else {
            reason = 'M5 EMA(9) == EMA(21) neutral trend';
        }

        return Object.assign({}, metrics, {
            signal: signal,
            reason: reason
        });
    }

    // Estimate conservative margin required for a burst basket (lotSize * ordersCount)
    // in the account's native currency so basket margin never exceeds 65% of freeMargin.
    function estimateRequiredMargin(params) {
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
        var usdToAcct = {
            USD: 1.0, GBP: 0.78, EUR: 0.92, CHF: 0.88,
            AUD: 1.52, CAD: 1.38, NZD: 1.66, JPY: 150.0, ZAR: 18.2, KES: 129.0
        };
        var fx = usdToAcct[currency] || 1.0;
        var requiredMargin = (notionalUsdPerLot * totalLots / lev) * fx;
        return {
            totalLots: Number(totalLots.toFixed(2)),
            requiredMargin: Number(requiredMargin.toFixed(2)),
            leverageUsed: lev,
            currency: currency
        };
    }

    // =========================================================================
    // TICKERALL CLOUDFLARE WORKER PROXY PROVIDER (ACTIVE PROVIDER)
    // =========================================================================
    function getBaseUrl() {
        var cfg = window.PipTraderConfig;
        var raw = (cfg && typeof cfg.getTickerAllBaseUrl === 'function' && cfg.getTickerAllBaseUrl()) || TICKERALL_BASE_URL;
        return String(raw).trim().replace(/\/+$/, '');
    }

    function joinProxyUrl(path) {
        var cleanBase = getBaseUrl();
        var cleanPath = '/' + String(path || '').trim().replace(/^\/+/, '');
        return cleanBase + cleanPath;
    }

    function extractErrorInfo(res) {
        var rawText = String((res && res.text) || '').trim();
        var parsed = parseJsonSafe(rawText);
        var code = '';
        var detail = '';
        if (parsed && typeof parsed === 'object') {
            var errObj = (parsed.error && typeof parsed.error === 'object') ? parsed.error : parsed;
            code = String(pickField(errObj, ['code', 'errorCode', 'type']) || pickField(parsed, ['code', 'errorCode']) || '').trim();
            var rawDetail = pickField(errObj, ['message', 'detail', 'description', 'reason']) || pickField(parsed, ['message', 'detail', 'error']);
            if (typeof rawDetail === 'string') {
                detail = rawDetail.trim();
            } else if (rawDetail != null) {
                try { detail = JSON.stringify(rawDetail); } catch (_) {}
            }
        }
        if (!detail && rawText) {
            if (/^<!doctype html|^<html/i.test(rawText)) {
                var titleMatch = rawText.match(/<title[^>]*>([^<]+)<\/title>/i);
                detail = titleMatch ? titleMatch[1].trim() : 'HTML error page returned by proxy';
            } else {
                detail = rawText.length > 260 ? rawText.slice(0, 260) + '...' : rawText;
            }
        }
        return { code: code, detail: detail, rawText: rawText };
    }

    function createClassifiedError(code, label, detail, httpStatus) {
        var msg = detail ? (label + ' — ' + detail) : label;
        var err = new Error(msg);
        err.bridgeErrorCode = code;
        err.bridgeErrorLabel = label;
        err.httpStatus = httpStatus || 0;
        return err;
    }

    function classifyHttpFailure(endpointLabel, res) {
        var status = Number((res && res.status) || 0);
        var info = extractErrorInfo(res);
        var combinedUpper = (info.code + ' ' + info.detail + ' ' + info.rawText).toUpperCase();

        if (status === 409 || combinedUpper.indexOf('BROKER_ACCOUNT_NOT_HOT') !== -1) {
            return createClassifiedError(
                'BROKER_ACCOUNT_NOT_HOT',
                'Broker Account Not Hot (HTTP 409)',
                info.detail || 'BROKER_ACCOUNT_NOT_HOT: Your MT5 broker session is not active/hot in TickerAll. Warm up or reconnect the account in TickerAll and retry.',
                409
            );
        }
        if (combinedUpper.indexOf('BROKER_REJECTED') !== -1 || combinedUpper.indexOf('INVALID_STOPS') !== -1 || combinedUpper.indexOf('TRADE_RETCODE') !== -1) {
            return createClassifiedError(
                'BROKER_REJECTED',
                'BROKER_REJECTED (HTTP ' + status + ')',
                info.detail || info.rawText || 'Order rejected by MT5 broker.',
                status
            );
        }
        if (status === 401 || status === 403) {
            return createClassifiedError(
                'PROXY_AUTH_ERROR',
                'Proxy Authorization Failed (HTTP ' + status + ')',
                info.detail || 'Verify the Authorization Bearer secret configured in your Cloudflare Worker proxy.',
                status
            );
        }
        if (status === 404) {
            return createClassifiedError(
                'ACCOUNT_NOT_FOUND',
                'Account Not Found (HTTP 404)',
                info.detail || 'Verify your TickerAll Account ID in App Settings.',
                404
            );
        }
        return createClassifiedError(
            'TICKERALL_HTTP_ERROR',
            endpointLabel + ' failed (HTTP ' + status + ')',
            info.detail || 'Unexpected response from TickerAll proxy.',
            status
        );
    }

    function classifyNetworkFailure(err) {
        if (err && err.bridgeErrorCode) return err;
        var raw = (err && err.message) ? String(err.message) : String(err || 'Network error');
        var lower = raw.toLowerCase();
        var isNetOrCors = lower.indexOf('failed to fetch') !== -1 ||
            lower.indexOf('network') !== -1 ||
            lower.indexOf('resolve host') !== -1 ||
            lower.indexOf('connection refused') !== -1 ||
            lower.indexOf('failed to connect') !== -1 ||
            lower.indexOf('timed out') !== -1 ||
            lower.indexOf('timeout') !== -1 ||
            lower.indexOf('ssl') !== -1 ||
            lower.indexOf('cors') !== -1 ||
            lower.indexOf('load failed') !== -1;
        if (isNetOrCors) {
            return createClassifiedError(
                'NETWORK_CORS_ERROR',
                'Network / Proxy Unreachable',
                'Could not reach ' + getBaseUrl() + ' (' + raw + '). Check internet access or Cloudflare Worker status.',
                0
            );
        }
        return err instanceof Error ? err : new Error(raw);
    }

    function normalizePositionItem(p) {
        if (!p || typeof p !== 'object') return null;
        var ticket = pickField(p, ['id', 'positionId', 'ticket', 'orderId', 'dealId', 'Ticket', 'Id']);
        if (ticket == null || String(ticket).trim() === '') return null;
        var rawSide = pickField(p, ['side', 'Side', 'type', 'Type', 'direction', 'Direction', 'operation']);
        var isSell = rawSide === 1 || String(rawSide || '').toUpperCase().indexOf('SELL') !== -1 || String(rawSide || '').toUpperCase() === 'SHORT';
        var volume = Number(pickField(p, ['volume', 'lots', 'lotSize', 'quantity', 'size', 'Volume', 'Lots']) || 0.01);
        var entry = Number(pickField(p, ['openPrice', 'entryPrice', 'priceOpen', 'averagePrice', 'open_price', 'price', 'OpenPrice']) || 0);
        var sl = Number(pickField(p, ['stopLoss', 'sl', 'stop_loss', 'StopLoss', 'SL']) || 0);
        var tp = Number(pickField(p, ['takeProfit', 'tp', 'take_profit', 'TakeProfit', 'TP']) || 0);
        var pnl = Number(pickField(p, ['unrealizedPnl', 'profit', 'pnl', 'floatingProfit', 'netProfit', 'Profit']) || 0);
        return {
            ticket: String(ticket),
            symbol: String(pickField(p, ['symbol', 'Symbol', 'instrument', 'pair']) || ''),
            side: isSell ? 'SELL' : 'BUY',
            lot: isFinite(volume) && volume > 0 ? volume : 0.01,
            entry: isFinite(entry) ? entry : 0,
            sl: isFinite(sl) ? sl : 0,
            tp: isFinite(tp) ? tp : 0,
            pnl: isFinite(pnl) ? pnl : 0
        };
    }

    function normalizePositionsList(raw) {
        if (!raw) return [];
        var list = Array.isArray(raw)
            ? raw
            : (raw.positions || raw.openPositions || raw.open_positions || raw.orders || raw.data || (raw.account && (raw.account.positions || raw.account.openPositions)) || []);
        if (!Array.isArray(list)) return [];
        return list.map(normalizePositionItem).filter(Boolean);
    }

    function getCurrencySymbol(currencyCode) {
        var code = String(currencyCode || 'USD').trim().toUpperCase();
        var map = {
            USD: '$',
            GBP: '£',
            EUR: '€',
            JPY: '¥',
            CNY: '¥',
            CHF: 'CHF ',
            AUD: 'A$',
            CAD: 'C$',
            NZD: 'NZ$',
            ZAR: 'R',
            KES: 'KSh ',
            NGN: '₦',
            INR: '₹',
            HKD: 'HK$',
            SGD: 'S$'
        };
        return map[code] || (code ? code + ' ' : '$');
    }

    function pickDefined() {
        for (var i = 0; i < arguments.length; i++) {
            var v = arguments[i];
            if (v !== undefined && v !== null && v !== '') return v;
        }
        return undefined;
    }

    function parseAccountResponse(rawData, accountId, requestedMode) {
        var root = rawData && typeof rawData === 'object' ? rawData : {};
        var info = (root.account && typeof root.account === 'object')
            ? root.account
            : ((root.data && typeof root.data === 'object' && !Array.isArray(root.data)) ? root.data : root);
        if (info && typeof info === 'object' && info.account && typeof info.account === 'object') {
            info = info.account;
        }
        var metrics = (info.metrics && typeof info.metrics === 'object')
            ? info.metrics
            : ((info.summary && typeof info.summary === 'object') ? info.summary : null);

        var rawBalance = pickDefined(
            pickField(info, ['balance', 'Balance']),
            metrics ? pickField(metrics, ['balance', 'Balance']) : undefined,
            pickField(root, ['balance', 'Balance'])
        );
        var rawEquity = pickDefined(
            pickField(info, ['equity', 'Equity']),
            metrics ? pickField(metrics, ['equity', 'Equity']) : undefined,
            pickField(root, ['equity', 'Equity'])
        );
        var rawMargin = pickDefined(
            pickField(info, ['margin', 'usedMargin', 'Margin']),
            metrics ? pickField(metrics, ['margin', 'usedMargin', 'Margin']) : undefined,
            pickField(root, ['margin', 'usedMargin', 'Margin'])
        );
        var rawFreeMargin = pickDefined(
            pickField(info, ['freeMargin', 'marginFree', 'free_margin', 'FreeMargin']),
            metrics ? pickField(metrics, ['freeMargin', 'marginFree', 'free_margin', 'FreeMargin']) : undefined,
            pickField(root, ['freeMargin', 'marginFree', 'free_margin', 'FreeMargin'])
        );
        var rawProfit = pickDefined(
            pickField(info, ['unrealizedPnl', 'profit', 'floatingPnl', 'pnl', 'Profit']),
            metrics ? pickField(metrics, ['unrealizedPnl', 'profit', 'floatingPnl', 'pnl', 'Profit']) : undefined,
            pickField(root, ['unrealizedPnl', 'profit', 'floatingPnl', 'pnl', 'Profit'])
        );

        var balance = rawBalance !== undefined ? Number(rawBalance) : NaN;
        var equity = rawEquity !== undefined ? Number(rawEquity) : NaN;
        var margin = rawMargin !== undefined ? Number(rawMargin) : NaN;
        var freeMargin = rawFreeMargin !== undefined ? Number(rawFreeMargin) : NaN;
        var unrealizedPnl = rawProfit !== undefined ? Number(rawProfit) : NaN;

        var safeBalance = isFinite(balance) ? balance : 0;
        var safeEquity = isFinite(equity) ? equity : safeBalance;
        var safeMargin = isFinite(margin) ? margin : 0;
        var safeFreeMargin = isFinite(freeMargin) ? freeMargin : Math.max(0, safeEquity - safeMargin);

        var positions = normalizePositionsList(
            pickField(info, ['positions', 'openPositions', 'open_positions']) ||
            pickField(root, ['positions', 'openPositions', 'open_positions']) ||
            []
        );

        var safePnl = isFinite(unrealizedPnl)
            ? unrealizedPnl
            : (positions.length
                ? positions.reduce(function (sum, p) { return sum + (Number(p.pnl) || 0); }, 0)
                : Number((safeEquity - safeBalance).toFixed(2)));

        var serverName = String(
            pickField(info, ['server', 'brokerServer', 'broker', 'brokerName', 'name', 'platform']) ||
            pickField(root, ['server', 'broker']) ||
            (String(accountId) === DEFAULT_ACCOUNT_ID ? 'JustMarkets-Demo' : 'TickerAll MT5')
        );
        var rawLoginField = pickDefined(
            pickField(info, ['login', 'accountNumber', 'mt5Login', 'externalAccountId', 'brokerAccountNumber', 'number']),
            pickField(root, ['login', 'accountNumber', 'mt5Login'])
        );
        var loginVal = rawLoginField != null && String(rawLoginField).trim() !== ''
            ? String(rawLoginField).trim()
            : (String(accountId) === DEFAULT_ACCOUNT_ID ? '6868' : String(accountId));
        var maskedLogin = '****' + (loginVal.length >= 4 ? loginVal.slice(-4) : loginVal);
        var displayLabel = serverName + ' (' + maskedLogin + ')';

        var rawCurrency = pickDefined(
            pickField(info, ['currency', 'Currency']),
            metrics ? pickField(metrics, ['currency', 'Currency']) : undefined,
            pickField(root, ['currency', 'Currency'])
        );
        var currency = String(rawCurrency || 'USD').trim().toUpperCase() || 'USD';
        var accountTypeRaw = String(pickField(info, ['accountType', 'environment', 'tradeMode', 'mode']) || '').toUpperCase();
        var isDemo = accountTypeRaw.indexOf('DEMO') !== -1 || serverName.toUpperCase().indexOf('DEMO') !== -1;
        var mode = requestedMode || (isDemo ? 'Demo' : (accountTypeRaw.indexOf('LIVE') !== -1 || accountTypeRaw.indexOf('REAL') !== -1 ? 'Live' : 'Demo'));

        return {
            brokerName: 'TickerAll Cloud MT5',
            server: serverName,
            login: loginVal,
            maskedLogin: maskedLogin,
            displayLabel: displayLabel,
            accountId: String(accountId),
            mode: mode,
            balance: safeBalance,
            equity: safeEquity,
            margin: safeMargin,
            freeMargin: safeFreeMargin,
            unrealizedPnl: safePnl,
            currency: currency,
            currencySymbol: getCurrencySymbol(currency),
            status: String(pickField(info, ['status', 'connectionStatus', 'state']) || 'CONNECTED'),
            proxyUrl: getBaseUrl(),
            positions: positions
        };
    }

    function defaultFallbackSymbols() {
        var defaults = [
            { code: 'XAUUSD', displayName: 'Gold / US Dollar', category: 'Metals' },
            { code: 'BTCUSD', displayName: 'Bitcoin / US Dollar', category: 'Crypto' },
            { code: 'EURUSD', displayName: 'Euro / US Dollar', category: 'Forex' },
            { code: 'GBPJPY', displayName: 'British Pound / Japanese Yen', category: 'Forex' }
        ];
        return defaults.map(function (d) {
            var meta = inferDecimalsAndPip(d.code, 0);
            return {
                code: d.code,
                displayName: d.displayName,
                category: d.category,
                canonicalKey: canonicalizeSymbol(d.code, d.displayName),
                minLot: 0.01,
                lotStep: 0.01,
                decimals: meta.decimals,
                pipSize: meta.pipSize,
                bid: 0,
                ask: 0,
                spread: 0
            };
        });
    }

    function createTickerAllProxyProvider() {
        var currentAccountId = '';
        var pollTimer = null;
        var lastAccountPositions = [];

        function resolveAccountId(cfg) {
            var appCfg = window.PipTraderConfig;
            var rawId = (cfg && cfg.accountId !== undefined && String(cfg.accountId).trim() !== '')
                ? cfg.accountId
                : (currentAccountId || (appCfg && typeof appCfg.getTickerAllAccountId === 'function' && appCfg.getTickerAllAccountId()) || '');
            var cleanId = String(rawId || '').trim();
            if (!cleanId || /[/?#\s]/.test(cleanId)) {
                throw createClassifiedError(
                    'ACCOUNT_NOT_FOUND',
                    'MT5 Login Required',
                    'Sign in with your MT5 broker credentials or click Load Demo Preset.',
                    0
                );
            }
            return cleanId;
        }

        function proxyGet(path) {
            return httpRequest('GET', joinProxyUrl(path), {
                'Accept': 'application/json'
            }, null).catch(function (err) {
                throw classifyNetworkFailure(err);
            });
        }

        function proxyMutate(method, path, bodyObj) {
            var headers = {
                'Content-Type': 'application/json',
                'Accept': 'application/json',
                'Idempotency-Key': generateIdempotencyKey()
            };
            return httpRequest(method, joinProxyUrl(path), headers, bodyObj).catch(function (err) {
                throw classifyNetworkFailure(err);
            });
        }

        return {
            checkHealth: function (cfg) {
                var accId;
                try {
                    accId = resolveAccountId(cfg);
                } catch (e) {
                    return Promise.reject(e);
                }
                var startedAt = Date.now();
                var path = '/v1/accounts/' + encodeURIComponent(accId);
                return proxyGet(path).then(function (res) {
                    if (!res.ok) {
                        throw classifyHttpFailure('GET ' + path, res);
                    }
                    var data = parseJsonSafe(res.text);
                    if (!data || typeof data !== 'object') {
                        throw createClassifiedError(
                            'TICKERALL_HTTP_ERROR',
                            'Invalid Account Response',
                            'TickerAll proxy returned HTTP 200 but body was not valid JSON.',
                            res.status
                        );
                    }
                    var parsed = parseAccountResponse(data, accId, cfg && cfg.mode);
                    lastAccountPositions = parsed.positions || [];
                    return {
                        ok: true,
                        status: res.status,
                        latencyMs: Date.now() - startedAt,
                        account: parsed
                    };
                });
            },

            connect: function (cfg) {
                var self = this;
                var accId;
                try {
                    accId = resolveAccountId(cfg);
                } catch (e) {
                    return Promise.reject(e);
                }
                currentAccountId = accId;
                return self.checkHealth({ accountId: accId, mode: cfg && cfg.mode }).then(function (health) {
                    return Object.assign({}, health.account, { latencyMs: health.latencyMs });
                });
            },

            restoreSession: function (saved) {
                return this.connect(saved || {});
            },

            disconnect: function () {
                if (pollTimer) clearInterval(pollTimer);
                pollTimer = null;
                lastAccountPositions = [];
            },

            getAvailableSymbols: function (overrideCfg) {
                var accId;
                try {
                    accId = resolveAccountId(overrideCfg);
                } catch (e) {
                    return Promise.reject(e);
                }
                var path = '/v1/accounts/' + encodeURIComponent(accId) + '/symbols';
                return proxyGet(path).then(function (res) {
                    if (!res.ok) {
                        if (res.status === 409) {
                            throw classifyHttpFailure('GET ' + path, res);
                        }
                        return defaultFallbackSymbols();
                    }
                    var data = parseJsonSafe(res.text);
                    var rawList = Array.isArray(data)
                        ? data
                        : ((data && (data.symbols || data.instruments || data.data)) || []);
                    if (!Array.isArray(rawList) || !rawList.length) {
                        return defaultFallbackSymbols();
                    }
                    var parsedList = rawList.map(function (s) {
                        var isStr = typeof s === 'string';
                        var code = isStr ? s.trim() : String(pickField(s, ['symbol', 'name', 'code', 'id']) || '').trim();
                        if (!code) return null;
                        var display = isStr ? code : String(pickField(s, ['description', 'displayName', 'name', 'symbol']) || code);
                        var bid = isStr ? 0 : Number(pickField(s, ['bid', 'Bid']) || 0);
                        var ask = isStr ? 0 : Number(pickField(s, ['ask', 'Ask']) || bid);
                        var meta = inferDecimalsAndPip(code, bid);
                        var digitsVal = !isStr && pickField(s, ['digits', 'decimals']) != null ? Number(pickField(s, ['digits', 'decimals'])) : meta.decimals;
                        var minLot = !isStr && Number(pickField(s, ['minVolume', 'volumeMin', 'minLot', 'min_lot']) || 0) || 0.01;
                        var lotStep = !isStr && Number(pickField(s, ['volumeStep', 'lotStep', 'lot_step']) || 0) || minLot;
                        return {
                            code: code,
                            displayName: display,
                            category: inferCategory(code, display, !isStr ? pickField(s, ['category', 'path', 'assetClass']) : ''),
                            canonicalKey: canonicalizeSymbol(code, display),
                            minLot: minLot,
                            lotStep: lotStep,
                            decimals: digitsVal,
                            pipSize: meta.pipSize,
                            bid: bid,
                            ask: ask,
                            spread: bid > 0 && ask > 0 ? Number(Math.abs(ask - bid).toFixed(digitsVal)) : 0
                        };
                    }).filter(Boolean);
                    return parsedList.length ? parsedList : defaultFallbackSymbols();
                }).catch(function (err) {
                    if (err && err.bridgeErrorCode === 'BROKER_ACCOUNT_NOT_HOT') throw err;
                    return defaultFallbackSymbols();
                });
            },

            getTick: function (symbolCode, overrideCfg) {
                var accId;
                try {
                    accId = resolveAccountId(overrideCfg);
                } catch (e) {
                    return Promise.reject(e);
                }
                var sym = String(symbolCode || '').trim();
                var primaryPath = '/v1/accounts/' + encodeURIComponent(accId) + '/symbols/' + encodeURIComponent(sym) + '/quote';
                var fallbackPath1 = '/v1/accounts/' + encodeURIComponent(accId) + '/quotes/' + encodeURIComponent(sym);
                var fallbackPath2 = '/v1/accounts/' + encodeURIComponent(accId) + '/quotes?symbol=' + encodeURIComponent(sym);

                function parseTickBody(res) {
                    var data = parseJsonSafe(res.text) || {};
                    var q = Array.isArray(data)
                        ? (data[0] || {})
                        : (data.quote || data.tick || data.data || data);
                    if (Array.isArray(q)) q = q[0] || {};
                    var bid = Number(pickField(q, ['bid', 'Bid', 'price', 'last']) || 0);
                    var ask = Number(pickField(q, ['ask', 'Ask']) || bid);
                    var meta = inferDecimalsAndPip(sym, bid);
                    var spread = pickField(q, ['spread', 'Spread']) != null
                        ? Number(pickField(q, ['spread', 'Spread']))
                        : Number(Math.abs(ask - bid).toFixed(meta.decimals));
                    var rawTs = pickField(q, ['timestamp', 'time', 'updatedAt']) || Date.now();
                    var ts = Date.now();
                    if (typeof rawTs === 'number') {
                        ts = rawTs < 1e12 ? rawTs * 1000 : rawTs;
                    } else if (typeof rawTs === 'string') {
                        var parsedTs = Date.parse(rawTs);
                        if (!isNaN(parsedTs)) ts = parsedTs;
                    }
                    return {
                        symbol: String(pickField(q, ['symbol', 'Symbol']) || sym),
                        bid: bid,
                        ask: ask,
                        spread: spread,
                        decimals: meta.decimals,
                        pipSize: meta.pipSize,
                        timestamp: ts
                    };
                }

                return proxyGet(primaryPath).then(function (res) {
                    if (res.ok) return parseTickBody(res);
                    if (res.status === 404 || res.status === 405) {
                        return proxyGet(fallbackPath1).then(function (res2) {
                            if (res2.ok) return parseTickBody(res2);
                            if (res2.status === 404 || res2.status === 405) {
                                return proxyGet(fallbackPath2).then(function (res3) {
                                    if (!res3.ok) {
                                        throw classifyHttpFailure('GET ' + fallbackPath2, res3);
                                    }
                                    return parseTickBody(res3);
                                });
                            }
                            throw classifyHttpFailure('GET ' + fallbackPath1, res2);
                        });
                    }
                    throw classifyHttpFailure('GET ' + primaryPath, res);
                });
            },

            subscribeTicks: function (symbolCode, onTick) {
                if (pollTimer) clearInterval(pollTimer);
                var self = this;
                function fetchOnce() {
                    self.getTick(symbolCode)
                        .then(function (tick) {
                            if (tick && tick.bid > 0) {
                                onTick(tick);
                            }
                        })
                        .catch(function () {});
                }
                fetchOnce();
                pollTimer = setInterval(fetchOnce, 2500);
                return Promise.resolve();
            },

            unsubscribeTicks: function () {
                if (pollTimer) clearInterval(pollTimer);
                pollTimer = null;
            },

            getRates: function (symbolCode, timeframe, count, overrideCfg) {
                var accId;
                try {
                    accId = resolveAccountId(overrideCfg);
                } catch (e) {
                    return Promise.reject(e);
                }
                var sym = String(symbolCode || '').trim();
                var tf = String(timeframe || 'M1').trim().toUpperCase();
                var cnt = Math.max(24, Math.min(1000, Number(count || 200)));
                var primaryPath = '/v1/accounts/' + encodeURIComponent(accId) + '/candles?symbol=' +
                    encodeURIComponent(sym) + '&timeframe=' + encodeURIComponent(tf) + '&limit=' + encodeURIComponent(String(cnt));
                var fallbackPath = '/v1/accounts/' + encodeURIComponent(accId) + '/symbols/' +
                    encodeURIComponent(sym) + '/candles?timeframe=' + encodeURIComponent(tf) + '&limit=' + encodeURIComponent(String(cnt));

                function parseCandlesBody(res) {
                    var data = parseJsonSafe(res.text) || [];
                    var rawList = Array.isArray(data)
                        ? data
                        : (data.candles || data.bars || data.rates || data.data || []);
                    var normalized = normalizeCandles(rawList);
                    return normalized.length > cnt ? normalized.slice(normalized.length - cnt) : normalized;
                }

                return proxyGet(primaryPath).then(function (res) {
                    if (res.ok) return parseCandlesBody(res);
                    if (res.status === 404 || res.status === 405) {
                        return proxyGet(fallbackPath).then(function (res2) {
                            if (!res2.ok) return [];
                            return parseCandlesBody(res2);
                        });
                    }
                    if (res.status === 409) {
                        throw classifyHttpFailure('GET ' + primaryPath, res);
                    }
                    return [];
                });
            },

            placeOrder: function (order) {
                var accId;
                try {
                    accId = resolveAccountId();
                } catch (e) {
                    return Promise.reject(e);
                }
                var symbol = String(order.symbol || '').trim();
                var sideUpper = String(order.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
                var volume = Number(order.lotSize || 0.01);
                var sl = Number(order.slPrice || 0);
                var tp = Number(order.tpPrice || 0);

                var payload = {
                    type: 'market',
                    symbol: symbol,
                    side: sideUpper,
                    volume: volume,
                    stopLoss: sl > 0 ? sl : null,
                    takeProfit: tp > 0 ? tp : null,
                    comment: order.comment || 'PipTraderAI'
                };

                var path = '/v1/accounts/' + encodeURIComponent(accId) + '/orders';
                return proxyMutate('POST', path, payload).then(function (res) {
                    if (!res.ok) {
                        throw classifyHttpFailure('POST ' + path, res);
                    }
                    var raw = parseJsonSafe(res.text) || {};
                    var data = raw.order || raw.position || raw.result || raw.data || raw;
                    var ticket = pickField(data, ['id', 'orderId', 'positionId', 'ticket', 'dealId']) || String(Date.now());
                    var fillPrice = Number(pickField(data, ['openPrice', 'fillPrice', 'price', 'entryPrice', 'executedPrice']) || order.referencePrice || 0);
                    return {
                        ticketId: String(ticket),
                        symbol: symbol,
                        side: sideUpper,
                        lotSize: volume,
                        entryPrice: fillPrice,
                        statusMessage: 'Filled Ticket #' + ticket + ' @ ' + (fillPrice || 'MKT') + ' (TickerAll)'
                    };
                });
            },

            closePosition: function (ticketId, symbolCode, partialVolume) {
                var accId;
                try {
                    accId = resolveAccountId();
                } catch (e) {
                    return Promise.reject(e);
                }
                var idStr = String(ticketId || '').trim();
                var lotVal = Number(partialVolume || 0);
                var basePath = '/v1/accounts/' + encodeURIComponent(accId) + '/positions/' + encodeURIComponent(idStr);
                var deletePath = lotVal > 0 ? (basePath + '?volume=' + encodeURIComponent(String(lotVal))) : basePath;

                function formatCloseResult(res) {
                    var raw = parseJsonSafe(res.text) || {};
                    var data = raw.position || raw.order || raw.result || raw.data || raw;
                    return {
                        ticketId: idStr,
                        realizedPnl: Number(pickField(data, ['realizedPnl', 'profit', 'pnl']) || 0),
                        closePrice: Number(pickField(data, ['closePrice', 'price']) || 0),
                        statusMessage: 'Closed #' + idStr + ' via TickerAll'
                    };
                }

                return proxyMutate('DELETE', deletePath, null).then(function (res) {
                    if (res.ok) return formatCloseResult(res);
                    if (res.status === 404 || res.status === 405) {
                        var closePath = basePath + '/close';
                        var body = lotVal > 0 ? { volume: lotVal } : {};
                        return proxyMutate('POST', closePath, body).then(function (res2) {
                            if (!res2.ok) {
                                throw classifyHttpFailure('POST ' + closePath, res2);
                            }
                            return formatCloseResult(res2);
                        });
                    }
                    throw classifyHttpFailure('DELETE ' + deletePath, res);
                });
            },

            modifyPosition: function (params) {
                var accId;
                try {
                    accId = resolveAccountId();
                } catch (e) {
                    return Promise.reject(e);
                }
                var idStr = String((params && params.ticket) || '').trim();
                var sl = Number((params && params.sl) || 0);
                var tp = Number((params && params.tp) || 0);
                var posPath = '/v1/accounts/' + encodeURIComponent(accId) + '/positions/' + encodeURIComponent(idStr);
                var ordPath = '/v1/accounts/' + encodeURIComponent(accId) + '/orders/' + encodeURIComponent(idStr);
                var body = {
                    stopLoss: sl > 0 ? sl : null,
                    takeProfit: tp > 0 ? tp : null
                };
                function formatModResult(res) {
                    var data = parseJsonSafe(res.text) || {};
                    return {
                        ticketId: idStr,
                        sl: sl,
                        tp: tp,
                        data: data,
                        statusMessage: 'Modified #' + idStr + ' (SL ' + sl + ', TP ' + tp + ')'
                    };
                }
                return proxyMutate('PATCH', posPath, body).then(function (res) {
                    if (res.ok) return formatModResult(res);
                    if (res.status === 404 || res.status === 405) {
                        return proxyMutate('PATCH', ordPath, body).then(function (res2) {
                            if (!res2.ok) {
                                throw classifyHttpFailure('PATCH ' + ordPath, res2);
                            }
                            return formatModResult(res2);
                        });
                    }
                    throw classifyHttpFailure('PATCH ' + posPath, res);
                });
            },

            getOpenPositions: function (overrideCfg) {
                var self = this;
                var accId;
                try {
                    accId = resolveAccountId(overrideCfg);
                } catch (e) {
                    return Promise.resolve([]);
                }
                var positionsPath = '/v1/accounts/' + encodeURIComponent(accId) + '/positions';
                return proxyGet(positionsPath).then(function (res) {
                    if (res.ok) {
                        var data = parseJsonSafe(res.text);
                        var parsed = normalizePositionsList(data);
                        lastAccountPositions = parsed;
                        return parsed;
                    }
                    if (res.status === 404 || res.status === 405) {
                        return self.getAccountBalance(overrideCfg).then(function (acc) {
                            return (acc && Array.isArray(acc.positions)) ? acc.positions : lastAccountPositions;
                        }).catch(function () {
                            return lastAccountPositions;
                        });
                    }
                    return lastAccountPositions;
                }).catch(function () {
                    return lastAccountPositions;
                });
            },

            getAccountBalance: function (overrideCfg) {
                var accId;
                try {
                    accId = resolveAccountId(overrideCfg);
                } catch (e) {
                    return Promise.reject(e);
                }
                var path = '/v1/accounts/' + encodeURIComponent(accId);
                return proxyGet(path).then(function (res) {
                    if (!res.ok) {
                        throw classifyHttpFailure('GET ' + path, res);
                    }
                    var data = parseJsonSafe(res.text);
                    var parsed = parseAccountResponse(data, accId, overrideCfg && overrideCfg.mode);
                    lastAccountPositions = parsed.positions || [];
                    return parsed;
                });
            },

            getHistoricalCandles: function (params) {
                var self = this;
                var accId;
                try {
                    accId = resolveAccountId();
                } catch (e) {
                    return Promise.reject(e);
                }
                var sym = String((params && params.symbol) || 'XAUUSD').trim();
                var tf = String((params && params.timeframe) || 'M5').trim().toUpperCase();
                var hours = Math.max(1, Number((params && params.hours) || 48));
                var qs = 'symbol=' + encodeURIComponent(sym) +
                    '&timeframe=' + encodeURIComponent(tf) +
                    '&hours=' + encodeURIComponent(String(hours));
                if (params && params.from) qs += '&from=' + encodeURIComponent(String(params.from));
                if (params && params.to) qs += '&to=' + encodeURIComponent(String(params.to));

                var path = '/v1/accounts/' + encodeURIComponent(accId) + '/candles?' + qs;
                return proxyGet(path).then(function (res) {
                    if (res.ok) {
                        var data = parseJsonSafe(res.text) || [];
                        var rawList = Array.isArray(data)
                            ? data
                            : (data.candles || data.bars || data.rates || data.data || []);
                        return normalizeCandles(rawList);
                    }
                    if (res.status === 409) {
                        throw classifyHttpFailure('GET ' + path, res);
                    }
                    if (res.status === 400 || res.status === 404 || res.status === 405) {
                        var tfMinutes = { M1: 1, M5: 5, M15: 15, M30: 30, H1: 60, H4: 240, D1: 1440 };
                        var mins = tfMinutes[tf] || 5;
                        var estimatedCount = Math.min(1000, Math.max(60, Math.round((hours * 60) / mins)));
                        return self.getRates(sym, tf, estimatedCount);
                    }
                    throw classifyHttpFailure('GET ' + path, res);
                });
            },

            getTradeHistory: function (overrideCfg) {
                var accId;
                try {
                    accId = resolveAccountId(overrideCfg);
                } catch (e) {
                    return Promise.reject(e);
                }
                var path = '/v1/accounts/' + encodeURIComponent(accId) + '/history';
                return proxyGet(path).then(function (res) {
                    if (!res.ok) {
                        if (res.status === 404 || res.status === 405) return [];
                        throw classifyHttpFailure('GET ' + path, res);
                    }
                    var data = parseJsonSafe(res.text) || [];
                    var rawList = Array.isArray(data)
                        ? data
                        : (data.history || data.trades || data.deals || data.orders || data.positions || data.data || []);
                    if (!Array.isArray(rawList)) return [];
                    return rawList.map(function (item) {
                        if (!item || typeof item !== 'object') return null;
                        var ticket = pickField(item, ['ticket', 'id', 'positionId', 'orderId', 'dealId', 'Ticket']);
                        var symbol = String(pickField(item, ['symbol', 'Symbol', 'instrument', 'pair']) || '').trim();
                        var rawSide = pickField(item, ['side', 'Side', 'type', 'Type', 'direction', 'Direction']);
                        var sideUpper = String(rawSide || '').toUpperCase();
                        // Skip balance/deposit/credit rows that have no symbol
                        if (!symbol && (sideUpper.indexOf('BALANCE') !== -1 || sideUpper.indexOf('CREDIT') !== -1 || sideUpper.indexOf('DEPOSIT') !== -1)) {
                            return null;
                        }
                        var isSell = rawSide === 1 || sideUpper.indexOf('SELL') !== -1 || sideUpper === 'SHORT';
                        var lot = Number(pickField(item, ['volume', 'lots', 'lot', 'lotSize', 'quantity', 'Volume']) || 0.01);
                        var entry = Number(pickField(item, ['openPrice', 'entryPrice', 'priceOpen', 'entry', 'price']) || 0);
                        var closePrice = Number(pickField(item, ['closePrice', 'priceClose', 'exitPrice', 'close']) || 0);
                        var profit = Number(pickField(item, ['profit', 'realizedPnl', 'pnl', 'netProfit', 'Profit']) || 0);
                        var commission = Number(pickField(item, ['commission', 'fee']) || 0);
                        var swap = Number(pickField(item, ['swap']) || 0);
                        var netPnl = isFinite(profit) ? Number((profit + (isFinite(commission) ? commission : 0) + (isFinite(swap) ? swap : 0)).toFixed(2)) : 0;
                        var rawTime = pickField(item, ['closeTime', 'closedAt', 'time', 'timestamp', 'updatedAt', 'openTime']);
                        var ts = Date.now();
                        if (typeof rawTime === 'number') {
                            ts = rawTime < 1e12 ? rawTime * 1000 : rawTime;
                        } else if (typeof rawTime === 'string' && rawTime) {
                            var parsedTs = Date.parse(rawTime);
                            if (!isNaN(parsedTs)) ts = parsedTs;
                        }
                        return {
                            ticket: ticket != null ? String(ticket) : ('H-' + ts),
                            symbol: symbol || 'MT5',
                            side: isSell ? 'SELL' : 'BUY',
                            lot: isFinite(lot) && lot > 0 ? lot : 0.01,
                            entry: isFinite(entry) ? entry : 0,
                            closePrice: isFinite(closePrice) ? closePrice : 0,
                            pnl: netPnl,
                            timestamp: ts,
                            closedAt: new Date(ts).toISOString(),
                            reason: String(pickField(item, ['comment', 'reason', 'closeReason']) || 'Closed'),
                            accountId: accId,
                            source: 'tickerall'
                        };
                    }).filter(Boolean).sort(function (a, b) { return b.timestamp - a.timestamp; });
                });
            },

            closeAllPositions: function () {
                var self = this;
                return self.getOpenPositions().then(function (positions) {
                    if (!positions || !positions.length) {
                        return { total: 0, closed: [], failed: [] };
                    }
                    var closed = [];
                    var failed = [];
                    var chain = Promise.resolve();
                    positions.forEach(function (pos) {
                        chain = chain.then(function () {
                            return self.closePosition(pos.ticket, pos.symbol, pos.lot)
                                .then(function (res) {
                                    closed.push({
                                        ticket: pos.ticket,
                                        symbol: pos.symbol,
                                        lot: pos.lot,
                                        realizedPnl: res.realizedPnl || pos.pnl || 0,
                                        statusMessage: res.statusMessage
                                    });
                                })
                                .catch(function (err) {
                                    failed.push({
                                        ticket: pos.ticket,
                                        symbol: pos.symbol,
                                        error: (err && err.message) || 'Close failed'
                                    });
                                });
                        });
                    });
                    return chain.then(function () {
                        return { total: positions.length, closed: closed, failed: failed };
                    });
                });
            }
        };
    }

    // =========================================================================
    // UNIFIED BROKER ADAPTER FACADE (SINGLE PROVIDER: tickerAllProxy)
    // =========================================================================
    var activeProvider = null;
    var activeInfo = null;
    var availableSymbols = [];
    var latestQuotes = {};

    function defaultProviderKey() {
        return (window.PipTraderConfig && window.PipTraderConfig.activeProvider) || 'tickerAllProxy';
    }

    var adapter = {
        connect: function (params) {
            if (activeProvider) {
                try { activeProvider.disconnect(); } catch (_) {}
            }
            activeProvider = null;
            activeInfo = null;
            availableSymbols = [];
            latestQuotes = {};

            var effectiveParams = Object.assign({ apiType: defaultProviderKey() }, params || {});
            var provider = createTickerAllProxyProvider();
            return provider.connect(effectiveParams).then(function (info) {
                activeProvider = provider;
                activeInfo = Object.assign({}, info, { apiType: effectiveParams.apiType });
                return activeInfo;
            });
        },

        restoreSession: function (saved) {
            return adapter.connect(saved || {});
        },

        disconnect: function () {
            if (activeProvider) {
                try { activeProvider.unsubscribeTicks(); } catch (_) {}
                try { activeProvider.disconnect(); } catch (_) {}
            }
            activeProvider = null;
            activeInfo = null;
            availableSymbols = [];
            latestQuotes = {};
        },

        isConnected: function () {
            return Boolean(activeProvider && activeInfo);
        },

        getConnectionInfo: function () {
            return activeInfo ? Object.assign({}, activeInfo) : null;
        },

        getAvailableSymbols: function () {
            if (!activeProvider) return Promise.reject(new Error('TickerAll account is not connected.'));
            return activeProvider.getAvailableSymbols().then(function (list) {
                availableSymbols = list || [];
                return availableSymbols;
            });
        },

        getCachedSymbols: function () {
            return availableSymbols.slice();
        },

        resolveSymbol: function (codeOrCanonical) {
            var rawInput = String(codeOrCanonical || '').trim();
            if (!rawInput || !availableSymbols.length) return null;
            var rawUpper = rawInput.toUpperCase();

            // 1. Exact case-insensitive match
            var exact = availableSymbols.find(function (s) {
                return String(s.code || '').toUpperCase() === rawUpper;
            });
            if (exact) return exact;

            // 2. Canonical symbol match (e.g. XAUUSD -> XAUUSD.m, GBPJPY -> GBPJPY.m, BTCUSD -> BTCUSD.m)
            var targetCanon = canonicalizeSymbol(rawInput, rawInput);
            var canonMatches = availableSymbols.filter(function (s) {
                return s.canonicalKey === targetCanon;
            });
            if (canonMatches.length) {
                canonMatches.sort(function (a, b) {
                    var aCode = String(a.code || '').toUpperCase();
                    var bCode = String(b.code || '').toUpperCase();
                    var aStarts = aCode.indexOf(targetCanon) === 0 ? 0 : 1;
                    var bStarts = bCode.indexOf(targetCanon) === 0 ? 0 : 1;
                    if (aStarts !== bStarts) return aStarts - bStarts;
                    return aCode.length - bCode.length;
                });
                return canonMatches[0];
            }

            // 3. Prefix match on stripped alphanumeric base
            var cleanReq = rawUpper.split('(')[0].replace(/[^A-Z0-9]/g, '');
            if (cleanReq) {
                var prefixMatch = availableSymbols.find(function (s) {
                    return String(s.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').indexOf(cleanReq) === 0;
                });
                if (prefixMatch) return prefixMatch;
            }
            return null;
        },

        getLatestQuote: function (symbolCode) {
            return latestQuotes[symbolCode] || null;
        },

        getTick: function (symbolCode) {
            if (!activeProvider || typeof activeProvider.getTick !== 'function') {
                return Promise.reject(new Error('Live quote lookup not supported.'));
            }
            var symInfo = adapter.resolveSymbol(symbolCode);
            var exactCode = symInfo ? symInfo.code : symbolCode;
            return activeProvider.getTick(exactCode).then(function (tick) {
                latestQuotes[exactCode] = tick;
                latestQuotes[tick.symbol] = tick;
                return tick;
            });
        },

        getRates: function (symbolCode, timeframe, count) {
            if (!activeProvider || typeof activeProvider.getRates !== 'function') {
                return adapter.getHistoricalCandles({ symbol: symbolCode, timeframe: timeframe || 'M1', hours: 4 });
            }
            var symInfo = adapter.resolveSymbol(symbolCode);
            var exactCode = symInfo ? symInfo.code : symbolCode;
            return activeProvider.getRates(exactCode, timeframe || 'M1', count || 200);
        },

        evaluateRobotSignal: function (candles) {
            return evaluateRobotSignalFromCandles(candles);
        },

        evaluateScalpSignal: function (m1Candles, m5Candles, m15Candles, symbolCode) {
            return evaluateMultiTimeframeScalpSignal(m1Candles, m5Candles, m15Candles, symbolCode);
        },

        evaluateFastBurstSignal: function (m1Candles, m5Candles, symbolCode) {
            return evaluateFastBurstSignal(m1Candles, m5Candles, symbolCode);
        },

        estimateRequiredMargin: estimateRequiredMargin,
        computeAtrSeries: computeAtrSeries,
        calculateRiskAdjustedLot: calculateRiskAdjustedLot,
        inferDecimalsAndPip: inferDecimalsAndPip,
        isGoldSymbol: isGoldSymbol,
        httpRequest: httpRequest,

        runBridgeDryRun: function (opts) {
            var cfg = opts || {};
            var probe = createTickerAllProxyProvider();
            var probeCfg = {
                accountId: cfg.accountId
            };
            var requestedSymbol = String(cfg.symbol || 'XAUUSD').trim();
            var timeframe = String(cfg.timeframe || 'M1').trim().toUpperCase();
            var count = Number(cfg.count || 200);
            var healthResult = null;
            var accountResult = null;
            var positionsResult = [];
            var resolvedSymbol = requestedSymbol;
            var tickResult = null;

            return probe.checkHealth(probeCfg)
                .then(function (h) {
                    healthResult = h;
                    accountResult = h.account;
                    return probe.getOpenPositions(probeCfg).catch(function () {
                        return (accountResult && accountResult.positions) || [];
                    });
                })
                .then(function (positions) {
                    positionsResult = positions || [];
                    return probe.getAvailableSymbols(probeCfg).then(function (list) {
                        var codes = (list || []).map(function (item) { return item && item.code; }).filter(Boolean);
                        if (!codes.length) return null;
                        if (codes.indexOf(requestedSymbol) !== -1) return requestedSymbol;
                        var targetCanon = canonicalizeSymbol(requestedSymbol, requestedSymbol);
                        var matched = codes.find(function (c) { return canonicalizeSymbol(c, c) === targetCanon; });
                        return matched || codes[0];
                    }).catch(function () { return null; });
                })
                .then(function (symMatch) {
                    if (symMatch) resolvedSymbol = symMatch;
                    return probe.getTick(resolvedSymbol, probeCfg).catch(function () {
                        return { symbol: resolvedSymbol, bid: 0, ask: 0, spread: 0, decimals: 2, timestamp: Date.now() };
                    });
                })
                .then(function (tick) {
                    tickResult = tick;
                    return probe.getRates(resolvedSymbol, timeframe, count, probeCfg).catch(function () { return []; });
                })
                .then(function (candles) {
                    var evaluation = evaluateRobotSignalFromCandles(candles);
                    return {
                        health: healthResult,
                        account: accountResult,
                        positions: positionsResult,
                        symbol: resolvedSymbol,
                        tick: tickResult,
                        timeframe: timeframe,
                        candlesCount: candles.length,
                        evaluation: evaluation
                    };
                });
        },

        subscribeTicks: function (symbolCode, onTick) {
            if (!activeProvider) return Promise.reject(new Error('TickerAll account is not connected.'));
            return activeProvider.subscribeTicks(symbolCode, function (tick) {
                latestQuotes[tick.symbol] = tick;
                if (typeof onTick === 'function') onTick(tick);
            });
        },

        unsubscribeTicks: function () {
            if (activeProvider) activeProvider.unsubscribeTicks();
        },

        getCurrencySymbol: getCurrencySymbol,

        placeOrder: function (order) {
            if (!activeProvider) return Promise.reject(new Error('TickerAll account is not connected.'));
            var symInfo = adapter.resolveSymbol(order.symbol);
            var exactCode = symInfo ? symInfo.code : String(order.symbol || '').trim();
            var providedQuote = order.liveQuote && (order.liveQuote.bid > 0 || order.liveQuote.ask > 0) ? order.liveQuote : null;
            var cachedQuote = latestQuotes[exactCode] || null;
            var cachedIsFresh = Boolean(cachedQuote && (cachedQuote.ask > 0 || cachedQuote.bid > 0) && (Date.now() - (cachedQuote.timestamp || 0) < 3500));
            var explicitSl = Number(order.slPrice);
            var explicitTp = Number(order.tpPrice);
            var hasExplicitLevels = isFinite(explicitSl) && explicitSl > 0 && isFinite(explicitTp) && explicitTp > 0;

            var quotePromise = providedQuote
                ? Promise.resolve(providedQuote)
                : ((hasExplicitLevels && cachedIsFresh)
                    ? Promise.resolve(cachedQuote)
                    : activeProvider.getTick(exactCode).then(function (t) {
                        if (t && (t.bid > 0 || t.ask > 0)) {
                            latestQuotes[exactCode] = t;
                            latestQuotes[t.symbol] = t;
                        }
                        return t || cachedQuote || {};
                    }).catch(function () { return cachedQuote || {}; }));

            return quotePromise.then(function (quote) {
                var sideUpper = String(order.side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
                var refPrice = sideUpper === 'BUY'
                    ? (quote.ask || quote.bid || Number(order.referencePrice) || 0)
                    : (quote.bid || quote.ask || Number(order.referencePrice) || 0);
                var meta = inferDecimalsAndPip(exactCode, refPrice || explicitSl || explicitTp || 0);
                var pipSize = meta.pipSize;
                var decimals = meta.decimals;
                var gold = isGoldSymbol(exactCode);

                var requestedSlPips = Number(order.slPips || 20);
                var requestedTpPips = Number(order.tpPips || 40);
                // Enforce minimum stop distance of at least 20 pips ($2.00) on Gold
                var effectiveSlPips = gold ? Math.max(20, requestedSlPips) : Math.max(10, requestedSlPips);
                var effectiveTpPips = gold ? Math.max(12, requestedTpPips) : Math.max(10, requestedTpPips);
                var slDist = effectiveSlPips * pipSize;
                var tpDist = effectiveTpPips * pipSize;

                var slPrice = (isFinite(explicitSl) && explicitSl > 0)
                    ? Number(explicitSl.toFixed(decimals))
                    : (refPrice > 0 ? Number((sideUpper === 'BUY' ? refPrice - slDist : refPrice + slDist).toFixed(decimals)) : 0);
                var tpPrice = (isFinite(explicitTp) && explicitTp > 0)
                    ? Number(explicitTp.toFixed(decimals))
                    : (refPrice > 0 ? Number((sideUpper === 'BUY' ? refPrice + tpDist : refPrice - tpDist).toFixed(decimals)) : 0);

                // Even if an explicit SL was passed for Gold, verify it respects >= $2.00 (20 pips) minimum distance from live entry
                if (gold && refPrice > 0 && slPrice > 0) {
                    var minGoldStop = 20 * pipSize; // $2.00
                    if (sideUpper === 'BUY' && (refPrice - slPrice) < minGoldStop) {
                        slPrice = Number((refPrice - minGoldStop).toFixed(decimals));
                    } else if (sideUpper === 'SELL' && (slPrice - refPrice) < minGoldStop) {
                        slPrice = Number((refPrice + minGoldStop).toFixed(decimals));
                    }
                }

                return activeProvider.placeOrder({
                    symbol: exactCode,
                    side: sideUpper,
                    lotSize: Math.max((symInfo && symInfo.minLot) || 0.01, Number(order.lotSize || 0.01)),
                    slPips: effectiveSlPips,
                    tpPips: effectiveTpPips,
                    slDistance: Number(slDist.toFixed(decimals)),
                    tpDistance: Number(tpDist.toFixed(decimals)),
                    slPrice: slPrice,
                    tpPrice: tpPrice,
                    referencePrice: refPrice,
                    comment: order.comment || 'PipTraderAI'
                });
            });
        },

        closePosition: function (ticketId, symbolCode, partialVolume) {
            if (!activeProvider) return Promise.reject(new Error('TickerAll account is not connected.'));
            return activeProvider.closePosition(ticketId, symbolCode, partialVolume);
        },

        closeAllPositions: function () {
            if (!activeProvider) return Promise.reject(new Error('TickerAll account is not connected.'));
            return activeProvider.closeAllPositions();
        },

        modifyPosition: function (params) {
            if (!activeProvider) return Promise.reject(new Error('TickerAll account is not connected.'));
            if (typeof activeProvider.modifyPosition !== 'function') {
                return Promise.reject(new Error('Position modification not supported.'));
            }
            return activeProvider.modifyPosition(params);
        },

        getOpenPositions: function () {
            if (!activeProvider) return Promise.resolve([]);
            return activeProvider.getOpenPositions();
        },

        getAccountBalance: function () {
            if (!activeProvider) return Promise.reject(new Error('TickerAll account is not connected.'));
            return activeProvider.getAccountBalance();
        },

        getHistoricalCandles: function (params) {
            if (!activeProvider) return Promise.reject(new Error('Connect your TickerAll account first to load historical candles.'));
            if (typeof activeProvider.getHistoricalCandles !== 'function') {
                return Promise.reject(new Error('Historical candles are not supported by the active provider.'));
            }
            var symInfo = adapter.resolveSymbol(params.symbol);
            var exactCode = symInfo ? symInfo.code : params.symbol;
            return activeProvider.getHistoricalCandles({
                symbol: exactCode,
                timeframe: params.timeframe || 'M5',
                hours: params.hours || 48,
                from: params.from || '',
                to: params.to || ''
            });
        },

        // Create a per-user MT5/MT4 session via POST /v1/sessions (never logs or stores password)
        createSession: function (creds) {
            var brokerPlatform = String((creds && creds.broker) || 'MT5').trim().toUpperCase();
            if (brokerPlatform !== 'MT4' && brokerPlatform !== 'MT5') brokerPlatform = 'MT5';
            var server = String((creds && creds.server) || '').trim();
            var accountNum = Number(String((creds && creds.account) || '').trim());
            var password = String((creds && creds.password) || '');
            var terminalType = String((creds && creds.terminalType) || 'MOBILE').trim().toUpperCase();

            if (!server) {
                return Promise.reject(createClassifiedError('INVALID_CREDENTIALS', 'Broker Server Required', 'Enter your MT5/MT4 broker server (e.g. JustMarkets-Demo).', 0));
            }
            if (!isFinite(accountNum) || accountNum <= 0) {
                return Promise.reject(createClassifiedError('INVALID_CREDENTIALS', 'Valid Login ID Required', 'Enter your numeric MT5/MT4 Login ID.', 0));
            }
            if (!password) {
                return Promise.reject(createClassifiedError('INVALID_CREDENTIALS', 'Password Required', 'Enter your MT5/MT4 investor/trading password.', 0));
            }

            var payload = {
                broker: brokerPlatform,
                server: server,
                account: accountNum,
                password: password,
                terminalType: terminalType
            };
            var path = '/v1/sessions';
            return httpRequest('POST', joinProxyUrl(path), {
                'Content-Type': 'application/json',
                'Accept': 'application/json',
                'Idempotency-Key': generateIdempotencyKey()
            }, payload).catch(function (err) {
                throw classifyNetworkFailure(err);
            }).then(function (res) {
                if (!res.ok) {
                    throw classifyHttpFailure('POST ' + path, res);
                }
                var raw = parseJsonSafe(res.text) || {};
                var sessionObj = raw.session || raw.account || raw.data || raw;
                var accountId = String(
                    pickField(sessionObj, ['accountId', 'id', 'account_id', 'sessionId']) ||
                    pickField(raw, ['accountId', 'id', 'account_id', 'sessionId']) ||
                    ''
                ).trim();
                if (!accountId) {
                    throw createClassifiedError('SESSION_CREATE_FAILED', 'Session Created Without Account ID', 'TickerAll did not return an accountId in POST /v1/sessions response.', res.status);
                }
                var loginStr = String(accountNum);
                var maskedLogin = '****' + (loginStr.length >= 4 ? loginStr.slice(-4) : loginStr);
                return {
                    accountId: accountId,
                    server: server,
                    platform: brokerPlatform,
                    maskedLogin: maskedLogin,
                    raw: sessionObj
                };
            });
        },

        getTradeHistory: function (overrideCfg) {
            if (!activeProvider || typeof activeProvider.getTradeHistory !== 'function') {
                return Promise.resolve([]);
            }
            return activeProvider.getTradeHistory(overrideCfg);
        },

        // Free an unused per-user demo slot via DELETE /v1/accounts/{accountId},
        // strictly protecting the shared demo account (cmxfws57gaq2gtl01nofw8gk3).
        deleteAccountSlot: function (accountId) {
            var cleanId = String(accountId || '').trim();
            if (!cleanId || /[/?#\s]/.test(cleanId)) {
                return Promise.resolve({ deleted: false, skipped: true, reason: 'invalid_account_id', accountId: '' });
            }
            if (cleanId === DEFAULT_ACCOUNT_ID) {
                return Promise.resolve({ deleted: false, skipped: true, reason: 'shared_demo_protected', accountId: cleanId });
            }
            var path = '/v1/accounts/' + encodeURIComponent(cleanId);
            return httpRequest('DELETE', joinProxyUrl(path), {
                'Accept': 'application/json',
                'Idempotency-Key': generateIdempotencyKey()
            }, null).catch(function (err) {
                throw classifyNetworkFailure(err);
            }).then(function (res) {
                if (res.ok || res.status === 404) {
                    return { deleted: true, skipped: false, accountId: cleanId, status: res.status };
                }
                throw classifyHttpFailure('DELETE ' + path, res);
            });
        }
    };

    window.PipTraderBrokerAdapter = adapter;
})();
