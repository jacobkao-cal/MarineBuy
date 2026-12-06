// Reader for Zhik's public store data feed (Magento GraphQL, US store).
// Lists every jacket in one Zhik category and returns one tidy record per jacket (one per colour, as Zhik lists them).
// Throws when the answer has an unexpected shape, so a changed feed is flagged instead of saved.
import { fetchJson } from '../http.mjs';

const MAX_PHOTOS = 6;

export const QUERY = `query($cat:String,$page:Int){products(filter:{category_uid:{eq:$cat}},pageSize:100,currentPage:$page){
  total_count page_info{current_page total_pages}
  items{
    sku name url_key
    price_range{minimum_price{regular_price{value currency} final_price{value currency}}}
    media_gallery{url label position disabled}
    stats_data{label} description{html}
  }
}}`;

// Jacket facts for the comparison, from Zhik's own feature list and stated ratings. Only what Zhik states;
// anything missing stays out (the site shows "Not provided"). Zhik publishes no garment weights.
export function specOf(labels = [], html = '') {
  const spec = {}, pick = (re) => labels.filter((l) => re.test(l));
  const figure = (re) => labels.map((l) => l.match(re)?.[0]).find(Boolean);
  const kk = html.match(/\b(\d+)K\s*\/\s*(\d+)K\b/); // e.g. "a 15K/15K waterproof and breathability rating"
  const wp = figure(/[\d,]+\s?mm/i), br = figure(/[\d,]+\s?MVTR|RET\s*<\s*\d+/i);
  if (wp) spec.wp = `${wp.replace(/\s/g, '')} (Zhik claim)`;
  else if (kk) spec.wp = `${kk[1]}K rating (Zhik claim; unit not stated)`;
  else if (labels.includes('Waterproof')) spec.wp = 'Waterproof (Zhik claim; no figure published)';
  if (br) spec.br = `${br} (Zhik claim)`;
  else if (kk) spec.br = `${kk[2]}K rating (Zhik claim; unit not stated)`;
  else if (pick(/breathab/i).length) spec.br = 'Breathable (Zhik claim; no figure published)';
  const con = pick(/layer|seam|membrane/i), hood = pick(/hood|visor/i);
  if (con.length) spec.con = con.join(', ');
  if (hood.length) spec.hood = hood.join(', ');
  return spec;
}

export function parse(json, source) {
  if (json?.errors?.length) throw new Error(`Zhik feed returned errors: ${json.errors.map((e) => e.message).join('; ')}`);
  const items = json?.data?.products?.items;
  if (!Array.isArray(items)) throw new Error('Zhik feed answer has an unexpected shape (no data.products.items)');
  return items.map((it) => {
    const min = it.price_range?.minimum_price;
    return {
      p: `zhik-${String(it.sku).toLowerCase()}`,
      sku: it.sku,
      name: it.name,
      url: `${source.productUrlBase}${it.url_key}.html`,
      currency: min?.final_price?.currency ?? null,
      price: min?.final_price?.value ?? null,
      regularPrice: min?.regular_price?.value ?? null,
      spec: specOf((it.stats_data || []).map((s) => s.label).filter(Boolean), it.description?.html || ''),
      // Photos in Zhik's own order, skipping ones Zhik has switched off; Zhik's descriptions become the alt text.
      images: (it.media_gallery || []).filter((m) => !m.disabled && /^https:\/\//.test(m.url || ''))
        .sort((a, b) => (a.position ?? 99) - (b.position ?? 99)).slice(0, MAX_PHOTOS)
        .map((m) => ({ url: m.url.split('?')[0], alt: m.label || it.name })),
    };
  });
}

export async function read(source, opts = {}) {
  const all = [];
  for (let page = 1, pages = 1; page <= pages && page <= 10; page++) {
    const json = await fetchJson(source.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Store: source.store },
      body: JSON.stringify({ query: QUERY, variables: { cat: source.category, page } }),
    }, opts);
    all.push(...parse(json, source));
    pages = json.data.products.page_info?.total_pages || 1;
  }
  return all;
}
