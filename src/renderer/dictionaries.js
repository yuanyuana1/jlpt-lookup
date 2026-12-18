(() => {
  const panel = document.getElementById('dictPanel');
  const list = document.getElementById('dictList');
  const status = document.getElementById('dictStatus');
  const cancel = panel.querySelector('[data-dict="cancel"]');
  let busy = false;

  function render(rows) {
    list.innerHTML = rows.map(({ id, name, enabled, count }, index) => `
      <div class="dict-row">
        <label><input type="checkbox" data-dict="toggle" data-id="${id}" ${enabled ? 'checked' : ''}>${escapeHtml(name)} (${count.toLocaleString()})</label>
        ${index ? `<button class="btn-secondary" data-dict="up" data-id="${id}" title="${t('dictUp')}">↑</button>` : ''}
        <button class="btn-secondary" data-dict="remove" data-id="${id}">${t('dictRemove')}</button>
      </div>`).join('');
  }

  async function run(action, id) {
    if (busy) return;
    if (action === 'remove' && !confirm(t('dictConfirm'))) return;
    busy = true;
    const installing = action === 'import';
    status.textContent = installing ? t('dictBusy') : '';
    cancel.hidden = !installing;
    panel.querySelectorAll('button,input').forEach(el => { el.disabled = el !== cancel; });
    try {
      render(await window.api.dictionaries(action, id));
      status.textContent = '';
    } catch (error) {
      console.error('Dictionary operation failed', error);
      status.textContent = `${t('UNKNOWN')} ${error.message}`;
    } finally {
      busy = false;
      cancel.hidden = true;
      panel.querySelectorAll('button,input').forEach(el => { el.disabled = false; });
    }
  }

  panel.addEventListener('toggle', () => { if (panel.open) run('list'); });
  panel.addEventListener('click', async event => {
    const { dict, id } = event.target.dataset;
    if (!dict) return;
    if (dict === 'toggle') event.preventDefault();
    if (dict === 'cancel') {
      try {
        await window.api.dictionaries('cancel');
      } catch (error) {
        status.textContent = error.message;
      }
    } else run(dict, Number(id));
  });
})();
