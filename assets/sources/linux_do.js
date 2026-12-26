/*
 * LINUX DO (Discourse community forum).
 * Uses browser network mode so Cloudflare challenges pass transparently and session cookies sync cleanly.
 * Features dedicated tag feeds (人工智能, 纯水), category boards, topic reader, inline paginated floor replies,
 * clickable tag navigation, search, and WebView automatic login via `_t`.
 */
(function () {
  'use strict';

  const HOME = 'https://linux.do';
  const PAGE_SIZE = 20;
  const TOPIC_CACHE_TTL_MS = 30_000;
  const TOPIC_CACHE_MAX = 12;
  const topicCache = new Map();

  function getCachedTopic(key) {
    const hit = topicCache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.ts > TOPIC_CACHE_TTL_MS) {
      topicCache.delete(key);
      return null;
    }
    return hit.data;
  }

  function setCachedTopic(key, data) {
    if (!data || typeof data !== 'object') return;
    if (topicCache.has(key)) topicCache.delete(key);
    topicCache.set(key, { ts: Date.now(), data });
    while (topicCache.size > TOPIC_CACHE_MAX) {
      const oldest = topicCache.keys().next().value;
      if (oldest === undefined) break;
      topicCache.delete(oldest);
    }
  }

  const SORT_OPTION = {
    key: 'order',
    label: '排序',
    type: 'select',
    default: 'latest',
    values: [
      { value: 'latest', label: '最新回复' },
      { value: 'top_weekly', label: '本周热门' },
      { value: 'top_monthly', label: '本月热门' },
      { value: 'top_all', label: '总榜热门' },
    ],
  };

  const TAG_PRESETS = [
    { value: '人工智能', label: '人工智能' },
    { value: '纯水', label: '纯水' },
    { value: 'Claude', label: 'Claude' },
    { value: 'OpenAI', label: 'OpenAI' },
    { value: 'Gemini', label: 'Gemini' },
    { value: 'DeepSeek', label: 'DeepSeek' },
    { value: '开源', label: '开源' },
    { value: '经验分享', label: '经验分享' },
    { value: '快问快答', label: '快问快答' },
    { value: '抽奖', label: '抽奖' },
    { value: '前沿快讯', label: '前沿快讯' },
    { value: '国产替代', label: '国产替代' },
  ];

  const CATEGORY_MAP = {
    develop: { id: 4, slug: 'develop', label: '开发调优' },
    gossip: { id: 11, slug: 'gossip', label: '搞七捻三' },
    news: { id: 34, slug: 'news', label: '前沿快讯' },
    resource: { id: 14, slug: 'resource', label: '资源荟萃' },
    welfare: { id: 36, slug: 'welfare', label: '福利羊毛' },
  };

  const CATEGORY_NAMES = {
    4: '开发调优',
    11: '搞七捻三',
    14: '资源荟萃',
    34: '前沿快讯',
    36: '福利羊毛',
  };

  function validTid(value) {
    const id = String(value || '').trim();
    if (!/^[1-9]\d{0,11}$/.test(id)) throw Park.error('CONFIG', '帖子编号无效');
    return id;
  }

  function validPage(value) {
    const page = Number(value ?? 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000) {
      throw Park.error('CONFIG', '分页参数无效');
    }
    return page;
  }

  function formatDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16).replace('T', ' ');
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function formatRelativeTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
    if (diffSec < 60) return '刚刚';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`;
    if (diffSec < 172800) return '昨天';
    const pad = n => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function decodeHtmlEntities(str) {
    return String(str || '')
      .replace(/&quot;/g, '"')
      .replace(/&#34;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  // 移植自 FluxDo PreloadedHtmlParser：当页面返回 HTML 时直接提取 <script id="data-preloaded"> 中的预加载 JSON。
  function extractPreloadedJson(html) {
    if (!html || typeof html !== 'string') return null;
    let raw = null;
    const scriptMatch = /<script\b[^>]*\bid=["']data-preloaded["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
    if (scriptMatch && scriptMatch[1]) {
      raw = scriptMatch[1].trim();
    } else {
      const attrMatch = /\bdata-preloaded=(["'])([\s\S]*?)\1/i.exec(html);
      if (attrMatch && attrMatch[2]) {
        raw = decodeHtmlEntities(attrMatch[2].trim());
      }
    }
    if (!raw) return null;
    try {
      const outer = JSON.parse(raw);
      if (!outer || typeof outer !== 'object') return null;
      const decoded = {};
      for (const [k, v] of Object.entries(outer)) {
        if (typeof v === 'string') {
          try { decoded[k] = JSON.parse(v); } catch (_) { decoded[k] = v; }
        } else {
          decoded[k] = v;
        }
      }
      return decoded;
    } catch (_) {
      return null;
    }
  }

  function cleanUrl(raw, allowAvatar = false) {
    if (!raw) return '';
    const s = String(raw).trim();
    if (!s || /^(?:data:|javascript:|about:)/i.test(s)) return '';
    if (!allowAvatar && /\/images\/emoji\/|\/user_avatar\/|\/letter_avatar_proxy\//i.test(s)) return '';
    try {
      const u = new URL(s, HOME);
      if (u.protocol === 'http:') u.protocol = 'https:';
      if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return '';
      return u.href;
    } catch (_) {
      return '';
    }
  }

  function avatarUrl(template) {
    if (!template) return '';
    return cleanUrl(String(template).replace('{size}', '96'), true);
  }

  function toJsonEndpoint(rawUrl) {
    let u;
    try {
      u = new URL(String(rawUrl || ''), HOME);
    } catch (_) {
      throw Park.error('CONFIG', '分页参数无效');
    }
    if (!u.hostname.toLowerCase().endsWith('linux.do')) {
      throw Park.error('CONFIG', '分页参数无效');
    }
    if (!u.pathname.endsWith('.json')) {
      u.pathname = u.pathname.replace(/\/+$/, '') + '.json';
    }
    return u.pathname + u.search;
  }

  function parseCookedBlocks(html) {
    const blocks = [];
    if (!html) return blocks;
    const doc = Park.html.parse(`<div id="__ld_root">${html}</div>`);
    const root = doc.querySelector('#__ld_root') || doc.body || doc;
    const seenImages = new Set();

    function pushText(raw) {
      const cleaned = String(raw || '')
        .replace(/\r/g, '')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      if (!cleaned) return;
      if (blocks.length > 0 && blocks[blocks.length - 1].type === 'text') {
        blocks[blocks.length - 1].text += '\n\n' + cleaned;
      } else {
        blocks.push({ type: 'text', text: cleaned });
      }
    }

    function pushImage(url) {
      if (!url || seenImages.has(url)) return;
      seenImages.add(url);
      blocks.push({ type: 'image', url });
    }

    function extractNodeText(el) {
      let out = '';
      for (const child of el.childNodes || []) {
        if (child.nodeType === 3) {
          out += child.textContent || '';
        } else if (child.nodeType === 1) {
          const tag = String(child.tagName || '').toLowerCase();
          if (tag === 'br') {
            out += '\n';
          } else if (tag === 'img') {
            const alt = child.getAttribute('alt') || '';
            if (child.classList?.contains('emoji') && alt) out += alt;
          } else if (tag === 'a') {
            const href = child.getAttribute('href') || '';
            const label = Park.html.text(child);
            if (/^https?:\/\//i.test(href) && label && !label.includes(href)) {
              out += `${label} (${href})`;
            } else {
              out += label || href;
            }
          } else if (tag === 'li') {
            out += '\n• ' + extractNodeText(child).trim();
          } else if (tag === 'pre') {
            out += '\n' + (child.textContent || '').trim() + '\n';
          } else if (tag === 'blockquote') {
            const qt = extractNodeText(child).trim();
            if (qt) out += '\n> ' + qt.replace(/\n/g, '\n> ') + '\n';
          } else {
            out += extractNodeText(child);
          }
        }
      }
      return out;
    }

    function walk(node) {
      for (const child of node.childNodes || []) {
        if (child.nodeType === 3) {
          pushText(child.textContent);
          continue;
        }
        if (child.nodeType !== 1) continue;
        const tag = String(child.tagName || '').toLowerCase();
        if (['script', 'style', 'noscript', 'svg'].includes(tag)) continue;
        if (child.classList?.contains('meta') || child.classList?.contains('lightbox-wrapper')) {
          const a = child.querySelector('a.lightbox[href]');
          const img = child.querySelector('img');
          const imgUrl = cleanUrl(
            a?.getAttribute('href') || img?.getAttribute('data-original-src') || img?.getAttribute('src'),
          );
          if (imgUrl) pushImage(imgUrl);
          continue;
        }
        if (tag === 'img') {
          if (child.classList?.contains('emoji')) {
            const alt = child.getAttribute('alt') || '';
            if (alt) pushText(alt);
          } else {
            const imgUrl = cleanUrl(child.getAttribute('data-original-src') || child.getAttribute('src'));
            if (imgUrl) pushImage(imgUrl);
          }
          continue;
        }
        if (tag === 'pre') {
          const codeText = (child.textContent || '').replace(/\r/g, '').trim();
          if (codeText) blocks.push({ type: 'code', text: codeText });
          continue;
        }
        if (tag === 'blockquote' || child.classList?.contains('quote')) {
          const qt = extractNodeText(child).replace(/\r/g, '').trim();
          if (qt) blocks.push({ type: 'quote', text: qt });
          continue;
        }
        if (/^h[1-6]$/.test(tag)) {
          const headingText = extractNodeText(child).trim();
          if (headingText) blocks.push({ type: 'heading', text: headingText });
          continue;
        }
        if (child.querySelector && child.querySelector('img:not(.emoji), .lightbox-wrapper')) {
          walk(child);
          continue;
        }
        if (['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'table', 'div', 'section', 'article'].includes(tag)) {
          pushText(extractNodeText(child));
        } else {
          walk(child);
        }
      }
    }

    walk(root);
    return blocks;
  }

  function topicToItem(topic, userMap) {
    if (!topic || !topic.id || !topic.title) return null;
    const id = String(topic.id);
    const posters = Array.isArray(topic.posters) ? topic.posters : [];
    const opPoster = posters.find(p => String(p.description || '').includes('Original') || String(p.description || '').includes('原始')) || posters[0];
    const opUser = opPoster && userMap.get(opPoster.user_id);
    const author = opUser ? (opUser.name || opUser.username) : '';
    const catName = CATEGORY_NAMES[topic.category_id] || '';
    const tags = Array.isArray(topic.tags)
      ? topic.tags.map(t => (typeof t === 'string' ? t : t?.name || '')).filter(Boolean)
      : [];
    const replies = Math.max(0, Number(topic.posts_count || 1) - 1);
    const views = Number(topic.views || 0);
    const likes = Number(topic.like_count || 0);
    const dateText = formatDate(topic.bumped_at || topic.last_posted_at || topic.created_at);
    const relTime = formatRelativeTime(topic.bumped_at || topic.last_posted_at || topic.created_at);

    const parts = [];
    if (catName) parts.push(`[${catName}]`);
    if (author) parts.push(author);
    if (tags.length) parts.push(tags.slice(0, 3).map(t => '#' + t).join(' '));
    parts.push('💬' + replies);
    if (likes > 0) parts.push('❤' + likes);
    if (views > 0) parts.push('👁' + views);
    if (relTime) parts.push(relTime);

    return {
      id,
      title: String(topic.title),
      cover: cleanUrl(topic.image_url),
      subtitle: parts.join(' · '),
      uploaded: dateText,
      tags,
      mediaKind: 'article',
      commentsAvailable: true,
    };
  }

  function parseTopicListResponse(data, page) {
    const list = data?.topic_list;
    if (!list || !Array.isArray(list.topics)) {
      throw Park.error('PARSE', '话题列表解析失败');
    }
    const userMap = new Map();
    for (const u of Array.isArray(data.users) ? data.users : []) {
      if (u && u.id != null) userMap.set(u.id, u);
    }
    const items = [];
    const seen = new Set();
    for (const topic of list.topics) {
      if (topic.pinned_globally && page === 1 && list.topics.length > 5) continue;
      const item = topicToItem(topic, userMap);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    let nextCursor = null;
    if (typeof list.more_topics_url === 'string' && list.more_topics_url.trim()) {
      try {
        nextCursor = toJsonEndpoint(list.more_topics_url.trim());
      } catch (_) {}
    }
    return {
      items,
      page,
      hasNext: !!nextCursor,
      ...(nextCursor ? { cursor: nextCursor } : {}),
    };
  }

  function buildOrderSuffix(order) {
    switch (order) {
      case 'top_weekly': return '/l/top.json?period=weekly';
      case 'top_monthly': return '/l/top.json?period=monthly';
      case 'top_all': return '/l/top.json?period=all';
      default: return '/l/latest.json';
    }
  }

  function extractTokenFromInput(raw) {
    const str = String(raw || '').trim();
    if (!str) return '';
    if (str.startsWith('[') || str.startsWith('{')) {
      try {
        const data = JSON.parse(str);
        if (Array.isArray(data)) {
          const hit = data.find(r => r && String(r.name || '').trim() === '_t' && r.value);
          if (hit) return String(hit.value).trim();
        } else if (data && typeof data === 'object' && data._t) {
          return String(data._t).trim();
        }
      } catch (_) {}
    }
    const m = /(?:^|[;\s])_t=([^;\r\n\s]+)/.exec(str);
    if (m) return m[1].trim();
    if (!/[;\s=]/.test(str) && str.length >= 16) return str;
    return '';
  }

  Park.register({
    key: 'linux_do',
    name: 'LINUX DO',
    version: '0.0.6',
    minAppVersion: '0.13.6',
    type: 'article',
    category: 'forum',
    browseLayout: 'list',
    color: '#2B7DE9',
    language: 'zh',
    homepage: HOME,
    domains: ['linux.do'],
    network: {
      mode: 'browser',
      origin: HOME,
      vpnHint: false,
    },
    media: { mode: 'native', scope: 'session', origin: HOME },
    imageHeaders: { Referer: HOME + '/' },
    description: 'LINUX DO 社区论坛，内置人工智能与纯水等常用标签、板块浏览与楼层回帖阅读',
    linkPatterns: [
      'linux\\.do/t/(?:[^/]+/)?(\\d+)',
    ],
    idPattern: '^([1-9]\\d{0,11})$',
    idExample: '100000',
    defaultFeed: 'ai',
    settings: [
      {
        key: 'customTag',
        label: '自定义标签（用于“更多标签”页）',
        type: 'text',
        default: '',
      },
    ],
    account: {
      type: 'cookies',
      title: 'LINUX DO 账号',
      required: false,
      hint: '推荐使用「网页登录」，登录完成后会自动同步 _t 登录态并解锁受限板块（如搞七捻三、高信任等级话题）。',
      loginUrl: HOME + '/login',
      loginDomains: ['github.com', 'accounts.google.com', 'connect.linux.do'],
      cookieUrl: HOME + '/',
      requiredCookies: ['_t'],
      fields: [{ key: '_t', label: '_t (Cookie)', secret: true }],
      async login(values) {
        const raw = String(values && values._t || '').trim();
        if (raw.startsWith('otp:')) {
          // 移植自 FluxDo UserApiKeyService.redeemOtp：用一次性 OTP 兑换正式 _t Cookie 并立即吊销零权限临时 key。
          const parts = raw.split(':');
          const otp = (parts[1] || '').trim();
          const apiKey = (parts[2] || '').trim();
          if (!/^[0-9a-fA-F]+$/.test(otp)) {
            throw Park.error('LOGIN_REQUIRED', '未检测到有效登录状态，请使用网页登录或检查 _t Cookie');
          }
          const csrfRes = await this.http.get(HOME + '/session/csrf', {
            timeout: 25000,
            headers: {
              Accept: 'application/json, text/javascript, */*; q=0.01',
              'X-Requested-With': 'XMLHttpRequest',
            },
          });
          const csrfBody = String(csrfRes.body || '');
          const csrfCf = String(csrfRes.headers?.['cf-mitigated'] || csrfRes.headers?.['Cf-Mitigated'] || '').toLowerCase() === 'challenge';
          if (csrfCf || /Just a moment|cf-challenge|_cf_chl_opt|challenges\.cloudflare\.com/i.test(csrfBody)) {
            throw Park.error('CONFIRM_REQUIRED', '站点需要在浏览器中确认后访问', { url: HOME + '/challenge', status: csrfRes.status });
          }
          let csrf = '';
          try { csrf = csrfRes.json()?.csrf || ''; } catch (_) {}
          if (!csrf) {
            throw Park.error('LOGIN_REQUIRED', '未检测到有效登录状态，请使用网页登录或检查 _t Cookie (otp_csrf_http_' + csrfRes.status + ')');
          }
          const otpRes = await this.http.post(HOME + '/session/otp/' + otp, {
            timeout: 25000,
            body: '',
            headers: {
              'X-CSRF-Token': csrf,
              'X-Requested-With': 'XMLHttpRequest',
              Accept: 'application/json, text/plain, */*',
            },
          });
          const otpBody = String(otpRes.body || '');
          const otpCf = String(otpRes.headers?.['cf-mitigated'] || otpRes.headers?.['Cf-Mitigated'] || '').toLowerCase() === 'challenge';
          if (otpCf || /Just a moment|cf-challenge|_cf_chl_opt|challenges\.cloudflare\.com/i.test(otpBody)) {
            throw Park.error('CONFIRM_REQUIRED', '站点需要在浏览器中确认后访问', { url: HOME + '/challenge', status: otpRes.status });
          }
          if (otpRes.status >= 400) {
            throw Park.error('LOGIN_REQUIRED', 'OTP 授权兑换失败，请重新点击浏览器一键授权 (otp_http_' + otpRes.status + ')');
          }
          if (apiKey) {
            try {
              await this.http.post(HOME + '/user-api-key/revoke', {
                timeout: 15000,
                body: '',
                headers: {
                  'User-Api-Key': apiKey,
                  Accept: 'application/json, */*',
                },
              });
            } catch (_) {}
          }
          const st = await this.fetchSession();
          if (!st.loggedIn) {
            throw Park.error('LOGIN_REQUIRED', '未检测到有效登录状态，请使用网页登录或检查 _t Cookie (otp_no_session)');
          }
          return { name: st.name };
        }
        const token = extractTokenFromInput(raw);
        if (token) {
          await this.cookies.set(HOME + '/', { _t: token });
        }
        const st = await this.fetchSession();
        if (!st.loggedIn) {
          throw Park.error('LOGIN_REQUIRED', '未检测到有效登录状态，请使用网页登录或检查 _t Cookie');
        }
        return { name: st.name };
      },
      async logout() {
        await this.cookies.clear(HOME + '/');
      },
      async status() {
        return this.fetchSession();
      },
    },
    feeds: [
      { key: 'ai', label: '人工智能', options: [SORT_OPTION] },
      { key: 'water', label: '纯水', options: [SORT_OPTION] },
      { key: 'latest', label: '最新主题' },
      {
        key: 'top',
        label: '热门排行',
        options: [
          {
            key: 'period',
            label: '周期',
            type: 'select',
            default: 'daily',
            values: [
              { value: 'daily', label: '今日' },
              { value: 'weekly', label: '本周' },
              { value: 'monthly', label: '本月' },
              { value: 'quarterly', label: '本季' },
              { value: 'yearly', label: '年度' },
            ],
          },
        ],
      },
      { key: 'develop', label: '开发调优', options: [SORT_OPTION] },
      { key: 'gossip', label: '搞七捻三', options: [SORT_OPTION] },
      { key: 'news', label: '前沿快讯', options: [SORT_OPTION] },
      { key: 'resource', label: '资源荟萃', options: [SORT_OPTION] },
      { key: 'welfare', label: '福利羊毛', options: [SORT_OPTION] },
      {
        key: 'tag',
        label: '更多标签',
        options: [
          {
            key: 'tagName',
            label: '标签',
            type: 'select',
            default: '人工智能',
            values: TAG_PRESETS,
          },
          SORT_OPTION,
        ],
      },
    ],
    searchHint: '搜索 LINUX DO 话题，可配合标签筛选',
    searchFilters: [
      {
        key: 'tag',
        label: '标签筛选',
        type: 'select',
        default: '',
        values: [{ value: '', label: '全部标签' }, ...TAG_PRESETS],
      },
      {
        key: 'order',
        label: '排序',
        type: 'select',
        default: '',
        values: [
          { value: '', label: '综合相关' },
          { value: 'latest', label: '最新发布' },
          { value: 'likes', label: '点赞最多' },
          { value: 'views', label: '浏览最多' },
        ],
      },
    ],
    i18n: {
      'zh-Hant': {
        'LINUX DO 社区论坛，内置人工智能与纯水等常用标签、板块浏览与楼层回帖阅读': 'LINUX DO 社群論壇，內建人工智慧與純水等常用標籤、板塊瀏覽與樓層回帖閱讀',
        '自定义标签（用于“更多标签”页）': '自訂標籤（用於「更多標籤」頁）',
        'LINUX DO 账号': 'LINUX DO 帳號',
        '推荐使用「网页登录」，登录完成后会自动同步 _t 登录态并解锁受限板块（如搞七捻三、高信任等级话题）。': '推薦使用「網頁登入」，登入後會自動同步 _t 並解鎖受限板塊。',
        '人工智能': '人工智慧', '纯水': '純水', '最新主题': '最新主題', '热门排行': '熱門排行',
        '开发调优': '開發調優', '搞七捻三': '搞七捻三', '前沿快讯': '前沿快訊', '资源荟萃': '資源薈萃',
        '福利羊毛': '福利羊毛', '更多标签': '更多標籤', '标签': '標籤', '排序': '排序',
        '最新回复': '最新回覆', '本周热门': '本週熱門', '本月热门': '本月熱門', '总榜热门': '總榜熱門',
        '周期': '週期', '今日': '今日', '本周': '本週', '本月': '本月', '本季': '本季', '年度': '年度',
        '开源': '開源', '经验分享': '經驗分享', '快问快答': '快問快答', '抽奖': '抽獎', '国产替代': '國產替代',
        '搜索 LINUX DO 话题，可配合标签筛选': '搜尋 LINUX DO 話題，可搭配標籤篩選',
        '标签筛选': '標籤篩選', '全部标签': '全部標籤', '综合相关': '綜合相關', '最新发布': '最新發布',
        '点赞最多': '按讚最多', '浏览最多': '瀏覽最多', '全部回帖': '全部回帖', '只看楼主': '只看樓主',
        '帖子编号无效': '帖子編號無效', '分页参数无效': '分頁參數無效', '话题列表解析失败': '話題列表解析失敗',
        '未检测到有效登录状态，请使用网页登录或检查 _t Cookie': '未偵測到有效登入狀態，請使用網頁登入或檢查 _t Cookie',
        '该话题或板块需要登录 LINUX DO 账号后查看': '該話題或板塊需要登入 LINUX DO 帳號後查看',
        '当前账号权限不足以查看此内容': '目前帳號權限不足以查看此內容',
        '话题不存在或已被删除': '話題不存在或已被刪除', '帖子正文解析失败': '帖子正文解析失敗',
        '请求过于频繁，请稍后再试': '請求過於頻繁，請稍後再試',
      },
      en: {
        'LINUX DO 社区论坛，内置人工智能与纯水等常用标签、板块浏览与楼层回帖阅读': 'LINUX DO Discourse forum with AI & casual tags, categories, and inline replies',
        '自定义标签（用于“更多标签”页）': 'Custom tag (for More Tags feed)',
        'LINUX DO 账号': 'LINUX DO Account',
        '推荐使用「网页登录」，登录完成后会自动同步 _t 登录态并解锁受限板块（如搞七捻三、高信任等级话题）。': 'Use Web Sign-in to auto-sync your _t session and unlock member-only categories.',
        '人工智能': 'AI', '纯水': 'Casual', '最新主题': 'Latest', '热门排行': 'Top',
        '开发调优': 'Dev', '搞七捻三': 'Lounge', '前沿快讯': 'News', '资源荟萃': 'Resources',
        '福利羊毛': 'Deals', '更多标签': 'More Tags', '标签': 'Tag', '排序': 'Sort',
        '最新回复': 'Latest', '本周热门': 'Top Weekly', '本月热门': 'Top Monthly', '总榜热门': 'Top All-time',
        '周期': 'Period', '今日': 'Daily', '本周': 'Weekly', '本月': 'Monthly', '本季': 'Quarterly', '年度': 'Yearly',
        '开源': 'Open Source', '经验分享': 'Guides', '快问快答': 'Q&A', '抽奖': 'Giveaway', '国产替代': 'Local Alt',
        '搜索 LINUX DO 话题，可配合标签筛选': 'Search LINUX DO topics with optional tag filter',
        '标签筛选': 'Tag Filter', '全部标签': 'All Tags', '综合相关': 'Relevance', '最新发布': 'Latest',
        '点赞最多': 'Most Liked', '浏览最多': 'Most Viewed', '全部回帖': 'All Replies', '只看楼主': 'OP Only',
        '帖子编号无效': 'Invalid topic ID', '分页参数无效': 'Invalid page', '话题列表解析失败': 'Failed to parse topic list',
        '未检测到有效登录状态，请使用网页登录或检查 _t Cookie': 'Not signed in; use Web Sign-in or check _t Cookie',
        '该话题或板块需要登录 LINUX DO 账号后查看': 'Sign in to LINUX DO to view this topic or category',
        '当前账号权限不足以查看此内容': 'Your trust level or permissions cannot access this topic',
        '话题不存在或已被删除': 'Topic not found or deleted', '帖子正文解析失败': 'Failed to parse topic content',
        '请求过于频繁，请稍后再试': 'Rate limited, please retry shortly',
      },
      ja: {
        'LINUX DO 社区论坛，内置人工智能与纯水等常用标签、板块浏览与楼层回帖阅读': 'LINUX DO フォーラム。AI・雑談タグ、カテゴリ閲覧、返信表示に対応',
        '自定义标签（用于“更多标签”页）': 'カスタムタグ', 'LINUX DO 账号': 'LINUX DO アカウント',
        '推荐使用「网页登录」，登录完成后会自动同步 _t 登录态并解锁受限板块（如搞七捻三、高信任等级话题）。': 'ウェブログインで _t を自動同期し、限定カテゴリを閲覧できます。',
        '人工智能': 'AI', '纯水': '雑談', '最新主题': '最新', '热门排行': '人気',
        '开发调优': '開発', '搞七捻三': 'ラウンジ', '前沿快讯': 'ニュース', '资源荟萃': 'リソース',
        '福利羊毛': 'お得情報', '更多标签': 'その他のタグ', '标签': 'タグ', '排序': '並び替え',
        '最新回复': '最新順', '本周热门': '週間人気', '本月热门': '月間人気', '总榜热门': '累計人気',
        '周期': '期間', '今日': '今日', '本周': '今週', '本月': '今月', '本季': '四半期', '年度': '年間',
        '开源': 'OSS', '经验分享': 'ノウハウ', '快问快答': 'Q&A', '抽奖': '抽選', '国产替代': '代替ツール',
        '搜索 LINUX DO 话题，可配合标签筛选': 'LINUX DO のトピックを検索',
        '标签筛选': 'タグ絞り込み', '全部标签': 'すべてのタグ', '综合相关': '関連度', '最新发布': '新着順',
        '点赞最多': 'いいね順', '浏览最多': '閲覧数順', '全部回帖': 'すべての返信', '只看楼主': 'スレ主のみ',
        '帖子编号无效': '無効なトピックID', '分页参数无效': '無効なページ', '话题列表解析失败': '一覧の解析に失敗しました',
        '未检测到有效登录状态，请使用网页登录或检查 _t Cookie': 'ログイン状態を確認できませんでした',
        '该话题或板块需要登录 LINUX DO 账号后查看': '閲覧には LINUX DO へのログインが必要です',
        '当前账号权限不足以查看此内容': '閲覧権限が不足しています',
        '话题不存在或已被删除': 'トピックが見つかりません', '帖子正文解析失败': '本文の解析に失敗しました',
        '请求过于频繁，请稍后再试': 'リクエストが多すぎます。しばらくしてから再試行してください',
      },
      ko: {
        'LINUX DO 社区论坛，内置人工智能与纯水等常用标签、板块浏览与楼层回帖阅读': 'LINUX DO 커뮤니티 포럼 (AI 및 자유 잡담 태그 지원)',
        '自定义标签（用于“更多标签”页）': '사용자 지정 태그', 'LINUX DO 账号': 'LINUX DO 계정',
        '推荐使用「网页登录」，登录完成后会自动同步 _t 登录态并解锁受限板块（如搞七捻三、高信任等级话题）。': '웹 로그인으로 _t 세션을 자동 동기화하세요.',
        '人工智能': 'AI', '纯水': '자유/잡담', '最新主题': '최신', '热门排行': '인기',
        '开发调优': '개발', '搞七捻三': '라운지', '前沿快讯': '뉴스', '资源荟萃': '리소스',
        '福利羊毛': '혜택', '更多标签': '더 많은 태그', '标签': '태그', '排序': '정렬',
        '最新回复': '최신순', '本周热门': '주간 인기', '本月热门': '월간 인기', '总榜热门': '전체 인기',
        '周期': '기간', '今日': '오늘', '本周': '이번 주', '本月': '이번 달', '本季': '분기', '年度': '연간',
        '开源': '오픈소스', '经验分享': '경험 공유', '快问快答': 'Q&A', '抽奖': '추첨', '国产替代': '대체품',
        '搜索 LINUX DO 话题，可配合标签筛选': 'LINUX DO 주제 검색',
        '标签筛选': '태그 필터', '全部标签': '모든 태그', '综合相关': '관련순', '最新发布': '최신순',
        '点赞最多': '좋아요순', '浏览最多': '조회수순', '全部回帖': '전체 댓글', '只看楼主': '작성자만',
        '帖子编号无效': '잘못된 주제 ID', '分页参数无效': '잘못된 페이지', '话题列表解析失败': '목록 파싱 실패',
        '未检测到有效登录状态，请使用网页登录或检查 _t Cookie': '로그인 상태를 확인할 수 없습니다',
        '该话题或板块需要登录 LINUX DO 账号后查看': '로그인이 필요한 콘텐츠입니다',
        '当前账号权限不足以查看此内容': '접근 권한이 부족합니다',
        '话题不存在或已被删除': '게시글을 찾을 수 없습니다', '帖子正文解析失败': '본문 파싱 실패',
        '请求过于频繁，请稍后再试': '요청이 너무 많습니다. 잠시 후 다시 시도하세요',
      },
      es: {
        'LINUX DO 社区论坛，内置人工智能与纯水等常用标签、板块浏览与楼层回帖阅读': 'Foro LINUX DO con etiquetas de IA y charla, categorías y respuestas',
        '自定义标签（用于“更多标签”页）': 'Etiqueta personalizada', 'LINUX DO 账号': 'Cuenta de LINUX DO',
        '推荐使用「网页登录」，登录完成后会自动同步 _t 登录态并解锁受限板块（如搞七捻三、高信任等级话题）。': 'Usa inicio web para sincronizar _t automáticamente.',
        '人工智能': 'IA', '纯水': 'Charla', '最新主题': 'Recientes', '热门排行': 'Populares',
        '开发调优': 'Desarrollo', '搞七捻三': 'Salón', '前沿快讯': 'Noticias', '资源荟萃': 'Recursos',
        '福利羊毛': 'Ofertas', '更多标签': 'Más etiquetas', '标签': 'Etiqueta', '排序': 'Orden',
        '最新回复': 'Recientes', '本周热门': 'Top semanal', '本月热门': 'Top mensual', '总榜热门': 'Top general',
        '周期': 'Periodo', '今日': 'Hoy', '本周': 'Semana', '本月': 'Mes', '本季': 'Trimestre', '年度': 'Año',
        '开源': 'Código abierto', '经验分享': 'Guías', '快问快答': 'P&R', '抽奖': 'Sorteo', '国产替代': 'Alternativas',
        '搜索 LINUX DO 话题，可配合标签筛选': 'Buscar temas en LINUX DO',
        '标签筛选': 'Filtrar etiqueta', '全部标签': 'Todas', '综合相关': 'Relevancia', '最新发布': 'Recientes',
        '点赞最多': 'Más gustados', '浏览最多': 'Más vistos', '全部回帖': 'Todas', '只看楼主': 'Solo autor',
        '帖子编号无效': 'ID inválido', '分页参数无效': 'Página inválida', '话题列表解析失败': 'Error al analizar temas',
        '未检测到有效登录状态，请使用网页登录或检查 _t Cookie': 'Sesión no válida',
        '该话题或板块需要登录 LINUX DO 账号后查看': 'Inicia sesión para ver este contenido',
        '当前账号权限不足以查看此内容': 'Permisos insuficientes',
        '话题不存在或已被删除': 'Tema no encontrado', '帖子正文解析失败': 'Error al analizar contenido',
        '请求过于频繁，请稍后再试': 'Demasiadas solicitudes, inténtalo más tarde',
      },
      ru: {
        'LINUX DO 社区论坛，内置人工智能与纯水等常用标签、板块浏览与楼层回帖阅读': 'Форум LINUX DO с тегами ИИ и флуда, разделами и комментариями',
        '自定义标签（用于“更多标签”页）': 'Свой тег', 'LINUX DO 账号': 'Аккаунт LINUX DO',
        '推荐使用「网页登录」，登录完成后会自动同步 _t 登录态并解锁受限板块（如搞七捻三、高信任等级话题）。': 'Войдите через веб для автосинхронизации _t.',
        '人工智能': 'ИИ', '纯水': 'Флуд', '最新主题': 'Новые', '热门排行': 'Топ',
        '开发调优': 'Разработка', '搞七捻三': 'Беседка', '前沿快讯': 'Новости', '资源荟萃': 'Ресурсы',
        '福利羊毛': 'Халява', '更多标签': 'Ещё теги', '标签': 'Тег', '排序': 'Сортировка',
        '最新回复': 'Новые', '本周热门': 'Топ недели', '本月热门': 'Топ месяца', '总榜热门': 'Топ за всё время',
        '周期': 'Период', '今日': 'День', '本周': 'Неделя', '本月': 'Месяц', '本季': 'Квартал', '年度': 'Год',
        '开源': 'Open Source', '经验分享': 'Опыт', '快问快答': 'Вопросы', '抽奖': 'Розыгрыш', '国产替代': 'Аналоги',
        '搜索 LINUX DO 话题，可配合标签筛选': 'Поиск тем LINUX DO',
        '标签筛选': 'Фильтр тега', '全部标签': 'Все теги', '综合相关': 'По релевантности', '最新发布': 'Сначала новые',
        '点赞最多': 'По лайкам', '浏览最多': 'По просмотрам', '全部回帖': 'Все ответы', '只看楼主': 'Только автор',
        '帖子编号无效': 'Неверный ID темы', '分页参数无效': 'Неверная страница', '话题列表解析失败': 'Ошибка разбора списка',
        '未检测到有效登录状态，请使用网页登录或检查 _t Cookie': 'Вход не выполнен',
        '该话题或板块需要登录 LINUX DO 账号后查看': 'Требуется вход в LINUX DO',
        '当前账号权限不足以查看此内容': 'Недостаточно прав доступа',
        '话题不存在或已被删除': 'Тема не найдена', '帖子正文解析失败': 'Ошибка разбора темы',
        '请求过于频繁，请稍后再试': 'Слишком частые запросы, повторите позже',
      },
      ar: {
        'LINUX DO 社区论坛，内置人工智能与纯水等常用标签、板块浏览与楼层回帖阅读': 'منتدى LINUX DO مع وسوم الذكاء الاصطناعي والدردشة والردود',
        '自定义标签（用于“更多标签”页）': 'وسم مخصص', 'LINUX DO 账号': 'حساب LINUX DO',
        '推荐使用「网页登录」，登录完成后会自动同步 _t 登录态并解锁受限板块（如搞七捻三、高信任等级话题）。': 'سجّل الدخول عبر الويب لمزامنة _t تلقائياً.',
        '人工智能': 'الذكاء الاصطناعي', '纯水': 'دردشة', '最新主题': 'الأحدث', '热门排行': 'الأكثر رواجاً',
        '开发调优': 'التطوير', '搞七捻三': 'الاستراحة', '前沿快讯': 'الأخبار', '资源荟萃': 'الموارد',
        '福利羊毛': 'العروض', '更多标签': 'وسوم أخرى', '标签': 'وسم', '排序': 'الترتيب',
        '最新回复': 'الأحدث', '本周热门': 'أسبوعي', '本月热门': 'شهري', '总榜热门': 'الكل',
        '周期': 'الفترة', '今日': 'اليوم', '本周': 'الأسبوع', '本月': 'الشهر', '本季': 'ربع سنوي', '年度': 'سنوي',
        '开源': 'مفتوح المصدر', '经验分享': 'خبرات', '快问快答': 'أسئلة', '抽奖': 'سحب', '国产替代': 'بدائل',
        '搜索 LINUX DO 话题，可配合标签筛选': 'البحث في مواضيع LINUX DO',
        '标签筛选': 'تصفية الوسم', '全部标签': 'كل الوسوم', '综合相关': 'الصلة', '最新发布': 'الأحدث',
        '点赞最多': 'الأكثر إعجاباً', '浏览最多': 'الأكثر مشاهدة', '全部回帖': 'كل الردود', '只看楼主': 'الكاتب فقط',
        '帖子编号无效': 'معرف غير صالح', '分页参数无效': 'صفحة غير صالحة', '话题列表解析失败': 'تعذر تحليل المواضيع',
        '未检测到有效登录状态，请使用网页登录或检查 _t Cookie': 'لم يتم تسجيل الدخول',
        '该话题或板块需要登录 LINUX DO 账号后查看': 'يرجى تسجيل الدخول لعرض هذا المحتوى',
        '当前账号权限不足以查看此内容': 'صلاحيات الحساب غير كافية',
        '话题不存在或已被删除': 'الموضوع غير موجود', '帖子正文解析失败': 'تعذر تحليل المحتوى',
        '请求过于频繁，请稍后再试': 'طلبات كثيرة جداً، حاول لاحقاً',
      },
    },

    async fetchJson(path, opts = {}) {
      const target = new URL(path, HOME).href;
      const res = await this.http.get(target, {
        timeout: 30000,
        headers: {
          Accept: 'application/json, text/plain, */*',
          'X-Requested-With': 'XMLHttpRequest',
          ...(opts.headers || {}),
        },
        ...(opts.params ? { params: opts.params } : {}),
      });
      if (res.status === 404) throw Park.error('NOT_FOUND', '话题不存在或已被删除');
      if (res.status === 429) throw Park.error('BLOCKED', '请求过于频繁，请稍后再试');
      const rawBody = String(res.body || '');
      const cfMitigated = String(res.headers?.['cf-mitigated'] || res.headers?.['Cf-Mitigated'] || '').toLowerCase() === 'challenge';
      if (cfMitigated || /Just a moment|cf-challenge|_cf_chl_opt|challenges\.cloudflare\.com/i.test(rawBody)) {
        throw Park.error('CONFIRM_REQUIRED', '站点需要在浏览器中确认后访问', { url: HOME + '/challenge', status: res.status });
      }
      if (res.status === 401 || res.status === 403) {
        const cookies = await this.cookies.get(HOME + '/');
        if (!cookies || !cookies._t) {
          throw Park.error('LOGIN_REQUIRED', '该话题或板块需要登录 LINUX DO 账号后查看');
        }
        throw Park.error('BLOCKED', '当前账号权限不足以查看此内容');
      }
      this.http.ensureOk(res);
      try {
        return res.json();
      } catch (_) {
        const preloaded = extractPreloadedJson(rawBody);
        if (preloaded) {
          const listKey = Object.keys(preloaded).find(k => k === 'topic_list' || k.startsWith('topic_list_'));
          if (listKey && preloaded[listKey]) return preloaded[listKey];
          const topicKey = Object.keys(preloaded).find(k => k.startsWith('topic_'));
          if (topicKey && preloaded[topicKey]) return preloaded[topicKey];
          return preloaded;
        }
        throw Park.error('PARSE', '话题列表解析失败');
      }
    },

    async fetchSession() {
      try {
        const res = await this.http.get(HOME + '/session/current.json', {
          headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        });
        if (!res.ok) return { loggedIn: false, name: '' };
        const data = res.json();
        const user = data && data.current_user;
        if (user && user.username) {
          return {
            loggedIn: true,
            name: user.name ? `${user.name} (@${user.username})` : String(user.username),
          };
        }
      } catch (_) {}
      return { loggedIn: false, name: '' };
    },

    async fetchTagTopics(tagName, { page = 1, cursor, order = 'latest' } = {}) {
      if (page > 1 && cursor) {
        const data = await this.fetchJson(toJsonEndpoint(cursor));
        return parseTopicListResponse(data, page);
      }
      const slug = encodeURIComponent(String(tagName || '').trim());
      if (!slug) throw Park.error('CONFIG', '分页参数无效');
      const suffix = buildOrderSuffix(order);
      const join = suffix.includes('?') ? '&' : '?';
      const path = `/tag/${slug}${suffix}${join}page=${page - 1}`;
      const data = await this.fetchJson(path);
      return parseTopicListResponse(data, page);
    },

    async feed(key, { page = 1, cursor, options = {} } = {}) {
      page = validPage(page);
      if (key === 'ai') {
        return this.fetchTagTopics('人工智能', { page, cursor, order: options.order || 'latest' });
      }
      if (key === 'water') {
        return this.fetchTagTopics('纯水', { page, cursor, order: options.order || 'latest' });
      }
      if (key === 'tag') {
        const custom = String(this.config?.customTag || '').trim();
        const tag = custom || options.tagName || '人工智能';
        return this.fetchTagTopics(tag, { page, cursor, order: options.order || 'latest' });
      }
      if (page > 1 && cursor) {
        const data = await this.fetchJson(toJsonEndpoint(cursor));
        return parseTopicListResponse(data, page);
      }
      if (key === 'latest') {
        const data = await this.fetchJson(`/latest.json?page=${page - 1}`);
        return parseTopicListResponse(data, page);
      }
      if (key === 'top') {
        const period = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'].includes(options.period)
          ? options.period
          : 'daily';
        const data = await this.fetchJson(`/top.json?period=${period}&page=${page - 1}`);
        return parseTopicListResponse(data, page);
      }
      const cat = CATEGORY_MAP[key];
      if (cat) {
        const suffix = buildOrderSuffix(options.order || 'latest');
        const join = suffix.includes('?') ? '&' : '?';
        const data = await this.fetchJson(`/c/${cat.slug}/${cat.id}${suffix}${join}page=${page - 1}`);
        return parseTopicListResponse(data, page);
      }
      throw Park.error('CONFIG', '分页参数无效');
    },

    async search({ keyword, page = 1, filters = {} } = {}) {
      page = validPage(page);
      const kw = String(keyword || '').trim();
      const tag = String(filters.tag || '').trim();
      const order = String(filters.order || '').trim();
      if (!kw && tag) {
        return this.fetchTagTopics(tag, { page, order: 'latest' });
      }
      if (!kw) {
        return this.feed('latest', { page });
      }
      const parts = [kw];
      if (tag) parts.push('#' + tag);
      if (order) parts.push('order:' + order);
      const data = await this.fetchJson('/search.json', {
        params: { q: parts.join(' '), page: String(page) },
      });
      const topics = Array.isArray(data?.topics) ? data.topics : [];
      const posts = Array.isArray(data?.posts) ? data.posts : [];
      const excerptByTopic = new Map();
      for (const p of posts) {
        if (p && p.topic_id != null && !excerptByTopic.has(p.topic_id)) {
          excerptByTopic.set(p.topic_id, p);
        }
      }
      const items = [];
      const seen = new Set();
      for (const t of topics) {
        if (!t || !t.id || seen.has(String(t.id))) continue;
        seen.add(String(t.id));
        const p = excerptByTopic.get(t.id);
        const catName = CATEGORY_NAMES[t.category_id] || '';
        const tags = Array.isArray(t.tags) ? t.tags.map(x => (typeof x === 'string' ? x : x?.name || '')).filter(Boolean) : [];
        const replies = Math.max(0, Number(t.posts_count || 1) - 1);
        const subtitle = [
          catName,
          p?.username ? '@' + p.username : '',
          tags.slice(0, 3).map(x => '#' + x).join(' '),
          '💬' + replies,
          formatDate(t.bumped_at || t.created_at).slice(5),
        ].filter(Boolean).join(' · ');
        items.push({
          id: String(t.id),
          title: String(t.title || ''),
          cover: cleanUrl(t.image_url),
          subtitle,
          uploaded: formatDate(t.bumped_at || t.created_at),
          tags,
          mediaKind: 'article',
          commentsAvailable: true,
        });
      }
      const hasNext = Boolean(data?.grouped_search_result?.more_full_page_results) && items.length > 0;
      return { items, page, hasNext };
    },

    async searchLink(req = {}) {
      const page = validPage(req.page || 1);
      if (page > 1 && req.cursor) {
        const data = await this.fetchJson(toJsonEndpoint(req.cursor));
        return parseTopicListResponse(data, page);
      }
      const rawUrl = String(req.url || '');
      let u;
      try {
        u = new URL(rawUrl, HOME);
      } catch (_) {
        throw Park.error('CONFIG', '分页参数无效');
      }
      if (!u.hostname.toLowerCase().endsWith('linux.do')) {
        throw Park.error('CONFIG', '分页参数无效');
      }
      const path = toJsonEndpoint(u.pathname + u.search);
      const join = path.includes('?') ? '&' : '?';
      const data = await this.fetchJson(`${path}${join}page=${page - 1}`);
      return parseTopicListResponse(data, page);
    },

    async detail(value) {
      const id = validTid(value);
      const data = await this.fetchJson(`/t/${id}.json`);
      setCachedTopic(id, data);
      const posts = Array.isArray(data?.post_stream?.posts) ? data.post_stream.posts : [];
      const op = posts[0];
      if (!data?.title || !op) throw Park.error('PARSE', '帖子正文解析失败');

      const authorLabel = op.name && op.name !== op.username
        ? `${op.name} (@${op.username})`
        : `@${op.username || '匿名'}`;
      const created = formatDate(op.created_at || data.created_at);
      const replies = Math.max(0, Number(data.posts_count || 1) - 1);
      const views = Number(data.views || 0);
      const likeAction = Array.isArray(op.actions_summary) ? op.actions_summary.find(a => a.id === 2) : null;
      const likes = Number(likeAction?.count || data.like_count || 0);

      const metaLine = [
        `作者：${authorLabel}`,
        created,
        `💬${replies}`,
        views > 0 ? `👁${views}` : '',
        likes > 0 ? `❤${likes}` : '',
      ].filter(Boolean).join('  ·  ');

      const blocks = [{ type: 'text', text: metaLine }];
      blocks.push(...parseCookedBlocks(op.cooked || ''));
      if (blocks.length === 1) {
        blocks.push({ type: 'text', text: '（无正文文本）' });
      }

      const tags = Array.isArray(data.tags)
        ? data.tags.map(t => (typeof t === 'string' ? t : t?.name || '')).filter(Boolean)
        : [];
      const tagLinks = tags.map(t => ({
        name: '#' + t,
        url: `${HOME}/tag/${encodeURIComponent(t)}`,
      }));
      const images = blocks.filter(b => b.type === 'image').map(b => b.url);

      return {
        id,
        title: String(data.title),
        url: `${HOME}/t/topic/${id}`,
        blocks,
        tags,
        tagLinks,
        mediaKind: 'article',
        uploaded: created,
        cover: images[0] || cleanUrl(data.image_url),
        coverImages: images.slice(0, 6),
        commentsAvailable: true,
      };
    },

    async comments(value, req = {}) {
      const id = validTid(value);
      const page = validPage(req.page || 1);
      if (req.parentId) return { items: [], page, hasNext: false };

      const sort = req.sort === 'author' ? 'author' : 'default';
      let topicData = getCachedTopic(id);
      if (!topicData) {
        topicData = await this.fetchJson(`/t/${id}.json`);
        setCachedTopic(id, topicData);
      }
      const initialPosts = Array.isArray(topicData?.post_stream?.posts) ? topicData.post_stream.posts : [];
      const op = initialPosts[0];
      const opId = op ? op.id : null;
      const opUsername = op?.username || '';

      if (sort === 'author' && opUsername) {
        const authorKey = `${id}:author:${opUsername}`;
        let authorData = getCachedTopic(authorKey);
        if (!authorData) {
          authorData = await this.fetchJson(`/t/${id}.json?username_filters=${encodeURIComponent(opUsername)}`);
          setCachedTopic(authorKey, authorData);
        }
        topicData = authorData;
      }

      const stream = Array.isArray(topicData?.post_stream?.stream) ? topicData.post_stream.stream : [];
      const replyIds = stream.filter(pid => pid !== opId);
      const start = (page - 1) * PAGE_SIZE;
      const sliceIds = replyIds.slice(start, start + PAGE_SIZE);
      const total = replyIds.length;
      const hasNext = start + PAGE_SIZE < total;

      const loadedMap = new Map();
      for (const p of Array.isArray(topicData?.post_stream?.posts) ? topicData.post_stream.posts : []) {
        if (p && p.id != null) loadedMap.set(p.id, p);
      }

      const missingIds = sliceIds.filter(pid => !loadedMap.has(pid));
      if (missingIds.length > 0) {
        const qs = missingIds.map(pid => `post_ids[]=${encodeURIComponent(String(pid))}`).join('&');
        const extra = await this.fetchJson(`/t/${id}/posts.json?${qs}&include_suggested=false`);
        for (const p of Array.isArray(extra?.post_stream?.posts) ? extra.post_stream.posts : []) {
          if (p && p.id != null) loadedMap.set(p.id, p);
        }
      }

      const items = [];
      for (const pid of sliceIds) {
        const post = loadedMap.get(pid);
        if (!post) continue;
        const body = Park.comments.html(post.cooked || '', HOME);
        if (!body.length) continue;
        const badges = [];
        if (post.post_number != null) badges.push(`#${post.post_number}F`);
        if (opUsername && post.username === opUsername) badges.push('楼主');
        if (post.reply_to_post_number) badges.push(`回复 #${post.reply_to_post_number}F`);
        const likeSummary = Array.isArray(post.actions_summary) ? post.actions_summary.find(a => a.id === 2) : null;
        const likes = Number(likeSummary?.count || 0);
        const displayName = post.name && post.name !== post.username
          ? `${post.name} (@${post.username})`
          : (post.username || '匿名');

        items.push({
          id: String(post.id),
          author: {
            name: displayName,
            ...(post.avatar_template ? { avatar: avatarUrl(post.avatar_template) } : {}),
            ...(post.username ? { url: `${HOME}/u/${encodeURIComponent(post.username)}` } : {}),
            ...(badges.length ? { badges } : {}),
          },
          body,
          ...(post.created_at ? { date: formatDate(post.created_at) } : {}),
          ...(likes > 0 ? { likes } : {}),
        });
      }

      return {
        items,
        page,
        total,
        hasNext,
        sorts: [
          { value: 'default', label: '全部回帖' },
          { value: 'author', label: '只看楼主' },
        ],
      };
    },

    resolveContentLink(rawUrl) {
      try {
        const u = new URL(String(rawUrl || ''));
        if (!['http:', 'https:'].includes(u.protocol)) return null;
        if (!u.hostname.toLowerCase().endsWith('linux.do')) return null;
        const m = /^\/t\/(?:[^/]+\/)?([1-9]\d{0,11})(?:\/|$)/.exec(u.pathname);
        if (m) return { type: 'work', id: m[1] };
        return null;
      } catch (_) {
        return null;
      }
    },
  });
})();
