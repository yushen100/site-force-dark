/**
 * 全站强制深色 —— 主世界脚本（MAIN world）
 *
 * 作用：让网站的 JS 认为系统处于深色模式，从而触发网站自带的深色主题。
 * 注意：这里只能影响 JS 的 matchMedia 判断；纯 CSS 媒体查询无法伪造，
 * 那部分由 content.js 提取 `@media (prefers-color-scheme: dark)` 规则来补。
 */
(function () {
  'use strict';

  if (window.top !== window) return;
  if (window.__ADM_MATCH_MEDIA__) return;
  window.__ADM_MATCH_MEDIA__ = true;

  const original = window.matchMedia;
  if (typeof original !== 'function') return;

  const DARK_QUERY = /prefers-color-scheme\s*:\s*dark/i;
  const LIGHT_QUERY = /prefers-color-scheme\s*:\s*light/i;

  /** 内容脚本会在 html 上写 data-adm-dark="on"/"off"，缺省视为开启 */
  function enabledNow() {
    const root = document.documentElement;
    if (!root) return true;
    return root.getAttribute('data-adm-dark') !== 'off';
  }

  /** 覆盖 MediaQueryList 的 matches 查询结果 */
  function forceMatches(list, value) {
    try {
      Object.defineProperty(list, 'matches', {
        configurable: true,
        get: () => value,
      });
      return list;
    } catch {
      // 极端情况下退化为 Proxy，保持 instanceof MediaQueryList
      return new Proxy(list, {
        get(target, prop) {
          if (prop === 'matches') return value;
          const v = Reflect.get(target, prop, target);
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
    }
  }

  window.matchMedia = function matchMedia(query) {
    const list = original.call(window, query);
    try {
      const text = String(query);
      if (!enabledNow()) return list;
      if (DARK_QUERY.test(text)) return forceMatches(list, true);
      if (LIGHT_QUERY.test(text)) return forceMatches(list, false);
    } catch {
      /* 出错时保持原生行为 */
    }
    return list;
  };
})();
