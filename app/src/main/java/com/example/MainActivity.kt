package com.example

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color as ComposeColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.lifecycleScope
import com.example.ui.theme.PipTraderTheme
import com.example.ui.theme.VoidNavy
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.launch
import java.io.ByteArrayOutputStream
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject

private const val WEB_TAG = "PipTraderWebHost"
private const val LIVE_OTA_APP_URL = "https://hommiebrian23-ctrl.github.io/Pip_Hommie/?app=true"
private const val LIVE_OTA_HOST = "hommiebrian23-ctrl.github.io"
private const val LOCAL_FALLBACK_HOST = "piptrader.local"
private const val MAX_HTTP_RESPONSE_BYTES = 2 * 1024 * 1024
private val ALLOWED_HTTP_METHODS = setOf("GET", "POST", "PUT", "DELETE", "PATCH")
private val LightCanvas = ComposeColor(0xFFF4F6FB)

class MainActivity : ComponentActivity() {

    private val aiRepository = AiBridgeRepository()
    private var pendingFileCallback: ValueCallback<Array<Uri>>? = null
    private var webViewRef: WebView? = null
    private var isLightTheme by mutableStateOf(false)

    private val photoPickerLauncher = registerForActivityResult(
        ActivityResultContracts.PickVisualMedia()
    ) { uri ->
        val callback = pendingFileCallback
        pendingFileCallback = null
        callback?.onReceiveValue(if (uri != null) arrayOf(uri) else emptyArray())
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // STEP 1: Configure Firebase App Check with launch intent before UI or AI calls.
        configureAppCheck(this, intent)

        // STEP 2: Full-bleed dark edge-to-edge system bars by default.
        applySystemBars(light = false)

        val bundledHtml = assets.open("index.html").bufferedReader().use { it.readText() }

        setContent {
            PipTraderTheme {
                PipTraderWebHostScreen(
                    htmlContent = bundledHtml,
                    isLightTheme = isLightTheme,
                    onWebViewReady = { webViewRef = it },
                    onShowPhotoPicker = { callback ->
                        pendingFileCallback?.onReceiveValue(null)
                        pendingFileCallback = callback
                        photoPickerLauncher.launch(
                            PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                        )
                    },
                    jsBridge = remember { AndroidAiJsBridge() },
                    onBackPress = { handleBackNavigation() }
                )
            }
        }
    }

    private fun applySystemBars(light: Boolean) {
        if (light) {
            enableEdgeToEdge(
                statusBarStyle = SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT),
                navigationBarStyle = SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
            )
        } else {
            enableEdgeToEdge(
                statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
                navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT)
            )
        }
    }

    private fun handleBackNavigation() {
        val webView = webViewRef
        if (webView == null) {
            finish()
            return
        }
        webView.evaluateJavascript("window.handleAndroidBack ? window.handleAndroidBack() : 'exit'") { result ->
            if (result != "\"handled\"") {
                finish()
            }
        }
    }

    private fun dispatchAiResultToJs(requestId: String, ok: Boolean, payload: String) {
        val safeId = JSONObject.quote(requestId)
        val safePayload = JSONObject.quote(payload)
        runOnUiThread {
            webViewRef?.evaluateJavascript(
                "window.__onAndroidAiResult($safeId, $ok, $safePayload);",
                null
            )
        }
    }

    private fun dispatchHttpResultToJs(
        requestId: String,
        status: Int,
        headersJson: String,
        bodyText: String,
        errorMsg: String
    ) {
        val safeId = JSONObject.quote(requestId)
        val safeHeaders = JSONObject.quote(headersJson)
        val safeBody = JSONObject.quote(bodyText)
        val safeError = JSONObject.quote(errorMsg)
        runOnUiThread {
            webViewRef?.evaluateJavascript(
                "window.__onAndroidHttpResult && window.__onAndroidHttpResult($safeId, $status, $safeHeaders, $safeBody, $safeError);",
                null
            )
        }
    }

    private fun isBlockedHostAddress(address: InetAddress): Boolean {
        if (address.isAnyLocalAddress ||
            address.isLoopbackAddress ||
            address.isLinkLocalAddress ||
            address.isSiteLocalAddress ||
            address.isMulticastAddress
        ) {
            return true
        }
        val bytes = address.address
        if (address is Inet4Address && bytes.size == 4) {
            val b0 = bytes[0].toInt() and 0xFF
            val b1 = bytes[1].toInt() and 0xFF
            // Block 0.0.0.0/8, CGNAT 100.64.0.0/10, and reserved 240.0.0.0/4
            if (b0 == 0 || (b0 == 100 && b1 in 64..127) || b0 >= 240) {
                return true
            }
        } else if (address is Inet6Address && bytes.size == 16) {
            val b0 = bytes[0].toInt() and 0xFF
            // Block Unique Local Addresses fc00::/7
            if ((b0 and 0xFE) == 0xFC) {
                return true
            }
        }
        return false
    }

    private fun readBoundedBytes(stream: java.io.InputStream): String {
        val buffer = ByteArray(8192)
        val out = ByteArrayOutputStream()
        var total = 0
        stream.use { input ->
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                total += read
                if (total > MAX_HTTP_RESPONSE_BYTES) {
                    throw IllegalStateException("Broker API response exceeded 2MB safety limit.")
                }
                out.write(buffer, 0, read)
            }
        }
        return out.toString(Charsets.UTF_8.name())
    }

    inner class AndroidAiJsBridge {
        @JavascriptInterface
        fun isNativeApk(): Boolean = true

        @JavascriptInterface
        fun getTickerAllBaseUrl(): String = AppConfig.tickerAllBaseUrl

        @JavascriptInterface
        fun getTickerAllApiKey(): String = AppConfig.tickerAllApiKey

        @JavascriptInterface
        fun hasAppAccessPassword(): Boolean = AppConfig.hasConfiguredAccessPassword()

        @JavascriptInterface
        fun verifyAppAccessPassword(candidate: String): Boolean = AppConfig.verifyAccessPassword(candidate)

        @JavascriptInterface
        fun getAppAccessPasswordFingerprint(): String = AppConfig.accessPasswordFingerprint()

        @JavascriptInterface
        fun openExternalUrl(rawUrl: String) {
            val trimmed = rawUrl.trim()
            if (!trimmed.startsWith("https://")) return
            val parsed = runCatching { Uri.parse(trimmed) }.getOrNull() ?: return
            val host = parsed.host.orEmpty().lowercase()
            if (host != "github.com" && host != "objects.githubusercontent.com" && host != LIVE_OTA_HOST) {
                return
            }
            runOnUiThread {
                runCatching {
                    startActivity(Intent(Intent.ACTION_VIEW, parsed))
                }.onFailure {
                    Log.w(WEB_TAG, "Failed to open external URL: ${it.javaClass.simpleName}")
                }
            }
        }

        @JavascriptInterface
        fun setThemeMode(light: Boolean) {
            runOnUiThread {
                isLightTheme = light
                applySystemBars(light)
                webViewRef?.setBackgroundColor(
                    Color.parseColor(if (light) "#F4F6FB" else "#0A0D14")
                )
            }
        }

        @JavascriptInterface
        fun httpRequest(
            requestId: String,
            method: String,
            url: String,
            headersJson: String,
            body: String
        ) {
            lifecycleScope.launch(Dispatchers.IO) {
                var conn: HttpsURLConnection? = null
                try {
                    val cleanMethod = method.trim().uppercase()
                    if (cleanMethod !in ALLOWED_HTTP_METHODS) {
                        throw IllegalArgumentException("Unsupported HTTP method.")
                    }
                    val parsedUrl = URL(url.trim())
                    if (!parsedUrl.protocol.equals("https", ignoreCase = true)) {
                        throw IllegalArgumentException("Only HTTPS broker endpoints are permitted.")
                    }
                    val host = parsedUrl.host.orEmpty().trim()
                    if (host.isEmpty() || host.equals("localhost", ignoreCase = true)) {
                        throw IllegalArgumentException("Invalid or private broker host.")
                    }
                    val resolved = InetAddress.getAllByName(host)
                    if (resolved.isEmpty() || resolved.any { isBlockedHostAddress(it) }) {
                        throw SecurityException("Connections to private or local network hosts are blocked.")
                    }

                    conn = (parsedUrl.openConnection() as HttpsURLConnection).apply {
                        requestMethod = cleanMethod
                        connectTimeout = 15_000
                        readTimeout = 15_000
                        instanceFollowRedirects = false
                        doInput = true
                        setRequestProperty("Accept", "application/json")
                    }

                    if (headersJson.isNotBlank()) {
                        val hdrObj = JSONObject(headersJson)
                        val keys = hdrObj.keys()
                        while (keys.hasNext()) {
                            val key = keys.next()
                            val value = hdrObj.optString(key, "")
                            if (key.isNotBlank() && value.isNotEmpty() && !key.contains("\r") && !key.contains("\n") && !value.contains("\r") && !value.contains("\n")) {
                                conn.setRequestProperty(key, value)
                            }
                        }
                    }

                    if (body.isNotEmpty() && cleanMethod != "GET") {
                        conn.doOutput = true
                        val payloadBytes = body.toByteArray(Charsets.UTF_8)
                        conn.outputStream.use { os -> os.write(payloadBytes) }
                    }

                    val status = conn.responseCode
                    val responseStream = if (status in 200..399) conn.inputStream else (conn.errorStream ?: conn.inputStream)
                    val responseText = if (responseStream != null) readBoundedBytes(responseStream) else ""

                    val responseHeaders = JSONObject()
                    conn.headerFields?.forEach { (k, values) ->
                        if (k != null && !values.isNullOrEmpty()) {
                            responseHeaders.put(k.lowercase(), values.joinToString(", "))
                        }
                    }

                    dispatchHttpResultToJs(requestId, status, responseHeaders.toString(), responseText, "")
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    // Never log request headers or body (may contain API tokens/passwords)
                    Log.w(WEB_TAG, "Broker HTTPS request failed: ${e.javaClass.simpleName}")
                    dispatchHttpResultToJs(
                        requestId,
                        0,
                        "{}",
                        "",
                        e.localizedMessage ?: "Broker network request failed."
                    )
                } finally {
                    conn?.disconnect()
                }
            }
        }

        @JavascriptInterface
        fun requestChartAnalysis(requestId: String, pair: String, timeframe: String, imageBase64: String) {
            lifecycleScope.launch(Dispatchers.IO) {
                try {
                    val text = aiRepository.analyzeChart(pair, timeframe, imageBase64)
                    dispatchAiResultToJs(requestId, true, text)
                } catch (e: TimeoutCancellationException) {
                    Log.e(WEB_TAG, "Chart analysis timed out", e)
                    dispatchAiResultToJs(requestId, false, "Analysis timed out. Please try again.")
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Log.e(WEB_TAG, "Chart analysis failed", e)
                    dispatchAiResultToJs(requestId, false, e.localizedMessage ?: "AI analysis error.")
                }
            }
        }

        @JavascriptInterface
        fun requestCopilotChat(requestId: String, message: String) {
            lifecycleScope.launch(Dispatchers.IO) {
                try {
                    val text = aiRepository.sendCopilotMessage(message)
                    dispatchAiResultToJs(requestId, true, text)
                } catch (e: TimeoutCancellationException) {
                    Log.e(WEB_TAG, "Copilot chat timed out", e)
                    dispatchAiResultToJs(requestId, false, "Copilot timed out. Please try again.")
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Log.e(WEB_TAG, "Copilot chat failed", e)
                    dispatchAiResultToJs(requestId, false, e.localizedMessage ?: "Error connecting to assistant.")
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        webViewRef?.onResume()
    }

    override fun onPause() {
        webViewRef?.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        pendingFileCallback?.onReceiveValue(null)
        pendingFileCallback = null
        webViewRef?.destroy()
        webViewRef = null
        super.onDestroy()
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun PipTraderWebHostScreen(
    htmlContent: String,
    isLightTheme: Boolean,
    onWebViewReady: (WebView) -> Unit,
    onShowPhotoPicker: (ValueCallback<Array<Uri>>) -> Unit,
    jsBridge: MainActivity.AndroidAiJsBridge,
    onBackPress: () -> Unit
) {
    val context = LocalContext.current

    BackHandler(enabled = true) {
        onBackPress()
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(if (isLightTheme) LightCanvas else VoidNavy)
            .systemBarsPadding()
            .imePadding()
    ) {
        val webView = remember {
            WebView(context).apply {
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
                setBackgroundColor(Color.parseColor("#0A0D14"))
                @Suppress("DEPRECATION")
                settings.apply {
                    javaScriptEnabled = true
                    cacheMode = WebSettings.LOAD_DEFAULT
                    domStorageEnabled = true
                    databaseEnabled = true
                    allowFileAccess = false
                    allowContentAccess = true
                    mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    useWideViewPort = true
                    loadWithOverviewMode = true
                }
                addJavascriptInterface(jsBridge, "AndroidAiBridge")
                var fellBackToOffline = false
                webViewClient = object : WebViewClient() {
                    override fun shouldInterceptRequest(
                        view: WebView?,
                        request: WebResourceRequest?
                    ): WebResourceResponse? {
                        val url = request?.url ?: return null
                        if (url.host != LOCAL_FALLBACK_HOST) return null
                        val assetName = when (url.path) {
                            "/appConfig.js" -> "appConfig.js"
                            "/brokerAdapter.js" -> "brokerAdapter.js"
                            "/apiVaultManager.js" -> "apiVaultManager.js"
                            "/backtestEngine.js" -> "backtestEngine.js"
                            "/landingPage.js" -> "landingPage.js"
                            "/updateBanner.js" -> "updateBanner.js"
                            else -> return null
                        }
                        return try {
                            WebResourceResponse(
                                "application/javascript",
                                "UTF-8",
                                context.assets.open(assetName)
                            )
                        } catch (e: Exception) {
                            Log.e(WEB_TAG, "Failed to serve local asset $assetName", e)
                            null
                        }
                    }

                    override fun shouldOverrideUrlLoading(
                        view: WebView?,
                        request: WebResourceRequest?
                    ): Boolean {
                        val uri = request?.url ?: return true
                        val host = uri.host.orEmpty().lowercase()
                        if (uri.scheme.equals("https", ignoreCase = true) &&
                            (host == LIVE_OTA_HOST || host == LOCAL_FALLBACK_HOST)
                        ) {
                            return false
                        }
                        if (uri.scheme.equals("https", ignoreCase = true) &&
                            (host == "github.com" || host == "objects.githubusercontent.com")
                        ) {
                            runCatching {
                                context.startActivity(Intent(Intent.ACTION_VIEW, uri))
                            }
                        }
                        return true
                    }

                    override fun onReceivedError(
                        view: WebView?,
                        request: WebResourceRequest?,
                        error: WebResourceError?
                    ) {
                        super.onReceivedError(view, request, error)
                        if (request?.isForMainFrame == true && !fellBackToOffline) {
                            fellBackToOffline = true
                            Log.w(WEB_TAG, "Live OTA URL unreachable; loading bundled offline fallback.")
                            view?.loadDataWithBaseURL(
                                "https://$LOCAL_FALLBACK_HOST/",
                                htmlContent,
                                "text/html",
                                "UTF-8",
                                null
                            )
                        }
                    }
                }
                webChromeClient = object : WebChromeClient() {
                    override fun onShowFileChooser(
                        webView: WebView?,
                        filePathCallback: ValueCallback<Array<Uri>>?,
                        fileChooserParams: FileChooserParams?
                    ): Boolean {
                        if (filePathCallback == null) return false
                        onShowPhotoPicker(filePathCallback)
                        return true
                    }
                }
                loadUrl(LIVE_OTA_APP_URL)
            }
        }

        DisposableEffect(webView) {
            onWebViewReady(webView)
            onDispose { }
        }

        AndroidView(
            factory = { webView },
            modifier = Modifier.fillMaxSize()
        )
    }
}
