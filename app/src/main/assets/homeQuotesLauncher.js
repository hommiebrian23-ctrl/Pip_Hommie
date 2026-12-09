/**
 * ============================================================================
 * PIPTRADER AI — HOME LAUNCHER ("PIP SCALPER AI"), QUOTES & LOT SETTINGS MENU
 * ============================================================================
 * - Pure #050505 launcher screen with crimson radial glow & adjustable robot avatar.
 * - White pill action dock: REMOVE | START/STOP | QUOTES.
 * - Dedicated Quotes view with live Bid/Ask/Spread & three-dots (⋮) Lot/Burst menu.
 * ============================================================================
 */
(function initHomeQuotesLauncher() {
    'use strict';

    var SETTINGS_KEY = 'piptrader_scalper_settings_v2';
    var AVATAR_IMG_KEY = 'pip_robot_avatar';
    var AVATAR_PRESET_KEY = 'pip_robot_avatar_preset';
    var CORE_PAIRS = ['XAUUSD', 'BTCUSD', 'EURUSD', 'GBPJPY'];
    var LOT_PRESETS = [0.01, 0.02, 0.05, 0.10, 0.20];

    var PAIR_NAMES = {
        XAUUSD: 'Gold / US Dollar',
        BTCUSD: 'Bitcoin / US Dollar',
        EURUSD: 'Euro / US Dollar',
        GBPJPY: 'British Pound / Yen'
    };

    var DEFAULT_SETTINGS = {
        global: {
            lotSize: 0.01,
            autoScaleLot: false,
            burstCount: 5,
            tickScanIntervalMs: 500,
            maxOpenBasket: 10,
            burstCooldownSec: 5,
            tickSensitivity: 0.25,
            aggressiveBothWays: false,
            sessionProfitTarget: '100',
            slPips: 20,
            tpPips: 40
        },
        symbols: {
            XAUUSD: { enabled: true, lotSize: null, slPips: 20, tpPips: 40 },
            BTCUSD: { enabled: false, lotSize: null, slPips: 20, tpPips: 40 },
            EURUSD: { enabled: false, lotSize: null, slPips: 12, tpPips: 24 },
            GBPJPY: { enabled: false, lotSize: null, slPips: 15, tpPips: 30 }
        }
    };

    var quotesOpen = false;
    var quotesPollTimer = null;
    var quotesTicks = {};
    var settingsModalSymbol = null; // null = global, or 'XAUUSD' etc.
    var avatarModalOpen = false;
    var settingsModalOpen = false;
    var stylesInjected = false;

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function deepClone(obj) {
        return JSON.parse(JSON.stringify(obj));
    }

    function clampLot(v) {
        var n = Number(v);
        if (!isFinite(n) || n < 0.01) return 0.01;
        return Number(Math.min(50, n).toFixed(2));
    }

    function clampBurst(v) {
        var n = Math.round(Number(v));
        if (!isFinite(n) || n < 1) return 5;
        return Math.max(1, Math.min(10, n));
    }

    function clampScanMs(v) {
        var n = Math.round(Number(v));
        if (n === 500 || n === 1000 || n === 2500) return n;
        return 500;
    }

    function clampMaxBasket(v) {
        var n = Math.round(Number(v));
        if (n === 5 || n === 10 || n === 15 || n === 20) return n;
        if (isFinite(n) && n >= 3 && n <= 20) return n;
        return 10;
    }

    function clampCooldownSec(v) {
        var n = Math.round(Number(v));
        if (n === 2 || n === 5 || n === 15 || n === 30) return n;
        if (isFinite(n) && n >= 2 && n <= 60) return n;
        return 5;
    }

    function clampSensitivity(v) {
        var n = Number(v);
        if (!isFinite(n) || n < 0.12 || n > 0.75) return 0.25;
        return Number(n.toFixed(2));
    }

    function sanitizeTarget(v) {
        var s = String(v || '100').toLowerCase();
        if (s === '50' || s === '100' || s === 'unlimited') return s;
        return '100';
    }

    function loadSettings() {
        var base = deepClone(DEFAULT_SETTINGS);
        try {
            var raw = localStorage.getItem(SETTINGS_KEY);
            if (!raw) return base;
            var parsed = JSON.parse(raw);
            if (parsed && parsed.global) {
                base.global.lotSize = clampLot(parsed.global.lotSize);
                base.global.autoScaleLot = Boolean(parsed.global.autoScaleLot);
                base.global.burstCount = clampBurst(parsed.global.burstCount);
                base.global.tickScanIntervalMs = clampScanMs(parsed.global.tickScanIntervalMs);
                base.global.maxOpenBasket = clampMaxBasket(parsed.global.maxOpenBasket);
                base.global.burstCooldownSec = clampCooldownSec(parsed.global.burstCooldownSec);
                base.global.tickSensitivity = clampSensitivity(parsed.global.tickSensitivity);
                base.global.aggressiveBothWays = Boolean(parsed.global.aggressiveBothWays);
                base.global.sessionProfitTarget = sanitizeTarget(parsed.global.sessionProfitTarget);
                base.global.slPips = Math.max(5, Math.round(Number(parsed.global.slPips || 20)));
                base.global.tpPips = Math.max(8, Math.round(Number(parsed.global.tpPips || 40)));
            }
            if (parsed && parsed.symbols && typeof parsed.symbols === 'object') {
                CORE_PAIRS.forEach(function (pair) {
                    var s = parsed.symbols[pair];
                    if (s && typeof s === 'object') {
                        base.symbols[pair] = {
                            enabled: s.enabled !== undefined ? Boolean(s.enabled) : base.symbols[pair].enabled,
                            lotSize: s.lotSize != null && isFinite(Number(s.lotSize)) ? clampLot(s.lotSize) : null,
                            autoScaleLot: s.autoScaleLot !== undefined ? Boolean(s.autoScaleLot) : undefined,
                            burstCount: s.burstCount != null ? clampBurst(s.burstCount) : undefined,
                            maxOpenBasket: s.maxOpenBasket != null ? clampMaxBasket(s.maxOpenBasket) : undefined,
                            burstCooldownSec: s.burstCooldownSec != null ? clampCooldownSec(s.burstCooldownSec) : undefined,
                            tickSensitivity: s.tickSensitivity != null ? clampSensitivity(s.tickSensitivity) : undefined,
                            aggressiveBothWays: s.aggressiveBothWays !== undefined ? Boolean(s.aggressiveBothWays) : undefined,
                            sessionProfitTarget: s.sessionProfitTarget != null ? sanitizeTarget(s.sessionProfitTarget) : undefined,
                            slPips: Math.max(5, Math.round(Number(s.slPips || base.symbols[pair].slPips))),
                            tpPips: Math.max(8, Math.round(Number(s.tpPips || base.symbols[pair].tpPips)))
                        };
                    }
                });
            }
        } catch (_) {}
        return base;
    }

    function saveSettings(next) {
        try {
            localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
        } catch (_) {}
        window.dispatchEvent(new CustomEvent('piptrader:scalper-settings-changed', { detail: next }));
    }

    function canonicalPair(sym) {
        var u = String(sym || 'XAUUSD').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (u.indexOf('XAU') !== -1 || u.indexOf('GOLD') !== -1) return 'XAUUSD';
        if (u.indexOf('BTC') !== -1) return 'BTCUSD';
        if (u.indexOf('EURUSD') !== -1) return 'EURUSD';
        if (u.indexOf('GBPJPY') !== -1) return 'GBPJPY';
        return u || 'XAUUSD';
    }

    var ScalperSettings = {
        CORE_PAIRS: CORE_PAIRS.slice(),
        LOT_PRESETS: LOT_PRESETS.slice(),
        getAll: loadSettings,
        getGlobal: function () { return loadSettings().global; },
        getForSymbol: function (sym) {
            var all = loadSettings();
            var key = canonicalPair(sym);
            var g = all.global;
            var s = all.symbols[key] || { enabled: true, lotSize: null, slPips: g.slPips, tpPips: g.tpPips };
            return {
                symbol: key,
                enabled: Boolean(s.enabled),
                lotSize: s.lotSize != null ? clampLot(s.lotSize) : clampLot(g.lotSize),
                autoScaleLot: s.autoScaleLot !== undefined ? Boolean(s.autoScaleLot) : Boolean(g.autoScaleLot),
                burstCount: s.burstCount != null ? clampBurst(s.burstCount) : clampBurst(g.burstCount),
                tickScanIntervalMs: clampScanMs(g.tickScanIntervalMs),
                maxOpenBasket: s.maxOpenBasket != null ? clampMaxBasket(s.maxOpenBasket) : clampMaxBasket(g.maxOpenBasket),
                burstCooldownSec: s.burstCooldownSec != null ? clampCooldownSec(s.burstCooldownSec) : clampCooldownSec(g.burstCooldownSec),
                tickSensitivity: s.tickSensitivity != null ? clampSensitivity(s.tickSensitivity) : clampSensitivity(g.tickSensitivity),
                aggressiveBothWays: s.aggressiveBothWays !== undefined ? Boolean(s.aggressiveBothWays) : Boolean(g.aggressiveBothWays),
                sessionProfitTarget: s.sessionProfitTarget != null ? sanitizeTarget(s.sessionProfitTarget) : sanitizeTarget(g.sessionProfitTarget),
                slPips: Math.max(5, Math.round(Number(s.slPips || g.slPips || 20))),
                tpPips: Math.max(8, Math.round(Number(s.tpPips || g.tpPips || 40)))
            };
        },
        getEnabledSymbols: function () {
            var all = loadSettings();
            var active = CORE_PAIRS.filter(function (p) { return all.symbols[p] && all.symbols[p].enabled; });
            return active.length ? active : ['XAUUSD'];
        },
        updateGlobal: function (patch) {
            var all = loadSettings();
            if (patch.lotSize !== undefined) all.global.lotSize = clampLot(patch.lotSize);
            if (patch.autoScaleLot !== undefined) all.global.autoScaleLot = Boolean(patch.autoScaleLot);
            if (patch.burstCount !== undefined) all.global.burstCount = clampBurst(patch.burstCount);
            if (patch.tickScanIntervalMs !== undefined) all.global.tickScanIntervalMs = clampScanMs(patch.tickScanIntervalMs);
            if (patch.maxOpenBasket !== undefined) all.global.maxOpenBasket = clampMaxBasket(patch.maxOpenBasket);
            if (patch.burstCooldownSec !== undefined) all.global.burstCooldownSec = clampCooldownSec(patch.burstCooldownSec);
            if (patch.tickSensitivity !== undefined) all.global.tickSensitivity = clampSensitivity(patch.tickSensitivity);
            if (patch.aggressiveBothWays !== undefined) all.global.aggressiveBothWays = Boolean(patch.aggressiveBothWays);
            if (patch.sessionProfitTarget !== undefined) all.global.sessionProfitTarget = sanitizeTarget(patch.sessionProfitTarget);
            if (patch.slPips !== undefined) all.global.slPips = Math.max(5, Math.round(Number(patch.slPips)));
            if (patch.tpPips !== undefined) all.global.tpPips = Math.max(8, Math.round(Number(patch.tpPips)));
            saveSettings(all);
            return all;
        },
        updateSymbol: function (sym, patch) {
            var all = loadSettings();
            var key = canonicalPair(sym);
            var cur = all.symbols[key] || { enabled: true, lotSize: null, slPips: all.global.slPips, tpPips: all.global.tpPips };
            if (patch.enabled !== undefined) cur.enabled = Boolean(patch.enabled);
            if (patch.lotSize !== undefined) cur.lotSize = patch.lotSize === null ? null : clampLot(patch.lotSize);
            if (patch.autoScaleLot !== undefined) cur.autoScaleLot = Boolean(patch.autoScaleLot);
            if (patch.burstCount !== undefined) {
                cur.burstCount = clampBurst(patch.burstCount);
                all.global.burstCount = cur.burstCount;
            }
            if (patch.tickScanIntervalMs !== undefined) {
                all.global.tickScanIntervalMs = clampScanMs(patch.tickScanIntervalMs);
            }
            if (patch.maxOpenBasket !== undefined) {
                cur.maxOpenBasket = clampMaxBasket(patch.maxOpenBasket);
                all.global.maxOpenBasket = cur.maxOpenBasket;
            }
            if (patch.burstCooldownSec !== undefined) {
                cur.burstCooldownSec = clampCooldownSec(patch.burstCooldownSec);
                all.global.burstCooldownSec = cur.burstCooldownSec;
            }
            if (patch.tickSensitivity !== undefined) {
                cur.tickSensitivity = clampSensitivity(patch.tickSensitivity);
                all.global.tickSensitivity = cur.tickSensitivity;
            }
            if (patch.aggressiveBothWays !== undefined) {
                cur.aggressiveBothWays = Boolean(patch.aggressiveBothWays);
                all.global.aggressiveBothWays = cur.aggressiveBothWays;
            }
            if (patch.sessionProfitTarget !== undefined) {
                cur.sessionProfitTarget = sanitizeTarget(patch.sessionProfitTarget);
                all.global.sessionProfitTarget = cur.sessionProfitTarget;
            }
            if (patch.slPips !== undefined) cur.slPips = Math.max(5, Math.round(Number(patch.slPips)));
            if (patch.tpPips !== undefined) cur.tpPips = Math.max(8, Math.round(Number(patch.tpPips)));
            all.symbols[key] = cur;
            saveSettings(all);
            return all;
        },
        getTargetLabel: function (t) {
            var s = sanitizeTarget(t);
            if (s === '50') return '+50% Account';
            if (s === '100') return '+100% Double';
            return 'Unlimited';
        },
        getScanLabel: function (ms) {
            var n = clampScanMs(ms);
            if (n === 500) return '500ms Turbo';
            if (n === 1000) return '1000ms Fast';
            return '2500ms Normal';
        }
    };
    window.PipTraderScalperSettings = ScalperSettings;

    // =========================================================================
    // ROBOT FACE SVG PRESETS (CLEAN MINIMALIST FUTURISTIC)
    // =========================================================================
    var ROBOT_PRESETS = {
        default: {
            label: 'Crimson Sentinel',
            svg: '<svg viewBox="0 0 124 124" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">' +
                '<defs><radialGradient id="rbBg1" cx="50%" cy="35%" r="65%"><stop offset="0%" stop-color="#2b0810"/><stop offset="100%" stop-color="#070709"/></radialGradient>' +
                '<linearGradient id="rbHelm1" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#232836"/><stop offset="100%" stop-color="#0d1017"/></linearGradient></defs>' +
                '<rect width="124" height="124" fill="url(#rbBg1)"/>' +
                '<path d="M24 114 C26 88 38 78 62 78 C86 78 98 88 100 114 Z" fill="#131620" stroke="#ff2a3c" stroke-opacity="0.35" stroke-width="1.5"/>' +
                '<path d="M62 20 C40 20 28 34 28 56 C28 77 41 92 62 94 C83 92 96 77 96 56 C96 34 84 20 62 20 Z" fill="url(#rbHelm1)" stroke="#3b4358" stroke-width="1.5"/>' +
                '<path d="M35 51 C35 45 45 43 62 43 C79 43 89 45 89 51 L86 62 C85 65 76 67 62 67 C48 67 39 65 38 62 Z" fill="#06070a" stroke="#ff2a3c" stroke-width="1.4"/>' +
                '<rect x="43" y="52" width="14" height="5.5" rx="2.75" fill="#ff2a3c"/><rect x="67" y="52" width="14" height="5.5" rx="2.75" fill="#ff2a3c"/>' +
                '<circle cx="50" cy="54.7" r="2.2" fill="#fff"/><circle cx="74" cy="54.7" r="2.2" fill="#fff"/>' +
                '<path d="M51 77 L62 81 L73 77" fill="none" stroke="#ff2a3c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
                '<line x1="62" y1="20" x2="62" y2="33" stroke="#ff2a3c" stroke-width="2" stroke-linecap="round"/>' +
                '<circle cx="62" cy="18" r="3" fill="#ff2a3c"/></svg>'
        },
        cyber: {
            label: 'Neon Visor',
            svg: '<svg viewBox="0 0 124 124" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">' +
                '<rect width="124" height="124" fill="#08090d"/>' +
                '<polygon points="62,18 94,38 90,82 62,98 34,82 30,38" fill="#141824" stroke="#ff2a3c" stroke-width="2"/>' +
                '<rect x="36" y="48" width="52" height="14" rx="7" fill="#050608" stroke="#ff2a3c" stroke-width="1.5"/>' +
                '<rect x="42" y="53" width="40" height="4" rx="2" fill="#ff2a3c"/>' +
                '<circle cx="50" cy="55" r="2" fill="#ffffff"/><circle cx="74" cy="55" r="2" fill="#ffffff"/>' +
                '<path d="M48 76 H76" stroke="#475569" stroke-width="2.5" stroke-linecap="round"/>' +
                '<path d="M54 83 H70" stroke="#ff2a3c" stroke-width="2" stroke-linecap="round"/></svg>'
        },
        stealth: {
            label: 'Stealth AI',
            svg: '<svg viewBox="0 0 124 124" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">' +
                '<rect width="124" height="124" fill="#050507"/>' +
                '<circle cx="62" cy="62" r="42" fill="#10131c" stroke="#2c3345" stroke-width="2"/>' +
                '<path d="M32 58 L54 50 L54 64 Z" fill="#ff2a3c"/><path d="M92 58 L70 50 L70 64 Z" fill="#ff2a3c"/>' +
                '<circle cx="48" cy="57" r="2.3" fill="#fff"/><circle cx="76" cy="57" r="2.3" fill="#fff"/>' +
                '<path d="M48 80 Q62 88 76 80" fill="none" stroke="#ff2a3c" stroke-width="2.5" stroke-linecap="round"/>' +
                '<rect x="58" y="25" width="8" height="14" rx="4" fill="#ff2a3c"/></svg>'
        },
        gold: {
            label: 'Gold Scalper',
            svg: '<svg viewBox="0 0 124 124" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">' +
                '<rect width="124" height="124" fill="#090708"/>' +
                '<path d="M62 20 C42 20 30 34 30 57 C30 80 44 96 62 96 C80 96 94 80 94 57 C94 34 82 20 62 20 Z" fill="#181512" stroke="#f59e0b" stroke-width="2"/>' +
                '<rect x="38" y="48" width="48" height="15" rx="7.5" fill="#070707" stroke="#ff2a3c" stroke-width="1.5"/>' +
                '<circle cx="50" cy="55.5" r="4" fill="#ff2a3c"/><circle cx="74" cy="55.5" r="4" fill="#ff2a3c"/>' +
                '<circle cx="50" cy="55.5" r="1.6" fill="#fff"/><circle cx="74" cy="55.5" r="1.6" fill="#fff"/>' +
                '<path d="M52 78 L62 73 L72 78" fill="none" stroke="#f59e0b" stroke-width="2.2" stroke-linecap="round"/></svg>'
        }
    };

    function getCustomAvatar() {
        try { return localStorage.getItem(AVATAR_IMG_KEY) || ''; } catch (_) { return ''; }
    }

    function getAvatarPresetKey() {
        try {
            var k = localStorage.getItem(AVATAR_PRESET_KEY) || 'default';
            return ROBOT_PRESETS[k] ? k : 'default';
        } catch (_) { return 'default'; }
    }

    function injectStyles() {
        if (stylesInjected) return;
        stylesInjected = true;
        var style = document.createElement('style');
        style.id = 'pt-home-quotes-styles';
        style.textContent = [
            '@keyframes ptRingSpin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }',
            '@keyframes ptRedPulse { 0%,100% { box-shadow: 0 0 0 0 rgba(239,35,60,0.58); } 50% { box-shadow: 0 0 0 11px rgba(239,35,60,0); } }',
            '.pt-launcher-shell { background:#050505; background-image:radial-gradient(circle at 50% 26%, rgba(225,25,45,0.48), transparent 62%); border-radius:26px; padding:28px 18px 22px; min-height:calc(100vh - 178px); display:flex; flex-direction:column; align-items:center; color:#ffffff; border:1px solid rgba(255,42,60,0.2); box-shadow:0 20px 48px rgba(0,0,0,0.65); }',
            '.pt-avatar-wrap { position:relative; width:124px; height:124px; margin:4px auto 22px; cursor:pointer; }',
            '.pt-avatar-circle { width:124px; height:124px; border-radius:9999px; border:2px solid #FF2A3C; overflow:hidden; background:#09090c; box-shadow:0 0 28px rgba(255,42,60,0.55), 0 0 64px rgba(225,25,45,0.28); display:flex; align-items:center; justify-content:center; }',
            '.pt-avatar-circle img { width:100%; height:100%; object-fit:cover; display:block; }',
            '.pt-avatar-edit-btn { position:absolute; right:0; bottom:0; width:36px; height:36px; border-radius:9999px; border:2px solid #050505; background:#FF2A3C; color:#fff; display:flex; align-items:center; justify-content:center; cursor:pointer; box-shadow:0 4px 14px rgba(255,42,60,0.55); }',
            '.pt-brand-kicker { font-size:13px; color:rgba(255,255,255,0.72); font-weight:500; margin-bottom:6px; text-align:center; }',
            '.pt-brand-title { font-size:29px; font-weight:900; letter-spacing:0.04em; text-transform:uppercase; color:#ffffff; text-align:center; line-height:1.08; margin:0; text-shadow:0 2px 18px rgba(0,0,0,0.45); }',
            '.pt-brand-sub { font-size:11.5px; font-weight:800; letter-spacing:0.2em; text-transform:uppercase; color:rgba(255,255,255,0.88); margin-top:7px; text-align:center; }',
            '.pt-pill-dock { background:#ffffff; border-radius:9999px; padding:14px 28px; box-shadow:0 10px 35px rgba(255,42,60,0.28); max-width:384px; width:100%; margin:28px auto 22px; display:flex; align-items:center; justify-content:space-between; gap:10px; }',
            '.pt-dock-item { display:flex; flex-direction:column; align-items:center; gap:7px; background:transparent; border:none; cursor:pointer; min-width:68px; min-height:74px; padding:2px 4px; }',
            '.pt-dock-circle { width:52px; height:52px; border-radius:9999px; background:#EF233C; color:#ffffff; display:flex; align-items:center; justify-content:center; box-shadow:0 6px 18px rgba(239,35,60,0.38); transition:transform 0.14s ease, background 0.15s ease; }',
            '.pt-dock-item:active .pt-dock-circle { transform:scale(0.93); }',
            '.pt-dock-circle.running { background:#111827; border:2px solid #EF233C; animation:ptRedPulse 1.8s infinite; }',
            '.pt-dock-circle.running svg { animation:ptRingSpin 1.35s linear infinite; }',
            '.pt-dock-lbl { font-size:10.5px; font-weight:900; letter-spacing:0.08em; text-transform:uppercase; color:#111827; }',
            '.pt-dock-lbl.running { color:#EF233C; }',
            '.pt-robot-list-wrap { width:100%; max-width:384px; margin-top:4px; }',
            '.pt-robot-list-hdr { font-size:12px; font-weight:900; letter-spacing:0.12em; text-transform:uppercase; color:rgba(255,255,255,0.9); margin:0 0 10px 2px; display:flex; align-items:center; justify-content:space-between; }',
            '.pt-robot-card { background:rgba(16,18,24,0.92); border:1px solid rgba(255,255,255,0.1); border-radius:18px; padding:14px; color:#f8fafc; }',
            '.pt-overlay-screen { position:fixed; inset:0; z-index:9800; background:#050505; color:#ffffff; display:flex; flex-direction:column; overflow:hidden; font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }',
            '.pt-sheet-backdrop { position:fixed; inset:0; z-index:9860; background:rgba(0,0,0,0.82); backdrop-filter:blur(8px); display:flex; align-items:flex-end; justify-content:center; padding:10px; font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }',
            '.pt-sheet-panel { width:100%; max-width:440px; max-height:88vh; overflow-y:auto; background:#11141e; border:1px solid rgba(255,42,60,0.38); border-radius:24px; padding:18px; color:#ffffff; box-shadow:0 24px 60px rgba(0,0,0,0.75); }',
            '.pt-chip-btn { min-height:42px; padding:8px 10px; border-radius:11px; border:1px solid #262e40; background:#0a0d14; color:#cbd5e1; font-size:12px; font-weight:800; cursor:pointer; flex:1; }',
            '.pt-chip-btn.active { border-color:#FF2A3C; background:rgba(255,42,60,0.18); color:#ffffff; }',
            '.pt-kebab-btn { width:44px; height:44px; min-width:44px; border-radius:12px; border:1px solid rgba(255,255,255,0.12); background:rgba(255,255,255,0.05); color:#ffffff; display:flex; align-items:center; justify-content:center; cursor:pointer; font-size:20px; font-weight:900; line-height:1; }'
        ].join('\n');
        document.head.appendChild(style);
    }

    function getSessionSummary() {
        var adapter = window.PipTraderBrokerAdapter;
        var cfg = window.PipTraderConfig;
        var connected = Boolean(adapter && adapter.isConnected && adapter.isConnected());
        var conn = connected && adapter.getConnectionInfo ? adapter.getConnectionInfo() : null;
        var saved = cfg && cfg.getSavedSession ? cfg.getSavedSession() : null;
        var m = window.PipTraderLatestMetrics || null;
        var cur = (m && m.currency) || (conn && conn.currency) || window.PipTraderAccountCurrency || 'USD';
        var sym = (m && m.currencySymbol) || (conn && conn.currencySymbol) || window.PipTraderCurrencySymbol || '$';
        var balance = m && isFinite(m.balance) ? m.balance : (conn && isFinite(conn.balance) ? conn.balance : 0);
        var equity = m && isFinite(m.equity) ? m.equity : (conn && isFinite(conn.equity) ? conn.equity : balance);
        var server = (conn && conn.server) || (saved && saved.server) || '';
        var masked = (conn && conn.maskedLogin) || (saved && saved.maskedLogin) || '';
        var running = typeof eaRunning !== 'undefined' ? Boolean(eaRunning) : false;
        return {
            connected: connected,
            hasSaved: Boolean(saved && saved.accountId),
            server: server,
            maskedLogin: masked,
            balance: balance,
            equity: equity,
            currency: cur,
            currencySymbol: sym,
            running: running
        };
    }

    function fmtAmt(val, sym) {
        return (sym || '$') + Number(val || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    // =========================================================================
    // 1. CLEAN HOME SCREEN RENDERER ("PIP SCALPER AI" — POWERED BY HOMMIE)
    // =========================================================================
    function renderHome() {
        injectStyles();
        var root = document.getElementById('view-home-launcher');
        if (!root) return;

        var info = getSessionSummary();
        var g = ScalperSettings.getGlobal();
        var enabledPairs = ScalperSettings.getEnabledSymbols();
        var customImg = getCustomAvatar();
        var presetKey = getAvatarPresetKey();
        var avatarInner = customImg
            ? '<img src="' + esc(customImg) + '" alt="PIP SCALPER AI Robot Avatar">'
            : ROBOT_PRESETS[presetKey].svg;

        var trashSvg = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';
        var ringSvg = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-6.22-8.56"/></svg>';
        var listSvg = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1" fill="currentColor"/><circle cx="4" cy="12" r="1" fill="currentColor"/><circle cx="4" cy="18" r="1" fill="currentColor"/></svg>';
        var camSvg = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>';

        var statusCardHtml = info.connected
            ? [
                '<div class="pt-robot-card">',
                '  <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:10px;">',
                '    <div style="min-width:0;">',
                '      <div style="font-size:13px; font-weight:800; color:#fff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">' + esc(info.server) + ' <span style="color:#94a3b8; font-weight:700;">(' + esc(info.maskedLogin) + ')</span></div>',
                '      <div style="font-size:10.5px; color:#94a3b8; margin-top:2px;">Pairs: ' + esc(enabledPairs.join(', ')) + ' &bull; ' + g.burstCount + 'x Burst &bull; ' + g.lotSize.toFixed(2) + ' lot</div>',
                '    </div>',
                info.running
                    ? '<span style="font-size:9.5px; font-weight:800; padding:4px 9px; border-radius:999px; background:rgba(34,197,94,0.16); border:1px solid rgba(34,197,94,0.45); color:#4ade80; white-space:nowrap;">Background Engine Active</span>'
                    : '<span style="font-size:9.5px; font-weight:800; padding:4px 9px; border-radius:999px; background:rgba(148,163,184,0.14); border:1px solid rgba(148,163,184,0.3); color:#cbd5e1; white-space:nowrap;">Standby</span>',
                '  </div>',
                '  <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">',
                '    <div style="background:#08090e; border:1px solid rgba(255,255,255,0.08); border-radius:12px; padding:9px 11px;">',
                '      <div style="font-size:9.5px; font-weight:700; text-transform:uppercase; color:#94a3b8;">Balance (' + esc(info.currency) + ')</div>',
                '      <div class="field-mono" style="font-size:15px; font-weight:900; color:#ffffff; margin-top:2px;">' + esc(fmtAmt(info.balance, info.currencySymbol)) + '</div>',
                '    </div>',
                '    <div style="background:#08090e; border:1px solid rgba(255,255,255,0.08); border-radius:12px; padding:9px 11px;">',
                '      <div style="font-size:9.5px; font-weight:700; text-transform:uppercase; color:#94a3b8;">Equity (' + esc(info.currency) + ')</div>',
                '      <div class="field-mono" style="font-size:15px; font-weight:900; color:#4ade80; margin-top:2px;">' + esc(fmtAmt(info.equity, info.currencySymbol)) + '</div>',
                '    </div>',
                '  </div>',
                '  <div style="display:flex; align-items:center; justify-content:space-between; margin-top:10px; font-size:10.5px; color:#94a3b8;">',
                '    <span>Target: <strong style="color:#fff;">' + esc(ScalperSettings.getTargetLabel(g.sessionProfitTarget)) + '</strong></span>',
                '    <button type="button" id="pt-home-switch-acct" style="background:none; border:none; color:#ff5470; font-size:11px; font-weight:800; cursor:pointer; padding:4px 0;">Switch Account</button>',
                '  </div>',
                '</div>'
            ].join('')
            : [
                '<div class="pt-robot-card" style="text-align:center; padding:16px 14px;">',
                '  <div style="font-size:12.5px; font-weight:800; color:#fff; margin-bottom:4px;">No MT5 Account Connected</div>',
                '  <div style="font-size:11px; color:#94a3b8; margin-bottom:12px; line-height:1.45;">Tap START or sign in with your MT5 Demo / Live credentials to launch the background burst scalper.</div>',
                '  <div style="display:flex; gap:8px;">',
                '    <button type="button" id="pt-home-login-btn" class="luminous-cta" style="flex:1; min-height:46px; font-size:12px;">Login MT5 Account</button>',
                '    <button type="button" id="pt-home-demo-btn" class="slate-btn" style="min-height:46px; padding:0 12px; font-size:11.5px; border-color:rgba(255,42,60,0.35);">Use Demo Account</button>',
                '  </div>',
                '</div>'
            ].join('');

        root.innerHTML = [
            '<div class="pt-launcher-shell">',
            '  <div class="pt-avatar-wrap" id="pt-home-avatar-trigger" role="button" tabindex="0" aria-label="Adjust Robot Avatar">',
            '    <div class="pt-avatar-circle">' + avatarInner + '</div>',
            '    <button type="button" class="pt-avatar-edit-btn" id="pt-home-avatar-edit" aria-label="Edit Robot Avatar">' + camSvg + '</button>',
            '  </div>',
            '  <div class="pt-brand-kicker">You are trading with</div>',
            '  <h1 class="pt-brand-title">PIP SCALPER AI</h1>',
            '  <div class="pt-brand-sub">POWERED BY HOMMIE</div>',

            '  <div class="pt-pill-dock" role="toolbar" aria-label="Scalper Controls">',
            '    <button type="button" class="pt-dock-item" id="pt-dock-remove" aria-label="Remove MT5 Account Session">',
            '      <span class="pt-dock-circle">' + trashSvg + '</span>',
            '      <span class="pt-dock-lbl">REMOVE</span>',
            '    </button>',
            '    <button type="button" class="pt-dock-item" id="pt-dock-start" aria-label="' + (info.running ? 'Stop Scalper Engine' : 'Start Scalper Engine') + '">',
            '      <span class="pt-dock-circle ' + (info.running ? 'running' : '') + '">' + ringSvg + '</span>',
            '      <span class="pt-dock-lbl ' + (info.running ? 'running' : '') + '">' + (info.running ? 'STOP' : 'START') + '</span>',
            '    </button>',
            '    <button type="button" class="pt-dock-item" id="pt-dock-quotes" aria-label="Open Quotes and Lot Settings">',
            '      <span class="pt-dock-circle">' + listSvg + '</span>',
            '      <span class="pt-dock-lbl">QUOTES</span>',
            '    </button>',
            '  </div>',

            '  <div class="pt-robot-list-wrap">',
            '    <div class="pt-robot-list-hdr">',
            '      <span>ROBOT LIST:</span>',
            '      <span style="font-size:10px; font-weight:700; color:#ff5470;">' + esc(ScalperSettings.getScanLabel(g.tickScanIntervalMs)) + ' &bull; ' + g.burstCount + 'x Parallel</span>',
            '    </div>',
            statusCardHtml,
            '  </div>',
            '</div>'
        ].join('');

        var avatarTrigger = document.getElementById('pt-home-avatar-trigger');
        if (avatarTrigger) avatarTrigger.addEventListener('click', openAvatarModal);
        var avatarEdit = document.getElementById('pt-home-avatar-edit');
        if (avatarEdit) avatarEdit.addEventListener('click', function (e) { e.stopPropagation(); openAvatarModal(); });

        var removeBtn = document.getElementById('pt-dock-remove');
        if (removeBtn) {
            removeBtn.addEventListener('click', function () {
                if (typeof window.disconnectTickerAll === 'function') window.disconnectTickerAll();
            });
        }
        var startBtn = document.getElementById('pt-dock-start');
        if (startBtn) {
            startBtn.addEventListener('click', function () {
                var st = getSessionSummary();
                if (!st.connected) {
                    if (typeof window.openMt5LoginModal === 'function') window.openMt5LoginModal();
                    return;
                }
                if (typeof window.toggleScalpingEA === 'function') window.toggleScalpingEA();
            });
        }
        var quotesBtn = document.getElementById('pt-dock-quotes');
        if (quotesBtn) quotesBtn.addEventListener('click', openQuotes);

        var switchAcctBtn = document.getElementById('pt-home-switch-acct');
        if (switchAcctBtn) {
            switchAcctBtn.addEventListener('click', function () {
                if (typeof window.openMt5LoginModal === 'function') window.openMt5LoginModal();
            });
        }
        var loginBtn = document.getElementById('pt-home-login-btn');
        if (loginBtn) {
            loginBtn.addEventListener('click', function () {
                if (typeof window.openMt5LoginModal === 'function') window.openMt5LoginModal();
            });
        }
        var demoBtn = document.getElementById('pt-home-demo-btn');
        if (demoBtn) {
            demoBtn.addEventListener('click', function () {
                if (typeof window.loadDemoPresetAccount === 'function') window.loadDemoPresetAccount();
            });
        }
    }

    // =========================================================================
    // 2. ADJUST ROBOT AVATAR MODAL
    // =========================================================================
    function openAvatarModal() {
        injectStyles();
        closeAvatarModal();
        avatarModalOpen = true;
        var currentPreset = getAvatarPresetKey();
        var hasCustom = Boolean(getCustomAvatar());

        var host = document.createElement('div');
        host.id = 'pt-avatar-modal';
        host.className = 'pt-sheet-backdrop';
        var presetCards = Object.keys(ROBOT_PRESETS).map(function (key) {
            var active = !hasCustom && key === currentPreset;
            return [
                '<button type="button" data-avatar-preset="' + key + '" style="display:flex; flex-direction:column; align-items:center; gap:6px; padding:10px 6px; border-radius:14px; border:1.5px solid ' + (active ? '#FF2A3C' : '#262e40') + '; background:' + (active ? 'rgba(255,42,60,0.16)' : '#090c12') + '; color:#fff; cursor:pointer;">',
                '  <div style="width:54px; height:54px; border-radius:9999px; overflow:hidden; border:1.5px solid rgba(255,42,60,0.6);">' + ROBOT_PRESETS[key].svg + '</div>',
                '  <span style="font-size:10px; font-weight:800;">' + esc(ROBOT_PRESETS[key].label) + '</span>',
                '</button>'
            ].join('');
        }).join('');

        host.innerHTML = [
            '<div class="pt-sheet-panel">',
            '  <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:12px;">',
            '    <div>',
            '      <div style="font-size:16px; font-weight:900;">Adjust Robot Avatar</div>',
            '      <div style="font-size:11px; color:#94a3b8;">Upload a custom PNG/JPG portrait or choose a robot preset</div>',
            '    </div>',
            '    <button type="button" id="pt-avatar-close" style="width:36px; height:36px; border-radius:999px; border:1px solid #334155; background:#1e293b; color:#fff; font-weight:800; cursor:pointer;">✕</button>',
            '  </div>',
            '  <label style="display:flex; align-items:center; justify-content:center; gap:8px; width:100%; min-height:48px; border-radius:13px; background:linear-gradient(90deg,#ff0a3c,#ff2e55,#ff5470); color:#fff; font-size:13px; font-weight:800; cursor:pointer; margin-bottom:12px;">',
            '    <span>Upload Custom Image (PNG / JPG)</span>',
            '    <input type="file" id="pt-avatar-file-input" accept="image/png,image/jpeg,image/webp" style="display:none;">',
            '  </label>',
            '  <div style="font-size:10.5px; font-weight:800; text-transform:uppercase; letter-spacing:0.06em; color:#94a3b8; margin-bottom:8px;">Robot SVG Presets</div>',
            '  <div style="display:grid; grid-template-columns:repeat(2,1fr); gap:8px; margin-bottom:12px;">' + presetCards + '</div>',
            '  <button type="button" id="pt-avatar-reset" style="width:100%; min-height:44px; border-radius:12px; border:1px solid #334155; background:#171c29; color:#e2e8f0; font-size:12px; font-weight:800; cursor:pointer;">Reset to Default Robot</button>',
            '</div>'
        ].join('');

        document.body.appendChild(host);
        host.addEventListener('click', function (e) { if (e.target === host) closeAvatarModal(); });
        document.getElementById('pt-avatar-close').addEventListener('click', closeAvatarModal);
        document.getElementById('pt-avatar-reset').addEventListener('click', function () {
            try {
                localStorage.removeItem(AVATAR_IMG_KEY);
                localStorage.setItem(AVATAR_PRESET_KEY, 'default');
            } catch (_) {}
            closeAvatarModal();
            renderHome();
            if (typeof window.showToast === 'function') window.showToast('Robot avatar reset to default');
        });
        host.querySelectorAll('[data-avatar-preset]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var key = btn.getAttribute('data-avatar-preset') || 'default';
                try {
                    localStorage.removeItem(AVATAR_IMG_KEY);
                    localStorage.setItem(AVATAR_PRESET_KEY, key);
                } catch (_) {}
                closeAvatarModal();
                renderHome();
                if (typeof window.showToast === 'function') window.showToast('Robot avatar updated');
            });
        });

        var fileInput = document.getElementById('pt-avatar-file-input');
        fileInput.addEventListener('change', function (e) {
            var file = e.target.files && e.target.files[0];
            if (!file) return;
            var reader = new FileReader();
            reader.onload = function () {
                var img = new Image();
                img.onload = function () {
                    try {
                        var size = 280;
                        var canvas = document.createElement('canvas');
                        canvas.width = size;
                        canvas.height = size;
                        var ctx = canvas.getContext('2d');
                        var side = Math.min(img.width, img.height);
                        var sx = (img.width - side) / 2;
                        var sy = (img.height - side) / 2;
                        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
                        var dataUrl = canvas.toDataURL('image/jpeg', 0.88);
                        localStorage.setItem(AVATAR_IMG_KEY, dataUrl);
                        closeAvatarModal();
                        renderHome();
                        if (typeof window.showToast === 'function') window.showToast('Custom robot avatar saved');
                    } catch (_) {
                        if (typeof window.showToast === 'function') window.showToast('Could not save image');
                    }
                };
                img.src = reader.result;
            };
            reader.readAsDataURL(file);
        });
    }

    function closeAvatarModal() {
        avatarModalOpen = false;
        var el = document.getElementById('pt-avatar-modal');
        if (el && el.parentNode) el.parentNode.removeChild(el);
    }

    // =========================================================================
    // 3. QUOTES VIEW & LIVE TICK POLLING (XAUUSD, BTCUSD, EURUSD, GBPJPY)
    // =========================================================================
    function resolveBrokerCode(pair) {
        var adapter = window.PipTraderBrokerAdapter;
        if (adapter && typeof adapter.resolveSymbol === 'function') {
            var found = adapter.resolveSymbol(pair);
            if (found && found.code) return found.code;
        }
        return pair;
    }

    function pollQuotesOnce() {
        var adapter = window.PipTraderBrokerAdapter;
        if (!quotesOpen || !adapter || !adapter.isConnected || !adapter.isConnected()) return;
        CORE_PAIRS.forEach(function (pair) {
            var code = resolveBrokerCode(pair);
            adapter.getTick(code).then(function (tick) {
                if (tick && (tick.bid > 0 || tick.ask > 0)) {
                    quotesTicks[pair] = Object.assign({ resolvedCode: code }, tick);
                    renderQuotesRows();
                }
            }).catch(function () {});
        });
    }

    function renderQuotesRows() {
        var listEl = document.getElementById('pt-quotes-list');
        if (!listEl) return;
        var adapter = window.PipTraderBrokerAdapter;
        var connected = Boolean(adapter && adapter.isConnected && adapter.isConnected());

        listEl.innerHTML = CORE_PAIRS.map(function (pair) {
            var sCfg = ScalperSettings.getForSymbol(pair);
            var resolved = resolveBrokerCode(pair);
            var tick = quotesTicks[pair] || (adapter && adapter.getLatestQuote ? adapter.getLatestQuote(resolved) : null);
            var meta = adapter && adapter.inferDecimalsAndPip ? adapter.inferDecimalsAndPip(resolved, tick ? tick.bid : 0) : { decimals: 2, pipSize: 0.1 };
            var dec = meta.decimals || 2;
            var bid = tick && tick.bid > 0 ? Number(tick.bid).toFixed(dec) : '—';
            var ask = tick && tick.ask > 0 ? Number(tick.ask).toFixed(dec) : '—';
            var spdVal = tick && tick.bid > 0 && tick.ask > 0 ? Math.abs(tick.ask - tick.bid) : (tick && tick.spread ? tick.spread : 0);
            var spdPips = spdVal > 0 && meta.pipSize > 0 ? (spdVal / meta.pipSize).toFixed(1) + 'p' : '—';

            return [
                '<div style="background:#10141f; border:1px solid ' + (sCfg.enabled ? 'rgba(255,42,60,0.42)' : 'rgba(255,255,255,0.08)') + '; border-radius:16px; padding:13px 12px; display:flex; align-items:center; justify-content:space-between; gap:10px;">',
                '  <div style="min-width:0; flex:1;">',
                '    <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap;">',
                '      <span style="font-size:15px; font-weight:900; color:#fff;">' + esc(resolved) + '</span>',
                '      <span style="font-size:9.5px; font-weight:800; padding:2px 7px; border-radius:999px; background:' + (sCfg.enabled ? 'rgba(34,197,94,0.16)' : 'rgba(148,163,184,0.14)') + '; color:' + (sCfg.enabled ? '#4ade80' : '#94a3b8') + ';">' + (sCfg.enabled ? 'ACTIVE' : 'PAUSED') + '</span>',
                '    </div>',
                '    <div style="font-size:10.5px; color:#94a3b8; margin-top:2px;">' + esc(PAIR_NAMES[pair] || pair) + '</div>',
                '    <div class="field-mono" style="font-size:10px; color:#ff6b81; margin-top:4px;">Lot ' + sCfg.lotSize.toFixed(2) + (sCfg.autoScaleLot ? ' (Auto)' : '') + ' &bull; ' + sCfg.burstCount + 'x Parallel &bull; Max ' + sCfg.maxOpenBasket + ' &bull; ' + sCfg.burstCooldownSec + 's CD</div>',
                '  </div>',
                '  <div style="text-align:right; flex-shrink:0;">',
                '    <div class="field-mono" style="font-size:13px; font-weight:900; color:#4ade80;">' + esc(bid) + '</div>',
                '    <div class="field-mono" style="font-size:13px; font-weight:900; color:#ff5470;">' + esc(ask) + '</div>',
                '    <div class="field-mono" style="font-size:9.5px; color:#94a3b8;">Spd ' + esc(spdPips) + (connected ? '' : ' • Offline') + '</div>',
                '  </div>',
                '  <button type="button" class="pt-kebab-btn" data-quote-kebab="' + pair + '" aria-label="Lot and Burst Settings for ' + pair + '">&#8942;</button>',
                '</div>'
            ].join('');
        }).join('');

        listEl.querySelectorAll('[data-quote-kebab]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                openSettingsSheet(btn.getAttribute('data-quote-kebab'));
            });
        });
    }

    function openQuotes() {
        injectStyles();
        closeQuotes();
        quotesOpen = true;
        var g = ScalperSettings.getGlobal();
        var info = getSessionSummary();

        var overlay = document.createElement('div');
        overlay.id = 'pt-quotes-overlay';
        overlay.className = 'pt-overlay-screen';
        overlay.innerHTML = [
            '<div style="display:flex; align-items:center; justify-content:space-between; padding:14px 16px; border-bottom:1px solid rgba(255,255,255,0.08); background:#090b10;">',
            '  <div style="display:flex; align-items:center; gap:10px; min-width:0;">',
            '    <button type="button" id="pt-quotes-back" style="width:42px; height:42px; flex-shrink:0; border-radius:12px; border:1px solid #262e40; background:#111622; color:#fff; font-size:17px; font-weight:900; cursor:pointer;" aria-label="Close Quotes">&larr;</button>',
            '    <div style="min-width:0;">',
            '      <div style="font-size:17px; font-weight:900; letter-spacing:0.02em;">Quotes</div>',
            '      <div style="font-size:10.5px; color:#94a3b8; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">' + (info.connected ? esc(info.server + ' (' + info.maskedLogin + ')') : 'Sign in to stream live broker Bid/Ask') + '</div>',
            '    </div>',
            '  </div>',
            '  <div style="display:flex; align-items:center; gap:8px; flex-shrink:0;">',
            '    <button type="button" id="pt-quotes-backtest-btn" style="min-height:44px; padding:0 12px; border-radius:12px; border:1px solid rgba(255,42,60,0.5); background:linear-gradient(90deg,rgba(255,10,60,0.22),rgba(255,84,112,0.16)); color:#fff; font-size:11.5px; font-weight:800; cursor:pointer; display:flex; align-items:center; gap:5px;" aria-label="Open Core Strategy Backtester">&#9201; Backtest</button>',
            '    <button type="button" id="pt-quotes-global-kebab" class="pt-kebab-btn" style="border-color:rgba(255,42,60,0.45); background:rgba(255,42,60,0.14); color:#ff5470;" aria-label="Global Scalper Lot Settings">&#8942;</button>',
            '  </div>',
            '</div>',
            '<div style="padding:12px 16px 6px; display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:11px; color:#94a3b8;">',
            '  <span>Tap <strong style="color:#fff;">&#8942;</strong> on any symbol for Lot, Parallel Burst (3–10) &amp; Speed</span>',
            '  <span id="pt-quotes-summary-pill" style="font-size:10px; font-weight:800; padding:3px 8px; border-radius:999px; background:rgba(255,42,60,0.16); color:#ff6b81; white-space:nowrap;">' + g.burstCount + 'x &bull; ' + g.tickScanIntervalMs + 'ms</span>',
            '</div>',
            '<div id="pt-quotes-list" style="flex:1; overflow-y:auto; padding:10px 16px 24px; display:flex; flex-direction:column; gap:10px;"></div>'
        ].join('');

        document.body.appendChild(overlay);
        document.getElementById('pt-quotes-back').addEventListener('click', closeQuotes);
        document.getElementById('pt-quotes-backtest-btn').addEventListener('click', function () {
            var activePairs = ScalperSettings.getEnabledSymbols();
            if (typeof window.openCoreStrategyBacktester === 'function') {
                window.openCoreStrategyBacktester(activePairs[0] || 'XAUUSD');
            } else if (typeof window.openBacktestModal === 'function') {
                window.openBacktestModal();
            }
        });
        document.getElementById('pt-quotes-global-kebab').addEventListener('click', function () {
            openSettingsSheet(null);
        });

        renderQuotesRows();
        pollQuotesOnce();
        quotesPollTimer = setInterval(pollQuotesOnce, 2500);
    }

    function closeQuotes() {
        quotesOpen = false;
        if (quotesPollTimer) {
            clearInterval(quotesPollTimer);
            quotesPollTimer = null;
        }
        var el = document.getElementById('pt-quotes-overlay');
        if (el && el.parentNode) el.parentNode.removeChild(el);
    }

    // =========================================================================
    // 4. THREE-DOTS (⋮) SCALPER LOT & ORDER SETTINGS BOTTOM SHEET
    // =========================================================================
    function openSettingsSheet(symbolOrNull) {
        injectStyles();
        closeSettingsSheet();
        settingsModalOpen = true;
        settingsModalSymbol = symbolOrNull ? canonicalPair(symbolOrNull) : null;

        var cur = settingsModalSymbol ? ScalperSettings.getForSymbol(settingsModalSymbol) : ScalperSettings.getGlobal();
        var draftLot = cur.lotSize;
        var draftAutoScale = Boolean(cur.autoScaleLot);
        var draftBurst = cur.burstCount;
        var draftScanMs = cur.tickScanIntervalMs || 500;
        var draftMaxBasket = cur.maxOpenBasket || 10;
        var draftCooldownSec = cur.burstCooldownSec || 5;
        var draftSensitivity = cur.tickSensitivity || 0.25;
        var draftAggressive = Boolean(cur.aggressiveBothWays);
        var draftTarget = cur.sessionProfitTarget;
        var draftSl = cur.slPips;
        var draftTp = cur.tpPips;
        var draftEnabled = settingsModalSymbol ? Boolean(cur.enabled) : true;

        var host = document.createElement('div');
        host.id = 'pt-scalper-settings-sheet';
        host.className = 'pt-sheet-backdrop';

        var titleText = settingsModalSymbol
            ? ('Scalper Lot & Order Settings — ' + resolveBrokerCode(settingsModalSymbol))
            : 'Global Scalper Lot & Order Settings';

        var lotPresetHtml = LOT_PRESETS.map(function (p) {
            var active = Math.abs(p - draftLot) < 0.001;
            return '<button type="button" class="pt-chip-btn' + (active ? ' active' : '') + '" data-lot-preset="' + p.toFixed(2) + '">' + p.toFixed(2) + '</button>';
        }).join('');

        var burstHtml = [3, 5, 8, 10].map(function (n) {
            return '<button type="button" class="pt-chip-btn' + (draftBurst === n ? ' active' : '') + '" data-burst-val="' + n + '">' + n + 'x</button>';
        }).join('');

        var scanOpts = [
            { ms: 500, lbl: '500ms Turbo' },
            { ms: 1000, lbl: '1000ms Fast' },
            { ms: 2500, lbl: '2500ms Norm' }
        ];
        var scanHtml = scanOpts.map(function (o) {
            return '<button type="button" class="pt-chip-btn' + (draftScanMs === o.ms ? ' active' : '') + '" data-scan-ms="' + o.ms + '" style="font-size:10.5px;">' + o.lbl + '</button>';
        }).join('');

        var basketHtml = [5, 10, 15, 20].map(function (n) {
            return '<button type="button" class="pt-chip-btn' + (draftMaxBasket === n ? ' active' : '') + '" data-max-basket="' + n + '">' + n + ' Max</button>';
        }).join('');

        var cooldownHtml = [2, 5, 15, 30].map(function (s) {
            return '<button type="button" class="pt-chip-btn' + (draftCooldownSec === s ? ' active' : '') + '" data-cooldown-sec="' + s + '">' + s + 's</button>';
        }).join('');

        var sensOpts = [
            { v: 0.18, lbl: '0.18x Hyper' },
            { v: 0.25, lbl: '0.25x Std' },
            { v: 0.35, lbl: '0.35x Filter' }
        ];
        var sensHtml = sensOpts.map(function (o) {
            var active = Math.abs(draftSensitivity - o.v) < 0.02;
            return '<button type="button" class="pt-chip-btn' + (active ? ' active' : '') + '" data-sens-val="' + o.v + '" style="font-size:10.5px;">' + o.lbl + '</button>';
        }).join('');

        var targetOpts = [
            { k: '50', lbl: '+50% Account' },
            { k: '100', lbl: '+100% Double' },
            { k: 'unlimited', lbl: 'Unlimited' }
        ];
        var targetHtml = targetOpts.map(function (o) {
            return '<button type="button" class="pt-chip-btn' + (draftTarget === o.k ? ' active' : '') + '" data-target-val="' + o.k + '" style="font-size:11px;">' + o.lbl + '</button>';
        }).join('');

        var enabledRowHtml = settingsModalSymbol
            ? [
                '<label style="display:flex; align-items:center; justify-content:space-between; background:#090c12; border:1px solid #262e40; border-radius:13px; padding:11px 12px; margin-bottom:12px; cursor:pointer;">',
                '  <div>',
                '    <div style="font-size:12.5px; font-weight:800; color:#fff;">Active Symbol Toggle</div>',
                '    <div style="font-size:10.5px; color:#94a3b8;">Allow parallel burst scalper on ' + esc(resolveBrokerCode(settingsModalSymbol)) + '</div>',
                '  </div>',
                '  <input type="checkbox" id="pt-set-enabled" ' + (draftEnabled ? 'checked' : '') + ' style="width:20px; height:20px; accent-color:#FF2A3C;">',
                '</label>'
            ].join('')
            : '';

        host.innerHTML = [
            '<div class="pt-sheet-panel">',
            '  <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:14px;">',
            '    <div>',
            '      <div style="font-size:15px; font-weight:900;">' + esc(titleText) + '</div>',
            '      <div style="font-size:10.5px; color:#94a3b8;">Applied live to sub-second parallel burst engine &amp; backtester</div>',
            '    </div>',
            '    <button type="button" id="pt-set-close" style="width:36px; height:36px; border-radius:999px; border:1px solid #334155; background:#1e293b; color:#fff; font-weight:800; cursor:pointer;">✕</button>',
            '  </div>',

            enabledRowHtml,

            '  <div style="font-size:10.5px; font-weight:800; text-transform:uppercase; letter-spacing:0.06em; color:#94a3b8; margin-bottom:6px;">Lot Size per Trade</div>',
            '  <div style="display:flex; gap:6px; margin-bottom:8px;">' + lotPresetHtml + '</div>',
            '  <div style="display:flex; align-items:center; gap:10px; margin-bottom:12px;">',
            '    <div style="flex:1; background:#090c12; border:1px solid #262e40; border-radius:12px; padding:8px 11px;">',
            '      <div style="font-size:9.5px; color:#94a3b8; font-weight:700; text-transform:uppercase;">Custom Lot</div>',
            '      <input type="number" id="pt-set-lot-input" step="0.01" min="0.01" max="50" value="' + draftLot.toFixed(2) + '" style="width:100%; background:transparent; border:none; outline:none; color:#fff; font-size:14px; font-weight:800; font-family:ui-monospace,monospace;">',
            '    </div>',
            '    <label style="flex:1.25; display:flex; align-items:center; gap:8px; background:#090c12; border:1px solid #262e40; border-radius:12px; padding:10px; cursor:pointer; min-height:54px;">',
            '      <input type="checkbox" id="pt-set-autoscale" ' + (draftAutoScale ? 'checked' : '') + ' style="width:18px; height:18px; accent-color:#FF2A3C;">',
            '      <span style="font-size:11px; font-weight:800; color:#e2e8f0; line-height:1.25;">Auto-Scale Lot for Target</span>',
            '    </label>',
            '  </div>',

            '  <div style="font-size:10.5px; font-weight:800; text-transform:uppercase; letter-spacing:0.06em; color:#94a3b8; margin-bottom:6px;">Orders per Burst (Parallel)</div>',
            '  <div style="display:flex; gap:6px; margin-bottom:12px;">' + burstHtml + '</div>',

            '  <div style="font-size:10.5px; font-weight:800; text-transform:uppercase; letter-spacing:0.06em; color:#94a3b8; margin-bottom:6px;">Tick Scan Interval</div>',
            '  <div style="display:flex; gap:6px; margin-bottom:12px;">' + scanHtml + '</div>',

            '  <div style="font-size:10.5px; font-weight:800; text-transform:uppercase; letter-spacing:0.06em; color:#94a3b8; margin-bottom:6px;">Max Open Basket Positions</div>',
            '  <div style="display:flex; gap:6px; margin-bottom:12px;">' + basketHtml + '</div>',

            '  <div style="font-size:10.5px; font-weight:800; text-transform:uppercase; letter-spacing:0.06em; color:#94a3b8; margin-bottom:6px;">Burst Cooldown (Fast Re-Entry)</div>',
            '  <div style="display:flex; gap:6px; margin-bottom:12px;">' + cooldownHtml + '</div>',

            '  <div style="font-size:10.5px; font-weight:800; text-transform:uppercase; letter-spacing:0.06em; color:#94a3b8; margin-bottom:6px;">Tick Impulse Sensitivity (M1 ATR)</div>',
            '  <div style="display:flex; gap:6px; margin-bottom:10px;">' + sensHtml + '</div>',

            '  <label style="display:flex; align-items:center; justify-content:space-between; background:#090c12; border:1px solid #262e40; border-radius:13px; padding:10px 12px; margin-bottom:12px; cursor:pointer;">',
            '    <div style="padding-right:8px;">',
            '      <div style="font-size:12px; font-weight:800; color:#fff;">Aggressive Both-Ways Scalper</div>',
            '      <div style="font-size:10px; color:#94a3b8;">Fire bursts on strong M1 tick reversals even against M5 bias</div>',
            '    </div>',
            '    <input type="checkbox" id="pt-set-aggressive" ' + (draftAggressive ? 'checked' : '') + ' style="width:20px; height:20px; accent-color:#FF2A3C; flex-shrink:0;">',
            '  </label>',

            '  <div style="font-size:10.5px; font-weight:800; text-transform:uppercase; letter-spacing:0.06em; color:#94a3b8; margin-bottom:6px;">Session Profit Target (Auto-Pause &amp; Lock)</div>',
            '  <div style="display:flex; gap:6px; margin-bottom:12px;">' + targetHtml + '</div>',

            '  <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:14px;">',
            '    <div style="background:#090c12; border:1px solid #262e40; border-radius:12px; padding:8px 11px;">',
            '      <div style="font-size:9.5px; color:#94a3b8; font-weight:700; text-transform:uppercase;">Stop-Loss Floor (Pips)</div>',
            '      <input type="number" id="pt-set-sl" min="5" max="500" step="1" value="' + draftSl + '" style="width:100%; background:transparent; border:none; outline:none; color:#fff; font-size:14px; font-weight:800; font-family:ui-monospace,monospace;">',
            '    </div>',
            '    <div style="background:#090c12; border:1px solid #262e40; border-radius:12px; padding:8px 11px;">',
            '      <div style="font-size:9.5px; color:#94a3b8; font-weight:700; text-transform:uppercase;">Take-Profit Ref (Pips)</div>',
            '      <input type="number" id="pt-set-tp" min="8" max="1000" step="1" value="' + draftTp + '" style="width:100%; background:transparent; border:none; outline:none; color:#fff; font-size:14px; font-weight:800; font-family:ui-monospace,monospace;">',
            '    </div>',
            '  </div>',

            '  <button type="button" id="pt-set-save" class="luminous-cta" style="width:100%; min-height:48px; font-size:13px;">Save Turbo Burst Settings</button>',
            '</div>'
        ].join('');

        document.body.appendChild(host);
        host.addEventListener('click', function (e) { if (e.target === host) closeSettingsSheet(); });
        document.getElementById('pt-set-close').addEventListener('click', closeSettingsSheet);

        var lotInp = document.getElementById('pt-set-lot-input');
        host.querySelectorAll('[data-lot-preset]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                draftLot = clampLot(btn.getAttribute('data-lot-preset'));
                lotInp.value = draftLot.toFixed(2);
                host.querySelectorAll('[data-lot-preset]').forEach(function (b) { b.classList.remove('active'); });
                btn.classList.add('active');
            });
        });
        host.querySelectorAll('[data-burst-val]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                draftBurst = clampBurst(btn.getAttribute('data-burst-val'));
                host.querySelectorAll('[data-burst-val]').forEach(function (b) { b.classList.remove('active'); });
                btn.classList.add('active');
            });
        });
        host.querySelectorAll('[data-scan-ms]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                draftScanMs = clampScanMs(btn.getAttribute('data-scan-ms'));
                host.querySelectorAll('[data-scan-ms]').forEach(function (b) { b.classList.remove('active'); });
                btn.classList.add('active');
            });
        });
        host.querySelectorAll('[data-max-basket]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                draftMaxBasket = clampMaxBasket(btn.getAttribute('data-max-basket'));
                host.querySelectorAll('[data-max-basket]').forEach(function (b) { b.classList.remove('active'); });
                btn.classList.add('active');
            });
        });
        host.querySelectorAll('[data-cooldown-sec]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                draftCooldownSec = clampCooldownSec(btn.getAttribute('data-cooldown-sec'));
                host.querySelectorAll('[data-cooldown-sec]').forEach(function (b) { b.classList.remove('active'); });
                btn.classList.add('active');
            });
        });
        host.querySelectorAll('[data-sens-val]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                draftSensitivity = clampSensitivity(btn.getAttribute('data-sens-val'));
                host.querySelectorAll('[data-sens-val]').forEach(function (b) { b.classList.remove('active'); });
                btn.classList.add('active');
            });
        });
        host.querySelectorAll('[data-target-val]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                draftTarget = sanitizeTarget(btn.getAttribute('data-target-val'));
                host.querySelectorAll('[data-target-val]').forEach(function (b) { b.classList.remove('active'); });
                btn.classList.add('active');
            });
        });

        document.getElementById('pt-set-save').addEventListener('click', function () {
            var finalLot = clampLot(lotInp.value);
            var finalAuto = Boolean(document.getElementById('pt-set-autoscale').checked);
            var finalAggressive = Boolean(document.getElementById('pt-set-aggressive').checked);
            var finalSl = Math.max(5, Math.round(Number(document.getElementById('pt-set-sl').value || 20)));
            var finalTp = Math.max(8, Math.round(Number(document.getElementById('pt-set-tp').value || 40)));

            var payload = {
                lotSize: finalLot,
                autoScaleLot: finalAuto,
                burstCount: draftBurst,
                tickScanIntervalMs: draftScanMs,
                maxOpenBasket: draftMaxBasket,
                burstCooldownSec: draftCooldownSec,
                tickSensitivity: draftSensitivity,
                aggressiveBothWays: finalAggressive,
                sessionProfitTarget: draftTarget,
                slPips: finalSl,
                tpPips: finalTp
            };

            if (settingsModalSymbol) {
                var enEl = document.getElementById('pt-set-enabled');
                payload.enabled = enEl ? Boolean(enEl.checked) : true;
                ScalperSettings.updateSymbol(settingsModalSymbol, payload);
            } else {
                ScalperSettings.updateGlobal(payload);
            }

            var eaLot = document.getElementById('ea-lot');
            if (eaLot) eaLot.value = finalLot.toFixed(2);
            var summaryPill = document.getElementById('pt-quotes-summary-pill');
            if (summaryPill) summaryPill.textContent = draftBurst + 'x • ' + draftScanMs + 'ms';

            closeSettingsSheet();
            renderQuotesRows();
            renderHome();
            if (typeof window.showToast === 'function') {
                window.showToast('Saved: ' + finalLot.toFixed(2) + ' lot • ' + draftBurst + 'x Parallel • ' + draftScanMs + 'ms • ' + draftCooldownSec + 's CD');
            }
        });
    }

    function closeSettingsSheet() {
        settingsModalOpen = false;
        var el = document.getElementById('pt-scalper-settings-sheet');
        if (el && el.parentNode) el.parentNode.removeChild(el);
    }

    function handleBack() {
        if (settingsModalOpen) { closeSettingsSheet(); return true; }
        if (avatarModalOpen) { closeAvatarModal(); return true; }
        if (quotesOpen) { closeQuotes(); return true; }
        return false;
    }

    ['piptrader:account-session-changed', 'piptrader:account-metrics-updated', 'piptrader:ea-state-changed', 'piptrader:broker-symbols-updated', 'piptrader:scalper-settings-changed'].forEach(function (evName) {
        window.addEventListener(evName, function () {
            renderHome();
            if (quotesOpen) renderQuotesRows();
        });
    });

    window.PipTraderHomeQuotes = {
        renderHome: renderHome,
        openQuotes: openQuotes,
        closeQuotes: closeQuotes,
        openSettingsSheet: openSettingsSheet,
        openAvatarModal: openAvatarModal,
        handleBack: handleBack
    };
    window.openQuotesView = openQuotes;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', renderHome);
    } else {
        renderHome();
    }
})();
