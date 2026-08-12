(async function () {
  'use strict';

  let settings = await SKH.getSettings();
  let categories = await SKH.getCategories();

  // ---------- Tabs ----------
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.add('hidden'));
      btn.classList.add('active');
      document.getElementById('tab-' + btn.dataset.tab).classList.remove('hidden');
    });
  });

  // ---------- Field bindings ----------
  const $ = (id) => document.getElementById(id);

  function loadFormFromSettings() {
    $('highlightColor').value = settings.highlightColor;
    $('textColor').value = settings.textColor;
    $('activeColor').value = settings.activeColor;
    $('borderRadius').value = settings.borderRadius;
    $('padding').value = settings.padding;
    $('fontSize').value = settings.fontSize;
    $('fontWeight').value = String(settings.fontWeight);
    $('opacity').value = settings.opacity;
    $('glow').checked = settings.glow;
    $('theme').value = settings.theme;
    $('counterPosition').value = settings.counterPosition;
    $('counterPinned').checked = settings.counterPinned;

    $('autoScrollFirst').checked = settings.autoScrollFirst;
    $('smoothScroll').checked = settings.smoothScroll;
    $('animation').checked = settings.animation;
    $('ignoreHiddenText').checked = settings.ignoreHiddenText;
    $('notifications').checked = settings.notifications;
    $('syncEnabled').checked = settings.syncEnabled;
    $('excludeSelectors').value = (settings.excludeSelectors || []).join('\n');

    $('domainMode').value = settings.domainMode;
    $('domainWhitelist').value = (settings.domainWhitelist || []).join('\n');
    $('domainBlacklist').value = (settings.domainBlacklist || []).join('\n');
  }

  function readFormIntoSettings() {
    settings.highlightColor = $('highlightColor').value;
    settings.textColor = $('textColor').value;
    settings.activeColor = $('activeColor').value;
    settings.borderRadius = Number($('borderRadius').value);
    settings.padding = Number($('padding').value);
    settings.fontSize = Number($('fontSize').value);
    settings.fontWeight = $('fontWeight').value;
    settings.opacity = Number($('opacity').value);
    settings.glow = $('glow').checked;
    settings.theme = $('theme').value;
    settings.counterPosition = $('counterPosition').value;
    settings.counterPinned = $('counterPinned').checked;

    settings.autoScrollFirst = $('autoScrollFirst').checked;
    settings.smoothScroll = $('smoothScroll').checked;
    settings.animation = $('animation').checked;
    settings.ignoreHiddenText = $('ignoreHiddenText').checked;
    settings.notifications = $('notifications').checked;
    settings.syncEnabled = $('syncEnabled').checked;
    settings.excludeSelectors = $('excludeSelectors').value.split('\n').map((s) => s.trim()).filter(Boolean);

    settings.domainMode = $('domainMode').value;
    settings.domainWhitelist = $('domainWhitelist').value.split('\n').map((s) => s.trim()).filter(Boolean);
    settings.domainBlacklist = $('domainBlacklist').value.split('\n').map((s) => s.trim()).filter(Boolean);
  }

  // request notification permission proactively is not needed; chrome.notifications
  // permission is already declared in the manifest.

  $('notifications').addEventListener('change', () => {
    if ($('notifications').checked && 'Notification' in window && Notification.permission === 'default') {
      // No-op: chrome.notifications doesn't require the Web Notifications
      // permission prompt, this is just a safety no-op for clarity.
    }
  });

  // ---------- Categories ----------
  function renderCategories() {
    const list = $('categoryList');
    list.innerHTML = categories.map((c, idx) => `
      <div class="category-item" data-idx="${idx}">
        <input type="color" class="cat-color" value="${c.color}" />
        <input type="text" class="cat-name" value="${c.name}" ${c.name === 'General' ? 'data-locked="1"' : ''} />
        <button class="btn" data-action="remove-cat" ${c.name === 'General' ? 'disabled title="General cannot be removed"' : ''}>Remove</button>
      </div>
    `).join('');

    list.querySelectorAll('.category-item').forEach((row) => {
      const idx = Number(row.dataset.idx);
      row.querySelector('.cat-color').addEventListener('change', (e) => {
        categories[idx].color = e.target.value;
      });
      row.querySelector('.cat-name').addEventListener('change', (e) => {
        categories[idx].name = e.target.value.trim() || categories[idx].name;
      });
      const removeBtn = row.querySelector('[data-action="remove-cat"]');
      removeBtn.addEventListener('click', () => {
        categories.splice(idx, 1);
        renderCategories();
      });
    });
  }

  $('addCategoryBtn').addEventListener('click', () => {
    const name = $('newCategoryName').value.trim();
    if (!name) return;
    if (categories.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
      alert('A category with that name already exists.');
      return;
    }
    categories.push({ name, color: $('newCategoryColor').value });
    $('newCategoryName').value = '';
    renderCategories();
  });

  // ---------- History ----------
  async function renderHistory() {
    const history = await SKH.getHistory();
    const list = $('historyList');
    if (!history.length) {
      list.innerHTML = '<div class="hint">No history recorded yet.</div>';
      return;
    }
    list.innerHTML = history.slice(0, 100).map((h) => `
      <div class="history-item">
        <span>${escapeHtml(h.keyword || h.text || 'Match')} ${h.url ? '— ' + escapeHtml(h.url) : ''}</span>
        <span class="hist-when">${new Date(h.time).toLocaleString()}</span>
      </div>
    `).join('');
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // ---------- Backup & restore ----------
  $('exportAllBtn').addEventListener('click', async () => {
    const data = await SKH.exportAllData();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'smart-keyword-highlighter-backup.json';
    a.click();
    URL.revokeObjectURL(url);
  });

  $('importAllFile').addEventListener('change', async () => {
    const file = $('importAllFile').files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      await SKH.importAllData(data);
      settings = await SKH.getSettings();
      categories = await SKH.getCategories();
      loadFormFromSettings();
      renderCategories();
      renderHistory();
      showSaveStatus('Backup restored.');
    } catch (e) {
      alert('Could not restore backup: ' + e.message);
    }
    $('importAllFile').value = '';
  });

  // ---------- Save ----------
  function showSaveStatus(msg) {
    const el = $('saveStatus');
    el.textContent = msg;
    setTimeout(() => { if (el.textContent === msg) el.textContent = ''; }, 2500);
  }

  $('saveBtn').addEventListener('click', async () => {
    readFormIntoSettings();
    await SKH.saveSettings(settings);
    await SKH.saveCategories(categories);
    showSaveStatus('Settings saved ✓');
    chrome.tabs.query({}, (tabs) => {
      tabs.forEach((tab) => {
        if (tab.id) chrome.tabs.sendMessage(tab.id, { action: 'settings-updated' }).catch(() => {});
      });
    });
  });

  // ---------- Init ----------
  loadFormFromSettings();
  renderCategories();
  renderHistory();
})();
