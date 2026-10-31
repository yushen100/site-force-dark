/**
 * 弹窗逻辑：显示当前标签页的深色策略，提供总开关与本站策略。
 * 设置直接读写 chrome.storage.local，内容脚本监听后即时生效。
 */
(async function () {
  'use strict';

  const ADM = window.ADMDetect;
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  let tab = null;
  let settings = Object.assign({}, ADM.DEFAULT_SETTINGS);
  let overrides = {};
  let state = null; // 来自内容脚本的实时状态

  function storageGet(keys) {
    return new Promise((resolve) => {
      chrome.storage.local.get(keys, (data) => resolve(data || {}));
    });
  }

  function storageSet(obj) {
    return new Promise((resolve) => {
      chrome.storage.local.set(obj, resolve);
    });
  }

  function sendTab(tabId, msg) {
    return new Promise((resolve) => {
      if (tabId == null) {
        resolve(null);
        return;
      }
      chrome.tabs.sendMessage(tabId, msg, (resp) => {
        if (chrome.runtime.lastError) resolve(null);
        else resolve(resp);
      });
    });
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  }

  function originOf(url) {
    try {
      return new URL(url).origin;
    } catch {
      return '';
    }
  }

  async function loadStorage() {
    const data = await storageGet(['settings', 'siteOverrides']);
    settings = Object.assign({}, ADM.DEFAULT_SETTINGS, data.settings || {});
    overrides = data.siteOverrides || {};
  }

  async function queryState() {
    state = null;
    if (!tab || tab.id == null) return;
    const resp = await sendTab(tab.id, { type: 'ADM_QUERY' });
    state = resp && resp.ok ? resp.state : null;
  }

  /** 策略 → 状态文案 */
  const STRATEGY_TEXT = {
    pending: { text: '正在判断…', tone: 'skip' },
    native: { text: '页面自带深色，已保持', tone: 'on' },
    'css-clone': { text: '已启用网站自带深色', tone: 'on' },
    'official-theme': { text: '已启用网站自带深色', tone: 'on' },
    filter: { text: '无官方深色，已强制反色', tone: 'on' },
    off: { text: '已关闭', tone: 'off' },
  };

  function render() {
    const hostname = state ? state.hostname : tab && tab.url ? hostOf(tab.url) : '';
    $('host').textContent = hostname || '当前页面';

    const supported = state ? !!state.supported : !!(tab && tab.url) && ADM.isHttpUrl(tab.url);
    const origin = state ? state.origin : tab && tab.url ? originOf(tab.url) : '';
    const override = state ? state.override : (origin && overrides[origin]) || 'auto';
    const excluded = state ? !!state.excluded : ADM.isExcluded(settings.excluded, origin, hostname);

    let text = '当前页面不支持（仅限 http/https）';
    let tone = 'idle';

    if (supported) {
      if (!settings.enabled) {
        text = '总开关已关闭';
        tone = 'off';
      } else if (excluded) {
        text = '已在高级设置中排除';
        tone = 'off';
      } else if (override === 'off') {
        text = '本页已暂停';
        tone = 'off';
      } else if (!state) {
        text = '页面未注入，刷新后生效';
        tone = 'skip';
      } else {
        const item = STRATEGY_TEXT[state.strategy] || { text: '已启用', tone: 'on' };
        text = item.text;
        tone = item.tone;
      }
    }

    const pill = $('status');
    pill.className = 'pill ' + tone;
    pill.textContent = text;

    $('globalEnabled').checked = !!settings.enabled;
    $('siteMode').disabled = !supported;
    $('siteMode').value = override;
  }

  async function init() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = (tabs && tabs[0]) || null;
    await loadStorage();
    await queryState();
    render();
  }

  $('globalEnabled').addEventListener('change', async () => {
    const enabled = $('globalEnabled').checked;
    const data = await storageGet('settings');
    const merged = Object.assign({}, ADM.DEFAULT_SETTINGS, data.settings || {}, { enabled });
    await storageSet({ settings: merged });
    settings = merged;

    await sleep(150); // 等内容脚本响应 storage 变更
    await queryState();
    render();
  });

  $('siteMode').addEventListener('change', async () => {
    const origin = state ? state.origin : tab && tab.url ? originOf(tab.url) : '';
    if (!origin) return;

    const next = Object.assign({}, overrides);
    const value = $('siteMode').value;
    if (value === 'auto') delete next[origin];
    else next[origin] = value;
    overrides = next;

    await storageSet({ siteOverrides: next });
    await sleep(150);
    await queryState();
    render();
  });

  $('openOptions').addEventListener('click', (event) => {
    event.preventDefault();
    chrome.runtime.openOptionsPage();
  });

  init();
})();
