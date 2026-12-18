/* ============================================================
   Qualtech OS — Material Transfer & Tracking (Tracking module)

   Ported from the euro-desiigns "Material Transfer & Inventory
   Tracking" system onto Qualtech's existing catalog + ledger.

   Store (WH-MAIN) dispatches materials to a project site:
     Site raises a Material Request
       -> Store approves (auto-creates a transfer, dispatched)
       -> stock leaves the store into a virtual TRANSIT account
       -> Site confirms receipt (Accepted / Damaged / Short / Need More)
       -> Site stock rises only by the ACCEPTED quantity
       -> Damaged / short -> Loss Register; damage/need-more auto-raise
          a replacement request back to the store.

   Everything is ledger-driven: balances come from state.movements
   (the SAME ledger the rest of Qualtech OS reads via onHand), so the
   dashboard and reports reflect transfers automatically.

   This module is namespaced on window.TT and references Qualtech
   globals (state, svg, IC, esc, save, onHand, openModal, closeModal,
   toast, val, numVal, clone, renderView, COMPANY) without redefining
   them.
   ============================================================ */
'use strict';

(function(){
  /* ---------- virtual ledger locations ---------- */
  const STORE_ID = 'WH-MAIN';
  const VIRTUAL: Record<string,string> = { OPENING:'Opening', TRANSIT:'In Transit', DAMAGED:'Damaged', LOSS:'Loss / Short', PURCHASE:'Procurement', VENDOR:'Vendor', CONSUMED:'Consumed', OUT:'Issued' };

  /* ---------- icons (extend Qualtech's global IC, read by bare reference) ---------- */
  const IC: Record<string,string> = Object.assign({}, (typeof (globalThis as any).IC!=='undefined' ? (globalThis as any).IC : {}), {
    requests:'<path d="M9 4h6v3H9z"/><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><path d="M9 12h6M9 16h4"/>',
    transfers:'<path d="M3 8h13l-3-3M21 16H8l3 3"/>',
    receipts:'<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/><path d="M8.5 14l2 2 4.5-4.5"/>',
    truck:'<path d="M3 7h11v8H3z"/><path d="M14 10h4l3 3v2h-7z"/><circle cx="7" cy="18" r="1.6"/><circle cx="17.5" cy="18" r="1.6"/>',
    alert:'<path d="M12 3l9 16H3z"/><path d="M12 10v4M12 16.5h.01"/>',
    plus:'<path d="M12 5v14M5 12h14"/>',
    edit:'<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    upload:'<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2"/>',
    opening:'<path d="M3 7l9-4 9 4-9 4z"/><path d="M3 7v10l9 4 9-4V7"/>',
    losses:'<path d="M3 7l6 6 4-4 8 8"/><path d="M21 17v-4h-4"/>',
    arrow:'<path d="M19 12H5M12 19l-7-7 7-7"/>',
    materials:'<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
    trash:'<path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13"/>',
    search:'<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
    check:'<path d="M20 6L9 17l-5-5"/>',
    bell:'<path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>',
    reports:'<path d="M4 4v16h16"/><path d="M8 14l3-3 3 2 4-5"/>',
    history:'<path d="M3 12a9 9 0 1 0 9-9 9 9 0 0 0-7 3.3M3 4v3.3H6.3"/><path d="M12 8v4l3 2"/>',
  });

  /* ---------- small helpers ---------- */
  const num = (n: number) => Number(n||0).toLocaleString('en-IN');
  const nowDate = () => new Date().toISOString().slice(0,10);
  const nowTime = () => { const d=new Date(); return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0'); };
  const nowStamp = () => nowDate()+' '+nowTime();
  const jsid = (s: any) => String(s==null?'':s).replace(/[^A-Za-z0-9 _.\/:-]/g,'');
  const mvTxn = (m: Movement) => m.txnDate || m.date || '';

  function ensure(){ const s=state; if(!Array.isArray(s.requests)) s.requests=[]; if(!Array.isArray(s.transfers)) s.transfers=[]; if(!Array.isArray(s.receipts)) s.receipts=[]; }
  const REQS = () => state.requests as TtRequest[];
  const TRFS = () => state.transfers as TtTransfer[];
  const RCPTS = () => state.receipts as TtReceipt[];

  /* ---------- catalog / location lookups (Qualtech items + locations) ---------- */
  const material = (c: string) => state.items.find(m=>m.code===c);
  const matName = (c: string) => { const m=material(c); return m?m.name:c; };
  const matUnit = (c: string) => { const m=material(c); return m?m.unit:''; };
  const matActive = (m: Item) => (m as any).active !== false;
  const loc = (id: string) => state.locations.find(l=>l.id===id);
  const locName = (id: string) => VIRTUAL[id] || (loc(id)?loc(id)!.name:id);
  const sites = () => state.locations.filter(l=>l.type==='site');
  const CENTRAL_ID = () => STORE_ID;
  const siteOptions = () => sites().map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('');

  /* ---------- roles (lightweight module-local toggle) ---------- */
  let ttRole: 'store'|'site' = (()=>{ try{ const r=localStorage.getItem('qt-tt-role'); if(r==='site') return 'site'; }catch{} return 'store'; })();
  const isStore = () => ttRole==='store';
  const isSite  = () => ttRole==='site';
  const canApprove = () => isStore();
  const canSend = () => isStore();
  const canManageStock = () => isStore();
  const isReceiver = () => isSite();
  const canRequest = () => true;
  const me = () => isStore() ? (COMPANY.user||'Store Manager') : 'Site Manager';
  const roleTitle = () => isStore() ? 'Store Manager' : 'Site Manager';

  /* ---------- ledger math (same model as the rest of Qualtech OS) ---------- */
  const transitQty = (code: string) => onHand(code, 'TRANSIT');
  function openingOf(code: string, locId: string){ return state.movements.filter(m=>m.code===code && m.from==='OPENING' && m.to===locId).reduce((s,m)=>s+m.qty,0); }
  function lastMove(code: string, locId: string): {q:number;d:string}|null {
    const ms=state.movements;
    for(let i=ms.length-1;i>=0;i--){ const m=ms[i]; if(m.code!==code || m.from==='OPENING') continue;
      if(m.to===locId) return {q:m.qty, d:mvTxn(m)};
      if(m.from===locId) return {q:-m.qty, d:mvTxn(m)}; }
    return null;
  }
  const trReceipts = (id: string) => RCPTS().filter(r=>r.transferId===id);
  function itemAccepted(id: string, code: string){ let q=0; for(const r of trReceipts(id)) for(const it of r.items) if(it.code===code) q+=it.accepted; return q; }
  function itemDamaged(id: string, code: string){ let q=0; for(const r of trReceipts(id)) for(const it of r.items) if(it.code===code) q+=it.damaged; return q; }
  function itemResolvedShort(id: string, code: string){ let q=0; for(const m of state.movements){ if(m.type==='SHORT'&&m.ref===id&&m.code===code) q+=m.qty; } return q; }
  function itemOutstanding(t: TtTransfer, code: string){ const disp=t.items.filter(i=>i.code===code).reduce((s,i)=>s+i.qty,0); return disp - itemAccepted(t.id,code) - itemDamaged(t.id,code) - itemResolvedShort(t.id,code); }
  function transferOutstanding(t: TtTransfer){ return t.items.reduce((s,i)=>s+Math.max(0,itemOutstanding(t,i.code)),0); }
  function transferDispatched(t: TtTransfer){ return t.items.reduce((s,i)=>s+i.qty,0); }
  function transferStatus(t: TtTransfer): TtStatus {
    if(t.status==='DRAFT'||t.status==='CANCELLED') return t.status;
    const out=transferOutstanding(t);
    const received=t.items.some(i=>(itemAccepted(t.id,i.code)+itemDamaged(t.id,i.code))>0);
    if(out<=1e-9) return 'CLOSED';
    return received ? 'PARTIAL' : 'PENDING';
  }
  const STATUS_META: Record<TtStatus,{t:string;c:string}> = {
    DRAFT:{t:'Draft',c:'c-normal'}, PENDING:{t:'Pending Receipt',c:'c-low'},
    PARTIAL:{t:'Partially Received',c:'c-use'}, RECEIVED:{t:'Received',c:'c-ok'},
    CLOSED:{t:'Completed',c:'c-ok'}, CANCELLED:{t:'Cancelled',c:'c-out'},
  };
  const statusChip = (s: TtStatus) => `<span class="chip ${STATUS_META[s].c}"><i></i>${STATUS_META[s].t}</span>`;
  const REQ_META: Record<TtReqStatus,{t:string;c:string}> = { PENDING:{t:'Pending Approval',c:'c-low'}, APPROVED:{t:'Approved',c:'c-ok'}, REJECTED:{t:'Rejected',c:'c-out'} };
  const reqChip = (s: TtReqStatus) => `<span class="chip ${REQ_META[s].c}"><i></i>${REQ_META[s].t}</span>`;
  const reqQty = (r: TtRequest) => r.items.reduce((s,i)=>s+i.qty,0);

  function nextId(prefix: string, arrKey: 'transfers'|'receipts'|'requests'){
    let max=0; (state as any)[arrKey].forEach((x: any)=>{ const m=String(x.id||'').match(/(\d+)\s*$/); if(m){ const n=+m[1]; if(n>max)max=n; } });
    return prefix+String(max+1).padStart(4,'0');
  }
  function ttAdd(mv: Partial<Movement>){
    const d=(mv.txnDate as string)||nowDate();
    state.movements.push({ id:'TTM-'+(1+state.movements.length+Math.floor(Math.random()*1000)),
      code:mv.code!, qty:mv.qty!, from:mv.from!, to:mv.to!, type:mv.type as string, ref:mv.ref||'',
      person:mv.person||me(), txnDate:d, date:d, time:nowTime() });
  }

  /* ---------- shared UI helpers ---------- */
  const pageTop = (title: string, sub: string, actions?: string) =>
    `<div class="page-top tt-top"><div class="tt-top-l"><h1>${esc(title)}</h1><p>${sub}</p></div>${actions?`<div class="tt-top-a">${actions}</div>`:''}</div>`;
  const empty = (icon: string, msg: string) => `<div class="tt-empty">${svg(icon,22)}<p>${esc(msg)}</p></div>`;
  const kpi = (label: string, value: string, icon: string) =>
    `<div class="tt-kpi"><div class="tt-kpi-ic">${svg(icon)}</div><div><div class="tt-kpi-v">${value}</div><div class="tt-kpi-l">${esc(label)}</div></div></div>`;
  const mhead = (icon: string, title: string, sub: string) =>
    `<div class="m-head"><div class="mh-ic tt-mh-ic">${svg(icon)}</div><div><h3>${esc(title)}</h3><p>${esc(sub)}</p></div></div>`;

  /* ---------- view state ---------- */
  let ttTab = 'stock';
  let ttCur = '';
  let ttQ = '';
  let reqDraft: TtReqItem[] = [];
  let draftItems: TtTransferItem[] = [];

  const TABS: [string,string][] = [
    ['stock','Current Stock'], ['requests','Material Requests'], ['transfers','Transfers'],
    ['receipts','Receipt Confirmation'], ['losses','Loss Register'], ['history','Movement History'], ['reports','Reports'],
  ];

  function rerender(){ const el=document.getElementById('app'); if(el) el.innerHTML=hubHTML(); }
  function setTab(t: string){ ttTab=t; ttCur=''; const el=document.getElementById('app'); if(el){ el.innerHTML=hubHTML(); window.scrollTo(0,0); } }
  function setRole(){ ttRole=isStore()?'site':'store'; try{ localStorage.setItem('qt-tt-role',ttRole); }catch{} rerender(); toast('Now acting as '+roleTitle()); }
  function search(v: string){ ttQ=v; const el=document.getElementById('tt-content'); if(el) el.innerHTML=screenHTML(); }

  function pendingReceiptCount(){ return TRFS().filter(t=>['PENDING','PARTIAL'].includes(transferStatus(t))).length; }
  function pendingReqCount(){ return REQS().filter(r=>r.status==='PENDING').length; }

  /* ---------- hub shell ---------- */
  function hubHTML(){
    ensure();
    const preq=pendingReqCount(), prec=pendingReceiptCount();
    const tabBtn=(k: string,l: string)=>{ let b=''; if(k==='requests'&&isStore()&&preq) b=`<span class="tt-tabc">${preq}</span>`; if(k==='receipts'&&prec) b=`<span class="tt-tabc">${prec}</span>`;
      return `<button class="tt-tab ${ttTab===k?'on':''}" onclick="TT.tab('${k}')">${l}${b}</button>`; };
    const showSearch=['stock','losses','history'].includes(ttTab);
    return `<div class="tt">
      <div class="tt-bar">
        <div class="tt-bar-l">
          <div class="tt-badge">${svg(IC.transfers)}</div>
          <div><div class="tt-h1">Material Transfer &amp; Tracking</div>
            <div class="tt-h2">Store dispatch → in-transit → site receipt · ledger-based stock</div></div>
        </div>
        <div class="tt-bar-r">
          ${showSearch?`<div class="tt-search">${svg(IC.search||IC.transfers,16)}<input placeholder="Search material or code…" value="${esc(ttQ)}" oninput="TT.search(this.value)"></div>`:''}
          <button class="tt-role" onclick="TT.setRole()" title="Switch demo role"><span class="tt-dot ${isStore()?'st':'si'}"></span>${esc(roleTitle())}<span class="tt-role-sw">switch</span></button>
        </div>
      </div>
      <div class="tt-tabs">${TABS.map(t=>tabBtn(t[0],t[1])).join('')}</div>
      <div id="tt-content">${screenHTML()}</div>
    </div>`;
  }
  function screenHTML(){
    try{
      switch(ttTab){
        case 'stock': return stockHTML();
        case 'requests': return requestsHTML();
        case 'transfers': return transfersHTML();
        case 'receipts': return ttCur?receiptConfirmHTML(ttCur):receiptsHTML();
        case 'losses': return lossesHTML();
        case 'history': return historyHTML();
        case 'reports': return reportsHTML();
      }
    }catch(err){ console.error('TT screen failed:',err); return `<div class="tt-empty">${svg(IC.alert,22)}<p>Couldn’t display this screen.</p></div>`; }
    return stockHTML();
  }

  /* ===========================================================
     CURRENT STOCK
     =========================================================== */
  function stockHTML(){
    const q=ttQ.toLowerCase();
    const list=state.items.filter(m=>matActive(m) && (!q||m.code.toLowerCase().includes(q)||m.name.toLowerCase().includes(q)||(m.category||'').toLowerCase().includes(q)));
    const siteLocs=sites();
    const moveCell=(mo:{q:number;d:string}|null)=>{ if(!mo) return '<span class="mut">—</span>'; const col=mo.q>0?'var(--green)':(mo.q<0?'var(--red)':'var(--muted)'); const sign=mo.q>0?'+':''; return `<span style="color:${col};font-weight:600">${sign}${num(mo.q)}</span><span class="mv-date">${esc(mo.d)}</span>`; };
    const rows=list.slice(0,400).map(m=>{
      const si=openingOf(m.code,STORE_ID), sc=onHand(m.code,STORE_ID), smv=lastMove(m.code,STORE_ID);
      const tr=transitQty(m.code);
      const siteTot=siteLocs.reduce((s,l)=>s+Math.max(0,onHand(m.code,l.id)),0);
      const tot=sc+tr+siteTot;
      return `<tr>
        <td class="n b">${esc(m.code)}</td><td>${esc(m.name)}</td><td class="mut">${esc(m.unit)}</td>
        <td class="n mut">${num(si)}</td><td class="n">${moveCell(smv)}</td><td class="n b">${num(sc)}</td>
        <td class="n">${tr?`<span style="color:var(--amber)">${num(tr)}</span>`:'0'}</td>
        <td class="n b">${num(siteTot)}</td><td class="n b">${num(tot)}</td>
        ${isStore()?`<td class="row-act"><button class="ic-btn" title="Adjust store stock" onclick="TT.openAdjust('${jsid(m.code)}')">${svg(IC.opening,15)}</button></td>`:''}</tr>`;
    }).join('');
    const colspan=isStore()?10:9;
    return `${pageTop('Current Stock','Live balances from the movement ledger — opening, the latest move, what is in the store now, what is in transit, and what has reached the sites.', isStore()?`<button class="btn ghost" onclick="TT.tab('history')">${svg(IC.history)} Movement History</button>`:'')}
    <div class="panel"><table class="tt-tbl"><thead>
      <tr><th rowspan="2">Code</th><th rowspan="2">Material</th><th rowspan="2">Unit</th>
        <th colspan="3" class="grp">${esc(locName(STORE_ID))}</th><th rowspan="2" class="n">In Transit</th>
        <th rowspan="2" class="n">At Sites</th><th rowspan="2" class="n">Total</th>${isStore()?'<th rowspan="2"></th>':''}</tr>
      <tr><th class="n">Opening</th><th class="n">Latest Move</th><th class="n">Current</th></tr>
    </thead><tbody>${rows||`<tr><td colspan="${colspan}" class="tt-none">No materials found</td></tr>`}</tbody></table></div>
    <div class="hint">${svg(IC.alert,14)} <b>In Transit</b> = dispatched but not yet confirmed at a site. Site stock rises only once the site confirms receipt — so nothing is double-counted.</div>`;
  }

  /* ===========================================================
     MATERIAL REQUESTS
     =========================================================== */
  function requestsHTML(){
    const list=REQS().slice().sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
    const inbox=isStore();
    const pend=REQS().filter(r=>r.status==='PENDING');
    const row=(r: TtRequest)=>`<tr${inbox&&r.status==='PENDING'?` onclick="TT.openReview('${jsid(r.id)}')" style="cursor:pointer"`:''}>
        <td class="n b">${esc(r.id)}${r.fromReceipt?`<div class="tt-sub red">↩ replacement · ${esc(r.fromTransfer||'')}</div>`:''}</td>
        <td>${esc(r.txnDate)}</td><td>${esc(r.requestedBy)}</td><td>${esc(r.site?locName(r.site):'—')}</td>
        <td class="n">${r.items.length}</td><td class="n">${num(reqQty(r))}</td>
        <td>${reqChip(r.status)}</td>
        <td class="row-act">${inbox&&r.status==='PENDING'?`<button class="btn sm" onclick="event.stopPropagation();TT.openReview('${jsid(r.id)}')">Review</button>`:(r.reviewedBy?`<span class="mut">${esc(r.reviewedBy)}</span>`:'<span class="mut">—</span>')}</td></tr>`;
    const action=canRequest()?`<button class="btn" onclick="TT.openRequestForm()">${svg(IC.plus)} Raise Request</button>`:'';
    const sub=inbox?'Requests from sites awaiting your approval. Approving dispatches the approved quantity to the site in one step.':'Request materials from the central store. Once approved they are dispatched for you to receive and check.';
    return `${pageTop(inbox?'Material Requests — Approval Inbox':'Material Requests',sub,action)}
    ${inbox&&pend.length?`<div class="hint">${svg(IC.alert,14)} <b>${pend.length}</b> request(s) awaiting your approval.</div>`:''}
    <div class="panel"><table class="tt-tbl"><thead><tr><th>Request</th><th>Date</th><th>Requested By</th><th>Site</th><th class="n">Items</th><th class="n">Qty</th><th>Status</th><th></th></tr></thead>
    <tbody>${list.length?list.map(row).join(''):`<tr><td colspan="8" class="tt-none">No requests yet</td></tr>`}</tbody></table></div>`;
  }
  function openRequestForm(){
    reqDraft=[];
    openModal(`<div class="modal wide tt-modal">${mhead(IC.requests,'Raise Material Request','Ask the central store for materials')}
      <div class="m-body">
        <div class="grid2">
          <div class="fld"><label>Request Date</label><input class="f" id="rq-date" type="date" value="${nowDate()}"></div>
          <div class="fld"><label>Requested By</label><input class="f" id="rq-by" value="${esc(me())}"></div>
          <div class="fld"><label>Destination Site</label><select class="f" id="rq-site">${siteOptions()}</select></div>
          <div class="fld"><label>Remarks / Reason</label><input class="f" id="rq-remarks" placeholder="Low on cement, needed for next pour…"></div>
        </div>
        <div class="tt-lineadd">
          <select class="f" id="rqi-code">${state.items.filter(matActive).map(m=>`<option value="${m.code}">${esc(m.code)} — ${esc(m.name)}</option>`).join('')}</select>
          <input class="f" id="rqi-qty" type="number" min="0" placeholder="Qty">
          <button class="btn ghost" onclick="TT.addReqItem()">${svg(IC.plus)} Add</button>
        </div>
        <div id="tt-reqlines"></div>
      </div>
      <div class="m-foot"><button class="btn ghost" onclick="closeModal()">Cancel</button><button class="btn" onclick="TT.submitRequest()">Submit Request</button></div></div>`);
    renderReqLines();
  }
  function addReqItem(){ const code=val('rqi-code'), qty=numVal('rqi-qty'); if(!code||qty<=0) return toast('Pick a material and quantity'); const ex=reqDraft.find(i=>i.code===code); if(ex) ex.qty+=qty; else reqDraft.push({code,qty}); (document.getElementById('rqi-qty') as HTMLInputElement).value=''; renderReqLines(); }
  function removeReqItem(code: string){ reqDraft=reqDraft.filter(i=>i.code!==code); renderReqLines(); }
  function renderReqLines(){ const el=document.getElementById('tt-reqlines'); if(!el) return;
    if(!reqDraft.length){ el.innerHTML=`<div class="tt-draftnone">No items added yet</div>`; return; }
    el.innerHTML=`<table class="tt-tbl draft"><thead><tr><th>Material</th><th class="n">Qty</th><th class="n">At store now</th><th></th></tr></thead><tbody>
      ${reqDraft.map(i=>`<tr><td>${esc(matName(i.code))}</td><td class="n">${num(i.qty)} ${esc(matUnit(i.code))}</td><td class="n">${num(onHand(i.code,STORE_ID))}</td>
        <td class="row-act"><button class="ic-btn" onclick="TT.removeReqItem('${jsid(i.code)}')">${svg(IC.trash,15)}</button></td></tr>`).join('')}</tbody></table>`;
  }
  function submitRequest(){
    if(!reqDraft.length) return toast('Add at least one material');
    const r: TtRequest={ id:nextId('REQ-','requests'), requestedBy:val('rq-by')||me(), txnDate:val('rq-date')||nowDate(),
      site:val('rq-site')||(sites()[0]?sites()[0].id:''), remarks:val('rq-remarks'), status:'PENDING', items:clone(reqDraft), createdAt:nowStamp() };
    REQS().push(r); reqDraft=[]; save(); closeModal(); setTab('requests'); toast('Request '+r.id+' sent to the store for approval');
  }
  function openReview(id: string){
    const r=REQS().find(x=>x.id===id); if(!r) return;
    const rows=r.items.map(it=>{ const cur=onHand(it.code,STORE_ID);
      return `<tr data-code="${esc(it.code)}"><td class="n b">${esc(it.code)}</td><td>${esc(matName(it.code))}</td>
        <td class="n">${num(cur)}</td><td class="n">${num(it.qty)} ${esc(matUnit(it.code))}</td>
        <td><input class="f rq-appr" type="number" min="0" value="${it.qty}" style="width:92px;padding:6px 8px"></td></tr>`; }).join('');
    openModal(`<div class="modal wide tt-modal">${mhead(IC.requests,'Review Request · '+r.id,'From '+r.requestedBy+' · '+(r.site?locName(r.site):'')+' · '+r.txnDate)}
      <div class="m-body">
        ${r.remarks?`<div class="src-note">Reason: ${esc(r.remarks)}</div>`:''}
        <table class="tt-tbl"><thead><tr><th>Code</th><th>Material</th><th class="n">At store now</th><th class="n">Requested</th><th>Approve Qty</th></tr></thead><tbody>${rows}</tbody></table>
        <div class="hint" style="margin-top:12px">${svg(IC.alert,14)} Approving dispatches the approved quantity in one step. It goes into transit; the site stock rises only after the site confirms receipt. You can change the quantity before approving.</div>
        <div class="fld" style="margin-top:6px"><label>Note (optional)</label><input class="f" id="rv-note" placeholder="Approved — balance after next purchase…"></div>
      </div>
      <div class="m-foot"><button class="btn ghost" onclick="closeModal()">Cancel</button><button class="btn danger" onclick="TT.rejectReq('${jsid(r.id)}')">Reject</button><button class="btn" onclick="TT.approveReq('${jsid(r.id)}')">${svg(IC.check)} Approve &amp; Dispatch</button></div></div>`);
  }
  function rejectReq(id: string){ const r=REQS().find(x=>x.id===id); if(!r) return; r.status='REJECTED'; r.reviewedBy=me(); r.reviewedAt=nowStamp(); r.reviewNote=val('rv-note'); save(); closeModal(); rerender(); toast('Request '+r.id+' rejected'); }
  function approveReq(id: string){
    const r=REQS().find(x=>x.id===id); if(!r) return;
    const trs=document.querySelectorAll('#layer tr[data-code]'); let total=0; const items: TtTransferItem[]=[];
    for(const tr of Array.from(trs)){ const code=(tr as HTMLElement).dataset.code!; const appr=Number((tr.querySelector('.rq-appr') as HTMLInputElement).value)||0;
      const it=r.items.find(x=>x.code===code); if(it) it.approvedQty=appr; if(appr>0){ items.push({code,qty:appr}); total+=appr; } }
    if(total<=0) return toast('Approve at least one quantity (or Reject)');
    const from=STORE_ID, to=r.site||(sites()[0]?sites()[0].id:'');
    const t: TtTransfer={ id:nextId('TR-','transfers'), docType:'DC', docNo:r.id.replace('REQ-','REQ'), txnDate:nowDate(), from, to,
      remarks:'Approved from request '+r.id, status:'PENDING', items:clone(items), createdBy:me(), createdAt:nowStamp(), dispatchedBy:me(), dispatchedAt:nowStamp() };
    for(const it of items){ const avail=onHand(it.code,from); if(it.qty>avail) ttAdd({code:it.code,qty:it.qty-avail,from:'PURCHASE',to:from,type:'PURCHASE',ref:'Procure for '+r.id}); }
    for(const it of items){ ttAdd({code:it.code,qty:it.qty,from,to:'TRANSIT',type:'DISPATCH',ref:t.id,txnDate:t.txnDate}); }
    TRFS().push(t); r.status='APPROVED'; r.reviewedBy=me(); r.reviewedAt=nowStamp(); r.reviewNote=val('rv-note'); r.transferId=t.id;
    save(); closeModal(); rerender(); toast('Approved & dispatched — '+num(total)+' units to '+locName(to)+' ('+t.id+'). Awaiting site receipt.');
  }

  /* ===========================================================
     TRANSFERS
     =========================================================== */
  function transfersHTML(){
    const list=TRFS().slice().sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
    const rows=list.length?list.map(t=>{ const st=transferStatus(t);
      return `<tr onclick="TT.openTransfer('${jsid(t.id)}')" style="cursor:pointer">
        <td class="n b">${esc(t.id)}</td><td>${esc(t.docType)}-${esc(t.docNo)}</td><td>${esc(t.txnDate)}</td>
        <td>${esc(locName(t.from))} → ${esc(locName(t.to))}</td>
        <td class="n">${t.items.length}</td><td class="n">${num(transferDispatched(t))}</td><td>${statusChip(st)}</td></tr>`; }).join('')
      :`<tr><td colspan="7" class="tt-none">No transfers yet</td></tr>`;
    return `${pageTop('Material Transfers','Dispatches from the store to the sites. Most are created automatically when the store approves a request; site stock updates only after the site confirms receipt.', canSend()?`<button class="btn" onclick="TT.openTransferForm()">${svg(IC.plus)} New Transfer</button>`:'')}
    <div class="panel"><table class="tt-tbl"><thead><tr><th>Transfer</th><th>DC / MTN</th><th>Date</th><th>Route</th><th class="n">Items</th><th class="n">Qty</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }
  function transferDetailHTML(id: string){
    const t=TRFS().find(x=>x.id===id); if(!t) return empty(IC.transfers,'Transfer not found');
    const st=transferStatus(t);
    const canDispatch=st==='DRAFT'&&canSend();
    const canCancel=st==='DRAFT'&&canSend();
    const canResend=canSend()&&['PENDING','PARTIAL','RECEIVED','CLOSED'].includes(st);
    const actions=`<button class="btn ghost" onclick="TT.tab('transfers')">${svg(IC.arrow)} Back</button>
      ${canCancel?`<button class="btn ghost" onclick="TT.cancelTransfer('${jsid(t.id)}')">Cancel Draft</button>`:''}
      ${canResend?`<button class="btn ghost" onclick="TT.openResend('${jsid(t.id)}')">${svg(IC.transfers)} Resend / Replace</button>`:''}
      ${canDispatch?`<button class="btn" onclick="TT.dispatchTransfer('${jsid(t.id)}')">${svg(IC.truck)} Confirm Dispatch</button>`:''}
      ${(st==='PENDING'||st==='PARTIAL')&&isReceiver()?`<button class="btn" onclick="TT.openReceipt('${jsid(t.id)}')">${svg(IC.check)} Confirm Receipt</button>`:''}`;
    const meta=`<div class="detail-meta">
      <div><span>Status</span>${statusChip(st)}</div>
      <div><span>Document</span><b>${esc(t.docType)}-${esc(t.docNo)}</b></div>
      <div><span>Route</span><b>${esc(locName(t.from))} → ${esc(locName(t.to))}</b></div>
      <div><span>Transfer Date</span><b>${esc(t.txnDate)}</b></div>
      ${t.dispatchedAt?`<div><span>Dispatched</span><b>${esc(t.dispatchedBy)} · ${esc(t.dispatchedAt)}</b></div>`:''}
    </div>`;
    const head=pageTop('Transfer '+t.id,esc(t.docType)+'-'+esc(t.docNo)+' · '+esc(locName(t.from))+' → '+esc(locName(t.to)),actions);
    const rows=t.items.map(it=>{ const acc=itemAccepted(t.id,it.code), dmg=itemDamaged(t.id,it.code), out=Math.max(0,itemOutstanding(t,it.code));
      return `<tr><td class="n b">${esc(it.code)}</td><td>${esc(matName(it.code))}</td><td class="n">${num(it.qty)} ${esc(matUnit(it.code))}</td>
        <td class="n">${num(acc)}</td><td class="n">${dmg?`<span style="color:var(--red)">${num(dmg)}</span>`:'0'}</td><td class="n">${out?`<span style="color:var(--amber)">${num(out)}</span>`:'0'}</td></tr>`; }).join('');
    const totDmg=t.items.reduce((s,it)=>s+itemDamaged(t.id,it.code),0);
    return `${head}${meta}
    <div class="panel pad"><div class="panel-h"><b>Line Items</b></div>
      <table class="tt-tbl"><thead><tr><th>Code</th><th>Material</th><th class="n">Dispatched</th><th class="n">Accepted</th><th class="n">Damaged</th><th class="n">Outstanding</th></tr></thead><tbody>${rows}</tbody></table>
      ${t.remarks?`<div class="rmk">Remarks: ${esc(t.remarks)}</div>`:''}
      ${totDmg>0?`<div class="note-row">${svg(IC.alert,15)} ${num(totDmg)} unit(s) recorded as damaged (logged as loss, not added to site stock).${isStore()?' Use <b>Resend / Replace</b> above to re-dispatch.':''}</div>`:''}
    </div>
    ${receiptsPanel(t)}`;
  }
  function receiptsPanel(t: TtTransfer){
    const rs=trReceipts(t.id); if(!rs.length) return '';
    return `<div class="panel pad" style="margin-top:16px"><div class="panel-h"><b>Receipts</b></div>
      ${rs.map(r=>`<div class="rcpt"><div class="rcpt-h"><b>${esc(r.receiptNo)}</b> · ${esc(r.receivedBy)} · ${esc(r.confirmedAt)}</div>
        <table class="tt-tbl"><thead><tr><th>Material</th><th class="n">Accepted</th><th class="n">Damaged</th><th class="n">Short</th></tr></thead>
        <tbody>${r.items.map(i=>`<tr><td>${esc(matName(i.code))}</td><td class="n">${num(i.accepted)}</td><td class="n">${num(i.damaged)}</td><td class="n">${num(i.short)}</td></tr>`).join('')}</tbody></table>
        ${r.remarks?`<div class="rmk">${esc(r.remarks)}</div>`:''}</div>`).join('')}</div>`;
  }
  function openTransferForm(){
    draftItems=[];
    openModal(`<div class="modal wide tt-modal">${mhead(IC.transfers,'New Material Transfer','Create a dispatch document from the central store')}
      <div class="m-body">
        <div class="grid2">
          <div class="fld"><label>Document Type <span class="req">*</span></label><select class="f" id="t-doctype"><option value="DC">DC (Delivery Challan)</option><option value="MTN">MTN</option></select></div>
          <div class="fld"><label>DC / MTN Number <span class="req">*</span></label><input class="f" id="t-docno" placeholder="e.g. 504"></div>
          <div class="fld"><label>Transfer Date <span class="req">*</span></label><input class="f" id="t-date" type="date" value="${nowDate()}"></div>
          <div class="fld"><label>Destination Site</label><select class="f" id="t-to">${siteOptions()}</select></div>
          <div class="fld col2"><label>Remarks</label><input class="f" id="t-remarks" placeholder="Site requirement…"></div>
        </div>
        <div class="src-note">Source: <b>${esc(locName(STORE_ID))}</b></div>
        <div class="tt-lineadd">
          <select class="f" id="li-code">${state.items.filter(matActive).map(m=>`<option value="${m.code}">${esc(m.code)} — ${esc(m.name)}</option>`).join('')}</select>
          <input class="f" id="li-qty" type="number" min="0" placeholder="Qty">
          <button class="btn ghost" onclick="TT.addDraftItem()">${svg(IC.plus)} Add</button>
        </div>
        <div id="tt-draftlines"></div>
      </div>
      <div class="m-foot"><button class="btn ghost" onclick="closeModal()">Cancel</button><button class="btn" onclick="TT.saveTransfer()">Create &amp; Dispatch</button></div></div>`);
    renderDraftLines();
  }
  function addDraftItem(){ const code=val('li-code'), qty=numVal('li-qty'); if(!code||qty<=0) return toast('Pick a material and quantity');
    const avail=onHand(code,STORE_ID); const already=draftItems.filter(i=>i.code===code).reduce((s,i)=>s+i.qty,0);
    if(qty+already>avail) return toast(`Only ${num(avail)} ${matUnit(code)} available at the store`);
    const ex=draftItems.find(i=>i.code===code); if(ex) ex.qty+=qty; else draftItems.push({code,qty}); (document.getElementById('li-qty') as HTMLInputElement).value=''; renderDraftLines(); }
  function removeDraftItem(code: string){ draftItems=draftItems.filter(i=>i.code!==code); renderDraftLines(); }
  function renderDraftLines(){ const el=document.getElementById('tt-draftlines'); if(!el) return;
    if(!draftItems.length){ el.innerHTML=`<div class="tt-draftnone">No items added yet</div>`; return; }
    el.innerHTML=`<table class="tt-tbl draft"><thead><tr><th>Material</th><th class="n">Qty</th><th class="n">Store avail.</th><th></th></tr></thead><tbody>
      ${draftItems.map(i=>`<tr><td>${esc(matName(i.code))}</td><td class="n">${num(i.qty)} ${esc(matUnit(i.code))}</td><td class="n">${num(onHand(i.code,STORE_ID))}</td>
        <td class="row-act"><button class="ic-btn" onclick="TT.removeDraftItem('${jsid(i.code)}')">${svg(IC.trash,15)}</button></td></tr>`).join('')}</tbody></table>`; }
  function saveTransfer(){
    const docNo=val('t-docno'); if(!docNo) return toast('Enter the DC / MTN number');
    if(!draftItems.length) return toast('Add at least one material');
    const docType=val('t-doctype') as TtDocType, to=val('t-to')||(sites()[0]?sites()[0].id:'');
    const dup=TRFS().find(t=>t.docType===docType&&t.docNo===docNo&&t.status!=='CANCELLED'); if(dup) return toast(`${docType}-${docNo} already exists (${dup.id})`);
    const from=STORE_ID; if(from===to) return toast('Source and destination must differ');
    for(const it of draftItems){ const avail=onHand(it.code,from); if(it.qty>avail) return toast(`Insufficient stock for ${it.code}: need ${num(it.qty)}, have ${num(avail)}`); }
    const t: TtTransfer={ id:nextId('TR-','transfers'), docType, docNo, txnDate:val('t-date')||nowDate(), from, to, remarks:val('t-remarks'),
      status:'PENDING', items:clone(draftItems), createdBy:me(), createdAt:nowStamp(), dispatchedBy:me(), dispatchedAt:nowStamp() };
    for(const it of draftItems) ttAdd({code:it.code,qty:it.qty,from,to:'TRANSIT',type:'DISPATCH',ref:t.id,txnDate:t.txnDate});
    TRFS().push(t); draftItems=[]; save(); closeModal(); ttCur=t.id; setTab('transfers'); ttCur=t.id; ttTab='transfers'; openTransferView(t.id); toast('Transfer '+t.id+' created & dispatched — '+num(transferDispatched(t))+' units in transit');
  }
  function openTransferView(id: string){ ttCur=id; const el=document.getElementById('tt-content'); if(el) el.innerHTML=transferDetailHTML(id); }
  function openTransfer(id: string){ ttTab='transfers'; openTransferView(id); const bar=document.querySelectorAll('.tt-tab'); /* keep tab highlight */ rerenderTab('transfers'); ttCur=id; const el=document.getElementById('tt-content'); if(el) el.innerHTML=transferDetailHTML(id); window.scrollTo(0,0); }
  function rerenderTab(_t: string){ /* no-op: content swapped directly */ }
  function dispatchTransfer(id: string){ const t=TRFS().find(x=>x.id===id); if(!t||t.status!=='DRAFT') return;
    for(const it of t.items){ const avail=onHand(it.code,t.from); if(it.qty>avail) return toast(`Insufficient stock for ${it.code}: need ${num(it.qty)}, have ${num(avail)}`); }
    for(const it of t.items) ttAdd({code:it.code,qty:it.qty,from:t.from,to:'TRANSIT',type:'DISPATCH',ref:t.id,txnDate:t.txnDate});
    t.status='PENDING'; t.dispatchedBy=me(); t.dispatchedAt=nowStamp(); save(); openTransfer(id); toast('Dispatched — '+num(transferDispatched(t))+' units now in transit'); }
  function cancelTransfer(id: string){ const t=TRFS().find(x=>x.id===id); if(!t||t.status!=='DRAFT') return; t.status='CANCELLED'; save(); setTab('transfers'); toast('Draft cancelled'); }
  function openResend(id: string){
    const t=TRFS().find(x=>x.id===id); if(!t) return;
    const rows=t.items.map(it=>{ const dmg=itemDamaged(t.id,it.code); const avail=onHand(it.code,STORE_ID);
      return `<tr data-code="${esc(it.code)}"><td class="n b">${esc(it.code)}</td><td>${esc(matName(it.code))}</td>
        <td class="n">${dmg?`<span style="color:var(--red)">${num(dmg)}</span>`:'0'}</td><td class="n">${num(avail)}</td>
        <td><input class="f rs-qty" type="number" min="0" max="${avail}" value="${Math.min(dmg,avail)}" style="width:92px;padding:6px 8px"></td></tr>`; }).join('');
    openModal(`<div class="modal wide tt-modal">${mhead(IC.transfers,'Resend / Replace · '+t.id,'Re-dispatch quantities to '+locName(t.to))}
      <div class="m-body"><div class="hint">${svg(IC.alert,14)} Enter how much to resend for each material (defaults to the damaged quantity). This creates a new dispatch. Set 0 to skip.</div>
        <table class="tt-tbl"><thead><tr><th>Code</th><th>Material</th><th class="n">Damaged</th><th class="n">Store Stock</th><th>Resend Qty</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="m-foot"><button class="btn ghost" onclick="closeModal()">Cancel</button><button class="btn" onclick="TT.submitResend('${jsid(t.id)}')">${svg(IC.truck)} Create &amp; Dispatch</button></div></div>`);
  }
  function submitResend(id: string){
    const t=TRFS().find(x=>x.id===id); if(!t) return; const trs=document.querySelectorAll('#layer tr[data-code]'); const items: TtTransferItem[]=[];
    for(const tr of Array.from(trs)){ const code=(tr as HTMLElement).dataset.code!; const q=Number((tr.querySelector('.rs-qty') as HTMLInputElement).value)||0;
      if(q<=0) continue; const avail=onHand(code,STORE_ID); if(q>avail) return toast(`${code}: resend ${num(q)} exceeds store stock ${num(avail)}`); items.push({code,qty:q}); }
    if(!items.length) return toast('Enter a resend quantity for at least one material');
    const nt: TtTransfer={ id:nextId('TR-','transfers'), docType:t.docType, docNo:t.docNo+'-R', txnDate:nowDate(), from:STORE_ID, to:t.to,
      remarks:'Replacement for '+t.id, status:'PENDING', items:clone(items), createdBy:me(), createdAt:nowStamp(), dispatchedBy:me(), dispatchedAt:nowStamp() };
    for(const it of items) ttAdd({code:it.code,qty:it.qty,from:STORE_ID,to:'TRANSIT',type:'DISPATCH',ref:nt.id,txnDate:nt.txnDate});
    TRFS().push(nt); save(); closeModal(); openTransfer(nt.id); toast('Replacement '+nt.id+' created & dispatched');
  }

  /* ===========================================================
     RECEIPT CONFIRMATION
     =========================================================== */
  function receiptsHTML(){
    const pend=TRFS().filter(t=>['PENDING','PARTIAL'].includes(transferStatus(t)));
    const done=TRFS().filter(t=>transferStatus(t)==='CLOSED').slice(-8).reverse();
    const row=(t: TtTransfer)=>{ const st=transferStatus(t);
      return `<tr onclick="TT.openTransfer('${jsid(t.id)}')" style="cursor:pointer">
        <td class="n b">${esc(t.id)}</td><td>${esc(t.docType)}-${esc(t.docNo)}</td><td>${esc(locName(t.from))} → ${esc(locName(t.to))}</td>
        <td class="n">${num(transferOutstanding(t))}</td><td>${statusChip(st)}</td>
        <td class="row-act">${isReceiver()?`<button class="btn sm" onclick="event.stopPropagation();TT.openReceipt('${jsid(t.id)}')">Confirm</button>`:'<span class="mut">Site action</span>'}</td></tr>`; };
    return `${pageTop('Receipt Confirmation','The site confirms what actually arrived from the store. Site stock rises only by the accepted quantity; damage is logged separately.')}
    <div class="panel pad"><div class="panel-h"><b>Pending &amp; Partial</b> <span class="count">${pend.length}</span></div>
      <table class="tt-tbl"><thead><tr><th>Delivery</th><th>Document</th><th>Route</th><th class="n">In Transit</th><th>Status</th><th></th></tr></thead>
      <tbody>${pend.length?pend.map(row).join(''):`<tr><td colspan="6" class="tt-none">Nothing awaiting receipt</td></tr>`}</tbody></table></div>
    ${done.length?`<div class="panel pad" style="margin-top:16px"><div class="panel-h"><b>Recently Completed</b></div>
      <table class="tt-tbl"><thead><tr><th>Delivery</th><th>Document</th><th>Route</th><th class="n">Qty</th><th>Status</th><th></th></tr></thead><tbody>${done.map(row).join('')}</tbody></table></div>`:''}`;
  }
  function openReceipt(id: string){
    if(!isReceiver()){ toast('Switch to the Site Manager role to confirm receipts'); return; }
    ttTab='receipts'; ttCur=id; rerender(); window.scrollTo(0,0);
  }
  function receiptConfirmHTML(id: string){
    const t=TRFS().find(x=>x.id===id); if(!t) return empty(IC.receipts,'Transfer not found');
    const rows=t.items.map(it=>{ const out=Math.max(0,itemOutstanding(t,it.code)); if(out<=0) return '';
      return `<tr data-code="${esc(it.code)}"><td class="n b">${esc(it.code)}</td><td>${esc(matName(it.code))}</td>
        <td class="n">${num(out)} ${esc(matUnit(it.code))}</td>
        <td><input class="f rc-in" data-f="accepted" type="number" min="0" max="${out}" value="${out}"></td>
        <td><input class="f rc-in" data-f="damaged" type="number" min="0" value="0"></td>
        <td><input class="f rc-in" data-f="short" type="number" min="0" value="0"></td>
        <td><input class="f rc-in" data-f="needmore" type="number" min="0" value="0"></td></tr>`; }).join('');
    return `${pageTop('Confirm Receipt · '+t.id,esc(t.docType)+'-'+esc(t.docNo)+' from '+esc(locName(t.from))+' → '+esc(locName(t.to)),`<button class="btn ghost" onclick="TT.tab('receipts')">${svg(IC.arrow)} Back</button>`)}
    <div class="hint">${svg(IC.alert,14)} Enter what actually arrived. <b>Accepted</b> adds to site stock. <b>Damaged</b> is logged as loss. <b>Short</b> stays in transit until resolved (Accepted + Damaged + Short ≤ Outstanding). <b>Damaged</b> + <b>Need More</b> auto-raise a replacement request to the store.</div>
    <div class="panel pad"><table class="tt-tbl"><thead><tr><th>Code</th><th>Material</th><th class="n">Outstanding</th><th>Accepted</th><th>Damaged</th><th>Short</th><th>Need More</th></tr></thead><tbody>${rows||'<tr><td colspan="7" class="tt-none">Nothing outstanding</td></tr>'}</tbody></table>
      <div class="grid2" style="margin-top:14px">
        <div class="fld"><label>Receipt Date</label><input class="f" id="rc-date" type="date" value="${nowDate()}"></div>
        <div class="fld"><label>Received By</label><input class="f" id="rc-by" value="${esc(me())}"></div>
        <div class="fld col2"><label>Remarks</label><input class="f" id="rc-remarks" placeholder="Condition, discrepancy notes…"></div>
      </div>
      <div class="tt-foot"><button class="btn" onclick="TT.submitReceipt('${jsid(t.id)}')">${svg(IC.check)} Submit Receipt Confirmation</button></div>
    </div>`;
  }
  function submitReceipt(id: string){
    const t=TRFS().find(x=>x.id===id); if(!t) return;
    const items: TtReceiptItem[]=[]; let total=0; const needMore: TtReqItem[]=[];
    const trs=document.querySelectorAll('#tt-content tr[data-code]');
    for(const tr of Array.from(trs)){ const code=(tr as HTMLElement).dataset.code!;
      const get=(f: string)=>Number((tr.querySelector(`[data-f="${f}"]`) as HTMLInputElement).value)||0;
      const accepted=get('accepted'), damaged=get('damaged'), short=get('short'), need=get('needmore');
      if(need>0) needMore.push({code,qty:need});
      const out=Math.max(0,itemOutstanding(t,code));
      if(accepted+damaged+short>out+1e-9) return toast(`${code}: received exceeds outstanding (${num(out)})`);
      if(accepted+damaged+short<=0) continue;
      items.push({code,accepted,damaged,short}); total+=accepted+damaged+short; }
    if(!items.length && !needMore.length) return toast('Enter a received quantity or a Need More quantity');
    const reorderMap: Record<string,number>={};
    for(const it of items){ if(it.damaged>0) reorderMap[it.code]=(reorderMap[it.code]||0)+it.damaged; }
    for(const nm of needMore){ reorderMap[nm.code]=(reorderMap[nm.code]||0)+nm.qty; }
    const reorder: TtReqItem[]=Object.keys(reorderMap).map(code=>({code,qty:reorderMap[code]}));
    const r: TtReceipt={ id:nextId('RC-','receipts'), transferId:t.id, receiptNo:'GRN-'+String(RCPTS().length+1).padStart(4,'0'),
      receivedBy:val('rc-by')||me(), txnDate:val('rc-date')||nowDate(), confirmedAt:nowStamp(), remarks:val('rc-remarks'), items };
    RCPTS().push(r);
    for(const it of items){
      if(it.accepted>0) ttAdd({code:it.code,qty:it.accepted,from:'TRANSIT',to:t.to,type:'RECEIPT',ref:t.id,txnDate:r.txnDate,person:r.receivedBy});
      if(it.damaged>0)  ttAdd({code:it.code,qty:it.damaged, from:'TRANSIT',to:'DAMAGED',type:'DAMAGE',ref:t.id,txnDate:r.txnDate,person:r.receivedBy});
    }
    const order = reorder.length ? raiseReplacement(t, r, reorder, val('rc-remarks')) : null;
    save();
    if(transferStatus(t)!=='CLOSED' && transferOutstanding(t)>0){ ttTab='receipts'; ttCur=id; rerender(); openResolvePrompt(t.id); }
    else { setTab('receipts'); }
    toast(order?('Receipt confirmed — replacement order '+order.id+' sent to the store'):('Receipt confirmed — '+num(total)+' units processed'));
  }
  function raiseReplacement(t: TtTransfer, rc: TtReceipt, items: TtReqItem[], note: string): TtRequest {
    const r: TtRequest={ id:nextId('REQ-','requests'), requestedBy:rc.receivedBy||me(), txnDate:nowDate(), site:t.to,
      remarks:'Replacement for damage / shortfall on '+t.id+(note?(' — '+note):''), status:'PENDING', items:clone(items),
      createdAt:nowStamp(), fromReceipt:rc.id, fromTransfer:t.id };
    REQS().push(r); return r;
  }
  function openResolvePrompt(id: string){
    const t=TRFS().find(x=>x.id===id); if(!t) return; const out=transferOutstanding(t); if(out<=0) return;
    const rows=t.items.map(it=>{ const o=Math.max(0,itemOutstanding(t,it.code)); if(o<=0) return '';
      return `<tr data-code="${esc(it.code)}"><td>${esc(matName(it.code))}</td><td class="n">${num(o)} ${esc(matUnit(it.code))}</td>
        <td><select class="f rs-act"><option value="keep">Keep in transit</option><option value="loss">Write off (verified loss)</option><option value="return">Returned to store</option></select></td></tr>`; }).join('');
    openModal(`<div class="modal tt-modal">${mhead(IC.alert,'Unresolved Quantity',num(out)+' unit(s) still in transit — choose a disposition')}
      <div class="m-body"><table class="tt-tbl"><thead><tr><th>Material</th><th class="n">Outstanding</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table>
      <div class="fld" style="margin-top:12px"><label>Reason</label><input class="f" id="rs-reason" placeholder="Short supply confirmed with driver…"></div></div>
      <div class="m-foot"><button class="btn ghost" onclick="closeModal()">Decide Later</button><button class="btn" onclick="TT.submitResolve('${jsid(t.id)}')">Apply</button></div></div>`);
  }
  function submitResolve(id: string){
    const t=TRFS().find(x=>x.id===id); if(!t) return; const reason=val('rs-reason')||'Discrepancy resolution';
    const trs=document.querySelectorAll('#layer tr[data-code]'); let n=0;
    for(const tr of Array.from(trs)){ const code=(tr as HTMLElement).dataset.code!; const act=(tr.querySelector('.rs-act') as HTMLSelectElement).value;
      const out=Math.max(0,itemOutstanding(t,code)); if(out<=0||act==='keep') continue;
      if(act==='loss') ttAdd({code,qty:out,from:'TRANSIT',to:'LOSS',type:'SHORT',ref:t.id,txnDate:nowDate()});
      if(act==='return') ttAdd({code,qty:out,from:'TRANSIT',to:t.from,type:'SHORT',ref:t.id,txnDate:nowDate()});
      n++; }
    save(); closeModal(); rerender(); toast(n?'Discrepancy resolved — '+esc(reason):'Kept in transit');
  }

  /* ---------- stock adjustment (store) ---------- */
  function openAdjust(code: string){
    const m=material(code)!;
    openModal(`<div class="modal tt-modal">${mhead(IC.opening,'Stock Adjustment','Correct the store balance for '+m.name)}
      <div class="m-body"><div class="grid2">
        <div class="fld"><label>${esc(locName(STORE_ID))} — new qty</label><input class="f" id="a-c" type="number" min="0" value="${onHand(code,STORE_ID)}"></div>
        <div class="fld"><label>Reason <span class="req">*</span></label><input class="f" id="a-reason" placeholder="Physical verification…"></div>
        <div class="fld col2"><label>Date</label><input class="f" id="a-date" type="date" value="${nowDate()}"></div>
      </div></div>
      <div class="m-foot"><button class="btn ghost" onclick="closeModal()">Cancel</button><button class="btn" onclick="TT.submitAdjust('${jsid(code)}')">Post Adjustment</button></div></div>`);
  }
  function submitAdjust(code: string){
    const reason=val('a-reason'); if(!reason) return toast('A reason is required');
    const date=val('a-date')||nowDate(); const target=numVal('a-c'); const cur=onHand(code,STORE_ID); const diff=target-cur;
    if(Math.abs(diff)<1e-9){ closeModal(); return toast('No change'); }
    if(diff>0) ttAdd({code,qty:diff,from:'OPENING',to:STORE_ID,type:'ADJUST',ref:'Adj: '+reason,txnDate:date});
    else ttAdd({code,qty:-diff,from:STORE_ID,to:'LOSS',type:'ADJUST',ref:'Adj: '+reason,txnDate:date});
    save(); closeModal(); rerender(); toast('Stock adjusted for '+matName(code));
  }

  /* ===========================================================
     LOSS REGISTER
     =========================================================== */
  const lossMovements = () => state.movements.filter(m=>m.to==='DAMAGED'||m.to==='LOSS');
  const lossKind = (m: Movement) => m.type==='DAMAGE'?'Damaged':(m.type==='SHORT'?'Short / Lost in transit':'Adjustment write-off');
  function lossLocation(m: Movement){ const t=TRFS().find(x=>x.id===m.ref); return t?t.to:(m.from==='TRANSIT'?'':m.from); }
  function lossesHTML(){
    const q=ttQ.toLowerCase();
    const all=lossMovements().slice().reverse().filter(m=>!q||m.code.toLowerCase().includes(q)||matName(m.code).toLowerCase().includes(q)||(m.ref||'').toLowerCase().includes(q));
    const totDamage=lossMovements().filter(m=>m.type==='DAMAGE').reduce((s,m)=>s+m.qty,0);
    const totShort=lossMovements().filter(m=>m.type==='SHORT').reduce((s,m)=>s+m.qty,0);
    const totAdj=lossMovements().filter(m=>m.type==='ADJUST').reduce((s,m)=>s+m.qty,0);
    const trAffected=new Set(lossMovements().map(m=>m.ref).filter(r=>/^TR-/.test(r))).size;
    const byMat: Record<string,number>={}; for(const m of lossMovements()) byMat[m.code]=(byMat[m.code]||0)+m.qty;
    const matRows=Object.keys(byMat).sort((a,b)=>byMat[b]-byMat[a]).map(c=>`<tr><td class="n b">${esc(c)}</td><td>${esc(matName(c))}</td><td class="n">${num(byMat[c])} ${esc(matUnit(c))}</td></tr>`).join('');
    const rows=all.map(m=>`<tr>
      <td>${esc(mvTxn(m))}</td>
      <td>${/^TR-/.test(m.ref||'')?`<a class="lnk" onclick="TT.openTransfer('${jsid(m.ref)}')">${esc(m.ref)}</a>`:esc(m.ref||'—')}</td>
      <td class="n b">${esc(m.code)}</td><td>${esc(matName(m.code))}</td><td class="n">${num(m.qty)} ${esc(matUnit(m.code))}</td>
      <td><span class="chip ${m.type==='DAMAGE'?'c-out':'c-low'}"><i></i>${lossKind(m)}</span></td>
      <td>${esc(locName(lossLocation(m)))}</td><td>${esc(m.person||'')}</td></tr>`).join('');
    return `${pageTop('Loss Register','Every damaged, short and written-off unit — what was lost, from which transfer, and where.')}
    <div class="tt-kpis">
      ${kpi('Damaged',num(totDamage),IC.alert)}${kpi('Short / Lost',num(totShort),IC.truck)}${kpi('Adjustment Loss',num(totAdj),IC.opening)}${kpi('Loss Events',num(lossMovements().length),IC.losses)}${kpi('Transfers Affected',num(trAffected),IC.transfers)}
    </div>
    <div class="dash-grid">
      <div class="panel pad"><div class="panel-h"><b>Loss Events</b> <span class="count">${all.length}</span></div>
        <table class="tt-tbl"><thead><tr><th>Date</th><th>Transfer</th><th>Code</th><th>Material</th><th class="n">Qty</th><th>Type</th><th>Location</th><th>By</th></tr></thead>
        <tbody>${rows||`<tr><td colspan="8" class="tt-none">No losses recorded 🎉</td></tr>`}</tbody></table></div>
      <div class="panel pad"><div class="panel-h"><b>Loss by Material</b></div>
        <table class="tt-tbl"><thead><tr><th>Code</th><th>Material</th><th class="n">Total Lost</th></tr></thead>
        <tbody>${matRows||`<tr><td colspan="3" class="tt-none">—</td></tr>`}</tbody></table></div>
    </div>`;
  }

  /* ===========================================================
     MOVEMENT HISTORY
     =========================================================== */
  function historyHTML(){
    const q=ttQ.toLowerCase();
    const mv=state.movements.slice().reverse().filter(m=>!q||m.code.toLowerCase().includes(q)||matName(m.code).toLowerCase().includes(q)||(m.ref||'').toLowerCase().includes(q));
    const LBL: Record<string,string>={IN:'Stock In',OUT:'Issued',TRANSFER:'Transfer',CONSUME:'Consumed',RESERVE:'Reserved',OPEN:'Opening',DISPATCH:'Dispatch',RECEIPT:'Receipt',DAMAGE:'Damaged',SHORT:'Short/Loss',ADJUST:'Adjustment',PURCHASE:'Procurement'};
    const rows=mv.slice(0,300).map(m=>`<tr>
      <td>${esc(mvTxn(m))}</td><td class="mut" style="font-size:11px">${esc(m.date||'')} ${esc(m.time||'')}</td>
      <td>${esc(m.ref||'—')}</td><td class="n b">${esc(m.code)}</td><td>${esc(matName(m.code))}</td>
      <td>${esc(locName(m.from))} → ${esc(locName(m.to))}</td><td class="n">${num(m.qty)}</td>
      <td><span class="chip c-normal"><i></i>${LBL[m.type]||m.type}</span></td><td>${esc(m.person||'')}</td></tr>`).join('');
    return `${pageTop('Movement History','Every stock movement, with the actual transaction date and the system entry timestamp recorded separately.')}
    <div class="panel"><table class="tt-tbl"><thead><tr><th>Txn Date</th><th>Entered</th><th>Reference</th><th>Code</th><th>Material</th><th>Movement</th><th class="n">Qty</th><th>Type</th><th>By</th></tr></thead>
    <tbody>${rows||`<tr><td colspan="9" class="tt-none">No movements</td></tr>`}</tbody></table></div>`;
  }

  /* ===========================================================
     REPORTS (daily / weekly transfers & losses)
     =========================================================== */
  let repPeriod: 'day'|'week'='week';
  let repType: 'transfers'|'losses'='transfers';
  let repDate=nowDate();
  const dateMinus=(d: string,n: number)=>{ const t=new Date(d+'T00:00:00'); t.setDate(t.getDate()-n); return t.toISOString().slice(0,10); };
  const fmtRange=(a: string,b: string)=> a===b?a:(a+' → '+b);
  const repSum=(arr: number[])=>arr.reduce((s,n)=>s+n,0);
  function repSetType(t: string){ repType=t as any; rerender(); }
  function repSetPeriod(p: string){ repPeriod=p as any; rerender(); }
  function repShift(v: string){ repDate=v; rerender(); }
  function letterhead(title: string){
    return `<div class="letterhead"><div class="lh-brand">${svg(IC.transfers,40)}<div><div class="lh-name">${esc(COMPANY.name||'Qualtech Engineers Pvt. Ltd.')}</div><div class="lh-tag">${esc(COMPANY.tagline||'Engineering Excellence. Built to Last.')}</div></div></div>
      <div class="lh-meta"><div class="lh-title">${esc(title)}</div><div class="lh-sub">${esc(roleTitle())} view · Generated ${nowStamp()}</div></div></div>`;
  }
  function reportsHTML(){
    const to=repDate, from=repPeriod==='day'?repDate:dateMinus(repDate,6);
    const periodLabel=repPeriod==='day'?'Daily':'Weekly';
    const controls=`<div class="rep-controls no-print">
      <div class="seg"><button class="seg-b ${repType==='transfers'?'on':''}" onclick="TT.repSetType('transfers')">Transfers</button><button class="seg-b ${repType==='losses'?'on':''}" onclick="TT.repSetType('losses')">Losses</button></div>
      <div class="seg"><button class="seg-b ${repPeriod==='day'?'on':''}" onclick="TT.repSetPeriod('day')">Daily</button><button class="seg-b ${repPeriod==='week'?'on':''}" onclick="TT.repSetPeriod('week')">Weekly</button></div>
      <label class="rep-date">${repPeriod==='day'?'Date':'Week ending'} <input class="f" type="date" value="${repDate}" onchange="TT.repShift(this.value)"></label>
      <button class="btn ghost" onclick="window.print()">${svg(IC.reports)} Print / PDF</button></div>`;
    const kind=repType==='losses'?'Loss':'Material Transfer';
    const title=`${periodLabel} ${kind} Report — ${fmtRange(from,to)}`;
    const body=repType==='losses'?repLossBody(from,to):repTransferBody(from,to);
    return `${pageTop('Reports',`${periodLabel} ${kind.toLowerCase()} report · ${fmtRange(from,to)}`,'')}${controls}${letterhead(title)}${body}`;
  }
  function repTransferBody(from: string,to: string){
    const inRange=(d: string)=>d>=from&&d<=to;
    const trs=TRFS().filter(t=>t.status!=='CANCELLED'&&inRange(t.txnDate)).sort((a,b)=>a.txnDate.localeCompare(b.txnDate));
    const rcs=RCPTS().filter(r=>inRange(r.txnDate));
    const dispatched=repSum(trs.map(transferDispatched));
    const accepted=repSum(rcs.flatMap(r=>r.items.map(i=>i.accepted)));
    const damaged=repSum(rcs.flatMap(r=>r.items.map(i=>i.damaged)));
    const short=repSum(rcs.flatMap(r=>r.items.map(i=>i.short)));
    const completed=trs.filter(t=>transferStatus(t)==='CLOSED').length;
    const kpis=`<div class="tt-kpis">${kpi('Transfers',num(trs.length),IC.transfers)}${kpi('Dispatched Qty',num(dispatched),IC.truck)}${kpi('Accepted',num(accepted),IC.receipts)}${kpi('Damaged',num(damaged),IC.alert)}${kpi('Short / Lost',num(short),IC.losses)}${kpi('Completed',num(completed),IC.check)}</div>`;
    const rows=trs.length?trs.map(t=>{ const recQ=repSum(trReceipts(t.id).flatMap(r=>r.items.map(i=>i.accepted+i.damaged)));
      return `<tr onclick="TT.openTransfer('${jsid(t.id)}')" style="cursor:pointer"><td>${esc(t.txnDate)}</td><td class="n b">${esc(t.id)}</td><td>${esc(t.docType)}-${esc(t.docNo)}</td>
        <td>${esc(locName(t.from))} → ${esc(locName(t.to))}</td><td class="n">${t.items.length}</td><td class="n">${num(transferDispatched(t))}</td><td class="n">${num(recQ)}</td><td>${statusChip(transferStatus(t))}</td><td>${esc(t.createdBy)}</td></tr>`; }).join('')
      :`<tr><td colspan="9" class="tt-none">No transfers in this period</td></tr>`;
    return `${kpis}<div class="panel pad"><div class="panel-h"><b>Transfers</b> <span class="count">${trs.length}</span></div>
      <table class="tt-tbl"><thead><tr><th>Date</th><th>Transfer</th><th>Document</th><th>Route</th><th class="n">Items</th><th class="n">Dispatched</th><th class="n">Received</th><th>Status</th><th>By</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }
  function repLossBody(from: string,to: string){
    const inRange=(d: string)=>d>=from&&d<=to;
    const ev=lossMovements().filter(m=>inRange(mvTxn(m))).slice().reverse();
    const totDamage=repSum(ev.filter(m=>m.type==='DAMAGE').map(m=>m.qty));
    const totShort=repSum(ev.filter(m=>m.type==='SHORT').map(m=>m.qty));
    const totAdj=repSum(ev.filter(m=>m.type==='ADJUST').map(m=>m.qty));
    const kpis=`<div class="tt-kpis">${kpi('Damaged',num(totDamage),IC.alert)}${kpi('Short / Lost',num(totShort),IC.truck)}${kpi('Adjustment Loss',num(totAdj),IC.opening)}${kpi('Loss Events',num(ev.length),IC.losses)}</div>`;
    const byMat: Record<string,number>={}; for(const m of ev) byMat[m.code]=(byMat[m.code]||0)+m.qty;
    const matRows=Object.keys(byMat).sort((a,b)=>byMat[b]-byMat[a]).map(c=>`<tr><td class="n b">${esc(c)}</td><td>${esc(matName(c))}</td><td class="n">${num(byMat[c])} ${esc(matUnit(c))}</td></tr>`).join('');
    const rows=ev.length?ev.map(m=>`<tr><td>${esc(mvTxn(m))}</td><td>${/^TR-/.test(m.ref||'')?`<a class="lnk" onclick="TT.openTransfer('${jsid(m.ref)}')">${esc(m.ref)}</a>`:esc(m.ref||'—')}</td>
      <td class="n b">${esc(m.code)}</td><td>${esc(matName(m.code))}</td><td class="n">${num(m.qty)} ${esc(matUnit(m.code))}</td>
      <td><span class="chip ${m.type==='DAMAGE'?'c-out':'c-low'}"><i></i>${lossKind(m)}</span></td><td>${esc(m.person||'')}</td></tr>`).join('')
      :`<tr><td colspan="7" class="tt-none">No losses in this period 🎉</td></tr>`;
    return `${kpis}<div class="dash-grid">
      <div class="panel pad"><div class="panel-h"><b>Loss Events</b> <span class="count">${ev.length}</span></div>
        <table class="tt-tbl"><thead><tr><th>Date</th><th>Transfer</th><th>Code</th><th>Material</th><th class="n">Qty</th><th>Type</th><th>By</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="panel pad"><div class="panel-h"><b>Loss by Material</b></div>
        <table class="tt-tbl"><thead><tr><th>Code</th><th>Material</th><th class="n">Total Lost</th></tr></thead><tbody>${matRows||`<tr><td colspan="3" class="tt-none">—</td></tr>`}</tbody></table></div></div>`;
  }

  /* ---------- public API ---------- */
  const api = {
    render(el: HTMLElement, startTab?: string){ ensure(); if(startTab) ttTab=startTab; ttCur=''; el.innerHTML=hubHTML(); },
    openCount(){ ensure(); return pendingReceiptCount() + (isStore()?pendingReqCount():0); },
    pendingReceipts: pendingReceiptCount, pendingRequests: pendingReqCount,
    tab:setTab, search, setRole,
    openRequestForm, addReqItem, removeReqItem, submitRequest,
    openReview, rejectReq, approveReq,
    openTransferForm, addDraftItem, removeDraftItem, saveTransfer, openTransfer, dispatchTransfer, cancelTransfer, openResend, submitResend,
    openReceipt, submitReceipt, openResolvePrompt, submitResolve,
    openAdjust, submitAdjust,
    repSetType, repSetPeriod, repShift,
  };
  (window as any).TT = api;
})();
