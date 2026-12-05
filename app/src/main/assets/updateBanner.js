/**
 * ============================================================================
 * PIPTRADER AI — OTA UPDATE BANNER & NATIVE APK UPDATE CHECKER (updateBanner.js)
 * ============================================================================
 * Isolated module (Shadow DOM top bar + Settings button injection) so the
 * existing trading app dashboard, themes, MT5 login, backtest tab, and robot
 * engine remain 100% untouched.
 *
 * 1. Listens for a new Service Worker (`updatefound` / `waiting`) AND checks
 *    for an `APP_VERSION` mismatch against live `appConfig.js`.
 * 2. Shows a non-intrusive top bar: "New update available" + "Update Now"
 *    which triggers `SKIP_WAITING` and reloads in place.
 * 3. Adds a compact "Check for App Update" button inside the Settings modal
 *    that checks GitHub Releases and only prompts for `APK_DOWNLOAD_URL` when
 *    a newer native Android release tag exists.
 * ============================================================================
 */
(function initOtaUpdateManager() {
    'use strict';

    var cfg = window.PipTraderConfig || {};
    var currentVersion = String(cfg.APP_VERSION || '1.0.0').trim();
    var releasesApiUrl = String(
        cfg.GITHUB_RELEASES_API_URL ||
        'https://api.github.com/repos/hommiebrian23-ctrl/Pip_Hommie/releases/latest'
    ).trim();

    var waitingWorker = null;
    var reloading = false;
    var bannerHost = null;
    var bannerShadow = null;
    var bannerVisible = false;

    function normalizeVersion(raw) {
        return String(raw || '').trim().replace(/^v/i, '').split('-')[0].trim();
    }

    function compareSemver(a, b) {
        var pa = normalizeVersion(a).split('.').map(function (n) { return parseInt(n, 10) || 0; });
        var pb = normalizeVersion(b).split('.').map(function (n) { return parseInt(n, 10) || 0; });
        var len = Math.max(pa.length, pb.length, 3);
        for (var i = 0; i < len; i++) {
            var va = pa[i] || 0;
            var vb = pb[i] || 0;
            if (va > vb) return 1;
            if (va < vb) return -1;
        }
        return 0;
    }

    function isNativeApk() {
        return Boolean(
            window.__PIPTRADER_NATIVE_APK__ === true ||
            (window.AndroidAiBridge && typeof window.AndroidAiBridge.isNativeApk === 'function' && window.AndroidAiBridge.isNativeApk() === true)
        );
    }

    function openDownloadUrl(url) {
        if (!url) return;
        if (window.AndroidAiBridge && typeof window.AndroidAiBridge.openExternalUrl === 'function') {
            window.AndroidAiBridge.openExternalUrl(url);
            return;
        }
        window.open(url, '_blank', 'noopener,noreferrer');
    }

    // =========================================================================
    // 1. ISOLATED TOP UPDATE BANNER (SHADOW DOM)
    // =========================================================================
    function ensureBannerDom() {
        if (bannerHost) return;
        bannerHost = document.createElement('div');
        bannerHost.id = 'pt-update-banner-host';
        bannerHost.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9998;display:none;pointer-events:none;';
        bannerShadow = bannerHost.attachShadow({ mode: 'open' });

        bannerShadow.innerHTML = [
            '<style>',
            '  *, *::before, *::after { box-sizing: border-box; }',
            '  .ub-wrap {',
            '    pointer-events: auto;',
            '    margin: 10px auto 0; max-width: 560px; width: calc(100% - 20px);',
            '    display: flex; align-items: center; justify-content: space-between; gap: 10px;',
            '    padding: 9px 12px; border-radius: 14px;',
            '    background: rgba(15, 23, 42, 0.96);',
            '    border: 1px solid rgba(0, 229, 255, 0.45);',
            '    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);',
            '    font-family: Inter, system-ui, -apple-system, sans-serif;',
            '    color: #f8fafc;',
            '  }',
            '  .ub-left { display: flex; align-items: center; gap: 8px; min-width: 0; }',
            '  .ub-dot {',
            '    width: 8px; height: 8px; border-radius: 999px; flex-shrink: 0;',
            '    background: #00e5ff; box-shadow: 0 0 10px rgba(0, 229, 255, 0.85);',
            '  }',
            '  .ub-text { font-size: 12.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
            '  .ub-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }',
            '  .ub-btn {',
            '    background: linear-gradient(90deg, #00e5ff, #00ff88);',
            '    color: #041019; border: none; border-radius: 9px;',
            '    padding: 7px 12px; font-size: 12px; font-weight: 800; cursor: pointer;',
            '    min-height: 32px;',
            '  }',
            '  .ub-btn:disabled { opacity: 0.7; cursor: default; }',
            '  .ub-close {',
            '    background: transparent; border: 1px solid rgba(148, 163, 184, 0.3);',
            '    color: #94a3b8; border-radius: 8px; width: 30px; height: 30px;',
            '    font-size: 14px; line-height: 1; cursor: pointer;',
            '  }',
            '</style>',
            '<div class="ub-wrap" role="status" aria-live="polite">',
            '  <div class="ub-left">',
            '    <span class="ub-dot"></span>',
            '    <span id="ub-label" class="ub-text">New update available</span>',
            '  </div>',
            '  <div class="ub-actions">',
            '    <button type="button" id="ub-apply-btn" class="ub-btn">Update Now</button>',
            '    <button type="button" id="ub-dismiss-btn" class="ub-close" aria-label="Dismiss update banner">\u00d7</button>',
            '  </div>',
            '</div>'
        ].join('\n');

        bannerShadow.getElementById('ub-apply-btn').addEventListener('click', applyUpdateNow);
        bannerShadow.getElementById('ub-dismiss-btn').addEventListener('click', function () {
            bannerVisible = false;
            bannerHost.style.display = 'none';
        });

        document.body.appendChild(bannerHost);
    }

    function showUpdateBanner(remoteVersion) {
        ensureBannerDom();
        var label = bannerShadow.getElementById('ub-label');
        label.textContent = remoteVersion
            ? 'New update available (v' + normalizeVersion(remoteVersion) + ')'
            : 'New update available';
        bannerVisible = true;
        bannerHost.style.display = 'block';
    }

    function triggerHardReload() {
        if (reloading) return;
        reloading = true;
        window.location.reload();
    }

    function applyUpdateNow() {
        var applyBtn = bannerShadow && bannerShadow.getElementById('ub-apply-btn');
        if (applyBtn) {
            applyBtn.disabled = true;
            applyBtn.textContent = 'Updating...';
        }

        if (waitingWorker) {
            try {
                waitingWorker.postMessage({ type: 'SKIP_WAITING' });
            } catch (_) {}
            // Reload automatically once new SW takes control, with safety timeout
            setTimeout(triggerHardReload, 1500);
            return;
        }

        if (window.caches && typeof window.caches.keys === 'function') {
            window.caches.keys()
                .then(function (keys) {
                    return Promise.all(keys.map(function (k) { return window.caches.delete(k); }));
                })
                .catch(function () {})
                .finally(triggerHardReload);
        } else {
            triggerHardReload();
        }
    }

    // =========================================================================
    // 2. SERVICE WORKER UPDATE LISTENER (PC PWA & WEB)
    // =========================================================================
    function watchServiceWorkerRegistration(reg) {
        if (!reg) return;
        if (reg.waiting && navigator.serviceWorker.controller) {
            waitingWorker = reg.waiting;
            showUpdateBanner('');
        }
        reg.addEventListener('updatefound', function () {
            var installing = reg.installing;
            if (!installing) return;
            installing.addEventListener('statechange', function () {
                if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                    waitingWorker = installing;
                    showUpdateBanner('');
                }
            });
        });
    }

    if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost')) {
        navigator.serviceWorker.addEventListener('controllerchange', function () {
            if (bannerVisible) {
                triggerHardReload();
            }
        });

        window.addEventListener('load', function () {
            navigator.serviceWorker.register('./sw.js')
                .then(function (reg) {
                    watchServiceWorkerRegistration(reg);
                    document.addEventListener('visibilitychange', function () {
                        if (document.visibilityState === 'visible') {
                            reg.update().catch(function () {});
                        }
                    });
                    setInterval(function () {
                        reg.update().catch(function () {});
                    }, 5 * 60 * 1000);
                })
                .catch(function () {});
        });
    }

    // =========================================================================
    // 3. APP_VERSION MISMATCH CHECK (WORKS IN BOTH PC PWA & ANDROID WEBVIEW)
    // =========================================================================
    function checkRemoteConfigVersion() {
        var host = (window.location && window.location.hostname) || '';
        if (!host || host === 'piptrader.local') return;
        if (window.location.protocol !== 'https:' && host !== 'localhost') return;

        fetch('./appConfig.js?ota_ts=' + Date.now(), { cache: 'no-store' })
            .then(function (res) { return res.ok ? res.text() : ''; })
            .then(function (src) {
                if (!src) return;
                var match = src.match(/APP_VERSION\s*=\s*['"]([^'"]+)['"]/);
                if (!match || !match[1]) return;
                var remoteVer = match[1].trim();
                if (remoteVer && remoteVer !== currentVersion) {
                    showUpdateBanner(remoteVer);
                }
            })
            .catch(function () {});
    }

    window.addEventListener('load', function () {
        setTimeout(checkRemoteConfigVersion, 2500);
    });
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') {
            checkRemoteConfigVersion();
        }
    });

    // =========================================================================
    // 4. OPTIONAL NATIVE APK UPDATE CHECKER IN SETTINGS MODAL
    // =========================================================================
    function fetchLatestGithubRelease() {
        return fetch(releasesApiUrl, {
            headers: { 'Accept': 'application/vnd.github+json' },
            cache: 'no-store'
        }).then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.json();
        });
    }

    function injectSettingsUpdateChecker() {
        var supportDialog = document.querySelector('#support-modal .support-dialog');
        if (!supportDialog || document.getElementById('pt-check-app-update-wrap')) return;

        var wrap = document.createElement('div');
        wrap.id = 'pt-check-app-update-wrap';
        wrap.style.cssText = 'margin-bottom:10px;text-align:center;';

        var checkBtn = document.createElement('button');
        checkBtn.id = 'pt-check-app-update-btn';
        checkBtn.type = 'button';
        checkBtn.className = 'slate-btn';
        checkBtn.style.cssText = 'width:100%;padding:10px;font-size:12px;border:1px solid rgba(0,229,255,0.35);color:#00e5ff;';
        checkBtn.textContent = 'Check for App Update (v' + normalizeVersion(currentVersion) + ')';

        var statusEl = document.createElement('div');
        statusEl.id = 'pt-update-check-status';
        statusEl.style.cssText = 'display:none;margin-top:8px;font-size:11.5px;line-height:1.45;padding:8px 10px;border-radius:10px;background:rgba(15,23,42,0.75);border:1px solid rgba(148,163,184,0.22);color:#cbd5e1;';

        var downloadBtn = document.createElement('button');
        downloadBtn.id = 'pt-download-apk-update-btn';
        downloadBtn.type = 'button';
        downloadBtn.className = 'luminous-cta';
        downloadBtn.style.cssText = 'display:none;width:100%;margin-top:8px;padding:10px;font-size:12px;';
        downloadBtn.textContent = 'Download Newer Android APK';
        downloadBtn.addEventListener('click', function () {
            openDownloadUrl(cfg.APK_DOWNLOAD_URL);
        });

        checkBtn.addEventListener('click', function () {
            checkBtn.disabled = true;
            checkBtn.textContent = 'Checking for updates...';
            statusEl.style.display = 'none';
            downloadBtn.style.display = 'none';

            // Also trigger web/PWA OTA check in background
            checkRemoteConfigVersion();

            fetchLatestGithubRelease()
                .then(function (rel) {
                    var latestTag = String((rel && rel.tag_name) || '').trim();
                    if (!latestTag) {
                        statusEl.textContent = 'Up to date (v' + normalizeVersion(currentVersion) + ').';
                        statusEl.style.color = '#4ade80';
                        statusEl.style.display = 'block';
                        return;
                    }
                    if (compareSemver(latestTag, currentVersion) > 0) {
                        statusEl.textContent = 'New native Android release available: ' + latestTag + ' (current v' + normalizeVersion(currentVersion) + ').';
                        statusEl.style.color = '#00e5ff';
                        statusEl.style.display = 'block';
                        if (cfg.hasConfiguredApkUrl && cfg.hasConfiguredApkUrl()) {
                            downloadBtn.textContent = 'Download APK (' + latestTag + ')';
                            downloadBtn.style.display = 'block';
                        }
                    } else {
                        statusEl.textContent = 'You are on the latest version (v' + normalizeVersion(currentVersion) + ').';
                        statusEl.style.color = '#4ade80';
                        statusEl.style.display = 'block';
                    }
                })
                .catch(function (err) {
                    var msg = (err && err.message) ? err.message : 'Unable to reach GitHub Releases.';
                    statusEl.textContent = 'Update check failed: ' + msg;
                    statusEl.style.color = '#fca5a5';
                    statusEl.style.display = 'block';
                })
                .finally(function () {
                    checkBtn.disabled = false;
                    checkBtn.textContent = 'Check for App Update (v' + normalizeVersion(currentVersion) + ')';
                });
        });

        wrap.appendChild(checkBtn);
        wrap.appendChild(statusEl);
        wrap.appendChild(downloadBtn);

        var closeSupportBtn = supportDialog.querySelector('button.slate-btn');
        if (closeSupportBtn) {
            supportDialog.insertBefore(wrap, closeSupportBtn);
        } else {
            supportDialog.appendChild(wrap);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', injectSettingsUpdateChecker);
    } else {
        injectSettingsUpdateChecker();
    }
})();
