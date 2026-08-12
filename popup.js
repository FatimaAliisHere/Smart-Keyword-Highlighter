(async function () {
  'use strict';

  let settings = await SKH.getSettings();
  let keywords = await SKH.getKeywords();
  let categories = await SKH.getCategories();
  let editingId = null;
  let searchQuery = '';

  applyTheme();

  const masterToggle = document.getElementById('masterToggle');
  const searchInput = document.getElementById('searchInput');
  const addKeywordBtn = document.getElementById('addKeywordBtn');
  const kwForm = document.getElementById('kwForm');
  const kwText = document.getElementById('kwText');
  const kwCategory = document.getElementById('kwCategory');
  const kwCaseSensitive = document.getElementById('kwCaseSensitive');
  const kwWholeWord = document.getElementById('kwWholeWord');
  const kwRegex = document.getElementById('kwRegex');
  const kwSaveBtn = document.getElementById('kwSaveBtn');
  const kwCancelBtn = document.getElementById('kwCancelBtn');
  const kwList = document.getElementById('kwList');
  const pauseTabBtn = document.getElementById('pauseTabBtn');
  const openOptionsBtn = document.getElementById('openOptionsBtn');
  const exportBtn = document.getElementById('exportBtn');
  const importFile = document.getElementById('importFile');
  const domainNote = document.getElementById('domainNote');

  function applyTheme() {
    document.body.classList.remove('theme-light', 'theme-dark');
    if (settings.theme === 'light') document.body.classList.add('theme-light');
    else if (settings.theme === 'dark') document.body.classList.add('theme-dark');
    // 'system' falls back to the prefers-color-scheme media query in CSS.
  }

  function populateCategoryOptions() {
    kwCategory.innerHTML = categories.map((c) => `<option value="${c.name}">${c.name}</option>`).join('');
  }

  function renderStats(pageStatus) {
    document.getElementById('statTotalKeywords').textContent = keywords.length;
    document.getElementById('statEnabledKeywords').textContent = keywords.filter((k) => k.enabled).length;
    const today = new Date().toISOString().slice(0, 10);
    SKH.getStats().then((stats) => {
      document.getElementById('statTodayMatches').textContent = stats[today] || 0;
    });
    document.getElementById('statPageMatches').textContent = pageStatus ? pageStatus.totalMatches : '–';
  }

  function categoryColor(name) {
    const cat = categories.find((c) => c.name === name);
    return cat ? cat.color : '#FFEB3B';
  }

  function renderKeywordList() {
    const q = searchQuery.trim().toLowerCase();
    const filtered = keywords.filter((k) => !q || k.text.toLowerCase().includes(q));
    if (!filtered.length) {
      kwList.innerHTML = `<div class="kw-empty">${keywords.length ? 'No keywords match your search.' : 'No keywords yet — add your first one above.'}</div>`;
      return;
    }
    kwList.innerHTML = filtered.map((k) => `
      <div class="kw-item ${k.enabled ? '' : 'disabled'}" data-id="${k.id}">
        <span class="swatch" style="background:${categoryColor(k.category)}"></span>
        <span class="text" title="${escapeHtml(k.text)}">${escapeHtml(k.text)}</span>
        <span class="tags">
          ${k.regex ? '<span class="tag">regex</span>' : ''}
          ${k.wholeWord ? '<span class="tag">word</span>' : ''}
          ${k.caseSensitive ? '<span class="tag">Aa</span>' : ''}
          ${k.favorite ? '<span class="tag">★</span>' : ''}
        </span>
        <span class="actions">
          <button class="icon-btn fav-btn" title="Favorite">${k.favorite ? '★' : '☆'}</button>
          <button class="icon-btn toggle-btn" title="Enable/disable">${k.enabled ? '👁' : '🚫'}</button>
          <button class="icon-btn edit-btn" title="Edit">✎</button>
          <button class="icon-btn delete-btn" title="Delete">🗑</button>
        </span>
      </div>
    `).join('');

    kwList.querySelectorAll('.kw-item').forEach((item) => {
      const id = item.dataset.id;
      item.querySelector('.fav-btn').addEventListener('click', () => toggleField(id, 'favorite'));
      item.querySelector('.toggle-btn').addEventListener('click', () => toggleField(id, 'enabled'));
      item.querySelector('.edit-btn').addEventListener('click', () => openEditForm(id));
      item.querySelector('.delete-btn').addEventListener('click', () => deleteKeyword(id));
    });
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  async function toggleField(id, field) {
    const kw = keywords.find((k) => k.id === id);
    if (!kw) return;
    kw[field] = !kw[field];
    await persistKeywords();
  }

  async function deleteKeyword(id) {
    keywords = keywords.filter((k) => k.id !== id);
    await persistKeywords();
  }

  function openAddForm() {
    editingId = null;
    kwText.value = '';
    kwCategory.value = 'General';
    kwCaseSensitive.checked = false;
    kwWholeWord.checked = false;
    kwRegex.checked = false;
    kwForm.hidden = false;
    kwText.focus();
  }

  function openEditForm(id) {
    const kw = keywords.find((k) => k.id === id);
    if (!kw) return;
    editingId = id;
    kwText.value = kw.text;
    kwCategory.value = kw.category || 'General';
    kwCaseSensitive.checked = !!kw.caseSensitive;
    kwWholeWord.checked = !!kw.wholeWord;
    kwRegex.checked = !!kw.regex;
    kwForm.hidden = false;
    kwText.focus();
  }

  function closeForm() {
    kwForm.hidden = true;
    editingId = null;
  }

  async function saveForm() {
    const text = kwText.value.trim();
    if (!text) { kwText.focus(); return; }

    if (kwRegex.checked) {
      try { new RegExp(text); } catch (e) {
        alert('That is not a valid regular expression:\n' + e.message);
        return;
      }
    }

    if (editingId) {
      const kw = keywords.find((k) => k.id === editingId);
      Object.assign(kw, {
        text,
        category: kwCategory.value,
        caseSensitive: kwCaseSensitive.checked,
        wholeWord: kwWholeWord.checked,
        regex: kwRegex.checked
      });
    } else {
      keywords.push({
        id: SKH.generateId(),
        text,
        enabled: true,
        caseSensitive: kwCaseSensitive.checked,
        wholeWord: kwWholeWord.checked,
        regex: kwRegex.checked,
        category: kwCategory.value,
        favorite: false,
        createdAt: Date.now()
      });
    }
    await persistKeywords();
    closeForm();
  }

  async function persistKeywords() {
    await SKH.saveKeywords(keywords);
    renderKeywordList();
    renderStats();
    notifyActiveTab({ action: 'keywords-updated' });
  }

  function notifyActiveTab(payload) {
    chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
      if (tab && tab.id) chrome.tabs.sendMessage(tab.id, payload).catch(() => {});
    });
  }

  // ---------- Import / Export ----------

  function parseImportedText(filename, content) {
    const lines = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (filename.endsWith('.csv')) {
      // Expect: text,category,caseSensitive,wholeWord,regex (header optional)
      return lines
        .map((line) => {
          const parts = line.split(',');
          return {
            id: SKH.generateId(),
            text: (parts[0] || '').trim().replace(/^"|"$/g, ''),
            category: (parts[1] || 'General').trim() || 'General',
            caseSensitive: /true/i.test(parts[2] || ''),
            wholeWord: /true/i.test(parts[3] || ''),
            regex: /true/i.test(parts[4] || ''),
            enabled: true,
            favorite: false,
            createdAt: Date.now()
          };
        })
        .filter((k) => k.text && k.text.toLowerCase() !== 'text');
    }
    // plain .txt — one keyword/phrase/sentence per line
    return lines.map((line) => ({
      id: SKH.generateId(),
      text: line,
      category: 'General',
      caseSensitive: false,
      wholeWord: false,
      regex: false,
      enabled: true,
      favorite: false,
      createdAt: Date.now()
    }));
  }

  importFile.addEventListener('change', async () => {
    const file = importFile.files[0];
    if (!file) return;
    const content = await file.text();
    let imported = [];
    if (file.name.endsWith('.json')) {
      try {
        const data = JSON.parse(content);
        if (Array.isArray(data)) {
          imported = data.map((k) => ({ ...k, id: SKH.generateId() }));
        } else if (data.keywords) {
          await SKH.importAllData(data);
          keywords = await SKH.getKeywords();
          settings = await SKH.getSettings();
          categories = await SKH.getCategories();
          renderKeywordList();
          renderStats();
          importFile.value = '';
          return;
        }
      } catch (e) {
        alert('Could not parse JSON file: ' + e.message);
        return;
      }
    } else {
      imported = parseImportedText(file.name, content);
    }
    keywords = keywords.concat(imported);
    await persistKeywords();
    importFile.value = '';
  });

  exportBtn.addEventListener('click', async () => {
    const data = await SKH.exportAllData();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'smart-keyword-highlighter-export.json';
    a.click();
    URL.revokeObjectURL(url);
  });

  // ---------- Pause / master toggle ----------

  masterToggle.checked = settings.extensionEnabled;
  masterToggle.addEventListener('change', async () => {
    settings.extensionEnabled = masterToggle.checked;
    await SKH.saveSettings(settings);
    notifyActiveTab({ action: 'settings-updated' });
  });

  async function refreshPauseButton() {
    const status = await sendToActiveTab({ action: 'get-status' });
    if (status) {
      pauseTabBtn.textContent = status.paused ? '▶ Resume on this tab' : '⏸ Pause on this tab';
      renderStats(status);
      if (!status.enabledForDomain) {
        domainNote.textContent = 'Highlighting is disabled for this domain by your filter settings.';
      } else {
        domainNote.textContent = '';
      }
    } else {
      pauseTabBtn.textContent = '⏸ Pause on this tab';
      renderStats(null);
      domainNote.textContent = 'Could not reach this page (may be a restricted browser page).';
    }
  }

  function sendToActiveTab(payload) {
    return new Promise((resolve) => {
      chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
        if (!tab || !tab.id) return resolve(null);
        chrome.tabs.sendMessage(tab.id, payload, (response) => {
          if (chrome.runtime.lastError) resolve(null);
          else resolve(response);
        });
      });
    });
  }

  pauseTabBtn.addEventListener('click', async () => {
    const res = await sendToActiveTab({ action: 'toggle-pause' });
    if (res) pauseTabBtn.textContent = res.paused ? '▶ Resume on this tab' : '⏸ Pause on this tab';
  });

  openOptionsBtn.addEventListener('click', () => chrome.runtime.openOptionsPage());

  // ---------- Search & form wiring ----------

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    renderKeywordList();
  });
  addKeywordBtn.addEventListener('click', openAddForm);
  kwCancelBtn.addEventListener('click', closeForm);
  kwSaveBtn.addEventListener('click', saveForm);
  kwText.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveForm(); });

  // ---------- Initial render ----------

  populateCategoryOptions();
  renderKeywordList();
  renderStats();
  refreshPauseButton();
})();
