package com.hentaipark.hentai_park

import java.net.URI
import java.util.Locale

/**
 * 跨站点登录会话、Cookie 采集与错误提示的纯逻辑辅助（无 Android 依赖，可直接跑 JVM 单元测试）。
 */
internal object LoginSessionLogic {
    /**
     * 计算应从 WebView CookieManager 读取 Cookie 的全部同站 URL（去重保序），
     * 确保 accounts.pixiv.net / forums.e-hentai.org / twitter.com 等子域或镜像域不会漏读主域 Cookie。
     */
    fun collectCookieQueryUrls(
        address: String,
        siteDomains: List<String> = emptyList(),
        extraCookieUrls: List<String> = emptyList(),
    ): Pair<String?, List<String>> {
        val host = runCatching { URI(address).host }.getOrNull().orEmpty()
        val matchedDomain = siteDomains
            .map { it.trim().removePrefix("*.").removePrefix(".").lowercase(Locale.ROOT) }
            .filter { d ->
                d.isNotEmpty() && '.' in d &&
                    (host.equals(d, ignoreCase = true) || host.endsWith(".$d", ignoreCase = true))
            }
            .maxByOrNull { it.length }

        val urlsToQuery = linkedSetOf(address)
        matchedDomain?.let { urlsToQuery.add("https://$it/") }
        for (extra in extraCookieUrls) {
            val extraHost = runCatching { URI(extra).host }.getOrNull()
            if (extraHost != null && (extraHost.equals(host, ignoreCase = true) ||
                    (matchedDomain != null && (extraHost.equals(matchedDomain, ignoreCase = true) ||
                        extraHost.endsWith(".$matchedDomain", ignoreCase = true))) ||
                    siteDomains.any { raw ->
                        val d = raw.trim().removePrefix("*.").removePrefix(".").lowercase(Locale.ROOT)
                        d.isNotEmpty() && (extraHost.equals(d, ignoreCase = true) || extraHost.endsWith(".$d", ignoreCase = true))
                    })) {
                urlsToQuery.add(extra)
            }
        }
        return matchedDomain to urlsToQuery.toList()
    }

    /**
     * 计算 `checkLogin` 时需要调用 `finishVerification` 同步的全部目标 URL。
     * Rust `SiteWindow::finish` 只写入匹配当前 `url` 的 Cookie，因此若当前页在子域（如 accounts.pixiv.net /
     * forums.e-hentai.org / twitter.com）而站点声明了主站 `cookieUrl`（如 www.pixiv.net / e-hentai.org / x.com），
     * 必须同时把两个目标都同步进 Rust 会话，避免主站 Cookie 被过滤掉。
     */
    fun collectSyncTargets(
        actualUrl: String,
        cookieUrl: String?,
        isAllowedSiteUrl: (String) -> Boolean,
    ): List<String> {
        val targets = linkedSetOf<String>()
        if (isAllowedSiteUrl(actualUrl)) targets.add(actualUrl)
        val trimmedCookie = cookieUrl?.trim().orEmpty()
        if (trimmedCookie.isNotEmpty() && isAllowedSiteUrl(trimmedCookie)) {
            val actualHost = runCatching { URI(actualUrl).host.orEmpty().lowercase(Locale.ROOT) }.getOrDefault("")
            val cookieHost = runCatching { URI(trimmedCookie).host.orEmpty().lowercase(Locale.ROOT) }.getOrDefault("")
            if (actualHost != cookieHost || targets.isEmpty()) {
                targets.add(trimmedCookie)
            }
        }
        return targets.toList()
    }

    /**
     * 首次打开登录页时，若持久化浏览器里已经存有该站点的全部必备登录 Cookie，
     * 优先打开站点主地址（`cookieUrl` / `homepage`）而非 `/login` 表单页，避免把已登录用户重新踢回登录界面。
     */
    fun chooseInitialLoginUrl(
        loginUrl: String,
        cookieUrl: String?,
        homepage: String?,
        existingCookieNames: Set<String>,
        requiredCookies: List<String>,
    ): String {
        val hasExistingAuth = when {
            requiredCookies.isNotEmpty() -> requiredCookies.all { req ->
                existingCookieNames.any { it.equals(req, ignoreCase = true) }
            }
            else -> existingCookieNames.any { it.endsWith("_winduser", ignoreCase = true) }
        }
        if (!hasExistingAuth) return loginUrl
        val preferred = cookieUrl?.trim()?.takeIf { it.startsWith("https://", ignoreCase = true) }
            ?: homepage?.trim()?.takeIf { it.startsWith("https://", ignoreCase = true) }
        return preferred ?: loginUrl
    }

    /**
     * 合并多组 Set-Cookie 字符串，按 Cookie 名称去重（先到优先，保证主 URL 优先于兜底域名）。
     */
    fun mergeCookieHeaders(groups: List<List<String>>): List<String> {
        val seen = linkedSetOf<String>()
        val result = mutableListOf<String>()
        for (group in groups) {
            for (header in group) {
                val name = header.substringBefore('=').trim()
                if (name.isEmpty()) continue
                val key = name.lowercase(Locale.ROOT)
                if (seen.add(key)) {
                    result.add(header)
                }
            }
        }
        return result
    }

    /**
     * 将登录阶段的异常映射为更直观的中文提示文案（避免登录失败时误报「这个站点需要登录后才能浏览」）。
     */
    fun loginErrorMessage(errorName: String, fallback: String): String = when (errorName) {
        "LoginRequired" -> "登录凭据无效或已过期，请检查 Token / Cookie 是否完整正确"
        "AccessDenied" -> "站点拒绝了本次登录验证（可能是 Token 含非法字符、账号受限或风控拦截）"
        "Timeout", "ReceiveTimeout" -> "验证登录状态超时，请检查代理或网络后重试"
        "Network", "Connection" -> "网络连接失败，请检查代理设置后重试"
        "Dns" -> "无法解析站点域名，请检查网络或代理"
        "Parse" -> "站点返回了非预期页面，可能触发了人机验证或接口变化，请改用网页登录"
        "ConfirmationRequired" -> "站点需要先完成安全验证，请点击「改用网页登录」过盾"
        else -> fallback
    }
}
