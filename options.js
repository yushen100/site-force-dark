/**
 * 高级设置页逻辑：直接读写 chrome.storage.local，内容脚本会监听变化即时生效。
 */
(function () {
  'use strict';

  const ADM = window.ADMDetect;
  const $ = (id) => document.getElementById(id);

  let settings = Object.assign({}, ADM.DEFAULT_SETTINGS);

  function storageGet(key) {
    return new Promise((resolve) => {
      chrome.storage.local.get(key, (data) => resolve(data || {}));
    });
  }

  function storageSet(obj) {
    return new Promise((resolve) => {
      chrome.storage.local.set(obj, resolve);
    });
  }

  function toast(text) {
    const el = $('toast');
    el.textContent = text;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => {
      el.textContent = '';
    }, 1600);
  }

  function fill() {
    $('preferNative').checked = !!settings.preferNative;
    $('keepMediaColors').checked = !!settings.keepMediaColors;
    $('excluded').value = (settings.excluded || []).join('\n');
  }

  async function load() {
    const data = await storageGet('settings');
    settings = Object.assign({}, ADM.DEFAULT_SETTINGS, data.settings || {});
    fill();
  }

  /** 合并保存，避免覆盖别的页面刚写入的设置 */
  async function save(patch) {
    const data = await storageGet('settings');
    const merged = Object.assign({}, ADM.DEFAULT_SETTINGS, data.settings || {}, patch);
    settings = merged;
    await storageSet({ settings: merged });
    fill();
    toast('已保存');
  }

  $('preferNative').addEventListener('change', (event) => {
    save({ preferNative: event.target.checked });
  });

  $('keepMediaColors').addEventListener('change', (event) => {
    save({ keepMediaColors: event.target.checked });
  });

  $('excluded').addEventListener('change', () => {
    const list = $('excluded')
      .value.split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    save({ excluded: Array.from(new Set(list)) });
  });

  $('reset').addEventListener('click', async () => {
    await storageSet({ settings: ADM.DEFAULT_SETTINGS, siteOverrides: {}, originCache: {} });
    settings = Object.assign({}, ADM.DEFAULT_SETTINGS);
    fill();
    toast('已恢复默认');
  });

  load();
})();
