// 쿠팡 상품 정보를 가져오는 함수. 받은 값은 저장하지 않고 바로 돌려줘요.
//  ?q=이름  → 쿠팡 파트너스 오픈 API 상품 검색(상위 5개). 결과 링크는 파트너스 링크예요.
//            키는 Vercel 환경 변수 COUPANG_ACCESS_KEY, COUPANG_SECRET_KEY 에 넣어 두세요 (코드에 직접 적지 마세요).
//            키가 없으면 { ok:false, reason:'no-key' }.
//  ?url=링크 → 상품 페이지에서 이름·사진·가격을 읽어요. 쿠팡이 서버 접속을 막으면 { ok:false } 이고, 앱은 직접 넣기로 이어가요.
const crypto = require('crypto');
const HOST = 'https://api-gateway.coupang.com';
const SEARCH = '/v2/providers/affiliate_open_api/apis/openapi/products/search';
function signed(method, path, query, ak, sk) {
  const d = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '').slice(2); // yyMMddTHHmmssZ
  const sig = crypto.createHmac('sha256', sk).update(d + method + path + query).digest('hex');
  return `CEA algorithm=HmacSHA256, access-key=${ak}, signed-date=${d}, signature=${sig}`;
}
async function search(q, res) {
  const ak = process.env.COUPANG_ACCESS_KEY, sk = process.env.COUPANG_SECRET_KEY;
  if (!ak || !sk) return res.status(200).end(JSON.stringify({ ok: false, reason: 'no-key' }));
  try {
    const query = `keyword=${encodeURIComponent(q)}&limit=5`;
    const r = await fetch(`${HOST}${SEARCH}?${query}`, { headers: { Authorization: signed('GET', SEARCH, query, ak, sk), 'Content-Type': 'application/json;charset=UTF-8' } });
    const j = await r.json();
    const items = (j?.data?.productData || []).map(p => ({
      name: String(p.productName || ''), price: Number(p.productPrice) || 0,
      image: /^https:\/\//.test(p.productImage || '') ? p.productImage : '', url: String(p.productUrl || ''),
    })).filter(p => p.name && p.price && p.image).slice(0, 5);
    if (!items.length) return res.status(200).end(JSON.stringify({ ok: false, reason: String(j?.rCode) === '0' ? 'empty' : 'api-error' }));
    return res.status(200).end(JSON.stringify({ ok: true, items }));
  } catch (e) {
    return res.status(200).end(JSON.stringify({ ok: false, reason: 'fetch-failed' }));
  }
}
const ALLOWED = /^(link\.coupang\.com|(www\.|m\.)?coupang\.com|coupa\.ng)$/i;
const pick = (html, re) => { const m = html.match(re); return m ? m[1] : ''; };
const unhtml = s => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const q = String(req.query?.q || '').trim().slice(0, 50);
  if (q) return search(q, res);
  let u;
  try { u = new URL(String(req.query?.url || '').trim()); } catch (e) { return res.status(200).end(JSON.stringify({ ok: false, reason: 'bad-url' })); }
  if (u.protocol !== 'https:' || !ALLOWED.test(u.hostname)) return res.status(200).end(JSON.stringify({ ok: false, reason: 'not-coupang' }));
  try {
    const r = await fetch(u.href, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
        'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'ko-KR,ko;q=0.9',
      },
    });
    const final = new URL(r.url);
    if (!ALLOWED.test(final.hostname)) throw new Error('redirected-away');
    const html = (await r.text()).slice(0, 800000);
    const name = unhtml(pick(html, /property=["']og:title["'][^>]*content=["']([^"']+)/i) || pick(html, /content=["']([^"']+)["'][^>]*property=["']og:title/i));
    let image = unhtml(pick(html, /property=["']og:image["'][^>]*content=["']([^"']+)/i) || pick(html, /content=["']([^"']+)["'][^>]*property=["']og:image/i));
    if (image.startsWith('//')) image = 'https:' + image;
    const priceTxt = pick(html, /class=["'][^"']*total-price[^"']*["'][^>]*>\s*<strong>\s*([\d,]+)/i)
      || pick(html, /"finalPrice"\s*:\s*"?([\d,]+)/i) || pick(html, /"salePrice"\s*:\s*"?([\d,]+)/i)
      || pick(html, /property=["']product:price:amount["'][^>]*content=["']([\d.,]+)/i);
    const price = Number(String(priceTxt).replace(/[^\d]/g, '')) || 0;
    if (!name && !image) throw new Error('empty');
    return res.status(200).end(JSON.stringify({ ok: true, name: name.replace(/\s*-\s*쿠팡!?\s*$/, ''), image: /^https:\/\//.test(image) ? image : '', price }));
  } catch (e) {
    return res.status(200).end(JSON.stringify({ ok: false, reason: 'fetch-failed' }));
  }
};
