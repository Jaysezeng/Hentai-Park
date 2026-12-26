package com.hentaipark.hentai_park

import java.net.URI

/**
 * 浏览器模式与 Cloudflare 安全验证的快速路径决策（纯函数，便于 JVM 单元测试覆盖）。
 */
internal object BrowserFastPath {
    /** HTML 文档页遇到 CF 挑战时的静默等待上限（毫秒）；超时后立刻弹出前台验证页。 */
    const val HTML_CHALLENGE_WAIT_MS: Long = 3_500L

    /** 浏览器池闲置回收时长（毫秒）；保持轻量空白文档热连接 5 分钟，避免看帖中途销毁重建。 */
    const val BROWSER_IDLE_EVICT_MS: Long = 300_000L

    /** 浏览器池并发上限；保持 x.com / abs.twimg.com / api.x.com / linux.do 同时热驻留，避免互相驱逐。 */
    const val BROWSER_MAX_ENTRIES: Int = 4

    /** 验证弹窗自动收口探测间隔（毫秒）。 */
    const val MANUAL_VERIFY_POLL_MS: Long = 250L

    /**
     * 决定是否用本地空白同源文档 (`loadDataWithBaseURL`) 引导 WebView，
     * 避免为 JSON/API `fetch()` 请求先下载完整首页 SPA。
     */
    fun shouldUseBlankDocument(
        allowDocument: Boolean,
        mediaSession: String?,
        redirect: String,
        canReadDocument: Boolean,
    ): Boolean {
        if (!allowDocument) return true
        if (mediaSession != null) return false
        return redirect == "error" || !canReadDocument
    }

    /**
     * 当 `fetch()` 命中 Cloudflare 挑战时，是否跳过后台二次加载 + 10s 轮询，
     * 直接返回 `confirmationRequired` 立即弹出前台验证窗。
     * API/JSON 请求本身不渲染页面，后台重开首页只会平白增加 10-20s 延迟。
     */
    fun shouldImmediatelyConfirmChallenge(
        canReadDocument: Boolean,
        isEmbeddedTurnstile: Boolean,
    ): Boolean = !canReadDocument || isEmbeddedTurnstile

    /**
     * 解析需要打开给用户的安全验证页地址。
     * - `redirect == "error"`（重放阶段）必须保留原 URL，避免被 Rust `native_host` 拒绝。
     * - `linux.do` 统一走轻量的 `/challenge`（对齐 FluxDo）：过盾后仅返回 ~5KB 404，避免加载多 MB 首页 SPA。
     * - 其他站点的 `.json` 接口退回站点 `origin`。
     */
    fun resolveConfirmationUrl(rawUrl: String, origin: String, redirect: String = ""): String {
        if (redirect == "error") return rawUrl
        val uri = runCatching { URI(rawUrl) }.getOrNull()
        val host = uri?.host.orEmpty().lowercase()
        val path = uri?.path.orEmpty()
        return when {
            host == "linux.do" || host.endsWith(".linux.do") -> "https://$host/challenge"
            path.endsWith(".json", ignoreCase = true) -> origin.ifBlank { rawUrl }
            else -> rawUrl
        }
    }

    /** 判断 URL 是否为专门用于快速过盾的轻量路径（如 `/challenge`）。 */
    fun isLightweightChallengePath(rawUrl: String): Boolean {
        val uri = runCatching { URI(rawUrl) }.getOrNull() ?: return false
        val host = uri.host.orEmpty().lowercase()
        val path = uri.path.orEmpty().trimEnd('/')
        return (host == "linux.do" || host.endsWith(".linux.do")) && path.equals("/challenge", ignoreCase = true)
    }

    private val MULTI_LABEL_TLDS = setOf(
        "co.jp", "ne.jp", "or.jp", "ac.jp", "go.jp",
        "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn",
        "com.tw", "net.tw", "org.tw", "com.hk", "co.kr",
        "co.uk", "org.uk", "ac.uk", "com.au", "com.br",
    )

    /** 标准化持久化 WebView Profile 键，归约到主站点注册域，使同站各子域（如 x.com 与 api.x.com）共享同一登录态与 CF 通行证。 */
    fun persistentProfileKey(urlOrHost: String, fallback: String = "default"): String {
        val rawHost = runCatching {
            val uri = URI(urlOrHost)
            uri.host?.takeIf { it.isNotBlank() } ?: urlOrHost
        }.getOrDefault(urlOrHost)
        val normalized = rawHost.trim().lowercase().trim('.').removePrefix("www.")
        if (normalized.isBlank()) return fallback
        val parts = normalized.split('.').filter { it.isNotEmpty() }
        if (parts.size <= 2) return normalized
        val lastTwo = "${parts[parts.size - 2]}.${parts[parts.size - 1]}"
        return if (lastTwo in MULTI_LABEL_TLDS && parts.size >= 3) {
            parts.takeLast(3).joinToString(".")
        } else {
            parts.takeLast(2).joinToString(".")
        }
    }

    /** 从 Cookie 列表（`name=value; ...`）中提取指定 Cookie 值。 */
    fun extractCookieValue(cookies: List<String>, name: String): String? {
        for (line in cookies) {
            val first = line.substringBefore(';').trim()
            val eq = first.indexOf('=')
            if (eq <= 0) continue
            if (first.substring(0, eq).trim().equals(name, ignoreCase = true)) {
                return first.substring(eq + 1).trim().takeIf { it.isNotEmpty() }
            }
        }
        return null
    }

    enum class AutoCloseDecision {
        WAIT,
        MARK_CHALLENGE_AND_WAIT,
        AUTO_CONFIRM,
    }

    /**
     * 判断前台验证弹窗是否已经通过安全验证、可以立即同步 Cookie 并自动关闭返回。
     */
    fun evaluateManualSiteAutoClose(
        hasStartedLoad: Boolean,
        currentUrlAllowed: Boolean,
        lastMainCfMitigated: Boolean,
        probe: String?,
        loaded: Boolean,
        sawChallenge: Boolean,
        initialClearance: String?,
        currentClearance: String?,
        isLightweightChallengePath: Boolean,
    ): AutoCloseDecision {
        if (!hasStartedLoad || !currentUrlAllowed) return AutoCloseDecision.WAIT
        if (lastMainCfMitigated || probe == "cf") return AutoCloseDecision.MARK_CHALLENGE_AND_WAIT
        if (probe == null || probe == "loading") return AutoCloseDecision.WAIT
        val isReadyDoc = probe == "ready" || probe == "ready_preloaded"
        if (!isReadyDoc) return AutoCloseDecision.WAIT
        val hasNewClearance = !currentClearance.isNullOrEmpty() && currentClearance != initialClearance
        if (sawChallenge || hasNewClearance || (loaded && isLightweightChallengePath)) {
            return AutoCloseDecision.AUTO_CONFIRM
        }
        return AutoCloseDecision.WAIT
    }
}
