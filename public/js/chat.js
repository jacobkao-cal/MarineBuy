// Marine Buy AI chat panel on the My Likes page (right-hand "Think it through" column).
// Uses Google Gemini through the local server (POST /api/research-chat) when a key is configured there;
// otherwise (e.g. on GitHub Pages) it answers with the on-device engine in chat-engine.js. Both answer only from recorded data.
import { reply, newProfile, profileFromAccount } from './chat-engine.js';
import { current as currentAccount } from './accounts.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KEY = 'marinebuy:chat';
let ctx = null, profile = null, log = [], gemini = null, busy = false, owner;
const $ = (s) => document.querySelector(s);
// The chat starts from the signed-in sailor's saved profile (sailing type, cut, priorities, body measurements).
const account = () => { try { return currentAccount(); } catch { return null; } };
const fresh = () => profileFromAccount(account()?.onboarding?.data);
function load() {
  const id = account()?.id || 'guest'; if (owner === id && profile) return; owner = id;
  try { const d = JSON.parse(sessionStorage.getItem(`${KEY}:${id}`) || 'null'); profile = d?.profile || fresh(); log = d?.log || []; } catch { profile = fresh(); log = []; }
}
const save = () => { try { sessionStorage.setItem(`${KEY}:${owner}`, JSON.stringify({ profile, log: log.slice(-30) })); } catch { /* ignore */ } };
const START_CHIPS = ['Which one fits me best?', 'What size should I get?', 'Coastal cruising in the Bay, under $600'];

export function html() {
  return `<section class="ai-chat" aria-labelledby="ai-chat-title"><div class="ai-head"><span class="ai-avatar" aria-hidden="true">✦</span><div><h3 id="ai-chat-title">Ask Marine Buy AI</h3><span class="ai-status"><i aria-hidden="true"></i>Online · knows your shortlist</span></div><button type="button" class="text-button ai-reset" id="ai-reset">New chat</button></div>
  <div class="ai-log" id="ai-log" role="log" aria-live="polite" aria-label="Chat with Marine Buy AI"></div>
  <div class="ai-chips" id="ai-chips"></div>
  <form class="ai-form" id="ai-form"><label class="vh" for="ai-input">Ask about your jackets</label><input id="ai-input" autocomplete="off" maxlength="500" placeholder="e.g. I race dinghies, budget $300"><button type="submit" class="btn" aria-label="Send">➤</button></form>
  <p class="ai-foot">Answers use only the recorded specs and prices for your jackets. Always check fit and price at the retailer.</p></section>`;
}
function introProfile() {
  const p = profile, b = p.body, u = p.unit, L = (cm) => u === 'cm' ? `${Math.round(cm)} cm` : `${Math.round(cm / 2.54)} in`, bits = [];
  if (p.sailing) bits.push(`you sail ${p.dinghy ? 'dinghies' : p.sailing.toLowerCase()}`);
  if (p.cut) bits.push(`you prefer a ${p.cut === 'womens' ? 'women’s' : 'men’s'} cut`);
  const m = [b.heightCm && (u === 'cm' ? `${Math.round(b.heightCm)} cm tall` : `${Math.floor(Math.round(b.heightCm / 2.54) / 12)}′${Math.round(b.heightCm / 2.54) % 12}″ tall`), b.chestCm && `chest ${L(b.chestCm)}`, b.hipsCm && `hips ${L(b.hipsCm)}`].filter(Boolean);
  if (m.length) bits.push(m.join(', '));
  return bits.length < 2 ? bits.join('') : `${bits.slice(0, -1).join(', ')} and ${bits[bits.length - 1]}`;
}
function bubble(m) {
  const text = esc(m.text).replace(/\n/g, '<br>');
  const links = (m.productIds || []).map((id) => ctx?.products.find((p) => p.id === id)).filter(Boolean)
    .map((p) => `<span class="ai-product-row"><a class="ai-product" href="${ctx.url(ctx.route, '/p/' + p.id)}">${esc(p.name)} →</a>${ctx.liked().some((q) => q.id === p.id) ? '' : ctx.likeBtn(p.id)}</span>`).join('');
  return `<div class="ai-msg ai-${m.role}">${m.role === 'bot' ? '<span class="ai-mini" aria-hidden="true">✦</span>' : ''}<div class="ai-bubble">${text}${links ? `<div class="ai-links">${links}</div>` : ''}</div></div>`;
}
function draw(typing = false) {
  const el = $('#ai-log'); if (!el) return;
  const n = pool().length, known = profile?.fromProfile ? introProfile() : '';
  const intro = { role: 'bot', text: `Hi${account()?.displayName ? ' ' + account().displayName.split(' ')[0] : ''}, I’m your sailing gear assistant. ${known ? `From your profile I know ${known}. ` : ''}Tell me where and how you sail, your budget, fit or favourite colour, and I’ll tell you which of your ${n ? n + ' ' : ''}liked jackets fits you best, and in which size.` };
  el.innerHTML = [intro, ...log].map(bubble).join('') + (typing ? '<div class="ai-msg ai-bot"><span class="ai-mini" aria-hidden="true">✦</span><div class="ai-bubble ai-typing" aria-label="Assistant is typing"><i></i><i></i><i></i></div></div>' : '');
  el.scrollTop = el.scrollHeight;
  const chips = log.length ? (log[log.length - 1].chips || []) : START_CHIPS;
  $('#ai-chips').innerHTML = typing ? '' : chips.map((c) => `<button type="button" data-ai-chip="${esc(c)}">${esc(c)}</button>`).join('');
}
// Jackets in play: the ones ticked for comparison, otherwise every liked jacket.
function pool() { if (!ctx) return []; const s = ctx.selected(); return s.length ? s : ctx.liked(); }
async function askGemini(text, products) {
  if (gemini === false) return null;
  try {
    if (gemini === null) { const r = await fetch(new URL('api/research-chat/status', document.baseURI)); gemini = r.ok && (await r.json()).configured === true; if (!gemini) return null; }
    const r = await fetch(new URL('api/research-chat', document.baseURI), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ productIds: products.slice(0, 4).map((p) => p.id), priorities: ctx.priorities(), message: text, history: log.slice(-6).map((m) => ({ role: m.role === 'bot' ? 'assistant' : 'user', text: m.text })) }) });
    if (!r.ok) return null;
    const j = await r.json();
    return { text: [j.answer, j.followUpQuestion].filter(Boolean).join(' '), chips: j.followUpOptions || [], productIds: j.referencedProductIds || [] };
  } catch { gemini = false; return null; }
}
async function send(text) {
  text = String(text || '').trim(); if (!text || busy) return;
  busy = true; log.push({ role: 'user', text }); draw(true);
  const products = pool(), started = Date.now();
  let r = products.length >= 1 ? await askGemini(text, products) : null;
  if (!r) { const local = reply(text, profile, { products, catalog: ctx.products, offers: ctx.offers, sizeCharts: ctx.sizeCharts || [] }); profile = local.profile; r = local; }
  const wait = Math.max(0, 650 + Math.min(900, r.text.length * 4) - (Date.now() - started)); // natural "thinking" pause
  await new Promise((res) => setTimeout(res, wait));
  log.push({ role: 'bot', text: r.text, chips: r.chips, productIds: r.productIds }); save(); busy = false; draw();
  ctx.live?.('Marine Buy AI replied: ' + r.text);
}
export function mount(context) { ctx = context; load(); draw(); }
export function start() {
  document.addEventListener('submit', (e) => { if (e.target.id !== 'ai-form') return; e.preventDefault(); const i = $('#ai-input'); const v = i.value; i.value = ''; send(v); i.focus(); });
  document.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-ai-chip]'); if (chip) { send(chip.dataset.aiChip); return; }
    if (e.target.closest('#ai-reset')) { log = []; profile = fresh(); save(); draw(); $('#ai-input')?.focus(); }
  });
}
