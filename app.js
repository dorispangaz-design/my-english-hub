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
function renderDashboard() {
  const mastered = state.items.filter(item => status(item) === 'Mastered').length;
  const exams = state.exams.filter(e => e.mode === 'exam');
  $('stats').innerHTML = statBlock(noteItems().length, 'Learning notes / 笔记', '▤') + statBlock(wordItems().length, 'Vocabulary / 单词', 'Aa') + statBlock(state.items.length?Math.round(mastered/state.items.length*100)+'%':'—', 'Mastery rate / 掌握率 ('+mastered+'/'+state.items.length+')', '✓') + statBlock(exams.length ? `${avg(exams.map(x => x.score))}%` : '—', 'Average exam score / 平均分', '▣');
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
 renderDashboard();renderLists();renderReview();renderProgress();updateAuthState();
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

function getEligible(source, category='') {
 let items=state.items.filter(i=>i.title?.trim()&&(i.kind==='vocabulary'?i.content_zh?.trim():i.content_en?.trim()));
 if(source==='vocabulary')items=items.filter(i=>i.kind==='vocabulary');
 if(source==='note')items=items.filter(i=>i.kind!=='vocabulary');
 if(source==='due')items=items.filter(isDue);
 if(source==='wrong')items=items.filter(i=>status(i)==='Needs Review'||(i.attempt_history||[]).slice(-1).some(a=>!a.correct));
 if(category)items=items.filter(i=>i.category===category);
 return items;
}
function makeQuestion(item,mode='practice',specific=null) {
 const explanation=[item.content_en,item.content_zh,item.examples,item.mistakes].filter(Boolean).join('\n');
 const base={id:uid(),item_id:item.id,explanation};
 const bank=item.question_bank||[];
 if(bank.length){const q=specific||sample(bank,1)[0];return {...base,...q,question_key:q.prompt};}
 if(item.kind==='vocabulary'){
  const word=item.title;
  const sentence=(item.examples||'').split('\n').find(l=>l.toLowerCase().includes(word.toLowerCase()));
  if(sentence&&Math.random()<.4){const pos=sentence.toLowerCase().indexOf(word.toLowerCase());if(pos>=0)return {...base,format:'typed',prompt:'Fill in the blank / 填空: '+sentence.slice(0,pos)+'_____'+sentence.slice(pos+word.length)+' ('+item.content_zh+')',correct_answer:word};}
  const meanings=[...new Set(state.items.filter(o=>o.id!==item.id&&o.kind==='vocabulary').map(o=>o.content_zh).filter(t=>t&&t!==item.content_zh))];
  if(mode==='practice'&&meanings.length>=2&&Math.random()>.5)return {...base,format:'choice',prompt:'What does “'+word+'” mean? / 这个单词是什么意思？',correct_answer:item.content_zh,choices:sample([item.content_zh,...sample(meanings,3)],4)};
  return {...base,format:'typed',prompt:'Write the English word for: '+item.content_zh+' / 根据中文拼写英文单词',correct_answer:word};
 }
 if(item.category==='Daily Expressions'&&item.content_zh&&item.content_en.length<160)return {...base,format:'self',prompt:'Translate into natural English / 中译英: '+item.content_zh,correct_answer:item.content_en};
 return {...base,format:'self',prompt:'Explain or use this knowledge point: '+item.title+' / 请不看笔记解释或造句',correct_answer:item.content_en};
}
function startQuiz(mode,sourceOverride=null) {
 if(state.quiz && state.quiz.stage!=='done' && !confirm('Replace your current session? / 放弃当前测试？'))return;
 const source=sourceOverride||$(mode==='exam'?'exam-source':'practice-source').value;
 const raw=sourceOverride?'10':$(mode==='exam'?'exam-count':'practice-count').value;
 const category=sourceOverride?'':$(mode==='exam'?'exam-category':'practice-category').value;
 const eligible=getEligible(source,category);const count=raw==='all'?eligible.length:Number(raw);
 const pool=eligible.flatMap(i=>(i.question_bank||[]).length?i.question_bank.map(q=>makeQuestion(i,mode,q)):[makeQuestion(i,mode)]);
 const candidates=sample(pool,raw==='all'?pool.length:count);
 if(!candidates.length){flash('No eligible learning items for this scope. / 当前范围暂无可测试知识点','error');return;}
 $('exam-session').innerHTML='';$('practice-session').innerHTML='';
 state.quiz={id:uid(),mode,questions:candidates,started:new Date().toISOString(),answers:{},checked:{},stage:'taking'};
 view(mode==='exam'?'exam':'practice');renderQuiz();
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
  target.innerHTML = `<article class="panel"><div class="score-hero"><strong>${q.result.score}%</strong><div><h2>Session completed / 测试完成</h2><p class="muted small">${q.result.correct} of ${q.result.total} correct · ${q.result.self_graded} self-graded / 自行评分</p></div></div><h2>Answer review / 答案解析</h2>` + q.result.answers.map((a, i) => `<div class="row-item"><div><strong>${i + 1}. ${html(a.prompt)}</strong><div class="item-desc">Your answer / 你的答案：${nl(a.submitted || '(no answer)')}</div><div class="item-desc">Reference / 参考答案：${nl(a.correct_answer)}</div><div class="item-meta">${nl(a.explanation || '')}</div></div><span class="chip ${a.correct ? '' : 'needs'}">${a.correct ? 'Correct' : 'Review'}</span></div>`).join('') + `<div class="button-row" style="margin-top:15px"><button class="button button-outline" data-action="reset-quiz">New session / 新测试</button><button class="button button-primary" data-view="progress">See progress →</button></div></article>`;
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
$('sidebar-review').addEventListener('click', () => view('review'));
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
init().catch(e => flash('Could not initialise app: ' + errorMessage(e), 'error'));
