// Vérifie les pages des centres de services (sources.json), sans IA, et écrit fermetures.json.
import fs from "node:fs";
import { check as cssdd } from "./parsers/cssdd.mjs";
const PARSERS = { cssdd };
const TZ = "America/Toronto", now = new Date();
const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:TZ,hour:"2-digit",minute:"2-digit",hour12:false,weekday:"short",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now).map(x=>[x.type,x.value]));
const hour = (+p.hour % 24) + (+p.minute) / 60, wd = p.weekday, today = `${p.year}-${p.month}-${p.day}`;
const nextDay = new Date(Date.UTC(+p.year, +p.month-1, +p.day + (wd==="Fri"?3:wd==="Sat"?2:1))).toISOString().slice(0,10);
const timeStr = new Intl.DateTimeFormat("fr-CA",{timeZone:TZ,hour:"numeric",minute:"2-digit"}).format(now);
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };

const sources = read("sources.json", []).filter(s => s.enabled !== false);
const old = read("fermetures.json", {}), oldC = old.closures || [], oldS = old.sources || [];
const srcOut = sources.map(s => ({ name: s.name, url: s.url }));

function save(closures, force) {
  const same = JSON.stringify([oldS, oldC]) === JSON.stringify([srcOut, closures]);
  const stale = !old.updatedAt || Date.now() - Date.parse(old.updatedAt) > 7 * 864e5;   // signe de vie hebdomadaire
  if (same && !stale && !force) return console.log("Aucun changement.");
  fs.writeFileSync("fermetures.json", JSON.stringify({
    updated: new Intl.DateTimeFormat("fr-CA",{timeZone:TZ,dateStyle:"short",timeStyle:"short"}).format(now),
    updatedAt: now.toISOString(), sources: srcOut, closures }, null, 1));
  console.log("fermetures.json mis à jour.");
}
async function ntfy(title, body) {
  if (!process.env.NTFY_TOPIC) return;
  try { await fetch("https://ntfy.sh/" + process.env.NTFY_TOPIC, { method:"POST", headers:{ Title:title, Tags:"snowflake" }, body }); }
  catch (e) { console.error("ntfy", e.message); }
}
const fetchText = async u => {
  const r = await fetch(u, { headers: { "user-agent": "Mozilla/5.0 congecole-bot" } });
  if (!r.ok) throw new Error(u + " HTTP " + r.status);
  return r.text();
};

// Mode test : simule une fermeture sans lire aucun site.
if (process.env.TEST) {
  const cs = sources[0]?.cs || "Centre de services scolaire des Découvreurs";
  save([{ cs, date: today, time: timeStr, source: "TEST (simulation)", url: "", note: "Ceci est un test." }], true);
  await ntfy("congecole TEST", `TEST : ${cs} : écoles fermées aujourd'hui (simulation).`);
  process.exit(0);
}

// On ne vérifie que quand une annonce est probable : soir (dim.–jeu., dès 16 h) et matin (lun.–ven., 4 h à 10 h), de novembre à avril.
const season = [11,12,1,2,3,4].includes(+p.month);
const evening = ["Sun","Mon","Tue","Wed","Thu"].includes(wd) && hour >= 16;
const morning = ["Mon","Tue","Wed","Thu","Fri"].includes(wd) && hour >= 4 && hour < 10;
if (!process.env.FORCE && (!season || (!evening && !morning))) { console.log("Hors plage, rien à faire."); process.exit(0); }

const closures = [];
for (const s of sources) {
  const parser = PARSERS[s.parser];
  if (!parser) { console.error("Parseur inconnu :", s.parser); continue; }
  try {
    const res = await parser({ today, nextDay, fetchText, url: s.url });
    console.log(s.name, JSON.stringify(res));
    for (const r of res) {
      const prev = oldC.find(o => o.cs === s.cs && o.date === r.date);
      closures.push({ cs: s.cs, date: r.date, time: prev?.time || timeStr, source: s.name, url: r.url || s.url, note: r.evidence });
    }
  } catch (e) {
    console.error("Échec", s.name, e.message);
    closures.push(...oldC.filter(c => c.source === s.name && c.date >= today));   // en cas d'erreur, on garde l'état connu
  }
}
for (const c of closures) {
  if (!oldC.some(o => o.cs === c.cs && o.date === c.date))
    await ntfy("congecole", `${c.cs} : écoles fermées ${c.date === today ? "aujourd'hui" : "le " + c.date}.\n${(c.note || "").slice(0, 160)}`);
}
save(closures, false);
