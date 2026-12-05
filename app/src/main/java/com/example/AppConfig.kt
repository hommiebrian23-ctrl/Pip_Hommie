package com.example

import java.security.MessageDigest

/**
 * Centralized developer configuration sourced from BuildConfig / AI Studio Secrets (.env).
 * Keeps TickerAll API credentials and the personal access password hidden from the UI.
 */
internal object AppConfig {
    private const val PLACEHOLDER_APK = "https://github.com/hommiebrian23-ctrl/Pip_Hommie/releases/latest/download/Pip_Hommie.apk"
    private const val PLACEHOLDER_TICKERALL_KEY = "cf_api_2e2a3127c6439eb5e136546adeeae88db735bf8c03a07acc7edf317f171eb0c2"
    private const val PLACEHOLDER_PASSWORD = "200@Ayobi"

    val apkDownloadUrl: String
        get() = BuildConfig.APK_DOWNLOAD_URL.trim()

    val hasCustomApkUrl: Boolean
        get() = apkDownloadUrl.startsWith("https://") && apkDownloadUrl != PLACEHOLDER_APK

    val tickerAllBaseUrl: String
        get() = BuildConfig.TICKERALL_BASE_URL.trim().ifEmpty { "https://api.tickerall.com" }

    val tickerAllApiKey: String
        get() {
            val raw = BuildConfig.TICKERALL_API_KEY.trim()
            return if (raw.isEmpty() || raw == PLACEHOLDER_TICKERALL_KEY || raw.startsWith("PASTE_")) "" else raw
        }

    private val appAccessPassword: String
        get() {
            val raw = BuildConfig.APP_ACCESS_PASSWORD.trim()
            return if (raw.isEmpty() || raw == PLACEHOLDER_PASSWORD) "" else raw
        }

    fun hasConfiguredAccessPassword(): Boolean = appAccessPassword.isNotEmpty()

    fun verifyAccessPassword(candidate: String): Boolean {
        val expected = appAccessPassword
        if (expected.isEmpty()) return false
        return MessageDigest.isEqual(
            expected.toByteArray(Charsets.UTF_8),
            candidate.toByteArray(Charsets.UTF_8)
        )
    }

    fun accessPasswordFingerprint(): String {
        val expected = appAccessPassword
        if (expected.isEmpty()) return ""
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(("piptrader_unlock::" + expected).toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }.take(24)
    }
}
