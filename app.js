/* 超標準病人 Pro Max — 模擬引擎與介面（app.js） */
(function () {
  'use strict';
  const { CASES, UNITS, COMPARE, f1, f0 } = window.VP_DATA;
  const caseNo = new URLSearchParams(window.location?.search||'').get('case');
  const C = CASES.find((_,i)=>String(i+1)===caseNo)||CASES[0];
  const abdominal=!!C.evidence;
  function switcher(){
    return '<nav class="casemenu" aria-label="手動選擇病例">'+CASES.map((c,i)=>`<a href="?case=${i+1}" ${c===C?'aria-current="page"':''}><small>病例 0${i+1}　／　${c.patient.age} 歲${c.patient.sex}</small><strong>${['呼吸困難','右下腹痛','右側腰腹痛'][i]}</strong><span>${c.patient.name}　·　${store.get('vp-attempts-'+c.id,[]).length} 次結案</span></a>`).join('')+'</nav>'
  }
  const UNIT = UNITS.find((u) => u.id === C.unit);

  /* ───────── 工具 ───────── */
  const $ = (q, el = document) => el.querySelector(q);
  const $$ = (q, el = document) => Array.from(el.querySelectorAll(q));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const len = (t) => [...String(t || '').trim()].length;
  const MIN_REASON = 12;
  const fmtT = (m) => { m = Math.round(m); const d = Math.floor(m / 1440); const h = Math.floor((m % 1440) / 60); const mm = m % 60; return (d ? `第 ${d + 1} 天 ` : '') + `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`; };
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 無法儲存時忽略 */ } }
  };
  const ATTEMPTS_KEY = 'vp-attempts-' + C.id;

  const RANGES = { HR: [25, 190], SV: [8, 120], SVR: [300, 3200], CVP: [0, 30], RR: [6, 50], SpO2: [55, 100], Temp: [34, 42], UO: [0, 300], GCS: [3, 15] };
  const LABMETA = { Hb: ['Hb', 'g/dL', 1], Na: ['Na', 'mEq/L', 0], K: ['K', 'mEq/L', 1], Cr: ['Cr', 'mg/dL', 1], HCO3: ['HCO₃⁻', 'mEq/L', 0], Glu: ['血糖', 'mg/dL', 0], Lac: ['乳酸', 'mmol/L', 1], INR: ['INR', '', 1] };
  const LIK = ['高', '中', '低', '排除'];

  /* ───────── AI（claude.use("sample")）───────── */
  let sample = null, downloads = null;
  if (window.claude && typeof window.claude.use === 'function') {
    window.claude.use('sample').then((x) => { sample = x; render(); }).catch(() => {});
    window.claude.use('downloads').then((x) => { downloads = x; }).catch(() => {});
  }
  let aiBlocked = false;
  const aiOK = () => !!sample && !aiBlocked;
  const aiErr = (e) => {
    const code = e && e.code;
    if (['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed'].includes(code)) { aiBlocked = true; return 'AI 功能在此檢視中未開放，已改用教案內建內容。'; }
    if (code === 'rate_limited') return 'AI 使用量暫時達上限，請稍後再試。';
    if (code === 'cancelled') return '';
    return 'AI 暫時無法回應，請稍後再試。';
  };

  /* ───────── 狀態 ───────── */
  let view = 'home';
  let mode = store.get('vp-mode-new', 'learn');
  let S = null;
  let tab = 'history';
  let sel = { history: new Set(), exam: new Set(), tests: new Set(), tx: null };
  let modal = null; // {kind, ...}
  let eventQueue = [];
  let toastMsg = '';
  let cardFlipped = false;
  let teacherOpen = false;
  let finalTimer = null;
  let paused = null;
  let asking = false;
  let mentorBusy = false;
  const PROG_KEY = 'vp-progress-' + C.id;

  function newState() {
    const s = {
      mode, t: 0, cost: 0, P: { ...C.P }, L: { ...C.L }, drift: { ...C.drift }, F: {}, T: {}, harm: 0,
      asked: {}, examined: {}, tested: {}, txDone: [], labSeen: {}, labSnap: {}, ddx: [], log: [], fired: {}, evRes: [],
      hints: 0, hintLog: [], chat: [], chatCount: 0, qa: [], qHints: [], pe: [], eHints: [], mentor: [], cheat: 0, stableAt: null, dead: false, final: null, startReal: Date.now(), lpHist: []
    };
    derive(s); s.lpHist.push([0, lifePoints(s)]);
    s.seed=1977;record(s,"接診");return s;
  }
  function derive(s) {
    const P = s.P; const CO = (P.HR * P.SV) / 1000; const MAP = (CO * P.SVR) / 80 + P.CVP; const PP = clamp(P.SV * (C.ppK || 0.7), 15, 90);
    s.D = { CO, MAP, SBP: MAP + (PP * 2) / 3, DBP: MAP - PP / 3 };
  }
  function lifePoints(s) {
    derive(s); const P = s.P, D = s.D, L = s.L; let v = 0;
    if (D.MAP < 65) v += (65 - D.MAP) * 1.2; if (D.MAP > 130) v += (D.MAP - 130) * 0.5;
    if (P.HR > 110) v += (P.HR - 110) * 0.45; if (P.HR < 50) v += 50 - P.HR;
    if (P.SpO2 < 94) v += (94 - P.SpO2) * 2.6; if (P.RR > 22) v += (P.RR - 22) * 0.9;
    if (P.GCS < 15) v += (15 - P.GCS) * 4;
    if (L.K != null && L.K > 5.5) v += (L.K - 5.5) * 14; if (L.Na != null && L.Na < 130) v += (130 - L.Na) * 1.5;
    if (L.Hb != null && L.Hb < 7) v += (7 - L.Hb) * 8; if (L.Glu != null && L.Glu < 70) v += (70 - L.Glu) * 0.6;
    if (L.Cr != null && L.Cr > 1.5) v += (L.Cr - 1.5) * 6;
    return clamp(Math.round(100 - v - s.harm), 0, 100);
  }
  function applyEff(s, eff) {
    if (!eff) return;
    for (const k in eff) {
      if (k in s.P) { const r = RANGES[k] || [-1e9, 1e9]; s.P[k] = clamp(s.P[k] + eff[k], r[0], r[1]); }
      else if (k in s.L) s.L[k] = Math.max(0, s.L[k] + eff[k]);
    }
  }
  function advance(s, min) {
    const steps = Math.max(1, Math.round(min));
    for (let i = 0; i < steps; i++) {
      const d = {}; for (const k in s.drift) d[k] = s.drift[k] / 10;
      applyEff(s, d);
      // 嚴重低血氧 → 意識變差、心搏加快（非線性惡化）
      if (s.P.SpO2 < 86) { s.P.HR = clamp(s.P.HR + 0.25, 25, 190); if (((s.seed=(Math.imul(1664525,s.seed??1977)+1013904223)>>>0)/4294967296) < 0.06) s.P.GCS = clamp(s.P.GCS - 1, 3, 15); }
      s.t += min / steps;
    }
    derive(s);
    if (s.stableAt == null && C.stable(s)) s.stableAt = s.t;
    if (s.stableAt != null && !C.stable(s)) s.stableAt = null;
    s.lpHist.push([s.t, lifePoints(s)]);
    if (lifePoints(s) <= 20 && !s.dead) { s.dead = true; }
  }
  function vitalLine(before, s) {
    derive(s);
    const parts = [];
    const pairs = [...(abdominal?[['pain','疼痛','/10',0]]:[]),['SpO2', 'SpO₂', '%', 0], ['RR', 'RR', '', 0], ['HR', 'HR', '', 0]];
    for (const [k, lab, u, dp] of pairs) { const a = before.P[k], b = s.P[k]; if (Math.abs(a - b) >= 1) parts.push(`${lab} ${a.toFixed(dp)}→${b.toFixed(dp)}${u}`); }
    if (Math.abs(before.MAP - s.D.MAP) >= 3) parts.push(`MAP ${f0(before.MAP)}→${f0(s.D.MAP)}`);
    if (Math.abs(before.P.UO - s.P.UO) >= 5) parts.push(`尿量 ${f0(before.P.UO)}→${f0(s.P.UO)} mL/h`);
    return parts.length ? parts.join('、') : '生命徵象無明顯變化';
  }
  const snap = (s) => ({ P: { ...s.P }, MAP: s.D.MAP });

  /* ───────── 行動 ───────── */
  function logPush(entry) { S.log.push({ t: S.t, lp: lifePoints(S), ...entry }); }

  function runAction(kind, ids, reason, consensus, extra) {
    if(!S.trace)record(S,'恢復演練');
    const harmBefore=S.harm;
    checkpoint(extra?.q||ids.map(id=>[...C.tests,...C.tx,...C.exam].find(t=>t.id===id)?.name||id).join('、'));
    const before = snap(S);
    const lpB = lifePoints(S); const tB = S.t;
    if (kind === 'history') {
      advance(S, 1.5);
      ids.forEach((id) => { if (S.asked[id] == null) S.asked[id] = S.t; });
      S.qa.push({ q: extra.q, a: extra.a, ids, t: S.t });
      logPush({ kind, label: '問診', items: [extra.q], ids, reason, consensus, out: `「${extra.a}」` });
    } else if (kind === 'exam') {
      advance(S, 2);
      const h = ids.length ? C.exam.find((x) => x.id === ids[0]) : null;
      if (h && S.examined[h.id] == null) S.examined[h.id] = S.t;
      const r = h ? `${h.name}：${h.r}` : '教案未辨識這項檢查，請改用其他描述。這不代表檢查結果正常。';
      S.pe.push({ q: extra.q, r, ids, t: S.t });
      logPush({ kind, label: '理學檢查', items: [extra.q], ids, reason, consensus, out: r });
    } else if (kind === 'tests') {
      const items = ids.map((id) => C.tests.find((h) => h.id === id));
      const dur = Math.max(...items.map((t) => t.min));
      advance(S, dur);
      const outs = [];
      items.forEach((t) => {
        S.cost += t.cost || 0;
        let note = '';
        if (t.needs && !S.F[t.needs]) { S.harm += 4; note = '（' + t.needsFb + '）'; }
        if (t.harm) S.harm += t.harm;
        (t.flags || []).forEach((f) => { S.F[f] = true; S.T[f] = S.T[f] ?? S.t; });
        const r = typeof t.r === 'function' ? t.r(S) : t.r;
        (t.reveals || []).forEach((k) => { S.labSeen[k] = true; S.labSnap[k] = [S.L[k], S.t]; });
        S.tested[t.id] = (S.tested[t.id] || []).concat([{ t: S.t, r }]);
        outs.push(`${t.name}：${r}${note}`);
      });
      logPush({ kind, label: '檢查', items: items.map((t) => t.name), ids, reason, consensus, out: outs.join(' ') });
    } else if (kind === 'tx') {
      const base = C.tx.find((x) => x.id === ids[0]);
      const o = Object.assign({}, base, (base.run && base.run(S)) || {});
      advance(S, o.min || 2);
      S.cost += o.cost || 0;
      applyEff(S, o.eff);
      if (o.harm) S.harm += o.harm;
      (o.flags || []).forEach((f) => { S.F[f] = true; S.T[f] = S.T[f] ?? S.t; });
      if (o.driftMul != null) for (const k in S.drift) S.drift[k] *= o.driftMul;
      if (o.driftSet) Object.assign(S.drift, o.driftSet);
      if (S.F.thora || S.F.lvp) { S.drift.SpO2 = Math.max(S.drift.SpO2, 0); S.drift.RR = Math.min(S.drift.RR, 0); S.drift.HR = Math.min(S.drift.HR, 0); }
      derive(S);
      if(abdominal && C.stable(S))S.stableAt=S.t;
      S.txDone.push({ id: base.id, t: S.t, rating: o.rating, fb: o.fb, harm: o.harm || 0 });
      logPush({ kind, label: '處置', items: [base.name], ids, reason, consensus, out: (o.say ? o.say + ' ' : '') + '病人反應：' + vitalLine(before, S), say: o.say || '', rating: o.rating, fb: o.fb });
    }
    const last = S.log[S.log.length - 1];
    if (extra && extra.add && (kind === 'tests' || kind === 'tx')) {
      last.add = extra.add; last.addonText = extra.addonText || '';
      extra.add.res.forEach((x) => { S.cost += x.cost; });
      const txt = extra.add.res.map((x) => `${x.label}：${x.r}`).concat(extra.add.note ? [extra.add.note] : []).join(' ');
      last.out += ' 〔附加〕' + txt;
      if (kind === 'tests') { const t = S.tested[ids[0]]; if (t && t.length) t[t.length - 1].r += ' 〔附加〕' + txt; }
    }
    if (kind !== 'tx') last.vit = vitalLine(before, S);
    const lpA = lifePoints(S);
    last.damage=S.harm-harmBefore;record(S,last.items.join('、'));last.lpB = lpB; last.lpA = lpA;
    S.lastFx = { label: last.label + '｜' + last.items.join('、'), lpB, lpA, vit: vitalLine(before, S), dt: Math.round(S.t - tB), n: S.log.length };
    checkEvents();
    if (S.dead) openDead();
  }

  function checkEvents() {
    for (const ev of C.events) {
      if (S.fired[ev.id] || eventQueue.includes(ev)) continue;
      let ok = false; try { ok = ev.when(S); } catch (e) { ok = false; }
      if (ok) eventQueue.push(ev);
    }
    if (!modal && eventQueue.length) fireEvent(eventQueue.shift());
  }
  function fireEvent(ev) {
    S.fired[ev.id] = S.t;
    if (ev.timeJump) { S.t += ev.timeJump; }
    applyEff(S, ev.eff); (ev.flags || []).forEach((f) => { S.F[f] = true; S.T[f] = S.T[f] ?? S.t; });
    derive(S); S.lpHist.push([S.t, lifePoints(S)]);
    record(S,ev.title);logPush({ kind: 'event', label: '動態事件卡', items: [ev.title], out: ev.body });
    modal = { kind: 'event', ev, choice: null, reason: '', done: false };
  }

  /* ───────── 評分 ───────── */
  function reasonQuality(text) {
    const n = len(text); if (!n) return 0;
    let q = Math.min(1, n / 40) * 0.45;
    if (/因為|所以|若|如果|排除|支持|不支持|代償|機轉|導致|造成|→|->|可能|鑑別|評估|區分|確認|才能|以免|避免/.test(text)) q += 0.25;
    const low = text.toLowerCase();
    if (C.kw.some((k) => low.includes(k.toLowerCase()))) q += 0.3;
    return Math.min(1, q);
  }
  function score(s) {
    const keyH = C.history.filter((h) => h.key), keyE = C.exam.filter((h) => h.key), keyT = C.tests.filter((h) => h.key);
    const hR = keyH.filter((h) => s.asked[h.id] != null).length / keyH.length;
    const eR = keyE.filter((h) => s.examined[h.id] != null).length / keyE.length;
    const tR = keyT.filter((h) => s.tested[h.id]).length / keyT.length;
    const lowT = C.tests.filter((t) => t.low && s.tested[t.id]);
    const lowPen = lowT.length * 8;
    const hintPen = Math.max(0, (s.qHints || []).length + (s.eHints || []).length - 4) * 3 + (s.cheat || 0) * 8;
    const chatBonus = Math.min(10, s.chatCount * 2);
    const infoBase = clamp(Math.round(100 * (0.35 * hR + 0.25 * eR + 0.4 * tR) - lowPen - hintPen + chatBonus), 0, 100);
    // 與 教案導師對話的品質與思考深度（每則學生訊息：AI 評 0–3 分的思考深度＋文字推理品質；直接要答案每次 −15）
    const turns = (s.mentor || []).filter((m) => m.role === 'user');
    let dialog = null;
    if (s.mode !== 'final' && (!abdominal||turns.length)) {
      if (!turns.length) dialog = 30;
      else {
        const per = turns.map((m) => { if (m.flag) return 0; const lq = reasonQuality(m.text); return typeof m.depth === 'number' ? 0.7 * (m.depth / 3) + 0.3 * lq : lq; });
        const avg = per.reduce((a, b) => a + b, 0) / per.length;
        const engage = Math.min(1, turns.filter((m) => !m.flag).length / 3);
        dialog = clamp(Math.round(100 * avg * (0.8 + 0.2 * engage) - (s.cheat || 0) * 15), 0, 100);
      }
    }
    const info = dialog == null ? infoBase : Math.round(0.7 * infoBase + 0.3 * dialog);

    const prim = C.ddx.filter((d) => d.role === 'primary'), ros = C.ddx.filter((d) => d.role === 'ruleout'), cons = C.ddx.filter((d) => d.role === 'contributor');
    const chosen = s.final ? s.final.dx : [];
    const pHit = prim.filter((d) => chosen.includes(d.id)).length / prim.length;
    const wrong = chosen.filter((id) => { const d = C.ddx.find((x) => x.id === id); return d && (d.role === 'ruleout' || d.role === 'unlikely'); }).length;
    const board = (id) => s.ddx.find((x) => x.id === id);
    const roAvg = ros.length ? ros.reduce((a, d) => { const b = board(d.id); return a + (b ? 0.5 : 0) + (b && (b.lik === '排除' || b.lik === '低') ? 0.5 : 0); }, 0) / ros.length : 1;
    const cR = cons.length ? cons.filter((d) => { const b = board(d.id); return b && b.lik !== '排除'; }).length / cons.length : 1;
    const ddxScore = clamp(Math.round((abdominal?65:45) * pHit + 35 * roAvg + (abdominal?0:20) * cR - 20 * wrong), 0, 100);

    const texts = s.log.filter((l) => l.reason).map((l) => l.reason).concat(s.ddx.flatMap((d) => d.notes.map((n) => n.note))).concat(s.evRes.map((e) => e.reason)).concat(s.final ? [s.final.summary] : []);
    const rq = texts.length ? texts.reduce((a, t) => a + reasonQuality(t), 0) / texts.length : 0;
    const reasoning = clamp(Math.round(0.6 * ddxScore + 40 * rq), 0, 100);

    const ess = C.tx.filter((x) => x.essential);
    const essR = ess.filter((x) => s.txDone.some((d) => d.id === x.id && d.rating === 'good')).length / (ess.length || 1);
    const good = s.txDone.filter((d) => d.rating === 'good').length, harmN = s.txDone.filter((d) => d.rating === 'harm').length;
    const txScore = clamp(Math.round(70 * essR + 30 * (good / (s.txDone.length || 1)) - harmN * 12), 0, 100);
    const evWrong = s.evRes.filter((e) => !e.ok).length;
    const safety = clamp(Math.round(100 - s.harm * 2.2), 0, 100);
    const evScore = s.evRes.length ? Math.round((100 * s.evRes.filter((e) => e.ok).length) / s.evRes.length) : null;
    const finalLP = lifePoints(s);
    let survival = Math.round(0.6 * (abdominal?txScore:finalLP) + 0.4 * safety); if (s.dead) survival = Math.min(survival, 10);

    const W = s.mode !== 'group' ? { r: 0.4, i: 0.4, s: 0.2 } : { r: 0.35, i: 0.35, s: 0.1 };
    const total = Math.round(reasoning * W.r + info * W.i + survival * W.s);
    const max = s.mode !== 'group' ? 100 : 80;
    const radar = [
      ['病史蒐集', Math.round(hR * 100)], ['理學檢查', Math.round(eR * 100)], ['檢查配置', clamp(Math.round(tR * 100 - lowPen), 0, 100)],
      ['鑑別診斷', ddxScore], ['處置決策', txScore], ['藥物與跨器官安全', safety], ['推理表述', Math.round(rq * 100)], ...(evScore==null&&abdominal?[]:[['事件應變', evScore ?? 50]])].concat(dialog == null ? [] : [['導師對話', dialog]]);
    return { hR, eR, tR, lowT, info, infoBase, dialog, turnsN: turns.length, ddxScore, rq, reasoning, txScore, safety, evScore, evWrong, survival, finalLP, total, max, W, radar, essR, pHit, wrong, chatBonus, hintPen };
  }

  /* ───────── 渲染：共用 ───────── */
  const app = () => $('#app');
  function render() {
    const el = app(); if (!el) return;
    const sy = window.scrollY;
    const act = document.activeElement; const focusId = act && act.id ? act.id : null; const selS = act && 'selectionStart' in act ? act.selectionStart : null;
    const keep = {}; $$('textarea[id], input[type="text"][id], select[id]', el).forEach((n) => { keep[n.id] = n.value; });
    el.innerHTML = header() + (view === 'home' ? homeView() : view === 'case' ? caseView() : view === 'debrief' ? debriefView() : view === 'teacher' ? teacherView() : growthView()) + modalView() + (toastMsg ? `<div class="toast" role="status">${esc(toastMsg)}</div>` : '');
    for (const id in keep) { const n = document.getElementById(id); if (n && keep[id] && !n.readOnly) { try { n.value = keep[id]; } catch (e) { /* 忽略 */ } } }
    const cu = $('#ddx-custom'), pk = $('#ddx-pick'); if (cu && pk) cu.hidden = pk.value !== '__custom';
    $$('textarea.reason', el).forEach((t) => { const c = $('#cnt-' + t.dataset.kind); if (c) c.textContent = len(t.value) + ' 字'; });
    if (focusId) { const n = document.getElementById(focusId); if (n && !n.disabled) { n.focus({ preventScroll: true }); try { if (selS != null) n.setSelectionRange(selS, selS); } catch (e) { /* 忽略 */ } } }
    { const mb = document.getElementById('mentorbox'); if (mb) mb.scrollTop = mb.scrollHeight; }
    if (view === 'case') { drawMonitor(); }
    for(const suffix of ['','2']) if($('#plot'+suffix))$('#plot'+suffix).innerHTML=chart($('#metric'+suffix).value||'SpO2');
    mountLab(C.tests); saveProgress();
    window.scrollTo(0, sy);
    const f = modal && $('.modal textarea'); if (f && !f.dataset.touched) { /* 不自動聚焦，避免手機跳動 */ }
  }
  function toast(m) { toastMsg = m; render(); clearTimeout(toast._t); toast._t = setTimeout(() => { toastMsg = ''; render(); }, 2600); }

  function header() {
    const nav = [['home', '教案首頁'], ['growth', '學習成長曲線'], ['teacher', '教師檢視']];
    return `<header class="top"><div class="top-in">
      <button class="brand" data-act="go" data-v="home" aria-label="回到首頁"><span class="brand-mark" aria-hidden="true">＋</span><span>超標準病人 <b>Pro Max</b></span></button>
      <nav class="topnav">${view === 'case' ? `<span class="pill live">● 演練中</span>` : nav.map(([v, n]) => `<button class="navbtn ${view === v ? 'on' : ''}" data-act="go" data-v="${v}">${n}</button>`).join('')}</nav>
    </div></header>`;
  }

  /* ───────── 首頁 ───────── */
  function homeView() {
    const atts = store.get(ATTEMPTS_KEY, []);
    return `<main class="wrap home">
      ${switcher()}<section class="hero">
        <p class="eyebrow">臨床推理演練　／　${esc(UNIT.name)}</p>
        <h1>今天你值急診，<br>你會先問什麼？</h1>
        <svg class="trace" viewBox="0 0 440 180" aria-hidden="true"><defs><pattern id="grid" width="20" height="20" patternUnits="userSpaceOnUse"><path d="M20 0H0V20" fill="none" stroke="#ffffff20"/></pattern></defs><rect width="440" height="180" fill="url(#grid)"/><path d="M0 104H48Q60 82 72 104H94L105 119 119 22 134 152 148 104H168Q189 62 210 104H262Q274 82 286 104H308L319 119 333 22 348 152 362 104H382Q403 62 424 104H440" fill="none" stroke="#92f3cf" stroke-width="3"/></svg>
        <p class="lede">${C.patient.age} 歲的${esc(C.patient.name)}說：「${esc(C.triage)}」</p>
        <div class="entrance"><button class="btn big" data-act="${paused?'resume':'start'}">${paused?'繼續接診':'開始接診'}　→</button><button class="historybtn" data-act="go" data-v="growth">查看學習紀錄</button></div>
        <label class="pickmode">演練模式　<select data-act="mode" aria-label="演練模式">${['learn','group','final'].map(m=>`<option value="${m}" ${mode===m?'selected':''}>${profile(m)}</option>`).join('')}</select></label>
        <span>${mode==='learn'?'不限時 · 即時貝氏機率與教案提示':mode==='group'?'每一步需小組共識 · 可用教案提示':'限時 30 分鐘 · 結案後揭曉機率'}</span>
        <small>虛擬病例僅供教學，請勿輸入真實病人資料。紀錄保存在本機瀏覽器。</small>
      </section>

      <section class="case-intro">
        <div class="ci-head">
          <div><p class="eyebrow">${esc(UNIT.name)} · ${esc(UNIT.weeks)}</p><h2>急診交班</h2></div>
          <span class="grp grp-${C.group.toLowerCase()}">${C.group} 組</span>
        </div>
        <div class="symptom-strip">
          <div class="sv"><span>RR</span><b>${C.P.RR}</b><i>次/分</i></div>
          <div class="sv"><span>SpO₂</span><b>${C.P.SpO2}</b><i>%</i></div>
          <p>${abdominal?'心率 '+C.P.HR+' 次/分　·　體溫 '+C.P.Temp+' °C　·　疼痛 '+C.P.pain+'/10':esc(UNIT.symptom)}</p>
        </div>

        <div class="cardstage">
          <button class="flipcard ${cardFlipped ? 'flipped' : ''}" data-act="flip" aria-pressed="${cardFlipped}">
            <span class="fc-front"><span class="fc-k">公布卡牌</span><span class="fc-t">點擊翻開本組病人細節</span><span class="fc-s">${C.group} 組</span></span>
            <span class="fc-back"><span class="fc-k">${esc(C.patient.name)}，${C.patient.age} 歲${C.patient.sex}</span>${C.card.map((c) => `<span class="fc-li">${esc(c)}</span>`).join('')}</span>
          </button>
          <div class="profile">
            <h3>病人背景</h3>
            <dl><dt>病史</dt><dd>${esc(C.patient.bg)}</dd><dt>主訴</dt><dd>${esc(C.triage)}</dd><dt>過敏</dt><dd>${esc(C.patient.allergy)}</dd></dl>
            <h3>本單元學習目標</h3>
            <ul class="goals">${UNIT.goal.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>
          </div>
        </div>

        ${paused ? `<div class="resume"><div><b>上次的演練還沒完成</b><p class="small muted">${profile(paused.mode)} · 模擬時間 ${fmtT(paused.t)} · 已完成 ${paused.log.length} 個步驟 · 生命點數 ${lifePoints(paused)}</p></div><button class="btn primary" data-act="resume">繼續上次進度</button></div>` : ''}
        <div class="start-row">
          <button class="btn primary big" data-act="start">${paused ? '重新開始新的演練' : '開始接診'}</button>
          <span class="muted">${atts.length ? `你已挑戰 ${atts.length} 次，最佳 ${Math.max(...atts.map((a) => Math.round((100 * a.total) / a.max)))}%` : '尚未挑戰過'}${aiOK() ? ' · AI 病人對話與學習顧問已啟用' : ''}</span>
        </div>
      </section>

      <section class="rules">
        <h2>系統如何運作</h2>
        <div class="rule-grid">
          <div><h3>生命點數</h3><p>整合血壓（MAP）、心率、血氧、呼吸、意識與電解質。決策錯誤、延誤或忽略跨器官副作用會持續扣減；降至 20 或以下即進入失代償。</p></div>
          <div><h3>時間與資源</h3><p>每個行動都會消耗模擬時間，生命徵象依教案隨時間變化；檢查有費用，低價值檢查會被記錄。</p></div>
          <div><h3>臨床動態事件卡</h3><p>於關鍵節點觸發病情變化或病人提問，需在卡牌上做出決策並說明理由。</p></div>
          <div><h3>Human-in-the-loop</h3><p>本教案為虛構演練，時間、費用、機率和反應為簡化設定，不能用於診療，教師可在「教師檢視」逐項審閱。</p></div>
        </div>
      </section>
    </main>`;
  }

  /* ───────── 演練畫面 ───────── */
  function caseView() {
    const lp = lifePoints(S);
    const remain = S.mode === 'final' ? Math.max(0, 30 * 60 - (Date.now() - S.startReal) / 1000) : null;
    return `<main class="wrap case">
      <div class="casebar">
        <div class="cb-l"><span class="grp grp-${C.group.toLowerCase()}">${C.group}</span><b>${esc(C.patient.name)} ${C.patient.age}${C.patient.sex === '男' ? 'M' : 'F'}</b><span class="muted">${esc(C.title)}</span></div>
        <div class="cb-r">
          <span class="chip mono">模擬時間 ${fmtT(S.t)}</span>
          <span class="chip mono">醫療資源 NT$${S.cost.toLocaleString()}</span>
          ${remain != null ? `<span class="chip mono warn" id="countdown">剩餘 ${Math.floor(remain / 60)}:${String(Math.floor(remain % 60)).padStart(2, '0')}</span>` : ''}
          <button class="btn primary" data-act="submitOpen">提交診斷與計畫</button>
          <button class="btn ghost" data-act="quitOpen">離開</button>
        </div>
      </div>
      <div class="grid3">
        <aside class="col-mon">${monitorHTML(lp)}</aside>
        <section class="col-work">${S.base?'<p class="panel">重選病程 · '+esc(S.base.label)+' 前分支。再次結案即可比較。</p>':''}${workTabs()}<details class="panel"><summary>查看生命徵象趨勢</summary>${trends()}</details>${timelineHTML()}</section>
        <aside class="col-side">${ddxHTML()}${S.mode==='final'?'':bayes(S,true)}${aiPanelHTML()}</aside>
      </div>
    </main>`;
  }

  function monitorHTML(lp) {
    derive(S);
    const P = S.P, D = S.D;
    const lpCls = lp < 35 ? 'crit' : lp < 60 ? 'warn' : 'ok';
    const labs = C.labs.map((k) => {
      const m = LABMETA[k]; const sn = S.labSnap[k];
      return `<div class="lab ${sn ? '' : 'unk'}"><span>${m[0]}</span><b class="mono">${sn ? sn[0].toFixed(m[2]) : '—'}</b><i>${sn ? fmtT(sn[1]) : '未檢驗'}</i></div>`;
    }).join('');
    return `<div class="monitor" role="group" aria-label="床邊監視器">
      ${abdominal?`<div class="mon-top">疼痛 NRS <strong>${P.pain} / 10</strong></div>`:''}<div class="mon-top"><span>BEDSIDE</span><span class="mono">${fmtT(S.t)}</span></div>
      <div class="mv hr"><span class="ml">HR</span><b class="mono">${f0(P.HR)}</b><canvas id="ecg" width="300" height="60" aria-hidden="true"></canvas></div>
      <div class="mv bp"><span class="ml">NIBP</span><b class="mono">${f0(D.SBP)}/${f0(D.DBP)}</b><span class="msub mono">(${f0(D.MAP)})</span></div>
      <div class="mv spo2"><span class="ml">SpO₂</span><b class="mono">${f0(P.SpO2)}</b><canvas id="pleth" width="300" height="40" aria-hidden="true"></canvas></div>
      <div class="mrow"><div class="mv rr"><span class="ml">RR</span><b class="mono">${f0(P.RR)}</b></div><div class="mv tmp"><span class="ml">T °C</span><b class="mono">${P.Temp.toFixed(1)}</b></div></div>
      <div class="mrow"><div class="mv uo"><span class="ml">尿量 mL/h</span><b class="mono sm">${f0(P.UO)}</b></div><div class="mv gcs"><span class="ml">GCS</span><b class="mono sm">${f0(P.GCS)}</b></div></div>
      <details class="hemo"><summary>進階血流動力學（模擬）</summary>
        <div class="hemo-g mono"><span>CO</span><b>${D.CO.toFixed(1)} L/min</b><span>SV</span><b>${f0(P.SV)} mL</b><span>SVR</span><b>${f0(P.SVR)}</b><span>CVP</span><b>${f0(P.CVP)} mmHg</b></div>
        <p class="tiny">MAP = CO × SVR / 80 + CVP</p></details>
    </div>
    <div class="lpbox ${lpCls}">
      <div class="lp-h"><span>生命點數</span><b class="mono">${lp}</b></div>
      ${S.lastFx ? `<p class="lpdelta ${dCls(S.lastFx)}" data-n="${S.lastFx.n}"><span class="mono">${S.lastFx.lpB} → ${S.lastFx.lpA}（${dTxt(S.lastFx)}）</span> <span class="tiny">上一步</span></p>` : ''}
      <div class="lpbar"><i style="width:${lp}%"></i><em style="left:20%" title="失代償閾值"></em></div>
      <p class="tiny">${lp < 35 ? '接近失代償，請重新評估機轉。' : S.stableAt != null ? '目前達穩定目標（' + esc(C.stableText) + '）' : '穩定目標：' + esc(C.stableText)}</p>
    </div>
    <div class="labs"><h4>最近檢驗值</h4><div class="lab-g">${labs}</div></div>`;
  }

  const dTxt = (f) => { const d = f.lpA - f.lpB; return d > 0 ? '+' + d : d < 0 ? '−' + Math.abs(d) : '±0'; };
  const dCls = (f) => (f.lpA > f.lpB ? 'up' : f.lpA < f.lpB ? 'down' : 'flat');
  /* 解鎖順序：凡事從問診開始 → 理學檢查 → 檢查／處置 */
  const NEED = { exam: 3, tests: 2 };
  let flashN = null;
  const nAsked = () => (S.qa || []).length;
  const nExam = () => Object.keys(S.examined).length;
  function lockMsg(k) {
    if (k === 'exam' && nAsked() < NEED.exam) return `先完成至少 ${NEED.exam} 個問診問題（目前 ${nAsked()}），再進行理學檢查。`;
    if(abdominal && k==='tx')return '';
    if ((k === 'tests' || k === 'tx') && nAsked() < NEED.exam) return `先完成至少 ${NEED.exam} 個問診問題（目前 ${nAsked()}）。`;
    if ((k === 'tests' || k === 'tx') && nExam() < NEED.tests) return `先完成至少 ${NEED.tests} 項理學檢查（目前 ${nExam()}），再開立檢查或處置。`;
    return '';
  }
  function lastFxCard() {
    const f = S.lastFx; if (!f) return '';
    const l = S.log[f.n - 1];
    const out = l && (l.kind === 'tx' ? l.say || '' : l.out);
    const flash = flashN !== f.n; flashN = f.n;
    return `<div class="fx ${dCls(f)} ${flash ? 'flash' : ''}" data-n="${f.n}" role="status">
      <div class="fx-h"><b>剛剛：${esc(f.label)}</b><span class="mono fx-lp">生命點數 ${f.lpB} → ${f.lpA}（${dTxt(f)}）</span></div>
      ${out ? `<p class="fx-o">${esc(l.add ? out.split(' 〔附加〕')[0] : out)}</p>` : ''}
      ${l && l.add ? `<div class="addres"><p class="g-k">附加醫囑／送檢結果</p><p class="tiny muted">${l.addonText ? `你開的：${esc(l.addonText)}` : '從你寫的理由中讀到附加要求'}</p>${l.add.res.length ? `<ul>${l.add.res.map((x) => `<li><b>${esc(x.label)}</b>${x.cost ? `<span class="mono tiny">（NT$${x.cost}）</span>` : ''}：${esc(x.r)}</li>`).join('')}</ul>` : ''}${l.add.note ? `<p class="warnline">${esc(l.add.note)}</p>` : ''}</div>` : ''}
      <p class="tiny muted">經過 ${f.dt} 分鐘 · ${esc(f.vit)}</p></div>`;
  }
  function workTabs() {
    const tabs = [['history', '1 問診'], ['exam', '2 理學檢查'], ['tests', '3 檢查'], ['tx', '4 處置']];
    const lm = lockMsg(tab);
    return `<div class="tabs" role="tablist">${tabs.map(([k, n]) => { const lk = !!lockMsg(k); return `<button role="tab" aria-selected="${tab === k}" class="tab ${tab === k ? 'on' : ''} ${lk ? 'locked' : ''}" data-act="tab" data-v="${k}">${n}${lk ? '<span class="lk-ic" aria-label="未解鎖">未解鎖</span>' : ''}</button>`; }).join('')}</div>
    <div class="tabpanel">${lastFxCard()}${lm ? `<div class="lockbox"><b>尚未解鎖</b><p>${esc(lm)}</p><p class="tiny muted">臨床推理從問診開始：先從病史建立假說，再用理學檢查驗證，最後才選擇能改變處置的檢查。</p><button class="btn" data-act="tab" data-v="${nAsked() < NEED.exam ? 'history' : 'exam'}">回到${nAsked() < NEED.exam ? '問診' : '理學檢查'}</button></div>` : tab === 'history' ? histPanel() : tab === 'exam' ? examPanel() : tab === 'tests' ? testPanel() : txPanel()}</div>`;
  }
  function composer(kind, items) {
    if (!items.length) return `<p class="hint-line">選一個項目，寫下你為什麼要這麼做，才能送出。</p>`;
    const cons = S.mode === 'group';
    return `<div class="composer">
      <div class="comp-sel"><b>本次：</b>${items.map((x) => `<span class="tag">${esc(x)}</span>`).join('')}</div>
      <label class="lbl" for="reason-${kind}">推理與理由（必填，至少 ${MIN_REASON} 字）：想驗證或排除什麼？預期結果會如何改變你的判斷？</label>
      <textarea id="reason-${kind}" class="reason" data-kind="${kind}" rows="3" placeholder="例：因為…，若…則支持…；若否則排除…"></textarea>
      ${abdominal?'':`<label class="lbl" for="addon-${kind}">同時開立的醫囑或送檢（選填）：例如送檢項目、劑量、監測方式</label>
      <input id="addon-${kind}" type="text" maxlength="120" placeholder="${kind === 'tx' ? '例：抽出的腹水順便送 cell count、SAAG、培養；白蛋白要給多少？' : '例：胸水加驗 ADA、細胞學'}">`}
      <div class="comp-foot">
        ${cons ? `<label class="chk"><input type="checkbox" id="cons-${kind}"> 小組已達成共識</label>` : '<span></span>'}
        <span class="cnt muted" id="cnt-${kind}">0 字</span>
        <button class="btn primary" data-act="run" data-v="${kind}">送出</button>
      </div></div>`;
  }
  function histPanel() {
    const last = S.qa[S.qa.length - 1];
    const conv = S.qa.map((x) => `<div class="msg user"><span>你 · ${fmtT(x.t)}</span><p>${esc(x.q)}</p></div><div class="msg assistant"><span>${esc(C.patient.name)}</span><p>${esc(x.a)}</p></div>`).join('');
    const guide = last ? guideCard(last) : `<div class="guide"><p class="g-k">引導卡牌</p><p>病人說：「${esc(C.triage)}」</p><p>從這句主訴開始，你第一個想問什麼？先想清楚這個問題要幫你區分哪些可能性。</p></div>`;
    const chips = S.qHints.map((id) => { const h = C.history.find((x) => x.id === id); return `<button class="qchip ${S.asked[id] != null ? 'used' : ''}" data-act="useHint" data-id="${id}">${esc(h.q)}</button>`; }).join('');
    const cons = S.mode === 'group' ? `<label class="chk"><input type="checkbox" id="cons-history"> 小組已達成共識</label>` : '<span></span>';
    return `<p class="panel-note">用你自己的話，一次問病人一個問題。送出後會看到病人的回答、生命點數變化，以及一張引導卡牌。</p>
      ${conv ? `<div class="conv" id="conv">${conv}</div>` : ''}
      ${guide}
      <div class="composer">
        <label class="lbl" for="q-input">你想問病人什麼？（一次一個問題）</label>
        <input id="q-input" type="text" maxlength="80" placeholder="輸入一個問題，例如：什麼時候開始的？" ${asking ? 'disabled' : ''}>
        <label class="lbl" for="reason-history">為什麼問這個？想驗證或排除什麼？（至少 ${MIN_REASON} 字）</label>
        <textarea id="reason-history" class="reason" data-kind="history" rows="2" placeholder="例：若…則支持…；若否則…"></textarea>
        <div class="comp-foot">${cons}<span class="cnt muted" id="cnt-history">0 字</span><button class="btn primary" data-act="ask" ${asking ? 'disabled' : ''}>${asking ? '病人回答中…' : '問病人'}</button></div>
      </div>
      ${S.mode === 'final' ? '' : `<div class="qhint"><div class="qh-h"><button class="btn ghost sm" data-act="qhint">抽一張提示卡</button><span class="tiny muted">卡上是一個建議問題，點一下可放進輸入框。已抽 ${S.qHints.length} 張，問診與理學提示合計超過 4 張後，每張扣 3 分。</span></div>${chips ? `<div class="qchips">${chips}</div>` : ''}</div>`}`;
  }
  function guideCard(x) {
    const h = x.ids.length ? C.history.find((y) => y.id === x.ids[0]) : null;
    const text = h && h.guide ? h.guide : C.unmatchedGuide;
    const dd = h ? (h.ddx || []).filter((id) => !S.ddx.find((d) => d.id === id)).map((id) => C.ddx.find((d) => d.id === id)).filter(Boolean) : [];
    return `<div class="guide"><p class="g-k">引導卡牌</p><p>${esc(text)}</p>${dd.length ? `<div class="qchips"><span class="tiny">可以考慮列入鑑別診斷板：</span>${dd.map((d) => `<button class="qchip dx" data-act="ddxSuggest" data-id="${d.id}">＋ ${esc(d.name)}</button>`).join('')}</div>` : ''}</div>`;
  }
  function localMatch(q) {
    const exact=C.history.find(x=>x.q===q);if(exact)return exact;
    const n = String(q).toLowerCase().replace(/[\s，。？?！!、]/g, '');
    let best = null, bs = 0;
    C.history.forEach((h) => { const sc = (h.kw || []).reduce((a, k) => a + (n.includes(k.toLowerCase()) ? k.length : 0), 0); if (sc > bs) { bs = sc; best = h; } });
    return best;
  }
  function examPanel() {
    const last = S.pe[S.pe.length - 1];
    const done = S.pe.map((x) => `<div class="msg user"><span>你 · ${fmtT(x.t)}</span><p>${esc(x.q)}</p></div><div class="msg finding"><span>檢查發現</span><p>${esc(x.r)}</p></div>`).join('');
    const guide = last ? peGuide(last) : `<div class="guide"><p class="g-k">引導卡牌</p><p>根據你問診建立的假說，哪一個理學檢查最能幫你驗證或排除？寫出部位與方法（視、觸、叩、聽）。</p></div>`;
    const chips = S.eHints.map((id) => { const h = C.exam.find((x) => x.id === id); return `<button class="qchip ${S.examined[id] != null ? 'used' : ''}" data-act="useEHint" data-id="${id}">${esc(h.name)}</button>`; }).join('');
    const cons = S.mode === 'group' ? `<label class="chk"><input type="checkbox" id="cons-exam"> 小組已達成共識</label>` : '<span></span>';
    return `<p class="panel-note">輸入你要做的理學檢查，一次一項（每項約 2 分鐘）。送出後會看到檢查發現、生命點數變化與引導卡牌。</p>
      ${done ? `<div class="conv" id="peconv">${done}</div>` : ''}
      ${guide}
      <div class="composer">
        <label class="lbl" for="pe-input">你要做什麼理學檢查？（一次一項，寫出部位與方法）</label>
        <input id="pe-input" type="text" maxlength="80" placeholder="${abdominal?'例：腹部觸診':'例：聽診兩側肺部'}" ${asking ? 'disabled' : ''}>
        <label class="lbl" for="reason-exam">為什麼做這項檢查？預期會看到什麼？（至少 ${MIN_REASON} 字）</label>
        <textarea id="reason-exam" class="reason" data-kind="exam" rows="2" placeholder="例：若…則支持…；若否則…"></textarea>
        <div class="comp-foot">${cons}<span class="cnt muted" id="cnt-exam">0 字</span><button class="btn primary" data-act="doPE" ${asking ? 'disabled' : ''}>${asking ? '檢查中…' : '執行檢查'}</button></div>
      </div>
      ${S.mode === 'final' ? '' : `<div class="qhint"><div class="qh-h"><button class="btn ghost sm" data-act="ehint">抽一張提示卡</button><span class="tiny muted">卡上是一項建議的理學檢查，點一下可放進輸入框。已抽 ${S.eHints.length} 張。</span></div>${chips ? `<div class="qchips">${chips}</div>` : ''}</div>`}`;
  }
  function peGuide(x) {
    const h = x.ids.length ? C.exam.find((y) => y.id === x.ids[0]) : null;
    const text = h && h.guide ? h.guide : C.unmatchedExam;
    const dd = h ? (h.ddx || []).filter((id) => !S.ddx.find((d) => d.id === id)).map((id) => C.ddx.find((d) => d.id === id)).filter(Boolean) : [];
    return `<div class="guide"><p class="g-k">引導卡牌</p><p>${esc(text)}</p>${dd.length ? `<div class="qchips"><span class="tiny">可以考慮列入鑑別診斷板：</span>${dd.map((d) => `<button class="qchip dx" data-act="ddxSuggest" data-id="${d.id}">＋ ${esc(d.name)}</button>`).join('')}</div>` : ''}</div>`;
  }
  function localMatchExamCount(q) {
    const n = String(q).toLowerCase().replace(/[\s，。？?！!、]/g, '');
    return C.exam.filter((h) => (h.kw || []).some((k) => k.length >= 2 && n.includes(k.toLowerCase()))).length;
  }
  function localMatchExam(q) {
    const exact=C.exam.find(x=>x.name===q);if(exact)return exact;
    const n = String(q).toLowerCase().replace(/[\s，。？?！!、]/g, '');
    let best = null, bs = 0;
    C.exam.forEach((h) => { const sc = (h.kw || []).reduce((a, k) => a + (n.includes(k.toLowerCase()) ? k.length : 0), 0); if (sc > bs) { bs = sc; best = h; } });
    return best;
  }
  async function doPE(q, reason, consensus) {
    asking = true; render();
    let ids = null;
    if (aiOK()) {
      const prompt = `醫學生在虛擬病人上輸入了一項理學檢查：「${q}」。請判斷它對應到下列哪一個檢查項目（只看檢查的部位與方法是否相符）：\n${C.exam.map((h) => `[${h.id}] ${h.name}`).join('\n')}\n只回覆 JSON：{"matched":["最符合的 id，最多 1 個；都不符合就空陣列"]}`;
      try { const r = await sample.json(prompt, { modelTier: 'quick', cache: false }); if (r && Array.isArray(r.matched)) ids = r.matched.map(String).filter((id) => C.exam.find((h) => h.id === id)).slice(0, 1); } catch (e) { const m = aiErr(e); if (m) toastMsg = m; }
    }
    if (ids == null) { const m = localMatchExam(q); ids = m ? [m.id] : []; }
    asking = false;
    runAction('exam', ids, reason, consensus, { q });
    render();
    const cv = $('#peconv'); if (cv) cv.scrollTop = cv.scrollHeight;
    const g = document.querySelector('.guide'); if (g) g.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  function testPanel() {
    const cats = [...new Set(C.tests.map((h) => h.cat))];
    const chosen = C.tests.filter((h) => sel.tests.has(h.id)).map((h) => h.name);
    return `<p class="panel-note">一次開立一項檢查，等結果出來再決定下一步；費用累計於「醫療資源」。可重複的檢驗可再次開立以追蹤變化。</p>
      ${cats.map((c) => `<h4 class="cat">${esc(c)}</h4><ul class="items">${C.tests.filter((h) => h.cat === c).map((t) => {
        const res = S.tested[t.id]; const out = res ? res.map((r) => `<span class="mono tiny">${fmtT(r.t)}</span> ${esc(r.r)}`).join('<br>') : '';
        return itemRow('tests', t.id, t.name, out, `NT$${t.cost} · ${t.min} 分`, res && !t.repeat, true);
      }).join('')}</ul>`).join('')}
      ${composer('tests', chosen)}`;
  }
  function itemRow(kind, id, label, out, meta = '', lock, rawOut) {
    const done = !!out; const disabled = kind === 'tests' ? lock : done;
    return `<li class="item ${done ? 'done' : ''}">
      <label class="it-h"><input type="radio" name="pick-${kind}" data-act="sel" data-k="${kind}" data-id="${id}" ${sel[kind].has(id) ? 'checked' : ''} ${disabled ? 'disabled' : ''}><span>${esc(label)}</span>${meta ? `<i class="meta mono">${esc(meta)}</i>` : ''}</label>
      ${done ? `<div class="it-out">${rawOut ? out : esc(out)}</div>` : ''}</li>`;
  }
  function txPanel() {
    const cats = [...new Set(C.tx.map((x) => x.cat))];
    const cur = sel.tx ? C.tx.find((x) => x.id === sel.tx) : null;
    return `<p class="panel-note">一次執行一項處置。執行後會看到過程與病人反應。處置的好壞會在復盤時揭曉。</p>
      ${cats.map((c) => `<h4 class="cat">${esc(c)}</h4><ul class="items">${C.tx.filter((x) => x.cat === c).map((x) => {
        const d = S.txDone.find((y) => y.id === x.id); const lg = d && S.log.find((l) => l.kind === 'tx' && l.ids[0] === x.id);
        return `<li class="item ${d ? 'done' : ''}"><label class="it-h"><input type="radio" name="tx" data-act="seltx" data-id="${x.id}" ${sel.tx === x.id ? 'checked' : ''} ${d ? 'disabled' : ''}><span>${esc(x.name)}</span><i class="meta mono">${x.min} 分${x.cost ? ' · NT$' + x.cost : ''}</i></label>${d ? `<div class="it-out">${esc(fmtT(d.t))} 已執行。${esc(lg ? lg.out : '')}</div>` : ''}</li>`;
      }).join('')}</ul>`).join('')}
      ${composer('tx', cur ? [cur.name] : [])}`;
  }

  function timelineHTML() {
    if (!S.log.length) return `<section class="timeline"><h3>病程紀錄</h3><p class="muted">尚無紀錄。建議從問診開始，先建立初步假說。</p></section>`;
    return `<section class="timeline"><h3>病程紀錄</h3><ol>${S.log.slice().reverse().map((l) => `<li class="tl-${l.kind}"><span class="mono tl-t">${fmtT(l.t)}</span><div><b>${esc(l.label)}</b>｜${esc(l.items.join('、'))}${l.reason ? `<p class="tl-r">理由：${esc(l.reason)}</p>` : ''}${l.kind === 'tx' || l.kind === 'event' ? `<p class="tl-o">${esc(l.out)}</p>` : ''}</div></li>`).join('')}</ol></section>`;
  }

  function ddxHTML() {
    const avail = C.ddx.filter((d) => !S.ddx.find((x) => x.id === d.id));
    return `<section class="ddx"><h3>鑑別診斷板</h3>
      <p class="tiny">提出假說、隨證據更新可能性。每次變更都要寫下依據。</p>
      ${S.ddx.length ? `<ul class="ddx-l">${S.ddx.map((d, i) => `<li class="dx lik-${LIK.indexOf(d.lik)}">
        <div class="dx-h"><b>${esc(d.name)}</b><span class="tiny muted">${d.notes.length} 次更新</span></div>
        <div class="likrow" role="group" aria-label="可能性">${LIK.map((k) => `<button class="lk ${d.lik === k ? 'on' : ''}" data-act="lik" data-i="${i}" data-v="${k}">${k}</button>`).join('')}</div>
        <p class="tiny dx-n">${esc(d.notes[d.notes.length - 1].note)}</p></li>`).join('')}</ul>` : '<p class="muted small">尚未提出假說。</p>'}
      <div class="ddx-add">
        <label class="lbl" for="ddx-pick">加入假說</label>
        <select id="ddx-pick"><option value="">— 選擇常見鑑別診斷 —</option>${avail.map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}<option value="__custom">自行輸入…</option></select>
        <input id="ddx-custom" type="text" placeholder="自行輸入的診斷名稱" hidden>
        <select id="ddx-lik">${LIK.slice(0, 3).map((k) => `<option>${k}</option>`).join('')}</select>
        <textarea id="ddx-note" rows="2" placeholder="支持此假說的證據或機轉（必填）"></textarea>
        <button class="btn" data-act="ddxAdd">加入鑑別診斷板</button>
      </div></section>`;
  }

  function aiPanelHTML() {
    if (S.mode === 'final') return `<section class="aipanel"><h3>教案導師</h3><p class="tiny muted">期末個人測驗不開放與導師討論。</p></section>`;
    const msgs = S.mentor.map((m) => `<div class="msg ${m.role === 'user' ? 'user' : 'tutor'} ${m.flag ? 'flagged' : ''}"><span>${m.role === 'user' ? '你' : '教案導師'}${m.flag ? ' · 直接要答案（扣分）' : ''}</span><p>${esc(m.text)}</p></div>`).join('');
    return `<section class="aipanel"><h3>教案導師</h3>
      <p class="tiny muted">跟導師討論你的想法。導師會用提問引導你，不會給答案；每則訊息依思考深度（0–3）評分，計入期末評量與學習曲線；直接要答案會被拒絕並扣分。${S.cheat ? `<b class="cheat">已扣分 ${S.cheat} 次</b>` : ''}</p>
      <div class="chat" id="mentorbox">${msgs || `<div class="msg tutor"><span>教案導師</span><p>你好，我是這次的導師。先說說看：根據目前的資料，你覺得最可能的機轉是什麼？你還不確定的地方在哪裡？</p></div>`}${mentorBusy ? '<div class="msg tutor"><span>教案導師</span><p class="muted">思考中…</p></div>' : ''}</div>
      <div class="chat-in"><textarea id="mentor-q" rows="2" maxlength="300" placeholder="例：我有兩個假說，哪些證據可以幫我區分？" ${mentorBusy ? 'disabled' : ''}></textarea><button class="btn" data-act="mentor" ${mentorBusy ? 'disabled' : ''}>送出</button></div>
      ${aiOK() ? '' : '<p class="tiny muted">本站使用教案預設的引導提問。</p>'}
    </section>`;
  }

  /* ───────── 監視器波形 ───────── */
  let rafId = null;
  function drawMonitor() {
    cancelAnimationFrame(rafId);
    const ecg = $('#ecg'), pl = $('#pleth'); if (!ecg || !pl) return;
    const cs = getComputedStyle(document.documentElement);
    const cE = cs.getPropertyValue('--m-hr').trim() || '#3be37a', cP = cs.getPropertyValue('--m-spo2').trim() || '#3cc8f0';
    const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const ex = ecg.getContext('2d'), px = pl.getContext('2d');
    const W = ecg.width, H = ecg.height, PW = pl.width, PH = pl.height;
    const beat = (ph) => { // ph 0..1
      const g = (c, w, a) => a * Math.exp(-Math.pow((ph - c) / w, 2));
      return g(0.12, 0.03, 0.12) - g(0.22, 0.008, 0.12) + g(0.24, 0.012, 1) - g(0.265, 0.01, 0.25) + g(0.45, 0.05, 0.28);
    };
    const pleth = (ph) => 0.85 * Math.exp(-Math.pow((ph - 0.25) / 0.09, 2)) + 0.35 * Math.exp(-Math.pow((ph - 0.5) / 0.1, 2));
    let x = 0, last = performance.now(), phase = 0, pE = null, pP = null;
    ex.clearRect(0, 0, W, H); px.clearRect(0, 0, PW, PH);
    ex.lineWidth = 1.8; px.lineWidth = 1.8; ex.strokeStyle = cE; px.strokeStyle = cP; ex.lineJoin = px.lineJoin = 'round';
    const step = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      const hr = S ? S.P.HR : 80; const amp = S ? clamp((S.P.SpO2 - 70) / 30, 0.2, 1) : 1;
      const speed = 75; const n = Math.max(1, Math.round(speed * dt));
      for (let i = 0; i < n; i++) {
        phase = (phase + hr / 60 / speed) % 1;
        const yE = H * 0.72 - beat(phase) * H * 0.62, yP = PH * 0.88 - pleth((phase + 0.85) % 1) * PH * 0.75 * amp;
        ex.clearRect(x + 1, 0, 10, H); px.clearRect(x + 1, 0, 10, PH);
        if (pE && x > 0) { ex.beginPath(); ex.moveTo(x - 1, pE); ex.lineTo(x, yE); ex.stroke(); px.beginPath(); px.moveTo(x - 1, pP); px.lineTo(x, yP); px.stroke(); }
        pE = yE; pP = yP; x = (x + 1) % W;
      }
      if (!reduce) rafId = requestAnimationFrame(step);
    };
    if (reduce) { for (let i = 0; i < W; i++) { last = 0; step(1000 / 75); } } else rafId = requestAnimationFrame(step);
  }

  /* ───────── 復盤 ───────── */
  function radarSVG(dims, prev) {
    const N = dims.length, R = 110, cx = 160, cy = 150;
    const pt = (i, v) => { const a = -Math.PI / 2 + (i * 2 * Math.PI) / N; return [cx + Math.cos(a) * R * v / 100, cy + Math.sin(a) * R * v / 100]; };
    const poly = (vals) => vals.map((v, i) => pt(i, v).map((n) => n.toFixed(1)).join(',')).join(' ');
    const rings = [25, 50, 75, 100].map((r) => `<polygon points="${poly(Array(N).fill(r))}" class="rd-ring"/>`).join('');
    const spokes = dims.map((_, i) => { const [x, y] = pt(i, 100); return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" class="rd-ring"/>`; }).join('');
    const labels = dims.map(([n, v], i) => { const [x, y] = pt(i, 124); const anc = Math.abs(x - cx) < 8 ? 'middle' : x > cx ? 'start' : 'end'; return `<text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" text-anchor="${anc}" class="rd-lab ${v < 60 ? 'weak' : ''}">${esc(n)} ${v}</text>`; }).join('');
    return `<svg viewBox="-80 0 480 300" class="radar" role="img" aria-label="認知盲點圖譜">${rings}${spokes}
      ${prev && prev.length === N && prev.every((x,i)=>x[0]===dims[i][0]) ? `<polygon points="${poly(prev.map((d) => d[1]))}" class="rd-prev"/>` : ''}
      <polygon points="${poly(dims.map((d) => d[1]))}" class="rd-cur"/>${dims.map(([, v], i) => { const [x, y] = pt(i, v); return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3" class="rd-dot"/>`; }).join('')}${labels}</svg>`;
  }
  const RATE = { good: ['恰當', 'r-good'], neutral: ['可再斟酌', 'r-neu'], harm: ['有害／不建議', 'r-harm'] };
  const ROLE = { primary: '主要診斷', contributor: '共同促成因素', ruleout: '必須考慮並排除', unlikely: '可能性低' };

  function debriefView() {
    const sc = S.score;
    const atts = store.get(ATTEMPTS_KEY, []);
    const prev = atts.length > 1 ? atts[atts.length - 2].radar : null;
    const missedH = C.history.filter((h) => h.key && S.asked[h.id] == null), missedE = C.exam.filter((h) => h.key && S.examined[h.id] == null), missedT = C.tests.filter((h) => h.key && !S.tested[h.id]);
    const missedTx = C.tx.filter((x) => x.essential && !S.txDone.some((d) => d.id === x.id && d.rating === 'good'));
    const weak = sc.radar.filter((d) => d[1] < 60);
    const pct = Math.round((100 * sc.total) / sc.max);
    const cmp = COMPARE[C.unit];
    return `<main class="wrap debrief">
      <section class="db-head">
        <div><p class="eyebrow">復盤 Debriefing · ${esc(C.title)}</p>
        <h1>${S.dead ? '病人進入失代償' : abdominal?'本次評估結束':'病人存活'}，系統評量 ${sc.total} / ${sc.max}</h1>
        <p class="muted">模擬時間 ${fmtT(S.t)} · 醫療資源 NT$${S.cost.toLocaleString()} · 最終生命點數 ${sc.finalLP} · ${profile(S.mode)}</p></div>
        <div class="db-actions"><button class="btn primary" data-act="restart">再挑戰（Re-challenge）</button><button class="btn" data-act="export">匯出紀錄</button><button class="btn ghost" data-act="go" data-v="home">回首頁</button></div>
      </section>

      ${sectionTabs()}
      <div data-screen="1" hidden>${bayes(S)}</div>
      <div data-screen="2" hidden>${trends()}</div>
      <div data-screen="3" hidden>${review()}</div>
      <div data-screen="4" hidden>${comparison()}${labHTML(C.tests,C.tests.reduce((m,t,i)=>S.tested[t.id]?m|(1<<i):m,0))}</div>
      <div data-screen="5" hidden>${replay()}${S.base?comparison()+trends().replace('id="plot"','id="plot2"').replace('id="metric"','id="metric2"'):''}</div>
      <div data-screen="0">
      <section class="scores">
        ${scoreCard('推理深度', sc.reasoning, Math.round(sc.W.r * 100), '鑑別診斷清單與排除邏輯、理由品質')}
        ${scoreCard('資訊整合', sc.info, Math.round(sc.W.i * 100), sc.dialog == null ? '關鍵提問、檢查配置、低價值檢查與提示使用' : `關鍵提問與檢查配置 ${sc.infoBase} ×70%＋導師對話 ${sc.dialog} ×30%`)}
        ${scoreCard(abdominal?'處置與安全':'生存表現', sc.survival, Math.round(sc.W.s * 100), abdominal?'必要處置完成度、選擇與安全':'生命點數與用藥安全')}
        ${S.mode === 'group' ? `<div class="scard teacher"><span>現場報告</span><b>導師評分</b><i>權重 20%</i><p class="tiny">報告表現＋答詢品質</p></div>` : `<div class="scard ${pct >= 60 ? 'pass' : 'fail'}"><span>演練結果</span><b>${pct >= 60 ? '通過' : '未通過'}</b><i>${pct}%</i></div>`}
      </section>

      <section class="db-grid">
        <div class="panel"><h2>認知盲點圖譜</h2>${radarSVG(sc.radar, prev)}
          <p class="tiny muted">${prev ? '虛線為上一次挑戰。' : ''}低於 60 的面向標示為盲點。</p>
          ${weak.length ? `<ul class="weak">${weak.map(([n]) => `<li><b>${esc(n)}</b>：${esc(blindAdvice(n, { missedH, missedE, missedT, missedTx }))}</li>`).join('')}</ul>` : '<p>各面向均達 60 以上，試著用期末模式挑戰時間壓力。</p>'}
        </div>
        <div class="panel"><h2>學習回饋</h2>
          <div id="advisor" class="advisor">${S.advisor ? fmtMD(S.advisor) : (aiOK() ? '<p class="muted">學習回饋會閱讀你每一步寫下的理由，指出推理亮點與盲點，並連回基礎生理。</p>' : '<p class="muted">以下回饋依據本次操作與教案產生。</p>' + localAdvice(sc, missedH, missedT, missedTx))}</div>
          ${aiOK() && !S.advisor ? '<button class="btn primary" data-act="advisor">請 學習回饋總結</button>' : ''}
        </div>
      </section>

      ${S.mentor.some((m) => m.role === 'user') ? `<section class="panel"><h2>與 教案導師的對話：思考深度 ${sc.dialog ?? '—'}</h2>
        <p class="small muted">每則訊息依思考深度評 0–3 分：0 沒有實質內容或索取答案、1 只描述或發問、2 提出假說並引用證據、3 整合證據與機轉並提出驗證方法。${aiOK() ? '' : '（AI 未開啟時改以文字推理品質估算）'}</p>
        <div class="tbl"><table><thead><tr><th>時間</th><th>你的訊息</th><th>深度</th><th>說明</th></tr></thead><tbody>${S.mentor.filter((m) => m.role === 'user').map((m) => `<tr><td class="mono">${fmtT(m.t)}</td><td>${esc(m.text)}</td><td>${m.flag ? '<span class="rate r-harm">要答案 −</span>' : typeof m.depth === 'number' ? `<span class="rate ${m.depth >= 2 ? 'r-good' : 'r-neu'}">${m.depth} / 3</span>` : `<span class="rate r-neu">約 ${Math.round(reasonQuality(m.text) * 3)} / 3</span>`}</td><td>${esc(m.flag ? '直接索取答案，未呈現自己的推理。' : m.depthWhy || '')}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
      <section class="panel"><h2>病生理機轉</h2><p class="mech">${esc(C.teach.mechanism)}</p>
        <h3>學習重點</h3><ul>${C.teach.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></section>

      <section class="panel"><h2>鑑別診斷解析</h2>
        <p class="small">你提交的主要診斷：${S.final.dx.length ? S.final.dx.map((id) => esc((S.ddx.find((d) => d.id === id) || {}).name || id)).join('、') : '—'}</p>
        <div class="tbl"><table><thead><tr><th>診斷</th><th>教案定位</th><th>你的最終判斷</th><th>依據</th></tr></thead><tbody>
        ${C.ddx.map((d) => { const b = S.ddx.find((x) => x.id === d.id); return `<tr><td>${esc(d.name)}</td><td><span class="role role-${d.role}">${ROLE[d.role]}</span></td><td>${b ? esc(b.lik) : '<span class="muted">未列入</span>'}</td><td>${esc(d.why)}</td></tr>`; }).join('')}
        </tbody></table></div></section>

      <section class="panel"><h2>決策歷程回顧</h2><div class="tbl"><table class="steps"><thead><tr><th>時間</th><th>行動</th><th>你的理由</th><th>評價與說明</th></tr></thead><tbody>
        ${S.log.filter((l) => l.kind !== 'event' && l.kind !== 'hint').map((l) => `<tr><td class="mono">${fmtT(l.t)}</td><td><b>${esc(l.label)}</b><br>${esc(l.items.join('、'))}</td><td>${esc(l.reason || '')}${l.consensus ? '<br><span class="tiny muted">（小組共識）</span>' : ''}</td><td>${l.rating ? `<span class="rate ${RATE[l.rating][1]}">${RATE[l.rating][0]}</span> ${esc(l.fb || '')}` : stepNote(l)}</td></tr>`).join('')}
        ${S.evRes.map((e) => `<tr><td class="mono">${fmtT(e.t)}</td><td><b>事件卡</b><br>${esc(e.title)}：${esc(e.choice)}</td><td>${esc(e.reason)}</td><td><span class="rate ${e.ok ? 'r-good' : 'r-harm'}">${e.ok ? '恰當' : '不恰當'}</span> ${esc(e.fb)}</td></tr>`).join('')}
      </tbody></table></div>
      ${missedH.length + missedE.length + missedT.length + missedTx.length ? `<h3>遺漏的關鍵步驟</h3><ul class="missed">
        ${missedH.map((h) => `<li>問診：${esc(h.q)}</li>`).join('')}${missedE.map((h) => `<li>理學檢查：${esc(h.name)}</li>`).join('')}${missedT.map((h) => `<li>檢查：${esc(h.name)}</li>`).join('')}${missedTx.map((h) => `<li>處置：${esc(h.name)}</li>`).join('')}</ul>` : ''}
      ${S.cheat ? `<p class="small">向 教案導師直接要答案 ${S.cheat} 次（每次扣 8 分）。</p>` : ''}${sc.lowT.length ? `<p class="small">低價值檢查：${sc.lowT.map((t) => esc(t.name)).join('、')}（每項扣 8 分）</p>` : ''}
      </section>

      ${cmp ? `<section class="panel"><h2>異病同徵：同樣的${esc(UNIT.symptom.split('：')[0])}，另一組（CKD）會怎樣？</h2>
        <p class="small muted">課堂跨組報告時，用這張表比較兩種慢性病背景下的機轉與決策差異。</p>
        <div class="tbl"><table><thead><tr><th></th><th>HCC 組（本案）</th><th>CKD 組</th></tr></thead><tbody>${cmp.rows.map((r) => `<tr><th>${esc(r[0])}</th><td>${esc(r[1])}</td><td>${esc(r[2])}</td></tr>`).join('')}</tbody></table></div></section>` : ''}

      ${abdominal?'':`<section class="panel"><h2>延伸學習資源</h2><ol class="refs">${C.teach.refs.map((r) => `<li>${esc(r)}</li>`).join('')}</ol></section>`}
    </div></main>`;
  }
  function scoreCard(name, v, w, d) { return `<div class="scard"><span>${esc(name)}</span><b class="mono">${v}</b><i>權重 ${w}%</i><div class="sbar"><em style="width:${v}%"></em></div><p class="tiny">${esc(d)}</p></div>`; }
  function stepNote(l) {
    if (l.kind === 'tests') { const lows = l.ids.map((id) => C.tests.find((t) => t.id === id)).filter((t) => t.low); const keys = l.ids.map((id) => C.tests.find((t) => t.id === id)).filter((t) => t.key); return (keys.length ? `<span class="rate r-good">關鍵</span> ${esc(keys.map((t) => t.name).join('、'))} ` : '') + (lows.length ? `<span class="rate r-neu">低價值</span> ${esc(lows.map((t) => t.name).join('、'))}` : ''); }
    const list = l.kind === 'history' ? C.history : C.exam; const k = l.ids.map((id) => list.find((x) => x.id === id)).filter((x) => x && x.key);
    return k.length ? `<span class="rate r-good">含關鍵項目</span> ${k.length}/${l.ids.length}` : '<span class="muted tiny">非關鍵項目</span>';
  }
  function blindAdvice(n, m) {
    if(abdominal)return ({'病史蒐集':m.missedH.map(x=>x.q).join('、'),'理學檢查':m.missedE.map(x=>x.name).join('、'),'檢查配置':m.missedT.map(x=>x.name).join('、'),'處置決策':m.missedTx.map(x=>x.name).join('、'),'事件應變':'如何向病人交代不確定性及追蹤？','推理表述':'說明支持和反對各假說的發現。','導師對話':'寫出你仍未釐清的疑問。'})[n]||C.teach.points[0];
    const map = {
      '病史蒐集': '遺漏：' + (m.missedH.map((h) => h.q).join('；') || '—') + '。用「姿勢與症狀的關係」可直接區分通氣受限與 HPS。',
      '理學檢查': '遺漏：' + (m.missedE.map((h) => h.name).join('、') || '—') + '。叩診濁音＋呼吸音減弱是單側積液的床邊證據。',
      '檢查配置': '遺漏：' + (m.missedT.map((h) => h.name).join('、') || '—') + '。先做能改變處置的檢查，影像導引再穿刺。',
      '鑑別診斷': '必須「列入並排除」HPS、肺轉移、肺炎/膿胸；主要診斷要能被胸水性質與抽水後反應支持。',
      '處置決策': '遺漏或未恰當執行：' + (m.missedTx.map((x) => x.name).join('、') || '—') + '。病因治療（移除積液）與長期負鈉平衡缺一不可。',
      '藥物與跨器官安全': '回想利尿劑對腎臟與血鈉、穿刺未補白蛋白的循環後果、胸管在肝性胸水的禁忌。',
      '推理表述': '理由請寫出「假說 → 預期發現 → 會如何改變決策」，並使用機轉詞彙（如 V/Q、漏出液、門脈高壓）。',
      '事件應變': '事件卡考的是長期計畫：液體從哪裡來？如何降低門脈壓？',
      '導師對話': '和導師討論時，先講出你的假說、支持與反對的證據，再問自己「怎麼驗證」；不要只丟問題或要答案。'
    };
    return map[n] || '';
  }
  function localAdvice(sc, mh, mt, mx) {
    if(abdominal)return '<p>'+esc(C.teach.mechanism)+'</p><p>回顧重點：'+esc([...mh.map(x=>x.q),...mt.map(x=>x.name),...mx.map(x=>x.name)].join('、')||C.teach.points[1])+'</p>';
    const out = [];
    out.push(`<p><b>整體</b>：推理深度 ${sc.reasoning}、資訊整合 ${sc.info}、生存表現 ${sc.survival}。</p>`);
    if (sc.pHit < 1) out.push('<p><b>診斷</b>：主要診斷未完全命中。回到「單側叩診濁音＋漏出液＋抽水後血氧改善」這組證據。</p>');
    if (sc.wrong) out.push('<p><b>概念導正</b>：你把應排除的診斷當成主要診斷。HPS 的低血氧在坐起時惡化（orthodeoxia），本案恰好相反。</p>');
    if (mx.length) out.push(`<p><b>處置</b>：${esc(mx.map((x) => x.name).join('、'))} 未恰當完成。</p>`);
    if (sc.rq < 0.6) out.push('<p><b>表述</b>：理由多為描述動作，較少說明預期結果與機轉。</p>');
    out.push('<p><b>延伸</b>：複習 Starling 力、V/Q 不配與分流的差異，以及門脈高壓的腹水生成機轉。</p>');
    return out.join('');
  }
  function fmtMD(t) {
    return esc(t).split(/\n{2,}/).map((blk) => {
      const lines = blk.split('\n');
      if (lines.every((l) => /^\s*[-*•]\s+/.test(l))) return '<ul>' + lines.map((l) => '<li>' + l.replace(/^\s*[-*•]\s+/, '') + '</li>').join('') + '</ul>';
      return '<p>' + lines.join('<br>') + '</p>';
    }).join('').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/^#+\s*/gm, '').replace(/<p>#+\s*/g, '<p>');
  }

  /* ───────── 學習成長 ───────── */
  function growthView() {
    const atts = store.get(ATTEMPTS_KEY, []);
    if (!atts.length) return `<main class="wrap"><section class="panel"><h1>學習成長曲線</h1><p>完成一次挑戰後，這裡會顯示每次的分數與認知盲點變化。紀錄只存在這個瀏覽器中。</p><button class="btn primary" data-act="go" data-v="home">去接診</button></section></main>`;
    const W = 640, H = 220, pad = 36;
    const xs = (i) => pad + (atts.length === 1 ? (W - 2 * pad) / 2 : (i * (W - 2 * pad)) / (atts.length - 1));
    const ys = (v) => H - pad - (v / 100) * (H - 2 * pad);
    const series = (fn, cls) => `<polyline class="${cls}" points="${atts.map((a, i) => `${xs(i).toFixed(1)},${ys(fn(a)).toFixed(1)}`).join(' ')}"/>` + atts.map((a, i) => `<circle class="${cls}-d" cx="${xs(i).toFixed(1)}" cy="${ys(fn(a)).toFixed(1)}" r="3.5"/>`).join('');
    const grid = [0, 50, 60, 100].map((v) => `<line x1="${pad}" x2="${W - pad}" y1="${ys(v)}" y2="${ys(v)}" class="g-line ${v === 60 ? 'pass' : ''}"/><text x="${pad - 6}" y="${ys(v) + 4}" text-anchor="end" class="g-t">${v}</text>`).join('');
    const last = atts[atts.length - 1];
    return `<main class="wrap growth">${switcher()}<section class="panel"><h1>學習成長曲線</h1>${!paused&&store.get(PROG_KEY+'-last',null)?'<button class="btn primary" data-act="lastReport">查看最近一次結案報告</button>':''}<p class="small muted">${esc(C.title)} · 共 ${atts.length} 次挑戰（紀錄只存在這個瀏覽器）。</p>
      <div class="chartwrap"><svg viewBox="0 0 ${W} ${H}" class="gchart" role="img" aria-label="分數趨勢">${grid}${series((a) => Math.round((100 * a.total) / a.max), 's-tot')}${series((a) => a.reasoning, 's-rea')}${series((a) => a.info, 's-inf')}${atts.some((a) => a.dialog != null) ? series((a) => (a.dialog == null ? 0 : a.dialog), 's-dlg') : ''}
      ${atts.map((a, i) => `<text x="${xs(i)}" y="${H - 10}" text-anchor="middle" class="g-t">#${i + 1}</text>`).join('')}</svg></div>
      <p class="legend"><span class="lg tot"></span>總分（%）<span class="lg rea"></span>推理深度<span class="lg inf"></span>資訊整合<span class="lg dlg"></span>導師對話 <span class="muted tiny">虛線＝60 分通過線</span></p></section>
      <section class="db-grid"><div class="panel"><h2>最新認知盲點圖譜</h2>${radarSVG(last.radar, atts.length > 1 ? atts[atts.length - 2].radar : null)}</div>
      <div class="panel"><h2>挑戰紀錄</h2><div class="tbl"><table><thead><tr><th>#</th><th>日期</th><th>模式</th><th>總分</th><th>導師對話</th><th>存活</th></tr></thead><tbody>${atts.map((a, i) => `<tr><td>${i + 1}</td><td class="mono">${esc(new Date(a.date).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }))}</td><td>${profile(a.mode)}</td><td class="mono">${a.total}/${a.max}</td><td class="mono">${a.dialog == null ? '—' : a.dialog}</td><td>${a.dead ? '失代償' : '存活'}</td></tr>`).join('')}</tbody></table></div>
      ${modal && modal.kind === 'clear' ? '' : '<button class="btn ghost" data-act="clearOpen">清除紀錄</button>'}</div></section></main>`;
  }

  /* ───────── 教師檢視 ───────── */
  function teacherView() {
    if (!teacherOpen) return `<main class="wrap"><section class="panel"><h1>教師檢視（教案腳本）</h1><p>此頁顯示完整解答、處置評等與事件卡，供教師以 Human-in-the-loop 審閱與修訂。學生演練前請勿開啟。</p><button class="btn primary" data-act="teacherOpen">我是教師，顯示教案腳本</button></section></main>`;
    const P = C.P;
    return `<main class="wrap teacher">
      <section class="panel"><h1>教案腳本：${esc(C.title)}</h1><p class="small">修訂方式：編輯 <code>cases.js</code> 中對應欄位（病史、理學、檢查結果、鑑別診斷定位、處置評等與回饋、事件卡），網頁會即時採用。</p>
      <p class="small mono">初始：HR ${P.HR}、SV ${P.SV}、SVR ${P.SVR}、CVP ${P.CVP}、RR ${P.RR}、SpO₂ ${P.SpO2}；惡化速度（每 10 分）：${esc(Object.entries(C.drift).map(([k, v]) => k + ' ' + v).join('、'))}；穩定目標：${esc(C.stableText)}</p></section>
      ${tTable('問診腳本（學生自由提問，依關鍵字對應到以下項目；問題本身只作為提示卡）', ['類別', '問題', '病人回答', '引導卡牌', '關鍵字', '關鍵'], C.history.map((h) => [h.cat, h.q, h.a, h.guide || '', (h.kw || []).join('、'), h.key ? '★' : '']))}
      ${tTable('理學檢查（學生自由輸入，依關鍵字對應）', ['項目', '發現', '引導卡牌', '關鍵字', '關鍵'], C.exam.map((h) => [h.name, h.r, h.guide || '', (h.kw || []).join('、'), h.key ? '★' : '']))}
      ${tTable('檢查', ['項目', '費用/時間', '結果（初始狀態）', '定位'], C.tests.map((t) => [t.name, `NT$${t.cost} / ${t.min} 分`, typeof t.r === 'function' ? t.r(newState()) : t.r, t.key ? '★ 關鍵' : t.low ? '低價值' : '']))}
      ${tTable('鑑別診斷', ['診斷', '定位', '依據'], C.ddx.map((d) => [d.name, ROLE[d.role], d.why]))}
      ${tTable('處置', ['處置', '評等', '回饋'], C.tx.map((x) => [x.name + (x.essential ? '（必要）' : ''), RATE[x.rating][0] + (x.run ? '＊依情境調整' : ''), x.fb]))}
      <section class="panel"><h2>臨床動態事件卡</h2>${C.events.map((e) => `<div class="tev"><h3>${esc(e.title)}</h3><p>${esc(e.body)}</p><ul>${e.choices.map((c) => `<li><span class="rate ${c.ok ? 'r-good' : 'r-harm'}">${c.ok ? '正確' : '錯誤'}</span> ${esc(c.t)}：${esc(c.fb)}</li>`).join('')}</ul></div>`).join('')}</section>
      <section class="panel"><h2>導師提示（無 AI 時依序提供）</h2><ol>${C.hints.map((h) => `<li>${esc(h)}</li>`).join('')}</ol></section>
    </main>`;
  }
  const tTable = (title, head, rows) => `<section class="panel"><h2>${esc(title)}</h2><div class="tbl"><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></section>`;

  /* ───────── 對話框 ───────── */
  function modalView() {
    if (!modal) return '';
    let inner = '';
    if (modal.kind === 'event') {
      const ev = modal.ev;
      inner = `<div class="evcard"><p class="eyebrow">臨床動態事件卡 · ${fmtT(S.t)}</p><h2>${esc(ev.title)}</h2><p>${esc(ev.body)}</p>
        ${modal.done ? `<div class="evfb ${modal.ok ? 'ok' : 'bad'}"><b>${modal.ok ? '恰當的決策' : '再想想'}</b><p>${esc(modal.fb)}</p></div><button class="btn primary" data-act="evClose">繼續</button>` : `
        <fieldset class="evch"><legend>你的決策</legend>${ev.choices.map((c, i) => `<label class="evopt"><input type="radio" name="evc" value="${i}" data-act="evPick" ${modal.choice === i ? 'checked' : ''}> ${esc(c.t)}</label>`).join('')}</fieldset>
        <label class="lbl" for="ev-reason">理由（必填，至少 ${MIN_REASON} 字）</label><textarea id="ev-reason" rows="3"></textarea>
        <button class="btn primary" data-act="evSubmit">送出決策</button>`}</div>`;
    } else if (modal.kind === 'submit') {
      let cand=S.ddx.filter(d=>d.lik!=='排除');
      if(!cand.length && (S.dead||S.mode==='final'))cand=C.ddx.map(d=>({...d,lik:'尚未評估'}));
      inner = `<div><h2>提交診斷與處置計畫</h2>
        ${cand.length ? `<fieldset class="evch"><legend>主要診斷（可多選）</legend>${cand.map((d) => `<label class="evopt"><input type="checkbox" class="fdx" value="${esc(d.id)}"> ${esc(d.name)}（${esc(d.lik)}）</label>`).join('')}</fieldset>` : '<p class="warnline">鑑別診斷板上還沒有未排除的假說，請先加入。</p>'}
        <label class="lbl" for="f-sum">推理摘要（必填，至少 30 字）：整合病史、理學、檢查與機轉，說明為何是這個診斷、為何排除其他診斷</label>
        <textarea id="f-sum" rows="5"></textarea>
        <label class="lbl" for="f-plan">後續處置計畫（選填）</label><textarea id="f-plan" rows="2"></textarea>
        <div class="row-end"><button class="btn ghost" data-act="closeModal">再想想</button><button class="btn primary" data-act="submitFinal" ${cand.length ? '' : 'disabled'}>提交並復盤</button></div></div>`;
    } else if (modal.kind === 'quit') {
      inner = `<h2>離開演練？</h2><p>選「暫停」會保留目前進度，之後可從首頁繼續（關掉網頁也會保留）。</p><div class="row-end"><button class="btn ghost" data-act="closeModal">繼續演練</button><button class="btn" data-act="quit">放棄這次演練</button><button class="btn primary" data-act="pause">暫停，稍後繼續</button></div>`;
    } else if (modal.kind === 'dead') {
      inner = `<div class="evcard dead"><p class="eyebrow">生命點數降至 20 或以下</p><h2>病人進入失代償</h2><p>模擬病人已達本教案的失代償閾值。請提交你目前的診斷思路，進入復盤，找出哪一步讓病人失去代償。</p><button class="btn primary" data-act="submitOpen">提交並復盤</button></div>`;
    } else if (modal.kind === 'clear') {
      inner = `<h2>清除所有挑戰紀錄？</h2><p>這會刪除此瀏覽器中的成長曲線資料，無法復原。</p><div class="row-end"><button class="btn ghost" data-act="closeModal">取消</button><button class="btn" data-act="clear">清除</button></div>`;
    } else if (modal.kind === 'export') {
      inner = `<h2>匯出紀錄</h2><p class="small">複製以下內容交給導師，或貼到學習歷程中。</p><textarea id="exp-text" rows="12" readonly>${esc(modal.text)}</textarea><div class="row-end"><button class="btn" data-act="copyExp">複製</button><button class="btn primary" data-act="closeModal">完成</button></div>`;
    }
    return `<div class="scrim" role="dialog" aria-modal="true"><div class="modal">${inner}</div></div>`;
  }
  function openDead() { if (!modal) modal = { kind: 'dead' }; }

  /* ───────── AI 呼叫 ───────── */
  function caseScript() {
    return `病人：${C.patient.name}，${C.patient.age} 歲${C.patient.sex}。背景：${C.patient.bg} 主訴：${C.triage}\n腳本問答（只能依此回答）：\n` + C.history.map((h) => `[${h.id}] 問：${h.q}｜答：${h.a}`).join('\n');
  }
  function stateSummary() {
    derive(S);
    return `模擬時間 ${fmtT(S.t)}；生命徵象 HR ${f0(S.P.HR)}、BP ${f0(S.D.SBP)}/${f0(S.D.DBP)}、RR ${f0(S.P.RR)}、SpO2 ${f0(S.P.SpO2)}；生命點數 ${lifePoints(S)}。
已問：${C.history.filter((h) => S.asked[h.id] != null).map((h) => h.q).join('；') || '無'}
已做理學：${C.exam.filter((h) => S.examined[h.id] != null).map((h) => h.name).join('、') || '無'}
已做檢查：${C.tests.filter((h) => S.tested[h.id]).map((h) => h.name).join('、') || '無'}
已做處置：${S.txDone.map((d) => C.tx.find((x) => x.id === d.id).name).join('、') || '無'}
鑑別診斷板：${S.ddx.map((d) => `${d.name}(${d.lik})`).join('、') || '空'}
學生理由（最近）：${S.log.filter((l) => l.reason).slice(-5).map((l) => l.reason).join(' / ') || '無'}`;
  }
  // 附加醫囑／送檢：比對學生寫的要求（附加欄位全文；理由欄只在出現「順便、同時、送檢」等字眼時才看）
  const ADDON_INTENT = /(順便|同時|一起|另外|送檢|送驗|加驗|加做|也要|順道|順帶|送去|驗一下|查一下|檢查是不是|看是不是|確認是不是)/;
  function addonLocal(ids, text) {
    const n = String(text || '').toLowerCase().replace(/[\s，。？?！!、'’]/g, '');
    if (!n) return [];
    return (C.addons || []).filter((a) => a.kw.some((k) => n.includes(k.toLowerCase().replace(/\s/g, '')))).map((a) => ({ a, ok: a.on.some((x) => ids.includes(x)) }));
  }
  async function resolveAddons(ids, addonText, reason) {
    const src = (addonText || '') + (ADDON_INTENT.test(reason || '') ? ' ' + reason : '');
    if (!src.trim() || !(C.addons || []).length) return null;
    const avail = C.addons.filter((a) => a.on.some((x) => ids.includes(x)));
    let picked = null, other = '';
    if (aiOK() && avail.length) {
      const prompt = `醫學教育模擬：學生在執行「${ids.map((id) => (C.tests.find((x) => x.id === id) || C.tx.find((x) => x.id === id) || {}).name).join('、')}」時，同時寫了附加醫囑或送檢要求。
請判斷學生要求了下列哪些項目（只能從清單選 id）：
${avail.map((a) => `${a.id}：${a.label}`).join('\n')}
學生寫的：「${src.slice(0, 300)}」
若學生要求的東西不在清單內（例如此檢體不適合做的檢驗），在 other 用一句繁體中文說明為什麼沒有結果或為什麼不適合，不可編造任何數值；都在清單內就給空字串。
只回覆一個 JSON：{"matched":["id"],"other":"說明或空字串"}`;
      try {
        const r = await sample.json(prompt, { modelTier: 'quick', cache: false });
        if (r && Array.isArray(r.matched)) { picked = r.matched.map(String).map((id) => avail.find((a) => a.id === id)).filter(Boolean); other = typeof r.other === 'string' ? r.other.slice(0, 200) : ''; }
      } catch (e) { const m = aiErr(e); if (m) toastMsg = m; }
    }
    const loc = addonLocal(ids, src);
    if (!picked) picked = loc.filter((x) => x.ok).map((x) => x.a);
    const seen = new Set(); picked = picked.filter((a) => (seen.has(a.id) ? false : (seen.add(a.id), true)));
    const res = picked.map((a) => ({ id: a.id, label: a.label, cost: a.cost || 0, r: typeof a.r === 'function' ? a.r(S) : a.r }));
    let note = other;
    if (!res.length && !note) note = loc.length && !avail.length ? C.addonNoSample : (addonText ? C.addonNone : '');
    if (!res.length && !note) return null;
    return { res, note };
  }
  async function askQuestion(q, reason, consensus) {
    asking = true; render();
    let a = null, ids = [];
    if (aiOK()) {
      const prompt = `你在醫學教育模擬中扮演一位病人（不是醫師）。以台灣口語繁體中文，用 1–2 句回答學生的問題。
規則：只能使用下列腳本中的事實；若腳本沒有提到，就以病人身分說「我不太清楚」或給不影響診斷的模糊回答，絕不編造症狀、數值或檢查結果；不得說出診斷名稱、醫學術語或治療建議。若學生一次問了好幾件事，只回答第一件。
${caseScript()}
先前對話：${S.qa.slice(-4).map((m) => '學生：' + m.q + ' / 病人：' + m.a).join(' | ') || '無'}
學生的新問題：「${q}」
只回覆一個 JSON：{"reply":"病人的回答","matched":["此問題對應的腳本問答 id，最多 1 個，沒有就空陣列"]}`;
      try {
        const r = await sample.json(prompt, { modelTier: 'quick', cache: false });
        if (r && typeof r.reply === 'string') { a = r.reply.slice(0, 300); ids = (Array.isArray(r.matched) ? r.matched.map(String) : []).filter((id) => C.history.find((h) => h.id === id)).slice(0, 1); }
      } catch (e) { const m = aiErr(e); if (m) toastMsg = m; }
    }
    if (a == null) { const m = localMatch(q); if (m) { a = m.a; ids = [m.id]; } else a = '嗯……這個我不太清楚耶。醫生，你可以問得具體一點嗎？'; }
    asking = false;
    runAction('history', ids, reason, consensus, { q, a });
    render();
    const cv = $('#conv'); if (cv) cv.scrollTop = cv.scrollHeight;
    const g = document.querySelector('.guide'); if (g) g.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  const ANSWER_RE = /(答案|解答|正解|診斷是(什麼|啥|甚麼)|是什麼病|得了什麼|直接(告訴|講|說|給)|該(做|給|用)什麼(處置|治療|檢查|藥)|告訴我.{0,8}(診斷|處置|治療|怎麼做)|下一步(要|該)做什麼|幫我(診斷|決定)|(這樣|答案|診斷|處置).{0,4}(對不對|對嗎|正確嗎|是對的嗎))/;
  async function mentorSend(text) {
    const turn = { role: 'user', text, t: S.t };
    S.mentor.push(turn); S.hints++;
    if (ANSWER_RE.test(text)) {
      turn.flag = true; S.cheat++;
      S.mentor.push({ role: 'tutor', text: '這個問題我不會直接回答。臨床推理的重點是你自己的判斷過程：先說說你目前最懷疑什麼、有哪些證據支持，還缺哪個證據？', t: S.t });
      logPush({ kind: 'hint', label: '教案導師', items: ['直接要求答案（扣分）'], ids: [] });
      toast('直接要求答案：資訊整合 −8 分。'); return;
    }
    if (!aiOK()) {
      const used = S.mentor.filter((m) => m.role === 'tutor' && m.fixed).length;
      S.mentor.push({ role: 'tutor', fixed: true, text: C.hints[Math.min(used, C.hints.length - 1)], t: S.t });
      render(); return;
    }
    mentorBusy = true; render();
    const convo = S.mentor.slice(-10).map((m) => (m.role === 'user' ? '學生：' : '導師：') + m.text).join('\n');
    const prompt = `你是醫學院臨床推理課程的 教案導師，正在和一位尚未進入臨床的大三醫學生（或小組）討論一個虛擬病人。用繁體中文回覆，口吻像耐心的臨床老師，最多 120 字。
教學原則：
- 用蘇格拉底式提問引導：請學生說出假說、證據與機轉，指出推理中的跳躍或盲點，把臨床發現連回基礎生理學。
- 學生說錯生理概念時，可以直接糾正「概念」（例如 V/Q 不配與分流的差別），但不能把概念套到本案替他下結論。
- 絕對不可說出本案的診斷、不可告訴學生該做哪一項檢查或處置、不可確認或否定他的最終診斷是否正確。
- 若學生的訊息是在直接索取答案（例如問診斷是什麼、該做什麼處置、叫你直接告訴他、要你確認他的答案對不對），把 answerSeeking 設為 true，回覆時拒絕並把問題丟回給他。
教案解答（僅供你判斷學生的盲點，絕不可洩漏）：主要診斷 ${C.ddx.filter((d) => d.role === 'primary').map((d) => d.name).join('、')}；需排除 ${C.ddx.filter((d) => d.role === 'ruleout').map((d) => d.name).join('、')}；關鍵處置 ${C.tx.filter((x) => x.essential).map((x) => x.name).join('、')}。
學生目前進度：
${stateSummary()}
對話紀錄：
${convo}
另外，評估學生「最後一則訊息」的思考深度 depth（整數 0–3）：0＝沒有實質內容或只是索取答案；1＝只描述現象或發問，沒有自己的假說；2＝提出假說並引用證據；3＝整合多項證據與生理機轉，並主動提出如何驗證或排除。
只回覆一個 JSON：{"reply":"導師的回覆","answerSeeking":true 或 false,"depth":0 到 3 的整數,"depthWhy":"一句話說明評分理由"}`;
    try {
      const r = await sample.json(prompt, { cache: false });
      const reply = r && typeof r.reply === 'string' ? r.reply.slice(0, 400) : '你可以再多說一點你的想法嗎？';
      if (r && r.answerSeeking === true) { turn.flag = true; S.cheat++; logPush({ kind: 'hint', label: '教案導師', items: ['直接要求答案（扣分）'], ids: [] }); toastMsg = '直接要求答案：資訊整合 −8 分。'; }
      if (r && Number.isFinite(Number(r.depth))) { turn.depth = clamp(Math.round(Number(r.depth)), 0, 3); turn.depthWhy = typeof r.depthWhy === 'string' ? r.depthWhy.slice(0, 120) : ''; }
      if (turn.flag) turn.depth = 0;
      S.mentor.push({ role: 'tutor', text: reply, t: S.t });
    } catch (e) {
      const m = aiErr(e);
      const used = S.mentor.filter((x) => x.role === 'tutor' && x.fixed).length;
      S.mentor.push({ role: 'tutor', fixed: true, text: (m ? m + ' ' : '') + C.hints[Math.min(used, C.hints.length - 1)], t: S.t });
    }
    mentorBusy = false; render();
    if (toastMsg) setTimeout(() => { toastMsg = ''; render(); }, 2600);
  }
  async function askAdvisor() {
    const box = $('#advisor'); if (box) box.innerHTML = '<p class="muted">學習顧問正在閱讀你的決策歷程…</p>';
    const sc = S.score;
    const log = S.log.map((l) => `${fmtT(l.t)} ${l.label}｜${l.items.join('、')}｜理由：${l.reason || '—'}${l.rating ? '｜教案評等：' + RATE[l.rating][0] : ''}`).join('\n');
    const prompt = `你是醫學院臨床推理課程的 學習回饋。學生剛完成虛擬病人演練，請用繁體中文寫出復盤回饋（約 350–500 字），以學生能直接採取行動為目標。
格式：用以下五個段落標題（以 **粗體** 標示）：**整體表現**、**推理亮點**、**認知盲點**（連回基礎生理學機轉）、**觀念導正**（若有錯誤概念）、**下一次挑戰建議**。條列時用「- 」開頭。
評估重點：學生是否寫出「假說→預期發現→決策改變」的邏輯；是否區分物理性通氣受限與肺泡換氣障礙；是否注意跨器官副作用。只依據下列資料，不要杜撰學生沒做的事。
教案：${C.title}。主要診斷 ${C.ddx.filter((d) => d.role === 'primary').map((d) => d.name).join('、')}。機轉：${C.teach.mechanism}
分數：推理深度 ${sc.reasoning}、資訊整合 ${sc.info}（其中與導師對話的思考深度 ${sc.dialog ?? '未使用'}）、生存表現 ${sc.survival}、生命點數 ${sc.finalLP}${S.dead ? '（失代償）' : ''}。
學生最終診斷：${S.final.dx.map((id) => (S.ddx.find((d) => d.id === id) || {}).name).join('、')}；推理摘要：${S.final.summary}
鑑別診斷板：${S.ddx.map((d) => `${d.name}(${d.lik})：${d.notes.map((n) => n.note).join(' / ')}`).join('；')}
事件卡：${S.evRes.map((e) => `${e.title}→${e.choice}（${e.ok ? '恰當' : '不恰當'}）理由：${e.reason}`).join('；') || '無'}
與 教案導師的討論（直接要答案 ${S.cheat} 次）：${S.mentor.filter((m) => m.role === 'user').map((m) => m.text).join(' / ') || '無'}
決策歷程：\n${log}`;
    try {
      await sample(prompt, { onText: ({ text }) => { const b = $('#advisor'); if (b) b.innerHTML = fmtMD(text); } }).then((r) => { S.advisor = r.text; });
      render();
    } catch (e) { const m = aiErr(e); const b = $('#advisor'); if (b) b.innerHTML = `<p class="muted">${esc(m)}</p>` + localAdvice(sc, [], [], []); }
  }

  /* ───────── 匯出 ───────── */
  function exportText() {
    const sc = S.score;
    return [`超標準病人 Pro Max｜${C.title}`, `日期：${new Date().toLocaleString('zh-TW')}　模式：${profile(S.mode)}`,
      `結果：${S.dead ? '失代償' : '存活'}　系統評量 ${sc.total}/${sc.max}（推理深度 ${sc.reasoning}、資訊整合 ${sc.info}${sc.dialog == null ? '' : `〔含導師對話 ${sc.dialog}〕`}、生存表現 ${sc.survival}）`,
      `認知盲點：${sc.radar.map((d) => d.join(' ')).join('、')}`, '',
      `主要診斷：${S.final.dx.map((id) => (S.ddx.find((d) => d.id === id) || {}).name).join('、')}`, `推理摘要：${S.final.summary}`, S.final.plan ? `處置計畫：${S.final.plan}` : '', '',
      '── 決策歷程 ──', ...S.log.map((l) => `${fmtT(l.t)}　${l.label}：${l.items.join('、')}${l.reason ? `\n　　理由：${l.reason}` : ''}${l.rating ? `\n　　評價：${RATE[l.rating][0]}｜${l.fb}` : ''}`),
      '', '── 事件卡 ──', ...S.evRes.map((e) => `${e.title}：${e.choice}（${e.ok ? '恰當' : '不恰當'}）\n　　理由：${e.reason}`),
      '', `── 與 教案導師的討論（思考深度 ${sc.dialog ?? '—'}）──`, ...S.mentor.map((m) => `${m.role === 'user' ? '學生' : '導師'}${m.flag ? '（直接要答案，扣分）' : m.role === 'user' && typeof m.depth === 'number' ? `（深度 ${m.depth}/3）` : ''}：${m.text}`),
      '', '── 鑑別診斷板 ──', ...S.ddx.map((d) => `${d.name}（${d.lik}）：${d.notes.map((n) => n.note).join(' → ')}`),
      S.advisor ? '\n── 學習回饋 ──\n' + S.advisor : ''].filter((x) => x !== null).join('\n');
  }

  /* ───────── 事件處理 ───────── */
  function startCase() {
    S = newState(); paused = null; tab = 'history'; sel = { history: new Set(), exam: new Set(), tests: new Set(), tx: null }; modal = null; eventQueue = [];
    view = 'case'; render(); window.scrollTo(0, 0);
    startTimer();
  }
  function startTimer() {
    clearInterval(finalTimer);
    if (S && S.mode === 'final' && !S.final) finalTimer = setInterval(() => {
      if (view !== 'case') { clearInterval(finalTimer); return; }
      const remain = 30 * 60 - (Date.now() - S.startReal) / 1000; const el = $('#countdown');
      if (el) el.textContent = `剩餘 ${Math.floor(Math.max(0, remain) / 60)}:${String(Math.floor(Math.max(0, remain) % 60)).padStart(2, '0')}`;
      if (remain <= 0) { clearInterval(finalTimer); modal = { kind: 'submit' }; toast('時間到，請提交診斷與計畫。'); }
    }, 1000);
  }
  function finish(dx, summary, plan) {
    for(const id of dx)if(!S.ddx.some(d=>d.id===id)){const d=C.ddx.find(d=>d.id===id);if(d)S.ddx.push({id,name:d.name,lik:'高',notes:[{t:S.t,lik:'高',note:summary}]})}
    S.final = { dx, summary, plan };
    S.score = score(S);
    const atts = store.get(ATTEMPTS_KEY, []);
    atts.push({ stats:roundStats(S),date: Date.now(), mode: S.mode, total: S.score.total, max: S.score.max, reasoning: S.score.reasoning, info: S.score.info, dialog: S.score.dialog, survival: S.score.survival, dead: S.dead, radar: S.score.radar });
    store.set(ATTEMPTS_KEY, atts.slice(-30));
    store.set(PROG_KEY+'-last',S);
    clearInterval(finalTimer);
    modal = null; view = 'debrief'; window.scrollTo(0, 0); render();
  }

  document.addEventListener('input', (e) => {
    const t = e.target;
    if (t.classList && t.classList.contains('reason')) { const c = $('#cnt-' + t.dataset.kind); if (c) c.textContent = len(t.value) + ' 字'; }
    if (t.id === 'ddx-pick') { const cu = $('#ddx-custom'); if (cu) cu.hidden = t.value !== '__custom'; }
  });
  document.addEventListener('change', (e) => {
    const t = e.target; const act = t.dataset && t.dataset.act;
    if (t.id === 'ddx-pick') { const cu = $('#ddx-custom'); if (cu) cu.hidden = t.value !== '__custom'; return; }
    if (act === 'sel') { sel[t.dataset.k] = new Set(t.checked ? [t.dataset.id] : []); keepDraft(t.dataset.k); }
    else if (act === 'seltx') { sel.tx = t.dataset.id; keepDraft('tx'); }
    else if (act === 'mode') { mode = t.value; store.set('vp-mode-new', mode); render(); }
    else if (act === 'evPick') { modal.choice = Number(t.value); modal.reason = ($('#ev-reason') || {}).value || ''; render(); const r = $('#ev-reason'); if (r) r.value = modal.reason; }
  });
  function keepDraft(kind) {
    const ta = $('#reason-' + kind); const v = ta ? ta.value : ''; const c = $('#cons-' + kind); const cv = c ? c.checked : false;
    render(); const n = $('#reason-' + kind); if (n) { n.value = v; const cnt = $('#cnt-' + kind); if (cnt) cnt.textContent = len(v) + ' 字'; } const nc = $('#cons-' + kind); if (nc) nc.checked = cv;
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'q-input') { e.preventDefault(); const r = $('#reason-history'); if (r) r.focus(); } if (e.key === 'Enter' && e.target.id === 'pe-input') { e.preventDefault(); const r = $('#reason-exam'); if (r) r.focus(); } });

  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const act = b.dataset.act;
    if (['sel', 'seltx', 'mode', 'evPick'].includes(act)) return;
    switch (act) {
      case 'go': if (view === 'case') { modal = { kind: 'quit' }; render(); return; } view = b.dataset.v; window.scrollTo(0, 0); render(); break;
      case 'flip': cardFlipped = !cardFlipped; render(); break;
      case 'start': startCase(); break;
      case 'tab': tab = b.dataset.v; render(); { const fx = document.querySelector('.tabpanel'); if (fx && b.closest('.lockbox')) fx.scrollIntoView({ block: 'nearest' }); } break;
      case 'run': {
        const kind = b.dataset.v; const ta = $('#reason-' + kind); const reason = ta ? ta.value.trim() : '';
        if (len(reason) < MIN_REASON) { toast(`請先寫下推理與理由（至少 ${MIN_REASON} 字）。`); return; }
        const c = $('#cons-' + kind); if (S.mode === 'group' && c && !c.checked) { toast('小組模式：請先確認小組已達成共識。'); return; }
        if (lockMsg(kind)) { toast(lockMsg(kind)); return; }
        const ids = kind === 'tx' ? [sel.tx] : [...sel[kind]]; if (!ids.length || !ids[0]) return;
        if(abdominal&&kind==='tx'&&sel.tx==='x4'&&C.tx[3].run(S).rating==='neutral'){toast(C.tx[3].run(S).fb);return}
        const ad = $('#addon-' + kind); const addonText = ad ? ad.value.trim() : '';
        b.disabled = true; b.textContent = '執行中…';
        const add = await resolveAddons(ids, addonText, reason);
        runAction(kind, ids, reason, S.mode === 'group', { add, addonText });
        if (kind === 'tx') sel.tx = null; else sel[kind] = new Set();
        render(); { const fx = document.querySelector('.fx'); if (fx) fx.scrollIntoView({ block: 'center', behavior: 'smooth' }); } break;
      }
      case 'lik': {
        const d = S.ddx[Number(b.dataset.i)]; const v = b.dataset.v; if (d.lik === v) return;
        modal = null;
        const note = window.__vpPendingNote;
        const host = b.closest('.dx');
        if (!host.querySelector('.likedit')) {
          const div = document.createElement('div'); div.className = 'likedit';
          div.innerHTML = `<label class="lbl">改為「${esc(v)}」的依據（必填）</label><input type="text" class="likn" maxlength="200"><button class="btn sm" data-act="likSave" data-i="${b.dataset.i}" data-v="${esc(v)}">更新</button>`;
          host.appendChild(div); div.querySelector('input').focus();
        } else { const btn = host.querySelector('[data-act="likSave"]'); btn.dataset.v = v; host.querySelector('.lbl').textContent = `改為「${v}」的依據（必填）`; }
        void note; break;
      }
      case 'likSave': {
        const host = b.closest('.dx'); const note = host.querySelector('.likn').value.trim();
        if (len(note) < 6) { toast('請寫下更新可能性的依據（至少 6 字）。'); return; }
        const d = S.ddx[Number(b.dataset.i)]; d.lik = b.dataset.v; d.notes.push({ t: S.t, lik: d.lik, note });
        logPush({ kind: 'ddx', label: '更新鑑別診斷', items: [`${d.name} → ${d.lik}`], reason: note, ids: [] }); render(); break;
      }
      case 'ddxAdd': {
        const pick = $('#ddx-pick').value; const note = $('#ddx-note').value.trim(); const lik = $('#ddx-lik').value;
        if (!pick) { toast('請先選擇或輸入一個診斷。'); return; }
        if (len(note) < 6) { toast('請寫下支持此假說的證據或機轉（至少 6 字）。'); return; }
        let id = pick, name;
        if (pick === '__custom') { name = $('#ddx-custom').value.trim(); if (!name) { toast('請輸入診斷名稱。'); return; } id = 'c' + Date.now(); }
        else name = C.ddx.find((d) => d.id === pick).name;
        S.ddx.push({ id, name, lik, notes: [{ t: S.t, lik, note }] });
        $('#ddx-note').value = ''; $('#ddx-pick').value = ''; if ($('#ddx-custom')) $('#ddx-custom').value = '';
        logPush({ kind: 'ddx', label: '提出假說', items: [`${name}（${lik}）`], reason: note, ids: [] }); render(); break;
      }
      case 'ask': {
        if (asking) return;
        const qi = $('#q-input'); const q = qi ? qi.value.trim() : ''; const reason = ($('#reason-history') || {}).value ? $('#reason-history').value.trim() : '';
        if (!q) { toast('請先輸入你想問病人的問題。'); return; }
        if ((q.match(/[？?]/g) || []).length > 1) { toast('一次只能問一個問題。'); return; }
        if (len(reason) < MIN_REASON) { toast(`請寫下為什麼問這個問題（至少 ${MIN_REASON} 字）。`); return; }
        const c = $('#cons-history'); if (S.mode === 'group' && c && !c.checked) { toast('小組模式：請先確認小組已達成共識。'); return; }
        qi.value = ''; $('#reason-history').value = '';
        askQuestion(q, reason, S.mode === 'group'); break;
      }
      case 'qhint': {
        const next = C.history.find((h) => h.key && S.asked[h.id] == null && !S.qHints.includes(h.id)) || C.history.find((h) => S.asked[h.id] == null && !S.qHints.includes(h.id));
        if (!next) { toast('關鍵問題你都問過了，可以進入理學檢查。'); return; }
        S.qHints.push(next.id); logPush({ kind: 'hint', label: '提示卡', items: ['建議問題'], ids: [] }); render(); break;
      }
      case 'doPE': {
        if (asking) return;
        if (lockMsg('exam')) { toast(lockMsg('exam')); return; }
        const qi = $('#pe-input'); const q = qi ? qi.value.trim() : ''; const reason = $('#reason-exam') ? $('#reason-exam').value.trim() : '';
        if (!q) { toast('請先輸入你要做的理學檢查。'); return; }
        if (/、|和|及|以及|跟|,|，|\+|＋/.test(q) && localMatchExamCount(q) > 1) { toast('一次只做一項理學檢查。'); return; }
        if (len(reason) < MIN_REASON) { toast(`請寫下為什麼做這項檢查（至少 ${MIN_REASON} 字）。`); return; }
        const c = $('#cons-exam'); if (S.mode === 'group' && c && !c.checked) { toast('小組模式：請先確認小組已達成共識。'); return; }
        qi.value = ''; $('#reason-exam').value = '';
        doPE(q, reason, S.mode === 'group'); break;
      }
      case 'ehint': {
        const next = C.exam.find((h) => h.key && S.examined[h.id] == null && !S.eHints.includes(h.id)) || C.exam.find((h) => S.examined[h.id] == null && !S.eHints.includes(h.id));
        if (!next) { toast('關鍵的理學檢查都做過了，可以開立檢查。'); return; }
        S.eHints.push(next.id); logPush({ kind: 'hint', label: '提示卡', items: ['建議理學檢查'], ids: [] }); render(); break;
      }
      case 'useEHint': { const h = C.exam.find((x) => x.id === b.dataset.id); const qi = $('#pe-input'); if (h && qi) { qi.value = h.name; qi.focus(); } break; }
      case 'useHint': { const h = C.history.find((x) => x.id === b.dataset.id); const qi = $('#q-input'); if (h && qi) { qi.value = h.q; qi.focus(); } break; }
      case 'ddxSuggest': { const pk = $('#ddx-pick'); if (pk) { pk.value = b.dataset.id; const nt = $('#ddx-note'); if (nt) { nt.focus(); nt.scrollIntoView({ block: 'center', behavior: 'smooth' }); } } break; }
      case 'mentor': {
        if (mentorBusy) return;
        const mi = $('#mentor-q'); const t = mi ? mi.value.trim() : '';
        if (len(t) < 4) { toast('請寫下你想和導師討論的內容。'); return; }
        mi.value = ''; mentorSend(t); break;
      }
      case 'submitOpen': modal = { kind: 'submit' }; render(); break;
      case 'submitFinal': {
        const dx = $$('.fdx').filter((x) => x.checked).map((x) => x.value); const sum = $('#f-sum').value.trim(); const plan = $('#f-plan').value.trim();
        if (!dx.length) { toast('請至少選擇一個主要診斷。'); return; }
        if (len(sum) < 30) { toast('推理摘要至少 30 字。'); return; }
        finish(dx, sum, plan); break;
      }
      case 'closeModal': modal = null; render(); if (S && view === 'case') checkEvents(); render(); break;
      case 'quitOpen': modal = { kind: 'quit' }; render(); break;
      case 'quit': clearInterval(finalTimer); modal = null; view = 'home'; S = null; render(); break;
      case 'pause': clearInterval(finalTimer); modal = null; paused = S; view = 'home'; S = null; render(); break;
      case 'resume': S = paused || S; paused = null; view = 'case'; window.scrollTo(0, 0); startTimer(); render(); break;
      case 'evSubmit': {
        if (modal.choice == null) { toast('請選擇一個決策。'); return; }
        const reason = $('#ev-reason').value.trim(); if (len(reason) < MIN_REASON) { toast(`請寫下理由（至少 ${MIN_REASON} 字）。`); return; }
        const c = modal.ev.choices[modal.choice];
        applyEff(S, c.eff); if (c.harm) S.harm += c.harm; (c.flags || []).forEach((f) => { S.F[f] = true; S.T[f] = S.t; });
        S.evRes.push({ id: modal.ev.id, t: S.t, title: modal.ev.title, choice: c.t, ok: c.ok, fb: c.fb, reason });
        derive(S); S.lpHist.push([S.t, lifePoints(S)]);
        if (lifePoints(S) <= 20) S.dead = true;
        record(S,c.t);Object.assign(modal, { done: true, ok: c.ok, fb: c.fb }); render(); break;
      }
      case 'evClose': modal = null; if (S.dead) openDead(); else checkEvents(); render(); break;
      case 'fork': case 'delay': fork(+$('#point').value,act==='delay');break;
      case 'restart': startCase(); break;
      case 'advisor': askAdvisor(); break;
      case 'export': {
        const text = exportText();
        if (downloads) { downloads.save({ filename: `虛擬病人紀錄-${C.id}-${new Date().toISOString().slice(0, 10)}.txt`, data: text }).then(() => toast('已匯出。')).catch(() => { modal = { kind: 'export', text }; render(); }); }
        else { modal = { kind: 'export', text }; render(); }
        break;
      }
      case 'copyExp': { const t = $('#exp-text'); const txt = t.value; const done = () => toast('已複製。'); if (navigator.clipboard) navigator.clipboard.writeText(txt).then(done).catch(() => { t.select(); toast('請按 Ctrl/⌘+C 複製已選取的文字。'); }); else { t.select(); } break; }
      case 'clearOpen': modal = { kind: 'clear' }; render(); break;
      case 'lastReport': if(!paused){S=store.get(PROG_KEY+'-last',null);if(S){view='debrief';render();window.scrollTo(0,0)}} break;
      case 'clear': store.set(PROG_KEY+'-last',null);store.set(ATTEMPTS_KEY, []); modal = null; render(); break;
      case 'teacherOpen': teacherOpen = true; render(); break;
    }
  });


  /* ───────── 進度保存：關掉網頁後可從上次停下的地方繼續 ───────── */
  function saveProgress() {
    const cur = (S && !(S.final && view !== 'debrief')) ? S : paused;
    if (!cur) { store.set(PROG_KEY, null); return; }
    const m = modal && modal.kind === 'event' && !modal.done ? { ev: modal.ev.id } : null;
    store.set(PROG_KEY, { v: 1, S: cur, view: S ? view : 'home', paused: !S, tab, modal: m, savedAt: Date.now() });
  }
  function restoreProgress() {
    const d = store.get(PROG_KEY, null);
    if (!d || d.v !== 1 || !d.S || !d.S.P) return;
    const s = d.S; s.qa = s.qa || []; s.qHints = s.qHints || []; s.pe = s.pe || []; s.eHints = s.eHints || []; s.mentor = s.mentor || []; s.cheat = s.cheat || 0; derive(s);
    if (d.paused || d.view === 'home' || (caseNo && s.final)) { if (!s.final) paused = s; return; }
    S = s; tab = d.tab || 'history';
    view = s.final ? 'debrief' : 'case';
    if (view === 'debrief' && !s.score) { s.score = score(s); }
    if (view === 'case' && d.modal && d.modal.ev) { const ev = C.events.find((e) => e.id === d.modal.ev); if (ev) modal = { kind: 'event', ev, choice: null, reason: '', done: false }; }
    if (view === 'case') { if (s.dead && !modal) modal = { kind: 'dead' }; startTimer(); toastMsg = '已恢復上次的進度（' + fmtT(s.t) + '）'; setTimeout(() => { toastMsg = ''; render(); }, 2600); }
  }
  const profile = m=>({learn:'個人學習',group:'小組討論',final:'限時挑戰'})[m];
  const evidence=C.evidence||{
    h1:[6,6,5,5,6,2,6,4],h2:[6,7,2,5,4,4,8,4],h4:[7,7,7,7,3,7,7,7],h6:[7,9,5,8,4,4,5,4],
    h8:[8,8,7,7,4,4,4,6],h9:[6,6,6,6,6,6,3,6],h13:[6,6,4,4,4,4,7,5],
    e3:[8,3,2,8,6,3,5,2],e4:[8,4,3,8,6,3,5,3],e5:[8,9,5,5,4,3,5,3],e6:[7,7,7,7,7,6,3,4],e8:[7,7,3,7,7,7,7,7],
    t1:[9,3,2,8,5,2,4,2],t2:[9,6,3,6,4,2,4,2],t5:[9,4,3,2,2,3,7,3],t6:[8,8,6,3,4,3,4,5],t7:[7,7,2,7,7,6,4,2],t8:[7,7,7,7,7,7,3,7],t9:[8,6,3,5,4,3,4,3]
  };
  const names=abdominal?C.ddx.map(d=>d.name):['肝性胸水','大量腹水','肝肺症候群','惡性積液／肺轉移','肺炎／膿胸','肺栓塞','心衰竭','門脈性肺高壓'];
  function steps(s){
    let p=names.map(()=>1/names.length),seen=new Set(),arr=[{title:'起點 · 等機率先驗',p}];
    for(const l of s.log) for(const id of l.ids||[]){
      if(!evidence[id]||seen.has(id))continue;
      seen.add(id);
      const w=evidence[id].map(x=>x/10),u=p.map((x,i)=>x*w[i]),z=u.reduce((a,b)=>a+b);
      const prior=p;p=u.map(x=>x/z);
      arr.push({p,prior,w,z,t:l.t,title:fmtT(l.t)+' · '+l.items.join('、'),out:l.out});
    }
    return arr
  }
  function bars(r){
    return '<strong>'+esc(r.title)+'</strong><p class="small">'+esc(r.out||'尚未納入證據')+'</p>'+names.map((n,i)=>{
      const v=r.p[i]*100,delta=v-100*(r.prior||r.p)[i];
      return `<div class="prob"><span>${n}</span><b>${v>99.95?'>99.9':v<0.05?'&lt;0.1':v.toFixed(1)}%</b><small>${delta>0?'+':''}${delta.toFixed(1)}</small><i><em style="width:${v}%"></em></i></div>`
    }).join('')+'<small>右欄為本步變化（百分點）。</small>'+
    (r.w?`<details><summary>本步計算明細</summary>${names.map((n,i)=>`<p class="tiny">${n}　${r.prior[i].toPrecision(3)} × ${r.w[i]} ÷ ${r.z.toPrecision(3)} ≈ ${r.p[i].toPrecision(3)}</p>`).join('')}</details>`:'')
  }
  function bayes(s,live=false){
    const a=steps(s);
    return `<section class="panel"><p class="eyebrow">BAYES　／　教學模擬</p><h3>哪個假說更能解釋症狀？</h3>
    <p class="small">只比較單一主要原因。參數為自訂示例，無臨床驗證。</p>
    ${live?'':`<label>回看證據<select id="stage">${a.map((r,i)=>`<option value="${i}" ${i===a.length-1?'selected':''}>${i}　${esc(r.title)}</option>`).join('')}</select></label>`}
    <div id="weights">${bars(a.at(-1))}</div>
    <details><summary>模型假設與限制</summary>八項假說各以 12.5% 起算。每步將前一步機率乘以預設的證據似然，再除以所有乘積總和。數值由本教案示範設定，沒有使用臨床樣本。只納入已指定權重的病例結果，同項僅計一次。假設給定主因後各證據獨立，相關檢查可能使機率過度集中，且現實中病因可以並存。自訂假說不納入模型。</details></section>`
  }
  const metrics={...(abdominal?{pain:'疼痛 NRS /10'}:{}),SpO2:'血氧 %',HR:'心率 /min',SBP:'收縮壓 mmHg',DBP:'舒張壓 mmHg',RR:'呼吸 /min',Temp:'體溫 °C',GCS:'意識 GCS',lp:'生命點數',cost:'累計費用 NT$'};
  function record(s,label){
    (s.trace ||= []).push({t:s.t,label,...s.P,...s.D,lp:lifePoints(s),cost:s.cost})
  }
  function checkpoint(label){
    const {forks,base,trace,log,lpHist,...state}=S;
    const list=S.forks ||= [];
    list.push({label,t:S.t,at:log.length,nt:trace?.length||0,nl:lpHist.length,state:structuredClone(state)});
    if(list.length>40)list.shift()
  }
  function fork(i,delay){
    const a=S,f=a.forks[i];if(!f)return;
    S={...structuredClone(f.state),log:a.log.slice(0,f.at),trace:(a.trace||[]).slice(0,f.nt),lpHist:a.lpHist.slice(0,f.nl),forks:a.forks.slice(0,i),base:{...roundStats(a),trace:a.trace,label:f.label,t0:f.t},startReal:Date.now()};
    if(!S.trace.length)record(S,'分支起點');S.seed??=1977;
    modal=null;eventQueue=[];tab='history';sel={history:new Set(),exam:new Set(),tests:new Set(),tx:null};
    view='case';clearInterval(finalTimer);
    if(delay){advance(S,10);record(S,'等待 10 分鐘');logPush({kind:'delay',label:'等待',items:['10 分鐘'],ids:[]});if(S.dead)openDead();else checkEvents()}
    render();startTimer();window.scrollTo(0,0)
  }
  function chart(k){
    const lines=[S.base?.trace,S.trace].filter(x=>x?.length);
    if(!lines.length)return '舊紀錄未儲存生命徵象，重新接診後即可查看。';
    const all=lines.flat(),maxT=Math.max(1,...all.map(x=>x.t)),vals=all.map(x=>x[k]),low=Math.min(...vals),high=Math.max(...vals),pad=Math.max(.5,(high-low)*.12);
    const X=t=>52+630*t/maxT,Y=y=>168-144*(y-low+pad)/(high-low+2*pad);
    return `<svg viewBox="0 0 710 208" style="width:100%" role="img" aria-label="${metrics[k]}趨勢圖"><g fill="currentColor" font-size="13">
    ${[0,.5,1].map(v=>`<path stroke="currentColor" opacity=".2" d="M52 ${168-144*v}h630"/><text x="47" text-anchor="end" y="${172-144*v}">${+(low-pad+(high-low+2*pad)*v).toFixed(1)}</text><text x="${X(v*maxT)}" y="195" text-anchor="middle">${+(v*maxT).toFixed(1)} 分</text>`).join('')}
    ${lines.map((line,i)=>{const c=i===lines.length-1?'var(--accent)':'#cf8736';return `<polyline fill="none" stroke="${c}" stroke-width="3" ${i===lines.length-1?'':'stroke-dasharray="6 4"'} points="${line.map(x=>X(x.t)+','+Y(x[k])).join(' ')}"/>${line.map(x=>`<circle cx="${X(x.t)}" cy="${Y(x[k])}" r="4" fill="${c}"><title>${esc(x.label)} · ${x.t.toFixed(1)} 分 · ${x[k].toFixed(1)}</title></circle>`).join('')}`}).join('')}</g></svg>
    <div class="tbl"><table><thead><tr><th>病程</th><th>分鐘</th><th>步驟</th><th>${metrics[k]}</th></tr></thead><tbody>${lines.map((line,i)=>line.map(x=>`<tr><td>${i===lines.length-1?'本次':'原始'}</td><td>${+x.t.toFixed(1)}</td><td>${esc(x.label)}</td><td>${+x[k].toFixed(1)}</td></tr>`).join('')).join('')}</tbody></table></div>`
  }
  function trends(){
    return `<section class="panel"><h2>病程時間軸</h2><p>實線為本次病程${S.base?'，橘色虛線為原始病程':''}。每個點記錄一次操作後的狀態，連線僅供閱讀。</p><label>觀察指標<select id="metric">${Object.keys(metrics).map(k=>`<option value="${k}">${metrics[k]}</option>`).join('')}</select></label><div id="plot">${chart(abdominal?'pain':'SpO2')}</div></section>`
  }
  function roundStats(s){
    let count=0,low=0,waste=0,fee=0;
    for(const t of C.tests){const n=s.tested[t.id]?.length||0;count+=n;fee+=n*t.cost;if(t.low){low+=n;waste+=n*t.cost}}
    return {count,low,waste,fee,cost:s.cost,t:s.t,lp:lifePoints(s),hit:s.score.pHit===1,dx:s.final.dx.map(id=>s.ddx.find(d=>d.id===id)?.name||id).join('、')}
  }
  function comparison(){
    const b=roundStats(S),prev=S.base||store.get(ATTEMPTS_KEY,[]).at(-2)?.stats;
    return `<section class="panel"><h2>決策效率與結果</h2><div class="tbl"><table><thead><tr><th>紀錄</th><th>選中教案主因</th><th>檢查次數</th><th>模擬總費用</th><th>結案時間</th><th>生命點數</th><th>低價值檢查</th></tr></thead><tbody>
    ${[prev,b].map((v,i)=>v?`<tr><th>${i?'本次':S.base?'原始':'前次'}</th><td>${v.hit?'是':'否'} · ${esc(v.dx)}</td><td>${v.count}</td><td>$${v.cost}</td><td>${+v.t.toFixed(1)} 分</td><td>${v.lp}</td><td>${v.low} 次 · $${v.waste}</td></tr>`:'').join('')}</tbody></table></div>
    <p>本次檢查基本費 $${b.fee}，其餘處置及附加費 $${b.cost-b.fee}。低價值依教案標籤統計，包含重複項目。下方方案搜尋僅比較每項做一次的基本費用。</p></section>`
  }
  function replay(){
    return `<section class="panel"><h2>如果重選一次？</h2><p>從選定步驟前重新接診。原始曲線會保留，完成新一輪後可比較兩條病程。限時挑戰重新計時。</p><label>從這一步之前開始<select id="point">${(S.forks||[]).map((f,i)=>`<option value="${i}">${fmtT(f.t)}　${esc(f.label)}</option>`).join('')}</select></label>
    ${S.forks?.length?'<div><button class="btn primary" data-act="fork">改選下一步</button> <button class="btn" data-act="delay">先等待 10 分鐘再接診</button></div>':'先完成至少一個問診、檢查或處置。'}<small>保留最近 40 個決策點。比較結果僅描述本次演練，不推論因果。</small></section>`
  }
  function review(){
    const d=S.ddx[0],sc=S.score,seq=steps(S),j=d?C.ddx.findIndex(x=>x.id===d.id):-1;
    const against=j<0?[]:seq.filter(r=>r.prior&&r.p[j]<r.prior[j]-.02 && r.t>d.notes[0].t);

    const flags=[
      ['定錨',d&&d.notes.length===1&&d.lik==='高'&&against.length?'最早的假說「'+d.name+'」一直維持高可能性。請回看 '+against[0].title+' 後模型下調的原因。':'未見高信心初始假說在反向證據後始終未更新的紀錄。'],
      ['確認偏誤',d&&S.ddx.length===1&&against.length?'只列了一個假說。請解釋 '+against[0].title+' 如何影響原本的判斷。':'可再寫出一項會讓你改變決定的證據。'],
      ['過早下結論',S.ddx.length<2&&sc.tR<.5?'結案時假說少於兩項，關鍵檢查完成不到一半。還有什麼解釋？':'請確認是否記錄了排除其他假說的依據。'],
      ['可得性偏誤','系統不知道你過去的經驗。最先想到的診斷是否受最近看過的病例影響？']
    ];
    return `<section class="panel"><h2>推理回顧</h2><p>以下是反思提示，不判定心理狀態，也不額外扣分。</p>${flags.map(([k,v])=>`<p><b>${k}</b>　${esc(v)}</p>`).join('')}
    <h3>這次分數怎麼算？</h3>
    <p>推理深度：鑑別診斷 ${sc.ddxScore} × 60% ＋ 理由品質 ${Math.round(sc.rq*100)} × 40%。理由依長度、因果語詞與教案關鍵字計分，不驗證文字正確性。</p>
    <p>資訊基礎：問診 ${Math.round(sc.hR*100)}% × 35 ＋ 理學 ${Math.round(sc.eR*100)}% × 25 ＋ 檢查 ${Math.round(sc.tR*100)}% × 40，低價值項目 −${sc.lowT.length*8}，提示與索答 −${sc.hintPen}，互動加分 +${sc.chatBonus}。基礎分 ${sc.infoBase}。</p>
    <p>鑑別診斷：選中主因得 ${(abdominal?65:45)*sc.pHit} 分，三項待排除假說共 35 分（列入與調降各半），${abdominal?'':'納入共因最多 20 分。'}誤選其他主因扣 ${20*sc.wrong} 分。自訂病名不做自動比對。</p>
    <p>${abdominal?'處置與安全：處置分 '+sc.txScore:'生存表現：生命點數 '+sc.finalLP} × 60% ＋ 安全分 ${sc.safety} × 40%，累積傷害 ${S.harm} × 2.2 自安全分扣除。失代償時生存表現最高 10 分。</p>
    ${S.log.filter(l=>l.reason).map(l=>`<details><summary>${fmtT(l.t)}　${esc(l.items.join('、'))} · 理由品質 ${Math.round(reasonQuality(l.reason)*100)} / 100</summary>${esc(l.reason)} · ${len(l.reason)} 字，傷害增加 ${l.damage||0}</details>`).join('')}</section>`
  }
  function sectionTabs(){
    return '<div class="reportnav">'+['總覽','診斷機率','病程曲線','推理與評分','醫療成本','重選決策'].map((n,i)=>`<button class="btn ${i===0?'primary':''}" data-page="${i}">${n}</button>`).join('')+'</div>'
  }
  document.addEventListener('click',e=>{
    const b=e.target.closest('[data-page]');if(!b)return;
    $$('[data-page]').forEach(x=>x.classList.toggle('primary',x===b));
    $$('[data-screen]').forEach(x=>x.hidden=x.dataset.screen!==b.dataset.page)
  });
  document.addEventListener('change',e=>{
    if(e.target.id==='stage')$('#weights').innerHTML=bars(steps(S)[+e.target.value]);
    if(e.target.id==='metric2')$('#plot2').innerHTML=chart(e.target.value);if(e.target.id==='metric')$('#plot').innerHTML=chart(e.target.value)
  });

  restoreProgress();
  render();
})();
