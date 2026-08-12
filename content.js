/**
 * Smart Keyword Highlighter — content script.
 * Scans the page for saved keywords, highlights matches, watches for
 * dynamically added content, and renders a floating match counter with
 * jump navigation. Relies on lib/storage.js (SKH) loaded before this file.
 */
(function () {
  'use strict';

  if (window.__skhInjected) return; // avoid double-injection on same frame
  window.__skhInjected = true;

  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION',
    'IFRAME', 'CANVAS', 'SVG', 'MARK', 'CODE', 'PRE'
  ]);

  let settings = null;
  let keywords = [];
  let categories = [];
  let compiledPatterns = []; // { keyword, regex }
  let paused = false;
  let enabledForDomain = true;
  let excludeSelectors = [];

  // DOM-order flat list of all match elements, plus a per-keyword map.
  let allMatches = [];
  let matchesByKeyword = new Map(); // keywordId -> [elements]
  let globalIndex = -1;
  const perKeywordIndex = new Map();

  const processedTextNodes = new WeakSet();
  let lastRightClickedHighlight = null;

  let mutationTimer = null;
  const pendingRoots = new Set();

  // ---------- Utility ----------

  function debounce(fn, ms) {
    let t;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }

  function isElementHidden(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) return true;
    if (el.offsetWidth === 0 && el.offsetHeight === 0 && style.position !== 'fixed') return true;
    return false;
  }

  function matchesExcludeSelector(node) {
    if (!excludeSelectors.length) return false;
    let el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    for (const sel of excludeSelectors) {
      try {
        if (el && el.closest && el.closest(sel)) return true;
      } catch (e) { /* invalid selector, ignore */ }
    }
    return false;
  }

  function buildPatterns() {
    compiledPatterns = [];
    for (const kw of keywords) {
      if (!kw.enabled || !kw.text) continue;
      let source;
      if (kw.regex) {
        source = kw.text;
      } else {
        source = SKH.escapeRegExp(kw.text);
        if (kw.wholeWord) source = `\\b${source}\\b`;
      }
      const flags = 'g' + (kw.caseSensitive ? '' : 'i');
      try {
        const regex = new RegExp(source, flags);
        compiledPatterns.push({ keyword: kw, regex });
      } catch (e) {
        // invalid regex from the user — skip silently, surfaced in UI validation
      }
    }
  }

  function categoryColor(categoryName) {
    const cat = categories.find((c) => c.name === categoryName);
    return cat ? cat.color : settings.highlightColor;
  }

  // ---------- Highlighting ----------

  function getTextNodesUnder(root) {
    const nodes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
        if (parent.isContentEditable) return NodeFilter.FILTER_REJECT;
        if (parent.closest && parent.closest('#skh-widget-host')) return NodeFilter.FILTER_REJECT;
        if (processedTextNodes.has(node)) return NodeFilter.FILTER_REJECT;
        if (settings.ignoreHiddenText && isElementHidden(parent)) return NodeFilter.FILTER_REJECT;
        if (matchesExcludeSelector(node)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    let n;
    while ((n = walker.nextNode())) nodes.push(n);
    return nodes;
  }

  function findMatchesInText(text) {
    // Returns non-overlapping ranges [{start, end, keyword}], first pattern wins on overlap.
    const ranges = [];
    for (const { keyword, regex } of compiledPatterns) {
      regex.lastIndex = 0;
      let m;
      while ((m = regex.exec(text))) {
        if (m[0].length === 0) { regex.lastIndex++; continue; }
        ranges.push({ start: m.index, end: m.index + m[0].length, keyword });
        if (regex.lastIndex > text.length) break;
      }
    }
    if (!ranges.length) return [];
    ranges.sort((a, b) => a.start - b.start || b.end - a.end);
    const nonOverlapping = [];
    let lastEnd = -1;
    for (const r of ranges) {
      if (r.start >= lastEnd) {
        nonOverlapping.push(r);
        lastEnd = r.end;
      }
    }
    return nonOverlapping;
  }

  function highlightTextNode(textNode) {
    const text = textNode.nodeValue;
    const ranges = findMatchesInText(text);
    processedTextNodes.add(textNode);
    if (!ranges.length) return 0;

    const frag = document.createDocumentFragment();
    let cursor = 0;
    let count = 0;

    for (const range of ranges) {
      if (range.start > cursor) {
        frag.appendChild(document.createTextNode(text.slice(cursor, range.start)));
      }
      const mark = document.createElement('mark');
      mark.className = 'skh-highlight' + (settings.animation ? ' skh-animate' : '');
      mark.dataset.skhKwId = range.keyword.id;
      mark.dataset.skhKwText = range.keyword.text;
      mark.style.setProperty('--skh-bg', range.keyword.color || categoryColor(range.keyword.category));
      mark.textContent = text.slice(range.start, range.end);
      mark.addEventListener('click', onHighlightClick);
      mark.addEventListener('contextmenu', () => { lastRightClickedHighlight = mark; });
      frag.appendChild(mark);
      const textNodeInMark = mark.firstChild;
      if (textNodeInMark) processedTextNodes.add(textNodeInMark);
      count++;
      cursor = range.end;
    }
    if (cursor < text.length) {
      frag.appendChild(document.createTextNode(text.slice(cursor)));
    }
    textNode.parentNode.replaceChild(frag, textNode);
    return count;
  }

  function onHighlightClick(e) {
    const mark = e.currentTarget;
    const kwId = mark.dataset.skhKwId;
    jumpToKeyword(kwId);
  }

  function runHighlightPass(root) {
    if (!settings.extensionEnabled || paused || !enabledForDomain) return 0;
    if (!compiledPatterns.length) return 0;

    observer.disconnect();
    let newlyHighlighted = 0;
    try {
      const textNodes = getTextNodesUnder(root || document.body);
      for (const node of textNodes) {
        if (!node.isConnected) continue;
        newlyHighlighted += highlightTextNode(node);
      }
    } finally {
      observeMutations();
    }

    if (newlyHighlighted) {
      rebuildMatchIndex();
      renderWidget();
      if (settings.autoScrollFirst && globalIndex === -1 && allMatches.length) {
        jumpTo(0);
      }
      checkImportantCategoryNotification();
      reportMatchDelta(newlyHighlighted);
    }
    return newlyHighlighted;
  }

  function reportMatchDelta(count) {
    try {
      chrome.runtime.sendMessage({ action: 'increment-today-matches', count }).catch(() => {});
    } catch (e) { /* extension context may be gone on navigation */ }
  }

  function checkImportantCategoryNotification() {
    if (!settings.notifications) return;
    for (const kw of keywords) {
      if (kw.category === 'Important' && matchesByKeyword.get(kw.id) && matchesByKeyword.get(kw.id).length) {
        try {
          chrome.runtime.sendMessage({
            action: 'notify-important-match',
            keyword: kw.text,
            title: document.title
          }).catch(() => {});
        } catch (e) {}
      }
    }
  }

  function rebuildMatchIndex() {
    allMatches = Array.from(document.querySelectorAll('mark.skh-highlight'));
    // Filter out any detached nodes just in case.
    allMatches = allMatches.filter((el) => el.isConnected);
    matchesByKeyword = new Map();
    for (const el of allMatches) {
      const id = el.dataset.skhKwId;
      if (!matchesByKeyword.has(id)) matchesByKeyword.set(id, []);
      matchesByKeyword.get(id).push(el);
    }
  }

  // ---------- Navigation ----------

  function clearActive() {
    document.querySelectorAll('mark.skh-highlight.skh-active').forEach((el) => el.classList.remove('skh-active'));
  }

  function jumpTo(index) {
    if (!allMatches.length) return;
    if (index < 0) index = allMatches.length - 1;
    if (index >= allMatches.length) index = 0;
    clearActive();
    globalIndex = index;
    const el = allMatches[index];
    if (!el) return;
    el.classList.add('skh-active');
    el.scrollIntoView({ behavior: settings.smoothScroll ? 'smooth' : 'auto', block: 'center' });
    renderWidget();
  }

  function jumpNext() {
    rebuildMatchIndex();
    jumpTo(globalIndex + 1);
  }

  function jumpPrev() {
    rebuildMatchIndex();
    jumpTo(globalIndex - 1);
  }

  function jumpToKeyword(keywordId) {
    rebuildMatchIndex();
    const list = matchesByKeyword.get(keywordId) || [];
    if (!list.length) return;
    let idx = (perKeywordIndex.get(keywordId) ?? -1) + 1;
    if (idx >= list.length) idx = 0;
    perKeywordIndex.set(keywordId, idx);
    const el = list[idx];
    const globalIdx = allMatches.indexOf(el);
    jumpTo(globalIdx === -1 ? 0 : globalIdx);
  }

  // ---------- Mutation observation ----------

  const debouncedProcessPending = debounce(() => {
    const roots = Array.from(pendingRoots);
    pendingRoots.clear();
    for (const root of roots) {
      if (root.isConnected) runHighlightPass(root);
    }
  }, 250);

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === 'childList') {
        mutation.addedNodes.forEach((node) => {
          if (node.nodeType === Node.ELEMENT_NODE || node.nodeType === Node.TEXT_NODE) {
            pendingRoots.add(node.nodeType === Node.TEXT_NODE ? node.parentElement || document.body : node);
          }
        });
      } else if (mutation.type === 'characterData') {
        const parent = mutation.target.parentElement;
        if (parent) pendingRoots.add(parent);
      }
    }
    if (pendingRoots.size) debouncedProcessPending();
  });

  function observeMutations() {
    observer.observe(document.body || document.documentElement, {
      childList: true,
      characterData: true,
      subtree: true
    });
  }

  // ---------- Floating widget ----------

  let widgetHost = null;
  let widgetRoot = null;
  let widgetCollapsed = false;

  function ensureWidget() {
    if (widgetHost) return;
    widgetHost = document.createElement('div');
    widgetHost.id = 'skh-widget-host';
    document.documentElement.appendChild(widgetHost);
    widgetRoot = widgetHost.attachShadow({ mode: 'open' });
    widgetRoot.innerHTML = `
      <style>
        :host { all: initial; }
        .skh-panel {
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          font-size: 13px;
          width: 240px;
          max-height: 320px;
          display: flex;
          flex-direction: column;
          border-radius: 10px;
          box-shadow: 0 6px 24px rgba(0,0,0,0.25);
          overflow: hidden;
          border: 1px solid rgba(0,0,0,0.08);
        }
        .skh-panel.dark { background: #1f2125; color: #eee; }
        .skh-panel.light { background: #ffffff; color: #1a1a1a; }
        .skh-header {
          display: flex; align-items: center; justify-content: space-between;
          padding: 8px 10px; font-weight: 600; cursor: move;
        }
        .skh-header .skh-count { font-weight: 400; opacity: 0.7; font-size: 12px; }
        .skh-controls { display: flex; gap: 4px; align-items: center; }
        .skh-btn {
          border: none; background: rgba(127,127,127,0.15); border-radius: 6px;
          padding: 3px 7px; cursor: pointer; font-size: 12px; line-height: 1.4;
        }
        .skh-btn:hover { background: rgba(127,127,127,0.3); }
        .skh-nav { display: flex; gap: 6px; padding: 6px 10px; align-items: center; }
        .skh-list { overflow-y: auto; padding: 4px 6px 8px; }
        .skh-item {
          display: flex; align-items: center; justify-content: space-between;
          padding: 5px 6px; border-radius: 6px; cursor: pointer; gap: 6px;
        }
        .skh-item:hover { background: rgba(127,127,127,0.15); }
        .skh-item .swatch { width: 10px; height: 10px; border-radius: 3px; flex-shrink: 0; }
        .skh-item .label { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .skh-item .count { opacity: 0.7; font-size: 11px; }
        .skh-collapsed { width: auto; padding: 6px 10px; cursor: pointer; }
        .skh-empty { padding: 10px; opacity: 0.6; font-size: 12px; }
      </style>
      <div class="skh-panel"></div>
    `;
    makeDraggable(widgetHost, widgetRoot.querySelector('.skh-panel'));
  }

  function makeDraggable(host, handleContainer) {
    let dragging = false;
    let offsetX = 0, offsetY = 0;
    widgetRoot.addEventListener('mousedown', (e) => {
      const header = e.composedPath().find((el) => el.classList && el.classList.contains('skh-header'));
      if (!header) return;
      dragging = true;
      const rect = host.getBoundingClientRect();
      offsetX = e.clientX - rect.left;
      offsetY = e.clientY - rect.top;
      e.preventDefault();
    });
    document.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      host.style.left = (e.clientX - offsetX) + 'px';
      host.style.top = (e.clientY - offsetY) + 'px';
      host.style.right = 'auto';
      host.style.bottom = 'auto';
    });
    document.addEventListener('mouseup', () => { dragging = false; });
  }

  function positionWidget() {
    if (!widgetHost) return;
    widgetHost.style.top = '';
    widgetHost.style.bottom = '';
    widgetHost.style.left = '';
    widgetHost.style.right = '';
    const margin = '16px';
    switch (settings.counterPosition) {
      case 'bottom-left': widgetHost.style.bottom = margin; widgetHost.style.left = margin; break;
      case 'top-right': widgetHost.style.top = margin; widgetHost.style.right = margin; break;
      case 'top-left': widgetHost.style.top = margin; widgetHost.style.left = margin; break;
      default: widgetHost.style.bottom = margin; widgetHost.style.right = margin; break;
    }
  }

  function resolveTheme() {
    if (settings.theme === 'dark') return 'dark';
    if (settings.theme === 'light') return 'light';
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function renderWidget() {
    if (!settings) return;
    if (!allMatches.length && !settings.counterPinned) {
      if (widgetHost) widgetHost.remove(), (widgetHost = null);
      return;
    }
    ensureWidget();
    positionWidget();
    const panel = widgetRoot.querySelector('.skh-panel');
    const theme = resolveTheme();
    panel.className = 'skh-panel ' + theme;

    if (widgetCollapsed) {
      panel.classList.add('skh-collapsed');
      panel.innerHTML = `<div class="skh-collapsed" id="skh-expand">🔎 ${allMatches.length}</div>`;
      panel.querySelector('#skh-expand').addEventListener('click', () => {
        widgetCollapsed = false;
        renderWidget();
      });
      return;
    }
    panel.classList.remove('skh-collapsed');

    const counts = [];
    for (const kw of keywords) {
      const list = matchesByKeyword.get(kw.id);
      if (list && list.length) counts.push({ kw, count: list.length });
    }

    const listHtml = counts.length
      ? counts.map(({ kw, count }) => `
          <div class="skh-item" data-kw="${kw.id}">
            <span class="swatch" style="background:${kw.color || categoryColor(kw.category)}"></span>
            <span class="label" title="${escapeHtml(kw.text)}">${escapeHtml(kw.text)}</span>
            <span class="count">${count}</span>
          </div>`).join('')
      : `<div class="skh-empty">No matches on this page.</div>`;

    panel.innerHTML = `
      <div class="skh-header">
        <span>Matches Found <span class="skh-count">(${allMatches.length})</span></span>
        <div class="skh-controls">
          <button class="skh-btn" id="skh-pin" title="Pin panel">${settings.counterPinned ? '📌' : '📍'}</button>
          <button class="skh-btn" id="skh-pause" title="Pause/resume">${paused ? '▶' : '⏸'}</button>
          <button class="skh-btn" id="skh-min" title="Minimize">—</button>
        </div>
      </div>
      <div class="skh-nav">
        <button class="skh-btn" id="skh-prev">◀ Prev</button>
        <button class="skh-btn" id="skh-next">Next ▶</button>
      </div>
      <div class="skh-list">${listHtml}</div>
    `;

    panel.querySelector('#skh-prev').addEventListener('click', jumpPrev);
    panel.querySelector('#skh-next').addEventListener('click', jumpNext);
    panel.querySelector('#skh-min').addEventListener('click', () => { widgetCollapsed = true; renderWidget(); });
    panel.querySelector('#skh-pause').addEventListener('click', () => togglePause());
    panel.querySelector('#skh-pin').addEventListener('click', async () => {
      settings.counterPinned = !settings.counterPinned;
      await SKH.saveSettings(settings);
      renderWidget();
    });
    panel.querySelectorAll('.skh-item').forEach((item) => {
      item.addEventListener('click', () => jumpToKeyword(item.dataset.kw));
    });
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // ---------- Dynamic style injection for highlight appearance ----------

  function injectDynamicStyle() {
    let styleEl = document.getElementById('skh-dynamic-style');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'skh-dynamic-style';
      document.documentElement.appendChild(styleEl);
    }
    const glow = settings.glow ? `box-shadow: 0 0 6px 1px ${settings.highlightColor};` : '';
    styleEl.textContent = `
      mark.skh-highlight {
        background-color: var(--skh-bg, ${settings.highlightColor}) !important;
        color: ${settings.textColor} !important;
        border-radius: ${settings.borderRadius}px !important;
        padding: ${settings.padding}px !important;
        font-weight: ${settings.fontWeight} !important;
        font-size: ${settings.fontSize}px !important;
        opacity: ${settings.opacity} !important;
        ${glow}
      }
      mark.skh-highlight.skh-active {
        background-color: ${settings.activeColor} !important;
        ${settings.glow ? `box-shadow: 0 0 8px 2px ${settings.activeColor};` : ''}
      }
    `;
  }

  // ---------- Pause handling ----------

  async function togglePause() {
    paused = !paused;
    await chrome.runtime.sendMessage({ action: 'set-pause-state', paused });
    if (paused) {
      clearAllHighlights();
    } else {
      buildPatterns();
      runHighlightPass(document.body);
    }
    renderWidget();
  }

  function clearAllHighlights() {
    document.querySelectorAll('mark.skh-highlight').forEach((mark) => {
      const text = document.createTextNode(mark.textContent);
      mark.parentNode.replaceChild(text, mark);
    });
    // Text nodes are new, so future passes will re-scan them once unpaused.
    allMatches = [];
    matchesByKeyword = new Map();
    globalIndex = -1;
    renderWidget();
  }

  // ---------- Init ----------

  async function init() {
    settings = await SKH.getSettings();
    keywords = await SKH.getKeywords();
    categories = await SKH.getCategories();
    excludeSelectors = settings.excludeSelectors || [];

    enabledForDomain = SKH.isDomainAllowed(location.hostname, settings);

    const pauseState = await chrome.runtime.sendMessage({ action: 'get-pause-state' }).catch(() => ({ paused: false }));
    paused = !!(pauseState && pauseState.paused);

    injectDynamicStyle();
    buildPatterns();

    if (settings.extensionEnabled && enabledForDomain && !paused) {
      runHighlightPass(document.body);
      observeMutations();
    }
  }

  // ---------- Messages from popup / options / background ----------

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    (async () => {
      switch (message.action) {
        case 'jump-next':
          jumpNext();
          sendResponse({ ok: true });
          break;
        case 'jump-prev':
          jumpPrev();
          sendResponse({ ok: true });
          break;
        case 'toggle-pause':
          await togglePause();
          sendResponse({ paused });
          break;
        case 'get-status':
          rebuildMatchIndex();
          sendResponse({
            paused,
            enabledForDomain,
            extensionEnabled: settings.extensionEnabled,
            totalMatches: allMatches.length,
            keywordsWithMatches: Array.from(matchesByKeyword.keys()).length
          });
          break;
        case 'keywords-updated':
        case 'settings-updated':
          await reloadAndRescan();
          sendResponse({ ok: true });
          break;
        case 'context-edit-last-highlight':
          if (lastRightClickedHighlight) {
            const kwId = lastRightClickedHighlight.dataset.skhKwId;
            const newText = prompt('Edit keyword:', lastRightClickedHighlight.dataset.skhKwText);
            if (newText !== null && newText.trim()) {
              const list = await SKH.getKeywords();
              const kw = list.find((k) => k.id === kwId);
              if (kw) {
                kw.text = newText.trim();
                await SKH.saveKeywords(list);
                await reloadAndRescan();
              }
            }
          }
          sendResponse({ ok: true });
          break;
        case 'context-remove-last-highlight':
          if (lastRightClickedHighlight) {
            const kwId = lastRightClickedHighlight.dataset.skhKwId;
            const list = await SKH.getKeywords();
            const filtered = list.filter((k) => k.id !== kwId);
            await SKH.saveKeywords(filtered);
            await reloadAndRescan();
          }
          sendResponse({ ok: true });
          break;
        default:
          sendResponse({ ok: false });
      }
    })();
    return true; // keep sendResponse channel open for async work
  });

  async function reloadAndRescan() {
    settings = await SKH.getSettings();
    keywords = await SKH.getKeywords();
    categories = await SKH.getCategories();
    excludeSelectors = settings.excludeSelectors || [];
    enabledForDomain = SKH.isDomainAllowed(location.hostname, settings);
    injectDynamicStyle();
    buildPatterns();
    clearAllHighlights();
    if (settings.extensionEnabled && enabledForDomain && !paused) {
      runHighlightPass(document.body);
    } else {
      observer.disconnect();
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[SKH.KEYS.KEYWORDS] || changes[SKH.KEYS.SETTINGS] || changes.skh_categories) {
      reloadAndRescan();
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
