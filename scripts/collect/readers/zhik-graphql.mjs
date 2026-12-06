// Reader for Zhik's public store data feed (Magento GraphQL, US store).
// Lists every jacket in one Zhik category and returns one tidy record per jacket (one per colour, as Zhik lists them).
// Throws when the answer has an unexpected shape, so a changed feed is flagged instead of saved.
import { fetchJson } from '../http.mjs';

const MAX_PHOTOS = 6;

export const QUERY = `query($cat:String,$page:Int){products(filter:{category_uid:{eq:$cat}},pageSize:100,currentPage:$page){
  total_count page_info{current_page total_pages}
  items{
    __typename sku name url_key stock_status
    price_range{minimum_price{regular_price{value currency} final_price{value currency}}}
    media_gallery{url label position disabled}
    ... on ConfigurableProduct{variants{product{sku stock_status} attributes{code label}}}
  }
}}`;

export function parse(json, source) {
  if (json?.errors?.length) throw new Error(`Zhik feed returned errors: ${json.errors.map((e) => e.message).join('; ')}`);
  const items = json?.data?.products?.items;
  if (!Array.isArray(items)) throw new Error('Zhik feed answer has an unexpected shape (no data.products.items)');
  return items.map((it) => {
    const min = it.price_range?.minimum_price;
    const sizes = Object.fromEntries((it.variants || []).map((v) => [
      v.attributes?.find((a) => a.code === 'size')?.label || v.product?.sku, v.product?.stock_status === 'IN_STOCK' ? 'in stock' : 'out of stock',
    ]));
    return {
      p: `zhik-${String(it.sku).toLowerCase()}`,
      sku: it.sku,
      name: it.name,
      url: `${source.productUrlBase}${it.url_key}.html`,
      currency: min?.final_price?.currency ?? null,
      price: min?.final_price?.value ?? null,
      regularPrice: min?.regular_price?.value ?? null,
      inStock: it.stock_status === 'IN_STOCK',
      sizes,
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
