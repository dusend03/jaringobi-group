#!/usr/bin/env node
// 자린고비 맥 검색 서버
// 앱의 '굴비 달기 → 검색'과 '사기 전에 최저가부터'가 이 서버를 불러서 쿠팡·네이버 쇼핑을 실시간으로 찾아요.
// - 쿠팡·네이버 쇼핑 페이지는 맥의 ego 브라우저(ego-browser)로 열어서 읽어요. 자동 브라우저는 두 곳 모두 막혀서요.
// - 네이버 쇼핑 검색 오픈 API는 2026-07-31에 끝나서(API Hub로도 안 옮겨짐) 키로는 못 찾아요. 예전 키가 .env에 있으면 시도만 해요.
// - `node server.mjs --tunnel` 로 켜면 cloudflared 임시 주소를 만들고, 그 주소를 gist에 올려요.
//   앱은 열릴 때 gist에서 주소를 읽어 오니까, 학교 컴퓨터에서 앱 주소만 열어도 이 맥으로 연결돼요.
import http from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { readFileSync, existsSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const APP = 'https://jaringobi-group.vercel.app/';
const GIST_ID = '4b2d1dfcbb5444b0302b30a9bedee2ea';
const SPACE = '자린고비 검색 서버';

// .env 읽기 (키는 코드나 저장소에 적지 않아요)
const env = { ...process.env };
const envFile = path.join(DIR, '.env');
if (existsSync(envFile)) for (const line of readFileSync(envFile, 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
}
// 발표자 열쇠: 발표 화면을 ?host=열쇠 로 한 번 열면 그 화면의 검색이 항상 먼저 돼요. 없으면 만들어서 .env에 적어 둬요.
let HOST_KEY = env.HOST_KEY;
if (!HOST_KEY) {
  HOST_KEY = 'gulbi-' + Math.random().toString(36).slice(2, 7);
  try { writeFileSync(envFile, (existsSync(envFile) ? readFileSync(envFile, 'utf8').replace(/\n?$/, '\n') : '') + `HOST_KEY=${HOST_KEY}\n`); } catch (e) {}
}
const NAVER = env.NAVER_CLIENT_ID && env.NAVER_CLIENT_SECRET ? { id: env.NAVER_CLIENT_ID, secret: env.NAVER_CLIENT_SECRET } : null;

const log = (...a) => console.log(new Date().toLocaleTimeString('ko-KR'), ...a);

// ── ego 브라우저: 한 번에 하나씩 (같은 탭을 다시 써요) ──
// 발표자 요청(prio)은 줄 맨 앞에 서요. 청중이 많이 검색해도 발표 화면이 밀리지 않게.
const jobs = []; let running = 0;
const busy = () => jobs.length + running;
function ego(body, timeoutMs = 70000, prio = false) {
  return new Promise(resolve => { const j = { body, timeoutMs, resolve }; prio ? jobs.unshift(j) : jobs.push(j); pump(); });
}
function pump() {
  if (running || !jobs.length) return;
  running = 1; const j = jobs.shift();
  runEgo(j.body, j.timeoutMs).then(r => { j.resolve(r); running = 0; pump(); });
}
function runEgo(body, timeoutMs) {
  return new Promise(resolve => {
    const script = `
const SPACE = ${JSON.stringify(SPACE)};
const found = (await listTaskSpaces()).find(s => s.name === SPACE);
const task = !found ? await taskSpace(SPACE)
  : found.ownership === 'user' ? await claimTaskSpace(found.id)
  : found.ownership === 'agentDelegatedToUser' ? await takeOverTaskSpace(found.id)
  : await taskSpace(found.id);
const page = (await task.pages())[0] ?? (await task.adopt((await task.tabs())[0].page));
${body}
`;
    const p = spawn('ego-browser', ['nodejs'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => { p.kill('SIGKILL'); resolve({ ok: false, reason: 'timeout' }); }, timeoutMs);
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('error', e => { clearTimeout(timer); resolve({ ok: false, reason: 'no-ego', detail: e.message }); });
    p.on('close', () => {
      clearTimeout(timer);
      const line = (out + '\n' + err).split('\n').find(l => l.includes('RESULT:'));
      if (!line) return resolve({ ok: false, reason: 'ego-failed', detail: (err || out).slice(-400) });
      try { resolve(JSON.parse(line.slice(line.indexOf('RESULT:') + 7))); } catch (e) { resolve({ ok: false, reason: 'bad-output' }); }
    });
    p.stdin.end(script);
  });
}

// 쿠팡 검색 결과 페이지 읽기. sort=price 이면 낮은 가격순.
const coupangScript = (q, sort) => `
await page.goto(${JSON.stringify('https://www.coupang.com/np/search?q=' + encodeURIComponent(q) + (sort === 'price' ? '&sorter=salePriceAsc' : '') + '&listSize=36')}, { timeout: 40000 });
await page.waitForSelector('a[href*="/vp/products/"]', { timeout: 15000 }).catch(() => {});
if (/보안 확인을 완료|Access Denied|자동입력 방지/.test((await page.evaluate(() => document.body ? document.body.innerText.slice(0, 400) : '')))) { console.log('RESULT:' + JSON.stringify({ ok: false, reason: 'captcha' })); } else {
const items = await page.evaluate(() => {
  const seen = new Set(), out = [];
  for (const li of document.querySelectorAll('li[class*=ProductUnit], li.search-product')) {
    const a = li.querySelector('a[href*="/vp/products/"]'); if (!a) continue;
    const link = a.href.split('?')[0]; if (seen.has(link)) continue; seen.add(link);
    const img = li.querySelector('img');
    const image = img ? (img.currentSrc || img.src || img.getAttribute('data-img-src') || '') : '';
    const nameEl = [...li.querySelectorAll('[class]')].find(e => /name/i.test(e.className) && e.textContent.trim());
    const name = (nameEl ? nameEl.textContent : (img && img.alt) || '').trim();
    // '849,000원 | 26% | 620,940원 | …' 처럼 정가 다음에 할인가가 와요. 할인율 바로 뒤 값, 없으면 첫 값.
    const parts = li.innerText.split(/\\n+/).map(s => s.trim());
    const pi = parts.findIndex(s => /^\\d+%$/.test(s));
    const priceText = (pi >= 0 && /원$/.test(parts[pi + 1] || '') ? parts[pi + 1] : parts.find(s => /^[\\d,]+원$/.test(s))) || '';
    const price = Number(priceText.replace(/[^\\d]/g, '')) || 0;
    const ad = /광고|AD\\b/.test(li.innerText.slice(0, 40));
    if (name && price && /^https:/.test(image)) out.push({ name: name.slice(0, 80), price, image, link, mall: '쿠팡', ad });
    if (out.length >= 24) break;
  }
  return out;
});
console.log('RESULT:' + JSON.stringify({ ok: items.length > 0, src: 'coupang', items, reason: items.length ? undefined : 'empty' }));
}
`;

// 네이버 쇼핑 검색 결과 페이지 읽기 (키가 없을 때)
const naverScript = (q, sort) => `
await page.goto(${JSON.stringify('https://search.shopping.naver.com/search/all?query=' + encodeURIComponent(q) + (sort === 'price' ? '&sort=price_asc' : ''))}, { timeout: 40000 });
await page.waitForSelector('[class*=product_item]', { timeout: 15000 }).catch(() => {});
if (/보안 확인을 완료|Access Denied|자동입력 방지/.test((await page.evaluate(() => document.body ? document.body.innerText.slice(0, 400) : '')))) { console.log('RESULT:' + JSON.stringify({ ok: false, reason: 'captcha' })); } else {
await page.evaluate(() => window.scrollBy(0, 2400));
await page.waitForTimeout(1200);
const items = await page.evaluate(() => {
  const out = [];
  for (const c of document.querySelectorAll('div[class*=product_item], li[class*=product_item]')) {
    if (/adProduct/.test(c.className)) continue;
    const a = c.querySelector('[class*=title] a, a[title]') || c.querySelector('a[href]');
    const name = (a && (a.getAttribute('title') || a.textContent) || '').trim();
    // 상품 사진은 /main_숫자/ 주소예요. 다른 그림은 쇼핑몰 로고라서 빼요.
    const img = [...c.querySelectorAll('img')].find(i => /\\/main_\\d+\\//.test(i.currentSrc || i.src || ''));
    const image = img ? (img.currentSrc || img.src) : '';
    const pe = c.querySelector('[class*=price_num]') || c.querySelector('[class*=price]');
    const pt = (pe ? pe.textContent : '').replace(/정가[\\d,]+원|정상가[\\d,]+원|할인율\\d+%/g, '');
    const price = Number(((pt.match(/[\\d,]+원/) || [''])[0]).replace(/[^\\d]/g, '')) || 0;
    const me = c.querySelector('[class*=mall_title], [class*=mall_name]');
    const mall0 = (me ? me.textContent : '').split(/정보|상품만/)[0].trim().slice(0, 20);
    const mall = !mall0 || /최저가|카탈로그/.test(mall0) ? '네이버 가격비교' : mall0;
    if (name && price && /^https:/.test(image)) out.push({ name: name.slice(0, 80), price, image, link: a.href, mall });
    if (out.length >= 24) break;
  }
  return out;
});
console.log('RESULT:' + JSON.stringify({ ok: items.length > 0, src: 'naver', items, reason: items.length ? undefined : 'empty' }));
}
`;

// 상품 링크 하나 읽기: 사진·이름·가격. 보안 확인(캡차)이 뜨면 그렇다고 알려 줘요.
const itemScript = url => `
await page.goto(${JSON.stringify(url)}, { timeout: 40000 });
await page.waitForTimeout(3500);
const d = await page.evaluate(() => {
  const body = document.body ? document.body.innerText : '';
  if (/보안 확인을 완료|Access Denied|자동입력 방지|captcha/i.test(body.slice(0, 400))) return { ok: false, reason: 'captcha' };
  const meta = p => (document.querySelector('meta[property="' + p + '"], meta[name="' + p + '"]') || {}).content || '';
  let ld = null;
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try { const j = JSON.parse(s.textContent); const arr = [].concat(j['@graph'] || j); ld = arr.find(x => /Product/.test(String(x['@type']))) || ld; } catch (e) {}
  }
  const abs = u => !u ? '' : u.startsWith('//') ? 'https:' + u : u;
  const name = String((ld && ld.name) || meta('og:title') || document.title || '').replace(/\\s*[|\\-]\\s*(쿠팡|[^|\\-]*카테고리|네이버.*|[^|]*스토어)\\s*$/,'').replace(/\\s*-\\s*[^-]+\\s*\\|\\s*쿠팡$/, '').trim();
  const image = abs(meta('og:image') || (ld && [].concat(ld.image || [])[0]) || '');
  const offers = ld && [].concat(ld.offers || [])[0];
  let price = Number(offers && (offers.price || offers.lowPrice)) || Number(meta('product:price:amount')) || 0;
  if (!price) {
    const t = [...document.querySelectorAll('[class*=price], [class*=Price]')].filter(e => e.children.length < 3).map(e => e.textContent.replace(/\\s+/g, ' ')).find(s => /\\d[\\d,]{2,}\\s*원/.test(s)) || '';
    price = Number(((t.match(/\\d[\\d,]{2,}(?=\\s*원)/) || [''])[0]).replace(/,/g, '')) || 0;
  }
  return { ok: !!(name && (image || price)), item: { name: name.slice(0, 80), image, price, link: location.href.split('#')[0], mall: location.hostname.includes('coupang') ? '쿠팡' : location.hostname.replace(/^www\\./, '') }, reason: name ? undefined : 'not-found' };
});
console.log('RESULT:' + JSON.stringify(d));
`;

// 네이버 쇼핑 검색 공식 API (키가 있을 때)
async function naverApi(q, sort) {
  const r = await fetch(`https://openapi.naver.com/v1/search/shop.json?query=${encodeURIComponent(q)}&display=40&sort=${sort === 'price' ? 'asc' : 'sim'}`, {
    headers: { 'X-Naver-Client-Id': NAVER.id, 'X-Naver-Client-Secret': NAVER.secret },
  });
  const d = await r.json();
  const strip = s => String(s || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"');
  const items = (d.items || []).filter(it => Number(it.productType) >= 1 && Number(it.productType) <= 3)
    .map(it => ({ name: strip(it.title).slice(0, 80), price: Number(it.lprice) || 0, image: it.image, link: it.link, mall: strip(it.mallName) || '네이버 쇼핑' }))
    .filter(it => it.price && it.image);
  return { ok: items.length > 0, src: 'naver', items, via: 'api', reason: items.length ? undefined : 'empty' };
}

// 같은 검색은 3시간 동안 다시 써요. 발표 전에 미리 한 번 검색해 두면, 발표 중에는 쇼핑몰에 다시 접속하지 않아요.
// (짧은 시간에 여러 번 접속하면 보안 확인이 떠요. 보안 확인이 뜨면 거기서 멈추고 앱에 알려요. 사람이 직접 풀어야 해요.)
const cache = new Map();
// 띄어쓰기·대소문자가 달라도 같은 검색으로 봐요 ('에어팟맥스2' = '에어팟 맥스 2')
const cacheKey = (src, q, sort) => `${src}|${sort}|${q.toLowerCase().replace(/\s+/g, '')}`;
const cached = (src, q, sort) => { const h = cache.get(cacheKey(src, q, sort)); return h && Date.now() - h.t < 3 * 3600e3 ? h.d : null; };
async function search(src, q, sort, prio = false) {
  const key = cacheKey(src, q, sort);
  const hit = cached(src, q, sort); if (hit) return hit;
  const t0 = Date.now();
  let d;
  if (src === 'naver' && NAVER) { try { d = await naverApi(q, sort); } catch (e) { d = { ok: false, reason: 'api-failed' }; } }
  if (!d || !d.ok) d = await ego(src === 'coupang' ? coupangScript(q, sort) : naverScript(q, sort), 70000, prio);
  // 검색어와 상관없는 광고 상품은 빼요: 숫자 아닌 검색어 낱말이 하나라도 이름에 있어야 해요.
  if (d.ok) {
    const words = q.toLowerCase().split(/\s+/).filter(w => w && !/^\d+$/.test(w));
    const n = s => String(s).toLowerCase().replace(/\s+/g, '');
    const hit = d.items.filter(it => !words.length || words.some(w => n(it.name).includes(w)));
    if (hit.length >= 3) d = { ...d, items: hit };
  }
  log(`검색 ${src}${sort === 'price' ? '(낮은 가격순)' : ''} "${q}" → ${d.ok ? d.items.length + '개' : '실패 ' + d.reason} (${((Date.now() - t0) / 1000).toFixed(1)}초)`);
  if (d.ok) cache.set(key, { t: Date.now(), d });
  return d;
}

// 사기 전에 최저가: 같은 물건 중 가장 싼 것. 목표 가격의 절반보다 싼 것(케이스·대여·중고 같은 것)은 빼요.
const SKIP = /대여|렌탈|중고|리퍼|케이스|파우치|필름만|스킨|보호/;
async function lowest(q, target, prio = false) {
  // 같은 물건인지: 숫자가 든 낱말(모델명)은 모두, 나머지 낱말은 60% 이상 이름에 있어야 해요.
  const norm = s => String(s).toLowerCase().replace(/\s+/g, '');
  // 연도(2026)·수량(20p, 1개)은 모델명이 아니라서 빼요.
  const toks = q.toLowerCase().split(/[\s,+/()]+/).filter(t => t && !/^(19|20)\d\d$/.test(t) && !/^\d+(p|개|세트|매|장|팩|입|ml|g|kg|cm|mm)$/.test(t));
  const fits = name => { const n = norm(name); return toks.filter(t => /\d/.test(t)).every(t => n.includes(t)) && toks.filter(t => n.includes(t)).length >= Math.ceil(toks.length * 0.6); };
  // 후보 여러 개: 같은 물건으로 보이는 것(싼 순) 먼저, 그다음 나머지. 앱이 '이 상품이 맞나요?'로 하나씩 물어봐요.
  const pick = d => {
    const list = (d.ok ? d.items : []).filter(it => !it.ad && !SKIP.test(it.name) && (!target || it.price >= target * 0.5));
    const good = list.filter(it => fits(it.name)).sort((a, b) => a.price - b.price);
    return [...good, ...list.filter(it => !good.includes(it))].slice(0, 6);
  };
  // 낮은 가격순 결과는 케이스·액세서리가 앞을 채워서, 정확도순 결과에서 같은 물건 중 가장 싼 걸 골라요.
  const coupang = pick(await search('coupang', q, '', prio));
  const naver = pick(await search('naver', q, '', prio));
  return { ok: !!(coupang.length || naver.length), coupang, naver };
}

// 굴비 찾기: 쿠팡·네이버를 둘 다 찾아서, 같은 물건으로 보이는 것 중 가장 싼 것부터 후보로.
// 케이스·대여 같은 것은 빼고, 같은 물건 후보 가격의 중간값 절반보다 싼 것(액세서리)도 빼요.
async function find(q, prio = false) {
  const [c, n] = [await search('coupang', q, '', prio), await search('naver', q, '', prio)];
  const all = [...(c.ok ? c.items.map(it => ({ ...it, src: 'coupang' })) : []), ...(n.ok ? n.items.map(it => ({ ...it, src: 'naver' })) : [])]
    .filter(it => !it.ad && !SKIP.test(it.name));
  const norm = s => String(s).toLowerCase().replace(/\s+/g, '');
  const toks = q.toLowerCase().split(/[\s,+/()]+/).filter(t => t && !/^(19|20)\d\d$/.test(t));
  const score = name => { const nn = norm(name); return toks.filter(t => nn.includes(t)).length / (toks.length || 1); };
  const same = all.filter(it => score(it.name) >= 0.99);
  const pool = same.length ? same : all.filter(it => score(it.name) >= 0.5);
  const prices = pool.map(it => it.price).sort((a, b) => a - b), mid = prices[Math.floor(prices.length / 2)] || 0;
  const good = pool.filter(it => it.price >= mid * 0.5).sort((a, b) => a.price - b.price);
  const seen = new Set(), items = [];
  for (const it of [...good, ...all.filter(x => !good.includes(x))]) { const k = it.link.split('?')[0]; if (seen.has(k)) continue; seen.add(k); items.push(it); if (items.length >= 8) break; }
  const best = src => good.find(it => it.src === src) || null;
  const reason = !c.ok && !n.ok ? (c.reason === 'captcha' || n.reason === 'captcha' ? 'captcha' : 'empty') : undefined;
  return { ok: items.length > 0, items, cheapest: { coupang: best('coupang'), naver: best('naver') }, reason };
}

const lastBy = new Map();
// 시연 중 잠깐 멈춤: 발표자가 켜면 청중은 '이미 찾아 둔 검색'만 볼 수 있어요.
let paused = false;
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  res.setHeader('Access-Control-Allow-Origin', '*');
  // https 앱에서 이 맥의 localhost로 바로 부를 때(크롬 사설망 접근 확인)
  if (req.method === 'OPTIONS') { res.setHeader('Access-Control-Allow-Private-Network', 'true'); res.setHeader('Access-Control-Allow-Headers', '*'); res.statusCode = 204; return res.end(); }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const send = (o, code = 200) => { res.statusCode = code; res.end(JSON.stringify(o)); };
  const q = String(u.searchParams.get('q') || '').trim().slice(0, 60);
  // 청중 제한: 이미 누가 찾아 둔 검색은 누구나 바로. 처음 찾는 검색은 한 사람(기기)당 20초에 한 번,
  // 줄이 밀려 있으면 바로 '지금 찾는 사람이 많아요'. 발표자(host)는 제한 없이 줄 맨 앞.
  const isHost = u.searchParams.get('host') === HOST_KEY;
  const cid = String(u.searchParams.get('cid') || req.headers['cf-connecting-ip'] || 'anon').slice(0, 40);
  const gate = needs => {
    if (isHost) return null;
    if (needs.length && needs.every(([s, qq, so]) => cached(s, qq, so))) return null;
    if (paused) return 'paused';
    if (busy() >= 2) return 'busy';
    const last = lastBy.get(cid) || 0;
    if (Date.now() - last < 20000) return 'slow-down';
    lastBy.set(cid, Date.now()); return null;
  };
  try {
    if (u.pathname === '/health') return send({ ok: true, name: 'jaringobi-bridge', host: isHost, busy: busy(), paused });
    if (u.pathname === '/pause') {
      if (!isHost) return send({ ok: false, reason: 'not-host' }, 403);
      paused = u.searchParams.get('on') === '1';
      log(paused ? '⏸ 시연 중: 청중 새 검색 잠깐 멈춤' : '▶ 청중 검색 다시 열림');
      return send({ ok: true, paused });
    }
    if (u.pathname === '/search') {
      const src = u.searchParams.get('src') === 'naver' ? 'naver' : 'coupang';
      if (!q) return send({ ok: false, reason: 'no-query' });
      const sort = u.searchParams.get('sort') === 'price' ? 'price' : '', g = gate([[src, q, sort]]);
      if (g) return send({ ok: false, reason: g });
      return send(await search(src, q, sort, isHost));
    }
    if (u.pathname === '/find') {
      if (!q) return send({ ok: false, reason: 'no-query' });
      const g = gate([['coupang', q, ''], ['naver', q, '']]);
      if (g) { log(`굴비 찾기 "${q}" → 막음(${g})`); return send({ ok: false, reason: g }); }
      const t0 = Date.now(), d = await find(q, isHost);
      log(`굴비 찾기 "${q}" → ${d.ok ? `후보 ${d.items.length}개, 가장 싼 것 ${d.items[0].price}원(${d.items[0].src})` : '실패 ' + d.reason} (${((Date.now() - t0) / 1000).toFixed(1)}초)`);
      return send(d);
    }
    if (u.pathname === '/item') {
      let link = ''; try { const x = new URL(String(u.searchParams.get('url') || '')); if (/^https?:$/.test(x.protocol)) link = x.href; } catch (e) {}
      if (!link) return send({ ok: false, reason: 'bad-url' });
      // 네이버 상품 페이지(스마트스토어·카탈로그)는 자주 열면 보안 확인이 떠서 열지 않아요.
      if (/(^|\.)naver\.com$/.test(new URL(link).hostname)) return send({ ok: false, reason: 'naver-page' });
      const g = gate([['item', link, '']]);
      if (g) return send({ ok: false, reason: g });
      const t0 = Date.now(), d = await ego(itemScript(link), 70000, isHost);
      log(`링크 읽기 ${link.slice(0, 60)} → ${d.ok ? `${d.item.name.slice(0, 20)} ${d.item.price}원` : '실패 ' + d.reason} (${((Date.now() - t0) / 1000).toFixed(1)}초)`);
      return send(d);
    }
    if (u.pathname === '/lowest') {
      if (!q) return send({ ok: false, reason: 'no-query' });
      const g = gate([['coupang', q, ''], ['naver', q, '']]);
      if (g) return send({ ok: false, reason: g });
      return send(await lowest(q, Number(u.searchParams.get('p')) || 0, isHost));
    }
    send({ ok: false, reason: 'not-found' }, 404);
  } catch (e) { send({ ok: false, reason: 'error', detail: String(e.message || e).slice(0, 200) }, 500); }
});

server.listen(PORT, '127.0.0.1', () => {
  log(`자린고비 검색 서버 켜짐: http://localhost:${PORT}  (쿠팡·네이버 ego 브라우저)`);
  log(`발표 화면은 이 주소로 한 번 열어 두세요 → ${APP}?host=${HOST_KEY}`);
  if (process.argv.includes('--tunnel')) tunnel();
});

// ── cloudflared 임시 주소 → gist에 올리기 ──
// 터널이 끊기거나 만들기에 실패하면(잠깐 너무 자주 만들면 429) 조금 기다렸다 다시 만들고, 새 주소를 gist에 다시 올려요.
let cf = null, tries = 0;
function tunnel() {
  let found = false;
  cf = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  const onData = d => {
    const m = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (!m || found) return; found = true; tries = 0;
    const url = m[0];
    const tmp = path.join(mkdtempSync(path.join(tmpdir(), 'jgb-')), 'bridge.json');
    writeFileSync(tmp, JSON.stringify({ url, at: new Date().toISOString() }) + '\n');
    execFile('gh', ['gist', 'edit', GIST_ID, '-f', 'bridge.json', tmp], err => {
      log(err ? `⚠️ gist에 주소를 못 올렸어요: ${err.message}` : 'gist에 주소를 올렸어요. 이제 어느 컴퓨터에서든 앱 주소만 열면 이 맥으로 연결돼요.');
      log(`외부 주소: ${url}`);
      log(`청중: ${APP}`);
      log(`발표 화면: ${APP}?host=${HOST_KEY}   (안 붙으면 ${APP}?host=${HOST_KEY}&bridge=${url})`);
    });
  };
  cf.stdout.on('data', onData); cf.stderr.on('data', onData);
  cf.on('exit', c => {
    if (stopping) return;
    const wait = Math.min(120, 15 * 2 ** tries++);
    log(`터널이 ${found ? '끊겼어요' : '안 만들어졌어요'} (${c}). ${wait}초 뒤에 다시 만들어요.`);
    setTimeout(tunnel, wait * 1000);
  });
}
let stopping = false;
const stop = () => { stopping = true; cf?.kill(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
