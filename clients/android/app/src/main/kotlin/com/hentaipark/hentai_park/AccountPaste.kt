package com.hentaipark.hentai_park

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

private fun normalizeCookieHeaderInput(text: String): String {
    val stripped = text.trim()
    val withoutPrefix = if (stripped.regionMatches(0, "cookie:", 0, 7, ignoreCase = true)) {
        stripped.substring(7).trim()
    } else stripped
    val pairs = linkedMapOf<String, String>()
    for (part in withoutPrefix.split(';', '\n', '\r')) {
        val eq = part.indexOf('=')
        if (eq <= 0) continue
        val name = part.substring(0, eq).trim()
        val value = part.substring(eq + 1).trim()
        if (name.isEmpty() || value.isEmpty()) continue
        if (name.equals("path", true) || name.equals("domain", true) || name.equals("expires", true) ||
            name.equals("max-age", true) || name.equals("samesite", true) || name.equals("priority", true)) continue
        if (name.all { c -> c in '0'..'9' || c in 'A'..'Z' || c in 'a'..'z' || c in "!#$%&'*+-.^_`|~" }) {
            pairs[name] = value
        }
    }
    return pairs.entries.joinToString("; ") { "${it.key}=${it.value}" }
}

internal fun pastedAccountFields(
    raw: String,
    keys: List<String>,
    kind: String,
    requiredKeys: List<String> = keys,
): Map<String, String> {
    val text = raw.trim()
    if (text.isEmpty() || keys.isEmpty() || text.length > 262144) return emptyMap()
    if (kind == "session" && keys.size == 1) return mapOf(keys.first() to text)

    // 单字段整串 Cookie（如南+ 的 fields: [{ key: 'cookie' }]）直接识别整串 Cookie、Cookie: 头或 JSON 导出。
    if (kind == "cookies" && keys.size == 1 && keys[0].equals("cookie", ignoreCase = true)) {
        val parsed = runCatching { JSONTokener(text).nextValue() }.getOrNull()
        val joined = when (parsed) {
            is JSONArray -> buildList {
                for (i in 0 until parsed.length()) {
                    val row = parsed.optJSONObject(i) ?: continue
                    val n = row.optString("name").trim()
                    val v = row.optString("value").trim()
                    if (n.isNotEmpty() && v.isNotEmpty()) add("$n=$v")
                }
            }.joinToString("; ")
            is JSONObject -> buildList {
                val iter = parsed.keys()
                while (iter.hasNext()) {
                    val n = iter.next().trim()
                    val v = parsed.opt(n)
                    if (n.isNotEmpty() && (v is String || v is Number)) {
                        val s = v.toString().trim()
                        if (s.isNotEmpty()) add("$n=$s")
                    }
                }
            }.joinToString("; ")
            else -> normalizeCookieHeaderInput(text)
        }
        return if (joined.isNotEmpty()) mapOf(keys[0] to joined) else emptyMap()
    }

    val values = mutableMapOf<String, String>()
    when (val data = runCatching { JSONTokener(text).nextValue() }.getOrNull()) {
        is JSONObject -> for (key in keys) {
            val value = data.opt(key)
            if (value is String || value is Number) values[key] = value.toString()
        }
        is JSONArray -> if (kind == "cookies") for (i in 0 until data.length()) {
            val row = data.optJSONObject(i) ?: continue
            val key = row.optString("name")
            if (key in keys && row.opt("value") is String) values[key] = row.getString("value")
        }
    }
    if (values.isNotEmpty()) return values
    val matches = keys.mapNotNull { key ->
        Regex(Regex.escape(key) + "[\"']?\\s*[:=：]\\s*[\"']?", RegexOption.IGNORE_CASE).find(text)?.let { key to it.range }
    }.sortedBy { it.second.first }
    for ((index, hit) in matches.withIndex()) {
        val start = hit.second.last + 1
        val end = matches.getOrNull(index + 1)?.second?.first ?: text.length
        if (start > end) continue
        val rest = text.substring(start, end)
        val field = if (kind == "cookies") rest.takeWhile { !it.isWhitespace() && it != ';' && it != ',' } else rest
        val value = field.trimEnd { it.isWhitespace() || it == ';' || it == ',' }.trim('"', '\'')
        if (value.isNotEmpty()) values[hit.first] = value
    }
    if (values.isNotEmpty()) return values
    if (kind == "cookies") {
        // 剪贴板是纯单个 Token（如 X 的 auth_token、LINUX DO 的 _t、Pixiv 的 PHPSESSID），直接填入唯一必填字段。
        val singleTarget = requiredKeys.singleOrNull() ?: keys.singleOrNull()
        val bareToken = text.trim('"', '\'', ';', ',')
        if (singleTarget != null && bareToken.length >= 16 &&
            bareToken.none { it.isWhitespace() || it == '=' || it == ';' || it == ':' }) {
            return mapOf(singleTarget to bareToken)
        }
        return emptyMap()
    }
    if (keys.size == 1) return mapOf(keys[0] to text)
    val lines = text.lines().map(String::trim).filter(String::isNotEmpty)
    if (lines.size > 1) return mapOf(keys[0] to lines[0], keys[1] to lines[1])
    val pair = Regex("""^(\S+?)\s*[/:：\s]\s*(\S.*)$""").matchEntire(text) ?: return emptyMap()
    return mapOf(keys[0] to pair.groupValues[1], keys[1] to pair.groupValues[2].trim())
}
