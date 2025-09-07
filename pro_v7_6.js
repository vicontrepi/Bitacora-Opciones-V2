import { drawBarChart, drawLineChart } from './charts.js';

const STORAGE_KEY = "options_positions_v7_5";
const VIEWS_KEY = "options_views_v7_5";
const ALERT_KEY = "options_alert_lead_hours_v7_5";

function loadPositions() { try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]"); } catch { return []; } }
function savePositions(ps) { localStorage.setItem(STORAGE_KEY, JSON.stringify(ps)); }
function loadViews() { try { return JSON.parse(localStorage.getItem(VIEWS_KEY) || "[]"); } catch { return []; } }
function saveViews(v) { localStorage.setItem(VIEWS_KEY, JSON.stringify(v)); }
function loadLeadHours() { return Number(localStorage.getItem(ALERT_KEY) || 36); }
function saveLeadHours(h) { localStorage.setItem(ALERT_KEY, String(h||36)); }

const todayISO = () => new Date().toISOString().slice(0,10);
const daysBetween = (a,b) => Math.max(0, Math.floor((new Date(b)-new Date(a))/86400000));
const dte = (exp) => exp ? daysBetween(todayISO(), exp) : "";

const fmt = (n,d=2) => (n===""||n==null||isNaN(Number(n))) ? "" : Number(n).toFixed(d);
const sum = arr => arr.reduce((a,b)=>a+Number(b||0),0);

// ====== Spreads & groups ======
function autoDetectSpreads(pos) {
  const legs = pos.legs||[];
  for (let i=0;i<legs.length;i++) for (let j=i+1;j<legs.length;j++) {
    const a=legs[i], b=legs[j];
    if (a.ticker===b.ticker && a.expiry===b.expiry && a.option_type===b.option_type && a.action!==b.action) {
      const width = Math.abs(Number(a.strike||0) - Number(b.strike||0));
      if (width>0){ a.width=width; b.width=width; }
    }
  }
}
function ensureGroups(pos){ if(!pos.groups) pos.groups=[]; }
function groupNamePair(a,b){ const lo=Math.min(Number(a.strike),Number(b.strike)); const hi=Math.max(Number(a.strike),Number(b.strike)); return `${a.option_type} Spread ${lo}/${hi} ${a.expiry}`; }
function autoCreateGroups(pos){
  ensureGroups(pos);
  const legs = pos.legs||[];
  for(let i=0;i<legs.length;i++) for(let j=i+1;j<legs.length;j++){
    const a=legs[i], b=legs[j];
    if(a.ticker===b.ticker && a.expiry===b.expiry && a.option_type===b.option_type && a.action!==b.action){
      const name=groupNamePair(a,b);
      if(!(pos.groups||[]).some(g=>g.name===name)) pos.groups.push({id:crypto.randomUUID?crypto.randomUUID():String(Date.now()), name, legs:[i,j]});
    }
  }
  const callGroups=(pos.groups||[]).filter(g=>g.legs.every(i=>pos.legs[i]?.option_type==="Call"));
  const putGroups=(pos.groups||[]).filter(g=>g.legs.every(i=>pos.legs[i]?.option_type==="Put"));
  for(const cg of callGroups) for(const pg of putGroups){
    const expC = pos.legs[cg.legs[0]]?.expiry, expP=pos.legs[pg.legs[0]]?.expiry;
    if(expC && expP && expC===expP){
      const name=`Iron Condor ${expC}`;
      if(!(pos.groups||[]).some(g=>g.name===name)) pos.groups.push({id:crypto.randomUUID?crypto.randomUUID():String(Date.now()), name, legs:[...cg.legs, ...pg.legs]});
    }
  }
}

// ====== CAR, PL, ROI ======
function capitalAtRisk(pos){
  const legs=pos.legs||[];
  let credit=0,debit=0,spreadLoss=0,hasSpread=false;
  for(const l of legs){
    const c=Number(l.contracts||0), prem=Number(l.premium||0);
    if(l.action==="Venta") credit+=prem*c*100; else debit+=prem*c*100;
    if(l.width){ hasSpread=true; spreadLoss += Number(l.width)*100*c; }
  }
  if(hasSpread) return Math.max(0, spreadLoss - credit + debit);
  if(pos.strategy==="Cash Secured Put"){
    const totalStrike = legs.filter(l=>l.option_type==="Put").reduce((a,l)=>a+Number(l.strike||0)*100*Number(l.contracts||0),0);
    return Math.max(0, totalStrike - credit + debit);
  }
  if(pos.strategy==="Covered Call"){
    const basis=Number(pos.cost_basis||0);
    const contracts=sum(legs.map(l=>l.contracts||0));
    const exposure = basis>0 ? basis*100*contracts : legs.reduce((a,l)=>a+Number(l.strike||0)*100*Number(l.contracts||0),0);
    return Math.max(0, exposure - credit + debit);
  }
  return Math.max(0, Math.abs(credit - debit));
}
function positionPL(pos){
  let pl=0, fees=0;
  for(const l of (pos.legs||[])){ if(["Cerrada","Asignada","Ejercitada"].includes(l.status) || pos.status==="Cerrada") pl+=Number(l.pl||0); fees+=Number(l.fees||0); }
  return pl - fees;
}
function positionROI(pos){
  const car=capitalAtRisk(pos);
  if(!car || !isFinite(car) || car<=0) return {roi:null, ann:null};
  const pl=positionPL(pos);
  let days=30;
  if(pos.open_date){
    const close=pos.close_date || (pos.legs||[]).map(l=>l.close_date).filter(Boolean).sort().slice(-1)[0] || todayISO();
    days=Math.max(1, daysBetween(pos.open_date, close));
  }
  const roi=pl/car; const ann=roi*(365/Math.max(1,days));
  return {roi, ann};
}

// ====== Render helpers ======
function badgeForStatus(s){ const map={"Abierta":"status-open","Cerrada":"status-closed","Rolled":"status-rolled","Asignada":"status-assigned","Ejercitada":"status-exercised"}; const cls=map[s]||"status-open"; return `<span class="badge ${cls}">${s||"Abierta"}</span>`; }

function renderGroup(pos, g, idx){
  let pl=0, fees=0;
  g.legs.forEach(i=>{ const l=pos.legs[i]; if(!l) return; if(["Cerrada","Asignada","Ejercitada"].includes(l.status)) pl+=Number(l.pl||0); fees+=Number(l.fees||0); });
  return `<div class="group">
    <div class="title">Grupo: <strong>${g.name}</strong> • P&L neto: ${fmt(pl-fees)}</div>
    <div class="row gap">
      <button class="ghost" data-act="grp-edit" data-idx="${idx}" data-gid="${g.id}">Editar</button>
      <button class="ghost" data-act="grp-del" data-idx="${idx}" data-gid="${g.id}">Eliminar</button>
      <button class="ghost" data-act="grp-close-partial" data-idx="${idx}" data-gid="${g.id}">Cierre parcial (grupo)</button>
      <button class="ghost" data-act="grp-close-all" data-idx="${idx}" data-gid="${g.id}">Cerrar todo el grupo</button>
    </div>
  </div>`;
}

function renderPosition(p, idx){
  const car=capitalAtRisk(p), pl=positionPL(p); const {roi,ann}=positionROI(p);
  const legsRows=(p.legs||[]).map((l,i)=>`
    <tr>
      <td>${l.ticker}</td><td>${l.option_type}</td><td>${l.action}</td>
      <td>${fmt(l.strike)}</td><td>${l.expiry||""} <span class="dte">${l.expiry?`(${dte(l.expiry)} DTE)`:''}</span></td><td>${fmt(l.premium)}</td>
      <td>${l.contracts}</td><td>${fmt(l.fees)}</td><td>${l.open_date||""}</td><td>${l.close_date||""}</td>
      <td>${l.status||"Abierta"}</td><td>${fmt(l.pl)}</td><td>${l.notes||""}</td>
      <td>
        <button class="ghost" data-act="leg-edit" data-idx="${idx}" data-leg="${i}">Editar</button>
        <button class="ghost" data-act="leg-close" data-idx="${idx}" data-leg="${i}">Cerrar</button>
        <button class="ghost" data-act="leg-close-partial" data-idx="${idx}" data-leg="${i}">Cierre parcial</button>
        <button class="ghost" data-act="leg-assign" data-idx="${idx}" data-leg="${i}">Asignar/Ejercitar</button>
        <button class="ghost" data-act="leg-del" data-idx="${idx}" data-leg="${i}">Eliminar</button>
      </td>
    </tr>
  `).join("");
  const groupsHTML=(p.groups||[]).map(g=>renderGroup(p,g,idx)).join("");
  return `<div class="position">
    <div class="head">
      <div>
        <strong>${p.title}</strong> ${badgeForStatus(p.status)}
        <div class="meta">Estrategia: ${p.strategy||"(mixta)"} • Tags: ${(p.tags||[]).join(", ")||"—"} • Abierta: ${p.open_date||""} ${p.close_date?("• Cerrada: "+p.close_date):""}</div>
        <div class="meta">Acciones: ${p.shares||0} • Basis: ${fmt(p.cost_basis||0)} • País: ${p.tax_country||"—"} • Cuenta: ${p.account_type||"—"}</div>
      </div>
      <div class="meta">
        CAR: <strong>${fmt(car)}</strong> • P&L neto: <strong>${fmt(pl)}</strong> • ROI: <strong>${roi!=null?fmt(roi*100)+"%":"—"}</strong> • Anual.: <strong>${ann!=null?fmt(ann*100)+"%":"—"}</strong>
      </div>
      <div class="row">
        <button class="ghost" data-act="pos-status" data-idx="${idx}">Estado</button>
        <button class="ghost" data-act="pos-close" data-idx="${idx}">Cerrar</button>
        <button class="ghost" data-act="pos-assign-put" data-idx="${idx}">Asignar Put</button>
        <button class="ghost" data-act="pos-assign-call" data-idx="${idx}">Asignar Call</button>
        <button class="ghost" data-act="pos-make-group" data-idx="${idx}">Crear grupo</button>
        <button class="ghost" data-act="pos-edit" data-idx="${idx}">Editar</button>
        <button class="ghost" data-act="pos-del" data-idx="${idx}">Eliminar</button>
      </div>
    </div>
    ${groupsHTML}
    <div class="legs tableWrap">
      <table>
        <thead><tr>
          <th>Ticker</th><th>Tipo</th><th>Acción</th><th>Strike</th><th>Venc./DTE</th><th>Prima</th><th>Contr.</th><th>Fees</th><th>Apertura</th><th>Cierre</th><th>Estado</th><th>P&L</th><th>Notas</th><th>Acciones</th>
        </tr></thead>
        <tbody>${legsRows || '<tr><td colspan="14" class="muted">Sin piernas aún.</td></tr>'}</tbody>
      </table>
    </div>
  </div>`;
}

// ====== KPIs con DTE ======
function median(arr){ const a=[...arr].sort((x,y)=>x-y); if(a.length===0) return null; const m=Math.floor(a.length/2); return a.length%2? a[m] : (a[m-1]+a[m])/2; }
function kpisAndStrategyTable(){
  const ps=loadPositions();
  let netPL=0, closed=0, wins=0;
  const strat=new Map();
  const dtes=[];
  for(const p of ps){
    const pl=positionPL(p); netPL+=pl;
    if(p.status==="Cerrada"){ closed++; if(pl>0) wins++; }
    const k=p.strategy||"(mixta)"; if(!strat.has(k)) strat.set(k, []); strat.get(k).push(p);
    for(const l of (p.legs||[])){ if((l.status||"Abierta")==="Abierta" && l.expiry){ dtes.push(dte(l.expiry)); } }
  }
  document.getElementById("kpiNetPL").textContent = fmt(netPL);
  document.getElementById("kpiWinRate").textContent = closed? fmt(wins/closed*100)+"%" : "—";
  const anns = ps.filter(p=>p.status==="Cerrada").map(p=>positionROI(p).ann).filter(a=>a!=null&&isFinite(a));
  const annAvg = anns.length? anns.reduce((a,b)=>a+b,0)/anns.length*100 : null;
  document.getElementById("kpiAnn").textContent = annAvg!=null? fmt(annAvg)+"%" : "—";

  const avg = dtes.length? dtes.reduce((a,b)=>a+b,0)/dtes.length : null;
  const med = median(dtes);
  const soon = dtes.length? (dtes.filter(x=>x<=7).length / dtes.length * 100) : null;
  document.getElementById("kpiDteAvg").textContent = avg!=null? fmt(avg,1) : "—";
  document.getElementById("kpiDteMed").textContent = med!=null? fmt(med,1) : "—";
  document.getElementById("kpiDteSoon").textContent = soon!=null? fmt(soon,1)+"%" : "—";

  const tbody=document.querySelector("#strategyTable tbody"); tbody.innerHTML="";
  for(const [name, list] of strat.entries()){
    const plSum=list.reduce((a,b)=>a+positionPL(b),0);
    const rois=list.map(p=>positionROI(p).roi).filter(x=>x!=null&&isFinite(x));
    const roiAvg=rois.length? rois.reduce((a,b)=>a+b,0)/rois.length*100 : null;
    const anns=list.map(p=>positionROI(p).ann).filter(x=>x!=null&&isFinite(x));
    const annAvgS=anns.length? anns.reduce((a,b)=>a+b,0)/anns.length*100 : null;
    const cls=list.filter(p=>p.status==="Cerrada"); const winsS=cls.filter(p=>positionPL(p)>0);
    const wr=cls.length? winsS.length/cls.length*100 : null;
    const tr=document.createElement("tr");
    tr.innerHTML=`<td>${name}</td><td>${list.length}</td><td>${fmt(plSum)}</td><td>${roiAvg!=null?fmt(roiAvg)+"%":"—"}</td><td>${annAvgS!=null?fmt(annAvgS)+"%":"—"}</td><td>${wr!=null?fmt(wr)+"%":"—"}</td>`;
    tbody.appendChild(tr);
  }
}

// ====== CSV parsing & presets (incluye Tradier Activity/Statement) ======
function normalizeHeader(h){
  return (h||"").toString().trim().toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g,"")
    .replace(/\s+/g," ").replace(/[^a-z0-9 %/._-]/g,"");
}
function parseCSV(text){
  const lines = text.split(/\r?\n/);
  const nonEmpty = lines.filter((l,i)=> i===0 || l.trim().length>0);
  function splitCSV(line){
    const out=[]; let cur=""; let inQ=false;
    for(let i=0;i<line.length;i++){
      const ch=line[i];
      if(ch==='"'){ if(inQ && line[i+1]==='"'){ cur+='"'; i++; } else { inQ=!inQ; } continue; }
      if(ch===',' && !inQ){ out.push(cur); cur=""; continue; }
      cur+=ch;
    }
    out.push(cur);
    return out;
  }
  const headers = splitCSV(nonEmpty[0]).map(h=>h.trim());
  const normHeaders = headers.map(h=>normalizeHeader(h));
  const rows = nonEmpty.slice(1).map(line => {
    const cells = splitCSV(line);
    const obj = {}; headers.forEach((h,idx)=> obj[h] = (cells[idx]!==undefined ? cells[idx] : ""));
    return obj;
  }).filter(r => Object.values(r).some(v => (v||"").trim()!==""));
  return { headers, normHeaders, rows };
}
function pickHeader(aliasList, headers, normHeaders){
  for(const a of aliasList){
    const na = normalizeHeader(a);
    const i = normHeaders.indexOf(na);
    if(i>=0) return headers[i];
    const j = normHeaders.findIndex(h => h.startsWith(na));
    if(j>=0) return headers[j];
    const k = normHeaders.findIndex(h => h.includes(na));
    if(k>=0) return headers[k];
  }
  return null;
}
const PRESETS = {
  ibkr: {
    ticker: ["underlying symbol","underlying","simbolo subyacente"],
    option_type: ["put/call","right","tipo","put o call"],
    action: ["buy/sell","side","compra/venta"],
    open_close: ["open/close","open close","opening/closing","oc","opening or closing"],
    strike: ["strike","strike price","precio de ejercicio"],
    expiry: ["expiration date","expiration","fecha de vencimiento","vencimiento"],
    premium: ["trade price","price","fill price","precio de la operacion","precio de ejecucion"],
    contracts: ["quantity","qty","cantidad","contracts"],
    fees: ["commission","commissions & fees","comisiones","comision","fees"],
    pl: ["realized p/l","p/l","profit/loss","ganancia/perdida realizada","p&l realizado"],
    open_date: ["trade date","trade date/time","fecha de operacion","fecha/hora de la operacion"],
    close_date: [],
    notes: ["description","descripcion","instrument"],
    title: ["underlying symbol","underlying"]
  },
  tos: {
    ticker: ["underlying symbol","symbol","root","symbol root"],
    option_type: ["put/call","right","type","option type"],
    action: ["buy/sell","side","action","b/s","order action","instruction"],
    open_close: ["open/close","opening/closing","oc","position effect"],
    strike: ["strike","strike price"],
    expiry: ["expiration date","expiration","exp date"],
    premium: ["price","trade price","fill price","avg price","average price"],
    contracts: ["quantity","qty","contracts","filled quantity"],
    fees: ["commission","fees","exchange fees","reg fees","clearing fees"],
    pl: ["p/l","realized p/l","realized profit/loss"],
    open_date: ["trade date","date","fill date","execution time"],
    close_date: [],
    notes: ["description","instrument","order #","order id"],
    title: ["underlying symbol","symbol","root"]
  },
  tasty: {
    ticker: ["underlying symbol","underlying","symbol"],
    option_type: ["put/call","right","type","option type"],
    action: ["side","action","buy/sell","b/s","instruction"],
    open_close: ["open/close","opening/closing","position effect","oc"],
    strike: ["strike","strike price"],
    expiry: ["expiration date","expiration","expiry"],
    premium: ["price","trade price","fill price"],
    contracts: ["qty","quantity","contracts"],
    fees: ["commission","fees","clearing fee","exchange fee","reg fee"],
    pl: ["realized p/l","p/l","realized profit/loss"],
    open_date: ["date","trade date","fill date"],
    close_date: [],
    notes: ["description","notes"],
    title: ["underlying symbol","underlying","symbol"]
  },
  tradestation: {
    ticker: ["symbol","underlying symbol"],
    option_type: ["put/call","right","type","option type","call/put"],
    action: ["buy/sell","side","action","b/s","instruction"],
    open_close: ["open/close","opening/closing","position effect","oc"],
    strike: ["strike","strike price"],
    expiry: ["expiration date","expiration","expiry"],
    premium: ["price","fill price","trade price","execution price"],
    contracts: ["quantity","qty","contracts"],
    fees: ["commission","fees","exchange fees","clearing fees","regulatory fees"],
    pl: ["realized p/l","p/l","closed pl","realized profit/loss"],
    open_date: ["date","trade date","execution time","fill date"],
    close_date: [],
    notes: ["description","comment"],
    title: ["symbol","underlying symbol"]
  },
  tradier: {
    ticker: ["symbol","underlying symbol","underlying","root symbol","option symbol","instrument"],
    option_type: ["put/call","right","type","option type","option side"],
    action: ["buy/sell","side","action","b/s","order action","instruction","transaction"],
    open_close: ["position effect","open/close","opening/closing","oc","effect"],
    strike: ["strike","strike price","option strike"],
    expiry: ["expiration","expiration date","expiry","option expiration"],
    premium: ["price","trade price","fill price","execution price","amount"],
    contracts: ["quantity","qty","contracts","filled quantity","filled qty"],
    fees: ["commission","fees","exchange fees","regulatory fees","clearing fees","reg fee","clearing fee","other fees"],
    pl: ["realized p/l","p/l","realized profit/loss","p/l realized","gain/loss"],
    open_date: ["trade date","date","execution time","trade time","timestamp"],
    close_date: ["close date","closing date"],
    notes: ["description","memo","note","comment","details"],
    title: ["symbol","underlying","root symbol","option symbol"]
  },
  // Mapeos específicos:
  tradier_activity: {
    // Activity CSV: típicamente: Activity ID, Date, Type, Symbol, Description, Quantity, Price, Amount, Commission, Fees
    ticker: ["symbol"],
    option_type: ["right","type","option type","description"],
    action: ["type","transaction","action"],
    open_close: ["position effect","effect","open/close"],
    strike: ["strike","option strike","description"],
    expiry: ["expiration","option expiration","description"],
    premium: ["price","amount","trade price","execution price"],
    contracts: ["quantity","qty"],
    fees: ["commission","fees"],
    pl: ["realized p/l","p/l","gain/loss"],
    open_date: ["date","trade date","timestamp"],
    close_date: ["close date"],
    notes: ["description","memo","details"],
    title: ["symbol"]
  },
  tradier_statement: {
    // Statement CSV: suele traer Option Symbol, Root Symbol, Strike, Expiration, Right, Quantity, Price, Commission, Fees, Realized P/L
    ticker: ["root symbol","underlying","symbol"],
    option_type: ["right","option right"],
    action: ["buy/sell","side","action"],
    open_close: ["position effect","open/close","effect"],
    strike: ["strike","option strike"],
    expiry: ["expiration","option expiration","expiry"],
    premium: ["price","trade price","fill price"],
    contracts: ["quantity","qty","contracts"],
    fees: ["commission","fees","regulatory fees","clearing fees"],
    pl: ["realized p/l","p/l","realized profit/loss"],
    open_date: ["trade date","date","execution time"],
    close_date: ["close date","closing date"],
    notes: ["note","comment","description"],
    title: ["root symbol","symbol"]
  }
};
const AUTO_UNION = (()=>{
  const out={};
  for(const key of Object.keys(PRESETS)) for(const field of Object.keys(PRESETS[key])){
    out[field] = Array.from(new Set([...(out[field]||[]), ...PRESETS[key][field]]));
  }
  return out;
})();

function detectPreset(normHeaders){
  const score = {ibkr:0,tos:0,tasty:0,tradestation:0,tradier:0,tradier_activity:0,tradier_statement:0};
  const sig = {
    ibkr:["underlying symbol","realized p/l","trade date/time"],
    tos:["order #","execution time","avg price","position effect"],
    tasty:["tasty","fees","clearing fee"],
    tradestation:["trade station","closed pl","execution price"],
    tradier:["position effect","root symbol","option symbol"],
    tradier_activity:["activity id","amount","description"],
    tradier_statement:["root symbol","option symbol","realized p/l"]
  };
  const normSet = new Set(normHeaders);
  for(const p of Object.keys(score)){
    for(const s of sig[p]){
      for(const h of normSet){ if(h.includes(s)) { score[p]+=2; break; } }
    }
  }
  for(const p of Object.keys(score)){
    for(const f of Object.keys(PRESETS[p])){
      const arr = PRESETS[p][f];
      if(arr.some(a => normHeaders.some(h => h.includes(normalizeHeader(a))))) score[p]+=1;
    }
  }
  const best = Object.entries(score).sort((a,b)=>b[1]-a[1])[0];
  return best && best[1]>0 ? best[0] : null;
}

function headerFor(field, headers, normHeaders, presetKey){
  const dictionary = presetKey==="auto" ? AUTO_UNION : PRESETS[presetKey] || AUTO_UNION;
  return pickHeader(dictionary[field]||[], headers, normHeaders);
}

function valueNum(v){ const n=Number((v||"").toString().replace(/[^0-9.\-]/g,"")); return isFinite(n)?n:0; }

function classifyAction(rawAction, qty, openCloseVal){
  const s = (rawAction||"").toString().toLowerCase();
  const oc = (openCloseVal||"").toString().toLowerCase();
  const q = Number(qty||0);
  let act = "";
  let isClose = false;
  if(/buy\s*to\s*close|btc\b/.test(s) || /close/.test(oc)){ act="Compra"; isClose=true; }
  else if(/sell\s*to\s*close|stc\b/.test(s) || /close/.test(oc)){ act="Venta"; isClose=true; }
  else if(/buy\s*to\s*open|bto\b/.test(s) || /open/.test(oc)){ act="Compra"; isClose=false; }
  else if(/sell\s*to\s*open|sto\b/.test(s) || /open/.test(oc)){ act="Venta"; isClose=false; }
  else if(/sell/.test(s)){ act="Venta"; }
  else if(/buy/.test(s)){ act="Compra"; }
  if(!isClose){
    if(act==="Compra" && q<0) isClose=true;
    if(act==="Venta" && q<0) isClose=false;
  }
  return { act: act || "Venta", isClose };
}

function buildMapping(headers, normHeaders, presetKey){
  const fields = ["ticker","option_type","action","open_close","strike","expiry","premium","contracts","fees","pl","open_date","close_date","notes","title"];
  const mapping = {};
  for(const f of fields){ mapping[f] = headerFor(f, headers, normHeaders, presetKey); }
  const required = ["ticker","option_type","action","strike","expiry","premium","contracts"];
  const missing = required.filter(k => !mapping[k]);
  return { mapping, required, missing };
}

function importCSV_parseOne(text, presetKey, globalSets){
  const { headers, normHeaders, rows } = parseCSV(text);
  let preset = presetKey;
  if(preset==="auto"){
    const guess = detectPreset(normHeaders);
    if(guess) preset = guess;
  }
  const { mapping, missing } = buildMapping(headers, normHeaders, presetKey==="auto"? "auto" : preset);

  if(missing.length){
    return { error: `Preset "${presetKey}" ${presetKey==="auto" && preset ? f"(auto→{preset})" : ""}: faltan columnas: ${missing.join(", ")}` };
  }

  const ps = globalSets.positions;
  const posIndex = globalSets.posIndex;
  const dedupe = globalSets.dedupe;

  let added = 0, skipped = 0;
  for(const row of rows){
    const titleKey = (mapping.title && row[mapping.title]) || (mapping.ticker && row[mapping.ticker]) || "Import CSV";
    if(!posIndex.has(titleKey)){
      const pos = {
        id: crypto.randomUUID?crypto.randomUUID():String(Date.now()),
        title: String(titleKey||"Import CSV"),
        strategy: "",
        open_date: (mapping.open_date && (row[mapping.open_date]||"").slice(0,10)) || todayISO(),
        close_date: "",
        status: "Abierta",
        cost_basis: "",
        shares: 0,
        tags: ["import_csv", preset||presetKey],
        notes: "",
        tax_country: "CA",
        account_type: "Margin",
        legs: [], groups: []
      };
      ps.push(pos); posIndex.set(titleKey, pos);
    }
    const pos = posIndex.get(titleKey);

    const rawType = mapping.option_type ? String(row[mapping.option_type]||"") : "";
    let optType = /put/i.test(rawType) && !/call/i.test(rawType) ? "Put" : (/call|c\b/i.test(rawType) ? "Call" : (rawType.toLowerCase().includes("p") && !rawType.toLowerCase().includes("c") ? "Put" : "Call"));

    const rawAction = mapping.action ? String(row[mapping.action]||"") : "";
    const openCloseVal = mapping.open_close ? row[mapping.open_close] : "";
    const qtyRaw = mapping.contracts ? row[mapping.contracts] : "1";
    const qtyAbs = Math.abs(valueNum(qtyRaw)||1);
    const { act, isClose } = classifyAction(rawAction, valueNum(qtyRaw), openCloseVal);

    const key = [
      String(row[mapping.ticker]||"").toUpperCase(),
      optType, act, isClose ? "CLOSE":"OPEN",
      String(row[mapping.strike]||""),
      (row[mapping.expiry]||"").slice(0,10),
      (row[mapping.open_date]||"").slice(0,10),
      String(row[mapping.premium]||""),
      String(qtyAbs)
    ].join("|");
    if(dedupe.has(key)){ skipped++; continue; }
    dedupe.add(key);

    const leg = {
      id: crypto.randomUUID?crypto.randomUUID():String(Date.now()),
      ticker: String(row[mapping.ticker]||"").toUpperCase(),
      option_type: optType,
      action: act,
      strike: mapping.strike ? row[mapping.strike] : "",
      expiry: mapping.expiry ? (row[mapping.expiry]||"").slice(0,10) : "",
      premium: mapping.premium ? row[mapping.premium] : "",
      contracts: String(qtyAbs),
      underlying: "",
      fees: String(mapping.fees ? row[mapping.fees] : "0"),
      open_date: mapping.open_date ? (row[mapping.open_date]||"").slice(0,10) : todayISO(),
      close_date: isClose ? ((mapping.close_date && row[mapping.close_date]) ? String(row[mapping.close_date]).slice(0,10) : ((mapping.open_date && row[mapping.open_date]) ? String(row[mapping.open_date]).slice(0,10) : todayISO())) : "",
      status: isClose ? "Cerrada" : "Abierta",
      pl: mapping.pl ? row[mapping.pl] : "",
      notes: mapping.notes ? row[mapping.notes] : "",
      width: ""
    };
    pos.legs.push(leg);
    autoDetectSpreads(pos);
    autoCreateGroups(pos);
    added++;
  }
  return { added, skipped, preset: preset||presetKey };
}

async function importCSV_multi(files, presetKey="auto"){
  const globalSets = { positions: loadPositions(), posIndex: new Map(), dedupe: new Set() };
  for(const p of globalSets.positions){ globalSets.posIndex.set(p.title, p); }

  let totalAdded=0, totalSkipped=0, usedPreset=null;
  for(const file of files){
    const text = await file.text();
    const res = importCSV_parseOne(text, presetKey, globalSets);
    if(res.error){ alert("Archivo: "+file.name+" → "+res.error); continue; }
    totalAdded += res.added||0; totalSkipped += res.skipped||0; usedPreset = usedPreset || res.preset;
  }
  savePositions(globalSets.positions);
  renderPositions();
  alert(`Importación múltiple completada (${presetKey}${usedPreset && presetKey==="auto" ? "→"+usedPreset : ""}).\nAñadidas: ${totalAdded}\nOmitidas (duplicadas): ${totalSkipped}`);
}

// ====== Partial close helper ======
function partialCloseLeg(pos, legIdx, contractsToClose, plTotal, fees=0){
  const l = pos.legs[legIdx]; if(!l) return;
  const total = Number(l.contracts||0);
  contractsToClose = Math.min(total, Math.max(1, Number(contractsToClose||0)));
  const remaining = total - contractsToClose;
  if (remaining < 0) return;
  const closedLeg = {...l};
  closedLeg.id = crypto.randomUUID?crypto.randomUUID():String(Date.now());
  closedLeg.contracts = String(contractsToClose);
  closedLeg.status = "Cerrada";
  closedLeg.close_date = todayISO();
  closedLeg.pl = String(plTotal);
  closedLeg.fees = String(Number(closedLeg.fees||0) + Number(fees||0));
  l.contracts = String(remaining);
  if (remaining===0){ l.status="Cerrada"; l.close_date = l.close_date || todayISO(); }
  pos.legs.splice(legIdx+1, 0, closedLeg);
}

// ====== CSV export / JSON backup ======
function exportCSV(){
  const headers=["position_id","position_title","strategy","pos_status","open_date","close_date","cost_basis","shares","tags","tax_country","account_type","group_count","leg_id","ticker","option_type","action","strike","expiry","DTE","premium","contracts","underlying","fees","leg_status","pl","leg_open_date","leg_close_date","notes","width"];
  const rows=[headers.join(",")];
  for(const p of loadPositions()){
    const groupCount=(p.groups||[]).length;
    for(const l of (p.legs||[])){
      const vals=[p.id,p.title,p.strategy,p.status,p.open_date,p.close_date,p.cost_basis,p.shares,(p.tags||[]).join("|"),p.tax_country||"",p.account_type||"",groupCount,l.id,l.ticker,l.option_type,l.action,l.strike,l.expiry,String(dte(l.expiry)),l.premium,l.contracts,l.underlying,l.fees,l.status,l.pl,l.open_date,l.close_date,l.notes,l.width||""];
      const cells=vals.map(v=>{ const s=String(v??"").replace(/"/g,'""'); return /[",\n]/.test(s)?`"${s}"`:s; });
      rows.push(cells.join(","));
    }
  }
  const blob=new Blob([rows.join("\n")],{type:"text/csv;charset=utf-8"});
  const url=URL.createObjectURL(blob); const a=document.createElement("a"); a.href=url; a.download="positions_v7_5.csv"; a.click(); URL.revokeObjectURL(url);
}
function backupJSON(){
  const payload={version:7.5, exported_at:new Date().toISOString(), positions:loadPositions()};
  const blob=new Blob([JSON.stringify(payload,null,2)],{type:"application/json"});
  const url=URL.createObjectURL(blob); const a=document.createElement("a"); a.href=url; a.download="positions_backup_v7_5.json"; a.click(); URL.revokeObjectURL(url);
}
function importJSONFile(file){
  const reader=new FileReader();
  reader.onload=()=>{
    try{
      const data=JSON.parse(reader.result); const positions=Array.isArray(data)?data:(data.positions||[]);
      if(!Array.isArray(positions)) throw new Error("Formato inválido");
      const current=loadPositions(); const merged=[...positions, ...current];
      savePositions(merged); renderPositions(); alert("Importación completada.");
    }catch(e){ alert("No se pudo importar: "+e.message); }
  };
  reader.readAsText(file);
}

// ====== Assignment helpers ======
function applyAssignment(pos, type){
  const idx=prompt("Índice de la pierna (0..n-1) para asignación/ejercicio:"); if(idx===null) return;
  const i=Number(idx); const leg=(pos.legs||[])[i]; if(!leg){ alert("Índice inválido."); return; }
  const qty=Number(leg.contracts||0)*100; const strike=Number(leg.strike||0);
  if(type==="PUT_ASSIGN"){
    const prevShares=Number(pos.shares||0), prevBasis=Number(pos.cost_basis||0);
    const newShares=prevShares+qty; const totalCost=strike*qty; const newBasis=newShares?((prevShares*prevBasis)+totalCost)/newShares:0;
    pos.shares=newShares; pos.cost_basis=newBasis; pos.status="Asignada"; leg.status="Asignada"; leg.close_date=todayISO();
  }else if(type==="CALL_ASSIGN"){
    const prevShares=Number(pos.shares||0); if(prevShares<qty){ alert("No hay suficientes acciones."); return; }
    const basis=Number(pos.cost_basis||0); const plShares=(strike-basis)*qty; leg.pl=Number(leg.pl||0)+plShares; pos.shares=prevShares-qty; pos.status="Asignada"; leg.status="Asignada"; leg.close_date=todayISO();
  }
}

// ====== Rolling (manual + reglas) ======
function simulateRoll(){
  const ps=loadPositions(); if(ps.length===0){ alert("No hay posiciones."); return; }
  const pickTitle=prompt("Título de la posición a rolar (exacto):\n"+ps.map(p=>p.title).join("\n"));
  const pos=ps.find(p=>p.title===pickTitle); if(!pos){ alert("No encontrada."); return; }
  const legIdx=Number(prompt("Índice de la pierna a rolar (0..n-1):")); const leg=pos.legs[legIdx]; if(!leg){ alert("Índice inválido."); return; }
  const newExpiry=prompt("Nueva fecha de vencimiento (YYYY-MM-DD):", leg.expiry);
  const newStrike=prompt("Nuevo strike:", leg.strike);
  const addPremium=Number(prompt("Prima adicional que se recibe (+) o paga (−):","0")||0);
  const addFees=Number(prompt("Fees adicionales:","0")||0);
  const currentPL=Number(leg.pl||0); const netCredit=addPremium*Number(leg.contracts||0)*100 - addFees; const newPL=currentPL+netCredit;
  const car=capitalAtRisk(pos); const days=Math.max(1, daysBetween(pos.open_date || todayISO(), newExpiry)); const roi=car>0 ? (positionPL(pos)-Number(leg.pl||0)+newPL) / car : null; const ann=roi!=null ? roi*(365/Math.max(1,days)) : null;
  const msg=`Rolling de ${leg.ticker} ${leg.option_type} ${leg.action}
Prima neta (después de fees): ${fmt(netCredit)}
P&L de la pierna pasaría de ${fmt(currentPL)} a ${fmt(newPL)}
ROI hipotético posición: ${roi!=null?fmt(roi*100)+"%":"—"} • Anualizado: ${ann!=null?fmt(ann*100)+"%":"—"}

¿Aplicar cambios?`;
  if(confirm(msg)){ leg.expiry=newExpiry; leg.strike=newStrike; leg.pl=newPL; leg.notes=(leg.notes||"")+" | Rolled"; autoDetectSpreads(pos); autoCreateGroups(pos); savePositions(ps); renderPositions(); }
}

function autoRollByRules(){
  const ps=loadPositions(); if(ps.length===0){ alert("No hay posiciones."); return; }
  const dteTh=Number(prompt("Umbral de DTE (<=):", "7")||7);
  const addDays=Number(prompt("Agregar días al vencimiento (ej. 14):","14")||14);
  const minCreditPerContract=Number(prompt("Crédito neto mínimo por contrato (USD):","10")||10);
  const applyAll=confirm("¿Aplicar automáticamente todos los rollings sugeridos? (OK=Sí, Cancel=Revisar uno por uno)");
  let applied=0, suggested=0;
  for(const p of ps){
    for(let i=0;i<(p.legs||[]).length;i++){
      const l=p.legs[i];
      if((l.status||"Abierta")!=="Abierta") continue;
      if(l.action!=="Venta") continue;
      const d=dte(l.expiry);
      if(d==="" || d>dteTh) continue;
      suggested++;
      const newExp = new Date(l.expiry+"T00:00:00"); newExp.setDate(newExp.getDate()+addDays);
      const newExpiryISO = newExp.toISOString().slice(0,10);
      const estCredit = minCreditPerContract;
      const netCredit = estCredit*Number(l.contracts||0);
      const msg = `Sugerencia: ${p.title}\n${l.ticker} ${l.option_type} ${l.action} ${l.strike} exp ${l.expiry} (DTE ${d})\n→ Roll a ${newExpiryISO} (mismo strike)\nCrédito estimado: ${fmt(netCredit)}\n¿Aplicar?`;
      if(applyAll || confirm(msg)){
        l.expiry = newExpiryISO;
        l.pl = String(Number(l.pl||0) + netCredit);
        l.notes = (l.notes||"") + ` | Auto-rolled +${fmt(netCredit)} to ${newExpiryISO}`;
        applied++;
      }
    }
    autoDetectSpreads(p); autoCreateGroups(p);
  }
  savePositions(ps); renderPositions();
  alert(`Rolling por reglas: sugeridos=${suggested}, aplicados=${applied}`);
}

// ====== Filters & charts ======
function currentFilters(){ return { q:(document.getElementById("search").value||"").trim(), status:document.getElementById("statusFilter").value, tag:(document.getElementById("tagFilter").value||"").trim(), from:document.getElementById("fromDate").value, to:document.getElementById("toDate").value }; }
function applyFiltersToPositions(list,f){ return list.filter(p=>{ const blob=`${p.title} ${p.notes} ${(p.tags||[]).join(" ")} ${(p.legs||[]).map(l=>l.ticker+" "+l.notes).join(" ")}`.toLowerCase(); if(f.q && !blob.includes(f.q.toLowerCase())) return false; if(f.status!=="all" && (p.status||"Abierta")!==f.status) return false; if(f.tag){ const tags=(p.tags||[]).map(t=>t.toLowerCase().trim()); if(!tags.includes(f.tag.toLowerCase().trim())) return false; } if(f.from && (!p.open_date || p.open_date < f.from)) return false; if(f.to && (!p.open_date || p.open_date > f.to)) return false; return true; }); }
function refreshViewsSelect(){ const sel=document.getElementById("savedViews"); const vs=loadViews(); sel.innerHTML=`<option value="">(vistas guardadas)</option>` + vs.map(v=>`<option>${v.name}</option>`).join(""); }
function saveCurrentView(){ const name=prompt("Nombre de la vista:"); if(!name) return; const views=loadViews(); views.push({name, filters:currentFilters()}); saveViews(views); refreshViewsSelect(); alert("Vista guardada."); }
function deleteCurrentView(){ const sel=document.getElementById("savedViews"); const name=sel.value; if(!name) return; const views=loadViews().filter(v=>v.name!==name); saveViews(views); refreshViewsSelect(); }
function applySelectedView(){ const sel=document.getElementById("savedViews"); const name=sel.value; if(!name) return; const v=loadViews().find(x=>x.name===name); if(!v) return; const f=v.filters; document.getElementById("search").value=f.q||""; document.getElementById("statusFilter").value=f.status||"all"; document.getElementById("tagFilter").value=f.tag||""; document.getElementById("fromDate").value=f.from||""; document.getElementById("toDate").value=f.to||""; renderPositions(); }

function enumerateDays(start,end){ const out=[]; let d=new Date(start); const E=new Date(end); while(d<=E){ out.push(d.toISOString().slice(0,10)); d.setDate(d.getDate()+1);} return out; }
function dateBounds(){ const ps=loadPositions(); const opens=ps.map(p=>p.open_date).filter(Boolean).sort(); const closes=ps.map(p=>p.close_date || todayISO()).sort(); const start=opens[0]||todayISO(); const end=closes[closes.length-1]||todayISO(); return {start,end}; }
function timeSeries(){ const {start,end}=dateBounds(); const days=enumerateDays(start,end); const eq=[]; const cap=[]; let cum=0; for(const day of days){ let capDay=0, pnlDay=0; for(const p of loadPositions()){ const opened=p.open_date && day>=p.open_date; const closed=p.close_date && day>p.close_date; if(opened && !closed) capDay += capitalAtRisk(p); for(const l of (p.legs||[])){ if(l.close_date===day && ["Cerrada","Asignada","Ejercitada"].includes(l.status)){ pnlDay += Number(l.pl||0) - Number(l.fees||0); } } } cum+=pnlDay; eq.push(cum); cap.push(capDay);} return {days,eq,cap}; }
function wireCharts(){ const canvas=document.getElementById("chartCanvas"); document.getElementById("chartEq").addEventListener("click",()=>{ const {days,eq}=timeSeries(); drawLineChart(canvas, days, eq, "Equity (acumulado P&L)"); }); document.getElementById("chartCap").addEventListener("click",()=>{ const {days,cap}=timeSeries(); drawLineChart(canvas, days, cap, "Capital comprometido diario"); }); document.getElementById("chartPL").addEventListener("click",()=>{ const map=new Map(); for(const p of loadPositions()) for(const l of (p.legs||[])){ if(l.close_date && ["Cerrada","Asignada","Ejercitada"].includes(l.status)){ const m=l.close_date.slice(0,7); const net=Number(l.pl||0)-Number(l.fees||0); map.set(m,(map.get(m)||0)+net); } } const labels=Array.from(map.keys()).sort(); const values=labels.map(k=>map.get(k)); drawBarChart(canvas, labels, values, "P&L por mes (neto)"); }); document.getElementById("chartByTicker").addEventListener("click",()=>{ const map=new Map(); for(const p of loadPositions()) for(const l of (p.legs||[])){ if(l.close_date && ["Cerrada","Asignada","Ejercitada"].includes(l.status)){ const net=Number(l.pl||0)-Number(l.fees||0); map.set(l.ticker,(map.get(l.ticker)||0)+net); } } const labels=Array.from(map.keys()).sort(); const values=labels.map(k=>map.get(k)); drawBarChart(canvas, labels, values, "P&L por ticker (neto)"); }); document.getElementById("chartPremios").addEventListener("click",()=>{ let credit=0, fees=0; for(const p of loadPositions()) for(const l of (p.legs||[])){ const sign=l.action==="Venta"?1:-1; credit += sign*Number(l.premium||0)*Number(l.contracts||0)*100; fees += Number(l.fees||0);} drawBarChart(canvas, ["Crédito neto","Fees"], [credit, -fees], "Crédito neto vs Fees"); }); document.getElementById("chartROI").addEventListener("click",()=>{ const map=new Map(); for(const p of loadPositions()){ const {roi}=positionROI(p); const strat=p.strategy||"(mixta)"; if(roi==null || !isFinite(roi)) continue; map.set(strat, (map.get(strat)||[]).concat([roi*100])); } const labels=Array.from(map.keys()).sort(); const values=labels.map(k=>{ const arr=map.get(k); return arr.reduce((a,b)=>a+b,0)/arr.length; }); drawBarChart(canvas, labels, values, "ROI (%) medio por estrategia"); }); }

// ====== CSV Tester ======
function testerSampleText(){
return `Activity ID,Date,Type,Symbol,Description,Quantity,Price,Amount,Commission,Fees
12345,2025-08-01,SELL_TO_OPEN,AAPL,SELL 1 AAPL 19-JUL-2025 180 CALL,-1,1.25,125.00,0.50,0.60
12346,2025-08-10,BUY_TO_CLOSE,AAPL,BUY 1 AAPL 19-JUL-2025 180 CALL,1,0.50,-50.00,0.50,0.60`;
}

async function runCsvTester(){
  const presetSel=document.getElementById("testerPreset").value||"auto";
  const ta=document.getElementById("csvTester");
  const file=document.getElementById("testerFile").files[0];
  let text = ta.value.trim();
  if(file){ text = await file.text(); }
  if(!text){ alert("Pega algunas líneas o carga un archivo."); return; }

  const {headers, normHeaders, rows} = parseCSV(text);
  let detected = presetSel;
  if(presetSel==="auto"){
    const guess=detectPreset(normHeaders);
    if(guess) detected=guess;
  }
  const {mapping, missing} = buildMapping(headers, normHeaders, detected==="auto" ? "auto" : detected);

  // Preview first 3 legs
  const prev = rows.slice(0,3).map((row,idx)=>{
    const rawType = mapping.option_type ? String(row[mapping.option_type]||"") : "";
    let optType = /put/i.test(rawType) && !/call/i.test(rawType) ? "Put" : (/call|c\b/i.test(rawType) ? "Call" : (rawType.toLowerCase().includes("p") && !rawType.toLowerCase().includes("c") ? "Put" : "Call"));
    const rawAction = mapping.action ? String(row[mapping.action]||"") : "";
    const openCloseVal = mapping.open_close ? row[mapping.open_close] : "";
    const qtyRaw = mapping.contracts ? row[mapping.contracts] : "1";
    const qtyAbs = Math.abs(valueNum(qtyRaw)||1);
    const { act, isClose } = classifyAction(rawAction, valueNum(qtyRaw), openCloseVal);
    return {
      idx,
      ticker: mapping.ticker? row[mapping.ticker] : "",
      type: optType,
      action: act + (isClose ? " (Cierre)" : " (Apertura)"),
      strike: mapping.strike? row[mapping.strike] : "",
      expiry: mapping.expiry? (row[mapping.expiry]||"").slice(0,10) : "",
      premium: mapping.premium? row[mapping.premium] : "",
      qty: String(qtyAbs),
      fees: mapping.fees? row[mapping.fees] : "0",
      open_date: mapping.open_date? (row[mapping.open_date]||"").slice(0,10) : "",
      close_date: isClose ? ((mapping.close_date && row[mapping.close_date]) ? String(row[mapping.close_date]).slice(0,10) : (mapping.open_date ? String(row[mapping.open_date]).slice(0,10) : "")) : "",
      notes: mapping.notes? row[mapping.notes] : ""
    };
  });

  // Mapping table
  const mapRows = Object.entries(mapping).map(([k,v])=>`<tr><td>${k}</td><td>${v||"<span class='muted'>—</span>"}</td></tr>`).join("");
  const prevRows = prev.map(p=>`<tr><td>${p.idx}</td><td>${p.ticker}</td><td>${p.type}</td><td>${p.action}</td><td>${p.strike}</td><td>${p.expiry}</td><td>${p.premium}</td><td>${p.qty}</td><td>${p.fees}</td><td>${p.open_date}</td><td>${p.close_date}</td><td>${p.notes}</td></tr>`).join("");

  document.getElementById("testerOut").innerHTML = `
    <h4>Resultado del Tester</h4>
    <div class="tableWrap"><table>
      <thead><tr><th>Campo interno</th><th>Columna detectada</th></tr></thead>
      <tbody>${mapRows}</tbody>
    </table></div>
    ${missing.length? `<p class="muted">⚠️ Faltan columnas requeridas: <strong>${missing.join(", ")}</strong></p>` : `<p>✅ Todas las columnas requeridas mapeadas.</p>`}
    <h4>Vista previa (primeras 3 filas)</h4>
    <div class="tableWrap"><table>
      <thead><tr><th>#</th><th>Ticker</th><th>Tipo</th><th>Acción</th><th>Strike</th><th>Venc.</th><th>Prima</th><th>Contr.</th><th>Fees</th><th>Open</th><th>Close</th><th>Notas</th></tr></thead>
      <tbody>${prevRows || '<tr><td colspan="12" class="muted">Sin datos</td></tr>'}</tbody>
    </table></div>
    <p class="muted">Preset seleccionado: <strong>${presetSel}</strong> • Detectado: <strong>${detected}</strong> • Cabeceras (${headers.length}): <code>${headers.join(", ")}</code></p>
  `;
}

function wireCsvTester(){
  document.getElementById("testerRun").addEventListener("click", runCsvTester);
  document.getElementById("testerSample").addEventListener("click", ()=>{
    document.getElementById("testerPreset").value = "tradier_activity";
    document.getElementById("csvTester").value = testerSampleText();
    document.getElementById("testerFile").value = "";
  });
}

// ====== Wiring & init ======
function refreshPositionSelect(){ const sel=document.getElementById("positionSelect"); const positions=loadPositions(); const current=sel.value; sel.innerHTML=positions.map(p=>`<option value="${p.id}">${p.title}</option>`).join(""); if(current) sel.value=current; }
function renderPositions(){ const cont=document.getElementById("positionsContainer"); cont.innerHTML=""; const list=applyFiltersToPositions(loadPositions(), currentFilters()); list.forEach((p,idx)=>cont.insertAdjacentHTML("beforeend", renderPosition(p, idx))); wireButtons(); refreshDashboard(); refreshPositionSelect(); }
function refreshDashboard(){ kpisAndStrategyTable(); }
function wireTools(){ document.getElementById("simRoll").addEventListener("click", simulateRoll); document.getElementById("enableAlerts").addEventListener("click", enableAlerts); document.getElementById("autoRoll").addEventListener("click", autoRollByRules); document.getElementById("leadHours").value = loadLeadHours(); }

async function enableAlerts(){
  const lead=Number(document.getElementById("leadHours").value||36); saveLeadHours(lead);
  if(!("Notification" in window)){ alert("Tu navegador no soporta notificaciones."); return; }
  const perm=await Notification.requestPermission(); if(perm!=="granted"){ alert("Permiso no concedido."); return; }
  const now=new Date();
  for(const p of loadPositions()) for(const l of (p.legs||[])){
    if(!l.expiry) continue; const exp=new Date(l.expiry+"T16:00:00"); const diff=exp-now;
    if(diff>0 && diff<lead*3600*1000 && (l.status||"Abierta")==="Abierta"){
      setTimeout(()=>{ new Notification("Vencimiento próximo",{ body:`${p.title} — ${l.ticker} ${l.option_type} ${l.action} ${l.strike} vence ${l.expiry} (${dte(l.expiry)} DTE)` }); }, Math.min(diff, 5000));
    }
  }
  alert(`Alertas configuradas con ${lead}h de anticipo.`);
}

function wireButtons(){
  document.querySelectorAll("[data-act]").forEach(btn=>{
    btn.addEventListener("click",()=>{
      const act=btn.dataset.act; const idx=Number(btn.dataset.idx);
      const legIdx = btn.dataset.leg ? Number(btn.dataset.leg) : null;
      const gid = btn.dataset.gid || null;
      const ps=loadPositions(); const p=ps[idx]; if(!p) return;

      if(act==="pos-del"){ if(confirm("¿Eliminar posición?")){ ps.splice(idx,1); savePositions(ps); renderPositions(); } }
      if(act==="pos-edit"){ const fields=["title","strategy","open_date","close_date","cost_basis","shares","notes","status","tags","tax_country","account_type"]; for(const f of fields){ const cur=f==="tags"?(p.tags||[]).join(", "):(p[f]??""); const val=prompt(`Editar ${f}:`, cur); if(val===null) continue; if(f==="tags") p.tags=val.split(",").map(s=>s.trim()).filter(Boolean); else p[f]=val; } savePositions(ps); renderPositions(); }
      if(act==="pos-status"){ const st=prompt("Estado: Abierta, Cerrada, Rolled, Asignada, Ejercitada", p.status||"Abierta"); if(st){ p.status=st; if(st==="Cerrada" && !p.close_date) p.close_date=todayISO(); savePositions(ps); renderPositions(); } }
      if(act==="pos-close"){ p.status="Cerrada"; p.close_date=todayISO(); savePositions(ps); renderPositions(); }
      if(act==="pos-assign-put"){ applyAssignment(p, "PUT_ASSIGN"); savePositions(ps); renderPositions(); }
      if(act==="pos-assign-call"){ applyAssignment(p, "CALL_ASSIGN"); savePositions(ps); renderPositions(); }
      if(act==="pos-make-group"){ const name=prompt("Nombre del grupo:"); if(!name) return; const idxs=prompt("Índices de piernas (coma):"); if(!idxs) return; const arr=idxs.split(",").map(s=>Number(s.trim())).filter(Number.isInteger); p.groups=p.groups||[]; p.groups.push({id:crypto.randomUUID?crypto.randomUUID():String(Date.now()), name, legs:arr}); savePositions(ps); renderPositions(); }

      if(act==="grp-del" && gid){ p.groups=(p.groups||[]).filter(g=>g.id!==gid); savePositions(ps); renderPositions(); }
      if(act==="grp-edit" && gid){ const g=(p.groups||[]).find(x=>x.id===gid); if(!g) return; const name=prompt("Nuevo nombre:", g.name); if(name!==null) g.name=name; const idxs=prompt("Nuevos índices (coma):", g.legs.join(",")); if(idxs!==null) g.legs=idxs.split(",").map(s=>Number(s.trim())).filter(Number.isInteger); savePositions(ps); renderPositions(); }
      if(act==="grp-close-partial" && gid){ const g=(p.groups||[]).find(x=>x.id===gid); if(!g) return; const pct=Number(prompt("Porcentaje a cerrar (0-100):","50")||50)/100; for(const li of g.legs){ const l=p.legs[li]; if(!l || (l.status||"Abierta")!=="Abierta") continue; const closeContr=Math.max(1, Math.floor(Number(l.contracts||0)*pct)); const pl=Number(prompt(`P&L total para cerrar ${closeContr} contr. de pierna ${li} (${l.ticker} ${l.option_type} ${l.action} ${l.strike})`,"0")||0); const fees=Number(prompt("Fees para esta pierna cerrada:","0")||0); partialCloseLeg(p, li, closeContr, pl, fees); } savePositions(ps); renderPositions(); }
      if(act==="grp-close-all" && gid){ const g=(p.groups||[]).find(x=>x.id===gid); if(!g) return; for(const li of g.legs){ const l=p.legs[li]; if(!l || (l.status||"Abierta")!=="Abierta") continue; const contr=Number(l.contracts||0); const pl=Number(prompt(`P&L total para cerrar ${contr} contr. de pierna ${li} (${l.ticker} ${l.option_type} ${l.action} ${l.strike})`,"0")||0); const fees=Number(prompt("Fees para esta pierna cerrada:","0")||0); partialCloseLeg(p, li, contr, pl, fees); } savePositions(ps); renderPositions(); }

      if(act==="leg-del" && legIdx!=null){ if(confirm("¿Eliminar pierna?")){ p.legs.splice(legIdx,1); savePositions(ps); renderPositions(); } }
      if(act==="leg-edit" && legIdx!=null){ const l=p.legs[legIdx]; const fields=["ticker","option_type","action","strike","expiry","premium","contracts","underlying","fees","open_date","close_date","status","pl","notes","width"]; for(const f of fields){ const val=prompt(`Editar ${f}:`, l[f]??""); if(val===null) continue; l[f]=(f==="ticker")?val.toUpperCase():val; } autoDetectSpreads(p); autoCreateGroups(p); savePositions(ps); renderPositions(); }
      if(act==="leg-close" && legIdx!=null){ const l=p.legs[legIdx]; l.status="Cerrada"; const pl=prompt("P&L de esta pierna:", l.pl||""); if(pl!==null) l.pl=pl; l.close_date=todayISO(); savePositions(ps); renderPositions(); }
      if(act==="leg-close-partial" && legIdx!=null){ const l=p.legs[legIdx]; const maxContr=Number(l.contracts||0); const c=Number(prompt(`Contratos a cerrar (1..${maxContr}):`, Math.max(1, Math.floor(maxContr/2)))||1); const pl=Number(prompt("P&L total de la parte cerrada:","0")||0); const fees=Number(prompt("Fees de la parte cerrada:","0")||0); partialCloseLeg(p, legIdx, c, pl, fees); savePositions(ps); renderPositions(); }
      if(act==="leg-assign" && legIdx!=null){ const l=p.legs[legIdx]; if(l.option_type==="Put" && l.action==="Venta"){ applyAssignment(p,"PUT_ASSIGN"); } else if(l.option_type==="Call" && l.action==="Venta"){ applyAssignment(p,"CALL_ASSIGN"); } else { alert("Asignación típica: venta de Put (recibes acciones) o venta de Call (entregas acciones)."); } savePositions(ps); renderPositions(); }
    });
  });
}

function createPosition(e){
  e.preventDefault();
  const data=Object.fromEntries(new FormData(e.target).entries());
  const pos={ id:crypto.randomUUID?crypto.randomUUID():String(Date.now()), title:data.title, strategy:data.strategy||"", open_date:data.open_date||todayISO(), close_date:"", status:"Abierta", cost_basis:data.cost_basis||"", shares:Number(data.shares||0), tags:(data.tags||"").split(",").map(s=>s.trim()).filter(Boolean), notes:data.notes||"", tax_country:data.tax_country||"CA", account_type:data.account_type||"Cash", legs:[], groups:[] };
  const ps=loadPositions(); ps.unshift(pos); savePositions(ps); e.target.reset(); renderPositions();
}

function addLeg(e){
  e.preventDefault();
  const data=Object.fromEntries(new FormData(e.target).entries());
  const ps=loadPositions(); const pos=ps.find(x=>x.id===data.position_id); if(!pos){ alert("Selecciona una posición válida."); return; }
  const leg={ id:crypto.randomUUID?crypto.randomUUID():String(Date.now()), ticker:(data.ticker||"").toUpperCase(), option_type:data.option_type, action:data.action, strike:data.strike, expiry:data.expiry, premium:data.premium, contracts:data.contracts, underlying:data.underlying||"", fees:data.fees||0, open_date:pos.open_date||todayISO(), close_date:"", status:"Abierta", pl:"", notes:data.notes||"", width:"" };
  pos.legs.push(leg); autoDetectSpreads(pos); autoCreateGroups(pos); savePositions(ps); e.target.reset(); renderPositions();
}

// ====== Init ======
function init(){
  if(loadPositions().length===0){
    const seed={ id:"seed-v7-5", title:"IC AAPL OCT-18 180/190 (1x)", strategy:"Iron Condor", open_date: todayISO(), close_date:"", status:"Abierta", cost_basis:"", shares:0, tags:["alta IV","semana"], notes:"Ejemplo v7.5", tax_country:"CA", account_type:"Margin", legs:[ {id:"l1",ticker:"AAPL",option_type:"Call",action:"Venta",strike:"190",expiry: new Date(Date.now()+1000*60*60*24*20).toISOString().slice(0,10),premium:"0.80",contracts:"1",underlying:"",fees:"1.0",open_date: todayISO(),close_date:"",status:"Abierta",pl:"",notes:""}, {id:"l2",ticker:"AAPL",option_type:"Call",action:"Compra",strike:"195",expiry: new Date(Date.now()+1000*60*60*24*20).toISOString().slice(0,10),premium:"0.40",contracts:"1",underlying:"",fees:"1.0",open_date: todayISO(),close_date:"",status:"Abierta",pl:"",notes:""}, {id:"l3",ticker:"AAPL",option_type:"Put",action:"Venta",strike:"180",expiry: new Date(Date.now()+1000*60*60*24*20).toISOString().slice(0,10),premium:"0.90",contracts:"1",underlying:"",fees:"1.0",open_date: todayISO(),close_date:"",status:"Abierta",pl:"",notes:""}, {id:"l4",ticker:"AAPL",option_type:"Put",action:"Compra",strike:"175",expiry: new Date(Date.now()+1000*60*60*24*20).toISOString().slice(0,10),premium:"0.45",contracts:"1",underlying:"",fees:"1.0",open_date: todayISO(),close_date:"",status:"Abierta",pl:"",notes:""} ], groups:[] };
    autoDetectSpreads(seed); autoCreateGroups(seed); savePositions([seed]);
  }
  document.getElementById("positionForm").addEventListener("submit", createPosition);
  document.getElementById("legForm").addEventListener("submit", addLeg);

  document.getElementById("search").addEventListener("input", renderPositions);
  document.getElementById("statusFilter").addEventListener("change", renderPositions);
  document.getElementById("tagFilter").addEventListener("input", renderPositions);
  document.getElementById("fromDate").addEventListener("change", renderPositions);
  document.getElementById("toDate").addEventListener("change", renderPositions);

  document.getElementById("exportCsv").addEventListener("click", exportCSV);
  document.getElementById("backupJson").addEventListener("click", backupJSON);
  document.getElementById("importJson").addEventListener("change", (e)=>{ const f=e.target.files[0]; if(f) importJSONFile(f); e.target.value=""; });

  document.getElementById("savedViews").addEventListener("change", applySelectedView);
  document.getElementById("saveView").addEventListener("click", saveCurrentView);
  document.getElementById("deleteView").addEventListener("click", deleteCurrentView);

  document.getElementById("chartEq").click();

  // CSV broker import (multi-file)
  document.getElementById("importCsv").addEventListener("change", async (e)=>{
    const files = Array.from(e.target.files||[]);
    const preset = (document.getElementById("brokerSelect").value||"auto");
    if(files.length>0) await importCSV_multi(files, preset);
    e.target.value="";
  });

  wireCsvTester();
  wireCharts();
  wireTools();
  renderPositions();
}

// PWA
let deferredPrompt;
const installBtn=document.getElementById("installBtn");
const installStatus=document.getElementById("installStatus");
window.addEventListener('beforeinstallprompt',(e)=>{ e.preventDefault(); deferredPrompt=e; installStatus.textContent="App instalable (PWA)."; installBtn.disabled=false; });
installBtn.addEventListener('click', async ()=>{ if(!deferredPrompt){ installStatus.textContent="Si no aparece, ya está instalada o no es compatible."; return; } deferredPrompt.prompt(); const {outcome}=await deferredPrompt.userChoice; installStatus.textContent = outcome==="accepted" ? "Instalada 🎉" : "Instalación cancelada."; deferredPrompt=null; });

document.addEventListener("DOMContentLoaded", init);
