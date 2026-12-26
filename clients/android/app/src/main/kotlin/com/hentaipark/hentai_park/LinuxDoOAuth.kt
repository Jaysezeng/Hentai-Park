package com.hentaipark.hentai_park

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.spec.PKCS8EncodedKeySpec
import java.util.UUID
import javax.crypto.Cipher

/**
 * 移植自 FluxDo 的 Discourse 官方 User API Key 浏览器一键授权登录流程：
 * 1. 拉起系统浏览器（优先 Chrome Custom Tabs，直接复用浏览器内已登录的 LINUX DO 会话与 CF 通行证）打开 /user-api-key/new。
 * 2. 用户点「授权」后，LINUX DO 302 回调 discourse://auth_redirect?payload=...&oneTimePassword=... 拉回本应用。
 * 3. 本地 RSA PKCS#1 解密校验 nonce、拿到一次性 OTP 与临时 key，由 linux_do 插件兑换为正式 _t Cookie 并立即吊销临时 key。
 */
internal object LinuxDoOAuth {
    private const val PREFS = "linux_do_oauth"
    private const val KEY_PRIVATE = "rsa_private_pkcs8"
    private const val KEY_PUBLIC = "rsa_public_x509"
    private const val KEY_CLIENT_ID = "client_id"
    private const val KEY_NONCE = "pending_nonce"
    private const val AUTH_REDIRECT = "discourse://auth_redirect"
    private const val APP_NAME = "HentaiParkCustom"
    private const val SCOPES = "one_time_password"

    data class AuthCallback(
        val id: String,
        val otp: String,
        val apiKey: String,
    )

    private val _pending = MutableStateFlow<AuthCallback?>(null)
    val pending = _pending.asStateFlow()

    private val _completedCount = MutableStateFlow(0)
    val completedCount = _completedCount.asStateFlow()

    private val _lastError = MutableStateFlow<String?>(null)
    val lastError = _lastError.asStateFlow()

    fun reportError(message: String?) {
        _lastError.value = message
    }

    fun isAuthRedirect(uri: Uri?): Boolean =
        uri != null && uri.scheme.equals("discourse", ignoreCase = true) && uri.host.equals("auth_redirect", ignoreCase = true)

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun ensureKeyPairPem(context: Context): String {
        val sp = prefs(context)
        val existingPub = sp.getString(KEY_PUBLIC, null)
        val existingPriv = sp.getString(KEY_PRIVATE, null)
        if (!existingPub.isNullOrBlank() && !existingPriv.isNullOrBlank()) {
            return wrapPublicPem(existingPub)
        }
        val gen = KeyPairGenerator.getInstance("RSA")
        gen.initialize(2048)
        val pair = gen.generateKeyPair()
        val pubB64 = Base64.encodeToString(pair.public.encoded, Base64.NO_WRAP)
        val privB64 = Base64.encodeToString(pair.private.encoded, Base64.NO_WRAP)
        sp.edit().putString(KEY_PUBLIC, pubB64).putString(KEY_PRIVATE, privB64).apply()
        return wrapPublicPem(pubB64)
    }

    private fun wrapPublicPem(base64Der: String): String {
        val sb = StringBuilder("-----BEGIN PUBLIC KEY-----\n")
        var i = 0
        while (i < base64Der.length) {
            val end = minOf(i + 64, base64Der.length)
            sb.append(base64Der, i, end).append('\n')
            i = end
        }
        sb.append("-----END PUBLIC KEY-----")
        return sb.toString()
    }

    private fun readPrivateKey(context: Context): PrivateKey? {
        val raw = prefs(context).getString(KEY_PRIVATE, null) ?: return null
        return runCatching {
            val bytes = Base64.decode(raw, Base64.DEFAULT)
            KeyFactory.getInstance("RSA").generatePrivate(PKCS8EncodedKeySpec(bytes))
        }.getOrNull()
    }

    private fun decryptBase64(privateKey: PrivateKey, rawParam: String): String? {
        return runCatching {
            val normalized = rawParam.replace(Regex("""\s+"""), "")
            val cipherBytes = Base64.decode(normalized, Base64.DEFAULT)
            val cipher = Cipher.getInstance("RSA/ECB/PKCS1Padding")
            cipher.init(Cipher.DECRYPT_MODE, privateKey)
            String(cipher.doFinal(cipherBytes), Charsets.UTF_8)
        }.getOrNull()
    }

    suspend fun startAuthorize(context: Context): Boolean {
        val uri = withContext(Dispatchers.Default) {
            val sp = prefs(context)
            val publicPem = ensureKeyPairPem(context)
            val clientId = sp.getString(KEY_CLIENT_ID, null)?.takeIf { it.isNotBlank() }
                ?: UUID.randomUUID().toString().also { sp.edit().putString(KEY_CLIENT_ID, it).apply() }
            val nonce = UUID.randomUUID().toString()
            sp.edit().putString(KEY_NONCE, nonce).apply()
            Uri.parse("https://linux.do/user-api-key/new").buildUpon()
                .appendQueryParameter("application_name", APP_NAME)
                .appendQueryParameter("client_id", clientId)
                .appendQueryParameter("scopes", SCOPES)
                .appendQueryParameter("public_key", publicPem)
                .appendQueryParameter("nonce", nonce)
                .appendQueryParameter("auth_redirect", AUTH_REDIRECT)
                .build()
        }
        return runCatching {
            val intent = Intent(Intent.ACTION_VIEW, uri).apply {
                // 使用 Custom Tabs 协议头以优先在应用内联 Chrome 标签页打开，复用 Chrome 登录态且避免回弹。
                val extras = Bundle()
                extras.putBinder("android.support.customtabs.extra.SESSION", null)
                putExtras(extras)
                putExtra("android.support.customtabs.extra.TITLE_VISIBILITY", 1)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        }.getOrElse {
            runCatching {
                context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                true
            }.getOrDefault(false)
        }
    }

    fun handleRedirect(context: Context, uri: Uri?): Boolean {
        if (!isAuthRedirect(uri)) return false
        val target = uri ?: return false
        val sp = prefs(context)
        val expectedNonce = sp.getString(KEY_NONCE, null)
        if (expectedNonce.isNullOrBlank()) return false

        val payloadParam = target.getQueryParameter("payload") ?: return false
        val otpParam = target.getQueryParameter("oneTimePassword") ?: return false
        val privateKey = readPrivateKey(context) ?: return false

        val decryptedPayload = decryptBase64(privateKey, payloadParam) ?: return false
        val payloadJson = runCatching { JSONObject(decryptedPayload) }.getOrNull() ?: return false
        val returnedNonce = payloadJson.optString("nonce")
        if (returnedNonce != expectedNonce) return false

        sp.edit().remove(KEY_NONCE).apply()
        val apiKey = payloadJson.optString("key")
        val otp = decryptBase64(privateKey, otpParam)?.trim().orEmpty()
        if (otp.isEmpty() || !Regex("^[0-9a-fA-F]+$").matches(otp)) return false

        _pending.value = AuthCallback(UUID.randomUUID().toString(), otp, apiKey)
        return true
    }

    fun consume(id: String) {
        if (_pending.value?.id == id) _pending.value = null
    }

    fun notifyCompleted() {
        _completedCount.value = _completedCount.value + 1
    }
}
