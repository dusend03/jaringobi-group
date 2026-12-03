// 굴비 달기 → 네이버 쇼핑 검색. 맥 검색 서버(mac-bridge)가 꺼져 있을 때 쓰는 대신 길이에요.
// 네이버 쇼핑 검색 오픈 API를 써요. 키는 Vercel 환경 변수 NAVER_CLIENT_ID, NAVER_CLIENT_SECRET (api/price.js와 같은 키).
// 키가 없으면 { ok:false } 를 돌려주고, 앱은 '직접 작성하기'로 안내해요. 광고·제휴 링크가 아니에요.
module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const id = process.env.NAVER_CLIENT_ID, secret = process.env.NAVER_CLIENT_SECRET;
  const q = String(req.query?.q || '').trim().slice(0, 60);
  if (!id || !secret || !q) return res.status(200).end(JSON.stringify({ ok: false, reason: !q ? 'no-query' : 'no-key' }));
  try {
    const r = await fetch(`https://openapi.naver.com/v1/search/shop.json?query=${encodeURIComponent(q)}&display=30&sort=sim`, {
      headers: { 'X-Naver-Client-Id': id, 'X-Naver-Client-Secret': secret },
    });
    const strip = s => String(s || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"');
    const items = ((await r.json())?.items || [])
      .filter(it => Number(it.productType) >= 1 && Number(it.productType) <= 3)
      .map(it => ({ name: strip(it.title).slice(0, 80), price: Number(it.lprice) || 0, image: it.image, link: it.link, mall: strip(it.mallName) || '네이버 쇼핑' }))
      .filter(it => it.price && /^https:/.test(it.image || ''));
    return res.status(200).end(JSON.stringify({ ok: items.length > 0, src: 'naver', items, reason: items.length ? undefined : 'empty' }));
  } catch (e) {
    return res.status(200).end(JSON.stringify({ ok: false, reason: 'fetch-failed' }));
  }
};
