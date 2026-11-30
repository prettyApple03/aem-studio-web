import {parseReport, reportToCSV} from './parser.js';
import {setSimulationData, updateSimulation} from './simulation.js';
import {readFieldFile, parseFieldData} from './field-import.js';
import {PRESETS, matchPreset} from './presets.js';
import {connectHistory} from './desktop-history.js';

// Set when the page runs inside the desktop app (see connectApp).
let appInfo=null,runJob=null,runActionPending=false;
const $=s=>document.querySelector(s);
const $$=s=>[...document.querySelectorAll(s)];
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=(v,d=3)=>Number.isFinite(v)?v.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
const signed=(v,d=3)=>Number.isFinite(v)?`${v>0?'+':''}${fmt(v,d)}`:'—';
const exp=v=>Number.isFinite(v)?v.toExponential(3):'—';
const nuLabel=v=>Number(v.toFixed(2))===v?v.toFixed(2):String(Number(v.toPrecision(12)));
// Model colours are the same in the simulation charts (SERIES in simulation.js) and in styles.css.
const models={standard:{label:'표준 AEM',color:'#698b98'},diagonal:{label:'대각 스프링 AEM',color:'#288177'}};
const sources={wall:'wall_paper_results.txt',panel:'panel_paper_results.txt',same:'wall_same_point_results.txt'};
const state={report:null,nu:0.2,metric:'u_x_mm',enabled:{standard:true,diagonal:true},mesh:'all',sort:'n',direction:1,source:'wall',loading:0};
let toastTimer;
const showToast=text=>{const t=$('#toast');t.textContent=text;t.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.hidden=true,3000)};
function download(content,name,type='text/plain;charset=utf-8'){
  const blob=new Blob([content],{type}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
}
function error(message){$('#error-notice').textContent=message;$('#error-notice').hidden=!message;}
function group(){return state.report?.groups.find(g=>g.nu===state.nu)}
function visibleRows(){return group().rows.filter(r=>state.enabled[r.model]);}
function selectedMesh(){const rows=group().rows;return state.mesh==='all'?Math.max(...rows.map(r=>r.n)):Number(state.mesh)}
function preferredRow(){const rows=visibleRows().filter(r=>r.n===selectedMesh());return rows.find(r=>r.model==='diagonal')??rows[0]??null;}

async function loadExample(key){
  const request=++state.loading;
  try {
    error('');
    const response=await fetch(`data/${sources[key]}`);if(!response.ok)throw new Error('기준 출력 파일을 불러오지 못했습니다. 다시 시도해 주세요.');
    const report=parseReport(await response.text(),sources[key]);
    if(request!==state.loading)return;
    useReport(report,key);
  }catch(e){if(request===state.loading)error(e.message)}
}
function useReport(report,source='custom'){
  const oldCase=state.report?.caseType;
  state.report=report;state.source=source;state.mesh='all';state.sort='n';state.direction=1;
  if(!report.groups.some(g=>g.nu===state.nu))state.nu=report.groups[0].nu;
  if(oldCase!==report.caseType || !metricsFor().some(m=>m.key===state.metric))state.metric=report.caseType==='wall'?'u_x_mm':'e_x[%]';
  $('#file-name').textContent=report.fileName||'가져온 결과.txt';
  $('#file-description').textContent=source==='custom'?'사용자 결과 · 이 브라우저에서만 처리':'논문 기준 출력 · 원본 Python 프로그램 제공 예제';
  const ds=$('#dataset-select');ds.querySelector('[value="custom"]')?.remove();
  if(source==='custom'){const o=document.createElement('option');o.value='custom';o.textContent='가져온 결과';ds.append(o)}
  ds.value=source;
  $$('.case-nav').forEach(b=>b.classList.toggle('selected',b.dataset.case===report.caseType));
  render();
  error(report.groups.flatMap(g=>g.warnings.map(w=>`ν=${g.nu}: ${w}`)).join(' '));
}
function metricsFor(){return state.report?.caseType==='panel'?[
  {key:'e_x[%]',label:'축변형률 오차',unit:'%',target:0,description:'e_x = 100 × (ε_x / ε_x,ref − 1). 부호 있는 상대오차이며 목표는 0%입니다.'},
  {key:'R_y',label:'횡반력비 R_y',unit:'',target:1,description:'R_y = σ_y / (νq). 목표 반력비는 1입니다.'},
  {key:'1-R_y',label:'횡반력비 부족분',unit:'',target:0,description:'1−R_y. 논문 Fig. 4(b)의 지표이며 목표는 0입니다.'},
  {key:'epsilon_x',label:'축변형률 ε_x',unit:'',target:group()?.epsilonRef,description:'양쪽 요소 중심 열의 평균 수평변위 차이를 (W−h)로 나눈 값입니다.'},
  {key:'residual',label:'상대 평형 잔차',unit:'',description:'구속을 제외한 자유 자유도에서의 ||Ku−f|| / ||f||입니다.'}
]:[
  {key:'u_x_mm',label:'수평 변위',unit:'mm',target:group()?.q4Reference,description:'AEM은 우측 상단 요소 중심, Q4 기준은 우측 상단 꼭짓점에서 평가합니다.'},
  {key:'error_pct',label:'Q4 기준 대비 오차',unit:'%',target:0,description:'100 × (AEM 변위 − Q4 기준 변위) / Q4 기준 변위. 음수는 기준보다 작은 변위입니다.'}
]}
function render(){
  const g=group(),r=state.report;
  updateSimulation({caseType:r.caseType,nu:g.nu,input:r.input,source:state.source});
  $('#nu-options').innerHTML=r.groups.map(g=>`<button data-nu="${g.nu}" class="${g.nu===state.nu?'active':''}" aria-pressed="${g.nu===state.nu}">${nuLabel(g.nu)}</button>`).join('');
  $('#metric-select').innerHTML=metricsFor().map(m=>`<option value="${m.key}" ${state.metric===m.key?'selected':''}>${m.label}${m.unit?` [${m.unit}]`:''}</option>`).join('');
  const meshes=[...new Set(g.rows.map(r=>r.n))].sort((a,b)=>a-b);
  $('#mesh-select').innerHTML='<option value="all">전체 격자</option>'+meshes.map(n=>`<option value="${n}">${n} × ${n}</option>`).join('');$('#mesh-select').value=state.mesh;
  renderMetrics();renderChart();renderSecondary();renderContext();renderTable();
}
function renderMetrics(){
  const r=preferredRow(),g=group(),panel=state.report.caseType==='panel',n=selectedMesh();
  const p=g.extrapolation.find(e=>e.model===r?.model)?.p;
  const conv=g.convergence.find(c=>c.n_fine===n);
  const title=r?models[r.model].label:'모델을 선택하세요';
  const data=panel?[
    {label:'축변형률 오차',value:r?signed(r['e_x[%]']):'—',unit:'%',caption:`${title} · n = ${n}`,featured:true},
    {label:'횡반력비 R_y',value:r?fmt(r.R_y,4):'—',caption:'정확해 목표값 = 1.0000'},
    {label:'관측 수렴차수',value:r?.model==='diagonal'&&conv?fmt(conv['p(|e_x|)'],3):'—',caption:r?.model==='diagonal'?'연속 두 격자의 |e_x| 기준':'대각 스프링 AEM에서 제공'}
  ]:[
    {label:'수평 변위 u_x',value:r?fmt(r.u_x_mm,4):'—',unit:'mm',caption:`${title} · n = ${n}`,featured:true},
    {label:'Q4 기준 대비 오차',value:r?signed(r.error_pct):'—',unit:'%',caption:`Q4 기준 ${fmt(g.q4Reference,6)} mm`},
    {label:'관측 수렴차수',value:Number.isFinite(p)?fmt(p,3):'—',caption:Number.isFinite(p)?`${title} · 3격자 외삽`:'외삽 수렴차수 없음'}
  ];
  $('#metrics').innerHTML=data.map(d=>`<article class="metric-card ${d.featured?'featured':''}"><div class="metric-label">${d.featured?'<span class="dot"></span>':''}${d.label}</div><div class="metric-value">${d.value}${d.unit?`<small>${d.unit}</small>`:''}</div><div class="metric-caption">${esc(d.caption)}</div></article>`).join('');
}

function renderChart(){
  const g=group(),metric=metricsFor().find(m=>m.key===state.metric),panel=state.report.caseType==='panel';
  const rows=visibleRows(),isError=['e_x[%]','error_pct','1-R_y','residual'].includes(state.metric);
  $('#log-toggle').disabled=!isError;if(!isError)$('#log-toggle').checked=false;
  const log=$('#log-toggle').checked;
  $('#chart-title').textContent=metric.label+(state.metric==='u_x_mm'?' 수렴 곡선':state.metric==='e_x[%]'?'와 격자 수렴':'와 격자 수렴');
  $('#chart-note').textContent=log?'세로축: 오차의 절댓값을 로그 눈금으로 표시. 0은 로그 축에서 제외됩니다.':metric.description;
  const reference=Number.isFinite(metric.target)&&!log?metric.target:null;
  $('#chart-legend').innerHTML=Object.entries(models).filter(([m])=>state.enabled[m]).map(([m,x])=>`<span class="legend-item"><i class="legend-line ${m==='diagonal'?'diag-line':'std-line'}"></i>${x.label}</span>`).join('')+(reference!==null?`<span class="legend-item"><i class="legend-line ref-line"></i>${state.metric==='u_x_mm'?'Q4 기준':state.metric==='epsilon_x'?'정확해':'목표값'}</span>`:'');
  const W=Math.round($('#chart-wrap').clientWidth)||800,H=W<400?300:330,L=W<400?55:70,R=20,T=25,B=64;
  $('#main-chart').setAttribute('viewBox',`0 0 ${W} ${H}`);
  const ns=[...new Set(g.rows.map(r=>r.n))].sort((a,b)=>a-b),xmin=Math.log2(ns[0]),xmax=Math.log2(ns.at(-1));
  const x=n=>xmin===xmax?(L+W-R)/2:L+(Math.log2(n)-xmin)/(xmax-xmin)*(W-L-R);
  const val=r=>log?Math.log10(Math.abs(r[state.metric])):r[state.metric];
  const plotted=rows.filter(r=>Number.isFinite(val(r)));
  let vals=plotted.map(val);if(reference!==null)vals.push(reference);
  if(!vals.length)vals=[0,1];
  let min=Math.min(...vals),max=Math.max(...vals);
  const span=max-min||Math.max(Math.abs(max)*.1,1);min-=span*.12;max+=span*.14;
  if(!log&&min<0&&Math.min(...vals)>=0)min=0;
  if(log){min=Math.floor(min);max=Math.ceil(max);if(min===max)max=min+1;}
  const y=v=>H-B-(v-min)/(max-min)*(H-T-B);
  const tick=v=>{if(log)return `10${superScript(Math.round(v))}`;const a=Math.abs(v);if(a!==0&&(a<.001||a>=10000))return v.toExponential(1);return fmt(v,a>=10?1:a>=1?2:3)};
  let svg=`<title id="chart-svg-title">ν=${state.nu} ${metric.label}의 격자별 표준 및 대각 스프링 AEM 비교</title><desc>수치는 아래 상세 결과 표에서도 확인할 수 있습니다. 가로축은 격자 n의 로그 간격입니다.</desc>`;
  const ticks=log?Array.from({length:Math.max(1,Math.floor(max)-Math.ceil(min)+1)},(_,i)=>Math.ceil(min)+i):Array.from({length:5},(_,i)=>min+(max-min)*i/4);
  ticks.forEach(v=>{svg+=`<line x1="${L}" y1="${y(v)}" x2="${W-R}" y2="${y(v)}" stroke="#d6d6d0" stroke-width="1"/><text x="${L-15}" y="${y(v)+4}" text-anchor="end" fill="#666864" font-size="13">${esc(tick(v))}</text>`});
  ns.forEach(n=>{svg+=`<line x1="${x(n)}" y1="${T}" x2="${x(n)}" y2="${H-B}" stroke="#e2e2dc"/><text x="${x(n)}" y="${H-B+27}" text-anchor="middle" fill="#666864" font-size="13">${n}</text>`});
  svg+=`<text x="${L}" y="12" fill="#666864" font-size="12">${log?'|오차|':metric.unit?`${esc(metric.label)} [${metric.unit}]`:esc(metric.label)}</text><text x="${(L+W-R)/2}" y="${H-10}" text-anchor="middle" fill="#666864" font-size="13">한 변의 요소 수 n · 로그 간격</text>`;
  if(reference!==null){svg+=`<line x1="${L}" y1="${y(reference)}" x2="${W-R}" y2="${y(reference)}" stroke="#8f918c" stroke-dasharray="5 5" stroke-width="1.5"/>`;if(state.metric==='u_x_mm')svg+=`<text x="${W-R-4}" y="${y(reference)-10}" text-anchor="end" fill="#666864" font-size="12">Q4 ${fmt(reference,4)} mm</text>`;}
  Object.entries(models).forEach(([model,m])=>{
    const data=plotted.filter(r=>r.model===model).sort((a,b)=>a.n-b.n);if(!data.length)return;
    svg+=`<path d="${data.map((r,i)=>`${i?'L':'M'} ${x(r.n)} ${y(val(r))}`).join(' ')}" fill="none" stroke="${m.color}" stroke-width="2.5" stroke-linejoin="round"/>`;
    data.forEach(r=>{const selected=state.mesh!=='all'&&r.n===Number(state.mesh);if(selected)svg+=`<circle cx="${x(r.n)}" cy="${y(val(r))}" r="10" fill="${m.color}" opacity=".12"/>`;
      svg+=`<circle class="chart-point" data-model="${model}" data-n="${r.n}" tabindex="0" role="img" aria-label="${m.label}, n=${r.n}, ${esc(metric.label)} ${r[state.metric]} ${metric.unit}" cx="${x(r.n)}" cy="${y(val(r))}" r="4.5" fill="#fff" stroke="${m.color}" stroke-width="2.3"/>`;
    });
  });
  if(!rows.length)svg+=`<text x="${W/2}" y="150" text-anchor="middle" fill="#666864" font-size="12">비교할 모델을 선택하세요.</text>`;
  else if(!plotted.length)svg+=`<text x="${W/2}" y="150" text-anchor="middle" fill="#666864" font-size="12">표시할 0이 아닌 오차가 없습니다.</text>`;
  $('#main-chart').innerHTML=svg;
  const tooltip=$('#chart-tooltip');tooltip.hidden=true;
  $$('.chart-point').forEach(point=>{
    const show=()=>{
      const r=g.rows.find(r=>r.model===point.dataset.model&&r.n===Number(point.dataset.n));
      tooltip.innerHTML=`<strong>${models[r.model].label}</strong><br>n = ${r.n} × ${r.n}<br>${esc(metric.label)}: ${['epsilon_x','residual'].includes(state.metric)?exp(r[state.metric]):signed(r[state.metric],6)} ${metric.unit}`;
      tooltip.hidden=false;
      const box=point.getBoundingClientRect(),wrap=$('#chart-wrap').getBoundingClientRect();
      tooltip.style.left=Math.max(0,Math.min(wrap.width-tooltip.offsetWidth,box.left-wrap.left+12))+'px';tooltip.style.top=Math.max(0,box.top-wrap.top-tooltip.offsetHeight-8)+'px';
    };
    point.addEventListener('mouseenter',show);point.addEventListener('focus',show);point.addEventListener('mouseleave',()=>tooltip.hidden=true);point.addEventListener('blur',()=>tooltip.hidden=true);
    point.addEventListener('click',()=>{state.mesh=point.dataset.n;$('#mesh-select').value=state.mesh;renderMetrics();renderSecondary();renderTable();renderChart()});
    point.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();point.dispatchEvent(new Event('click'))}});
  });
}
function superScript(s){return String(s).split('').map(c=>({'-':'⁻','0':'⁰','1':'¹','2':'²','3':'³','4':'⁴','5':'⁵','6':'⁶','7':'⁷','8':'⁸','9':'⁹'}[c]??c)).join('')}

function renderSecondary(){
  const g=group(),r=preferredRow(),n=selectedMesh(),target=$('#secondary-card');
  if(state.report.caseType==='panel'){
    target.innerHTML=`<div class="card-heading"><h2>횡반력과 평형 잔차</h2><span class="detail-label">n = ${n}</span></div><p>${r?models[r.model].label:'선택한 모델 없음'} · 상·하단 반력은 평형 상태에서 크기가 같고 부호가 반대입니다.</p><div class="secondary-values"><div><label>상단 반력 R_top</label><strong>${r?exp(r['R_top[N]']):'—'}<small>N</small></strong></div><div><label>하단 반력 R_bottom</label><strong>${r?exp(r['R_bottom[N]']):'—'}<small>N</small></strong></div><div><label>상대 평형 잔차</label><strong>${r?exp(r.residual):'—'}</strong></div></div>`;return;
  }
  const data=g.samePoint.filter(x=>x.n===n&&state.enabled[x.model]);
  if(!data.length){
    const extras=g.extrapolation.filter(e=>state.enabled[e.model]);
    target.innerHTML=`<div class="card-heading"><h2>AEM 외삽 결과</h2>${extras.length?'<span class="detail-label">3격자 비교</span>':''}</div>${extras.length?extras.map(e=>`<p><b>${models[e.model].label}</b> · 극한 변위 ${fmt(e.u_limit_mm,6)} mm · 기준 대비 ${signed(e.limit_error_pct,4)}%</p>`).join(''):'<p>이 파일에는 동일 위치 Q4 보조 비교 또는 표시할 외삽 결과가 없습니다.</p>'}`+wallDetails();return;
  }
  const max=Math.max(...data.map(r=>Math.abs(r.matched_pct)+Math.abs(r.position_pp)),.00001);
  target.innerHTML=`<div class="card-heading"><h2>오차를 나누어 보면</h2><span class="detail-label">동일 위치 Q4 · n = ${n}</span></div><p>보조 비교의 총 차이 = 동일 위치 차이 + 평가 위치 차이</p>${data.map(r=>`<div class="decomposition-row"><span>${models[r.model].label}</span><div class="bar-track" role="img" aria-label="${models[r.model].label}: 동일 위치 ${signed(r.matched_pct)}%, 평가 위치 ${signed(r.position_pp)}%p, 총 차이 ${signed(r.total_pct)}%"><span class="bar-matched" style="width:${Math.abs(r.matched_pct)/max*100}%" title="동일 위치 ${r.matched_pct}%"></span><span class="bar-position" style="width:${Math.abs(r.position_pp)/max*100}%" title="평가 위치 ${r.position_pp}%p"></span></div><strong>${signed(r.total_pct)}%</strong></div>`).join('')}<div class="mini-legend"><span><i style="background:#7f9a95"></i>동일 위치 차이 matched_pct</span><span><i style="background:#d6a37f"></i>평가 위치 차이 position_pp</span></div><p>막대 길이는 각 성분의 절댓값입니다. 분모는 최세밀 Q4 꼭짓점 변위이며, 위 차트의 외삽 기준과 다릅니다.</p>`+wallDetails();
}
function wallDetails(){
  const g=group();
  const table=(title,headers,rows)=>`<details class="result-details"><summary>${title}</summary><div class="table-scroll"><table><thead><tr>${headers.map(h=>`<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(v=>`<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
  let content=table('Q4 기준해 · 격자별 수평 변위',['격자 n','DOF','꼭짓점 변위 [mm]'],g.q4.map(r=>[r.n,fmt(r.DOF,0),fmt(r.u_corner_mm,9)]));
  if(g.extrapolation.length)content+=table('AEM 외삽 · 극한 변위와 수렴차수',['모델','p','극한 변위 [mm]','기준 대비 [%]'],g.extrapolation.filter(r=>state.enabled[r.model]).map(r=>[models[r.model].label,fmt(r.p,6),fmt(r.u_limit_mm,9),signed(r.limit_error_pct,6)]));
  if(g.samePoint.length)content+=table('동일 위치 Q4 · 보조 비교 수치',['모델','n','x [m]','y [m]','Q4 중심 [mm]','총 차이 [%]','동일 위치 [%]','평가 위치 [%p]'],g.samePoint.filter(r=>state.enabled[r.model]).map(r=>[models[r.model].label,r.n,r.x_m,r.y_m,fmt(r.Q4_center_mm,9),signed(r.total_pct,6),signed(r.matched_pct,6),signed(r.position_pp,6)]));
  return content;
}
function renderContext(){
  const input=state.report.input,panel=state.report.caseType==='panel';
  $('#case-pill').textContent=panel?'PANEL':'WALL';
  $('#schematic').innerHTML=schematic(panel);
  $('#model-caption').innerHTML=panel?'구속 일축재하 패널<br>좌측 수평 구속 · 상·하단 연직 구속':'횡력을 받는 벽체<br>하단 강체 요소 행 고정 · 우측 수평 재하';
  const fields=[['모델 크기',`${input.width_m} × ${input.height_m} m`],['면외 두께',`${input.thickness_m} m`],['탄성계수 E',`${input.e_gpa} GPa`],['표면력 q',`${input.traction_mpa} MPa`],['포아송비 ν',nuLabel(state.nu)],['면당 스프링 쌍',`${input.springs_per_face??5} 쌍`]];
  $('#conditions').innerHTML=fields.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
  $('#input-raw').textContent=Object.entries(input).map(([k,v])=>`${k} = ${v}`).join('\n');
  $('#reading-title').textContent=panel?'목표값은 0과 1':'같은 위치, 다른 기준';
  $('#reading-text').textContent=panel?'축변형률 오차 e_x는 0%, 횡반력비 R_y는 1에 가까울수록 정확해에 접근합니다. 격자 세분화에 따른 두 지표를 함께 확인하세요.':'AEM은 요소 중심, Q4 기준은 꼭짓점에서 평가합니다. 동일 위치 보조 비교로 위치 차이의 영향을 확인하세요.';
}
function schematic(panel){
  const input=state.report.input;
  let grid='';for(let i=0;i<=8;i++){const p=43+i*15;grid+=`<path d="M ${p} 28 V 148 M 43 ${28+i*15} H 163" fill="none" stroke="#9a9c96" stroke-width=".7"/>`}
  let supports='';for(let i=0;i<9;i++){const x=43+i*15;supports+=`<path d="M ${x} 151 l -5 8 h 10 Z" fill="#151515" stroke="#151515" stroke-width=".7"/>`;if(panel)supports+=`<path d="M ${x} 25 l -5 -8 h 10 Z" fill="#151515" stroke="#151515" stroke-width=".7"/>`}
  if(panel)for(let i=0;i<8;i++)supports+=`<path d="M 40 ${35+i*15} l -8 -4 v 8 Z" fill="#151515" stroke="#151515" stroke-width=".7"/>`;
  let force='';for(let i=0;i<5;i++)force+=`<path d="M 167 ${40+i*23} h 24 l -5 -3 m 5 3 -5 3" stroke="#ff5a1f" stroke-width="1.6" fill="none"/>`;
  return `<svg viewBox="0 0 230 195" role="img" aria-label="${panel?'패널':'벽체'} 하중 및 지지조건 도식. 변형 결과가 아닙니다."><rect x="43" y="28" width="120" height="120" fill="#fafaf7"/>${grid}<rect x="43" y="28" width="120" height="120" fill="none" stroke="#151515" stroke-width="1.2"/>${force}${supports}<path d="M 38 164 H 169" stroke="#8f918c"/><text x="182" y="25" fill="#b23a08" font-size="11">q = ${esc(input.traction_mpa)} MPa</text><path d="M 43 179 H 163 m -120 -3 v 6 m 120 -6 v 6" stroke="#8f918c"/><text x="103" y="192" text-anchor="middle" fill="#666864" font-size="11">${esc(input.width_m)} m</text><text x="14" y="94" fill="#666864" font-size="11" transform="rotate(-90 14 94)">${esc(input.height_m)} m</text><circle cx="157" cy="35" r="3" fill="#ff5a1f"/><text x="111" y="77" fill="#666864" font-size="11" text-anchor="middle">정사각 격자</text><text x="111" y="94" fill="#666864" font-size="10" text-anchor="middle">지지·하중 도식</text></svg>`;
}

function renderTable(){
  const panel=state.report.caseType==='panel';
  const columns=panel?[
    ['model','모델',v=>models[v].label],['n','격자 n',v=>`${v} × ${v}`],['epsilon_x','축변형률 ε_x',exp],['e_x[%]','오차 e_x [%]',v=>signed(v,6)],['R_y','횡반력비 R_y',v=>fmt(v,8)],['1-R_y','1 − R_y',v=>fmt(v,8)],['sigma_y[MPa]','σ_y [MPa]',v=>exp(v)],['R_top[N]','R_top [N]',exp],['R_bottom[N]','R_bottom [N]',exp],['residual','잔차',exp]
  ]:[['model','모델',v=>models[v].label],['n','격자 n',v=>`${v} × ${v}`],['DOF','자유도 DOF',v=>fmt(v,0)],['u_x_mm','수평 변위 [mm]',v=>fmt(v,9)],['error_pct','Q4 대비 오차 [%]',v=>signed(v,6)]];
  const rows=[...visibleRows()].sort((a,b)=>{const av=a[state.sort],bv=b[state.sort];return (typeof av==='string'?av.localeCompare(bv):av-bv)*state.direction||(a.model.localeCompare(b.model))});
  $('#row-count').textContent=`${rows.length}개`;
  $('#table-wrap').innerHTML=`<table><caption class="sr-only">ν=${state.nu} ${panel?'패널':'벽체'} 격자별 해석 수치</caption><thead><tr>${columns.map(([key,label])=>`<th scope="col" aria-sort="${state.sort===key?(state.direction>0?'ascending':'descending'):'none'}"><button data-sort="${key}">${esc(label)}${state.sort===key?(state.direction>0?' ▴':' ▾'):''}</button></th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr class="${state.mesh!=='all'&&r.n===Number(state.mesh)?'highlight':''}">${columns.map(([key,,f])=>`<td>${key==='model'?`<span class="table-model"><i style="background:${models[r.model].color}"></i>${models[r.model].label}</span>`:esc(f(r[key]))}</td>`).join('')}</tr>`).join('')||`<tr><td colspan="${columns.length}">표시할 모델을 선택하세요.</td></tr>`}</tbody></table>`;
  $('#table-note').textContent=panel?`ν = ${nuLabel(state.nu)} · 정확해 ε_x = ${exp(group().epsilonRef)} · σ_y = ${fmt(group().sigmaRef,3)} MPa`:`ν = ${nuLabel(state.nu)} · Q4 기준 ${fmt(group().q4Reference,9)} mm · DOF는 구속 전 자유도 수`;
}

$('#nu-options').addEventListener('click',e=>{const b=e.target.closest('[data-nu]');if(b){state.nu=Number(b.dataset.nu);render()}});
document.addEventListener('aem:nu-change',e=>{
  const nu=e.detail?.nu;
  if(state.report&&nu!==state.nu&&state.report.groups.some(g=>g.nu===nu)){state.nu=nu;render()}
});
$('#metric-select').addEventListener('change',e=>{state.metric=e.target.value;renderChart()});
$('#dataset-select').addEventListener('change',e=>{if(e.target.value!=='custom')loadExample(e.target.value)});
// The case cells of the first screen: show that case, then go to the simulation.
const toSection=id=>document.getElementById(id).scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'});
$$('.case-nav').forEach(b=>b.addEventListener('click',async()=>{await loadExample(b.dataset.case);toSection('field-source')}));
$('#hero-start')?.addEventListener('click',()=>toSection('field-source'));
$('#hero-compare')?.addEventListener('click',()=>toSection('report-heading'));
// Free tension is a case of the simulation only (no result file), so it is chosen there.
$('#hero-free')?.addEventListener('click',()=>{$('#simulation [data-case-key="free"]')?.click();toSection('field-source')});
for(const model of Object.keys(models))$(`#${model}-toggle`).addEventListener('change',e=>{state.enabled[model]=e.target.checked;renderMetrics();renderChart();renderSecondary();renderTable()});
$('#log-toggle').addEventListener('change',renderChart);
$('#mesh-select').addEventListener('change',e=>{state.mesh=e.target.value;renderMetrics();renderChart();renderSecondary();renderTable()});
$('#table-wrap').addEventListener('click',e=>{const b=e.target.closest('[data-sort]');if(!b)return;if(state.sort===b.dataset.sort)state.direction*=-1;else{state.sort=b.dataset.sort;state.direction=1}renderTable()});
$('#show-input').addEventListener('click',()=>{const raw=$('#input-raw');raw.hidden=!raw.hidden;$('#show-input').innerHTML=`${raw.hidden?'전체 입력 조건 보기':'입력 조건 접기'} <span>${raw.hidden?'＋':'−'}</span>`});
$('#download-raw').addEventListener('click',()=>{if(state.report)download(state.report.raw,state.report.fileName||'aem_results.txt')});
$('#export-csv').addEventListener('click',()=>{if(state.report){download(reportToCSV(state.report),(state.report.fileName||'aem_results.txt').replace(/\.txt$/i,'')+'.csv','text/csv;charset=utf-8');showToast('전체 포아송비의 결과를 CSV로 저장했습니다.')}});
$('#save-chart').addEventListener('click',()=>{const svg=$('#main-chart').cloneNode(true);svg.setAttribute('xmlns','http://www.w3.org/2000/svg');const bounds=svg.getAttribute('viewBox').split(' ');svg.setAttribute('width',bounds[2]);svg.setAttribute('height',bounds[3]);svg.querySelectorAll('[tabindex]').forEach(p=>p.removeAttribute('tabindex'));download(new XMLSerializer().serializeToString(svg),`aem_${state.report.caseType}_nu${state.nu}_${state.metric.replace(/[^a-z0-9_-]/gi,'')}.svg`,'image/svg+xml;charset=utf-8');showToast('차트를 SVG로 저장했습니다.')});

async function importFile(file){
  if(!file)return;
  if(file.size>2*1024*1024){error('파일이 너무 큽니다. 2 MB 이하의 결과 TXT를 선택하세요.');return;}
  ++state.loading;
  try{const report=parseReport(await file.text(),file.name);useReport(report);showToast('해석 결과를 가져왔습니다.')}catch(e){error(`파일을 가져오지 못했습니다. ${e.message}`)}
  $('#file-input').value='';
}
$('#import-button').addEventListener('click',()=>$('#file-input').click());
$('#file-input').addEventListener('change',e=>importFile(e.target.files[0]));
const fieldInput = $('#field-input');
const fieldImportButton = $('#field-import-button');
const fieldResetButton = $('#field-reset-button');
const fieldError = $('#field-error');
const fieldSource = $('#field-source span');

fieldImportButton.addEventListener('click', () => fieldInput.click());
fieldInput.addEventListener('change', async () => {
  const file = fieldInput.files[0];
  fieldInput.value = '';
  if (!file) return;
  fieldImportButton.disabled = true;
  fieldResetButton.disabled = true;
  fieldError.hidden = true;
  try {
    const data = await readFieldFile(file);
    await setSimulationData(data, {fileName:file.name});
    fieldSource.textContent = file.name;
    fieldResetButton.hidden = false;
    showToast('변위장을 불러왔습니다. 타임라인을 움직여 재생하세요.');
  } catch (err) {
    fieldError.textContent = '변위장을 열지 못했습니다. ' + err.message;
    fieldError.hidden = false;
  } finally {
    fieldImportButton.disabled = false;
    fieldResetButton.disabled = false;
  }
});
fieldResetButton.addEventListener('click', async () => {
  fieldImportButton.disabled = true;
  fieldResetButton.disabled = true;
  fieldError.hidden = true;
  try {
    await setSimulationData(null);
    fieldSource.textContent = '기본 예제';
    fieldResetButton.hidden = true;
    fieldImportButton.disabled = false;
    fieldImportButton.focus();
  } catch (err) {
    fieldError.textContent = '기본 예제를 읽지 못했습니다. ' + err.message;
    fieldError.hidden = false;
  } finally {
    fieldImportButton.disabled = false;
    fieldResetButton.disabled = false;
  }
});
$('#drop-zone').addEventListener('dragover',e=>{e.preventDefault();$('#drop-zone').classList.add('dragover')});
$('#drop-zone').addEventListener('dragleave',()=>$('#drop-zone').classList.remove('dragover'));
$('#drop-zone').addEventListener('drop',e=>{e.preventDefault();$('#drop-zone').classList.remove('dragover');importFile(e.dataTransfer.files[0])});

// The guide is a page of its own (guide.html); the ? and the note link go there.
function openInput(preset){
  const dialog=$('#input-dialog');
  if(dialog.open)return;
  if(runJob?.state==='running'||runActionPending){
    dialog.showModal();
    $('#run-progress').scrollIntoView({block:'nearest'});
    return;
  }
  if(state.report){
    const f=$('#input-form').elements,i=state.report.input;
    f.case.value=state.report.caseType;f.size.value=i.width_m;f.thickness.value=i.thickness_m;
    f.e.value=i.e_gpa;f.traction.value=i.traction_mpa;f.nus.value=i.poisson_ratios;
    f.meshes.value=i.aem_meshes;f.springs.value=i.springs_per_face||5;f.fem.value=i.fem_meshes||'50, 100, 200';
    f.extrap.value=i.aem_extrapolation||'none';f.same.value=i.same_point||'yes';
  }
  if(preset==='quick'){$('#preset-select').value='quick';applyPreset()}
  else {syncPreset();updateForm()}
  $('#run-progress').hidden=true;
  dialog.showModal();
}
$('#input-open').addEventListener('click',openInput);
const sections={simulation:'field-source',overview:'report-heading',table:'data-table'};
$$('[data-nav]').forEach(button=>button.addEventListener('click',()=>{
  const destination=button.dataset.nav;
  if(destination==='input')return openInput();
  $('[data-nav].active')?.classList.remove('active');
  button.classList.add('active');
  document.getElementById(sections[destination]).scrollIntoView({
    behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',
    block:'start'
  });
}));
let navFrame=0;
function syncNav(){
  navFrame=0;
  const line=innerHeight*.35,atEnd=innerHeight+scrollY>=document.documentElement.scrollHeight-2;
  let current='simulation';
  for(const [key,id] of Object.entries(sections)){if(document.getElementById(id).getBoundingClientRect().top<=line)current=key}
  if(atEnd)current=Object.keys(sections).at(-1);
  $$('[data-nav]').forEach(b=>b.classList.toggle('active',b.dataset.nav===current));
}
const queueNavSync=()=>{navFrame||=requestAnimationFrame(syncNav)};
addEventListener('scroll',queueNavSync,{passive:true});
// Sections also move without a scroll event, e.g. when the simulation finishes loading.
new ResizeObserver(queueNavSync).observe(document.body);
$$('.close-dialog').forEach(b=>b.addEventListener('click',()=>b.closest('dialog').close()));
$$('dialog').forEach(d=>d.addEventListener('click',e=>{if(e.target===d){const r=d.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close()}}));

function buildConfig(){
  const f=$('#input-form').elements;
  const positive=(v,label)=>{const n=Number(v);if(!Number.isFinite(n)||n<=0)throw new Error(`${label}: 유한한 양수를 입력하세요.`);return n};
  const list=(v,label,integer=false)=>{const a=v.split(',').map(s=>s.trim());if(!a.length||a.some(x=>!x))throw new Error(`${label}: 쉼표로 값을 구분하세요.`);const ns=a.map(Number);if(ns.some(n=>!Number.isFinite(n)||(integer&&(!Number.isSafeInteger(n)||n<2))))throw new Error(`${label}: ${integer?'2 이상 9,007,199,254,740,991 이하의 정수':'숫자'}를 입력하세요.`);if(new Set(ns).size!==ns.length)throw new Error(`${label}: 중복된 값을 제거하세요.`);if(integer&&ns.some((n,i)=>i&&n<=ns[i-1]))throw new Error(`${label}: 오름차순으로 입력하세요.`);return ns};
  const triplet=(a,label)=>{if(a.length!==3||a[1]!==a[0]*2||a[2]!==a[1]*2)throw new Error(`${label}: n, 2n, 4n 형태의 세 격자를 입력하세요.`)};
  const size=positive(f.size.value,'한 변 길이'),t=positive(f.thickness.value,'두께'),e=positive(f.e.value,'탄성계수'),q=positive(f.traction.value,'표면력');
  const nus=list(f.nus.value,'포아송비');if(nus.some(n=>n<=0||n>=1/3))throw new Error('포아송비는 0보다 크고 1/3보다 작아야 합니다.');
  if(!Number.isFinite(e*1e9)||!Number.isFinite(q*1e6))throw new Error('탄성계수 또는 표면력이 해석기에서 처리할 수 있는 수치 범위를 초과합니다.');
  const meshes=list(f.meshes.value,'AEM 격자',true),springs=Number(f.springs.value);if(!Number.isSafeInteger(springs)||springs<2)throw new Error('스프링 쌍은 안전한 범위의 2 이상 정수여야 합니다.');
  const lines=[`case = ${f.case.value}`,`width_m = ${size}`,`height_m = ${size}`,`thickness_m = ${t}`,`e_gpa = ${e}`,`traction_mpa = ${q}`,`poisson_ratios = ${nus.join(', ')}`,`aem_meshes = ${meshes.join(', ')}`,`springs_per_face = ${springs}`];
  if(f.case.value==='wall'){
    const fem=list(f.fem.value,'Q4 격자',true);triplet(fem,'Q4 격자');
    let extrap='none';if(f.extrap.value.trim().toLowerCase()!=='none'&&f.extrap.value.trim()){const ex=list(f.extrap.value,'AEM 외삽 격자',true);triplet(ex,'AEM 외삽 격자');if(ex.some(n=>!meshes.includes(n)))throw new Error('외삽 격자는 AEM 격자 목록에 모두 포함되어야 합니다.');extrap=ex.join(', ')}
    lines.push(`fem_meshes = ${fem.join(', ')}`,`aem_extrapolation = ${extrap}`,`same_point = ${f.same.value}`);
  }
  return lines.join('\n')+'\n';
}
function updateForm(){
  $$('.wall-field').forEach(e=>e.hidden=$('#input-form').elements.case.value==='panel');
  updateRunOptions();
  try{$('#config-preview').textContent=buildConfig();$('#form-error').hidden=true;return true}catch(e){$('#config-preview').textContent='입력 조건을 확인해 주세요.';$('#form-error').textContent=e.message;$('#form-error').hidden=false;return false}
}
// The preset selector always names what the fields currently hold: a preset
// from presets.js (the original example inputs) or '직접 입력'.
function formValues(){
  const f=$('#input-form').elements;
  return Object.fromEntries(['size','thickness','e','traction','springs','nus','meshes','fem','extrap','same'].map(key=>[key,f[key].value]));
}
function syncPreset(){$('#preset-select').value=matchPreset($('#input-form').elements.case.value,formValues())}
function applyPreset(){
  const f=$('#input-form').elements,preset=PRESETS[$('#preset-select').value]?.[f.case.value];
  if(preset){
    for(const key of ['size','thickness','e','traction','springs'])f[key].value=preset[key];
    f.nus.value=preset.nus.join(', ');f.meshes.value=preset.meshes.join(', ');
    if(preset.fem){f.fem.value=preset.fem.join(', ');f.extrap.value=preset.extrap.join(', ');f.same.value=preset.same}
  }
  updateForm();
}
$('#input-form').addEventListener('input',e=>{if(e.target.id!=='preset-select'&&e.target.name!=='case')syncPreset();updateForm()});
$('#input-form').elements.case.addEventListener('change',()=>{applyPreset();syncPreset()});
$('#preset-select').addEventListener('change',applyPreset);
$('#input-form').addEventListener('submit',e=>{e.preventDefault();if(runJob?.state==='running'||runActionPending||!updateForm())return;download(buildConfig(),`my_${$('#input-form').elements.case.value}.txt`);showToast(appInfo?'입력 TXT를 저장했습니다.':'입력 TXT를 저장했습니다. Python으로 계산한 결과를 가져오세요.');$('#input-dialog').close()});

// ----- Desktop app: run the solver from this page --------------------------
// app/aem_app.py serves the site with a <meta name="aem-app"> tag. Only then
// does the page talk to it: it posts the input shown in the dialog, follows the
// solver's output, and opens the result table and the displacement field the
// solver wrote, the same way the two "open" buttons do.
const api=async(path,body)=>{
  const response=await fetch('api/'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json','X-AEM-Token':appInfo?.token||''},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error||`앱 서버 오류 (${response.status})`);
  return data;
};
function updateRunOptions(){
  if(!appInfo)return;
  const f=$('#input-form').elements,select=$('#run-mesh'),before=Number(select.value);
  const meshes=[...new Set(f.meshes.value.split(',').map(v=>Number(v.trim())).filter(n=>Number.isInteger(n)&&n>=2&&n<=appInfo.maxPlaybackMesh))];
  select.replaceChildren(...meshes.map(n=>new Option(`${n} × ${n}`,n)));
  // Keep the choice; otherwise the finest mesh that still plays smoothly.
  select.value=meshes.includes(before)?before:(meshes.filter(n=>n<=40).at(-1)??meshes[0]??'');
  $('#run-free-label').hidden=f.case.value!=='panel';
  const heavy=Math.max(0,...meshes)>=160||(f.case.value==='wall'&&Math.max(0,...f.fem.value.split(',').map(Number).filter(Number.isFinite))>=200);
  $('#run-hint').textContent=heavy?'가장 조밀한 격자까지 풀면 몇 분 걸릴 수 있습니다. 처음에는 ‘빠른 실행’ 설정으로 확인해 보세요.':'완료한 결과는 바로 열리며, 나중에 ‘최근 해석’에서 다시 볼 수 있습니다.';
}
function lockRunInputs(locked){
  $$('#input-form .form-grid input, #input-form .form-grid select, #run-mesh, #run-free, #save-input')
    .forEach(control=>{control.disabled=locked});
}
function showRun(job){
  const running=job.state==='running';
  const progress=$('#run-progress'),stage=$('#run-stage');
  progress.hidden=false;
  progress.dataset.state=job.state;
  const label=job.state==='error'?'해석을 마치지 못했습니다':job.state==='cancelled'?'해석을 중단했습니다':job.state==='done'?'해석 완료':`${job.stage} 중`;
  if(stage.textContent!==label)stage.textContent=label;
  $('#run-time').textContent=`${job.seconds.toFixed(running?0:1)}초`;
  $('#run-analysis').textContent=running?'해석 중단':'해석 실행';
  lockRunInputs(running);
}
async function followRun(id){
  const log=$('#run-log');let read=0;
  log.textContent='';
  for(;;){
    let job;
    try{job=await api(`jobs/${id}?since=${read}`)}catch(e){runJob=null;showRun({state:'error',seconds:0});$('#form-error').textContent='앱과 연결이 끊겼습니다. '+e.message;$('#form-error').hidden=false;return}
    if(job.log.length){log.textContent+=job.log.join('\n')+'\n';log.scrollTop=log.scrollHeight}
    read=job.logLength;runJob=job;showRun(job);
    if(job.state!=='running'){runJob=null;return finishRun(job)}
    await new Promise(resolve=>setTimeout(resolve,700));
  }
}
function openFinishedAnalysis(job,fromHistory=false){
  const resultName=`${job.name}_results.txt`, fieldName=`${job.name}_field.json`;
  const report=parseReport(job.results,resultName), field=parseFieldData(job.field);
  ++state.loading;
  useReport(report);
  setSimulationData(field,{fileName:fieldName});
  fieldSource.textContent=fieldName;
  fieldResetButton.hidden=false;fieldError.hidden=true;
  $('#file-description').textContent=fromHistory?'최근 해석에서 엶':`앱에서 방금 계산 · ${job.seconds.toFixed(1)}초`;
  showToast(fromHistory?'저장된 결과와 변위장을 열었습니다.':'해석을 마쳤습니다. 결과와 변위장을 열었습니다.');
  requestAnimationFrame(()=>toSection('field-source'));
}
function finishRun(job){
  if(job.state==='error'){$('#form-error').textContent=(job.error||'').replace(/^오류:\s*/,'')||'해석기가 오류로 멈췄습니다. 아래 출력을 확인하세요.';$('#form-error').hidden=false;return}
  if(job.state!=='done')return;
  try{
    openFinishedAnalysis(job);
    $('#input-dialog').close();
  }catch(e){$('#form-error').textContent='계산은 끝났지만 결과를 열지 못했습니다. '+e.message;$('#form-error').hidden=false;if(!$('#input-dialog').open)$('#input-dialog').showModal()}
}
$('#run-analysis').addEventListener('click',async()=>{
  if(runActionPending)return;
  const activeJob=runJob?.state==='running'?runJob:null;
  if(!activeJob&&!updateForm())return;
  const button=$('#run-analysis'),mesh=Number($('#run-mesh').value),f=$('#input-form').elements;
  const input=activeJob?null:buildConfig(),free=f.case.value==='panel'&&$('#run-free').checked;
  runActionPending=true;
  button.disabled=true;
  lockRunInputs(true);
  $('#form-error').hidden=true;
  try{
    if(activeJob){await api(`jobs/${activeJob.id}/cancel`,{});return}
    const job=await api('run',{input,mesh,free});
    runJob=job;showRun(job);$('#run-progress').scrollIntoView({block:'nearest'});followRun(job.id);
  }catch(e){$('#form-error').textContent=e.message;$('#form-error').hidden=false}
  finally{runActionPending=false;button.disabled=false;lockRunInputs(runJob?.state==='running')}
});
async function connectApp(){
  if(!document.querySelector('meta[name="aem-app"]'))return;
  try{appInfo=await api('status')}catch{appInfo=null;return}
  document.documentElement.classList.add('is-app');
  const solver=appInfo.solver||{},ready=solver.numpy&&solver.scipy;
  $('#run-panel').hidden=false;$('#run-analysis').hidden=false;$('#run-analysis').disabled=!ready;
  $('#save-input').classList.replace('primary','secondary');
  $('#input-title').textContent='해석 실행';
  $('#input-intro').textContent=ready?'예제를 고르거나 해석 조건을 입력하세요. 계산이 끝나면 결과표와 변위장을 함께 엽니다.':'해석기를 불러오지 못했습니다. 앱을 다시 시작한 뒤에도 문제가 계속되면 설치 파일을 확인하세요.';
  $('[data-nav="input"]').textContent='해석 실행';
  $('#input-open').lastChild.textContent=' 새 해석 실행';
  $('.local-tag').lastChild.textContent=ready?' 데스크톱 해석기 연결됨':' 해석기 준비 안 됨';
  $('.local-tag').title=`Python ${solver.python} · numpy ${solver.numpy||'없음'} · scipy ${solver.scipy||'없음'}`;
  if(ready){
    const heroRun=$('#hero-run');            // only where the page has the cover
    if(heroRun){heroRun.hidden=false;$('#hero-start').classList.replace('primary','secondary');heroRun.addEventListener('click',()=>openInput('quick'))}
  }
  connectHistory({api,openRun:job=>openFinishedAnalysis(job,true),newRun:()=>openInput('quick')});
  updateRunOptions();
  // The app closes itself when its window is gone.
  setInterval(()=>fetch('api/ping',{method:'POST'}).catch(()=>{}),5000);
  addEventListener('pagehide',()=>navigator.sendBeacon('api/bye'));
  if(appInfo.job){runJob=appInfo.job;showRun(runJob);followRun(runJob.id)}
  // The app window opens this page with #run or #history from its menu.
  const fromMenu=()=>{
    const action=location.hash;
    if(action!=='#run'&&action!=='#history')return;
    history.replaceState(null,'',location.pathname);
    if(action==='#run'){if(ready)openInput('quick')}else $('#history-open').click();
  };
  addEventListener('hashchange',fromMenu);fromMenu();
}
connectApp();

let resizeTimer;window.addEventListener('resize',()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{if(state.report)renderChart()},100)});
// The home page links to the comparison below the playback with #overview.
loadExample('wall').then(()=>{if(location.hash==='#overview')document.getElementById('report-heading').scrollIntoView({block:'start'})});
