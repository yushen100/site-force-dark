/**
 * 全站强制深色 —— 共享配置与工具。
 * 同时被 content.js 与 popup / options 页面加载（无模块 IIFE）。
 */
(function (global) {
  'use strict';

  /** 默认设置，popup / options / content 共用 */
  const DEFAULT_SETTINGS = {
    enabled: true,          // 总开关
    preferNative: true,     // 优先启用网站自带的深色（媒体查询 / 主题类名 / 属性）
    keepMediaColors: true,  // 强制反色时图片、视频等保持原色
    excluded: [],           // 永不适用的站点（origin 或域名）
  };

  /** 背景亮度低于该值即认为页面已经是深色 */
  const DARK_BG_THRESHOLD = 0.3;

  /** 判断 origin / hostname 是否在排除列表里 */
  function isExcluded(excluded, origin, hostname) {
    if (!Array.isArray(excluded) || !excluded.length) return false;
    return excluded.includes(origin) || excluded.includes(hostname);
  }

  /** 只处理 http/https 页面 */
  function isHttpUrl(url) {
    try {
      const u = new URL(url);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }

  /** 生成强制反色样式（整页反色 + 媒体元素二次反色还原） */
  function buildCss(settings) {
    const s = Object.assign({}, DEFAULT_SETTINGS, settings || {});
    const invert = 'invert(1) hue-rotate(180deg)';
    const lines = [
      'html{background-color:#ffffff !important;' +
        'filter:' + invert + ' !important;-webkit-filter:' + invert + ' !important;}',
    ];
    if (s.keepMediaColors) {
      lines.push(
        'img,video,canvas,embed,object,iframe,input[type="image"]' +
          '{filter:' + invert + ' !important;-webkit-filter:' + invert + ' !important;}'
      );
    }
    return lines.join('\n');
  }

  global.ADMDetect = {
    DEFAULT_SETTINGS,
    DARK_BG_THRESHOLD,
    isExcluded,
    isHttpUrl,
    buildCss,
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
