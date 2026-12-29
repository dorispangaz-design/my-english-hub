'use strict';

const CONFIG = window.ENGLISH_HUB_CONFIG || {};
const CLOUD = /^https:\/\//.test(CONFIG.supabaseUrl || '') && Boolean(CONFIG.supabasePublishableKey);
const STORAGE_KEY = 'english-hub-local-v2';
const SESSION_KEY = 'english-hub-auth-v2';
const CATEGORIES = ['Grammar', 'Daily Expressions', 'Speaking', 'Listening', 'Writing', 'Pronunciation', 'British vs American', 'Other', 'Vocabulary'];
const TABS = ['dashboard', 'notebook', 'vocabulary', 'chunks', 'recall', 'map', 'practice', 'exam', 'review', 'mistakes', 'errors', 'grammar', 'progress', 'settings'];
const STATUS_LABELS = { 'Not Started': 'Not Started · 未学习', Learning: 'Learning · 学习中', 'Needs Review': 'Needs Review · 待复习', Mastered: 'Mastered · 已掌握' };
const state = { view: 'dashboard', items: [], exams: [], chunks: [], errorPatterns: [], errorPaths: [], recallCards: [], recallReviews: [], mapNodes: [], mapEdges: [], user: null, session: null, quiz: null, authMode: 'sign-in', busy: false };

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
  const [items,exams,chunks,errors,paths,cards,reviews,nodes,edges]=await Promise.all([paged('/rest/v1/learning_items?select=*&order=created_at.desc,id.asc'),paged('/rest/v1/exam_sessions?select=*&order=created_at.desc,id.asc'),paged('/rest/v1/language_chunks?select=*&order=updated_at.desc'),paged('/rest/v1/error_patterns?select=*&order=occurrence_count.desc'),paged('/rest/v1/error_learning_paths?select=*&order=updated_at.desc'),paged('/rest/v1/active_recall_cards?select=*&order=due_at.asc'),paged('/rest/v1/recall_reviews?select=*&order=reviewed_at.desc'),paged('/rest/v1/knowledge_nodes?select=*&order=node_type.asc'),paged('/rest/v1/knowledge_edges?select=*')]);
  state.items=items;state.exams=exams;state.chunks=chunks;state.errorPatterns=errors;state.errorPaths=paths;state.recallCards=cards;state.recallReviews=reviews;state.mapNodes=nodes;state.mapEdges=edges;state.user=user;render();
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
  $('stats').innerHTML = statBlock(noteItems().length, 'Learning notes / 笔记', '▤') + statBlock(wordItems().length, 'Vocabulary / 单词', 'Aa') + statBlock(state.items.length?Math.round(mastered/state.items.length*100)+'%':'—', 'Mastery of saved records / 已存记录掌握率 ('+mastered+'/'+state.items.length+')', '✓') + statBlock(exams.length ? `${avg(exams.map(x => x.score))}%` : '—', 'Average exam score / 平均分', '▣');
  const breakdown = categoryBreakdown(), max = Math.max(1, ...breakdown.map(([, val]) => val.total));
  $('category-summary').innerHTML = breakdown.length ? breakdown.map(([name, value]) => `<div class="category-row"><div class="category-flex"><span>${html(name)}</span><span class="muted">${value.total} items</span></div><div class="bar"><i style="width:${value.total * 100 / max}%"></i></div></div>`).join('') : empty('Your learning categories will appear here. / 暂无学习数据');
  const due = model.due + model.unresolved;
  $('home-review').innerHTML = due ? `<p><strong style="font-size:31px;color:var(--teal)">${due}</strong> questions due / ${due} 道待复习</p><p class="muted small">${model.unresolved} mistakes / 待纠错 · ${model.due} scheduled / 到期复习</p><button class="button button-outline" data-view="review">Open review planner →</button>` : empty('All caught up! / 目前无需复习');
  renderDaily(model);
  $('recent-items').innerHTML = state.items.length ? [...state.items].sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 5).map(item => row(item, false)).join('') : empty('Start by adding your first note or word. / 添加第一条笔记开始学习');
}
function renderTracks(model){
 const groups=[['parenting','亲子英语','日常词汇、句型与表达'],['personal','个人英语提升','个人口语、语法、听力与发音'],['applied','应用语法','课堂讲过即同步出题，无需确认'],['system','系统语法','8周16节循序渐进小课']];
 $('learning-tracks').innerHTML=groups.map(([key,name,desc])=>{const active=model.records.filter(r=>r.track===key),locked=model.lockedRecords.filter(r=>r.track===key);return '<button class="track-card" data-action="open-track" data-track="'+key+'"><strong>'+html(name)+'</strong><span>'+html(desc)+'</span><small>'+active.length+' 道已解锁考题'+(locked.length?' · '+locked.length+' 道待学习':'')+'</small></button>';}).join('');
}
function renderLists() {
  const qn = norm($('notes-search').value), cat = $('notes-category').value;
  const track=$('notes-track').value;
  const notes = noteItems().filter(item => (track==='all'||(track==='system'?isSystemGrammar(item):track==='applied'?isAppliedGrammar(item):track==='personal'?isPersonalItem(item):!isSystemGrammar(item)&&!isAppliedGrammar(item)&&!isPersonalItem(item))) && (!qn || [item.title, item.content_en, item.content_zh, item.examples, ...(item.tags || [])].join(' ').toLowerCase().includes(qn)) && (!cat || item.category === cat));
  $('notes-list').innerHTML = notes.length ? notes.map(item => row(item)).join('') : empty('No matching notes / 暂无笔记');
  const qw = norm($('words-search').value);
  const words = wordItems().filter(item => !qw || [item.title, item.content_en, item.content_zh, item.examples].join(' ').toLowerCase().includes(qw));
  $('words-list').innerHTML = words.length ? words.map(item => row(item)).join('') : empty('No matching words / 暂无单词');
}

function chunkCandidates(){const m=new Map();for(const item of state.items){for(const p of String(item.collocations||'').split(/[\n;；]+/).map(x=>x.trim()).filter(x=>x.length>3&&x.length<100)){if(!state.chunks.some(c=>norm(c.chunk)===norm(p))&&!m.has(norm(p)))m.set(norm(p),{phrase:p,item});}}return [...m.values()].slice(0,30);}
function renderChunkLibrary(){const q=norm($('chunk-search')?.value||''),track=$('chunk-filter')?.value||'';const rows=state.chunks.filter(c=>(!track||c.source_track===track)&&(!q||[c.chunk,c.meaning_zh,c.usage_note,(c.examples||[]).join(' ')].join(' ').toLowerCase().includes(q)));$('chunk-list').innerHTML=rows.length?rows.map(c=>'<div class="row-item"><div><div class="item-title">'+html(c.chunk)+'</div><div class="item-desc">'+html(c.meaning_zh)+'</div><div class="item-desc">'+nl(c.usage_note)+'</div><div class="item-desc">'+(c.examples||[]).map(html).join('<br>')+'</div></div><div class="item-actions"><button class="tiny-button" data-action="speak-chunk" data-id="'+html(c.id)+'">Listen UK</button><button class="tiny-button" data-action="delete-chunk" data-id="'+html(c.id)+'">Delete</button></div></div>').join(''):empty('No saved chunks yet / 暂无语言组块');const candidates=chunkCandidates();$('chunk-suggestions').innerHTML=candidates.length?candidates.map(x=>'<div class="row-item"><div><strong>'+html(x.phrase)+'</strong><div class="item-meta">'+html(x.item.title)+'</div></div><button class="tiny-button" data-action="promote-chunk" data-id="'+html(x.item.id)+'" data-chunk="'+html(x.phrase)+'">Add</button></div>').join(''):empty('No new suggestions / 暂无新候选');}
function classifyError(a){const t=(a.prompt+' '+a.submitted+' '+a.correct_answer).toLowerCase();if(/let mummy|pick you up|hold you|hug/.test(t))return ['Verb choice: hold vs hug','hold 表示抱着；hug 表示拥抱，需按具体动作选择','Let Mummy hold you.'];if(/hold on to the|doggy|dog lead|lead/.test(t))return ['British vocabulary: dog lead','英式英语常用 dog lead；美式英语常用 dog leash','Hold on to the lead.'];if(/bum|bottom/.test(t))return ['British informal vocabulary: bum / bottom','bum 较口语；bottom 更温和','Let’s wash your bottom.'];if(/you.ve|you have|finished your lunch/.test(t))return ['Present perfect: have + past participle','have / has 后接过去分词','You’ve finished your lunch.'];if(/didn't|did not|didnt/.test(t))return ['Auxiliary + base verb','did / didn’t 后使用动词原形','did + subject + base verb'];if(/managed to|want .* to|tend to/.test(t))return ['Verb + to-infinitive','部分动词后接 to + 动词原形','managed to + base verb'];if(/spend time|keep .*ing|kept|practis/.test(t))return ['Verb + -ing','spend time / keep 后使用 -ing','spend time doing / keep doing'];if(/arrive at|arrive in|arrive to/.test(t))return ['Preposition: arrive at / in','arrive at + 小地点；arrive in + 城市或国家','arrive at the supermarket'];if(/play with|play toys/.test(t))return ['Verb + preposition chunk','play with + 玩具或物品','play with toys'];if(/past|yesterday|last night|woke|slept|went/.test(t))return ['Past-time consistency','过去事件保持正确时间逻辑','Yesterday, she woke up early.'];return ['Sentence accuracy','句子结构或表达需要再次检查','Use the corrected pattern in a new context.'];}
function buildErrorPatterns(){const m=new Map();for(const s of [...state.exams].sort((a,b)=>new Date(a.created_at)-new Date(b.created_at)))for(const a of s.answers||[]){if(a.correct!==false||a.format==='self'||a.format==='scenario')continue;const [title,explanation,correct]=classifyError(a),k=norm(title);if(!m.has(k))m.set(k,{fingerprint:k,title,explanation,correct_pattern:correct,occurrence_count:0,unresolved_count:0,last_seen_at:s.created_at,examples:[]});const p=m.get(k);p.occurrence_count++;p.unresolved_count++;p.last_seen_at=s.created_at;if(p.examples.length<5)p.examples.push({prompt:a.prompt,submitted:a.submitted||'',correct:a.correct_answer||''});}return [...m.values()].sort((a,b)=>b.occurrence_count-a.occurrence_count);}

function pathChunkFor(title){const t=title.toLowerCase();const wanted=t.includes('hold vs hug')?["hold someone"]:t.includes('dog lead')?["dog lead"]:t.includes('bum / bottom')?["bum vs bottom"]:t.includes('present perfect')?["have + past participle"]:t.includes('auxiliary')?["didn't + base verb"]:t.includes('infinitive')?["managed to + base verb"]:t.includes('ing')?["spend time doing / keep doing"]:t.includes('preposition: arrive')?["arrive at / arrive in"]:t.includes('verb + preposition')?["play with + noun"]:["past-time story sequence"];return state.chunks.find(c=>wanted.includes(c.chunk))||null;}
function scenarioFor(title){const t=title.toLowerCase();const wanted=t.includes('dog lead')?'Speaking Scenario 6':t.includes('hold vs hug')||t.includes('bum / bottom')?'Speaking Scenario 4':t.includes('present perfect')?'Speaking Scenario 3':t.includes('auxiliary')||t.includes('infinitive')?'Speaking Scenario 3':t.includes('ing')?'Speaking Scenario 4':t.includes('arrive')||t.includes('preposition')?'Speaking Scenario 1':'Speaking Scenario 5';return state.items.find(i=>i.title.startsWith(wanted))||state.items.find(i=>i.category==='Speaking Scenarios / 情境口语');}
async function syncErrorLearningPaths(patterns){if(!CLOUD||!state.user)return;const old=state.errorPaths||[];const rows=patterns.filter(p=>p.title!=='Sentence accuracy').map(p=>{const prev=old.find(x=>x.fingerprint===p.fingerprint),chunk=pathChunkFor(p.title),scenario=scenarioFor(p.title);return{id:prev?.id||uid(),user_id:state.user.id,fingerprint:p.fingerprint,error_title:p.title,occurrence_count:p.occurrence_count||0,chunk_id:chunk?.id||null,scenario_item_id:scenario?.id||null,stage:prev?.stage||'error',successful_retests:prev?.successful_retests||0,total_retests:prev?.total_retests||0,last_result:prev?.last_result??null,last_retested_at:prev?.last_retested_at||null,next_retest_at:prev?.next_retest_at||null,updated_at:new Date().toISOString()};});if(rows.length){await api('/rest/v1/error_learning_paths?on_conflict=user_id,fingerprint',{method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=representation'},body:rows});state.errorPaths=await paged('/rest/v1/error_learning_paths?select=*&order=updated_at.desc');}}
function renderErrorPaths(){const paths=state.errorPaths||[];$('error-learning-paths').innerHTML=paths.length?paths.map(p=>{const chunk=state.chunks.find(x=>x.id===p.chunk_id),scenario=state.items.find(x=>x.id===p.scenario_item_id),due=!p.next_retest_at||new Date(p.next_retest_at)<=new Date(),label={error:'1 · Error identified / 已识别错误',chunk:'2 · Chunk practice / 组块练习',scenario:'3 · Scenario transfer / 场景迁移',retest:'4 · Retest / 间隔复测',consolidating:'Consolidating / 巩固中',mastered:'Mastered / 已稳定掌握'}[p.stage]||p.stage;return '<article class="error-path-card"><div class="path-top"><div><div class="item-title">'+html(p.error_title)+'</div><div class="item-meta">'+html(label)+' · '+(p.successful_retests||0)+' successful retests</div></div><span class="chip needs">'+(p.occurrence_count||'')+' occurrence(s)</span></div><div class="path-steps"><div><strong>ERROR / 错误</strong><p>'+html(p.error_title)+'</p></div><div><strong>LANGUAGE CHUNK / 语言组块</strong><p>'+html(chunk?.chunk||'Pattern chunk')+'</p><small>'+html(chunk?.meaning_zh||'')+'</small></div><div><strong>NEW SCENARIO / 新场景</strong><p>'+html(scenario?.title||'Scenario practice')+'</p></div></div><div class="path-bottom"><span class="muted small">'+(due?'Ready to retest / 可以复测':'Next review: '+prettyDate(p.next_retest_at))+'</span><button class="button button-primary" data-action="start-error-path" data-id="'+html(p.id)+'" '+(!due||!scenario?'disabled':'')+'>Start scenario retest →</button></div></article>';}).join(''):empty('No linked pathways yet. Complete tests with mistakes; errors will be linked to chunks, scenarios and retests. / 暂无路径，完成测试后自动建立关联。');}
function startErrorPath(id){const p=state.errorPaths.find(x=>x.id===id);if(!p)return;const item=state.items.find(x=>x.id===p.scenario_item_id);const q=item?.question_bank?.find(x=>x.format==='scenario');if(!q)return;const chunk=state.chunks.find(x=>x.id===p.chunk_id);const linked={...q,prompt:'Transfer and correct this pattern in a new situation: '+p.error_title,requirements:(q.requirements||'')+(chunk?' Also use this chunk naturally: '+chunk.chunk+'.':''),learning_path_id:p.id,learning_path_fingerprint:p.fingerprint};const rec={item,q:linked,track:'personal',key:questionIdentity(item.id,linked.prompt,linked.correct_answer),attempts:0,errors:0,correctCount:0,lastAt:null,lastAnswer:'',lastCorrect:null,streakDays:new Set(),lastWrongAt:null,interval:0,nextAt:null,wrong:false,unseen:true,due:true,today:false,locked:false};beginQuiz('exam',[rec],'Error → Chunk → Scenario → Retest / 错误迁移复测');}
async function savePathRetestResults(answers,at){const rows=answers.filter(a=>a.learning_path_id).map(a=>{const p=state.errorPaths.find(x=>x.id===a.learning_path_id);if(!p)return null;const same=p.last_retested_at&&day(p.last_retested_at)===day(at),success=a.correct?(same?(p.successful_retests||0):(p.successful_retests||0)+1):0,next=new Date(at);next.setDate(next.getDate()+(a.correct?(success===1?3:7):1));return{...p,total_retests:(p.total_retests||0)+1,successful_retests:success,last_result:a.correct,last_retested_at:at,next_retest_at:success>=2?null:next.toISOString(),stage:success>=2?'mastered':a.correct?'consolidating':'chunk',updated_at:at};}).filter(Boolean);if(!rows.length)return;if(CLOUD)await api('/rest/v1/error_learning_paths?on_conflict=id',{method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=minimal'},body:rows});for(const row of rows){const i=state.errorPaths.findIndex(x=>x.id===row.id);if(i>=0)state.errorPaths[i]=row;}}

function renderErrorIntelligence(){const p=state.errorPatterns.length?state.errorPatterns:buildErrorPatterns();$('error-stats').innerHTML=statBlock(p.reduce((n,x)=>n+x.occurrence_count,0),'Recorded wrong answers / 历史错误','!')+statBlock(p.length,'Error patterns / 错误类型','⌘')+statBlock(p.filter(x=>x.occurrence_count>=2).length,'Repeated patterns / 重复错误','↻');$('error-pattern-list').innerHTML=p.length?p.map(x=>'<div class="row-item"><div><div class="item-title">'+html(x.title)+'</div><div class="item-desc">'+html(x.explanation)+'</div><div class="item-desc"><strong>Target:</strong> '+html(x.correct_pattern)+'</div><div class="item-meta">Observed '+x.occurrence_count+' times</div></div><span class="chip '+(x.occurrence_count>=3?'needs':'warn')+'">'+(x.occurrence_count>=3?'High priority':'Monitor')+'</span></div>').join(''):empty('Complete some tests to build your error profile / 完成考试后建立错误档案');renderErrorPaths();const wrong=state.exams.flatMap(s=>(s.answers||[]).filter(a=>a.correct===false).map(a=>({...a,at:s.created_at}))).slice(-12).reverse();$('recent-error-list').innerHTML=wrong.length?wrong.map(a=>'<div class="row-item"><div><strong>'+html(a.prompt)+'</strong><div class="item-desc">Your answer: '+html(a.submitted||'(blank)')+' · Expected: '+html(a.correct_answer||'')+'</div></div><span class="item-meta">'+prettyDate(a.at)+'</span></div>').join(''):empty('No mistakes recorded yet / 暂无错误记录');}
function openChunkEditor(seed=''){ $('chunk-form').reset();$('chunk-expression').value=seed;$('chunk-dialog').showModal();}
async function saveChunk(){const chunk=$('chunk-expression').value.trim(),meaning=$('chunk-meaning').value.trim();if(!chunk||!meaning)return;if(state.chunks.some(c=>norm(c.chunk)===norm(chunk))){flash('Chunk already exists / 该组块已存在','error');return;}const row={id:uid(),user_id:state.user?.id,chunk,meaning_zh:meaning,usage_note:$('chunk-usage').value.trim(),examples:$('chunk-examples').value.split('\n').map(x=>x.trim()).filter(Boolean),source_track:$('chunk-track').value,tags:[],created_at:new Date().toISOString(),updated_at:new Date().toISOString()};try{if(CLOUD)await api('/rest/v1/language_chunks',{method:'POST',headers:{Prefer:'return=minimal'},body:row});state.chunks.unshift(row);$('chunk-dialog').close();renderChunkLibrary();flash('Chunk saved / 组块已保存');}catch(e){flash(errorMessage(e),'error');}}
async function refreshErrorPatterns(){const patterns=buildErrorPatterns();if(CLOUD&&patterns.length){const rows=patterns.map(p=>({...p,user_id:state.user.id,status:p.occurrence_count>=3?'active':'improving',updated_at:new Date().toISOString()}));await api('/rest/v1/error_patterns?on_conflict=user_id,fingerprint',{method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=minimal'},body:rows});}state.errorPatterns=patterns;await syncErrorLearningPaths(patterns);renderErrorIntelligence();flash('Error pathways refreshed / 错误迁移路径已更新');}
function adaptiveExam(){const rows=studyModel().records.filter(r=>!r.today);const rank=rows.map(r=>({...r,priority:(r.wrong?100:0)+(r.due?60:0)+(r.unseen?30:0)+r.errors*10})).sort((a,b)=>b.priority-a.priority);const chosen=[],skills=new Set();const skill=r=>r.track==='applied'||r.track==='system'?'grammar':r.item.category==='Language Chunks'?'chunks':r.item.category==='Sentence Pattern Drills'?'sentence_formation':r.item.category==='Paraphrasing'?'paraphrasing':r.q.format==='scenario'?'scenario':'general';for(const r of rank){if(chosen.length===5)break;const k=skill(r);if(!skills.has(k)){skills.add(k);chosen.push(r);}}for(const r of rank){if(chosen.length===5)break;if(!chosen.some(x=>x.key===r.key))chosen.push(r);}beginQuiz('exam',chosen,'Adaptive Exam / 自适应能力测试');}


let recallQueue=[],recallIndex=0,recallRevealed=false,recallAnswer='',recallSentence='',recallFeedback=null,recallStage=1;
function isRecallableChunk(ch){const phrase=(ch.chunk||'').toLowerCase();const tags=ch.tags||[];if(tags.includes('grammar-chunk'))return false;if(/\\+\\s*(base verb|past participle|doing|ing)|past participle|story sequence|sentence pattern|verb form|tense pattern|subject.?verb agreement/i.test(phrase))return false;return true;}
function recallSourceCards(){return state.chunks.filter(isRecallableChunk).map(ch=>({source_chunk_id:ch.id,front:ch.meaning_zh||'Recall the expression',back:ch.chunk,alternatives:ch.examples||[],usage_note:ch.usage_note||'',cue_type:'meaning',track:ch.source_track||'parenting',tags:['chunk']}));}
function renderRecall(){const cards=state.recallCards.filter(x=>!(x.tags||[]).includes('legacy-flashcard')&&!(x.tags||[]).includes('legacy-grammar-card')),due=cards.filter(x=>!x.due_at||new Date(x.due_at)<=new Date());$('recall-summary').innerHTML=statBlock(cards.length,'Total cards / 卡片总数','▤')+statBlock(due.length,'Due today / 今日待复习','↻')+statBlock(state.recallReviews.length,'Review attempts / 复习次数','✓');$('recall-library').innerHTML=cards.slice(0,40).map(x=>'<div class="row-item"><div><strong>'+html(x.front)+'</strong><div class="item-meta">'+html(x.track==='personal'?'Personal English':'Parenting English')+'</div></div><span>'+html(x.back)+'</span></div>').join('')||empty('No cards yet / 暂无卡片');if(!recallQueue.length)$('recall-card').innerHTML='<h2>Ready to recall?</h2><p>Try to retrieve the English before revealing the answer.</p><button class="button button-primary" data-action="start-recall">Start review / 开始复习</button>';}
async function ensureRecallCards(){if(!CLOUD||!state.user)return;const known=new Set(state.recallCards.map(x=>norm(x.front))),candidates=recallSourceCards().filter(x=>!known.has(norm(x.front)));const rows=candidates.map(x=>({user_id:state.user.id,source_item_id:x.source_item_id||null,source_chunk_id:x.source_chunk_id||null,front:x.front,back:x.back,alternatives:x.alternatives||[],cue_type:x.cue_type||'meaning',track:x.track||'parenting',tags:x.tags||[],interval_days:0,repetitions:0,due_at:new Date().toISOString(),last_reviewed_at:null,last_rating:null}));for(let i=0;i<rows.length;i+=150){await api('/rest/v1/active_recall_cards',{method:'POST',headers:{Prefer:'return=minimal'},body:rows.slice(i,i+150)});}state.recallCards=await paged('/rest/v1/active_recall_cards?select=*&order=due_at.asc');renderRecall();}
function startRecall(){recallQueue=state.recallCards.filter(x=>!(x.tags||[]).includes('legacy-flashcard')&&!(x.tags||[]).includes('legacy-grammar-card')&&(!x.due_at||new Date(x.due_at)<=new Date())).slice(0,15);recallIndex=0;recallRevealed=false;recallAnswer='';recallSentence='';recallFeedback=null;recallStage=1;showRecallCard();}
function showRecallCard(){
 const x=recallQueue[recallIndex];
 if(!x){$('recall-card').innerHTML='<h2>Session complete / 本轮完成</h2><p>Reviewed '+recallQueue.length+' cards. You practised recall and sentence formation.</p><button class="button button-outline" data-action="start-recall">Review again</button>';return;}
 const front=html(x.front),back=html(x.back),alts=(x.alternatives||[]).map(html).join('<br>');
 let body='<div class="recall-counter">CARD '+(recallIndex+1)+' / '+recallQueue.length+' · STEP '+recallStage+' / 3</div><div class="recall-face"><div class="small-label">FRONT / 中文提示</div><h2>'+front+'</h2><p class="muted small">先不要看答案。输入你能想到的英文表达。</p></div>';
 if(recallStage===1){
  body+='<label class="recall-input-label">Your English expression / 你想到的英文<input id="recall-english-input" autocomplete="off" value="'+html(recallAnswer)+'" placeholder="Type the English expression…"/></label><button class="button button-primary" data-action="check-recall-answer" '+(!recallAnswer.trim()?'disabled':'')+'>Check my answer / 检查表达</button>';
 }else if(recallStage===2){
  body+='<div class="recall-back"><div class="small-label">REFERENCE ANSWER / 参考表达</div><h2>'+back+'</h2>'+(alts?'<p><strong>Other examples / 其他表达</strong><br>'+alts+'</p>':'')+(x.usage_note?'<p><strong>Usage / 使用说明</strong><br>'+html(x.usage_note)+'</p>':'')+'<p class="small muted">不同语境下可能有其他正确说法；不要求逐字一致。</p></div><div class="recall-feedback '+(recallFeedback?.exact?'good':'review')+'">'+html(recallFeedback?.explanation_zh||recallFeedback?.message||'')+'</div><label class="recall-input-label">Now make your own sentence / 现在用这个表达造句<textarea id="recall-sentence-input" rows="3" placeholder="Write a new sentence from your own life…">'+html(recallSentence)+'</textarea></label><button class="button button-primary" data-action="check-recall-sentence" '+(!recallSentence.trim()?'disabled':'')+'>Check sentence / 检查造句</button>';
 }else{
  body+='<div class="recall-back"><div class="small-label">REFERENCE / 参考表达</div><h2>'+back+'</h2>'+(alts?'<p>'+alts+'</p>':'')+'</div><div class="recall-feedback '+(recallFeedback?.sentenceOk?'good':'review')+'"><strong>Sentence feedback / 造句反馈</strong><p>'+html(recallFeedback?.explanation_zh||recallFeedback?.sentenceMessage||'')+'</p><p><strong>Your sentence:</strong> '+html(recallSentence)+'</p></div><p class="muted small">请根据回忆和造句的实际表现选择难度。开放造句不进行机械的逐字匹配。</p><div class="button-row recall-ratings"><button class="button button-outline" data-action="rate-recall" data-rating="again">Again · 忘记了</button><button class="button button-outline" data-action="rate-recall" data-rating="hard">Hard · 很难</button><button class="button button-primary" data-action="rate-recall" data-rating="good">Good · 记得并能使用</button><button class="button button-primary" data-action="rate-recall" data-rating="easy">Easy · 熟练使用</button></div>';
 }
 $('recall-card').innerHTML=body;
 const en=$('recall-english-input');if(en)en.addEventListener('input',e=>{recallAnswer=e.target.value;const b=$('recall-card').querySelector('[data-action="check-recall-answer"]');if(b)b.disabled=!recallAnswer.trim();});
 const sent=$('recall-sentence-input');if(sent)sent.addEventListener('input',e=>{recallSentence=e.target.value;const b=$('recall-card').querySelector('[data-action="check-recall-sentence"]');if(b)b.disabled=!recallSentence.trim();});
}
async function callAiRecallGrade(stage,answer,sentence=''){
 const x=recallQueue[recallIndex];if(!x)throw Error('No active recall card.');
 if(!state.session?.access_token)throw Error('Please sign in again before AI grading.');
 const endpoint=CONFIG.supabaseUrl.replace(/\/$/,'')+'/functions/v1/grade-english-recall';
 const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json',apikey:CONFIG.supabasePublishableKey,Authorization:'Bearer '+state.session.access_token},body:JSON.stringify({stage,prompt:x.front,meaning:x.front,target:x.back,answer,sentence,usage:x.usage_note||''})});
 const data=await response.json().catch(()=>({error:'Invalid response from grading service.'}));
 if(!response.ok)throw Error(data.error||data.message||'AI grading failed ('+response.status+').');
 return data;
}
async function checkRecallAnswer(){
 const x=recallQueue[recallIndex];if(!x||!recallAnswer.trim())return;
 const button=$('recall-card').querySelector('[data-action="check-recall-answer"]');if(button){button.disabled=true;button.textContent='AI is checking… / AI正在批改…';}
 try{recallFeedback=await callAiRecallGrade('recall',recallAnswer);recallStage=2;showRecallCard();}
 catch(e){if(button){button.disabled=false;button.textContent='Try again / 重试';}flash(errorMessage(e),'error');}
}
async function checkRecallSentence(){
 const x=recallQueue[recallIndex];if(!x||!recallSentence.trim())return;
 const button=$('recall-card').querySelector('[data-action="check-recall-sentence"]');if(button){button.disabled=true;button.textContent='AI is checking… / AI正在批改…';}
 try{const feedback=await callAiRecallGrade('sentence',recallAnswer,recallSentence);recallFeedback={...recallFeedback,...feedback};recallStage=3;showRecallCard();}
 catch(e){if(button){button.disabled=false;button.textContent='Try again / 重试';}flash(errorMessage(e),'error');}
}
async function rateRecall(rating){const x=recallQueue[recallIndex],days={again:0,hard:1,good:3,easy:7}[rating],next=new Date();next.setDate(next.getDate()+days);const at=new Date().toISOString();if(x.id){const patch={interval_days:days,repetitions:rating==='again'?0:(x.repetitions||0)+1,due_at:next.toISOString(),last_reviewed_at:at,last_rating:rating,last_recall_answer:recallAnswer,last_sentence_attempt:recallSentence,last_feedback:recallFeedback||{},updated_at:at};if(CLOUD)await api('/rest/v1/active_recall_cards?id=eq.'+x.id,{method:'PATCH',headers:{Prefer:'return=minimal'},body:patch});Object.assign(x,patch);const review={id:uid(),user_id:state.user.id,card_id:x.id,rating,reviewed_at:at,next_due_at:next.toISOString()};if(CLOUD)await api('/rest/v1/recall_reviews',{method:'POST',headers:{Prefer:'return=minimal'},body:review});state.recallReviews.unshift(review);}recallIndex++;recallRevealed=false;recallAnswer='';recallSentence='';recallFeedback=null;recallStage=1;showRecallCard();renderRecall();}
function nodeKey(type,label){return type+'|'+norm(label);}
const mapStopWords=new Set(['someone','something','their','about','after','before','doing','have','with']);
const mapWords=chunk=>String(chunk||'').toLowerCase().split(/[^a-z']+/).filter(w=>w.length>3&&!mapStopWords.has(w));
function mapItemType(item){const cat=(item.category||'').toLowerCase();return /grammar|语法/.test(cat)?'grammar':/scenario|speaking/.test(cat)?'scenario':/sentence pattern/.test(cat)?'pattern':'note';}
function mapNodeRows(chunks,items,paths,userId){
  const unique=new Map();
  const add=(type,label,meaning='',track='parenting',metadata={})=>{
    if(!String(label||'').trim())return;
    const k=nodeKey(type,label);
    if(!unique.has(k))unique.set(k,{user_id:userId,node_type:type,label,meaning:meaning||'',track:track||'parenting',metadata});
  };
  for(const ch of chunks){
    add('chunk',ch.chunk,ch.meaning_zh,ch.source_track,{chunk_id:ch.id});
    for(const word of mapWords(ch.chunk))add('word',word,'Word component of '+ch.chunk,ch.source_track,{derived_from_chunk:ch.id});
  }
  for(const item of items)add(mapItemType(item),item.title,item.content_zh||item.content_en,isPersonalItem(item)?'personal':'parenting',{item_id:item.id});
  for(const p of paths)add('error',p.error_title,p.fingerprint,'personal',{path_id:p.id});
  return [...unique.values()];
}
function mapEdgeRows(nodes,chunks,items,paths,userId){
  const own=nodes.filter(n=>n.user_id===userId);
  const byLabel=new Map(own.map(n=>[nodeKey(n.node_type,n.label),n]));
  const byItem=new Map(own.filter(n=>n.metadata?.item_id).map(n=>[n.metadata.item_id,n]));
  const byChunk=new Map(own.filter(n=>n.metadata?.chunk_id).map(n=>[n.metadata.chunk_id,n]));
  const byPath=new Map(own.filter(n=>n.metadata?.path_id).map(n=>[n.metadata.path_id,n]));
  const itemNode=i=>i&&(byItem.get(i.id)||byLabel.get(nodeKey(mapItemType(i),i.title)));
  const chunkNode=c=>c&&(byChunk.get(c.id)||byLabel.get(nodeKey('chunk',c.chunk)));
  const chunksById=new Map(chunks.map(c=>[c.id,c])),itemsById=new Map(items.map(i=>[i.id,i]));
  const edges=new Map();
  const link=(a,b,relation)=>{
    if(!a||!b||a.id===b.id)return;
    const edge={user_id:userId,from_node_id:a.id,to_node_id:b.id,relation};
    edges.set(JSON.stringify([userId,a.id,b.id,relation]),edge);
  };
  for(const ch of chunks){
    const cn=chunkNode(ch);
    for(const w of mapWords(ch.chunk))link(byLabel.get(nodeKey('word',w)),cn,'builds_to');
    const phrase=String(ch.chunk||'').trim().toLowerCase();
    const tokens=' '+phrase.replace(/[^a-z0-9']+/g,' ')+' ';
    for(const i of items){
      const n=itemNode(i);
      const content=[i.title,i.content_en,i.content_zh,i.examples].filter(Boolean).join(' ').toLowerCase();
      if(ch.source_item_id===i.id||(phrase.length>=5&&content.includes(phrase)))link(cn,n,'used_in');
      const title=String(i.title||'').trim().toLowerCase();
      if(i.kind==='vocabulary'&&title.length>2&&tokens.includes(' '+title+' '))link(n,cn,'builds_to');
    }
  }
  for(const p of paths){
    const en=byPath.get(p.id)||byLabel.get(nodeKey('error',p.error_title));
    const cn=chunkNode(chunksById.get(p.chunk_id)),sn=itemNode(itemsById.get(p.scenario_item_id));
    link(en,cn,'corrects');link(cn,sn,'used_in');link(en,sn,'tested_by');
  }
  return [...edges.values()];
}
let mapBuilding=false,mapFocus='';
async function buildKnowledgeMap(){
  if(mapBuilding)return;
  if(!CLOUD||!state.user)throw Error('Sign in to build your cloud knowledge map. / 请先登录。');
  const userId=state.user.id,owner='&user_id=eq.'+encodeURIComponent(userId);
  const button=document.querySelector('[data-action="build-knowledge-map"]');
  const originalText=button?.textContent;
  const checkOwner=()=>{if(state.user?.id!==userId)throw Error('Account changed. Please refresh the map again.');};
  mapBuilding=true;if(button){button.disabled=true;button.textContent='Updating… / 更新中…';}
  try{
    const [chunks,items,paths]=await Promise.all([
      paged('/rest/v1/language_chunks?select=*&order=id.asc'+owner),
      paged('/rest/v1/learning_items?select=*&order=id.asc'+owner),
      paged('/rest/v1/error_learning_paths?select=*&order=id.asc'+owner)
    ]);
    checkOwner();
    // Match the database unique keys and let repeated inserts be ignored atomically.
    const rows=mapNodeRows(chunks,items,paths,userId);
    const uniqueRows=[...new Map(rows.map(r=>[JSON.stringify([r.user_id,r.node_type,r.label]),r])).values()];
    const prefer={Prefer:'resolution=ignore-duplicates,return=minimal'};
    for(let i=0;i<uniqueRows.length;i+=100){
      checkOwner();
      await api('/rest/v1/knowledge_nodes?on_conflict=user_id,node_type,label',{method:'POST',headers:prefer,body:uniqueRows.slice(i,i+100)});
    }
    const nodes=await paged('/rest/v1/knowledge_nodes?select=*&order=id.asc'+owner);
    checkOwner();
    const edges=mapEdgeRows(nodes,chunks,items,paths,userId);
    for(let i=0;i<edges.length;i+=100){
      checkOwner();
      await api('/rest/v1/knowledge_edges?on_conflict=user_id,from_node_id,to_node_id,relation',{method:'POST',headers:prefer,body:edges.slice(i,i+100)});
    }
    const savedEdges=await paged('/rest/v1/knowledge_edges?select=*&order=id.asc'+owner);
    checkOwner();
    state.mapNodes=nodes;state.mapEdges=savedEdges;renderKnowledgeMap();
    flash('Knowledge map updated: '+savedEdges.length+' connections / 已更新 '+savedEdges.length+' 条关联');
  }finally{
    mapBuilding=false;if(button){button.disabled=false;button.textContent=originalText;}
  }
}
const mapTypeLabels={word:'Word / 单词',chunk:'Chunk / 组块',pattern:'Pattern / 句型',grammar:'Grammar / 语法',error:'Error / 错误',scenario:'Scenario / 场景',note:'Note / 笔记'};
const mapRelationLabels={builds_to:'Builds to / 组成组块',used_in:'Used in / 应用于',corrects:'Corrected by / 对应纠正',tested_by:'Retested in / 复测场景',related_to:'Related to / 相关'};
function renderKnowledgeMap(){
  const f=$('map-filter')?.value||'',query=norm($('map-search')?.value||'');
  const all=state.mapNodes,byId=new Map(all.map(n=>[n.id,n]));
  const allEdges=state.mapEdges.filter(e=>byId.has(e.from_node_id)&&byId.has(e.to_node_id));
  const counts=new Map();
  for(const e of allEdges){counts.set(e.from_node_id,(counts.get(e.from_node_id)||0)+1);counts.set(e.to_node_id,(counts.get(e.to_node_id)||0)+1);}
  const nodes=all.filter(n=>(!f||n.node_type===f)&&(!query||norm(n.label+' '+(n.meaning||'')).includes(query))).sort((a,b)=>(counts.get(b.id)||0)-(counts.get(a.id)||0)||String(a.label).localeCompare(String(b.label)));
  if(mapFocus&&!nodes.some(n=>n.id===mapFocus))mapFocus='';
  const visible=new Set(nodes.map(n=>n.id));
  // Incident edges cross categories; selecting Words must still show Word → Chunk.
  const edges=allEdges.filter(e=>mapFocus?(e.from_node_id===mapFocus||e.to_node_id===mapFocus):(visible.has(e.from_node_id)||visible.has(e.to_node_id)));
  $('knowledge-map-summary').innerHTML=statBlock(all.length,'Knowledge nodes / 知识节点','◈')+statBlock(allEdges.length,'Connections / 关联','↔')+statBlock(new Set(all.map(n=>n.node_type)).size,'Types / 类型','⌘');
  const focus=mapFocus?byId.get(mapFocus):null;
  const status=$('map-result-status');
  if(status)status.textContent=nodes.length>120?'Showing 120 of '+nodes.length+' nodes; search to find more. / 显示前 120 项，可搜索更多。':nodes.length+' matching nodes / '+nodes.length+' 个匹配节点';
  const clear=$('map-clear-focus');if(clear)clear.hidden=!focus;
  const detailTitle=$('map-detail-title');if(detailTitle)detailTitle.textContent=focus?'Connections for: '+focus.label+' / 当前知识点关联':'Connection details / 关联详情';
  $('knowledge-map-view').innerHTML=nodes.length?'<div class="knowledge-node-grid">'+nodes.slice(0,120).map(n=>'<button type="button" data-action="focus-map-node" data-id="'+html(n.id)+'" aria-pressed="'+(n.id===mapFocus)+'" class="knowledge-node" style="text-align:left;cursor:pointer;'+(n.id===mapFocus?'outline:2px solid #397b71;':'')+'"><span class="node-type">'+html(mapTypeLabels[n.node_type]||n.node_type)+'</span><strong>'+html(n.label)+'</strong><small>'+html(n.meaning||'')+'</small><small>'+String(counts.get(n.id)||0)+' connections / 关联</small></button>').join('')+'</div>':'<p class="muted">'+(all.length?'No matching nodes / 未找到匹配知识点':'Click Refresh map to build your knowledge map. / 点击更新关联图。')+'</p>';
  $('knowledge-map-details').innerHTML=edges.length?edges.slice(0,200).map(e=>'<div class="row-item"><strong>'+html(byId.get(e.from_node_id)?.label||'')+'</strong><span class="chip">'+html(mapRelationLabels[e.relation]||e.relation)+'</span><strong>'+html(byId.get(e.to_node_id)?.label||'')+'</strong></div>').join('')+(edges.length>200?'<p class="muted">Showing 200 of '+edges.length+' links. Select or search for a node to narrow the list. / 请搜索或选择知识点查看更多关联。</p>':''):empty('No links yet / 暂无关联');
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
 renderDashboard(model);renderLists();renderSmartReview(model);renderMistakes(model);renderProgress(model);renderGrammar(model);renderTracks(model);renderChunkLibrary();renderErrorIntelligence();renderRecall();renderKnowledgeMap();updateAuthState();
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
  // Preserve source verification metadata when the existing question identity is unchanged.
  if(old)for(let n=0;n<bank.length;n++){const q=bank[n],existing=(old.question_bank||[]).find(x=>x.prompt===q.prompt&&norm(x.correct_answer)===norm(q.correct_answer));if(existing)bank[n]={...existing,...q};}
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
const DAILY_TARGET = 15;
const DAILY_GRAMMAR_CAP = 3;
// Grammar micro-course: lesson text is visible before study; assessment is persisted only on explicit completion.
const GRAMMAR_CONFIRMED='grammar-confirmed'; // Legacy name: actual teaching evidence, not learner approval.
const GRAMMAR_TAUGHT='grammar-taught';
const GRAMMAR_COURSE_TAG='grammar-course';
const GRAMMAR_CATEGORY='System Grammar / 系统语法';
const TRACK_NAMES={parenting:'Parenting English / 亲子英语',applied:'Practical Grammar / 应用语法',system:'Grammar Course / 系统语法'};
const lessonQ=(prompt,correct_answer,alternatives=[],format='typed')=>({prompt,correct_answer,alternatives,format});
const COURSE=[
{id:'01-be',week:1,title:'Be verbs · am / is / are',zh:'基础句型：be 动词',goal:'描述人和物的状态。',rule:'I + am; he/she/it + is; you/we/they + are. 状态、身份或位置需要 be；一般动作动词不直接加 be。',examples:['Mummy is here. — 妈妈在这。','Your socks are wet. — 你的袜子湿了。','I am ready. — 我准备好了。'],drill:'看着 Nini 或身边的用品，说三个 “主语 + be + 状态” 的句子。',questions:[lessonQ('Week 1 · Your little socks ___ wet.（be 动词）','are'),lessonQ('Week 1 · I ___ ready to go outside.','am'),lessonQ('Week 1 · Mummy ___ right here.','is')]},
{id:'02-routine',week:1,title:'Present simple · routines',zh:'一般现在时：日常规律',goal:'描述每天都会发生的事情。',rule:'I/you/we/they + 动词原形；he/she/it + 动词第三人称单数。描述每日规律时使用一般现在时。',examples:['Nini wakes up at seven. — Nini 七点起床。','She drinks her milk in the morning. — 她早上喝奶。','We go outside every day. — 我们每天都去户外。'],drill:'用 she 和 we 各说一句真实晨间规律。',questions:[lessonQ('Every morning Nini ___ (wake) up early.','wakes'),lessonQ('We ___ (go) outside after breakfast every day.','go'),lessonQ('She ___ (drink) milk each morning.','drinks')]},
{id:'03-now',week:2,title:'Present continuous · happening now',zh:'现在进行时：正在发生',goal:'看到 Nini 正在做什么就能描述出来。',rule:'am/is/are + 动词-ing，用于眼下正在发生的动作。be 和 -ing 缺一不可。',examples:["You’re stacking the blocks. — 你在堆积木。","Mummy’s putting your shoes on. — 妈妈正在帮你穿鞋。","She’s holding a spoon. — 她正拿着勺子。"],drill:'观察一个正在发生的动作，然后用 You’re ... 描述。',questions:[lessonQ('Look! Nini is ___ (stack) the blocks.','stacking'),lessonQ('Right now, Mummy ___ putting your shoes on.','is'),lessonQ('You ___ holding a spoon at the moment.','are')]},
{id:'04-habit-now',week:2,title:'Habit or now?',zh:'一般现在时 vs 现在进行时',goal:'区分日常习惯和此刻动作。',rule:'every day/usually 常提示规律；right now/look 常提示当前动作。先确定时间含义，再选句型。',examples:['She usually plays with blocks. — 她通常玩积木。','She is playing with blocks now. — 她现在正在玩积木。','We read a book before bed. — 我们睡前读书。'],drill:'就玩耍或阅读各说一句规律和正在发生的动作。',questions:[lessonQ('She usually ___ (play) with blocks before lunch.','plays'),lessonQ('Look! She ___ (play) with a teddy right now.','is playing',["'s playing"]),lessonQ('Every evening we ___ (read) a book together.','read')]},
{id:'05-past',week:3,title:'Past simple · finished actions',zh:'一般过去时：已经结束的动作',goal:'描述刚才或昨天已经发生的事情。',rule:'过去已经结束的事：规则动词加 -ed；常见不规则动词要单独记，如 drop → dropped, fall → fell, go → went。',examples:['You dropped your teddy. — 你刚把泰迪熊掉了。','The block fell down. — 积木掉下来了。','We went outside yesterday. — 我们昨天出去了。'],drill:'回想上午三个已经发生的动作，用过去时说出来。',questions:[lessonQ('A moment ago, you ___ (drop) your teddy.','dropped'),lessonQ('The block ___ (fall) down yesterday.','fell'),lessonQ('Yesterday we ___ (go) outside after breakfast.','went')]},
{id:'06-past-q',week:3,title:'Past questions · did + verb',zh:'过去时提问与否定',goal:'自然询问刚才的事情。',rule:'Did + 主语 + 动词原形；didn’t + 动词原形。did 已经承担过去时间，后面的动词不再变过去式。',examples:['Did you sleep well? — 你睡得好吗？','Did you find your teddy? — 你找到泰迪熊了吗？',"You didn’t drop it. — 你没有把它掉下来。"],drill:'用 Did you ...? 问两个过去发生的事情。',questions:[lessonQ('Did you ___ (find) your little teddy?','find'),lessonQ('You didn’t ___ (drop) the spoon.','drop'),lessonQ('___ you sleep well last night?','Did')]},
{id:'07-perfect',week:4,title:'Present perfect · something just happened',zh:'现在完成时：刚刚完成的结果',goal:'看到 Nini 已经完成某事就能说出来。',rule:'have/has + 过去分词，突出到现在为止的结果。I/you/we/they have; she/he/it has；常用 finished, found, taken, put。',examples:["You’ve finished your milk. — 你喝完奶了。","She’s found her teddy. — 她找到泰迪熊了。","You’ve put your shoes on. — 你穿好鞋了。"],drill:'看 Nini 完成一项小动作，用 You have ... 说结果。',questions:[lessonQ('You have ___ (finish) your milk.','finished'),lessonQ('She has ___ (find) her teddy.','found'),lessonQ('You have ___ (put) your shoes on.','put')]},
{id:'08-past-perfect',week:4,title:'Past or present perfect?',zh:'一般过去时 vs 现在完成时',goal:'区分明确过去时间和现在的结果。',rule:'具体过去时间（yesterday, at seven）通常用一般过去时；强调目前完成的结果，可用现在完成时。',examples:['She drank her milk at seven. — 她七点喝了奶。',"She’s finished her milk now. — 她现在已经喝完奶了。",'You found it yesterday. — 你昨天找到了它。'],drill:'用 yesterday 说过去动作，再用 have/has 说当前结果。',questions:[lessonQ('At seven yesterday, she ___ (drink) her milk.','drank'),lessonQ('Look, Nini has ___ (finish) her milk already.','finished'),lessonQ('You ___ (find) it yesterday.','found')]},
{id:'09-present-q',week:5,title:'Do / does · everyday questions',zh:'一般现在时的提问和否定',goal:'询问喜好、习惯并表达否定。',rule:'Do + I/you/we/they；Does + he/she/it；do/does 后使用动词原形。don’t/doesn’t 作否定。',examples:['Do you like apples? — 你喜欢苹果吗？','Does Nini like this toy? — Nini 喜欢这个玩具吗？',"She doesn’t want more. — 她不想再要了。"],drill:'用 Do you ...? 和 Does she ...? 各说一个问题。',questions:[lessonQ('___ Nini like this toy?','Does'),lessonQ('She doesn’t ___ (want) more.','want'),lessonQ('___ you like this book?','Do')]},
{id:'10-question-words',week:5,title:'What / where / who · questions',zh:'常用疑问词和简短回答',goal:'表达寻找和询问，能用简短回答。',rule:'What 问事物或动作；where 问地点；who 问人物。使用与主语匹配的 be 或助动词。',examples:["Where’s your teddy? — 你的泰迪熊在哪里？","What are you holding? — 你拿着什么？","Who is at the door? — 谁在门口？"],drill:'围绕一个玩具，分别用 what 和 where 提问一次。',questions:[lessonQ('___ is your teddy?（询问地点）','Where'),lessonQ('___ are you holding?（询问拿的物品）','What'),lessonQ('___ is at the door?（询问人物）','Who')]},
{id:'11-requests',week:6,title:'Imperatives and gentle requests',zh:'祈使句与温和请求',goal:'自然地引导 Nini 的动作。',rule:'动词原形开头可表达指令；Please 更温和；Let’s + 原形表达一起做。Don’t + 原形表示不要做。',examples:["Hold Mummy’s hand, please. — 请牵着妈妈的手。","Let’s put the book away. — 我们把书收起来吧。","Don’t touch it, please. — 请不要碰它。"],drill:'把今天真实护理场景中的三条指令温和地说出来。',questions:[lessonQ('Let’s ___ (put) your book away.','put'),lessonQ('Don’t ___ (touch) the hot cup.','touch'),lessonQ('___ Mummy’s hand, please.（牵住）','Hold')]},
{id:'12-modals',week:6,title:'Can / shall · ability and suggestions',zh:'情态动词：能力、提议',goal:'鼓励 Nini 并提出一起做事的建议。',rule:'can + 动词原形，表达能力；Shall we ...? 在英式英语中常用于温和提议；情态动词后不用 to 或 -s。',examples:['You can do it! — 你能做到！','Can you reach the toy? — 你能够到玩具吗？','Shall we read a book? — 我们一起读书好吗？'],drill:'说一个鼓励短句，再用 Shall we ...? 提出建议。',questions:[lessonQ('You can ___ (do) it!','do'),lessonQ('Can you ___ (reach) the toy?','reach'),lessonQ('___ we read a book?（英式提议）','Shall')]},
{id:'13-nouns',week:7,title:'A / an / the and quantities',zh:'冠词、单复数与数量',goal:'正确描述宝宝身边的物品。',rule:'a/an + 单数可数名词（按发音选 a 或 an）；the 表示已知对象；some 可搭配复数可数或不可数名词。',examples:['Here is an apple. — 这里有一个苹果。','Pick up the spoon. — 把这个勺子捡起来。','There are some toys on the floor. — 地板上有一些玩具。'],drill:'看到三样物品，说 a/an、the 或 some 的自然句子。',questions:[lessonQ('Here is ___ apple.','an'),lessonQ('Pick up ___ spoon we just dropped.','the'),lessonQ('There are three ___ (toy) on the floor.','toys')]},
{id:'14-pronouns',week:7,title:'Pronouns and possession',zh:'人称代词与物主表达',goal:'清楚表达谁做动作、东西是谁的。',rule:'I/she/he/they 作主语；me/her/him/them 作宾语；my/your/her/his/their + 名词表示所属。',examples:['Mummy is holding you. — 妈妈正抱着你。','Give it to her. — 把它给她。','These are your shoes. — 这是你的鞋。'],drill:'在玩具或衣服场景里练习 her 和 your。',questions:[lessonQ('Give the teddy to ___ (she).','her'),lessonQ('___ (she) is holding the spoon.','She'),lessonQ('These are ___ shoes.（你的）','your')]},
{id:'15-place',week:8,title:'Place and movement · in / on / under / into',zh:'位置与动作的介词',goal:'准确说出物品在哪里、移动到哪里。',rule:'in 在里面；on 在表面；under 在下方；into 表示向里面移动。描述位置和路径时先想画面。',examples:['The teddy is in the basket. — 泰迪熊在篮子里。','The book is on the table. — 书在桌上。','Put the blocks into the box. — 把积木放进盒子。'],drill:'移动两个玩具，分别描述位置和移动方向。',questions:[lessonQ('The teddy is ___ the basket.（在里面）','in'),lessonQ('The book is ___ the table.（在表面）','on'),lessonQ('Put the blocks ___ the box.（移动到盒子里面）','into',["in"])]},
{id:'16-future',week:8,title:'Going to / if · next steps',zh:'将要做的事与简单条件句',goal:'自然说明下一步计划和简单条件。',rule:'be going to + 原形表示计划；If + 一般现在时，可搭配 will 或 can 表达简单结果，不在 if 从句中机械使用 will。',examples:["We’re going to read a book. — 我们准备读书。","If you’re tired, we can go home. — 如果你累了，我们可以回家。","I’m going to get your shoes. — 妈妈准备去拿你的鞋。"],drill:'围绕今天下一步安排说一个计划，再说一个 If 句子。',questions:[lessonQ('We are going to ___ (read) a book.','read'),lessonQ('If you ___ tired, we can go home.','are'),lessonQ('I am going to ___ (get) your shoes.','get')]}
];
function isSystemGrammar(item){return item.category===GRAMMAR_CATEGORY || (item.tags||[]).includes(GRAMMAR_COURSE_TAG);}
function isAppliedGrammar(item){return !isSystemGrammar(item)&&(/(?:\bgrammar\b|语法)/i.test(item.category||'') || (item.tags||[]).includes('grammar-applied'));}
function isPersonalItem(item){return (item.tags||[]).includes('Personal English Improvement') || (item.tags||[]).includes('personal-english-import-v1');}
function questionTrack(item,q){
  if(isSystemGrammar(item))return 'system';
  if(isAppliedGrammar(item))return 'applied';
  if(isPersonalItem(item) || /Speaking Scenarios/i.test(item.category||''))return 'personal';
  if(q?.study_track==='applied' || /语法|grammar|时态|tense|主谓一致|第三人称单数|动词原形|动词变化|现在进行时|一般现在时|一般过去时|现在完成时|句型结构|纠错/i.test(q?.prompt||''))return 'applied';
  return 'parenting';
}
function grammarConfirmed(item){const tags=item.tags||[];return tags.includes(GRAMMAR_CONFIRMED)||(!isSystemGrammar(item)&&isAppliedGrammar(item)&&tags.includes(GRAMMAR_TAUGHT));}
// Per-question source proof safely unlocks taught grammar in mixed legacy notes.
function unlockedQuestion(item,q){const track=questionTrack(item,q);if(track==='parenting')return true;if(track==='system')return grammarConfirmed(item);if(q?.study_status==='pending')return false;return q?.study_status==='taught'||grammarConfirmed(item);}
function courseRecord(lesson){return state.items.find(i=>(i.tags||[]).includes('grammar-lesson:'+lesson.id));}
function mondayStart(value=new Date()){const t=new Date(value);t.setHours(0,0,0,0);t.setDate(t.getDate()-(t.getDay()+6)%7);return t.getTime();}
function weeklyCourseCount(now=new Date()){const start=mondayStart(now);return COURSE.filter(l=>{const i=courseRecord(l);return i&&new Date(i.created_at).getTime()>=start&&new Date(i.created_at)<=now;}).length;}
function lessonContent(l){return '<div class="grammar-lesson-content"><h3>'+html(l.zh)+'</h3><p><strong>Goal / 目标：</strong>'+html(l.goal)+'</p><div class="grammar-rule">'+html(l.rule)+'</div><ul>'+l.examples.map(e=>'<li>'+html(e)+'</li>').join('')+'</ul><p><strong>Say it aloud / 口语练习：</strong>'+html(l.drill)+'</p></div>';}
function renderGrammar(model){
  const learned=COURSE.filter(courseRecord).length,weekCount=weeklyCourseCount(model.now),next=COURSE.find(l=>!courseRecord(l));
  const applied=new Map();
  for(const r of [...model.records,...model.lockedRecords].filter(r=>r.track==='applied')){
    if(!applied.has(r.item.id))applied.set(r.item.id,{item:r.item,locked:0,ready:0});
    const g=applied.get(r.item.id);r.locked?g.locked++:g.ready++;
  }
  const locked=[...applied.values()].filter(g=>g.locked).sort((a,b)=>a.item.title.localeCompare(b.item.title)),ready=[...applied.values()].filter(g=>!g.locked);
  $('grammar-overview').innerHTML='<div class="grammar-summary"><div><div class="small-label">YOUR GRAMMAR PATH / 语法学习路线</div><h2>'+learned+' / '+COURSE.length+' micro-lessons completed / 小课已学</h2><p class="muted small">建议每周2次，每次10–15分钟；学完才保存对应考题。</p><div class="bar"><i style="width:'+Math.round(learned/COURSE.length*100)+'%"></i></div></div><div class="grammar-week"><strong>'+weekCount+' / 2</strong><span>本周建议课程</span></div></div>'+
    (next?'<div class="grammar-next"><div><strong>Next / 下一课：'+html(next.zh)+'</strong><div class="muted small">Week '+next.week+' · '+html(next.title)+'</div></div><button class="button button-primary" data-action="open-grammar-lesson" data-id="'+html(next.id)+'">Study / 学习</button></div>':empty('All 16 lessons completed / 16节系统语法已学完'))+
    (weekCount>=2?'<p class="small muted">本周建议目标已完成；可以先复习，下一周再学新内容。</p>':'');
  const lessons=COURSE.map((l,i)=>{
    const rec=courseRecord(l),allowed=!!rec||next?.id===l.id;
    return '<details class="grammar-lesson" id="lesson-'+html(l.id)+'"><summary><span>'+html(l.zh)+' <small>'+html(l.title)+'</small></span><span class="chip '+(rec?'':allowed?'warn':'')+'">'+(rec?'已学 / Learned':allowed?'下一课 / Next':'待学 / Later')+'</span></summary>'+
      lessonContent(l)+
      (rec?'<button class="button button-outline" data-action="practice-grammar-item" data-id="'+html(rec.id)+'">Practice 3 questions / 专项练习</button>':
      '<button class="button button-primary" data-action="complete-grammar-lesson" data-id="'+html(l.id)+'" '+(!allowed?'disabled':'')+'>Finish lesson · 3 questions / 完成本课，解锁3题</button>')+'</details>';
  });
  $('grammar-course').innerHTML=Array.from({length:8},(_,i)=>'<div class="grammar-module"><h3>Week '+(i+1)+' <small>'+html(['基础句型与日常规律','描述正在发生的动作','过去发生的事情','已经完成的事情','日常提问与否定','温和指令与建议','名词与代词','地点、行动和下一步'][i])+'</small></h3>'+lessons.slice(i*2,i*2+2).join('')+'</div>').join('');
  const appliedRow=g=>'<details class="grammar-lesson"><summary><span>'+html(g.item.title)+'</span><span class="chip '+(g.locked?'warn':'')+'">'+(g.locked?(g.ready?g.ready+' 题已学 · ':'')+g.locked+' 题待核验':g.ready+' 题已学')+'</span></summary>'+row(g.item,false)+
    (g.ready?'<button class="button button-outline" data-action="practice-grammar-item" data-id="'+html(g.item.id)+'">Practise learned grammar / 练习已学语法（最多3题）</button>':'')+
     (g.locked?'<p class="small muted">等待课堂来源核验，暂不安排考试。若你选择在此独立自学整条旧笔记，可在学习后完成。</p><button class="button button-outline" data-action="complete-applied-self-study" data-id="'+html(g.item.id)+'">Finish optional self-study / 完成旧笔记自学</button>':'')+'</details>';
  $('applied-grammar').innerHTML='<p class="muted small">课堂实际讲过的语法会自动同步并立即进入题库，无需你确认。已学不等于已掌握，掌握由测试和间隔复习判断。无法核验授课来源的旧语法暂不计入每日任务。</p>'+
    '<div class="category-flex"><strong>Awaiting source verification / 旧语法待核验或自学</strong><span>'+locked.length+' 个主题</span></div>'+(locked.length?locked.map(appliedRow).join(''):empty('No pending grammar / 暂无待学语法'))+
    '<details class="study-preview"><summary>Already studied / 已学习 ('+ready.length+')</summary>'+(ready.length?ready.map(appliedRow).join(''):empty('暂无已解锁语法'))+'</details>';
}
async function stableLessonId(lessonId){
  const scope=(state.user?.id||'local')+':my-english-hub-grammar-v1:'+lessonId;
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(scope))).slice(0,16);
  digest[6]=digest[6]&15|80;digest[8]=digest[8]&63|128;
  const h=Array.from(digest,x=>x.toString(16).padStart(2,'0')).join('');
  return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);
}
async function completeGrammarLesson(id){
  const l=COURSE.find(x=>x.id===id);
  if(!l||state.busy||state.quiz?.saving||courseRecord(l)||COURSE.find(x=>!courseRecord(x))?.id!==id)return;
  state.busy=true;
  try{
    const now=new Date().toISOString(),record={id:await stableLessonId(id),kind:'note',title:l.zh+' / '+l.title,category:GRAMMAR_CATEGORY,content_en:l.title+'\n'+l.examples.map(x=>x.split(' — ')[0]).join('\n'),content_zh:l.goal+'\n'+l.rule+'\n'+l.examples.join('\n')+'\n口语练习：'+l.drill,examples:l.examples.join('\n'),mistakes:'',tags:['Mum & Nini','British English',GRAMMAR_COURSE_TAG,GRAMMAR_CONFIRMED,'grammar-lesson:'+id],question_bank:l.questions,mastery_status:'Learning',attempt_history:[],next_review_at:now,created_at:now,updated_at:now};
    if(CLOUD){
      const rows=await api('/rest/v1/learning_items?on_conflict=id',{method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=representation'},body:{...record,user_id:state.user.id}});
      if(rows?.length){state.items.unshift(rows[0]);}else{await loadCloud();if(!courseRecord(l))throw Error('Could not verify saved lesson. / 无法确认课程已保存');}
    }else{state.items.unshift(record);local.save();}
    render();flash('Lesson saved: 3 questions unlocked / 已保存，解锁3道题');
    const el=$('lesson-'+id);if(el)el.open=true;
  }catch(e){flash(errorMessage(e),'error');}finally{state.busy=false;}
}
async function completeAppliedSelfStudy(id){
  const item=state.items.find(i=>i.id===id);
  if(!item||state.busy||state.quiz?.saving)return;
  const questions=studyModel().lockedRecords.filter(r=>r.item.id===id&&r.track==='applied');
  if(!questions.length)return;
  state.busy=true;
  try{
    const tags=[...new Set([...(item.tags||[]),GRAMMAR_CONFIRMED,'grammar-self-studied'])],updated_at=new Date().toISOString();
    const question_bank=(item.question_bank||[]).map(q=>questions.some(r=>r.key===questionIdentity(item.id,q.prompt,q.correct_answer))?{...q,study_track:'applied',study_status:'taught'}:q);
    if(CLOUD){const rows=await api('/rest/v1/learning_items?id=eq.'+encodeURIComponent(item.id)+'&updated_at=eq.'+encodeURIComponent(item.updated_at),{method:'PATCH',headers:{Prefer:'return=representation'},body:{tags,question_bank,updated_at}});
      if(!rows?.length)throw Error('Record changed. Refresh cloud records and retry. / 已被更新，请刷新后重试。');Object.assign(item,rows[0]);
    }else{Object.assign(item,{tags,question_bank,updated_at});local.save();}
    render();flash('Grammar unlocked / 语法已解锁');
  }catch(e){flash(errorMessage(e),'error');}finally{state.busy=false;}
}
function practiceGrammarItem(id){const records=studyModel().records.filter(r=>r.item.id===id&&r.track!=='parenting');beginQuiz('practice',priorityQuestions(records).slice(0,3),'Grammar practice / 语法专项');}
function openGrammarLesson(id){view('grammar');const el=$('lesson-'+id);if(el){el.open=true;el.scrollIntoView({behavior:'smooth',block:'start'});}}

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
      if (!catalog.has(key)) catalog.set(key,{key,item,q,track:questionTrack(item,q),attempts:0,errors:0,correctCount:0,lastAt:null,lastAnswer:'',lastCorrect:null,streakDays:new Set(),lastWrongAt:null});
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
  const allRecords = [...catalog.values()];
  for (const r of allRecords) {
    const streak = r.streakDays.size;
    r.interval = r.lastCorrect ? REVIEW_INTERVALS[Math.min(streak,REVIEW_INTERVALS.length)-1] : 0;
    r.nextAt = !r.attempts ? null : r.lastCorrect ? reviewDate(r.lastAt,r.interval) : new Date(r.lastAt).getTime();
    r.wrong = r.lastCorrect === false;
    r.unseen = r.attempts === 0;
    r.due = !r.unseen && r.nextAt <= now.getTime();
    r.today = todayAnswered.has(r.key);
    r.locked = !unlockedQuestion(r.item,r.q) && r.attempts===0;
  }
  const records=allRecords.filter(r=>!r.locked),lockedRecords=allRecords.filter(r=>r.locked);
  return {records,lockedRecords,allRecords,todayAnswered,now,total:records.length,tested:records.filter(r=>!r.unseen).length,everCorrect:records.filter(r=>r.correctCount>0).length,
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
  const core=available.filter(r=>r.track==='parenting'||r.track==='personal');
  const speaking=available.filter(r=>r.track==='personal' && /Speaking Scenarios/i.test(r.item.category||''));
  const general=core.filter(r=>!(/Speaking Scenarios/i.test(r.item.category||'')));
  const grammar=available.filter(r=>(r.track==='applied'||r.track==='system') && (r.wrong||r.due||r.unseen));
  const grammarDone=model.records.filter(r=>(r.track==='applied'||r.track==='system')&&r.today).length;
  const tasks={wrong:[],due:[],new:[],grammar:[],scenario:[]};
  tasks.scenario=priorityQuestions(speaking).slice(0,1);
  const remaining=Math.max(0,DAILY_TARGET-model.todayAnswered.size-tasks.scenario.length);
  const grammarLimit=Math.min(remaining,Math.max(0,DAILY_GRAMMAR_CAP-grammarDone),grammar.length);
  tasks.grammar=priorityQuestions(grammar).slice(0,grammarLimit);
  const queues={wrong:sortedWrong(general),due:sortedDue(general),new:spreadNew(general.filter(r=>r.unseen))};
  let left=remaining-tasks.grammar.length;
  for(const [kind,quota] of [['wrong',4],['due',4],['new',4]]) {
    const take=Math.min(left,quota,queues[kind].length);
    tasks[kind].push(...queues[kind].splice(0,take));left-=take;
  }
  for(const kind of ['wrong','due','new']) {
    const take=Math.min(left,queues[kind].length);tasks[kind].push(...queues[kind].splice(0,take));left-=take;
  }
  return {tasks,remaining,questions:[...tasks.wrong,...tasks.due,...tasks.new,...tasks.grammar,...tasks.scenario]};
}
function selectStudyQuestions(model,source,category,count,track='all') {
  const rows=model.records.filter(r=>(track==='all'||r.track===track)&&(!category||r.item.category===category) &&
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
    ['new','First-time questions','首次测试','优先覆盖从未测试过的亲子英语题目'],
    ['grammar','Learned grammar','已学语法','仅已学并解锁，最多3道，计入每日目标'],
    ['scenario','Real-life speaking','真实场景表达','一个具体生活场景，用自己的话完成至少4句表达']
  ];
  const heading=done>=DAILY_TARGET?'Daily goal completed / 今日目标已完成':plan.questions.length?'Today’s study plan / 今日智能学习':'All caught up / 今日没有额外待学题目';
  $('daily-study').innerHTML='<div class="study-head"><div><div class="small-label">'+html(day(model.now))+'</div><h2>'+heading+'</h2><p>15 unique questions daily · 每日目标15道不同考题（已学语法最多3道）</p></div><div class="study-number">'+done+'<small> / '+DAILY_TARGET+'</small></div></div>'+
    '<div class="study-progress" role="progressbar" aria-label="Today’s study goal" aria-valuenow="'+percent+'" aria-valuemin="0" aria-valuemax="100"><i style="width:'+percent+'%"></i></div>'+
    '<div class="study-tasks">'+taskInfo.map(([key,en,zh,desc])=>'<div class="study-task"><div><h3>'+en+' <small>'+zh+'</small></h3><p>'+desc+'</p></div><strong>'+plan.tasks[key].length+'</strong><button class="button button-outline" data-action="daily-task" data-task="'+key+'" '+(!plan.tasks[key].length?'disabled':'')+'>Start / 开始</button></div>').join('')+'</div>'+
    '<div class="button-row"><button class="button button-primary" data-action="daily-start" '+(!plan.questions.length?'disabled':'')+'>Start today’s learning / 开始今日学习</button><button class="button button-outline" data-action="daily-exam" '+(!model.total?'disabled':'')+'>5-question exam / 5题考试</button></div>'+
    (model.unresolved?'<p class="small study-tip">还有 '+model.unresolved+' 道待纠正错题。当天答错的题可在错题本继续重做，不重复计入今日目标。 <button class="text-button" data-view="mistakes">Open mistakes / 错题本 →</button></p>':'')+
    '<div class="study-tip"><strong>45-minute speaking plan / 每日45分钟训练</strong><div class="study-time-grid">'+[['listening','10 min · Listening & chunks / 精听与语言组块'],['shadowing','5 min · Shadowing / 影子跟读'],['patterns','10 min · Sentence patterns / 句型自动化'],['output','15 min · Output & error review / 主动输出与错题复测'],['retelling','5 min · Independent retelling / 自主复述']].map(([id,label])=>{let done={};try{done=JSON.parse(localStorage.getItem('meh-daily-practice-'+today())||'{}')}catch{};return '<button type="button" class="study-time-button" data-action="open-timed-task" data-task="'+id+'">'+label+' <span>'+(done[id]?'✓ Completed / 已完成':'Start →')+'</span></button>'}).join('')+'</div><button class="text-button" data-view="grammar">Grammar path / 语法学习路线 →</button> · 语法只考实际学过的内容。</div><div id="timed-task-panel"></div>'+studyCardNotes(plan.questions);
}

const TIMED_TASKS={
 listening:{title:'Listening & Language Chunks / 精听与语言组块',minutes:10,instructions:'Choose 3–5 useful expressions. Listen to each one, notice which words naturally go together, then say what each chunk means in your own words.',steps:['Read each chunk once without translating word by word.','Listen to the British-English audio.','Notice the verb + noun / preposition combination.','Create one new sentence about your own day.'],examples:['get some fresh air','finish shopping','go to the till to pay','spend some time with someone','get some housework done']},
 shadowing:{title:'Shadowing / 影子跟读',minutes:5,instructions:'Listen to a short model sentence, then repeat it aloud. Focus on stress, rhythm, linking and clear sounds—not speed.',steps:['Listen once without speaking.','Listen again and repeat immediately after the model.','Record yourself if useful.','Repeat once more, matching natural stress and rhythm.'],examples:['I managed to finish my work before Nini woke up.','It was bitterly cold, so we decided to stay indoors.','I went to the till to pay for the shopping.']},
 patterns:{title:'Sentence Pattern Drills / 高频句型自动化',minutes:10,instructions:'Use one sentence frame to make five different true sentences. Change the person, time, action or situation. Do not memorise one fixed example.',steps:['Choose one pattern below.','Say five different sentences aloud.','Change the situation each time.','Try again without looking at the pattern.'],examples:['I managed to…','I didn’t…','I’ve just…','I ended up…','Instead of…, I…']},
 output:{title:'Speaking Output & Error Review / 主动输出与错误复测',minutes:15,instructions:'First retry one unresolved mistake. Then describe a real event from your day for 60–90 seconds. Focus on getting your message across clearly.',steps:['Correct one previous mistake without looking at the answer.','Describe what happened today in your own words.','Add when, where, who with and what happened next.','Check whether the old error appeared again.'],examples:['I didn’t sleep well last night.','I managed to finish…','I spent some time…','I ended up…']},
 retelling:{title:'Independent Retelling / 自主复述',minutes:5,instructions:'Choose one specific event from your day. Tell it in your own words without reading notes. Different correct wording is welcome.',steps:['Choose one event with a clear beginning and outcome.','Speak for 60 seconds without notes.','Include at least three connected details.','Notice one sentence you could make more natural next time.'],examples:['What happened?','When and where did it happen?','Who was involved?','What happened next?']}
};
function openTimedTask(id){
 const t=TIMED_TASKS[id];if(!t)return;
 const panel=$('timed-task-panel');if(!panel)return;
 panel.innerHTML='<article class="panel timed-task-panel"><div class="panel-heading"><div><div class="small-label">'+t.minutes+' MINUTES / '+t.minutes+' 分钟</div><h2>'+html(t.title)+'</h2></div><button class="icon-button" data-action="close-timed-task" aria-label="Close">×</button></div><p>'+html(t.instructions)+'</p><ol>'+t.steps.map(s=>'<li>'+html(s)+'</li>').join('')+'</ol><h3>Practice material / 练习素材</h3>'+t.examples.map((s,i)=>'<div class="timed-example"><span>'+html(s)+'</span><button class="tiny-button" data-action="speak-text" data-text="'+html(s)+'">Listen UK 🔊</button></div>').join('')+'<label class="timed-response">My practice notes / 我的练习记录<textarea id="timed-response-'+id+'" rows="3" placeholder="Write a sentence or note what you practised…"></textarea></label><div class="button-row"><button class="button button-primary" data-action="complete-timed-task" data-task="'+id+'">Mark this practice complete / 完成本项练习</button><button class="button button-outline" data-action="close-timed-task">Close / 关闭</button></div><p class="muted small">Completion is a practice checklist only; it does not automatically mark any English knowledge as mastered. / 完成记录不代表掌握语言知识。</p></article>';
 panel.scrollIntoView({behavior:'smooth',block:'start'});
}

function renderCoverage(model) {
  const pct=model.total?Math.round(model.tested/model.total*100):0;
  const groups=new Map();
  for(const r of model.records){const cat=r.item.category||'Other';if(!groups.has(cat))groups.set(cat,{total:0,tested:0,correct:0});
    const g=groups.get(cat);g.total++;if(!r.unseen)g.tested++;if(r.correctCount)g.correct++;}
  $('question-coverage').innerHTML='<div class="coverage-top"><div><div class="small-label">QUESTION COVERAGE / 题目覆盖率</div><div class="coverage-number">'+pct+'%</div><p class="muted small">'+model.tested+' / '+model.total+' 题已测试</p></div><div class="coverage-metrics">'+
    '<div><strong>'+model.unseen+'</strong><span>Untested / 未测试</span></div><div><strong>'+model.everCorrect+'</strong><span>Ever correct / 曾答对</span></div><div><strong>'+model.unresolved+'</strong><span>Unresolved / 待纠错</span></div><div><strong>'+model.due+'</strong><span>Review due / 到期复习</span></div></div></div>'+
    '<div class="bar"><i style="width:'+pct+'%"></i></div><p class="muted small">覆盖率仅统计已解锁考题，'+model.lockedRecords.length+' 道待学习语法题暂不计入；学习后才解锁。历史练习与考试均保留。</p>'+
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
  const track=sourceOverride?'all':$(mode==='exam'?'exam-track':'practice-track').value;
  const records=selectStudyQuestions(studyModel(),source,category,count,track);
  beginQuiz(mode,records,sourceOverride==='due'?'Spaced review / 间隔复习':'');
}
function beginQuiz(mode,records,label='') {
  if (state.quiz?.saving) { flash('Please wait for the current result to save / 请等待成绩保存','error'); return; }
  if (!records.length) { flash('No eligible questions for this scope. / 当前范围暂无可测试考题','error'); return; }
  if(state.quiz && state.quiz.stage!=='done' && !confirm('Replace your current session? / 放弃当前测试？'))return;
  const questions=records.map(r=>({id:uid(),item_id:r.item.id,explanation:[r.item.content_en,r.item.content_zh,r.item.examples,r.item.mistakes].filter(Boolean).join('\n'),
      ...r.q,format:r.q.format==='choice'?'choice':r.q.format==='scenario'?'scenario':r.q.format==='self'?'self':'typed',question_key:r.q.prompt}));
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
  const unlocked=model.records;
  const pick=(category,predicate=()=>true)=>sample(unlocked.filter(r=>r.item.category===category&&predicate(r.q)),1)[0];
  // A five-part performance check: transfer to a real situation, retrieve a chunk,
  // generate a sentence, repair a known error, and paraphrase the same meaning.
  const chosen=[
    pick('Speaking Scenarios / 情境口语',q=>q.format==='scenario'),
    pick('Language Chunks',q=>q.format==='self'),
    pick('Sentence Pattern Drills',q=>q.format==='self'),
    pick('Error Tracking',q=>q.format==='typed'),
    pick('Paraphrasing',q=>q.format==='self')
  ].filter(Boolean);
  if(chosen.length!==5){
    flash('The five skill areas are not all available yet. Please refresh your cloud records. / 五个专项题型尚未全部加载，请刷新云端数据。','error');
    return;
  }
  beginQuiz('exam',chosen,'5-part Speaking & Automaticity Check / 五项口语自动化能力测试');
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
  const selfQuestions = q.questions.filter(x => x.format === 'self' || x.format === 'scenario');
  const stageNote = q.stage === 'self-check' ? '<p class="muted small">Assess your own response against the task criteria. Different natural, correct answers are accepted; there is no fixed sentence to memorise. / 根据任务要求和评分标准自评，不需要与笔记或范文逐字一致。</p>' : '<p class="muted small">Use your own words. Focus on getting the message across naturally; do not copy your notes. / 用自己的话表达，重点是自然、准确地传达意思，不要照抄笔记。</p>';
  container.innerHTML = `<article class="panel"><div class="panel-heading"><h2>${html(q.label || (q.mode === 'exam' ? 'Exam' : 'Practice'))} · In progress</h2><span class="chip">${q.questions.length} questions / 题</span></div>${stageNote}` + q.questions.map((question, index) => {
    const answer = q.answers[question.id] || '';
    let controls = '';
    if (question.format === 'choice') controls = question.choices.map(choice => `<label class="option"><input type="radio" name="choice-${question.id}" value="${html(choice)}" ${choice === answer ? 'checked' : ''} ${q.stage !== 'taking' ? 'disabled' : ''} /> <span>${html(choice)}</span></label>`).join('');
    if (question.format === 'typed') controls = `<input id="answer-${question.id}" class="answer-input" placeholder="Type your answer…" value="${html(answer)}" ${q.stage !== 'taking' ? 'disabled' : ''} />`;
    if (question.format === 'self' || question.format === 'scenario') controls = `<textarea id="answer-${question.id}" rows="${question.format==='scenario'?7:3}" placeholder="${question.format==='scenario'?'Speak in your own words. Write your response here…':'Write your own answer here…'}" ${q.stage !== 'taking' ? 'disabled' : ''}>${html(answer)}</textarea>`;
    if(question.format==='scenario') controls='<div class="scenario-brief"><div><strong>SCENE / 场景</strong><p>'+nl(question.scenario||'')+'</p></div><div><strong>YOUR TASK / 你的任务</strong><p>'+nl(question.task||question.prompt)+'</p></div><div><strong>INCLUDE / 表达要点</strong><p>'+nl(question.requirements||'')+'</p></div><p class="muted small">Aim for at least '+(question.min_sentences||4)+' connected sentences. More than one answer can be correct. / 至少'+(question.min_sentences||4)+'句连贯表达，答案不唯一。</p></div>'+controls;
    if (q.stage === 'self-check') controls += (question.format === 'scenario' ? `<div class="answer-reference"><strong>Self-assessment rubric / 自评标准</strong><p>${nl(question.rubric||'')}</p><p class="small muted">Check this only if your response fulfils the task, is understandable and natural, and uses your own wording.</p></div>` : `<div class="answer-reference"><strong>Reference / 参考说明:</strong><br/>${nl(question.correct_answer)}${question.explanation ? `<br/><br/><span class="muted">${nl(question.explanation)}</span>` : ''}</div>`) + ((question.format === 'self'||question.format==='scenario') ? `<label class="option"><input type="checkbox" data-self-check="${question.id}" ${q.checked[question.id] ? 'checked' : ''} /> ${question.format==='scenario'?'My response meets the task and rubric / 我的表达完成了任务且符合评分标准':'I answered correctly / 我认为回答正确'}</label>` : `<p class="small ${isCorrect(question,answer) ? 'review-correct' : 'review-wrong'}">${isCorrect(question,answer) ? 'Correct / 正确' : 'Needs Review / 待复习'}</p>`);
    return `<div class="question"><div class="question-number">QUESTION ${index + 1} · ${question.format === 'scenario'?'REAL-LIFE SPEAKING':question.format === 'self' ? 'SELF-GRADED' : 'AUTO-GRADED'}</div><h3>${html(question.prompt)}</h3>${controls}</div>`;
  }).join('') + `<div class="quiz-footer"><span class="muted small">${selfQuestions.length} open-ended / 开放题</span><button class="button button-primary" data-action="${q.stage === 'taking' ? 'check-quiz' : 'submit-quiz'}">${q.stage === 'taking' ? 'Review answers →' : 'Submit & score →'}</button></div></article>`;
}
function checkQuiz() { if (!state.quiz) return; readQuizInputs(); state.quiz.stage = 'self-check'; renderQuiz(); }
async function finishQuiz() {
  const q = state.quiz; if (!q || q.stage !== 'self-check'||q.saving) return; q.saving=true;
  const submit=document.querySelector('[data-action="submit-quiz"]');if(submit)submit.disabled=true;
  document.querySelectorAll('[data-self-check]').forEach(input => { q.checked[input.dataset.selfCheck] = input.checked; });
  const answered = q.questions.map(question => ({ ...question, submitted: q.answers[question.id] || '', correct: (question.format === 'self'||question.format==='scenario') ? !!q.checked[question.id] && !!q.answers[question.id]?.trim() : isCorrect(question,q.answers[question.id]) }));
  const correct = answered.filter(x => x.correct).length, total = answered.length;
  const score = Math.round(100 * correct / total);
  const session = { id: q.id, mode: q.mode, score, correct, total, self_graded: answered.filter(a => a.format === 'self'||a.format==='scenario').length, answers: answered, created_at: new Date().toISOString() };
  const updated=[];
  const enabledKeys=new Set(studyModel().records.map(r=>r.key));
  const grouped=new Map();
  for(const answer of answered){if(!grouped.has(answer.item_id))grouped.set(answer.item_id,[]);grouped.get(answer.item_id).push(answer);}
  for(const [id,answers] of grouped){
    const item=state.items.find(x=>x.id===id);if(!item)continue;
    const rate=answers.filter(a=>a.correct).length/answers.length;
    const attempt={at:session.created_at,correct:rate>=.9,rate,format:answers.some(a=>a.format==='typed')?'typed':answers.some(a=>a.format==='scenario')?'scenario':answers.some(a=>a.format==='self')?'self':'choice',self_graded:answers.some(a=>a.format==='self'),covered:answers.filter(a=>a.correct).map(a=>a.question_key).filter(Boolean)};
    const history=[...(item.attempt_history||[]),attempt].slice(-70);
    const streak=[];for(let n=history.length-1;n>=0&&history[n].correct;n--)streak.push(history[n]);
    const days=new Set(streak.map(a=>day(a.at))).size,active=streak.some(a=>a.format!=='choice'),covered=new Set(streak.flatMap(a=>a.covered||[]));
    const fullCoverage=(item.question_bank||[]).filter(q=>enabledKeys.has(questionIdentity(item.id,q.prompt,q.correct_answer))).every(q=>covered.has(q.prompt));
    const mastery_status=!attempt.correct?'Needs Review':days>=2&&active&&fullCoverage?'Mastered':'Learning';
    const interval=attempt.correct?[1,1,3,7,14,30][Math.min(days,5)]:0;
    updated.push({id:item.id,expected_updated_at:item.updated_at,mastery_status,attempt_history:history,next_review_at:new Date(Date.now()+interval*86400000).toISOString(),updated_at:session.created_at});
  }
  try {
    await saveExam(session,updated);
    await savePathRetestResults(answered,session.created_at);
    for(const u of updated){const {expected_updated_at,...changes}=u;Object.assign(state.items.find(i=>i.id===u.id),changes);}
    if(!state.exams.some(e=>e.id===session.id))state.exams.unshift(session);
    if(!CLOUD)local.save();q.stage='done';q.result=session;render();renderQuizResults();void refreshErrorPatterns();flash('Results saved / 成绩已保存');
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
  const id=uid();mapping.set(old.id,id);return {id,kind:old.kind==='vocabulary'?'vocabulary':'note',title:String(old.title||'').slice(0,180),category:String(old.category||'Other').slice(0,60),content_en:String(old.content_en||''),content_zh:String(old.content_zh||''),ipa_uk:String(old.ipa_uk||''),ipa_us:String(old.ipa_us||''),variants:String(old.variants||''),collocations:String(old.collocations||''),part_of_speech:String(old.part_of_speech||''),examples:String(old.examples||''),mistakes:String(old.mistakes||''),tags:Array.isArray(old.tags)?old.tags.map(String).slice(0,40):[],question_bank:Array.isArray(old.question_bank)?old.question_bank.filter(q=>q&&typeof q.prompt==='string'&&typeof q.correct_answer==='string').map(q=>({prompt:q.prompt,correct_answer:q.correct_answer,format:q.format==='self'?'self':'typed',alternatives:Array.isArray(q.alternatives)?q.alternatives.map(String):[],...(q.study_track==='applied'?{study_track:'applied'}:{}),...(['taught','pending'].includes(q.study_status)?{study_status:q.study_status}:{})})):[],mastery_status:STATUS_LABELS[old.mastery_status]?old.mastery_status:'Learning',attempt_history:Array.isArray(old.attempt_history)?old.attempt_history.filter(a=>a&&typeof a.correct==='boolean'&&a.at&&!isNaN(new Date(a.at))).slice(-70):[],next_review_at:validDate(old.next_review_at),created_at:validDate(old.created_at),updated_at:now};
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
  if(action==='start-recall')ensureRecallCards().then(startRecall).catch(e=>flash(errorMessage(e),'error'));
  if(action==='reveal-recall'){recallRevealed=true;showRecallCard();}
  if(action==='check-recall-answer')checkRecallAnswer();
  if(action==='check-recall-sentence')checkRecallSentence();
  if(action==='rate-recall')rateRecall(el.dataset.rating).catch(e=>flash(errorMessage(e),'error'));
  if(action==='build-knowledge-map')buildKnowledgeMap().catch(e=>flash(errorMessage(e),'error'));
  if(action==='focus-map-node'){mapFocus=mapFocus===id?'':id;renderKnowledgeMap();if(mapFocus)$('map-connections-panel')?.scrollIntoView({behavior:'smooth',block:'nearest'});}
  if(action==='clear-map-focus'){mapFocus='';renderKnowledgeMap();}
  if(action==='new-chunk')openChunkEditor();
  if(action==='promote-chunk'){const item=state.items.find(x=>x.id===id);$('chunk-expression').value=el.dataset.chunk;$('chunk-meaning').value=item?.content_zh||'';$('chunk-usage').value='From: '+(item?.title||'');$('chunk-examples').value=item?.examples||'';$('chunk-track').value=item&&isPersonalItem(item)?'personal':'parenting';$('chunk-dialog').showModal();}
  if(action==='speak-chunk'){const x=state.chunks.find(x=>x.id===id);if(x&&'speechSynthesis'in window){const u=new SpeechSynthesisUtterance(x.chunk);u.lang='en-GB';speechSynthesis.speak(u);}}
  if(action==='delete-chunk'){if(confirm('Delete this chunk?'))api('/rest/v1/language_chunks?id=eq.'+encodeURIComponent(id),{method:'DELETE'}).then(()=>{state.chunks=state.chunks.filter(x=>x.id!==id);renderChunkLibrary();}).catch(e=>flash(errorMessage(e),'error'));}
  if(action==='refresh-errors')refreshErrorPatterns().catch(e=>flash(errorMessage(e),'error'));
  if(action==='start-error-path')startErrorPath(id);
  if(action==='adaptive-exam')adaptiveExam();
  if(action==='open-timed-task')openTimedTask(el.dataset.task);
  if(action==='close-timed-task'){$('timed-task-panel').innerHTML='';}
  if(action==='speak-text'){const text=el.dataset.text;if('speechSynthesis' in window){const u=new SpeechSynthesisUtterance(text);u.lang='en-GB';const v=speechSynthesis.getVoices().find(v=>v.lang==='en-GB');if(v)u.voice=v;speechSynthesis.cancel();speechSynthesis.speak(u);}else flash('Browser speech unavailable');}
  if(action==='complete-timed-task'){const id=el.dataset.task;const key='meh-daily-practice-'+today();let data={};try{data=JSON.parse(localStorage.getItem(key)||'{}');}catch{}data[id]={completed:true,at:new Date().toISOString(),notes:$('timed-response-'+id)?.value||''};localStorage.setItem(key,JSON.stringify(data));flash('Practice marked complete / 已记录练习完成');render();}
  if(action==='speak'){const i=state.items.find(x=>x.id===id);if(i&&'speechSynthesis' in window){const u=new SpeechSynthesisUtterance(i.title);u.lang='en-GB';const voice=speechSynthesis.getVoices().find(v=>v.lang==='en-GB');if(voice)u.voice=voice;speechSynthesis.cancel();speechSynthesis.speak(u);}else flash('Browser speech unavailable');}
  if (action === 'new-note') openEditor('note');
  if (action === 'new-word') openEditor('vocabulary');
  if (action === 'edit-item') { const item = state.items.find(x => x.id === id); if (item) openEditor(item.kind, item); }
  if (action === 'delete-item') void removeItem(id);
  if (action === 'open-track') { if(el.dataset.track==='parenting'||el.dataset.track==='personal'){$('notes-track').value=el.dataset.track;$('notes-category').value='';$('notes-search').value='';view('notebook');}else{view('grammar');if(el.dataset.track==='applied')$('applied-grammar').scrollIntoView({behavior:'smooth',block:'start'});} }
  if (action === 'open-grammar-lesson') openGrammarLesson(id);
  if (action === 'complete-grammar-lesson') void completeGrammarLesson(id);
  if (action === 'complete-applied-self-study') void completeAppliedSelfStudy(id);
  if (action === 'practice-grammar-item') practiceGrammarItem(id);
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
$('chunk-form').addEventListener('submit',e=>{e.preventDefault();saveChunk();});$('map-filter').addEventListener('change',()=>{mapFocus='';renderKnowledgeMap();});$('map-search')?.addEventListener('input',()=>{mapFocus='';renderKnowledgeMap();});$('chunk-close').addEventListener('click',()=>$('chunk-dialog').close());$('chunk-cancel').addEventListener('click',()=>$('chunk-dialog').close());$('chunk-search').addEventListener('input',renderChunkLibrary);$('chunk-filter').addEventListener('change',renderChunkLibrary);
$('notes-search').addEventListener('input', renderLists); $('notes-category').addEventListener('change', renderLists); $('notes-track').addEventListener('change',renderLists); $('words-search').addEventListener('input', renderLists);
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
  $('exam-session').innerHTML='';$('practice-session').innerHTML='';$('history-detail').innerHTML='';setSession(null); state.user = null; state.items = []; state.exams = []; state.quiz = null; state.mapNodes=[];state.mapEdges=[];mapFocus=''; updateAuthState(); render(); flash('Signed out / 已退出');
});
// Read new cloud lessons automatically while idle, without interrupting a quiz or editor.
let idleSyncRunning=false;
const canIdleSync=()=>CLOUD&&state.user&&state.session&&!state.busy&&!document.hidden&&!document.querySelector('dialog[open]')&&(!state.quiz||state.quiz.stage==='done')&&!state.quiz?.saving;
const snapshotStamp=()=>JSON.stringify([state.items.map(i=>[i.id,i.updated_at]),state.exams.map(e=>e.id)]);
async function refreshSyncedLearning(){
  if(idleSyncRunning||!canIdleSync())return;
  idleSyncRunning=true;const owner=state.user.id,stamp=snapshotStamp();
  try{
    const [items,exams]=await Promise.all([paged('/rest/v1/learning_items?select=*&order=created_at.desc,id.asc'),paged('/rest/v1/exam_sessions?select=*&order=created_at.desc,id.asc')]);
    if(!canIdleSync()||state.user.id!==owner||snapshotStamp()!==stamp)return;
    const fresh=JSON.stringify([items.map(i=>[i.id,i.updated_at]),exams.map(e=>e.id)]);
    if(fresh!==stamp){state.items=items;state.exams=exams;render();}
    $('mode-badge').textContent='Cloud synced';
  }catch(e){if(state.user?.id===owner)$('mode-badge').textContent='Cloud · refresh pending';}
  finally{idleSyncRunning=false;}
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden){if(CLOUD)void refreshSyncedLearning();else render();}});
window.addEventListener('focus',()=>void refreshSyncedLearning());
if(CLOUD)setInterval(()=>void refreshSyncedLearning(),60000);
init().catch(e => flash('Could not initialise app: ' + errorMessage(e), 'error'));


