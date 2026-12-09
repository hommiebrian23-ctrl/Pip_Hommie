/**
 * ============================================================================
 * PIPTRADER AI — TICKERALL CLOUD MT5 CONNECTION & LIVE WIRING (apiVaultManager.js)
 * ============================================================================
 * - Active provider: `tickerAllProxy` (https://tickerall-proxy.hommiebrian23.workers.dev).
 * - Auth is injected server-side by the Cloudflare Worker (no frontend API key).
 * - Editable TickerAll Account ID (default: cmxfws57gaq2gtl01nofw8gk3 / JustMarkets-Demo)
 *   saved in localStorage and synced between the top TickerAll Cloud MT5 card
 *   and the Settings modal.
 * - Endpoints:
 *     GET    /v1/accounts/{accountId}
 *     GET    /v1/accounts/{accountId}/positions
 *     GET    /v1/accounts/{accountId}/symbols
 *     GET    /v1/accounts/{accountId}/candles?symbol=...&timeframe=M5&hours=48
 *     POST   /v1/accounts/{accountId}/orders (with Idempotency-Key UUID)
 *     DELETE /v1/accounts/{accountId}/positions/{ticket} (with Idempotency-Key UUID)
 * - Runs an automatic startup connection check on app load.
 * ============================================================================
 */
(function initTickerAllWiring() {
    'use strict';

    var cfg = window.PipTraderConfig;
    var adapter = window.PipTraderBrokerAdapter;
    if (!cfg || !adapter) return;

    // Purge any obsolete connection storage keys from earlier integrations
    try {
        var keepPrefix = 'piptrader_tickerall_';
        for (var kIdx = localStorage.length - 1; kIdx >= 0; kIdx--) {
            var k = localStorage.key(kIdx);
            if (!k || k.indexOf('piptrader_') !== 0) continue;
            if (k.indexOf(keepPrefix) === 0 || k === 'piptrader_trade_history' || k === 'piptrader_theme') continue;
            if (k.indexOf('api_key') !== -1 || k.indexOf('terminal_id') !== -1 || k.indexOf('bridge') !== -1) {
                localStorage.removeItem(k);
            }
        }
    } catch (_) {}

    // =========================================================================
    // 1. LIVE ENGINE WIRING (TICKERALL CLOUD MT5 PROXY)
    // =========================================================================
    var originalPairOptionsHtml = null;
    var balanceSyncTimer = null;
    var robotEaTimer = null;
    var eaWorker = null;
    var eaWorkerBlobUrl = null;
    var screenWakeLock = null;
    var isScanning = false;
    var lastTradedCandleBySymbol = {};
    var lastLoggedWaitKey = '';
    var lastLoggedAccountSyncSig = '';
    var lastResolvedSymbolDisplay = '';
    var breakEvenModifiedTickets = {};
    var initialSlDistByTicket = {};
    var trackedLivePositionsByTicket = {};
    var activeBasketBySymbol = {};
    var basketClosedAtBySymbol = {};
    var backgroundContextBySymbol = {};
    var backgroundContextFetchedAt = {};
    var tickBufferBySymbol = {};
    var lastBurstFiredAtBySymbol = {};
    var cachedRemotePositions = [];
    var lastPositionsRefreshAt = 0;
    var lastAccountMarginRefreshAt = 0;
    var sessionStartEquity = 0;
    var sessionTargetLocked = false;
    var activeTickSymbol = null;
    var latestAccountMetrics = { balance: 0, equity: 0, margin: 0, freeMargin: 0, currency: 'USD', currencySymbol: '$' };
    window.PipTraderLatestMetrics = latestAccountMetrics;
    var BACKGROUND_CONTEXT_MS = 10000; // 10s M5+M1 background context refresh
    var POSITIONS_REFRESH_MS = 2000;   // 2s open positions refresh during 500ms turbo scans
    var currentWorkerIntervalMs = 500;

    function getConfiguredScanIntervalMs() {
        var st = window.PipTraderScalperSettings;
        var g = st && typeof st.getGlobal === 'function' ? st.getGlobal() : null;
        var ms = Number((g && g.tickScanIntervalMs) || 500);
        return (ms === 500 || ms === 1000 || ms === 2500) ? ms : 500;
    }

    var originalCloseById = window.closePositionById;
    var originalCloseAll = window.closeAllPositions;
    var originalStopEA = window.stopScalpingEA;
    var originalStartPriceTicker = window.startPriceTicker;

    function getLossCooldownStorageKey(accountId) {
        return 'piptrader_loss_cooldown_' + String(accountId || 'anon');
    }

    function getLastClosedLossTimestamp(accountId) {
        if (!accountId) return 0;
        try {
            var val = Number(localStorage.getItem(getLossCooldownStorageKey(accountId)) || 0);
            return isFinite(val) && val > 0 ? val : 0;
        } catch (_) {
            return 0;
        }
    }

    function recordClosedLossTimestamp(accountId, ts) {
        if (!accountId) return;
        try {
            localStorage.setItem(getLossCooldownStorageKey(accountId), String(ts || Date.now()));
        } catch (_) {}
    }

    function recordLocalClosedTrade(accountId, tradeObj) {
        if (!accountId || !tradeObj) return;
        var key = 'piptrader_closed_trades_' + String(accountId);
        try {
            var raw = localStorage.getItem(key);
            var arr = raw ? JSON.parse(raw) : [];
            if (!Array.isArray(arr)) arr = [];
            var ticketStr = String(tradeObj.ticket || ('L-' + Date.now()));
            var exists = arr.some(function (x) { return String(x.ticket) === ticketStr; });
            if (!exists) {
                arr.unshift({
                    ticket: ticketStr,
                    symbol: String(tradeObj.symbol || tradeObj.pair || 'MT5'),
                    side: String(tradeObj.side || 'BUY').toUpperCase(),
                    lot: Number(tradeObj.lot || 0.01),
                    entry: Number(tradeObj.entry || 0),
                    closePrice: Number(tradeObj.closePrice || 0),
                    pnl: Number(Number(tradeObj.pnl || 0).toFixed(2)),
                    timestamp: Number(tradeObj.timestamp || Date.now()),
                    closedAt: tradeObj.closedAt || new Date().toISOString(),
                    reason: String(tradeObj.reason || 'Closed'),
                    accountId: String(accountId),
                    source: 'local'
                });
                if (arr.length > 500) arr = arr.slice(0, 500);
                localStorage.setItem(key, JSON.stringify(arr));
            }
        } catch (_) {}
        if (Number(tradeObj.pnl || 0) < 0) {
            recordClosedLossTimestamp(accountId, Number(tradeObj.timestamp || Date.now()));
        }
        window.dispatchEvent(new CustomEvent('piptrader:trade-closed', { detail: { accountId: accountId, trade: tradeObj } }));
    }

    function isAutoRiskEnabled() {
        var toggle = document.getElementById('ea-auto-risk-toggle');
        return toggle ? Boolean(toggle.checked) : true;
    }

    function refreshAutoRiskUi(symbolCode, slDistanceOverride) {
        var lotInput = document.getElementById('ea-lot');
        var previewEl = document.getElementById('ea-risk-preview');
        var pairEl = document.getElementById('ea-pair');
        var sym = String(symbolCode || (pairEl && pairEl.value) || 'XAUUSD').trim();
        var autoOn = isAutoRiskEnabled();
        if (lotInput) {
            lotInput.disabled = autoOn;
            lotInput.style.opacity = autoOn ? '0.82' : '1';
        }
        var symInfo = adapter.resolveSymbol ? adapter.resolveSymbol(sym) : null;
        var exactCode = (symInfo && symInfo.code) || sym;
        var quote = adapter.getLatestQuote ? adapter.getLatestQuote(exactCode) : null;
        var meta = adapter.inferDecimalsAndPip ? adapter.inferDecimalsAndPip(exactCode, quote ? quote.bid : 0) : { decimals: 2, pipSize: 0.1 };
        var slDist = (isFinite(Number(slDistanceOverride)) && Number(slDistanceOverride) > 0)
            ? Number(slDistanceOverride)
            : (25 * meta.pipSize);
        var calc = adapter.calculateRiskAdjustedLot({
            symbol: exactCode,
            balance: latestAccountMetrics.balance,
            equity: latestAccountMetrics.equity,
            slDistance: slDist,
            quotePrice: quote ? (quote.bid || quote.ask || 0) : 0,
            currency: latestAccountMetrics.currency || 'USD',
            riskPct: 0.015,
            minLot: (symInfo && symInfo.minLot) || 0.01,
            lotStep: (symInfo && symInfo.lotStep) || 0.01
        });
        if (autoOn && lotInput) {
            lotInput.value = calc.lot.toFixed(2);
        }
        if (previewEl) {
            var curSym = latestAccountMetrics.currencySymbol || '$';
            if (autoOn) {
                previewEl.textContent = latestAccountMetrics.equity > 0
                    ? ('Auto ' + calc.lot.toFixed(2) + ' lot (~' + curSym + calc.estimatedLossAtSl.toFixed(2) + ' / 1.5% max)')
                    : ('Auto 0.01 lot • 1.5% equity risk cap');
            } else {
                var manLot = Math.max(0.01, parseFloat(lotInput && lotInput.value) || 0.01);
                previewEl.textContent = 'Manual override: ' + manLot.toFixed(2) + ' lot';
            }
        }
        return calc;
    }

    window.calculateRiskAdjustedLot = function (symbol, entryPrice, stopLossPrice, explicitSlDist) {
        var lotInput = document.getElementById('ea-lot');
        var symInfo = adapter.resolveSymbol ? adapter.resolveSymbol(symbol) : null;
        var minLot = (symInfo && symInfo.minLot) || 0.01;
        if (!isAutoRiskEnabled()) {
            var manualVal = parseFloat(lotInput && lotInput.value);
            return Math.max(minLot, isFinite(manualVal) && manualVal > 0 ? Number(manualVal.toFixed(2)) : minLot);
        }
        var slDist = Number(explicitSlDist || 0);
        if ((!isFinite(slDist) || slDist <= 0) && Number(entryPrice) > 0 && Number(stopLossPrice) > 0) {
            slDist = Math.abs(Number(entryPrice) - Number(stopLossPrice));
        }
        var calc = refreshAutoRiskUi(symbol, slDist > 0 ? slDist : 0);
        return calc.lot;
    };

    var autoRiskToggleEl = document.getElementById('ea-auto-risk-toggle');
    if (autoRiskToggleEl) {
        autoRiskToggleEl.addEventListener('change', function () {
            refreshAutoRiskUi();
        });
    }
    var manualLotInputEl = document.getElementById('ea-lot');
    if (manualLotInputEl) {
        manualLotInputEl.addEventListener('change', function () {
            if (!isAutoRiskEnabled()) refreshAutoRiskUi();
        });
    }

    function setBackgroundBadgeVisible(visible) {
        var badge = document.getElementById('ea-bg-badge');
        if (!badge) return;
        if (visible) {
            badge.classList.remove('hidden');
            badge.style.display = 'flex';
        } else {
            badge.classList.add('hidden');
            badge.style.display = 'none';
        }
    }

    function acquireScreenWakeLock() {
        try {
            if (typeof navigator !== 'undefined' && navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
                navigator.wakeLock.request('screen').then(function (lock) {
                    screenWakeLock = lock;
                    lock.addEventListener('release', function () {
                        screenWakeLock = null;
                    });
                }).catch(function () {});
            }
        } catch (_) {}
    }

    function releaseScreenWakeLock() {
        try {
            if (screenWakeLock && typeof screenWakeLock.release === 'function') {
                screenWakeLock.release().catch(function () {});
            }
        } catch (_) {}
        screenWakeLock = null;
    }

    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible' && typeof eaRunning !== 'undefined' && eaRunning) {
            acquireScreenWakeLock();
            if (adapter.isConnected()) {
                syncBrokerAccountAndPositions();
            }
        }
    });

    function startBackgroundEaScheduler(onTickFn, overrideMs) {
        stopBackgroundEaScheduler();
        var intervalMs = Number(overrideMs || getConfiguredScanIntervalMs() || 500);
        currentWorkerIntervalMs = intervalMs;
        try {
            if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
                var workerCode = [
                    'var timer = null;',
                    'self.onmessage = function(e) {',
                    '  if (e.data && e.data.cmd === "start") {',
                    '    var ms = Number(e.data.intervalMs || 500);',
                    '    if (timer) clearInterval(timer);',
                    '    timer = setInterval(function() { self.postMessage({ type: "tick", ts: Date.now() }); }, ms);',
                    '  } else if (e.data && e.data.cmd === "stop") {',
                    '    if (timer) clearInterval(timer);',
                    '    timer = null;',
                    '  }',
                    '};'
                ].join('\n');
                var blob = new Blob([workerCode], { type: 'application/javascript' });
                eaWorkerBlobUrl = URL.createObjectURL(blob);
                eaWorker = new Worker(eaWorkerBlobUrl);
                eaWorker.onmessage = function (ev) {
                    if (ev && ev.data && ev.data.type === 'tick') {
                        onTickFn();
                    }
                };
                eaWorker.onerror = function () {
                    stopBackgroundEaScheduler();
                    robotEaTimer = setInterval(onTickFn, intervalMs);
                };
                eaWorker.postMessage({ cmd: 'start', intervalMs: intervalMs });
                return;
            }
        } catch (_) {}
        robotEaTimer = setInterval(onTickFn, intervalMs);
    }

    function stopBackgroundEaScheduler() {
        if (eaWorker) {
            try {
                eaWorker.postMessage({ cmd: 'stop' });
                eaWorker.terminate();
            } catch (_) {}
            eaWorker = null;
        }
        if (eaWorkerBlobUrl) {
            try { URL.revokeObjectURL(eaWorkerBlobUrl); } catch (_) {}
            eaWorkerBlobUrl = null;
        }
        if (robotEaTimer) {
            clearInterval(robotEaTimer);
            robotEaTimer = null;
        }
    }

    window.startPriceTicker = function () {
        if (adapter.isConnected()) return;
        if (typeof originalStartPriceTicker === 'function') {
            return originalStartPriceTicker.apply(this, arguments);
        }
    };

    function safeLog(message, colorClass) {
        if (typeof window.logJournal === 'function') {
            window.logJournal(message, colorClass || 'text-slate-300');
        }
    }

    function safeToast(message) {
        if (typeof window.showToast === 'function') {
            window.showToast(message);
        }
    }

    function getLivePositionsRef() {
        return typeof openPositions !== 'undefined' && Array.isArray(openPositions) ? openPositions : null;
    }

    function formatDisplayLabel(info) {
        if (!info) return 'JustMarkets-Demo';
        if (info.displayLabel) return info.displayLabel;
        var srv = info.server || 'JustMarkets-Demo';
        var mask = info.maskedLogin || ('****' + String(info.login || info.accountId || '6868').slice(-4));
        return srv + ' (' + mask + ')';
    }

    function ensureQuoteStripElement() {
        var existing = document.getElementById('live-broker-quote-strip');
        if (existing) return existing;
        var pairEl = document.getElementById('ea-pair');
        if (!pairEl) return null;
        var gridRow = pairEl.closest('.grid-3');
        if (!gridRow || !gridRow.parentNode) return null;

        var strip = document.createElement('div');
        strip.id = 'live-broker-quote-strip';
        strip.style.cssText = [
            'display:flex', 'align-items:center', 'justify-content:space-between', 'flex-wrap:wrap',
            'gap:8px', 'padding:8px 11px', 'margin:-4px 0 12px 0', 'border-radius:12px',
            'background:var(--bg-field)', 'border:1px solid var(--red-soft-border)',
            'font-size:10.5px', 'font-family:ui-monospace,SFMono-Regular,Menlo,monospace'
        ].join(';');
        gridRow.parentNode.insertBefore(strip, gridRow.nextSibling);
        return strip;
    }

    function removeQuoteStripElement() {
        var existing = document.getElementById('live-broker-quote-strip');
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    }

    function updateQuoteStrip(symInfo, tick, requestedSymbol) {
        var strip = ensureQuoteStripElement();
        if (!strip || !symInfo) return;
        var meta = typeof adapter.inferDecimalsAndPip === 'function'
            ? adapter.inferDecimalsAndPip(symInfo.code, tick ? tick.bid : symInfo.bid)
            : { decimals: symInfo.decimals || 2, pipSize: symInfo.pipSize || 0.01 };
        var dec = meta.decimals || symInfo.decimals || 2;
        var bid = tick ? tick.bid : symInfo.bid;
        var ask = tick ? tick.ask : symInfo.ask;
        var spread = (bid > 0 && ask > 0) ? Math.abs(ask - bid) : (tick ? tick.spread : symInfo.spread);
        strip.innerHTML = '';

        var resolvedTag = (requestedSymbol && String(requestedSymbol).toUpperCase() !== String(symInfo.code).toUpperCase())
            ? (requestedSymbol + ' -> ' + symInfo.code)
            : symInfo.code;

        var left = document.createElement('span');
        left.style.fontWeight = '800';
        left.style.color = 'var(--red-400)';
        left.textContent = 'Resolved: ' + resolvedTag + ' • Min ' + (symInfo.minLot || 0.01);

        var right = document.createElement('span');
        right.style.color = 'var(--text-200)';
        right.textContent =
            'Bid ' + Number(bid || 0).toFixed(dec) +
            ' | Ask ' + Number(ask || 0).toFixed(dec) +
            ' | Spd ' + Number(spread || 0).toFixed(dec);

        strip.appendChild(left);
        strip.appendChild(right);
    }

    function ensureResolvedBrokerSymbol(rawSymbol, logMapping) {
        var requested = String(rawSymbol || 'XAUUSD').trim() || 'XAUUSD';
        var cached = adapter.getCachedSymbols ? adapter.getCachedSymbols() : [];
        var loadPromise = (cached && cached.length)
            ? Promise.resolve(cached)
            : adapter.getAvailableSymbols().catch(function () { return []; });

        return loadPromise.then(function () {
            var symInfo = adapter.resolveSymbol(requested);
            var exactCode = symInfo ? symInfo.code : requested;
            var meta = typeof adapter.inferDecimalsAndPip === 'function'
                ? adapter.inferDecimalsAndPip(exactCode, symInfo ? symInfo.bid : 0)
                : { decimals: 2, pipSize: 0.1 };
            var resolvedObj = symInfo
                ? Object.assign({}, symInfo, { decimals: meta.decimals, pipSize: meta.pipSize })
                : { code: exactCode, displayName: exactCode, minLot: 0.01, lotStep: 0.01, decimals: meta.decimals, pipSize: meta.pipSize, bid: 0, ask: 0, spread: 0 };

            var mappingKey = requested + '->' + resolvedObj.code;
            if (logMapping && mappingKey !== lastResolvedSymbolDisplay) {
                lastResolvedSymbolDisplay = mappingKey;
                safeLog(
                    '[Symbol] Resolved ' + requested + ' -> ' + resolvedObj.code +
                    ' (pipSize ' + resolvedObj.pipSize + ', decimals ' + resolvedObj.decimals + ')',
                    'text-luminous'
                );
            }
            return resolvedObj;
        });
    }

    function subscribeCurrentDropdownSymbol() {
        if (!adapter.isConnected()) return;
        var pairSelect = document.getElementById('ea-pair');
        if (!pairSelect || !pairSelect.value) return;
        var selectedVal = pairSelect.value;
        var symInfo = adapter.resolveSymbol(selectedVal);
        if (!symInfo) return;

        activeTickSymbol = symInfo.code;
        var lotInput = document.getElementById('ea-lot');
        if (lotInput && symInfo.minLot) {
            lotInput.min = String(symInfo.minLot);
            lotInput.step = String(symInfo.lotStep || symInfo.minLot);
            if (parseFloat(lotInput.value) < symInfo.minLot) {
                lotInput.value = String(symInfo.minLot);
            }
        }

        updateQuoteStrip(symInfo, adapter.getLatestQuote(symInfo.code), selectedVal);

        adapter.subscribeTicks(symInfo.code, function (tick) {
            if (tick.symbol !== activeTickSymbol && symInfo.code !== activeTickSymbol) return;
            updateQuoteStrip(symInfo, tick, selectedVal);
        }).catch(function () {});
    }

    function populateDynamicBrokerSymbols(symbols) {
        var pairSelect = document.getElementById('ea-pair');
        if (!pairSelect) return;
        if (originalPairOptionsHtml === null) {
            originalPairOptionsHtml = pairSelect.innerHTML;
        }
        if (!symbols || !symbols.length) return;

        var previousValue = pairSelect.value || 'XAUUSD';
        var resolvedPrev = adapter.resolveSymbol(previousValue);
        var groups = { Metals: [], Crypto: [], Forex: [], Indices: [] };
        symbols.forEach(function (s) {
            var cat = groups[s.category] ? s.category : 'Forex';
            groups[cat].push(s);
        });

        pairSelect.innerHTML = '';
        ['Metals', 'Crypto', 'Forex', 'Indices'].forEach(function (cat) {
            if (!groups[cat].length) return;
            var og = document.createElement('optgroup');
            og.label = cat;
            groups[cat].forEach(function (s) {
                var opt = document.createElement('option');
                opt.value = s.code;
                opt.textContent = s.code + (s.displayName && s.displayName !== s.code ? ' — ' + s.displayName : '');
                og.appendChild(opt);
            });
            pairSelect.appendChild(og);
        });

        var preferredCode = (resolvedPrev && resolvedPrev.code) || previousValue;
        if (preferredCode && Array.prototype.some.call(pairSelect.options, function (o) { return o.value === preferredCode; })) {
            pairSelect.value = preferredCode;
        }

        var coreSummary = ['XAUUSD', 'BTCUSD', 'EURUSD', 'GBPJPY'].map(function (base) {
            var m = adapter.resolveSymbol(base);
            return m ? (base + '->' + m.code) : null;
        }).filter(Boolean);
        if (coreSummary.length) {
            safeLog('[Symbols] Auto-resolved broker symbols: ' + coreSummary.join(', '), 'text-luminous');
        }
        subscribeCurrentDropdownSymbol();
    }

    function restoreDefaultSymbols() {
        var pairSelect = document.getElementById('ea-pair');
        if (pairSelect && originalPairOptionsHtml !== null) {
            pairSelect.innerHTML = originalPairOptionsHtml;
        }
        removeQuoteStripElement();
    }

    function applyRemotePositions(remoteList, info) {
        if (!Array.isArray(remoteList)) return;
        var listRef = getLivePositionsRef();
        if (!listRef) return;
        var connInfo = info || adapter.getConnectionInfo();
        var brokerLabel = formatDisplayLabel(connInfo);
        var remoteTicketMap = {};

        remoteList.forEach(function (r) {
            remoteTicketMap[String(r.ticket)] = true;
            var found = listRef.find(function (p) { return String(p.ticket) === String(r.ticket); });
            if (found) {
                if (typeof r.pnl === 'number') found.pnl = Number(r.pnl.toFixed(2));
                if (typeof r.sl === 'number') found.sl = r.sl;
                if (typeof r.tp === 'number') found.tp = r.tp;
            } else if (r.ticket) {
                listRef.unshift({
                    id: 'LIVE-' + r.ticket,
                    ticket: String(r.ticket),
                    pair: r.symbol || 'UNKNOWN',
                    side: r.side === 'SELL' ? 'SELL' : 'BUY',
                    lot: Number(r.lot || 0.01),
                    entry: Number(r.entry || 0),
                    sl: Number(r.sl || 0),
                    tp: Number(r.tp || 0),
                    pnl: Number((r.pnl || 0).toFixed(2)),
                    broker: brokerLabel,
                    isLiveApi: true
                });
            }
        });

        // Detect live tickets closed externally on MT5 (TP/SL hit) and record for cooldown & report
        var activeAccId = (connInfo && connInfo.accountId) || cfg.getTickerAllAccountId();
        for (var i = listRef.length - 1; i >= 0; i--) {
            if (listRef[i].isLiveApi && !remoteTicketMap[String(listRef[i].ticket)]) {
                var closedPos = listRef[i];
                var closedPnl = Number(closedPos.pnl || 0);
                if (activeAccId) {
                    recordLocalClosedTrade(activeAccId, {
                        ticket: closedPos.ticket,
                        symbol: closedPos.pair,
                        side: closedPos.side,
                        lot: closedPos.lot,
                        entry: closedPos.entry,
                        pnl: closedPnl,
                        timestamp: Date.now(),
                        reason: closedPnl >= 0 ? 'TP / Closed' : 'SL / Closed'
                    });
                }
                delete initialSlDistByTicket[String(closedPos.ticket)];
                delete breakEvenModifiedTickets[String(closedPos.ticket)];
                listRef.splice(i, 1);
            }
        }

        // Update tracker map for active tickets
        var nextTracked = {};
        remoteList.forEach(function (r) {
            if (r && r.ticket) nextTracked[String(r.ticket)] = r;
        });
        trackedLivePositionsByTicket = nextTracked;

        if (typeof window.renderPositions === 'function') window.renderPositions();
    }

    function getCurrencySymbol(currencyCode) {
        if (typeof adapter.getCurrencySymbol === 'function') {
            return adapter.getCurrencySymbol(currencyCode);
        }
        var code = String(currencyCode || 'USD').trim().toUpperCase();
        var map = { USD: '$', GBP: '£', EUR: '€', JPY: '¥', CHF: 'CHF ', AUD: 'A$', CAD: 'C$', NZD: 'NZ$' };
        return map[code] || (code ? code + ' ' : '$');
    }

    function applyAccountMetricsToUi(bal, opts) {
        if (!bal || typeof bal !== 'object') return;
        var forceLog = Boolean(opts && opts.forceLog);
        var sourceLabel = (opts && opts.source) || 'Sync';
        var currency = String(bal.currency || 'USD').trim().toUpperCase() || 'USD';
        var sym = bal.currencySymbol || getCurrencySymbol(currency);
        var balanceVal = isFinite(Number(bal.balance)) ? Number(bal.balance) : 0;
        var equityVal = isFinite(Number(bal.equity)) ? Number(bal.equity) : balanceVal;
        var marginVal = isFinite(Number(bal.margin)) ? Number(bal.margin) : 0;
        var freeMarginVal = isFinite(Number(bal.freeMargin))
            ? Number(bal.freeMargin)
            : Math.max(0, equityVal - marginVal);
        var unrealizedVal = isFinite(Number(bal.unrealizedPnl))
            ? Number(bal.unrealizedPnl)
            : Number((equityVal - balanceVal).toFixed(2));

        window.PipTraderAccountCurrency = currency;
        window.PipTraderCurrencySymbol = sym;
        latestAccountMetrics = {
            balance: balanceVal,
            equity: equityVal,
            margin: marginVal,
            freeMargin: freeMarginVal,
            currency: currency,
            currencySymbol: sym
        };
        window.PipTraderLatestMetrics = latestAccountMetrics;
        if (typeof eaRunning !== 'undefined' && eaRunning && sessionStartEquity <= 0 && equityVal > 0) {
            sessionStartEquity = equityVal;
        }
        window.dispatchEvent(new CustomEvent('piptrader:account-metrics-updated', { detail: latestAccountMetrics }));
        refreshAutoRiskUi();

        var balEl = document.getElementById('ea-balance');
        var pnlEl = document.getElementById('ea-pnl');
        if (typeof accountBalance !== 'undefined') {
            accountBalance = Number(equityVal.toFixed(2));
        }
        if (balEl) {
            balEl.textContent = sym + equityVal.toLocaleString('en-US', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
            });
        }
        if (pnlEl) {
            pnlEl.textContent = (unrealizedVal >= 0 ? '+' : '-') + sym + Math.abs(unrealizedVal).toFixed(2);
            pnlEl.className = unrealizedVal >= 0 ? 'pnl-pos' : 'pnl-neg';
        }

        var label = formatDisplayLabel(bal);
        updateModalAccountStrip(bal);
        setInlineMt5Status(
            'ok',
            'Connected • ' + label,
            'Balance: ' + balanceVal.toFixed(2) + ' ' + currency +
            ' | Equity: ' + equityVal.toFixed(2) + ' ' + currency +
            ' | Margin: ' + marginVal.toFixed(2),
            false
        );

        var syncSig = [bal.accountId || '', balanceVal.toFixed(2), equityVal.toFixed(2), marginVal.toFixed(2), currency].join('|');
        if (forceLog || syncSig !== lastLoggedAccountSyncSig) {
            lastLoggedAccountSyncSig = syncSig;
            safeLog(
                '[TickerAll] ' + sourceLabel + ' (' + label + ') | Balance: ' +
                sym + balanceVal.toFixed(2) + ' ' + currency +
                ' | Equity: ' + sym + equityVal.toFixed(2) + ' ' + currency +
                ' | Margin: ' + marginVal.toFixed(2),
                'text-buy'
            );
        }
    }

    function syncBrokerAccountAndPositions(opts) {
        if (!adapter.isConnected()) return;
        adapter.getAccountBalance().then(function (bal) {
            applyAccountMetricsToUi(bal, {
                forceLog: Boolean(opts && opts.forceLog),
                source: (opts && opts.source) || 'Live Account Sync'
            });
            if (Array.isArray(bal.positions) && bal.positions.length) {
                applyRemotePositions(bal.positions, bal);
            } else if (typeof window.renderPositions === 'function') {
                window.renderPositions();
            }
        }).catch(function (err) {
            if (err && err.bridgeErrorCode === 'BROKER_ACCOUNT_NOT_HOT') {
                setCardErrorBadge(err);
                setInlineMt5Status('warn', '409 BROKER_ACCOUNT_NOT_HOT', err.message, true);
                safeLog('[TickerAll 409] BROKER_ACCOUNT_NOT_HOT: ' + err.message, 'text-amber-400');
            }
        });

        adapter.getOpenPositions().then(function (remoteList) {
            applyRemotePositions(remoteList);
        }).catch(function () {});
    }

    function ensureInlineMt5StatusBanner() {
        var existing = document.getElementById('mt5-inline-status');
        if (existing) return existing;
        var card = document.getElementById('mt5-connection-card');
        if (!card) {
            var connectBtn = document.getElementById('mt5-connect-btn');
            card = connectBtn ? connectBtn.closest('.card') : null;
        }
        if (!card) return null;

        var box = document.createElement('div');
        box.id = 'mt5-inline-status';
        box.style.cssText = [
            'display:none', 'margin-top:10px', 'padding:9px 11px', 'border-radius:12px',
            'font-size:11px', 'line-height:1.45', 'word-break:break-word', 'white-space:pre-wrap'
        ].join(';');
        card.appendChild(box);
        return box;
    }

    function toggleConnectionCardMode(isSignedIn, info) {
        var loginWrap = document.getElementById('mt5-login-form-wrap');
        var sessionWrap = document.getElementById('mt5-connected-session-wrap');
        var summaryEl = document.getElementById('mt5-session-summary');
        if (loginWrap) {
            loginWrap.classList.toggle('hidden', Boolean(isSignedIn));
        }
        if (sessionWrap) {
            sessionWrap.classList.toggle('hidden', !isSignedIn);
        }
        if (summaryEl && isSignedIn) {
            var saved = cfg.getSavedSession ? cfg.getSavedSession() : null;
            var srv = (info && info.server) || (saved && saved.server) || 'MT5';
            var mask = (info && info.maskedLogin) || (saved && saved.maskedLogin) || '';
            var plat = (saved && saved.platform) || 'MT5';
            var accId = (info && info.accountId) || (saved && saved.accountId) || '';
            summaryEl.textContent = plat + ' • ' + srv + (mask ? (' (' + mask + ')') : '') + ' • ' + accId;
        }
    }

    function setInlineMt5Status(kind, title, detail, showSettingsLink) {
        var box = ensureInlineMt5StatusBanner();
        if (!box) return;
        if (!kind) {
            box.style.display = 'none';
            box.innerHTML = '';
            return;
        }

        var isOk = kind === 'ok';
        var isWarn = kind === 'warn';
        box.style.display = 'block';
        box.style.background = isOk
            ? 'rgba(34,197,94,0.12)'
            : (isWarn ? 'rgba(245,158,11,0.14)' : 'rgba(255,23,68,0.14)');
        box.style.border = isOk
            ? '1px solid rgba(34,197,94,0.38)'
            : (isWarn ? '1px solid rgba(245,158,11,0.42)' : '1px solid rgba(255,59,92,0.45)');
        box.style.color = isOk ? '#4ade80' : (isWarn ? '#fbbf24' : '#ff7a92');

        box.innerHTML = '';
        var topRow = document.createElement('div');
        topRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;';

        var titleEl = document.createElement('strong');
        titleEl.style.fontWeight = '800';
        titleEl.textContent = title || '';
        topRow.appendChild(titleEl);

        if (showSettingsLink) {
            var linkBtn = document.createElement('button');
            linkBtn.type = 'button';
            linkBtn.textContent = 'Account Settings';
            linkBtn.style.cssText = 'padding:4px 9px;border-radius:8px;border:1px solid currentColor;background:transparent;color:inherit;font-size:10px;font-weight:800;cursor:pointer;';
            linkBtn.addEventListener('click', openSettingsModal);
            topRow.appendChild(linkBtn);
        }
        box.appendChild(topRow);

        if (detail) {
            var detailEl = document.createElement('div');
            detailEl.style.cssText = 'margin-top:3px;opacity:0.94;font-size:10.5px;';
            detailEl.textContent = detail;
            box.appendChild(detailEl);
        }
    }

    function setCardErrorBadge(err) {
        var badge = document.getElementById('mt5-conn-badge');
        var pingPill = document.getElementById('mt5-ping-pill');
        var topDot = document.getElementById('top-bridge-dot');
        var topLabel = document.getElementById('top-bridge-label');
        var code = err && err.bridgeErrorCode;
        var pillText = 'ERROR';
        if (code === 'BROKER_ACCOUNT_NOT_HOT') pillText = '409 NOT HOT';
        else if (code === 'NETWORK_CORS_ERROR') pillText = 'OFFLINE';
        else if (code === 'ACCOUNT_NOT_FOUND') pillText = 'NOT FOUND';
        else if (code === 'PROXY_AUTH_ERROR') pillText = 'AUTH ERROR';

        var isWarn = code === 'BROKER_ACCOUNT_NOT_HOT';
        if (pingPill) pingPill.classList.add('hidden');
        if (badge) {
            badge.textContent = pillText;
            badge.className = 'pill';
            badge.style.background = isWarn ? 'rgba(245,158,11,0.18)' : 'rgba(255,23,68,0.18)';
            badge.style.borderColor = isWarn ? 'rgba(245,158,11,0.45)' : 'rgba(255,59,92,0.5)';
            badge.style.color = isWarn ? '#fbbf24' : '#ff7a92';
        }
        if (topDot) {
            topDot.className = isWarn ? 'dot dot-amber' : 'dot dot-luminous';
            topDot.style.background = isWarn ? '#f59e0b' : '#ff1744';
            topDot.style.boxShadow = '';
        }
        if (topLabel) {
            topLabel.textContent = isWarn ? 'Not Hot (409)' : 'Offline';
            topLabel.className = '';
            topLabel.style.color = isWarn ? '#fbbf24' : '#ff7a92';
        }
        return pillText;
    }

    function syncHeaderForLiveApi(info) {
        var topDot = document.getElementById('top-bridge-dot');
        var topLabel = document.getElementById('top-bridge-label');
        var badge = document.getElementById('mt5-conn-badge');
        var pingPill = document.getElementById('mt5-ping-pill');
        var brokerTag = document.getElementById('ea-broker-tag');
        var cardSub = document.getElementById('card-tickerall-subtitle');
        var mt5BtnDot = document.getElementById('pt-mt5-btn-dot');
        var connectBtn = document.getElementById('mt5-connect-btn');

        if (info) {
            toggleConnectionCardMode(true, info);
            var label = formatDisplayLabel(info);
            if (topDot) {
                topDot.className = 'dot animate-pulse';
                topDot.style.background = '#22c55e';
                topDot.style.boxShadow = '0 0 8px rgba(34,197,94,0.8)';
            }
            if (topLabel) {
                topLabel.textContent = 'Connected';
                topLabel.className = '';
                topLabel.style.color = '#22c55e';
            }
            if (badge) {
                badge.textContent = 'CONNECTED';
                badge.className = 'pill';
                badge.style.background = 'rgba(34,197,94,0.16)';
                badge.style.borderColor = 'rgba(34,197,94,0.45)';
                badge.style.color = '#22c55e';
            }
            if (pingPill && typeof info.latencyMs === 'number') {
                pingPill.textContent = info.latencyMs + 'ms';
                pingPill.classList.remove('hidden');
            }
            if (brokerTag) brokerTag.textContent = label;
            if (cardSub) cardSub.textContent = label;
            if (mt5BtnDot) mt5BtnDot.style.background = '#22c55e';
            if (connectBtn) {
                connectBtn.className = 'luminous-cta';
                connectBtn.textContent = 'Sync Account';
            }
            var balNum = isFinite(Number(info.balance)) ? Number(info.balance) : 0;
            var eqNum = isFinite(Number(info.equity)) ? Number(info.equity) : balNum;
            var margNum = isFinite(Number(info.margin)) ? Number(info.margin) : 0;
            var currCode = String(info.currency || 'USD').trim().toUpperCase() || 'USD';
            setInlineMt5Status(
                'ok',
                'Connected • ' + label,
                'Balance: ' + balNum.toFixed(2) + ' ' + currCode +
                ' | Equity: ' + eqNum.toFixed(2) + ' ' + currCode +
                ' | Margin: ' + margNum.toFixed(2),
                false
            );
        } else {
            toggleConnectionCardMode(false, null);
            if (topDot) {
                topDot.className = 'dot dot-amber';
                topDot.style.background = '';
                topDot.style.boxShadow = '';
            }
            if (topLabel) {
                topLabel.textContent = 'Offline';
                topLabel.className = 'text-slate-400';
                topLabel.style.color = '';
            }
            if (badge) {
                badge.textContent = 'NOT CONNECTED';
                badge.className = 'pill pill-amber';
                badge.style.background = '';
                badge.style.borderColor = '';
                badge.style.color = '';
            }
            if (pingPill) pingPill.classList.add('hidden');
            if (brokerTag) brokerTag.textContent = '(Sign in above)';
            if (cardSub) cardSub.textContent = 'Sign in with your Demo or Live MT5 account';
            if (mt5BtnDot) mt5BtnDot.style.background = 'var(--red-500)';
            if (connectBtn) {
                connectBtn.className = 'luminous-cta';
                connectBtn.textContent = 'Sync Account';
            }
            setInlineMt5Status('', '', '', false);
        }
    }

    function onBrokerConnected(info, silentToast) {
        if (typeof eaTickInterval !== 'undefined' && eaTickInterval) {
            clearInterval(eaTickInterval);
            eaTickInterval = null;
        }
        var label = formatDisplayLabel(info);
        if (typeof mt5Connected !== 'undefined') mt5Connected = true;
        if (typeof connectedBroker !== 'undefined') connectedBroker = info.server || 'MT5';
        if (typeof connectedServer !== 'undefined') connectedServer = label;
        if (typeof connectedLogin !== 'undefined') connectedLogin = info.maskedLogin || info.login || '';
        if (typeof accountBalance !== 'undefined' && typeof info.balance === 'number') {
            accountBalance = Number((info.equity || info.balance).toFixed(2));
        }

        syncHeaderForLiveApi(info);
        applyAccountMetricsToUi(info, { forceLog: true, source: 'Connected (200 OK)' });

        if (Array.isArray(info.positions)) {
            applyRemotePositions(info.positions, info);
        } else if (typeof window.renderPositions === 'function') {
            window.renderPositions();
        }

        if (!silentToast) {
            safeToast('Connected • ' + label);
        }

        window.dispatchEvent(new CustomEvent('piptrader:account-session-changed', { detail: { connected: true, info: info } }));

        adapter.getAvailableSymbols()
            .then(function (symbols) {
                populateDynamicBrokerSymbols(symbols);
                safeLog('[TickerAll] Loaded ' + symbols.length + ' broker symbols via GET /v1/accounts/' + info.accountId + '/symbols.', 'text-luminous');
                window.dispatchEvent(new CustomEvent('piptrader:broker-symbols-updated', { detail: { symbols: symbols, info: info } }));
                syncBrokerAccountAndPositions();
            })
            .catch(function (err) {
                safeLog('[TickerAll] Symbols warning: ' + err.message, 'text-amber-400');
                syncBrokerAccountAndPositions();
            });

        if (balanceSyncTimer) clearInterval(balanceSyncTimer);
        balanceSyncTimer = setInterval(syncBrokerAccountAndPositions, 6000);

        var autoRunEl = document.getElementById('auto-run-on-connect');
        var shouldResumeEa = typeof cfg.getPersistedEaRunning === 'function' && cfg.getPersistedEaRunning();
        if ((shouldResumeEa || (!silentToast && autoRunEl && autoRunEl.checked)) && typeof eaRunning !== 'undefined' && !eaRunning) {
            window.startScalpingEA();
        }
    }

    function onBrokerDisconnected() {
        if (balanceSyncTimer) clearInterval(balanceSyncTimer);
        balanceSyncTimer = null;
        activeTickSymbol = null;
        lastLoggedAccountSyncSig = '';
        breakEvenModifiedTickets = {};
        initialSlDistByTicket = {};
        trackedLivePositionsByTicket = {};
        activeBasketBySymbol = {};
        basketClosedAtBySymbol = {};
        backgroundContextBySymbol = {};
        backgroundContextFetchedAt = {};
        tickBufferBySymbol = {};
        lastBurstFiredAtBySymbol = {};
        cachedRemotePositions = [];
        lastPositionsRefreshAt = 0;
        lastAccountMarginRefreshAt = 0;
        lastTradedCandleBySymbol = {};
        sessionStartEquity = 0;
        sessionTargetLocked = false;
        latestAccountMetrics = { balance: 0, equity: 0, margin: 0, freeMargin: 0, currency: 'USD', currencySymbol: '$' };
        window.PipTraderLatestMetrics = latestAccountMetrics;
        if (typeof eaRunning !== 'undefined' && eaRunning && typeof window.stopScalpingEA === 'function') {
            window.stopScalpingEA();
        }
        adapter.disconnect();
        if (typeof mt5Connected !== 'undefined') mt5Connected = false;
        if (typeof connectedBroker !== 'undefined') connectedBroker = '';
        if (typeof connectedServer !== 'undefined') connectedServer = '';
        restoreDefaultSymbols();
        syncHeaderForLiveApi(null);
        refreshAutoRiskUi();
        updateModalAccountStrip(null);
        if (typeof window.renderPositions === 'function') window.renderPositions();
        window.dispatchEvent(new CustomEvent('piptrader:broker-disconnected'));
        window.dispatchEvent(new CustomEvent('piptrader:account-session-changed', { detail: { connected: false, info: null } }));
        safeLog('[TickerAll] Disconnected from TickerAll Cloud MT5.', 'text-amber-400');
        safeToast('MT5 Disconnected');
    }

    var pairDropdown = document.getElementById('ea-pair');
    if (pairDropdown) {
        pairDropdown.addEventListener('change', function () {
            if (adapter.isConnected()) {
                subscribeCurrentDropdownSymbol();
            }
        });
    }

    // Wire + MT5 BUY, - MT5 SELL -> POST /v1/accounts/{accountId}/orders
    window.openScalpPosition = function (side) {
        if (!adapter.isConnected()) {
            safeToast('Connect your TickerAll account first');
            openSettingsModal();
            return;
        }
        var pairEl = document.getElementById('ea-pair');
        var rawSymbol = (pairEl && pairEl.value) || 'XAUUSD';
        var sideUpper = String(side || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
        var info = adapter.getConnectionInfo();

        ensureResolvedBrokerSymbol(rawSymbol, true)
            .then(function (symInfo) {
                var exactCode = symInfo.code;
                var isGold = typeof adapter.isGoldSymbol === 'function'
                    ? adapter.isGoldSymbol(exactCode)
                    : (exactCode.toUpperCase().indexOf('XAU') !== -1);
                var slPips = isGold ? 25 : 15;
                var tpPips = Math.round(slPips * 1.8);

                return adapter.getTick(exactCode)
                    .catch(function () { return adapter.getLatestQuote(exactCode) || {}; })
                    .then(function (quote) {
                        var meta = typeof adapter.inferDecimalsAndPip === 'function'
                            ? adapter.inferDecimalsAndPip(exactCode, quote.bid || quote.ask || 0)
                            : { decimals: symInfo.decimals || 2, pipSize: symInfo.pipSize || 0.1 };
                        var entry = sideUpper === 'BUY' ? (quote.ask || quote.bid || 0) : (quote.bid || quote.ask || 0);
                        var slDist = slPips * meta.pipSize;
                        var tpDist = tpPips * meta.pipSize;
                        var stopLoss = entry > 0
                            ? Number((sideUpper === 'BUY' ? (entry - slDist) : (entry + slDist)).toFixed(meta.decimals))
                            : 0;
                        var takeProfit = entry > 0
                            ? Number((sideUpper === 'BUY' ? (entry + tpDist) : (entry - tpDist)).toFixed(meta.decimals))
                            : 0;
                        var lot = window.calculateRiskAdjustedLot(exactCode, entry, stopLoss, slDist);

                        safeLog(
                            '[TickerAll] POST /v1/accounts/' + info.accountId + '/orders -> ' +
                            sideUpper + ' ' + lot + ' ' + exactCode +
                            ' @ ' + (entry > 0 ? entry.toFixed(meta.decimals) : 'MKT') +
                            ' | SL ' + (stopLoss || (slPips + 'p')) + ' | TP ' + (takeProfit || (tpPips + 'p')) + '...',
                            'text-amber-400'
                        );

                        return adapter.placeOrder({
                            symbol: exactCode,
                            side: sideUpper,
                            lotSize: lot,
                            slPips: slPips,
                            tpPips: tpPips,
                            slPrice: stopLoss,
                            tpPrice: takeProfit,
                            liveQuote: quote,
                            comment: 'PipTraderAI'
                        }).then(function (fill) {
                            initialSlDistByTicket[String(fill.ticketId)] = slDist;
                            safeLog('[TickerAll] Order Filled Ticket #' + fill.ticketId + ' (' + exactCode + ' ' + sideUpper + ' ' + lot + ' lot | SL ' + stopLoss + ' | TP ' + takeProfit + ')', 'text-buy');
                            safeToast(sideUpper + ' Filled #' + fill.ticketId);
                            var listRef = getLivePositionsRef();
                            if (listRef) {
                                listRef.unshift({
                                    id: 'LIVE-' + fill.ticketId,
                                    ticket: String(fill.ticketId),
                                    pair: exactCode,
                                    side: sideUpper,
                                    lot: lot,
                                    entry: fill.entryPrice || entry || 0,
                                    sl: stopLoss,
                                    tp: takeProfit,
                                    pnl: 0,
                                    broker: formatDisplayLabel(info),
                                    isLiveApi: true
                                });
                                if (typeof window.renderPositions === 'function') window.renderPositions();
                            }
                            syncBrokerAccountAndPositions({ forceLog: true, source: 'Post-Order Sync' });
                        });
                    });
            })
            .catch(function (err) {
                var errCode = err && err.bridgeErrorCode;
                var isNotHot = errCode === 'BROKER_ACCOUNT_NOT_HOT';
                var isRejected = errCode === 'BROKER_REJECTED';
                if (isNotHot) {
                    setCardErrorBadge(err);
                    setInlineMt5Status('warn', '409 BROKER_ACCOUNT_NOT_HOT', err.message, true);
                }
                safeLog(
                    (isRejected ? '[BROKER_REJECTED] ' : '[TickerAll ERROR] ') +
                    'Order rejected (' + rawSymbol + '): ' + ((err && err.message) || err),
                    'text-luminous'
                );
                safeToast(isNotHot ? '409 BROKER_ACCOUNT_NOT_HOT' : ((isRejected ? 'BROKER_REJECTED: ' : 'Order Rejected: ') + ((err && err.message) || 'Failed')));
            });
    };

    // 1-Click Execute Institutional AI Setup -> POST /v1/accounts/{accountId}/orders
    window.executeAiSetupOnMt5 = function (setup) {
        if (!setup || typeof setup !== 'object') {
            return Promise.reject(new Error('Invalid AI trade setup.'));
        }
        var sideUpper = String(setup.direction || setup.side || '').trim().toUpperCase();
        if (sideUpper !== 'BUY' && sideUpper !== 'SELL') {
            return Promise.reject(new Error('Trade setup has no valid BUY/SELL direction.'));
        }
        var rawSymbol = String(setup.symbol || setup.pair || 'XAUUSD').split('(')[0].trim();
        var lotEl = document.getElementById('ea-lot');
        var lot = Number(setup.volume || (lotEl && lotEl.value) || 0.01);
        if (!isFinite(lot) || lot <= 0) lot = 0.01;
        var slPrice = Number(setup.stopLoss || setup.sl || 0);
        var tpPrice = Number(setup.takeProfit || setup.tp || 0);
        var entryPrice = Number(setup.entryPrice || setup.entry || 0);

        var ensureConnectedPromise = adapter.isConnected()
            ? Promise.resolve(adapter.getConnectionInfo())
            : connectToTickerAllAccount({ isStartup: false }).then(function (info) {
                if (!info || !adapter.isConnected()) {
                    throw new Error('Connect your TickerAll MT5 account first.');
                }
                return info;
            });

        return ensureConnectedPromise.then(function (info) {
            return ensureResolvedBrokerSymbol(rawSymbol, true).then(function (symInfo) {
                var exactCode = symInfo.code;
                var accId = (info && info.accountId) || cfg.getTickerAllAccountId();

                safeLog(
                    '[AI 1-Click] POST /v1/accounts/' + accId + '/orders -> ' +
                    sideUpper + ' ' + lot + ' ' + exactCode +
                    (slPrice > 0 ? (' | SL ' + slPrice) : '') +
                    (tpPrice > 0 ? (' | TP ' + tpPrice) : '') + ' (Idempotency-Key UUID)...',
                    'text-amber-400'
                );

                return adapter.placeOrder({
                    symbol: exactCode,
                    side: sideUpper,
                    lotSize: lot,
                    slPrice: slPrice > 0 ? slPrice : 0,
                    tpPrice: tpPrice > 0 ? tpPrice : 0,
                    referencePrice: entryPrice > 0 ? entryPrice : 0,
                    comment: 'PipTraderAI'
                }).then(function (fill) {
                    safeLog('[AI 1-Click] Filled Ticket #' + fill.ticketId + ' (' + exactCode + ' ' + sideUpper + ' ' + lot + ' lot)', 'text-buy');
                    safeToast('AI ' + sideUpper + ' Filled #' + fill.ticketId);
                    var listRef = getLivePositionsRef();
                    if (listRef) {
                        var quote = adapter.getLatestQuote(exactCode);
                        listRef.unshift({
                            id: 'LIVE-' + fill.ticketId,
                            ticket: String(fill.ticketId),
                            pair: exactCode,
                            side: sideUpper,
                            lot: lot,
                            entry: fill.entryPrice || entryPrice || (quote && (sideUpper === 'BUY' ? quote.ask : quote.bid)) || 0,
                            sl: slPrice > 0 ? slPrice : 0,
                            tp: tpPrice > 0 ? tpPrice : 0,
                            pnl: 0,
                            broker: formatDisplayLabel(info),
                            isLiveApi: true
                        });
                        if (typeof window.renderPositions === 'function') window.renderPositions();
                    }
                    syncBrokerAccountAndPositions({ forceLog: true, source: 'Post-Order Sync' });
                    return fill;
                }).catch(function (err) {
                    var errCode = err && err.bridgeErrorCode;
                    var isNotHot = errCode === 'BROKER_ACCOUNT_NOT_HOT';
                    var isRejected = errCode === 'BROKER_REJECTED';
                    if (isNotHot) {
                        setCardErrorBadge(err);
                        setInlineMt5Status('warn', '409 BROKER_ACCOUNT_NOT_HOT', err.message, true);
                    }
                    safeLog(
                        (isRejected ? '[AI 1-Click BROKER_REJECTED] ' : '[AI 1-Click ERROR] ') +
                        'Order rejected (' + exactCode + '): ' + ((err && err.message) || err),
                        'text-luminous'
                    );
                    safeToast(isNotHot ? '409 BROKER_ACCOUNT_NOT_HOT' : ('Order Rejected: ' + ((err && err.message) || 'Failed')));
                    throw err;
                });
            });
        });
    };

    window.closePositionById = function (id, reason) {
        if (!adapter.isConnected()) {
            return originalCloseById.apply(this, arguments);
        }
        var listRef = getLivePositionsRef();
        var idx = listRef ? listRef.findIndex(function (p) { return p.id === id; }) : -1;
        if (idx === -1) return;
        var pos = listRef[idx];
        if (!pos.isLiveApi) {
            return originalCloseById.apply(this, arguments);
        }

        var info = adapter.getConnectionInfo();
        safeLog(
            '[TickerAll] DELETE /v1/accounts/' + (info ? info.accountId : cfg.getTickerAllAccountId()) +
            '/positions/' + pos.ticket + ' (' + pos.pair + ' ' + pos.lot + ' lot)...',
            'text-amber-400'
        );
        adapter.closePosition(pos.ticket, pos.pair, pos.lot)
            .then(function (res) {
                pos.pnl = Number(res.realizedPnl || pos.pnl || 0);
                var accId = (info && info.accountId) || cfg.getTickerAllAccountId();
                if (accId) {
                    recordLocalClosedTrade(accId, {
                        ticket: pos.ticket,
                        symbol: pos.pair,
                        side: pos.side,
                        lot: pos.lot,
                        entry: pos.entry,
                        closePrice: res.closePrice || 0,
                        pnl: pos.pnl,
                        timestamp: Date.now(),
                        reason: reason || 'Manual Close'
                    });
                }
                safeLog('[TickerAll] ' + res.statusMessage, pos.pnl >= 0 ? 'text-buy' : 'text-luminous');
                originalCloseById.call(window, id, reason || 'TickerAll Close');
                syncBrokerAccountAndPositions();
            })
            .catch(function (err) {
                if (err && err.bridgeErrorCode === 'BROKER_ACCOUNT_NOT_HOT') {
                    setCardErrorBadge(err);
                    setInlineMt5Status('warn', '409 BROKER_ACCOUNT_NOT_HOT', err.message, true);
                }
                safeLog('[TickerAll ERROR] Close failed #' + pos.ticket + ': ' + err.message, 'text-luminous');
                safeToast('Close Failed: ' + err.message);
            });
    };

    // Close All: poll GET /v1/accounts/{accountId}/positions and DELETE each ticket
    // with a unique Idempotency-Key: crypto.randomUUID() header.
    window.closeAllPositions = function () {
        if (!adapter.isConnected()) {
            return originalCloseAll.apply(this, arguments);
        }
        var info = adapter.getConnectionInfo();
        var accId = info ? info.accountId : cfg.getTickerAllAccountId();
        safeLog('[TickerAll] Close All: fetching GET /v1/accounts/' + accId + '/positions...', 'text-amber-400');

        adapter.closeAllPositions()
            .then(function (summary) {
                if (!summary.total) {
                    safeLog('[TickerAll] Close All: no open positions found on MT5.', 'text-slate-400');
                    safeToast('No open MT5 positions');
                    syncBrokerAccountAndPositions();
                    return;
                }
                summary.closed.forEach(function (c) {
                    safeLog('[TickerAll] Closed ticket #' + c.ticket + ' (' + c.symbol + ' ' + c.lot + ' lot) via DELETE /positions/' + c.ticket, 'text-buy');
                });
                summary.failed.forEach(function (f) {
                    safeLog('[TickerAll ERROR] Failed to close #' + f.ticket + ': ' + f.error, 'text-luminous');
                });
                if (summary.closed.length) {
                    safeToast('Closed ' + summary.closed.length + '/' + summary.total + ' MT5 ticket(s)');
                } else if (summary.failed.length) {
                    safeToast('Close All failed: ' + summary.failed[0].error);
                }
                syncBrokerAccountAndPositions();
            })
            .catch(function (err) {
                if (err && err.bridgeErrorCode === 'BROKER_ACCOUNT_NOT_HOT') {
                    setCardErrorBadge(err);
                    setInlineMt5Status('warn', '409 BROKER_ACCOUNT_NOT_HOT', err.message, true);
                }
                safeLog('[TickerAll ERROR] Close All failed: ' + err.message, 'text-luminous');
                safeToast('Close All Failed: ' + err.message);
            });
    };

    // =========================================================================
    // 2. SUB-SECOND PARALLEL MULTI-TRADE BURST SCALPER ENGINE (PipScalperCore)
    //    - 500ms (configurable 500ms / 1000ms / 2500ms) inline Web Worker scanner
    //    - 10s Background Context: M5 EMA(9)/EMA(21) bias + M1 ATR(14) & EMA(5/13)
    //    - Rolling 8-tick buffer -> impulse >= tickSensitivity * M1_ATR(14)
    //    - Promise.allSettled parallel multi-trade bursts (3–10 orders) with
    //      unique Idempotency-Key UUID per order & staggered TPs (1.0x..6.2x ATR)
    //    - Live freeMargin guard (<= 65% free margin) & maxOpenBasket (default 10)
    //    - Parallel Break-Even lock via Promise.allSettled at TP1 or +0.9x ATR
    //    - Fast configurable burstCooldownSec (2s / 5s / 15s / 30s) re-entry
    // =========================================================================
    function refreshBackgroundContextIfNeeded(resolvedSymbol, symKey) {
        var core = window.PipScalperCore;
        var now = Date.now();
        var existing = backgroundContextBySymbol[symKey];
        if (existing && (now - (backgroundContextFetchedAt[symKey] || 0)) < BACKGROUND_CONTEXT_MS) {
            return Promise.resolve(existing);
        }
        return Promise.all([
            adapter.getHistoricalCandles({ symbol: resolvedSymbol, timeframe: 'M5', hours: 12 }).catch(function () { return []; }),
            adapter.getHistoricalCandles({ symbol: resolvedSymbol, timeframe: 'M1', hours: 4 }).catch(function () { return []; })
        ]).then(function (res) {
            var m5 = res[0] || [];
            var m1 = res[1] || [];
            var ctx = core && typeof core.computeBackgroundContext === 'function'
                ? core.computeBackgroundContext(m5, m1, resolvedSymbol)
                : { symbol: resolvedSymbol, m5Bias: 'NEUTRAL', m1Bias: 'NEUTRAL', m1Atr14: 1.0, updatedAt: Date.now() };
            backgroundContextBySymbol[symKey] = ctx;
            backgroundContextFetchedAt[symKey] = Date.now();
            return ctx;
        });
    }

    function ensureFreshFreeMargin(forceRefresh) {
        var now = Date.now();
        var curFree = latestAccountMetrics.freeMargin > 0
            ? latestAccountMetrics.freeMargin
            : Math.max(0, (latestAccountMetrics.equity || latestAccountMetrics.balance || 0) - (latestAccountMetrics.margin || 0));
        if (!forceRefresh && curFree > 0 && (now - lastAccountMarginRefreshAt) < 2500) {
            return Promise.resolve(curFree);
        }
        return adapter.getAccountBalance()
            .then(function (bal) {
                lastAccountMarginRefreshAt = Date.now();
                applyAccountMetricsToUi(bal, { forceLog: false, source: 'Margin Check' });
                return latestAccountMetrics.freeMargin > 0
                    ? latestAccountMetrics.freeMargin
                    : Math.max(0, (latestAccountMetrics.equity || latestAccountMetrics.balance || 0) - (latestAccountMetrics.margin || 0));
            })
            .catch(function () {
                return curFree;
            });
    }

    function runParallelBreakEvenForSymbol(resolvedSymbol, symKey, symbolOpen, quote, ctx) {
        var core = window.PipScalperCore;
        if (!core || !symbolOpen || !symbolOpen.length || !quote || !(quote.bid > 0 && quote.ask > 0)) {
            return Promise.resolve();
        }
        var basket = activeBasketBySymbol[symKey] || null;
        var beActions = core.evaluateBreakEvenUpdates({
            positions: symbolOpen,
            quote: quote,
            atr14: ctx && ctx.m1Atr14 ? ctx.m1Atr14 : 0,
            basketInitialCount: basket ? basket.count : 0,
            symbolCode: resolvedSymbol,
            alreadyLockedTickets: breakEvenModifiedTickets
        });
        if (!beActions.length) return Promise.resolve();

        beActions.forEach(function (act) {
            breakEvenModifiedTickets[String(act.ticket)] = true;
        });

        var promises = beActions.map(function (act) {
            return adapter.modifyPosition({
                ticket: act.ticket,
                symbol: act.symbol,
                sl: act.newSl,
                tp: act.tp,
                comment: 'PipScalperAI BE'
            }).then(function (res) {
                return { act: act, res: res };
            }).catch(function (err) {
                delete breakEvenModifiedTickets[String(act.ticket)];
                throw err;
            });
        });

        return Promise.allSettled(promises).then(function (results) {
            var lockedCount = 0;
            results.forEach(function (r) {
                if (r.status === 'fulfilled') lockedCount++;
            });
            if (lockedCount > 0) {
                safeLog(
                    '[EA PARALLEL BE] Locked ' + lockedCount + '/' + beActions.length + ' ' + resolvedSymbol +
                    ' position(s) at Break-Even (' + beActions[0].reason + ')',
                    'text-buy'
                );
            }
        });
    }

    function evaluateAndRunLiveRobotCycle() {
        var core = window.PipScalperCore;
        if (!core || !adapter.isConnected() || typeof eaRunning === 'undefined' || !eaRunning || isScanning) return;
        isScanning = true;

        var connInfo = adapter.getConnectionInfo();
        var scalperStore = window.PipTraderScalperSettings;
        var globalCfg = scalperStore ? scalperStore.getGlobal() : {
            lotSize: 0.01, burstCount: 5, tickScanIntervalMs: 500, maxOpenBasket: 10,
            burstCooldownSec: 5, tickSensitivity: 0.25, aggressiveBothWays: false, sessionProfitTarget: '100'
        };

        // Check Session Profit Target (+50%, +100% Double Account, or Unlimited)
        var targetKey = globalCfg.sessionProfitTarget || '100';
        if (sessionStartEquity > 0 && latestAccountMetrics.equity > 0 && (targetKey === '50' || targetKey === '100')) {
            var mult = targetKey === '50' ? 1.5 : 2.0;
            var targetEq = sessionStartEquity * mult;
            if (latestAccountMetrics.equity >= targetEq && !sessionTargetLocked) {
                sessionTargetLocked = true;
                var cSym = latestAccountMetrics.currencySymbol || '$';
                safeLog(
                    '[EA TARGET LOCKED] Session equity ' + cSym + latestAccountMetrics.equity.toFixed(2) +
                    ' reached +' + targetKey + '% target (' + cSym + targetEq.toFixed(2) + ') — pausing new entries.',
                    'text-buy'
                );
                safeToast('Session Target +' + targetKey + '% Reached — Profit Locked!');
            }
        }

        var now = Date.now();
        var positionsPromise = (now - lastPositionsRefreshAt >= POSITIONS_REFRESH_MS || lastPositionsRefreshAt === 0)
            ? adapter.getOpenPositions().then(function (remotePositions) {
                cachedRemotePositions = Array.isArray(remotePositions) ? remotePositions : [];
                lastPositionsRefreshAt = Date.now();
                applyRemotePositions(cachedRemotePositions, connInfo);
                return cachedRemotePositions;
            })
            : Promise.resolve(cachedRemotePositions);

        positionsPromise
            .then(function (livePos) {
                var pairEl = document.getElementById('ea-pair');
                var fallbackPair = (pairEl && pairEl.value) || 'XAUUSD';
                var enabledList = scalperStore ? scalperStore.getEnabledSymbols() : [fallbackPair];

                var scanPromises = enabledList.map(function (rawSym) {
                    if (typeof eaRunning === 'undefined' || !eaRunning) return Promise.resolve();
                    return ensureResolvedBrokerSymbol(rawSym, false).then(function (symInfo) {
                        var resolvedSymbol = symInfo.code;
                        var symKey = String(resolvedSymbol).toUpperCase();
                        var meta = core.inferSymbolMeta(resolvedSymbol);
                        var decimals = meta.decimals;
                        var symCfg = scalperStore ? scalperStore.getForSymbol(resolvedSymbol) : {
                            lotSize: 0.01, autoScaleLot: false, burstCount: 5, tickScanIntervalMs: 500,
                            maxOpenBasket: 10, burstCooldownSec: 5, tickSensitivity: 0.25,
                            aggressiveBothWays: false, sessionProfitTarget: '100', slPips: meta.minSlPips, tpPips: 40
                        };

                        var symbolOpen = (livePos || []).filter(function (p) {
                            return p && String(p.symbol || '').toUpperCase() === symKey;
                        });
                        if (symbolOpen.length === 0 && activeBasketBySymbol[symKey]) {
                            delete activeBasketBySymbol[symKey];
                        }

                        return Promise.all([
                            refreshBackgroundContextIfNeeded(resolvedSymbol, symKey),
                            adapter.getTick(resolvedSymbol)
                        ]).then(function (pairRes) {
                            var ctx = pairRes[0];
                            var quote = pairRes[1] || {};
                            if (!(quote.bid > 0 || quote.ask > 0)) return;

                            if (String(rawSym).toUpperCase() === String(fallbackPair).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6)) {
                                updateQuoteStrip(symInfo, quote, rawSym);
                            }

                            // Push live quote into rolling 8-tick impulse buffer
                            tickBufferBySymbol[symKey] = core.pushTickToBuffer(tickBufferBySymbol[symKey], quote, 8);

                            // 1) Parallel Break-Even check on any open positions for this symbol
                            return runParallelBreakEvenForSymbol(resolvedSymbol, symKey, symbolOpen, quote, ctx)
                                .then(function () {
                                    if (sessionTargetLocked) return;

                                    // 2) Fast cooldown & basket slot check
                                    var maxOpen = symCfg.maxOpenBasket || 10;
                                    if (symbolOpen.length >= maxOpen) return;

                                    var cooldownMs = Math.max(2, Number(symCfg.burstCooldownSec || 5)) * 1000;
                                    var lastBurstAt = lastBurstFiredAtBySymbol[symKey] || 0;
                                    if (lastBurstAt > 0 && (Date.now() - lastBurstAt) < cooldownMs) return;

                                    // 3) Evaluate live sub-second tick impulse via shared PipScalperCore
                                    var evalRes = core.evaluateTickImpulseSignal({
                                        ticks: tickBufferBySymbol[symKey],
                                        context: ctx,
                                        symbolCode: resolvedSymbol,
                                        tickSensitivity: symCfg.tickSensitivity,
                                        aggressiveBothWays: symCfg.aggressiveBothWays
                                    });

                                    if (evalRes.signal !== 'BUY' && evalRes.signal !== 'SELL') {
                                        var waitSig = [symKey, ctx.m5Bias, ctx.m1Bias, Math.floor(Date.now() / 15000)].join('|');
                                        if (waitSig !== lastLoggedWaitKey) {
                                            lastLoggedWaitKey = waitSig;
                                            safeLog(
                                                '[EA ' + currentWorkerIntervalMs + 'ms Tick Scan] ' + resolvedSymbol +
                                                ' | M5 ' + ctx.m5Bias + ' | ATR ' + Number(ctx.m1Atr14 || 0).toFixed(decimals) +
                                                ' | Open ' + symbolOpen.length + '/' + maxOpen +
                                                ' -> ' + evalRes.reason,
                                                'text-slate-400'
                                            );
                                        }
                                        return;
                                    }

                                    var side = evalRes.signal;
                                    var entryPrice = side === 'BUY' ? Number(quote.ask || quote.bid || 0) : Number(quote.bid || quote.ask || 0);
                                    if (!isFinite(entryPrice) || entryPrice <= 0) return;

                                    // 4) Check live freeMargin & build parallel burst plan
                                    return ensureFreshFreeMargin(true).then(function (liveFreeMargin) {
                                        var plan = core.buildBurstOrderPlan({
                                            symbolCode: resolvedSymbol,
                                            side: side,
                                            entryPrice: entryPrice,
                                            m1Atr14: ctx.m1Atr14,
                                            burstCount: symCfg.burstCount,
                                            lotSize: symCfg.lotSize,
                                            autoScaleLot: symCfg.autoScaleLot,
                                            sessionProfitTarget: symCfg.sessionProfitTarget,
                                            equity: latestAccountMetrics.equity || latestAccountMetrics.balance || 0,
                                            freeMargin: liveFreeMargin,
                                            openCount: symbolOpen.length,
                                            maxOpenBasket: maxOpen,
                                            currency: latestAccountMetrics.currency || 'USD',
                                            slPips: symCfg.slPips
                                        });

                                        if (!plan.ok || !plan.orders.length) {
                                            safeLog(
                                                '[EA Margin/Basket Guard] ' + resolvedSymbol + ' ' + side + ' skipped: ' + plan.skipReason,
                                                'text-amber-400'
                                            );
                                            return;
                                        }

                                        // Arm fast cooldown immediately to prevent duplicate bursts on the next 500ms tick
                                        lastBurstFiredAtBySymbol[symKey] = Date.now();

                                        safeLog(
                                            '[EA PARALLEL BURST ' + plan.orders.length + 'x] ' + resolvedSymbol + ' ' + side +
                                            ' (' + evalRes.reason + ') | ' + plan.lotSize.toFixed(2) + ' lot x ' + plan.orders.length +
                                            ' | SL ' + plan.slPrice.toFixed(decimals) +
                                            ' | Staggered TPs: 1.0x..' + plan.orders[plan.orders.length - 1].tpMultiplier.toFixed(1) + 'x ATR',
                                            side === 'BUY' ? 'text-buy' : 'text-luminous'
                                        );

                                        // 5) Fire ALL orders simultaneously in parallel via Promise.allSettled
                                        //    (brokerAdapter.js injects a fresh Idempotency-Key: crypto.randomUUID() per request)
                                        var burstStartMs = Date.now();
                                        var orderPromises = plan.orders.map(function (order) {
                                            return adapter.placeOrder({
                                                symbol: order.symbol,
                                                side: order.side,
                                                lotSize: order.lotSize,
                                                slPips: order.slPips,
                                                tpPips: order.tpPips,
                                                slPrice: order.slPrice,
                                                tpPrice: order.tpPrice,
                                                liveQuote: quote,
                                                comment: order.comment
                                            }).then(function (fill) {
                                                return { order: order, fill: fill };
                                            });
                                        });

                                        return Promise.allSettled(orderPromises).then(function (settled) {
                                            var elapsedMs = Date.now() - burstStartMs;
                                            var filledTickets = [];
                                            var failedMsgs = [];
                                            var listRef = getLivePositionsRef();

                                            settled.forEach(function (resItem, idx) {
                                                var ord = plan.orders[idx];
                                                if (resItem.status === 'fulfilled') {
                                                    var fill = resItem.value.fill;
                                                    var tk = String(fill.ticketId);
                                                    filledTickets.push(tk);
                                                    initialSlDistByTicket[tk] = plan.slDistance;
                                                    var newPosObj = {
                                                        ticket: tk,
                                                        symbol: resolvedSymbol,
                                                        side: side,
                                                        lot: ord.lotSize,
                                                        entry: fill.entryPrice || entryPrice,
                                                        sl: ord.slPrice,
                                                        tp: ord.tpPrice,
                                                        pnl: 0
                                                    };
                                                    cachedRemotePositions.unshift(newPosObj);
                                                    if (listRef) {
                                                        listRef.unshift({
                                                            id: 'LIVE-' + tk,
                                                            ticket: tk,
                                                            pair: resolvedSymbol,
                                                            side: side,
                                                            lot: ord.lotSize,
                                                            entry: fill.entryPrice || entryPrice,
                                                            sl: ord.slPrice,
                                                            tp: ord.tpPrice,
                                                            pnl: 0,
                                                            broker: formatDisplayLabel(connInfo),
                                                            isLiveApi: true
                                                        });
                                                    }
                                                } else {
                                                    var errObj = resItem.reason;
                                                    if (errObj && errObj.bridgeErrorCode === 'BROKER_ACCOUNT_NOT_HOT') {
                                                        setCardErrorBadge(errObj);
                                                        setInlineMt5Status('warn', '409 BROKER_ACCOUNT_NOT_HOT', errObj.message, true);
                                                    }
                                                    failedMsgs.push('#' + ord.index + ': ' + ((errObj && errObj.message) || errObj));
                                                }
                                            });

                                            if (filledTickets.length > 0) {
                                                var prevCount = activeBasketBySymbol[symKey] ? activeBasketBySymbol[symKey].count : 0;
                                                activeBasketBySymbol[symKey] = {
                                                    symbol: resolvedSymbol,
                                                    side: side,
                                                    entry: entryPrice,
                                                    count: Math.max(prevCount, symbolOpen.length + filledTickets.length),
                                                    atr: ctx.m1Atr14 || (plan.slDistance * 0.5),
                                                    tp1Dist: plan.tp1Distance,
                                                    tickets: filledTickets,
                                                    openedAt: Date.now()
                                                };
                                                safeLog(
                                                    '[EA BURST FILLED] ' + filledTickets.length + '/' + plan.orders.length +
                                                    ' parallel ' + side + ' orders on ' + resolvedSymbol + ' in ' + elapsedMs + 'ms' +
                                                    (failedMsgs.length ? (' (' + failedMsgs.length + ' skipped)') : ''),
                                                    'text-buy'
                                                );
                                                if (typeof window.renderPositions === 'function') window.renderPositions();
                                                safeToast('Parallel Burst ' + side + ': ' + filledTickets.length + '/' + plan.orders.length + ' on ' + resolvedSymbol + ' (' + elapsedMs + 'ms)');
                                                lastPositionsRefreshAt = 0;
                                                syncBrokerAccountAndPositions({ forceLog: false, source: 'Parallel Burst Sync' });
                                            } else if (failedMsgs.length) {
                                                safeLog('[EA BURST FAILED] ' + resolvedSymbol + ' — ' + failedMsgs[0], 'text-luminous');
                                            }
                                        });
                                    });
                                });
                        });
                    }).catch(function (symErr) {
                        safeLog('[EA ERROR] Tick scan failed (' + rawSym + '): ' + ((symErr && symErr.message) || symErr), 'text-luminous');
                    });
                });

                return Promise.allSettled(scanPromises);
            })
            .catch(function (err) {
                var errCode = err && err.bridgeErrorCode;
                if (errCode === 'BROKER_ACCOUNT_NOT_HOT') {
                    setCardErrorBadge(err);
                    setInlineMt5Status('warn', '409 BROKER_ACCOUNT_NOT_HOT', err.message, true);
                }
                safeLog('[EA ERROR] Cycle failed: ' + ((err && err.message) || err), 'text-luminous');
            })
            .finally(function () {
                isScanning = false;
            });
    }

    // Hot-reload Web Worker interval when user changes Tick Scan Speed in Quotes (⋮)
    window.addEventListener('piptrader:scalper-settings-changed', function () {
        if (typeof eaRunning === 'undefined' || !eaRunning) return;
        var nextMs = getConfiguredScanIntervalMs();
        if (nextMs !== currentWorkerIntervalMs) {
            startBackgroundEaScheduler(evaluateAndRunLiveRobotCycle, nextMs);
            var statusText = document.getElementById('ea-status-text');
            if (statusText) statusText.textContent = 'TURBO BURST LIVE (' + nextMs + 'ms)';
            safeLog('[EA SPEED] Live tick scanner updated to ' + nextMs + 'ms.', 'text-luminous');
        }
    });

    window.startScalpingEA = function () {
        if (!adapter.isConnected()) {
            safeToast('Sign in to your MT5 account first');
            if (typeof window.openMt5LoginModal === 'function') window.openMt5LoginModal();
            return;
        }
        var info = adapter.getConnectionInfo();
        var label = formatDisplayLabel(info);
        if (typeof mt5Connected !== 'undefined') mt5Connected = true;
        if (typeof connectedBroker !== 'undefined') connectedBroker = info.server || 'MT5';
        if (typeof connectedServer !== 'undefined') connectedServer = label;

        var scanMs = getConfiguredScanIntervalMs();
        sessionStartEquity = latestAccountMetrics.equity || latestAccountMetrics.balance || Number((info && (info.equity || info.balance)) || 0);
        sessionTargetLocked = false;
        if (typeof eaRunning !== 'undefined') eaRunning = true;
        if (typeof cfg.setPersistedEaRunning === 'function') cfg.setPersistedEaRunning(true);
        setBackgroundBadgeVisible(true);
        acquireScreenWakeLock();
        if (window.AndroidAiBridge && typeof window.AndroidAiBridge.setBackgroundExecutionActive === 'function') {
            try { window.AndroidAiBridge.setBackgroundExecutionActive(true); } catch (_) {}
        }

        var dot = document.getElementById('ea-status-dot');
        if (dot) dot.className = 'dot dot-luminous animate-pulse';
        var statusText = document.getElementById('ea-status-text');
        if (statusText) {
            statusText.style.color = 'var(--red-400)';
            statusText.textContent = 'TURBO BURST LIVE (' + scanMs + 'ms)';
        }
        var btn = document.getElementById('ea-toggle-btn');
        if (btn) {
            btn.className = 'stop-cta';
            btn.innerHTML = (typeof svgIcon === 'function' ? svgIcon('square', 13, 'currentColor') : '&#9632;') + '<span>Stop EA</span>';
        }

        window.dispatchEvent(new CustomEvent('piptrader:ea-state-changed', { detail: { running: true } }));

        var scalperStore = window.PipTraderScalperSettings;
        var enabledPairs = scalperStore ? scalperStore.getEnabledSymbols() : ['XAUUSD'];
        var gCfg = scalperStore ? scalperStore.getGlobal() : { burstCount: 5, lotSize: 0.01, maxOpenBasket: 10, burstCooldownSec: 5, sessionProfitTarget: '100' };
        lastLoggedWaitKey = '';
        lastResolvedSymbolDisplay = '';
        backgroundContextFetchedAt = {};
        lastPositionsRefreshAt = 0;
        stopBackgroundEaScheduler();

        adapter.getAvailableSymbols()
            .then(function (symbols) {
                if (symbols && symbols.length) {
                    populateDynamicBrokerSymbols(symbols);
                }
            })
            .catch(function () {})
            .then(function () {
                if (typeof eaRunning === 'undefined' || !eaRunning) return;
                safeLog(
                    '[EA STARTED] ' + scanMs + 'ms Parallel Burst Worker active on ' + label +
                    ' | Pairs: ' + enabledPairs.join(', ') + ' | ' + gCfg.burstCount + 'x Parallel @ ' +
                    gCfg.lotSize.toFixed(2) + ' lot | Max ' + (gCfg.maxOpenBasket || 10) +
                    ' | CD ' + (gCfg.burstCooldownSec || 5) + 's | Target: ' +
                    (scalperStore ? scalperStore.getTargetLabel(gCfg.sessionProfitTarget) : '+100%'),
                    'text-luminous'
                );
                safeToast('PIP SCALPER AI Active (' + gCfg.burstCount + 'x Parallel • ' + scanMs + 'ms)');
                evaluateAndRunLiveRobotCycle();
                startBackgroundEaScheduler(evaluateAndRunLiveRobotCycle, scanMs);
            });
    };

    window.stopScalpingEA = function () {
        stopBackgroundEaScheduler();
        releaseScreenWakeLock();
        setBackgroundBadgeVisible(false);
        sessionTargetLocked = false;
        if (typeof cfg.setPersistedEaRunning === 'function') cfg.setPersistedEaRunning(false);
        if (window.AndroidAiBridge && typeof window.AndroidAiBridge.setBackgroundExecutionActive === 'function') {
            try { window.AndroidAiBridge.setBackgroundExecutionActive(false); } catch (_) {}
        }
        isScanning = false;
        var res = typeof originalStopEA === 'function' ? originalStopEA.apply(this, arguments) : undefined;
        window.dispatchEvent(new CustomEvent('piptrader:ea-state-changed', { detail: { running: false } }));
        return res;
    };

    function syncAccountIdInputs(accountId) {
        var modalInput = shadow ? shadow.getElementById('m-tickerall-account-id') : null;
        if (modalInput && modalInput.value !== accountId) modalInput.value = accountId || '';
    }

    function connectToTickerAllAccount(opts) {
        var isStartup = Boolean(opts && opts.isStartup);
        var rawId = (opts && opts.accountId) || cfg.getTickerAllAccountId();
        var accountId = String(rawId || '').trim();
        if (!accountId) {
            toggleConnectionCardMode(false, null);
            return Promise.resolve(null);
        }
        cfg.setTickerAllAccountId(accountId);
        syncAccountIdInputs(accountId);

        var connectBtn = document.getElementById('mt5-connect-btn');
        var badge = document.getElementById('mt5-conn-badge');

        safeLog(
            '[TickerAll] Syncing GET ' + cfg.getTickerAllBaseUrl() + '/v1/accounts/' + accountId + '...',
            'text-amber-400'
        );

        if (connectBtn) {
            connectBtn.disabled = true;
            connectBtn.textContent = 'Syncing...';
        }
        if (badge) {
            badge.textContent = 'SYNCING...';
            badge.className = 'pill pill-amber';
            badge.style.background = '';
            badge.style.borderColor = '';
            badge.style.color = '';
        }
        setInlineMt5Status(
            'warn',
            'Connecting to TickerAll Cloud MT5...',
            'GET /v1/accounts/' + accountId,
            false
        );

        return adapter.connect({
            apiType: 'tickerAllProxy',
            accountId: accountId
        }).then(function (info) {
            showMsg('', '');
            onBrokerConnected(info, isStartup);
            refreshModalView();
            return info;
        }).catch(function (err) {
            var errMsg = (err && err.message) ? err.message : String(err || 'TickerAll connection failed');
            var errCode = err && err.bridgeErrorCode;
            var errTitle = errCode === 'BROKER_ACCOUNT_NOT_HOT'
                ? '409 BROKER_ACCOUNT_NOT_HOT'
                : ((err && err.bridgeErrorLabel) || 'Connection Failed');

            setCardErrorBadge(err);
            setInlineMt5Status(
                errCode === 'BROKER_ACCOUNT_NOT_HOT' ? 'warn' : 'err',
                errTitle,
                errMsg,
                true
            );
            safeLog('[TickerAll ERROR] ' + errMsg, 'text-luminous');
            if (!isStartup) {
                safeToast(errTitle);
            }
            setModalConnBadge(false, errTitle);
            showMsg(errMsg, 'err');
            return null;
        }).finally(function () {
            if (connectBtn) {
                connectBtn.disabled = false;
                connectBtn.className = 'luminous-cta';
                connectBtn.textContent = 'Sync Account';
            }
        });
    }

    // Per-User Demo/Live Login via POST /v1/sessions (NEVER stores password)
    window.loginMt5Session = function (overrideCreds) {
        var platEl = document.getElementById('mt5-login-platform');
        var srvEl = document.getElementById('mt5-login-server');
        var idEl = document.getElementById('mt5-login-id');
        var pwEl = document.getElementById('mt5-login-password');
        var submitBtn = document.getElementById('mt5-login-submit-btn');

        var platform = (overrideCreds && overrideCreds.broker) || (platEl && platEl.value) || 'MT5';
        var server = String((overrideCreds && overrideCreds.server) || (srvEl && srvEl.value) || '').trim();
        var loginId = String((overrideCreds && overrideCreds.account) || (idEl && idEl.value) || '').trim();
        var password = String((overrideCreds && overrideCreds.password) || (pwEl && pwEl.value) || '');

        if (!server || !loginId || !password) {
            var missingMsg = 'Enter your Broker Server, numeric MT5 Login ID, and Password.';
            setInlineMt5Status('err', 'Credentials Required', missingMsg, false);
            safeToast(missingMsg);
            return Promise.resolve(null);
        }

        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Creating MT5 Session...';
        }
        setInlineMt5Status('warn', 'Authenticating MT5 Session...', 'POST /v1/sessions (' + platform + ' • ' + server + ')', false);
        safeLog('[Session] POST /v1/sessions for ' + platform + ' ' + server + ' (' + cfg.maskLoginId(loginId) + ')...', 'text-amber-400');

        return adapter.createSession({
            broker: platform,
            server: server,
            account: Number(loginId),
            password: password,
            terminalType: 'MOBILE'
        }).then(function (sess) {
            // Immediately wipe password from DOM memory — NEVER store password
            if (pwEl) pwEl.value = '';
            cfg.saveSession({
                accountId: sess.accountId,
                server: sess.server,
                maskedLogin: sess.maskedLogin,
                platform: sess.platform,
                isDemoPreset: false
            });
            safeLog('[Session] Created private session ' + sess.accountId + ' (' + sess.server + ' ' + sess.maskedLogin + ').', 'text-buy');
            return connectToTickerAllAccount({ isStartup: false, accountId: sess.accountId });
        }).catch(function (err) {
            var errMsg = (err && err.message) ? err.message : String(err || 'MT5 Login failed');
            setCardErrorBadge(err);
            setInlineMt5Status('err', 'MT5 Login Failed', errMsg, false);
            safeLog('[Session ERROR] ' + errMsg, 'text-luminous');
            safeToast('MT5 Login Failed');
            return null;
        }).finally(function () {
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerHTML = (typeof svgIcon === 'function' ? svgIcon('plug-zap', 15) : '') + '<span>Login &amp; Connect MT5</span>';
            }
        });
    };

    // Small separate Demo Preset loader for testing
    window.loadDemoPresetAccount = function () {
        var demoId = cfg.defaultAccountId;
        cfg.saveSession({
            accountId: demoId,
            server: 'JustMarkets-Demo',
            maskedLogin: '****6868',
            platform: 'MT5',
            isDemoPreset: true
        });
        safeLog('[Session] Loading Demo Preset (' + demoId + ' / JustMarkets-Demo)...', 'text-amber-400');
        return connectToTickerAllAccount({ isStartup: false, accountId: demoId });
    };

    // Wire the Auto MT5 card's Sync Account, Disconnect, and Test buttons
    window.toggleMT5Connection = function () {
        var accId = cfg.getTickerAllAccountId();
        if (!accId) {
            safeToast('Sign in with your MT5 credentials or Load Demo Preset');
            return;
        }
        connectToTickerAllAccount({ isStartup: false, accountId: accId });
    };

    function clearLivePositionsState() {
        var listRef = getLivePositionsRef();
        if (!listRef) return;
        for (var i = listRef.length - 1; i >= 0; i--) {
            if (listRef[i].isLiveApi) {
                listRef.splice(i, 1);
            }
        }
        if (typeof window.renderPositions === 'function') window.renderPositions();
    }

    function performDisconnectAndCleanup() {
        var activeInfo = adapter.getConnectionInfo();
        var targetAccountId = String(
            (activeInfo && activeInfo.accountId) ||
            cfg.getTickerAllAccountId() ||
            ''
        ).trim();

        // 1. Clear localStorage session & local live state
        if (typeof cfg.clearTickerAllAccountId === 'function') {
            cfg.clearTickerAllAccountId();
        }
        if (typeof cfg.setPersistedEaRunning === 'function') {
            cfg.setPersistedEaRunning(false);
        }
        clearLivePositionsState();
        if (adapter.isConnected()) {
            onBrokerDisconnected();
        } else {
            syncHeaderForLiveApi(null);
            updateModalAccountStrip(null);
        }
        hydrateAccountInput();
        refreshModalView();
        showMsg('', '');

        // 2. Free unused per-user slot via DELETE /v1/accounts/{accountId},
        //    protecting the shared demo account (cmxfws57gaq2gtl01nofw8gk3).
        if (!targetAccountId || (typeof cfg.isSharedDemoAccountId === 'function' && cfg.isSharedDemoAccountId(targetAccountId))) {
            safeLog('[TickerAll] Local session cleared (shared demo slot preserved).', 'text-amber-400');
            return Promise.resolve({ skipped: true });
        }

        safeLog('[TickerAll] Freeing slot via DELETE /v1/accounts/' + targetAccountId + '...', 'text-amber-400');
        return adapter.deleteAccountSlot(targetAccountId)
            .then(function (res) {
                if (res && res.deleted) {
                    safeLog('[TickerAll] Slot freed via DELETE /v1/accounts/' + targetAccountId + ' (HTTP ' + res.status + ').', 'text-buy');
                    safeToast('Disconnected & slot freed');
                }
                return res;
            })
            .catch(function (err) {
                safeLog('[TickerAll] Session cleared; slot cleanup warning (' + targetAccountId + '): ' + ((err && err.message) || 'Unknown error'), 'text-amber-400');
                return null;
            });
    }

    window.disconnectTickerAll = function () {
        performDisconnectAndCleanup();
    };

    window.testTickerAllEngine = function () {
        var savedId = cfg.getTickerAllAccountId();
        if (!savedId) {
            safeToast('Sign in to your MT5 account first');
            return;
        }
        syncAccountIdInputs(savedId);

        var testBtn = document.getElementById('mt5-test-engine-btn');
        var pairEl = document.getElementById('ea-pair');
        var activeSymbol = (pairEl && pairEl.value) || 'XAUUSD';

        if (testBtn) {
            testBtn.disabled = true;
            testBtn.textContent = 'Testing TickerAll Engine...';
        }
        setInlineMt5Status('warn', 'Testing TickerAll Engine...', 'Checking /v1/accounts/' + savedId + ', /positions, /symbols, and ' + activeSymbol + ' candles...', false);
        safeLog('[DRY-RUN] Testing TickerAll Cloud MT5 engine for ' + savedId + ' (' + activeSymbol + ')...', 'text-amber-400');

        adapter.runBridgeDryRun({
            accountId: savedId,
            symbol: activeSymbol,
            timeframe: 'M1',
            count: 200
        }).then(function (res) {
            var acc = res.account || {};
            var label = formatDisplayLabel(acc);
            var posCount = Array.isArray(res.positions) ? res.positions.length : 0;
            var ev = res.evaluation || { signal: 'WAIT', reason: 'No evaluation' };
            var detail =
                '200 OK (' + res.health.latencyMs + 'ms) • ' + label + '\n' +
                'Balance: ' + Number(acc.balance || 0).toFixed(2) + ' ' + (acc.currency || 'USD') +
                ' | Equity: ' + Number(acc.equity || acc.balance || 0).toFixed(2) + ' | Open Tickets: ' + posCount + '\n' +
                'Engine (' + res.symbol + '): ' + ev.signal + ' — ' + ev.reason + ' (Dry-Run: no order placed)';
            setInlineMt5Status('ok', 'TickerAll Engine Verified', detail, false);
            safeLog('[DRY-RUN OK] ' + label + ' (' + res.health.latencyMs + 'ms) | Open: ' + posCount + ' | Signal: ' + ev.signal, 'text-buy');
            safeToast('TickerAll Engine OK (' + res.health.latencyMs + 'ms)');
        }).catch(function (err) {
            var errMsg = (err && err.message) ? err.message : String(err || 'Engine test failed');
            var errCode = err && err.bridgeErrorCode;
            var errTitle = errCode === 'BROKER_ACCOUNT_NOT_HOT' ? '409 BROKER_ACCOUNT_NOT_HOT' : ((err && err.bridgeErrorLabel) || 'Engine Test Failed');
            setCardErrorBadge(err);
            setInlineMt5Status(errCode === 'BROKER_ACCOUNT_NOT_HOT' ? 'warn' : 'err', errTitle, errMsg, true);
            safeLog('[DRY-RUN ERROR] ' + errMsg, 'text-luminous');
            safeToast(errTitle);
        }).finally(function () {
            if (testBtn) {
                testBtn.disabled = false;
                testBtn.textContent = 'Test TickerAll Engine';
            }
        });
    };

    // =========================================================================
    // 3. TICKERALL CLOUD MT5 SETTINGS MODAL + DRY-RUN CHECK
    // =========================================================================
    var topActions = document.querySelector('.top-actions');
    if (topActions && !document.getElementById('pt-mt5-login-trigger')) {
        var triggerBtn = document.createElement('button');
        triggerBtn.id = 'pt-mt5-login-trigger';
        triggerBtn.className = 'theme-toggle-btn';
        triggerBtn.setAttribute('aria-label', 'Open TickerAll Account Settings');
        triggerBtn.innerHTML =
            '<span id="pt-mt5-btn-dot" style="width:7px;height:7px;border-radius:999px;background:var(--red-500);display:inline-block;"></span>' +
            '<span>MT5</span>';
        triggerBtn.addEventListener('click', openSettingsModal);
        topActions.insertBefore(triggerBtn, topActions.firstChild);
    }

    var supportDialog = document.querySelector('#support-modal .support-dialog');
    if (supportDialog && !document.getElementById('pt-settings-mt5-shortcut')) {
        var settingsMt5Btn = document.createElement('button');
        settingsMt5Btn.id = 'pt-settings-mt5-shortcut';
        settingsMt5Btn.type = 'button';
        settingsMt5Btn.className = 'luminous-cta';
        settingsMt5Btn.style.cssText = 'width:100%; padding:11px; margin-bottom:10px; font-size:12.5px;';
        settingsMt5Btn.textContent = 'TickerAll Cloud MT5 Settings';
        settingsMt5Btn.addEventListener('click', function () {
            if (typeof window.toggleSupportModal === 'function') window.toggleSupportModal();
            openSettingsModal();
        });
        var closeSupportBtn = supportDialog.querySelector('button.slate-btn');
        if (closeSupportBtn) {
            supportDialog.insertBefore(settingsMt5Btn, closeSupportBtn);
        } else {
            supportDialog.appendChild(settingsMt5Btn);
        }
    }

    var modalHost = document.createElement('div');
    modalHost.id = 'pt-mobile-login-host';
    modalHost.style.cssText = 'position:fixed;inset:0;z-index:9990;display:none;';
    var shadow = modalHost.attachShadow({ mode: 'open' });

    shadow.innerHTML = [
        '<style>',
        '  *, *::before, *::after { box-sizing: border-box; }',
        '  .ov { position:fixed; inset:0; background:rgba(5,8,15,0.88); backdrop-filter:blur(10px); display:flex; align-items:center; justify-content:center; padding:14px; font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; color:#f8fafc; }',
        '  .sheet { width:100%; max-width:430px; max-height:90vh; overflow-y:auto; background:#131826; border:1px solid rgba(255,59,92,0.42); border-radius:24px; padding:20px; box-shadow:0 24px 60px rgba(0,0,0,0.68), 0 0 28px rgba(255,23,68,0.18); }',
        '  .row { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }',
        '  .title { font-size:17px; font-weight:800; margin:0; color:#fff; }',
        '  .sub { font-size:12px; color:#94a3b8; margin:6px 0 12px; line-height:1.5; }',
        '  .close-btn { width:34px; height:34px; border-radius:999px; border:1px solid #334155; background:#1e293b; color:#cbd5e1; font-weight:800; cursor:pointer; }',
        '  .field { background:#0d111b; border:1px solid #1e293b; border-radius:12px; padding:9px 12px; margin-bottom:10px; }',
        '  .lbl { display:block; font-size:9.5px; font-weight:700; text-transform:uppercase; letter-spacing:0.05em; color:#94a3b8; margin-bottom:4px; }',
        '  .inp { width:100%; background:transparent; border:none; outline:none; color:#fff; font-size:13px; font-weight:600; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; }',
        '  .ro-url { font-size:11px; font-weight:700; color:#e2e8f0; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; word-break:break-all; }',
        '  .hint { font-size:10.5px; color:#64748b; margin-top:4px; line-height:1.4; }',
        '  .cta { width:100%; padding:13px; border-radius:13px; border:none; cursor:pointer; background:linear-gradient(90deg,#ff0a3c,#ff2e55,#ff5470); box-shadow:0 4px 20px rgba(255,23,68,0.48); color:#fff; font-size:13.5px; font-weight:800; min-height:48px; }',
        '  .cta:disabled { opacity:0.65; cursor:not-allowed; }',
        '  .test-cta { width:100%; padding:12px; border-radius:12px; border:1px solid rgba(34,211,238,0.45); background:rgba(34,211,238,0.12); color:#22d3ee; font-size:12.5px; font-weight:800; cursor:pointer; min-height:46px; margin-top:10px; }',
        '  .test-cta:disabled { opacity:0.65; cursor:not-allowed; }',
        '  .btn-slate { width:100%; padding:10px; border-radius:11px; border:1px solid #334155; background:#1e293b; color:#e2e8f0; font-size:12px; font-weight:700; cursor:pointer; min-height:42px; margin-top:8px; }',
        '  .msg { font-size:11.5px; padding:9px 11px; border-radius:11px; margin-bottom:10px; display:none; line-height:1.45; word-break:break-word; white-space:pre-wrap; }',
        '  .msg.err { display:block; background:rgba(255,23,68,0.15); border:1px solid rgba(255,59,92,0.45); color:#ff7a92; }',
        '  .msg.ok { display:block; background:rgba(34,197,94,0.14); border:1px solid rgba(34,197,94,0.42); color:#4ade80; }',
        '  .badge { font-size:10px; font-weight:700; padding:3px 9px; border-radius:999px; background:rgba(255,23,68,0.16); border:1px solid rgba(255,59,92,0.45); color:#ff6b81; }',
        '  .conn-pill { font-size:10.5px; font-weight:700; padding:3px 9px; border-radius:999px; background:rgba(148,163,184,0.12); border:1px solid rgba(148,163,184,0.28); color:#94a3b8; }',
        '  .conn-pill.connected { background:rgba(34,197,94,0.16); border-color:rgba(34,197,94,0.45); color:#22c55e; }',
        '  .acct-box { display:none; background:#0d111b; border:1px solid rgba(34,197,94,0.32); border-radius:12px; padding:10px 12px; margin-bottom:10px; font-size:11px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; color:#cbd5e1; line-height:1.6; white-space:pre-wrap; }',
        '  .acct-box.show { display:block; }',
        '  .dry-box { display:none; background:#090d16; border:1px solid #1e293b; border-radius:12px; padding:10px 12px; margin-top:10px; font-size:11px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; color:#e2e8f0; line-height:1.55; white-space:pre-wrap; word-break:break-word; }',
        '  .dry-box.show { display:block; }',
        '  .title-wrap { display:flex; align-items:center; gap:10px; min-width:0; }',
        '  .brand-thumb { width:46px; height:32px; border-radius:9px; overflow:hidden; border:1px solid rgba(255,23,68,0.58); box-shadow:0 0 14px rgba(255,23,68,0.4); background:#050102; flex-shrink:0; }',
        '  .brand-thumb img { width:100%; height:100%; object-fit:cover; display:block; }',
        '  .wordmark { display:inline-flex; align-items:baseline; font-style:italic; font-weight:900; letter-spacing:-0.03em; line-height:1; }',
        '  .wm-pip { font-size:17px; color:#ff1744; text-shadow:0 0 10px rgba(255,23,68,0.55); }',
        '  .wm-trader { font-size:17px; color:#ffffff; }',
        '  .wm-ai-box { display:inline-flex; flex-direction:column; align-items:flex-end; margin-left:1px; line-height:0.9; }',
        '  .wm-ai { font-size:21px; color:#ff1744; text-shadow:0 0 12px rgba(255,23,68,0.65); }',
        '  .wm-trails { display:flex; flex-direction:column; align-items:flex-end; gap:1.5px; width:24px; margin-top:1px; }',
        '  .wm-trails span { display:block; height:1.6px; border-radius:999px; background:linear-gradient(90deg,rgba(255,23,68,0),#ff1744 65%,#ff5470); }',
        '  .wm-trails span:nth-child(1) { width:24px; }',
        '  .wm-trails span:nth-child(2) { width:17px; }',
        '  .wm-trails span:nth-child(3) { width:11px; }',
        '  .wm-tag { font-size:8px; font-weight:800; font-style:italic; letter-spacing:0.12em; color:#cbd5e1; text-transform:uppercase; margin-top:3px; }',
        '  .wm-tag b { color:#ff1744; }',
        '  .sig-buy { color:#22c55e; font-weight:800; }',
        '  .sig-sell { color:#ff5470; font-weight:800; }',
        '  .sig-wait { color:#fbbf24; font-weight:800; }',
        '</style>',
        '<div class="ov" id="m-backdrop">',
        '  <div class="sheet">',
        '    <div class="row" style="margin-bottom:8px;">',
        '      <div class="title-wrap">',
        '        <div class="brand-thumb"><img src="./icons/brand-bull-mark.png" alt="PipTraderAI Red Bull"></div>',
        '        <div>',
        '          <div class="wordmark" id="m-title"><span class="wm-pip">Pip</span><span class="wm-trader">Trader</span><span class="wm-ai-box"><span class="wm-ai">AI</span><span class="wm-trails"><span></span><span></span><span></span></span></span></div>',
        '          <div class="wm-tag">TRADE SMARTER <b>&bull;</b> PROFIT HIGHER</div>',
        '        </div>',
        '      </div>',
        '      <button type="button" class="close-btn" id="m-close" aria-label="Close">✕</button>',
        '    </div>',
        '    <div id="m-msg" class="msg"></div>',

        '    <div id="step-tickerall">',
        '      <div class="row" style="margin-bottom:8px;">',
        '        <span class="badge">TickerAll Cloud MT5</span>',
        '        <span class="conn-pill" id="m-conn-state">Not Connected</span>',
        '      </div>',
        '      <div id="m-account-strip" class="acct-box"></div>',
        '      <div class="field">',
        '        <label class="lbl" for="m-login-platform">Platform (MT5 / MT4)</label>',
        '        <select id="m-login-platform" class="inp" style="background:#0d111b;color:#fff;"><option value="MT5">MT5</option><option value="MT4">MT4</option></select>',
        '      </div>',
        '      <div class="field">',
        '        <label class="lbl" for="m-login-server">Broker Server</label>',
        '        <input id="m-login-server" class="inp" type="text" autocomplete="off" placeholder="JustMarkets-Demo">',
        '      </div>',
        '      <div class="field">',
        '        <label class="lbl" for="m-login-id">MT5 Login ID</label>',
        '        <input id="m-login-id" class="inp" type="text" inputmode="numeric" autocomplete="off" placeholder="e.g. 51234567">',
        '      </div>',
        '      <div class="field">',
        '        <label class="lbl" for="m-login-password">MT5 Password (Never Stored)</label>',
        '        <input id="m-login-password" class="inp" type="password" autocomplete="off" placeholder="Trading password">',
        '      </div>',
        '      <button type="button" id="m-login-btn" class="cta">Login &amp; Connect MT5</button>',
        '      <button type="button" id="m-demo-btn" class="btn-slate">Use Demo Account</button>',
        '      <div class="field" style="margin-top:10px;">',
        '        <label class="lbl" for="m-tickerall-account-id">Or Connect Existing Session Account ID</label>',
        '        <input id="m-tickerall-account-id" class="inp" type="text" autocomplete="off" placeholder="Session accountId">',
        '        <div class="hint">Private per-device session stored in localStorage.</div>',
        '      </div>',
        '      <button type="button" id="m-connect-btn" class="btn-slate">Sync Existing Account ID</button>',
        '      <button type="button" id="m-dry-run-btn" class="test-cta">Test TickerAll Engine</button>',
        '      <div id="m-dry-run-output" class="dry-box"></div>',
        '      <button type="button" id="m-disconnect-btn" class="btn-slate">Disconnect</button>',
        '    </div>',
        '  </div>',
        '</div>'
    ].join('\n');

    document.body.appendChild(modalHost);

    function showMsg(text, kind) {
        var el = shadow.getElementById('m-msg');
        if (!text) {
            el.className = 'msg';
            el.textContent = '';
            return;
        }
        el.className = 'msg ' + (kind === 'ok' ? 'ok' : 'err');
        el.textContent = text;
    }

    function setModalConnBadge(isConnected, labelText) {
        var stateEl = shadow.getElementById('m-conn-state');
        if (!stateEl) return;
        stateEl.textContent = labelText || (isConnected ? 'Connected' : 'Not Connected');
        stateEl.className = isConnected ? 'conn-pill connected' : 'conn-pill';
    }

    function updateModalAccountStrip(info) {
        var box = shadow.getElementById('m-account-strip');
        if (!box) return;
        if (!info) {
            box.className = 'acct-box';
            box.textContent = '';
            return;
        }
        var curr = String(info.currency || 'USD').trim().toUpperCase() || 'USD';
        var balNum = isFinite(Number(info.balance)) ? Number(info.balance) : 0;
        var eqNum = isFinite(Number(info.equity)) ? Number(info.equity) : balNum;
        var margNum = isFinite(Number(info.margin)) ? Number(info.margin) : 0;
        var lines = [];
        lines.push('Account: ' + formatDisplayLabel(info) + ' • ID ' + (info.accountId || ''));
        lines.push(
            'Balance: ' + balNum.toFixed(2) + ' ' + curr +
            ' | Equity: ' + eqNum.toFixed(2) + ' ' + curr +
            ' | Margin: ' + margNum.toFixed(2)
        );
        box.textContent = lines.join('\n');
        box.className = 'acct-box show';
    }

    function hydrateAccountInput() {
        syncAccountIdInputs(cfg.getTickerAllAccountId());
    }

    function persistAccountInputFromModal() {
        var idInput = shadow.getElementById('m-tickerall-account-id');
        var savedId = cfg.setTickerAllAccountId(idInput ? idInput.value : '');
        syncAccountIdInputs(savedId);
        return savedId;
    }

    function refreshModalView() {
        var info = adapter.getConnectionInfo();
        if (info) {
            setModalConnBadge(true, 'Connected');
            updateModalAccountStrip(info);
        } else {
            setModalConnBadge(false, 'Not Connected');
            updateModalAccountStrip(null);
        }
    }

    function openSettingsModal() {
        hydrateAccountInput();
        refreshModalView();
        modalHost.style.display = 'block';
    }

    function closeSettingsModal() {
        modalHost.style.display = 'none';
    }

    window.openApiBridgeSettings = openSettingsModal;
    window.openMt5LoginModal = openSettingsModal;

    var prevBackHandler = window.handleAndroidBack;
    window.handleAndroidBack = function () {
        if (modalHost.style.display === 'block') {
            closeSettingsModal();
            return 'handled';
        }
        return typeof prevBackHandler === 'function' ? prevBackHandler() : 'exit';
    };

    shadow.getElementById('m-close').addEventListener('click', closeSettingsModal);
    shadow.getElementById('m-backdrop').addEventListener('click', function (e) {
        if (e.target === shadow.getElementById('m-backdrop')) closeSettingsModal();
    });

    // Login via POST /v1/sessions from Settings Modal
    shadow.getElementById('m-login-btn').addEventListener('click', function () {
        var btn = shadow.getElementById('m-login-btn');
        var platform = (shadow.getElementById('m-login-platform') || {}).value || 'MT5';
        var server = String((shadow.getElementById('m-login-server') || {}).value || '').trim();
        var account = String((shadow.getElementById('m-login-id') || {}).value || '').trim();
        var pwEl = shadow.getElementById('m-login-password');
        var password = String((pwEl && pwEl.value) || '');

        if (!server || !account || !password) {
            showMsg('Enter Broker Server, numeric MT5 Login ID, and Password.', 'err');
            return;
        }
        btn.disabled = true;
        btn.textContent = 'Creating MT5 Session...';
        showMsg('', '');
        window.loginMt5Session({ broker: platform, server: server, account: account, password: password })
            .then(function (info) {
                if (pwEl) pwEl.value = '';
                if (info) {
                    setModalConnBadge(true, 'Connected');
                    showMsg('Connected (200 OK) — ' + formatDisplayLabel(info), 'ok');
                }
            }).finally(function () {
                btn.disabled = false;
                btn.textContent = 'Login & Connect MT5';
            });
    });

    shadow.getElementById('m-demo-btn').addEventListener('click', function () {
        var btn = shadow.getElementById('m-demo-btn');
        btn.disabled = true;
        btn.textContent = 'Connecting Demo Account...';
        showMsg('', '');
        window.loadDemoPresetAccount().then(function (info) {
            if (info) {
                setModalConnBadge(true, 'Connected');
                showMsg('Demo Account Connected — ' + formatDisplayLabel(info), 'ok');
            }
        }).finally(function () {
            btn.disabled = false;
            btn.textContent = 'Use Demo Account';
        });
    });

    // Connect / Sync Existing Account ID -> GET /v1/accounts/{accountId}
    shadow.getElementById('m-connect-btn').addEventListener('click', function () {
        var btn = shadow.getElementById('m-connect-btn');
        var savedId = persistAccountInputFromModal();
        if (!savedId) {
            showMsg('Enter a valid session Account ID or sign in with your MT5 credentials above.', 'err');
            return;
        }
        btn.disabled = true;
        btn.textContent = 'Syncing Account...';
        showMsg('', '');

        connectToTickerAllAccount({ isStartup: false, accountId: savedId }).then(function (info) {
            if (info) {
                var label = formatDisplayLabel(info);
                setModalConnBadge(true, 'Connected');
                showMsg(
                    'Connected (200 OK) — ' + label +
                    '. Balance: ' + Number(info.balance || 0).toFixed(2) +
                    ' | Equity: ' + Number(info.equity || info.balance || 0).toFixed(2) + ' ' + (info.currency || 'USD'),
                    'ok'
                );
            }
        }).finally(function () {
            btn.disabled = false;
            btn.textContent = 'Sync Existing Account ID';
        });
    });

    // Test TickerAll Engine -> GET /v1/accounts/{accountId}, /positions, /symbols, /candles
    shadow.getElementById('m-dry-run-btn').addEventListener('click', function () {
        var btn = shadow.getElementById('m-dry-run-btn');
        var outBox = shadow.getElementById('m-dry-run-output');
        var savedId = persistAccountInputFromModal();
        if (!savedId) {
            showMsg('Sign in with your MT5 credentials or Load Demo Preset first.', 'err');
            return;
        }
        var pairEl = document.getElementById('ea-pair');
        var activeSymbol = (pairEl && pairEl.value) || 'XAUUSD';
        var autoTradeOn = typeof eaRunning !== 'undefined' && Boolean(eaRunning);

        btn.disabled = true;
        btn.textContent = 'Testing TickerAll Engine...';
        showMsg('', '');
        outBox.className = 'dry-box show';
        outBox.textContent =
            '1/3 Checking GET ' + cfg.getTickerAllBaseUrl() + '/v1/accounts/' + savedId + ' ...\n' +
            '2/3 Syncing GET /v1/accounts/' + savedId + '/positions ...\n' +
            '3/3 Checking symbols, quote & robot signal for ' + activeSymbol + ' ...';

        adapter.runBridgeDryRun({
            accountId: savedId,
            symbol: activeSymbol,
            timeframe: 'M1',
            count: 200
        }).then(function (res) {
            showMsg('', '');
            setModalConnBadge(true, 'Connected');
            if (res.account) {
                updateModalAccountStrip(res.account);
            }

            var sym = res.symbol;
            var acc = res.account || {};
            var label = formatDisplayLabel(acc);
            var tick = res.tick || {};
            var ev = res.evaluation || { signal: 'WAIT', reason: 'No evaluation' };
            var symInfo = adapter.resolveSymbol(sym);
            var dec = (symInfo && symInfo.decimals) || (tick.bid > 100 ? 2 : 5);
            var sigClass = ev.signal === 'BUY' ? 'sig-buy' : (ev.signal === 'SELL' ? 'sig-sell' : 'sig-wait');
            var emaFastVal = ev.emaFast != null ? ev.emaFast.toFixed(dec) : '-';
            var emaSlowVal = ev.emaSlow != null ? ev.emaSlow.toFixed(dec) : '-';
            var posCount = Array.isArray(res.positions) ? res.positions.length : 0;

            var summaryLines = [
                'HEALTH    : 200 OK (' + res.health.latencyMs + 'ms) @ /v1/accounts/' + savedId,
                'ACCOUNT   : ' + label + ' | Bal ' + Number(acc.balance || 0).toFixed(2) + ' ' + (acc.currency || 'USD') + ' | Eq ' + Number(acc.equity || acc.balance || 0).toFixed(2) + ' | Margin ' + Number(acc.margin || 0).toFixed(2),
                'POSITIONS : ' + posCount + ' open ticket(s)',
                'QUOTE     : ' + sym + ' | Bid ' + Number(tick.bid || 0).toFixed(dec) + ' | Ask ' + Number(tick.ask || 0).toFixed(dec) + ' | Spd ' + Number(tick.spread || 0).toFixed(dec),
                'CANDLES   : ' + res.candlesCount + ' ' + res.timeframe + ' bars | EMA8 ' + emaFastVal + ' | EMA21 ' + emaSlowVal + ' | RSI14 ' + (ev.rsi14 != null ? ev.rsi14.toFixed(1) : '-'),
                'ROBOT     : ' + ev.signal + ' — ' + ev.reason,
                'MODE      : DRY-RUN (No order placed • Auto-Trade is ' + (autoTradeOn ? 'ON' : 'OFF') + ')'
            ];

            outBox.innerHTML = '';
            summaryLines.forEach(function (line, idx) {
                var div = document.createElement('div');
                if (idx === 5) {
                    div.innerHTML = 'ROBOT     : <span class="' + sigClass + '">' + ev.signal + '</span> — ' + ev.reason;
                } else {
                    div.textContent = line;
                }
                outBox.appendChild(div);
            });

            showMsg('TickerAll Connected (200 OK) — ' + label + ' verified (no live trade placed).', 'ok');
            safeLog(
                '[DRY-RUN] ' + label + ' 200 OK (' + res.health.latencyMs + 'ms) | ' +
                posCount + ' open tickets | Signal: ' + ev.signal + ' (' + ev.reason + ')',
                ev.signal === 'BUY' ? 'text-buy' : (ev.signal === 'SELL' ? 'text-luminous' : 'text-amber-400')
            );
        }).catch(function (err) {
            var errMsg = (err && err.message) ? err.message : String(err || 'Dry-run failed');
            var errCode = err && err.bridgeErrorCode;
            var errTitle = errCode === 'BROKER_ACCOUNT_NOT_HOT' ? '409 BROKER_ACCOUNT_NOT_HOT' : ((err && err.bridgeErrorLabel) || 'Not Connected');
            outBox.textContent = 'ENGINE TEST FAILED:\n' + errMsg;
            if (!adapter.isConnected()) setModalConnBadge(false, errTitle);
            showMsg(errMsg, 'err');
            safeLog('[DRY-RUN ERROR] ' + errMsg, 'text-luminous');
        }).finally(function () {
            btn.disabled = false;
            btn.textContent = 'Test TickerAll Engine';
        });
    });

    shadow.getElementById('m-disconnect-btn').addEventListener('click', function () {
        performDisconnectAndCleanup();
    });

    // =========================================================================
    // 4. PER-DEVICE STARTUP SESSION RESTORE (NO SHARED DEMO AUTO-LOGIN)
    // =========================================================================
    hydrateAccountInput();
    refreshModalView();
    refreshAutoRiskUi();
    var savedSession = typeof cfg.getSavedSession === 'function' ? cfg.getSavedSession() : null;
    if (savedSession && savedSession.accountId) {
        toggleConnectionCardMode(true, savedSession);
        connectToTickerAllAccount({ isStartup: true, accountId: savedSession.accountId });
    } else {
        toggleConnectionCardMode(false, null);
        syncHeaderForLiveApi(null);
        safeLog('[SYS] Sign in with your MT5 Demo/Live credentials or tap Use Demo Account.', 'text-slate-400');
    }
})();
