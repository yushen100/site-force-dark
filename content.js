/**
 * 全站强制深色 —— 内容脚本（隔离世界）
 *
 * 策略优先级：
 *   1. 页面本身已经是深色（包括网站已经启用的官方深色主题）→ 保持原样
 *   2. 提取网站 `@media (prefers-color-scheme: dark)` 里的深色规则并强制生效
 *   3. 网站用主题类名 / 属性切换深色（.dark / .night / [data-theme="dark|night"] 等）→ 补上标记
 *   4. 以上都不行 → 整页反色
 *
 * 深色模式在各网站的叫法不统一（深色 / 夜间 / 暗色 / dark / night / dim…），
 * 所以这里既认标准媒体查询，也认常见的类名与属性别名。
 */
(function () {
  'use strict';

  if (window.top !== window) return;

  const ADM = window.ADMDetect;
  if (!ADM) return;

  const FILTER_ID = 'adm-dark-filter';
  const NATIVE_ID = 'adm-native-dark';
  const ATTR_ON = 'data-adm-dark';
  const ATTR_STRATEGY = 'data-adm-strategy';
  const CACHE_TTL = 30 * 24 * 60 * 60 * 1000;

  /** 常见的「深色主题」类名（不同网站叫法不同） */
  const THEME_CLASSES = [
    'dark', 'dark-mode', 'darkmode', 'dark-theme', 'theme-dark', 'darkmode-on',
    'night', 'night-mode', 'nightmode', 'night-theme', 'theme-night',
    'dim', 'dimmed', 'dim-mode',
    'black-theme', 'theme-black',
  ];

  /** 常见的「深色主题」属性写法 */
  const THEME_ATTR_NAMES = [
    'data-theme', 'data-color-mode', 'data-color-scheme', 'data-scheme',
    'data-mode', 'data-bs-theme', 'data-dark-mode', 'data-theme-mode',
  ];

  const THEME_ATTRS = [
    ['data-theme', 'dark'], ['data-theme', 'night'], ['data-theme', 'dim'], ['data-theme', 'black'],
    ['data-color-mode', 'dark'], ['data-color-mode', 'night'], ['data-color-mode', 'dim'],
    ['data-color-scheme', 'dark'], ['data-scheme', 'dark'], ['data-scheme', 'night'],
    ['data-mode', 'dark'], ['data-mode', 'night'],
    ['data-bs-theme', 'dark'], ['data-bs-theme', 'night'],
    ['data-dark-mode', 'true'], ['data-theme-mode', 'dark'],
  ];

  /**
   * 盲探标记：很多网站的主题样式表在跨域 CDN 上，浏览器读不到 CSS 规则，
   * 这时直接尝试最主流的几个主题标记，页面变深就保留，没效果就撤销。
   * （探测时反色已经挂上，不会让用户看到浅色页面）
   */
  const BLIND_MARKERS = [
    { type: 'attr', name: 'data-bs-theme', value: 'dark' },
    { type: 'attr', name: 'data-color-mode', value: 'dark' },
    { type: 'attr', name: 'data-theme', value: 'dark' },
    { type: 'attr', name: 'data-mode', value: 'dark' },
    { type: 'class', value: 'dark' },
    { type: 'class', value: 'night' },
  ];

  const origin = location.origin;
  const hostname = location.hostname;

  let settings = Object.assign({}, ADM.DEFAULT_SETTINGS);
  let override = 'auto';
  let strategy = 'pending';
  let localCache = {};
  let themeMarker = null; // { target, marker, undo }
  let deciding = false;
  let decideAgain = false;
  let verifyTimer = 0;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /* ---------------- 存储 ---------------- */

  function readLocal() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(['settings', 'siteOverrides', 'originCache'], (data) => resolve(data || {}));
      } catch {
        resolve({});
      }
    });
  }

  /** 记住本站上次用的策略，下次加载可以少闪一下 */
  function rememberStrategy(value) {
    try {
      chrome.storage.local.get('originCache', (data) => {
        if (chrome.runtime.lastError) return;
        const map = (data && data.originCache) || {};
        map[origin] = { strategy: value, ts: Date.now() };
        const now = Date.now();
        for (const key of Object.keys(map)) {
          if (!map[key] || now - (map[key].ts || 0) > CACHE_TTL) delete map[key];
        }
        chrome.storage.local.set({ originCache: map });
      });
    } catch {
      /* 忽略 */
    }
  }

  /* ---------------- 亮度测量 ---------------- */

  /** OKLCH → 相对亮度（现代站点常用 oklch 设背景色） */
  function oklchLuminance(lightness, chroma, hue) {
    const h = (hue * Math.PI) / 180;
    const a = chroma * Math.cos(h);
    const b = chroma * Math.sin(h);

    const l_ = lightness + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = lightness - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = lightness - 0.0894841775 * a - 1.291485548 * b;

    const l = l_ ** 3;
    const m = m_ ** 3;
    const s = s_ ** 3;

    // OKLab → 线性 sRGB
    const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    const bl = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

    const gamma = (x) => {
      const v = Math.max(0, Math.min(1, x));
      return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    };

    return 0.2126 * gamma(r) + 0.7152 * gamma(g) + 0.0722 * gamma(bl);
  }

  /** 解析任意 CSS 颜色得到相对亮度；透明或无法解析返回 null */
  function parseLuminance(color) {
    const text = String(color || '').trim();

    const m = /^rgba?\(([^)]+)\)$/i.exec(text);
    if (m) {
      const parts = m[1].split(',').map((x) => parseFloat(x));
      if (parts.length < 3 || parts.some((n) => Number.isNaN(n))) return null;
      const [r, g, b] = parts;
      const alpha = parts.length > 3 ? parts[3] : 1;
      if (!(alpha > 0)) return null;
      return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    }

    const oklch = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+)(%?))?\s*\)$/i.exec(text);
    if (oklch) {
      const alpha = oklch[5] == null ? 1 : oklch[6] === '%' ? parseFloat(oklch[5]) / 100 : parseFloat(oklch[5]);
      if (!(alpha > 0)) return null;
      const l = oklch[2] === '%' ? parseFloat(oklch[1]) / 100 : parseFloat(oklch[1]);
      return oklchLuminance(l, parseFloat(oklch[3]), parseFloat(oklch[4]));
    }

    // color(srgb …) / color(display-p3 …) 等：按 sRGB 数值近似，足够做明暗判断
    const wide = /^color\(\s*[a-z0-9-]+\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+))?\s*\)$/i.exec(text);
    if (wide) {
      const alpha = wide[4] == null ? 1 : parseFloat(wide[4]);
      if (!(alpha > 0)) return null;
      return 0.2126 * parseFloat(wide[1]) + 0.7152 * parseFloat(wide[2]) + 0.0722 * parseFloat(wide[3]);
    }

    return null;
  }

  /** 从某个点开始向上找第一个不透明的背景色 */
  function luminanceAtPoint(x, y) {
    let el = document.elementFromPoint(x, y);
    let guard = 0;
    while (el && guard++ < 40) {
      const cs = getComputedStyle(el);
      const lum = parseLuminance(cs.backgroundColor);
      if (lum != null) return lum;
      el = el.parentElement;
    }
    return null;
  }

  /** 取页面上几个点的背景亮度中位数 */
  function measurePageLuminance() {
    if (!document.body) return null;

    const w = window.innerWidth || document.documentElement.clientWidth;
    const h = window.innerHeight || document.documentElement.clientHeight;
    if (!w || !h) return null;

    const points = [
      [w * 0.5, h * 0.5],
      [w * 0.5, h * 0.12],
      [w * 0.12, h * 0.5],
      [w * 0.88, h * 0.5],
      [w * 0.5, h * 0.88],
    ];

    const values = [];
    for (const [x, y] of points) {
      const value = luminanceAtPoint(x, y);
      if (value != null) values.push(value);
    }
    if (values.length) {
      values.sort((a, b) => a - b);
      return values[Math.floor(values.length / 2)];
    }

    // 兜底：body / html 背景色 → 文字颜色反推
    const bodyStyle = getComputedStyle(document.body);
    const htmlStyle = getComputedStyle(document.documentElement);
    const bg =
      parseLuminance(bodyStyle.backgroundColor) ??
      parseLuminance(htmlStyle.backgroundColor);
    if (bg != null) return bg;

    const text =
      parseLuminance(bodyStyle.color) ?? parseLuminance(htmlStyle.color);
    // 文字是深色 → 背景大概率是浅色；文字是浅色 → 背景大概率是深色
    if (text != null) return text < 0.5 ? 1 : 0.15;

    return 1;
  }

  function isDarkNow() {
    // 反色样式里有 `html { background-color: #fff !important }`，会把网站自己的深色背景盖住，
    // 所以测量时先把它摘下来，测完立刻放回去（全程同步，浏览器不会在中间绘制，用户看不到闪烁）。
    const style = document.getElementById(FILTER_ID);
    let lum;
    if (style && style.parentNode) {
      const parent = style.parentNode;
      const next = style.nextSibling;
      parent.removeChild(style);
      try {
        lum = measurePageLuminance();
      } finally {
        parent.insertBefore(style, next);
      }
    } else {
      lum = measurePageLuminance();
    }
    return lum != null && lum < ADM.DARK_BG_THRESHOLD;
  }

  /**
   * 页面根元素上有没有「主题」相关的信号（属性或类名）。
   * 有信号才值得盲探：GitHub 这类站点根元素是 data-color-mode="light"，样式表在跨域 CDN 上读不到，
   * 但补一个 data-color-mode="dark" 就能切到官方深色。
   */
  function hasThemeSignal() {
    const attrs = THEME_ATTR_NAMES;
    const classes = ['light', 'light-mode', 'lightmode', 'light-theme', 'theme-light', 'dark', 'night', 'dim'];
    for (const el of [document.documentElement, document.body]) {
      if (!el) continue;
      for (const name of attrs) {
        if (el.hasAttribute(name)) return true;
      }
      const tokens = String(el.className || '').toLowerCase().split(/\s+/);
      if (tokens.some((token) => classes.includes(token))) return true;
    }
    return false;
  }

  /* ---------------- 深色 CSS 规则提取 ---------------- */

  function splitTopLevel(text, sep) {
    const parts = [];
    let depth = 0;
    let current = '';
    for (const ch of String(text || '')) {
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      if (ch === sep && depth === 0) {
        parts.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    parts.push(current);
    return parts.map((s) => s.trim()).filter(Boolean);
  }

  /** 去掉媒体条件里的 prefers-color-scheme 子句，并清理多余的 and */
  function removeClause(query) {
    let out = query.replace(/\(\s*prefers-color-scheme\s*:\s*(dark|light|no-preference)\s*\)/gi, '');
    out = out.replace(/\b(and|only)\s+(?=(and|$))/gi, ' ');
    out = out.replace(/^\s*(and|only)\s+/i, '');
    out = out.replace(/\s+(and|only)\s*$/i, '');
    out = out.replace(/\s{2,}/g, ' ').trim();
    return out;
  }

  /**
   * 分析媒体条件：
   *   kind = 'neutral' 与深色无关 | 'light' 只在浅色下生效 | 'dark' 深色下生效
   *   rest = 去掉 prefers-color-scheme 后剩下的条件（空串表示恒成立）
   */
  function analyzeMedia(conditionText) {
    const text = String(conditionText || '').trim();
    if (!/prefers-color-scheme/i.test(text)) return { kind: 'neutral' };
    if (!/prefers-color-scheme\s*:\s*dark/i.test(text)) return { kind: 'light' };

    const queries = splitTopLevel(text, ',');
    const kept = [];
    let always = false;

    for (const query of queries) {
      const lower = query.toLowerCase();
      const hasDark = /prefers-color-scheme\s*:\s*dark/.test(lower);
      const hasLight = /prefers-color-scheme\s*:\s*light/.test(lower);
      const negatedDark = /not\s*\(?\s*prefers-color-scheme\s*:\s*dark/.test(lower);
      const negatedLight = /not\s*\(?\s*prefers-color-scheme\s*:\s*light/.test(lower);

      if (!hasDark && !hasLight) {
        // 同一媒体列表里与深色无关的条件，原样保留
        kept.push(query);
        continue;
      }
      if (hasLight && !hasDark) {
        if (negatedLight) {
          const rest = removeClause(query);
          if (rest) kept.push(rest);
          else always = true;
        }
        continue;
      }
      if (negatedDark) continue; // not (prefers-color-scheme: dark) 表示浅色
      const rest = removeClause(query);
      if (rest) kept.push(rest);
      else always = true;
    }

    if (always) return { kind: 'dark', rest: '' };
    if (!kept.length) return { kind: 'light' };
    return { kind: 'dark', rest: kept.join(', ') };
  }

  /** 已处在深色生效的上下文中：普通规则原样保留，嵌套媒体查询继续处理 */
  function darkContentText(rules) {
    const parts = [];
    for (const rule of Array.from(rules || [])) {
      if (!rule) continue;

      if (rule.type === CSSRule.MEDIA_RULE) {
        const condition = String(rule.conditionText || '');
        const info = analyzeMedia(condition);
        const inner = darkContentText(rule.cssRules);
        if (!inner || info.kind === 'light') continue;
        if (info.kind === 'neutral') parts.push('@media ' + condition + '{' + inner + '}');
        else if (info.rest) parts.push('@media ' + info.rest + '{' + inner + '}');
        else parts.push(inner);
      } else if (rule.type === CSSRule.SUPPORTS_RULE) {
        const inner = darkContentText(rule.cssRules);
        if (!inner) continue;
        const text = String(rule.cssText || '');
        const head = text.slice(0, text.indexOf('{')).trim();
        parts.push(head + '{' + inner + '}');
      } else if (
        rule.type === CSSRule.STYLE_RULE ||
        rule.type === CSSRule.KEYFRAMES_RULE ||
        rule.type === CSSRule.FONT_FACE_RULE
      ) {
        parts.push(String(rule.cssText || ''));
      }
    }
    return parts.join('\n');
  }

  /** 顶层：只挑出「深色条件下才生效」的规则 */
  function topLevelDarkText(rules) {
    const parts = [];
    for (const rule of Array.from(rules || [])) {
      if (!rule) continue;

      if (rule.type === CSSRule.MEDIA_RULE) {
        const condition = String(rule.conditionText || '');
        const info = analyzeMedia(condition);
        if (info.kind !== 'dark') continue;
        const inner = darkContentText(rule.cssRules);
        if (!inner) continue;
        if (info.rest) parts.push('@media ' + info.rest + '{' + inner + '}');
        else parts.push(inner);
      } else if (rule.type === CSSRule.SUPPORTS_RULE) {
        const inner = topLevelDarkText(rule.cssRules);
        if (!inner) continue;
        const text = String(rule.cssText || '');
        const head = text.slice(0, text.indexOf('{')).trim();
        parts.push(head + '{' + inner + '}');
      }
    }
    return parts.join('\n');
  }

  /** 收集页面里所有 `prefers-color-scheme: dark` 规则，拼成可直接生效的 CSS */
  function collectNativeDarkCss() {    const sheets = [];
    try {
      sheets.push(...Array.from(document.styleSheets || []));
    } catch {
      /* 忽略 */
    }
    try {
      sheets.push(...Array.from(document.adoptedStyleSheets || []));
    } catch {
      /* 忽略 */
    }

    let budget = 1200000; // 最多拼接 1.2MB，避免极端页面卡顿
    const chunks = [];

    for (const sheet of sheets) {
      let rules;
      try {
        rules = sheet.cssRules; // 跨域样式表会抛错
      } catch {
        continue;
      }
      if (!rules) continue;

      const text = topLevelDarkText(rules);
      if (!text) continue;
      budget -= text.length;
      chunks.push(text);
      if (budget <= 0) break;
    }

    return chunks.join('\n');
  }

  /**
   * 页面是否声明了「支持深色配色」，支持就返回一段强制深色的 CSS。
   * 现代写法：html{color-scheme:light dark; background:light-dark(#eee,#222)}
   * 这种页面没有媒体查询可提取，但把 color-scheme 改成 dark 就会用官方深色。
   */
  function colorSchemeDarkCss() {
    let declared = '';
    try {
      declared = String(getComputedStyle(document.documentElement).colorScheme || '');
    } catch {
      return '';
    }
    if (!/\bdark\b/i.test(declared)) return '';
    return ':root{color-scheme:dark !important;}';
  }

  /* ---------------- 主题类名 / 属性探测 ---------------- */

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /** 把页面所有可读样式表的选择器拼起来（小写），用于判断网站支持哪些主题标记 */
  function collectSelectorText() {
    const parts = [];
    let budget = 800000;
    const sheets = [];
    try {
      sheets.push(...Array.from(document.styleSheets || []));
    } catch {
      /* 忽略 */
    }
    try {
      sheets.push(...Array.from(document.adoptedStyleSheets || []));
    } catch {
      /* 忽略 */
    }

    function walk(rules) {
      for (const rule of Array.from(rules || [])) {
        if (!rule || budget <= 0) return;
        if (rule.selectorText) {
          parts.push(rule.selectorText);
          budget -= rule.selectorText.length;
        } else if (rule.cssRules) {
          walk(rule.cssRules);
        }
      }
    }

    for (const sheet of sheets) {
      let rules;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      if (rules) walk(rules);
      if (budget <= 0) break;
    }

    return parts.join('\n').toLowerCase();
  }

  /** 在 CSS 选择器里找出网站实际支持的主题类名 / 属性 */
  function findThemeMarkers(selectorText) {
    const markers = [];

    for (const cls of THEME_CLASSES) {
      const re = new RegExp('\\.' + escapeRegExp(cls) + '(?![\\w-])', 'i');
      if (re.test(selectorText)) markers.push({ type: 'class', value: cls });
    }

    for (const [name, value] of THEME_ATTRS) {
      const re = new RegExp(
        '\\[' + escapeRegExp(name) + '\\s*[~|^$*]?=\\s*["\']?' + escapeRegExp(value) + '(?![\\w-])',
        'i'
      );
      if (re.test(selectorText)) markers.push({ type: 'attr', name, value });
    }

    return markers;
  }

  /** 施加主题标记，返回撤销函数 */
  function applyMarker(target, marker) {
    if (marker.type === 'class') {
      target.classList.add(marker.value);
      return () => target.classList.remove(marker.value);
    }
    const previous = target.getAttribute(marker.name);
    target.setAttribute(marker.name, marker.value);
    return () => {
      if (previous == null) target.removeAttribute(marker.name);
      else target.setAttribute(marker.name, previous);
    };
  }

  /** 根元素上现成的主题属性 / 浅色类名 → 直接翻成深色（比盲猜准得多） */
  function signalMarkers() {
    const markers = [];
    const seen = new Set();
    const darkValues = ['dark', 'night', 'dim', 'black', 'true'];
    const lightClasses = ['light', 'light-mode', 'lightmode', 'light-theme', 'theme-light'];

    function add(marker) {
      const key = marker.type === 'class' ? 'c:' + marker.value : 'a:' + marker.name + '=' + marker.value;
      if (seen.has(key)) return;
      seen.add(key);
      markers.push(marker);
    }

    for (const el of [document.documentElement, document.body]) {
      if (!el) continue;
      for (const name of THEME_ATTR_NAMES) {
        if (!el.hasAttribute(name)) continue;
        const value = String(el.getAttribute(name) || '').toLowerCase();
        if (darkValues.includes(value)) continue;
        // 值为 light / auto / system / 空 → 网站支持这个属性，直接改成 dark
        add({ type: 'attr', name, value: 'dark' });
      }
      const tokens = String(el.className || '').toLowerCase().split(/\s+/).filter(Boolean);
      if (tokens.some((token) => lightClasses.includes(token))) {
        add({ type: 'class', value: 'dark' });
      }
    }

    return markers;
  }

  /** 等网站把主题切过去：很多站点有 200ms 左右的颜色过渡，要给它时间 */
  async function waitUntilDark() {
    for (const delay of [120, 150, 180]) {
      await sleep(delay);
      if (isDarkNow()) return true;
    }
    return false;
  }

  /** 依次尝试网站支持的主题标记，页面变深就算命中 */
  async function tryThemeMarkers() {
    const selectorText = collectSelectorText();
    const markers = [];
    const seen = new Set();

    function add(marker) {
      const key = marker.type === 'class' ? 'c:' + marker.value : 'a:' + marker.name + '=' + marker.value;
      if (seen.has(key)) return;
      seen.add(key);
      markers.push(marker);
    }

    // 1) 样式表里确实存在的标记（CSS 可读的站点）
    for (const marker of findThemeMarkers(selectorText)) add(marker);
    // 2) 根元素上现成的主题属性 / 浅色类名（GitHub 这类 CSS 在跨域 CDN 上的站点）
    for (const marker of signalMarkers()) add(marker);
    // 3) 兜底盲探主流标记
    if (hasThemeSignal()) {
      for (const marker of BLIND_MARKERS) add(marker);
    }

    if (!markers.length) return null;

    const targets = [document.documentElement, document.body].filter(Boolean);
    const limited = markers.slice(0, 8);
    const deadline = Date.now() + 2500; // 探测总时长封顶，别让状态一直停在「判断中」

    outer: for (const target of targets) {
      for (const marker of limited) {
        if (Date.now() > deadline) break outer;
        const undo = applyMarker(target, marker);
        if (await waitUntilDark()) return { target, marker, undo };
        undo();
        await sleep(20);
      }
    }

    return null;
  }

  function clearThemeMarker() {
    stopMarkerWatch();
    if (themeMarker && themeMarker.undo) {
      try {
        themeMarker.undo();
      } catch {
        /* 忽略 */
      }
    }
    themeMarker = null;
  }

  function reapplyThemeMarker() {
    if (!themeMarker || !themeMarker.target || !themeMarker.target.isConnected) return;
    const { target, marker } = themeMarker;
    if (marker.type === 'class') target.classList.add(marker.value);
    else target.setAttribute(marker.name, marker.value);
  }

  /* SPA 站点（GitHub 等）跳转时会把根元素的主题属性重置，这里看住并补回来 */
  let markerObserver = null;

  function markerStillApplied() {
    if (!themeMarker || !themeMarker.target) return false;
    const { target, marker } = themeMarker;
    if (!target.isConnected) return false;
    return marker.type === 'class'
      ? target.classList.contains(marker.value)
      : target.getAttribute(marker.name) === marker.value;
  }

  function watchMarker() {
    stopMarkerWatch();
    if (!themeMarker) return;
    markerObserver = new MutationObserver(() => {
      if (!themeMarker || markerStillApplied()) return;
      reapplyThemeMarker();
    });
    markerObserver.observe(document.documentElement, { attributes: true });
    if (document.body) markerObserver.observe(document.body, { attributes: true });
  }

  function stopMarkerWatch() {
    if (markerObserver) {
      markerObserver.disconnect();
      markerObserver = null;
    }
  }

  /* ---------------- 样式注入 ---------------- */

  function styleHost() {
    return document.head || document.documentElement || document;
  }

  function upsertStyle(id, css) {
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement('style');
      el.id = id;
      el.textContent = css;
      styleHost().appendChild(el);
      return el;
    }
    if (el.textContent !== css) el.textContent = css;
    // 尽量保持在 head 末尾，提高覆盖优先级
    if (document.head && el.parentNode === document) document.head.appendChild(el);
    return el;
  }

  function removeStyle(id) {
    const el = document.getElementById(id);
    if (el) el.remove();
  }

  function setStrategy(value) {
    strategy = value;
    const root = document.documentElement;
    if (root) {
      root.setAttribute(ATTR_STRATEGY, value);
      root.setAttribute(ATTR_ON, value === 'off' ? 'off' : 'on');
    }
  }

  /* ---------------- 主流程 ---------------- */

  function siteActive() {
    if (!settings.enabled) return false;
    if (ADM.isExcluded(settings.excluded, origin, hostname)) return false;
    return override !== 'off';
  }

  async function refresh() {
    const local = await readLocal();
    settings = Object.assign({}, ADM.DEFAULT_SETTINGS, local.settings || {});
    localCache = local.originCache || {};
    override = (local.siteOverrides || {})[origin] || 'auto';

    const active = siteActive();

    if (!active) {
      removeStyle(FILTER_ID);
      removeStyle(NATIVE_ID);
      clearThemeMarker();
      setStrategy('off');
      return;
    }

    if (!document.body) {
      // document_start：还不知道页面深浅，按上次的策略决定要不要先套滤镜避免白屏
      const cached = localCache[origin];
      const fresh = cached && Date.now() - (cached.ts || 0) < CACHE_TTL ? cached.strategy : '';
      setStrategy('pending');
      if (fresh === 'native' || fresh === 'official-theme') removeStyle(FILTER_ID);
      else upsertStyle(FILTER_ID, ADM.buildCss(settings));
      return;
    }

    await decide();
  }

  async function decide() {
    if (deciding) {
      decideAgain = true;
      return;
    }
    deciding = true;
    try {
      do {
        decideAgain = false;
        await decideOnce();
      } while (decideAgain);
    } finally {
      deciding = false;
    }
  }

  async function decideOnce() {
    setStrategy('pending');
    removeStyle(NATIVE_ID);
    clearThemeMarker();

    // 1. 页面本身已经是深色（包括网站已启用的官方深色）
    if (isDarkNow()) {
      removeStyle(FILTER_ID);
      setStrategy('native');
      rememberStrategy('native');
      return;
    }

    if (settings.preferNative) {
      // 2. 网站用媒体查询提供深色：把深色规则强制提出来
      const nativeCss = collectNativeDarkCss();
      if (nativeCss) {
        upsertStyle(NATIVE_ID, nativeCss);
        await sleep(120);
        if (isDarkNow()) {
          removeStyle(FILTER_ID);
          setStrategy('css-clone');
          rememberStrategy('css-clone');
          return;
        }
        removeStyle(NATIVE_ID);
      }

      // 2b. 网站用 CSS color-scheme / light-dark() 实现配色（没有媒体查询可提取）
      //     例：html{color-scheme:light dark;background:light-dark(#eee,#222)}
      const schemeCss = colorSchemeDarkCss();
      if (schemeCss) {
        upsertStyle(NATIVE_ID, schemeCss);
        await sleep(120);
        if (isDarkNow()) {
          removeStyle(FILTER_ID);
          setStrategy('css-clone');
          rememberStrategy('css-clone');
          return;
        }
        removeStyle(NATIVE_ID);
      }

      // 3. 网站用主题类名 / 属性切深色（深色 / 夜间 / 暗色 / dark / night / dim…）
      // 探测期间先挂上反色：即使网站没有官方深色，用户看到的也一直是深色页面。
      ensureFilter();
      setStrategy('filter');

      const hit = await tryThemeMarkers();
      if (hit) {
        themeMarker = hit;
        removeStyle(FILTER_ID);
        setStrategy('official-theme');
        rememberStrategy('official-theme');
        watchMarker();
        scheduleMarkerVerify();
        return;
      }
    }

    // 4. 强制反色
    ensureFilter();
    setStrategy('filter');
    rememberStrategy('filter');
  }

  /** 保证反色样式已挂上，且内容和当前设置一致 */
  function ensureFilter() {
    upsertStyle(FILTER_ID, ADM.buildCss(settings));
  }

  /** 网站可能在加载完成后重置主题，稍后复查一次 */
  function scheduleMarkerVerify() {
    clearTimeout(verifyTimer);
    verifyTimer = setTimeout(async () => {
      if (strategy !== 'official-theme' || !themeMarker) return;
      reapplyThemeMarker();
      if (await waitUntilDark()) return;
      clearThemeMarker();
      upsertStyle(FILTER_ID, ADM.buildCss(settings));
      setStrategy('filter');
      rememberStrategy('filter');
    }, 1500);
  }

  /* ---------------- 事件 ---------------- */

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== 'ADM_QUERY') return;
    sendResponse({
      ok: true,
      state: {
        hostname,
        origin,
        strategy,
        override,
        enabled: !!settings.enabled,
        excluded: ADM.isExcluded(settings.excluded, origin, hostname),
        supported: ADM.isHttpUrl(location.href),
      },
    });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (!changes.settings && !changes.siteOverrides) return;
    refresh();
  });

  // document_start：先按缓存抢一个初判，尽量少白屏
  refresh();

  // DOM 就绪后做完整判断（测量页面原始背景、尝试官方深色）
  window.addEventListener(
    'DOMContentLoaded',
    () => {
      refresh();
    },
    { once: true }
  );

  // 兜底：某些页面 DOMContentLoaded 之后才渲染完
  window.addEventListener('load', () => {
    if (strategy === 'pending') decide();
  });
})();
