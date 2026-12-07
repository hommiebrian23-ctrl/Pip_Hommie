/**
 * ============================================================================
 * PIPTRADER AI — CENTRAL CONFIGURATION (appConfig.js)
 * ============================================================================
 * Active trading data & execution provider: self-hosted FastAPI MT5 Bridge
 * (`mt5Bridge`). Supports http://127.0.0.1:8000, local LAN IPs, and HTTPS
 * Cloudflare/ngrok tunnels with an optional `X-API-Key` header.
 * ============================================================================
 */
(function initPipTraderConfig() {
    'use strict';

    var BRAND_NAME = 'PipTraderAI';
    var ACTIVE_PROVIDER = 'mt5Bridge';
    var MT5_BRIDGE_DEFAULT_URL = 'http://127.0.0.1:8000';
    var STORAGE_BRIDGE_URL_KEY = 'piptrader_mt5_bridge_url';
    var STORAGE_BRIDGE_API_KEY = 'piptrader_mt5_bridge_api_key';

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

    function normalizeBaseUrl(rawUrl) {
        var trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
        if (!trimmed) return MT5_BRIDGE_DEFAULT_URL;
        if (!/^https?:\/\//i.test(trimmed)) {
            trimmed = 'http://' + trimmed;
        }
        return trimmed.replace(/\/+$/, '');
    }

    function nativeBridge() {
        return window.AndroidAiBridge || null;
    }

    function getMt5BridgeUrl() {
        try {
            var saved = localStorage.getItem(STORAGE_BRIDGE_URL_KEY);
            if (saved && isValidHttpUrl(saved)) {
                return normalizeBaseUrl(saved);
            }
        } catch (_) {}

        var bridge = nativeBridge();
        if (bridge && typeof bridge.getMt5BridgeUrl === 'function') {
            var nativeUrl = String(bridge.getMt5BridgeUrl() || '').trim();
            if (nativeUrl && isValidHttpUrl(nativeUrl)) {
                return normalizeBaseUrl(nativeUrl);
            }
        }

        return MT5_BRIDGE_DEFAULT_URL;
    }

    function setMt5BridgeUrl(url) {
        var normalized = normalizeBaseUrl(url);
        try {
            localStorage.setItem(STORAGE_BRIDGE_URL_KEY, normalized);
        } catch (_) {}
        return normalized;
    }

    function getMt5BridgeApiKey() {
        try {
            var saved = localStorage.getItem(STORAGE_BRIDGE_API_KEY);
            if (saved != null && String(saved).trim() !== '') {
                return String(saved).trim();
            }
        } catch (_) {}

        var bridge = nativeBridge();
        if (bridge && typeof bridge.getMt5BridgeApiKey === 'function') {
            var nativeKey = String(bridge.getMt5BridgeApiKey() || '').trim();
            if (nativeKey && nativeKey.indexOf('PASTE_') !== 0) {
                return nativeKey;
            }
        }
        return '';
    }

    function setMt5BridgeApiKey(key) {
        var trimmed = String(key || '').trim();
        try {
            if (trimmed) {
                localStorage.setItem(STORAGE_BRIDGE_API_KEY, trimmed);
            } else {
                localStorage.removeItem(STORAGE_BRIDGE_API_KEY);
            }
        } catch (_) {}
        return trimmed;
    }

    var config = {
        BRAND_NAME: BRAND_NAME,
        activeProvider: ACTIVE_PROVIDER,
        MT5_BRIDGE_DEFAULT_URL: MT5_BRIDGE_DEFAULT_URL,
        APP_VERSION: APP_VERSION,
        GITHUB_RELEASES_API_URL: GITHUB_RELEASES_API_URL,
        APK_DOWNLOAD_URL: APK_DOWNLOAD_URL,
        hasConfiguredApkUrl: function () {
            return isValidHttpUrl(APK_DOWNLOAD_URL);
        },
        getMt5BridgeUrl: getMt5BridgeUrl,
        setMt5BridgeUrl: setMt5BridgeUrl,
        getMt5BridgeApiKey: getMt5BridgeApiKey,
        setMt5BridgeApiKey: setMt5BridgeApiKey,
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
