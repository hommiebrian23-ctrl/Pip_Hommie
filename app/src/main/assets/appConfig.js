/**
 * ============================================================================
 * PIPTRADER AI — CENTRAL CONFIGURATION (appConfig.js)
 * ============================================================================
 * Active trading data & execution provider: TickerAll API via Cloudflare Worker
 * proxy (`tickerAllProxy`).
 * Base URL: https://tickerall-proxy.hommiebrian23.workers.dev
 * Default Account ID: cmxfws57gaq2gtl01nofw8gk3 (editable in App Settings).
 * Authentication: Handled server-side by the Cloudflare Worker proxy
 * (no API key is stored in or sent by the frontend).
 * ============================================================================
 */
(function initPipTraderConfig() {
    'use strict';

    var BRAND_NAME = 'PipTraderAI';
    var ACTIVE_PROVIDER = 'tickerAllProxy';
    var TICKERALL_PROXY_BASE_URL = 'https://tickerall-proxy.hommiebrian23.workers.dev';
    var DEFAULT_TICKERALL_ACCOUNT_ID = 'cmxfws57gaq2gtl01nofw8gk3';
    var STORAGE_TICKERALL_ACCOUNT_ID = 'piptrader_tickerall_account_id';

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

    function getTickerAllAccountId() {
        try {
            var saved = localStorage.getItem(STORAGE_TICKERALL_ACCOUNT_ID);
            if (saved != null && String(saved).trim() !== '') {
                return String(saved).trim();
            }
        } catch (_) {}
        return DEFAULT_TICKERALL_ACCOUNT_ID;
    }

    function setTickerAllAccountId(accountId) {
        var trimmed = String(accountId || '').trim() || DEFAULT_TICKERALL_ACCOUNT_ID;
        try {
            localStorage.setItem(STORAGE_TICKERALL_ACCOUNT_ID, trimmed);
        } catch (_) {}
        return trimmed;
    }

    function clearTickerAllAccountId() {
        try {
            localStorage.removeItem(STORAGE_TICKERALL_ACCOUNT_ID);
        } catch (_) {}
    }

    function isSharedDemoAccountId(accountId) {
        return String(accountId || '').trim() === DEFAULT_TICKERALL_ACCOUNT_ID;
    }

    var config = {
        BRAND_NAME: BRAND_NAME,
        activeProvider: ACTIVE_PROVIDER,
        TICKERALL_PROXY_BASE_URL: TICKERALL_PROXY_BASE_URL,
        DEFAULT_TICKERALL_ACCOUNT_ID: DEFAULT_TICKERALL_ACCOUNT_ID,
        SHARED_DEMO_ACCOUNT_ID: DEFAULT_TICKERALL_ACCOUNT_ID,
        APP_VERSION: APP_VERSION,
        GITHUB_RELEASES_API_URL: GITHUB_RELEASES_API_URL,
        APK_DOWNLOAD_URL: APK_DOWNLOAD_URL,
        hasConfiguredApkUrl: function () {
            return isValidHttpUrl(APK_DOWNLOAD_URL);
        },
        getTickerAllBaseUrl: getTickerAllBaseUrl,
        getTickerAllAccountId: getTickerAllAccountId,
        setTickerAllAccountId: setTickerAllAccountId,
        clearTickerAllAccountId: clearTickerAllAccountId,
        isSharedDemoAccountId: isSharedDemoAccountId,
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
