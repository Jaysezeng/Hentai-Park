package com.hentaipark.hentai_park

import android.content.Context
import android.content.MutableContextWrapper
import android.view.ViewGroup
import android.webkit.WebView
import android.webkit.WebViewClient

/**
 * 可复用的内置网页登录 WebView 池（按站点 key 缓存，最多保留 4 个）。
 * - 关闭登录弹窗时不 destroy WebView，仅 detach 并把 Context 切回 ApplicationContext（避免泄露 Activity）。
 * - 再次打开同一站点网页登录时直接复用原页面与全部登录状态/表单进度，不再重新刷新成空白登录页。
 * - 仅在用户主动退出登录或点击「重置浏览器」时销毁。
 */
internal object PersistentLoginWebViews {
    private const val MAX_CACHED = 4

    internal data class Entry(
        val source: String,
        val profileKey: String,
        val contextWrapper: MutableContextWrapper,
        val view: WebView,
        val profile: String?,
        var hasLoadedUrl: Boolean = false,
    )

    private val cache = LinkedHashMap<String, Entry>(8, 0.75f, true)

    @Synchronized
    fun acquire(
        activityContext: Context,
        source: String,
        profileKey: String,
        configure: (WebView) -> Unit,
    ): Pair<Entry, Boolean> {
        val existing = cache[source]
        if (existing != null && existing.profileKey == profileKey) {
            existing.contextWrapper.baseContext = activityContext
            (existing.view.parent as? ViewGroup)?.removeView(existing.view)
            runCatching { existing.view.onResume() }
            configure(existing.view)
            return existing to existing.hasLoadedUrl
        }
        if (existing != null) {
            cache.remove(source)
            destroyEntry(existing)
        }
        while (cache.size >= MAX_CACHED) {
            val oldestKey = cache.keys.firstOrNull() ?: break
            cache.remove(oldestKey)?.let(::destroyEntry)
        }
        val wrapper = MutableContextWrapper(activityContext)
        val view = WebView(wrapper)
        val profile = PlayerProfiles.openPersistent(view, profileKey)
        configure(view)
        val created = Entry(
            source = source,
            profileKey = profileKey,
            contextWrapper = wrapper,
            view = view,
            profile = profile,
            hasLoadedUrl = false,
        )
        cache[source] = created
        return created to false
    }

    @Synchronized
    fun markLoaded(source: String, view: WebView) {
        val entry = cache[source]
        if (entry != null && entry.view === view) {
            entry.hasLoadedUrl = true
        }
    }

    @Synchronized
    fun release(source: String, view: WebView) {
        val entry = cache[source]
        if (entry != null && entry.view === view) {
            runCatching { view.compatCookieManager().flush() }
            (view.parent as? ViewGroup)?.removeView(view)
            runCatching { view.onPause() }
            entry.contextWrapper.baseContext = entry.contextWrapper.applicationContext
            return
        }
        // 非缓存实例（例如弹窗子 WebView 或已被替换的旧实例）直接销毁。
        runCatching { view.compatCookieManager().flush() }
        destroyRaw(view)
    }

    @Synchronized
    fun discard(source: String) {
        cache.remove(source)?.let(::destroyEntry)
    }

    private fun destroyEntry(entry: Entry) {
        entry.contextWrapper.baseContext = entry.contextWrapper.applicationContext
        destroyRaw(entry.view)
    }

    private fun destroyRaw(view: WebView) {
        runCatching {
            (view.parent as? ViewGroup)?.removeView(view)
            view.webChromeClient = null
            view.webViewClient = WebViewClient()
            view.stopLoading()
            view.destroy()
        }
    }
}
