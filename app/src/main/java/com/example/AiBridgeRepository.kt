package com.example

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import android.util.Log
import com.google.firebase.Firebase
import com.google.firebase.ai.GenerativeModel
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.Content
import com.google.firebase.ai.type.QuotaExceededException
import com.google.firebase.ai.type.RequestTimeoutException
import com.google.firebase.ai.type.ServerException
import com.google.firebase.ai.type.ThinkingLevel
import com.google.firebase.ai.type.content
import com.google.firebase.ai.type.generationConfig
import com.google.firebase.ai.type.thinkingConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeout

private const val AI_TAG = "AiBridgeRepo"
private const val PRIMARY_MODEL = "gemini-4-hydrogen"
private const val FALLBACK_MODEL = "gemini-3.5-flash-lite"
private const val PRIMARY_TIMEOUT_MS = 25_000L
private const val FALLBACK_TIMEOUT_MS = 35_000L

private val TRANSIENT_HTTP_REGEX = Regex("\\b(?:429|503|504)\\b")
private val NON_TRANSIENT_HTTP_REGEX = Regex("\\b(?:400|401|403)\\b")
private val TRANSIENT_PHRASES = listOf(
    "unavailable",
    "overloaded",
    "high demand",
    "resource exhausted",
    "resource_exhausted",
    "quota",
    "rate limit",
    "too many requests",
    "deadline exceeded"
)

class AiBridgeRepository {

    private val chatHistory = mutableListOf<Content>()

    private val copilotSystemInstruction = content {
        text(
            "You are PipTraderAI Copilot, an expert institutional forex, MetaTrader 5 (MT5) scalping EA, " +
                "and crypto trading assistant. Give concise, helpful answers."
        )
    }

    private fun createModel(
        modelName: String,
        level: ThinkingLevel,
        systemInstruction: Content? = null
    ): GenerativeModel = Firebase.ai.generativeModel(
        modelName = modelName,
        generationConfig = generationConfig {
            maxOutputTokens = 2048
            thinkingConfig = thinkingConfig {
                thinkingLevel = level
            }
        },
        systemInstruction = systemInstruction
    )

    private val primaryAnalysisModel by lazy {
        createModel(PRIMARY_MODEL, ThinkingLevel.LOW)
    }

    private val fallbackAnalysisModel by lazy {
        createModel(FALLBACK_MODEL, ThinkingLevel.MINIMAL)
    }

    private val primaryChatModel by lazy {
        createModel(PRIMARY_MODEL, ThinkingLevel.LOW, copilotSystemInstruction)
    }

    private val fallbackChatModel by lazy {
        createModel(FALLBACK_MODEL, ThinkingLevel.MINIMAL, copilotSystemInstruction)
    }

    private fun isTransientFailure(e: Exception): Boolean {
        if (e is RequestTimeoutException || e is QuotaExceededException) return true
        if (e is ServerException) {
            val msg = e.message.orEmpty().lowercase()
            if ("app check" in msg || NON_TRANSIENT_HTTP_REGEX.containsMatchIn(msg)) return false
            return TRANSIENT_HTTP_REGEX.containsMatchIn(msg) || TRANSIENT_PHRASES.any { it in msg }
        }
        return false
    }

    private suspend fun <T> runWithFallback(
        primary: GenerativeModel,
        fallback: GenerativeModel,
        block: suspend (GenerativeModel) -> T
    ): T {
        try {
            return withTimeout(PRIMARY_TIMEOUT_MS) { block(primary) }
        } catch (e: TimeoutCancellationException) {
            currentCoroutineContext().ensureActive()
            Log.w(AI_TAG, "Primary model timed out; falling back", e)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (!isTransientFailure(e)) throw e
            Log.w(AI_TAG, "Primary model transient error; falling back", e)
        }
        return withTimeout(FALLBACK_TIMEOUT_MS) { block(fallback) }
    }

    suspend fun analyzeChart(pair: String, timeframe: String, imageBase64: String?): String {
        val bitmap = imageBase64
            ?.takeIf { it.isNotBlank() }
            ?.let { decodeScaledBitmap(it) }

        val promptText = "Provide a concise, structured institutional SMC (Smart Money Concepts) trade setup " +
            "for $pair on the $timeframe timeframe. Include: Market Bias, Key Order Block / Liquidity Sweep zone, " +
            "Entry, TP1, TP2, and Stop Loss. Keep it brief and formatted cleanly with bold labels."

        val prompt = content {
            text(promptText)
            if (bitmap != null) {
                image(bitmap)
            }
        }

        val reply = runWithFallback(primaryAnalysisModel, fallbackAnalysisModel) { model ->
            val buffer = StringBuilder()
            model.generateContentStream(prompt).collect { chunk ->
                val delta = chunk.text
                if (!delta.isNullOrEmpty()) {
                    buffer.append(delta)
                }
            }
            buffer.toString()
        }
        return reply.ifBlank { throw IllegalStateException("AI returned an empty response.") }
    }

    suspend fun sendCopilotMessage(userMessage: String): String {
        val snapshot = synchronized(chatHistory) { chatHistory.takeLast(12).toList() }
        val reply = runWithFallback(primaryChatModel, fallbackChatModel) { model ->
            val chat = model.startChat(history = snapshot)
            val buffer = StringBuilder()
            chat.sendMessageStream(userMessage).collect { chunk ->
                val delta = chunk.text
                if (!delta.isNullOrEmpty()) {
                    buffer.append(delta)
                }
            }
            buffer.toString()
        }
        if (reply.isNotBlank()) {
            synchronized(chatHistory) {
                chatHistory.add(content("user") { text(userMessage) })
                chatHistory.add(content("model") { text(reply) })
            }
        }
        return reply.ifBlank { throw IllegalStateException("AI returned an empty response.") }
    }

    private fun decodeScaledBitmap(base64: String): Bitmap? {
        return try {
            val bytes = Base64.decode(base64, Base64.DEFAULT)
            val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return null
            val maxSide = maxOf(decoded.width, decoded.height)
            if (maxSide <= 1440) {
                decoded
            } else {
                val scale = 1440f / maxSide.toFloat()
                Bitmap.createScaledBitmap(
                    decoded,
                    (decoded.width * scale).toInt().coerceAtLeast(1),
                    (decoded.height * scale).toInt().coerceAtLeast(1),
                    true
                )
            }
        } catch (e: Exception) {
            Log.e(AI_TAG, "Failed to decode chart image", e)
            null
        }
    }
}
