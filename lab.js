function planner(tests) {
 const keys=tests.filter(t=>t.key).length
 function stats(mask){
  const list=tests.filter((_,i)=>mask>>i&1)
  const flags=new Set(list.flatMap(t=>t.flags||[]))
  return {mask,list,valid:list.every(t=>!t.needs||flags.has(t.needs)),n:list.filter(t=>t.key).length,c:list.reduce((a,t)=>a+t.cost,0),m:list.reduce((a,t)=>a+t.min,0)}
 }
 const all=Array.from({length:2**tests.length},(_,i)=>stats(i)).filter(x=>x.valid).sort((a,b)=>b.n-a.n||a.c-b.c||a.m-b.m)
 const best=(budget,time)=>all.find(x=>x.c<=budget&&x.m<=time)
 return {stats,all,best,keys}
}
function labHTML(tests,mask=257){
 const p=planner(tests), a=p.stats(mask)
 return `<section id="lab" class="panel"><p class="eyebrow">DECISION LAB　／　檢查組合</p><h2>相同預算，能取得多少關鍵資訊？</h2>
 <p>勾選檢查項目建立方案 A。拖動限制，觀察方案 B 如何從 ${p.all.length.toLocaleString()} 組符合前置條件的組合中重新選擇。</p>
 <div class="duo"><div><h3>方案 A　自選檢查</h3><p class="tiny">每項計一次，依序執行。金額與分鐘數來自模擬教案。</p>
 ${tests.map((t,i)=>`<label class="pick"><input type="checkbox" value="${i}" ${mask>>i&1?'checked':''}><span>${t.name}</span><small>$${t.cost} · ${t.min} 分</small></label>`).join('')}</div>
 <div><h3>方案 B　限制內搜尋</h3>
 ${[['budget','預算上限',12000,100,a.c],['time','時間上限',360,5,a.m]].map(([id,title,max,step,v])=>`<label class="slider">${title}<output id="${id}O"></output><input type="range" id="${id}" min="0" max="${max}" step="${step}" value="${v}"></label>`).join('')}
 <button class="btn" id="sync">套用 A 的費用與時間上限</button><div id="result" aria-live="polite"></div></div></div>
 <details><summary>計算方法與限制</summary>枚舉 ${2**tests.length} 組子集合，排除缺少必要前置項目的組合。依教案標為關鍵的不同檢查數最大化，同分先取低費用，再取短時間。忽略追加項目、重複檢查、病況與風險，並假設前置項目先做。覆蓋率不代表診斷正確率，不能用於真實醫療決策。</details></section>`
}
function mountLab(tests){
 const root=document.querySelector('#lab');if(!root)return
 const p=planner(tests),q=s=>root.querySelector(s),money=n=>'NT$'+n.toLocaleString('en-US')
 function update(sync=false){
 const a=p.stats([...root.querySelectorAll('input:checked')].reduce((m,x)=>m|(1<<x.value),0))
 if(sync){q('#budget').value=a.c;q('#time').value=a.m}
 const c=+q('#budget').value,m=+q('#time').value,b=p.best(c,m)
 q('#budgetO').textContent=money(c);q('#timeO').textContent=m+' 分鐘'
 function bar(x,l){return `<div class="meter"><b>${l}　${x.n} / ${p.keys} 項</b><span>${money(x.c)} · ${x.m} 分</span><i><em style="width:${100*x.n/p.keys}%"></em></i></div>`}
 q('#result').innerHTML=`<h3>關鍵檢查覆蓋率</h3>${bar(a,'A')}${bar(b,'B')}<p>${!a.valid?'A 缺少前置檢查，請勾選床邊超音波。':a.c>c||a.m>m?'A 超出目前限制。':'在目前限制內，B 比 A 多涵蓋 '+(b.n-a.n)+' 項關鍵檢查。'}</p><p class="small"><b>B 組合</b>　${b.list.map(t=>t.name).join('、')||'無可納入的關鍵檢查'}</p>`
 }
 root.oninput=()=>update();q('#sync').onclick=()=>update(true);update()
}
