// 쿠팡 상품 링크(link.coupang.com/… 또는 coupang.com/vp/products/…)에서 이름·사진·가격을 읽어 오는 함수.
// 쿠팡은 서버에서 여는 걸 막을 때가 많아요. 못 읽으면 { ok:false } 를 돌려주고, 앱은 직접 넣기로 이어가요.
// 받은 값은 저장하지 않고 바로 돌려줘요.
const ALLOWED = /^(link\.coupang\.com|(www\.|m\.)?coupang\.com|coupa\.ng)$/i;
const pick = (html, re) => { const m = html.match(re); return m ? m[1] : ''; };
const unhtml = s => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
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
