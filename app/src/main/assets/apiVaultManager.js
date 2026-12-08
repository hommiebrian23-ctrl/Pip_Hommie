/**
 * ============================================================================
 * PIPTRADER AI — MT5 BRIDGE CONNECTION & LIVE ROBOT WIRING (apiVaultManager.js)
 * ============================================================================
 * - Active provider: `mt5Bridge` (self-hosted FastAPI MetaTrader 5 Bridge /
 *   HOMMIE_LOCAL_TRADING_API via Cloudflare Tunnel).
 * - Editable MT5 Bridge URL (default https://realtors-gary-renew-lens.trycloudflare.com)
 *   + HOMMIE_API_KEY (`X-API-Key` & `Authorization: Bearer`) saved in localStorage.
 * - "Test Bridge & Robot Engine" dry-run button: verifies GET /api/health,
 *   GET /api/account, GET /api/market-data/{symbol}, and logs the robot's
 *   signal evaluation (BUY / SELL / WAIT) without placing any live trade.
 * - Preserves the existing dashboard UI, themes, navigation, backtest tab,
 *   and single trading robot toggle untouched.
 * ============================================================================
 */
(function initMt5BridgeWiring() {
    'use strict';

    var cfg = window.PipTraderConfig;
    var adapter = window.PipTraderBrokerAdapter;
    if (!cfg || !adapter) return;

    var LAST_BRIDGE_META_KEY = 'piptrader_last_mt5_bridge_meta';

    // =========================================================================
    // 1. LIVE ENGINE WIRING (FASTAPI MT5 BRIDGE)
    // =========================================================================
    var originalPairOptionsHtml = null;
    var balanceSyncTimer = null;
    var bridgeEaTimer = null;
    var bridgeEaBusy = false;
    var lastTradedCandleTs = 0;
    var lastLoggedWaitKey = '';
    var breakEvenModifiedTickets = {};
    var activeTickSymbol = null;

    var originalCloseById = window.closePositionById;
    var originalCloseAll = window.closeAllPositions;
    var originalStartEA = window.startScalpingEA;
    var originalStopEA = window.stopScalpingEA;
    var originalStartPriceTicker = window.startPriceTicker;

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

    function updateQuoteStrip(symInfo, tick) {
        var strip = ensureQuoteStripElement();
        if (!strip || !symInfo) return;
        var dec = symInfo.decimals || 2;
        var bid = tick ? tick.bid : symInfo.bid;
        var ask = tick ? tick.ask : symInfo.ask;
        var spread = tick ? tick.spread : symInfo.spread;
        strip.innerHTML = '';

        var left = document.createElement('span');
        left.style.fontWeight = '800';
        left.style.color = 'var(--red-400)';
        left.textContent = symInfo.code + ' • Min ' + symInfo.minLot;

        var right = document.createElement('span');
        right.style.color = 'var(--text-200)';
        right.textContent =
            'Bid ' + Number(bid || 0).toFixed(dec) +
            ' | Ask ' + Number(ask || 0).toFixed(dec) +
            ' | Spd ' + Number(spread || 0).toFixed(dec);

        strip.appendChild(left);
        strip.appendChild(right);
    }

    function subscribeCurrentDropdownSymbol() {
        if (!adapter.isConnected()) return;
        var pairSelect = document.getElementById('ea-pair');
        if (!pairSelect || !pairSelect.value) return;
        var symInfo = adapter.resolveSymbol(pairSelect.value);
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

        updateQuoteStrip(symInfo, adapter.getLatestQuote(symInfo.code));

        adapter.subscribeTicks(symInfo.code, function (tick) {
            if (tick.symbol !== activeTickSymbol) return;
            updateQuoteStrip(symInfo, tick);
        }).catch(function (err) {
            safeLog('[MT5 Bridge] Tick warning (' + symInfo.code + '): ' + err.message, 'text-amber-400');
        });
    }

    function populateDynamicBrokerSymbols(symbols) {
        var pairSelect = document.getElementById('ea-pair');
        if (!pairSelect) return;
        if (originalPairOptionsHtml === null) {
            originalPairOptionsHtml = pairSelect.innerHTML;
        }
        if (!symbols || !symbols.length) return;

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

        subscribeCurrentDropdownSymbol();
    }

    function restoreDefaultSymbols() {
        var pairSelect = document.getElementById('ea-pair');
        if (pairSelect && originalPairOptionsHtml !== null) {
            pairSelect.innerHTML = originalPairOptionsHtml;
        }
        removeQuoteStripElement();
    }

    function syncBrokerAccountAndPositions() {
        if (!adapter.isConnected()) return;
        adapter.getAccountBalance().then(function (bal) {
            var balEl = document.getElementById('ea-balance');
            var pnlEl = document.getElementById('ea-pnl');
            var shownEquity = typeof bal.equity === 'number' && bal.equity > 0 ? bal.equity : bal.balance;
            if (typeof shownEquity === 'number') {
                if (typeof accountBalance !== 'undefined') {
                    accountBalance = Number(shownEquity.toFixed(2));
                }
                if (balEl) {
                    balEl.textContent = '$' + shownEquity.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                }
            }
            if (pnlEl && typeof bal.unrealizedPnl === 'number') {
                var u = bal.unrealizedPnl;
                pnlEl.textContent = (u >= 0 ? '+' : '-') + '$' + Math.abs(u).toFixed(2);
                pnlEl.className = u >= 0 ? 'pnl-pos' : 'pnl-neg';
            }
            updateModalAccountStrip(bal);
        }).catch(function () {});

        adapter.getOpenPositions().then(function (remoteList) {
            if (!Array.isArray(remoteList)) return;
            var listRef = getLivePositionsRef();
            if (!listRef) return;
            var info = adapter.getConnectionInfo();
            var brokerLabel = info ? (info.server + ' (' + info.mode + ')') : 'MT5 Bridge';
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

            // Remove live positions that were closed externally (SL/TP hit on MT5)
            for (var i = listRef.length - 1; i >= 0; i--) {
                if (listRef[i].isLiveApi && !remoteTicketMap[String(listRef[i].ticket)]) {
                    listRef.splice(i, 1);
                }
            }

            if (typeof window.renderPositions === 'function') window.renderPositions();
        }).catch(function () {});
    }

    function ensureInlineMt5StatusBanner() {
        var existing = document.getElementById('mt5-inline-status');
        if (existing) return existing;
        var connectBtn = document.getElementById('mt5-connect-btn');
        if (!connectBtn) return null;
        var card = connectBtn.closest('.card');
        if (!card) return null;

        var box = document.createElement('div');
        box.id = 'mt5-inline-status';
        box.style.cssText = [
            'display:none', 'margin-top:10px', 'padding:9px 11px', 'border-radius:12px',
            'font-size:11px', 'line-height:1.45', 'word-break:break-word'
        ].join(';');
        card.appendChild(box);
        return box;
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
            linkBtn.textContent = 'Bridge Settings';
            linkBtn.style.cssText = 'padding:4px 9px;border-radius:8px;border:1px solid currentColor;background:transparent;color:inherit;font-size:10px;font-weight:800;cursor:pointer;';
            linkBtn.addEventListener('click', openBridgeModal);
            topRow.appendChild(linkBtn);
        }
        box.appendChild(topRow);

        if (detail) {
            var detailEl = document.createElement('div');
            detailEl.style.cssText = 'margin-top:3px;opacity:0.92;font-size:10.5px;';
            detailEl.textContent = detail;
            box.appendChild(detailEl);
        }
    }

    function setCardErrorBadge(err) {
        var badge = document.getElementById('mt5-conn-badge');
        var code = err && err.bridgeErrorCode;
        var pillText = 'ERROR';
        if (code === 'BRIDGE_UNREACHABLE') pillText = 'UNREACHABLE';
        else if (code === 'INVALID_API_KEY') pillText = 'INVALID KEY';
        else if (code === 'MT5_NOT_READY') pillText = 'MT5 NOT READY';

        if (badge) {
            badge.textContent = pillText;
            badge.className = 'pill';
            badge.style.background = code === 'MT5_NOT_READY' ? 'rgba(245,158,11,0.18)' : 'rgba(255,23,68,0.18)';
            badge.style.borderColor = code === 'MT5_NOT_READY' ? 'rgba(245,158,11,0.45)' : 'rgba(255,59,92,0.5)';
            badge.style.color = code === 'MT5_NOT_READY' ? '#fbbf24' : '#ff7a92';
        }
        return pillText;
    }

    function syncHeaderForLiveApi(info) {
        var topDot = document.getElementById('top-bridge-dot');
        var topLabel = document.getElementById('top-bridge-label');
        var badge = document.getElementById('mt5-conn-badge');
        var brokerTag = document.getElementById('ea-broker-tag');
        var mt5BtnDot = document.getElementById('pt-mt5-btn-dot');
        var connectBtn = document.getElementById('mt5-connect-btn');

        if (info) {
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
            if (brokerTag) brokerTag.textContent = '(' + info.server + ' #' + (info.login || info.accountId) + ')';
            if (mt5BtnDot) mt5BtnDot.style.background = '#22c55e';
            if (connectBtn) {
                connectBtn.className = 'stop-cta';
                connectBtn.textContent = 'Disconnect MT5 Bridge';
            }
            setInlineMt5Status(
                'ok',
                'Connected • ' + info.server + ' #' + (info.login || info.accountId) + ' (' + info.mode + ')',
                'Balance: ' + Number(info.balance || 0).toFixed(2) + ' ' + (info.currency || 'USD') +
                ' | Equity: ' + Number(info.equity || info.balance || 0).toFixed(2) + ' ' + (info.currency || 'USD'),
                false
            );
        } else {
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
                badge.textContent = 'DISCONNECTED';
                badge.className = 'pill pill-amber';
                badge.style.background = '';
                badge.style.borderColor = '';
                badge.style.color = '';
            }
            if (brokerTag) brokerTag.textContent = '(Ready to Sync)';
            if (mt5BtnDot) mt5BtnDot.style.background = 'var(--red-500)';
            if (connectBtn) {
                connectBtn.className = 'luminous-cta';
                connectBtn.textContent = 'Connect MT5';
            }
            setInlineMt5Status('', '', '', false);
        }
    }

    function onBrokerConnected(info) {
        if (typeof eaTickInterval !== 'undefined' && eaTickInterval) {
            clearInterval(eaTickInterval);
            eaTickInterval = null;
        }
        if (typeof mt5Connected !== 'undefined') mt5Connected = true;
        if (typeof connectedBroker !== 'undefined') connectedBroker = info.server || 'MT5 Bridge';
        if (typeof connectedServer !== 'undefined') connectedServer = info.server || 'MT5 Bridge';
        if (typeof accountBalance !== 'undefined' && typeof info.balance === 'number') {
            accountBalance = Number((info.equity || info.balance).toFixed(2));
        }

        syncHeaderForLiveApi(info);
        updateModalAccountStrip(info);
        if (typeof window.renderPositions === 'function') window.renderPositions();
        safeLog(
            '[MT5 Bridge] Connected: ' + info.server + ' #' + (info.login || info.accountId) +
            ' (' + info.mode + ') | Balance: ' + Number(info.balance || 0).toFixed(2) +
            ' | Equity: ' + Number(info.equity || info.balance || 0).toFixed(2) +
            ' | Margin: ' + Number(info.margin || 0).toFixed(2) + ' ' + (info.currency || 'USD'),
            'text-buy'
        );
        safeToast('MT5 Bridge Connected (' + info.server + ')');

        var balEl = document.getElementById('ea-balance');
        if (balEl) {
            var shownBal = typeof info.equity === 'number' && info.equity > 0 ? info.equity : Number(info.balance || 0);
            balEl.textContent = '$' + shownBal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        }

        safeLog('[MT5 Bridge] Loading broker symbols via GET /api/symbols...', 'text-amber-400');
        adapter.getAvailableSymbols()
            .then(function (symbols) {
                populateDynamicBrokerSymbols(symbols);
                safeLog('[MT5 Bridge] Loaded ' + symbols.length + ' broker instruments (Metals, Crypto, Forex, Indices).', 'text-luminous');
                window.dispatchEvent(new CustomEvent('piptrader:broker-symbols-updated', { detail: { symbols: symbols, info: info } }));
                syncBrokerAccountAndPositions();
            })
            .catch(function (err) {
                safeLog('[MT5 Bridge ERROR] Could not fetch /api/symbols: ' + err.message, 'text-luminous');
            });

        if (balanceSyncTimer) clearInterval(balanceSyncTimer);
        balanceSyncTimer = setInterval(syncBrokerAccountAndPositions, 6000);
    }

    function onBrokerDisconnected() {
        if (balanceSyncTimer) clearInterval(balanceSyncTimer);
        balanceSyncTimer = null;
        activeTickSymbol = null;
        breakEvenModifiedTickets = {};
        if (typeof eaRunning !== 'undefined' && eaRunning && typeof window.stopScalpingEA === 'function') {
            window.stopScalpingEA();
        }
        adapter.disconnect();
        if (typeof mt5Connected !== 'undefined') mt5Connected = false;
        if (typeof connectedBroker !== 'undefined') connectedBroker = '';
        if (typeof connectedServer !== 'undefined') connectedServer = '';
        restoreDefaultSymbols();
        syncHeaderForLiveApi(null);
        updateModalAccountStrip(null);
        if (typeof window.renderPositions === 'function') window.renderPositions();
        window.dispatchEvent(new CustomEvent('piptrader:broker-disconnected'));
        safeLog('[MT5 Bridge] Disconnected.', 'text-amber-400');
        safeToast('MT5 Bridge Disconnected');
    }

    var pairDropdown = document.getElementById('ea-pair');
    if (pairDropdown) {
        pairDropdown.addEventListener('change', function () {
            if (adapter.isConnected()) {
                subscribeCurrentDropdownSymbol();
            }
        });
    }

    // Wire manual & auto-robot order execution -> FastAPI POST /order
    window.openScalpPosition = function (side) {
        if (!adapter.isConnected()) {
            safeToast('Connect your MT5 Bridge first');
            openBridgeModal();
            return;
        }
        var pairEl = document.getElementById('ea-pair');
        var lotEl = document.getElementById('ea-lot');
        var symbol = (pairEl && pairEl.value) || 'XAUUSD';
        var lot = parseFloat(lotEl && lotEl.value) || 0.01;
        var symInfo = adapter.resolveSymbol(symbol);
        var exactCode = symInfo ? symInfo.code : symbol;
        var info = adapter.getConnectionInfo();

        safeLog('[MT5 Bridge] POST /api/orders/open: ' + side + ' ' + lot + ' ' + exactCode + ' (SL 6p / TP 12p) -> ' + info.server + '...', 'text-amber-400');

        adapter.placeOrder({
            symbol: exactCode,
            side: side,
            lotSize: lot,
            slPips: 6,
            tpPips: 12,
            magic: 234000,
            comment: 'PipTraderAI'
        }).then(function (fill) {
            safeLog('[MT5 Bridge] ' + fill.statusMessage, 'text-buy');
            safeToast(side + ' Filled #' + fill.ticketId);
            var listRef = getLivePositionsRef();
            if (listRef) {
                var quote = adapter.getLatestQuote(exactCode);
                listRef.unshift({
                    id: 'LIVE-' + fill.ticketId,
                    ticket: String(fill.ticketId),
                    pair: exactCode,
                    side: side,
                    lot: lot,
                    entry: fill.entryPrice || (quote && (side === 'BUY' ? quote.ask : quote.bid)) || 0,
                    pnl: 0,
                    broker: info.server + ' ' + info.mode,
                    isLiveApi: true
                });
                if (typeof window.renderPositions === 'function') window.renderPositions();
            }
            syncBrokerAccountAndPositions();
        }).catch(function (err) {
            safeLog('[MT5 Bridge ERROR] Order rejected (' + exactCode + '): ' + err.message, 'text-luminous');
            safeToast('Order Rejected: ' + err.message);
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

        safeLog('[MT5 Bridge] POST /api/orders/close #' + pos.ticket + ' (' + pos.pair + ')...', 'text-amber-400');
        adapter.closePosition(pos.ticket, pos.pair)
            .then(function (res) {
                pos.pnl = Number(res.realizedPnl || pos.pnl || 0);
                safeLog('[MT5 Bridge] ' + res.statusMessage, pos.pnl >= 0 ? 'text-buy' : 'text-luminous');
                originalCloseById.call(window, id, reason || 'MT5 Bridge Close');
                syncBrokerAccountAndPositions();
            })
            .catch(function (err) {
                safeLog('[MT5 Bridge ERROR] Close failed #' + pos.ticket + ': ' + err.message, 'text-luminous');
                safeToast('Close Failed: ' + err.message);
            });
    };

    window.closeAllPositions = function () {
        if (!adapter.isConnected()) {
            return originalCloseAll.apply(this, arguments);
        }
        var listRef = getLivePositionsRef();
        if (!listRef || !listRef.length) return;
        listRef.slice().forEach(function (p) {
            window.closePositionById(p.id, 'Close All');
        });
    };

    // =========================================================================
    // 2. SINGLE TRADING ROBOT LOOP ON REAL MT5 BRIDGE CANDLES + BREAK-EVEN
    // =========================================================================
    function evaluateAndRunLiveRobotCycle() {
        if (!adapter.isConnected() || typeof eaRunning === 'undefined' || !eaRunning || bridgeEaBusy) return;
        bridgeEaBusy = true;

        var pairEl = document.getElementById('ea-pair');
        var symbol = (pairEl && pairEl.value) || 'XAUUSD';
        var symInfo = adapter.resolveSymbol(symbol);
        var exactCode = symInfo ? symInfo.code : symbol;

        adapter.getRates(exactCode, 'M1', 200)
            .then(function (candles) {
                var evalRes = adapter.evaluateRobotSignal(candles);
                var latestBarTs = candles && candles.length >= 2 ? Number(candles[candles.length - 2].time || 0) : 0;
                var listRef = getLivePositionsRef() || [];

                if (evalRes.signal === 'BUY' || evalRes.signal === 'SELL') {
                    if (latestBarTs && latestBarTs === lastTradedCandleTs) {
                        return;
                    }
                    if (listRef.length >= 3) {
                        safeLog('[Robot] ' + exactCode + ' Signal: ' + evalRes.signal + ' (skipped — max 3 open positions)', 'text-amber-400');
                        return;
                    }
                    lastTradedCandleTs = latestBarTs || Date.now();
                    safeLog('[Robot] ' + exactCode + ' LIVE SIGNAL -> ' + evalRes.signal + ' | ' + evalRes.reason, evalRes.signal === 'BUY' ? 'text-buy' : 'text-luminous');
                    window.openScalpPosition(evalRes.signal);
                } else {
                    var waitKey = exactCode + ':' + latestBarTs;
                    if (waitKey !== lastLoggedWaitKey) {
                        lastLoggedWaitKey = waitKey;
                        safeLog('[Robot] ' + exactCode + ' M1 Scan -> WAIT (' + evalRes.reason + ')', 'text-slate-400');
                    }
                }
            })
            .then(function () {
                // Break-even protection using MODIFY endpoint on live profitable positions
                var listRef = getLivePositionsRef() || [];
                var quote = adapter.getLatestQuote(exactCode);
                if (!quote) return;
                var pipSize = (symInfo && symInfo.pipSize) || 0.01;
                var decimals = (symInfo && symInfo.decimals) || 2;
                var beTriggerDist = 6 * pipSize;

                listRef.forEach(function (pos) {
                    if (!pos.isLiveApi || pos.pair !== exactCode || !pos.entry || breakEvenModifiedTickets[pos.ticket]) return;
                    var curPrice = pos.side === 'BUY' ? quote.bid : quote.ask;
                    var move = pos.side === 'BUY' ? (curPrice - pos.entry) : (pos.entry - curPrice);
                    if (move >= beTriggerDist) {
                        breakEvenModifiedTickets[pos.ticket] = true;
                        var newSl = Number(pos.entry.toFixed(decimals));
                        adapter.modifyPosition({
                            ticket: pos.ticket,
                            symbol: pos.pair,
                            sl: newSl,
                            tp: Number(pos.tp || 0),
                            magic: 234000,
                            comment: 'PipTraderAI BE'
                        }).then(function (modRes) {
                            safeLog('[Robot BE] ' + modRes.statusMessage, 'text-buy');
                        }).catch(function () {
                            delete breakEvenModifiedTickets[pos.ticket];
                        });
                    }
                });
            })
            .catch(function (err) {
                safeLog('[Robot ERROR] Scan failed (' + exactCode + '): ' + err.message, 'text-luminous');
            })
            .finally(function () {
                bridgeEaBusy = false;
            });
    }

    window.startScalpingEA = function () {
        if (!adapter.isConnected()) {
            safeToast('Connect your MT5 Bridge first');
            openBridgeModal();
            return;
        }
        var info = adapter.getConnectionInfo();
        if (typeof mt5Connected !== 'undefined') mt5Connected = true;
        if (typeof connectedBroker !== 'undefined') connectedBroker = info.server;
        if (typeof connectedServer !== 'undefined') connectedServer = info.server;

        if (typeof eaRunning !== 'undefined') eaRunning = true;
        var dot = document.getElementById('ea-status-dot');
        if (dot) dot.className = 'dot dot-luminous animate-pulse';
        var statusText = document.getElementById('ea-status-text');
        if (statusText) {
            statusText.style.color = 'var(--red-400)';
            statusText.textContent = 'AUTO-SCALPING LIVE ON MT5';
        }
        var btn = document.getElementById('ea-toggle-btn');
        if (btn) {
            btn.className = 'stop-cta';
            btn.innerHTML = (typeof svgIcon === 'function' ? svgIcon('square', 13, 'currentColor') : '&#9632;') + '<span>Stop EA</span>';
        }

        var pairVal = (document.getElementById('ea-pair') && document.getElementById('ea-pair').value) || 'XAUUSD';
        safeLog('[Robot] PipTraderAI Auto-Trade STARTED on ' + info.server + ' (' + pairVal + ' M1 live candles)', 'text-luminous');
        safeToast('PipTraderAI Robot Auto-Trading Live');

        lastLoggedWaitKey = '';
        if (bridgeEaTimer) clearInterval(bridgeEaTimer);
        evaluateAndRunLiveRobotCycle();
        bridgeEaTimer = setInterval(evaluateAndRunLiveRobotCycle, 5000);
    };

    window.stopScalpingEA = function () {
        if (bridgeEaTimer) {
            clearInterval(bridgeEaTimer);
            bridgeEaTimer = null;
        }
        bridgeEaBusy = false;
        if (typeof originalStopEA === 'function') {
            return originalStopEA.apply(this, arguments);
        }
    };

    // Wire the main dashboard's Connect MT5 button to mt5BridgeProvider:
    // Sends entered server, login (integer), and password to FastAPI mt5.login(...),
    // or connects directly to the active MT5 terminal session if left blank.
    window.toggleMT5Connection = function () {
        if (adapter.isConnected()) {
            clearSavedBridgeSession();
            onBrokerDisconnected();
            return;
        }
        var bridgeUrl = cfg.getMt5BridgeUrl();
        var apiKey = cfg.getMt5BridgeApiKey();
        var serverEl = document.getElementById('mt5-server-input');
        var loginEl = document.getElementById('mt5-login-id');
        var passEl = document.getElementById('mt5-password');
        var accTypeEl = document.getElementById('mt5-acc-type');
        var connectBtn = document.getElementById('mt5-connect-btn');
        var badge = document.getElementById('mt5-conn-badge');

        var server = (serverEl && serverEl.value || '').trim();
        var loginRaw = (loginEl && loginEl.value || '').trim();
        var password = (passEl && passEl.value) || '';
        var accType = (accTypeEl && accTypeEl.value) || 'Demo';
        var mode = (accType === 'Real' || accType === 'Live') ? 'Live' : 'Demo';

        var connectParams = {
            apiType: 'mt5Bridge',
            bridgeUrl: bridgeUrl,
            apiKey: apiKey,
            mode: mode
        };

        var hasAnyCred = Boolean(server || loginRaw || password);
        if (hasAnyCred) {
            var loginInt = parseInt(loginRaw, 10);
            if (!loginRaw || !isFinite(loginInt) || String(loginInt) !== loginRaw) {
                var loginErr = 'Enter a valid integer MT5 Login ID (or leave all credential fields blank to use the active MT5 terminal session).';
                setInlineMt5Status('warn', 'Invalid MT5 Login ID', loginErr, false);
                safeToast(loginErr);
                safeLog('[MT5 Bridge] ' + loginErr, 'text-luminous');
                return;
            }
            if (!server) {
                var srvErr = 'Enter your MT5 Broker Server Name (e.g. JustMarkets-Demo).';
                setInlineMt5Status('warn', 'Missing MT5 Server', srvErr, false);
                safeToast(srvErr);
                safeLog('[MT5 Bridge] ' + srvErr, 'text-luminous');
                return;
            }
            if (!password) {
                var pwErr = 'Enter your MT5 Password to authenticate account #' + loginInt + '.';
                setInlineMt5Status('warn', 'Missing MT5 Password', pwErr, false);
                safeToast(pwErr);
                safeLog('[MT5 Bridge] ' + pwErr, 'text-luminous');
                return;
            }
            connectParams.server = server;
            connectParams.login = loginInt;
            connectParams.password = password;
            safeLog('[MT5 Bridge] Connecting ' + server + ' #' + loginInt + ' (' + mode + ') via ' + bridgeUrl + '...', 'text-amber-400');
        } else {
            safeLog('[MT5 Bridge] Connecting to active MT5 terminal session via ' + bridgeUrl + '...', 'text-amber-400');
        }

        if (connectBtn) {
            connectBtn.disabled = true;
            connectBtn.textContent = 'Connecting...';
        }
        if (badge) {
            badge.textContent = 'CONNECTING...';
            badge.className = 'pill pill-amber';
            badge.style.background = '';
            badge.style.borderColor = '';
            badge.style.color = '';
        }
        setInlineMt5Status('warn', 'Connecting to MT5 Bridge...', bridgeUrl, false);

        adapter.connect(connectParams).then(function (info) {
            showMsg('', '');
            saveLastBridgeMeta(info.bridgeUrl, info.server, info.login || info.accountId, info.mode, true);
            onBrokerConnected(info);
            refreshModalView();
        }).catch(function (err) {
            var errMsg = (err && err.message) ? err.message : String(err || 'Connection failed');
            var errCode = err && err.bridgeErrorCode;
            var errTitle = (err && err.bridgeErrorLabel) || 'Connection Failed';
            var needsSettings = errCode === 'BRIDGE_UNREACHABLE' || errCode === 'INVALID_API_KEY';

            setCardErrorBadge(err);
            setInlineMt5Status(
                errCode === 'MT5_NOT_READY' ? 'warn' : 'err',
                errTitle,
                errMsg,
                true
            );
            safeLog('[MT5 Bridge ERROR] ' + errMsg, 'text-luminous');
            safeToast(errTitle);
            setModalConnBadge(false, errTitle);
            if (needsSettings) {
                openBridgeModal();
                setModalConnBadge(false, errTitle);
                showMsg(errMsg, 'err');
            }
        }).finally(function () {
            if (connectBtn) {
                connectBtn.disabled = false;
                if (!adapter.isConnected()) {
                    connectBtn.className = 'luminous-cta';
                    connectBtn.textContent = 'Connect MT5';
                }
            }
        });
    };

    var prevClearFn = window.clearMT5Credentials;
    window.clearMT5Credentials = function () {
        if (adapter.isConnected()) {
            onBrokerDisconnected();
        }
        clearSavedBridgeSession();
        setInlineMt5Status('', '', '', false);
        if (typeof prevClearFn === 'function') {
            prevClearFn();
        }
        refreshModalView();
    };

    // =========================================================================
    // 3. MT5 BRIDGE API / SETTINGS MODAL + "TEST BRIDGE & ROBOT ENGINE" DRY-RUN
    // =========================================================================
    var topActions = document.querySelector('.top-actions');
    if (topActions && !document.getElementById('pt-mt5-login-trigger')) {
        var triggerBtn = document.createElement('button');
        triggerBtn.id = 'pt-mt5-login-trigger';
        triggerBtn.className = 'theme-toggle-btn';
        triggerBtn.setAttribute('aria-label', 'Open MT5 Bridge API Settings');
        triggerBtn.innerHTML =
            '<span id="pt-mt5-btn-dot" style="width:7px;height:7px;border-radius:999px;background:var(--red-500);display:inline-block;"></span>' +
            '<span>MT5</span>';
        triggerBtn.addEventListener('click', openBridgeModal);
        topActions.insertBefore(triggerBtn, topActions.firstChild);
    }

    var supportDialog = document.querySelector('#support-modal .support-dialog');
    if (supportDialog && !document.getElementById('pt-settings-mt5-shortcut')) {
        var settingsMt5Btn = document.createElement('button');
        settingsMt5Btn.id = 'pt-settings-mt5-shortcut';
        settingsMt5Btn.type = 'button';
        settingsMt5Btn.className = 'luminous-cta';
        settingsMt5Btn.style.cssText = 'width:100%; padding:11px; margin-bottom:10px; font-size:12.5px;';
        settingsMt5Btn.textContent = 'MT5 Bridge & API Settings';
        settingsMt5Btn.addEventListener('click', function () {
            if (typeof window.toggleSupportModal === 'function') window.toggleSupportModal();
            openBridgeModal();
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
        '  .row { display:flex; align-items:center; justify-content:space-between; gap:8px; }',
        '  .title { font-size:17px; font-weight:800; margin:0; color:#fff; }',
        '  .sub { font-size:12px; color:#94a3b8; margin:6px 0 12px; line-height:1.5; }',
        '  .close-btn { width:34px; height:34px; border-radius:999px; border:1px solid #334155; background:#1e293b; color:#cbd5e1; font-weight:800; cursor:pointer; }',
        '  .field { background:#0d111b; border:1px solid #1e293b; border-radius:12px; padding:9px 12px; margin-bottom:10px; }',
        '  .lbl { display:block; font-size:9.5px; font-weight:700; text-transform:uppercase; letter-spacing:0.05em; color:#94a3b8; margin-bottom:4px; }',
        '  .inp { width:100%; background:transparent; border:none; outline:none; color:#fff; font-size:13px; font-weight:600; font-family:inherit; }',
        '  .hint { font-size:10.5px; color:#64748b; margin-top:4px; line-height:1.4; }',
        '  .cta { width:100%; padding:13px; border-radius:13px; border:none; cursor:pointer; background:linear-gradient(90deg,#ff0a3c,#ff2e55,#ff5470); box-shadow:0 4px 20px rgba(255,23,68,0.48); color:#fff; font-size:13.5px; font-weight:800; min-height:48px; }',
        '  .cta:disabled { opacity:0.65; cursor:not-allowed; }',
        '  .test-cta { width:100%; padding:12px; border-radius:12px; border:1px solid rgba(34,211,238,0.45); background:rgba(34,211,238,0.12); color:#22d3ee; font-size:12.5px; font-weight:800; cursor:pointer; min-height:46px; margin-top:10px; }',
        '  .test-cta:disabled { opacity:0.65; cursor:not-allowed; }',
        '  .btn-slate { width:100%; padding:10px; border-radius:11px; border:1px solid #334155; background:#1e293b; color:#e2e8f0; font-size:12px; font-weight:700; cursor:pointer; min-height:42px; margin-top:8px; }',
        '  .msg { font-size:11.5px; padding:9px 11px; border-radius:11px; margin-bottom:10px; display:none; line-height:1.45; word-break:break-word; white-space:pre-wrap; }',
        '  .msg.err { display:block; background:rgba(255,23,68,0.15); border:1px solid rgba(255,59,92,0.45); color:#ff7a92; }',
        '  .msg.ok { display:block; background:rgba(34,197,94,0.14); border:1px solid rgba(34,197,94,0.42); color:#4ade80; }',
        '  .badge { font-size:10px; font-weight:700; padding:3px 9px; border-radius:999px; background:rgba(34,211,238,0.14); border:1px solid rgba(34,211,238,0.35); color:#22d3ee; }',
        '  .conn-pill { font-size:10.5px; font-weight:700; padding:3px 9px; border-radius:999px; background:rgba(148,163,184,0.12); border:1px solid rgba(148,163,184,0.28); color:#94a3b8; }',
        '  .conn-pill.connected { background:rgba(34,197,94,0.16); border-color:rgba(34,197,94,0.45); color:#22c55e; }',
        '  .acct-box { display:none; background:#0d111b; border:1px solid rgba(34,197,94,0.32); border-radius:12px; padding:10px 12px; margin-bottom:10px; font-size:11px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; color:#cbd5e1; line-height:1.6; }',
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

        '    <div id="step-mt5">',
        '      <div class="row" style="margin-bottom:8px;">',
        '        <span class="badge" style="background:rgba(255,23,68,0.16);border-color:rgba(255,59,92,0.45);color:#ff6b81;">MT5 Bridge • mt5Bridge</span>',
        '        <span class="conn-pill" id="m-conn-state">Not Connected</span>',
        '      </div>',
        '      <div id="m-account-strip" class="acct-box"></div>',
        '      <p class="sub" style="margin-top:0;">Connect to your self-hosted FastAPI bridge (HOMMIE_LOCAL_TRADING_API) over Cloudflare Tunnel for live JustMarkets quotes, account balance/equity, and order execution.</p>',
        '      <div class="field">',
        '        <label class="lbl" for="m-bridge-url">MT5 Bridge URL (Cloudflare Tunnel)</label>',
        '        <input id="m-bridge-url" class="inp" type="url" inputmode="url" placeholder="https://realtors-gary-renew-lens.trycloudflare.com">',
        '        <div class="hint">Paste any new trycloudflare.com URL anytime without rebuilding the APK. Trailing slashes are removed automatically.</div>',
        '      </div>',
        '      <div class="field">',
        '        <label class="lbl" for="m-bridge-key">HOMMIE_API_KEY (X-API-Key &amp; Bearer Header)</label>',
        '        <input id="m-bridge-key" class="inp" type="password" autocomplete="new-password" placeholder="Enter HOMMIE_API_KEY">',
        '        <div class="hint" id="m-key-status">Checking API key status...</div>',
        '      </div>',
        '      <div class="row" style="gap:8px; margin-bottom:10px;">',
        '        <button type="button" id="m-save-btn" class="btn-slate" style="margin-top:0; flex:1; min-height:46px;">Save Settings</button>',
        '        <button type="button" id="m-connect-btn" class="cta" style="flex:1.4; min-height:46px;">Connect MT5 Bridge</button>',
        '      </div>',
        '      <button type="button" id="m-dry-run-btn" class="test-cta">Test Bridge &amp; Robot Engine</button>',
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
        var curr = info.currency || 'USD';
        var lines = [];
        if (info.server || info.login || info.accountId) {
            lines.push('Account: #' + (info.login || info.accountId || 'MT5') + ' • ' + (info.server || 'MT5 Terminal'));
        }
        lines.push(
            'Balance: ' + Number(info.balance || 0).toFixed(2) + ' ' + curr +
            ' | Equity: ' + Number(info.equity || info.balance || 0).toFixed(2) + ' ' + curr +
            ' | Margin: ' + Number(info.margin || 0).toFixed(2)
        );
        box.textContent = lines.join('\n');
        box.className = 'acct-box show';
    }

    function saveLastBridgeMeta(bridgeUrl, server, login, mode, connected) {
        try {
            localStorage.setItem(LAST_BRIDGE_META_KEY, JSON.stringify({
                bridgeUrl: bridgeUrl,
                server: server || '',
                login: String(login || ''),
                mode: mode || 'Demo',
                connected: Boolean(connected)
            }));
        } catch (_) {}
    }

    function clearSavedBridgeSession() {
        try {
            var raw = localStorage.getItem(LAST_BRIDGE_META_KEY);
            if (!raw) return;
            var meta = JSON.parse(raw);
            meta.connected = false;
            localStorage.setItem(LAST_BRIDGE_META_KEY, JSON.stringify(meta));
        } catch (_) {}
    }

    function updateKeyStatusHint() {
        var hintEl = shadow.getElementById('m-key-status');
        if (!hintEl) return;
        var keyVal = cfg.getMt5BridgeApiKey();
        var src = typeof cfg.getMt5BridgeApiKeySource === 'function' ? cfg.getMt5BridgeApiKeySource() : (keyVal ? 'localStorage' : 'none');
        if (keyVal) {
            var srcLabel = src === 'localStorage' ? 'saved in localStorage' : 'loaded from app config';
            hintEl.textContent = 'Sent cleanly in X-API-Key & Authorization Bearer headers (' + srcLabel + ').';
            hintEl.style.color = '#4ade80';
        } else {
            hintEl.textContent = 'No API key set. Paste your HOMMIE_API_KEY above if FastAPI auth is enabled.';
            hintEl.style.color = '#94a3b8';
        }
    }

    function hydrateBridgeInputs() {
        var urlInput = shadow.getElementById('m-bridge-url');
        var keyInput = shadow.getElementById('m-bridge-key');
        if (urlInput) urlInput.value = cfg.getMt5BridgeUrl();
        if (keyInput) keyInput.value = cfg.getMt5BridgeApiKey();
        updateKeyStatusHint();
    }

    function persistBridgeInputsFromModal() {
        var urlInput = shadow.getElementById('m-bridge-url');
        var keyInput = shadow.getElementById('m-bridge-key');
        var sanitizedUrl = cfg.setMt5BridgeUrl(urlInput ? urlInput.value : '');
        var trimmedKey = cfg.setMt5BridgeApiKey(keyInput ? keyInput.value : '');
        if (urlInput) urlInput.value = sanitizedUrl;
        if (keyInput) keyInput.value = trimmedKey;
        updateKeyStatusHint();
        return { bridgeUrl: sanitizedUrl, apiKey: trimmedKey };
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

    function openBridgeModal() {
        showMsg('', '');
        hydrateBridgeInputs();
        refreshModalView();
        modalHost.style.display = 'block';
    }

    function closeBridgeModal() {
        modalHost.style.display = 'none';
    }

    window.openApiBridgeSettings = openBridgeModal;
    window.openMt5LoginModal = openBridgeModal;

    var prevBackHandler = window.handleAndroidBack;
    window.handleAndroidBack = function () {
        if (modalHost.style.display === 'block') {
            closeBridgeModal();
            return 'handled';
        }
        return typeof prevBackHandler === 'function' ? prevBackHandler() : 'exit';
    };

    shadow.getElementById('m-close').addEventListener('click', closeBridgeModal);
    shadow.getElementById('m-backdrop').addEventListener('click', function (e) {
        if (e.target === shadow.getElementById('m-backdrop')) closeBridgeModal();
    });

    // Save Bridge URL & HOMMIE_API_KEY to localStorage immediately without rebuilding APK
    shadow.getElementById('m-save-btn').addEventListener('click', function () {
        var saved = persistBridgeInputsFromModal();
        showMsg(
            'Saved to localStorage — Bridge URL: ' + saved.bridgeUrl +
            (saved.apiKey ? ' • HOMMIE_API_KEY configured.' : ' • No API key set.'),
            'ok'
        );
        safeLog('[MT5 Bridge] Settings saved: ' + saved.bridgeUrl, 'text-buy');
        safeToast('MT5 Bridge settings saved');
    });

    // Save & Connect to FastAPI MT5 Bridge (GET /api/health + optional POST /api/connect + GET /api/account)
    shadow.getElementById('m-connect-btn').addEventListener('click', function () {
        var btn = shadow.getElementById('m-connect-btn');
        var saved = persistBridgeInputsFromModal();
        var bridgeUrl = saved.bridgeUrl;
        var apiKey = saved.apiKey;

        btn.disabled = true;
        btn.textContent = 'Connecting...';
        showMsg('', '');

        adapter.connect({
            apiType: 'mt5Bridge',
            bridgeUrl: bridgeUrl,
            apiKey: apiKey
        }).then(function (info) {
            showMsg('', '');
            saveLastBridgeMeta(info.bridgeUrl, info.server, info.login || info.accountId, info.mode, true);
            onBrokerConnected(info);
            refreshModalView();
            setModalConnBadge(true, 'Connected');
            showMsg(
                'Connected (200 OK) — ' + info.server + ' #' + (info.login || info.accountId) +
                ' (' + info.mode + '). Symbols, live market data, and candles synced.',
                'ok'
            );
        }).catch(function (err) {
            var errMsg = (err && err.message) ? err.message : String(err || 'Bridge connection failed');
            var errTitle = (err && err.bridgeErrorLabel) || 'Not Connected';
            setModalConnBadge(false, errTitle);
            setCardErrorBadge(err);
            showMsg(errMsg, 'err');
            safeLog('[MT5 Bridge ERROR] ' + errMsg, 'text-luminous');
        }).finally(function () {
            btn.disabled = false;
            btn.textContent = 'Connect MT5 Bridge';
        });
    });

    // Dry-run check: GET /api/health -> GET /api/account -> GET /api/market-data/{symbol} -> GET /api/candles/{symbol}
    // NEVER places a live order unless Auto-Trade is explicitly toggled ON.
    shadow.getElementById('m-dry-run-btn').addEventListener('click', function () {
        var btn = shadow.getElementById('m-dry-run-btn');
        var outBox = shadow.getElementById('m-dry-run-output');
        var saved = persistBridgeInputsFromModal();
        var bridgeUrl = saved.bridgeUrl;
        var apiKey = saved.apiKey;
        var pairEl = document.getElementById('ea-pair');
        var activeSymbol = (pairEl && pairEl.value) || 'XAUUSD';
        var autoTradeOn = typeof eaRunning !== 'undefined' && Boolean(eaRunning);

        btn.disabled = true;
        btn.textContent = 'Running Dry-Run Check...';
        showMsg('', '');
        outBox.className = 'dry-box show';
        outBox.textContent =
            '1/4 Checking GET ' + bridgeUrl + '/api/health ...\n' +
            '2/4 Checking GET ' + bridgeUrl + '/api/account ...\n' +
            '3/4 Fetching GET ' + bridgeUrl + '/api/market-data/' + activeSymbol + ' ...\n' +
            '4/4 Evaluating robot signal on GET /api/candles/' + activeSymbol + ' ...';

        adapter.runBridgeDryRun({
            bridgeUrl: bridgeUrl,
            apiKey: apiKey,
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
            var tick = res.tick || {};
            var ev = res.evaluation || { signal: 'WAIT', reason: 'No evaluation' };
            var symInfo = adapter.resolveSymbol(sym);
            var dec = (symInfo && symInfo.decimals) || (tick.bid > 100 ? 2 : 5);
            var sigClass = ev.signal === 'BUY' ? 'sig-buy' : (ev.signal === 'SELL' ? 'sig-sell' : 'sig-wait');
            var emaFastVal = ev.emaFast != null ? ev.emaFast.toFixed(dec) : '-';
            var emaSlowVal = ev.emaSlow != null ? ev.emaSlow.toFixed(dec) : '-';

            var summaryLines = [
                'HEALTH  : 200 OK (' + res.health.latencyMs + 'ms) @ ' + res.health.bridgeUrl + '/api/health',
                'ACCOUNT : #' + (acc.login || acc.accountId || 'MT5') + ' (' + (acc.server || 'MT5') + ') | Bal ' + Number(acc.balance || 0).toFixed(2) + ' | Eq ' + Number(acc.equity || acc.balance || 0).toFixed(2),
                'TICK    : ' + sym + ' | Bid ' + Number(tick.bid || 0).toFixed(dec) + ' | Ask ' + Number(tick.ask || 0).toFixed(dec) + ' | Spd ' + Number(tick.spread || 0).toFixed(dec),
                'CANDLES : ' + res.candlesCount + ' ' + res.timeframe + ' bars | EMA8 ' + emaFastVal + ' | EMA21 ' + emaSlowVal + ' | RSI14 ' + (ev.rsi14 != null ? ev.rsi14.toFixed(1) : '-'),
                'ROBOT   : ' + ev.signal + ' — ' + ev.reason,
                'MODE    : DRY-RUN (No order placed • Auto-Trade is ' + (autoTradeOn ? 'ON' : 'OFF') + ')'
            ];

            outBox.innerHTML = '';
            summaryLines.forEach(function (line, idx) {
                var div = document.createElement('div');
                if (idx === 4) {
                    div.innerHTML = 'ROBOT   : <span class="' + sigClass + '">' + ev.signal + '</span> — ' + ev.reason;
                } else {
                    div.textContent = line;
                }
                outBox.appendChild(div);
            });

            showMsg('Bridge Connected (200 OK)! Robot evaluated: ' + ev.signal + ' (no live trade placed).', 'ok');
            safeLog(
                '[DRY-RUN] /api/health & /api/account 200 OK (' + res.health.latencyMs + 'ms) | ' + sym +
                ' Bid ' + Number(tick.bid || 0).toFixed(dec) + ' Ask ' + Number(tick.ask || 0).toFixed(dec) +
                ' | Signal: ' + ev.signal + ' (' + ev.reason + ') | No live trade placed.',
                ev.signal === 'BUY' ? 'text-buy' : (ev.signal === 'SELL' ? 'text-luminous' : 'text-amber-400')
            );
        }).catch(function (err) {
            var errMsg = (err && err.message) ? err.message : String(err || 'Dry-run failed');
            var errTitle = (err && err.bridgeErrorLabel) || 'Not Connected';
            outBox.textContent = 'DRY-RUN FAILED:\n' + errMsg;
            if (!adapter.isConnected()) setModalConnBadge(false, errTitle);
            showMsg(errMsg, 'err');
            safeLog('[DRY-RUN ERROR] ' + errMsg, 'text-luminous');
        }).finally(function () {
            btn.disabled = false;
            btn.textContent = 'Test Bridge & Robot Engine';
        });
    });

    shadow.getElementById('m-disconnect-btn').addEventListener('click', function () {
        clearSavedBridgeSession();
        onBrokerDisconnected();
        refreshModalView();
        showMsg('', '');
    });

    // =========================================================================
    // 4. INITIALIZE SAVED BRIDGE INPUTS SILENTLY (NO AUTO-FETCH BEFORE CLICK)
    // =========================================================================
    hydrateBridgeInputs();
    refreshModalView();
})();
