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
// 잠깐 뜨는 확인 화면은 저절로 넘어가기도 해서 8초까지 기다려 보고, 상품 목록(10개 이상)이 다 뜰 때까지 기다려요.
const blocked = async () => /보안 확인을 완료|Access Denied|자동입력 방지|sec-if-cpt/.test(await page.evaluate(() => (document.body ? document.body.innerText.slice(0, 400) : '') + (document.getElementById('sec-if-cpt-container') ? ' sec-if-cpt' : '')));
for (let i = 0; i < 8 && await blocked(); i++) await page.waitForTimeout(1000);
await page.waitForFunction(() => document.querySelectorAll('li[class*=ProductUnit], li.search-product').length >= 10, undefined, { timeout: 12000 }).catch(() => {});
await page.evaluate(() => window.scrollBy(0, 1200)); await page.waitForTimeout(600);
if (await blocked()) { console.log('RESULT:' + JSON.stringify({ ok: false, reason: 'captcha' })); } else {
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
    // 카드에서 필요한 것만: 도착일·배송비·리뷰 수
    const arrive = parts.find(s => /도착/.test(s) && s.length < 20) || '';
    const ship = parts.find(s => /^무료배송$|^배송비/.test(s)) || '';
    const rv = (parts.find(s => /^\\([\\d,]+\\)$/.test(s)) || '').replace(/[^\\d]/g, '');
    if (name && price && /^https:/.test(image)) out.push({ name: name.slice(0, 80), price, image, link, mall: '쿠팡', ad, info: { arrive, ship, reviews: Number(rv) || 0 } });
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
    const txt = c.innerText.replace(/\\s+/g, ' ');
    const ship = /무료배송/.test(txt) ? '무료배송' : ((txt.match(/배송비\\s?[\\d,]+원/) || [''])[0]);
    const rv = (txt.match(/리뷰\\s?([\\d,]+)/) || ['', ''])[1].replace(/,/g, '');
    const sellers = (txt.match(/판매처\\s?([\\d,]+)/) || ['', ''])[1].replace(/,/g, '');
    if (name && price && /^https:/.test(image)) out.push({ name: name.slice(0, 80), price, image, link: a.href, mall, info: { ship, reviews: Number(rv) || 0, sellers: Number(sellers) || 0 } });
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
// 저장된 결과는 파일(.cache.json)에도 남겨서, 서버를 다시 켜도 3시간 안의 결과는 다시 접속하지 않고 써요.
const CACHE_FILE = path.join(DIR, '.cache.json');
const cache = new Map();
try { for (const [k, v] of Object.entries(JSON.parse(readFileSync(CACHE_FILE, 'utf8')))) if (Date.now() - v.t < 3 * 3600e3) cache.set(k, v); } catch (e) {}
let saveTimer = 0;
const saveCache = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => { try { writeFileSync(CACHE_FILE, JSON.stringify(Object.fromEntries(cache))); } catch (e) {} }, 500); };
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
  // 너무 적게 읽힌 결과(페이지가 덜 떴을 때)는 저장하지 않아요. 다음에 다시 찾게.
  if (d.ok && d.items.length >= (src === 'coupang' ? 6 : 3)) { cache.set(key, { t: Date.now(), d }); saveCache(); }
  return d;
}

// ── 같은 물건 고르기 ──
// 함정 상품(통신사 약정폰·목업·케이스·중고·대여 등)은 빼고, 한글·영어 모델명을 같이 봐요(프로=pro, 맥스=max …).
const SKIP = /대여|렌탈|중고|리퍼|케이스|파우치|필름만|스킨|보호|통신사폰|번호이동|기기변경|약정|개통|공시지원|목업|모형|더미|진열|미개봉|\[\s*(skt|kt|lg\s*u\+?|lgu\+?)\s*\]|sk텔레콤|lg유플러스|유플러스/i;
const SYN = [['아이폰', 'iphone'], ['에어팟', 'airpods'], ['갤럭시', 'galaxy'], ['아이패드', 'ipad'], ['맥북', 'macbook'], ['애플워치', 'applewatch'],
  ['프로', 'pro'], ['맥스', 'max'], ['미니', 'mini'], ['플러스', 'plus'], ['울트라', 'ultra'], ['에어', 'air'], ['라이트', 'lite'], ['스위치', 'switch'], ['닌텐도', 'nintendo']];
const VARIANT = ['pro', 'max', 'mini', 'plus', 'ultra', 'air', 'lite', 'fe', 'se'];
// 중고 거래 판매처는 믿고 사기 어려워서 빼요.
// KREAM 같은 리셀 시세도 정가가 아니라서 빼요.
const SKIP_MALL = /번개장터|중고나라|솔드아웃|soldout|당근|아울렛중고|kream|크림/i;
// 용량·크기: 256GB, 1TB, 45mm, 13인치 …
const capOf = name => { const m = String(name).toLowerCase().replace(/\s+/g, '').match(/(\d+(?:\.\d+)?)(gb|tb|mm|인치|inch)/); return m ? m[1] + m[2].replace('inch', '인치') : ''; };
// 낱말 단위로만 바꿔요: '아이폰18' → 'iphone 18', '프로맥스' → 'pro max'. '스타라이트'처럼 낱말 가운데 든 건 그대로.
const SYN_SORTED = [...SYN].sort((a, b) => b[0].length - a[0].length);
function canonWord(w) {
  // 숫자 덩어리와 글자 덩어리로 나눠서, 글자 덩어리가 모델 낱말로만 이뤄져 있으면 바꿔요.
  const split = seg => { // '프로맥스' → ['pro','max'], 안 되면 null
    const out = []; let rest = seg;
    while (rest) { const hit = SYN_SORTED.find(([k]) => rest.startsWith(k)); if (!hit) return null; out.push(hit[1]); rest = rest.slice(hit[0].length); }
    return out;
  };
  return (w.match(/\d+|[a-z]+|[^\da-z]+/g) || [w]).map(seg => /^[\da-z]/.test(seg) ? seg : (split(seg) || [seg]).join(' ')).join(' ');
}
const canon = s => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ')
  .map(w => canonWord(w)).join(' ').replace(/([a-z])(\d)/g, '$1 $2').replace(/(\d)([a-z]{3,})/g, '$1 $2');
const tokensOf = q => canon(q).split(' ').filter(t => t && !/^(19|20)\d\d$/.test(t) && !/^\d+(p|개|세트|매|장|팩|입|ml|g|kg|cm|mm)$/.test(t));
// 같은 모델: 검색어 낱말이 모두 이름에 있고, 검색어에 없는 등급(pro·max·mini…)이 이름에 붙어 있지 않아야 해요.
function sameModel(q) {
  const toks = tokensOf(q), qset = new Set(toks);
  return name => {
    const words = canon(name).split(' '), joined = words.join('');
    const has = t => words.includes(t) || joined.includes(t);
    return toks.every(has) && !VARIANT.some(v => !qset.has(v) && words.includes(v));
  };
}
// 목록 가격엔 배송비가 빠져 있어요(핫식스 11,210원 + 배송비 10,000원). 상품 페이지처럼 배송비까지 더한 값으로 비교해요.
const shipFee = it => { const m = String(it.info?.ship || '').replace(/,/g, '').match(/배송비\s*(\d+)/); return m ? +m[1] : 0; };
const withShip = it => { const f = shipFee(it); return f ? { ...it, price: it.price + f, info: { ...it.info, ship: `배송비 ${f.toLocaleString('ko-KR')}원 포함` } } : it; };
// 신뢰 우선: 각 쇼핑몰 '랭킹 앞쪽(상위 8개)'에서 같은 모델 중 가장 싼 것. 그다음 나머지 같은 모델, 마지막으로 비슷한 것.
const TOP = 8;
function ranked(d, q, src, target = 0) {
  const fits = sameModel(q);
  const list = (d.ok ? d.items : []).map((it, i) => withShip({ ...it, src, rank: i + 1 }))
    .filter(it => !it.ad && !SKIP.test(it.name) && !SKIP_MALL.test(it.mall || '') && (!target || it.price >= target * 0.5));
  const same = list.filter(it => fits(it.name));
  const prices = same.map(it => it.price).sort((a, b) => a - b), mid = prices[Math.floor(prices.length / 2)] || 0;
  const real = same.filter(it => it.price >= mid * 0.5); // 같은 모델인데 너무 싼 건(구성품만 등) 빼요
  const top = real.filter(it => it.rank <= TOP).sort((a, b) => a.price - b.price);
  const rest = real.filter(it => it.rank > TOP).sort((a, b) => a.price - b.price);
  const near = list.filter(it => !real.includes(it));
  const real2 = [...top, ...rest];
  // 다른 쇼핑몰과 같은 용량으로 맞출 때 쓰는 함수: 그 용량 중 신뢰 우선 최저가
  const withCap = cap => real2.find(it => capOf(it.name) === cap) || null;
  return { best: top[0] || rest[0] || null, order: [...top, ...rest, ...near], withCap };
}

// 사기 전에 최저가: 쇼핑몰별 후보(신뢰 우선 순서). 앱이 '이 상품이 맞나요?'로 하나씩 물어봐요.
async function lowest(q, target, prio = false) {
  const c = ranked(await search('coupang', q, '', prio), q, 'coupang', target);
  const n = ranked(await search('naver', q, '', prio), q, 'naver', target);
  const coupang = c.order.slice(0, 6), naver = n.order.slice(0, 6);
  return { ok: !!(coupang.length || naver.length), coupang, naver };
}

// 굴비 찾기: 쿠팡·네이버 각각 '랭킹 앞쪽에서 같은 모델 중 가장 싼 것'을 고르고, 둘 중 싼 쪽부터 보여 줘요.
async function find(q, prio = false) {
  const [cd, nd] = [await search('coupang', q, '', prio), await search('naver', q, '', prio)];
  const c = ranked(cd, q, 'coupang'), n = ranked(nd, q, 'naver');
  // 공정한 비교: 검색어에 용량이 없으면, 더 싼 쪽의 용량에 맞춰 다른 쪽도 같은 용량을 찾아요.
  if (c.best && n.best && !capOf(q)) {
    const cheap = c.best.price <= n.best.price ? c.best : n.best, cap = capOf(cheap.name);
    if (cap) {
      if (capOf(c.best.name) !== cap) c.best = c.withCap(cap) || c.best;
      if (capOf(n.best.name) !== cap) n.best = n.withCap(cap) || n.best;
    }
  }
  const firsts = [c.best, n.best].filter(Boolean).sort((a, b) => a.price - b.price);
  const seen = new Set(), items = [];
  for (const it of [...firsts, ...[...c.order, ...n.order].sort((a, b) => (sameRankKey(a) - sameRankKey(b)))]) {
    const k = it.link.split('?')[0]; if (seen.has(k)) continue; seen.add(k); items.push(it); if (items.length >= 8) break;
  }
  const reason = !cd.ok && !nd.ok ? (cd.reason === 'captcha' || nd.reason === 'captcha' ? 'captcha' : 'empty') : undefined;
  return { ok: items.length > 0, items, cheapest: { coupang: c.best, naver: n.best }, reason };
}
// 나머지 후보 순서: 랭킹 앞쪽 먼저, 그 안에서 싼 순
const sameRankKey = it => (it.rank <= TOP ? 0 : 1e12) + it.price;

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
