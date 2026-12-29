'use strict';

const CONFIG = window.ENGLISH_HUB_CONFIG || {};
const CLOUD = /^https:\/\//.test(CONFIG.supabaseUrl || '') && Boolean(CONFIG.supabasePublishableKey);
const STORAGE_KEY = 'english-hub-local-v2';
const SESSION_KEY = 'english-hub-auth-v2';
const CATEGORIES = ['Grammar', 'Daily Expressions', 'Speaking', 'Listening', 'Writing', 'Pronunciation', 'British vs American', 'Other', 'Vocabulary'];
const TABS = ['dashboard', 'notebook', 'vocabulary', 'practice', 'exam', 'review', 'mistakes', 'progress', 'settings'];
const STATUS_LABELS = { 'Not Started': 'Not Started · 未学习', Learning: 'Learning · 学习中', 'Needs Review': 'Needs Review · 待复习', Mastered: 'Mastered · 已掌握' };
const state = { view: 'dashboard', items: [], exams: [], user: null, session: null, quiz: null, authMode: 'sign-in', busy: false };

const $ = id => document.getElementById(id);
const html = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nl = value => html(value).replace(/\n/g, '<br/>');
const uid = () => crypto.randomUUID();
const day = value => { const d=new Date(value); return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-'); };
const today = () => day(new Date());
const prettyDate = value => new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const avg = list => list.length ? Math.round(list.reduce((sum, n) => sum + n, 0) / list.length) : null;
const sample = (items, size) => {
  const copied = [...items];
  for (let i = copied.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [copied[i], copied[j]] = [copied[j], copied[i]]; }
  return copied.slice(0, size);
};
const norm = text => String(text ?? '').normalize('NFKC').trim().toLowerCase().replace(/[’‘]/g,"'").replace(/[.!?,;:。！？]+$/g, '').replace(/\s+/g, ' ');
const isCorrect = (q, answer) => !!norm(answer) && [q.correct_answer,...(q.alternatives||[])].some(x=>norm(x)===norm(answer));
const cleanObj = value => value && typeof value === 'object' ? value : {};
function flash(message, type = 'success') { const el = $('toast'); el.textContent = message; el.style.background = type === 'error' ? '#ab5549' : '#244f49'; el.classList.remove('hidden'); clearTimeout(flash.timer); flash.timer = setTimeout(() => el.classList.add('hidden'), 5500); }
function errorMessage(e) { return e?.message || String(e); }

const local = {
  load() { try { const d = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); return { items: Array.isArray(d.items) ? d.items : [], exams: Array.isArray(d.exams) ? d.exams : [] }; } catch { return { items: [], exams: [] }; } },
  save() { localStorage.setItem(STORAGE_KEY, JSON.stringify({ items: state.items, exams: state.exams })); }
};

function urlFor(path) { return CONFIG.supabaseUrl.replace(/\/$/, '') + path; }
let refreshing;
async function refreshSession() {
  if(refreshing) return refreshing;
  refreshing=refreshSessionOnce().finally(()=>refreshing=null); return refreshing;
}
async function refreshSessionOnce() {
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
  if(data && !data.expires_at) data.expires_at=Math.floor(Date.now()/1000)+Number(data.expires_in||3600);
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
  const path = signUp ? '/auth/v1/signup?redirect_to='+encodeURIComponent(location.origin+location.pathname) : '/auth/v1/token?grant_type=password';
  const response = await fetch(urlFor(path), { method: 'POST', headers: { apikey: CONFIG.supabasePublishableKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  const data = await response.json();
  if (!response.ok) throw Error(data.msg || data.error_description || data.message || data.error || 'Authentication failed.');
  if (!data.access_token) { flash('Account created. Check your inbox to confirm your email, then sign in. / 请先查收验证邮件。'); state.authMode = 'sign-in'; updateAuthText(); return; }
  setSession(data); await loadCloud(); updateAuthState(); flash('Signed in successfully / 登录成功');
}
async function paged(path) {
  const all=[]; for(let offset=0;;offset+=500){const rows=await api(path+'&limit=500&offset='+offset); if(!Array.isArray(rows)) throw Error('Unexpected data response');all.push(...rows);if(rows.length<500) return all;}
}
async function loadCloud() {
  const user=await api('/auth/v1/user');
  const [items,exams]=await Promise.all([paged('/rest/v1/learning_items?select=*&order=created_at.desc,id.asc'),paged('/rest/v1/exam_sessions?select=*&order=created_at.desc,id.asc')]);
  state.items=items;state.exams=exams;state.user=user;render();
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
  if(CLOUD) await api('/rest/v1/rpc/save_learning_session',{method:'POST',body:{p_session:session,p_updates:affected}});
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
  $('local-migration').classList.toggle('hidden',!CLOUD||!state.user||!local.load().items.length||localStorage.getItem('meh-migrated-'+state.user?.id)==='yes');
  $('storage-description').textContent = CLOUD ? 'Cloud database backed by Supabase. Data is scoped to your signed-in account.' : 'Local browser only. Changes are NOT synchronised across devices. Export backups frequently.';
}
async function init() {
  if (CLOUD) {
    try {
      const hash=new URLSearchParams(location.hash.slice(1));
      if(hash.get('access_token')&&hash.get('refresh_token')){
        const recovery=hash.get('type')==='recovery';
        setSession({access_token:hash.get('access_token'),refresh_token:hash.get('refresh_token'),expires_in:Number(hash.get('expires_in')||3600)});
        history.replaceState(null,'',location.pathname+location.search);
        if(recovery){await new Promise((resolve,reject)=>{const d=$('recovery-dialog'),f=$('recovery-form'),cancel=()=>{d.close();setSession(null);reject(Error('Password not changed. Request another reset link.'));};$('recovery-cancel').onclick=cancel;d.oncancel=e=>{e.preventDefault();cancel();};f.onsubmit=async e=>{e.preventDefault();const b=f.querySelector('button[type=submit]');b.disabled=true;try{await api('/auth/v1/user',{method:'PUT',body:{password:$('recovery-password').value}});f.reset();d.close();flash('Password updated / 密码已更新');resolve();}catch(err){flash(errorMessage(err),'error');}finally{b.disabled=false;}};d.showModal();});}
      }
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
function statusChip(item) { const s = status(item); return `<span class="chip ${s === 'Needs Review' ? 'needs' : s === 'Learning' ? 'warn' : ''}">${html(STATUS_LABELS[s])}${s==='Mastered' && (item.attempt_history||[]).slice(-2).some(a=>a.self_graded)?' (self-assessed / 自评)':''}</span>`; }
function isDue(item) { return !item.next_review_at || new Date(item.next_review_at) <= new Date(); }
function noteItems() { return state.items.filter(item => item.kind !== 'vocabulary'); }
function wordItems() { return state.items.filter(item => item.kind === 'vocabulary'); }
function statBlock(value, name, icon) { return `<div class="stat"><span class="stat-icon">${icon}</span><div class="number">${html(value)}</div><div class="caption">${html(name)}</div></div>`; }
function empty(message) { return `<div class="empty">${html(message)}</div>`; }
function labelTitle(item) { return html(item.title || '(Untitled)'); }
function row(item, withActions = true) {
  const meta = `${html(item.category || 'Other')} · ${prettyDate(item.created_at || new Date().toISOString())}`;
  return `<div class="row-item"><div><div class="item-title">${labelTitle(item)}</div><div class="item-desc">${nl([item.ipa_uk,item.ipa_us&&'US '+item.ipa_us,item.part_of_speech].filter(Boolean).join(' · '))}</div><div class="item-desc">${nl(item.content_en||'')}</div><div class="item-desc">${nl(item.content_zh||'')}</div>${item.examples?'<div class="item-desc">'+nl(item.examples)+'</div>':''}${item.variants?'<div class="item-desc">'+nl(item.variants)+'</div>':''}${item.collocations?'<div class="item-desc">'+nl(item.collocations)+'</div>':''}${item.mistakes?'<div class="item-desc">Common mistakes: '+nl(item.mistakes)+'</div>':''}<div class="item-meta">${meta}</div></div><div class="item-actions">${statusChip(item)}${withActions ? `${item.kind==='vocabulary'?'<button class="tiny-button" data-action="speak" data-id="'+html(item.id)+'">UK 🔊</button>':''}<button class="tiny-button" data-action="edit-item" data-id="${html(item.id)}">Edit</button><button class="tiny-button" data-action="delete-item" data-id="${html(item.id)}">Delete</button>` : ''}</div></div>`;
}
function categoryBreakdown() {
  const groups = Object.create(null);
  for (const item of state.items) { const key = item.category || 'Other'; groups[key] ||= { total: 0, mastered: 0 }; groups[key].total++; if (status(item) === 'Mastered') groups[key].mastered++; }
  return Object.entries(groups).sort((a, b) => b[1].total - a[1].total);
}
function renderDashboard(model) {
  const mastered = state.items.filter(item => status(item) === 'Mastered').length;
  const exams = state.exams.filter(e => e.mode === 'exam');
  $('stats').innerHTML = statBlock(noteItems().length, 'Learning notes / 笔记', '▤') + statBlock(wordItems().length, 'Vocabulary / 单词', 'Aa') + statBlock(state.items.length?Math.round(mastered/state.items.length*100)+'%':'—', 'Mastery rate / 掌握率 ('+mastered+'/'+state.items.length+')', '✓') + statBlock(exams.length ? `${avg(exams.map(x => x.score))}%` : '—', 'Average exam score / 平均分', '▣');
  const breakdown = categoryBreakdown(), max = Math.max(1, ...breakdown.map(([, val]) => val.total));
  $('category-summary').innerHTML = breakdown.length ? breakdown.map(([name, value]) => `<div class="category-row"><div class="category-flex"><span>${html(name)}</span><span class="muted">${value.total} items</span></div><div class="bar"><i style="width:${value.total * 100 / max}%"></i></div></div>`).join('') : empty('Your learning categories will appear here. / 暂无学习数据');
  const due = model.due + model.unresolved;
  $('home-review').innerHTML = due ? `<p><strong style="font-size:31px;color:var(--teal)">${due}</strong> questions due / ${due} 道待复习</p><p class="muted small">${model.unresolved} mistakes / 待纠错 · ${model.due} scheduled / 到期复习</p><button class="button button-outline" data-view="review">Open review planner →</button>` : empty('All caught up! / 目前无需复习');
  renderDaily(model);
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
function renderProgress(model) {
  renderCoverage(model);
  const exams = state.exams.filter(e => e.mode === 'exam'); const scores = exams.map(e => e.score), mastered = state.items.filter(i => status(i) === 'Mastered');
  $('progress-stats').innerHTML = statBlock(exams.length, 'Exams / 考试次数', '▣') + statBlock(scores.length ? `${avg(scores)}%` : '—', 'Average score / 平均分', '⌁') + statBlock(scores.length ? `${Math.max(...scores)}%` : '—', 'Best score / 最高分', '★') + statBlock(state.items.length?Math.round(mastered.length/state.items.length*100)+'%':'—', 'Mastered / 已掌握 '+mastered.length+'/'+state.items.length, '✓');
  const breakdown = categoryBreakdown();
  $('mastery-by-category').innerHTML = breakdown.length ? breakdown.map(([name, value]) => `<div class="category-row"><div class="category-flex"><strong>${html(name)}</strong><span>${value.mastered} / ${value.total}</span></div><div class="bar"><i style="width:${Math.round(100 * value.mastered / value.total)}%"></i></div></div>`).join('') : empty('No learning categories yet.');
  $('recent-scores').innerHTML = exams.length ? exams.slice(0, 6).map(e => `<div class="history-item"><span>${prettyDate(e.created_at)} · ${e.total} questions</span><span class="score-history-badge">${e.score}%</span></div>`).join('') : empty('Complete your first exam to see progress.');
  $('weak-items').innerHTML = state.items.filter(item => status(item) === 'Needs Review').slice(0, 8).map(item => row(item, false)).join('') || empty('No weak knowledge points recorded yet.');
  $('exam-history').innerHTML = exams.length ? exams.slice(0, 15).map(e => `<div class="history-item"><span>${prettyDate(e.created_at)} · ${e.correct}/${e.total} correct <span class="muted">(${e.self_graded || 0} self-graded)</span></span><div><strong>${e.score}%</strong> <button class="tiny-button" data-action="history" data-id="${html(e.id)}">Details / 错题</button></div></div>`).join('') : empty('No exams recorded yet / 暂无考试记录');
}
function render() {
 const cats=[...new Set([...CATEGORIES,'Mum & Nini',...state.items.map(x=>x.category)])].filter(Boolean);
 for(const id of ['notes-category','exam-category','practice-category']){const el=$(id),current=el.value;el.innerHTML='<option value="">All categories / 全部分类</option>'+cats.map(x=>'<option>'+html(x)+'</option>').join('');el.value=cats.includes(current)?current:'';}
 const model=studyModel();
 renderDashboard(model);renderLists();renderSmartReview(model);renderMistakes(model);renderProgress(model);updateAuthState();
}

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
  $('field-ipa-us').value=item?.ipa_us||''; $('field-variants').value=item?.variants||''; $('field-collocations').value=item?.collocations||'';
  $('field-questions').value=(item?.question_bank||[]).map(q=>(q.format==='self'?'OPEN: ':'')+[q.prompt,q.correct_answer,...(q.alternatives||[])].join(' | ')).join('\n');
  $('field-example').value = item?.examples || ''; $('field-mistakes').value = item?.mistakes || '';
  $('field-tags').value = (item?.tags || []).join(', ');
  $('editor-dialog').showModal();
}
async function saveEditor() {
  if(state.busy)return;
  const kind = $('field-kind').value; const title = $('field-title').value.trim();
  if (!title) { flash('Title is required / 请填写标题', 'error'); return; }
  const en=$('field-en').value.trim(),zh=$('field-zh').value.trim();
  if((kind==='vocabulary'&&!zh)||(kind!=='vocabulary'&&!en)){flash('Please provide the English note or Chinese vocabulary meaning. / 请填写学习内容','error');return;}
  const lines=$('field-questions').value.split('\n').map(x=>x.trim()).filter(Boolean);
  const bank=[];
  for(const line of lines){const [raw,answer,...alternatives]=line.split('|').map(x=>x.trim());if(!raw||!answer){flash('Each custom question needs a question and answer separated by |','error');return;}const open=/^OPEN:/i.test(raw);bank.push({prompt:raw.replace(/^OPEN:\s*/i,''),correct_answer:answer,alternatives:alternatives.filter(Boolean),format:open?'self':'typed'});}
  const old = state.items.find(item => item.id === $('field-id').value);
  const now = new Date().toISOString();
  const item = {
    id: old?.id || uid(), kind, title, category: kind === 'vocabulary' ? 'Vocabulary' : ($('field-category').value.trim()||'Other'),
    content_en: $('field-en').value.trim(), content_zh: $('field-zh').value.trim(),
    ipa_uk: $('field-ipa').value.trim(), part_of_speech: $('field-pos').value.trim(),
    examples: $('field-example').value.trim(), mistakes: $('field-mistakes').value.trim(),
    question_bank:bank,ipa_us:$('field-ipa-us').value.trim(),variants:$('field-variants').value.trim(),collocations:$('field-collocations').value.trim(),
    tags: $('field-tags').value.split(',').map(s => s.trim()).filter(Boolean),
    mastery_status: old?.mastery_status || 'Learning', attempt_history: old?.attempt_history || [],
    next_review_at: old?.next_review_at || now, created_at: old?.created_at || now, updated_at: now
  };
  if(old && (old.title!==item.title || old.content_en!==item.content_en || old.content_zh!==item.content_zh || JSON.stringify(old.question_bank||[])!==JSON.stringify(bank))){item.mastery_status='Learning';item.attempt_history=[];item.next_review_at=now;}
  state.busy=true;const saveButton=$('editor-form').querySelector('button[type=submit]');saveButton.disabled=true;
  try {
    if(CLOUD&&old){const rows=await api('/rest/v1/learning_items?id=eq.'+encodeURIComponent(old.id)+'&updated_at=eq.'+encodeURIComponent(old.updated_at),{method:'PATCH',headers:{Prefer:'return=representation'},body:item});if(!rows?.length)throw Error('This item changed on another device. Refresh and try again.');}else await upsertItems([item]);
    if (old) Object.assign(old, item); else state.items.unshift(item);
    if (!CLOUD) local.save(); $('editor-dialog').close(); render(); flash('Saved successfully / 保存成功');
  } catch (e) { flash(errorMessage(e), 'error'); }
  finally{state.busy=false;saveButton.disabled=false;}
}

// Smart study uses the existing, cloud-synchronised session answers.
// A question's identity includes its item, prompt and current reference answer.
const DAILY_TARGET = 20;
const REVIEW_INTERVALS = [1, 3, 7, 14, 30];
function questionIdentity(itemId, prompt, answer) {
  return JSON.stringify([itemId, String(prompt || ''), norm(answer)]);
}
function reviewDate(at, days) {
  const date = new Date(at);
  date.setDate(date.getDate() + days);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}
function currentQuestionCatalog(items = state.items) {
  const catalog = new Map();
  for (const item of items) {
    if (!item.title?.trim() || !(item.kind === 'vocabulary' ? item.content_zh?.trim() : item.content_en?.trim())) continue;
    const bank = (item.question_bank || []).filter(q=>q && q.prompt && q.correct_answer);
    const fallback = item.kind === 'vocabulary'
      ? {format:'typed',prompt:'Write the English word for: '+item.content_zh+' / 根据中文拼写英文单词',correct_answer:item.title}
      : item.category==='Daily Expressions' && item.content_zh && item.content_en.length<160
        ? {format:'self',prompt:'Translate into natural English / 中译英: '+item.content_zh,correct_answer:item.content_en}
        : {format:'self',prompt:'Explain or use this knowledge point: '+item.title+' / 请不看笔记解释或造句',correct_answer:item.content_en};
    for (const q of bank.length ? bank : [fallback]) {
      const key = questionIdentity(item.id,q.prompt,q.correct_answer);
      if (!catalog.has(key)) catalog.set(key,{key,item,q,attempts:0,errors:0,correctCount:0,lastAt:null,lastAnswer:'',lastCorrect:null,streakDays:new Set(),lastWrongAt:null});
    }
  }
  return catalog;
}
function studyModel(items = state.items, sessions = state.exams, now = new Date()) {
  const catalog = currentQuestionCatalog(items);
  const todayKey = day(now), todayAnswered = new Set();
  const ordered = [...sessions].filter(s=>s && Array.isArray(s.answers) && Number.isFinite(new Date(s.created_at).getTime()))
    .sort((a,b)=>new Date(a.created_at)-new Date(b.created_at));
  for (const session of ordered) {
    for (const a of session.answers) {
      if (!a || typeof a.correct !== 'boolean') continue;
      const record = catalog.get(questionIdentity(a.item_id,a.question_key || a.prompt,a.correct_answer));
      if (!record) continue; // Removed or materially changed question.
      record.attempts++;
      record.lastAt = session.created_at;
      record.lastAnswer = a.submitted || '';
      record.lastCorrect = a.correct;
      if (a.correct) { record.correctCount++; record.streakDays.add(day(session.created_at)); }
      else { record.errors++; record.lastWrongAt=session.created_at; record.streakDays.clear(); }
      if (day(session.created_at) === todayKey) todayAnswered.add(record.key);
    }
  }
  const records = [...catalog.values()];
  for (const r of records) {
    const streak = r.streakDays.size;
    r.interval = r.lastCorrect ? REVIEW_INTERVALS[Math.min(streak,REVIEW_INTERVALS.length)-1] : 0;
    r.nextAt = !r.attempts ? null : r.lastCorrect ? reviewDate(r.lastAt,r.interval) : new Date(r.lastAt).getTime();
    r.wrong = r.lastCorrect === false;
    r.unseen = r.attempts === 0;
    r.due = !r.unseen && r.nextAt <= now.getTime();
    r.today = todayAnswered.has(r.key);
  }
  return {records,todayAnswered,now,total:records.length,tested:records.filter(r=>!r.unseen).length,everCorrect:records.filter(r=>r.correctCount>0).length,
    unresolved:records.filter(r=>r.wrong).length,due:records.filter(r=>r.due&&!r.wrong).length,unseen:records.filter(r=>r.unseen).length};
}
function compareWithin(a,b) {
  return Number(a.today)-Number(b.today) || b.errors-a.errors ||
    (a.lastAt ? new Date(a.lastAt).getTime() : 0)-(b.lastAt ? new Date(b.lastAt).getTime() : 0) ||
    a.item.title.localeCompare(b.item.title) || a.q.prompt.localeCompare(b.q.prompt);
}
// Spread new questions across knowledge points rather than exhausting a single note.
function spreadNew(records) {
  const groups = new Map();
  for(const r of [...records].sort(compareWithin)) {
    if(!groups.has(r.item.id)) groups.set(r.item.id,[]);
    groups.get(r.item.id).push(r);
  }
  const ordered=[];
  while(groups.size) for(const [id,queue] of groups) {
    ordered.push(queue.shift()); if(!queue.length) groups.delete(id);
  }
  return ordered;
}
function sortedWrong(records) { return records.filter(r=>r.wrong).sort(compareWithin); }
function sortedDue(records) { return records.filter(r=>r.due&&!r.wrong).sort((a,b)=>Number(a.today)-Number(b.today)||a.nextAt-b.nextAt||compareWithin(a,b)); }
function priorityQuestions(records) {
  return [...sortedWrong(records),...spreadNew(records.filter(r=>r.unseen)),...sortedDue(records),
    ...records.filter(r=>!r.wrong&&!r.unseen&&!r.due).sort((a,b)=>Number(a.today)-Number(b.today)||a.nextAt-b.nextAt||compareWithin(a,b))];
}
function dailyPlan(model) {
  const available=model.records.filter(r=>!r.today);
  const queues={wrong:sortedWrong(available),due:sortedDue(available),new:spreadNew(available.filter(r=>r.unseen))};
  const remaining=Math.max(0,DAILY_TARGET-model.todayAnswered.size), tasks={wrong:[],due:[],new:[]};
  // Reserve time for both reviews and first-time assessment, then redistribute unused slots.
  let left=remaining;
  for(const [kind,quota] of [['wrong',5],['due',5],['new',10]]) {
    const take=Math.min(left,quota,queues[kind].length);
    tasks[kind].push(...queues[kind].splice(0,take)); left-=take;
  }
  for(const kind of ['wrong','due','new']) {
    const take=Math.min(left,queues[kind].length);
    tasks[kind].push(...queues[kind].splice(0,take)); left-=take;
  }
  return {tasks,remaining,questions:[...tasks.wrong,...tasks.due,...tasks.new]};
}
function selectStudyQuestions(model,source,category,count) {
  const rows=model.records.filter(r=>(!category||r.item.category===category) &&
    (source==='vocabulary'?r.item.kind==='vocabulary':source==='note'?r.item.kind!=='vocabulary':
      source==='due'?r.due:source==='wrong'?r.wrong:source==='unseen'?r.unseen:true));
  const ranked=priorityQuestions(rows);
  return count==='all'?ranked:ranked.slice(0,Number(count));
}
function studyCardNotes(records) {
  const items=[...new Map(records.map(r=>[r.item.id,r.item])).values()];
  if(!items.length)return '';
  return '<details class="study-preview"><summary>Review notes first / 先复习对应笔记 ('+items.length+')</summary>'+items.map(item=>row(item,false)).join('')+'</details>';
}
function renderDaily(model) {
  const plan=dailyPlan(model), done=model.todayAnswered.size, percent=Math.min(100,Math.round(done/DAILY_TARGET*100));
  const taskInfo=[
    ['wrong','Wrong answers','错题巩固','优先修复最近答错的题目'],
    ['due','Spaced review','间隔复习','复习今天已到期的题目'],
    ['new','First-time questions','首次测试','优先覆盖从未测试过的题目']
  ];
  const heading=done>=DAILY_TARGET?'Daily goal completed / 今日目标已完成':plan.questions.length?'Today’s study plan / 今日智能学习':'All caught up / 今日没有额外待学题目';
  $('daily-study').innerHTML='<div class="study-head"><div><div class="small-label">'+html(day(model.now))+'</div><h2>'+heading+'</h2><p>20 unique questions daily · 每日目标20道不同考题</p></div><div class="study-number">'+done+'<small> / '+DAILY_TARGET+'</small></div></div>'+
    '<div class="study-progress" role="progressbar" aria-label="Today’s study goal" aria-valuenow="'+percent+'" aria-valuemin="0" aria-valuemax="100"><i style="width:'+percent+'%"></i></div>'+
    '<div class="study-tasks">'+taskInfo.map(([key,en,zh,desc])=>'<div class="study-task"><div><h3>'+en+' <small>'+zh+'</small></h3><p>'+desc+'</p></div><strong>'+plan.tasks[key].length+'</strong><button class="button button-outline" data-action="daily-task" data-task="'+key+'" '+(!plan.tasks[key].length?'disabled':'')+'>Start / 开始</button></div>').join('')+'</div>'+
    '<div class="button-row"><button class="button button-primary" data-action="daily-start" '+(!plan.questions.length?'disabled':'')+'>Start today’s learning / 开始今日学习</button><button class="button button-outline" data-action="daily-exam" '+(!model.total?'disabled':'')+'>10-question exam / 10题考试</button></div>'+
    (model.unresolved?'<p class="small study-tip">还有 '+model.unresolved+' 道待纠正错题。当天答错的题可在错题本继续重做，不重复计入今日目标。 <button class="text-button" data-view="mistakes">Open mistakes / 错题本 →</button></p>':'')+
    studyCardNotes(plan.questions);
}
function renderCoverage(model) {
  const pct=model.total?Math.round(model.tested/model.total*100):0;
  const groups=new Map();
  for(const r of model.records){const cat=r.item.category||'Other';if(!groups.has(cat))groups.set(cat,{total:0,tested:0,correct:0});
    const g=groups.get(cat);g.total++;if(!r.unseen)g.tested++;if(r.correctCount)g.correct++;}
  $('question-coverage').innerHTML='<div class="coverage-top"><div><div class="small-label">QUESTION COVERAGE / 题目覆盖率</div><div class="coverage-number">'+pct+'%</div><p class="muted small">'+model.tested+' / '+model.total+' 题已测试</p></div><div class="coverage-metrics">'+
    '<div><strong>'+model.unseen+'</strong><span>Untested / 未测试</span></div><div><strong>'+model.everCorrect+'</strong><span>Ever correct / 曾答对</span></div><div><strong>'+model.unresolved+'</strong><span>Unresolved / 待纠错</span></div><div><strong>'+model.due+'</strong><span>Review due / 到期复习</span></div></div></div>'+
    '<div class="bar"><i style="width:'+pct+'%"></i></div><p class="muted small">覆盖率统计每道考题，与下方知识点掌握率不同；历史练习与考试均计入。</p>'+
    '<details class="study-preview"><summary>Coverage by category / 分类考题覆盖率</summary>'+
    [...groups.entries()].sort((a,b)=>b[1].total-a[1].total).map(([cat,g])=>'<div class="category-row"><div class="category-flex"><strong>'+html(cat)+'</strong><span>'+g.tested+' / '+g.total+' · 曾答对 '+g.correct+'</span></div><div class="bar"><i style="width:'+Math.round(100*g.tested/g.total)+'%"></i></div></div>').join('')+'</details>';
}
function renderMistakes(model) {
  const failed=sortedWrong(model.records);
  const recovered=model.records.filter(r=>r.errors>0&&!r.wrong).sort((a,b)=>new Date(b.lastAt)-new Date(a.lastAt));
  $('mistakes-summary').innerHTML=statBlock(failed.length,'Unresolved / 待纠正','!')+statBlock(recovered.length,'Corrected / 已纠正','✓')+
    statBlock(model.records.filter(r=>r.errors>0).length,'Ever wrong / 历史错题','↻');
  const mistakeRow=r=>'<div class="row-item"><div><div class="item-title">'+html(r.q.prompt)+'</div><div class="item-meta">'+html(r.item.title)+' · '+html(r.item.category||'Other')+' · '+r.errors+' mistake(s)</div><details class="study-preview"><summary>Review answer / 查看解析</summary><div class="item-desc">Last answer / 最近回答：'+nl(r.lastAnswer||'(blank)')+'</div><div class="item-desc">Reference / 参考答案：'+nl(r.q.correct_answer)+'</div><div class="item-desc">'+nl(r.item.content_zh||r.item.content_en||'')+'</div></details></div><span class="chip '+(r.wrong?'needs':'')+'">'+(r.wrong?'To correct / 待纠正':'Corrected / 已纠正')+'</span></div>';
  $('mistakes-list').innerHTML=failed.length?failed.map(mistakeRow).join(''):empty('No unresolved mistakes / 暂无待纠正错题');
  $('corrected-list').innerHTML=recovered.length?recovered.map(mistakeRow).join(''):empty('No corrected mistakes yet / 暂无已纠正错题');
  $('retry-mistakes').disabled=!failed.length;
}
function renderSmartReview(model) {
  const due=[...sortedWrong(model.records),...sortedDue(model.records)];
  const next=model.records.filter(r=>!r.unseen&&!r.due).sort((a,b)=>a.nextAt-b.nextAt);
  const grouped=new Map();
  for(const r of due){if(!grouped.has(r.item.id))grouped.set(r.item.id,{item:r.item,questions:[]});grouped.get(r.item.id).questions.push(r);}
  $('review-summary').innerHTML=statBlock(model.unresolved,'Wrong answers / 待纠错','!')+statBlock(model.due,'Due questions / 已到期','↻')+statBlock(model.unseen,'Untested / 未测试','✦')+statBlock(next.length,'Scheduled / 已安排','◷');
  $('review-items').innerHTML=due.length?[...grouped.values()].map(({item,questions})=>'<details class="review-entry"><summary><strong>'+html(item.title)+'</strong><span>'+questions.length+' 题待复习</span></summary>'+row(item,false)+'</details>').join(''):empty('No reviews are due / 今日暂无到期复习');
  $('upcoming-review').innerHTML=next.length?next.slice(0,12).map(r=>'<div class="history-item"><span>'+html(r.item.title)+'<br><small class="muted">'+html(r.q.prompt)+'</small></span><span>'+prettyDate(r.nextAt)+'</span></div>').join(''):empty('No future reviews scheduled / 尚无未来复习安排');
  $('start-due-review').disabled=!due.length;
}

function startQuiz(mode,sourceOverride=null) {
  const source=sourceOverride||$(mode==='exam'?'exam-source':'practice-source').value;
  const count=sourceOverride?10:$(mode==='exam'?'exam-count':'practice-count').value;
  const category=sourceOverride?'':$(mode==='exam'?'exam-category':'practice-category').value;
  const records=selectStudyQuestions(studyModel(),source,category,count);
  beginQuiz(mode,records,sourceOverride==='due'?'Spaced review / 间隔复习':'');
}
function beginQuiz(mode,records,label='') {
  if (state.quiz?.saving) { flash('Please wait for the current result to save / 请等待成绩保存','error'); return; }
  if (!records.length) { flash('No eligible questions for this scope. / 当前范围暂无可测试考题','error'); return; }
  if(state.quiz && state.quiz.stage!=='done' && !confirm('Replace your current session? / 放弃当前测试？'))return;
  const questions=records.map(r=>({id:uid(),item_id:r.item.id,explanation:[r.item.content_en,r.item.content_zh,r.item.examples,r.item.mistakes].filter(Boolean).join('\n'),
      ...r.q,format:r.q.format==='choice'?'choice':r.q.format==='self'?'self':'typed',question_key:r.q.prompt}));
  $('exam-session').innerHTML='';$('practice-session').innerHTML='';
  state.quiz={id:uid(),mode,questions,started:new Date().toISOString(),answers:{},checked:{},stage:'taking',label};
  view(mode==='exam'?'exam':'practice');renderQuiz();
  $(mode==='exam'?'exam-session':'practice-session').scrollIntoView({behavior:'smooth',block:'start'});
}
function startDaily(task=null) {
  const plan=dailyPlan(studyModel());
  const records=task?plan.tasks[task]||[]:plan.questions;
  beginQuiz('practice',records,'Today’s learning / 今日智能学习');
}
function startDailyExam() {
  const model=studyModel();
  beginQuiz('exam',selectStudyQuestions(model,'all','',10),'Daily exam / 今日考试');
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
  container.innerHTML = `<article class="panel"><div class="panel-heading"><h2>${html(q.label || (q.mode === 'exam' ? 'Exam' : 'Practice'))} · In progress</h2><span class="chip">${q.questions.length} questions / 题</span></div>${stageNote}` + q.questions.map((question, index) => {
    const answer = q.answers[question.id] || '';
    let controls = '';
    if (question.format === 'choice') controls = question.choices.map(choice => `<label class="option"><input type="radio" name="choice-${question.id}" value="${html(choice)}" ${choice === answer ? 'checked' : ''} ${q.stage !== 'taking' ? 'disabled' : ''} /> <span>${html(choice)}</span></label>`).join('');
    if (question.format === 'typed') controls = `<input id="answer-${question.id}" class="answer-input" placeholder="Type your answer…" value="${html(answer)}" ${q.stage !== 'taking' ? 'disabled' : ''} />`;
    if (question.format === 'self') controls = `<textarea id="answer-${question.id}" rows="3" placeholder="Write your own answer here…" ${q.stage !== 'taking' ? 'disabled' : ''}>${html(answer)}</textarea>`;
    if (q.stage === 'self-check') controls += `<div class="answer-reference"><strong>Reference answer:</strong><br/>${nl(question.correct_answer)}${question.explanation ? `<br/><br/><span class="muted">${nl(question.explanation)}</span>` : ''}</div>` + (question.format === 'self' ? `<label class="option"><input type="checkbox" data-self-check="${question.id}" ${q.checked[question.id] ? 'checked' : ''} /> I answered correctly / 我认为回答正确（自行评分）</label>` : `<p class="small ${isCorrect(question,answer) ? 'review-correct' : 'review-wrong'}">${isCorrect(question,answer) ? 'Correct / 正确' : 'Needs Review / 待复习'}</p>`);
    return `<div class="question"><div class="question-number">QUESTION ${index + 1} · ${question.format === 'self' ? 'SELF-GRADED' : 'AUTO-GRADED'}</div><h3>${html(question.prompt)}</h3>${controls}</div>`;
  }).join('') + `<div class="quiz-footer"><span class="muted small">${selfQuestions.length} open-ended / 开放题</span><button class="button button-primary" data-action="${q.stage === 'taking' ? 'check-quiz' : 'submit-quiz'}">${q.stage === 'taking' ? 'Review answers →' : 'Submit & score →'}</button></div></article>`;
}
function checkQuiz() { if (!state.quiz) return; readQuizInputs(); state.quiz.stage = 'self-check'; renderQuiz(); }
async function finishQuiz() {
  const q = state.quiz; if (!q || q.stage !== 'self-check'||q.saving) return; q.saving=true;
  const submit=document.querySelector('[data-action="submit-quiz"]');if(submit)submit.disabled=true;
  document.querySelectorAll('[data-self-check]').forEach(input => { q.checked[input.dataset.selfCheck] = input.checked; });
  const answered = q.questions.map(question => ({ ...question, submitted: q.answers[question.id] || '', correct: question.format === 'self' ? !!q.checked[question.id] && !!q.answers[question.id]?.trim() : isCorrect(question,q.answers[question.id]) }));
  const correct = answered.filter(x => x.correct).length, total = answered.length;
  const score = Math.round(100 * correct / total);
  const session = { id: q.id, mode: q.mode, score, correct, total, self_graded: answered.filter(a => a.format === 'self').length, answers: answered, created_at: new Date().toISOString() };
  const updated=[];
  const grouped=new Map();
  for(const answer of answered){if(!grouped.has(answer.item_id))grouped.set(answer.item_id,[]);grouped.get(answer.item_id).push(answer);}
  for(const [id,answers] of grouped){
    const item=state.items.find(x=>x.id===id);if(!item)continue;
    const rate=answers.filter(a=>a.correct).length/answers.length;
    const attempt={at:session.created_at,correct:rate>=.9,rate,format:answers.some(a=>a.format==='typed')?'typed':answers.some(a=>a.format==='self')?'self':'choice',self_graded:answers.some(a=>a.format==='self'),covered:answers.filter(a=>a.correct).map(a=>a.question_key).filter(Boolean)};
    const history=[...(item.attempt_history||[]),attempt].slice(-70);
    const streak=[];for(let n=history.length-1;n>=0&&history[n].correct;n--)streak.push(history[n]);
    const days=new Set(streak.map(a=>day(a.at))).size,active=streak.some(a=>a.format!=='choice'),covered=new Set(streak.flatMap(a=>a.covered||[]));
    const fullCoverage=(item.question_bank||[]).every(q=>covered.has(q.prompt));
    const mastery_status=!attempt.correct?'Needs Review':days>=2&&active&&fullCoverage?'Mastered':'Learning';
    const interval=attempt.correct?[1,1,3,7,14,30][Math.min(days,5)]:0;
    updated.push({id:item.id,expected_updated_at:item.updated_at,mastery_status,attempt_history:history,next_review_at:new Date(Date.now()+interval*86400000).toISOString(),updated_at:session.created_at});
  }
  try {
    await saveExam(session,updated);
    for(const u of updated){const {expected_updated_at,...changes}=u;Object.assign(state.items.find(i=>i.id===u.id),changes);}
    if(!state.exams.some(e=>e.id===session.id))state.exams.unshift(session);
    if(!CLOUD)local.save();q.stage='done';q.result=session;render();renderQuizResults();flash('Results saved / 成绩已保存');
  }catch(e){flash('Could not save exam. '+errorMessage(e),'error');}
  finally{q.saving=false;if(submit)submit.disabled=false;}
}
function renderQuizResults() {
  const q = state.quiz; if (!q || !q.result) return;
  const target = $(q.mode === 'exam' ? 'exam-session' : 'practice-session');
  target.innerHTML = `<article class="panel"><div class="score-hero"><strong>${q.result.score}%</strong><div><h2>Session completed / 测试完成</h2><p class="muted small">${q.result.correct} of ${q.result.total} correct · ${q.result.self_graded} self-graded / 自行评分</p></div></div><h2>Answer review / 答案解析</h2>` + q.result.answers.map((a, i) => `<div class="row-item"><div><strong>${i + 1}. ${html(a.prompt)}</strong><div class="item-desc">Your answer / 你的答案：${nl(a.submitted || '(no answer)')}</div><div class="item-desc">Reference / 参考答案：${nl(a.correct_answer)}</div><div class="item-meta">${nl(a.explanation || '')}</div></div><span class="chip ${a.correct ? '' : 'needs'}">${a.correct ? 'Correct' : 'Review'}</span></div>`).join('') + `<div class="button-row" style="margin-top:15px"><button class="button button-outline" data-action="reset-quiz">New session / 新测试</button><button class="button button-primary" data-view="progress">See progress →</button><button class="button button-outline" data-view="dashboard">Today’s plan / 今日任务 →</button><button class="button button-outline" data-view="mistakes">Mistakes / 错题本 →</button></div></article>`;
}
function exportBackup(source=state) {
  const data = { format: 'my-english-hub', version: 3, exportedAt: new Date().toISOString(), items: source.items, exams: source.exams };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }); const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = `my-english-hub-backup-${today()}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}
async function importBackup(file) {
 if(!file||file.size>15_000_000)throw Error('Select a JSON backup smaller than 15 MB.');
 return restoreData(JSON.parse(await file.text()));
}
async function restoreData(data){
 if(!Array.isArray(data.items))throw Error('Invalid backup file.');
 const now=new Date().toISOString(),mapping=new Map();
 const validDate=value=>{const d=new Date(value);return value&&!isNaN(d)?d.toISOString():now;};
 const items=data.items.slice(0,5000).map(old=>{
  const id=uid();mapping.set(old.id,id);return {id,kind:old.kind==='vocabulary'?'vocabulary':'note',title:String(old.title||'').slice(0,180),category:String(old.category||'Other').slice(0,60),content_en:String(old.content_en||''),content_zh:String(old.content_zh||''),ipa_uk:String(old.ipa_uk||''),ipa_us:String(old.ipa_us||''),variants:String(old.variants||''),collocations:String(old.collocations||''),part_of_speech:String(old.part_of_speech||''),examples:String(old.examples||''),mistakes:String(old.mistakes||''),tags:Array.isArray(old.tags)?old.tags.map(String).slice(0,40):[],question_bank:Array.isArray(old.question_bank)?old.question_bank.filter(q=>q&&typeof q.prompt==='string'&&typeof q.correct_answer==='string').map(q=>({prompt:q.prompt,correct_answer:q.correct_answer,format:q.format==='self'?'self':'typed',alternatives:Array.isArray(q.alternatives)?q.alternatives.map(String):[]})):[],mastery_status:STATUS_LABELS[old.mastery_status]?old.mastery_status:'Learning',attempt_history:Array.isArray(old.attempt_history)?old.attempt_history.filter(a=>a&&typeof a.correct==='boolean'&&a.at&&!isNaN(new Date(a.at))).slice(-70):[],next_review_at:validDate(old.next_review_at),created_at:validDate(old.created_at),updated_at:now};
 }).filter(i=>i.title.trim());
 const exams=(Array.isArray(data.exams)?data.exams:[]).filter(e=>e&&Number.isInteger(e.total)&&e.total>0&&Number.isInteger(e.correct)&&e.correct>=0&&e.correct<=e.total&&Array.isArray(e.answers)).slice(0,5000).map(e=>({id:uid(),mode:e.mode==='exam'?'exam':'practice',total:e.total,correct:e.correct,score:Math.round(e.correct/e.total*100),self_graded:Math.max(0,Math.min(e.total,Math.trunc(Number(e.self_graded)||0))),answers:e.answers.map(a=>({...a,item_id:mapping.get(a.item_id)||null})),created_at:validDate(e.created_at)}));
 if(!items.length&&!exams.length)throw Error('No valid learning records found.');
 if(!confirm('Restore '+items.length+' learning items and '+exams.length+' sessions as new copies? / 确认导入？'))return false;
 if(CLOUD){
  for(let i=0;i<items.length;i+=100)await upsertItems(items.slice(i,i+100));
  for(let i=0;i<exams.length;i+=100)await api('/rest/v1/exam_sessions',{method:'POST',headers:{Prefer:'return=minimal'},body:exams.slice(i,i+100).map(e=>({...e,user_id:state.user.id}))});
  await loadCloud();
 }else{state.items.unshift(...items);state.exams.unshift(...exams);local.save();render();}
 flash('Learning records restored / 学习记录已导入');return true;
}
async function clearAccountData() {
  if (!confirm('Delete ALL notes, exam records and progress from this account? This cannot be undone. Export a backup first. / 确定删除所有数据？')) return;
  if (!confirm('Final confirmation: permanently delete all learning records? / 最后确认永久删除？')) return;
  try {
    if (CLOUD) { await api('/rest/v1/exam_sessions?id=not.is.null', { method: 'DELETE' }); await api('/rest/v1/learning_items?id=not.is.null', { method: 'DELETE' }); }
    state.items = []; state.exams = []; if (!CLOUD) local.save(); render(); flash('Your learning data has been cleared.');
  } catch (e) { flash(errorMessage(e), 'error'); }
}

document.body.addEventListener('click', e => {
  const el = e.target.closest('[data-action],[data-view]'); if (!el) return;
  if (el.dataset.view) { view(el.dataset.view); return; }
  const action = el.dataset.action, id = el.dataset.id;
  if(action==='speak'){const i=state.items.find(x=>x.id===id);if(i&&'speechSynthesis' in window){const u=new SpeechSynthesisUtterance(i.title);u.lang='en-GB';const voice=speechSynthesis.getVoices().find(v=>v.lang==='en-GB');if(voice)u.voice=voice;speechSynthesis.cancel();speechSynthesis.speak(u);}else flash('Browser speech unavailable');}
  if (action === 'new-note') openEditor('note');
  if (action === 'new-word') openEditor('vocabulary');
  if (action === 'edit-item') { const item = state.items.find(x => x.id === id); if (item) openEditor(item.kind, item); }
  if (action === 'delete-item') void removeItem(id);
  if (action === 'start-practice') startQuiz('practice');
  if (action === 'start-exam') startQuiz('exam');
  if (action === 'start-review') startQuiz('practice', 'due');
  if (action === 'daily-start') startDaily();
  if (action === 'daily-task') startDaily(el.dataset.task);
  if (action === 'daily-exam') startDailyExam();
  if (action === 'retry-mistakes') startQuiz('practice','wrong');
  if (action === 'check-quiz') checkQuiz();
  if (action === 'submit-quiz') void finishQuiz();
  if (action === 'reset-quiz') { const mode = state.quiz?.mode || 'practice'; state.quiz = null; $(mode === 'exam' ? 'exam-session' : 'practice-session').innerHTML = ''; view(mode); }
  if (action === 'export') exportBackup();
  if(action==='history'){const exam=state.exams.find(x=>x.id===id);if(exam)$('history-detail').innerHTML='<h3>Exam details / 考试明细</h3>'+exam.answers.map(a=>'<div class="row-item"><div><strong>'+html(a.prompt)+'</strong><div class="item-desc">Your answer: '+nl(a.submitted||'(blank)')+'</div><div class="item-desc">Answer: '+nl(a.correct_answer)+'</div><div class="item-desc">'+nl(a.explanation||'')+'</div></div><span class="chip '+(a.correct?'':'needs')+'">'+(a.correct?'Correct':'Review')+'</span></div>').join('');}
  if(action==='sync'){if(CLOUD&&state.user)loadCloud().then(()=>flash('Cloud records refreshed')).catch(e=>flash(errorMessage(e),'error'));else flash('Local mode: no cloud sync.');}
  if(action==='export-local')exportBackup(local.load());
  if(action==='migrate-local')restoreData(local.load()).then(ok=>{if(ok){localStorage.setItem('meh-migrated-'+state.user.id,'yes');render();}}).catch(e=>flash(errorMessage(e),'error'));

  if (action === 'clear') void clearAccountData();
});
$('sidebar-review').addEventListener('click', () => view('dashboard'));
$('notes-search').addEventListener('input', renderLists); $('notes-category').addEventListener('change', renderLists); $('words-search').addEventListener('input', renderLists);
$('editor-form').addEventListener('submit', e => { e.preventDefault(); void saveEditor(); });
$('cancel-editor').addEventListener('click', () => $('editor-dialog').close()); $('close-editor').addEventListener('click', () => $('editor-dialog').close());
$('import-file').addEventListener('change', async e => { try { await importBackup(e.target.files?.[0]); } catch (err) { flash(errorMessage(err), 'error'); } finally { e.target.value = ''; } });
$('reset-password').addEventListener('click',async()=>{const email=$('auth-email').value.trim();if(!email){flash('Enter your email first / 请先填写邮箱','error');return;}try{const r=await fetch(urlFor('/auth/v1/recover?redirect_to='+encodeURIComponent(location.origin+location.pathname)),{method:'POST',headers:{apikey:CONFIG.supabasePublishableKey,'Content-Type':'application/json'},body:JSON.stringify({email})});if(!r.ok)throw Error('Password reset request failed');flash('If your account exists, check your email for a reset link.');}catch(e){flash(errorMessage(e),'error');}});
$('resend-confirmation').addEventListener('click',async()=>{
  const input=$('auth-email'),email=input.value.trim(),button=$('resend-confirmation'),help=$('auth-help');
  if(!email||!input.checkValidity()){input.reportValidity();input.focus();help.textContent='Enter a valid registered email address. / 请输入已注册的有效邮箱。';return;}
  button.disabled=true;help.textContent='Requesting a new verification email… / 正在请求验证邮件…';
  try{
    const response=await fetch(urlFor('/auth/v1/resend?redirect_to='+encodeURIComponent(location.origin+location.pathname)),{method:'POST',headers:{apikey:CONFIG.supabasePublishableKey,'Content-Type':'application/json'},body:JSON.stringify({type:'signup',email})});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw Error(data.msg||data.message||data.error_description||'Could not resend verification email.');
    help.textContent='If verification is still required, check your inbox and spam folder for the new email. Use the latest link, then sign in. / 若账号尚未验证，请查收最新邮件（含垃圾邮件），完成验证后登录。';
  }catch(err){help.textContent='Could not send verification email / 验证邮件发送失败：'+errorMessage(err);}
  finally{button.disabled=false;}
});
$('toggle-auth').addEventListener('click', () => { state.authMode = state.authMode === 'sign-in' ? 'sign-up' : 'sign-in'; updateAuthText(); });
$('auth-form').addEventListener('submit', async e => { e.preventDefault(); const button = e.target.querySelector('button'); button.disabled = true; try { await cloudAuth($('auth-email').value.trim(), $('auth-password').value); } catch (err) { flash(errorMessage(err), 'error'); } finally { button.disabled = false; } });
$('signout-button').addEventListener('click', async () => {
  try { await api('/auth/v1/logout', { method: 'POST' }); } catch { /* session may already be expired */ }
  $('exam-session').innerHTML='';$('practice-session').innerHTML='';$('history-detail').innerHTML='';setSession(null); state.user = null; state.items = []; state.exams = []; state.quiz = null; updateAuthState(); render(); flash('Signed out / 已退出');
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden && (!CLOUD || state.user))render();});
init().catch(e => flash('Could not initialise app: ' + errorMessage(e), 'error'));

