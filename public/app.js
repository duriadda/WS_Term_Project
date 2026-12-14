// 학과 장비 대여 — 화면 로직 (프레임워크 없이 DOM API만 사용)
// 화면은 상황을 안내하고 버튼을 상태에 맞게 보여줄 뿐이며, 규칙의 최종 판단은 항상 서버가 합니다.
'use strict';

const $ = sel => document.querySelector(sel);
const LABELS = { REQUESTED: '승인 대기', APPROVED: '승인됨', RENTED: '대여 중', RETURNED: '반납 완료', CANCELLED: '취소됨', REJECTED: '거절됨' };
const EQUIPMENT_LABELS = { AVAILABLE: '대여 가능', RENTED: '대여 중', INACTIVE: '사용 중지' };
const ACTION_LABELS = { REQUEST: '신청', APPROVE: '승인', REJECT: '거절', CANCEL: '취소', CHECKOUT: '수령 확인', RETURN: '반납 처리' };

const state = {
  token: sessionStorage.getItem('token') || '',
  user: JSON.parse(sessionStorage.getItem('user') || 'null'),
  today: '',
  tab: null,
  authMode: 'login',
  filter: 'REQUESTED',
  equipment: [], schedules: {}, rentals: [],
  openForms: new Set(), openHistory: new Map()
};

// ---------- 공통 도구 ----------

/** 안전한 요소 생성기: 텍스트는 항상 textContent로 넣어 HTML 주입을 막습니다. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

function notice(message, type = 'ok') {
  const el = $('#notice');
  el.textContent = message;
  el.className = 'notice' + (type === 'ok' ? '' : ' ' + type);
  el.hidden = !message;
  if (message) el.scrollIntoView({ block: 'nearest' });
}

class ApiError extends Error {
  constructor(status, data) { super(data?.message || `요청이 실패했습니다 (HTTP ${status}).`); this.status = status; this.code = data?.code; }
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    // 상대경로 'api/...' → 하위 경로에 배포해도 같은 서버의 API를 호출합니다.
    res = await fetch('api/' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, { message: '서버 응답을 받지 못했습니다. 처리되었을 수 있으니 "최신 상태 불러오기"로 먼저 확인하세요.' });
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (res.status === 401 && state.token) { setSession(null); render(); }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

function setSession(login) {
  state.token = login?.accessToken || '';
  state.user = login?.user || null;
  state.tab = null;
  state.openForms.clear(); state.openHistory.clear();
  if (login) { sessionStorage.setItem('token', state.token); sessionStorage.setItem('user', JSON.stringify(state.user)); }
  else { sessionStorage.removeItem('token'); sessionStorage.removeItem('user'); }
}

/** 버튼 작업 실행: 중복 클릭 방지 → 요청 → 결과 안내 → 서버의 최신 상태로 다시 그리기 */
async function run(button, work, success) {
  if (button) button.disabled = true;
  try {
    const result = await work();
    notice(typeof success === 'function' ? success(result) : success);
  } catch (e) {
    notice(e.message, 'error');
  } finally {
    await load().catch(e => notice(e.message, 'error'));
    render();
  }
}

/** 한 번 누르면 확인 상태가 되고, 3초 안에 다시 눌러야 실행되는 위험 작업 버튼 */
function confirmButton(label, confirmLabel, onConfirm) {
  let timer;
  const btn = h('button', { class: 'danger small', type: 'button' }, label);
  btn.addEventListener('click', () => {
    if (!btn.classList.contains('armed')) {
      btn.classList.add('armed'); btn.textContent = confirmLabel;
      timer = setTimeout(() => { btn.classList.remove('armed'); btn.textContent = label; }, 3000);
      return;
    }
    clearTimeout(timer);
    onConfirm(btn);
  });
  return btn;
}

const badge = (status, labels = LABELS, prefix = 's') => h('span', { class: `badge ${prefix}-${status}` }, labels[status] || status);
const period = r => `${r.startDate} ~ ${r.endDate}`;
const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

// ---------- 데이터 불러오기 ----------

async function load() {
  const [health, equipment] = await Promise.all([api('health'), api('equipment')]);
  state.today = health.today;
  state.equipment = equipment;
  const schedules = await Promise.all(equipment.map(e => api(`equipment/${e.id}/schedule`)));
  state.schedules = Object.fromEntries(equipment.map((e, i) => [e.id, schedules[i]]));
  state.rentals = !state.user ? [] : await api(state.user.role === 'MANAGER' ? 'rentals' : 'rentals/mine');
  // 열려 있던 이력은 최신 내용으로 다시 불러옵니다.
  for (const id of state.openHistory.keys()) state.openHistory.set(id, await api(`rentals/${id}/history`));
}

// ---------- 화면 그리기 ----------

const TABS = {
  guest: [['equipment', '장비 목록']],
  STUDENT: [['equipment', '장비 목록·신청'], ['mine', '내 대여']],
  MANAGER: [['manage', '대여 관리'], ['inventory', '장비 관리']]
};

function render() {
  const tabs = TABS[state.user?.role || 'guest'];
  if (!tabs.some(([key]) => key === state.tab)) state.tab = tabs[0][0];
  $('#tabs').replaceChildren(...tabs.map(([key, label]) =>
    h('button', { type: 'button', 'aria-current': state.tab === key ? 'page' : null, onclick: () => { state.tab = key; notice(''); render(); } }, label)));
  $('#identity').textContent = state.user ? `${state.user.name} · ${state.user.role === 'MANAGER' ? '장비 담당자' : '학생'}` : '로그인 전';
  $('#logout').hidden = !state.user;
  renderAuth();
  const views = { equipment: viewEquipment, mine: viewMine, manage: viewManage, inventory: viewInventory };
  $('#view').replaceChildren(views[state.tab]());
}

function renderAuth() {
  const box = $('#auth');
  box.hidden = !!state.user;
  if (state.user) return box.replaceChildren();
  const isLogin = state.authMode === 'login';
  const form = h('form', { onsubmit: submitAuth },
    h('div', { class: 'switch' },
      h('button', { type: 'button', class: isLogin ? '' : 'ghost', onclick: () => { state.authMode = 'login'; renderAuth(); } }, '로그인'),
      h('button', { type: 'button', class: isLogin ? 'ghost' : '', onclick: () => { state.authMode = 'signup'; renderAuth(); } }, '회원가입')),
    h('label', {}, '아이디', h('input', { name: 'username', required: true, autocomplete: 'username', placeholder: isLogin ? '' : '영문 소문자·숫자·_ 4~20자' })),
    !isLogin && h('label', {}, '이름', h('input', { name: 'name', required: true, maxLength: 20 })),
    h('label', {}, '비밀번호', h('input', { name: 'password', type: 'password', required: true, autocomplete: isLogin ? 'current-password' : 'new-password' }),
      !isLogin && h('span', { class: 'hint' }, '8자 이상, 영문과 숫자를 모두 포함')),
    h('button', { type: 'submit' }, isLogin ? '로그인' : '가입하고 로그인'));
  box.replaceChildren(
    h('div', { class: 'intro' },
      h('p', { class: 'eyebrow' }, '컴퓨터인공지능학부 장비실'),
      h('h1', {}, '필요한 장비를 미리 예약하세요'),
      h('p', {}, '학생은 장비 대여를 신청하고, 장비 담당자가 승인·수령·반납을 처리합니다.'),
      h('ul', { class: 'rules' },
        h('li', {}, '대여 기간은 최대 7일, 시작일은 오늘부터 30일 이내'),
        h('li', {}, '진행 중인 신청은 1인 3건까지'),
        h('li', {}, '반납 기한이 지난 장비가 있으면 새로 신청할 수 없습니다'))),
    form);
}

async function submitAuth(e) {
  e.preventDefault();
  const fd = new FormData(e.currentTarget);
  const btn = e.submitter; btn.disabled = true;
  try {
    const username = fd.get('username').trim(), password = fd.get('password');
    if (state.authMode === 'signup') await api('auth/signup', { method: 'POST', body: { username, password, name: fd.get('name') } });
    const login = await api('auth/login', { method: 'POST', body: { username, password } });
    setSession(login);
    notice(`${login.user.name}님, 환영합니다.`);
    await load();
    render();
  } catch (err) {
    notice(err.message, 'error');
    btn.disabled = false;
  }
}

// ----- 장비 목록 (비로그인·학생) -----

function viewEquipment() {
  const student = state.user?.role === 'STUDENT';
  const overdue = state.rentals.filter(r => r.overdue);
  return h('div', {},
    h('div', { class: 'section-head' },
      h('div', {}, h('h2', {}, '장비 목록'), h('p', {}, student ? '장비를 선택해 대여 기간과 사용 목적을 입력하세요. 이미 예약된 기간은 피해서 신청합니다.' : '로그인하면 대여를 신청할 수 있습니다.'))),
    overdue.length > 0 && h('p', { class: 'notice error' }, `반납 기한이 지난 장비(${overdue.map(r => r.equipmentName).join(', ')})가 있어 새 신청이 제한됩니다.`),
    state.equipment.length ? h('div', { class: 'grid' }, state.equipment.map(e => equipmentCard(e, student))) : h('p', { class: 'empty' }, '등록된 장비가 없습니다.'));
}

function equipmentCard(e, student) {
  const busy = state.schedules[e.id] || [];
  const key = 'apply-' + e.id;
  const open = state.openForms.has(key);
  return h('article', { class: 'card' + (e.status === 'INACTIVE' ? ' inactive' : '') },
    h('div', { class: 'row' }, h('h3', {}, e.name), badge(e.status, EQUIPMENT_LABELS, 'e')),
    h('p', { class: 'meta' }, `${e.category} · ${e.serialNo}`),
    e.description && h('p', {}, e.description),
    h('div', { class: 'schedule' }, h('strong', {}, '예약된 기간'),
      busy.length ? busy.map(s => h('div', {}, `${period(s)} (${LABELS[s.status]})`)) : '없음'),
    student && e.status !== 'INACTIVE' && h('div', { class: 'actions' },
      h('button', { type: 'button', class: open ? 'ghost small' : 'small', onclick: () => { open ? state.openForms.delete(key) : state.openForms.add(key); render(); } }, open ? '닫기' : '대여 신청')),
    student && open && applyForm(e));
}

function applyForm(e) {
  const max = addDays(state.today, 30);
  return h('form', { class: 'inline-form', onsubmit: ev => {
    ev.preventDefault();
    const fd = new FormData(ev.currentTarget);
    const body = { equipmentId: e.id, startDate: fd.get('startDate'), endDate: fd.get('endDate'), purpose: fd.get('purpose') };
    run(ev.submitter, () => api('rentals', { method: 'POST', body }), r => { state.openForms.delete('apply-' + e.id); state.tab = 'mine'; return `신청 #${r.id}을 접수했습니다. 담당자의 승인을 기다려 주세요.`; });
  } },
    h('div', { class: 'form-grid' },
      h('label', {}, '시작일', h('input', { type: 'date', name: 'startDate', required: true, min: state.today, max, value: state.today })),
      h('label', {}, '반납 예정일', h('input', { type: 'date', name: 'endDate', required: true, min: state.today, max: addDays(max, 6), value: addDays(state.today, 1) })),
      h('label', { class: 'full' }, '사용 목적', h('textarea', { name: 'purpose', required: true, minLength: 2, maxLength: 200, placeholder: '예: 졸업작품 인터뷰 촬영' }))),
    h('div', { class: 'actions' }, h('button', { type: 'submit' }, '신청하기'), h('span', { class: 'hint' }, '최대 7일 · 시작일과 반납일 포함')));
}

// ----- 내 대여 (학생) -----

function viewMine() {
  return h('div', {},
    h('div', { class: 'section-head' }, h('div', {}, h('h2', {}, '내 대여'), h('p', {}, '승인 대기 중이거나, 승인되었지만 시작일 전인 신청은 취소할 수 있습니다.'))),
    state.rentals.length ? h('div', { class: 'grid' }, state.rentals.map(rentalCard)) : h('p', { class: 'empty' }, '아직 신청한 내역이 없습니다.'));
}

// ----- 대여 관리 (담당자) -----

const FILTERS = [
  ['REQUESTED', '승인 대기', r => r.status === 'REQUESTED'],
  ['APPROVED', '승인됨', r => r.status === 'APPROVED'],
  ['RENTED', '대여 중', r => r.status === 'RENTED'],
  ['OVERDUE', '연체', r => r.overdue],
  ['DONE', '종료', r => ['RETURNED', 'CANCELLED', 'REJECTED'].includes(r.status)],
  ['ALL', '전체', () => true]
];

function viewManage() {
  const [, , match] = FILTERS.find(([key]) => key === state.filter);
  const list = state.rentals.filter(match);
  return h('div', {},
    h('div', { class: 'section-head' }, h('div', {}, h('h2', {}, '대여 관리'), h('p', {}, `오늘 ${state.today} 기준 · 기간이 겹치는 신청은 하나만 승인됩니다.`))),
    h('div', { class: 'filters' }, FILTERS.map(([key, label, fn]) =>
      h('button', { type: 'button', class: 'small', 'aria-pressed': String(state.filter === key), onclick: () => { state.filter = key; render(); } }, `${label} ${state.rentals.filter(fn).length}`))),
    list.length ? h('div', { class: 'grid' }, list.map(rentalCard)) : h('p', { class: 'empty' }, '해당하는 신청이 없습니다.'));
}

// ----- 대여 카드 (학생·담당자 공통) -----

function rentalCard(r) {
  const manager = state.user.role === 'MANAGER';
  const act = (path, label, cls, msg) => h('button', { type: 'button', class: cls + ' small', onclick: ev => run(ev.currentTarget, () => api(`rentals/${r.id}/${path}`, { method: 'POST', body: {} }), msg) }, label);
  const actions = [];
  if (manager && r.status === 'REQUESTED') {
    actions.push(act('approve', '승인', '', `신청 #${r.id}을 승인했습니다.`));
    actions.push(h('button', { type: 'button', class: 'danger small', onclick: () => { toggle('reject-' + r.id); } }, '거절'));
  }
  if (manager && r.status === 'APPROVED') {
    const ready = r.startDate <= state.today && state.today <= r.endDate;
    actions.push(act('checkout', '수령 확인', 'success', `신청 #${r.id}의 장비 수령을 확인했습니다.`));
    if (!ready) actions.push(h('span', { class: 'hint' }, r.startDate > state.today ? `시작일(${r.startDate})부터 수령 가능` : '대여 기간이 지났습니다'));
  }
  if (manager && r.status === 'RENTED') actions.push(act('return', '반납 처리', 'success', res => res.lateDays ? `반납 처리했습니다. (연체 ${res.lateDays}일 기록)` : '반납 처리했습니다.'));
  if (!manager && (r.status === 'REQUESTED' || (r.status === 'APPROVED' && state.today < r.startDate)))
    actions.push(confirmButton('신청 취소', '한 번 더 누르면 취소', btn => run(btn, () => api(`rentals/${r.id}/cancel`, { method: 'POST', body: {} }), `신청 #${r.id}을 취소했습니다.`)));
  const historyOpen = state.openHistory.has(r.id);
  actions.push(h('button', { type: 'button', class: 'ghost small', onclick: () => toggleHistory(r.id) }, historyOpen ? '이력 닫기' : '변경 이력'));

  return h('article', { class: 'card' },
    h('div', { class: 'row' }, h('h3', {}, `#${r.id} ${r.equipmentName}`), h('span', { class: 'actions' }, badge(r.status), r.overdue && badge('OVERDUE', { OVERDUE: `연체 ${r.lateDays}일` }))),
    h('p', { class: 'meta' }, `${period(r)}${manager ? ` · ${r.userName} (${r.username})` : ''}`),
    h('p', {}, r.purpose),
    h('div', { class: 'actions' }, actions),
    state.openForms.has('reject-' + r.id) && rejectForm(r),
    historyOpen && historyList(state.openHistory.get(r.id)));
}

function rejectForm(r) {
  return h('form', { class: 'inline-form', onsubmit: ev => {
    ev.preventDefault();
    const reason = new FormData(ev.currentTarget).get('reason');
    run(ev.submitter, () => api(`rentals/${r.id}/reject`, { method: 'POST', body: { reason } }), () => { state.openForms.delete('reject-' + r.id); return `신청 #${r.id}을 거절했습니다.`; });
  } },
    h('label', {}, '거절 사유 (신청자에게 이력으로 표시됩니다)', h('input', { name: 'reason', required: true, minLength: 2, maxLength: 200, placeholder: '예: 해당 기간 학과 행사 사용 예정' })),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'danger small' }, '거절 확정')));
}

function historyList(rows = []) {
  return h('div', { class: 'history' }, rows.map(x =>
    h('div', {}, `${new Date(x.createdAt).toLocaleString('ko-KR')} · ${ACTION_LABELS[x.action]} · ${x.fromStatus ? LABELS[x.fromStatus] + ' → ' : ''}${LABELS[x.toStatus]} · ${x.actorName}${x.reason ? ` · 사유: ${x.reason}` : ''}`)));
}

function toggle(key) { state.openForms.has(key) ? state.openForms.delete(key) : state.openForms.add(key); render(); }

async function toggleHistory(id) {
  if (state.openHistory.has(id)) { state.openHistory.delete(id); return render(); }
  try { state.openHistory.set(id, await api(`rentals/${id}/history`)); } catch (e) { notice(e.message, 'error'); }
  render();
}

// ----- 장비 관리 (담당자) -----

function viewInventory() {
  const adding = state.openForms.has('add-equipment');
  return h('div', {},
    h('div', { class: 'section-head' },
      h('div', {}, h('h2', {}, '장비 관리'), h('p', {}, '대여 기록이 있는 장비는 이력 보존을 위해 삭제 대신 사용 중지합니다.')),
      h('button', { type: 'button', class: adding ? 'ghost' : '', onclick: () => toggle('add-equipment') }, adding ? '닫기' : '장비 등록')),
    adding && h('div', { class: 'card', style: 'margin-bottom:14px' }, equipmentForm(null)),
    h('div', { class: 'grid' }, state.equipment.map(inventoryCard)));
}

function inventoryCard(e) {
  const editing = state.openForms.has('edit-' + e.id);
  const post = (path, msg) => ev => run(ev.currentTarget, () => api(`equipment/${e.id}/${path}`, { method: 'POST', body: {} }), msg);
  const busy = state.schedules[e.id] || [];
  return h('article', { class: 'card' + (e.status === 'INACTIVE' ? ' inactive' : '') },
    h('div', { class: 'row' }, h('h3', {}, e.name), badge(e.status, EQUIPMENT_LABELS, 'e')),
    h('p', { class: 'meta' }, `${e.category} · ${e.serialNo}`),
    e.description && h('p', {}, e.description),
    h('p', { class: 'meta' }, busy.length ? `예약: ${busy.map(period).join(', ')}` : '예약 없음'),
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'ghost small', onclick: () => toggle('edit-' + e.id) }, editing ? '수정 닫기' : '정보 수정'),
      e.status === 'INACTIVE'
        ? h('button', { type: 'button', class: 'small', onclick: post('activate', `${e.name}을(를) 다시 사용할 수 있게 했습니다.`) }, '다시 사용')
        : confirmButton('사용 중지', '대기 신청 자동 거절 · 확인', btn => run(btn, () => api(`equipment/${e.id}/deactivate`, { method: 'POST', body: {} }),
          r => `${e.name}을(를) 사용 중지했습니다.${r.autoRejected.length ? ` 대기 중 신청 ${r.autoRejected.length}건을 자동 거절했습니다.` : ''}`)),
      confirmButton('삭제', '한 번 더 누르면 삭제', btn => run(btn, () => api(`equipment/${e.id}`, { method: 'DELETE' }), `${e.name}을(를) 삭제했습니다.`))),
    editing && equipmentForm(e));
}

function equipmentForm(e) {
  return h('form', { class: 'inline-form', onsubmit: ev => {
    ev.preventDefault();
    const fd = new FormData(ev.currentTarget);
    const body = { name: fd.get('name'), category: fd.get('category'), serialNo: fd.get('serialNo'), description: fd.get('description') };
    run(ev.submitter, () => api(e ? `equipment/${e.id}` : 'equipment', { method: e ? 'PATCH' : 'POST', body }),
      r => { state.openForms.delete(e ? 'edit-' + e.id : 'add-equipment'); return e ? `${r.name} 정보를 수정했습니다.` : `${r.name}을(를) 등록했습니다.`; });
  } },
    h('div', { class: 'form-grid' },
      h('label', {}, '장비 이름', h('input', { name: 'name', required: true, maxLength: 60, value: e?.name || '' })),
      h('label', {}, '분류', h('input', { name: 'category', required: true, maxLength: 30, value: e?.category || '' })),
      h('label', {}, '자산 번호', h('input', { name: 'serialNo', required: true, maxLength: 30, value: e?.serialNo || '', placeholder: '예: CAM-002' })),
      h('label', {}, '설명', h('input', { name: 'description', maxLength: 300, value: e?.description || '' }))),
    h('div', { class: 'actions' }, h('button', { type: 'submit' }, e ? '수정 저장' : '등록')));
}

// ---------- 시작 ----------

$('#logout').addEventListener('click', () => { setSession(null); notice('로그아웃했습니다.', 'info'); load().then(render); });
$('#refresh').addEventListener('click', () => load().then(() => { render(); notice('최신 상태를 불러왔습니다.', 'info'); }).catch(e => notice(e.message, 'error')));
load().then(render).catch(e => { notice(e.message, 'error'); render(); });
