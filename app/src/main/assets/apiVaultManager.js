/**
 * ============================================================================
 * PIPTRADER AI — PASSWORD-PROTECTED FRONTEND API MANAGER & ENGINE WIRING
 * ============================================================================
 * - Enforces per-user password protection using Web Crypto API
 *   (PBKDF2-SHA256 + AES-256-GCM with per-user salt & random IV).
 * - Encrypts and isolates each user's broker API credentials in localStorage
 *   so no other user on the device can read or unlock them.
 * - Automatically hides frontend API fields when appConfig.API_CONFIG_MODE
 *   is flipped to 'backend_middleware'.
 * - Dynamically populates `#ea-pair` with real broker symbols + live Bid/Ask/
 *   Spread/MinLot readout and wires the untouched inbuilt scalping engine
 *   directly to `window.PipTraderBrokerAdapter` for live Demo/Live execution.
 * ============================================================================
 */
(function initApiVaultAndWiring() {
    'use strict';

    var cfg = window.PipTraderConfig;
    var adapter = window.PipTraderBrokerAdapter;
    if (!adapter) return;

    var isMiddlewareMode = Boolean(cfg && cfg.isBackendMiddlewareMode());

    // =========================================================================
    // WEB CRYPTO PER-USER VAULT (PBKDF2-SHA256 + AES-256-GCM)
    // =========================================================================
    var encoder = new TextEncoder();
    var decoder = new TextDecoder();

    function bytesToBase64(bytes) {
        var bin = '';
        for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin);
    }

    function base64ToBytes(b64) {
        var bin = atob(b64);
        var out = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }

    function sha256Hex(str) {
        return crypto.subtle.digest('SHA-256', encoder.encode(str)).then(function (buf) {
            return Array.from(new Uint8Array(buf))
                .map(function (b) { return b.toString(16).padStart(2, '0'); })
                .join('');
        });
    }

    function constantTimeEqual(a, b) {
        if (a.length !== b.length) return false;
        var diff = 0;
        for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
        return diff === 0;
    }

    function deriveVaultKeys(password, saltBytes) {
        return crypto.subtle.importKey(
            'raw',
            encoder.encode(password),
            'PBKDF2',
            false,
            ['deriveBits', 'deriveKey']
        ).then(function (baseKey) {
            var aesPromise = crypto.subtle.deriveKey(
                { name: 'PBKDF2', salt: saltBytes, iterations: 120000, hash: 'SHA-256' },
                baseKey,
                { name: 'AES-GCM', length: 256 },
                false,
                ['encrypt', 'decrypt']
            );
            var verifyPromise = crypto.subtle.deriveBits(
                { name: 'PBKDF2', salt: saltBytes, iterations: 120000, hash: 'SHA-256' },
                baseKey,
                256
            ).then(function (bits) {
                return bytesToBase64(new Uint8Array(bits));
            });
            return Promise.all([aesPromise, verifyPromise]).then(function (pair) {
                return { aesKey: pair[0], verifier: pair[1] };
            });
        });
    }

    var activeSession = null; // { userId, storageKey, aesKey, saltB64, verifier }

    function unlockOrCreateUserVault(rawUserId, password) {
        var userId = String(rawUserId || '').trim().toLowerCase();
        if (userId.length < 2) return Promise.reject(new Error('Enter a username or email (min 2 chars).'));
        if (!password || password.length < 6) return Promise.reject(new Error('Password must be at least 6 characters.'));

        return sha256Hex('piptrader_user::' + userId).then(function (userHash) {
            var storageKey = 'piptrader_vault_' + userHash.slice(0, 24);
            var existingRaw = null;
            try { existingRaw = localStorage.getItem(storageKey); } catch (_) {}

            if (!existingRaw) {
                // First-time user setup: generate fresh salt and store encrypted empty payload
                var salt = crypto.getRandomValues(new Uint8Array(16));
                var saltB64 = bytesToBase64(salt);
                return deriveVaultKeys(password, salt).then(function (keys) {
                    activeSession = {
                        userId: userId,
                        storageKey: storageKey,
                        aesKey: keys.aesKey,
                        saltB64: saltB64,
                        verifier: keys.verifier
                    };
                    return saveEncryptedCredentials({
                        apiType: 'tickerall',
                        mode: 'Demo',
                        apiBaseUrl: 'https://api.tickerall.com',
                        appId: '1089'
                    }).then(function () {
                        return {
                            created: true,
                            data: {
                                apiType: 'tickerall',
                                mode: 'Demo',
                                apiBaseUrl: 'https://api.tickerall.com',
                                appId: '1089'
                            }
                        };
                    });
                });
            }

            // Existing user: verify password hash then decrypt isolated record
            var parsed = null;
            try { parsed = JSON.parse(existingRaw); } catch (_) {}
            if (!parsed || !parsed.salt || !parsed.verifier || !parsed.iv || !parsed.ciphertext) {
                return Promise.reject(new Error('Corrupted vault entry. Use Reset Profile to recreate.'));
            }
            var saltBytes = base64ToBytes(parsed.salt);
            return deriveVaultKeys(password, saltBytes).then(function (keys) {
                if (!constantTimeEqual(keys.verifier, parsed.verifier)) {
                    throw new Error('Incorrect password for "' + userId + '". Access denied.');
                }
                return crypto.subtle.decrypt(
                    { name: 'AES-GCM', iv: base64ToBytes(parsed.iv) },
                    keys.aesKey,
                    base64ToBytes(parsed.ciphertext)
                ).then(function (plainBuf) {
                    var creds = JSON.parse(decoder.decode(plainBuf));
                    activeSession = {
                        userId: userId,
                        storageKey: storageKey,
                        aesKey: keys.aesKey,
                        saltB64: parsed.salt,
                        verifier: parsed.verifier
                    };
                    return { created: false, data: creds };
                });
            });
        });
    }

    function saveEncryptedCredentials(credsObj) {
        if (!activeSession) return Promise.reject(new Error('Vault is locked.'));
        var iv = crypto.getRandomValues(new Uint8Array(12));
        var plainBytes = encoder.encode(JSON.stringify(credsObj || {}));
        return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, activeSession.aesKey, plainBytes)
            .then(function (cipherBuf) {
                var record = {
                    v: 1,
                    salt: activeSession.saltB64,
                    verifier: activeSession.verifier,
                    iv: bytesToBase64(iv),
                    ciphertext: bytesToBase64(new Uint8Array(cipherBuf))
                };
                localStorage.setItem(activeSession.storageKey, JSON.stringify(record));
            });
    }

    function lockVault() {
        activeSession = null;
    }

    // =========================================================================
    // LIVE ENGINE WIRING & DYNAMIC SYMBOL REFLECTION (ZERO ENGINE REDESIGN)
    // =========================================================================
    var originalPairOptionsHtml = null;
    var balanceSyncTimer = null;
    var activeTickSymbol = null;
    var originalOpenScalp = window.openScalpPosition;
    var originalCloseById = window.closePositionById;
    var originalCloseAll = window.closeAllPositions;
    var originalStartEA = window.startScalpingEA;
    var originalToggleMT5 = window.toggleMT5Connection;
    var originalStartPriceTicker = window.startPriceTicker;

    // Prevent fake random P&L or fake balance ticks whenever a live broker API is connected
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
            safeLog('[API] Tick stream warning (' + symInfo.code + '): ' + err.message, 'text-amber-400');
        });
    }

    function populateDynamicBrokerSymbols(symbols) {
        var pairSelect = document.getElementById('ea-pair');
        if (!pairSelect) return;
        if (originalPairOptionsHtml === null) {
            originalPairOptionsHtml = pairSelect.innerHTML;
        }
        if (!symbols || !symbols.length) return;

        var groups = { Metals: [], Forex: [], Crypto: [], Indices: [] };
        symbols.forEach(function (s) {
            var cat = groups[s.category] ? s.category : 'Forex';
            groups[cat].push(s);
        });

        pairSelect.innerHTML = '';
        ['Metals', 'Forex', 'Crypto', 'Indices'].forEach(function (cat) {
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

    function getLivePositionsRef() {
        return typeof openPositions !== 'undefined' && Array.isArray(openPositions) ? openPositions : null;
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
            var brokerLabel = info ? (info.provider + ' ' + info.mode) : 'Live API';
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
        var vaultBtnDot = document.getElementById('pt-vault-btn-dot');

        if (info) {
            if (topDot) topDot.className = 'dot dot-luminous animate-pulse';
            if (topLabel) {
                topLabel.textContent = info.provider;
                topLabel.className = 'text-luminous';
            }
            if (badge) {
                badge.textContent = 'LIVE API • ' + String(info.mode || 'DEMO').toUpperCase();
                badge.className = 'pill pill-luminous';
            }
            if (brokerTag) brokerTag.textContent = '(' + info.provider + ' ' + info.mode + ' #' + info.accountId + ')';
            if (vaultBtnDot) vaultBtnDot.style.background = 'var(--buy-accent)';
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
            if (vaultBtnDot) vaultBtnDot.style.background = 'var(--red-500)';
        }
    }

    function onBrokerConnected(info) {
        // Immediately stop any simulated price ticker so no fake balance/P&L updates occur
        if (typeof eaTickInterval !== 'undefined' && eaTickInterval) {
            clearInterval(eaTickInterval);
            eaTickInterval = null;
        }
        if (typeof mt5Connected !== 'undefined') mt5Connected = true;
        if (typeof connectedBroker !== 'undefined') connectedBroker = info.provider + ' ' + info.mode;
        if (typeof connectedServer !== 'undefined') connectedServer = info.server || info.provider;
        if (typeof accountBalance !== 'undefined' && typeof info.balance === 'number') {
            accountBalance = Number(info.balance.toFixed(2));
        }

        syncHeaderForLiveApi(info);
        if (typeof window.renderPositions === 'function') window.renderPositions();
        safeLog('[API] Connected: ' + info.provider + ' (' + info.mode + ') Account #' + info.accountId + ' | Balance: ' + Number(info.balance || 0).toFixed(2) + ' ' + info.currency, 'text-buy');
        safeToast('Connected ' + info.provider + ' (' + info.mode + ')');

        var balEl = document.getElementById('ea-balance');
        if (balEl) {
            balEl.textContent = '$' + Number(info.balance || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        }

        safeLog('[API] Fetching tradable symbols from ' + info.provider + '...', 'text-amber-400');
        adapter.getAvailableSymbols()
            .then(function (symbols) {
                populateDynamicBrokerSymbols(symbols);
                safeLog('[API] Loaded ' + symbols.length + ' live instruments from ' + info.provider + ' (Metals, Forex, Crypto, Indices).', 'text-luminous');
                window.dispatchEvent(new CustomEvent('piptrader:broker-symbols-updated', { detail: { symbols: symbols, info: info } }));
                syncBrokerAccountAndPositions();
            })
            .catch(function (err) {
                safeLog('[API ERROR] Could not fetch symbols: ' + err.message, 'text-luminous');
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
        safeLog('[API] Disconnected live broker API session.', 'text-amber-400');
        safeToast('Broker API Disconnected');
    }

    // Listen to `#ea-pair` changes so switching Gold/Forex/Crypto immediately subscribes to that broker's live ticks
    var pairDropdown = document.getElementById('ea-pair');
    if (pairDropdown) {
        pairDropdown.addEventListener('change', function () {
            if (adapter.isConnected()) {
                subscribeCurrentDropdownSymbol();
            }
        });
    }

    // Wire inbuilt engine triggers -> live broker adapter ONLY when real API is connected
    window.openScalpPosition = function (side) {
        if (!adapter.isConnected()) {
            return originalOpenScalp.apply(this, arguments);
        }
        var pairEl = document.getElementById('ea-pair');
        var lotEl = document.getElementById('ea-lot');
        var symbol = (pairEl && pairEl.value) || 'XAUUSD';
        var lot = parseFloat(lotEl && lotEl.value) || 0.01;
        var symInfo = adapter.resolveSymbol(symbol);
        var exactCode = symInfo ? symInfo.code : symbol;
        var info = adapter.getConnectionInfo();

        safeLog('[API] Order Sent: ' + side + ' ' + lot + ' ' + exactCode + ' (SL 6p / TP 12p) -> ' + info.provider + ' ' + info.mode + '...', 'text-amber-400');

        adapter.placeOrder({
            symbol: exactCode,
            side: side,
            lotSize: lot,
            slPips: 6,
            tpPips: 12
        }).then(function (fill) {
            safeLog('[API] ' + fill.statusMessage, 'text-buy');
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
                    broker: info.provider + ' ' + info.mode,
                    isLiveApi: true
                });
                if (typeof window.renderPositions === 'function') window.renderPositions();
            }
            syncBrokerAccountAndPositions();
        }).catch(function (err) {
            safeLog('[API ERROR] Order rejected (' + exactCode + '): ' + err.message, 'text-luminous');
            safeToast('Broker Error: ' + err.message);
        });
    };

    window.closePositionById = function (id, reason) {
        if (!adapter.isConnected()) {
            return originalCloseById.apply(this, arguments);
        }
        var listRef = getLivePositionsRef();
        var idx = listRef
            ? listRef.findIndex(function (p) { return p.id === id; })
            : -1;
        if (idx === -1) return;
        var pos = listRef[idx];
        if (!pos.isLiveApi) {
            return originalCloseById.apply(this, arguments);
        }

        safeLog('[API] Closing #' + pos.ticket + ' (' + pos.pair + ')...', 'text-amber-400');
        adapter.closePosition(pos.ticket, pos.pair)
            .then(function (res) {
                pos.pnl = Number(res.realizedPnl || pos.pnl || 0);
                safeLog('[API] ' + res.statusMessage, pos.pnl >= 0 ? 'text-buy' : 'text-luminous');
                originalCloseById.call(window, id, reason || 'Broker API Close');
                syncBrokerAccountAndPositions();
            })
            .catch(function (err) {
                safeLog('[API ERROR] Close failed #' + pos.ticket + ': ' + err.message, 'text-luminous');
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
            window.closePositionById(p.id, 'Close All (API)');
        });
    };

    window.startScalpingEA = function () {
        if (!adapter.isConnected()) {
            return originalStartEA.apply(this, arguments);
        }
        // Let the inbuilt engine run cleanly while connected to a live broker API
        var info = adapter.getConnectionInfo();
        if (typeof mt5Connected !== 'undefined') mt5Connected = true;
        if (typeof connectedBroker !== 'undefined') connectedBroker = info.provider + ' ' + info.mode;
        if (typeof connectedServer !== 'undefined') connectedServer = info.server || info.provider;
        return originalStartEA.apply(this, arguments);
    };

    // Future backend_middleware mode hook: route Connect MT5 straight through middleware automatically
    if (isMiddlewareMode) {
        window.toggleMT5Connection = function () {
            if (adapter.isConnected()) {
                onBrokerDisconnected();
                return;
            }
            var server = (document.getElementById('mt5-server-input') && document.getElementById('mt5-server-input').value) || '';
            var login = (document.getElementById('mt5-login-id') && document.getElementById('mt5-login-id').value) || '';
            var password = (document.getElementById('mt5-password') && document.getElementById('mt5-password').value) || '';
            var accType = (document.getElementById('mt5-acc-type') && document.getElementById('mt5-acc-type').value) || 'Demo';
            safeLog('[MIDDLEWARE] Connecting via backend middleware...', 'text-amber-400');
            adapter.connect({
                apiType: 'mt5_bridge',
                serverName: server,
                login: login,
                password: password,
                mode: accType === 'Real' ? 'Live' : 'Demo'
            }).then(onBrokerConnected).catch(function (err) {
                safeLog('[MIDDLEWARE ERROR] ' + err.message, 'text-luminous');
                safeToast(err.message);
            });
        };
        return; // Completely hide frontend API Manager UI in backend_middleware mode
    }

    // =========================================================================
    // PASSWORD-PROTECTED FRONTEND API MANAGER MODAL (frontend_user mode)
    // =========================================================================
    var topActions = document.querySelector('.top-actions');
    if (topActions) {
        var triggerBtn = document.createElement('button');
        triggerBtn.id = 'pt-api-vault-trigger';
        triggerBtn.className = 'theme-toggle-btn';
        triggerBtn.setAttribute('aria-label', 'Open Password-Protected Broker API Manager');
        triggerBtn.innerHTML =
            '<span id="pt-vault-btn-dot" style="width:7px;height:7px;border-radius:999px;background:var(--red-500);display:inline-block;"></span>' +
            '<span>API</span>';
        triggerBtn.addEventListener('click', openVaultModal);
        topActions.insertBefore(triggerBtn, topActions.firstChild);
    }

    // Also inject an "API & Bridge Settings" shortcut into the existing Support/Settings dialog
    var supportDialog = document.querySelector('#support-modal .support-dialog');
    if (supportDialog && !document.getElementById('pt-settings-api-shortcut')) {
        var settingsApiBtn = document.createElement('button');
        settingsApiBtn.id = 'pt-settings-api-shortcut';
        settingsApiBtn.type = 'button';
        settingsApiBtn.className = 'luminous-cta';
        settingsApiBtn.style.cssText = 'width:100%; padding:11px; margin-bottom:10px; font-size:12.5px;';
        settingsApiBtn.textContent = 'API & Bridge Settings (Password Protected)';
        settingsApiBtn.addEventListener('click', function () {
            if (typeof window.toggleSupportModal === 'function') window.toggleSupportModal();
            openVaultModal();
        });
        var closeSupportBtn = supportDialog.querySelector('button.slate-btn');
        if (closeSupportBtn) {
            supportDialog.insertBefore(settingsApiBtn, closeSupportBtn);
        } else {
            supportDialog.appendChild(settingsApiBtn);
        }
    }

    var modalHost = document.createElement('div');
    modalHost.id = 'pt-api-vault-host';
    modalHost.style.cssText = 'position:fixed;inset:0;z-index:9990;display:none;';
    var shadow = modalHost.attachShadow({ mode: 'open' });

    shadow.innerHTML = [
        '<style>',
        '  *, *::before, *::after { box-sizing: border-box; }',
        '  .ov { position:fixed; inset:0; background:rgba(5,8,15,0.82); backdrop-filter:blur(8px); display:flex; align-items:center; justify-content:center; padding:14px; font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; color:#f8fafc; }',
        '  .sheet { width:100%; max-width:430px; max-height:88vh; overflow-y:auto; background:#131826; border:1px solid rgba(255,59,92,0.42); border-radius:24px; padding:18px; box-shadow:0 24px 60px rgba(0,0,0,0.65), 0 0 28px rgba(255,23,68,0.18); }',
        '  .row { display:flex; align-items:center; justify-content:space-between; gap:8px; }',
        '  .title { font-size:16px; font-weight:800; margin:0; color:#fff; }',
        '  .sub { font-size:11.5px; color:#94a3b8; margin:4px 0 14px; line-height:1.45; }',
        '  .close-btn { width:34px; height:34px; border-radius:999px; border:1px solid #334155; background:#1e293b; color:#cbd5e1; font-weight:800; cursor:pointer; }',
        '  .field { background:#0d111b; border:1px solid #1e293b; border-radius:12px; padding:8px 11px; margin-bottom:10px; }',
        '  .lbl { display:block; font-size:9.5px; font-weight:700; text-transform:uppercase; letter-spacing:0.04em; color:#94a3b8; margin-bottom:4px; }',
        '  .inp, .sel { width:100%; background:transparent; border:none; outline:none; color:#fff; font-size:12.5px; font-weight:600; font-family:inherit; }',
        '  .sel option { background:#131826; color:#fff; }',
        '  .seg { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:12px; }',
        '  .seg-btn { padding:9px; border-radius:11px; border:1px solid #334155; background:#0d111b; color:#94a3b8; font-weight:700; font-size:12px; cursor:pointer; }',
        '  .seg-btn.active { border-color:rgba(255,59,92,0.65); background:rgba(255,23,68,0.18); color:#ff6b81; }',
        '  .cta { width:100%; padding:12px; border-radius:13px; border:none; cursor:pointer; background:linear-gradient(90deg,#ff0a3c,#ff2e55,#ff5470); box-shadow:0 4px 20px rgba(255,23,68,0.48); color:#fff; font-size:13px; font-weight:800; min-height:46px; }',
        '  .cta:disabled { opacity:0.65; cursor:not-allowed; }',
        '  .sec-row { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:10px; }',
        '  .btn-slate { padding:10px; border-radius:11px; border:1px solid #334155; background:#1e293b; color:#e2e8f0; font-size:11.5px; font-weight:700; cursor:pointer; }',
        '  .msg { font-size:11.5px; padding:9px 11px; border-radius:11px; margin-bottom:10px; display:none; line-height:1.4; }',
        '  .msg.err { display:block; background:rgba(255,23,68,0.15); border:1px solid rgba(255,59,92,0.45); color:#ff7a92; }',
        '  .msg.ok { display:block; background:rgba(34,211,238,0.14); border:1px solid rgba(34,211,238,0.38); color:#22d3ee; }',
        '  .badge { font-size:10px; font-weight:700; padding:3px 9px; border-radius:999px; background:rgba(255,23,68,0.16); border:1px solid rgba(255,59,92,0.4); color:#ff6b81; }',
        '  .hidden { display:none !important; }',
        '</style>',
        '<div class="ov" id="v-backdrop">',
        '  <div class="sheet">',
        '    <div class="row" style="margin-bottom:4px;">',
        '      <h3 class="title">API &amp; Bridge Settings</h3>',
        '      <button type="button" class="close-btn" id="v-close" aria-label="Close">✕</button>',
        '    </div>',
        '    <div id="v-msg" class="msg"></div>',

        '    <!-- STEP 1: PER-USER PASSWORD GATE -->',
        '    <div id="v-gate">',
        '      <p class="sub">Create or enter your personal password to unlock API &amp; Bridge Settings. Your API key and MT5 credentials are encrypted locally with AES-256-GCM and stay hidden while locked.</p>',
        '      <div class="field"><label class="lbl" for="v-user">User ID / Email</label><input id="v-user" class="inp" type="text" placeholder="e.g. trader1@email.com" autocomplete="username"></div>',
        '      <div class="field"><label class="lbl" for="v-pass">Vault Password (min 6 chars)</label><input id="v-pass" class="inp" type="password" placeholder="Create or enter your password" autocomplete="current-password"></div>',
        '      <button type="button" id="v-unlock-btn" class="cta">Unlock Encrypted API Settings</button>',
        '    </div>',

        '    <!-- STEP 2: UNLOCKED BROKER API PANEL -->',
        '    <div id="v-panel" class="hidden">',
        '      <div class="row" style="margin-bottom:10px;">',
        '        <span class="badge" id="v-user-badge">Unlocked</span>',
        '        <span style="font-size:10.5px;color:#94a3b8;" id="v-conn-state">Not Connected</span>',
        '      </div>',
        '      <div class="seg">',
        '        <button type="button" id="v-mode-demo" class="seg-btn active">Demo Mode</button>',
        '        <button type="button" id="v-mode-live" class="seg-btn">Live Mode</button>',
        '      </div>',
        '      <div class="field">',
        '        <label class="lbl" for="v-api-type">Broker API Provider</label>',
        '        <select id="v-api-type" class="sel">',
        '          <option value="tickerall">TickerAll MT5 API (Multi-Broker)</option>',
        '          <option value="deriv">Single-Broker: Deriv WebSocket API</option>',
        '          <option value="capital">Single-Broker: Capital.com API</option>',
        '          <option value="oanda">Single-Broker: OANDA v20 API</option>',
        '          <option value="mt5_bridge">Multi-Broker: Custom MT5 Bridge</option>',
        '        </select>',
        '      </div>',

        '      <!-- TickerAll MT5 fields -->',
        '      <div id="fields-tickerall">',
        '        <div class="field"><label class="lbl">API Base URL</label><input id="f-ta-url" class="inp" type="url" value="https://api.tickerall.com" placeholder="https://api.tickerall.com"></div>',
        '        <div class="field"><label class="lbl">API Key (Bearer Token)</label><input id="f-ta-key" class="inp" type="password" placeholder="Paste TickerAll API Key"></div>',
        '        <div class="field"><label class="lbl">MT5 Broker Server Name</label><input id="f-ta-server" class="inp" type="text" placeholder="e.g. Exness-MT5Trial14"></div>',
        '        <div class="field"><label class="lbl">MT5 Account Number</label><input id="f-ta-account" class="inp" type="text" placeholder="e.g. 10482910"></div>',
        '        <div class="field"><label class="lbl">MT5 Password</label><input id="f-ta-pass" class="inp" type="password" placeholder="MT5 Demo or Live Password"></div>',
        '      </div>',

        '      <!-- Deriv fields -->',
        '      <div id="fields-deriv" class="hidden">',
        '        <div class="field"><label class="lbl">Deriv API Token</label><input id="f-deriv-token" class="inp" type="password" placeholder="Paste Deriv Demo/Live API Token"></div>',
        '        <div class="field"><label class="lbl">Deriv App ID</label><input id="f-deriv-appid" class="inp" type="text" value="1089" placeholder="1089"></div>',
        '      </div>',

        '      <!-- Capital.com fields -->',
        '      <div id="fields-capital" class="hidden">',
        '        <div class="field"><label class="lbl">Capital.com API Key</label><input id="f-cap-key" class="inp" type="password" placeholder="X-CAP-API-KEY"></div>',
        '        <div class="field"><label class="lbl">Identifier (Account Email)</label><input id="f-cap-id" class="inp" type="text" placeholder="email@domain.com"></div>',
        '        <div class="field"><label class="lbl">API Password</label><input id="f-cap-pass" class="inp" type="password" placeholder="Capital.com API password"></div>',
        '      </div>',

        '      <!-- OANDA v20 fields -->',
        '      <div id="fields-oanda" class="hidden">',
        '        <div class="field"><label class="lbl">OANDA Access Token</label><input id="f-oanda-token" class="inp" type="password" placeholder="Bearer Access Token"></div>',
        '        <div class="field"><label class="lbl">OANDA Account ID</label><input id="f-oanda-acc" class="inp" type="text" placeholder="e.g. 101-001-12345678-001"></div>',
        '      </div>',

        '      <!-- Multi-Broker MT5 Bridge fields -->',
        '      <div id="fields-mt5_bridge" class="hidden">',
        '        <div class="field"><label class="lbl">MT5 Bridge HTTPS URL</label><input id="f-mt5-url" class="inp" type="url" placeholder="https://your-mt5-bridge.example.com"></div>',
        '        <div class="field"><label class="lbl">Broker Server Name</label><input id="f-mt5-server" class="inp" type="text" placeholder="e.g. Exness-MT5Trial14"></div>',
        '        <div class="field"><label class="lbl">MT5 Login ID</label><input id="f-mt5-login" class="inp" type="text" placeholder="Account Number"></div>',
        '        <div class="field"><label class="lbl">MT5 Password</label><input id="f-mt5-pass" class="inp" type="password" placeholder="MT5 Trader Password"></div>',
        '      </div>',

        '      <button type="button" id="v-connect-btn" class="cta">Save Encrypted &amp; Connect MT5 Session</button>',
        '      <div class="sec-row">',
        '        <button type="button" id="v-disconnect-btn" class="btn-slate">Disconnect API</button>',
        '        <button type="button" id="v-lock-btn" class="btn-slate">Lock Vault</button>',
        '      </div>',
        '    </div>',
        '  </div>',
        '</div>'
    ].join('\n');

    document.body.appendChild(modalHost);

    var selectedMode = 'Demo';

    function showVaultMsg(text, kind) {
        var el = shadow.getElementById('v-msg');
        if (!text) {
            el.className = 'msg';
            el.textContent = '';
            return;
        }
        el.className = 'msg ' + (kind === 'ok' ? 'ok' : 'err');
        el.textContent = text;
    }

    function updateProviderFieldVisibility() {
        var type = shadow.getElementById('v-api-type').value;
        ['tickerall', 'deriv', 'capital', 'oanda', 'mt5_bridge'].forEach(function (k) {
            shadow.getElementById('fields-' + k).classList.toggle('hidden', k !== type);
        });
    }

    function setVaultMode(mode) {
        selectedMode = mode === 'Live' ? 'Live' : 'Demo';
        shadow.getElementById('v-mode-demo').classList.toggle('active', selectedMode === 'Demo');
        shadow.getElementById('v-mode-live').classList.toggle('active', selectedMode === 'Live');
    }

    function hydrateForm(data) {
        if (!data) return;
        setVaultMode(data.mode || 'Demo');
        shadow.getElementById('v-api-type').value = data.apiType || 'tickerall';
        updateProviderFieldVisibility();
        shadow.getElementById('f-ta-url').value = data.apiBaseUrl || 'https://api.tickerall.com';
        shadow.getElementById('f-ta-key').value = data.tickerAllApiKey || (data.apiType === 'tickerall' ? (data.apiKey || '') : '');
        shadow.getElementById('f-ta-server').value = data.tickerAllServer || (data.apiType === 'tickerall' ? (data.serverName || '') : '');
        shadow.getElementById('f-ta-account').value = data.accountNumber || '';
        shadow.getElementById('f-ta-pass').value = data.tickerAllPassword || '';
        shadow.getElementById('f-deriv-token').value = data.apiToken || '';
        shadow.getElementById('f-deriv-appid').value = data.appId || '1089';
        shadow.getElementById('f-cap-key').value = data.capitalApiKey || (data.apiType === 'capital' ? (data.apiKey || '') : '');
        shadow.getElementById('f-cap-id').value = data.identifier || '';
        shadow.getElementById('f-cap-pass').value = data.capitalPassword || '';
        shadow.getElementById('f-oanda-token').value = data.accessToken || '';
        shadow.getElementById('f-oanda-acc').value = data.accountId || '';
        shadow.getElementById('f-mt5-url').value = data.bridgeUrl || '';
        shadow.getElementById('f-mt5-server').value = data.mt5BridgeServer || '';
        shadow.getElementById('f-mt5-login').value = data.login || '';
        shadow.getElementById('f-mt5-pass').value = data.mt5Password || '';
    }

    function collectFormData() {
        var type = shadow.getElementById('v-api-type').value;
        var taKey = shadow.getElementById('f-ta-key').value.trim();
        var capKey = shadow.getElementById('f-cap-key').value.trim();
        var taServer = shadow.getElementById('f-ta-server').value.trim();
        var mt5Server = shadow.getElementById('f-mt5-server').value.trim();
        var taPass = shadow.getElementById('f-ta-pass').value;
        var capPass = shadow.getElementById('f-cap-pass').value;
        var mt5Pass = shadow.getElementById('f-mt5-pass').value;

        return {
            apiType: type,
            mode: selectedMode,
            apiBaseUrl: shadow.getElementById('f-ta-url').value.trim() || 'https://api.tickerall.com',
            apiKey: type === 'tickerall' ? taKey : capKey,
            tickerAllApiKey: taKey,
            capitalApiKey: capKey,
            serverName: type === 'tickerall' ? taServer : mt5Server,
            tickerAllServer: taServer,
            mt5BridgeServer: mt5Server,
            accountNumber: shadow.getElementById('f-ta-account').value.trim(),
            tickerAllPassword: taPass,
            capitalPassword: capPass,
            mt5Password: type === 'tickerall' ? taPass : mt5Pass,
            password: type === 'tickerall' ? taPass : (type === 'mt5_bridge' ? mt5Pass : capPass),
            apiToken: shadow.getElementById('f-deriv-token').value.trim(),
            appId: shadow.getElementById('f-deriv-appid').value.trim() || '1089',
            identifier: shadow.getElementById('f-cap-id').value.trim(),
            accessToken: shadow.getElementById('f-oanda-token').value.trim(),
            accountId: shadow.getElementById('f-oanda-acc').value.trim(),
            bridgeUrl: shadow.getElementById('f-mt5-url').value.trim(),
            login: shadow.getElementById('f-mt5-login').value.trim()
        };
    }

    function refreshVaultView() {
        var unlocked = Boolean(activeSession);
        shadow.getElementById('v-gate').classList.toggle('hidden', unlocked);
        shadow.getElementById('v-panel').classList.toggle('hidden', !unlocked);
        if (unlocked) {
            shadow.getElementById('v-user-badge').textContent = 'User: ' + activeSession.userId;
        }
        var info = adapter.getConnectionInfo();
        shadow.getElementById('v-conn-state').textContent = info
            ? 'Connected: ' + info.provider + ' (' + info.mode + ')'
            : 'Not Connected';
    }

    function openVaultModal() {
        showVaultMsg('', '');
        refreshVaultView();
        modalHost.style.display = 'block';
    }

    function closeVaultModal() {
        modalHost.style.display = 'none';
    }

    window.openApiBridgeSettings = openVaultModal;

    // Hook Android Back so pressing Back closes the API Vault modal first
    var prevBackHandler = window.handleAndroidBack;
    window.handleAndroidBack = function () {
        if (modalHost.style.display === 'block') {
            closeVaultModal();
            return 'handled';
        }
        return typeof prevBackHandler === 'function' ? prevBackHandler() : 'exit';
    };

    shadow.getElementById('v-close').addEventListener('click', closeVaultModal);
    shadow.getElementById('v-backdrop').addEventListener('click', function (e) {
        if (e.target === shadow.getElementById('v-backdrop')) closeVaultModal();
    });
    shadow.getElementById('v-api-type').addEventListener('change', updateProviderFieldVisibility);
    shadow.getElementById('v-mode-demo').addEventListener('click', function () { setVaultMode('Demo'); });
    shadow.getElementById('v-mode-live').addEventListener('click', function () { setVaultMode('Live'); });

    shadow.getElementById('v-unlock-btn').addEventListener('click', function () {
        var btn = shadow.getElementById('v-unlock-btn');
        var user = shadow.getElementById('v-user').value;
        var pass = shadow.getElementById('v-pass').value;
        btn.disabled = true;
        btn.textContent = 'Deriving Encrypted Key...';
        showVaultMsg('', '');

        unlockOrCreateUserVault(user, pass)
            .then(function (res) {
                shadow.getElementById('v-pass').value = '';
                hydrateForm(res.data);
                refreshVaultView();
                showVaultMsg(res.created ? 'New encrypted user vault created.' : 'Vault unlocked.', 'ok');
            })
            .catch(function (err) {
                showVaultMsg(err.message || 'Could not unlock vault.', 'err');
            })
            .finally(function () {
                btn.disabled = false;
                btn.textContent = 'Unlock Encrypted API Vault';
            });
    });

    shadow.getElementById('v-connect-btn').addEventListener('click', function () {
        var btn = shadow.getElementById('v-connect-btn');
        var formData = collectFormData();
        btn.disabled = true;
        btn.textContent = 'Encrypting & Connecting...';
        showVaultMsg('', '');

        saveEncryptedCredentials(formData)
            .then(function () {
                return adapter.connect(formData);
            })
            .then(function (info) {
                onBrokerConnected(info);
                refreshVaultView();
                showVaultMsg('Connected to ' + info.provider + ' (' + info.mode + '). Symbols loaded!', 'ok');
                setTimeout(closeVaultModal, 700);
            })
            .catch(function (err) {
                showVaultMsg(err.message || 'Broker connection failed.', 'err');
                safeLog('[API ERROR] ' + (err.message || 'Connection failed'), 'text-luminous');
            })
            .finally(function () {
                btn.disabled = false;
                btn.textContent = 'Save Encrypted & Connect Broker API';
            });
    });

    shadow.getElementById('v-disconnect-btn').addEventListener('click', function () {
        onBrokerDisconnected();
        refreshVaultView();
        showVaultMsg('Disconnected from broker API.', 'ok');
    });

    shadow.getElementById('v-lock-btn').addEventListener('click', function () {
        lockVault();
        hydrateForm({});
        refreshVaultView();
        showVaultMsg('Vault locked. Password required to access saved credentials.', 'ok');
    });

    // Post-download first-open password prompt inside installed APK / standalone PWA
    (function maybePromptFirstInstallSetup() {
        var isInstalledApp = Boolean(
            (window.AndroidAiBridge && typeof window.AndroidAiBridge.isNativeApk === 'function' && window.AndroidAiBridge.isNativeApk()) ||
            (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
        );
        if (!isInstalledApp) return;
        try {
            if (localStorage.getItem('piptrader_setup_prompted') === '1') return;
            localStorage.setItem('piptrader_setup_prompted', '1');
            setTimeout(function () {
                if (!adapter.isConnected()) {
                    openVaultModal();
                    showVaultMsg('Welcome! Create your vault password to securely save your TickerAll API Key and MT5 account.', 'ok');
                }
            }, 600);
        } catch (_) {}
    })();
})();
