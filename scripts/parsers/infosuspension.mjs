// Pages « Info-suspension » (Phares, Chic-Chocs, et d'autres centres qui utilisent le même module).
// La page liste TOUTES les écoles du centre, avec une date et, s'il y a lieu, un statut (Fermeture, Suspension…).
// Règle de prudence : si la page ne ressemble pas à ce format, on LÈVE une erreur (jamais de « Ouverte » par défaut).
const MONTHS = {janvier:1,fevrier:2,mars:3,avril:4,mai:5,juin:6,juillet:7,aout:8,septembre:9,octobre:10,novembre:11,decembre:12};
const norm = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const dec = s => s.replace(/&#(\d+);/g,(_,n)=>String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi,(_,h)=>String.fromCharCode(parseInt(h,16)))
  .replace(/&nbsp;/g," ").replace(/&quot;/g,'"').replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&amp;/g,"&");
const strip = h => dec(h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi," ").replace(/<[^>]+>/g," ")).replace(/\s+/g," ").trim();
const DATE = /(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\s+(1er|\d{1,2})\s+([a-zéèêûôîàç]+)\s+(\d{4})/i;
function isoDate(m) {
  const mo = MONTHS[norm(m[2])]; if (!mo) return null;
  return `${m[3]}-${String(mo).padStart(2,"0")}-${String(m[1] === "1er" ? 1 : +m[1]).padStart(2,"0")}`;
}

export async function check({ today, nextDay, fetchText, url }) {
  const text = strip(await fetchText(url)), want = new Set([today, nextDay]);
  const k = text.search(/ordre alphab[ée]tique/i);
  if (/imunify|bot-check|just a moment|captcha/i.test(text.slice(0, 3000)) && k < 0) throw new Error("page de vérification anti-robot");
  if (k < 0 || !/derni[èe]re mise [àa] jour/i.test(text)) throw new Error("format inattendu (ce n'est pas une page Info-suspension)");
  const upd = (/derni[èe]re mise [àa] jour\s*:?\s*(.{0,40}?\d{1,2}[:h]\d{2})/i.exec(text) || [])[1] || "";

  // Une école = un bloc qui se termine par « Retirer cette école de mes favoris ».
  const body = text.slice(k).replace(/^ordre alphab[ée]tique/i, "");
  const blocks = body.split(/retirer cette [ée]cole de mes favoris/i).map(s => s.replace(/ajouter [àa] mes favoris/ig, " ").trim()).filter(s => s.length > 3)
    .map(c => { const d = DATE.exec(c); return { name: (d ? c.slice(0, d.index) : c).trim(), date: d ? isoDate(d) : null, status: d ? c.slice(d.index + d[0].length).trim() : "" }; });
  if (blocks.length < 5 || blocks.filter(b => b.name && b.date).length < blocks.length * 0.8)
    throw new Error(`format inattendu (${blocks.length} écoles lues)`);

  const groups = new Map();
  let withStatus = 0;
  for (const b of blocks) {
    const st = norm(b.status);
    if (!st) continue;
    withStatus++;
    if (/reouverture/.test(st)) continue;                         // réouverture : plus fermée
    if (!/(fermeture|fermee?s?\b|suspension|suspendu)/.test(st)) continue;
    const date = b.date || today;
    if (!want.has(date)) continue;
    const g = groups.get(date) || { closed: true, date, schools: [], ev: [], url };
    g.schools.push(b.name); if (g.ev.length < 3) g.ev.push(`${b.name} : ${b.status.slice(0, 90)}`);
    groups.set(date, g);
  }
  console.log(`infosuspension : ${blocks.length} écoles lues, ${withStatus} avec un statut, mise à jour du site : ${upd || "?"}`);
  const out = [...groups.values()].map(g => ({ closed: true, date: g.date, schools: g.schools, evidence: `${g.schools.length} école(s) : ${g.ev.join(" ; ")}`, url }));
  out.meta = { siteUpdated: upd, blocks: blocks.length };
  return out;
}
