package com.example

/**
 * Centralized PipTraderAI configuration sourced from BuildConfig / .env.
 * Defaults to the self-hosted FastAPI MT5 Bridge (HOMMIE_LOCAL_TRADING_API)
 * via Cloudflare Tunnel, sanitizing whitespace and trailing slashes.
 */
internal object AppConfig {
    const val ACTIVE_PROVIDER = "mt5Bridge"
    const val DEFAULT_MT5_BRIDGE_URL = "https://realtors-gary-renew-lens.trycloudflare.com"

    val apkDownloadUrl: String
        get() = BuildConfig.APK_DOWNLOAD_URL.trim()

    val hasCustomApkUrl: Boolean
        get() = apkDownloadUrl.startsWith("https://") && !apkDownloadUrl.startsWith("PASTE_")

    fun sanitizeBridgeUrl(rawUrl: String): String {
        var cleaned = rawUrl.trim()
        if (cleaned.isEmpty() || cleaned.startsWith("PASTE_")) {
            return DEFAULT_MT5_BRIDGE_URL
        }
        // Strip accidental query strings, fragments, or Swagger /docs suffixes
        val qIdx = cleaned.indexOfAny(charArrayOf('?', '#'))
        if (qIdx >= 0) {
            cleaned = cleaned.substring(0, qIdx).trim()
        }
        cleaned = cleaned.replace(Regex("/docs/?$", RegexOption.IGNORE_CASE), "")
        cleaned = cleaned.trimEnd('/')
        if (!cleaned.startsWith("http://", ignoreCase = true) &&
            !cleaned.startsWith("https://", ignoreCase = true)
        ) {
            return DEFAULT_MT5_BRIDGE_URL
        }
        return cleaned
    }

    val mt5BridgeUrl: String
        get() {
            val raw = BuildConfig.MT5_BRIDGE_URL.trim()
            if (raw.isEmpty() || raw.startsWith("PASTE_")) {
                return DEFAULT_MT5_BRIDGE_URL
            }
            val sanitized = sanitizeBridgeUrl(raw)
            // Fallback from legacy localhost/Swagger defaults so mobile builds default to Cloudflare Tunnel
            val lower = sanitized.lowercase()
            if (lower == "http://127.0.0.1:8000" || lower == "http://localhost:8000") {
                return DEFAULT_MT5_BRIDGE_URL
            }
            return sanitized
        }

    val mt5BridgeApiKey: String
        get() {
            val raw = BuildConfig.MT5_BRIDGE_API_KEY.trim()
            return if (raw.isEmpty() || raw.startsWith("PASTE_")) "" else raw
        }

    fun hasConfiguredAccessPassword(): Boolean = false

    fun verifyAccessPassword(candidate: String): Boolean = true

    fun accessPasswordFingerprint(): String = ""
}
