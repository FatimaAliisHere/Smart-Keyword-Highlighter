/**
 * Smart Keyword Highlighter — shared storage helpers.
 * Loaded as a plain classic script (not an ES module) so it can be shared,
 * via <script> tag or importScripts(), across the service worker, popup,
 * options page, and content script contexts. Exposes everything on
 * globalThis.SKH.
 */
(function (global) {
  const KEYS = {
    KEYWORDS: 'skh_keywords',
    SETTINGS: 'skh_settings',
    CATEGORIES: 'skh_categories',
    STATS: 'skh_stats',
    HISTORY: 'skh_history'
  };

  const DEFAULT_SETTINGS = {
    extensionEnabled: true,

    // Highlight appearance
    highlightColor: '#FFEB3B',
    textColor: '#000000',
    activeColor: '#FF9800',
    borderRadius: 4,
    padding: 2,
    glow: false,
    opacity: 1,
    fontWeight: '600',
    fontSize: 14,

    // Behaviour
    autoScrollFirst: false,
    smoothScroll: true,
    animation: true,
    counterPosition: 'bottom-right', // bottom-right | bottom-left | top-right | top-left
    counterPinned: false,
    ignoreHiddenText: true,
    notifications: false,

    // Theme
    theme: 'system', // light | dark | system

    // Domain filters
    domainMode: 'all', // all | whitelist | blacklist
    domainWhitelist: [],
    domainBlacklist: [],

    // Advanced
    syncEnabled: false,
    excludeSelectors: []
  };

  const DEFAULT_CATEGORIES = [
    { name: 'General', color: '#FFEB3B' },
    { name: 'Jobs', color: '#4CAF50' },
    { name: 'Clients', color: '#2196F3' },
    { name: 'Important', color: '#F44336' },
    { name: 'Personal', color: '#9C27B0' }
  ];

  function generateId() {
    return 'kw_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 9);
  }

  function localGet(keys) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(keys, (result) => resolve(result || {}));
      } catch (e) {
        resolve({});
      }
    });
  }

  function localSet(obj) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.set(obj, () => resolve(true));
      } catch (e) {
        resolve(false);
      }
    });
  }

  function syncSetBestEffort(obj) {
    try {
      if (chrome.storage.sync) chrome.storage.sync.set(obj, () => void chrome.runtime.lastError);
    } catch (e) {
      /* best-effort only: sync has strict quotas, ignore failures */
    }
  }

  async function getKeywords() {
    const res = await localGet([KEYS.KEYWORDS]);
    return res[KEYS.KEYWORDS] || [];
  }

  async function saveKeywords(keywords) {
    await localSet({ [KEYS.KEYWORDS]: keywords });
    const settings = await getSettings();
    if (settings.syncEnabled) syncSetBestEffort({ [KEYS.KEYWORDS]: keywords });
    return keywords;
  }

  async function getSettings() {
    const res = await localGet([KEYS.SETTINGS]);
    return Object.assign({}, DEFAULT_SETTINGS, res[KEYS.SETTINGS] || {});
  }

  async function saveSettings(settings) {
    const merged = Object.assign({}, DEFAULT_SETTINGS, settings);
    await localSet({ [KEYS.SETTINGS]: merged });
    if (merged.syncEnabled) syncSetBestEffort({ [KEYS.SETTINGS]: merged });
    return merged;
  }

  async function getCategories() {
    const res = await localGet([KEYS.CATEGORIES]);
    return res[KEYS.CATEGORIES] && res[KEYS.CATEGORIES].length ? res[KEYS.CATEGORIES] : DEFAULT_CATEGORIES;
  }

  async function saveCategories(categories) {
    await localSet({ [KEYS.CATEGORIES]: categories });
    return categories;
  }

  async function getStats() {
    const res = await localGet([KEYS.STATS]);
    return res[KEYS.STATS] || {};
  }

  async function saveStats(stats) {
    await localSet({ [KEYS.STATS]: stats });
    return stats;
  }

  async function incrementTodayMatches(count) {
    if (!count) return;
    const stats = await getStats();
    const today = new Date().toISOString().slice(0, 10);
    stats[today] = (stats[today] || 0) + count;
    // Keep only the last 90 days to avoid unbounded growth.
    const keys = Object.keys(stats).sort();
    while (keys.length > 90) {
      delete stats[keys.shift()];
    }
    await saveStats(stats);
    return stats[today];
  }

  async function addHistoryEntry(entry) {
    const res = await localGet([KEYS.HISTORY]);
    const history = res[KEYS.HISTORY] || [];
    history.unshift(Object.assign({ time: Date.now() }, entry));
    if (history.length > 300) history.length = 300;
    await localSet({ [KEYS.HISTORY]: history });
    return history;
  }

  async function getHistory() {
    const res = await localGet([KEYS.HISTORY]);
    return res[KEYS.HISTORY] || [];
  }

  async function exportAllData() {
    const [keywords, settings, categories, stats, history] = await Promise.all([
      getKeywords(), getSettings(), getCategories(), getStats(), getHistory()
    ]);
    return {
      _type: 'smart-keyword-highlighter-backup',
      _version: 1,
      exportedAt: new Date().toISOString(),
      keywords, settings, categories, stats, history
    };
  }

  async function importAllData(data) {
    if (!data || typeof data !== 'object') throw new Error('Invalid backup file');
    if (Array.isArray(data.keywords)) await saveKeywords(data.keywords);
    if (data.settings) await saveSettings(data.settings);
    if (Array.isArray(data.categories)) await saveCategories(data.categories);
    if (data.stats) await saveStats(data.stats);
    if (Array.isArray(data.history)) await localSet({ [KEYS.HISTORY]: data.history });
    return true;
  }

  function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function hostnameMatches(hostname, pattern) {
    pattern = pattern.trim().toLowerCase();
    if (!pattern) return false;
    hostname = hostname.toLowerCase();
    return hostname === pattern || hostname.endsWith('.' + pattern);
  }

  function isDomainAllowed(hostname, settings) {
    const mode = settings.domainMode || 'all';
    if (mode === 'all') return true;
    if (mode === 'whitelist') {
      return (settings.domainWhitelist || []).some((p) => hostnameMatches(hostname, p));
    }
    if (mode === 'blacklist') {
      return !(settings.domainBlacklist || []).some((p) => hostnameMatches(hostname, p));
    }
    return true;
  }

  global.SKH = {
    KEYS,
    DEFAULT_SETTINGS,
    DEFAULT_CATEGORIES,
    generateId,
    getKeywords,
    saveKeywords,
    getSettings,
    saveSettings,
    getCategories,
    saveCategories,
    getStats,
    saveStats,
    incrementTodayMatches,
    addHistoryEntry,
    getHistory,
    exportAllData,
    importAllData,
    escapeRegExp,
    isDomainAllowed,
    hostnameMatches
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
