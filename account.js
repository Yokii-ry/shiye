import {localRecord, readPackage, unlock} from './vault.js';
import {compileProfile} from './profile.js';

const el = id => document.getElementById(id);
const dialog = el('account'), brand = el('brand');
const password = el('password'), input = el('packageFile'), remember = el('remember');
let saved, busy = false, storageError = false, generation = 0;
let channel;
try { channel = new BroadcastChannel('shiye:' + new URL('./', location.href).pathname); } catch {}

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
export async function restore() {
  const current = ++generation;
  let record;
  try {
    record = await localRecord('load');
    storageError = false;
  } catch { storageError = true; }
  if (generation !== current) return null;
  saved = record?.bytes;
  if (!record?.key) return null;
  try {
    const {profile} = await unlock(saved, record.key);
    compileProfile(profile);
    return generation === current ? profile : null;
  } catch { return null; }
}

export function setupAccount({canOpen, signedIn, change}) {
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
    el('importBox').hidden = !!saved;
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
        const bytes = saved || await readPackage(input.files[0]);
        message = '请输入配置密码。';
        if (!password.value) throw new Error();
        el('accountStatus').textContent = '正在本机解锁…';
        message = '密码不正确或配置已损坏，未启用个人规则。';
        const pending = unlock(bytes, password.value);
        password.value = '';
        const opened = await pending;
        compileProfile(opened.profile);
        profile = opened.profile;
        if (current !== generation) return;
        message = remember.checked ? '无法记住此设备。请取消勾选后重试。' : '无法保存加密配置，请检查本机存储。';
        await localRecord('save',remember.checked ? {bytes,key:opened.key} : {bytes});
        saved = bytes;
      } else {
        if (operation === 'remove') {
          await localRecord('remove');
          saved = null;
        } else await localRecord('save',{bytes:saved});
        channel?.postMessage('lock');
      }
      if (current !== generation) return;
      close();
      await change(profile);
    } catch {
      password.value = '';
      el('accountStatus').textContent = message;
      if (!el('signIn').hidden) password.focus();
    } finally { setBusy(false); }
  }
  el('signInButton').onclick = () => run('login');
  el('signOut').onclick = () => run('logout');
  el('confirmErase').onclick = () => run('remove');
  window.addEventListener('pagehide',()=>{ generation++; close(); });
  if (channel) channel.onmessage = async ({data})=>{
    if (data !== 'lock') return;
    generation++;
    close();
    if (signedIn()) await change(null);
    await restore();
  };
}
