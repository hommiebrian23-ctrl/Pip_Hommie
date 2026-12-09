/**
 * ============================================================================
 * PIPTRADER AI — CENTRAL CONFIGURATION (appConfig.js)
 * ============================================================================
 * Active trading data & execution provider: TickerAll API via Cloudflare Worker
 * proxy (`tickerAllProxy`).
 * Base URL: https://tickerall-proxy.hommiebrian23.workers.dev
 * Multi-User Privacy: No shared account ID is auto-logged in on startup. Each
 * user signs in with their own Broker Server, MT5 Login ID, and Password via
 * POST /v1/sessions. Only accountId, server, maskedLogin, and platform are
 * persisted in localStorage (passwords are NEVER stored).
 * ============================================================================
 */
(function initPipTraderConfig() {
    'use strict';

    var BRAND_NAME = 'PipTraderAI';
    var ACTIVE_PROVIDER = 'tickerAllProxy';
    var TICKERALL_PROXY_BASE_URL = 'https://tickerall-proxy.hommiebrian23.workers.dev';
    var SHARED_DEMO_ACCOUNT_ID = 'cmxfws57gaq2gtl01nofw8gk3';
    var STORAGE_TICKERALL_ACCOUNT_ID = 'piptrader_tickerall_account_id';
    var STORAGE_TICKERALL_SESSION = 'piptrader_tickerall_session';
    var STORAGE_EA_RUNNING = 'piptrader_ea_running';

    // GitHub Releases APK download link (preserved):
    var APK_DOWNLOAD_URL = 'https://github.com/hommiebrian23-ctrl/Pip_Hommie/releases/latest/download/Pip_Hommie.apk';

    // App version used for OTA update checks and GitHub Releases comparison:
    var APP_VERSION = '1.0.0';
    var GITHUB_RELEASES_API_URL = 'https://api.github.com/repos/hommiebrian23-ctrl/Pip_Hommie/releases/latest';

    function isValidHttpUrl(url) {
        if (!url || typeof url !== 'string') return false;
        var trimmed = url.trim();
        if (!trimmed || trimmed.indexOf('PASTE_') === 0) return false;
        try {
            var parsed = new URL(trimmed);
            return parsed.protocol === 'https:' || parsed.protocol === 'http:';
        } catch (_) {
            return false;
        }
    }

    function getTickerAllBaseUrl() {
        return TICKERALL_PROXY_BASE_URL;
    }

    function getGeminiProxyUrl() {
        return TICKERALL_PROXY_BASE_URL + '/gemini';
    }

    function maskLoginId(loginId) {
        var s = String(loginId || '').trim();
        if (!s) return '';
        if (s.indexOf('****') === 0) return s;
        return '****' + (s.length >= 4 ? s.slice(-4) : s);
    }

    function getSavedSession() {
        try {
            var raw = localStorage.getItem(STORAGE_TICKERALL_SESSION);
            if (raw) {
                var parsed = JSON.parse(raw);
                if (parsed && parsed.accountId && String(parsed.accountId).trim()) {
                    return {
                        accountId: String(parsed.accountId).trim(),
                        server: String(parsed.server || '').trim(),
                        maskedLogin: maskLoginId(parsed.maskedLogin || parsed.login || ''),
                        platform: String(parsed.platform || 'MT5').trim().toUpperCase(),
                        isDemoPreset: Boolean(parsed.isDemoPreset)
                    };
                }
            }
        } catch (_) {}

        try {
            var legacyId = localStorage.getItem(STORAGE_TICKERALL_ACCOUNT_ID);
            if (legacyId && String(legacyId).trim()) {
                var cleanLegacy = String(legacyId).trim();
                return {
                    accountId: cleanLegacy,
                    server: cleanLegacy === SHARED_DEMO_ACCOUNT_ID ? 'JustMarkets-Demo' : '',
                    maskedLogin: cleanLegacy === SHARED_DEMO_ACCOUNT_ID ? '****6868' : maskLoginId(cleanLegacy),
                    platform: 'MT5',
                    isDemoPreset: cleanLegacy === SHARED_DEMO_ACCOUNT_ID
                };
            }
        } catch (_) {}

        return null;
    }

    function saveSession(sessionObj) {
        if (!sessionObj || !sessionObj.accountId || !String(sessionObj.accountId).trim()) {
            return null;
        }
        // SECURITY: Never store user password in localStorage
        var clean = {
            accountId: String(sessionObj.accountId).trim(),
            server: String(sessionObj.server || '').trim(),
            maskedLogin: maskLoginId(sessionObj.maskedLogin || sessionObj.login || sessionObj.accountId),
            platform: String(sessionObj.platform || 'MT5').trim().toUpperCase(),
            isDemoPreset: Boolean(sessionObj.isDemoPreset || String(sessionObj.accountId).trim() === SHARED_DEMO_ACCOUNT_ID)
        };
        try {
            localStorage.setItem(STORAGE_TICKERALL_ACCOUNT_ID, clean.accountId);
            localStorage.setItem(STORAGE_TICKERALL_SESSION, JSON.stringify(clean));
        } catch (_) {}
        return clean;
    }

    function getTickerAllAccountId() {
        var session = getSavedSession();
        return session ? session.accountId : '';
    }

    function setTickerAllAccountId(accountId) {
        var trimmed = String(accountId || '').trim();
        if (!trimmed) return '';
        var existing = getSavedSession() || {};
        saveSession({
            accountId: trimmed,
            server: existing.accountId === trimmed ? existing.server : (trimmed === SHARED_DEMO_ACCOUNT_ID ? 'JustMarkets-Demo' : ''),
            maskedLogin: existing.accountId === trimmed ? existing.maskedLogin : (trimmed === SHARED_DEMO_ACCOUNT_ID ? '****6868' : maskLoginId(trimmed)),
            platform: existing.platform || 'MT5',
            isDemoPreset: trimmed === SHARED_DEMO_ACCOUNT_ID
        });
        return trimmed;
    }

    function clearTickerAllAccountId() {
        try {
            localStorage.removeItem(STORAGE_TICKERALL_ACCOUNT_ID);
            localStorage.removeItem(STORAGE_TICKERALL_SESSION);
            localStorage.removeItem(STORAGE_EA_RUNNING);
        } catch (_) {}
    }

    function isSharedDemoAccountId(accountId) {
        return String(accountId || '').trim() === SHARED_DEMO_ACCOUNT_ID;
    }

    function getPersistedEaRunning() {
        try {
            return localStorage.getItem(STORAGE_EA_RUNNING) === 'true';
        } catch (_) {
            return false;
        }
    }

    function setPersistedEaRunning(isRunning) {
        try {
            if (isRunning) {
                localStorage.setItem(STORAGE_EA_RUNNING, 'true');
            } else {
                localStorage.removeItem(STORAGE_EA_RUNNING);
            }
        } catch (_) {}
    }

    var config = {
        BRAND_NAME: BRAND_NAME,
        activeProvider: ACTIVE_PROVIDER,
        TICKERALL_PROXY_BASE_URL: TICKERALL_PROXY_BASE_URL,
        DEFAULT_TICKERALL_ACCOUNT_ID: SHARED_DEMO_ACCOUNT_ID,
        SHARED_DEMO_ACCOUNT_ID: SHARED_DEMO_ACCOUNT_ID,
        APP_VERSION: APP_VERSION,
        GITHUB_RELEASES_API_URL: GITHUB_RELEASES_API_URL,
        APK_DOWNLOAD_URL: APK_DOWNLOAD_URL,
        hasConfiguredApkUrl: function () {
            return isValidHttpUrl(APK_DOWNLOAD_URL);
        },
        getTickerAllBaseUrl: getTickerAllBaseUrl,
        getGeminiProxyUrl: getGeminiProxyUrl,
        getSavedSession: getSavedSession,
        saveSession: saveSession,
        getTickerAllAccountId: getTickerAllAccountId,
        setTickerAllAccountId: setTickerAllAccountId,
        clearTickerAllAccountId: clearTickerAllAccountId,
        isSharedDemoAccountId: isSharedDemoAccountId,
        maskLoginId: maskLoginId,
        getPersistedEaRunning: getPersistedEaRunning,
        setPersistedEaRunning: setPersistedEaRunning,
        hasConfiguredAccessPassword: function () { return false; },
        verifyAccessPassword: function () { return true; },
        getAccessPasswordFingerprint: function () { return Promise.resolve(''); }
    };

    Object.defineProperty(window, 'PipTraderConfig', {
        value: Object.freeze(config),
        writable: false,
        configurable: false
    });
})();
