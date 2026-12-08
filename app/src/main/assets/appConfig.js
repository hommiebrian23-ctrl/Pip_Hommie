/**
 * ============================================================================
 * PIPTRADER AI — CENTRAL CONFIGURATION (appConfig.js)
 * ============================================================================
 * Active trading data & execution provider: MetaRPC MT5 REST API (`metaRpc`).
 * Base URL: https://metarpc-proxy.hommiebrian23.workers.dev
 * Required headers on every request: `APIKey`, `id` (Terminal ID), `Accept`.
 * ============================================================================
 */
(function initPipTraderConfig() {
    'use strict';

    var BRAND_NAME = 'PipTraderAI';
    var ACTIVE_PROVIDER = 'metaRpc';
    var METARPC_BASE_URL = 'https://metarpc-proxy.hommiebrian23.workers.dev';
    var DEFAULT_METARPC_TERMINAL_ID = 'mt5_live_c138d2813e346e8c410cf3e1d354226a';

    var STORAGE_METARPC_API_KEY = 'piptrader_metarpc_api_key';
    var STORAGE_METARPC_TERMINAL_ID = 'piptrader_metarpc_terminal_id';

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

    function getMetaRpcBaseUrl() {
        return METARPC_BASE_URL;
    }

    function getMetaRpcApiKey() {
        try {
            var saved = localStorage.getItem(STORAGE_METARPC_API_KEY);
            if (saved != null) {
                var trimmed = String(saved).trim();
                if (trimmed && trimmed !== 'YOUR_METARPC_API_KEY') {
                    return trimmed;
                }
            }
        } catch (_) {}
        return '';
    }

    function setMetaRpcApiKey(key) {
        var trimmed = String(key || '').trim();
        try {
            if (trimmed && trimmed !== 'YOUR_METARPC_API_KEY') {
                localStorage.setItem(STORAGE_METARPC_API_KEY, trimmed);
            } else {
                localStorage.removeItem(STORAGE_METARPC_API_KEY);
                trimmed = '';
            }
        } catch (_) {}
        return trimmed;
    }

    function getMetaRpcTerminalId() {
        try {
            var saved = localStorage.getItem(STORAGE_METARPC_TERMINAL_ID);
            if (saved != null && String(saved).trim() !== '') {
                return String(saved).trim();
            }
        } catch (_) {}
        return DEFAULT_METARPC_TERMINAL_ID;
    }

    function setMetaRpcTerminalId(terminalId) {
        var trimmed = String(terminalId || '').trim() || DEFAULT_METARPC_TERMINAL_ID;
        try {
            localStorage.setItem(STORAGE_METARPC_TERMINAL_ID, trimmed);
        } catch (_) {}
        return trimmed;
    }

    function getMetaRpcApiKeySource() {
        return getMetaRpcApiKey() ? 'localStorage' : 'none';
    }

    var config = {
        BRAND_NAME: BRAND_NAME,
        activeProvider: ACTIVE_PROVIDER,
        METARPC_BASE_URL: METARPC_BASE_URL,
        DEFAULT_METARPC_TERMINAL_ID: DEFAULT_METARPC_TERMINAL_ID,
        APP_VERSION: APP_VERSION,
        GITHUB_RELEASES_API_URL: GITHUB_RELEASES_API_URL,
        APK_DOWNLOAD_URL: APK_DOWNLOAD_URL,
        hasConfiguredApkUrl: function () {
            return isValidHttpUrl(APK_DOWNLOAD_URL);
        },
        getMetaRpcBaseUrl: getMetaRpcBaseUrl,
        getMetaRpcApiKey: getMetaRpcApiKey,
        setMetaRpcApiKey: setMetaRpcApiKey,
        getMetaRpcTerminalId: getMetaRpcTerminalId,
        setMetaRpcTerminalId: setMetaRpcTerminalId,
        getMetaRpcApiKeySource: getMetaRpcApiKeySource,
        // Backward-compatible aliases
        getMt5BridgeUrl: getMetaRpcBaseUrl,
        getMt5BridgeApiKey: getMetaRpcApiKey,
        setMt5BridgeApiKey: setMetaRpcApiKey,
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
