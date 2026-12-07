// Calcule, pour chaque centre de services scolaire, un score de risque de fermeture (météo + alertes officielles)
// et la liste des alertes d'Environnement Canada en vigueur au Québec. Résultat publié dans fermetures.json.
// Les seuils sont les mêmes que ceux de l'app (app.js : score() et alertsFor()).
const flat = s => String(s || "").replace(/œ/gi, "oe").replace(/æ/gi, "ae").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/centre de services scolaire|commission scolaire|\bcss\b|\bcs\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
const hasWord = (h, n) => !!n && !!h && new RegExp("(^| )" + n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "( |$)").test(h);
const num = v => parseFloat(String(v || "").replace(",", "."));

function parseCSV(t) {
  const first = t.slice(0, t.indexOf("\n"));
  const dl = [",", ";", "\t"].map(d => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], f = "", q = false;
  for (let i = 0; i < t.length; i++) { const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true; else if (c === dl) { row.push(f); f = ""; }
    else if (c === "\n") { row.push(f.replace(/\r$/, "")); rows.push(row); row = []; f = ""; } else f += c; }
  if (f || row.length) { row.push(f); rows.push(row); }
  const h = rows.shift().map(x => x.trim().toUpperCase());
  return rows.filter(r => r.length > 1).map(r => { const o = {}; h.forEach((k, i) => o[k] = (r[i] || "").trim()); return o; });
}

function score(d) {
  let s = 0; const w = [];
  if (d.snow >= 25) { s += 55; w.push(`Très forte neige : ${d.snow.toFixed(0)} cm`); } else if (d.snow >= 15) { s += 42; w.push(`Forte neige : ${d.snow.toFixed(0)} cm`); } else if (d.snow >= 8) { s += 22; w.push(`Neige modérée : ${d.snow.toFixed(0)} cm`); }
  if (d.frz) { s += 38; w.push("Pluie verglaçante prévue"); }
  if (d.tmin <= -35) { s += 40; w.push(`Froid extrême : ${d.tmin.toFixed(0)} °C ressenti`); } else if (d.tmin <= -30) { s += 25; w.push(`Grand froid : ${d.tmin.toFixed(0)} °C ressenti`); }
  if (d.gust >= 70) { s += 18; w.push(`Rafales de ${d.gust.toFixed(0)} km/h`); } else if (d.gust >= 50 && d.snow >= 5) { s += 10; w.push(`Rafales de ${d.gust.toFixed(0)} km/h avec neige`); }
  return { s: Math.min(100, s), w };
}
function alertPts(name, type) {
  const n = flat(name), t = flat(type), warn = /avertissement/.test(n) || t === "warning", watch = /veille/.test(n) || t === "watch";
  if (/tempete hivernale|blizzard|poudrerie/.test(n)) return warn ? 35 : watch ? 15 : 6;
  if (/verglac|verglas/.test(n)) return warn ? 30 : watch ? 12 : 5;
  if (/refroidissement eolien|froid extreme/.test(n)) return warn ? 25 : watch ? 10 : 5;
  if (/neige/.test(n)) return warn ? 25 : watch ? 10 : 4;
  if (/vents? (violents|forts)|rafales/.test(n)) return warn ? 15 : watch ? 6 : 3;
  return 0;
}
const ring = (pt, r) => { let ins = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
  const [xi, yi] = r[i], [xj, yj] = r[j];
  if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) ins = !ins; } return ins; };
const inPoly = (pt, g) => !g ? false : g.type === "Polygon" ? ring(pt, g.coordinates[0]) && !g.coordinates.slice(1).some(h => ring(pt, h))
  : g.type === "MultiPolygon" ? g.coordinates.some(p => ring(pt, p[0]) && !p.slice(1).some(h => ring(pt, h))) : false;

export async function computeRisk({ today, nextDay, fetchJson, readText }) {
  const centres = JSON.parse(readText("data/centres.json").toString("utf8"));
  let csv = readText("data/public.csv"); let txt = csv.toString("utf8"); if (txt.includes("\uFFFD")) txt = csv.toString("latin1");
  // position moyenne des écoles de chaque centre de services
  const acc = new Map(), seen = new Set();
  for (const r of parseCSV(txt.replace(/^\uFEFF/, ""))) {
    if (!r.CD_ORGNS || seen.has(r.CD_ORGNS)) continue; seen.add(r.CD_ORGNS);
    const la = num(r.COORD_Y_LL84), lo = num(r.COORD_X_LL84), csf = flat(r.NOM_ORGNS_RESP);
    if (!(la > 40 && la < 64 && lo < -55 && lo > -90) || !csf) continue;
    const c = centres.find(x => (x.match || [x.key]).map(flat).filter(Boolean).some(w => hasWord(csf, w)));
    if (!c) continue;
    const a = acc.get(c.key) || { key: c.key, name: c.name, la: 0, lo: 0, n: 0 }; a.la += la; a.lo += lo; a.n++; acc.set(c.key, a);
  }
  const pts = [...acc.values()].map(a => ({ ...a, la: a.la / a.n, lo: a.lo / a.n }));
  if (!pts.length) throw new Error("aucun centre de services localisé (data/public.csv)");

  // alertes officielles (avec les zones, pour savoir lesquelles touchent chaque centre)
  let feats = [];
  try {
    const aj = await fetchJson("https://api.weather.gc.ca/collections/weather-alerts/items?f=json&lang=fr&limit=500&bbox=-80,44,-57,63");
    feats = (aj.features || []).filter(f => { const p = (f.properties || {}).province; return !p || /^(qc|quebec)$/.test(flat(p)); });
  } catch (e) { console.error("alertes Environnement Canada indisponibles :", e.message); }
  const al = feats.map(f => { const p = f.properties || {}, name = p.alert_short_name_fr || p.alert_name_fr || "";
    return { name, type: p.alert_type || "", colour: flat(p.risk_colour_fr || p.risk_colour_en || ""), region: p.feature_name_fr || p.feature_name_en || "",
      end: Date.parse(p.expiration_datetime || p.event_end_datetime || ""), pub: Date.parse(p.publication_datetime || ""),
      gone: /termin|ended|annul|cancel/.test(flat((p.status_fr || "") + " " + (p.alert_type || ""))), p: alertPts(name, p.alert_type || ""), geom: f.geometry }; })
    .filter(a => a.name && !a.gone && a.p > 0 && !(a.end && a.end < Date.now()));

  // météo : une seule requête pour tous les centres
  const wr = await fetchJson(`https://api.open-meteo.com/v1/forecast?latitude=${pts.map(p => p.la.toFixed(2)).join(",")}&longitude=${pts.map(p => p.lo.toFixed(2)).join(",")}&hourly=apparent_temperature,snowfall,wind_gusts_10m,weather_code&timezone=America%2FToronto&forecast_days=4`);
  const arr = Array.isArray(wr) ? wr : [wr];
  const risk = {};
  for (const date of [today, nextDay]) {
    const t0 = Date.parse(date + "T09:00:00Z"), t1 = Date.parse(date + "T21:00:00Z");
    risk[date] = pts.map((p, i) => {
      const H = arr[i]?.hourly; if (!H) return null;
      const d = { snow: 0, tmin: 99, gust: 0, frz: false }; let n = 0;
      H.time.forEach((x, k) => { const h = +x.slice(11, 13); if (x.slice(0, 10) !== date || h < 5 || h > 16) return; n++;
        d.snow += H.snowfall[k] || 0; d.tmin = Math.min(d.tmin, H.apparent_temperature[k]); d.gust = Math.max(d.gust, H.wind_gusts_10m[k]);
        if ([56, 57, 66, 67].includes(H.weather_code[k])) d.frz = true; });
      if (!n) return null;
      const sc = score(d), hit = new Map();
      for (const a of al) if ((!a.end || a.end >= t0) && (!a.pub || a.pub <= t1) && inPoly([p.lo, p.la], a.geom)) hit.set(a.name, Math.max(hit.get(a.name) || 0, a.p));
      const s = Math.min(100, sc.s + Math.min(40, [...hit.values()].reduce((x, y) => x + y, 0)));
      return { key: p.key, name: p.name, s, w: [...[...hit.keys()].map(x => "Environnement Canada : " + x), ...sc.w].slice(0, 3) };
    }).filter(Boolean).sort((a, b) => b.s - a.s);
  }

  // liste des alertes en vigueur, regroupées par type et par couleur, avec leurs régions
  const CR = { rouge: 3, orange: 2, jaune: 1 }, groups = new Map();
  for (const a of al) { const k = a.name + "|" + a.colour; const g = groups.get(k) || { name: a.name, colour: a.colour, type: a.type, p: a.p, regions: new Set(), end: a.end };
    if (a.region) g.regions.add(a.region); g.end = Math.max(g.end || 0, a.end || 0); groups.set(k, g); }
  const alerts = [...groups.values()].sort((a, b) => (CR[b.colour] || 0) - (CR[a.colour] || 0) || b.p - a.p)
    .map(g => ({ name: g.name, colour: g.colour, regions: [...g.regions].sort((x, y) => x.localeCompare(y, "fr")), expires: g.end ? new Date(g.end).toISOString() : "" }));
  return { risk, alerts, riskAt: new Date().toISOString(), riskN: pts.length, riskNoMatch: centres.filter(c => !acc.has(c.key)).map(c => c.key) };
}
