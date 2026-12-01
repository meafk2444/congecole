// Vérifie les pages des centres de services (sources.json), sans IA, et écrit fermetures.json.
import fs from "node:fs";
import { execSync, execFileSync } from "node:child_process";
import { check as cssdd } from "./parsers/cssdd.mjs";
import { check as infosuspension } from "./parsers/infosuspension.mjs";
import { computeRisk } from "./risk.mjs";
const PARSERS = { cssdd, infosuspension };
const TZ = "America/Toronto", now = process.env.NOW ? new Date(process.env.NOW) : new Date();   // NOW : pour les essais seulement
const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:TZ,hour:"2-digit",minute:"2-digit",hour12:false,weekday:"short",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now).map(x=>[x.type,x.value]));
const hour = (+p.hour % 24) + (+p.minute) / 60, wd = p.weekday, today = `${p.year}-${p.month}-${p.day}`;
const nextDay = new Date(Date.UTC(+p.year, +p.month-1, +p.day + (wd==="Fri"?3:wd==="Sat"?2:1))).toISOString().slice(0,10);
const timeStr = new Intl.DateTimeFormat("fr-CA",{timeZone:TZ,hour:"numeric",minute:"2-digit"}).format(now);
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
// État précédent : la branche « status » (publiée par le workflow), sinon le fichier local.
function readOld() {
  try { return JSON.parse(execSync("git show origin/status:fermetures.json", { stdio: ["ignore","pipe","ignore"] }).toString()); }
  catch { return read("fermetures.json", {}); }
}
const sources = read("sources.json", []).filter(s => s.enabled !== false);
const old = readOld(), oldC = old.closures || [], oldS = old.sources || [];
const nowIso = now.toISOString();
const nowFr = new Intl.DateTimeFormat("fr-CA",{timeZone:TZ,dateStyle:"short",timeStyle:"short"}).format(now);

const keep = { risk: old.risk, alerts: old.alerts, riskAt: old.riskAt };   // risques et alertes précédents (conservés hors période)
function save(closures, srcOut, isActive = true, extra = keep) {   // écrit out/fermetures.json ; le workflow le publie sur la branche « status »
  fs.mkdirSync("out", { recursive: true });
  fs.writeFileSync("out/fermetures.json", JSON.stringify({ updated: nowFr, updatedAt: nowIso, active: isActive, sources: srcOut, closures, ...extra }, null, 1));
  console.log("out/fermetures.json écrit.");
}

// Notification poussée à tous les abonnés (OneSignal) qui suivent une école de ce centre de services.
const [owner, repo] = (process.env.GITHUB_REPOSITORY || "").split("/");
const siteUrl = owner && repo ? `https://${owner}.github.io/${repo}/` : undefined;
async function push(s, c) {
  const { ONESIGNAL_APP_ID: app, ONESIGNAL_API_KEY: key } = process.env;
  if (!app || !key || !s.key) return;
  const when = c.date === today ? "aujourd’hui" : "le " + c.date;
  try {
    const r = await fetch("https://api.onesignal.com/notifications?c=push", { method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Key " + key },
      body: JSON.stringify({ app_id: app, filters: [{ field: "tag", key: "cs_" + s.key, relation: "=", value: "1" }],
        headings: { en: "Congécole", fr: "Congécole" },
        contents: { en: `${s.cs}: schools closed`, fr: c.schools ? `${s.cs} : ${c.schools.length} école(s) fermée(s) ${when} (${c.schools.slice(0, 3).join(", ")}${c.schools.length > 3 ? "…" : ""}).` : `${s.cs} : écoles fermées ${when}.` }, ...(siteUrl && { url: siteUrl }) }) });
    console.log("OneSignal", r.status, await r.text());
  } catch (e) { console.error("OneSignal", e.message); }
}
async function ntfy(title, body) {
  if (!process.env.NTFY_TOPIC) return;
  try { await fetch("https://ntfy.sh/" + process.env.NTFY_TOPIC, { method:"POST", headers:{ Title:title, Tags:"snowflake" }, body }); }
  catch (e) { console.error("ntfy", e.message); }
}
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 congecole-bot";
const HDRS = { "user-agent": UA, "accept": "text/html,application/xhtml+xml,application/xml,application/json;q=0.9,*/*;q=0.8", "accept-language": "fr-CA,fr;q=0.9,en;q=0.5" };
const errTxt = e => `${e.message}${e.cause ? " (" + (e.cause.code || e.cause.message) + ")" : ""}`;
function curlText(u, insecure) {
  const out = execFileSync("curl", ["-sSL", "--compressed", "--max-time", "25", ...(insecure ? ["-k"] : []), "-A", UA, "-H", "Accept-Language: fr-CA,fr;q=0.9", "-w", "\n%{http_code}", u],
    { encoding: "utf8", maxBuffer: 30e6, stdio: ["ignore", "pipe", "pipe"] });
  const k = out.lastIndexOf("\n"), code = +out.slice(k + 1);
  if (!code || code >= 400) throw new Error("HTTP " + code);
  return out.slice(0, k);
}
const fetchText = async (u, s = {}) => {
  let e1;
  try {
    const r = await fetch(u, { headers: HDRS, signal: AbortSignal.timeout(25000) });
    if (r.ok) return await r.text();
    e1 = new Error("HTTP " + r.status);
  } catch (e) { e1 = e; }
  try { return curlText(u, s.insecureTls); }      // 2e essai avec curl (autre pile réseau)
  catch (e2) { throw new Error(`${u} : ${errTxt(e1)} ; curl : ${String(e2.stderr || e2.message).trim().split("\n").pop()}`); }
};

const meta0 = s => ({ name: s.name, url: s.url, key: s.key, cs: s.cs, ...(s.experimental && { experimental: true }) });

// Mode test : simule une fermeture sans lire aucun site.
if (process.env.TEST) {
  const tsrc = sources.find(s => !s.experimental) || sources[0];
  const cs = tsrc?.cs || "Centre de services scolaire des Découvreurs";
  save([{ cs, date: today, time: timeStr, key: tsrc?.key, source: tsrc?.name || "TEST", url: "", note: "Ceci est un test (simulation).", test: true }],
       sources.filter(s => !s.experimental).map(s => ({ ...meta0(s), checkedAt: nowIso, okAt: nowIso, ok: true })));
  await ntfy("congecole TEST", `TEST : ${cs} : écoles fermées aujourd'hui (simulation).`);
  if (tsrc) await push(tsrc, { date: today });
  process.exit(0);
}

// Fenêtre de vérification (année scolaire, septembre à juin) : lun.–jeu. de 4 h à minuit, ven. de 4 h à 16 h, dim. dès 15 h.
const season = [9,10,11,12,1,2,3,4,5,6].includes(+p.month);
const active = ["Mon","Tue","Wed","Thu"].includes(wd) ? hour >= 4 : wd === "Fri" ? hour >= 4 && hour < 16 : wd === "Sun" ? hour >= 15 : false;
if (!process.env.FORCE && (!season || !active)) {
  // Hors période : aucune page n'est lue, mais on publie un « signe de vie » (active: false) pour que l'app ne montre pas de vieilles données comme actuelles.
  console.log("Hors période de vérification : signe de vie seulement.");
  save(oldC.filter(c => c.date >= today), sources.map(s => ({ ...(oldS.find(x => x.url === s.url) || {}), ...meta0(s) })).filter(m => !m.experimental || m.okAt), false);
  process.exit(0);
}

const closures = [], srcOut = [];
for (const s of sources) {
  const prev = oldS.find(x => x.url === s.url) || {};
  const meta = { ...meta0(s), checkedAt: nowIso, ok: false, okAt: prev.okAt || null, error: "" };
  const parser = PARSERS[s.parser];
  if (!parser) { console.error("Parseur inconnu :", s.parser); meta.error = "parseur inconnu : " + s.parser; srcOut.push(meta); continue; }
  try {
    const res = await parser({ today, nextDay, fetchText: u => fetchText(u, s), url: s.url });
    console.log(s.name, JSON.stringify(res));
    meta.ok = true; meta.okAt = nowIso;
    if (res.meta?.siteUpdated) meta.siteUpdated = res.meta.siteUpdated;
    for (const r of res) {
      const before = oldC.find(o => (o.key === s.key || o.cs === s.cs) && o.date === r.date);
      closures.push({ cs: s.cs, key: s.key, date: r.date, time: before?.time || timeStr, source: s.name, url: r.url || s.url, note: r.evidence, ...(r.schools && { schools: r.schools }) });
    }
  } catch (e) {
    console.error("Échec", s.name, errTxt(e));
    meta.error = errTxt(e).slice(0, 400);
    closures.push(...oldC.filter(c => c.source === s.name && c.date >= today && !c.test));   // en cas d'erreur, on garde l'état connu
  }
  srcOut.push(meta);
}
for (const c of closures) {
  if (!oldC.some(o => (o.key === c.key || o.cs === c.cs) && o.date === c.date && (o.schools || []).length === (c.schools || []).length)) {
    await push(sources.find(s => s.key === c.key || s.cs === c.cs) || {}, c);
    await ntfy("congecole", `${c.cs} : ${c.schools ? c.schools.length + " école(s) fermée(s)" : "écoles fermées"} ${c.date === today ? "aujourd'hui" : "le " + c.date}.\n${(c.note || "").slice(0, 160)}`);
  }
}
let extra = keep;
try {
  extra = await computeRisk({ today, nextDay, fetchJson: async u => JSON.parse(await fetchText(u)), readText: f => fs.readFileSync(f) });
  console.log("risques calculés : " + Object.entries(extra.risk).map(([d, l]) => d + " (" + l.length + " centres)").join(", ") + " ; " + extra.alerts.length + " alerte(s) en vigueur");
} catch (e) { console.error("Échec du calcul des risques :", errTxt(e)); extra = { ...keep, riskError: errTxt(e).slice(0, 300) }; }
save(closures, srcOut.filter(m => !m.experimental || m.okAt), true, extra);   // une source à l'essai n'apparaît dans l'app qu'après une première lecture réussie
