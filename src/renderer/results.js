const resultArea = document.getElementById('resultArea') || document.getElementById('content');
const isPopup = resultArea.id === 'content';
// 当前语言
let currentLang = 'zh';

function t(key) {
  return LANGS[currentLang]?.ui?.[key] || LANGS.zh.ui[key] || key;
}


let currentResultData = null;
let querySequence = 0;

function resetQuery() {
  if (currentResultData?.llmPending) window.api.cancelAnalysis();
  currentResultData = null;
  resultArea.replaceChildren();
  stopSpeaking();
  resultArea.scrollTop = 0;
  return ++querySequence;
}

function displayLookup(data) {
  currentResultData = data;
  if (data.llmPending) runAnalysis(data);
  else renderResults(data);
}

async function runAnalysis(data) {
  const requestId = crypto.randomUUID();
  data.requestId = requestId;
  data.llmPending = true;
  data.error = null;
  renderResults(data);
  let analysis;
  try {
    analysis = await window.api.llmAnalyze(data.originalText, requestId);
  } catch (error) {
    console.error('Analysis failed:', error);
    analysis = { error: 'UNKNOWN' };
  }
  if (currentResultData !== data || data.requestId !== requestId) return;
  data.llmPending = false;
  if (!analysis || analysis.error) {
    data.error = analysis?.error || 'UNKNOWN';
    if (analysis?.translation) data.llmAnalysis = { translation: analysis.translation };
  } else {
    data.llmAnalysis = analysis;
  }
  renderResults(data);
}

window.api.onLLMTranslation(({ requestId, translation }) => {
  if (!currentResultData?.llmPending || currentResultData.requestId !== requestId) return;
  currentResultData.llmAnalysis = { translation };
  renderResults(currentResultData);
});

function action(name, label = name) {
  return `<button type="button" class="result-action" data-action="${name}">${t(label)}</button>`;
}

function fullTranslation(a) {
  return a?.translation || a?.sentences?.map(s => s.translation).join('\n') || '';
}

function renderResults(data) {
  const open = [...resultArea.querySelectorAll('details.sentence')].map(el => el.open);
  const translation = fullTranslation(data.llmAnalysis);
  let html = `<section class="reading-panel"><div class="result-tools">${t('original')}${action('copy-original', 'copy')}${renderSpeakButton(data.originalText)}</div>`;
  if (data.mode === 'sentence') {
    html += renderTokenParagraphs(data);
    if (translation) {
      html += `<div class="translation-panel"><div class="result-tools">${t('translation')}${action('copy-translation','copy')}${action('bilingual')}</div>
        <div class="ai-translation">${escapeHtml(translation)}</div></div>`;
    }
    if (data.llmPending) {
      html += `<div class="loading"><span class="spinner"></span>${t('ai_analyzing')}${action('cancel','settings_cancel')}</div>`;
    } else if (data.error) {
      html += `<div class="result-tools" role="alert">${t(data.error)} ${action('retry')} ${action('settings','settings_btn')}</div>`;
    }
    if (data.llmAnalysis) html += renderAIResult(data.llmAnalysis, data.tokens);
  }
  const entries = data.results.map(item => renderWordEntry(item, data.mode === 'word' && data.results.length === 1)).join('');
  const separate = entries && data.mode === 'sentence';
  if (separate) html += '</section><section class="entries-panel">';
  if (entries && data.llmAnalysis) {
    html += `<details><summary>${t('dict_section')} (${data.results.length})</summary>${entries}</details>`;
  } else {
    html += entries || (data.mode === 'word' ? `<div class="empty-state">${t('not_in_dict')}</div>` : '');
  }
  resultArea.innerHTML = html + '</section>';
  resultArea.querySelectorAll('details.sentence').forEach((el, i) => { el.open = open[i] ?? i === 0; });
  updateFavButtons();
}

async function copyText(button, text) {
  const label = button.textContent;
  button.disabled = true;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = t('copied');
  } catch (error) {
    console.error('Copy failed:', error);
    button.textContent = t('copyFailed');
  }
  setTimeout(() => { button.textContent = label; button.disabled = false; }, 1300);
}

async function showWordCard(button) {
  resultArea.querySelector('.word-card')?.remove();
  const card = document.createElement('div');
  card.className = 'word-card';
  card.popover = 'auto';
  resultArea.append(card);
  const { surface, base, reading } = button.dataset;
  card.textContent = t('loading');
  card.showPopover();
  const rect = button.getBoundingClientRect();
  const zoom = Number(document.body.style.zoom) || 1;
  card.style.left = `${Math.max(6, Math.min(rect.left, innerWidth - card.getBoundingClientRect().width - 8)) / zoom}px`;
  card.style.top = `${(rect.bottom + 5) / zoom}px`;
  try {
    const entry = await window.api.tokenLookup(surface, base);
    if (!card.isConnected || !card.matches(':popover-open')) return;
    card.innerHTML = `${action('close')} ${renderWordEntry(entry || {
      surface, reading, meaning: t('not_in_dict'), pos: button.title
    }, true)}`;
    if (entry?.error) card.textContent = t(entry.error);
    if (card.getBoundingClientRect().bottom > innerHeight) {
      card.style.top = `${Math.max(6, rect.top - card.getBoundingClientRect().height - 5) / zoom}px`;
    }
    updateFavButtons(card);
  } catch (error) {
    console.error('Token lookup failed:', error);
    card.textContent = t('UNKNOWN');
  }
}


let activeSpeechButton = null;

function supportsSpeechSynthesis() {
  return 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
}

function resetSpeechButton() {
  if (!activeSpeechButton) return;
  activeSpeechButton.classList.remove('speaking');
  activeSpeechButton.title = t('speak');
  activeSpeechButton.setAttribute('aria-label', t('speak'));
  activeSpeechButton = null;
}

function stopSpeaking() {
  if (supportsSpeechSynthesis()) window.speechSynthesis.cancel();
  resetSpeechButton();
}

function speakJapanese(text, button) {
  if (!text) return;
  if (!supportsSpeechSynthesis()) {
    button.title = t('speech_unavailable');
    button.setAttribute('aria-label', t('speech_unavailable'));
    return;
  }
  if (activeSpeechButton === button) {
    stopSpeaking();
    return;
  }

  stopSpeaking();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'ja-JP';
  utterance.rate = 0.9;
  const japaneseVoice = window.speechSynthesis.getVoices()
    .find(voice => voice.lang.toLowerCase().startsWith('ja'));
  if (japaneseVoice) utterance.voice = japaneseVoice;

  activeSpeechButton = button;
  button.classList.add('speaking');
  button.title = t('stop_speaking');
  button.setAttribute('aria-label', t('stop_speaking'));
  const finishSpeech = () => {
    if (activeSpeechButton === button) resetSpeechButton();
  };
  utterance.onend = finishSpeech;
  utterance.onerror = finishSpeech;
  window.speechSynthesis.speak(utterance);
}

function escapeAttribute(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function renderSpeakButton(text) {
  if (!text) return '';
  const label = t('speak');
  return `<button class="speak-btn" data-speak-text="${escapeAttribute(text)}" title="${label}" aria-label="${label}"></button>`;
}


function renderTokenRow(tokens) {
  if (!tokens || tokens.length === 0) return '';
  const posMap = {
    '名詞': 'token-noun', '動詞': 'token-verb',
    '形容詞': 'token-adj', '形容動詞': 'token-adj',
    '副詞': 'token-adv', '助詞': 'token-particle',
    '助動詞': 'token-aux'
  };
  const spans = tokens
    .filter(t => t.surface_form && t.surface_form.trim())
    .map(t => {
      const cls = posMap[t.pos] || 'token-other';
      return `<button type="button" class="token ${cls}" data-surface="${escapeHtml(t.surface_form)}" data-base="${escapeHtml(t.basic_form)}" data-reading="${escapeHtml(t.reading)}" title="${escapeHtml(t.pos)}">${renderFurigana(escapeHtml(t.surface_form), escapeHtml(t.reading))}</button>`;
    }).join('');
  return `<div class="token-row">${spans}</div>`;
}

function renderTokenParagraphs(data) {
  if (!Array.isArray(data.paragraphs) || data.paragraphs.length < 2) {
    return renderTokenRow(data.tokens);
  }
  const rows = data.paragraphs.map(paragraph => renderTokenRow(paragraph.tokens)).filter(Boolean);
  return rows.length > 1 ? `<div class="token-paragraphs">${rows.join('')}</div>` : rows.join('');
}

function renderFurigana(surface, reading) {
  if (window.appConfig?.showFurigana === false) return surface;
  if (!/[\u3400-\u9fff々]/.test(surface) || !reading) return surface;

  const parts = surface.match(/[\u3400-\u9fff々]+|[^\u3400-\u9fff々]+/g) || [];
  if (parts.length === 1) return `<ruby>${surface}<rt>${reading}</rt></ruby>`;

  let remainingReading = reading;
  return parts.map((part, index) => {
    if (!/[\u3400-\u9fff々]/.test(part)) {
      if (remainingReading.startsWith(part)) remainingReading = remainingReading.slice(part.length);
      return part;
    }
    const nextKana = parts.slice(index + 1).find(next => !/[\u3400-\u9fff々]/.test(next));
    const readingEnd = nextKana ? remainingReading.indexOf(nextKana) : remainingReading.length;
    if (readingEnd < 0) return part;
    const kana = remainingReading.slice(0, readingEnd);
    remainingReading = remainingReading.slice(readingEnd);
    return kana ? `<ruby>${part}<rt>${kana}</rt></ruby>` : part;
  }).join('');
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}

function canonicalizeWord(word, tokens) {
  const surface = word.surface || word.word || '';
  const token = (tokens || []).find(item => item.surface_form === surface);
  if (!token || !token.basic_form || token.basic_form === '*') return word;
  return {
    ...word,
    word: token.basic_form,
    reading: token.reading || word.reading,
    surface
  };
}

function renderSentenceAnalysis(sentences, tokens) {
  return sentences.map((s, index) => {
    let html = `<details class="sentence"><summary>${t('sentence').replace('{n}',index + 1)} · ${escapeHtml(s.original)}</summary>`;

    if (s.words && s.words.length > 0) {
      html += `<div class="ai-section-title">${t('words')}</div>`;
      for (const rawWord of s.words) {
        const w = canonicalizeWord(rawWord, tokens);
        const badge = w.jlpt ? `<span class="badge badge-jlpt vocab-badge">${escapeHtml(w.jlpt)}</span>` : '';
        const posText = formatPos(w.pos);
        const posBadge = posText ? `<span style="color:var(--text-faint);font-size:12px;">[${posText}]</span>` : '';
        const surface = w.surface && w.surface !== w.word ? `<small>${t('usage')}: ${escapeHtml(w.surface)}</small>` : '';
        const conjugation = (s.conjugation || []).find(item => item.surface === w.surface);
        const form = conjugation?.form ? `<span style="color:var(--text-faint);font-size:12px;margin-left:6px;">（${escapeHtml(conjugation.form)}）</span>` : '';
        html += `<div class="vocab-row"><span class="vocab-word">${escapeHtml(w.word)}</span><span class="vocab-reading">${escapeHtml(w.reading)}</span>${surface}${form}${posBadge}<span class="vocab-meaning">${escapeHtml(w.meaning)}</span>${badge}</div>`;
      }
    }

    if (s.grammar && s.grammar.length > 0) {
      html += `<div class="ai-section-title">${t('grammar')}</div>`;
      for (const g of s.grammar) {
        const badge = g.jlpt ? `<span class="badge badge-jlpt">${escapeHtml(g.jlpt)}</span>` : '';
        const examples = (g.examples || []).map(example =>
          `<div style="margin-top:3px;">${t('example')}: ${escapeHtml(example.ja)}<br><span style="color:var(--text-muted);">${escapeHtml(example.zh)}</span></div>`
        ).join('');
        html += `<div class="grammar-item">
          <div class="grammar-pattern">${escapeHtml(g.pattern)}${badge}</div>
          ${g.meaning ? `<div class="grammar-desc"><b>${t('meaning')}: </b>${escapeHtml(g.meaning)}</div>` : ''}
          ${g.connection ? `<div class="grammar-desc"><b>${t('connection')}: </b>${escapeHtml(g.connection)}</div>` : ''}
          <div class="grammar-desc"><b>${t('explanation')}: </b>${escapeHtml(g.explanation)}</div>
          ${g.usage ? `<div class="grammar-desc"><b>${t('usage')}: </b>${escapeHtml(g.usage)}</div>` : ''}
          ${examples}
        </div>`;
      }
    }

    if (s.conjugation && s.conjugation.length > 0) {
      const rows = s.conjugation.map(item =>
        `<div class="conj-row"><span style="color:var(--text-primary);font-weight:500;">${escapeHtml(item.surface)}</span><span style="color:var(--text-faint);font-size:12px;">（${escapeHtml(item.form)}）</span><span style="color:var(--text-muted);font-size:12px;margin-left:8px;">← ${escapeHtml(item.base)}</span></div>`
      ).join('');
      html += `<div class="ai-section-title">${t('forms')}</div><div class="conjugation-text">${rows}</div>`;
    }

    html += `<div class="ai-translation"><b>${t('translated')}: </b>${escapeHtml(s.translation)} ${action(`sentence-${index}`, 'copy')}</div></details>`;
    return html;
  }).join('');
}

function renderAIResult(a, tokens) {
  let html = '<div class="ai-result">';

  const hasSentenceAnalysis = Array.isArray(a.sentences) && a.sentences.length > 0;
  if (hasSentenceAnalysis) {
    html += `<div class="result-tools">${t('breakdown')}${action('expandAll')}${action('collapseAll')}</div>`;
    html += renderSentenceAnalysis(a.sentences, tokens);
    return html + '</div>';
  }

  if (a.conjugation) {
    // conjugation 新格式：[{surface, base, form}]
    const items = Array.isArray(a.conjugation) ? a.conjugation : [];
    const rows = items.map(item => {
      // 兼容旧格式 chain
      if (item.chain) {
        const chain = escapeHtml(item.chain.replace(/\s*>\s*/g, ' → '));
        const surface = item.surface ? `<span style="color:var(--text-primary);font-weight:500;">${escapeHtml(item.surface)}</span>` : '';
        return `<div class="conj-row">${surface}<span class="conj-chain" style="color:var(--text-muted);margin-left:6px;">${chain}</span></div>`;
      }
      // 新格式：投入します（ます形）
      const base = escapeHtml(item.base);
      const form = escapeHtml(item.form);
      const surface = escapeHtml(item.surface);
      const formTag = form ? `<span style="color:var(--text-faint);font-size:12px;">（${form}）</span>` : '';
      const baseHint = base ? `<span style="color:var(--text-muted);font-size:12px;margin-left:8px;">← ${base}</span>` : '';
      return `<div class="conj-row">
        <span style="color:var(--text-primary);font-weight:500;">${surface}</span>${formTag}${baseHint}
      </div>`;
    }).join('');
    html += `<div class="ai-section"><div class="ai-section-title">${t('forms')}</div><div class="conjugation-text">${rows}</div></div>`;
  }

  if (a.grammar && a.grammar.length > 0) {
    html += `<div class="ai-section"><div class="ai-section-title">${t('grammar')}</div>`;
    for (const g of a.grammar) {
      const badge = g.jlpt ? `<span class="badge badge-jlpt">${escapeHtml(g.jlpt)}</span>` : '';
      html += `<div class="grammar-item"><div class="grammar-pattern">${escapeHtml(g.pattern)}${badge}</div><div class="grammar-desc">${escapeHtml(g.explanation)}</div></div>`;
    }
    html += '</div>';
  }

  if (a.words && a.words.length > 0) {
    html += `<div class="ai-section"><div class="ai-section-title">${t('words')}</div>`;
    for (const w of a.words) {
      const jlptBadge = w.jlpt ? `<span class="badge badge-jlpt vocab-badge">${escapeHtml(w.jlpt)}</span>` : '';
      const posText = formatPos(w.pos);
      const posBadge = posText ? `<span style="color:var(--text-faint);font-size:12px;flex-shrink:0;">[${posText}]</span>` : '';
      const speakBtn = renderSpeakButton(w.reading || w.word);
      const surface = w.surface && w.surface !== w.word ? `<small>${t('usage')}: ${escapeHtml(w.surface)}</small>` : '';
      html += `<div class="vocab-row">
        <span class="vocab-word">${escapeHtml(w.word)}</span>
        <span class="vocab-reading">${escapeHtml(w.reading)}</span>
      ${surface}
        ${speakBtn}
        ${posBadge}
        <span class="vocab-meaning">${escapeHtml(w.meaning)}</span>
        ${jlptBadge}
      </div>`;
    }
    html += '</div>';
  }

  html += '</div>';
  return html;
}

function renderWordEntry(item, expanded = false) {
  const word = item.kanji || item.surface || '';
  const reading = item.reading || '';
  const meaning = item.meaning || '';
  const jlptBadge = item.jlpt_level ? `<span class="badge badge-jlpt">N${item.jlpt_level}</span>` : '';
  const posBadge = item.pos ? `<span class="badge badge-pos">${formatPos(item.pos)}</span>` : '';
  const favBtn = `<button class="fav-btn" title="${t('fav_add')}" data-word="${escapeHtml(word)}" data-reading="${escapeHtml(reading)}" data-meaning="${escapeHtml(meaning)}" data-jlpt="${escapeHtml(item.jlpt_level)}" data-pos="${escapeHtml(item.pos)}">☆</button>`;
  const speakBtn = renderSpeakButton(reading || word);
  const definitions = item.definitions || [];
  const detail = definitions.length ? `<details class="dictionary-senses" ${expanded ? 'open' : ''}>
    <summary>${t('dict_section')} (${definitions.length})</summary>
    ${definitions.map(row => `<section>
      <small>${escapeHtml(row.name)} · ${escapeHtml(row.word)} ${escapeHtml(row.reading)} ${escapeHtml(row.pos)}</small>
      <div>${escapeHtml(row.meaning)}</div>
      ${row.example ? `<blockquote>${escapeHtml(row.example)}</blockquote>` : ''}
    </section>`).join('')}
  </details>` : expanded && item.meaning_en && item.meaning_en !== meaning
    ? `<div class="dictionary-senses"><section><small>JMdict</small><div>${escapeHtml(item.meaning_en)}</div></section></div>` : '';

  return `<div class="word-entry">
    <span class="word-text">${escapeHtml(word)}</span>
    <span class="word-reading">${escapeHtml(reading)}</span>
    <span class="word-meaning">${escapeHtml(meaning)}</span>
    <div class="word-meta">${jlptBadge}${posBadge}${speakBtn}${favBtn}</div>
  </div>${detail}`;
}

// 词性格式化：转换为简洁标注
function formatPos(pos) {
  const short = shortPos(String(pos || ''));
  if (currentLang === 'zh') return escapeHtml(short);
  const labels = {
    名: ['noun', '名詞'], 动: ['verb', '動詞'], 动1: ['v1', '動1'], 动2: ['v2', '動2'], 动3: ['v3', '動3'],
    副: ['adv', '副詞'], 接: ['conj', '接続詞'], 感: ['interj', '感動詞'], 助: ['particle', '助詞'],
    代: ['pron', '代名詞'], い形: ['i-adj', 'い形'], な形: ['na-adj', 'な形']
  };
  return escapeHtml(labels[short]?.[currentLang === 'en' ? 0 : 1] || short);
}

function shortPos(pos) {
  if (!pos) return '';
  // 日文词性（AI 返回）
  if (pos === '名詞' || pos === '名詞・普通名詞') return '名';
  if (pos === '動詞' || pos === '動詞・一般') return '动';
  if (pos === '形容詞' || pos === '形容詞・一般') return 'い形';
  if (pos === '形容動詞' || pos === 'ナ形容詞') return 'な形';
  if (pos === '副詞') return '副';
  if (pos === '接続詞') return '接';
  if (pos === '感動詞') return '感';
  if (pos === '助詞') return '助';
  if (pos === '代名詞') return '代';
  // 中文词性（词典存储）
  if (pos.includes('五段') || pos.startsWith('v5')) return '动1';
  if (pos.includes('一段') || pos === 'v1') return '动2';
  if (pos.includes('サ変') || pos === 'vs' || pos === 'vs-i') return '动3';
  if (pos.includes('カ変') || pos === 'vk') return '动3';
  if (pos.includes('い形') || pos === 'adj-i') return 'い形';
  if (pos.includes('な形') || pos === 'adj-na') return 'な形';
  if (pos === '名词' || pos === 'n') return '名';
  if (pos === '副词' || pos === 'adv') return '副';
  if (pos === '接续词' || pos === 'conj') return '接';
  if (pos === '感叹词' || pos === 'int') return '感';
  if (pos === '助词' || pos === 'prt') return '助';
  if (pos === '代词' || pos === 'pn') return '代';
  if (pos.includes('动词') || pos.startsWith('v')) return '动';
  return pos;
}

// 收藏按钮点击事件（事件委托）
resultArea.addEventListener('click', async (e) => {
  const token = e.target.closest('.token');
  if (token) return showWordCard(token);
  const control = e.target.closest('[data-action]');
  if (control && currentResultData) {
    const data = currentResultData;
    const name = control.dataset.action;
    const a = data.llmAnalysis;
    if (name === 'close') return control.closest('.word-card').remove();
    if (name === 'cancel') {
      window.api.cancelAnalysis();
      data.requestId = null;
      data.llmPending = false;
      data.error = 'CANCELLED';
      return renderResults(data);
    }
    if (name === 'retry') return runAnalysis(data);
    if (name === 'settings') return isPopup ? window.api.openLookup(null, true) : document.getElementById('settingsBtn').click();
    if (name === 'expandAll' || name === 'collapseAll') {
      resultArea.querySelectorAll('details.sentence').forEach(el => { el.open = name === 'expandAll'; });
      return;
    }
    if (name === 'copy-original') return copyText(control, data.originalText);
    if (name === 'copy-translation') return copyText(control, fullTranslation(a));
    if (name.startsWith('sentence-')) return copyText(control, a.sentences[Number(name.slice(9))].translation);
    if (name === 'bilingual') {
      const text = a.sentences?.length ? a.sentences.map(s => `${s.original}\n${s.translation}`).join('\n\n')
        : `${data.originalText}\n\n${fullTranslation(a)}`;
      return copyText(control, text);
    }
  }
  const speakBtn = e.target.closest('.speak-btn');
  if (speakBtn) {
    speakJapanese(speakBtn.dataset.speakText, speakBtn);
    return;
  }

  if (e.target.classList.contains('fav-btn')) {
    const btn = e.target;
    const item = {
      word: btn.dataset.word,
      reading: btn.dataset.reading,
      meaning: btn.dataset.meaning,
      jlpt_level: btn.dataset.jlpt ? parseInt(btn.dataset.jlpt) : null,
      pos: btn.dataset.pos,
      sentence: currentResultData.originalText
    };

    const result = await window.api.favoritesAdd(item);
    if (result.success || result.message === 'already_exists') await updateFavButtons();
    else alert(t('UNKNOWN'));
  }
});

// 检查并更新收藏状态
async function updateFavButtons(area = resultArea) {
  const buttons = area.querySelectorAll('.fav-btn');
  if (!buttons.length) return;
  const saved = new Set((await window.api.favoritesGet()).map(item => item.word));
  for (const btn of buttons) {
    const isFav = saved.has(btn.dataset.word);
    btn.textContent = isFav ? '★' : '☆';
    btn.classList.toggle('saved', isFav);
    btn.title = t(isFav ? 'fav_added' : 'fav_add');
  }
}
