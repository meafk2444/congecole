// Lit les pages d'avis de fermeture listées dans sources.json, demande à Claude si les écoles sont fermées,
// puis écrit fermetures.json (lu par l'app).
import fs from "node:fs";
const TZ = "America/Toronto";
const now = new Date();
const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:TZ,hour:"2-digit",minute:"2-digit",hour12:false,weekday:"short",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now).map(p=>[p.type,p.value]));
const hour = +parts.hour % 24 + (+parts.minute)/60;
const today = `${parts.year}-${parts.month}-${parts.day}`;
const wd = parts.weekday;
// On ne vérifie que quand une annonce est probable : soirée (dim. à jeu.) et matin (lun. à ven.). FORCE=1 pour tester.
const evening = ["Sun","Mon","Tue","Wed","Thu"].includes(wd) && hour >= 16;
const morning = ["Mon","Tue","Wed","Thu","Fri"].includes(wd) && hour >= 4 && hour < 10;
if (!process.env.FORCE && !evening && !morning) { console.log("Hors plage, rien à faire."); process.exit(0); }

const key = process.env.ANTHROPIC_API_KEY;
if (!key) { console.error("ANTHROPIC_API_KEY manquante"); process.exit(1); }
const sources = JSON.parse(fs.readFileSync("sources.json","utf8")).filter(s => s.enabled !== false);
const next = new Date(Date.UTC(+parts.year, +parts.month-1, +parts.day + (wd==="Fri"?3:wd==="Sat"?2:1)));
const nextDay = next.toISOString().slice(0,10);

const strip = h => h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi," ").replace(/<[^>]+>/g," ").replace(/&nbsp;/g," ").replace(/\s+/g," ").trim().slice(0,12000);

async function ask(text, s) {
  const prompt = `Nous sommes le ${today}. Voici le texte d'une page de "${s.name}". Dis si cette page annonce une FERMETURE des écoles (tempête, verglas, froid, etc.) pour aujourd'hui (${today}) ou pour le prochain jour de classe (${nextDay}). Ignore les anciens avis, les congés pédagogiques prévus au calendrier et les simples avis de veille. Si tu hésites, réponds closed:false.
Réponds UNIQUEMENT avec du JSON : {"closed":true|false,"date":"AAAA-MM-JJ ou null","evidence":"phrase courte tirée de la page"}

TEXTE :
${text}`;
  const r = await fetch("https://api.anthropic.com/v1/messages",{method:"POST",
    headers:{"x-api-key":key,"anthropic-version":"2023-06-01","content-type":"application/json"},
    body:JSON.stringify({model:"claude-haiku-5-5",max_tokens:300,messages:[{role:"user",content:prompt}]})});
  const j = await r.json();
  const out = (j.content||[]).map(c=>c.text||"").join("").replace(/```json|```/g,"").trim();
  return JSON.parse(out);
}

const closures = [], used = [];
for (const s of sources) {
  try {
    const page = await fetch(s.url,{headers:{"user-agent":"congecole-bot"}});
    const res = await ask(strip(await page.text()), s);
    console.log(s.name, res);
    if (res.closed && [today,nextDay].includes(res.date)) {
      closures.push({cs:s.cs, date:res.date, time:new Intl.DateTimeFormat("fr-CA",{timeZone:TZ,hour:"numeric",minute:"2-digit"}).format(now), source:s.name, url:s.url});
      used.push({name:s.name,url:s.url});
    }
  } catch (e) { console.error("Échec", s.name, e.message); }
}
// Notification ntfy (personnelle) pour les nouvelles fermetures seulement
const topic = process.env.NTFY_TOPIC;
let old = []; try { old = JSON.parse(fs.readFileSync("fermetures.json","utf8")).closures || []; } catch {}
const seen = new Set(old.map(c => c.cs + "|" + c.date));
for (const c of closures) {
  if (topic && !seen.has(c.cs + "|" + c.date)) {
    try { await fetch("https://ntfy.sh/" + topic, {method:"POST", headers:{Title:"congecole", Tags:"snowflake"}, body:`${c.cs} : écoles fermées ${c.date===today?"aujourd'hui":"le "+c.date}.`}); } catch (e) { console.error("ntfy", e.message); }
  }
}
// sources affichées dans l'app : toutes celles qui sont surveillées
const all = sources.map(s=>({name:s.name,url:s.url}));
fs.writeFileSync("fermetures.json", JSON.stringify({updated:new Intl.DateTimeFormat("fr-CA",{timeZone:TZ,dateStyle:"short",timeStyle:"short"}).format(now),sources:all,closures},null,1));
