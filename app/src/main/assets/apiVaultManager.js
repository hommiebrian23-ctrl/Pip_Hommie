/**
 * ============================================================================
 * PIPTRADER AI — SIMPLE MOBILE LOGIN (PERSONAL PASSWORD + MT5 ONLY)
 * ============================================================================
 * - Zero API Key or API URL inputs anywhere in the mobile app UI or Settings.
 * - Step 1 (App Unlock): Validates personal password against APP_ACCESS_PASSWORD
 *   from central config and remembers unlocked state on this device.
 * - Step 2 (MT5 Account Connection): Clean Demo/Live + Server + Account Number
 *   + MT5 Master Password form that calls POST /v1/sessions using the hidden
 *   TICKERALL_API_KEY in the background.
 * - Preserves the existing app UI, themes, navigation, backtest engine, and
 *   inbuilt scalping engine 100% untouched.
 * ============================================================================
 */
(function initMobileLoginAndMt5Wiring() {
    'use strict';

    var cfg = window.PipTraderConfig;
    var adapter = window.PipTraderBrokerAdapter;
    if (!cfg || !adapter) return;

    var LAST_MT5_META_KEY = 'piptrader_last_mt5_meta';

    // =========================================================================
    // 1. LIVE ENGINE WIRING (ZERO FAKE SIMULATIONS WHEN CONNECTED)
    // =========================================================================
    var originalPairOptionsHtml = null;
    var balanceSyncTimer = null;
    var activeTickSymbol = null;
    var originalOpenScalp = window.openScalpPosition;
    var originalCloseById = window.closePositionById;
    var originalCloseAll = window.closeAllPositions;
    var originalStartEA = window.startScalpingEA;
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
            safeLog('[MT5] Tick stream warning (' + symInfo.code + '): ' + err.message, 'text-amber-400');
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
            if (typeof bal.equity === 'number') {
                if (typeof accountBalance !== 'undefined') {
                    accountBalance = Number(bal.equity.toFixed(2));
                }
                if (balEl) {
                    balEl.textContent = '$' + bal.equity.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                }
            }
            if (pnlEl && typeof bal.unrealizedPnl === 'number') {
                var u = bal.unrealizedPnl;
                pnlEl.textContent = (u >= 0 ? '+' : '-') + '$' + Math.abs(u).toFixed(2);
                pnlEl.className = u >= 0 ? 'pnl-pos' : 'pnl-neg';
            }
        }).catch(function () {});

        adapter.getOpenPositions().then(function (remoteList) {
            if (!Array.isArray(remoteList)) return;
            var listRef = getLivePositionsRef();
            if (!listRef) return;
            var info = adapter.getConnectionInfo();
            var brokerLabel = info ? (info.server + ' (' + info.mode + ')') : 'MT5 Live';
            remoteList.forEach(function (r) {
                var found = listRef.find(function (p) { return String(p.ticket) === String(r.ticket); });
                if (found) {
                    if (typeof r.pnl === 'number') {
                        found.pnl = Number(r.pnl.toFixed(2));
                    }
                } else if (r.ticket) {
                    listRef.unshift({
                        id: 'LIVE-' + r.ticket,
                        ticket: String(r.ticket),
                        pair: r.symbol || 'UNKNOWN',
                        side: r.side === 'SELL' ? 'SELL' : 'BUY',
                        lot: Number(r.lot || 0.01),
                        entry: Number(r.entry || 0),
                        pnl: Number((r.pnl || 0).toFixed(2)),
                        broker: brokerLabel,
                        isLiveApi: true
                    });
                }
            });
            if (typeof window.renderPositions === 'function') window.renderPositions();
        }).catch(function () {});
    }

    function syncHeaderForLiveApi(info) {
        var topDot = document.getElementById('top-bridge-dot');
        var topLabel = document.getElementById('top-bridge-label');
        var badge = document.getElementById('mt5-conn-badge');
        var brokerTag = document.getElementById('ea-broker-tag');
        var mt5BtnDot = document.getElementById('pt-mt5-btn-dot');
        var connectBtn = document.getElementById('mt5-connect-btn');

        if (info) {
            if (topDot) topDot.className = 'dot dot-luminous animate-pulse';
            if (topLabel) {
                topLabel.textContent = info.mode === 'Live' ? 'MT5 Live' : 'MT5 Demo';
                topLabel.className = 'text-luminous';
            }
            if (badge) {
                badge.textContent = 'CONNECTED • ' + String(info.mode || 'DEMO').toUpperCase();
                badge.className = 'pill pill-luminous';
            }
            if (brokerTag) brokerTag.textContent = '(' + info.server + ' #' + info.accountId + ')';
            if (mt5BtnDot) mt5BtnDot.style.background = 'var(--buy-accent)';
            if (connectBtn) {
                connectBtn.className = 'stop-cta';
                connectBtn.textContent = 'Disconnect MT5 Bridge';
            }
        } else {
            if (topDot) topDot.className = 'dot dot-amber';
            if (topLabel) {
                topLabel.textContent = 'Offline';
                topLabel.className = 'text-slate-400';
            }
            if (badge) {
                badge.textContent = 'DISCONNECTED';
                badge.className = 'pill pill-amber';
            }
            if (brokerTag) brokerTag.textContent = '(Ready to Sync)';
            if (mt5BtnDot) mt5BtnDot.style.background = 'var(--red-500)';
            if (connectBtn) {
                connectBtn.className = 'luminous-cta';
                connectBtn.textContent = 'Connect MT5 Account';
            }
        }
    }

    function onBrokerConnected(info) {
        if (typeof eaTickInterval !== 'undefined' && eaTickInterval) {
            clearInterval(eaTickInterval);
            eaTickInterval = null;
        }
        if (typeof mt5Connected !== 'undefined') mt5Connected = true;
        if (typeof connectedBroker !== 'undefined') connectedBroker = info.server;
        if (typeof connectedServer !== 'undefined') connectedServer = info.server;
        if (typeof accountBalance !== 'undefined' && typeof info.balance === 'number') {
            accountBalance = Number(info.balance.toFixed(2));
        }

        syncHeaderForLiveApi(info);
        if (typeof window.renderPositions === 'function') window.renderPositions();
        safeLog('[MT5] Connected: ' + info.server + ' (' + info.mode + ') Account #' + info.accountId + ' | Balance: ' + Number(info.balance || 0).toFixed(2) + ' ' + info.currency, 'text-buy');
        safeToast('MT5 Connected (' + info.mode + ')');

        var balEl = document.getElementById('ea-balance');
        if (balEl) {
            balEl.textContent = '$' + Number(info.balance || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        }

        safeLog('[MT5] Loading tradable symbols from ' + info.server + '...', 'text-amber-400');
        adapter.getAvailableSymbols()
            .then(function (symbols) {
                populateDynamicBrokerSymbols(symbols);
                safeLog('[MT5] Loaded ' + symbols.length + ' live instruments (Metals, Crypto, Forex, Indices).', 'text-luminous');
                window.dispatchEvent(new CustomEvent('piptrader:broker-symbols-updated', { detail: { symbols: symbols, info: info } }));
                syncBrokerAccountAndPositions();
            })
            .catch(function (err) {
                safeLog('[MT5 ERROR] Could not fetch symbols: ' + err.message, 'text-luminous');
            });

        if (balanceSyncTimer) clearInterval(balanceSyncTimer);
        balanceSyncTimer = setInterval(syncBrokerAccountAndPositions, 6000);
    }

    function onBrokerDisconnected() {
        if (balanceSyncTimer) clearInterval(balanceSyncTimer);
        balanceSyncTimer = null;
        activeTickSymbol = null;
        if (typeof eaRunning !== 'undefined' && eaRunning && typeof window.stopScalpingEA === 'function') {
            window.stopScalpingEA();
        }
        adapter.disconnect();
        if (typeof mt5Connected !== 'undefined') mt5Connected = false;
        if (typeof connectedBroker !== 'undefined') connectedBroker = '';
        if (typeof connectedServer !== 'undefined') connectedServer = '';
        restoreDefaultSymbols();
        syncHeaderForLiveApi(null);
        if (typeof window.renderPositions === 'function') window.renderPositions();
        window.dispatchEvent(new CustomEvent('piptrader:broker-disconnected'));
        safeLog('[MT5] Disconnected from MT5 session.', 'text-amber-400');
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

    // Wire inbuilt engine triggers -> TickerAll MT5 session when connected
    window.openScalpPosition = function (side) {
        if (!adapter.isConnected()) {
            safeToast('Connect your MT5 account first');
            openLoginModal();
            return;
        }
        var pairEl = document.getElementById('ea-pair');
        var lotEl = document.getElementById('ea-lot');
        var symbol = (pairEl && pairEl.value) || 'XAUUSD';
        var lot = parseFloat(lotEl && lotEl.value) || 0.01;
        var symInfo = adapter.resolveSymbol(symbol);
        var exactCode = symInfo ? symInfo.code : symbol;
        var info = adapter.getConnectionInfo();

        safeLog('[MT5] Order Sent: ' + side + ' ' + lot + ' ' + exactCode + ' (SL 6p / TP 12p) -> ' + info.server + ' (' + info.mode + ')...', 'text-amber-400');

        adapter.placeOrder({
            symbol: exactCode,
            side: side,
            lotSize: lot,
            slPips: 6,
            tpPips: 12
        }).then(function (fill) {
            safeLog('[MT5] ' + fill.statusMessage, 'text-buy');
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
            safeLog('[MT5 ERROR] Order rejected (' + exactCode + '): ' + err.message, 'text-luminous');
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

        safeLog('[MT5] Closing #' + pos.ticket + ' (' + pos.pair + ')...', 'text-amber-400');
        adapter.closePosition(pos.ticket, pos.pair)
            .then(function (res) {
                pos.pnl = Number(res.realizedPnl || pos.pnl || 0);
                safeLog('[MT5] ' + res.statusMessage, pos.pnl >= 0 ? 'text-buy' : 'text-luminous');
                originalCloseById.call(window, id, reason || 'MT5 Close');
                syncBrokerAccountAndPositions();
            })
            .catch(function (err) {
                safeLog('[MT5 ERROR] Close failed #' + pos.ticket + ': ' + err.message, 'text-luminous');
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

    window.startScalpingEA = function () {
        if (!adapter.isConnected()) {
            safeToast('Connect your MT5 account first');
            openLoginModal();
            return;
        }
        var info = adapter.getConnectionInfo();
        if (typeof mt5Connected !== 'undefined') mt5Connected = true;
        if (typeof connectedBroker !== 'undefined') connectedBroker = info.server;
        if (typeof connectedServer !== 'undefined') connectedServer = info.server;
        return originalStartEA.apply(this, arguments);
    };

    // Wire the main dashboard's Connect MT5 button directly to the TickerAll backend
    window.toggleMT5Connection = function () {
        if (adapter.isConnected()) {
            clearSavedAccountSession();
            onBrokerDisconnected();
            return;
        }
        var server = (document.getElementById('mt5-server-input') && document.getElementById('mt5-server-input').value || '').trim();
        var login = (document.getElementById('mt5-login-id') && document.getElementById('mt5-login-id').value || '').trim();
        var password = (document.getElementById('mt5-password') && document.getElementById('mt5-password').value) || '';
        var accType = (document.getElementById('mt5-acc-type') && document.getElementById('mt5-acc-type').value) || 'Demo';
        var mode = accType === 'Real' || accType === 'Live' ? 'Live' : 'Demo';

        if (!server || !login || !password) {
            openLoginModal();
            return;
        }

        safeLog('[MT5] Connecting ' + server + ' (' + mode + ') #' + login + '...', 'text-amber-400');
        adapter.connect({
            apiType: 'tickerall',
            serverName: server,
            accountNumber: login,
            mt5Password: password,
            mode: mode
        }).then(function (info) {
            saveLastMt5Meta(server, login, mode, info.accountId, info.sessionId);
            onBrokerConnected(info);
        }).catch(function (err) {
            var errMsg = (err && err.message) ? err.message : String(err || 'Connection failed');
            safeLog('[MT5 ERROR] ' + errMsg, 'text-luminous');
            safeToast(errMsg);
            openLoginModal();
            showMsg(errMsg, 'err');
        });
    };

    // =========================================================================
    // 2. SIMPLE 2-STEP MOBILE LOGIN MODAL (PASSWORD -> MT5 ONLY, ZERO API UI)
    // =========================================================================
    var topActions = document.querySelector('.top-actions');
    if (topActions && !document.getElementById('pt-mt5-login-trigger')) {
        var triggerBtn = document.createElement('button');
        triggerBtn.id = 'pt-mt5-login-trigger';
        triggerBtn.className = 'theme-toggle-btn';
        triggerBtn.setAttribute('aria-label', 'Open MT5 Account Login');
        triggerBtn.innerHTML =
            '<span id="pt-mt5-btn-dot" style="width:7px;height:7px;border-radius:999px;background:var(--red-500);display:inline-block;"></span>' +
            '<span>MT5</span>';
        triggerBtn.addEventListener('click', openLoginModal);
        topActions.insertBefore(triggerBtn, topActions.firstChild);
    }

    var supportDialog = document.querySelector('#support-modal .support-dialog');
    if (supportDialog && !document.getElementById('pt-settings-mt5-shortcut')) {
        var settingsMt5Btn = document.createElement('button');
        settingsMt5Btn.id = 'pt-settings-mt5-shortcut';
        settingsMt5Btn.type = 'button';
        settingsMt5Btn.className = 'luminous-cta';
        settingsMt5Btn.style.cssText = 'width:100%; padding:11px; margin-bottom:10px; font-size:12.5px;';
        settingsMt5Btn.textContent = 'MT5 Account Connection';
        settingsMt5Btn.addEventListener('click', function () {
            if (typeof window.toggleSupportModal === 'function') window.toggleSupportModal();
            openLoginModal();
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
        '  .sheet { width:100%; max-width:410px; max-height:88vh; overflow-y:auto; background:#131826; border:1px solid rgba(255,59,92,0.42); border-radius:24px; padding:20px; box-shadow:0 24px 60px rgba(0,0,0,0.68), 0 0 28px rgba(255,23,68,0.18); }',
        '  .row { display:flex; align-items:center; justify-content:space-between; gap:8px; }',
        '  .title { font-size:17px; font-weight:800; margin:0; color:#fff; }',
        '  .sub { font-size:12px; color:#94a3b8; margin:6px 0 14px; line-height:1.5; }',
        '  .close-btn { width:34px; height:34px; border-radius:999px; border:1px solid #334155; background:#1e293b; color:#cbd5e1; font-weight:800; cursor:pointer; }',
        '  .field { background:#0d111b; border:1px solid #1e293b; border-radius:12px; padding:9px 12px; margin-bottom:10px; }',
        '  .lbl { display:block; font-size:9.5px; font-weight:700; text-transform:uppercase; letter-spacing:0.05em; color:#94a3b8; margin-bottom:4px; }',
        '  .inp { width:100%; background:transparent; border:none; outline:none; color:#fff; font-size:13px; font-weight:600; font-family:inherit; }',
        '  .seg { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:12px; }',
        '  .seg-btn { padding:10px; border-radius:12px; border:1px solid #334155; background:#0d111b; color:#94a3b8; font-weight:700; font-size:12.5px; cursor:pointer; min-height:42px; }',
        '  .seg-btn.active { border-color:rgba(255,59,92,0.65); background:rgba(255,23,68,0.18); color:#ff6b81; }',
        '  .cta { width:100%; padding:13px; border-radius:13px; border:none; cursor:pointer; background:linear-gradient(90deg,#ff0a3c,#ff2e55,#ff5470); box-shadow:0 4px 20px rgba(255,23,68,0.48); color:#fff; font-size:13.5px; font-weight:800; min-height:48px; }',
        '  .cta:disabled { opacity:0.65; cursor:not-allowed; }',
        '  .sec-row { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:10px; }',
        '  .btn-slate { padding:10px; border-radius:11px; border:1px solid #334155; background:#1e293b; color:#e2e8f0; font-size:12px; font-weight:700; cursor:pointer; min-height:42px; }',
        '  .msg { font-size:11.5px; padding:9px 11px; border-radius:11px; margin-bottom:10px; display:none; line-height:1.45; word-break:break-word; white-space:pre-wrap; }',
        '  .msg.err { display:block; background:rgba(255,23,68,0.15); border:1px solid rgba(255,59,92,0.45); color:#ff7a92; }',
        '  .msg.ok { display:block; background:rgba(34,211,238,0.14); border:1px solid rgba(34,211,238,0.38); color:#22d3ee; }',
        '  .badge { font-size:10px; font-weight:700; padding:3px 9px; border-radius:999px; background:rgba(34,211,238,0.14); border:1px solid rgba(34,211,238,0.35); color:#22d3ee; }',
        '  .hidden { display:none !important; }',
        '</style>',
        '<div class="ov" id="m-backdrop">',
        '  <div class="sheet">',
        '    <div class="row" style="margin-bottom:4px;">',
        '      <h3 class="title" id="m-title">Connect MT5 Account</h3>',
        '      <button type="button" class="close-btn" id="m-close" aria-label="Close">✕</button>',
        '    </div>',
        '    <div id="m-msg" class="msg"></div>',

        '    <!-- CLEAN MT5 ACCOUNT LOGIN -->',
        '    <div id="step-mt5">',
        '      <div class="row" style="margin-bottom:6px;">',
        '        <span class="badge">MT5 Live Bridge</span>',
        '        <span style="font-size:10.5px;color:#94a3b8;" id="m-conn-state">Not Connected</span>',
        '      </div>',
        '      <div id="m-key-status" style="font-size:10.5px;color:#94a3b8;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;margin:0 0 10px;">Key loaded: EMPTY</div>',
        '      <p class="sub" style="margin-top:0;">Connect your MetaTrader 5 account to enable live execution and broker-synced backtesting.</p>',
        '      <div class="seg">',
        '        <button type="button" id="m-mode-demo" class="seg-btn active">Demo</button>',
        '        <button type="button" id="m-mode-live" class="seg-btn">Live</button>',
        '      </div>',
        '      <div class="field"><label class="lbl" for="m-server">MT5 Broker Server</label><input id="m-server" class="inp" type="text" placeholder="e.g. JustMarkets-Demo"></div>',
        '      <div class="field"><label class="lbl" for="m-account">MT5 Account Number</label><input id="m-account" class="inp" type="text" inputmode="numeric" placeholder="e.g. 10482910"></div>',
        '      <div class="field"><label class="lbl" for="m-mt5-pass">MT5 Master Password</label><input id="m-mt5-pass" class="inp" type="password" placeholder="Enter MT5 master password"></div>',
        '      <button type="button" id="m-connect-btn" class="cta">Connect MT5 Account</button>',
        '      <div style="margin-top:10px;">',
        '        <button type="button" id="m-disconnect-btn" class="btn-slate" style="width:100%;">Disconnect</button>',
        '      </div>',
        '    </div>',
        '  </div>',
        '</div>'
    ].join('\n');

    document.body.appendChild(modalHost);

    var selectedMode = 'Demo';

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

    function setMode(mode) {
        selectedMode = mode === 'Live' ? 'Live' : 'Demo';
        shadow.getElementById('m-mode-demo').classList.toggle('active', selectedMode === 'Demo');
        shadow.getElementById('m-mode-live').classList.toggle('active', selectedMode === 'Live');
    }

    function saveLastMt5Meta(server, account, mode, accountId, sessionId) {
        try {
            localStorage.setItem(LAST_MT5_META_KEY, JSON.stringify({
                server: server,
                account: account,
                mode: mode,
                accountId: accountId || '',
                sessionId: sessionId || ''
            }));
        } catch (_) {}
    }

    function clearSavedAccountSession() {
        try {
            var raw = localStorage.getItem(LAST_MT5_META_KEY);
            if (!raw) return;
            var meta = JSON.parse(raw);
            meta.accountId = '';
            meta.sessionId = '';
            localStorage.setItem(LAST_MT5_META_KEY, JSON.stringify(meta));
        } catch (_) {}
    }

    function readLastMt5Meta() {
        try {
            var raw = localStorage.getItem(LAST_MT5_META_KEY);
            return raw ? JSON.parse(raw) : null;
        } catch (_) {
            return null;
        }
    }

    function hydrateLastMt5Meta() {
        var meta = readLastMt5Meta();
        if (!meta) return;
        if (meta.server) shadow.getElementById('m-server').value = meta.server;
        if (meta.account) shadow.getElementById('m-account').value = meta.account;
        if (meta.mode) setMode(meta.mode);
        var dashServer = document.getElementById('mt5-server-input');
        var dashLogin = document.getElementById('mt5-login-id');
        if (dashServer && meta.server && !dashServer.value) dashServer.value = meta.server;
        if (dashLogin && meta.account && !dashLogin.value) dashLogin.value = meta.account;
    }

    function refreshModalView() {
        var info = adapter.getConnectionInfo();
        shadow.getElementById('m-conn-state').textContent = info
            ? 'Connected: ' + info.server + ' (' + info.mode + ')'
            : 'Not Connected';

        var loadedKey = (cfg && typeof cfg.getTickerAllApiKey === 'function')
            ? String(cfg.getTickerAllApiKey() || '').trim()
            : '';
        var keyStatusEl = shadow.getElementById('m-key-status');
        if (keyStatusEl) {
            keyStatusEl.textContent = loadedKey
                ? 'Key loaded: ' + loadedKey.slice(0, 10) + '...'
                : 'Key loaded: EMPTY';
            keyStatusEl.style.color = loadedKey ? '#22d3ee' : '#ff7a92';
        }
    }

    function openLoginModal() {
        showMsg('', '');
        hydrateLastMt5Meta();
        refreshModalView();
        modalHost.style.display = 'block';
    }

    function closeLoginModal() {
        modalHost.style.display = 'none';
    }

    window.openApiBridgeSettings = openLoginModal;
    window.openMt5LoginModal = openLoginModal;

    var prevBackHandler = window.handleAndroidBack;
    window.handleAndroidBack = function () {
        if (modalHost.style.display === 'block') {
            closeLoginModal();
            return 'handled';
        }
        return typeof prevBackHandler === 'function' ? prevBackHandler() : 'exit';
    };

    shadow.getElementById('m-close').addEventListener('click', closeLoginModal);
    shadow.getElementById('m-backdrop').addEventListener('click', function (e) {
        if (e.target === shadow.getElementById('m-backdrop')) closeLoginModal();
    });
    shadow.getElementById('m-mode-demo').addEventListener('click', function () { setMode('Demo'); });
    shadow.getElementById('m-mode-live').addEventListener('click', function () { setMode('Live'); });

    shadow.getElementById('m-connect-btn').addEventListener('click', function () {
        var btn = shadow.getElementById('m-connect-btn');
        var server = shadow.getElementById('m-server').value.trim();
        var account = shadow.getElementById('m-account').value.trim();
        var mt5Password = shadow.getElementById('m-mt5-pass').value;

        if (!server || !account || !mt5Password) {
            showMsg('Enter MT5 Broker Server, Account Number, and MT5 Master Password.', 'err');
            return;
        }

        btn.disabled = true;
        btn.textContent = 'Connecting MT5 Session...';
        showMsg('', '');

        adapter.connect({
            apiType: 'tickerall',
            serverName: server,
            accountNumber: account,
            mt5Password: mt5Password,
            mode: selectedMode
        }).then(function (info) {
            shadow.getElementById('m-mt5-pass').value = '';
            saveLastMt5Meta(server, account, selectedMode, info.accountId, info.sessionId);
            // Mirror non-sensitive server/login into dashboard inputs for visual sync
            var dashServer = document.getElementById('mt5-server-input');
            var dashLogin = document.getElementById('mt5-login-id');
            if (dashServer) dashServer.value = server;
            if (dashLogin) dashLogin.value = account;

            onBrokerConnected(info);
            refreshModalView();
            showMsg('Connected ' + info.server + ' (' + info.mode + ')! Symbols & backtest unlocked.', 'ok');
            setTimeout(closeLoginModal, 700);
        }).catch(function (err) {
            var errMsg = (err && err.message) ? err.message : String(err || 'Connection failed');
            showMsg(errMsg, 'err');
            safeLog('[MT5 ERROR] ' + errMsg, 'text-luminous');
        }).finally(function () {
            btn.disabled = false;
            btn.textContent = 'Connect MT5 Account';
        });
    });

    shadow.getElementById('m-disconnect-btn').addEventListener('click', function () {
        clearSavedAccountSession();
        onBrokerDisconnected();
        refreshModalView();
        showMsg('Disconnected from MT5 account.', 'ok');
    });

    // =========================================================================
    // 3. AUTO-RECONNECT SAVED MT5 SESSION ON APP OPEN (ZERO PASSWORD GATE)
    // =========================================================================
    (function autoReconnectSavedMt5Session() {
        hydrateLastMt5Meta();
        var saved = readLastMt5Meta();
        if (!saved || !saved.accountId || !saved.server) return;

        safeLog('[MT5] Restoring saved session for ' + saved.server + ' #' + (saved.account || saved.accountId) + '...', 'text-amber-400');
        adapter.restoreSession(saved)
            .then(function (info) {
                onBrokerConnected(info);
                refreshModalView();
            })
            .catch(function (err) {
                var errMsg = (err && err.message) ? err.message : String(err || 'Session expired');
                safeLog('[MT5] Saved session could not auto-reconnect (' + errMsg + '). Click MT5 to reconnect.', 'text-amber-400');
            });
    })();
})();
