(() => {
  const labels = {
    search: ['搜索单词、读音、释义、原句或备注', 'Search words, readings, meanings, sources or notes', '単語・読み・意味・原文・メモを検索'],
    history: ['搜索历史', 'Search history', '履歴を検索'],
    all: ['全部类型', 'All types', '全種類'],
    total: ['全部收藏', 'Saved', '登録数'],
    article: ['文章', 'Article', '文章'],
    levels: ['全部等级', 'All levels', '全レベル'],
    unknown: ['无等级', 'Unrated', 'レベルなし'],
    status: ['全部状态', 'All states', 'すべての状態'],
    mastered: ['已掌握', 'Mastered', '習得済み'],
    learning: ['学习中', 'Learning', '学習中'],
    note: ['备注', 'Note', 'メモ'],
    source: ['原句', 'Source', '原文'],
    save: ['保存', 'Save', '保存'],
    cancel: ['取消', 'Cancel', 'キャンセル'],
    remove: ['删除', 'Delete', '削除'],
    review: ['复习', 'Review', '復習'],
    show: ['显示答案', 'Reveal answer', '答えを見る'],
    again: ['还不熟', 'Still learning', '未習得'],
    exit: ['退出复习', 'End review', '復習を終了'],
    finished: ['本轮复习完成', 'Review complete', '復習が終わりました'],
    export: ['导出筛选结果', 'Export filtered items', '絞り込み結果を出力'],
    none: ['没有匹配的记录', 'No matches', '該当なし'],
    undated: ['日期不详', 'Unknown date', '日付不明'],
    error: ['操作失败，请重试', 'Operation failed. Please retry.', '処理に失敗しました。もう一度お試しください。']
  };
  const label = key => labels[key][{ zh: 0, en: 1, ja: 2 }[currentLang] ?? 0];
  const byId = id => document.getElementById(id);
  const typeName = type => type === 'article' ? label('article') : t(`history_${type}`);
  const level = row => /^[nN]?[1-5]$/.test(row.jlpt_level) ? `N${String(row.jlpt_level).slice(-1)}` : '';
  const source = row => row.sentence !== row.word ? row.sentence : '';
  const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase();

  function element(tag, className = '', text = '') {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = text;
    return el;
  }

  document.head.append(element('style', '', `
    .study-bar { display:flex; gap:6px; flex-wrap:wrap; align-items:center; margin:6px 0 }
    .study-bar :is(select,input,textarea), .study-action {
      min-width:0; font:inherit; font-size:12px; padding:5px 8px; border-radius:6px;
      border:1px solid var(--border-sub); background:var(--bg-input); color:var(--text-secondary)
    }
    .study-bar input { flex:1 1 180px }
    .study-bar textarea { flex:1 0 100%; resize:vertical }
    .study-action, .study-link { cursor:pointer }
    .study-link { color:var(--text-primary); background:none; border:none; text-align:left;
      font:inherit; font-size:14px; flex:1; min-width:0; white-space:pre-wrap; overflow-wrap:anywhere }
    .study-action:hover, .study-active, .study-link:hover { color:var(--accent); background:var(--accent-bg) }
    .study-entry { border-bottom:1px solid var(--border); padding:6px 0; overflow-wrap:anywhere }
    .study-sub { color:var(--text-muted); font-size:12px; white-space:pre-wrap; margin:4px 0 }
    .study-date { color:var(--text-muted); font-size:12px; margin:14px 0 4px }
    .study-preview { display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden }
    .study-card { padding:12px; background:var(--bg-surface); border-radius:8px }
    .study-prompt { white-space:pre-wrap; overflow-wrap:anywhere; font-size:18px; margin:16px 0 }
  `));

  async function run(action) {
    try {
      await action();
    } catch (error) {
      console.error(error);
      alert(label('error'));
    }
  }

  function button(text, action, title = text, cls = 'study-action') {
    const btn = element('button', cls, text);
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.onclick = () => run(() => action(btn));
    return btn;
  }

  function search(text, preview = false) {
    return button(text, () => {
      byId('searchInput').value = text;
      byId('tabSearch').click();
      return doSearch();
    }, text, preview ? 'study-link study-preview' : 'study-link');
  }

  function speak(row) {
    return button('', btn => speakJapanese(row.reading || row.word, btn), t('speak'), 'speak-btn');
  }

  function filters(area, state, placeholder, render) {
    const bar = element('div', 'study-bar');
    const input = element('input');
    input.type = 'search';
    input.value = state.query;
    input.placeholder = label(placeholder);
    input.setAttribute('aria-label', input.placeholder);
    input.oninput = () => {
      state.query = input.value;
      render();
    };
    bar.append(input);
    area.replaceChildren(bar);

    function select(key, title, options) {
      const control = element('select');
      control.setAttribute('aria-label', label(title));
      for (const [value, text] of [['', label(title)], ...options]) control.add(new Option(text, value));
      control.value = state[key] || '';
      control.onchange = () => {
        state[key] = control.value;
        render();
      };
      bar.append(control);
    }
    select('type', 'all', ['word', 'sentence', 'article'].map(type => [type, typeName(type)]));
    return select;
  }

  function download(items, anki) {
    const csv = value => {
      const text = String(value ?? '');
      const prefix = /^\s*[=+\-@]/.test(text) ? "'" : '';
      return `"${prefix}${text.replace(/"/g, '""')}"`;
    };
    const field = value => escapeHtml(value).replace(/\r\n?|\n/g, '<br>').replace(/\t/g, ' ');
    const lines = anki ? ['#separator:tab', '#html:true'] :
      ['\uFEFFWord,Reading,Meaning,JLPT,POS,Sentence,Note,Mastered,Type'];
    for (const row of items) {
      const { word, reading, meaning, pos, note, mastered, type } = row;
      if (anki) {
        const answer = [reading, meaning, pos, level(row), source(row), note].filter(Boolean);
        lines.push(`${field(word)}\t${answer.map(field).join('<br>') || field(word)}`);
      } else {
        lines.push([word, reading, meaning, level(row), pos, row.sentence, note, mastered, type].map(csv).join(','));
      }
    }
    const link = element('a');
    const type = anki ? 'text/tab-separated-values' : 'text/csv';
    link.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: `${type};charset=utf-8` }));
    link.download = anki ? 'jlpt-anki.tsv' : 'jlpt-vocabulary.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  }

  function check(result) {
    if (!result.success) throw new Error(result.message || 'Study data write failed');
  }

  function details(row) {
    const info = element('div');
    const meta = [row.reading, row.pos, level(row)].filter(Boolean).join(' · ');
    if (meta) info.append(element('div', 'study-sub', meta));
    if (row.meaning) info.append(element('div', '', row.meaning));
    if (source(row)) info.append(element('div', 'study-sub', `${label('source')}: ${source(row)}`));
    if (row.note) info.append(element('div', 'study-sub', `${label('note')}: ${row.note}`));
    return info;
  }

  async function update(row, changes) {
    const result = await window.api.favoritesUpdateNote(row.id, changes);
    check(result);
    Object.assign(row, result.item);
  }

  function review(area, rows, finish) {
    let index = 0;
    function next() {
      const row = rows[index];
      const card = element('div', 'study-card');
      const bar = element('div', 'study-bar');
      bar.append(button(label('exit'), finish));
      area.replaceChildren(bar, card);
      if (!row) {
        card.textContent = label('finished');
        return;
      }
      bar.append(`${index + 1} / ${rows.length}`, speak(row));
      card.append(element('div', 'study-prompt', row.word));
      const grade = async mastered => {
        const buttons = card.querySelectorAll('button');
        buttons.forEach(btn => btn.disabled = true);
        try {
          await update(row, { mastered });
          index++;
          if (card.isConnected) next();
        } finally {
          buttons.forEach(btn => btn.disabled = false);
        }
      };
      card.append(button(label('show'), btn => {
        const actions = element('div', 'study-bar');
        actions.append(button(label('again'), () => grade(false)), button(label('mastered'), () => grade(true)));
        btn.replaceWith(details(row), actions);
      }));
    }
    next();
  }

  function favoriteEntry(row, render) {
    const entry = element('div', 'study-entry');
    const top = element('div', 'study-bar');
    if (row.type !== 'word') top.append(element('span', 'badge badge-pos', typeName(row.type)));
    top.append(search(row.word), speak(row));
    const actions = element('div', 'study-bar');
    const toggle = button(label(row.mastered ? 'mastered' : 'learning'), async () => {
      await update(row, { mastered: !row.mastered });
      render();
    });
    toggle.classList.toggle('study-active', row.mastered);
    toggle.setAttribute('aria-pressed', row.mastered);
    actions.append(toggle, button(label('note'), () => {
      const editor = element('div', 'study-bar');
      const input = element('textarea');
      input.value = row.note;
      input.placeholder = t('fav_note_placeholder');
      editor.append(input, button(label('save'), async () => {
        await update(row, input.value);
        render();
      }), button(label('cancel'), () => editor.replaceWith(actions)));
      actions.replaceWith(editor);
      input.focus();
    }), button('✕', async () => {
      check(await window.api.favoritesRemove(row.id));
      await loadFavorites();
      await updateFavButtons();
    }, t('fav_remove')));
    entry.append(top, details(row), actions);
    return entry;
  }

  const favoritesFilter = { query: '' };
  const historyFilter = { query: '' };

  function showFavorites(rows) {
    const area = byId('favoritesArea');
    const state = favoritesFilter;
    const list = element('div');
    const select = filters(area, state, 'search', render);
    const stats = element('div', 'study-stats');
    area.prepend(stats);
    select('level', 'levels', [...['N1', 'N2', 'N3', 'N4', 'N5'].map(value => [value, value]), ['unknown', label('unknown')]]);
    select('status', 'status', [['learning', label('learning')], ['mastered', label('mastered')]]);
    area.append(list);
    function render() {
      const query = normalize(state.query.trim());
      const items = rows.filter(row =>
        (!state.type || row.type === state.type) &&
        (!state.level || (level(row) || 'unknown') === state.level) &&
        (!state.status || row.mastered === (state.status === 'mastered')) &&
        [row.word, row.reading, row.meaning, row.note, row.sentence].some(value => normalize(value).includes(query)));
      byId('favCount').textContent = `${items.length} / ${rows.length}`;
      const mastered = rows.filter(row => row.mastered).length;
      stats.replaceChildren(...[rows.length, rows.length - mastered, mastered].map((count, i) => {
        const metric = element('div', '', label(['total', 'learning', 'mastered'][i]));
        metric.append(element('strong', '', count));
        return metric;
      }));
      list.replaceChildren();
      if (!items.length) {
        list.append(element('div', 'empty-state', rows.length ? label('none') : t('fav_empty')));
        return;
      }
      const actions = element('div', 'study-bar study-export');
      actions.append(button(label('review'), () => review(area, items, loadFavorites)),
        element('span', 'study-sub', label('export')),
        button('CSV', () => download(items, false)), button('Anki', () => download(items, true)));
      list.append(actions);
      for (const row of items) list.append(favoriteEntry(row, render));
    }
    render();
  }

  function showHistory(rows, saved) {
    const area = byId('historyArea');
    const list = element('div');
    const state = historyFilter;
    filters(area, state, 'history', render);
    area.append(list);
    const date = new Intl.DateTimeFormat(currentLang, { dateStyle: 'medium' });
    const time = new Intl.DateTimeFormat(currentLang, { timeStyle: 'short' });
    function render() {
      const query = normalize(state.query.trim());
      const items = rows.filter(row => (!state.type || row.mode === state.type) && normalize(row.text).includes(query));
      byId('historyCount').textContent = `${items.length} / ${rows.length}`;
      list.replaceChildren();
      if (!items.length) list.append(element('div', 'empty-state', rows.length ? label('none') : t('history_empty')));
      let lastDate;
      for (const row of items) {
        const created = new Date(row.createdAt);
        const day = isNaN(created) ? label('undated') : date.format(created);
        if (day !== lastDate) list.append(element('h3', 'study-date', day));
        lastDate = day;
        const entry = element('div', 'study-entry study-bar');
        entry.append(element('span', 'badge badge-pos', typeName(row.mode)), search(row.text, true));
        if (!isNaN(created)) entry.append(element('span', 'study-sub', time.format(created)));
        if (row.mode !== 'word') {
          const star = button(saved.has(row.text) ? '★' : '☆', async () => {
            const result = await window.api.favoritesAdd({ word: row.text, sentence: row.text, type: row.mode });
            if (result.message !== 'already_exists') check(result);
            saved.add(row.text);
            render();
          }, saved.has(row.text) ? t('fav_added') : t('fav_add'));
          star.disabled = saved.has(row.text);
          entry.append(star);
        }
        entry.append(button('✕', async () => {
          check(await window.api.historyRemove(row.id));
          await loadHistoryList();
        }, label('remove')));
        list.append(entry);
      }
    }
    render();
  }

  function loadHistoryList() {
    return run(async () => {
      const [rows, favorites] = await Promise.all([window.api.historyGet(), window.api.favoritesGet()]);
      showHistory(rows, new Set(favorites.map(row => row.word)));
    });
  }

  function loadFavorites(rows) {
    return run(async () => showFavorites(rows || await window.api.favoritesGet()));
  }

  byId('clearHistoryBtn').onclick = () => run(async () => {
    if (confirm(t('history_clear_confirm'))) {
      check(await window.api.historyClear());
      await loadHistoryList();
    }
  });
  window.loadHistoryList = loadHistoryList;
  window.loadFavorites = loadFavorites;
  window.updateFavoritesTab = async rows => {
    await loadFavorites(rows);
    if (byId('historyTab').classList.contains('active')) await loadHistoryList();
  };
})();
