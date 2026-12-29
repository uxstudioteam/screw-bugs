import { Layer } from 'effect';
import { ReportRenderer, SESSION_NOTE, scrubBundle, scrubUrl } from '../core/index.js';
import { allIssuesMarkdown, type CopyEvidence, issueMarkdown } from './agent-copy.js';
import {
  askedOf,
  type CaseStatus,
  type Fix,
  isWebUrl,
  type ReportBundle,
  runFiles,
  type TriggerSource,
  triggerName,
} from '../schema/index.js';
import {
  type Assets,
  assetsOf,
  type CloudExtras,
  cloudExtrasOf,
  contentPolicy,
  DEFAULT_FEEDBACK_ORIGIN,
  feedbackOf,
  type RenderOptions,
} from './assets.js';
import { feedbackLinkStyles, feedbackMarkup, feedbackStyles, metaAttributes } from './feedback.js';
import {
  favicon,
  generatorMeta,
  html,
  icon,
  Markup,
  safeRelative,
  statusIcon,
  textParts,
  type Value,
  webFonts,
} from './markup.js';
import {
  controlsBlock,
  type Playable,
  playedSteps,
  PLAYER_JS,
  playableSessions,
  playerWindow,
  shapeStyle,
  share,
  toggleButton,
  videoFixPrompt,
} from './player.js';
import { firstShot, floatCard, floatStyles } from './float.js';
import { renderLivePage } from './live.js';
import { githubMark, slackLogo } from './logos.js';
import { ACCOUNT_SCRIPT, accountStyles, topBar } from './menu-bar.js';
import { cspHash } from './sha256.js';
import { cardShot, evidenceShot, viewerShot } from './shots.js';
import { fullscreenStyles, styles } from './styles.js';
import { cursorToggle, overlayMarkup } from './overlay.js';
import {
  cardShots,
  type CaseShot,
  caseShots,
  type CaseSpan,
  caseSpans,
  type CaseView,
  caseViews,
  checksNote,
  countWords,
  browserWords,
  durationOf,
  evaluationOf,
  formatBytes,
  formatClock,
  formatTime,
  formatTimecode,
  fragmentSeconds,
  idleStretches,
  reloads,
  reportHeading,
  runMs,
  severityLabel,
  severityRank,
  type StepState,
  statuses,
  statusLabel,
  stepParts,
  uploadNotes,
  previewMs,
  urlAt,
  urlTimeline,
  verdictOf,
  waitNote,
} from './view.js';
import { renderWalkthrough } from './walkthrough.js';

/*
 * The report: one page, one centred column. The run's title and the run summary card (how long it
 * ran and on what device, the verdict, the request it was started with and a link to where it came
 * from; beside the column on a wide window), then the issues (each with "Copy for agent")
 * (the agent's fixes with their evidence side by side, and failed cases no fix names), the tests
 * as one compact list, the report's player as a video card that opens in place (the player, and
 * beside it, or under it on a narrower window, one card per case in a list of its own), and the
 * folds: what was not checked (cases that could not finish, and areas no case covered), what to
 * test next and the run's details. The walkthrough floats at the bottom right. Statuses come from
 * the ledger, except that the agent's
 * write-up may mark a case failed, or (where its submit allowed it) passed (`judgedCase`), which
 * the card labels as the agent's verdict beside the code's result; the write-up fills its own slots and is labelled as its own.
 */

/**
 * The page's one script, allowed by its hash in the Content Security Policy. On top of the shared
 * player (see `PLAYER_JS`): the report's player starts closed, as a video card under the Tests list
 * (`.rp-stage.closed`): its play button, its label or a case link (a Tests row, "Steps and
 * details", a case a missing area names), a timecode or a link to a moment (`#t=`, see
 * `PLAYER_JS`) opens it in place, never as a popup. Open, the player sits on the left and the cases'
 * cards beside it, in a list as tall as the player block that scrolls on its own (on a narrower
 * window the list goes under the player, as tall as what the view has left under it, and the page
 * scrolls so the player's top is just under the top bar); fades at the list's top and bottom show
 * only where cards are cut off. Its collapse button (and Esc, with focus in it) closes it again,
 * pausing the video. The case playing is current: its card and Tests row are marked, its scrubber
 * segment outlined, and the list scrolls it into view (only as far as needed). A click on a case's
 * card, a Tests row, a scrubber segment or a case link makes that case current (a Tests row also
 * plays it); with "Loop case" off (as it starts) the current case follows the playhead, with it on
 * the player plays the case in a loop. With "Skip inactive" on (as the walkthrough's, and
 * remembered with it), it jumps over the stretches where nothing happened (`idleStretches`) while
 * it plays; a stretch that runs past the end of the case being looped starts the case again
 * instead. A timecode in an issue (or in the viewer it opened) brings the player into view, also
 * when it is already open, and plays from there, "Skip inactive" skipping nothing for the first
 * 1.5 s (or until playback goes back, as a loop does), so the moment is seen also where the
 * picture stands still; one in a case's card seeks the
 * player, playing on only when it was playing.
 * A link to a moment scrolls its card into the list again once the page has laid itself out. Until
 * the video gets to a time the page asked for (at most 2 s), its time picks no case: a video still
 * loading its first frames is at 0:00.
 * On a wide window the run summary card steps aside only while its box overlaps the open player's
 * (`sum-covered` on the page, compared again on scroll, resize, the player opening or closing and
 * any change of size of the card, the player or what is above it, once a frame at most), and is
 * back as soon as they part. The card sticks only within
 * the title, Issues and Tests, above the player, so in this layout it never steps aside.
 * On a narrower window the summary card starts folded to its address row: its button (shown only
 * by the script, and only there) or a click on the row (beside the address's link) opens it, and
 * folds it again; a click that ends selecting text in the row does neither.
 * The summary card's prompt is always in full: on a narrower window, whenever the card is open.
 * "Copy for agent" and "Copy all for agent" copy
 * their issue's Markdown (`agent-copy.ts`), with the report's address (without its query,
 * credentials or fragment) and its files' addresses filled in at their marks; the label says "Copied" for 2 s, said aloud too. Where the browser will not copy, the
 * text is selected in a box under the button, and the hint says the keys to press.
 * Screenshots open in a modal viewer (its previous and next buttons only where there is one) that steps through the shots of their case or
 * issue (arrow
 * keys, Esc, focus back where it was). A screenshot that cannot load says so in its figure, as
 * before; errors can come before the script runs, so it also looks for images that already
 * failed. A screenshot is a button, never a link: it opens only in the viewer, never in a tab.
 * Over the video it draws what the mouse and keyboard did, as the walkthrough does, with a "Cursor"
 * switch (see `OVERLAY_JS`), from the steps' data in the `rp-steps` template, which also gives the
 * fullscreen caption.
 * Without script: the player is open, the video has its own controls, the cases' cards follow it in
 * full, and timecodes open the video at their time.
 */
export const REPORT_SCRIPT = `(()=>{${PLAYER_JS}
const badImg=i=>{const f=i.closest('figure,.stack');if(!f||f.classList.contains('broken'))return;f.classList.add('broken');f.querySelectorAll('.unloaded').forEach(u=>u.removeAttribute('aria-hidden'))};
const scan=()=>d.querySelectorAll('figure img,.stack img').forEach(i=>{if(i.complete&&i.naturalWidth===0)badImg(i)});
d.addEventListener('error',e=>{const t=e.target;if(t instanceof Element&&t.matches('figure img,.stack img'))badImg(t)},true);
r.classList.add('js');
addEventListener('load',scan);
d.addEventListener('DOMContentLoaded',()=>{
  chrome();scan();
  const cards=[...d.querySelectorAll('.case[data-i]')],segs=[...d.querySelectorAll('.seg[data-case]')],rows=[...d.querySelectorAll('.t-row[data-case]')];
  const rp=d.querySelector('.rp')||r;
  const stage=d.getElementById('report-player'),left=stage&&stage.querySelector('.rp-left'),list=d.getElementById('rp-list'),fades=[...d.querySelectorAll('.rp-fade')];
  const np=d.getElementById('rp-now'),loopB=d.getElementById('rp-loop'),skipB=d.getElementById('rp-skip'),dlg=d.getElementById('viewer'),openB=d.getElementById('rp-open'),closeB=d.getElementById('rp-close');
  const idle=[...d.querySelectorAll('.idle[data-a]')].map(e=>({s:e.closest('.track').dataset.s,a:Number(e.dataset.a),b:Number(e.dataset.b)}));
  let skip=!!skipB;const sk='screw-bugs-skip';try{skip=skip&&localStorage.getItem(sk)!=='off'}catch(e){}if(skipB)skipB.setAttribute('aria-pressed',String(skip));
  const N=cards.length,dash=String.fromCharCode(8211);let cur=null,loop=false,lastT=0,P=null,fs=null,said=null,hold=null,holdAt=0,asked=null;
  const cap=d.getElementById('rp-cap'),caps=[...((d.getElementById('rp-steps')||{}).content||{children:[]}).children];
  const ov=d.getElementById('rp-video')?pointer('rp',{rows:caps,P:()=>P}):null;
  const timed=c=>!!c&&c.dataset.t0!==undefined;
  const span=c=>[Number(c.dataset.t0),Number(c.dataset.t1)];
  const shown=()=>cards.filter(c=>!c.hidden);
  const wide=()=>matchMedia('(min-width: 1206px)').matches;
  const isOpen=()=>!!stage&&!stage.classList.contains('closed');
  const playable=c=>timed(c)&&!!P&&P.has(c.dataset.s);
  const chip=c=>{if(!playable(c)||P.down()!==null)return '';const s=span(c);return (loop?'Looping ':'Playing ')+clock(s[0])+dash+clock(s[1])};
  const paintNow=()=>{
    if(!np||!cur)return;
    np.querySelector('.np-st').replaceChildren(cur.querySelector('.case-head .st').cloneNode(true));
    np.querySelector('.np-n').textContent=cur.dataset.i+' / '+N;
    np.querySelector('.np-title').textContent=cur.querySelector('.case-go').textContent;
    np.querySelector('.np-status').textContent=cur.dataset.label+': ';
    const ch=np.querySelector('.np-chip'),t=chip(cur);ch.querySelector('span').textContent=t||'No video';ch.classList.toggle('none',!t);
  };
  const toCard=(c,now)=>{if(fs||!list||!isOpen()||!list.clientHeight)return;const lr=list.getBoundingClientRect(),cr=c.getBoundingClientRect();let y=null;if(cr.top<lr.top)y=list.scrollTop+cr.top-lr.top;else if(cr.bottom>lr.bottom)y=list.scrollTop+Math.min(cr.top-lr.top,cr.bottom-lr.bottom);if(y!==null)list.scrollTo({top:Math.max(0,y),behavior:now||still()?'auto':'smooth'})};
  const setCurrent=(c,seek,scroll)=>{
    if(!c)return;
    if(c!==cur){if(cur){cur.classList.remove('on');cur.removeAttribute('aria-current')}cur=c;c.classList.add('on');c.setAttribute('aria-current','true');segs.forEach(x=>x.classList.toggle('on',x.dataset.case===c.dataset.id));rows.forEach(x=>{const on=x.dataset.case===c.dataset.id;x.classList.toggle('on',on);if(on)x.setAttribute('aria-current','true');else x.removeAttribute('aria-current')});paintNow()}
    if(seek&&P){if(playable(c)){const a=span(c)[0];lastT=a;to(c.dataset.s,a,seek==='play'||P.playing())}else P.none()}
    if(scroll)toCard(c);
  };
  const to=(s,t,go)=>{asked=null;hold=t;holdAt=Date.now();P.load(s,t,go)};
  const caseAt=(s,t)=>{let f=null;for(const c of shown()){if(timed(c)&&c.dataset.s===s){const x=span(c);if(t>=x[0]&&t<x[1])f=c}}return f};
  const fadeOf=()=>{if(!list)return;const t=list.scrollTop>1,b=list.scrollTop+list.clientHeight<list.scrollHeight-1;fades.forEach(f=>f.classList.toggle('on',f.classList.contains('top')?t:b))};
  const fitList=()=>{if(stage&&left){const h=left.getBoundingClientRect().height,pl=left.querySelector('.player');stage.style.setProperty('--pb-h',Math.round(h)+'px');if(pl){const pr=pl.getBoundingClientRect(),ct=d.getElementById('rp-controls');stage.style.setProperty('--pb-rest',Math.round(h-pr.height)+'px');if(ct&&!ct.hidden)stage.style.setProperty('--pb-ctl',Math.round(ct.getBoundingClientRect().bottom-pr.bottom)+'px')}}fadeOf()};
  if(stage){stage.classList.add('fit');fitList();addEventListener('resize',fitList);if(window.ResizeObserver){new ResizeObserver(fitList).observe(left);if(list)new ResizeObserver(fadeOf).observe(list)}}
  if(list)list.addEventListener('scroll',fadeOf,{passive:true});
  const reveal=()=>{const b=topEdge(),y=stage.getBoundingClientRect();if(!wide()||y.top<b||y.bottom>innerHeight)scrollTo({top:Math.max(0,y.top+scrollY-b-(wide()?24:12)),behavior:still()?'auto':'smooth'})};
  const open=()=>{
    if(!stage||isOpen())return;
    const w=stage.querySelector('.window'),a=w&&w.getBoundingClientRect(),rt=stage.querySelector('.rp-right');
    stage.classList.remove('closed');fitList();
    if(a&&w.animate&&!still()){const b=w.getBoundingClientRect();w.animate([{transformOrigin:'0 0',transform:'translate('+(a.left-b.left)+'px,'+(a.top-b.top)+'px) scale('+(a.width/b.width)+')'},{transformOrigin:'0 0',transform:'none'}],{duration:450,easing:'cubic-bezier(.23,1,.32,1)'});if(rt&&rt.animate)rt.animate([{opacity:0,transform:'translateX(24px)'},{opacity:1,transform:'none'}],{duration:350,delay:120,easing:'cubic-bezier(.23,1,.32,1)',fill:'backwards'})}
    if(cur)toCard(cur,true);reveal();
  };
  const close=()=>{if(!isOpen()||!openB)return;if(fs){const f=d.querySelector('#rp-controls .full');if(f)f.click()}if(P)P.v.pause();stage.classList.add('closed');openB.focus({preventScroll:true});const y=stage.getBoundingClientRect().top,b=topEdge();if(y<b)scrollTo({top:Math.max(0,y+scrollY-b-24),behavior:'auto'})};
  if(d.getElementById('rp-video'))P=player('rp',{
    broken:()=>{paintNow();ov.fx(0,null);if(stage)stage.classList.remove('closed')},fine:paintNow,full:d.querySelector('.rp'),inPage:()=>matchMedia('(min-width: 901px)').matches,
    mode:f=>{if(!f===!fs)return;if(f){fs={c:cur}}else{const was=fs;fs=null;if(cur&&cur!==was.c)toCard(cur)}},
    tick:t=>{
      let a=null;for(const x of caps){if(x.dataset.s===P.cur()&&Number(x.dataset.t)<=t+0.02)a=x}if(a!==said){said=a;caption(cap,a)}ov.fx(t,ov.geo());
      if(!cur||P.down()!==null||P.v.seeking)return;if(hold!==null){if(Math.abs(t-hold)>0.05&&Date.now()-holdAt<2000)return;hold=null}const s=P.cur();
      if(asked){if(asked.s!==s||t>=asked.t+1.5||t<asked.last-0.05)asked=null;else if(t>=asked.t-0.05)asked.last=t}
      const lp=loop&&timed(cur)&&cur.dataset.s===s,x=lp?span(cur):null;
      if(lp&&!P.v.paused&&t>=x[1]-0.03&&lastT<x[1]){lastT=x[0];P.v.currentTime=x[0];return}
      if(skip&&!asked&&!P.v.paused){const gap=idle.find(g=>g.s===s&&t>=g.a&&t<g.b-0.05);if(gap){let to=gap.b;if(lp&&lastT<x[1]&&to>=x[1]-0.03)to=x[0];lastT=to;P.v.currentTime=to;return}}
      if(!loop){const c=caseAt(s,t);if(c&&c!==cur)setCurrent(c,false,true)}
      lastT=t;
    },
    seek:t=>{hold=asked=null;lastT=t;const c=caseAt(P.cur(),t);if(c&&c!==cur)setCurrent(c,false,true)},
    jump:(s,t)=>{open();const c=caseAt(s,t);if(c){setCurrent(c,false,false);const go=()=>{if(cur===c)toCard(c,true)};go();requestAnimationFrame(go);if(d.readyState!=='complete')addEventListener('load',go,{once:true})}lastT=t;to(s,t,false)},
    ended:()=>{
      if(!cur)return false;
      if(loop&&timed(cur)&&cur.dataset.s===P.cur()){P.load(P.cur(),span(cur)[0],true);return true}
      if(!loop){const later=shown().find(c=>timed(c)&&Number(c.dataset.s)>Number(P.cur())&&P.has(c.dataset.s));if(later){setCurrent(later,false,true);P.load(later.dataset.s,span(later)[0],true);return true}}
      return false;
    },
  });
  const toPlay=()=>{const pl=d.querySelector('#rp-controls .play');if(pl)pl.focus({preventScroll:true})};
  if(stage&&P&&openB){
    stage.classList.add('closed','openable');openB.hidden=false;if(closeB)closeB.hidden=false;
    const go=()=>{open();P.v.play().catch(()=>{});toPlay()};
    d.addEventListener('keydown',e=>{if(e.key!==' '||isOpen()||e.defaultPrevented||d.querySelector('dialog[open]')||(e.target instanceof Element&&e.target.closest('button,a,input,textarea,select,summary,[role=slider],[role=button]')))return;e.preventDefault();go()},true);
    openB.addEventListener('click',go);const lab=stage.querySelector('.rp-watch');if(lab)lab.addEventListener('click',go);
    if(closeB)closeB.addEventListener('click',close);
    d.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented&&!fs&&isOpen()&&!d.querySelector('dialog[open]')&&!(e.target instanceof Element&&e.target.closest('input,textarea,select'))){e.preventDefault();close()}});
  }
  const sum=d.querySelector('.sum'),sumB=sum&&sum.querySelector('.sum-tog');
  if(sumB){const fold=f=>{sum.classList.toggle('folded',f);sumB.setAttribute('aria-expanded',String(!f))};
    sum.classList.add('still');fold(true);sumB.hidden=false;requestAnimationFrame(()=>requestAnimationFrame(()=>sum.classList.remove('still')));sumB.addEventListener('click',()=>fold(!sum.classList.contains('folded')));
    const row=sum.querySelector('.sum-top'),picked=()=>{const sl=getSelection();return !!sl&&!sl.isCollapsed&&sl.rangeCount>0&&sl.getRangeAt(0).intersectsNode(row)};
    row.addEventListener('click',e=>{if(e.target instanceof Element&&!e.target.closest('a,button')&&!picked()&&getComputedStyle(sumB).display!=='none')fold(!sum.classList.contains('folded'))})}
  const cpSaid=d.getElementById('copy-said'),cpT=new Map();
  const here=()=>{try{const u=new URL(location.href);u.search='';u.hash='';u.username='';u.password='';return u.href}catch(e){return ''}},MO=String.fromCharCode(57344),MC=String.fromCharCode(57345);
  const filled=t=>{const base=here(),ps=t.split(MO);let o=ps[0];for(const x of ps.slice(1)){const i=x.indexOf(MC);if(i<0){o+=x;continue}const k=x.slice(0,i);let u='';if(k==='report')u=base;else if(k.slice(0,4)==='url:'){u=k.slice(4);try{u=new URL(u,base).href}catch(e){}}o+=u+x.slice(i+1)}return o};
  const copied=(b,ok)=>{const l=b.querySelector('.cp-l'),was=b.dataset.label||l.textContent;b.dataset.label=was;if(ok){l.textContent='Copied';b.classList.add('copied');if(cpSaid)cpSaid.textContent='Copied';clearTimeout(cpT.get(b));cpT.set(b,setTimeout(()=>{l.textContent=was;b.classList.remove('copied');if(cpSaid)cpSaid.textContent=''},2000))}};
  const copyFor=b=>{const tp=d.getElementById(b.dataset.copy);if(!tp)return;const text=filled(tp.content.textContent||'');
    const by=()=>{const box=b.parentElement;let ta=box.querySelector('.copy-fallback');if(!ta){ta=d.createElement('textarea');ta.className='copy-fallback';ta.readOnly=true;ta.setAttribute('aria-label','Text to copy for your coding agent');box.appendChild(ta)}ta.value=text;ta.focus();ta.select();let ok=false;try{ok=d.execCommand('copy')}catch(e){}if(ok){ta.remove();b.focus();copied(b,true)}else{const k='Press Ctrl+C (or '+String.fromCharCode(8984)+'C) to copy';const h=box.querySelector('.copy-hint');if(h)h.textContent=k;if(cpSaid)cpSaid.textContent=k}};
    if(navigator.clipboard&&window.isSecureContext)navigator.clipboard.writeText(text).then(()=>copied(b,true),by);else by()};
  d.querySelectorAll('button[data-copy]').forEach(b=>b.addEventListener('click',()=>copyFor(b)));
  const sumW=d.querySelector('.rp-top > .sum');
  if(stage&&sumW){let raf=0;const cover=()=>{raf=0;const a=sumW.getBoundingClientRect(),b=stage.getBoundingClientRect();rp.classList.toggle('sum-covered',a.width>0&&a.height>0&&b.width>0&&b.height>0&&a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom)};
    const soon=()=>{if(!raf)raf=requestAnimationFrame(cover)};addEventListener('scroll',soon,{passive:true});addEventListener('resize',soon);
    if(window.ResizeObserver){const ro=new ResizeObserver(soon);for(const x of [stage,sumW,sumW.parentElement,sumW.closest('.rp-col')])if(x)ro.observe(x)}if(window.MutationObserver)new MutationObserver(soon).observe(stage,{attributes:true,attributeFilter:['class']});cover()}
  if(loopB)loopB.addEventListener('click',()=>{loop=!loop;loopB.setAttribute('aria-pressed',String(loop));paintNow()});
  if(skipB)skipB.addEventListener('click',()=>{skip=!skip;skipB.setAttribute('aria-pressed',String(skip));try{localStorage.setItem(sk,skip?'on':'off')}catch(e){}});
  let vCase=null,vIdx=0,opener=null;
  const q=s=>dlg.querySelector(s);
  const shotsOf=c=>{const t=c&&c.querySelector('template.shots');return t?[...t.content.children]:[]};
  const showShot=()=>{
    const l=shotsOf(vCase),f=l[vIdx];if(!f)return;
    const c=f.cloneNode(true),lg=c.querySelector('.mk-legend'),tm=c.querySelector('figcaption .tc');c.querySelectorAll('.mk-toggle').forEach(x=>x.remove());
    q('.v-body').replaceChildren(c);q('.v-legend').replaceChildren(...(lg?[lg]:[]));q('.v-time').replaceChildren(...(tm?[tm]:[]));
    const st=vCase.dataset.label;q('.v-st').textContent=st?st+', ':'';
    const h=vCase.querySelector('.case-go,.issue-title').cloneNode(true);h.querySelectorAll('.sr').forEach(x=>x.remove());
    q('.v-title').textContent=h.textContent.trim();
    q('.v-what').textContent=f.dataset.cap+(l.length>1?' ('+(vIdx+1)+' of '+l.length+')':'');
    const pv=q('.v-prev'),nx=q('.v-next'),was=d.activeElement;pv.hidden=vIdx===0;nx.hidden=vIdx>=l.length-1;if((was===pv&&pv.hidden)||(was===nx&&nx.hidden))(pv.hidden?nx.hidden?q('.v-close'):nx:pv).focus();scan();
  };
  if(dlg){
    q('.v-prev').addEventListener('click',()=>{if(vIdx>0){vIdx--;showShot()}});
    q('.v-next').addEventListener('click',()=>{if(vIdx<shotsOf(vCase).length-1){vIdx++;showShot()}});
    q('.v-close').addEventListener('click',()=>dlg.close());
    dlg.addEventListener('click',e=>{if(e.target===dlg)dlg.close()});
    dlg.addEventListener('keydown',e=>{if(e.key==='ArrowLeft'){e.preventDefault();q('.v-prev').click()}else if(e.key==='ArrowRight'){e.preventDefault();q('.v-next').click()}});
    dlg.addEventListener('close',()=>{q('.v-body').replaceChildren();q('.v-legend').replaceChildren();q('.v-time').replaceChildren();if(opener&&opener.isConnected)opener.focus()});
  }
  d.addEventListener('click',e=>{
    const t=e.target;if(!(t instanceof Element))return;
    const tc=t.closest('a.tc[data-t]');
    if(tc){if(!P||!P.has(tc.dataset.s))return;e.preventDefault();const s=tc.dataset.s,at=Number(tc.dataset.t),o=dlg&&dlg.open?vCase:null,c=caseAt(s,at)||tc.closest('.case')||(o&&o.matches('.case')?o:null),out=!!(o||tc).closest('.issue'),was=isOpen();if(out)opener=null;if(dlg&&dlg.open)dlg.close();open();if(out&&was)reveal();if(c&&!c.hidden)setCurrent(c,false,true);lastT=at;to(s,at,out||P.playing());if(out){asked={s,t:at,last:0};toPlay()}return}
    const go=t.closest('a[href^="#case-"]');
    if(go){const c=d.getElementById(go.getAttribute('href').slice(1));if(!c||!c.matches('.case[data-i]'))return;e.preventDefault();open();setCurrent(c,go.matches('.t-row')&&playable(c)?'play':true,false);toCard(c,true);return}
    const shot=t.closest('[data-shot]');
    if(shot&&dlg&&dlg.showModal){e.preventDefault();opener=shot;vCase=shot.closest('.case,.issue');vIdx=Number(shot.dataset.shot)||0;showShot();dlg.showModal();q('.v-close').focus();return}
    const c=t.closest('.case[data-i]');
    if(!c||t.closest('a,summary,details,input,label')||(t.closest('button')&&!t.closest('.case-go')))return;
    setCurrent(c,true,true);
  });
  const first=cards.find(c=>timed(c)&&(!P||P.has(c.dataset.s)))||cards[0];
  if(first){setCurrent(first,false,false);if(timed(first))lastT=span(first)[0]}
  if(P)P.jump();
});
})();`;

/** Built outside `html` so no formatter ever adds whitespace inside: the hash is of exact text. */
const scriptTag = new Markup(`<script>${REPORT_SCRIPT}</script>`);
const accountScriptTag = new Markup(`<script>${ACCOUNT_SCRIPT}</script>`);

/**
 * Images and video load from the run folder by relative path (`'self'`, and `file:` for a report
 * opened from disk); styles are inline, but for Google Fonts' stylesheet, whose fonts come from
 * its font host; the only script is {@link REPORT_SCRIPT}, by its hash. Nothing else loads from
 * the network, but for the Feedback button's posts to screw-bugs Cloud (`connect-src`). A report
 * rendered with an asset base URL also allows images and media (only) from its origin, and one
 * with another feedback origin (or none) connects there (or nowhere) instead (`reportCsp`). One
 * Cloud hosts with its account button (`accountOrigin`, see `RenderOptions.account`) also runs
 * that button's script, by its own hash, and connects to that origin too.
 */
export const reportCsp = (
  assetOrigin?: string,
  feedbackOrigin: string | false = DEFAULT_FEEDBACK_ORIGIN,
  accountOrigin?: string,
): string =>
  contentPolicy(
    accountOrigin === undefined
      ? cspHash(REPORT_SCRIPT)
      : `${cspHash(REPORT_SCRIPT)} ${cspHash(ACCOUNT_SCRIPT)}`,
    assetOrigin,
    feedbackOrigin === false ? undefined : feedbackOrigin,
    accountOrigin,
  );

/** The local report's policy (`renderHtmlReport` without options). */
export const REPORT_CSP = reportCsp();

const reportStyles = /* css */ `
/* One centred column holds the report (549 px wide on a desktop); only the open player is wider.
   The floating card's name is semibold here, as the evidence's captions are. */
.rp { padding-bottom: 96px; --float-label: 600 12px/16px var(--sans); }
.rp-main { padding: 28px 32px 0; }
.rp-col { max-width: 549px; margin: 0 auto; }
/* The summary: the run's title, how long it ran and on what device, then the verdict. */
.rp-head h1 { margin: 0; max-width: 440px; font: 700 32px/40px var(--sans); letter-spacing: -1px; color: var(--text); overflow-wrap: anywhere; }
/* Geist has no italic face: this line may have its slant made by the browser. */
.ev .ev-case { font-synthesis: style; }
.verdict { margin: 0; max-width: 410px; font: 400 16px/22px var(--sans); letter-spacing: -0.3px; color: var(--text); overflow-wrap: anywhere; }
.alert { margin: 16px 0 0; padding: 12px 16px; border: 1px solid var(--fail); border-radius: 12px; background: var(--bg-2); color: var(--text); overflow-wrap: anywhere; }
.alert strong { color: var(--fail-text); }

/* The run summary card (\`summaryCard\`) and the column's top: on a wide window the card stands
   left of the column (260 px, 51 px from it, its top at the title's), the title then Issues and
   Tests beside it; a card taller than they are pushes the player down, never under it. */
.sum { margin: 16px 0 0; padding: 20px; border-radius: 12px; background: var(--card); }
.sum-chips { display: flex; flex-wrap: wrap; gap: 8px; margin: 0; }
.pill { display: inline-flex; align-items: center; gap: 6px; height: 29px; padding: 0 10px; border: 1px solid var(--pill-border); border-radius: 15px; background: var(--pill-bg); font: var(--t-small); color: var(--muted); white-space: nowrap; }
.pill.mono { font: var(--t-mono); }
.pill .icon { width: 15px; height: 15px; color: var(--muted); }
.sum-k { margin: 21px 0 9px; font: var(--t-mono); color: var(--body-muted); }
.sum .verdict { margin: 0; max-width: none; }
.sum-hr { height: 0; margin: 20px -20px 0; border: 0; border-top: 1px solid var(--divider); }
.sum-prompt-text { margin: 0; font: 400 16px/22px var(--sans); font-style: italic; letter-spacing: -0.3px; color: var(--ink); white-space: pre-wrap; overflow-wrap: anywhere; }
/* Geist has no italic face: the prompt may have its slant made by the browser. */
.sum-prompt-text { font-synthesis: style; }
.sum-src { display: inline-flex; align-items: center; gap: 8px; margin: 21px 0 0; font: var(--t-small); color: var(--ink); text-decoration: none; }
.sum-src span { text-decoration: underline; text-underline-offset: 2px; }
.sum-src .logo { width: 19px; height: 19px; }
.sum-src .ext { margin-left: -2px; color: var(--muted); }
.sum-src:hover span { color: var(--text); }
/* The tested site's address, first: one line, cut with an ellipsis (whole in its title). */
.sum-url { display: flex; align-items: center; gap: 8px; max-width: 100%; margin: 0; font: var(--t-mono); color: var(--ink); text-decoration: none; }
.sum-url .icon { flex: none; width: 15px; height: 15px; color: var(--muted); }
.sum-url-text { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; text-decoration: underline; text-underline-offset: 2px; }
.sum-url:hover .sum-url-text { color: var(--text); }
.sum-hr + .sum-chips { margin-top: 20px; }
/* The address row, with the button that folds the card on a narrower window (the script shows it). */
.sum-top { display: flex; align-items: center; gap: 12px; }
.sum-top > .sum-url { flex: 0 1 auto; min-width: 0; }
@media (min-width: 1236px) {
  .sum-tog { display: none; }
  .rp-top { display: grid; grid-template-columns: 260px 549px; grid-template-rows: auto 1fr; column-gap: 51px; width: 860px; margin-left: -311px; align-items: start; }
  .rp-top > .rp-head, .rp-top > .rp-rest { grid-column: 2; }
  /* It sticks under the top bar while the title, Issues and Tests scroll by (no further: its grid
     area ends with them), no taller than the view, and fades away only while it overlaps the
     report's open player (\`.openable\`: the page's script gives it to a stage with a player to
     open, so without script, or on a run with no video, it stays; \`.sum-covered\`: the script's,
     while the card's box and the player's overlap), and back as soon as they part. Its grid area
     keeps it above the player, so this is only a guard for a layout where they could meet. */
  .rp-top > .sum { position: sticky; top: calc(var(--bar) + 24px); grid-column: 1; grid-row: 1 / 3; max-height: calc(100dvh - var(--bar) - 48px); margin: 0; overflow-y: auto; transition: opacity .25s var(--ease-out), visibility .25s; }
  .rp.sum-covered:has(.rp-stage.openable:not(.closed)) .rp-top > .sum { opacity: 0; visibility: hidden; }
}
/* Narrower, the card is in the column, under the title, folded to its address row until its
   button (or the row) opens it (\`folded\`: the script's, so without script it is open), its prompt
   then in full. */
@media (max-width: 1235px) {
  .sum-tog:not([hidden]) { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 32px; height: 32px; margin: -6px -6px -6px auto; padding: 0; border: 0; border-radius: 16px; background: none; color: var(--muted); cursor: pointer; }
  .sum-tog .icon { transition: transform .25s var(--ease-out); }
  .sum-tog[aria-expanded="true"] .icon { transform: rotate(180deg); }
  .sum-top:has(> .sum-tog:not([hidden])) { cursor: pointer; }
  /* Folding and opening is one motion: the card's height (its rows, 0fr to 1fr, so no measuring),
     its contents fading with it and the chevron turning, together, with one curve. Folded, the
     contents are hidden once the card has closed, so nothing in them can be reached. The page's
     first fold is instant (\`still\`), and reduced motion turns every transition off. */
  .sum-more { display: grid; grid-template-rows: 1fr; transition: grid-template-rows .25s var(--ease-out), opacity .2s var(--ease-out), visibility 0s; }
  .sum-in { min-width: 0; min-height: 0; overflow-x: visible; overflow-y: clip; }
  .sum.folded .sum-more { grid-template-rows: 0fr; opacity: 0; visibility: hidden; transition: grid-template-rows .25s var(--ease-out), opacity .2s var(--ease-out), visibility 0s .25s; }
  .sum.still .sum-more, .sum.still .sum-tog .icon { transition: none; }
}
/* Only a real pointer hovers: a tap leaves no hover background behind. */
@media (max-width: 1235px) and (hover: hover) and (pointer: fine) {
  .sum-tog:hover { background: var(--subtle); color: var(--text); }
}

/* Copying an issue for the reader's coding agent: "Copy all for agent" by the Issues heading, and
   each issue's own button, lime, in its footer under the evidence. */
.issues-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0 0 16px; }
.block .issues-head > h2 { margin: 0; }
.cp { display: inline-flex; align-items: center; gap: 8px; flex: none; height: 32px; padding: 0 16px; border-radius: 16px; font: 500 16px/20px var(--sans); letter-spacing: -0.02em; white-space: nowrap; cursor: pointer; }
.cp .i-done, .cp.copied .i-copy { display: none; }
.cp.copied .i-done { display: block; }
.copy-all { border: 1px solid var(--pill-border); background: var(--pill-bg); color: var(--text); }
.copy-all:hover { background: var(--subtle); }
.copy-agent { border: 0; background: var(--accent); color: var(--on-accent); }
.copy-agent:hover { filter: brightness(.95); }
.issue-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; margin: 24px 0 0; padding-top: 16px; border-top: 1px solid var(--divider); }
/* Geist has no italic face: the hint may have its slant made by the browser. */
.copy-hint { font: 400 12px/16px var(--sans); font-style: italic; font-synthesis: style; color: var(--muted); }
.copy-fallback { flex-basis: 100%; min-height: 120px; padding: 10px 12px; border: 1px solid var(--border-strong); border-radius: 8px; background: var(--bg-2); color: inherit; font: 400 12px/18px var(--mono); resize: vertical; }

/* Status icons in the summary parts (Issues' heading, Tests' counts and list): passed green, a
   problem red, each with its mark in the theme's color. */
.v4i .st.s-passed { background: var(--ok); color: var(--ok-mark); }
.v4i .st:is(.s-failed, .s-blocked) { background: var(--bad); color: var(--bad-mark); }
.v4i .st.s-not_verified { background: transparent; color: var(--bad); box-shadow: inset 0 0 0 2px var(--bad); }

/* Tests: the counts, then one row per case in one card; a row opens the player at its case. */
.tests > h2 { margin-bottom: 12px; }
.t-sum { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; margin: 0 0 16px; font: var(--t-small); color: var(--muted); }
.t-n { display: inline-flex; align-items: center; gap: 6px; }
.t-sum .st { width: 16px; height: 16px; }
.t-sum .st svg { width: 10px; height: 10px; }
.t-list { margin: 0; padding: 0; list-style: none; border-radius: 16px; background: var(--card); overflow: hidden; }
.t-list li + li { border-top: 1px solid var(--divider); }
.t-row { display: flex; align-items: center; gap: 12px; min-height: 56px; padding: 8px 16px; color: var(--text); text-decoration: none; }
.t-row:hover .t-title { text-decoration: underline; text-underline-offset: 3px; }
.t-row:focus-visible { border-radius: 0; box-shadow: inset 0 0 0 3px var(--ring-soft); }
.t-title { flex: 1; min-width: 0; font: var(--t-body-tight); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* The report's player. Closed, it is a video card under Tests: the window with a play button over
   the video and "Watch the report" under it. Open, it plays in place: on a wide window the player
   on the left and the cases' cards on the right, in a list exactly as tall as the player block,
   which scrolls on its own (\`contain: size\` keeps it from making the row taller); narrower, the
   list under the player, as tall as the view leaves (\`--pb-h\` is the player block's height, set
   by the page's script). Without script it is open, with every card in full. In fullscreen the
   stage has a \`max-height\` (see \`.fs\`): the player, the only part that shrinks, gives up the
   room, so the video and its controls fit the screen. */
.rp-stage { margin-top: 48px; }
.rp-left { min-width: 0; }
.rp-sticky { --win-cap: 100cqw; display: flex; flex-direction: column; container-type: inline-size; }
.rp-sticky > * { flex: none; }
.rp-sticky > .player { flex: 0 1 auto; min-height: 0; height: calc((var(--win-cap) - var(--win-w)) / var(--arw, 1.6) + var(--win-h)); max-height: var(--player-cap, none); container-type: size; }
.rp-sticky > .player.broken { height: auto; container-type: normal; }
.rp-sticky .window { width: min(var(--win-cap), calc((100cqh - var(--win-h)) * var(--arw, 1.6) + var(--win-w))); margin: 0 auto; }
.rp-sticky .controls { width: 100%; }
.device-mobile .rp-sticky { --win-cap: min(360px, 100cqw); }
/* Over the case segments, an inactive stretch dims the segment under it. */
.rp-sticky .idle { background: color-mix(in srgb, var(--bg) 55%, transparent); pointer-events: none; }
.rp-watch { display: none; margin: 12px 0 0; text-align: center; font: 600 12px/16px var(--sans); color: var(--ink); cursor: pointer; }
.rp-open { display: none; position: absolute; inset: 0; z-index: 8; place-items: center; padding: 0; border: 0; border-radius: 0; background: none; color: #fff; cursor: pointer; }
.rp-open span { display: grid; place-items: center; width: 64px; height: 64px; border-radius: 50%; background: rgba(0, 0, 0, .62); box-shadow: 0 0 0 2px rgba(255, 255, 255, .85), 0 6px 24px rgba(0, 0, 0, .35); transition: transform .15s ease, background-color .15s ease; }
.rp-open svg { width: 26px; height: 26px; margin-left: 4px; }
.rp-open:hover span { background: rgba(0, 0, 0, .78); transform: scale(1.06); }
.rp-open:focus-visible { box-shadow: none; }
.rp-open:focus-visible span { box-shadow: 0 0 0 2px rgba(255, 255, 255, .85), var(--focus); }
.rp-stage.closed :is(.rp-right, .controls, .nowplaying, .big-play, [class^="ov-"]) { display: none !important; }
.rp-stage.closed .rp-open { display: grid; }
.rp-stage.closed .rp-watch { display: block; }
.rp-close { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 50%; border: 0; background: var(--subtle); color: var(--text); cursor: pointer; }
.rp-close:hover { background: var(--subtle-hover); }
.rp-right { position: relative; min-width: 0; }
.rp-list { display: grid; align-content: start; gap: 12px; }
.rp-stage.fit .rp-list { height: 100%; overflow-y: auto; overscroll-behavior: contain; }
.rp-list:focus-visible { border-radius: 12px; }
/* The fades over the list's ends, shown only where cards are cut off; decorative. */
.rp-fade { position: absolute; left: 0; right: 12px; z-index: 1; height: 64px; opacity: 0; pointer-events: none; transition: opacity .2s ease; }
.rp-fade.top { top: 0; background: linear-gradient(var(--bg), transparent); }
.rp-fade.bottom { bottom: 0; background: linear-gradient(transparent, var(--bg)); }
.rp-fade.on { opacity: 1; }
@media (min-width: 1206px) {
  /* The block keeps its width; the player takes all of it the list (400 px and its scrollbar's
     gutter) leaves, as tall as its shape makes it but, with its controls, at most 80% of the view
     (\`--pb-ctl\`, the controls under the player, set by the page's script). */
  .rp-stage:not(.closed) { display: grid; grid-template-columns: minmax(0, 1fr) 412px; gap: 32px; width: 1141px; margin-left: calc((100% - 1141px) / 2); align-items: stretch; }
  .rp-stage.fit:not(.closed) .rp-sticky { --player-cap: calc(80dvh - var(--pb-ctl, 90px)); }
  .rp-stage.fit:not(.closed) .rp-right { contain: size; }
  .rp-stage.fit .rp-list { padding-right: 12px; }
}
@media (max-width: 1205px) {
  .rp-right { margin-top: 12px; }
  .rp-stage.fit .rp-right { height: calc(100dvh - var(--bar) - var(--pb-h, 0px) - 36px); min-height: 160px; }
  /* The player no taller than leaves the list its least height under it: the view under the top
     bar, less the margins, the list's least and what the player block has besides the player
     (\`--pb-rest\`, its controls and the case playing now, set by the page's script). */
  .rp-stage.fit .rp-sticky { --player-cap: max(140px, calc(100dvh - var(--bar) - 36px - 160px - var(--pb-rest, 150px))); }
  .rp-fade { right: 0; }
}
.nowplaying { display: flex; align-items: center; gap: 12px; min-height: 52px; margin: 16px 0 0; padding: 8px 14px; border: 1px solid var(--border); border-radius: 26px; background: var(--panel); }
.np-n { font: var(--t-mono); color: var(--muted); white-space: nowrap; }
.np-title { flex: 1; min-width: 0; font: 400 16px/22px var(--sans); letter-spacing: -0.3px; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.np-chip { background: var(--accent-subtle); color: var(--text); }
.np-chip.none svg { display: none; }
.video-notes { margin: 12px 0 0; padding: 0; list-style: none; font: var(--t-control); color: var(--muted); }
.video-notes li { margin: 4px 0; overflow-wrap: anywhere; }


.by { margin: 6px 0 0; font: var(--t-mono); color: var(--header); }
/* The column's sections, Issues and Tests, 48 px apart. */
.block { margin-top: 48px; }
:is(.block, .issues-head) > h2 { display: flex; align-items: center; gap: 9px; margin: 0 0 16px; font: var(--t-section); letter-spacing: var(--ls-section); color: var(--text); }
/* A section's count: in brackets, at the heading's size, quieter than its name. */
:is(.block, .issues-head) > h2 .n { font-weight: 400; color: var(--muted); }
.issue-list { display: grid; gap: 16px; }
.issue { padding: 24px; border-radius: 16px; background: var(--card); scroll-margin-top: calc(var(--bar) + 20px); }
.issue-title { margin: 0; max-width: 381px; font: 700 16px/22px var(--sans); letter-spacing: -0.3px; color: var(--text); overflow-wrap: anywhere; }
.issue-why { margin: 12px 0 0; max-width: 381px; font: 400 16px/22px var(--sans); letter-spacing: -0.3px; color: var(--body-muted); overflow-wrap: anywhere; }
.issue-reason { margin: 12px 0 0; font: 400 16px/22px var(--sans); color: var(--fail-text); white-space: pre-wrap; overflow-wrap: anywhere; }
/* An issue the run does not show says so, where its screenshots would be. */
.issue-outside { margin: 20px 0 0; padding: 12px 14px; border: 1px dashed var(--border); border-radius: 10px; font: var(--t-body); letter-spacing: -0.3px; color: var(--body-muted); overflow-wrap: anywhere; }
.issue-outside strong { font-weight: 600; color: var(--text); }
/* Where an issue is in the video, when no screenshot of it says when. */
.issue-watch { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin: 20px 0 0; font: var(--t-small); color: var(--muted); }
.issue-watch .iw-k { font: var(--t-small-strong); color: var(--ink); }
.issue-watch .tc { display: inline-flex; align-items: center; height: 28px; padding: 0 12px; border-radius: 14px; background: var(--bg); box-shadow: inset 0 0 0 1px var(--divider); }
.issue-watch a.tc::before { content: ""; width: 0; height: 0; margin-right: 7px; border: solid transparent; border-width: 4px 0 4px 7px; border-left-color: currentColor; }
.issue-watch a.tc:hover { background: var(--accent); }
.issue-watch .iw-case { min-width: 0; font-style: italic; font-synthesis: style; overflow-wrap: anywhere; }
.issue-by { margin: 4px 0 0; font: var(--t-small); color: var(--muted); }
/* What the run said, word for word, folded under a short reason a person reads first. */
.more-info { margin: 6px 0 0; }
.case .more-info { margin-left: 35px; max-width: 330px; }
.skip .more-info { margin-left: 28px; }
.more-info summary { display: flex; align-items: center; gap: 4px; list-style: none; cursor: pointer; color: var(--muted); font: 400 12px/16px var(--sans); width: fit-content; border-radius: 4px; }
.more-info summary::-webkit-details-marker { display: none; }
.more-info summary:hover { color: var(--text); text-decoration: underline; text-underline-offset: 3px; }
.more-info .chev { margin-left: -2px; transition: transform .2s ease; }
.more-info[open] .chev { transform: rotate(90deg); }
.more-text { margin: 6px 0 0; color: var(--muted); font: 400 12px/16px var(--sans); white-space: pre-wrap; overflow-wrap: anywhere; }
/* An issue's evidence, under a divider: two columns, compared side by side (one alone takes the
   card's width, below). The screenshot that shows the bug sits on a red tile that reaches past it. */
/* The column gap leaves 12 px between two red-tinted figures, which reach 12 px past their cells. */
.ev-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px 36px; margin: 24px 0 0; padding-top: 24px; border-top: 1px solid var(--divider); align-items: start; }
.ev { margin: 0; container-type: inline-size; }
.ev .frame { width: 100%; border-radius: 6px; box-shadow: 0 0 0 1px var(--border); background: var(--bg); }
.ev.ev-red, .ev-grid .thumb.role-actual { margin: -12px; padding: 12px; border-radius: 11px; background: var(--fail-subtle); }
.ev.ev-red .frame { box-shadow: 0 0 0 2px var(--fail); }
.ev .frame:focus-visible { box-shadow: 0 0 0 1px var(--ring), 0 0 0 4px var(--ring-soft); }
.ev figcaption { display: grid; justify-items: start; margin-top: 8px; font: 400 12px/16px var(--sans); color: var(--muted); }
.ev .ev-time { margin-bottom: 8px; }
.ev-time .tc { display: inline-flex; align-items: center; height: 20px; padding: 0 8px; border-radius: 11px; background: var(--bg); box-shadow: inset 0 0 0 1px var(--divider); color: var(--text); }
.ev .ev-cap { font: 600 12px/16px var(--sans); color: var(--ink); overflow-wrap: anywhere; }
.ev .ev-case { margin-top: 4px; font-style: italic; overflow-wrap: anywhere; }
.ev-grid .thumb.large { width: auto; }
/* A lone evidence screenshot takes the card's width, so its marked text stays readable; two stay
   side by side, to be compared. */
.ev-grid:not(.two) { grid-template-columns: minmax(0, 1fr); }
/* What I didn't check, in its fold: the cases that could not finish, then the areas not tested. */
.skip { padding: 0 0 12px; margin: 0 0 12px; border-bottom: 1px solid var(--subtle); }
.skip-title { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin: 0; }
.skip-title .st { width: 20px; height: 20px; }
.skip-title strong { font-weight: 500; }
.skip .reason { margin: 6px 0 0 28px; }
.skip-links { margin: 6px 0 0 28px; font: var(--t-small); color: var(--muted); overflow-wrap: anywhere; }
.skip-links .k { font: var(--t-small-strong); margin-right: 4px; }
.skip-links a, .nt a { color: var(--muted); }
.skip-links a:hover, .nt a:hover { color: var(--text); }
.nt { margin: 0; padding: 0; list-style: none; display: grid; gap: 10px; font: var(--t-body); }
.nt li { padding: 0 0 10px; border-bottom: 1px solid var(--subtle); overflow-wrap: anywhere; }
.nt li:last-child { border-bottom: 0; padding-bottom: 0; }
.nt strong { display: block; font-weight: 500; color: var(--text); }
.nt .why { color: var(--muted); }
.nt .because { display: block; margin-top: 2px; font: var(--t-small); }

.case { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0 16px; padding: 16px; border: 1px solid var(--subtle); border-radius: 12px; background: var(--bg); cursor: pointer; scroll-margin-top: 20px; transition: border-color var(--ease); }
.case:not(.on):hover { border-color: var(--border); }
.case.on { border-color: var(--accent-border); }
.case-body { min-width: 0; }
.case-head { display: flex; align-items: flex-start; gap: 13px; }
.case-head .st { margin-top: -1px; }
.case-body > .time { margin: 8px 0 0 35px; }
.case-more, .case > template { grid-column: 1 / -1; }
/* A case's screenshots as a pile: the one in front, another behind it, and how many more. A case
   that did not pass shows only the screenshot it stopped at, in a red frame. */
.stack { position: relative; display: block; width: 130px; height: 85px; margin: 4px 8px 0 0; padding: 0; border: 0; background: none; cursor: zoom-in; }
.stack img { position: absolute; right: 0; bottom: 0; width: 120px; height: 76px; object-fit: cover; object-position: top; border-radius: 5px; box-shadow: 0 0 0 1px var(--border), var(--shadow-thumb); background: var(--bg); }
.stack img.behind { right: 10px; bottom: 9px; box-shadow: 0 0 0 1px var(--border); }
.stack.st-actual { width: 124px; height: 79px; margin-right: 6px; }
.stack.st-actual img:not(.behind) { width: 124px; height: 79px; box-shadow: 0 0 0 2px var(--fail); }
.stack.st-actual img.behind, .stack.st-actual .stack-n { display: none; }
.stack:focus-visible { outline: none; }
.stack:focus-visible img:not(.behind) { box-shadow: 0 0 0 1px var(--ring), 0 0 0 4px var(--ring-soft); }
.stack-n { position: absolute; right: 5px; bottom: 4px; min-width: 32px; height: 23px; padding: 0 8px; border-radius: 12px; background: var(--more-bg); color: var(--text); font: 400 12px/23px var(--sans); text-align: center; box-shadow: 0 0 0 1px var(--more-border); }
.stack > .unloaded { display: none; }
/* A pile whose images cannot load says so in their place. */
.stack.broken { width: auto; height: auto; max-width: 130px; }
.stack.broken img, .stack.broken .stack-n { display: none; }
.stack.broken > .unloaded { display: block; padding: 8px 10px; border-radius: 6px; background: var(--subtle); font: var(--t-small); color: var(--text); }
.stack:hover img:not(.behind) { box-shadow: 0 0 0 1px var(--border-strong), 0 4px 10px rgba(0,0,0,.16); }
.stack.st-actual:hover img:not(.behind) { box-shadow: 0 0 0 2px var(--fail), 0 4px 10px rgba(0,0,0,.16); }
.case-head h3 { flex: 1; min-width: 0; margin: 0; font: 600 16px/20px var(--sans); letter-spacing: -0.45px; color: var(--text); }
.case-go { all: unset; cursor: pointer; overflow-wrap: anywhere; }
.case-go:focus-visible { outline: 2px solid transparent; border-radius: 4px; box-shadow: var(--focus); }
.case-head .st-label { margin-left: 12px; font: 500 12px/16px var(--sans); letter-spacing: -0.2px; }
.time { flex: none; }
:is(.case, .t-row).on .time { background: var(--accent); color: var(--on-accent); font: var(--t-mono-strong); }
.eq { display: none; gap: 2px; align-items: flex-end; height: 10px; }
:is(.case, .t-row).on .eq { display: inline-flex; }
.eq i { width: 2px; height: 100%; background: currentColor; animation: eq 0.9s ease-in-out infinite; }
.eq i:nth-child(2) { animation-delay: -.3s; } .eq i:nth-child(3) { animation-delay: -.6s; }
@keyframes eq { 0%, 100% { transform: scaleY(.3); } 50% { transform: scaleY(1); } }
.eq i { transform-origin: bottom; }
.chip.tc { display: inline-flex; padding: 0 10px; }
.agent-verdict { margin: 8px 0 0 35px; color: var(--st); font: var(--t-control); overflow-wrap: anywhere; }
.agent-verdict .k { font: var(--t-small-strong); margin-right: 6px; }
.agent-verdict .checked { display: block; margin-top: 2px; color: var(--muted); font: var(--t-small); }
.reason { margin: 8px 0 0 35px; max-width: 330px; color: var(--st); font: 400 12px/16px var(--sans); white-space: pre-wrap; overflow-wrap: anywhere; }
/* The issues found in a case (also one that passed its checks), each a link to it in Issues: its
   number as a red pill, then its title; the same pill on the steps that showed it and the row in
   Tests. */
.case-issues { list-style: none; display: grid; gap: 6px; margin: 10px 0 0 35px; padding: 0; max-width: 330px; }
.case-issue { display: flex; align-items: baseline; gap: 8px; color: var(--fail-text); font: 400 12px/16px var(--sans); text-decoration: none; overflow-wrap: anywhere; border-radius: 4px; }
.case-issue:hover .ci-t { text-decoration: underline; text-underline-offset: 3px; }
.case-issue:focus-visible, .step-issue:focus-visible { outline: 2px solid transparent; box-shadow: var(--focus); }
.ci-n, .step-issue, .t-issues { flex: none; padding: 0 7px; border-radius: 999px; background: var(--fail-subtle); color: var(--fail-text); font: var(--t-small-strong); white-space: nowrap; }
.ci-t { min-width: 0; }
/* A passed case with an issue: a warning sign after its check. */
.st-pair { display: inline-flex; align-items: center; gap: 4px; flex: none; }
.st-warn { display: inline-grid; place-items: center; flex: none; width: 22px; height: 22px; color: var(--warn); cursor: help; }
.st-warn svg { width: 18px; height: 18px; }
.step-issues { display: inline-flex; flex-wrap: wrap; gap: 4px; margin-left: 6px; vertical-align: baseline; }
.step-issue { text-decoration: none; }
.step-issue:hover { text-decoration: underline; text-underline-offset: 3px; }
.thumbs { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 12px 0 0 35px; }
.thumb { margin: 0; width: 92px; }
.thumb.large { width: auto; }
/* A thumbnail whose image cannot load grows to say so in words. */
.thumb.broken { width: 100%; }
.thumb.broken .frame { width: 100%; }
.thumb .frame { width: 92px; border-radius: 6px; box-shadow: 0 0 0 1px var(--border); background: var(--bg); }
.thumb .frame:focus-visible { box-shadow: 0 0 0 1px var(--ring), 0 0 0 4px var(--ring-soft); }
.thumbs.large { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; }
.thumbs.large.one { grid-template-columns: minmax(0, 1fr); }
.thumb.large .frame { width: 100%; }
.thumb.role-actual .frame { box-shadow: 0 0 0 2px var(--fail); }
.thumb.role-actual .frame:focus-visible { box-shadow: 0 0 0 2px var(--fail), 0 0 0 5px var(--ring-soft); }
.thumb figcaption { margin-top: 6px; font: var(--t-small); color: var(--muted); }
.thumb.role-actual figcaption { font: var(--t-small-strong); color: var(--fail-text); }
.thumb.missing { font: var(--t-small); color: var(--muted); }
.case-more { margin: 12px 0 0 35px; font: var(--t-body); cursor: auto; }
/* A collapsible: its chevron turns down when open. */
.case-more summary { display: flex; align-items: center; gap: 4px; list-style: none; cursor: pointer; color: var(--muted); font: 400 12px/16px var(--sans); width: fit-content; border-radius: 4px; }
.case-more summary::-webkit-details-marker { display: none; }
.case-more summary:hover { color: var(--text); text-decoration: underline; text-underline-offset: 3px; }
.case-more .chev { margin-left: -2px; transition: transform .2s ease; }
.case-more[open] .chev { transform: rotate(90deg); }
.case-more[open] summary { margin-bottom: 10px; }
/* Folds open and close by sliding their content's height and fading it, in CSS alone (the clip
   margin leaves room for focus rings at the edge); a browser
   without ::details-content or interpolate-size just opens them at once. */
.case-more, .fold { interpolate-size: allow-keywords; }
.case-more summary, .fold summary { transition: margin-bottom .3s cubic-bezier(.2, 0, 0, 1); }
.case-more::details-content, .fold::details-content { block-size: 0; overflow: clip; overflow-clip-margin: 4px; opacity: 0; transition: block-size .3s cubic-bezier(.2, 0, 0, 1), opacity .2s ease, content-visibility .3s allow-discrete; }
.case-more[open]::details-content, .fold[open]::details-content { block-size: auto; opacity: 1; }
@media (prefers-reduced-motion: reduce) { .case-more::details-content, .fold::details-content { transition: none; } }
.case-id { margin: 0 0 8px; font: var(--t-small); color: var(--muted); }
.success, .continued { margin: 0 0 10px; overflow-wrap: anywhere; }
.success .k, .continued .k { color: var(--muted); }
.video-problem { margin: 0 0 10px; color: var(--fail-text); }
.steps { list-style: none; margin: 0; padding: 0; border: 1px solid var(--border); border-radius: 10px; overflow: hidden; background: var(--bg); }
.step { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto; align-items: baseline; gap: 8px; padding: 7px 10px; border-top: 1px solid var(--border); }
.step:first-child { border-top: 0; }
.step-n { font: var(--t-mono); color: var(--muted); text-align: right; }
.step-text { overflow-wrap: anywhere; }
.step-text code { padding: 1px 5px; border-radius: 4px; background: var(--subtle); }
.step-text q.value { font-weight: 500; }
.step-files { display: block; margin-top: 4px; font: var(--t-small); color: var(--muted); }
.step-file { display: block; }
.step-state { grid-column: 2 / -1; font: var(--t-small); color: var(--muted); }
.step.st-not-run .step-text, .step.st-not-run .step-n { color: var(--muted); }
.step.st-decided { background: var(--bg-2); box-shadow: inset 3px 0 0 var(--sc); }
.step.st-decided .step-state { color: var(--st); font-weight: 500; }
.tc { display: inline-block; font: var(--t-mono); padding-block: 2px; color: var(--text); background: var(--subtle); border-radius: 999px; padding: 0 8px; text-decoration: none; white-space: nowrap; }
a.tc:hover { background: var(--accent); color: var(--on-accent); }
.tc.off { background: none; color: var(--muted); }
.writeup { margin: 14px 0 0; }
.writeup h4 { margin: 12px 0 4px; font: var(--t-small-strong); }
.writeup ul { margin: 0; padding-left: 18px; }
.writeup li { margin-bottom: 3px; overflow-wrap: anywhere; }
.moments { list-style: none; margin: 0; padding: 0; }
.moments li { display: flex; gap: 10px; align-items: baseline; padding: 3px 0; overflow-wrap: anywhere; }
.observed { margin-top: 10px; padding: 8px 12px; border: 1px dashed var(--border-strong); border-radius: 10px; }
.observed h4 { margin-top: 0; }

/* The folds under the player: What I didn't check, What to test next and Run details, 48 px rows
   between thin lines, each closed until opened. */
.after { margin-top: 48px; font: var(--t-body); }
.after h2 { margin: 0; font: 600 16px/20px var(--sans); letter-spacing: -0.3px; color: var(--text); }
.after h2 .n { font-weight: inherit; }
.fold { border-top: 1px solid var(--subtle); }
.fold:last-of-type { border-bottom: 1px solid var(--subtle); }
.fold summary { display: flex; align-items: center; gap: 6px; min-height: 48px; padding: 0 4px; list-style: none; cursor: pointer; border-radius: 4px; }
.fold summary::-webkit-details-marker { display: none; }
.fold summary:hover h2 { text-decoration: underline; text-underline-offset: 3px; }
.fold summary:focus-visible { outline: 2px solid transparent; box-shadow: var(--focus); }
.fold .chev { color: var(--text); transition: transform .2s ease; }
.fold[open] .chev { transform: rotate(90deg); }
.fold-body { padding: 0 4px 16px 26px; }
.next { margin: 0; padding-left: 20px; }
.next li { margin: 5px 0; overflow-wrap: anywhere; }
.details dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 16px; margin: 0; }
.details dt { color: var(--muted); }
.details dd { margin: 0; overflow-wrap: anywhere; }
.state-errored { color: var(--fail-text); font-weight: 500; }
.details .file { font: var(--t-mono); }
.details p { margin: 10px 0 0; color: var(--muted); }
.asked { white-space: pre-wrap; }

/* The screenshot viewer, as screw-bugs Cloud's dialogs: a 24 px card with a faint ring over the
   page dimmed and blurred a little, springing in. The screenshot fills its top, with round
   buttons over it; under it the issue's or case's title and the legend of its marks. */
.viewer { width: min(1100px, calc(100vw - 32px)); max-width: none; max-height: calc(100dvh - 32px); padding: 0; border: 0; border-radius: 24px; background: var(--bg); color: var(--text); box-shadow: 0 25px 50px -12px rgba(0, 0, 0, .25), 0 0 0 1px color-mix(in srgb, var(--text) 8%, transparent); overflow: hidden; }
.viewer[open] { display: flex; flex-direction: column; animation: viewer-in .35s cubic-bezier(.22, 1, .36, 1); }
.viewer::backdrop { background: rgba(0, 0, 0, .3); -webkit-backdrop-filter: blur(2px); backdrop-filter: blur(2px); }
.viewer[open]::backdrop { animation: scrim-in .2s ease-out; }
@keyframes viewer-in { from { opacity: 0; transform: translateY(12px) scale(.94); } }
@keyframes scrim-in { from { opacity: 0; } }
.v-stage { position: relative; flex: 1; min-height: 0; display: flex; background: var(--bg-2); }
.v-body { flex: 1; min-height: 0; overflow: auto; }
.v-body .vshot { margin: 0; }
.v-body .frame { background: var(--bg-2); }
.v-body figcaption { display: none; }
.v-btn { position: absolute; z-index: 1; display: grid; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 50%; background: var(--bg); color: var(--text); box-shadow: 0 2px 8px rgba(0, 0, 0, .15); cursor: pointer; }
.v-btn:hover { background: var(--subtle); }
/* The top bar holds the close button, screw-bugs Cloud's dialog close: a 32 px round ghost button,
   muted until hovered. */
.v-top { display: flex; justify-content: flex-end; align-items: center; flex: none; height: 44px; padding: 0 8px; background: var(--bg); }
.v-close { display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 1px solid transparent; border-radius: 50%; background: none; color: var(--muted); cursor: pointer; }
.v-close:hover { background: color-mix(in srgb, var(--text) 5%, transparent); color: var(--text); }
.v-close:active { transform: translateY(1px); }
.v-prev, .v-next { top: 50%; margin-top: -22px; }
.v-prev { left: 16px; }
.v-next { right: 16px; }
.v-bar { padding: 24px 44px 28px; background: var(--bg); }
.v-cap { margin: 0; font: 700 24px/30px var(--sans); letter-spacing: -0.6px; color: var(--text); overflow-wrap: anywhere; }
.v-legend .mk-legend { margin: 12px 0 0; font: 400 16px/22px var(--sans); color: var(--muted); }
.v-legend .mk-legend li { align-items: center; }
/* The viewer shows every mark (no switch) and, under the legend, when the screenshot was taken:
   a timecode that plays the video from there. */
.v-time { margin: 12px 0 0; }
.v-time:empty { display: none; }
.v-time .tc { display: inline-flex; align-items: center; height: 24px; padding: 0 10px; border-radius: 12px; }
@media (max-width: 640px) {
  .viewer { width: calc(100vw - 24px); border-radius: 20px; }
  .v-btn { width: 36px; height: 36px; }
  .v-prev, .v-next { margin-top: -18px; }
  .v-prev { left: 8px; }
  .v-next { right: 8px; }
  .v-bar { padding: 16px 20px 20px; }
  .v-cap { font: 700 16px/22px var(--sans); letter-spacing: -0.3px; }
  .v-legend .mk-legend { margin-top: 8px; font: 400 12px/16px var(--sans); }
}

@media (max-width: 900px) {
  .rp { padding-bottom: 48px; }
  .rp-main { padding: 16px 12px 0; }
  .stack { width: 92px; height: 60px; margin: 0; }
  .stack img { width: 84px; height: 53px; }
  .stack img.behind { right: 8px; bottom: 7px; }
  .stack.st-actual, .stack.st-actual img:not(.behind) { width: 88px; height: 56px; }
  .stack-n { right: 4px; bottom: 3px; min-width: 28px; height: 19px; padding: 0 6px; font: 400 12px/19px var(--sans); }
  /* Text 16 px from the screen's edges, boxes 12 px. */
  .rp-head, .block > h2, .issues-head, .t-sum, .after { padding-inline: 4px; }
  .rp-head h1 { font: 700 24px/30px var(--sans); letter-spacing: -0.3px; }
  .chip.dur { height: 24px; padding: 0 10px; }
  .sum { padding: 16px; }
  .sum-k { margin: 16px 0 9px; }
  .sum-hr { margin: 16px -16px 0; }
  .sum-hr + .sum-k, .sum-src { margin-top: 17px; }
  .sum-hr + .sum-chips { margin-top: 16px; }
  .issues-head { flex-direction: column; align-items: flex-start; margin-bottom: 12px; }
  .issue-foot { flex-direction: column; align-items: flex-start; }
  .block, .rp-stage { margin-top: 32px; }
  :is(.block, .issues-head) > h2 { margin-bottom: 12px; font: 700 24px/30px var(--sans); }
  .block .issues-head > h2 { margin-bottom: 0; }
  :is(.block, .issues-head) > h2 .st { width: 20px; height: 20px; }
  .issue-list { gap: 12px; }
  .issue { padding: 16px; border-radius: 12px; }
  .issue-why { margin-top: 8px; }
  .ev-grid { margin-top: 16px; padding-top: 16px; gap: 16px 28px; }
  .ev.ev-red, .ev-grid .thumb.role-actual { margin: -8px; padding: 8px; border-radius: 10px; }
  /* A Tests row: the icon, the title wrapping beside it, its times under the title. */
  .t-list { border-radius: 12px; }
  .t-row { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start; gap: 6px 10px; min-height: 0; padding: 14px; }
  .t-title { white-space: normal; overflow: visible; }
  .t-row .time, .t-row .t-issues { grid-column: 2; justify-self: start; }
  .rp-open span { width: 52px; height: 52px; }
  .rp-open svg { width: 22px; height: 22px; margin-left: 3px; }
  .rp-sticky .window { box-shadow: none; }
  .rp-fade { height: 56px; }
  /* The case playing now on two lines: its number and title, then what is playing. */
  .nowplaying { display: grid; grid-template-columns: auto auto minmax(0, 1fr); align-items: center; gap: 4px 10px; min-height: 0; margin-top: 12px; padding: 10px 12px; border-radius: 10px; }
  .np-title { font: 400 16px/22px var(--sans); }
  .nowplaying .np-chip { grid-column: 2 / -1; justify-self: start; height: 20px; padding: 0 8px; }
  .case { gap: 0 12px; }
  .case-head { gap: 8px; }
  .case-head .st { width: 20px; height: 20px; margin-top: 0; }
  .case-head h3 { letter-spacing: -0.3px; }
  .case-head .st-label { margin-left: 8px; }
  .case-body > .time, .reason, .agent-verdict, .thumbs, .case-issues { margin-left: 28px; }
  .case-more, .case .more-info { margin-left: 28px; }
  .case-body > .time { height: 24px; }
  .reason { font: 400 12px/16px var(--sans); }
  .after { padding-inline: 0; }
  /* The controls on one row, at the phone design's sizes. */
  .rp .line2 { flex-wrap: nowrap; justify-content: space-between; gap: 4px; }
  .rp .play, .rp .full, .rp .link, .rp .rp-close { width: 32px; height: 32px; }
  .rp .speed button { min-width: 34px; height: 26px; }
  .rp .toggle { gap: 6px; }
  .rp .toggle .knob { width: 30px; height: 18px; }
  .rp .toggle .knob::after { width: 12px; height: 12px; }
  .rp .toggle[aria-pressed="true"] .knob::after { left: 15px; }
  .rp label.toggle input { width: 30px; height: 18px; }
  .rp label.toggle input::after { width: 12px; height: 12px; }
  .rp label.toggle input:checked::after { left: 15px; }
}
/* Narrower than the phone design, or with the "Cursor" switch too, the controls wrap rather than
   run off the screen. */
@media (max-width: 379px) {
  .rp .line2 { flex-wrap: wrap; justify-content: center; gap: 8px; }
}
@media (max-width: 900px) {
  .rp .line2:has(#rp-cursor-toggle:not([hidden])) { flex-wrap: wrap; justify-content: center; gap: 8px 12px; }
}
/* Fullscreen (see the shared \`.fs\` styles) is the player alone: the rest of the column, the
   cases, the case playing now, the video notes, the collapse button and the floating walkthrough
   stay out, the caption under the video saying the step playing now. */
.rp:is(:fullscreen, .focus) :is(.rp-col > :not(.rp-stage), .rp-right, .nowplaying, .video-notes, .rp-watch, .rp-close) { display: none !important; }
.rp:is(:fullscreen, .focus) .rp-col { max-width: none; }
.rp:is(:fullscreen, .focus) .rp-stage { display: block; width: auto; margin: 0; }
/* The open player's caps (80% of the view, or room for the list) are not fullscreen's. */
.rp:is(:fullscreen, .focus) .rp-stage.fit .rp-sticky { --player-cap: none; }
`;

const caseAnchor = (id: string) => `case-${id}`;

/** A timecode: a link that opens the video at that time, which the page's script turns into a
 * seek of the one player. The time is in the text either way. */
const timecode = (
  sessions: ReadonlyMap<number, string>,
  session: number,
  ms: number,
  label?: string,
) => {
  const src = sessions.get(session);
  const text = formatTimecode(ms);
  if (src === undefined) return html`<span class="tc off">${text}</span>`;
  const t = fragmentSeconds(ms);
  return html`<a
    class="tc"
    href="${`${src}#t=${t}`}"
    data-s="${String(session)}"
    data-t="${t}"
    aria-label="${`Play the video from ${text}${label ? `: ${label}` : ''}`}"
    >${text}</a
  >`;
};

const stepStateLabel: Record<StepState, string> = {
  done: '',
  decided: 'Decided the result',
  'not-run': 'Not run',
  unknown: '',
};

/** The files an upload step sends: name, size once it ran, and what the job says each is. */
const uploadFiles = (step: CaseView['steps'][number]) => {
  const files = uploadNotes(step.step, step.timing?.files);
  return files.length === 0
    ? ''
    : html`<span class="step-files"
        >${files.map(
          (file) =>
            html`<span class="step-file"
              ><code>${file.name}</code>${
                file.size !== undefined
                  ? html` <span class="note">${formatBytes(file.size)}</span>`
                  : ''
              }${
                file.note !== undefined ? html` <span class="note">(${file.note})</span>` : ''
              }${file.about !== undefined ? html`: ${file.about}` : ''}</span
            >`,
        )}</span
      >`;
};

const stepRow = (
  view: CaseView,
  step: CaseView['steps'][number],
  issues: ReadonlyArray<CaseIssue>,
  sessions: ReadonlyMap<number, string>,
  meta: boolean,
) => {
  const seen = issues.filter((issue) => issue.steps.has(step.index));
  const wait = waitNote(step.step, step.state === 'done' || step.state === 'decided');
  const decided = step.state === 'decided';
  const fb = metaAttributes(meta, { step: step.index });
  return html`<li
    class="step st-${step.state}${decided ? ` s-${view.checkStatus}` : ''}"
    ${decided ? html` aria-current="step"` : ''}${fb}
  >
    <span class="step-n">${step.index}</span>
    <span class="step-text"
      >${textParts(stepParts(step.step))}${
        step.implicit
          ? html` <span class="note">(added: every case starts at the job URL)</span>`
          : ''
      }${wait !== undefined ? html` <span class="note">(${wait})</span>` : ''}${uploadFiles(step)}${
        seen.length > 0
          ? html`<span class="step-issues"
              >${seen.map((issue) => issueLink(issue, 'step-issue', meta, `Issue ${issue.n}`))}</span
            >`
          : ''
      }</span
    >
    <span class="step-time"
      >${step.timing ? timecode(sessions, view.entry.session ?? 1, step.timing.startMs) : ''}</span
    >
    ${stepStateLabel[step.state] ? html`<span class="step-state">${stepStateLabel[step.state]}</span>` : ''}
  </li>`;
};

const list = (items: ReadonlyArray<string> | undefined) =>
  items && items.length > 0
    ? html`<ul>
        ${items.map((item) => html`<li>${item}</li>`)}
      </ul>`
    : html`<p class="note">Nothing noted.</p>`;

/** The agent's did / worked / didn't, key moments and unchecked observations for one case. */
const caseWriteUp = (view: CaseView, sessions: ReadonlyMap<number, string>) => {
  const written = view.findings;
  if (written === undefined) return '';
  const moments = written.keyMoments ?? [];
  const observed = written.observed ?? [];
  return html`<div class="writeup">
    <p class="by">The agent's write-up</p>
    <h4>What we did</h4>
    ${list(written.did)}
    <h4>What worked</h4>
    ${list(written.worked)}
    <h4>What didn't</h4>
    ${list(written.didnt)}
    ${
      moments.length > 0
        ? html`<h4>Key moments</h4>
            <ol class="moments">
              ${moments
                .toSorted((a, b) => a.ms - b.ms)
                .map(
                  (m) =>
                    html`<li>
                      ${timecode(sessions, view.entry.session ?? 1, m.ms, m.label)}<span
                        >${m.label}</span
                      >
                    </li>`,
                )}
            </ol>`
        : ''
    }
    ${
      observed.length > 0
        ? html`<div class="observed">
            <h4>Observed, not checked by a step</h4>
            <ul>
              ${observed.map((o) => html`<li>${o}</li>`)}
            </ul>
          </div>`
        : ''
    }
  </div>`;
};

/* The meta row's icons and the now-playing chip's, from Lucide (see `icons.ts`). */
const clockIcon = icon('timer', { size: 15 });
const loopIcon = icon('refresh-cw', { size: 14, strokeWidth: 2.25 });

/** The time chip of a case: `0:05–0:12`, its playing marker, or nothing without times. */
const timeChip = (span: CaseSpan | undefined) =>
  span === undefined
    ? ''
    : html`<span class="chip time"
        ><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span
        ><span class="sr">Plays </span>${formatClock(span.startMs)}–${formatClock(span.endMs)}</span
      >`;

/**
 * A pile of a case's screenshots for its card: in front the first one taken (for a case that did
 * not pass, the one it stopped at), with the next one behind it and the count of the rest. It
 * opens the viewer at the one in front.
 */
const shotStack = (view: CaseView, shots: ReadonlyArray<CaseShot>, assets: Assets) => {
  const actual = shots.findIndex((s) => s.role === 'actual');
  const front = actual >= 0 ? actual : 0;
  const top = shots[front];
  const file = top === undefined ? undefined : safeRelative(top.shot.path);
  if (top === undefined || file === undefined) return '';
  const behind = shots.find((s, i) => i !== front && safeRelative(s.shot.path) !== undefined);
  const behindFile = behind === undefined ? undefined : safeRelative(behind.shot.path);
  const more = shots.length - 1;
  // With the metadata (`RenderOptions.metadata`) in the same fragment, so a page without it is as
  // before, byte for byte (so for every part below).
  const shotMeta = metaAttributes(assets.meta, { shot: top.shot.shot?.id });
  const shotAttr = html`data-shot="${String(front)}"${shotMeta}`;
  return html`<button
    type="button"
    class="${`stack${top.role === 'actual' ? ' st-actual' : ''}`}"
    ${shotAttr}
    aria-label="${`${shots.length} ${shots.length === 1 ? 'screenshot' : 'screenshots'} of ${view.entry.title}`}"
  >
    ${behindFile ? html`<img class="behind" src="${assets.url(behindFile)}" alt="" loading="lazy" />` : ''}<img
      src="${assets.url(file)}"
      alt=""
      loading="lazy"
    /><span class="unloaded" aria-hidden="true">Screenshots didn't load</span>${
      more > 0 ? html`<span class="stack-n" aria-hidden="true">+${more}</span>` : ''
    }
  </button>`;
};

/** The screenshots the viewer steps through for a card, in order, as a template. */
const shotTemplate = (
  shots: ReadonlyArray<CaseShot>,
  sessions: ReadonlyMap<number, string>,
  session: number,
  assets: Assets,
) =>
  html`<template class="shots"
    >${shots.map((s) =>
      viewerShot(
        s,
        s.shot.shot?.atMs !== undefined ? timecode(sessions, session, s.shot.shot.atMs) : '',
        assets,
      ),
    )}</template
  >`;

/**
 * Why a case did not pass, as a person reads it first: the plain reason (`CaseView.plainReason`,
 * or `lead`, the agent's own words), in `className`; then what the run said word for word, folded
 * under "More info", when that says more. Just the run's reason when there is nothing plainer.
 */
const reasonLead = (view: CaseView, className: string, lead?: string) => {
  const said = view.entry.reason;
  const plain = lead ?? view.plainReason;
  const first = plain ?? said;
  return first === undefined ? '' : html`<p class="${className}">${first}</p>`;
};

const reasonMore = (view: CaseView, lead?: string) => {
  const said = view.entry.reason;
  const plain = lead ?? view.plainReason;
  return plain === undefined || said === undefined || said === plain
    ? ''
    : html`<details class="more-info">
        <summary>${icon('chevron-right', { size: 14, className: 'chev' })}More info</summary>
        <p class="more-text">${said}</p>
      </details>`;
};

/** A link to an issue in Issues, as a case's card, step or row names it. */
const issueLink = (issue: CaseIssue, className: string, meta: boolean, text: string | Markup) => {
  const attrs = html`class="${className}"
  href="${`#${issue.anchor}`}"${metaAttributes(meta, {
    issue: issue.anchor,
  })}`;
  return html`<a ${attrs}>${text}</a>`;
};

/**
 * The issues found in a case, under how it ended: each its number and title, linking to it in
 * Issues, so a case that passed its checks still shows what the agent found in it.
 */
const caseIssueList = (issues: ReadonlyArray<CaseIssue>, meta: boolean) =>
  issues.length === 0
    ? ''
    : html`<ul class="case-issues" aria-label="Issues found in this test">
        ${issues.map(
          (issue) =>
            html`<li>
              ${issueLink(
                issue,
                'case-issue',
                meta,
                html`<span class="ci-n">Issue ${String(issue.n)}</span
                  ><span class="ci-t">${issue.title}</span>`,
              )}
            </li>`,
        )}
      </ul>`;

/**
 * A case's status icon, as on its card and its row in Tests. A case that passed its checks but in
 * which the agent found an issue (outside what the case checks) gets a warning sign after its
 * check, saying so as its tooltip and its label, the two kept together as one item so a layout
 * that places the icon places both. A case that did not pass gets none: its status already says
 * something went wrong.
 */
const caseStatusIcon = (status: CaseStatus, issues: ReadonlyArray<CaseIssue>) =>
  status !== 'passed' || issues.length === 0
    ? statusIcon(status)
    : html`<span class="st-pair"
        >${statusIcon(status)}<span
          class="st-warn"
          role="img"
          aria-label="Unrelated issue found"
          title="Unrelated issue found"
          >${icon('triangle-alert', { size: 18, strokeWidth: 2.25 })}</span
        ></span
      >`;

/** How many issues were found in a case, on its row in Tests (nothing when none). */
const issueCount = ([first, ...rest]: ReadonlyArray<CaseIssue>) =>
  first === undefined
    ? ''
    : html`<span class="t-issues"
        >${rest.length === 0 ? `Issue ${first.n}` : `${rest.length + 1} issues`}</span
      >`;

/** One case: what it is, how it ended, its screenshots, and (folded) its steps and write-up. */
const caseCard = (
  view: CaseView,
  position: number,
  span: CaseSpan | undefined,
  issues: ReadonlyArray<CaseIssue>,
  sessions: ReadonlyMap<number, string>,
  assets: Assets,
) => {
  const { entry } = view;
  const shots = caseShots(view);
  const success = view.spec?.success?.trim();
  const session = entry.session ?? 1;
  const timed = span !== undefined && sessions.has(span.session);
  const caseMeta = metaAttributes(assets.meta, { case: entry.id });
  const labelAttr = html`data-label="${statusLabel[entry.status]}"${caseMeta}`;
  return html`<article
    class="case s-${entry.status}"
    id="${caseAnchor(entry.id)}"
    data-i="${String(position)}"
    data-id="${entry.id}"
    data-status="${entry.status}"
    ${labelAttr}
    ${
      timed
        ? html` data-s="${String(span.session)}" data-t0="${fragmentSeconds(span.startMs)}"
          data-t1="${fragmentSeconds(span.endMs)}"`
        : ''
    }
  >
    <div class="case-body">
      <div class="case-head">
        ${caseStatusIcon(entry.status, issues)}
        <h3>
          <button type="button" class="case-go">${entry.title}</button
          ><span class="${entry.status === 'passed' ? 'sr' : 'st-label'}"
            ><span class="sr">: </span>${statusLabel[entry.status]}</span
          >
        </h3>
      </div>
      ${timeChip(span)}
      ${
        view.agentFailed !== undefined
          ? html`<p class="agent-verdict">
              <span class="k">Agent's verdict</span>${view.agentFailed}
              <span class="checked">${checksNote(view.checkStatus)}</span>
            </p>`
          : view.agentPassed !== undefined
            ? html`<p class="agent-verdict">
                <span class="k">Passed by the agent's review</span>${view.agentPassed}
                <span class="checked"
                  >${checksNote(view.checkStatus)}${entry.reason ? `: ${entry.reason}` : ''}</span
                >
              </p>`
            : ''
      }
      ${
        view.agentPassed === undefined ? html`${reasonLead(view, 'reason')}${reasonMore(view)}` : ''
      }
      ${caseIssueList(issues, assets.meta)}
    </div>
    ${shotStack(view, shots, assets)}
    <details class="case-more">
      <summary>${icon('chevron-right', { size: 14, className: 'chev' })}Steps and details</summary>
      <p class="case-id">
        <code>${entry.id}</code>${view.spec ? '' : html` · no steps recorded for this case`}
      </p>
      ${view.video?.problem ? html`<p class="video-problem">Video missing or incomplete: ${view.video.problem}</p>` : ''}
      ${
        entry.continuedFrom === undefined
          ? ''
          : html`<p class="continued">
              <span class="k">Continued</span> from case
              <a href="#${caseAnchor(entry.continuedFrom)}"><code>${entry.continuedFrom}</code></a
              >, on the page it ended on
            </p>`
      }
      ${success ? html`<p class="success"><span class="k">Success looks like</span> ${success}</p>` : ''}
      ${
        view.steps.length > 0
          ? html`<ol class="steps">
              ${view.steps.map((step) => stepRow(view, step, issues, sessions, assets.meta))}
            </ol>`
          : ''
      }
      ${caseWriteUp(view, sessions)}
    </details>
    ${shotTemplate(shots, sessions, session, assets)}
  </article>`;
};

/** A link that plays a case's part of the video, as `0:13–0:19`, or the times alone. */
const spanLink = (span: CaseSpan | undefined, sessions: ReadonlyMap<number, string>) => {
  if (span === undefined) return '';
  const text = `${formatClock(span.startMs)}–${formatClock(span.endMs)}`;
  const src = sessions.get(span.session);
  if (src === undefined) return html`<span class="chip time">${text}</span>`;
  const t = fragmentSeconds(span.startMs);
  return html`<a
    class="chip time tc"
    href="${`${src}#t=${t}`}"
    data-s="${String(span.session)}"
    data-t="${t}"
    aria-label="${`Play the video from ${text}`}"
    >${text}</a
  >`;
};

/** Where in the run a screenshot is: its case, and the shot as that case lists it. */
interface ShotHome {
  readonly view: CaseView;
  readonly shot: CaseShot;
}

const shotHomes = (views: ReadonlyArray<CaseView>): ReadonlyMap<string, ShotHome> =>
  new Map(
    views.flatMap((view) =>
      caseShots(view).flatMap((shot) =>
        shot.shot.shot === undefined ? [] : [[shot.shot.shot.id, { view, shot }] as const],
      ),
    ),
  );

/**
 * The agent's fixes as Issues lists them: most severe first, numbered from 1 in that order, each
 * with its evidence (the screenshots it gave that carry its marks, in its order).
 */
interface FixIssue {
  readonly fix: Fix;
  /** Its place in the findings: marks' `fixes` and its anchor (`issue-<i + 1>`) count by it. */
  readonly i: number;
  readonly n: number;
  readonly evidence: ReadonlyArray<ShotHome>;
}

const fixIssues = (
  bundle: ReportBundle,
  homes: ReadonlyMap<string, ShotHome>,
): ReadonlyArray<FixIssue> =>
  (bundle.findings?.fixes ?? [])
    .map((fix, i) => ({ fix, i }))
    .toSorted((a, b) => severityRank(a.fix.severity) - severityRank(b.fix.severity))
    .map(({ fix, i }, k) => ({
      fix,
      i,
      n: k + 1,
      evidence: [...new Set((fix.evidence ?? []).map((e) => e.shot))].flatMap((id) => {
        const home = homes.get(id);
        return home !== undefined && home.shot.shot.marks.some((m) => m.fixes?.includes(i))
          ? [home]
          : [];
      }),
    }));

/** An issue as a case's card names it, linked to it in Issues. */
interface CaseIssue {
  readonly n: number;
  readonly anchor: string;
  readonly title: string;
  /** The case's steps whose screenshots are the issue's evidence. */
  readonly steps: ReadonlySet<number>;
}

/**
 * For each case, the issues that concern it, in Issues' order: every fix that names the case, or
 * whose evidence is on one of its screenshots, so a case that passed its checks still says what
 * was found in it.
 */
const issuesByCase = (
  issues: ReadonlyArray<FixIssue>,
): ReadonlyMap<string, ReadonlyArray<CaseIssue>> => {
  const pairs = issues.flatMap(({ fix, i, n, evidence }) =>
    [...new Set([...fix.caseIds, ...evidence.map((h) => h.view.entry.id)])].map(
      (id) =>
        [
          id,
          {
            n,
            anchor: `issue-${i + 1}`,
            title: fix.title,
            steps: new Set(
              evidence.flatMap((h) => {
                const step = h.shot.shot.shot?.step;
                return h.view.entry.id === id && step !== undefined ? [step] : [];
              }),
            ),
          },
        ] as const,
    ),
  );
  return new Map(
    [...new Set(pairs.map(([id]) => id))].map((id) => [
      id,
      pairs.flatMap(([at, issue]) => (at === id ? [issue] : [])),
    ]),
  );
};

/** When a screenshot was taken, as a timecode that plays the video from there; none without a time. */
const shotTime = (home: ShotHome, sessions: ReadonlyMap<number, string>) => {
  const at = home.shot.shot.shot?.atMs;
  return at === undefined ? undefined : timecode(sessions, home.view.entry.session ?? 1, at);
};

/** Where an issue is in the video, for one whose screenshots do not say when they were taken. */
interface IssueMoment {
  /** What the moment is to the issue: only `Shown in the video` says it can be seen there. */
  readonly label: string;
  readonly session: number;
  readonly atMs: number;
  readonly caseTitle: string;
}

/**
 * The moment a test's part of the video is worth watching from: the step that decided it, for one
 * that did not pass, else its start; none for a test without times.
 */
const caseMoment = (
  label: string,
  view: CaseView,
  watchable: Watchable,
): IssueMoment | undefined => {
  const { entry } = view;
  const session = entry.session ?? 1;
  const decided = entry.steps?.find((s) => s.index === entry.step)?.startMs;
  const atMs = (view.checkStatus === 'passed' ? undefined : decided) ?? entry.startMs;
  return atMs === undefined || !watchable(session, atMs)
    ? undefined
    : { label, session, atMs, caseTitle: entry.title };
};

/** Whether a session's video was saved and reaches that time: else there is nothing to watch. */
type Watchable = (session: number, atMs: number) => boolean;

const watchableIn =
  (bundle: ReportBundle, sessions: ReadonlyMap<number, string>): Watchable =>
  (session, atMs) => {
    const end = bundle.ledger.sessions?.find((s) => s.number === session)?.videoDurationMs;
    return sessions.has(session) && (end === undefined || atMs <= end);
  };

/**
 * Where a fix is in the video, always a moment that can be watched: the one it names; else, unless
 * a screenshot of its evidence already links to one, the first of its tests that did not pass
 * (else the first), called no more than that.
 */
const fixMoment = (
  { fix, evidence }: FixIssue,
  byId: ReadonlyMap<string, CaseView>,
  watchable: Watchable,
): IssueMoment | undefined => {
  const video = fix.video;
  const at = video === undefined ? undefined : byId.get(video.caseId);
  if (video !== undefined && at !== undefined && watchable(at.entry.session ?? 1, video.ms))
    return {
      label: 'Shown in the video',
      session: at.entry.session ?? 1,
      atMs: video.ms,
      caseTitle: at.entry.title,
    };
  const linked = evidence.some((h) => {
    const atMs = h.shot.shot.shot?.atMs;
    return atMs !== undefined && watchable(h.view.entry.session ?? 1, atMs);
  });
  if (linked) return undefined;
  const label = fix.notShown === undefined ? 'Its test in the video' : 'Related test';
  const moments = fix.caseIds.flatMap((id) => {
    const view = byId.get(id);
    const moment = view === undefined ? undefined : caseMoment(label, view, watchable);
    return view === undefined || moment === undefined ? [] : [{ view, moment }];
  });
  return (moments.find((m) => m.view.checkStatus !== 'passed') ?? moments[0])?.moment;
};

/** An issue's line on where it is in the video, its time a link that plays it from there. */
const momentRow = (moment: IssueMoment | undefined, sessions: ReadonlyMap<number, string>) =>
  moment === undefined
    ? ''
    : html`<p class="issue-watch">
        <span class="iw-k">${moment.label}</span>
        ${timecode(sessions, moment.session, moment.atMs, moment.caseTitle)}
        <span class="iw-case">${moment.caseTitle}</span>
      </p>`;

/** The viewer's shots of an issue, in the order its figures show them. */
const homeTemplate = (
  homes: ReadonlyArray<ShotHome>,
  sessions: ReadonlyMap<number, string>,
  assets: Assets,
) =>
  html`<template class="shots"
    >${homes.map((h) =>
      viewerShot(
        h.shot,
        h.shot.shot.shot?.atMs !== undefined
          ? timecode(sessions, h.view.entry.session ?? 1, h.shot.shot.shot.atMs)
          : '',
        assets,
      ),
    )}</template
  >`;

/**
 * One issue per fix in the agent's write-up (most severe first, numbered in that order), then one
 * per failed case no fix names. A fix shows its evidence side by side: the screenshots the agent marked for it, from any
 * case, in the order it gave them, each zoomed in on those marks with every other mark on it
 * drawn too; without evidence, the Actual and Expected (or marked) screenshots of its cases. A
 * failed case shows its reason and its Expected and Actual.
 */
const copyIcons = html`${icon('copy', { size: 15, className: 'i-copy' })}${icon('check', {
  size: 15,
  className: 'i-done',
})}`;

/**
 * An issue's footer: its "Copy for agent" button and what it copies, in a template the page's
 * script reads (see `agent-copy.ts`).
 */
const copyFooter = (n: number, id: string, markdown: string) =>
  html`<div class="issue-foot">
      <button
        type="button"
        class="cp copy-agent"
        data-copy="${id}"
        aria-label="${`Copy issue ${n} for agent`}"
      >
        ${copyIcons}<span class="cp-l">Copy for agent</span>
      </button>
      <span class="copy-hint">Steps, timestamps and report link included</span>
    </div>
    <template id="${id}">${markdown}</template>`;

/** An issue's screenshots as its copy names them: when, what, whose and where. */
const copyEvidence = (
  homes: ReadonlyArray<ShotHome>,
  assets: Assets,
  note?: (home: ShotHome) => string | undefined,
): ReadonlyArray<CopyEvidence> =>
  homes.map((h) => {
    const file = safeRelative(h.shot.shot.path);
    return {
      atMs: h.shot.shot.shot?.atMs,
      caption: note?.(h) ?? h.shot.name,
      caseTitle: h.view.entry.title,
      path: file === undefined ? undefined : assets.url(file),
    };
  });

/**
 * One issue per fix in the agent's write-up (most severe first, numbered in that order), then one
 * per failed case no fix names. A fix shows its evidence side by side: the screenshots the agent marked for it, from any
 * case, in the order it gave them, each zoomed in on those marks with every other mark on it
 * drawn too; without evidence, the Actual and Expected (or marked) screenshots of its cases, but
 * none when the write-up says only the video shows it (`video`) or the run does not (`notShown`,
 * whose words it shows). A
 * failed case shows its reason and its Expected and Actual. Each issue links to the video: by the
 * time of each screenshot of its evidence, else by a line of its own (`fixMoment`). Each ends with "Copy for agent",
 * and the heading has "Copy all for agent" (see `agent-copy.ts`); their steps come from the
 * scrubbed bundle.
 */
const issuesBlock = (
  bundle: ReportBundle,
  views: ReadonlyArray<CaseView>,
  issues: ReadonlyArray<FixIssue>,
  sessions: ReadonlyMap<number, string>,
  assets: Assets,
) => {
  const fixes = bundle.findings?.fixes ?? [];
  const byId = new Map(views.map((v) => [v.entry.id, v]));
  const scrubbed = scrubBundle(bundle);
  const safe = new Map(caseViews(scrubbed).map((v) => [v.entry.id, v]));
  const safeCases = (ids: ReadonlyArray<string>) =>
    ids.flatMap((id) => {
      const view = safe.get(id);
      return view === undefined ? [] : [view];
    });
  const where = scrubUrl(bundle.spec.url);
  const named = new Set(fixes.flatMap((f) => f.caseIds));
  const watchable = watchableIn(bundle, sessions);
  const fixCards = issues.map((issue) => {
    const { fix, i, evidence } = issue;
    // One the run does not show, or only the video does, gets none of its tests' screenshots: they
    // would claim they show it.
    const fallback =
      evidence.length > 0 || fix.notShown !== undefined || fix.video !== undefined
        ? []
        : fix.caseIds
            .flatMap((id) => {
              const view = byId.get(id);
              if (view === undefined) return [];
              const { large } = cardShots(caseShots(view));
              return large.map((shot) => ({ view, shot }));
            })
            .slice(0, 2);
    const shown = evidence.length > 0 ? evidence : fallback;
    const noteOf = (h: ShotHome) =>
      fix.evidence?.find((e) => e.shot === h.shot.shot.shot?.id && e.note)?.note;
    const figures =
      evidence.length > 0
        ? evidence.map((h, n) =>
            evidenceShot({
              shot: h.shot,
              fix: i,
              n,
              caseTitle: h.view.entry.title,
              note: noteOf(h),
              time: shotTime(h, sessions),
              assets,
            }),
          )
        : fallback.map((h, n) =>
            cardShot(
              h.view,
              h.shot,
              n,
              true,
              assets,
              fallback.some((f) => f.shot.role === 'expected'),
            ),
          );
    const moment = fixMoment(issue, byId, watchable);
    const fixMeta = metaAttributes(assets.meta, { issue: `issue-${i + 1}` });
    const fixAttrs = html`class="issue" id="${`issue-${i + 1}`}"${fixMeta}`;
    const markdown = issueMarkdown({
      title: fix.title,
      why: fix.why,
      notShown: fix.notShown,
      where,
      cases: safeCases(fix.caseIds),
      evidence: copyEvidence(shown, assets, noteOf),
      video: moment,
    });
    return {
      markdown,
      card: (n: number) =>
        html`<article ${fixAttrs}>
          <h3 class="issue-title">
            ${n}. ${fix.title}<span class="sr"> (${severityLabel[fix.severity]})</span>
          </h3>
          <p class="issue-why">${fix.why}</p>
          ${
            fix.notShown !== undefined
              ? html`<p class="issue-outside">
                  <strong>Not shown in this run.</strong> ${fix.notShown}
                </p>`
              : ''
          }
          ${
            figures.length > 0
              ? html`<div class="${`ev-grid${figures.length > 1 ? ' two' : ''}`}">${figures}</div>`
              : ''
          }
          ${momentRow(moment, sessions)} ${homeTemplate(shown, sessions, assets)}
          ${copyFooter(n, `copy-fix-${i + 1}`, markdown)}
        </article>`,
    };
  });
  const caseCards = views
    .filter((v) => v.entry.status === 'failed' && !named.has(v.entry.id))
    .map((view) => {
      const shots = caseShots(view);
      const { large } = cardShots(shots);
      const moment = caseMoment(
        view.checkStatus === 'failed' ? 'Failed in the video' : 'Its test in the video',
        view,
        watchable,
      );
      const issueId = `issue-${view.entry.id}`;
      const caseMeta = metaAttributes(assets.meta, { issue: issueId, case: view.entry.id });
      const caseAttrs = html`class="issue" id="${issueId}"${caseMeta}`;
      const markdown = issueMarkdown({
        title: view.entry.title,
        why: view.agentFailed,
        where,
        cases: safeCases([view.entry.id]),
        evidence: copyEvidence(
          large.map((shot) => ({ view, shot })),
          assets,
        ),
        video: moment,
      });
      return {
        markdown,
        card: (n: number) =>
          html`<article ${caseAttrs}>
            <h3 class="issue-title">${n}. ${view.entry.title}</h3>
            ${reasonLead(view, 'issue-reason', view.agentFailed)}
            ${
              view.agentFailed !== undefined
                ? html`<p class="issue-by">Agent's verdict · ${checksNote(view.checkStatus)}</p>`
                : ''
            }
            ${reasonMore(view, view.agentFailed)}
            ${
              large.length > 0
                ? html`<div class="${`ev-grid${large.length > 1 ? ' two' : ''}`}">
                    ${large.map((s) =>
                      cardShot(
                        view,
                        s,
                        shots.indexOf(s),
                        true,
                        assets,
                        large.some((l) => l.role === 'expected'),
                      ),
                    )}
                  </div>`
                : ''
            }
            ${momentRow(moment, sessions)}
            ${shotTemplate(shots, sessions, view.entry.session ?? 1, assets)}
            ${copyFooter(n, `copy-case-${view.entry.id}`, markdown)}
          </article>`,
      };
    });
  const cards = [...fixCards, ...caseCards];
  return cards.length === 0
    ? ''
    : html`<section class="block" id="issues" aria-labelledby="issues-title">
        <div class="issues-head">
          <h2 id="issues-title" class="v4i">
            ${statusIcon('failed')}<span>Issues <span class="n">(${cards.length})</span></span>
          </h2>
          <button
            type="button"
            class="cp copy-all"
            data-copy="copy-all"
            aria-label="Copy all issues for agent"
          >
            ${copyIcons}<span class="cp-l">Copy all for agent</span>
          </button>
        </div>
        <template id="copy-all"
          >${allIssuesMarkdown(
            reportHeading(bundle),
            cards.map((x) => x.markdown),
          )}</template
        >
        <div class="issue-list">${cards.map((x, n) => x.card(n + 1))}</div>
        <p class="sr" id="copy-said" aria-live="polite"></p>
      </section>`;
};

/**
 * What the run did not check: the cases that could not finish (blocked or not verified), with
 * why, and the areas the agent says no case covered, each linked to the case that left it out.
 */
const uncheckedBlock = (
  bundle: ReportBundle,
  views: ReadonlyArray<CaseView>,
  spans: ReadonlyMap<string, CaseSpan>,
  sessions: ReadonlyMap<number, string>,
) => {
  const stopped = views.filter(
    (v) => v.entry.status === 'blocked' || v.entry.status === 'not_verified',
  );
  const notTested = bundle.findings?.notTested ?? [];
  if (stopped.length === 0 && notTested.length === 0) return '';
  const byId = new Map(views.map((v) => [v.entry.id, v]));
  return html`<details class="fold" id="not-tested">
    <summary>
      ${chevron}
      <h2 id="unchecked-title">
        What I didn't check <span class="n">(${stopped.length + notTested.length})</span>
      </h2>
    </summary>
    <div class="fold-body">
      ${stopped.map((view) => {
        const left = notTested.filter((n) => n.caseId === view.entry.id);
        return html`<div class="skip" id="${`skip-${view.entry.id}`}">
          <p class="skip-title">
            ${statusIcon(view.entry.status)}<strong>${view.entry.title}</strong
            ><span class="st-label"
              ><span class="sr">: </span>${statusLabel[view.entry.status]}</span
            >
            ${spanLink(spans.get(view.entry.id), sessions)}
          </p>
          ${reasonLead(view, 'reason')}${reasonMore(view)}
          <p class="skip-links">
            ${left.map((n) => html`<span class="k">Left untested</span> ${n.what} · `)}<a
              href="${`#${caseAnchor(view.entry.id)}`}"
              >Steps and details</a
            >
          </p>
        </div>`;
      })}
      ${
        notTested.length > 0
          ? html`<ul class="nt">
              ${notTested.map((item) => {
                const view = item.caseId === undefined ? undefined : byId.get(item.caseId);
                return html`<li>
                  <strong>${item.what}</strong> <span class="why">${item.why}</span>${
                    view
                      ? html` <a class="because" href="${`#${caseAnchor(view.entry.id)}`}"
                          >Because “${view.entry.title}” did not finish</a
                        >`
                      : ''
                  }
                </li>`;
              })}
            </ul>`
          : ''
      }
    </div>
  </details>`;
};

/** The verdict: the agent's headline, else the code's counts. */
const verdictBlock = (bundle: ReportBundle) =>
  html`<p class="verdict" id="verdict">${evaluationOf(bundle).verdict}</p>`;

/**
 * `; 2 marked failed by the agent's review`, `; 1 marked passed by the agent's review`, or both,
 * when its findings mark any case failed or passed.
 */
const agentFailedNote = (views: ReadonlyArray<CaseView>): string => {
  const failed = views.filter((v) => v.agentFailed !== undefined).length;
  const passed = views.filter((v) => v.agentPassed !== undefined).length;
  return [
    ...(failed > 0 ? [`; ${failed} marked failed by the agent's review`] : []),
    ...(passed > 0 ? [`; ${passed} marked passed by the agent's review`] : []),
  ].join('');
};

/** The player, its controls with one segment per case, and the case playing now. */
const playerBlock = (
  bundle: ReportBundle,
  views: ReadonlyArray<CaseView>,
  spans: ReadonlyMap<string, CaseSpan>,
  playable: ReadonlyArray<Playable>,
  hosted: boolean,
) => {
  const sessions = new Map(playable.map((p) => [p.number, p.src]));
  const firstCase = views.find((v) => {
    const span = spans.get(v.entry.id);
    return span !== undefined && sessions.has(span.session);
  });
  const firstSpan = firstCase ? spans.get(firstCase.entry.id) : undefined;
  const first = playable.find((p) => p.number === firstSpan?.session) ?? playable[0];
  const problems = (bundle.ledger.sessions ?? []).filter((s) => s.videoProblem || !s.video);
  const idle = idleStretches(bundle);
  const notes =
    problems.length > 0
      ? html`<ul class="video-notes">
          ${problems.map(
            (s) =>
              html`<li>
                Session ${s.number}: video missing or
                incomplete${s.videoProblem ? `: ${s.videoProblem}` : ': the video file was not saved.'}
              </li>`,
          )}
        </ul>`
      : '';
  if (first === undefined)
    return html`<p class="novideo" role="note">
        <strong>This run has no video</strong>, so its cases cannot be played. Their results and
        screenshots are all here.
      </p>
      ${notes}`;
  const urls = urlTimeline(bundle, views);
  const startMs = firstSpan?.startMs ?? 0;
  const firstEntry = firstCase?.entry ?? views[0]?.entry;
  return html`${playerWindow({
      prefix: 'rp',
      sessions: playable,
      first,
      startMs,
      urls,
      initialUrl: urlAt(urls, first.number, previewMs(urls, first.number, startMs)),
      reloads: reloads(bundle, views),
      none: html`<strong>This case has no video</strong>, so it cannot be played. Its result and
        screenshots are in its card.`,
      // The step playing now, under the video in fullscreen; the page's script copies its words in.
      below: html`<p class="fs-cap" id="rp-cap" hidden></p>`,
      overlay: html`${overlayMarkup('rp')}<button
          type="button"
          class="rp-open"
          id="rp-open"
          aria-label="Play report video"
          hidden
        >
          <span>${icon('play', { size: 26, filled: true })}</span>
        </button>`,
      ...(hosted ? {} : { fixPrompt: videoFixPrompt(bundle.jobId) }),
    })}
    ${controlsBlock({
      prefix: 'rp',
      bundle,
      sessions: playable,
      progress: false,
      label: 'Seek in the recording; each segment is a case',
      local: !hosted,
      marks: (session, length) =>
        views
          .flatMap((view) => {
            const span = spans.get(view.entry.id);
            if (span === undefined || span.session !== session) return [];
            return [
              html`<span
                class="seg s-${view.entry.status}"
                data-case="${view.entry.id}"
                title="${`${view.entry.title} (${statusLabel[view.entry.status]})`}"
                style="${`left:${share(span.startMs, length)};width:calc(${share(span.endMs - span.startMs, length)} - 2px)`}"
              ></span>`,
            ];
          })
          .concat(
            idle
              .filter((g) => g.session === session)
              .map(
                (g) =>
                  html`<span
                    class="idle"
                    data-a="${fragmentSeconds(g.fromMs)}"
                    data-b="${fragmentSeconds(g.toMs)}"
                    style="${`left:${share(g.fromMs, length)};width:${share(g.toMs - g.fromMs, length)}`}"
                  ></span>`,
              ),
          ),
      toggles: html`${toggleButton('rp-loop', html`Loop<span class="wide"> case</span>`, false)}${
        idle.length > 0
          ? toggleButton('rp-skip', html`Skip<span class="wide"> inactive</span>`, true)
          : ''
      }${cursorToggle('rp')}`,
      end: html`<button
        type="button"
        class="rp-close"
        id="rp-close"
        aria-label="Close the player"
        title="Close the player"
        hidden
      >
        ${icon('x', { size: 16, strokeWidth: 2.25 })}
      </button>`,
    })}
    <div class="nowplaying" id="rp-now" aria-live="polite">
      <span class="np-st">${firstEntry ? statusIcon(firstEntry.status) : ''}</span>
      <span class="np-n"
        >${firstEntry ? `${views.findIndex((v) => v.entry === firstEntry) + 1} / ${views.length}` : ''}</span
      >
      <span class="sr np-status">${firstEntry ? `${statusLabel[firstEntry.status]}: ` : ''}</span>
      <span class="np-title">${firstEntry?.title ?? ''}</span>
      <span class="chip np-chip"
        >${loopIcon}<span
          >${firstSpan ? `Playing ${formatClock(firstSpan.startMs)}–${formatClock(firstSpan.endMs)}` : ''}</span
        ></span
      >
    </div>
    ${playedSteps('rp', views, sessions)} ${notes}`;
};

/** The icon of where a run's request came from; a document for a request with no source. */
const triggerIcon = (source: TriggerSource | undefined) =>
  source === 'slack'
    ? new Markup(slackLogo(19))
    : source === 'github'
      ? new Markup(githubMark(19))
      : icon(source === 'local-agent' ? 'bot' : 'file-text', { size: 19 });

/** Where the reply link goes, by where Cloud posted the report (`RenderOptions.reply`). */
const replyLabel: Record<'github' | 'slack', string> = {
  github: 'Read the report on GitHub',
  slack: 'Read the report on Slack',
};

/** The tested address as the card shows it: without its scheme and a trailing `/`. */
export const shortUrl = (url: string): string =>
  url.replace(/^https?:[/][/]/i, '').replace(/[/]$/, '');

/** What a run cost, for its pill: `$0.49`, or `<$0.01` above 0 but under a cent. */
export const formatCost = (usd: number): string => (usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`);

/** Where the source link goes, by where the request came from: "View on Slack" or on GitHub. */
const sourceLabel: Record<TriggerSource, string> = {
  github: 'View on GitHub',
  slack: 'View on Slack',
  'local-agent': 'View the request',
};

/**
 * The run summary card: the tested site's address (a link, without its scheme and trailing `/`,
 * cut with an ellipsis) and a divider; how long the run took, on what device and, on Cloud, what
 * it cost (pills, `CloudExtras.costUsd`); the verdict as its "Summary"; the request it was started
 * with as its "Prompt" (in italics; for a run recorded before triggers, its `instructions`); and a
 * link to where Cloud posted the report (`CloudExtras.reply`: "Read the report on GitHub" or on
 * Slack) or, without one, to where the request came from (the GitHub comment or Slack message). A
 * part with nothing to say is left out, with the divider above it. On a wide window it stands left
 * of the column, beside the title, always open; narrower, under the title, folded to its address
 * row until its button opens it (the page's script, so without script the card is open), and open
 * it shows the prompt in full.
 */
const summaryCard = (bundle: ReportBundle, length: number | undefined, extras: CloudExtras) => {
  const asked = askedOf(bundle.spec);
  const site = bundle.spec.url;
  const siteRow = html`${icon('globe', { size: 15 })}<span class="sr">Tested: </span
    ><span class="sum-url-text">${shortUrl(site)}</span>`;
  return html`<aside class="sum" aria-label="Run summary">
    <div class="sum-top">
      ${
        isWebUrl(site)
          ? html`<a
              class="sum-url"
              href="${site}"
              target="_blank"
              rel="noopener noreferrer"
              title="${site}"
              >${siteRow}</a
            >`
          : html`<p class="sum-url" title="${site}">${siteRow}</p>`
      }
      <button class="sum-tog" type="button" aria-expanded="true" aria-controls="sum-more" hidden>
        <span class="sr">Run summary</span>${icon('chevron-down', { size: 18 })}
      </button>
    </div>
    <div class="sum-more" id="sum-more">
      <div class="sum-in">
        <hr class="sum-hr" />
        <p class="sum-chips">
          ${
            length !== undefined
              ? html`<span class="pill mono"
                  >${clockIcon}<span class="sr">Took </span>${formatClock(length)}</span
                >`
              : ''
          }<span class="pill"
            >${icon(bundle.device.kind === 'mobile' ? 'smartphone' : 'monitor', { size: 15 })}<span
              class="sr"
              >Device: </span
            >${bundle.device.label}</span
          >${
            extras.costUsd === undefined
              ? ''
              : html`<span class="pill mono"
                  ><span class="sr">Cost: </span>${formatCost(extras.costUsd)}</span
                >`
          }
        </p>
        <p class="sum-k">Summary</p>
        ${verdictBlock(bundle)}
        ${
          asked === undefined
            ? ''
            : html`<hr class="sum-hr" />
                <p class="sum-k">Prompt</p>
                <div class="sum-prompt"><p class="sum-prompt-text">${asked.prompt}</p></div>`
        }
        ${
          extras.reply !== undefined
            ? html`<hr class="sum-hr" />
                <a
                  class="sum-src"
                  href="${extras.reply.url}"
                  target="_blank"
                  rel="noopener noreferrer"
                  >${triggerIcon(extras.reply.source)}<span>${replyLabel[extras.reply.source]}</span>${icon(
                    'external-link',
                    { size: 15, className: 'ext' },
                  )}</a
                >`
            : asked?.url === undefined || asked.source === undefined
              ? ''
              : html`<hr class="sum-hr" />
                  <a class="sum-src" href="${asked.url}" target="_blank" rel="noopener noreferrer"
                    >${triggerIcon(asked.source)}<span>${sourceLabel[asked.source]}</span>${icon(
                      'external-link',
                      { size: 15, className: 'ext' },
                    )}</a
                  >`
        }
      </div>
    </div>
  </aside>`;
};

/**
 * Tests: how many cases ended each way, then one row per case in one card, with its times; a row
 * links to the case's card in the player's list, and the page's script opens the player there.
 */
const testsBlock = (
  views: ReadonlyArray<CaseView>,
  spans: ReadonlyMap<string, CaseSpan>,
  caseIssues: ReadonlyMap<string, ReadonlyArray<CaseIssue>>,
  { meta }: Assets,
) => {
  const caseAttr = (view: CaseView) =>
    html`data-case="${view.entry.id}"${metaAttributes(meta, { case: view.entry.id })}`;
  const counts = statuses.flatMap((status) => {
    const of = views.filter((v) => v.entry.status === status);
    // The cases the agent's review turned to this status, as the counts everywhere else say it.
    const byAgent = of.filter((v) =>
      status === 'passed' ? v.agentPassed !== undefined : v.agentFailed !== undefined,
    ).length;
    return of.length === 0
      ? []
      : [
          {
            status,
            text: `${countWords(status, of.length)}${byAgent > 0 ? ` (${byAgent} by the agent's review)` : ''}`,
          },
        ];
  });
  return html`<section class="block tests v4i" id="tests" aria-labelledby="tests-title">
    <h2 id="tests-title">Tests <span class="n">(${views.length})</span></h2>
    ${
      counts.length > 0
        ? html`<p class="t-sum">
            ${counts.map(
              ({ status, text }) => html`<span class="t-n">${statusIcon(status)}${text}</span>`,
            )}
          </p>`
        : ''
    }
    ${
      views.length > 0
        ? html`<ul class="t-list">
            ${views.map(
              (view) =>
                html`<li>
                  <a
                    class="t-row s-${view.entry.status}"
                    href="#${caseAnchor(view.entry.id)}"
                    ${caseAttr(view)}
                    >${caseStatusIcon(view.entry.status, caseIssues.get(view.entry.id) ?? [])}<span
                      class="t-title"
                      >${view.entry.title}<span class="sr"
                        >: ${statusLabel[view.entry.status]}</span
                      ></span
                    >${issueCount(caseIssues.get(view.entry.id) ?? [])}${timeChip(spans.get(view.entry.id))}</a
                  >
                </li>`,
            )}
          </ul>`
        : ''
    }
  </section>`;
};

/**
 * The report's player, closed at first (the page's script) as a video card, and the cases' cards in
 * a list of its own beside it, shown once it opens.
 */
const stageBlock = (
  bundle: ReportBundle,
  views: ReadonlyArray<CaseView>,
  spans: ReadonlyMap<string, CaseSpan>,
  caseIssues: ReadonlyMap<string, ReadonlyArray<CaseIssue>>,
  playable: ReadonlyArray<Playable>,
  sessions: ReadonlyMap<number, string>,
  assets: Assets,
  hosted: boolean,
) => {
  const sticky = html`class="rp-sticky fs-stage"${metaAttributes(assets.meta, { player: '' })}`;
  return html`<section class="rp-stage" id="report-player" aria-label="Report video">
    <div class="rp-left">
      <div ${sticky}>${playerBlock(bundle, views, spans, playable, hosted)}</div>
      ${playable.length > 0 ? html`<p class="rp-watch" aria-hidden="true">Watch the report</p>` : ''}
    </div>
    <div class="rp-right">
      <div class="rp-list" id="rp-list" role="region" aria-label="Tests" tabindex="0">
        ${views.map((view, i) =>
          caseCard(
            view,
            i + 1,
            spans.get(view.entry.id),
            caseIssues.get(view.entry.id) ?? [],
            sessions,
            assets,
          ),
        )}
      </div>
      <div class="rp-fade top" aria-hidden="true"></div>
      <div class="rp-fade bottom" aria-hidden="true"></div>
    </div>
  </section>`;
};

/**
 * The walkthrough, floating at the bottom right (`floatCard`): the run's first screenshot of the
 * page's view, a play button and its name. It opens the walkthrough, as the top bar's link does.
 */
const walkthroughFloat = (href: string, views: ReadonlyArray<CaseView>, assets: Assets) =>
  floatCard({
    href,
    label: 'Watch the walkthrough',
    short: 'Walkthrough',
    icon: 'play',
    image: firstShot(views, assets),
  });

const videoSummary = (bundle: ReportBundle, assets: Assets) => {
  const sessions = bundle.ledger.sessions ?? [];
  if (sessions.length === 0) return html`<span class="note">none recorded</span>`;
  return sessions.map((session) => {
    const href = safeRelative(session.video);
    const length =
      session.videoDurationMs !== undefined ? ` (${formatTimecode(session.videoDurationMs)})` : '';
    return html`<span class="video-line"
      >${href ? html`<a class="file" href="${assets.url(href)}">${href}</a>${length}` : html`<span class="note">no video</span>`}${
        session.videoProblem || !href
          ? html` Video missing or incomplete:
            ${session.videoProblem ?? 'the video file was not saved.'}`
          : ''
      }
    </span>`;
  });
};

const detail = (term: string, value: Value) =>
  html`<dt>${term}</dt>
    <dd>${value}</dd>`;

/**
 * The version that ran the job, and the one that built this report when that is another (a run
 * re-rendered later by a newer version, say).
 */
const versionDetail = (bundle: ReportBundle) => {
  const ran = bundle.ledger.version;
  const built = bundle.generator?.version;
  const run = ran ?? html`<span class="note">unknown</span>`;
  return built === undefined || built === ran
    ? run
    : html`${run} <span class="note">· report built with ${built}</span>`;
};

/**
 * The run's details, all from the run: what it checks, where, when, and its raw files. The raw
 * files are left out when `hosted` (an asset base URL): a host stores the screenshots and videos,
 * never the run's JSON files, so links to them would only fail.
 */
const chevron = icon('chevron-right', { size: 16, className: 'chev' });

/** The browser the run used, as Run details names it; nothing for a run that recorded none. */
const browserDetail = (bundle: ReportBundle) => {
  const words = browserWords(bundle.browser);
  return words === undefined ? '' : detail('Browser', words.text);
};

const runDetails = (
  bundle: ReportBundle,
  views: ReadonlyArray<CaseView>,
  assets: Assets,
  hosted: boolean,
) => {
  const { spec, ledger, summary } = bundle;
  const asked = askedOf(spec);
  const duration = durationOf(bundle.startedAt, bundle.finishedAt);
  const findings = assets.url(runFiles.findings);
  const rawData = detail(
    'Raw data',
    html`<a class="file" href="${assets.url(bundle.files.ledger)}">${bundle.files.ledger}</a> ·
      <a class="file" href="${assets.url(runFiles.job)}">${runFiles.job}</a> ·
      <a class="file" href="${assets.url(runFiles.evidence)}">${runFiles.evidence}</a>${
        bundle.findings ? html` · <a class="file" href="${findings}">${runFiles.findings}</a>` : ''
      }`,
  );
  return html`<details class="fold details" id="details">
    <summary>
      ${chevron}
      <h2 id="details-title">Run details</h2>
    </summary>
    <div class="fold-body">
      <dl>
        ${detail('Checks', html`${summary.text}${summary.derived ? html` <span class="note">(summarized from case titles)</span>` : ''}`)}
        ${detail('Target', isWebUrl(spec.url) ? html`<a href="${spec.url}" rel="noopener noreferrer">${spec.url}</a>` : spec.url)}
        ${detail(
          'Job',
          html`<code>${bundle.jobId}</code> ·
            <span class="state state-${ledger.state}">${ledger.state.replaceAll('_', ' ')}</span>`,
        )}
        ${asked !== undefined ? detail('Asked', html`<span class="asked">${asked.prompt}</span>`) : ''}${
          asked?.source !== undefined
            ? detail(
                'Started from',
                asked.url !== undefined
                  ? html`<a href="${asked.url}" rel="noopener noreferrer"
                      >${triggerName[asked.source]}</a
                    >`
                  : triggerName[asked.source],
              )
            : ''
        }
        ${detail('Device', bundle.device.label)} ${browserDetail(bundle)}
        ${detail('Started', html`<time datetime="${bundle.startedAt}">${formatTime(bundle.startedAt)}</time>`)}
        ${detail(
          'Finished',
          bundle.finishedAt
            ? html`<time datetime="${bundle.finishedAt}">${formatTime(bundle.finishedAt)}</time>`
            : html`<span class="note">not yet</span>`,
        )}
        ${detail('Duration', duration ?? html`<span class="note">n/a</span>`)}
        ${detail('Video', videoSummary(bundle, assets))}
        ${detail('screw-bugs', versionDetail(bundle))} ${hosted ? '' : rawData}
      </dl>
      ${ledger.sessions && ledger.sessions.length > 0 ? html`<p>${SESSION_NOTE}</p>` : ''}
      <p>
        Statuses decided by code in a real
        browser${agentFailedNote(views)}${
          bundle.findings
            ? "; the verdict, issues and areas not tested are the agent's write-up."
            : '. The agent has not submitted a write-up for this run.'
        }
      </p>
    </div>
  </details>`;
};

const viewerDialog = html`<dialog class="viewer" id="viewer" aria-labelledby="viewer-cap">
  <div class="v-top">
    <button type="button" class="v-close" aria-label="Close">${icon('x', { size: 16 })}</button>
  </div>
  <div class="v-stage">
    <div class="v-body"></div>
    <button type="button" class="v-btn v-prev" aria-label="Previous screenshot">
      ${icon('chevron-left', { size: 18 })}
    </button>
    <button type="button" class="v-btn v-next" aria-label="Next screenshot">
      ${icon('chevron-right', { size: 18 })}
    </button>
  </div>
  <div class="v-bar">
    <p class="v-cap" id="viewer-cap">
      <span class="v-title"></span
      ><span class="sr">: <span class="v-st"></span><span class="v-what"></span></span>
    </p>
    <div class="v-legend"></div>
    <p class="v-time"></p>
  </div>
</dialog>`;

/**
 * A self-contained HTML report: inline CSS, one inline script, and from the network only Geist
 * and Geist Mono from Google Fonts (system fonts offline). Screenshots and the video are linked by
 * paths relative to the run folder, so the page works from disk and after the folder is zipped or
 * moved; or, with `options.assetBaseUrl`, under that URL (see `RenderOptions`), and then without
 * the details' raw data row (a host keeps no JSON files). With no options the page is exactly the
 * local one. Code lays out every part and decides every status; the
 * agent's write-up, when it submitted one, fills fixed slots and is labelled as its own. Every
 * piece of text from the job, the page or the agent is escaped.
 */
export const renderHtmlReport = (bundle: ReportBundle, options?: RenderOptions): string => {
  const { ledger, findings } = bundle;
  const assets = assetsOf(options);
  const feedback = feedbackOf(options);
  const extras = cloudExtrasOf(options);
  const csp = reportCsp(
    assets.origin,
    typeof feedback === 'object' ? feedback.origin : false,
    extras.account,
  );
  const views = caseViews(bundle);
  const spans = caseSpans(bundle);
  const issues = fixIssues(bundle, shotHomes(views));
  const caseIssues = issuesByCase(issues);
  const playable = playableSessions(bundle, assets);
  const sessions = new Map(playable.map((p) => [p.number, p.src]));
  const nextTests = findings?.nextTests ?? [];
  // A page, not a file to load: relative even with an asset base URL (see `assets.ts`).
  const walkthrough = safeRelative(bundle.files.walkthrough);
  const length = runMs(bundle);
  const ended = ledger.state === 'finished' || ledger.state === 'errored';
  // The account button's script, after the button and Feedback's markup (nothing without it).
  const accountTag = extras.account === undefined ? '' : accountScriptTag;
  const page = html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        ${generatorMeta(bundle)}
        <meta http-equiv="Content-Security-Policy" content="${csp}" />
        ${favicon} ${webFonts}
        <title>
          ${`${findings?.headline ?? verdictOf(bundle)} · screw-bugs report ${bundle.jobId}`}
        </title>
        <style>
          ${new Markup(styles + reportStyles + floatStyles + fullscreenStyles + (feedback === 'issues' ? feedbackLinkStyles : feedback ? feedbackStyles : '') + (extras.account === undefined ? '' : accountStyles))}
        </style>
      </head>
      <body>
        ${scriptTag}
        <div class="${`rp fs device-${bundle.device.kind}`}" style="${shapeStyle(bundle)}">
          ${topBar(bundle.startedAt, bundle.jobId, walkthrough ? { href: walkthrough, name: 'Walkthrough', icon: 'play' } : undefined, options?.share !== false, feedback === 'issues' ? 'issues' : feedback ? 'form' : undefined, 'lean', extras.account)}
          <main class="rp-main fs-main">
            <div class="rp-col">
              <div class="rp-top">
                <header class="rp-head">
                  <h1>${reportHeading(bundle)}</h1>
                </header>
                ${summaryCard(bundle, length, extras)}
                <div class="rp-rest">
                  ${
                    ledger.error
                      ? html`<div class="alert" role="note">
                          <strong>The run stopped early.</strong> ${ledger.error}
                        </div>`
                      : ended
                        ? ''
                        : html`<div class="alert" role="note">
                            <strong>In progress.</strong> This report shows the run so far.
                          </div>`
                  }
                  ${issuesBlock(bundle, views, issues, sessions, assets)}
                  ${testsBlock(views, spans, caseIssues, assets)}
                </div>
              </div>
              ${stageBlock(bundle, views, spans, caseIssues, playable, sessions, assets, options?.assetBaseUrl !== undefined)}
              <div class="after">
                ${uncheckedBlock(bundle, views, spans, sessions)}
                ${
                  nextTests.length > 0
                    ? html`<details class="fold" id="next">
                        <summary>
                          ${chevron}
                          <h2 id="next-title">What to test next</h2>
                        </summary>
                        <div class="fold-body">
                          <ol class="next">
                            ${nextTests.map((t) => html`<li>${t}</li>`)}
                          </ol>
                        </div>
                      </details>`
                    : ''
                }
                ${runDetails(bundle, views, assets, options?.assetBaseUrl !== undefined)}
              </div>
            </div>
          </main>
          ${walkthrough ? walkthroughFloat(walkthrough, views, assets) : ''} ${viewerDialog}
          ${[typeof feedback === 'object' ? feedbackMarkup(feedback, bundle, 'report', options?.assetBaseUrl !== undefined) : '', accountTag]}
        </div>
      </body>
    </html> `;
  return page.value;
};

/**
 * The report module's renderer with these options for the report and the walkthrough, for an
 * engine on a host (Cloud: `{ assetBaseUrl, share: false }`, see `RenderOptions`).
 */
export const reportRendererHtml = (options: RenderOptions) =>
  Layer.succeed(ReportRenderer, {
    html: (bundle) => renderHtmlReport(bundle, options),
    walkthrough: (bundle) => renderWalkthrough(bundle, options),
    live: (page) => renderLivePage(page),
  });

/** The report module's renderer, for the engine to write a run's report: the local pages. */
export const ReportRendererHtml = reportRendererHtml({});
