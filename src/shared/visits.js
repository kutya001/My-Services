/*
 * Учёт визитов и заявки: сайт шлёт их в функцию visits (Supabase), записи видит владелец в KuApp.
 *   open  — сайт открыли: один раз за визит;
 *   leave — дополнить визит (при уходе, действии и раз в полминуты): сколько секунд смотрели, докуда долистали, какие разделы и действия;
 *   lead  — заявка из формы, ждём настоящий ответ.
 * Визит живёт в sessionStorage: обновление страницы его продолжает, 30 минут без активности — новый.
 * Сбой здесь никогда не мешает сайту. Папка src/shared должна совпадать в обоих репозиториях.
 */
import { IS_PREVIEW, SITE_URLS, getParam, getTrafficSource, sessionStore, storage } from './site';

const TEST_URL = import.meta.env.VITE_VISITS_URL; // только для стенда проверок
const VISITS_URL = TEST_URL || 'https://umxrwyolrzkephnvdjoe.supabase.co/functions/v1/visits';
const HOME = new URL(SITE_URLS.resume).origin;

/** Отправляем только с настоящего адреса: ни превью, ни запуск на своём компьютере, ни сборка PDF визитом не считаются. */
export const CAN_SEND = !IS_PREVIEW && (!!TEST_URL || window.location.origin === HOME);

const WHO_KEY = 'visit_who'; // сайты на одном адресе, поэтому хранилище и посетитель у них общие
const ME_KEY = 'visit_me';
const IDLE = 30 * 60 * 1000; // дольше без активности — это уже новый визит
const TICK = 5000;
const BEAT = 30 * 1000; // дописываем и по ходу: при резком закрытии последняя отправка может не уйти
const GAP = 60 * 1000; // счётчик молчал дольше — компьютер спал, это время не считаем
const DWELL = 400; // раздел засчитан, если на нём задержались, а не пролетели по ссылке меню
const RETRY = [5000, 30000];
const LEAD_TIMEOUT = 12000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SECTION_ID = /^[a-z][a-z0-9-]{0,29}$/;

let site = '';
let lang = 'ru';
let visit = null; // { id, open, at, ms, scroll, sections, acts, sent }
let opening = ''; // номер визита, чьё открытие сейчас отправляется
let countingFrom = 0; // с какого момента идёт счёт времени; 0 — вкладка не видна
let ticker = 0;
let beatAt = 0; // когда дописывали в последний раз
let observer = null;
let muted = false; // визиты этого браузера не считаем

/** Метку «это я» могли поставить и в соседней вкладке. */
const isMuted = () => muted || storage.get(ME_KEY) === '1';

/** Обработчик, который не может уронить страницу. */
const safe = (fn) => (...args) => {
  try { return fn(...args); } catch { return undefined; }
};

function uuid() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  const b = window.crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

const post = (payload, options) =>
  fetch(VISITS_URL, {
    method: 'POST',
    credentials: 'omit',
    headers: { 'content-type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify(payload),
    ...options,
  });

/* ── Визит в памяти вкладки ── */
const visitKey = () => `visit_${site}`;
const save = () => sessionStore.set(visitKey(), JSON.stringify(visit));
const expired = () => Date.now() - visit.at > IDLE;

function freshVisit() {
  return { id: uuid(), open: false, at: Date.now(), ms: 0, scroll: 0, sections: [], acts: [], sent: '' };
}

function loadVisit() {
  try {
    const v = JSON.parse(sessionStore.get(visitKey()));
    const ok = UUID.test(v.id) && Date.now() - v.at <= IDLE && v.ms >= 0 && v.scroll >= 0 && Array.isArray(v.sections) && Array.isArray(v.acts);
    if (ok) return v;
  } catch { /* нет или испорчено — начнём новый */ }
  return freshVisit();
}

function visitorId() {
  let id = storage.get(WHO_KEY);
  if (!UUID.test(id)) {
    id = uuid();
    storage.set(WHO_KEY, id);
  }
  return id;
}

/* ── Открытие ── */
function sendOpen(attempt = 0) {
  const { id, open } = visit;
  if (isMuted() || open || opening === id) return;
  opening = id;
  const cut = (v, n) => (v || '').slice(0, n);
  const retry = () => {
    if (attempt < RETRY.length) setTimeout(safe(() => { if (visit.id === id) sendOpen(attempt + 1); }), RETRY[attempt]);
  };
  post({
    t: 'open',
    id,
    who: visitorId(),
    site,
    screen: `${window.screen.width}x${window.screen.height}`,
    locale: navigator.language || '',
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
    ref: cut(document.referrer, 1000),
    src: getTrafficSource(),
    utm_source: cut(getParam('utm_source'), 60),
    utm_medium: cut(getParam('utm_medium'), 60),
    utm_campaign: cut(getParam('utm_campaign'), 60),
    lang,
    touch: (navigator.maxTouchPoints || 0) > 0,
    auto: navigator.webdriver === true,
  }, { keepalive: true })
    .then((res) => {
      if (opening === id) opening = '';
      if (res.ok && visit.id === id) {
        visit.open = true;
        save();
      } else if (res.status >= 500) retry(); // отказ 4xx повтором не исправить
    })
    .catch(() => {
      if (opening === id) opening = '';
      retry();
    });
}

/* ── Время, прокрутка, разделы, действия ── */
function count() {
  if (!countingFrom) return;
  const now = Date.now();
  const passed = now - countingFrom;
  countingFrom = now;
  if (passed > 0 && passed < GAP && !expired()) visit.ms += passed;
}

function measureScroll() {
  const h = document.documentElement;
  const total = h.scrollHeight - h.clientHeight;
  const percent = total > 0 ? Math.round((h.scrollTop / total) * 100) : 100;
  visit.scroll = Math.max(visit.scroll, Math.min(100, Math.max(0, percent)));
}

function watchSections() {
  if (typeof IntersectionObserver === 'undefined') return;
  observer?.disconnect();
  const timers = new Map();
  const { id: visitId } = visit;
  // раздел достигнут, когда он дошёл до середины экрана
  observer = new IntersectionObserver(safe((entries) => {
    entries.forEach(({ target: { id }, isIntersecting }) => {
      clearTimeout(timers.get(id));
      if (!isIntersecting) return;
      timers.set(id, setTimeout(() => {
        if (visit.id === visitId && !document.hidden && !visit.sections.includes(id)) visit.sections.push(id);
      }, DWELL));
    });
  }), { rootMargin: '-40% 0px -40% 0px' });
  document.querySelectorAll('main section[id]').forEach((el) => {
    if (SECTION_ID.test(el.id)) observer.observe(el);
  });
}

/** Любой признак человека за экраном. После долгого перерыва начинается новый визит. */
function touch() {
  if (expired()) {
    visit = freshVisit();
    if (countingFrom) countingFrom = Date.now();
    save();
    measureScroll();
    watchSections();
    sendOpen();
  }
  visit.at = Date.now();
}

/** Действие посетителя: pdf, contact, whatsapp, telegram, phone, email, other (второй сайт). */
export const trackAct = safe((act) => {
  if (!visit) return;
  touch();
  if (!visit.acts.includes(act)) {
    visit.acts.push(act);
    count();
    sendLeave();
  }
  save();
});

function actOf(link) {
  const { protocol, hostname, pathname, href } = link;
  if (protocol === 'tel:') return 'phone';
  if (protocol === 'mailto:') return 'email';
  if (hostname === 'wa.me') return 'whatsapp';
  if (hostname === 't.me') return 'telegram';
  if (/\.pdf$/i.test(pathname)) return 'pdf';
  return Object.keys(SITE_URLS).some((key) => key !== site && href.startsWith(SITE_URLS[key])) ? 'other' : '';
}

function onClick(e) {
  if (e.type === 'auxclick' && e.button !== 1) return; // средняя кнопка тоже открывает ссылку
  const link = e.target.closest?.('a[href]');
  const act = link && actOf(link);
  if (act) trackAct(act);
}

/* ── Уход и возвращение ── */
function sendLeave() {
  // пока об открытии не сообщили, дополнять нечего
  if (isMuted() || !(visit.open || opening === visit.id)) return;
  const what = { sec: Math.floor(visit.ms / 1000), scroll: visit.scroll, sections: visit.sections, acts: visit.acts, lang };
  const sent = JSON.stringify(what);
  if (sent === visit.sent) return;
  const payload = { t: 'leave', id: visit.id, ...what };
  let queued = false;
  try {
    queued = navigator.sendBeacon(VISITS_URL, new Blob([JSON.stringify(payload)], { type: 'text/plain;charset=UTF-8' }));
  } catch { /* перейдём на fetch */ }
  if (!queued) post(payload, { keepalive: true }).catch(() => {});
  visit.sent = sent;
  beatAt = Date.now();
}

function pause() {
  count();
  countingFrom = 0;
  clearInterval(ticker);
  if (!expired()) visit.at = Date.now();
  sendLeave();
  save();
}

function resume() {
  if (countingFrom || document.hidden) return;
  touch();
  countingFrom = Date.now();
  beatAt = Date.now();
  clearInterval(ticker);
  ticker = setInterval(safe(() => {
    count();
    if (Date.now() - beatAt >= BEAT) sendLeave();
    save();
  }), TICK);
}

/* ── «Это я»: ?me=1 — визиты этого браузера не считать, ?me=0 — снова считать ── */
function showNote(text) {
  const note = document.createElement('div');
  note.className = 'visit-note';
  note.setAttribute('role', 'status');
  note.lang = 'ru';
  document.body.appendChild(note);
  // текст — чуть позже самого блока: так его прочитает программа для незрячих
  setTimeout(() => { note.textContent = text; }, 100);
  setTimeout(() => note.remove(), 4000);
}

function readMe() {
  const me = getParam('me');
  if (me === '1' || me === '0') {
    storage.set(ME_KEY, me);
    const saved = storage.get(ME_KEY) === me;
    muted = me === '1';
    if (!saved) showNote('Браузер не даёт это запомнить');
    else showNote(muted ? 'Этот браузер больше не считается' : 'Этот браузер снова считается');
    const { pathname, search, hash } = window.location;
    const rest = search.slice(1).split('&').filter((p) => !/^me(=|$)/.test(p)).join('&');
    window.history.replaceState(window.history.state, '', `${pathname}${rest ? `?${rest}` : ''}${hash}`);
  }
}

function start() {
  visit = loadVisit();
  save();
  measureScroll();
  watchSections();
  sendOpen();
  resume();

  const passive = { capture: true, passive: true };
  const onActivity = safe(touch);
  ['pointerdown', 'pointermove', 'keydown'].forEach((type) => window.addEventListener(type, onActivity, passive));
  window.addEventListener('scroll', safe(() => { touch(); measureScroll(); }), { passive: true });
  document.addEventListener('click', safe(onClick), true);
  document.addEventListener('auxclick', safe(onClick), true);
  document.addEventListener('visibilitychange', safe(() => (document.hidden ? pause() : resume())));
  window.addEventListener('pagehide', safe(pause));
  window.addEventListener('pageshow', safe(resume)); // вернулись кнопкой «Назад» — счёт продолжается
}

/** Начать учёт. Повторный вызов ничего не делает: учёт живёт столько же, сколько страница. */
export const startVisits = safe((name) => {
  if (site) return;
  site = name;
  if (!CAN_SEND) return;
  readMe();
  if (isMuted()) return;
  // браузер мог подготовить страницу заранее, ещё не показав её
  if (document.prerendering) document.addEventListener('prerenderingchange', safe(start), { once: true });
  else start();
});

export const setVisitLang = (value) => { lang = value; };

/* ── Заявка ── */
let lead = { text: '', id: '' };

/**
 * Отправляет заявку и ждёт ответ: { ok: true } либо { ok: false, code, field? }.
 * Повтор того же текста идёт с тем же номером — если первая дошла, второй записи не будет.
 */
export async function postLead(name, form, website = '') {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LEAD_TIMEOUT);
  try {
    const text = JSON.stringify([form.name, form.contact, form.message]);
    if (lead.text !== text) lead = { text, id: uuid() };
    const res = await post({
      t: 'lead',
      id: lead.id,
      visit: visit && !isMuted() ? visit.id : null,
      site: name,
      name: form.name,
      contact: form.contact,
      message: form.message,
      src: getTrafficSource(),
      website,
    }, { signal: ctrl.signal });
    const answer = await res.json().catch((err) => {
      if (ctrl.signal.aborted) throw err;
      return null;
    });
    if (res.ok && answer?.ok === true) {
      lead = { text: '', id: '' };
      return { ok: true };
    }
    return { ok: false, code: res.status === 429 ? 'TOO_MANY' : answer?.code || 'ERROR', field: answer?.field };
  } catch {
    return { ok: false, code: 'NETWORK' };
  } finally {
    clearTimeout(timer);
  }
}
