// Reader for Zhik's public store data feed (Magento GraphQL, US store).
// Returns one tidy record per target item, or { p, missing: true } when the feed no longer lists it.
// Throws when the answer has an unexpected shape, so a changed feed is flagged instead of saved.
import { fetchJson } from '../http.mjs';

export const QUERY = `query($keys:[String]){products(filter:{url_key:{in:$keys}},pageSize:20){items{
  __typename sku name url_key stock_status
  price_range{minimum_price{regular_price{value currency} final_price{value currency}}}
  media_gallery{url label}
  ... on ConfigurableProduct{variants{product{sku stock_status} attributes{code label}}}
}}}`;

export function parse(json, source) {
  const items = json?.data?.products?.items;
  if (json?.errors?.length) throw new Error(`Zhik feed returned errors: ${json.errors.map((e) => e.message).join('; ')}`);
  if (!Array.isArray(items)) throw new Error('Zhik feed answer has an unexpected shape (no data.products.items)');
  return source.items.map((t) => {
    const it = items.find((x) => x.url_key === t.urlKey);
    if (!it) return { p: t.p, missing: true };
    const min = it.price_range?.minimum_price;
    const sizes = Object.fromEntries((it.variants || []).map((v) => [
      v.attributes?.find((a) => a.code === 'size')?.label || v.product?.sku, v.product?.stock_status === 'IN_STOCK' ? 'in stock' : 'out of stock',
    ]));
    return {
      p: t.p,
      sku: it.sku,
      name: it.name,
      url: t.url,
      currency: min?.final_price?.currency ?? null,
      price: min?.final_price?.value ?? null,
      regularPrice: min?.regular_price?.value ?? null,
      inStock: it.stock_status === 'IN_STOCK',
      sizes,
      images: (it.media_gallery || []).map((m) => m.url?.split('?')[0]).filter(Boolean),
    };
  });
}

export async function read(source, opts = {}) {
  const json = await fetchJson(source.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Store: source.store },
    body: JSON.stringify({ query: QUERY, variables: { keys: source.items.map((t) => t.urlKey) } }),
  }, opts);
  return parse(json, source);
}
