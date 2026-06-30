// l.hy.ws — URL shortener on Cloudflare Workers + KV.
// Fully open (no auth) by design; URL-scheme validation is kept as a safety boundary.

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const MAX_URL = 2048;

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function genCode(len = 6) {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let s = "";
  for (const b of bytes) s += BASE62[b % 62];
  return s;
}

// Reject anything but http/https — blocks javascript:/data: and XSS via stored URLs.
function validateUrl(raw) {
  if (typeof raw !== "string" || raw.length > MAX_URL) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  return u.href;
}

async function uniqueCode(env) {
  for (let i = 0; i < 5; i++) {
    const code = genCode();
    if (!(await env.LINKS.get(code))) return code;
  }
  return genCode(8); // astronomically unlikely; longer code as a fallback
}

// KV native expiration requires the timestamp to be >= 60s out. Below that we
// rely solely on the logical `expires` check at read time.
function putOpts(expires) {
  if (!expires) return {};
  const ttl = Math.floor((expires - Date.now()) / 1000);
  return ttl >= 60 ? { expiration: Math.floor(expires / 1000) } : {};
}

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

const htmlResponse = (body, status = 200) =>
  new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/" || path === "") return htmlResponse(homePage());
    if (path === "/favicon.ico") return new Response(null, { status: 204 });
    if (path === "/api/shorten" && request.method === "POST") return shorten(request, env, url);

    // bit.ly-style stats: /<code>+
    if (path.length > 2 && path.endsWith("+")) {
      return statsResponse(path.slice(1, -1), env, url);
    }

    // redirect: /<code>
    if (path.length > 1) {
      return redirect(path.slice(1), env, ctx);
    }

    return htmlResponse(notFoundPage(), 404);
  },
};

async function shorten(request, env, url) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid request body" }, 400);
  }

  const href = validateUrl(body.url);
  if (!href) return json({ error: "Enter a valid http(s) URL" }, 400);

  const days = Number(body.expiresInDays);
  const expires = days > 0 ? Date.now() + days * 86400000 : null;

  const code = await uniqueCode(env);
  const rec = { url: href, created: Date.now(), expires, clicks: 0 };
  await env.LINKS.put(code, JSON.stringify(rec), putOpts(expires));

  return json({ code, shortUrl: `${url.origin}/${code}`, url: href, expires });
}

async function redirect(code, env, ctx) {
  const raw = await env.LINKS.get(code);
  if (!raw) return htmlResponse(notFoundPage(), 404);

  const rec = JSON.parse(raw);
  if (rec.expires && Date.now() > rec.expires) return htmlResponse(notFoundPage(), 404);

  // ponytail: KV counter, last-write-wins + ~1 write/s per key — fine for personal
  // scale; concurrent hits may undercount. Durable Object / Analytics Engine if traffic grows.
  ctx.waitUntil(
    (async () => {
      rec.clicks = (rec.clicks || 0) + 1;
      await env.LINKS.put(code, JSON.stringify(rec), putOpts(rec.expires));
    })()
  );

  return new Response(null, {
    status: 302,
    headers: { Location: rec.url, "Cache-Control": "no-store" },
  });
}

async function statsResponse(code, env, url) {
  const raw = await env.LINKS.get(code);
  if (!raw) return htmlResponse(notFoundPage(), 404);
  const rec = JSON.parse(raw);
  const expired = rec.expires && Date.now() > rec.expires;
  return htmlResponse(statsPage(code, rec, expired, url.origin));
}

// ---------------------------------------------------------------- views

const STYLES = `
*{box-sizing:border-box}
html,body{height:100%}
:root{
  --bg:#ffffff;--surface-grouped:#f2f2f7;
  --text:#1d1d1f;--text-secondary:rgba(60,60,67,.78);--text-tertiary:rgba(60,60,67,.55);
  --system-blue:#007aff;--system-red:#ff3b30;
  --material:rgba(255,255,255,.72);--material-thin:rgba(255,255,255,.6);
  --blob-a:#007aff;--blob-b:#af52de;--blob-op:.45;
}
@media (prefers-color-scheme:dark){
  :root{
    --bg:#000000;--surface-grouped:#2c2c2e;
    --text:#f5f5f7;--text-secondary:rgba(235,235,245,.6);--text-tertiary:rgba(235,235,245,.32);
    --material:rgba(40,40,42,.62);--material-thin:rgba(28,28,30,.55);
    --blob-op:.35;
  }
}
body{
  margin:0;color:var(--text);background:var(--bg);
  font-family:-apple-system,"SF Pro Text","SF Pro Display",system-ui,sans-serif;
  font-optical-sizing:auto;-webkit-font-smoothing:antialiased;
  min-height:100%;
}
body.center{
  display:grid;place-items:center;
  padding:max(24px,env(safe-area-inset-top)) max(24px,env(safe-area-inset-right)) max(24px,env(safe-area-inset-bottom)) max(24px,env(safe-area-inset-left));
}
body.page{display:flex;flex-direction:column}
.bg{position:fixed;inset:0;z-index:-1;overflow:hidden;background:var(--bg)}
.bg::before,.bg::after{content:"";position:absolute;width:62vmax;height:62vmax;border-radius:50%;filter:blur(80px);opacity:var(--blob-op)}
.bg::before{background:var(--blob-a);top:-22vmax;left:-12vmax}
.bg::after{background:var(--blob-b);bottom:-26vmax;right:-16vmax}
.card{
  width:100%;max-width:440px;padding:32px;border-radius:16px;
  background:var(--material);
  -webkit-backdrop-filter:blur(30px) saturate(180%);
  backdrop-filter:blur(30px) saturate(180%);
}
h1{font-size:34px;font-weight:700;letter-spacing:-.02em;margin:0 0 4px}
.sub{font-size:15px;color:var(--text-secondary);margin:0 0 8px}
label{display:block;font-size:13px;font-weight:500;color:var(--text-secondary);margin:20px 0 6px}
input,select{
  width:100%;font:inherit;font-size:17px;color:var(--text);
  background:var(--surface-grouped);border:none;border-radius:10px;
  padding:11px 14px;outline:none;appearance:none;-webkit-appearance:none;
}
input:focus,select:focus{box-shadow:0 0 0 4px rgba(0,122,255,.18)}
button.primary{
  width:100%;margin-top:24px;font:inherit;font-size:17px;font-weight:600;
  color:#fff;background:var(--system-blue);border:none;border-radius:12px;
  padding:12px 20px;cursor:pointer;transition:opacity .15s;
}
button.primary:active{opacity:.85}
button.primary:disabled{opacity:.5;cursor:default}
.result{margin-top:24px;display:none}
.result.show{display:block}
.row{display:flex;gap:8px;align-items:center;background:var(--surface-grouped);border-radius:10px;padding:8px 8px 8px 14px}
.row a{flex:1;font-size:17px;font-weight:500;color:var(--system-blue);text-decoration:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.copy{font:inherit;font-size:13px;font-weight:600;color:var(--system-blue);background:transparent;border:none;border-radius:8px;padding:8px 12px;cursor:pointer}
.qr{display:flex;justify-content:center;margin-top:20px}
.qr img{width:168px;height:168px;border-radius:12px;background:#fff;padding:10px;display:block}
.meta{margin-top:14px;font-size:13px;color:var(--text-tertiary);text-align:center}
.meta a{color:var(--text-secondary)}
.error{display:none;color:var(--system-red);font-size:13px;margin-top:12px}
.error.show{display:block}
dl{margin:20px 0 0}
dt{font-size:13px;color:var(--text-tertiary);margin-top:14px}
dd{margin:2px 0 0;font-size:17px;word-break:break-all}
.big{font-size:44px;font-weight:700;letter-spacing:-.02em;margin:0}

/* ---- landing layout ---- */
.nav{position:sticky;top:0;z-index:10;background:var(--material-thin);
  -webkit-backdrop-filter:blur(30px) saturate(180%);backdrop-filter:blur(30px) saturate(180%)}
.nav-in{max-width:960px;margin:0 auto;height:54px;display:flex;align-items:center;justify-content:space-between;
  padding:0 max(20px,env(safe-area-inset-right)) 0 max(20px,env(safe-area-inset-left))}
.brand{font-size:19px;font-weight:600;letter-spacing:-.01em}
.nav-tag{font-size:13px;color:var(--text-tertiary)}
.wrap{width:100%;max-width:560px;margin:0 auto;padding:0 24px}
.hero{text-align:center;padding:72px 0 32px}
.hero h1{font-size:52px;line-height:1.04;font-weight:700;letter-spacing:-.03em;margin:0 0 16px}
.hero p{font-size:19px;line-height:1.45;color:var(--text-secondary);margin:0 auto;max-width:30em}
.panel{background:var(--material);border-radius:18px;padding:28px;
  -webkit-backdrop-filter:blur(30px) saturate(180%);backdrop-filter:blur(30px) saturate(180%)}
.features{width:100%;max-width:960px;margin:0 auto;padding:56px 24px 8px;
  display:grid;grid-template-columns:repeat(3,1fr);gap:16px}
.feature{background:var(--material);border-radius:16px;padding:24px;
  -webkit-backdrop-filter:blur(20px) saturate(180%);backdrop-filter:blur(20px) saturate(180%)}
.feature .ic{width:44px;height:44px;border-radius:12px;background:var(--surface-grouped);
  display:grid;place-items:center;color:var(--text)}
.feature .ic svg{width:24px;height:24px;display:block}
.feature h3{font-size:17px;font-weight:600;letter-spacing:-.01em;margin:16px 0 6px}
.feature p{font-size:15px;line-height:1.45;color:var(--text-secondary);margin:0}
.foot{margin-top:auto;text-align:center;padding:40px 24px max(40px,env(safe-area-inset-bottom));
  font-size:13px;color:var(--text-tertiary)}
.foot a{color:var(--text-secondary);text-decoration:none}
@media (max-width:720px){
  .features{grid-template-columns:1fr;padding-top:40px}
  .hero{padding:48px 0 28px}
  .hero h1{font-size:38px}
  .hero p{font-size:17px}
}
`;

function shell(title, inner, { extraHead = "", bodyClass = "center" } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>${esc(title)}</title><style>${STYLES}</style>${extraHead}</head>
<body class="${bodyClass}"><div class="bg"></div>${inner}</body></html>`;
}

function homePage() {
  const app = `
const f=document.getElementById('f'),out=document.getElementById('out'),err=document.getElementById('err');
f.addEventListener('submit',async e=>{
  e.preventDefault();err.classList.remove('show');
  const btn=f.querySelector('button');btn.disabled=true;btn.textContent='Shortening…';
  try{
    const r=await fetch('/api/shorten',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({url:document.getElementById('url').value,expiresInDays:Number(document.getElementById('exp').value)})});
    const d=await r.json();
    if(!r.ok)throw new Error(d.error||'Something went wrong');
    const a=document.getElementById('su');a.textContent=d.shortUrl;a.href=d.shortUrl;
    document.getElementById('meta').innerHTML=(d.expires?'Expires '+new Date(d.expires).toLocaleDateString():'Never expires')+' · <a href="'+d.shortUrl+'+">stats</a>';
    const q=document.getElementById('qr');q.innerHTML='';
    if(typeof qrcode!=='undefined'){const g=qrcode(0,'M');g.addData(d.shortUrl);g.make();q.innerHTML=g.createImgTag(5,8);}
    out.classList.add('show');
  }catch(ex){err.textContent=ex.message;err.classList.add('show');}
  finally{btn.disabled=false;btn.textContent='Shorten';}
});
document.getElementById('cp').addEventListener('click',async()=>{
  try{await navigator.clipboard.writeText(document.getElementById('su').textContent);
    const c=document.getElementById('cp');c.textContent='Copied';setTimeout(()=>c.textContent='Copy',1200);}catch{}
});`;

  const inner = `<header class="nav"><div class="nav-in">
  <span class="brand">l.hy.ws</span><span class="nav-tag">URL shortener</span>
</div></header>
<main class="wrap">
<section class="hero">
  <h1>Short links,<br>beautifully simple.</h1>
  <p>Paste a long URL and get a tidy l.hy.ws link — with a QR code, click tracking, and an optional expiry.</p>
</section>
<section class="panel">
<form id="f">
  <label for="url">Destination URL</label>
  <input id="url" type="url" inputmode="url" placeholder="https://example.com/very/long/path" required autofocus>
  <label for="exp">Expires</label>
  <select id="exp">
    <option value="0">Never</option>
    <option value="1">After 1 day</option>
    <option value="7">After 7 days</option>
    <option value="30">After 30 days</option>
    <option value="365">After 1 year</option>
  </select>
  <button class="primary" type="submit">Shorten</button>
  <p id="err" class="error"></p>
</form>
<div id="out" class="result">
  <div class="row"><a id="su" target="_blank" rel="noopener"></a><button id="cp" class="copy" type="button">Copy</button></div>
  <div id="qr" class="qr"></div>
  <p id="meta" class="meta"></p>
</div>
</section>
</main>
<section class="features">
  <div class="feature">
    <div class="ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18M6 21V11M12 21V5M18 21v-7"/></svg></div>
    <h3>Click analytics</h3>
    <p>Every link counts its opens. Add a <b>+</b> to any short link to see its stats.</p>
  </div>
  <div class="feature">
    <div class="ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 14h3v3M21 14v.01M14 21h.01M21 18v3h-3" stroke-linecap="round"/></svg></div>
    <h3>Instant QR codes</h3>
    <p>A scannable code is generated for every link, ready to share or print.</p>
  </div>
  <div class="feature">
    <div class="ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></div>
    <h3>Set an expiry</h3>
    <p>Make links self-destruct after a day, a week, or a year — or keep them forever.</p>
  </div>
</section>
<footer class="foot"><p>Free &amp; open · running on Cloudflare Workers</p></footer>`;

  const qrLib = `<script src="https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js" integrity="sha384-8FWZA6BGMXhsfO+BLtrJK0We6gg5o1JyO8xQm6peWDEUs17ACA5ziE/NIAkl9z2k" crossorigin="anonymous"></script>`;
  return shell("l.hy.ws — short links", inner, { extraHead: qrLib, bodyClass: "page" }).replace(
    "</body>",
    `<script>${app}</script></body>`
  );
}

function statsPage(code, rec, expired, origin) {
  const shortUrl = `${origin}/${esc(code)}`;
  const inner = `<main class="card">
<p class="sub" style="margin-bottom:4px">l.hy.ws/${esc(code)}${expired ? " · expired" : ""}</p>
<p class="big">${rec.clicks || 0}</p>
<p class="sub">${(rec.clicks || 0) === 1 ? "click" : "clicks"}</p>
<dl>
  <dt>Destination</dt><dd><a href="${esc(rec.url)}" target="_blank" rel="noopener" style="color:var(--system-blue);text-decoration:none">${esc(rec.url)}</a></dd>
  <dt>Created</dt><dd>${new Date(rec.created).toLocaleString()}</dd>
  <dt>Expires</dt><dd>${rec.expires ? new Date(rec.expires).toLocaleString() : "Never"}</dd>
</dl>
<p class="meta"><a href="/">← new link</a></p>
</main>`;
  return shell(`${code} · stats`, inner);
}

function notFoundPage() {
  const inner = `<main class="card" style="text-align:center">
<p class="big">404</p>
<p class="sub">This short link doesn’t exist or has expired.</p>
<button class="primary" type="button" onclick="location.href='/'">Create a link</button>
</main>`;
  return shell("Not found · l.hy.ws", inner);
}
