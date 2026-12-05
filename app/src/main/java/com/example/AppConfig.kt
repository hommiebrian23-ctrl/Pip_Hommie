package com.example

/**
 * Centralized developer configuration sourced from BuildConfig / AI Studio Secrets (.env).
 */
internal object AppConfig {
    val apkDownloadUrl: String
        get() = BuildConfig.APK_DOWNLOAD_URL.trim()

    val hasCustomApkUrl: Boolean
        get() = apkDownloadUrl.startsWith("https://") && !apkDownloadUrl.startsWith("PASTE_")

    val tickerAllBaseUrl: String
        get() = BuildConfig.TICKERALL_BASE_URL.trim().ifEmpty { "https://api.tickerall.com" }

    val tickerAllApiKey: String
        get() {
            val raw = BuildConfig.TICKERALL_API_KEY.trim()
            return if (raw.isEmpty() || raw.startsWith("PASTE_")) "" else raw
        }

    fun hasConfiguredAccessPassword(): Boolean = false

    fun verifyAccessPassword(candidate: String): Boolean = true

    fun accessPasswordFingerprint(): String = ""
}
