/**
 * ============================================================================
 * PIPTRADER AI — UNIFIED MULTI-BROKER ADAPTER (brokerAdapter.js)
 * ============================================================================
 * Connects directly to live/demo broker APIs without altering the inbuilt
 * trading engine's strategy logic:
 *   - Deriv WebSocket API (API Token + App ID)
 *   - Capital.com Demo / Live REST API (API Key + Identifier + Password)
 *   - OANDA v20 Practice / Live REST API (Access Token + Account ID)
 *   - MetaRPC MT5 REST API (https://metarpc-proxy.hommiebrian23.workers.dev with APIKey & Terminal id headers)
 *
 * Exposes `window.PipTraderBrokerAdapter` with:
 *   connect, disconnect, isConnected, getConnectionInfo,
 *   getAvailableSymbols, resolveSymbol, subscribeTicks, unsubscribeTicks,
 *   placeOrder, closePosition, getOpenPositions, getAccountBalance
 * ============================================================================
 */
(function initBrokerAdapter() {
    'use strict';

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

    function validateHttpsUrl(rawUrl) {
        var trimmed = String(rawUrl || '').trim();
        var parsed;
        try {
            parsed = new URL(trimmed);
        } catch (_) {
            throw new Error('Invalid broker endpoint URL.');
        }
        if (parsed.protocol !== 'https:') {
            throw new Error('Broker endpoint URL must use HTTPS.');
        }
        return trimmed.replace(/\/+$/, '');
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

    // Canonical symbol normalizer (handles XAUUSD, XAUUSD.m, XAU_USD, frxXAUUSD, GOLD, etc.)
    function canonicalizeSymbol(code, displayName) {
        var raw = String(code || '').toUpperCase().replace(/^FRX|^CRY|^WLDAU/g, '');
        var cleaned = raw.replace(/[^A-Z0-9]/g, '');
        var nameUpper = String(displayName || '').toUpperCase();
        if (cleaned.indexOf('XAU') !== -1 || nameUpper.indexOf('GOLD') !== -1) return 'XAUUSD';
        if (cleaned.indexOf('XAG') !== -1 || nameUpper.indexOf('SILVER') !== -1) return 'XAGUSD';
        if (cleaned.indexOf('EURUSD') !== -1) return 'EURUSD';
        if (cleaned.indexOf('GBPUSD') !== -1) return 'GBPUSD';
        if (cleaned.indexOf('USDJPY') !== -1) return 'USDJPY';
        if (cleaned.indexOf('BTC') !== -1) return 'BTCUSD';
        if (cleaned.indexOf('ETH') !== -1) return 'ETHUSD';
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

    function inferDecimalsAndPip(code, bid) {
        var u = String(code || '').toUpperCase();
        if (u.indexOf('JPY') !== -1) return { decimals: 3, pipSize: 0.01 };
        if (u.indexOf('XAU') !== -1 || u.indexOf('GOLD') !== -1) return { decimals: 2, pipSize: 0.1 };
        if (u.indexOf('XAG') !== -1 || u.indexOf('SILVER') !== -1) return { decimals: 3, pipSize: 0.01 };
        if (u.indexOf('BTC') !== -1 || u.indexOf('ETH') !== -1 || u.indexOf('US30') !== -1 || u.indexOf('NAS') !== -1 || u.indexOf('R_') !== -1 || u.indexOf('OIL') !== -1 || u.indexOf('WTI') !== -1 || u.indexOf('BRENT') !== -1) {
            return { decimals: 2, pipSize: 1.0 };
        }
        if (bid && bid < 5) return { decimals: 5, pipSize: 0.0001 };
        return { decimals: 2, pipSize: 0.1 };
    }

    function normalizeCandles(rawList) {
        if (!Array.isArray(rawList)) return [];
        var out = [];
        for (var i = 0; i < rawList.length; i++) {
            var c = rawList[i];
            if (!c) continue;
            var o = Number(c.open != null ? c.open : (c.o != null ? c.o : (c.mid && c.mid.o)));
            var h = Number(c.high != null ? c.high : (c.h != null ? c.h : (c.mid && c.mid.h)));
            var l = Number(c.low != null ? c.low : (c.l != null ? c.l : (c.mid && c.mid.l)));
            var cl = Number(c.close != null ? c.close : (c.c != null ? c.c : (c.mid && c.mid.c)));
            if (!isFinite(o) || !isFinite(h) || !isFinite(l) || !isFinite(cl) || cl <= 0) continue;
            var rawTime = c.time != null ? c.time : (c.timestamp != null ? c.timestamp : (c.epoch != null ? c.epoch : c.t));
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
                volume: Number(c.volume || c.tick_volume || c.v || 0)
            });
        }
        out.sort(function (a, b) { return a.time - b.time; });
        return out;
    }

    // =========================================================================
    // PROVIDER 1: DERIV WEBSOCKET API
    // =========================================================================
    function createDerivProvider() {
        var ws = null;
        var reqId = 1;
        var pending = {};
        var tickSubId = null;
        var tickHandler = null;
        var accountInfo = null;
        var symbolsCache = [];

        function sendRpc(payload) {
            return new Promise(function (resolve, reject) {
                if (!ws || ws.readyState !== 1) {
                    reject(new Error('Deriv WebSocket is not connected.'));
                    return;
                }
                var id = reqId++;
                payload.req_id = id;
                var timer = setTimeout(function () {
                    if (pending[id]) {
                        delete pending[id];
                        reject(new Error('Deriv API request timed out.'));
                    }
                }, 15000);
                pending[id] = {
                    resolve: function (msg) { clearTimeout(timer); resolve(msg); },
                    reject: function (err) { clearTimeout(timer); reject(err); }
                };
                ws.send(JSON.stringify(payload));
            });
        }

        return {
            connect: function (cfg) {
                return new Promise(function (resolve, reject) {
                    var appId = String(cfg.appId || '1089').trim();
                    var token = String(cfg.apiToken || '').trim();
                    if (!token) {
                        reject(new Error('Deriv API Token is required.'));
                        return;
                    }
                    var url = 'wss://ws.derivws.com/websockets/v3?app_id=' + encodeURIComponent(appId);
                    try {
                        ws = new WebSocket(url);
                    } catch (e) {
                        reject(new Error('Failed to open Deriv WebSocket: ' + e.message));
                        return;
                    }

                    var settled = false;
                    var openTimer = setTimeout(function () {
                        if (!settled) {
                            settled = true;
                            try { ws.close(); } catch (_) {}
                            reject(new Error('Timed out connecting to Deriv WebSocket.'));
                        }
                    }, 15000);

                    ws.onmessage = function (ev) {
                        var msg = parseJsonSafe(ev.data);
                        if (!msg) return;
                        if (msg.msg_type === 'tick' && msg.tick && tickHandler) {
                            var quote = Number(msg.tick.quote);
                            var meta = inferDecimalsAndPip(msg.tick.symbol, quote);
                            var spread = Number((meta.pipSize * 1.4).toFixed(meta.decimals));
                            tickHandler({
                                symbol: msg.tick.symbol,
                                bid: Number((quote - spread / 2).toFixed(meta.decimals)),
                                ask: Number((quote + spread / 2).toFixed(meta.decimals)),
                                spread: spread,
                                timestamp: (msg.tick.epoch || Math.floor(Date.now() / 1000)) * 1000
                            });
                            return;
                        }
                        if (msg.req_id && pending[msg.req_id]) {
                            var entry = pending[msg.req_id];
                            delete pending[msg.req_id];
                            if (msg.error) {
                                entry.reject(new Error(msg.error.message || 'Deriv API error'));
                            } else {
                                entry.resolve(msg);
                            }
                        }
                    };

                    ws.onerror = function () {
                        if (!settled) {
                            settled = true;
                            clearTimeout(openTimer);
                            reject(new Error('Deriv WebSocket connection error. Check App ID and internet access.'));
                        }
                    };

                    ws.onopen = function () {
                        sendRpc({ authorize: token })
                            .then(function (auth) {
                                clearTimeout(openTimer);
                                settled = true;
                                var a = auth.authorize;
                                var isVirtual = Number(a.is_virtual) === 1;
                                if (cfg.mode === 'Demo' && !isVirtual) {
                                    // Still allow connection but warn user transparently
                                }
                                accountInfo = {
                                    provider: 'Deriv',
                                    accountId: a.loginid,
                                    currency: a.currency || 'USD',
                                    balance: Number(a.balance || 0),
                                    equity: Number(a.balance || 0),
                                    mode: isVirtual ? 'Demo' : 'Live',
                                    server: 'ws.derivws.com (App ' + appId + ')'
                                };
                                resolve(accountInfo);
                            })
                            .catch(function (err) {
                                clearTimeout(openTimer);
                                settled = true;
                                try { ws.close(); } catch (_) {}
                                reject(err);
                            });
                    };
                });
            },

            disconnect: function () {
                tickHandler = null;
                tickSubId = null;
                if (ws) {
                    try { ws.close(); } catch (_) {}
                    ws = null;
                }
                accountInfo = null;
                symbolsCache = [];
            },

            getAvailableSymbols: function () {
                return sendRpc({ active_symbols: 'brief', product_type: 'basic' }).then(function (res) {
                    var list = (res.active_symbols || []).filter(function (s) {
                        return s.exchange_is_open === 1 || s.market === 'synthetic_index' || s.market === 'cryptocurrency' || s.market === 'forex' || s.market === 'commodities';
                    });
                    // Prioritize Metals, Forex majors, Crypto, Indices / Synthetics
                    var mapped = list.map(function (s) {
                        var spot = Number(s.spot || 0);
                        var meta = inferDecimalsAndPip(s.symbol, spot);
                        var pipSize = Number(s.pip || meta.pipSize);
                        return {
                            code: s.symbol,
                            displayName: s.display_name || s.symbol,
                            category: inferCategory(s.symbol, s.display_name, s.market),
                            canonicalKey: canonicalizeSymbol(s.symbol, s.display_name),
                            minLot: 0.01,
                            lotStep: 0.01,
                            pipSize: pipSize,
                            decimals: meta.decimals,
                            bid: spot,
                            ask: spot,
                            spread: Number((pipSize * 1.4).toFixed(meta.decimals))
                        };
                    });

                    // Sort so Metals (Gold/Silver), major Forex, BTC, Volatility 75 appear first
                    var priority = ['XAUUSD', 'XAGUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'BTCUSD', 'V75', 'US30', 'NAS100'];
                    mapped.sort(function (a, b) {
                        var ia = priority.indexOf(a.canonicalKey);
                        var ib = priority.indexOf(b.canonicalKey);
                        if (ia !== -1 && ib !== -1) return ia - ib;
                        if (ia !== -1) return -1;
                        if (ib !== -1) return 1;
                        return a.displayName.localeCompare(b.displayName);
                    });

                    symbolsCache = mapped.slice(0, 60);
                    return symbolsCache;
                });
            },

            subscribeTicks: function (symbolCode, onTick) {
                tickHandler = onTick;
                var forgetPromise = tickSubId ? sendRpc({ forget: tickSubId }).catch(function () {}) : Promise.resolve();
                return forgetPromise.then(function () {
                    return sendRpc({ ticks: symbolCode, subscribe: 1 }).then(function (res) {
                        if (res.subscription && res.subscription.id) {
                            tickSubId = res.subscription.id;
                        }
                        if (res.tick) {
                            var quote = Number(res.tick.quote);
                            var meta = inferDecimalsAndPip(symbolCode, quote);
                            var spread = Number((meta.pipSize * 1.4).toFixed(meta.decimals));
                            onTick({
                                symbol: symbolCode,
                                bid: Number((quote - spread / 2).toFixed(meta.decimals)),
                                ask: Number((quote + spread / 2).toFixed(meta.decimals)),
                                spread: spread,
                                timestamp: Date.now()
                            });
                        }
                    });
                });
            },

            unsubscribeTicks: function () {
                tickHandler = null;
                if (tickSubId && ws && ws.readyState === 1) {
                    sendRpc({ forget: tickSubId }).catch(function () {});
                }
                tickSubId = null;
            },

            placeOrder: function (order) {
                var stake = Math.max(1, Number((Number(order.lotSize || 0.1) * 20).toFixed(2)));
                var contractType = order.side === 'BUY' ? 'CALL' : 'PUT';
                var currency = (accountInfo && accountInfo.currency) || 'USD';
                return sendRpc({
                    proposal: 1,
                    amount: stake,
                    basis: 'stake',
                    contract_type: contractType,
                    currency: currency,
                    duration: 5,
                    duration_unit: 'm',
                    symbol: order.symbol
                }).then(function (propRes) {
                    var proposalId = propRes.proposal && propRes.proposal.id;
                    if (!proposalId) throw new Error('Deriv did not return a valid order proposal.');
                    return sendRpc({
                        buy: proposalId,
                        price: stake
                    }).then(function (buyRes) {
                        var buy = buyRes.buy;
                        return {
                            ticketId: String(buy.contract_id),
                            symbol: order.symbol,
                            side: order.side,
                            lotSize: order.lotSize,
                            entryPrice: Number(propRes.proposal.spot || 0),
                            statusMessage: 'Filled #' + buy.contract_id + ' (Stake ' + stake + ' ' + currency + ')'
                        };
                    });
                });
            },

            closePosition: function (ticketId) {
                return sendRpc({ sell: Number(ticketId), price: 0 }).then(function (res) {
                    var sold = res.sell || {};
                    return {
                        ticketId: String(ticketId),
                        realizedPnl: Number(sold.sold_for || 0),
                        closePrice: 0,
                        statusMessage: 'Closed contract #' + ticketId + ' via Deriv API'
                    };
                });
            },

            getOpenPositions: function () {
                return sendRpc({ portfolio: 1 }).then(function (res) {
                    var contracts = (res.portfolio && res.portfolio.contracts) || [];
                    return contracts.map(function (c) {
                        return {
                            ticket: String(c.contract_id),
                            symbol: c.symbol,
                            side: c.contract_type === 'PUT' ? 'SELL' : 'BUY',
                            lotSize: Number((Number(c.buy_price || 1) / 20).toFixed(2)),
                            entryPrice: Number(c.buy_price || 0),
                            pnl: 0
                        };
                    });
                });
            },

            getAccountBalance: function () {
                return sendRpc({ balance: 1 }).then(function (res) {
                    var b = res.balance || {};
                    var bal = Number(b.balance || 0);
                    return {
                        balance: bal,
                        equity: bal,
                        currency: b.currency || 'USD',
                        unrealizedPnl: 0
                    };
                });
            },

            getHistoricalCandles: function (params) {
                var granSec = { M1: 60, M5: 300, M15: 900, H1: 3600, H4: 14400, D1: 86400 };
                var g = granSec[params.timeframe] || 300;
                var endEpoch = params.to ? Math.floor(Date.parse(params.to) / 1000) : Math.floor(Date.now() / 1000);
                var startEpoch = params.from
                    ? Math.floor(Date.parse(params.from) / 1000)
                    : Math.max(0, endEpoch - Math.round(Number(params.hours || 48) * 3600));
                return sendRpc({
                    ticks_history: params.symbol,
                    style: 'candles',
                    granularity: g,
                    start: startEpoch,
                    end: endEpoch,
                    count: 500
                }).then(function (res) {
                    return normalizeCandles(res.candles || []);
                });
            }
        };
    }

    // =========================================================================
    // PROVIDER 2: CAPITAL.COM DEMO / LIVE REST API
    // =========================================================================
    function createCapitalProvider() {
        var baseUrl = '';
        var cst = '';
        var secToken = '';
        var apiKey = '';
        var pollTimer = null;

        function authHeaders() {
            return {
                'Content-Type': 'application/json',
                'X-CAP-API-KEY': apiKey,
                'CST': cst,
                'X-SECURITY-TOKEN': secToken
            };
        }

        return {
            connect: function (cfg) {
                apiKey = String(cfg.apiKey || '').trim();
                var identifier = String(cfg.identifier || '').trim();
                var password = String(cfg.password || '').trim();
                if (!apiKey || !identifier || !password) {
                    return Promise.reject(new Error('Capital.com requires API Key, Identifier (email), and Password.'));
                }
                baseUrl = cfg.mode === 'Live'
                    ? 'https://api-capital.backend-capital.com/api/v1'
                    : 'https://demo-api-capital.backend-capital.com/api/v1';

                return httpRequest(
                    'POST',
                    baseUrl + '/session',
                    { 'Content-Type': 'application/json', 'X-CAP-API-KEY': apiKey },
                    { identifier: identifier, password: password, encryptedPassword: false }
                ).then(function (res) {
                    var data = parseJsonSafe(res.text) || {};
                    if (!res.ok) {
                        throw new Error(data.errorCode || data.message || ('Capital.com login failed (HTTP ' + res.status + ')'));
                    }
                    cst = res.headers['cst'] || '';
                    secToken = res.headers['x-security-token'] || '';
                    if (!cst || !secToken) {
                        throw new Error('Capital.com session tokens were not returned.');
                    }
                    var acc = (data.accountInfo) || {};
                    return {
                        provider: 'Capital.com',
                        accountId: data.currentAccountId || identifier,
                        currency: data.currencyIsoCode || 'USD',
                        balance: Number(acc.balance || 0),
                        equity: Number(acc.balance || 0) + Number(acc.profitLoss || 0),
                        mode: cfg.mode || 'Demo',
                        server: cfg.mode === 'Live' ? 'api-capital.backend-capital.com' : 'demo-api-capital.backend-capital.com'
                    };
                });
            },

            disconnect: function () {
                if (pollTimer) clearInterval(pollTimer);
                pollTimer = null;
                cst = '';
                secToken = '';
                apiKey = '';
            },

            getAvailableSymbols: function () {
                var epics = 'GOLD,SILVER,EURUSD,GBPUSD,USDJPY,BTCUSD,ETHUSD,US30,US100';
                return httpRequest('GET', baseUrl + '/markets?epics=' + encodeURIComponent(epics), authHeaders(), null)
                    .then(function (res) {
                        var data = parseJsonSafe(res.text) || {};
                        if (!res.ok) {
                            throw new Error(data.errorCode || ('Failed to fetch Capital.com markets (HTTP ' + res.status + ')'));
                        }
                        var details = data.marketDetails || [];
                        return details.map(function (m) {
                            var inst = m.instrument || {};
                            var snap = m.snapshot || {};
                            var rules = m.dealingRules || {};
                            var bid = Number(snap.bid || 0);
                            var ask = Number(snap.offer || bid);
                            var meta = inferDecimalsAndPip(inst.epic, bid);
                            return {
                                code: inst.epic,
                                displayName: inst.name || inst.epic,
                                category: inferCategory(inst.epic, inst.name, inst.type),
                                canonicalKey: canonicalizeSymbol(inst.epic, inst.name),
                                minLot: Number((rules.minDealSize && rules.minDealSize.value) || 0.01),
                                lotStep: Number((rules.minSizeIncrement && rules.minSizeIncrement.value) || 0.01),
                                pipSize: meta.pipSize,
                                decimals: meta.decimals,
                                bid: bid,
                                ask: ask,
                                spread: Number(Math.abs(ask - bid).toFixed(meta.decimals))
                            };
                        });
                    });
            },

            subscribeTicks: function (symbolCode, onTick) {
                if (pollTimer) clearInterval(pollTimer);
                function fetchOnce() {
                    httpRequest('GET', baseUrl + '/markets/' + encodeURIComponent(symbolCode), authHeaders(), null)
                        .then(function (res) {
                            if (!res.ok) return;
                            var data = parseJsonSafe(res.text) || {};
                            var snap = data.snapshot || {};
                            var bid = Number(snap.bid || 0);
                            var ask = Number(snap.offer || bid);
                            var meta = inferDecimalsAndPip(symbolCode, bid);
                            if (bid > 0) {
                                onTick({
                                    symbol: symbolCode,
                                    bid: bid,
                                    ask: ask,
                                    spread: Number(Math.abs(ask - bid).toFixed(meta.decimals)),
                                    timestamp: Date.now()
                                });
                            }
                        })
                        .catch(function () {});
                }
                fetchOnce();
                pollTimer = setInterval(fetchOnce, 2200);
                return Promise.resolve();
            },

            unsubscribeTicks: function () {
                if (pollTimer) clearInterval(pollTimer);
                pollTimer = null;
            },

            placeOrder: function (order) {
                var payload = {
                    epic: order.symbol,
                    direction: order.side === 'BUY' ? 'BUY' : 'SELL',
                    size: Number(order.lotSize || 0.1),
                    guaranteedStop: false
                };
                if (order.slDistance && order.slDistance > 0) payload.stopDistance = order.slDistance;
                if (order.tpDistance && order.tpDistance > 0) payload.profitDistance = order.tpDistance;

                return httpRequest('POST', baseUrl + '/positions', authHeaders(), payload).then(function (res) {
                    var data = parseJsonSafe(res.text) || {};
                    if (!res.ok) {
                        throw new Error(data.errorCode || data.message || ('Capital.com order rejected (HTTP ' + res.status + ')'));
                    }
                    var ref = data.dealReference || ('CAP-' + Date.now());
                    return {
                        ticketId: String(ref),
                        symbol: order.symbol,
                        side: order.side,
                        lotSize: order.lotSize,
                        entryPrice: Number(order.referencePrice || 0),
                        statusMessage: 'Filled Ref #' + ref + ' on Capital.com'
                    };
                });
            },

            closePosition: function (ticketId) {
                return httpRequest('DELETE', baseUrl + '/positions/' + encodeURIComponent(ticketId), authHeaders(), null)
                    .then(function (res) {
                        var data = parseJsonSafe(res.text) || {};
                        if (!res.ok) {
                            throw new Error(data.errorCode || ('Capital.com close failed (HTTP ' + res.status + ')'));
                        }
                        return {
                            ticketId: String(ticketId),
                            realizedPnl: 0,
                            closePrice: 0,
                            statusMessage: 'Closed #' + ticketId + ' on Capital.com'
                        };
                    });
            },

            getOpenPositions: function () {
                return httpRequest('GET', baseUrl + '/positions', authHeaders(), null).then(function (res) {
                    var data = parseJsonSafe(res.text) || {};
                    if (!res.ok) return [];
                    return (data.positions || []).map(function (p) {
                        var pos = p.position || {};
                        var mkt = p.market || {};
                        return {
                            ticket: String(pos.dealId || pos.dealReference || ''),
                            symbol: mkt.epic || '',
                            side: pos.direction || 'BUY',
                            lotSize: Number(pos.size || 0),
                            entryPrice: Number(pos.level || 0),
                            pnl: Number(pos.upl || 0)
                        };
                    });
                });
            },

            getAccountBalance: function () {
                return httpRequest('GET', baseUrl + '/accounts', authHeaders(), null).then(function (res) {
                    var data = parseJsonSafe(res.text) || {};
                    var acc = (data.accounts && data.accounts[0]) || {};
                    var bal = acc.balance || {};
                    return {
                        balance: Number(bal.balance || 0),
                        equity: Number(bal.balance || 0) + Number(bal.profitLoss || 0),
                        currency: acc.currency || 'USD',
                        unrealizedPnl: Number(bal.profitLoss || 0)
                    };
                });
            }
        };
    }

    // =========================================================================
    // PROVIDER 3: OANDA v20 PRACTICE / LIVE REST API
    // =========================================================================
    function createOandaProvider() {
        var baseUrl = '';
        var token = '';
        var accountId = '';
        var pollTimer = null;

        function authHeaders() {
            return {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + token
            };
        }

        return {
            connect: function (cfg) {
                token = String(cfg.accessToken || '').trim();
                accountId = String(cfg.accountId || '').trim();
                if (!token || !accountId) {
                    return Promise.reject(new Error('OANDA v20 requires Access Token and Account ID.'));
                }
                baseUrl = cfg.mode === 'Live'
                    ? 'https://api-fxtrade.oanda.com/v3'
                    : 'https://api-fxpractice.oanda.com/v3';

                return httpRequest('GET', baseUrl + '/accounts/' + encodeURIComponent(accountId) + '/summary', authHeaders(), null)
                    .then(function (res) {
                        var data = parseJsonSafe(res.text) || {};
                        if (!res.ok) {
                            throw new Error(data.errorMessage || ('OANDA auth failed (HTTP ' + res.status + ')'));
                        }
                        var acc = data.account || {};
                        return {
                            provider: 'OANDA v20',
                            accountId: acc.id || accountId,
                            currency: acc.currency || 'USD',
                            balance: Number(acc.balance || 0),
                            equity: Number(acc.NAV || acc.balance || 0),
                            mode: cfg.mode || 'Demo',
                            server: cfg.mode === 'Live' ? 'api-fxtrade.oanda.com' : 'api-fxpractice.oanda.com'
                        };
                    });
            },

            disconnect: function () {
                if (pollTimer) clearInterval(pollTimer);
                pollTimer = null;
                token = '';
                accountId = '';
            },

            getAvailableSymbols: function () {
                return httpRequest('GET', baseUrl + '/accounts/' + encodeURIComponent(accountId) + '/instruments', authHeaders(), null)
                    .then(function (res) {
                        var data = parseJsonSafe(res.text) || {};
                        if (!res.ok) {
                            throw new Error(data.errorMessage || ('OANDA instruments fetch failed (HTTP ' + res.status + ')'));
                        }
                        var mapped = (data.instruments || []).map(function (inst) {
                            var pipLoc = Number(inst.pipLocation || -4);
                            var pipSize = Math.pow(10, pipLoc);
                            var decimals = Number(inst.displayPrecision || Math.abs(pipLoc) + 1);
                            return {
                                code: inst.name,
                                displayName: inst.displayName || inst.name,
                                category: inferCategory(inst.name, inst.displayName, inst.type),
                                canonicalKey: canonicalizeSymbol(inst.name, inst.displayName),
                                minLot: Math.max(0.01, Number(inst.minimumTradeSize || 1) / 100000),
                                lotStep: 0.01,
                                pipSize: pipSize,
                                decimals: decimals,
                                bid: 0,
                                ask: 0,
                                spread: 0
                            };
                        });
                        var priority = ['XAUUSD', 'XAGUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'BTCUSD', 'US30', 'NAS100'];
                        mapped.sort(function (a, b) {
                            var ia = priority.indexOf(a.canonicalKey);
                            var ib = priority.indexOf(b.canonicalKey);
                            if (ia !== -1 && ib !== -1) return ia - ib;
                            if (ia !== -1) return -1;
                            if (ib !== -1) return 1;
                            return a.displayName.localeCompare(b.displayName);
                        });
                        return mapped.slice(0, 60);
                    });
            },

            subscribeTicks: function (symbolCode, onTick) {
                if (pollTimer) clearInterval(pollTimer);
                function fetchOnce() {
                    var url = baseUrl + '/accounts/' + encodeURIComponent(accountId) + '/pricing?instruments=' + encodeURIComponent(symbolCode);
                    httpRequest('GET', url, authHeaders(), null)
                        .then(function (res) {
                            if (!res.ok) return;
                            var data = parseJsonSafe(res.text) || {};
                            var p = (data.prices && data.prices[0]) || null;
                            if (!p) return;
                            var bid = Number((p.bids && p.bids[0] && p.bids[0].price) || 0);
                            var ask = Number((p.asks && p.asks[0] && p.asks[0].price) || bid);
                            var meta = inferDecimalsAndPip(symbolCode, bid);
                            if (bid > 0) {
                                onTick({
                                    symbol: symbolCode,
                                    bid: bid,
                                    ask: ask,
                                    spread: Number(Math.abs(ask - bid).toFixed(meta.decimals)),
                                    timestamp: Date.now()
                                });
                            }
                        })
                        .catch(function () {});
                }
                fetchOnce();
                pollTimer = setInterval(fetchOnce, 2000);
                return Promise.resolve();
            },

            unsubscribeTicks: function () {
                if (pollTimer) clearInterval(pollTimer);
                pollTimer = null;
            },

            placeOrder: function (order) {
                var isMetalOrIndex = order.symbol.indexOf('XAU') !== -1 || order.symbol.indexOf('XAG') !== -1 || order.symbol.indexOf('US30') !== -1 || order.symbol.indexOf('NAS') !== -1;
                var rawUnits = isMetalOrIndex
                    ? Math.max(1, Math.round(Number(order.lotSize || 0.1) * 10))
                    : Math.max(100, Math.round(Number(order.lotSize || 0.1) * 10000));
                var units = order.side === 'BUY' ? String(rawUnits) : String(-rawUnits);

                var orderPayload = {
                    order: {
                        type: 'MARKET',
                        instrument: order.symbol,
                        units: units,
                        timeInForce: 'FOK',
                        positionFill: 'DEFAULT'
                    }
                };
                if (order.slPrice && order.slPrice > 0) {
                    orderPayload.order.stopLossOnFill = { price: String(order.slPrice) };
                }
                if (order.tpPrice && order.tpPrice > 0) {
                    orderPayload.order.takeProfitOnFill = { price: String(order.tpPrice) };
                }

                return httpRequest('POST', baseUrl + '/accounts/' + encodeURIComponent(accountId) + '/orders', authHeaders(), orderPayload)
                    .then(function (res) {
                        var data = parseJsonSafe(res.text) || {};
                        if (!res.ok) {
                            throw new Error(data.errorMessage || ('OANDA order rejected (HTTP ' + res.status + ')'));
                        }
                        if (data.orderCancelTransaction) {
                            throw new Error('OANDA cancelled order: ' + (data.orderCancelTransaction.reason || 'Rejected'));
                        }
                        var fill = data.orderFillTransaction || {};
                        var ticketId = (fill.tradeOpened && fill.tradeOpened.tradeID) || fill.id || String(Date.now());
                        return {
                            ticketId: String(ticketId),
                            symbol: order.symbol,
                            side: order.side,
                            lotSize: order.lotSize,
                            entryPrice: Number(fill.price || 0),
                            statusMessage: 'Filled Ticket #' + ticketId + ' @ ' + (fill.price || 'MKT') + ' (OANDA)'
                        };
                    });
            },

            closePosition: function (ticketId) {
                return httpRequest(
                    'PUT',
                    baseUrl + '/accounts/' + encodeURIComponent(accountId) + '/trades/' + encodeURIComponent(ticketId) + '/close',
                    authHeaders(),
                    { units: 'ALL' }
                ).then(function (res) {
                    var data = parseJsonSafe(res.text) || {};
                    if (!res.ok) {
                        throw new Error(data.errorMessage || ('OANDA close failed (HTTP ' + res.status + ')'));
                    }
                    var fill = data.orderFillTransaction || {};
                    return {
                        ticketId: String(ticketId),
                        realizedPnl: Number(fill.pl || 0),
                        closePrice: Number(fill.price || 0),
                        statusMessage: 'Closed #' + ticketId + ' (P&L ' + Number(fill.pl || 0).toFixed(2) + ')'
                    };
                });
            },

            getOpenPositions: function () {
                return httpRequest('GET', baseUrl + '/accounts/' + encodeURIComponent(accountId) + '/openTrades', authHeaders(), null)
                    .then(function (res) {
                        var data = parseJsonSafe(res.text) || {};
                        if (!res.ok) return [];
                        return (data.trades || []).map(function (t) {
                            var units = Number(t.currentUnits || 0);
                            return {
                                ticket: String(t.id),
                                symbol: t.instrument,
                                side: units >= 0 ? 'BUY' : 'SELL',
                                lotSize: Number((Math.abs(units) / 10000).toFixed(2)),
                                entryPrice: Number(t.price || 0),
                                pnl: Number(t.unrealizedPL || 0)
                            };
                        });
                    });
            },

            getAccountBalance: function () {
                return httpRequest('GET', baseUrl + '/accounts/' + encodeURIComponent(accountId) + '/summary', authHeaders(), null)
                    .then(function (res) {
                        var data = parseJsonSafe(res.text) || {};
                        var acc = data.account || {};
                        return {
                            balance: Number(acc.balance || 0),
                            equity: Number(acc.NAV || acc.balance || 0),
                            currency: acc.currency || 'USD',
                            unrealizedPnl: Number(acc.unrealizedPL || 0)
                        };
                    });
            },

            getHistoricalCandles: function (params) {
                var granMap = { M1: 'M1', M5: 'M5', M15: 'M15', H1: 'H1', H4: 'H4', D1: 'D' };
                var gran = granMap[params.timeframe] || 'M5';
                var qs = 'granularity=' + encodeURIComponent(gran) + '&price=M';
                if (params.from && params.to) {
                    qs += '&from=' + encodeURIComponent(params.from) + '&to=' + encodeURIComponent(params.to);
                } else {
                    var hours = Math.max(1, Number(params.hours || 48));
                    var count = Math.min(500, Math.max(30, Math.round(hours * (gran === 'M1' ? 60 : gran === 'M5' ? 12 : gran === 'M15' ? 4 : gran === 'H1' ? 1 : 0.25))));
                    qs += '&count=' + count;
                }
                return httpRequest(
                    'GET',
                    baseUrl + '/instruments/' + encodeURIComponent(params.symbol) + '/candles?' + qs,
                    authHeaders(),
                    null
                ).then(function (res) {
                    var data = parseJsonSafe(res.text) || {};
                    if (!res.ok) {
                        throw new Error(data.errorMessage || ('OANDA candles error (HTTP ' + res.status + ')'));
                    }
                    return normalizeCandles(data.candles || []);
                });
            }
        };
    }

    // =========================================================================
    // PROVIDER 0: TICKERALL MULTI-BROKER MT5 API (PRIMARY, HIDDEN CONFIG)
    // =========================================================================
    function generateIdempotencyKey() {
        if (window.crypto && typeof window.crypto.randomUUID === 'function') {
            return window.crypto.randomUUID();
        }
        var bytes = new Uint8Array(16);
        if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
            window.crypto.getRandomValues(bytes);
        } else {
            for (var i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
        }
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        var hex = Array.from(bytes).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
        return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
    }

    function createTickerAllProvider() {
        var baseUrl = 'https://api.tickerall.com';
        var apiKey = '';
        var accountId = '';
        var sessionId = '';
        var pollTimer = null;
        var streamWs = null;

        function authHeaders(withIdempotency) {
            var h = {
                'Authorization': 'Bearer ' + String(apiKey || '').trim(),
                'Content-Type': 'application/json'
            };
            if (withIdempotency) {
                h['Idempotency-Key'] = generateIdempotencyKey();
            }
            return h;
        }

        function formatHttpError(res) {
            var rawText = String((res && res.text) || '').trim();
            if (rawText) {
                return 'HTTP ' + res.status + ': ' + rawText;
            }
            return 'HTTP ' + res.status + ' (empty response)';
        }

        function closeStreamAndPoll() {
            if (pollTimer) clearInterval(pollTimer);
            pollTimer = null;
            if (streamWs) {
                try { streamWs.onclose = null; streamWs.onerror = null; streamWs.close(); } catch (_) {}
            }
            streamWs = null;
        }

        return {
            connect: function (cfg) {
                var appCfg = window.PipTraderConfig;
                var rawBase = (appCfg && typeof appCfg.getTickerAllBaseUrl === 'function' && appCfg.getTickerAllBaseUrl()) ||
                    cfg.apiBaseUrl || 'https://api.tickerall.com';
                var rawKey = (appCfg && typeof appCfg.getTickerAllApiKey === 'function' && appCfg.getTickerAllApiKey()) ||
                    cfg.apiKey || '';

                try {
                    baseUrl = validateHttpsUrl(rawBase);
                } catch (e) {
                    return Promise.reject(e);
                }
                apiKey = String(rawKey || '').trim();
                var server = String(cfg.serverName || '').trim();
                var accountRaw = String(cfg.accountNumber || cfg.login || '').trim();
                var accountNum = Number(accountRaw);
                var password = String(cfg.mt5Password || cfg.password || '');
                var mode = cfg.mode === 'Live' ? 'Live' : 'Demo';

                if (!server || !accountRaw || !password) {
                    return Promise.reject(new Error('Enter your MT5 Broker Server, Account Number, and MT5 Master Password.'));
                }
                if (!Number.isInteger(accountNum) || accountNum <= 0) {
                    return Promise.reject(new Error('MT5 Account Number must be a valid integer (digits only).'));
                }

                return httpRequest('POST', baseUrl + '/v1/sessions', authHeaders(false), {
                    broker: 'mt5',
                    server: server,
                    account: accountNum,
                    password: password,
                    terminalType: 'MOBILE'
                }).then(function (res) {
                    var data = parseJsonSafe(res.text) || {};
                    if (!res.ok) {
                        throw new Error(formatHttpError(res));
                    }
                    var sessionObj = data.session || data.data || data;
                    accountId = String(
                        sessionObj.accountId || sessionObj.account_id ||
                        data.accountId || data.account_id ||
                        sessionObj.id || data.id || accountRaw
                    );
                    sessionId = String(sessionObj.sessionId || sessionObj.session_id || data.sessionId || sessionObj.id || '');
                    var bal = Number(sessionObj.balance != null ? sessionObj.balance : (data.balance || 0));
                    var eq = Number(sessionObj.equity != null ? sessionObj.equity : (data.equity != null ? data.equity : bal));
                    return {
                        provider: 'MT5 Live Bridge',
                        accountId: accountId,
                        sessionId: sessionId,
                        login: accountRaw,
                        currency: sessionObj.currency || data.currency || 'USD',
                        balance: bal,
                        equity: eq,
                        mode: mode,
                        server: server
                    };
                });
            },

            restoreSession: function (saved) {
                var appCfg = window.PipTraderConfig;
                var rawBase = (appCfg && typeof appCfg.getTickerAllBaseUrl === 'function' && appCfg.getTickerAllBaseUrl()) ||
                    'https://api.tickerall.com';
                var rawKey = (appCfg && typeof appCfg.getTickerAllApiKey === 'function' && appCfg.getTickerAllApiKey()) || '';
                try {
                    baseUrl = validateHttpsUrl(rawBase);
                } catch (e) {
                    return Promise.reject(e);
                }
                apiKey = String(rawKey || '').trim();
                var savedAccountId = String((saved && saved.accountId) || '').trim();
                var savedServer = String((saved && saved.server) || '').trim();
                var savedMode = (saved && saved.mode) === 'Live' ? 'Live' : 'Demo';
                if (!apiKey || apiKey.indexOf('PASTE_') === 0 || !savedAccountId || !savedServer) {
                    return Promise.reject(new Error('No saved MT5 session to restore.'));
                }
                accountId = savedAccountId;
                sessionId = String((saved && saved.sessionId) || '');

                return httpRequest(
                    'GET',
                    baseUrl + '/v1/accounts/' + encodeURIComponent(accountId) + '/account',
                    authHeaders(false),
                    null
                ).then(function (res) {
                    if (res.status === 404) {
                        return httpRequest('GET', baseUrl + '/v1/accounts/' + encodeURIComponent(accountId), authHeaders(false), null);
                    }
                    return res;
                }).then(function (res) {
                    if (!res.ok) {
                        throw new Error(formatHttpError(res));
                    }
                    var data = parseJsonSafe(res.text) || {};
                    var acc = data.account || data.data || data;
                    var bal = Number(acc.balance != null ? acc.balance : 0);
                    var eq = Number(acc.equity != null ? acc.equity : bal);
                    return {
                        provider: 'MT5 Live Bridge',
                        accountId: accountId,
                        sessionId: sessionId,
                        login: String((saved && saved.account) || accountId),
                        currency: acc.currency || 'USD',
                        balance: bal,
                        equity: eq,
                        mode: savedMode,
                        server: savedServer
                    };
                });
            },

            disconnect: function () {
                closeStreamAndPoll();
                if (baseUrl && apiKey && sessionId) {
                    httpRequest('DELETE', baseUrl + '/v1/sessions/' + encodeURIComponent(sessionId), authHeaders(false), null).catch(function () {});
                }
                apiKey = '';
                accountId = '';
                sessionId = '';
            },

            getAvailableSymbols: function () {
                return httpRequest('GET', baseUrl + '/v1/accounts/' + encodeURIComponent(accountId) + '/symbols', authHeaders(false), null)
                    .then(function (res) {
                        var data = parseJsonSafe(res.text) || {};
                        if (!res.ok) {
                            throw new Error(formatHttpError(res));
                        }
                        var items = Array.isArray(data) ? data : (data.symbols || data.data || data.instruments || []);
                        return items.map(function (s) {
                            var code = typeof s === 'string' ? s : (s.symbol || s.name || s.code || '');
                            var desc = (s && (s.description || s.displayName || s.path)) || code;
                            var bid = Number((s && s.bid) || 0);
                            var ask = Number((s && s.ask) || bid);
                            var meta = inferDecimalsAndPip(code, bid);
                            var digits = Number((s && (s.digits != null ? s.digits : s.decimals)) || meta.decimals);
                            return {
                                code: code,
                                displayName: desc,
                                category: inferCategory(code, desc, s && (s.category || s.assetClass || s.group)),
                                canonicalKey: canonicalizeSymbol(code, desc),
                                minLot: Number((s && (s.minLot || s.volumeMin || s.volume_min)) || 0.01),
                                lotStep: Number((s && (s.lotStep || s.volumeStep || s.volume_step)) || 0.01),
                                pipSize: Number((s && (s.pipSize || s.point)) || meta.pipSize),
                                decimals: digits,
                                bid: bid,
                                ask: ask,
                                spread: Number(Math.abs(ask - bid).toFixed(digits))
                            };
                        }).filter(function (item) { return Boolean(item.code); });
                    });
            },

            subscribeTicks: function (symbolCode, onTick) {
                closeStreamAndPoll();

                function emitQuote(bid, ask) {
                    var meta = inferDecimalsAndPip(symbolCode, bid);
                    onTick({
                        symbol: symbolCode,
                        bid: bid,
                        ask: ask || bid,
                        spread: Number(Math.abs((ask || bid) - bid).toFixed(meta.decimals)),
                        timestamp: Date.now()
                    });
                }

                function startFallbackPoll() {
                    if (pollTimer) return;
                    function fetchOnce() {
                        httpRequest(
                            'GET',
                            baseUrl + '/v1/accounts/' + encodeURIComponent(accountId) + '/quotes?symbol=' + encodeURIComponent(symbolCode),
                            authHeaders(false),
                            null
                        ).then(function (res) {
                            if (res.ok) {
                                var q = parseJsonSafe(res.text) || {};
                                var payload = q.quote || q.data || q;
                                var bid = Number(payload.bid || payload.price || 0);
                                var ask = Number(payload.ask || bid);
                                if (bid > 0) {
                                    emitQuote(bid, ask);
                                    return;
                                }
                            }
                            return httpRequest(
                                'GET',
                                baseUrl + '/v1/accounts/' + encodeURIComponent(accountId) + '/candles?symbol=' + encodeURIComponent(symbolCode) + '&timeframe=M1&hours=1',
                                authHeaders(false),
                                null
                            ).then(function (cRes) {
                                if (!cRes.ok) return;
                                var cData = parseJsonSafe(cRes.text) || {};
                                var candles = normalizeCandles(Array.isArray(cData) ? cData : (cData.candles || cData.data || []));
                                if (candles.length) {
                                    var last = candles[candles.length - 1];
                                    emitQuote(last.close, last.close);
                                }
                            });
                        }).catch(function () {});
                    }
                    fetchOnce();
                    pollTimer = setInterval(fetchOnce, 2500);
                }

                // Primary: Live WebSocket stream wss://api.tickerall.com/v1/stream?token=...
                try {
                    var wsBase = baseUrl.replace(/^https:/i, 'wss:');
                    var wsUrl = wsBase + '/v1/stream?token=' + encodeURIComponent(apiKey) +
                        '&accountId=' + encodeURIComponent(accountId) +
                        '&symbol=' + encodeURIComponent(symbolCode);
                    streamWs = new WebSocket(wsUrl);
                    streamWs.onopen = function () {
                        try {
                            streamWs.send(JSON.stringify({
                                action: 'subscribe',
                                type: 'subscribe',
                                accountId: accountId,
                                symbol: symbolCode
                            }));
                        } catch (_) {}
                    };
                    streamWs.onmessage = function (ev) {
                        var msg = parseJsonSafe(ev.data);
                        if (!msg) return;
                        var tick = msg.tick || msg.quote || msg.data || msg;
                        var tickSym = tick.symbol || msg.symbol;
                        if (tickSym && tickSym !== symbolCode) return;
                        var bid = Number(tick.bid || tick.price || tick.close || 0);
                        var ask = Number(tick.ask || bid);
                        if (bid > 0) {
                            emitQuote(bid, ask);
                        }
                    };
                    streamWs.onerror = function () {
                        startFallbackPoll();
                    };
                    streamWs.onclose = function () {
                        if (apiKey && accountId) startFallbackPoll();
                    };
                } catch (_) {
                    startFallbackPoll();
                }

                return Promise.resolve();
            },

            unsubscribeTicks: function () {
                closeStreamAndPoll();
            },

            placeOrder: function (order) {
                var body = {
                    symbol: order.symbol,
                    side: order.side,
                    type: 'MARKET',
                    volume: Number(order.lotSize || 0.01)
                };
                if (order.slPrice && order.slPrice > 0) body.stopLoss = order.slPrice;
                if (order.tpPrice && order.tpPrice > 0) body.takeProfit = order.tpPrice;

                return httpRequest(
                    'POST',
                    baseUrl + '/v1/accounts/' + encodeURIComponent(accountId) + '/orders',
                    authHeaders(true),
                    body
                ).then(function (res) {
                    var data = parseJsonSafe(res.text) || {};
                    if (!res.ok) {
                        throw new Error(formatHttpError(res));
                    }
                    var ord = data.order || data.data || data;
                    var ticket = ord.ticket || ord.ticketId || ord.orderId || ord.positionId || ord.id || String(Date.now());
                    var fillPrice = Number(ord.price || ord.openPrice || ord.fillPrice || order.referencePrice || 0);
                    return {
                        ticketId: String(ticket),
                        symbol: order.symbol,
                        side: order.side,
                        lotSize: order.lotSize,
                        entryPrice: fillPrice,
                        statusMessage: 'Filled Ticket #' + ticket + ' @ ' + (fillPrice || 'MKT')
                    };
                });
            },

            closePosition: function (ticketId) {
                var closeUrl = baseUrl + '/v1/accounts/' + encodeURIComponent(accountId) + '/positions/' + encodeURIComponent(ticketId);
                return httpRequest('DELETE', closeUrl, authHeaders(true), null)
                    .then(function (res) {
                        if (res.status === 404 || res.status === 405) {
                            return httpRequest('POST', closeUrl + '/close', authHeaders(true), {});
                        }
                        return res;
                    })
                    .then(function (res) {
                        var data = parseJsonSafe(res.text) || {};
                        if (!res.ok) {
                            throw new Error(formatHttpError(res));
                        }
                        var pos = data.position || data.data || data;
                        return {
                            ticketId: String(ticketId),
                            realizedPnl: Number(pos.profit || pos.realizedPnl || pos.pnl || 0),
                            closePrice: Number(pos.closePrice || pos.price || 0),
                            statusMessage: 'Closed Ticket #' + ticketId
                        };
                    });
            },

            getOpenPositions: function () {
                return httpRequest(
                    'GET',
                    baseUrl + '/v1/accounts/' + encodeURIComponent(accountId) + '/positions',
                    authHeaders(false),
                    null
                ).then(function (res) {
                    var data = parseJsonSafe(res.text) || {};
                    if (!res.ok) return [];
                    var list = Array.isArray(data) ? data : (data.positions || data.data || []);
                    return list.map(function (p) {
                        return {
                            ticket: String(p.ticket || p.id || p.positionId || ''),
                            symbol: p.symbol || '',
                            side: String(p.side || p.type || 'BUY').toUpperCase().indexOf('SELL') !== -1 ? 'SELL' : 'BUY',
                            lot: Number(p.volume || p.lotSize || p.lots || 0.01),
                            entry: Number(p.openPrice || p.entryPrice || p.priceOpen || 0),
                            pnl: Number(p.profit || p.unrealizedPnl || p.pnl || 0)
                        };
                    }).filter(function (p) { return Boolean(p.ticket); });
                });
            },

            getAccountBalance: function () {
                return httpRequest(
                    'GET',
                    baseUrl + '/v1/accounts/' + encodeURIComponent(accountId) + '/account',
                    authHeaders(false),
                    null
                ).then(function (res) {
                    if (res.status === 404) {
                        return httpRequest('GET', baseUrl + '/v1/accounts/' + encodeURIComponent(accountId), authHeaders(false), null);
                    }
                    return res;
                }).then(function (res) {
                    var data = parseJsonSafe(res.text) || {};
                    var acc = data.account || data.data || data;
                    return {
                        balance: Number(acc.balance || 0),
                        equity: Number(acc.equity != null ? acc.equity : (acc.balance || 0)),
                        currency: acc.currency || 'USD',
                        unrealizedPnl: Number(acc.profit || acc.unrealizedPnl || 0)
                    };
                });
            },

            getHistoricalCandles: function (params) {
                var symbol = String(params.symbol || '').trim();
                var timeframe = String(params.timeframe || 'M5').trim().toUpperCase();
                var qs = 'symbol=' + encodeURIComponent(symbol) + '&timeframe=' + encodeURIComponent(timeframe);
                if (params.from && params.to) {
                    qs += '&from=' + encodeURIComponent(params.from) + '&to=' + encodeURIComponent(params.to);
                } else {
                    qs += '&hours=' + encodeURIComponent(String(Math.max(1, Number(params.hours || 48))));
                }
                return httpRequest(
                    'GET',
                    baseUrl + '/v1/accounts/' + encodeURIComponent(accountId) + '/candles?' + qs,
                    authHeaders(false),
                    null
                ).then(function (res) {
                    var data = parseJsonSafe(res.text) || {};
                    if (!res.ok) {
                        throw new Error(formatHttpError(res));
                    }
                    var rawList = Array.isArray(data) ? data : (data.candles || data.data || data.bars || []);
                    return normalizeCandles(rawList);
                });
            }
        };
    }

    // =========================================================================
    // PROVIDER 4: METARPC MT5 REST API (PRIMARY ACTIVE PROVIDER)
    // Base URL: https://metarpc-proxy.hommiebrian23.workers.dev
    // Required Headers on EVERY request: APIKey, id, Accept: application/json
    // =========================================================================
    var METARPC_BASE_URL = 'https://metarpc-proxy.hommiebrian23.workers.dev';
    var DEFAULT_METARPC_TERMINAL_ID = 'mt5_live_c138d2813e346e8c410cf3e1d354226a';

    function joinMetaRpcUrl(path) {
        var cleanBase = METARPC_BASE_URL.replace(/\/+$/, '');
        var cleanPath = '/' + String(path || '').trim().replace(/^\/+/, '');
        return cleanBase + cleanPath;
    }

    function extractMetaRpcErrorDetail(res) {
        var rawText = String((res && res.text) || '').trim();
        if (!rawText) return '';
        var parsed = parseJsonSafe(rawText);
        if (parsed && typeof parsed === 'object') {
            var detail = parsed.message || parsed.Message || parsed.error || parsed.Error || parsed.detail || parsed.Detail || parsed.description || parsed.code;
            if (typeof detail === 'string' && detail.trim()) return detail.trim();
            if (detail != null) {
                try { return JSON.stringify(detail); } catch (_) {}
            }
        }
        if (/^<!doctype html|^<html/i.test(rawText)) {
            var titleMatch = rawText.match(/<title[^>]*>([^<]+)<\/title>/i);
            return titleMatch ? titleMatch[1].trim() : 'HTML error page returned by MetaRPC';
        }
        return rawText.length > 260 ? rawText.slice(0, 260) + '...' : rawText;
    }

    function createClassifiedMetaRpcError(code, label, detail) {
        var msg = detail ? (label + ' — ' + detail) : label;
        var err = new Error(msg);
        err.bridgeErrorCode = code;
        err.bridgeErrorLabel = label;
        return err;
    }

    function classifyMetaRpcHttpFailure(endpointLabel, res) {
        var status = Number((res && res.status) || 0);
        var detail = extractMetaRpcErrorDetail(res);

        if (status === 401 || status === 403) {
            return createClassifiedMetaRpcError(
                'INVALID_API_KEY',
                'Invalid API Key (' + status + ')',
                detail || 'Check your MetaRPC APIKey in API Settings.'
            );
        }
        if (status === 404 || status === 500 || status === 502 || status === 503 || status === 504) {
            return createClassifiedMetaRpcError(
                'TERMINAL_DISCONNECTED',
                'Terminal Disconnected or Invalid Terminal ID (' + status + ')',
                detail || 'Verify your MetaRPC Terminal ID and ensure your MT5 terminal session is active.'
            );
        }
        return createClassifiedMetaRpcError(
            'METARPC_ERROR',
            endpointLabel + ' failed (HTTP ' + status + ')',
            detail || 'Unexpected response from MetaRPC.'
        );
    }

    function classifyMetaRpcNetworkFailure(err) {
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
            return createClassifiedMetaRpcError(
                'NETWORK_CORS_ERROR',
                'Network / CORS Error',
                'Could not reach ' + METARPC_BASE_URL + ' (' + raw + '). Check internet access or CORS headers if running in a browser.'
            );
        }
        return err instanceof Error ? err : new Error(raw);
    }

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

    function pickField(obj, keys) {
        if (!obj || typeof obj !== 'object') return undefined;
        for (var i = 0; i < keys.length; i++) {
            if (obj[keys[i]] !== undefined && obj[keys[i]] !== null) {
                return obj[keys[i]];
            }
        }
        return undefined;
    }

    function createMetaRpcProvider() {
        var apiKey = '';
        var terminalId = DEFAULT_METARPC_TERMINAL_ID;
        var pollTimer = null;

        function resolveCredentials(cfg) {
            var appCfg = window.PipTraderConfig;
            var rawKey = (cfg && cfg.apiKey !== undefined)
                ? cfg.apiKey
                : (apiKey || (appCfg && typeof appCfg.getMetaRpcApiKey === 'function' && appCfg.getMetaRpcApiKey()) || '');
            var rawId = (cfg && cfg.terminalId !== undefined)
                ? cfg.terminalId
                : (terminalId || (appCfg && typeof appCfg.getMetaRpcTerminalId === 'function' && appCfg.getMetaRpcTerminalId()) || DEFAULT_METARPC_TERMINAL_ID);

            var cleanKey = String(rawKey || '').trim();
            if (cleanKey === 'YOUR_METARPC_API_KEY') cleanKey = '';
            var cleanId = String(rawId || '').trim();

            if (!cleanKey) {
                throw createClassifiedMetaRpcError(
                    'INVALID_API_KEY',
                    'Invalid API Key (Missing)',
                    'Enter your MetaRPC APIKey in API Settings before connecting.'
                );
            }
            if (!cleanId) {
                throw createClassifiedMetaRpcError(
                    'TERMINAL_DISCONNECTED',
                    'Invalid Terminal ID (Missing)',
                    'Enter your MetaRPC Terminal ID in API Settings before connecting.'
                );
            }
            return { apiKey: cleanKey, terminalId: cleanId };
        }

        function buildHeaders(creds) {
            var key = creds && creds.apiKey != null ? String(creds.apiKey).trim() : String(apiKey || '').trim();
            var id = creds && creds.terminalId != null ? String(creds.terminalId).trim() : String(terminalId || '').trim();
            return {
                'APIKey': key,
                'id': id,
                'Accept': 'application/json'
            };
        }

        function metaRpcGet(path, creds) {
            var fullUrl = joinMetaRpcUrl(path);
            return httpRequest('GET', fullUrl, buildHeaders(creds), null).catch(function (err) {
                throw classifyMetaRpcNetworkFailure(err);
            });
        }

        function parseAccountSummary(raw, activeTerminalId, fallbackMode) {
            var acc = (raw && (raw.account || raw.AccountSummary || raw.data || raw.result)) || raw;
            if (!acc || typeof acc !== 'object') {
                throw createClassifiedMetaRpcError(
                    'TERMINAL_DISCONNECTED',
                    'Terminal Disconnected or Invalid Terminal ID',
                    'MetaRPC AccountSummary returned invalid JSON.'
                );
            }

            var rawBal = pickField(acc, ['balance', 'Balance']);
            var rawEq = pickField(acc, ['equity', 'Equity']);
            var hasValidNumbers = (rawBal !== undefined && isFinite(Number(rawBal))) ||
                (rawEq !== undefined && isFinite(Number(rawEq)));

            if (!hasValidNumbers) {
                var errHint = pickField(acc, ['message', 'Message', 'error', 'Error', 'detail']);
                throw createClassifiedMetaRpcError(
                    'TERMINAL_DISCONNECTED',
                    'Terminal Disconnected or Invalid Terminal ID',
                    errHint ? String(errHint) : 'AccountSummary response did not contain valid balance/equity data.'
                );
            }

            var bal = Number(rawBal !== undefined ? rawBal : rawEq);
            var eq = Number(rawEq !== undefined ? rawEq : bal);
            var margin = Number(pickField(acc, ['margin', 'Margin']) || 0);
            var freeMarginRaw = pickField(acc, ['freeMargin', 'FreeMargin', 'marginFree', 'margin_free', 'MarginFree']);
            var freeMargin = freeMarginRaw !== undefined ? Number(freeMarginRaw) : (eq - margin);
            var profitRaw = pickField(acc, ['profit', 'Profit', 'unrealizedPnl']);
            var profit = profitRaw !== undefined ? Number(profitRaw) : (eq - bal);
            var currency = String(pickField(acc, ['currency', 'Currency']) || 'USD');
            var loginRaw = pickField(acc, ['login', 'Login', 'account', 'Account', 'accountNumber']);
            var shortId = String(activeTerminalId || terminalId || 'MT5').slice(-8);
            var loginStr = loginRaw != null && String(loginRaw).trim() !== '' ? String(loginRaw) : shortId;
            var serverStr = String(pickField(acc, ['server', 'Server', 'company', 'Company', 'broker']) || 'MetaRPC MT5');
            var rawMode = String(pickField(acc, ['type', 'Type', 'tradeMode', 'trade_mode', 'mode']) || fallbackMode || '').toLowerCase();
            var mode = (rawMode.indexOf('real') !== -1 || rawMode.indexOf('live') !== -1 || String(activeTerminalId || '').indexOf('live') !== -1) ? 'Live' : 'Demo';

            return {
                provider: 'MetaRPC MT5',
                bridgeUrl: METARPC_BASE_URL,
                terminalId: activeTerminalId || terminalId,
                accountId: loginStr,
                login: loginStr,
                currency: currency,
                balance: bal,
                equity: eq,
                margin: margin,
                freeMargin: freeMargin,
                unrealizedPnl: profit,
                mode: mode,
                server: serverStr
            };
        }

        function normalizeMetaRpcCandles(rawList) {
            if (!Array.isArray(rawList)) return [];
            var mapped = rawList.map(function (c) {
                if (!c || typeof c !== 'object') return null;
                return {
                    time: pickField(c, ['time', 'Time', 'timestamp', 'Timestamp', 'date', 'Date', 't']),
                    open: pickField(c, ['open', 'Open', 'openPrice', 'OpenPrice', 'o']),
                    high: pickField(c, ['high', 'High', 'highPrice', 'HighPrice', 'h']),
                    low: pickField(c, ['low', 'Low', 'lowPrice', 'LowPrice', 'l']),
                    close: pickField(c, ['close', 'Close', 'closePrice', 'ClosePrice', 'c']),
                    volume: pickField(c, ['tickVolume', 'TickVolume', 'volume', 'Volume', 'v']) || 0
                };
            }).filter(Boolean);
            return normalizeCandles(mapped);
        }

        return {
            checkHealth: function (cfg) {
                var creds;
                try {
                    creds = resolveCredentials(cfg);
                } catch (e) {
                    return Promise.reject(e);
                }
                var t0 = Date.now();
                return metaRpcGet('/AccountSummary', creds).then(function (res) {
                    if (!res.ok) {
                        throw classifyMetaRpcHttpFailure('GET /AccountSummary', res);
                    }
                    var data = parseJsonSafe(res.text);
                    var account = parseAccountSummary(data, creds.terminalId, cfg && cfg.mode);
                    return {
                        ok: true,
                        status: res.status,
                        latencyMs: Date.now() - t0,
                        data: data,
                        account: account,
                        bridgeUrl: METARPC_BASE_URL
                    };
                });
            },

            connect: function (cfg) {
                var options = cfg || {};
                var creds;
                try {
                    creds = resolveCredentials(options);
                } catch (e) {
                    return Promise.reject(e);
                }
                apiKey = creds.apiKey;
                terminalId = creds.terminalId;

                return metaRpcGet('/AccountSummary', creds).then(function (res) {
                    if (!res.ok) {
                        throw classifyMetaRpcHttpFailure('GET /AccountSummary', res);
                    }
                    var data = parseJsonSafe(res.text);
                    return parseAccountSummary(data, creds.terminalId, options.mode);
                });
            },

            restoreSession: function (saved) {
                return this.connect({
                    apiKey: (saved && saved.apiKey !== undefined) ? saved.apiKey : undefined,
                    terminalId: (saved && saved.terminalId !== undefined) ? saved.terminalId : undefined,
                    mode: saved && saved.mode
                });
            },

            disconnect: function () {
                if (pollTimer) clearInterval(pollTimer);
                pollTimer = null;
                apiKey = '';
                terminalId = DEFAULT_METARPC_TERMINAL_ID;
            },

            getAvailableSymbols: function (overrideCfg) {
                var creds;
                try {
                    creds = resolveCredentials(overrideCfg);
                } catch (e) {
                    return Promise.reject(e);
                }
                return metaRpcGet('/SymbolList', creds).then(function (res) {
                    if (!res.ok) {
                        throw classifyMetaRpcHttpFailure('GET /SymbolList', res);
                    }
                    var raw = parseJsonSafe(res.text);
                    var items = [];
                    if (Array.isArray(raw)) {
                        items = raw;
                    } else if (raw && typeof raw === 'object') {
                        if (Array.isArray(raw.symbols)) items = raw.symbols;
                        else if (Array.isArray(raw.Symbols)) items = raw.Symbols;
                        else if (Array.isArray(raw.data)) items = raw.data;
                        else {
                            items = Object.keys(raw).map(function (k) {
                                var v = raw[k];
                                if (v && typeof v === 'object') {
                                    return Object.assign({ symbol: k }, v);
                                }
                                return k;
                            });
                        }
                    }

                    var mapped = items.map(function (s) {
                        var isStr = typeof s === 'string';
                        var code = isStr ? s.trim() : String(pickField(s, ['symbol', 'Symbol', 'name', 'Name', 'code']) || '').trim();
                        if (!code) return null;
                        var desc = isStr ? code : String(pickField(s, ['description', 'Description', 'displayName', 'path', 'Path']) || code);
                        var bid = isStr ? 0 : Number(pickField(s, ['bid', 'Bid']) || 0);
                        var ask = isStr ? 0 : Number(pickField(s, ['ask', 'Ask']) || bid);
                        var meta = inferDecimalsAndPip(code, bid);
                        var digitsRaw = isStr ? undefined : pickField(s, ['digits', 'Digits', 'decimals']);
                        var digits = digitsRaw !== undefined ? Number(digitsRaw) : meta.decimals;
                        var pointRaw = isStr ? undefined : pickField(s, ['point', 'Point', 'pipSize']);
                        var point = pointRaw !== undefined ? Number(pointRaw) : meta.pipSize;
                        var pipSize = point > 0 ? (digits === 5 || digits === 3 ? point * 10 : point) : meta.pipSize;
                        var minLot = isStr ? 0.01 : Number(pickField(s, ['volumeMin', 'VolumeMin', 'volume_min', 'minLot', 'lotsMin']) || 0.01);
                        var lotStep = isStr ? 0.01 : Number(pickField(s, ['volumeStep', 'VolumeStep', 'volume_step', 'lotStep', 'lotsStep']) || 0.01);
                        return {
                            code: code,
                            displayName: desc,
                            category: inferCategory(code, desc, !isStr ? pickField(s, ['category', 'path', 'Path']) : ''),
                            canonicalKey: canonicalizeSymbol(code, desc),
                            minLot: minLot > 0 ? minLot : 0.01,
                            lotStep: lotStep > 0 ? lotStep : 0.01,
                            pipSize: pipSize,
                            decimals: digits,
                            bid: bid,
                            ask: ask,
                            spread: bid > 0 && ask > 0 ? Number(Math.abs(ask - bid).toFixed(digits)) : 0
                        };
                    }).filter(Boolean);

                    var priority = ['XAUUSD', 'XAGUSD', 'BTCUSD', 'ETHUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'US30', 'NAS100', 'V75'];
                    mapped.sort(function (a, b) {
                        var ia = priority.indexOf(a.canonicalKey);
                        var ib = priority.indexOf(b.canonicalKey);
                        if (ia !== -1 && ib !== -1) return ia - ib;
                        if (ia !== -1) return -1;
                        if (ib !== -1) return 1;
                        return a.code.localeCompare(b.code);
                    });
                    return mapped;
                });
            },

            getTick: function (symbolCode, overrideCfg) {
                var creds;
                try {
                    creds = resolveCredentials(overrideCfg);
                } catch (e) {
                    return Promise.reject(e);
                }
                var path = '/GetQuote?symbol=' + encodeURIComponent(String(symbolCode || '').trim());
                return metaRpcGet(path, creds).then(function (res) {
                    if (!res.ok) {
                        throw classifyMetaRpcHttpFailure('GET /GetQuote', res);
                    }
                    var raw = parseJsonSafe(res.text) || {};
                    var q = raw.quote || raw.Quote || raw.data || raw;
                    var bid = Number(pickField(q, ['bid', 'Bid', 'last', 'Last']) || 0);
                    var ask = Number(pickField(q, ['ask', 'Ask']) || bid);
                    var meta = inferDecimalsAndPip(symbolCode, bid);
                    var rawSpread = pickField(q, ['spread', 'Spread']);
                    var spread = rawSpread !== undefined && Number(rawSpread) > 0 && Number(rawSpread) < bid
                        ? Number(rawSpread)
                        : Number(Math.abs(ask - bid).toFixed(meta.decimals));
                    var rawTs = pickField(q, ['time', 'Time', 'timestamp', 'Timestamp', 'time_msc']) || Date.now();
                    var ts = Date.now();
                    if (typeof rawTs === 'number') {
                        ts = rawTs < 1e12 ? rawTs * 1000 : rawTs;
                    } else if (typeof rawTs === 'string') {
                        var parsedTs = Date.parse(rawTs);
                        if (!isNaN(parsedTs)) ts = parsedTs;
                    }
                    return {
                        symbol: String(pickField(q, ['symbol', 'Symbol']) || symbolCode),
                        bid: bid,
                        ask: ask,
                        spread: spread,
                        decimals: meta.decimals,
                        timestamp: ts
                    };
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
                pollTimer = setInterval(fetchOnce, 1500);
                return Promise.resolve();
            },

            unsubscribeTicks: function () {
                if (pollTimer) clearInterval(pollTimer);
                pollTimer = null;
            },

            getRates: function (symbolCode, timeframe, count, overrideCfg) {
                var creds;
                try {
                    creds = resolveCredentials(overrideCfg);
                } catch (e) {
                    return Promise.reject(e);
                }
                var tf = String(timeframe || 'M1').trim().toUpperCase();
                var tfMinutesMap = { M1: 1, M5: 5, M15: 15, M30: 30, H1: 60, H4: 240, D1: 1440 };
                var tfMinutes = tfMinutesMap[tf] || 1;
                var cnt = Math.max(24, Math.min(1000, Number(count || 200)));
                var toDate = new Date();
                var fromDate = new Date(toDate.getTime() - (cnt * tfMinutes * 60 * 1000 * 2));
                var qs = 'symbol=' + encodeURIComponent(String(symbolCode || '').trim()) +
                    '&from=' + encodeURIComponent(fromDate.toISOString()) +
                    '&to=' + encodeURIComponent(toDate.toISOString()) +
                    '&timeFrame=' + encodeURIComponent(String(tfMinutes));

                return metaRpcGet('/PriceHistory?' + qs, creds).then(function (res) {
                    if (!res.ok) {
                        if (res.status === 401 || res.status === 403) {
                            throw classifyMetaRpcHttpFailure('GET /PriceHistory', res);
                        }
                        return [];
                    }
                    var data = parseJsonSafe(res.text) || [];
                    var rawList = Array.isArray(data)
                        ? data
                        : (data.bars || data.Bars || data.candles || data.Candles || data.rates || data.data || []);
                    var normalized = normalizeMetaRpcCandles(rawList);
                    return normalized.length > cnt ? normalized.slice(normalized.length - cnt) : normalized;
                });
            },

            placeOrder: function (order) {
                var creds;
                try {
                    creds = resolveCredentials();
                } catch (e) {
                    return Promise.reject(e);
                }
                var symbol = String(order.symbol || '').trim();
                var sideUpper = String(order.side || 'BUY').toUpperCase();
                var operation = sideUpper === 'SELL' ? 'Sell' : 'Buy';
                var volume = Number(order.lotSize || 0.01);
                var sl = Number(order.slPrice || 0);
                var tp = Number(order.tpPrice || 0);

                var qs = 'symbol=' + encodeURIComponent(symbol) +
                    '&operation=' + encodeURIComponent(operation) +
                    '&volume=' + encodeURIComponent(String(volume)) +
                    '&stoploss=' + encodeURIComponent(String(sl)) +
                    '&takeprofit=' + encodeURIComponent(String(tp));

                return metaRpcGet('/OrderSend?' + qs, creds).then(function (res) {
                    if (!res.ok) {
                        throw classifyMetaRpcHttpFailure('GET /OrderSend', res);
                    }
                    var raw = parseJsonSafe(res.text) || {};
                    var data = raw.order || raw.Order || raw.result || raw.data || raw;
                    var ticket = pickField(data, ['ticket', 'Ticket', 'order', 'Order', 'deal', 'Deal', 'id']) || String(Date.now());
                    var fillPrice = Number(pickField(data, ['openPrice', 'OpenPrice', 'price', 'Price', 'open_price']) || order.referencePrice || 0);
                    return {
                        ticketId: String(ticket),
                        symbol: symbol,
                        side: sideUpper,
                        lotSize: volume,
                        entryPrice: fillPrice,
                        statusMessage: 'Filled Ticket #' + ticket + ' @ ' + (fillPrice || 'MKT') + ' (MetaRPC MT5)'
                    };
                });
            },

            closePosition: function (ticketId, symbolCode, partialVolume) {
                var creds;
                try {
                    creds = resolveCredentials();
                } catch (e) {
                    return Promise.reject(e);
                }
                var lotVal = Number(partialVolume || 0);
                var qs = 'ticket=' + encodeURIComponent(String(ticketId || '').trim()) +
                    '&lots=' + encodeURIComponent(String(lotVal > 0 ? lotVal : 0));

                return metaRpcGet('/OrderClose?' + qs, creds).then(function (res) {
                    if (!res.ok) {
                        throw classifyMetaRpcHttpFailure('GET /OrderClose', res);
                    }
                    var raw = parseJsonSafe(res.text) || {};
                    var data = raw.order || raw.Order || raw.result || raw.data || raw;
                    return {
                        ticketId: String(ticketId),
                        realizedPnl: Number(pickField(data, ['profit', 'Profit', 'realizedPnl']) || 0),
                        closePrice: Number(pickField(data, ['closePrice', 'ClosePrice', 'price', 'Price', 'close_price']) || 0),
                        statusMessage: 'Closed #' + ticketId + ' on MetaRPC MT5'
                    };
                });
            },

            modifyPosition: function (params) {
                var creds;
                try {
                    creds = resolveCredentials();
                } catch (e) {
                    return Promise.reject(e);
                }
                var sl = Number(params.sl || 0);
                var tp = Number(params.tp || 0);
                var qs = 'ticket=' + encodeURIComponent(String(params.ticket || '').trim()) +
                    '&stoploss=' + encodeURIComponent(String(sl)) +
                    '&takeprofit=' + encodeURIComponent(String(tp));

                return metaRpcGet('/OrderModify?' + qs, creds).then(function (res) {
                    if (!res.ok) {
                        throw classifyMetaRpcHttpFailure('GET /OrderModify', res);
                    }
                    var data = parseJsonSafe(res.text) || {};
                    return {
                        ticketId: String(params.ticket),
                        sl: sl,
                        tp: tp,
                        data: data,
                        statusMessage: 'Modified #' + params.ticket + ' (SL ' + sl + ', TP ' + tp + ')'
                    };
                });
            },

            getOpenPositions: function () {
                var creds;
                try {
                    creds = resolveCredentials();
                } catch (e) {
                    return Promise.resolve([]);
                }
                return metaRpcGet('/OpenedOrders', creds).then(function (res) {
                    if (!res.ok) return [];
                    var data = parseJsonSafe(res.text) || [];
                    var list = Array.isArray(data)
                        ? data
                        : (data.orders || data.Orders || data.positions || data.Positions || data.data || []);
                    return list.map(function (p) {
                        var rawType = pickField(p, ['orderType', 'OrderType', 'type', 'Type', 'operation', 'Operation', 'side', 'Side']);
                        var isSell = rawType === 1 || String(rawType || '').toUpperCase().indexOf('SELL') !== -1;
                        return {
                            ticket: String(pickField(p, ['ticket', 'Ticket', 'order', 'Order', 'id', 'Id']) || ''),
                            symbol: String(pickField(p, ['symbol', 'Symbol']) || ''),
                            side: isSell ? 'SELL' : 'BUY',
                            lot: Number(pickField(p, ['lots', 'Lots', 'volume', 'Volume', 'lotSize']) || 0.01),
                            entry: Number(pickField(p, ['openPrice', 'OpenPrice', 'priceOpen', 'price_open', 'price']) || 0),
                            sl: Number(pickField(p, ['stopLoss', 'StopLoss', 'sl', 'SL']) || 0),
                            tp: Number(pickField(p, ['takeProfit', 'TakeProfit', 'tp', 'TP']) || 0),
                            pnl: Number(pickField(p, ['profit', 'Profit', 'pnl']) || 0)
                        };
                    }).filter(function (p) { return Boolean(p.ticket); });
                });
            },

            getAccountBalance: function (overrideCfg) {
                var creds;
                try {
                    creds = resolveCredentials(overrideCfg);
                } catch (e) {
                    return Promise.reject(e);
                }
                return metaRpcGet('/AccountSummary', creds).then(function (res) {
                    if (!res.ok) {
                        throw classifyMetaRpcHttpFailure('GET /AccountSummary', res);
                    }
                    var data = parseJsonSafe(res.text);
                    return parseAccountSummary(data, creds.terminalId, overrideCfg && overrideCfg.mode);
                });
            },

            getHistoricalCandles: function (params) {
                var tf = String((params && params.timeframe) || 'M5').trim().toUpperCase();
                var tfMinutes = { M1: 1, M5: 5, M15: 15, M30: 30, H1: 60, H4: 240, D1: 1440 };
                var mins = tfMinutes[tf] || 5;
                var hours = Math.max(1, Number((params && params.hours) || 48));
                var estimatedCount = Math.min(1000, Math.max(60, Math.round((hours * 60) / mins)));
                return this.getRates(params.symbol, tf, estimatedCount);
            }
        };
    }

    // =========================================================================
    // UNIFIED BROKER ADAPTER FACADE (DEFAULT: metaRpc)
    // =========================================================================
    var activeProvider = null;
    var activeInfo = null;
    var availableSymbols = [];
    var latestQuotes = {};

    function defaultProviderKey() {
        return (window.PipTraderConfig && window.PipTraderConfig.activeProvider) || 'metaRpc';
    }

    function selectProvider(apiType) {
        switch (apiType) {
            case 'deriv': return createDerivProvider();
            case 'capital': return createCapitalProvider();
            case 'oanda': return createOandaProvider();
            case 'metaRpc':
            case 'metarpc':
            case 'mt5Bridge':
            case 'mt5_bridge':
            default:
                return createMetaRpcProvider();
        }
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
            var provider = selectProvider(effectiveParams.apiType);
            return provider.connect(effectiveParams).then(function (info) {
                activeProvider = provider;
                activeInfo = Object.assign({}, info, { apiType: effectiveParams.apiType });
                return activeInfo;
            });
        },

        restoreSession: function (saved) {
            if (activeProvider) {
                try { activeProvider.disconnect(); } catch (_) {}
            }
            activeProvider = null;
            activeInfo = null;
            availableSymbols = [];
            latestQuotes = {};

            var providerKey = defaultProviderKey();
            var provider = selectProvider(providerKey);
            if (typeof provider.restoreSession !== 'function') {
                return Promise.reject(new Error('Session restore not supported.'));
            }
            return provider.restoreSession(saved || {}).then(function (info) {
                activeProvider = provider;
                activeInfo = Object.assign({}, info, { apiType: providerKey });
                return activeInfo;
            });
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
            if (!activeProvider) return Promise.reject(new Error('MetaRPC MT5 is not connected.'));
            return activeProvider.getAvailableSymbols().then(function (list) {
                availableSymbols = list || [];
                return availableSymbols;
            });
        },

        getCachedSymbols: function () {
            return availableSymbols.slice();
        },

        resolveSymbol: function (codeOrCanonical) {
            if (!availableSymbols.length) return null;
            var exact = availableSymbols.find(function (s) { return s.code === codeOrCanonical; });
            if (exact) return exact;
            var targetCanon = canonicalizeSymbol(codeOrCanonical, codeOrCanonical);
            return availableSymbols.find(function (s) { return s.canonicalKey === targetCanon; }) || availableSymbols[0];
        },

        getLatestQuote: function (symbolCode) {
            return latestQuotes[symbolCode] || null;
        },

        getTick: function (symbolCode) {
            if (!activeProvider || typeof activeProvider.getTick !== 'function') {
                return Promise.reject(new Error('Live quote lookup not supported by active provider.'));
            }
            var symInfo = adapter.resolveSymbol(symbolCode);
            var exactCode = symInfo ? symInfo.code : symbolCode;
            return activeProvider.getTick(exactCode).then(function (tick) {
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

        runBridgeDryRun: function (opts) {
            var cfg = opts || {};
            var probe = createMetaRpcProvider();
            var rpcCfg = {
                apiKey: cfg.apiKey,
                terminalId: cfg.terminalId
            };
            var requestedSymbol = String(cfg.symbol || 'XAUUSD').trim();
            var timeframe = String(cfg.timeframe || 'M1').trim().toUpperCase();
            var count = Number(cfg.count || 200);
            var healthResult = null;
            var accountResult = null;
            var resolvedSymbol = requestedSymbol;
            var tickResult = null;

            return probe.checkHealth(rpcCfg)
                .then(function (h) {
                    healthResult = h;
                    accountResult = h.account;
                    return probe.getAvailableSymbols(rpcCfg).then(function (list) {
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
                    return probe.getTick(resolvedSymbol, rpcCfg);
                })
                .then(function (tick) {
                    tickResult = tick;
                    return probe.getRates(resolvedSymbol, timeframe, count, rpcCfg).catch(function () { return []; });
                })
                .then(function (candles) {
                    var evaluation = evaluateRobotSignalFromCandles(candles);
                    return {
                        health: healthResult,
                        account: accountResult,
                        symbol: resolvedSymbol,
                        tick: tickResult,
                        timeframe: timeframe,
                        candlesCount: candles.length,
                        evaluation: evaluation
                    };
                });
        },

        subscribeTicks: function (symbolCode, onTick) {
            if (!activeProvider) return Promise.reject(new Error('No MT5 Bridge connected.'));
            return activeProvider.subscribeTicks(symbolCode, function (tick) {
                latestQuotes[tick.symbol] = tick;
                if (typeof onTick === 'function') onTick(tick);
            });
        },

        unsubscribeTicks: function () {
            if (activeProvider) activeProvider.unsubscribeTicks();
        },

        placeOrder: function (order) {
            if (!activeProvider) return Promise.reject(new Error('No MT5 Bridge connected.'));
            var symInfo = adapter.resolveSymbol(order.symbol);
            var exactCode = symInfo ? symInfo.code : order.symbol;
            var quote = latestQuotes[exactCode] || symInfo || {};
            var refPrice = order.side === 'BUY' ? (quote.ask || quote.bid || 0) : (quote.bid || quote.ask || 0);
            var pipSize = (symInfo && symInfo.pipSize) || 0.01;
            var decimals = (symInfo && symInfo.decimals) || 2;
            var slDist = (order.slPips || 6) * pipSize;
            var tpDist = (order.tpPips || 12) * pipSize;
            var slPrice = refPrice > 0 ? Number((order.side === 'BUY' ? refPrice - slDist : refPrice + slDist).toFixed(decimals)) : 0;
            var tpPrice = refPrice > 0 ? Number((order.side === 'BUY' ? refPrice + tpDist : refPrice - tpDist).toFixed(decimals)) : 0;

            return activeProvider.placeOrder({
                symbol: exactCode,
                side: order.side,
                lotSize: Math.max((symInfo && symInfo.minLot) || 0.01, Number(order.lotSize || 0.01)),
                slPips: order.slPips || 6,
                tpPips: order.tpPips || 12,
                slDistance: Number(slDist.toFixed(decimals)),
                tpDistance: Number(tpDist.toFixed(decimals)),
                slPrice: slPrice,
                tpPrice: tpPrice,
                referencePrice: refPrice,
                magic: order.magic || 234000,
                comment: order.comment || 'PipTraderAI'
            });
        },

        closePosition: function (ticketId, symbolCode, partialVolume) {
            if (!activeProvider) return Promise.reject(new Error('No MT5 Bridge connected.'));
            return activeProvider.closePosition(ticketId, symbolCode, partialVolume);
        },

        modifyPosition: function (params) {
            if (!activeProvider) return Promise.reject(new Error('No MT5 Bridge connected.'));
            if (typeof activeProvider.modifyPosition !== 'function') {
                return Promise.reject(new Error('Position modification not supported by active provider.'));
            }
            return activeProvider.modifyPosition(params);
        },

        getOpenPositions: function () {
            if (!activeProvider) return Promise.resolve([]);
            return activeProvider.getOpenPositions();
        },

        getAccountBalance: function () {
            if (!activeProvider) return Promise.reject(new Error('No MT5 Bridge connected.'));
            return activeProvider.getAccountBalance();
        },

        getHistoricalCandles: function (params) {
            if (!activeProvider) return Promise.reject(new Error('Connect your MT5 Bridge first to load historical candles.'));
            if (typeof activeProvider.getHistoricalCandles !== 'function') {
                return Promise.reject(new Error('Historical candles are not supported by the active broker provider.'));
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
        }
    };

    window.PipTraderBrokerAdapter = adapter;
})();
