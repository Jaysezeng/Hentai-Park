package com.hentaipark.hentai_park

import android.content.ActivityNotFoundException
import android.content.Intent
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import kotlinx.coroutines.CancellationException
import org.json.JSONArray
import org.json.JSONObject
import uniffi.park_ffi.BrowseMethod
import uniffi.park_ffi.CopyCatalog
import uniffi.park_ffi.DownloadBook
import uniffi.park_ffi.ProgressStore
import uniffi.park_ffi.SourceImages

internal fun articleLinks(item: JSONObject, site: JSONObject): List<Pair<String, String>> {
    if (site.optJSONObject("capabilities")?.optBoolean("searchLink") != true) return emptyList()
    return item.optJSONArray("tagLinks").objects().mapNotNull { tag ->
        val name = (tag.opt("name") as? String)?.takeIf(String::isNotBlank) ?: return@mapNotNull null
        val url = tag.opt("url") as? String ?: return@mapNotNull null
        val address = webAddress(url) ?: return@mapNotNull null
        if (address.scheme == "https" && site.includesLinkHost(address.host)) name to url else null
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun FeedArticle(
    store: ProgressStore, prefs: ReaderPreferences, source: String, id: String, site: JSONObject,
    catalog: List<JSONObject>, preview: JSONObject?, detail: JSONObject?, summary: JSONObject?, favorite: Boolean,
    setFavorite: (Boolean) -> Unit, images: SourceImages?, failure: String?,
    visibilityAction: (@Composable () -> Unit)? = null, retry: () -> Unit,
) {
    val context = LocalContext.current
    val dispatcher = LocalOnBackPressedDispatcherOwner.current?.onBackPressedDispatcher
    val list = rememberLazyListState()
    val title = detail?.optString("title") ?: preview?.optString("title").orEmpty()
    val blocks = remember(detail) { detail?.optJSONArray("blocks").objects() }
    val media = remember(blocks) { blocks.filter { it.optString("type") in setOf("image", "video") } }
    val links = remember(detail, site) { detail?.let { articleLinks(it, site) }.orEmpty() }
    var translation by rememberSaveable(source, id) { mutableStateOf(PageTranslation.Default) }
    var selected by rememberSaveable(source, id) { mutableStateOf<Int?>(null) }
    var destination by rememberSaveable(source, id) { mutableStateOf<String?>(null) }
    val canReadComments = site.optJSONObject("capabilities")?.optBoolean("comments") == true &&
        (if (detail?.has("commentsAvailable") == true) detail.opt("commentsAvailable") else preview?.opt("commentsAvailable")) != false
    val siteReader = rememberSiteReader(prefs)
    val navigate: (JSONObject) -> Unit = { destination = it.toString() }

    val commentPage = remember(source, id) { CommentPage(null, emptyList()) }
    val replyStack = remember(source, id) { mutableStateListOf<CommentPage>() }
    val replyState = rememberSaveableStateHolder()
    val commentCopy = remember(site, prefs.copy.locale()) {
        CopyCatalog(prefs.copy.locale(), site.optJSONObject("i18n")?.toString())
    }
    DisposableEffect(commentCopy) { onDispose { commentCopy.close() } }

    LaunchedEffect(detail, canReadComments, commentPage, commentPage.revision) {
        if (!canReadComments || detail == null || !commentPage.loading) return@LaunchedEffect
        try {
            val options = JSONObject()
                .put("page", commentPage.page + 1)
                .put("cursor", commentPage.cursor ?: JSONObject.NULL)
                .put("sort", commentPage.order)
                .put("parentId", JSONObject.NULL)
                .put("context", JSONObject().put("url", detail.optString("url")))
            val result = JSONObject(siteReader.read(context, prefs.proxy) { service, request ->
                service.browse(source, BrowseMethod.COMMENTS, JSONArray().put(id).put(options).toString(), request)
            })
            val reset = result.optBoolean("reset")
            if (reset) commentPage.seen.clear()
            val original = if (reset) emptyList() else commentPage.rows
            commentPage.rows = (original + result.getJSONArray("items").objects()).distinctBy { it.getString("id") }
            commentPage.sorts = result.optJSONArray("sorts").objects().ifEmpty { commentPage.sorts }
            commentPage.page = result.optInt("page", if (reset) 1 else commentPage.page + 1)
            commentPage.total = (result.opt("total") as? Number)?.toInt() ?: commentPage.total
            commentPage.cursor = result.opt("cursor") as? String
            val repeated = commentPage.cursor?.let { !commentPage.seen.add(it) } ?: false
            commentPage.more = result.optBoolean("hasNext") && !repeated
            if (repeated && result.optBoolean("hasNext")) commentPage.failure = "分页链接无效"
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            commentPage.failure = sourceMessage(e)
        }
        commentPage.loading = false
        commentPage.pulling = false
    }

    val shouldLoadMoreComments by remember(canReadComments, commentPage) {
        derivedStateOf {
            if (!canReadComments || !commentPage.more || commentPage.loading || commentPage.failure != null || commentPage.page <= 0) {
                false
            } else {
                val info = list.layoutInfo
                val lastVisible = info.visibleItemsInfo.lastOrNull()?.index ?: 0
                info.totalItemsCount > 0 && lastVisible >= info.totalItemsCount - 4
            }
        }
    }
    LaunchedEffect(shouldLoadMoreComments) {
        if (shouldLoadMoreComments) commentPage.request()
    }

    val commentById = remember(commentPage.rows) { commentPage.rows.associateBy { it.getString("id") } }
    val commentChildren = remember(commentPage.rows) { commentPage.rows.groupBy { it.optString("parentId") } }
    val commentRoots = remember(commentPage.rows) {
        commentPage.rows.filter { row ->
            val seen = mutableSetOf(row.getString("id"))
            var ancestor = commentById[row.optString("parentId")]
            if (ancestor == null) true else {
                while (ancestor != null && seen.add(ancestor.getString("id")) && seen.size <= 6) {
                    ancestor = commentById[ancestor.optString("parentId")]
                }
                ancestor != null
            }
        }
    }

    if (replyStack.isNotEmpty() && detail != null) {
        BackHandler {
            val popped = replyStack.removeAt(replyStack.lastIndex)
            replyState.removeState("reply:" + popped.parent)
        }
        destination?.let { target ->
            BackHandler { destination = null }
            key(target) { DetailDestination(store, prefs, source, site, catalog, JSONObject(target)) { destination = null } }
            return
        }
        UseReaderToolbar()
        Column(Modifier.fillMaxSize()) {
            Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                ParkBackButton(prefs) {
                    val popped = replyStack.removeAt(replyStack.lastIndex)
                    replyState.removeState("reply:" + popped.parent)
                }
                ParkBarTitle(prefs.tr("回复"))
            }
            DetailComments(source, id, detail, site, siteReader, replyStack, replyState, prefs, images) { url ->
                navigate(JSONObject().put("type", "link").put("url", url))
            }
        }
        return
    }
    destination?.let { target ->
        BackHandler { destination = null }
        key(target) { DetailDestination(store, prefs, source, site, catalog, JSONObject(target)) { destination = null } }
        return
    }
    selected?.takeIf { it in media.indices }?.let { index ->
        BackHandler { selected = null }
        DetailGallery(source, id, title, media, index, images, prefs) { selected = it }
        return
    }
    UseReaderToolbar()
    val book = DownloadBook(source, id, title, "article", site.optString("category"),
        summary?.optString("cover")?.takeIf(String::isNotBlank), null)
    val address = webAddress(detail?.optString("url").orEmpty())?.takeIf { it.scheme == "https" }
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        ParkBackButton(prefs) { dispatcher?.onBackPressed() }
        ParkBarTitle(site.optString("name", source))
        visibilityAction?.invoke()
        if (address != null) IconButton(onClick = {
            try {
                context.startActivity(Intent(Intent.ACTION_VIEW, address))
            } catch (_: ActivityNotFoundException) {
                Toast.makeText(context, prefs.tr("无法打开原站，请稍后重试"), Toast.LENGTH_SHORT).show()
            } catch (_: SecurityException) {
                Toast.makeText(context, prefs.tr("无法打开原站，请稍后重试"), Toast.LENGTH_SHORT).show()
            }
        }) { Icon(painterResource(R.drawable.open_external), prefs.tr("打开原站")) }
        PageTranslationAction(prefs, translation, true) { translation = it }
        if (detail != null) BundleDownload(store, prefs, book)
        else IconButton(enabled = false, onClick = {}) { Icon(painterResource(R.drawable.nav_downloads), prefs.tr("下载")) }
        if (summary != null) {
            WorkFavoriteAction(store, prefs, source, id, summary, favorite, catalog, setFavorite, navigate) { enabled, toggle ->
                IconButton(enabled = enabled, onClick = toggle) {
                    Icon(painterResource(if (favorite) R.drawable.favorites_selected else R.drawable.nav_favorites),
                        prefs.tr(if (favorite) "取消应用内收藏" else "应用内收藏"))
                }
            }
        } else IconButton(enabled = false, onClick = {}) {
            Icon(painterResource(R.drawable.nav_favorites), prefs.tr("应用内收藏"))
        }
        Spacer(Modifier.width(8.dp))
    }
    if (failure != null) { SourceReadFailure(source, failure, prefs, retry); return }
    if (detail == null) { Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }; return }
    val translating = translation.enabled(prefs)
    val body = MaterialTheme.typography.bodyLarge
    val bodyStyle = with(LocalDensity.current) {
        // 系统大字对不同字号采用非线性缩放。正文行高跟随实际字级，字距使用布局单位。
        body.copy(lineHeight = 1.65.em, letterSpacing = body.letterSpacing.value.dp.toSp())
    }
    val authorMetaLine = remember(blocks) {
        blocks.firstOrNull()?.takeIf { it.optString("type") == "text" && it.optString("text").startsWith("作者：") }
            ?.optString("text")
    }
    val contentBlocks = remember(blocks, authorMetaLine) {
        if (authorMetaLine != null && blocks.size > 1) blocks.drop(1) else blocks
    }
    val uploadedText = detail.optString("uploaded").takeIf(String::isNotBlank)
    LazyColumn(state = list, modifier = Modifier.fillMaxWidth(), contentPadding = PaddingValues(16.dp)) {
        item(key = "title") {
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f)),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.padding(horizontal = 14.dp, vertical = 14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    RemoteText(
                        title,
                        translating,
                        prefs,
                        MaterialTheme.typography.titleLarge.copy(
                            fontFamily = FontFamily.Serif,
                            fontWeight = FontWeight.Bold,
                            lineHeight = 1.35.em,
                        ),
                    )
                    if (authorMetaLine != null || uploadedText != null) {
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
                        if (authorMetaLine != null) {
                            Text(
                                authorMetaLine,
                                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        } else if (uploadedText != null) {
                            Text(
                                uploadedText,
                                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
        }
        itemsIndexed(contentBlocks) { _, block ->
            when (val type = block.optString("type")) {
                "heading" -> {
                    Spacer(Modifier.height(4.dp))
                    RemoteText(
                        block.optString("text"),
                        translating,
                        prefs,
                        MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                        selectable = true,
                    )
                    Spacer(Modifier.height(8.dp))
                }
                "quote" -> {
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = MaterialTheme.colorScheme.surfaceContainerLow,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(Modifier.height(IntrinsicSize.Min)) {
                            Box(
                                Modifier
                                    .width(3.dp)
                                    .fillMaxHeight()
                                    .background(MaterialTheme.colorScheme.primary.copy(alpha = 0.75f))
                            )
                            Box(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                                RemoteText(
                                    block.optString("text"),
                                    translating,
                                    prefs,
                                    MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurfaceVariant),
                                    selectable = true,
                                )
                            }
                        }
                    }
                    Spacer(Modifier.height(12.dp))
                }
                "code" -> {
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = MaterialTheme.colorScheme.surfaceContainerHighest,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Box(
                            Modifier
                                .horizontalScroll(rememberScrollState())
                                .padding(horizontal = 12.dp, vertical = 10.dp)
                        ) {
                            androidx.compose.foundation.text.selection.SelectionContainer {
                                Text(
                                    block.optString("text"),
                                    style = MaterialTheme.typography.bodySmall.copy(
                                        fontFamily = FontFamily.Monospace,
                                        lineHeight = 1.45.em,
                                    ),
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                            }
                        }
                    }
                    Spacer(Modifier.height(12.dp))
                }
                "text" -> {
                    val rawText = block.optString("text")
                    val isMarkdownQuote = rawText.lines().filter(String::isNotBlank).let { lines ->
                        lines.isNotEmpty() && lines.all { it.trimStart().startsWith(">") }
                    }
                    if (isMarkdownQuote) {
                        val stripped = rawText.lines().joinToString("\n") { it.trimStart().removePrefix(">").trimStart() }
                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = MaterialTheme.colorScheme.surfaceContainerLow,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Row(Modifier.height(IntrinsicSize.Min)) {
                                Box(
                                    Modifier
                                        .width(3.dp)
                                        .fillMaxHeight()
                                        .background(MaterialTheme.colorScheme.primary.copy(alpha = 0.75f))
                                )
                                Box(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                                    RemoteText(
                                        stripped,
                                        translating,
                                        prefs,
                                        MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurfaceVariant),
                                        selectable = true,
                                    )
                                }
                            }
                        }
                    } else {
                        RemoteText(rawText, translating, prefs, bodyStyle, selectable = true)
                    }
                    Spacer(Modifier.height(12.dp))
                }
                "image", "video" -> {
                    val index = media.indexOf(block)
                    val open = Modifier.fillMaxWidth().clickable { selected = index }
                    if (type == "image") PostPicture(source, images, block, title, prefs, open)
                    else Box(open.aspectRatio(16f / 9).background(MaterialTheme.colorScheme.surfaceContainerHighest),
                        contentAlignment = Alignment.Center) {
                        block.optString("preview").takeIf(String::isNotBlank)?.let {
                            OnlinePicture(images, it, title, prefs, modifier = Modifier.fillMaxSize())
                        }
                        Icon(painterResource(R.drawable.play_action), prefs.tr("播放视频"), Modifier.size(48.dp))
                    }
                    Spacer(Modifier.height(12.dp))
                }
            }
        }
        if (links.isNotEmpty()) item(key = "tags") {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                for ((label, url) in links) {
                    Surface(onClick = { navigate(JSONObject().put("type", "searchLink").put("source", source).put("url", url)) },
                        shape = CircleShape, color = MaterialTheme.colorScheme.surfaceContainerHighest,
                        contentColor = MaterialTheme.colorScheme.onSurface) {
                        Box(Modifier.heightIn(min = 32.dp).padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                            Text(translatedTagName(source, label, "", true, translation.pageOverride, prefs),
                                style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Medium),
                                maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        }
        if (canReadComments) {
            item(key = "comments-header") {
                Spacer(Modifier.height(12.dp))
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Spacer(Modifier.height(8.dp))
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    val count = commentPage.total ?: commentPage.rows.size.takeIf { it > 0 && !commentPage.more }
                    val heading = count?.let {
                        prefs.tr("评论 · {count}", mapOf("count" to it.toString()))
                    } ?: prefs.tr("评论")
                    Text(heading, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                    IconButton(enabled = !commentPage.loading, onClick = { commentPage.refresh(commentPage.order) }) {
                        Icon(painterResource(R.drawable.refresh_action), prefs.tr("刷新"))
                    }
                }
                if (commentPage.sorts.isNotEmpty()) {
                    Row(
                        Modifier.horizontalScroll(rememberScrollState()).selectableGroup(),
                        horizontalArrangement = Arrangement.spacedBy(ParkGap.m),
                    ) {
                        for ((index, sort) in commentPage.sorts.withIndex()) {
                            val value = sort.getString("value")
                            ParkTab(
                                commentCopy.text(sort.optString("label", value), emptyMap()),
                                selected = commentPage.order == value || (commentPage.order == "default" && index == 0),
                            ) { commentPage.refresh(value) }
                        }
                    }
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                }
                Spacer(Modifier.height(4.dp))
            }
            items(commentRoots, key = { "comment:" + it.getString("id") }) { comment ->
                Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
                    CommentRow(
                        comment, commentChildren, emptySet(), images, prefs, translating,
                        { url -> navigate(JSONObject().put("type", "link").put("url", url)) },
                    ) { row, replies ->
                        replyStack.add(CommentPage(row.getString("id"), replies))
                    }
                    Spacer(Modifier.height(10.dp))
                    HorizontalDivider(
                        thickness = 0.5.dp,
                        color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f),
                    )
                }
            }
            item(key = "comments-footer") {
                Box(Modifier.fillMaxWidth().padding(vertical = 12.dp), contentAlignment = Alignment.Center) {
                    when {
                        commentPage.loading -> CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.5.dp)
                        commentPage.failure != null -> SourceReadFailure(source, commentPage.failure!!, prefs) {
                            if (commentPage.more) commentPage.request() else commentPage.refresh(commentPage.order)
                        }
                        commentPage.more -> TextButton(onClick = { commentPage.request() }) {
                            Text(prefs.tr("加载更多"))
                        }
                        commentPage.rows.isEmpty() -> Text(
                            prefs.tr("暂无评论"),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}
