import {localRecord, readPackage, unlock, saveRevision} from './vault.js';
import {compileProfile} from './profile.js';

const el = id => document.getElementById(id);
const dialog = el('account'), brand = el('brand');
const password = el('password'), input = el('packageFile'), remember = el('remember');
let saved, busy = false, storageError = false, generation = 0;
let session = null;
const temporary = typeof __SHIYE_WORKER__ === 'string';
let channel, refreshAccount;
if (!temporary) {
  try { channel = new BroadcastChannel('shiye:' + new URL('./', location.href).pathname); } catch {}
}

function hold(open) {
  let timer, press;
  function cancel() {
    clearTimeout(timer);
    press = null;
    brand.classList.remove('holding');
  }
  function begin(event) {
    if (press) return;
    press = event;
    brand.classList.add('holding');
    timer = setTimeout(() => { cancel(); open(); }, 3000);
  }
  brand.oncontextmenu = e => e.preventDefault();
  brand.onpointerdown = e => {
    if (e.button !== 0 || !e.isPrimary) return;
    brand.setPointerCapture(e.pointerId);
    begin(e);
  };
  brand.onpointermove = e => {
    if (press?.pointerId === e.pointerId && Math.hypot(e.clientX-press.clientX, e.clientY-press.clientY)>12) cancel();
  };
  brand.onpointerup = brand.onpointercancel = brand.onlostpointercapture = cancel;
  brand.onkeydown = e => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (!e.repeat) begin(e);
  };
  brand.onkeyup = brand.onblur = cancel;
  document.addEventListener('pointerdown',e=>{ if (press && press.pointerId !== e.pointerId) cancel(); },true);
  document.addEventListener('visibilitychange',cancel);
  window.addEventListener('blur',cancel);
  window.addEventListener('pagehide',cancel);
}

function clear() {
  password.value = input.value = el('accountStatus').textContent = '';
  remember.checked = false;
  el('pickPackage').textContent = '选择加密配置文件';
}
function setBusy(value) {
  busy = value;
  for (const item of dialog.querySelectorAll('button,input')) item.disabled = value;
}
function close() {
  clear();
  dialog.close();
}
// Keep only an encrypted snapshot for the next write, never a remembered
// key in a locked tab. A stale tab must reload before trying another action.
function snapshot(record) {
  return record && {bytes:record.bytes, revision:record.revision, remembered:Boolean(record.key)};
}
async function persist(action, record, current) {
  let committed;
  try {
    committed = await localRecord(action, record, saved);
  } catch (error) {
    if (error.message === 'record-changed' && generation === current) await refreshAccount(true);
    throw error;
  }
  if (generation === current) saved = snapshot(committed);
  // A closed or unavailable channel cannot undo a successful transaction.
  try { channel?.postMessage('lock'); } catch {}
}
export async function restore() {
  session = null;
  if (temporary) return null;
  const current = ++generation;
  let record;
  try {
    record = await localRecord('load');
    storageError = false;
  } catch { storageError = true; }
  if (generation !== current) return null;
  saved = snapshot(record);
  if (!record?.key) return null;
  try {
    const {profile} = await unlock(record.bytes, record.key);
    compileProfile(profile);
    if (generation !== current) return null;
    session = {bytes:record.bytes,key:record.key,remembered:true};
    return profile;
  } catch { return null; }
}

export function canRevise() {
  return Boolean(session?.key.usages.includes('encrypt'));
}

// Authorize updates with the key from this unlocked session. No password
// text survives login. Only the encrypted revision can be downloaded.
export async function revise(next) {
  if (!canRevise() || busy) throw new Error('session');
  const previous = session;
  compileProfile(next);
  const bytes = await saveRevision(next,previous.bytes,previous.key);
  const opened = await unlock(bytes,previous.key);
  compileProfile(opened.profile);
  if (session !== previous) throw new Error('session');
  if (!temporary) {
    const record = previous.remembered ? {bytes,key:previous.key} : {bytes};
    await persist('replace',record,generation);
    if (session !== previous) throw new Error('session');
  }
  session = {...previous,bytes};
  return bytes;
}

export function setupAccount({canOpen, signedIn, change}) {
  if (temporary) {
    remember.closest('label').hidden = true;
    el('signIn').querySelector('.hint').hidden = true;
    el('signOut').textContent = '退出个人模式';
  }
  function show(removing = false) {
    clear();
    const active = signedIn();
    el('accountTitle').textContent = removing ? '移除本机配置？' : active ? '个人模式' : '本机登录';
    el('accountInfo').textContent = removing ? '仅移除此处的配置和自动登录凭据。下次需重新导入加密文件，原始 ZIP 和导出文件不受影响。'
      : storageError ? '此窗口无法使用本机存储。请在普通窗口打开，通用功能仍可使用。'
      : active ? '个人规则已启用。退出后恢复通用模式，下次需输入密码。'
      : saved ? '已在本机找到加密配置。输入密码即可启用个人规则。'
      : '首次登录请选择本机的 .shiye 加密配置。配置和密码仅在此设备上使用。';
    el('signIn').hidden = removing || active || storageError;
    if (temporary) el('accountInfo').textContent = active
      ? '本次已启用个人规则。退出或关闭页面后，需要重新导入配置。'
      : '选择本机 .shiye 配置并输入密码。单文件版只在本次打开期间使用，不保存配置或密码。';
    el('importBox').hidden = false;
    if (saved) el('pickPackage').textContent='改用另一份加密配置';
    el('signInButton').textContent = saved ? '登录' : '导入并登录';
    el('signOut').hidden = removing || !active;
    el('removeAccount').hidden = removing || !saved;
    el('confirmRemove').hidden = !removing;
    if (!dialog.open) dialog.showModal();
    if (!el('signIn').hidden && saved) password.focus();
  }
  hold(()=>{ if (canOpen() && !busy && !document.querySelector('dialog[open]')) show(); });
  dialog.oncancel = event=>{ event.preventDefault(); if (!busy) close(); };
  el('closeAccount').onclick = close;
  el('pickPackage').onclick = () => input.click();
  input.onchange = () => {
    el('accountStatus').textContent = '';
    el('pickPackage').textContent = input.files.length ? '已选择配置 · 重新选择' : '选择加密配置文件';
  };
  password.onkeydown = e=>{ if (e.key === 'Enter' && !e.isComposing) el('signInButton').click(); };
  el('removeAccount').onclick = () => show(true);
  el('cancelErase').onclick = () => show(false);

  async function run(operation) {
    if (busy) return;
    const current = ++generation;
    setBusy(true);
    let message = '无法更新本机配置，请检查浏览器存储权限。';
    try {
      let profile = null;
      if (operation === 'login') {
        message = '请选择有效的 .shiye 加密配置文件。';
        const bytes = input.files.length ? await readPackage(input.files[0]) : saved?.bytes;
        if (!bytes) throw new Error();
        message = '请输入配置密码。';
        if (!password.value) throw new Error();
        el('accountStatus').textContent = '正在本机解锁…';
        message = '密码不正确或配置已损坏，未启用个人规则。';
        const pending = unlock(bytes, password.value, {editable:true});
        password.value = '';
        const opened = await pending;
        compileProfile(opened.profile);
        profile = opened.profile;
        if (current !== generation) return;
        message = remember.checked ? '无法记住此设备。请取消勾选后重试。' : '无法保存加密配置，请检查本机存储。';
        const remembered = !temporary && remember.checked;
        if (!temporary) await persist('save',remembered ? {bytes,key:opened.key} : {bytes},current);
        if (current !== generation) return;
        session = {bytes,key:opened.key,remembered};
      } else if (!temporary) {
        await persist(operation,null,current);
      }
      if (current !== generation) return;
      if (!profile) session = null;
      close();
      await change(profile);
    } catch {
      if (current !== generation) return;
      password.value = '';
      el('accountStatus').textContent = message;
      if (!el('signIn').hidden) password.focus();
    } finally { setBusy(false); }
  }
  el('signInButton').onclick = () => run('login');
  el('signOut').onclick = () => run('logout');
  el('confirmErase').onclick = () => run('remove');
  window.addEventListener('pagehide',()=>{ generation++; session=null;close(); });
  refreshAccount = async (warn = false) => {
    const current = ++generation;
    session=null;
    saved=undefined;
    close();
    const reset = signedIn() ? change(null) : null;
    try {
      const record = await localRecord('load');
      if (current !== generation) return;
      saved=snapshot(record);
      storageError=false;
    } catch { if (current === generation) storageError=true; }
    await reset;
    if (warn && current === generation && canOpen() && !document.querySelector('dialog[open]')) {
      show();
      el('accountStatus').textContent='本机配置已在其它窗口更改。本次操作已取消，请核对后重新登录。';
    }
  };
  if (channel) channel.onmessage = ({data}) => {
    if (data === 'lock') return refreshAccount();
  };
}
