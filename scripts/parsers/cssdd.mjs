// Centre de services scolaire des Découvreurs : lit la bannière « Alerte tempête » et les articles
// « Suspension des activités du … » de https://www.cssdd.gouv.qc.ca/nouvelles/ — sans IA, par règles simples.
const MONTHS = {janvier:1,fevrier:2,mars:3,avril:4,mai:5,juin:6,juillet:7,aout:8,septembre:9,octobre:10,novembre:11,decembre:12};
const norm = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const dec = s => s.replace(/&#(\d+);/g,(_,n)=>String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi,(_,h)=>String.fromCharCode(parseInt(h,16)))
  .replace(/&nbsp;/g," ").replace(/&quot;/g,'"').replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&amp;/g,"&");
const strip = h => dec(h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi," ").replace(/<[^>]+>/g," ")).replace(/\s+/g," ").trim();
const CLOSE_TITLE = /suspension des activit|fermeture (des|de nos|de toutes)|ecoles? fermees?|etablissements? fermes?/;

export function frenchDate(text, year) {
  const m = norm(text).match(/\b(1er|\d{1,2})\s+(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)(?:\s+(\d{4}))?/);
  if (!m) return null;
  const d = m[1] === "1er" ? 1 : +m[1];
  return `${m[3] ? +m[3] : year}-${String(MONTHS[m[2]]).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
}
const isClosure = t => /ferm/.test(norm(t)) && /(ecole|etablissement|activites)/.test(norm(t));

async function fromHtml({ today, nextDay, fetchText, url }, html) {
  const year = +today.slice(0, 4), want = new Set([today, nextDay]), out = [];
  const text = strip(html);

  // 1) Bannière en haut du site : « 12/03/2026 Alerte tempête Tous nos établissements… sont fermés en ce jeudi 12 mars… »
  const b = /(\d{2})\/(\d{2})\/(\d{4})\s+alerte/i.exec(text);
  if (b) {
    const msg = text.slice(b.index, b.index + 360), pub = `${b[3]}-${b[2]}-${b[1]}`;
    const date = frenchDate(msg.slice(b[0].length), +b[3]) || pub;   // la date du message, sinon celle de la bannière
    if (isClosure(msg) && want.has(date)) out.push({ closed: true, date, evidence: msg.replace(/\s*→.*$/, ""), url });
  }

  // 2) Articles : « Suspension des activités du 12 mars 2026 »
  const seen = new Set(), re = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) && seen.size < 6) {
    const title = strip(m[2]);
    if (title.length < 8 || title.length > 200 || !CLOSE_TITLE.test(norm(title))) continue;
    const href = new URL(m[1], url).href;
    if (seen.has(href)) continue; seen.add(href);
    let date = frenchDate(title, year), desc = title, ahtml = "";
    if (!date || !want.has(date)) {
      if (date) continue;                       // titre daté d'un autre jour : on ignore
      ahtml = await fetchText(href);            // titre sans date : on lit l'article
    } else ahtml = await fetchText(href);
    const d = /property="og:description"\s+content="([^"]*)"/i.exec(ahtml);
    desc = d ? dec(d[1]) : strip(ahtml).slice(0, 600);
    if (!date) {
      const pub = /article:published_time"\s+content="(\d{4}-\d{2}-\d{2})/i.exec(ahtml);
      date = frenchDate(desc, year) || (pub && pub[1]);
    }
    if (date && want.has(date) && isClosure(desc + " " + title) && !out.some(o => o.date === date))
      out.push({ closed: true, date, evidence: desc.slice(0, 300), url: href });
  }
  return out;
}

// Plan B : si la page HTML est illisible (site qui bloque le robot, page changée…), on lit les flux du site (WordPress).
function parseFeed(t) {
  t = t.trim();
  if (t[0] === "[") return JSON.parse(t).map(p => ({ title: strip(p.title?.rendered || ""), link: p.link, desc: strip(p.excerpt?.rendered || ""), date: (p.date || "").slice(0, 10) }));
  const tag = (x, n) => { const r = new RegExp(`<${n}[^>]*>([\\s\\S]*?)</${n}>`, "i").exec(x); return r ? strip(r[1].replace(/<!\[CDATA\[|\]\]>/g, "")) : ""; };
  const items = [], re = /<item>([\s\S]*?)<\/item>/gi; let m;
  while ((m = re.exec(t))) { const d = tag(m[1], "pubDate"); items.push({ title: tag(m[1], "title"), link: tag(m[1], "link"), desc: tag(m[1], "description"), date: d && !isNaN(Date.parse(d)) ? new Date(d).toISOString().slice(0, 10) : "" }); }
  return items;
}
async function fromFeed({ today, nextDay, fetchText, url }) {
  const year = +today.slice(0, 4), want = new Set([today, nextDay]), out = [], origin = new URL(url).origin, errs = [];
  let items = null;
  for (const u of [`${origin}/wp-json/wp/v2/posts?per_page=15&_fields=link,date,title,excerpt`, `${origin}/feed/`]) {
    try { const it = parseFeed(await fetchText(u)); if (it.length) { items = it; break; } errs.push(u + " : vide"); }
    catch (e) { errs.push(u + " : " + e.message); }
  }
  if (!items) throw new Error(errs.join(" ; "));
  for (const it of items) {
    if (!CLOSE_TITLE.test(norm(it.title))) continue;
    const date = frenchDate(it.title, year) || frenchDate(it.desc, year) || it.date;
    if (date && want.has(date) && isClosure(it.desc + " " + it.title) && !out.some(o => o.date === date))
      out.push({ closed: true, date, evidence: (it.desc || it.title).slice(0, 300), url: it.link });
  }
  return out;
}

export async function check(ctx) {
  let htmlErr;
  try {
    const html = await ctx.fetchText(ctx.url);
    if ((html.match(/<a\b/g) || []).length < 10) throw new Error("page inattendue (peu de liens)");
    return await fromHtml(ctx, html);
  } catch (e) { htmlErr = e; }
  try {
    const r = await fromFeed(ctx);
    console.log("cssdd : page illisible (" + htmlErr.message + "), lecture via le flux du site.");
    return r;
  } catch (e) { throw new Error(`page : ${htmlErr.message} | flux : ${e.message}`); }
}
