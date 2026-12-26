package com.hentaipark.hentai_park

import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Message
import android.webkit.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.webkit.CookieManagerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.*
import org.json.JSONObject
import uniffi.park_ffi.SiteDocumentSession
import java.io.ByteArrayInputStream
import java.net.URI
import java.util.Locale
import kotlin.coroutines.resume

internal fun supportsMultiProfileWebView(): Boolean =
    WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)

internal fun WebView.compatCookieManager(): CookieManager =
    if (supportsMultiProfileWebView()) {
        runCatching { WebViewCompat.getProfile(this).cookieManager }.getOrElse { CookieManager.getInstance() }
    } else {
        CookieManager.getInstance()
    }

internal suspend fun clearDefaultWebViewSession() = withContext(Dispatchers.Main) {
    val manager = CookieManager.getInstance()
    suspendCancellableCoroutine<Unit> { cont ->
        manager.removeAllCookies {
            runCatching { manager.flush() }
            if (cont.isActive) cont.resume(Unit)
        }
    }
    runCatching { WebStorage.getInstance().deleteAllData() }
}

internal fun clearDefaultWebViewSessionAsync() {
    runCatching {
        val manager = CookieManager.getInstance()
        manager.removeAllCookies { runCatching { manager.flush() } }
        WebStorage.getInstance().deleteAllData()
    }
}

internal fun isPublicHttpsSubresource(raw: String): Boolean = runCatching {
    val uri = URI(raw)
    val host = uri.host?.lowercase(Locale.ROOT) ?: return@runCatching false
    if (host == "localhost" || host.endsWith(".local") || host.endsWith(".localhost") ||
        host.contains(':') || host.all { it.isDigit() || it == '.' }) return@runCatching false
    uri.scheme.equals("https", true) && uri.rawUserInfo == null && uri.port in listOf(-1, 443)
}.getOrDefault(false)

private fun isValidCookieName(name: String): Boolean =
    name.isNotEmpty() && name.all { c ->
        c in '0'..'9' || c in 'A'..'Z' || c in 'a'..'z' || c in "!#$%&'*+-.^_`|~"
    }

internal fun browserLikeUserAgent(raw: String?): String {
    val cleaned = raw.orEmpty()
        .replace("; wv)", ")")
        .replace(" wv)", ")")
        .replace(Regex("""\s+Version/[\d.]+"""), "")
        .filter { it.code in 32..126 }
        .trim()
    return cleaned.ifEmpty {
        "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
    }
}

internal fun WebView.siteSessionCookies(
    address: String,
    siteDomains: List<String> = emptyList(),
    extraCookieUrls: List<String> = emptyList(),
): List<String> {
    val manager = compatCookieManager()
    runCatching { manager.flush() }
    val (matchedDomain, urlsToQuery) = LoginSessionLogic.collectCookieQueryUrls(address, siteDomains, extraCookieUrls)

    if (WebViewFeature.isFeatureSupported(WebViewFeature.GET_COOKIE_INFO)) {
        val groups = urlsToQuery.map { queryUrl ->
            val queryHost = runCatching { URI(queryUrl).host }.getOrNull().orEmpty()
            runCatching {
                CookieManagerCompat.getCookieInfo(manager, queryUrl).map { header ->
                    // 仅对 __Host- 前缀 Cookie 剥离 Domain 属性（RFC 6265 要求）；
                    // 普通主域 Cookie（如 x.com 的 auth_token/ct0）保留 Domain，避免子域（如 api.x.com）收不到登录态。
                    val isHostPrefix = header.substringBefore('=').trim().startsWith("__Host-")
                    if (!isHostPrefix) header else header.split(';').filterIndexed { index, field ->
                        val hostOnlyDomain = queryHost.isNotEmpty() &&
                            field.substringBefore('=').trim().equals("domain", ignoreCase = true) &&
                            field.substringAfter('=', "").trim().equals(queryHost, ignoreCase = true)
                        index == 0 || !hostOnlyDomain
                    }.joinToString(";")
                }
            }.getOrDefault(emptyList())
        }
        val mergedInfo = LoginSessionLogic.mergeCookieHeaders(groups)
        if (mergedInfo.isNotEmpty()) return mergedInfo
    }

    // 兼容未支持 GET_COOKIE_INFO 的系统 WebView（如 WebView < 119 或部分国产 ROM WebView）。
    // Android CookieManager.getCookie(url) 同样会返回 HttpOnly Cookie。
    val merged = linkedMapOf<String, String>()
    for (queryUrl in urlsToQuery) {
        val rawHeader = runCatching { manager.getCookie(queryUrl) }.getOrNull().orEmpty()
        if (rawHeader.isBlank()) continue
        for (part in rawHeader.split(';')) {
            val eq = part.indexOf('=')
            if (eq <= 0) continue
            val name = part.substring(0, eq).trim()
            val value = part.substring(eq + 1).trim()
            if (!isValidCookieName(name) || value.isEmpty()) continue
            if (value.any { it < ' ' || it >= '\u007f' || it == ';' }) continue
            merged.putIfAbsent(name, value)
        }
    }

    val isHttps = address.startsWith("https://", ignoreCase = true)
    return merged.entries.map { (name, value) ->
        when {
            name.startsWith("__Host-") -> "$name=$value; Path=/; Secure"
            name.startsWith("__Secure-") -> buildString {
                append("$name=$value; Path=/; Secure")
                if (matchedDomain != null) append("; Domain=$matchedDomain")
            }
            else -> buildString {
                append("$name=$value; Path=/")
                if (isHttps) append("; Secure")
                if (matchedDomain != null) append("; Domain=$matchedDomain")
            }
        }
    }
}

@Composable
internal fun SiteDocumentPage(
    source: String,
    site: JSONObject,
    address: String,
    login: Boolean,
    prefs: ReaderPreferences,
    back: () -> Unit,
    completed: () -> Unit = back,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val useMultiProfile = remember { supportsMultiProfileWebView() }
    val siteDomains = remember(site) { site.optJSONArray("domains").strings() }
    val authHosts = remember(site, login) {
        if (login) site.optJSONObject("account")?.optJSONArray("loginDomains").strings() else emptyList()
    }
    val requiredCookies = remember(site, login) {
        if (login) site.optJSONObject("account")?.optJSONArray("requiredCookies").strings() else emptyList()
    }
    val cookieUrl = remember(site, login) {
        if (login) site.optJSONObject("account")?.optString("cookieUrl").orEmpty().takeIf { it.isNotBlank() } else null
    }
    var attempt by remember { mutableIntStateOf(0) }
    var sessionEpoch by remember { mutableIntStateOf(0) }
    var session by remember { mutableStateOf<SiteDocumentSession?>(null) }
    var failure by remember { mutableStateOf(false) }
    var loaded by remember { mutableStateOf(false) }
    var reusedExistingView by remember { mutableStateOf(false) }
    var initialUrlLoaded by remember { mutableStateOf(false) }
    var checking by remember { mutableStateOf(false) }
    var hasRequestHeaders by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf<String?>(null) }
    var noticeDetail by remember { mutableStateOf<String?>(null) }
    var main by remember { mutableStateOf<WebView?>(null) }
    var popup by remember { mutableStateOf<WebView?>(null) }
    var profile by remember { mutableStateOf<String?>(null) }
    var external by remember { mutableStateOf<String?>(null) }
    var page by remember { mutableStateOf(address) }
    var parentReady by remember { mutableStateOf(false) }
    var parentFailed by remember { mutableStateOf(false) }
    var popupClosed by remember { mutableIntStateOf(0) }
    var pageFinishedTick by remember { mutableIntStateOf(0) }
    var initialCookieSig by remember { mutableStateOf<String?>(null) }
    var lastAutoSig by remember { mutableStateOf<String?>(null) }
    val exit by rememberUpdatedState(back)

    LaunchedEffect(source, address, attempt, sessionEpoch, prefs.proxy) {
        var acquired: SiteDocumentSession? = null
        if (sessionEpoch == 0) {
            failure = false; notice = null; noticeDetail = null
            if (!reusedExistingView) {
                loaded = false; parentReady = false; parentFailed = false
            }
            initialCookieSig = null; lastAutoSig = null
        }
        try {
            sourceCall(context, prefs.proxy) { s, r -> acquired = s.siteDocument(source, address, login, r) }
            val grant = requireNotNull(acquired); session = grant
            while (grant.active()) { delay(350) }
            if (login) {
                // 登录过程中后台状态刷新可能导致旧会话代数变更；静默重取会话，不销毁当前网页或打断用户登录。
                sessionEpoch++
            } else {
                failure = true
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            if (!login || main == null) failure = true
        } finally {
            if (session === acquired) session = null
            acquired?.close()
        }
    }

    val grant = session
    fun siteUrl(raw: String): Boolean = runCatching {
        grant?.allows(raw) == true && allowedSiteDocument(URI(raw), site)
    }.getOrDefault(false)

    fun permitted(raw: String): Boolean {
        if (siteUrl(raw)) return true
        if (login && grant?.active() == true && isCloudflareChallengeResource(raw)) return true
        return login && grant?.active() == true && runCatching {
            allowedSiteDocument(URI(raw), JSONObject().put("domains", org.json.JSONArray(authHosts)))
        }.getOrDefault(false)
    }

    fun closePopup() {
        val previous = popup
        popup = null
        previous?.stopLoading()
        page = main?.url ?: address
        failure = parentFailed
        loaded = parentReady && siteUrl(page)
        if (loaded && login) popupClosed++
    }

    fun shutdown(view: WebView) {
        view.webChromeClient = null; view.webViewClient = WebViewClient()
        view.stopLoading(); view.destroy()
    }

    fun setup(view: WebView, child: Boolean) {
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            useWideViewPort = true
            loadWithOverviewMode = true
            builtInZoomControls = true
            displayZoomControls = false
            setSupportMultipleWindows(login)
            javaScriptCanOpenWindowsAutomatically = false
            if (login) userAgentString = browserLikeUserAgent(userAgentString)
        }
        val cookieManager = view.compatCookieManager()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(view, login)
        view.setDownloadListener { _, _, _, _, _ -> }
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(v: WebView, req: WebResourceRequest): Boolean {
                val raw = req.url.toString()
                if (req.isForMainFrame && req.isRedirect && hasRequestHeaders &&
                    !req.url.host.equals(Uri.parse(address).host, true)) return true
                if (login && req.isForMainFrame && raw.startsWith("http://", ignoreCase = true)) {
                    val upgraded = "https://" + raw.substring(7)
                    if (permitted(upgraded)) {
                        v.loadUrl(upgraded)
                        return true
                    }
                }
                if (permitted(raw) || (!req.isForMainFrame && isCloudflareChallengeResource(raw))) return false
                if (!login && req.isForMainFrame && req.hasGesture() && webAddress(raw) != null) external = raw
                return true
            }

            override fun shouldInterceptRequest(v: WebView, req: WebResourceRequest): WebResourceResponse? {
                val raw = req.url.toString()
                val allowResource = runCatching { permitted(raw) }.getOrDefault(false) ||
                    (!req.isForMainFrame && isCloudflareChallengeResource(raw)) ||
                    (login && !req.isForMainFrame && isPublicHttpsSubresource(raw))
                if (allowResource) return null
                return WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(byteArrayOf()))
            }

            override fun onPageStarted(v: WebView, url: String, icon: Bitmap?) {
                if (child && url == "about:blank") return
                if (!permitted(url)) { v.stopLoading(); return }
                if (!child) { parentReady = false; parentFailed = false }
                if (child || popup == null) { loaded = false; failure = false; page = url; notice = null; noticeDetail = null }
            }

            override fun onPageFinished(v: WebView, url: String) {
                if (v.url != url || !permitted(url)) return
                if (!child && !parentFailed) parentReady = true
                if ((child || popup == null) && !failure) {
                    page = url
                    loaded = true
                    if (login) pageFinishedTick++
                }
            }

            fun pageFailed() {
                if (!child) { parentFailed = true; parentReady = false }
                if (child || popup == null) { failure = true; loaded = false }
            }

            override fun onReceivedError(v: WebView, req: WebResourceRequest, e: WebResourceError) {
                if (req.isForMainFrame) pageFailed()
            }

            override fun onReceivedHttpError(v: WebView, req: WebResourceRequest, r: WebResourceResponse) {
                // 登录页可能遇到 Cloudflare 403/503 人机验证或表单错误响应，保留网页以便用户完成交互。
                if (req.isForMainFrame && !login) pageFailed()
            }

            override fun onRenderProcessGone(v: WebView, detail: RenderProcessGoneDetail): Boolean {
                if (login && !child) PersistentLoginWebViews.discard(source)
                pageFailed(); return true
            }
        }
        view.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(req: PermissionRequest) { req.deny() }
            override fun onCreateWindow(v: WebView, dialog: Boolean, gesture: Boolean, result: Message): Boolean {
                if (!login || !gesture || child || popup != null || !siteUrl(v.url.orEmpty())) return false
                val transport = result.obj as? WebView.WebViewTransport ?: return false
                val next = WebView(context)
                if (useMultiProfile) {
                    val name = profile ?: return false
                    WebViewCompat.setProfile(next, name)
                }
                setup(next, true); popup = next; loaded = false; failure = false
                transport.webView = next; result.sendToTarget()
                return true
            }
            override fun onCloseWindow(v: WebView) { if (v === popup) closePopup() }
        }
    }

    LaunchedEffect(main, grant, prefs.proxy) {
        val view = main ?: return@LaunchedEffect
        val current = grant ?: return@LaunchedEffect
        if (login && (reusedExistingView || initialUrlLoaded)) {
            // 复用了上一次打开的活浏览器实例，直接保留当前网页进度，不重新刷新成空白登录页。
            val existingUrl = view.url
            if (!existingUrl.isNullOrBlank() && existingUrl != "about:blank") {
                page = existingUrl
                loaded = true
                parentReady = true
            }
            return@LaunchedEffect
        }
        try {
            check(withContext(Dispatchers.IO) { WebViewProxy.apply(prefs.proxy) })
            // 保留内置网页的持久化登录状态与 Cookie，不再每次打开都清空浏览器会话。
            val explicitUa = current.userAgent()
            if (explicitUa != null) {
                view.settings.userAgentString = explicitUa
            } else if (login) {
                view.settings.userAgentString = browserLikeUserAgent(view.settings.userAgentString)
            }
            val manager = view.compatCookieManager()
            manager.setAcceptCookie(true)
            val rows = withContext(Dispatchers.IO) { current.forWebview() }
            for (row in rows) {
                suspendCancellableCoroutine<Boolean> { cont ->
                    manager.setCookie(row.address, row.header) { if (cont.isActive) cont.resume(it) }
                }
            }
            runCatching { manager.flush() }
            // 登录页始终使用浏览器原生 HTML 请求头，避免把接口用的 Accept: application/json 带入登录网页导致打不开或拦截跳转。
            val headers = if (login) emptyMap() else current.requestHeaders()
            hasRequestHeaders = headers.isNotEmpty()
            if (current.active()) {
                val targetUrl = if (login) {
                    val existing = runCatching {
                        view.siteSessionCookies(cookieUrl ?: address, siteDomains, listOfNotNull(cookieUrl, address))
                    }.getOrDefault(emptyList())
                    val existingNames = existing.mapTo(mutableSetOf()) { it.substringBefore('=').trim() }
                    LoginSessionLogic.chooseInitialLoginUrl(
                        loginUrl = address,
                        cookieUrl = cookieUrl,
                        homepage = site.optString("homepage").takeIf { it.isNotBlank() },
                        existingCookieNames = existingNames,
                        requiredCookies = requiredCookies,
                    )
                } else address
                initialUrlLoaded = true
                if (login) PersistentLoginWebViews.markLoaded(source, view)
                if (headers.isEmpty()) view.loadUrl(targetUrl) else view.loadUrl(targetUrl, headers)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failure = true
        }
    }

    fun checkLogin(reportFailure: Boolean = true, requireLoaded: Boolean = true) {
        val view = (popup ?: main) ?: return
        val actual = view.url ?: return
        if (checking || (requireLoaded && !loaded) || failure) return
        val syncTargets = LoginSessionLogic.collectSyncTargets(actual, cookieUrl) { candidate ->
            runCatching { allowedSiteDocument(URI(candidate), site) }.getOrDefault(false)
        }
        if (syncTargets.isEmpty()) return
        fun stillActive() = (popup ?: main) === view && !failure
        checking = true; if (reportFailure) { notice = null; noticeDetail = null }
        scope.launch {
            var stage = "cookies"
            var tempGrant: SiteDocumentSession? = null
            try {
                val userAgent = browserLikeUserAgent(view.settings.userAgentString)
                val targetPayloads = syncTargets.map { target ->
                    target to view.siteSessionCookies(target, siteDomains, listOfNotNull(cookieUrl, actual))
                }
                if (!stillActive()) return@launch
                val status = sourceCall(context, prefs.proxy) { s, r ->
                    val currentGrant = grant?.takeIf { it.active() }
                        ?: s.siteDocument(source, address, true, r).also { tempGrant = it }
                    stage = "sync"
                    for ((targetUrl, cookiesForTarget) in targetPayloads) {
                        if (currentGrant.allows(targetUrl)) {
                            currentGrant.finishVerification(targetUrl, cookiesForTarget, userAgent)
                        }
                    }
                    HomeSnapshots.invalidate(context, source)
                    stage = "account"
                    s.siteAccount(source, r)
                }
                if (stillActive() && status.loggedIn) completed()
                else if (reportFailure && stillActive()) {
                    notice = "尚未识别到登录，请确认网页显示账号后点击完成；如有验证提示，请先完成验证"
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (reportFailure && stillActive()) {
                    val nativeDetail = runCatching {
                        AndroidSources.get(context, prefs.proxy).lastAccountError()
                    }.getOrDefault("")
                    notice = LoginSessionLogic.loginErrorMessage(e.javaClass.simpleName, sourceMessage(e))
                    noticeDetail = buildString {
                        append("[v${site.optString("version")} $stage] ${e.javaClass.simpleName}")
                        if (nativeDetail.isNotBlank()) append(": ").append(nativeDetail)
                        else e.message?.take(100)?.takeIf { it.isNotBlank() }?.let { append(": ").append(it) }
                    }
                }
            } finally {
                tempGrant?.close()
                checking = false
            }
        }
    }

    fun probeAutoLogin() {
        if (!login || checking || failure) return
        val view = (popup ?: main) ?: return
        val actual = view.url ?: return
        val checkUrl = when {
            siteUrl(actual) -> actual
            cookieUrl != null && runCatching { allowedSiteDocument(URI(cookieUrl), site) }.getOrDefault(false) -> cookieUrl
            else -> return
        }
        val cookies = runCatching {
            view.siteSessionCookies(checkUrl, siteDomains, listOfNotNull(cookieUrl, actual))
        }.getOrDefault(emptyList())
        val names = cookies.mapTo(mutableSetOf()) { it.substringBefore('=').trim() }
        val sig = cookies.sorted().joinToString("\n")
        if (initialCookieSig == null && loaded) {
            initialCookieSig = sig
        }
        val hasAllRequired = requiredCookies.isNotEmpty() && requiredCookies.all { req ->
            names.any { it.equals(req, ignoreCase = true) }
        }
        val hasForumAuthCookie = requiredCookies.isEmpty() && names.any { it.endsWith("_winduser", ignoreCase = true) }
        val navigatedWithNewCookies = requiredCookies.isEmpty() && loaded &&
            initialCookieSig != null && sig.isNotEmpty() && sig != initialCookieSig &&
            !actual.substringBefore('?').equals(address.substringBefore('?'), ignoreCase = true)
        if ((hasAllRequired || hasForumAuthCookie || navigatedWithNewCookies) && sig != lastAutoSig) {
            lastAutoSig = sig
            checkLogin(reportFailure = false, requireLoaded = !hasAllRequired && !hasForumAuthCookie)
        }
    }

    LaunchedEffect(popupClosed) {
        if (popupClosed > 0 && popup == null && login) checkLogin(reportFailure = false)
    }
    LaunchedEffect(pageFinishedTick) {
        if (pageFinishedTick > 0 && login) probeAutoLogin()
    }
    LaunchedEffect(login, main) {
        if (!login || main == null) return@LaunchedEffect
        delay(400)
        while (true) {
            probeAutoLogin()
            delay(1000)
        }
    }

    fun navigateBack() {
        val view = popup ?: main
        when {
            view != null && view.canGoBack() -> view.goBack()
            popup != null -> closePopup()
            else -> exit()
        }
    }

    Dialog(onDismissRequest = ::navigateBack, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxSize().safeDrawingPadding()) {
                Row(
                    Modifier.fillMaxWidth().padding(end = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    ParkBackButton(prefs, onClick = ::navigateBack)
                    ParkTool(prefs.tr("刷新"), R.drawable.refresh_action, enabled = !checking) {
                        if (failure) attempt++ else (popup ?: main)?.reload()
                    }
                    if (login) {
                        TextButton(
                            enabled = !checking,
                            onClick = {
                                notice = null; noticeDetail = null; failure = false
                                (popup ?: main)?.loadUrl(address)
                            },
                        ) { Text(prefs.tr("登录页")) }
                    }
                    Spacer(Modifier.weight(1f))
                    if (login) {
                        val canSyncNow = siteUrl(page) || (cookieUrl != null && runCatching { allowedSiteDocument(URI(cookieUrl), site) }.getOrDefault(false))
                        Button(
                            enabled = !checking && !failure && canSyncNow,
                            onClick = { checkLogin(reportFailure = true, requireLoaded = false) },
                            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                        ) {
                            Text(prefs.tr(if (checking) "同步中…" else "完成"))
                        }
                    } else {
                        TextButton(enabled = loaded, onClick = { external = page }) {
                            Text(prefs.tr("在浏览器中打开"))
                        }
                    }
                }
                if (checking) LinearProgressIndicator(Modifier.fillMaxWidth())
                if (login && notice == null) {
                    Text(
                        prefs.tr("在下方网页完成登录后会自动获取 Cookie 并返回；若未自动跳转，请点右上角「完成」"),
                        Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                notice?.let { msg ->
                    Surface(
                        color = MaterialTheme.colorScheme.errorContainer,
                        shape = MaterialTheme.shapes.small,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
                    ) {
                        Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                            Text(
                                prefs.tr(msg),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onErrorContainer,
                            )
                            noticeDetail?.let { detail ->
                                Text(
                                    detail,
                                    Modifier.padding(top = 4.dp),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onErrorContainer,
                                )
                            }
                        }
                    }
                }
                if (failure) {
                    Failure("站点加载失败，请重试", prefs::tr) {
                        if (login) PersistentLoginWebViews.discard(source)
                        reusedExistingView = false
                        initialUrlLoaded = false
                        attempt++
                    }
                } else if (grant == null && main == null) {
                    Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator()
                    }
                } else key(if (login) "$source:$attempt" else grant) {
                    Box(Modifier.weight(1f).fillMaxWidth()) {
                        AndroidView(
                            factory = { ctx ->
                                if (login) {
                                    val profileKey = BrowserFastPath.persistentProfileKey(cookieUrl ?: address, source)
                                    val (entry, alreadyLoaded) = PersistentLoginWebViews.acquire(ctx, source, profileKey) { view ->
                                        setup(view, false)
                                    }
                                    profile = entry.profile
                                    reusedExistingView = alreadyLoaded
                                    if (alreadyLoaded) {
                                        initialUrlLoaded = true
                                        val existingUrl = entry.view.url
                                        if (!existingUrl.isNullOrBlank() && existingUrl != "about:blank") {
                                            page = existingUrl
                                            loaded = true
                                            parentReady = true
                                        }
                                    }
                                    main = entry.view
                                    entry.view
                                } else {
                                    WebView(ctx).also { view ->
                                        profile = PlayerProfiles.openPersistent(view, BrowserFastPath.persistentProfileKey(address, source))
                                        setup(view, false)
                                        main = view
                                    }
                                }
                            },
                            onRelease = { view ->
                                if (main === view) main = null
                                if (login) {
                                    PersistentLoginWebViews.release(source, view)
                                } else {
                                    runCatching { view.compatCookieManager().flush() }
                                    shutdown(view)
                                }
                            },
                            modifier = Modifier.fillMaxSize(),
                        )
                        val child = popup
                        if (child != null) key(child) {
                            AndroidView(
                                factory = { child },
                                onRelease = { v -> if (popup === v) popup = null; shutdown(v) },
                                modifier = Modifier.fillMaxSize(),
                            )
                        }
                    }
                }
            }
        }
    }

    external?.let { raw ->
        AlertDialog(
            onDismissRequest = { external = null },
            title = { Text(prefs.tr("在浏览器中打开")) },
            text = { Text(Uri.parse(raw).host.orEmpty()) },
            dismissButton = { TextButton(onClick = { external = null }) { Text(prefs.tr("取消")) } },
            confirmButton = {
                TextButton(onClick = {
                    external = null
                    try {
                        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(raw)))
                    } catch (_: android.content.ActivityNotFoundException) {
                        notice = "无法打开链接"
                    }
                }) { Text(prefs.tr("打开")) }
            },
        )
    }
}
