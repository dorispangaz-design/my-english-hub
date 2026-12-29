'use strict';

const CONFIG = window.ENGLISH_HUB_CONFIG || {};
const CLOUD = /^https:\/\//.test(CONFIG.supabaseUrl || '') && Boolean(CONFIG.supabasePublishableKey);
const STORAGE_KEY = 'english-hub-local-v2';
const SESSION_KEY = 'english-hub-auth-v2';
const CATEGORIES = ['Grammar', 'Daily Expressions', 'Speaking', 'Listening', 'Writing', 'Pronunciation', 'British vs American', 'Other', 'Vocabulary'];
const TABS = ['dashboard', 'notebook', 'vocabulary', 'practice', 'exam', 'review', 'progress', 'settings'];
const STATUS_LABELS = { 'Not Started': 'Not Started · 未学习', Learning: 'Learning · 学习中', 'Needs Review': 'Needs Review · 待复习', Mastered: 'Mastered · 已掌握' };
const state = { view: 'dashboard', items: [], exams: [], user: null, session: null, quiz: null, authMode: 'sign-in', busy: false };

const $ = id => document.getElementById(id);
const html = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nl = value => html(value).replace(/\n/g, '<br/>');
const uid = () => crypto.randomUUID();
const day = value => new Date(value).toISOString().slice(0, 10);
const today = () => day(new Date());
const prettyDate = value => new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const avg = list => list.length ? Math.round(list.reduce((sum, n) => sum + n, 0) / list.length) : null;
const sample = (items, size) => {
  const copied = [...items];
  for (let i = copied.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [copied[i], copied[j]] = [copied[j], copied[i]]; }
  return copied.slice(0, size);
};
const norm = text => String(text ?? '').trim().toLowerCase().replace(/[.!?,;:]+$/g, '').replace(/\s+/g, ' ');
const cleanObj = value => value && typeof value === 'object' ? value : {};
function flash(message, type = 'success') { const el = $('toast'); el.textContent = message; el.style.background = type === 'error' ? '#ab5549' : '#244f49'; el.classList.remove('hidden'); clearTimeout(flash.timer); flash.timer = setTimeout(() => el.classList.add('hidden'), 5500); }
function errorMessage(e) { return e?.message || String(e); }

const local = {
  load() { try { const d = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); return { items: Array.isArray(d.items) ? d.items : [], exams: Array.isArray(d.exams) ? d.exams : [] }; } catch { return { items: [], exams: [] }; } },
  save() { localStorage.setItem(STORAGE_KEY, JSON.stringify({ items: state.items, exams: state.exams })); }
};

function urlFor(path) { return CONFIG.supabaseUrl.replace(/\/$/, '') + path; }
async function refreshSession() {
  if (!state.session?.refresh_token) throw Error('Your session expired. Please sign in again.');
  const res = await fetch(urlFor('/auth/v1/token?grant_type=refresh_token'), {
    method: 'POST', headers: { apikey: CONFIG.supabasePublishableKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: state.session.refresh_token })
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.msg || data.error_description || 'Could not refresh session.');
  setSession(data);
}
function setSession(data) {
  state.session = data;
  if (data) localStorage.setItem(SESSION_KEY, JSON.stringify(data));
  else localStorage.removeItem(SESSION_KEY);
}
async function api(path, options = {}, retry = true) {
  if (!state.session) throw Error('Please sign in first.');
  const expiresAt = state.session.expires_at || (state.session.expires_in ? Math.floor(Date.now() / 1000) + state.session.expires_in : 0);
  if (expiresAt && expiresAt < Date.now() / 1000 + 45) await refreshSession();
  const headers = { apikey: CONFIG.supabasePublishableKey, Authorization: `Bearer ${state.session.access_token}`, ...options.headers };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(urlFor(path), { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  if (response.status === 401 && retry) { await refreshSession(); return api(path, options, false); }
  const body = await response.text();
  let parsed;
  try { parsed = body ? JSON.parse(body) : null; } catch { parsed = body; }
  if (!response.ok) throw Error(parsed?.message || parsed?.msg || parsed?.error_description || `Request failed (${response.status})`);
  return parsed;
}
async function cloudAuth(email, password) {
  const signUp = state.authMode === 'sign-up';
  const path = signUp ? '/auth/v1/signup' : '/auth/v1/token?grant_type=password';
  const response = await fetch(urlFor(path), { method: 'POST', headers: { apikey: CONFIG.supabasePublishableKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  const data = await response.json();
  if (!response.ok) throw Error(data.msg || data.error_description || data.message || data.error || 'Authentication failed.');
  if (!data.access_token) { flash('Account created. Check your inbox to confirm your email, then sign in. / 请先查收验证邮件。'); state.authMode = 'sign-in'; updateAuthText(); return; }
  setSession(data); await loadCloud(); updateAuthState(); flash('Signed in successfully / 登录成功');
}
async function loadCloud() {
  const [items, exams, user] = await Promise.all([
    api('/rest/v1/learning_items?select=*&order=created_at.desc'),
    api('/rest/v1/exam_sessions?select=*&order=created_at.desc&limit=250'),
    api('/auth/v1/user')
  ]);
  state.items = Array.isArray(items) ? items : [];
  state.exams = Array.isArray(exams) ? exams : [];
  state.user = user;
  render();
}
async function upsertItems(items) {
  if (!items.length) return;
  if (!CLOUD) { local.save(); return; }
  const rows = items.map(item => ({ ...item, user_id: state.user.id }));
  await api('/rest/v1/learning_items?on_conflict=id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: rows });
}
async function removeItem(id) {
  const index = state.items.findIndex(item => item.id === id);
  if (index < 0 || !window.confirm('Delete this learning item? / 确定删除？')) return;
  try {
    if (CLOUD) await api(`/rest/v1/learning_items?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.items.splice(index, 1); if (!CLOUD) local.save(); render(); flash('Item deleted / 已删除');
  } catch (e) { flash(errorMessage(e), 'error'); }
}
async function saveExam(session, affected) {
  if (CLOUD) {
    await upsertItems(affected);
    await api('/rest/v1/exam_sessions', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: [{ ...session, user_id: state.user.id }] });
  } else local.save();
}
function updateAuthText() { $('toggle-auth').textContent = state.authMode === 'sign-in' ? 'New here? Create an account / 注册' : 'Already registered? Sign in / 登录'; $('auth-form').querySelector('button').textContent = state.authMode === 'sign-in' ? 'Sign in / 登录' : 'Create account / 注册'; }
function updateAuthState() {
  const locked = CLOUD && !state.user;
  $('cloud-auth').classList.toggle('hidden', !locked);
  $('main').classList.toggle('hidden', locked);
  $('signout-button').classList.toggle('hidden', !CLOUD || locked);
  $('account-label').textContent = state.user?.email || '';
  $('mode-badge').textContent = CLOUD ? (locked ? 'Cloud · Sign in' : 'Cloud synced') : 'Local preview · 本地模式';
  $('mode-badge').classList.toggle('warn', !CLOUD);
  $('storage-description').textContent = CLOUD ? 'Cloud database backed by Supabase. Data is scoped to your signed-in account.' : 'Local browser only. Changes are NOT synchronised across devices. Export backups frequently.';
}
async function init() {
  if (CLOUD) {
    try {
      const existing = localStorage.getItem(SESSION_KEY);
      if (existing) { state.session = JSON.parse(existing); await loadCloud(); }
    } catch (e) { setSession(null); state.user = null; flash(errorMessage(e), 'error'); }
  } else { const data = local.load(); state.items = data.items; state.exams = data.exams; }
  updateAuthState(); render();
}

function view(name) {
  if (!TABS.includes(name)) return;
  state.view = name;
  document.querySelectorAll('.view').forEach(el => el.classList.toggle('hidden', el.id !== name));
  document.querySelectorAll('.nav-item').forEach(el => el.classList.toggle('active', el.dataset.view === name));
  $('page-eyebrow').textContent = name === 'dashboard' ? 'YOUR LEARNING SPACE' : name.toUpperCase() + ' / LEARNING HUB';
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
function itemKind(item) { return item.kind === 'vocabulary' ? 'vocabulary' : 'note'; }
function status(item) { return STATUS_LABELS[item.mastery_status] ? item.mastery_status : 'Learning'; }
function statusChip(item) { const s = status(item); return `<span class="chip ${s === 'Needs Review' ? 'needs' : s === 'Learning' ? 'warn' : ''}">${html(STATUS_LABELS[s])}</span>`; }
function isDue(item) { return status(item) !== 'Mastered' || (item.next_review_at && new Date(item.next_review_at) <= new Date()); }
function noteItems() { return state.items.filter(item => item.kind !== 'vocabulary'); }
function wordItems() { return state.items.filter(item => item.kind === 'vocabulary'); }
function statBlock(value, name, icon) { return `<div class="stat"><span class="stat-icon">${icon}</span><div class="number">${html(value)}</div><div class="caption">${html(name)}</div></div>`; }
function empty(message) { return `<div class="empty">${html(message)}</div>`; }
function labelTitle(item) { return html(item.title || '(Untitled)'); }
function row(item, withActions = true) {
  const meta = `${html(item.category || 'Other')} · ${prettyDate(item.created_at || new Date().toISOString())}`;
  return `<div class="row-item"><div><div class="item-title">${labelTitle(item)}</div><div class="item-desc">${nl(item.content_en || item.content_zh || '')}</div><div class="item-meta">${meta}</div></div><div class="item-actions">${statusChip(item)}${withActions ? `<button class="tiny-button" data-action="edit-item" data-id="${html(item.id)}">Edit</button><button class="tiny-button" data-action="delete-item" data-id="${html(item.id)}">Delete</button>` : ''}</div></div>`;
}
function categoryBreakdown() {
  const groups = {};
  for (const item of state.items) { const key = item.category || 'Other'; groups[key] ||= { total: 0, mastered: 0 }; groups[key].total++; if (status(item) === 'Mastered') groups[key].mastered++; }
  return Object.entries(groups).sort((a, b) => b[1].total - a[1].total);
}
function renderDashboard() {
  const mastered = state.items.filter(item => status(item) === 'Mastered').length;
  const exams = state.exams.filter(e => e.mode === 'exam');
  $('stats').innerHTML = statBlock(noteItems().length, 'Learning notes / 笔记', '▤') + statBlock(wordItems().length, 'Vocabulary / 单词', 'Aa') + statBlock(mastered, 'Mastered / 已掌握', '✓') + statBlock(exams.length ? `${avg(exams.map(x => x.score))}%` : '—', 'Average exam score / 平均分', '▣');
  const breakdown = categoryBreakdown(), max = Math.max(1, ...breakdown.map(([, val]) => val.total));
  $('category-summary').innerHTML = breakdown.length ? breakdown.map(([name, value]) => `<div class="category-row"><div class="category-flex"><span>${html(name)}</span><span class="muted">${value.total} items</span></div><div class="bar"><i style="width:${value.total * 100 / max}%"></i></div></div>`).join('') : empty('Your learning categories will appear here. / 暂无学习数据');
  const due = state.items.filter(isDue);
  $('home-review').innerHTML = due.length ? `<p><strong style="font-size:31px;color:var(--teal)">${due.length}</strong> items to revisit / ${due.length} 项待复习</p><p class="muted small">A quick review today makes tomorrow easier.</p><button class="button button-outline" data-view="review">Open review planner →</button>` : empty('All caught up! / 目前无需复习');
  $('recent-items').innerHTML = state.items.length ? [...state.items].sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 5).map(item => row(item, false)).join('') : empty('Start by adding your first note or word. / 添加第一条笔记开始学习');
}
function renderLists() {
  const qn = norm($('notes-search').value), cat = $('notes-category').value;
  const notes = noteItems().filter(item => (!qn || [item.title, item.content_en, item.content_zh, item.examples, ...(item.tags || [])].join(' ').toLowerCase().includes(qn)) && (!cat || item.category === cat));
  $('notes-list').innerHTML = notes.length ? notes.map(item => row(item)).join('') : empty('No matching notes / 暂无笔记');
  const qw = norm($('words-search').value);
  const words = wordItems().filter(item => !qw || [item.title, item.content_en, item.content_zh, item.examples].join(' ').toLowerCase().includes(qw));
  $('words-list').innerHTML = words.length ? words.map(item => row(item)).join('') : empty('No matching words / 暂无单词');
}
function renderReview() {
  const items = state.items.filter(isDue).sort((a, b) => new Date(a.next_review_at || 0) - new Date(b.next_review_at || 0));
  $('review-items').innerHTML = items.length ? items.map(item => row(item, false)).join('') : empty('No items are due right now / 今日暂无待复习内容');
}
function renderProgress() {
  const exams = state.exams.filter(e => e.mode === 'exam'); const scores = exams.map(e => e.score), mastered = state.items.filter(i => status(i) === 'Mastered');
  $('progress-stats').innerHTML = statBlock(exams.length, 'Exams / 考试次数', '▣') + statBlock(scores.length ? `${avg(scores)}%` : '—', 'Average score / 平均分', '⌁') + statBlock(scores.length ? `${Math.max(...scores)}%` : '—', 'Best score / 最高分', '★') + statBlock(mastered.length, 'Mastered items / 已掌握', '✓');
  const breakdown = categoryBreakdown();
  $('mastery-by-category').innerHTML = breakdown.length ? breakdown.map(([name, value]) => `<div class="category-row"><div class="category-flex"><strong>${html(name)}</strong><span>${value.mastered} / ${value.total}</span></div><div class="bar"><i style="width:${Math.round(100 * value.mastered / value.total)}%"></i></div></div>`).join('') : empty('No learning categories yet.');
  $('recent-scores').innerHTML = exams.length ? exams.slice(0, 6).map(e => `<div class="history-item"><span>${prettyDate(e.created_at)} · ${e.total} questions</span><span class="score-history-badge">${e.score}%</span></div>`).join('') : empty('Complete your first exam to see progress.');
  $('weak-items').innerHTML = state.items.filter(item => status(item) === 'Needs Review').slice(0, 8).map(item => row(item, false)).join('') || empty('No weak knowledge points recorded yet.');
  $('exam-history').innerHTML = exams.length ? exams.slice(0, 15).map(e => `<div class="history-item"><span>${prettyDate(e.created_at)} · ${e.correct}/${e.total} correct <span class="muted">(${e.self_graded || 0} self-graded)</span></span><strong>${e.score}%</strong></div>`).join('') : empty('No exams recorded yet / 暂无考试记录');
}
function render() { renderDashboard(); renderLists(); renderReview(); renderProgress(); updateAuthState(); }

function openEditor(kind, item = null) {
  $('editor-form').reset();
  $('field-id').value = item?.id || ''; $('field-kind').value = kind;
  $('editor-kind-label').textContent = kind === 'vocabulary' ? 'VOCABULARY / 单词' : 'NOTEBOOK / 笔记';
  $('editor-title').textContent = item ? 'Edit learning item / 编辑' : kind === 'vocabulary' ? 'New vocabulary / 新单词' : 'New note / 新笔记';
  $('field-title').value = item?.title || ''; $('field-title').placeholder = kind === 'vocabulary' ? 'e.g. reassure' : 'e.g. Present Simple vs Past Simple';
  $('field-category').value = item?.category || (kind === 'vocabulary' ? 'Vocabulary' : 'Grammar');
  $('field-category').disabled = kind === 'vocabulary';
  $('field-en').value = item?.content_en || ''; $('field-zh').value = item?.content_zh || '';
  $('field-ipa').value = item?.ipa_uk || ''; $('field-pos').value = item?.part_of_speech || '';
  $('field-example').value = item?.examples || ''; $('field-mistakes').value = item?.mistakes || '';
  $('field-tags').value = (item?.tags || []).join(', ');
  $('editor-dialog').showModal();
}
async function saveEditor() {
  const kind = $('field-kind').value; const title = $('field-title').value.trim();
  if (!title) { flash('Title is required / 请填写标题', 'error'); return; }
  const old = state.items.find(item => item.id === $('field-id').value);
  const now = new Date().toISOString();
  const item = {
    id: old?.id || uid(), kind, title, category: kind === 'vocabulary' ? 'Vocabulary' : $('field-category').value,
    content_en: $('field-en').value.trim(), content_zh: $('field-zh').value.trim(),
    ipa_uk: $('field-ipa').value.trim(), part_of_speech: $('field-pos').value.trim(),
    examples: $('field-example').value.trim(), mistakes: $('field-mistakes').value.trim(),
    tags: $('field-tags').value.split(',').map(s => s.trim()).filter(Boolean),
    mastery_status: old?.mastery_status || 'Learning', attempt_history: old?.attempt_history || [],
    next_review_at: old?.next_review_at || now, created_at: old?.created_at || now, updated_at: now
  };
  try {
    await upsertItems([item]);
    if (old) Object.assign(old, item); else state.items.unshift(item);
    if (!CLOUD) local.save(); $('editor-dialog').close(); render(); flash('Saved successfully / 保存成功');
  } catch (e) { flash(errorMessage(e), 'error'); }
}

function getEligible(source) {
  let items = state.items.filter(item => item.title?.trim() && (item.kind === 'vocabulary' ? item.content_zh?.trim() : item.content_en?.trim()));
  if (source === 'vocabulary') items = items.filter(item => item.kind === 'vocabulary');
  if (source === 'note') items = items.filter(item => item.kind !== 'vocabulary');
  if (source === 'due') items = items.filter(isDue);
  return items;
}
function makeQuestion(item) {
  const same = state.items.filter(other => other.id !== item.id && itemKind(other) === itemKind(item));
  if (item.kind === 'vocabulary') {
    const meanings = [...new Set(same.map(o => o.content_zh).filter(t => t && t !== item.content_zh))];
    if (meanings.length >= 2 && Math.random() > 0.35) return { id: uid(), item_id: item.id, format: 'choice', prompt: `What does “${item.title}” mean? / 这个单词是什么意思？`, correct_answer: item.content_zh, choices: sample([item.content_zh, ...sample(meanings, 3)], 4), explanation: item.content_en || item.examples || '' };
    return { id: uid(), item_id: item.id, format: 'typed', prompt: `Write the English word for: ${item.content_zh} / 根据中文拼写英文单词`, correct_answer: item.title, explanation: item.content_en || item.examples || '' };
  }
  return { id: uid(), item_id: item.id, format: 'self', prompt: `Explain or use this knowledge point: ${item.title} / 请不看笔记解释或造句`, correct_answer: item.content_en, explanation: [item.content_zh, item.examples, item.mistakes].filter(Boolean).join('\n') };
}
function startQuiz(mode, sourceOverride = null) {
  if (state.quiz) { if (!confirm('Replace your current session? / 放弃当前测试？')) return; }
  const source = sourceOverride || $(mode === 'exam' ? 'exam-source' : 'practice-source').value;
  const count = sourceOverride ? 10 : Number($(mode === 'exam' ? 'exam-count' : 'practice-count').value);
  const candidates = sample(getEligible(source), count);
  if (!candidates.length) { flash('Add notes/words first so questions can be generated. / 请先添加学习内容。', 'error'); return; }
  const target = mode === 'exam' ? 'exam' : 'practice';
  state.quiz = { mode, questions: candidates.map(makeQuestion), started: new Date().toISOString(), answers: {}, checked: {}, revealed: {}, stage: 'taking' };
  view(target); renderQuiz();
}
function readQuizInputs() {
  if (!state.quiz) return;
  for (const question of state.quiz.questions) {
    if (question.format === 'choice') { const chosen = document.querySelector(`input[name="choice-${question.id}"]:checked`); if (chosen) state.quiz.answers[question.id] = chosen.value; }
    else { const input = document.getElementById(`answer-${question.id}`); if (input) state.quiz.answers[question.id] = input.value; }
  }
}
function renderQuiz() {
  const q = state.quiz; if (!q) return;
  const container = $(q.mode === 'exam' ? 'exam-session' : 'practice-session');
  if (q.stage === 'done') { renderQuizResults(); return; }
  const selfQuestions = q.questions.filter(x => x.format === 'self');
  const stageNote = q.stage === 'self-check' ? '<p class="muted small">Self-check: reveal the reference answer, then mark whether your answer was correct. / 对照标准答案后自行判断。</p>' : '<p class="muted small">Answer all you can before submitting. / 请独立完成测试。</p>';
  container.innerHTML = `<article class="panel"><div class="panel-heading"><h2>${q.mode === 'exam' ? 'Exam' : 'Practice'} in progress</h2><span class="chip">${q.questions.length} questions / 题</span></div>${stageNote}` + q.questions.map((question, index) => {
    const answer = q.answers[question.id] || '';
    let controls = '';
    if (question.format === 'choice') controls = question.choices.map(choice => `<label class="option"><input type="radio" name="choice-${question.id}" value="${html(choice)}" ${choice === answer ? 'checked' : ''} ${q.stage !== 'taking' ? 'disabled' : ''} /> <span>${html(choice)}</span></label>`).join('');
    if (question.format === 'typed') controls = `<input id="answer-${question.id}" class="answer-input" placeholder="Type your answer…" value="${html(answer)}" ${q.stage !== 'taking' ? 'disabled' : ''} />`;
    if (question.format === 'self') controls = `<textarea id="answer-${question.id}" rows="3" placeholder="Write your own answer here…" ${q.stage !== 'taking' ? 'disabled' : ''}>${html(answer)}</textarea>`;
    if (q.stage === 'self-check') controls += `<div class="answer-reference"><strong>Reference answer:</strong><br/>${nl(question.correct_answer)}${question.explanation ? `<br/><br/><span class="muted">${nl(question.explanation)}</span>` : ''}</div>` + (question.format === 'self' ? `<label class="option"><input type="checkbox" data-self-check="${question.id}" ${q.checked[question.id] ? 'checked' : ''} /> I answered correctly / 我认为回答正确（自行评分）</label>` : `<p class="small ${norm(answer) === norm(question.correct_answer) ? 'review-correct' : 'review-wrong'}">${norm(answer) === norm(question.correct_answer) ? 'Correct / 正确' : 'Needs Review / 待复习'}</p>`);
    return `<div class="question"><div class="question-number">QUESTION ${index + 1} · ${question.format === 'self' ? 'SELF-GRADED' : 'AUTO-GRADED'}</div><h3>${html(question.prompt)}</h3>${controls}</div>`;
  }).join('') + `<div class="quiz-footer"><span class="muted small">${selfQuestions.length} open-ended / 开放题</span><button class="button button-primary" data-action="${q.stage === 'taking' ? 'check-quiz' : 'submit-quiz'}">${q.stage === 'taking' ? 'Review answers →' : 'Submit & score →'}</button></div></article>`;
}
function checkQuiz() { if (!state.quiz) return; readQuizInputs(); state.quiz.stage = 'self-check'; renderQuiz(); }
async function finishQuiz() {
  const q = state.quiz; if (!q || q.stage !== 'self-check') return;
  document.querySelectorAll('[data-self-check]').forEach(input => { q.checked[input.dataset.selfCheck] = input.checked; });
  const answered = q.questions.map(question => ({ ...question, submitted: q.answers[question.id] || '', correct: question.format === 'self' ? !!q.checked[question.id] && !!q.answers[question.id]?.trim() : norm(q.answers[question.id]) === norm(question.correct_answer) }));
  const correct = answered.filter(x => x.correct).length, total = answered.length;
  const score = Math.round(100 * correct / total);
  const session = { id: uid(), mode: q.mode, score, correct, total, self_graded: answered.filter(a => a.format === 'self').length, answers: answered, created_at: new Date().toISOString() };
  const updated = [];
  for (const answer of answered) {
    const item = state.items.find(x => x.id === answer.item_id);
    if (!item) continue;
    const attempt = { at: session.created_at, correct: answer.correct, format: answer.format, self_graded: answer.format === 'self' };
    item.attempt_history = [...(item.attempt_history || []), attempt].slice(-70);
    const attempts = item.attempt_history;
    const previous = attempts.length >= 2 ? attempts[attempts.length - 2] : null;
    item.mastery_status = !answer.correct ? 'Needs Review' : (previous?.correct && day(previous.at) !== day(attempt.at) ? 'Mastered' : 'Learning');
    const streak = [...attempts].reverse().findIndex(x => !x.correct);
    const correctStreak = streak === -1 ? attempts.length : streak;
    const interval = answer.correct ? [1, 1, 3, 7, 14, 30][Math.min(correctStreak, 5)] : 0;
    item.next_review_at = new Date(Date.now() + interval * 86400000).toISOString();
    item.updated_at = new Date().toISOString();
    updated.push(item);
  }
  try {
    await saveExam(session, updated);
    state.exams.unshift(session); if (!CLOUD) local.save();
    q.stage = 'done'; q.result = session; render(); renderQuizResults(); flash('Results saved / 成绩已保存');
  } catch (e) { flash('Could not save exam. ' + errorMessage(e), 'error'); }
}
function renderQuizResults() {
  const q = state.quiz; if (!q || !q.result) return;
  const target = $(q.mode === 'exam' ? 'exam-session' : 'practice-session');
  target.innerHTML = `<article class="panel"><div class="score-hero"><strong>${q.result.score}%</strong><div><h2>Session completed / 测试完成</h2><p class="muted small">${q.result.correct} of ${q.result.total} correct · ${q.result.self_graded} self-graded / 自行评分</p></div></div><h2>Answer review / 答案解析</h2>` + q.result.answers.map((a, i) => `<div class="row-item"><div><strong>${i + 1}. ${html(a.prompt)}</strong><div class="item-desc">Your answer / 你的答案：${nl(a.submitted || '(no answer)')}</div><div class="item-desc">Reference / 参考答案：${nl(a.correct_answer)}</div><div class="item-meta">${nl(a.explanation || '')}</div></div><span class="chip ${a.correct ? '' : 'needs'}">${a.correct ? 'Correct' : 'Review'}</span></div>`).join('') + `<div class="button-row" style="margin-top:15px"><button class="button button-outline" data-action="reset-quiz">New session / 新测试</button><button class="button button-primary" data-view="progress">See progress →</button></div></article>`;
}
function exportBackup() {
  const data = { format: 'my-english-hub', version: 2, exportedAt: new Date().toISOString(), items: state.items, exams: state.exams };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }); const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = `my-english-hub-backup-${today()}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}
async function importBackup(file) {
  if (!file || file.size > 5_000_000) throw Error('Select a JSON backup smaller than 5 MB.');
  const data = JSON.parse(await file.text());
  if (!Array.isArray(data.items)) throw Error('This is not a supported My English Hub backup.');
  const now = new Date().toISOString();
  const items = data.items.slice(0, 3000).map(old => ({
    id: uid(), kind: old.kind === 'vocabulary' ? 'vocabulary' : 'note',
    title: String(old.title || '').slice(0, 180), category: String(old.category || 'Other').slice(0, 60),
    content_en: String(old.content_en ?? old.en ?? ''), content_zh: String(old.content_zh ?? old.zh ?? ''),
    ipa_uk: String(old.ipa_uk ?? old.ipa ?? ''), part_of_speech: String(old.part_of_speech ?? old.pos ?? ''),
    examples: String(old.examples || ''), mistakes: String(old.mistakes || ''),
    tags: Array.isArray(old.tags) ? old.tags.map(String).slice(0, 20) : [],
    mastery_status: 'Learning', attempt_history: [], next_review_at: now,
    created_at: now, updated_at: now
  })).filter(item => item.title);
  if (!items.length) throw Error('No valid notes found in this backup.');
  if (!confirm(`Import ${items.length} notes/words as new copies? / 确认导入 ${items.length} 条？`)) return;
  await upsertItems(items); state.items.unshift(...items); if (!CLOUD) local.save(); render(); flash(`${items.length} learning items imported. / 导入成功`);
}
async function clearAccountData() {
  if (!confirm('Delete ALL notes, exam records and progress from this account? This cannot be undone. Export a backup first. / 确定删除所有数据？')) return;
  if (!confirm('Final confirmation: permanently delete all learning records? / 最后确认永久删除？')) return;
  try {
    if (CLOUD) { await api('/rest/v1/exam_sessions?id=not.is.null', { method: 'DELETE' }); await api('/rest/v1/learning_items?id=not.is.null', { method: 'DELETE' }); }
    state.items = []; state.exams = []; if (!CLOUD) local.save(); render(); flash('Your learning data has been cleared.');
  } catch (e) { flash(errorMessage(e), 'error'); }
}

$('nav').addEventListener('click', e => { const node = e.target.closest('[data-view]'); if (node) view(node.dataset.view); });
document.body.addEventListener('click', e => {
  const el = e.target.closest('[data-action],[data-view]'); if (!el) return;
  if (el.dataset.view) { view(el.dataset.view); return; }
  const action = el.dataset.action, id = el.dataset.id;
  if (action === 'new-note') openEditor('note');
  if (action === 'new-word') openEditor('vocabulary');
  if (action === 'edit-item') { const item = state.items.find(x => x.id === id); if (item) openEditor(item.kind, item); }
  if (action === 'delete-item') void removeItem(id);
  if (action === 'start-practice') startQuiz('practice');
  if (action === 'start-exam') startQuiz('exam');
  if (action === 'start-review') startQuiz('practice', 'due');
  if (action === 'check-quiz') checkQuiz();
  if (action === 'submit-quiz') void finishQuiz();
  if (action === 'reset-quiz') { const mode = state.quiz?.mode || 'practice'; state.quiz = null; $(mode === 'exam' ? 'exam-session' : 'practice-session').innerHTML = ''; view(mode); }
  if (action === 'export') exportBackup();
  if (action === 'clear') void clearAccountData();
});
$('sidebar-review').addEventListener('click', () => view('review'));
$('notes-search').addEventListener('input', renderLists); $('notes-category').addEventListener('change', renderLists); $('words-search').addEventListener('input', renderLists);
$('editor-form').addEventListener('submit', e => { e.preventDefault(); void saveEditor(); });
$('cancel-editor').addEventListener('click', () => $('editor-dialog').close()); $('close-editor').addEventListener('click', () => $('editor-dialog').close());
$('import-file').addEventListener('change', async e => { try { await importBackup(e.target.files?.[0]); } catch (err) { flash(errorMessage(err), 'error'); } finally { e.target.value = ''; } });
$('toggle-auth').addEventListener('click', () => { state.authMode = state.authMode === 'sign-in' ? 'sign-up' : 'sign-in'; updateAuthText(); });
$('auth-form').addEventListener('submit', async e => { e.preventDefault(); const button = e.target.querySelector('button'); button.disabled = true; try { await cloudAuth($('auth-email').value.trim(), $('auth-password').value); } catch (err) { flash(errorMessage(err), 'error'); } finally { button.disabled = false; } });
$('signout-button').addEventListener('click', async () => {
  try { await api('/auth/v1/logout', { method: 'POST' }); } catch { /* session may already be expired */ }
  setSession(null); state.user = null; state.items = []; state.exams = []; state.quiz = null; updateAuthState(); render(); flash('Signed out / 已退出');
});
init().catch(e => flash('Could not initialise app: ' + errorMessage(e), 'error'));
