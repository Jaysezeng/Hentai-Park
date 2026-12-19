(function () {
  'use strict';

  const DEFAULT_HOME = 'https://www.south-plus.net';
  const MIRRORS = [
    { value: 'https://www.south-plus.net', label: 'south-plus.net（主站）' },
    { value: 'https://www.north-plus.net', label: 'north-plus.net' },
    { value: 'https://www.snow-plus.net', label: 'snow-plus.net' },
    { value: 'https://www.level-plus.net', label: 'level-plus.net' },
    { value: 'https://www.white-plus.net', label: 'white-plus.net' },
    { value: 'https://www.spring-plus.net', label: 'spring-plus.net' },
    { value: 'https://www.summer-plus.net', label: 'summer-plus.net' },
    { value: 'https://www.blue-plus.net', label: 'blue-plus.net' },
    { value: 'https://www.east-plus.net', label: 'east-plus.net' },
  ];
  const DOMAINS = [
    'south-plus.net',
    'north-plus.net',
    'snow-plus.net',
    'level-plus.net',
    'white-plus.net',
    'spring-plus.net',
    'summer-plus.net',
    'blue-plus.net',
    'east-plus.net',
  ];

  const BOARDS = [
    { key: 'anime', label: '实用动画', fid: 4, defaultView: 'wall' },
    { key: 'teahouse', label: '茶馆', fid: 9, defaultView: 'list' },
    { key: 'teatower', label: '茶楼', fid: 188, defaultView: 'list' },
    { key: 'hdanime', label: '高清里番', fid: 73, defaultView: 'wall' },
    { key: 'comic', label: '实用漫画', fid: 5, defaultView: 'wall' },
    { key: 'cg', label: 'CG资源', fid: 14, defaultView: 'wall' },
    { key: 'game', label: '游戏资源', fid: 6, defaultView: 'wall' },
    { key: 'galgame', label: 'GAL汉化', fid: 221, defaultView: 'wall' },
    { key: 'asmr', label: '同人音声', fid: 128, defaultView: 'wall' },
    { key: 'doujin_cn', label: '汉化本', fid: 36, defaultView: 'wall' },
    { key: 'cm_latest', label: 'CM同人志', fid: 230, defaultView: 'wall' },
    { key: 'cosplay', label: 'COSPLAY', fid: 201, defaultView: 'wall' },
    { key: 'acg', label: 'ACG交流', fid: 8, defaultView: 'wall' },
    { key: 'request', label: '求物问答', fid: 48, defaultView: 'list' },
  ];
  const BOARD_MAP = new Map(BOARDS.map(b => [b.key, b]));

  const FEED_OPTIONS = [
    {
      key: 'view',
      label: '浏览模式',
      type: 'select',
      default: 'auto',
      values: [
        { value: 'auto', label: '自动（资源版图墙 / 茶馆列表）' },
        { value: 'wall', label: '图墙模式（仅带图帖）' },
        { value: 'list', label: '列表模式（全部帖子）' },
      ],
    },
    {
      key: 'timeRange',
      label: '时间与精华',
      type: 'select',
      default: 'all',
      values: [
        { value: 'all', label: '全部主题' },
        { value: 'digest', label: '本版精华' },
        { value: '1', label: '1天内' },
        { value: '7', label: '7天内' },
        { value: '30', label: '30天内' },
        { value: '90', label: '90天内' },
        { value: '365', label: '1年内' },
      ],
    },
    {
      key: 'showSticky',
      label: '显示置顶帖（列表模式）',
      type: 'switch',
      default: false,
    },
  ];

  const text = node => Park.html.text(node);

  function activeOrigin(source) {
    const candidate = String(source?.config?.mirror || DEFAULT_HOME).trim();
    return MIRRORS.some(m => m.value === candidate) ? candidate : DEFAULT_HOME;
  }

  function validTid(value) {
    const id = String(value || '').trim();
    if (!/^[1-9]\d{0,11}$/.test(id)) throw Park.error('CONFIG', '帖子编号无效');
    return id;
  }

  function validPage(value) {
    const page = Number(value ?? 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) {
      throw Park.error('CONFIG', '分页参数无效');
    }
    return page;
  }

  function extractTid(href) {
    if (!href) return '';
    const m = /(?:^|\/)read\.php\?(?:[^#]*?[&?-])?tid[-=]([1-9]\d{0,11})\b/i.exec(String(href));
    return m ? m[1] : '';
  }

  function extractUid(href) {
    if (!href) return '';
    const m = /uid[-=]([1-9]\d{0,11})\b/i.exec(String(href));
    return m ? m[1] : '';
  }

  function cleanImageUrl(raw, base, allowAvatar = false) {
    if (!raw) return '';
    const s = String(raw).trim();
    if (!s || /^(?:data:|javascript:|about:)/i.test(s)) return '';
    if (!allowAvatar && /images\/(?:colorImagination|post\/smile|wind|face\/none\.gif|pic\.gif|noimageavailble_icon\.png)/i.test(s)) {
      return '';
    }
    if (allowAvatar && /images\/face\/none\.gif/i.test(s)) return '';
    try {
      const u = new URL(s, base);
      if (u.protocol === 'http:') u.protocol = 'https:';
      if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return '';
      return u.href;
    } catch (_) {
      return '';
    }
  }

  function isLoggedIn(doc) {
    const quitLink = doc.querySelector(
      '#user-login a[href*="action=quit"], #user-login a[href*="action-quit"], ' +
      '#infobox a[href*="action=quit"], #infobox a[href*="action-quit"], ' +
      'a[href*="login.php?action=quit"], a[href*="login.php?action-quit"]',
    );
    if (quitLink) return true;
    const loginBox = doc.querySelector('#user-login');
    if (!loginBox) return false;
    const hasLoginLink = !!loginBox.querySelector('a[href*="login.php"]');
    return !hasLoginLink && text(loginBox).length > 0;
  }

  function currentUsername(doc) {
    if (!isLoggedIn(doc)) return '';
    const userLink = doc.querySelector(
      '#user-login a[href*="u.php"], #user-login a[href*="profile.php"], ' +
      '#infobox a[href*="u.php"], #infobox a[href*="profile.php"], ' +
      '#user-login b, #user-login strong',
    );
    return text(userLink) || '南+ 会员';
  }

  function parsePastedCookies(raw) {
    const parsed = {};
    const str = String(raw || '').trim();
    if (!str) return parsed;
    if (str.startsWith('[') || str.startsWith('{')) {
      try {
        const data = JSON.parse(str);
        if (Array.isArray(data)) {
          for (const row of data) {
            if (row && typeof row.name === 'string' && typeof row.value === 'string') {
              parsed[row.name.trim()] = row.value.trim();
            }
          }
          return parsed;
        }
        if (data && typeof data === 'object') {
          for (const [k, v] of Object.entries(data)) {
            if (typeof v === 'string' || typeof v === 'number') {
              parsed[String(k).trim()] = String(v).trim();
            }
          }
          return parsed;
        }
      } catch (_) {}
    }
    const body = /^cookie\s*:/i.test(str) ? str.replace(/^cookie\s*:/i, '').trim() : str;
    const skipAttr = new Set(['path', 'domain', 'expires', 'max-age', 'samesite', 'priority', 'secure', 'httponly']);
    for (const part of body.split(/[;\r\n]+/)) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (!k || !v || skipAttr.has(k.toLowerCase())) continue;
      parsed[k] = v;
    }
    return parsed;
  }

  async function saveCookiesSafely(source, origin, map) {
    let saved = 0;
    for (const [k, v] of Object.entries(map || {})) {
      if (!/^[A-Za-z0-9!#$%&'*+\-.^_`|~]{1,100}$/.test(k)) continue;
      if (k.startsWith('__Host-') || k.startsWith('__Secure-')) continue;
      if (!v || /[\x00-\x20\x7f",;\\]/.test(v)) continue;
      try {
        await source.cookies.set(origin + '/', { [k]: v });
        saved++;
      } catch (_) {}
    }
    return saved;
  }

  async function syncMirrorCookies(source, targetOrigin) {
    try {
      const current = (await source.cookies.get(targetOrigin + '/')) || {};
      const hasAuth = Object.keys(current).some(k => /_winduser$/i.test(k));
      if (hasAuth) return;
      for (const m of MIRRORS) {
        if (m.value === targetOrigin) continue;
        try {
          const jar = (await source.cookies.get(m.value + '/')) || {};
          if (Object.keys(jar).some(k => /_winduser$/i.test(k))) {
            await saveCookiesSafely(source, targetOrigin, jar);
            return;
          }
        } catch (_) {}
      }
    } catch (_) {}
  }

  function checkForumAccess(doc) {
    const title = text(doc.querySelector('title'));
    const bodyText = text(doc.querySelector('#main')) || text(doc.body);
    if (/只有注册会员才能进入|您没有登录或者您没有权限/.test(title + ' ' + bodyText)) {
      if (!isLoggedIn(doc)) {
        throw Park.error('LOGIN_REQUIRED', '该版块需要登录南+账号后浏览');
      }
      throw Park.error('BLOCKED', '当前账号权限不足以访问该内容');
    }
    if (/指定的主题不存在|已被删除|正在被审核/.test(title + ' ' + bodyText)) {
      throw Park.error('NOT_FOUND', '帖子不存在或已被删除');
    }
  }

  function parseHasNext(doc, page) {
    const pagesOne = text(doc.querySelector('.pages li.pagesone, .pages .pagesone'));
    const m = /Pages:\s*(\d+)\s*\/\s*(\d+)/i.exec(pagesOne);
    if (m) {
      const total = Number(m[2]);
      if (Number.isFinite(total) && total >= 1) return page < total;
    }
    for (const a of doc.querySelectorAll('.pages a[href]')) {
      const href = a.getAttribute('href') || '';
      if (new RegExp('(?:page[-=])' + (page + 1) + '(?:\\.html|\\b)', 'i').test(href)) return true;
    }
    return false;
  }

  function parseWallCards(doc, base, page) {
    const items = [];
    const seen = new Set();
    for (const li of doc.querySelectorAll('li.dcsns-li')) {
      const titleLink = li.querySelector('.section-title a[href*="read.php"]') || li.querySelector('a[href*="read.php"]');
      const id = extractTid(titleLink?.getAttribute('href'));
      const title = text(titleLink);
      if (!id || !title || seen.has(id)) continue;
      seen.add(id);

      const img = li.querySelector('.section-text img, img');
      const cover = cleanImageUrl(
        img?.getAttribute('data-original-src') || img?.getAttribute('data-src') || img?.getAttribute('src'),
        base,
      );
      const author = text(li.querySelector('.section-intro a[href*="u.php"]'));
      const cells = li.querySelectorAll('.section-intro td');
      const dateText = cells.length >= 2 ? text(cells[cells.length - 1]) : '';
      const statMatch = /回复\/人气[：:]\s*(\d+)\s*\/\s*(\d+)/.exec(text(li.querySelector('.section-text')));
      const subtitleParts = [];
      if (author) subtitleParts.push(author);
      if (dateText) subtitleParts.push(dateText);
      if (statMatch) subtitleParts.push('💬' + statMatch[1]);

      items.push({
        id,
        title,
        cover,
        subtitle: subtitleParts.join(' · '),
        uploaded: dateText,
        mediaKind: 'article',
      });
    }
    if (!items.length && !doc.querySelector('.dcsns-li, .pages, #cate_thread, #main')) {
      throw Park.error('PARSE', '版块列表解析失败');
    }
    return { items, page, hasNext: parseHasNext(doc, page) };
  }

  function parseThreadListRows(doc, base, page, showSticky = false) {
    const items = [];
    const seen = new Set();
    const allRows = Array.from(doc.querySelectorAll('tr.tr2, tr.tr3'));
    const hasNormalDivider = page === 1 && !showSticky && allRows.some(tr =>
      tr.classList.contains('tr2') && /普通主题/.test(text(tr)),
    );
    let passedNormalDivider = !hasNormalDivider;

    for (const tr of allRows) {
      if (tr.classList.contains('tr2')) {
        if (/普通主题/.test(text(tr))) passedNormalDivider = true;
        continue;
      }
      if (!passedNormalDivider) continue;

      const titleAnchor = tr.querySelector('h3 a[href*="read.php"], td[id^="td_"] a[href*="read.php"][id^="a_ajax_"]');
      const id = extractTid(titleAnchor?.getAttribute('href'));
      const title = text(titleAnchor);
      if (!id || !title || seen.has(id)) continue;
      seen.add(id);

      const author = text(tr.querySelector('a.bl[href*="u.php"], td.y-style a[href*="u.php"]'));
      const dateNode = tr.querySelector('td.y-style div.f10, td.y-style .gray2');
      const dateText = text(dateNode);
      const replyCell = Array.from(tr.querySelectorAll('td.y-style')).find(td => /\d+\s*\/\s*\d+/.test(text(td)));
      const replyCount = text(replyCell?.querySelector('.s8')) || (/^(\d+)\s*\//.exec(text(replyCell))?.[1] || '');
      const isTop = !!tr.querySelector('img[src*="headtopic_"]');

      const subtitleParts = [];
      if (isTop) subtitleParts.push('置顶');
      if (author) subtitleParts.push(author);
      if (dateText && !/^by:/i.test(dateText)) subtitleParts.push(dateText);
      if (replyCount) subtitleParts.push('💬' + replyCount);

      items.push({
        id,
        title,
        cover: '',
        subtitle: subtitleParts.join(' · '),
        uploaded: dateText && !/^by:/i.test(dateText) ? dateText : '',
        mediaKind: 'article',
      });
    }
    if (!items.length && !doc.querySelector('#ajaxtable, .pages, form[action*="thread.php"]')) {
      throw Park.error('PARSE', '主题列表解析失败');
    }
    return { items, page, hasNext: parseHasNext(doc, page) };
  }

  function extractPostBlocks(contentRoot, base) {
    const blocks = [];
    let buffer = '';

    function flush() {
      const cleaned = buffer
        .replace(/[ \t\f\v]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      buffer = '';
      if (cleaned) blocks.push({ type: 'text', text: cleaned });
    }

    function walk(node) {
      if (!node) return;
      if (node.nodeType === 3) {
        buffer += node.textContent || '';
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = String(node.tagName || '').toUpperCase();
      if (/^(SCRIPT|STYLE|NOSCRIPT|IFRAME|FORM|SVG|TEMPLATE)$/.test(tag)) return;

      if (tag === 'BR') {
        buffer += '\n';
        return;
      }
      if (tag === 'IMG') {
        const raw = node.getAttribute('data-original-src') || node.getAttribute('data-src') || node.getAttribute('src') || '';
        if (/images\/post\/smile\//i.test(raw)) return;
        const imgUrl = cleanImageUrl(raw, base);
        if (imgUrl) {
          flush();
          blocks.push({ type: 'image', url: imgUrl });
        }
        return;
      }
      if (tag === 'A') {
        const innerImg = node.querySelector('img');
        if (innerImg) {
          for (const child of node.childNodes || []) walk(child);
          return;
        }
        const href = node.getAttribute('href') || '';
        const label = text(node);
        if (href && !/^javascript:/i.test(href)) {
          try {
            const full = new URL(href, base);
            if (['http:', 'https:'].includes(full.protocol)) {
              const linkStr = full.href;
              if (!label || label === linkStr || label.replace(/^https?:\/\//i, '') === linkStr.replace(/^https?:\/\//i, '')) {
                buffer += ' ' + linkStr + ' ';
              } else {
                buffer += ` ${label} (${linkStr}) `;
              }
              return;
            }
          } catch (_) {}
        }
      }

      const isQuote = tag === 'BLOCKQUOTE' || node.classList?.contains('quote') || node.classList?.contains('jumbotron');
      const isBlock = isQuote || /^(P|DIV|LI|TR|TABLE|H[1-6]|PRE|SECTION|ARTICLE|FIELDSET)$/.test(tag);
      if (isBlock) buffer += '\n';
      if (isQuote) buffer += '【引用/框体】';
      for (const child of node.childNodes || []) walk(child);
      if (isBlock) buffer += '\n';
    }

    walk(contentRoot);
    flush();
    return blocks;
  }

  function parseFloorMeta(table, base) {
    const authorAnchor = table.querySelector('a[href*="u.php"] strong')?.parentElement ||
      table.querySelector('.r_two a[href*="u.php"]');
    const authorName = text(table.querySelector('a[href*="u.php"] strong')) || text(authorAnchor);
    const uid = extractUid(authorAnchor?.getAttribute('href')) ||
      table.querySelector('.apeacemaker[data-uid]')?.getAttribute('data-uid') || '';
    const avatarImg = table.querySelector('.user-pic img');
    const avatar = cleanImageUrl(avatarImg?.getAttribute('src'), base, true);
    const floorBadge = text(table.querySelector('.tiptop a.s3'));
    const dateSpan = table.querySelector('.tiptop span.gray[title*="发表于"], .tiptop span.fl.gray');
    const date = (dateSpan?.getAttribute('title') || text(dateSpan)).replace(/^发表于[:：]\s*/, '').trim();
    const contentNode = table.querySelector('div[id^="read_"]');
    const pid = contentNode?.getAttribute('id')?.replace(/^read_/, '') || '';
    return { pid, uid, authorName, avatar, floorBadge, date, contentNode };
  }

  Park.register({
    key: 'south_plus',
    name: '南+ South Plus',
    version: '0.0.2',
    minAppVersion: '0.13.6',
    type: 'article',
    category: 'forum',
    browseLayout: 'grid',
    color: '#D9534F',
    language: 'zh',
    homepage: DEFAULT_HOME,
    domains: DOMAINS,
    network: { mode: 'auto', vpnHint: true },
    media: { mode: 'native', scope: 'session', origin: DEFAULT_HOME },
    description: 'ACG与同人社区论坛，支持实用动画图墙、茶馆讨论与资源帖阅读',
    linkPatterns: [
      '(?:south|north|snow|level|white|spring|summer|blue|east)-plus\\.net/read\\.php\\?(?:[^#]*?[&?-])?tid[-=](\\d+)',
    ],
    idPattern: '^([1-9]\\d{0,11})$',
    idExample: '2961981',
    defaultFeed: 'anime',
    anonymousDefaultFeed: 'acg',
    settings: [
      {
        key: 'mirror',
        label: '域名线路',
        type: 'select',
        default: DEFAULT_HOME,
        values: MIRRORS,
      },
      {
        key: 'appendAuthorFloors',
        label: '正文自动附带楼主前排补充楼层',
        type: 'switch',
        default: true,
      },
    ],
    account: {
      type: 'cookies',
      title: '南+ 论坛账号',
      required: false,
      hint: '可在打开的网页中登录南+账号（完成后点右上角完成），或直接在下方粘贴浏览器中的 Cookie 字符串（如 eb9e6_winduser=...）',
      loginUrl: DEFAULT_HOME + '/login.php',
      cookieUrl: DEFAULT_HOME + '/',
      requiredCookies: [],
      fields: [{ key: 'cookie', label: 'Cookie', secret: true }],
      async login(values) {
        const origin = activeOrigin(this);
        const parsed = parsePastedCookies(values && values.cookie);
        if (Object.keys(parsed).length > 0) {
          await saveCookiesSafely(this, DEFAULT_HOME, parsed);
          if (origin !== DEFAULT_HOME) {
            await saveCookiesSafely(this, origin, parsed);
          }
        } else {
          await syncMirrorCookies(this, origin);
        }
        const doc = await this.fetchDoc('/index.php');
        if (!isLoggedIn(doc)) {
          throw Park.error('LOGIN_REQUIRED', '未检测到有效登录状态，请检查账号或 Cookie');
        }
        return { name: currentUsername(doc) };
      },
      async logout() {
        for (const m of MIRRORS) {
          try { await this.cookies.clear(m.value + '/'); } catch (_) {}
        }
      },
      async status() {
        const doc = await this.fetchDoc('/index.php');
        const logged = isLoggedIn(doc);
        return { loggedIn: logged, name: logged ? currentUsername(doc) : '' };
      },
    },
    feeds: BOARDS.map(b => ({
      key: b.key,
      label: b.label,
      options: FEED_OPTIONS,
    })),
    searchFilters: [
      {
        key: 'fid',
        label: '搜索版块',
        type: 'select',
        default: 'all',
        values: [
          { value: 'all', label: '全部版块' },
          ...BOARDS.map(b => ({ value: String(b.fid), label: b.label })),
        ],
      },
    ],
    i18n: {
      'zh-Hant': {
        '南+ South Plus': '南+ South Plus',
        'ACG与同人社区论坛，支持实用动画图墙、茶馆讨论与资源帖阅读': 'ACG與同人社群論壇，支援實用動畫圖牆、茶館討論與資源帖閱讀',
        '域名线路': '網域線路',
        '正文自动附带楼主前排补充楼层': '正文自動附帶樓主前排補充樓層',
        '南+ 论坛账号': '南+ 論壇帳號',
        '可在打开的网页中登录南+账号（完成后点右上角完成），或直接在下方粘贴浏览器中的 Cookie 字符串（如 eb9e6_winduser=...）': '可在開啟的網頁中登入南+帳號，或直接在下方貼上瀏覽器 Cookie 字串',
        '实用动画': '實用動畫', '茶馆': '茶館', '茶楼': '茶樓', '高清里番': '高清裏番', '实用漫画': '實用漫畫',
        'CG资源': 'CG資源', '游戏资源': '遊戲資源', 'GAL汉化': 'GAL漢化', '同人音声': '同人音聲',
        '汉化本': '漢化本', 'CM同人志': 'CM同人誌', 'ACG交流': 'ACG交流', '求物问答': '求物問答',
        '浏览模式': '瀏覽模式', '自动（资源版图墙 / 茶馆列表）': '自動（資源版圖牆 / 茶館列表）',
        '图墙模式（仅带图帖）': '圖牆模式（僅帶圖帖）', '列表模式（全部帖子）': '列表模式（全部帖子）',
        '时间与精华': '時間與精華', '全部主题': '全部主題', '本版精华': '本版精華',
        '1天内': '1天內', '7天内': '7天內', '30天内': '30天內', '90天内': '90天內', '1年内': '1年內',
        '显示置顶帖（列表模式）': '顯示置頂帖（列表模式）', '搜索版块': '搜尋版塊', '全部版块': '全部版塊',
        '全部回帖': '全部回帖', '只看楼主': '只看樓主',
        '帖子编号无效': '帖子編號無效', '分页参数无效': '分頁參數無效',
        '该版块需要登录南+账号后浏览': '該版塊需要登入南+帳號後瀏覽',
        '当前账号权限不足以访问该内容': '目前帳號權限不足以存取該內容',
        '帖子不存在或已被删除': '帖子不存在或已被刪除',
        '版块列表解析失败': '版塊列表解析失敗', '主题列表解析失败': '主題列表解析失敗',
        '未检测到有效登录状态，请检查账号或 Cookie': '未偵測到有效登入狀態，請檢查帳號或 Cookie',
        '南+ 搜索需要登录账号': '南+ 搜尋需要登入帳號', '搜索请求过于频繁，请稍后再试': '搜尋請求過於頻繁，請稍後再試',
        '帖子正文解析失败': '帖子正文解析失敗',
      },
      en: {
        '南+ South Plus': 'South Plus',
        'ACG与同人社区论坛，支持实用动画图墙、茶馆讨论与资源帖阅读': 'ACG & doujin community forum with image-wall boards, Teahouse discussions, and thread reader',
        '域名线路': 'Mirror domain',
        '正文自动附带楼主前排补充楼层': 'Append OP supplement replies to post body',
        '南+ 论坛账号': 'South Plus Account',
        '可在打开的网页中登录南+账号（完成后点右上角完成），或直接在下方粘贴浏览器中的 Cookie 字符串（如 eb9e6_winduser=...）': 'Sign in on the web page and tap Done, or paste your browser Cookie string below',
        '实用动画': 'Animation', '茶馆': 'Teahouse', '茶楼': 'Tea Tower', '高清里番': 'HD Anime', '实用漫画': 'Manga',
        'CG资源': 'CG Works', '游戏资源': 'Games', 'GAL汉化': 'Galgame CN', '同人音声': 'ASMR',
        '汉化本': 'Translated Doujin', 'CM同人志': 'Comiket Doujin', 'ACG交流': 'ACG Talk', '求物问答': 'Requests & QA',
        '浏览模式': 'View mode', '自动（资源版图墙 / 茶馆列表）': 'Auto (Wall for media / List for talk)',
        '图墙模式（仅带图帖）': 'Image wall (illustrated threads)', '列表模式（全部帖子）': 'Thread list (all threads)',
        '时间与精华': 'Time & Digest', '全部主题': 'All threads', '本版精华': 'Board digest',
        '1天内': 'Last 24h', '7天内': 'Last 7d', '30天内': 'Last 30d', '90天内': 'Last 90d', '1年内': 'Last year',
        '显示置顶帖（列表模式）': 'Show sticky threads (list mode)', '搜索版块': 'Board', '全部版块': 'All boards',
        '全部回帖': 'All replies', '只看楼主': 'OP only',
        '帖子编号无效': 'Invalid thread ID', '分页参数无效': 'Invalid page number',
        '该版块需要登录南+账号后浏览': 'Sign in to South Plus to browse this board',
        '当前账号权限不足以访问该内容': 'Your account does not have permission to view this content',
        '帖子不存在或已被删除': 'Thread not found or removed',
        '版块列表解析失败': 'Failed to parse board wall', '主题列表解析失败': 'Failed to parse thread list',
        '未检测到有效登录状态，请检查账号或 Cookie': 'Not signed in; please check your credentials or Cookie',
        '南+ 搜索需要登录账号': 'Sign in to South Plus to search', '搜索请求过于频繁，请稍后再试': 'Search cooldown active, please retry shortly',
        '帖子正文解析失败': 'Failed to parse thread content',
      },
      ja: {
        '南+ South Plus': '南+ South Plus',
        'ACG与同人社区论坛，支持实用动画图墙、茶馆讨论与资源帖阅读': 'ACG・同人コミュニティフォーラム。画像ウォールや茶館スレッド閲覧に対応',
        '域名线路': 'ミラードメイン', '正文自动附带楼主前排补充楼层': 'スレ主の補足レスを本文に自動追加',
        '南+ 论坛账号': '南+ アカウント',
        '可在打开的网页中登录南+账号（完成后点右上角完成），或直接在下方粘贴浏览器中的 Cookie 字符串（如 eb9e6_winduser=...）': '開いたページでログインするか、Cookie文字列を貼り付けてください',
        '实用动画': '実用アニメ', '茶馆': '茶館', '茶楼': '茶楼', '高清里番': 'HDアニメ', '实用漫画': '実用漫画',
        'CG资源': 'CG資源', '游戏资源': 'ゲーム資源', 'GAL汉化': 'ギャルゲ漢化', '同人音声': '同人音声',
        '汉化本': '翻訳同人誌', 'CM同人志': 'コミケ同人誌', 'ACG交流': 'ACG交流', '求物问答': '質問・リクエスト',
        '浏览模式': '表示モード', '自动（资源版图墙 / 茶馆列表）': '自動', '图墙模式（仅带图帖）': '画像ウォール', '列表模式（全部帖子）': 'スレッド一覧',
        '时间与精华': '期間・精華', '全部主题': 'すべて', '本版精华': '精華',
        '1天内': '1日以内', '7天内': '7日以内', '30天内': '30日以内', '90天内': '90日以内', '1年内': '1年以内',
        '显示置顶帖（列表模式）': '固定スレッドを表示', '搜索版块': '検索板', '全部版块': 'すべての板',
        '全部回帖': 'すべての返信', '只看楼主': 'スレ主のみ',
        '帖子编号无效': '無効なスレッドID', '分页参数无效': '無効なページ番号',
        '该版块需要登录南+账号后浏览': 'この板の閲覧には南+へのログインが必要です',
        '当前账号权限不足以访问该内容': 'アクセス権限がありません', '帖子不存在或已被删除': 'スレッドが存在しないか削除されました',
        '版块列表解析失败': '一覧の解析に失敗しました', '主题列表解析失败': 'スレッド一覧の解析に失敗しました',
        '未检测到有效登录状态，请检查账号或 Cookie': 'ログイン状態を確認できませんでした',
        '南+ 搜索需要登录账号': '検索にはログインが必要です', '搜索请求过于频繁，请稍后再试': '検索間隔が短すぎます。しばらく待って再試行してください',
        '帖子正文解析失败': '本文の解析に失敗しました',
      },
      ko: {
        '南+ South Plus': 'South Plus',
        'ACG与同人社区论坛，支持实用动画图墙、茶馆讨论与资源帖阅读': 'ACG 및 동인 커뮤니티 포럼 (이미지 월 및 다관 게시판 지원)',
        '域名线路': '미러 도메인', '正文自动附带楼主前排补充楼层': '작성자의 추가 댓글 본문에 자동 포함',
        '南+ 论坛账号': 'South Plus 계정',
        '可在打开的网页中登录南+账号（完成后点右上角完成），或直接在下方粘贴浏览器中的 Cookie 字符串（如 eb9e6_winduser=...）': '웹페이지에서 로그인하거나 브라우저 Cookie를 붙여넣으세요',
        '实用动画': '애니메이션', '茶馆': '다관', '茶楼': '다루', '高清里番': 'HD 애니', '实用漫画': '만화',
        'CG资源': 'CG 자료', '游戏资源': '게임 자료', 'GAL汉化': '미연시 번역', '同人音声': '동인 음성',
        '汉化本': '번역 동인지', 'CM同人志': '코미케 동인지', 'ACG交流': 'ACG 교류', '求物问答': '질문/요청',
        '浏览模式': '보기 모드', '自动（资源版图墙 / 茶馆列表）': '자동', '图墙模式（仅带图帖）': '이미지 월', '列表模式（全部帖子）': '전체 목록',
        '时间与精华': '기간 및 우수글', '全部主题': '전체', '本版精华': '우수글',
        '1天内': '1일 이내', '7天内': '7일 이내', '30天内': '30일 이내', '90天内': '90일 이내', '1年内': '1년 이내',
        '显示置顶帖（列表模式）': '공지글 표시', '搜索版块': '게시판', '全部版块': '전체 게시판',
        '全部回帖': '전체 댓글', '只看楼主': '작성자만',
        '帖子编号无效': '잘못된 게시글 ID', '分页参数无效': '잘못된 페이지 번호',
        '该版块需要登录南+账号后浏览': '로그인이 필요한 게시판입니다',
        '当前账号权限不足以访问该内容': '접근 권한이 부족합니다', '帖子不存在或已被删除': '게시글이 없거나 삭제되었습니다',
        '版块列表解析失败': '목록 파싱 실패', '主题列表解析失败': '게시글 목록 파싱 실패',
        '未检测到有效登录状态，请检查账号或 Cookie': '로그인 상태를 확인할 수 없습니다',
        '南+ 搜索需要登录账号': '검색하려면 로그인이 필요합니다', '搜索请求过于频繁，请稍后再试': '검색 제한 중입니다. 잠시 후 다시 시도하세요',
        '帖子正文解析失败': '본문 파싱 실패',
      },
      es: {
        '南+ South Plus': 'South Plus',
        'ACG与同人社区论坛，支持实用动画图墙、茶馆讨论与资源帖阅读': 'Foro comunitario ACG y doujin con muro de imágenes y debates',
        '域名线路': 'Dominio alternativo', '正文自动附带楼主前排补充楼层': 'Añadir respuestas iniciales del autor al texto',
        '南+ 论坛账号': 'Cuenta de South Plus',
        '可在打开的网页中登录南+账号（完成后点右上角完成），或直接在下方粘贴浏览器中的 Cookie 字符串（如 eb9e6_winduser=...）': 'Inicia sesión en la página o pega tu Cookie abajo',
        '实用动画': 'Animación', '茶馆': 'Salón de té', '茶楼': 'Torre de té', '高清里番': 'Anime HD', '实用漫画': 'Manga',
        'CG资源': 'Recursos CG', '游戏资源': 'Juegos', 'GAL汉化': 'Galgame CN', '同人音声': 'ASMR',
        '汉化本': 'Doujin traducido', 'CM同人志': 'Comiket Doujin', 'ACG交流': 'Charla ACG', '求物问答': 'Peticiones',
        '浏览模式': 'Modo de vista', '自动（资源版图墙 / 茶馆列表）': 'Automático', '图墙模式（仅带图帖）': 'Muro de imágenes', '列表模式（全部帖子）': 'Lista completa',
        '时间与精华': 'Tiempo y destacados', '全部主题': 'Todos', '本版精华': 'Destacados',
        '1天内': '1 día', '7天内': '7 días', '30天内': '30 días', '90天内': '90 días', '1年内': '1 año',
        '显示置顶帖（列表模式）': 'Mostrar fijados', '搜索版块': 'Foro', '全部版块': 'Todos los foros',
        '全部回帖': 'Todas las respuestas', '只看楼主': 'Solo autor',
        '帖子编号无效': 'ID inválido', '分页参数无效': 'Página inválida',
        '该版块需要登录南+账号后浏览': 'Inicia sesión en South Plus para ver este foro',
        '当前账号权限不足以访问该内容': 'Permisos insuficientes', '帖子不存在或已被删除': 'Hilo no encontrado',
        '版块列表解析失败': 'Error al analizar el foro', '主题列表解析失败': 'Error al analizar la lista',
        '未检测到有效登录状态，请检查账号或 Cookie': 'Sesión no válida; revisa tu Cookie',
        '南+ 搜索需要登录账号': 'Inicia sesión para buscar', '搜索请求过于频繁，请稍后再试': 'Espera un momento antes de volver a buscar',
        '帖子正文解析失败': 'Error al analizar el contenido',
      },
      ru: {
        '南+ South Plus': 'South Plus',
        'ACG与同人社区论坛，支持实用动画图墙、茶馆讨论与资源帖阅读': 'Форум ACG и додзинси с лентой изображений и обсуждениями',
        '域名线路': 'Зеркало домена', '正文自动附带楼主前排补充楼层': 'Добавлять первые дополнения автора к посту',
        '南+ 论坛账号': 'Аккаунт South Plus',
        '可在打开的网页中登录南+账号（完成后点右上角完成），或直接在下方粘贴浏览器中的 Cookie 字符串（如 eb9e6_winduser=...）': 'Войдите на странице или вставьте строку Cookie ниже',
        '实用动画': 'Анимация', '茶馆': 'Чайная', '茶楼': 'Чайная башня', '高清里番': 'HD Аниме', '实用漫画': 'Манга',
        'CG资源': 'CG ресурсы', '游戏资源': 'Игры', 'GAL汉化': 'Визуальные новеллы', '同人音声': 'ASMR',
        '汉化本': 'Переводы додзинси', 'CM同人志': 'Comiket додзинси', 'ACG交流': 'ACG общение', '求物问答': 'Запросы',
        '浏览模式': 'Режим просмотра', '自动（资源版图墙 / 茶馆列表）': 'Авто', '图墙模式（仅带图帖）': 'Стена картинок', '列表模式（全部帖子）': 'Список тем',
        '时间与精华': 'Период', '全部主题': 'Все темы', '本版精华': 'Избранное',
        '1天内': 'За день', '7天内': 'За 7 дней', '30天内': 'За 30 дней', '90天内': 'За 90 дней', '1年内': 'За год',
        '显示置顶帖（列表模式）': 'Показывать закрепленные', '搜索版块': 'Раздел', '全部版块': 'Все разделы',
        '全部回帖': 'Все ответы', '只看楼主': 'Только автор',
        '帖子编号无效': 'Неверный ID темы', '分页参数无效': 'Неверная страница',
        '该版块需要登录南+账号后浏览': 'Войдите в South Plus для просмотра раздела',
        '当前账号权限不足以访问该内容': 'Недостаточно прав доступа', '帖子不存在或已被删除': 'Тема не найдена',
        '版块列表解析失败': 'Ошибка разбора раздела', '主题列表解析失败': 'Ошибка разбора списка тем',
        '未检测到有效登录状态，请检查账号或 Cookie': 'Вход не выполнен, проверьте Cookie',
        '南+ 搜索需要登录账号': 'Для поиска требуется вход', '搜索请求过于频繁，请稍后再试': 'Слишком частый поиск, повторите позже',
        '帖子正文解析失败': 'Ошибка разбора поста',
      },
      ar: {
        '南+ South Plus': 'South Plus',
        'ACG与同人社区论坛，支持实用动画图墙、茶馆讨论与资源帖阅读': 'منتدى مجتمع ACG ودوجين مع عرض الصور والمناقشات',
        '域名线路': 'نطاق بديل', '正文自动附带楼主前排补充楼层': 'إلحاق ردود الكاتب التكميلية بالموضوع',
        '南+ 论坛账号': 'حساب South Plus',
        '可在打开的网页中登录南+账号（完成后点右上角完成），或直接在下方粘贴浏览器中的 Cookie 字符串（如 eb9e6_winduser=...）': 'سجّل الدخول في الصفحة أو الصق Cookie أدناه',
        '实用动画': 'أنمي', '茶馆': 'المقهى', '茶楼': 'برج الشاي', '高清里番': 'أنمي HD', '实用漫画': 'مانغا',
        'CG资源': 'موارد CG', '游戏资源': 'ألعاب', 'GAL汉化': 'روايات مرئية', '同人音声': 'ASMR',
        '汉化本': 'دوجين مترجم', 'CM同人志': 'كوميكت دوجين', 'ACG交流': 'نقاش ACG', '求物问答': 'طلبات',
        '浏览模式': 'وضع العرض', '自动（资源版图墙 / 茶馆列表）': 'تلقائي', '图墙模式（仅带图帖）': 'شبكة الصور', '列表模式（全部帖子）': 'قائمة المواضيع',
        '时间与精华': 'الفترة والمميز', '全部主题': 'الكل', '本版精华': 'المميز',
        '1天内': 'يوم واحد', '7天内': '7 أيام', '30天内': '30 يوماً', '90天内': '90 يوماً', '1年内': 'سنة واحدة',
        '显示置顶帖（列表模式）': 'إظهار المثبت', '搜索版块': 'القسم', '全部版块': 'كل الأقسام',
        '全部回帖': 'كل الردود', '只看楼主': 'الكاتب فقط',
        '帖子编号无效': 'معرف الموضوع غير صالح', '分页参数无效': 'صفحة غير صالحة',
        '该版块需要登录南+账号后浏览': 'يرجى تسجيل الدخول لتصفح هذا القسم',
        '当前账号权限不足以访问该内容': 'صلاحيات الحساب غير كافية', '帖子不存在或已被删除': 'الموضوع غير موجود',
        '版块列表解析失败': 'تعذر تحليل القسم', '主题列表解析失败': 'تعذر تحليل القائمة',
        '未检测到有效登录状态，请检查账号或 Cookie': 'لم يتم التحقق من تسجيل الدخول',
        '南+ 搜索需要登录账号': 'يتطلب البحث تسجيل الدخول', '搜索请求过于频繁，请稍后再试': 'يرجى الانتظار قليلاً قبل البحث مجدداً',
        '帖子正文解析失败': 'تعذر تحليل محتوى الموضوع',
      },
    },

    async fetchDoc(path, opts = {}) {
      const origin = activeOrigin(this);
      await syncMirrorCookies(this, origin);
      const target = new URL(path, origin).href;
      let res;
      const canRetry = !opts.method || String(opts.method).toUpperCase() === 'GET' || opts.readOnly === true;
      for (let attempt = 0; attempt < (canRetry ? 3 : 1); attempt++) {
        try {
          res = await this.http.request({ url: target, timeout: 25000, ...opts });
          break;
        } catch (err) {
          if (!canRetry || attempt === 2 || err?.code !== 'NETWORK') throw err;
        }
      }
      this.http.ensureOk(res);
      const doc = Park.html.parse(res.body);
      doc.__origin = new URL(res.url || target).origin;
      return doc;
    },

    async feed(key, { page = 1, options = {} } = {}) {
      page = validPage(page);
      const board = BOARD_MAP.get(key);
      if (!board) throw Park.error('CONFIG', '分页参数无效');

      const requestedView = options.view && options.view !== 'auto' ? options.view : board.defaultView;
      const timeRange = options.timeRange || 'all';
      const useList = requestedView === 'list' || timeRange !== 'all';

      let path;
      if (!useList) {
        path = `/thread_new.php?fid-${board.fid}-page-${page}.html`;
      } else if (timeRange !== 'all') {
        const searchParam = timeRange === 'digest' ? 'digest' : encodeURIComponent(String(timeRange));
        path = `/thread.php?fid=${board.fid}&search=${searchParam}&page=${page}`;
      } else {
        path = `/thread.php?fid-${board.fid}-page-${page}.html`;
      }

      const doc = await this.fetchDoc(path);
      checkForumAccess(doc);
      if (!useList) {
        return parseWallCards(doc, doc.__origin, page);
      }
      return parseThreadListRows(doc, doc.__origin, page, options.showSticky === true);
    },

    async search({ keyword, page = 1, cursor, filters = {} } = {}) {
      page = validPage(page);
      const kw = String(keyword || '').trim();
      if (!kw) return this.feed('acg', { page });

      let doc;
      if (cursor) {
        let u;
        try { u = new URL(cursor, activeOrigin(this)); } catch (_) { throw Park.error('CONFIG', '分页参数无效'); }
        if (!Park.url.site(this, u.href)) throw Park.error('CONFIG', '分页参数无效');
        doc = await this.fetchDoc(u.pathname + u.search);
      } else {
        const fid = filters.fid && /^\d+$/.test(String(filters.fid)) ? String(filters.fid) : 'all';
        doc = await this.fetchDoc('/search.php?', {
          method: 'POST',
          readOnly: true,
          form: {
            step: '2',
            keyword: kw,
            method: 'AND',
            pwuser: '',
            sch_area: '0',
            f_fid: fid,
            sch_time: 'all',
            orderway: 'postdate',
            asc: 'DESC',
          },
        });
      }

      const bodyText = text(doc.querySelector('#main')) || text(doc.body);
      if (/没有登录|没有权限|注册会员/.test(bodyText) && !isLoggedIn(doc)) {
        throw Park.error('LOGIN_REQUIRED', '南+ 搜索需要登录账号');
      }
      if (/刷新限制|秒内不能重复搜索|搜索限制/.test(bodyText)) {
        throw Park.error('BLOCKED', '搜索请求过于频繁，请稍后再试');
      }

      const items = [];
      const seen = new Set();
      for (const tr of doc.querySelectorAll('tr.tr3')) {
        const a = tr.querySelector('th a[href*="read.php"], td a[href*="read.php"]');
        const id = extractTid(a?.getAttribute('href'));
        const title = text(a);
        if (!id || !title || seen.has(id)) continue;
        seen.add(id);
        const tds = tr.querySelectorAll('td');
        const boardName = tds.length >= 2 ? text(tds[0]) : '';
        const author = text(tr.querySelector('a[href*="u.php"]'));
        const dateMatch = /\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?/.exec(text(tr));
        const subtitle = [boardName, author, dateMatch ? dateMatch[0] : ''].filter(Boolean).join(' · ');
        items.push({
          id,
          title,
          cover: '',
          subtitle,
          uploaded: dateMatch ? dateMatch[0] : '',
          mediaKind: 'article',
        });
      }

      let nextCursor = null;
      for (const a of doc.querySelectorAll('.pages a[href*="search.php"]')) {
        const href = a.getAttribute('href') || '';
        if (new RegExp('[?&]page=' + (page + 1) + '(?:&|$)').test(href)) {
          nextCursor = new URL(href, doc.__origin).href;
          break;
        }
      }

      return {
        items,
        page,
        hasNext: !!nextCursor,
        ...(nextCursor ? { cursor: nextCursor } : {}),
      };
    },

    async detail(value) {
      const id = validTid(value);
      const path = `/read.php?tid-${id}.html`;
      const doc = await this.fetchDoc(path);
      checkForumAccess(doc);

      const base = doc.__origin;
      const title = text(doc.querySelector('#subject_tpc')) ||
        text(doc.querySelector('title')).replace(/\s*-\s*[^-]+-\s*南\+.*$/i, '').trim();
      const posts = Array.from(doc.querySelectorAll('table.js-post'));
      const tpcContent = doc.querySelector('#read_tpc');
      if (!title || !tpcContent) throw Park.error('PARSE', '帖子正文解析失败');

      const opMeta = posts.length > 0 ? parseFloorMeta(posts[0], base) : { uid: '', authorName: '', date: '' };
      const blocks = [];

      if (opMeta.authorName) {
        blocks.push({
          type: 'text',
          text: `作者：${opMeta.authorName}${opMeta.date ? '  ·  ' + opMeta.date : ''}`,
        });
      }

      blocks.push(...extractPostBlocks(tpcContent, base));

      // 南+ 常见习惯：楼主在 B1F~B3F 放下载链接、补档或密码
      if (this.config?.appendAuthorFloors !== false && opMeta.uid && posts.length > 1) {
        const maxCheck = Math.min(posts.length, 5);
        for (let i = 1; i < maxCheck; i++) {
          const floor = parseFloorMeta(posts[i], base);
          if (floor.uid && floor.uid === opMeta.uid && floor.contentNode) {
            const extra = extractPostBlocks(floor.contentNode, base);
            if (extra.length > 0) {
              blocks.push({
                type: 'text',
                text: `────── 楼主 ${floor.floorBadge || i + 'F'} 补充 ──────`,
              });
              blocks.push(...extra);
            }
          }
        }
      }

      if (!blocks.length) {
        blocks.push({ type: 'text', text: '（无正文文本）' });
      }

      const images = blocks.filter(b => b.type === 'image').map(b => b.url);
      return {
        id,
        title,
        url: `${base}/read.php?tid-${id}.html`,
        blocks,
        mediaKind: 'article',
        uploaded: opMeta.date || '',
        cover: images[0] || '',
        coverImages: images.slice(0, 6),
        commentsAvailable: true,
      };
    },

    async comments(value, req = {}) {
      const id = validTid(value);
      const page = validPage(req.page || 1);
      if (req.parentId) return { items: [], page, hasNext: false };

      const sort = req.sort === 'author' ? 'author' : 'default';
      let path = `/read.php?tid-${id}-page-${page}.html`;

      if (sort === 'author') {
        const firstDoc = await this.fetchDoc(`/read.php?tid-${id}-page-1.html`);
        checkForumAccess(firstDoc);
        const firstTable = firstDoc.querySelector('table.js-post');
        const opUid = firstTable ? parseFloorMeta(firstTable, firstDoc.__origin).uid : '';
        if (opUid) {
          path = `/read.php?tid-${id}-uid-${opUid}-page-${page}.html`;
        }
      }

      const doc = await this.fetchDoc(path);
      checkForumAccess(doc);
      const base = doc.__origin;
      const items = [];

      for (const table of doc.querySelectorAll('table.js-post')) {
        if (table.querySelector('#read_tpc')) continue;
        const meta = parseFloorMeta(table, base);
        if (!meta.pid || !meta.contentNode) continue;

        const body = Park.comments.html(meta.contentNode.innerHTML || '', base);
        if (!body.length) continue;

        items.push({
          id: meta.pid,
          author: {
            name: meta.authorName || '匿名',
            ...(meta.avatar ? { avatar: meta.avatar } : {}),
            ...(meta.uid ? { url: `${base}/u.php?action-show-uid-${meta.uid}.html` } : {}),
            ...(meta.floorBadge ? { badges: [meta.floorBadge] } : {}),
          },
          body,
          ...(meta.date ? { date: meta.date } : {}),
        });
      }

      return {
        items,
        page,
        hasNext: parseHasNext(doc, page),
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
        const host = u.hostname.toLowerCase();
        if (!DOMAINS.some(d => host === d || host.endsWith('.' + d))) return null;
        const tid = extractTid(u.pathname + u.search);
        if (tid) return { type: 'work', id: tid };
        return null;
      } catch (_) {
        return null;
      }
    },
  });
})();
