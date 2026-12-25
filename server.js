const express=require('express'),http=require('http'),{Server}=require('socket.io'),XLSX=require('xlsx'),crypto=require('crypto'),fs=require('fs'),path=require('path');
const board=require('./board.json'),{randomLayout}=require('./random-board');const app=express(),server=http.createServer(app),io=new Server(server,{maxHttpBufferSize:5e6});app.use(express.static('public'));app.get('/health',(_,r)=>r.json({ok:true}));
// A ready-made example workbook showing every optional column.
app.get('/question-template.xlsx',(_,r)=>{const wb=XLSX.utils.book_new(),ws=XLSX.utils.aoa_to_sheet([['ID','Question','Answer','Hint','Images','Show','Reveal Image','Wrong 1','Wrong 2','Wrong 3'],['1','Which planet is known as the Red Planet?','Mars','It is named after the Roman god of war','','','','Venus','Jupiter','Mercury'],['2','Who is in this blurred picture?','The answer','','https://example.com/blurred.jpg','','https://example.com/clear.jpg','','','']]);ws['!cols']=[6,44,20,36,34,12,34,16,16,16].map(wch=>({wch}));XLSX.utils.book_append_sheet(wb,ws,'Questions');r.attachment('quick-shot-template.xlsx').type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(XLSX.write(wb,{type:'buffer',bookType:'xlsx'}))});
const games=new Map(),COLORS=['Red','Orange','Yellow','Green','Light Blue','Blue','Purple','Pink','Black','White'],SHAPES=['Circle','Square','Triangle','Star','Heart','Hexagon','Diamond'];
// Usage is keyed by the uploaded workbook's filename and stored on disk.
// Set DATA_DIR to a persistent disk mount in production to survive redeploys.
const DATA_DIR=process.env.DATA_DIR||path.join(__dirname,'data');
fs.mkdirSync(DATA_DIR,{recursive:true});
const usagePath=path.join(DATA_DIR,'question-usage.json');
let usage={};try{const saved=JSON.parse(fs.readFileSync(usagePath,'utf8'));if(saved&&typeof saved==='object'&&!Array.isArray(saved))usage=saved;}catch{}
function saveUsage(){const tmp=usagePath+'.tmp';fs.writeFileSync(tmp,JSON.stringify(usage,null,2));fs.renameSync(tmp,usagePath);}
function setKey(name){return path.basename(String(name||'').replace(/\\/g,'/')).trim().toLowerCase().replace(/\.(xlsx|xls)$/,'');}
function unused(g){const seen=new Set(usage[g.setKey]||[]);return g.questions.filter(q=>!seen.has(q.id.toLowerCase()));}
function prepareNext(g){if(!g.questions.length)return false;let pool=unused(g);if(!pool.length){usage[g.setKey]=[];saveUsage();pool=g.questions.slice();g.notice='All questions in this set were used. Question history has refreshed.';}g.pending=pool[Math.floor(Math.random()*pool.length)];return true;}
// Persist active games alongside question history. Requires a persistent DATA_DIR on Render.
const gamesPath=path.join(DATA_DIR,'active-games.json');
try { const saved=JSON.parse(fs.readFileSync(gamesPath,'utf8')); for(const raw of saved){
 if(!raw||!raw.code||!raw.hostToken)continue;
 raw.hostSid=null; raw.players=(raw.players||[]).map(p=>({...p,sid:null}));
 games.set(raw.code,raw);
}}catch(e){if(e.code!=='ENOENT')console.warn('Could not restore active games:',e.message)}
function persistGames(){try{const tmp=gamesPath+'.tmp';fs.writeFileSync(tmp,JSON.stringify([...games.values()].map(g=>({...g,hostSid:null,players:g.players.map(p=>({...p,sid:null}))}))));fs.renameSync(tmp,gamesPath)}catch(e){console.error('Game persistence failed:',e.message)}}
// ---- game options (host can change these; see the 'settings' event) ----
const DEFAULT_SETTINGS={music:true,answerTimer:true,answerSecs:10,mode:'open',board:'classic'},ANSWER_SECS=[5,10,15,20,30],QUESTION_MS=10000,TIE_SHOW_MS=4200;
function cfg(g){return g.settings=Object.assign({},DEFAULT_SETTINGS,g.settings);}
// The space on this game's board (classic layout, or this game's shuffled one).
// Multiple-choice games turn two Blank spaces into 50:50 spaces, listed after the 51 classic ones. Keep in step with app.js.
const FIFTY_SPACES=[17,31],CELLS=[...board,...FIFTY_SPACES.map((_,i)=>({n:51+i,type:'50:50',color:'teal'}))];
function cellAt(g,n){return CELLS[g.layout?g.layout[n]:n];}
// Lays out the board for a new game and fixes whether that game is multiple choice.
function shuffleBoard(g){const c=cfg(g),mc=c.mode==='choice';g.choiceGame=mc;const base=mc?board.map(x=>FIFTY_SPACES.includes(x.n)?{...x,type:'50:50'}:x):board;
 let layout=c.board==='random'?randomLayout(base):null;if(mc)layout=(layout||board.map(x=>x.n)).map(k=>FIFTY_SPACES.includes(k)?51+FIFTY_SPACES.indexOf(k):k);g.layout=layout;}
function hideSecret(g){const blanks=[];for(let n=1;n<50;n++)if(cellAt(g,n).type==='Blank Space')blanks.push(n);g.secretSpace=blanks[Math.floor(Math.random()*blanks.length)]??null;}
// ---- clocks: the question clock pauses by itself on a buzz; the answer clock runs for whoever is answering ----
function clearClocks(g){g.deadline=null;g.questionLeft=null;g.answerDeadline=null;g.answerLeft=null;g.timeUp=false;}
function pauseQuestionClock(g){if(g.deadline){g.questionLeft=Math.max(1,g.deadline-Date.now());g.deadline=null;}}
function setActive(g,id){g.active=id||null;g.timeUp=false;g.answerLeft=null;g.answerDeadline=null;if(g.active){pauseQuestionClock(g);if(cfg(g).answerTimer)g.answerDeadline=Date.now()+cfg(g).answerSecs*1000;}}
function clockView(g){if(g.phase!=='question')return null;if(g.active&&cfg(g).answerTimer)return {kind:'answer',deadline:g.answerDeadline||null,left:g.answerLeft||null,up:!!g.timeUp};if(g.deadline||g.questionLeft)return {kind:'question',deadline:g.deadline||null,left:g.questionLeft||null,up:false};return null;}
function markWrong(g,p){p.wrong=true;setActive(g,g.queue.find(id=>!g.players.find(x=>x.id===id)?.wrong));}
function markRight(g,p){const result=g.questionLog?.at(-1)?.results?.[p.id];if(result)result.correct=true;stats(p).questions++;g.roller=p.id;reveal(g);}
// ---- multiple choice ----
function mix(a){a=a.slice();for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;}
// Choices come only from the sheet. A question without wrong choices is asked as a standard question.
function buildChoices(q){const norm=x=>String(x??'').trim().toLowerCase(),seen=new Set([norm(q.answer)]),wrong=(q.wrong||[]).filter(t=>!seen.has(norm(t))&&seen.add(norm(t)));return wrong.length?mix([{text:q.answer,ok:true},...wrong.map(text=>({text,ok:false}))]):null;}
// Choices are only shown, never tapped: players answer aloud and the host judges.
function choicesView(g){if(!['question','reveal'].includes(g.phase)||!g.choices)return null;return g.choices.map(c=>({text:c.text,...(g.phase==='reveal'?{ok:c.ok}:{})}));}
// A 50:50 removes two wrong choices but always leaves one, so it needs at least two wrong ones to work with.
function canFifty(g){return !!g.choices&&g.choices.filter(c=>!c.ok).length>=2;}
const uid=()=>crypto.randomBytes(16).toString('hex'),code=()=>Math.random().toString(36).slice(2,7).toUpperCase();
function answerMonitorView(g){
 const q=g.currentQuestion;
 const visible=['question','reveal'].includes(g.phase)&&!!q;
 return {phase:g.phase,phaseId:g.phaseId,question:visible?q.question:null,
  id:visible?q.id:null,answer:visible?q.answer:null,image:visible?q.image:null,revealImage:visible?q.revealImage||null:null,questionNumber:g.qi||0,
  // Everything the pop-out needs to run the game.
  serverTime:Date.now(),code:g.code,settings:cfg(g),hasQuestions:!!g.questions.length,players:g.players.map(p=>({id:p.id,name:p.name,color:p.color,shape:p.shape,pos:p.pos,wrong:!!p.wrong,connected:!!p.sid})),queue:g.queue,queueTimes:g.queueTimes||{},active:g.active,clock:clockView(g),
  choices:visible&&g.choices?g.choices.map((c,i)=>({text:c.text,ok:c.ok,out:g.phase==='question'&&!!g.fifty&&g.fifty.pid===g.active&&g.fifty.out.includes(i)})):null,fiftyBy:g.phase==='question'&&g.fifty?.pid===g.active&&g.players.find(p=>p.id===g.active)?.name||null,roller:g.roller,roll:g.roll,notice:g.notice,chooser:g.chooser||null,choiceType:g.choiceType||null,tie:tieView(g),winner:g.winner,hint:visible?q.hint:null,hintUsed:visible?!!g.currentHintUsed:false};
}
function logView(g){return {players:g.players.map(p=>({id:p.id,name:p.name})),entries:g.questionLog||[]};}
function emit(g){persistGames();io.to('log:'+g.code).emit('questionLogState',logView(g));io.to(g.code).emit('state',view(g));io.to('answers:'+g.code).emit('answerMonitorState',answerMonitorView(g));}
function tieView(g){return g.tie&&['tiebreak','winner'].includes(g.phase)?{round:g.tie.round,ids:g.tie.ids,rolls:g.tie.rolls,history:g.tie.history,done:!!g.tie.resolveAt}:null;}
function view(g){return {serverTime:Date.now(),settings:cfg(g),layout:g.layout||null,clock:clockView(g),choices:choicesView(g),canFifty:g.phase==='question'&&canFifty(g),choiceGame:!!g.choiceGame,tie:tieView(g),code:g.code,phase:g.phase,players:g.players.map(p=>({id:p.id,name:p.name,color:p.color,shape:p.shape,pos:p.pos,connected:!!p.sid,effect:p.effect,hint:!!p.hint,fifty:!!p.fifty,pig:p.pig,locked:p.locked,solo:p.solo,head:p.head,overshootStreak:p.overshootStreak||0,buzzed:!!p.buzzed,wrong:!!p.wrong})),question:g.phase==='question'||g.phase==='reveal'?g.currentQuestion&&{question:g.currentQuestion.question,id:g.currentQuestion.id,image:(g.phase==='reveal'&&g.currentQuestion.revealImage)||g.currentQuestion.image||null}:null,questionNumber:g.qi||0,answer:g.phase==='reveal'?g.currentQuestion?.answer:null,revealHint:g.phase==='reveal'?g.currentQuestion?.hint:null,queue:g.queue,queueTimes:g.queueTimes||{},active:g.active,unlock:g.unlock,questionStart:g.questionStart,phaseId:g.phaseId,roller:g.roller,roll:g.roll,notice:g.notice,winner:g.winner,remaining:g.questions.length?unused(g).length:0,questionSet:g.setName||null,hasQuestions:!!g.questions.length,choiceType:g.choiceType||null,chooser:g.chooser||null,selectedTarget:g.selectedTarget||null,swapEvent:g.swapEvent||null,piggySelectionEvent:g.piggySelectionEvent||null,leaderboard:g.phase==='winner'?standings(g):null,secretSpaceRevealed:!!g.secretRevealed,secretSpace: g.secretRevealed?g.secretSpace:null,secretSpaceUsed:!!g.secretUsed,secretFinder:g.secretFinder||null};}
function get(socket){const g=games.get(socket.data.code);return g&&g.players.find(p=>p.id===socket.data.pid)||socket.data.host&&g?g:null;}
// Host actions work from the main host screen and from the host's Answer Monitor pop-out.
function control(s){const a=auth(s);if(a)return a;const g=games.get(s.data.answerMonitorCode);return g&&g.hostToken===s.data.answerMonitorToken?g:null;}
function auth(s){const g=games.get(s.data.code);return g&&g.hostToken===s.data.hostToken&&g.hostSid===s.id?g:null;}
function player(s){const g=games.get(s.data.code);return g?.players.find(p=>p.id===s.data.pid&&p.sid===s.id)?{g,p:g.players.find(p=>p.id===s.data.pid)}:null;}
function error(s,msg){s.emit('errorMsg',msg)}
const freshStats=()=>({questions:0,spacesMoved:0,blankSpaces:0,extraMovement:0,chooseSpaces:0,chosenMovement:0,hints:0,fifties:0,swaps:0,piggyBacks:0,piggyBackDistance:0,ridesGiven:0,rideDistance:0,headStarts:0,solos:0,lockOuts:0,overshoots:0,swapLandings:0});
function stats(p){return p.stats||(p.stats=freshStats());}
function standings(g){const sorted=[...g.players].sort((a,b)=>b.pos-a.pos);let previous=null,rank=0;return sorted.map((p,i)=>{if(p.pos!==previous)rank=i+1;previous=p.pos;return {id:p.id,name:p.name,color:p.color,shape:p.shape,pos:p.pos,place:rank,...freshStats(),...stats(p)}});}
function reset(g){g.players.forEach(p=>Object.assign(p,{pos:0,effect:null,hint:false,fifty:false,pig:null,locked:false,solo:false,head:false,overshootStreak:0,stats:freshStats()}));Object.assign(g,{phase:'lobby',qi:0,queue:[],active:null,deadline:null,unlock:null,roller:null,roll:null,winner:null,notice:'',phaseId:g.phaseId+1,choices:null,fifty:null,tie:null,questionLog:[],secretSpace:null,secretRevealed:false,secretUsed:false,secretFinder:null,extraRollPlayer:null});clearClocks(g);}
function begin(g){g.phase='ready';hideSecret(g);g.secretUsed=false;g.secretRevealed=false;g.extraRollPlayer=null;g.questionLog=[];emit(g);}
function question(g){if(!prepareNext(g)){g.phase='exhausted';g.notice='Upload a question sheet.';emit(g);return;}const q=g.pending;g.currentQuestion=q;g.qi=(g.qi||0)+1;g.currentHintUsed=false;g.questionLog=g.questionLog||[];g.questionLog.push({number:g.qi,question:q.question,answer:q.answer,results:{}});g.players.forEach(p=>{const entry=g.questionLog[g.questionLog.length-1];entry.results[p.id]={correct:false,powers:[...(p.solo?['Solo']:[]),...(p.head?['Head Start']:[])]}});const key=q.id.toLowerCase();usage[g.setKey]=[...(usage[g.setKey]||[]),key];saveUsage();g.phase='question';g.roller=null;g.roll=null;g.queue=[];g.queueTimes={};g.active=null;clearClocks(g);g.choices=g.choiceGame?buildChoices(q):null;g.fifty=null;g.phaseId++;g.notice='';const delay=1000+Math.floor(Math.random()*5)*1000;g.questionStart=Date.now();g.unlock=g.questionStart+delay;g.players.forEach(p=>{p.buzzed=false;p.wrong=false});emit(g);}
function reveal(g){g.phase='reveal';clearClocks(g);g.unlock=null;g.players.forEach(p=>{p.locked=false;p.solo=false;p.head=false});emit(g);}
function afterMove(g,p){if(p.pos===g.secretSpace&&!g.secretUsed){g.secretUsed=true;g.secretRevealed=true;g.secretFinder=p.id;g.extraRollPlayer=p.id;g.phase='moved';g.notice='You Found the Secret Space! Roll Again';return;}const cell=cellAt(g,p.pos);g.notice=`${p.name} landed on ${cell.type}`;if(cell.type==='Blank Space')stats(p).blankSpaces++;switch(cell.type){case 'Double':p.effect='Double';break;case 'Add 3':p.effect='Add 3';break;case 'Add 2':p.effect='Add 2';break;case 'Head Start':p.head=true;stats(p).headStarts++;break;case 'Hint':p.hint=true;break;case '50:50':p.fifty=true;break;case 'Locked Out':p.locked=true;stats(p).lockOuts++;break;case 'Solo':p.solo=true;stats(p).solos++;break;case 'Choose':p.effect='Choose';stats(p).chooseSpaces++;break;case 'Piggy Back':stats(p).piggyBacks++;g.phase='choice';g.choiceType=cell.type;g.chooser=p.id;g.selectedTarget=null;break;case 'Swap':stats(p).swapLandings++;g.phase='choice';g.choiceType=cell.type;g.chooser=p.id;g.selectedTarget=null;break;}}
function win(g,arr){g.secretRevealed=true;if(arr.length===1){g.winner=arr[0].id;g.phase='winner';g.notice=`${arr[0].name} has reached the GOAL!`;}else if(arr.length>1){g.phase='tiebreak';g.tie={round:1,ids:arr.map(p=>p.id),rolls:{},history:[],resolveAt:null};g.notice='Goal tie! Roll-off: highest die wins.';}}
// Every roll stays on screen for a few seconds before the next round or the winner.
function settleTie(g){const t=g.tie;t.resolveAt=null;const high=Math.max(...t.ids.map(id=>t.rolls[id])),leaders=t.ids.filter(id=>t.rolls[id]===high);
 if(leaders.length===1){win(g,[g.players.find(p=>p.id===leaders[0])]);g.notice=`${g.players.find(p=>p.id===leaders[0]).name} wins the roll-off!`;}
 else{t.history.push(t.ids.map(id=>({id,die:t.rolls[id]})));t.ids=leaders;t.rolls={};t.round++;g.notice='Roll-off tied! Roll again.';}emit(g);}
function move(g,p,amount){
 let winners=[];
 g.piggyEvent=null;
 function shift(who,steps){if(who.pos+steps<=50){who.pos+=steps;stats(who).spacesMoved+=steps;if(who.pos===50)winners.push(who);return true;}return false;}
 // Overshooting never counts as landing again and must never reactivate a space.
 const overshot=p.pos+amount>50;
 if(overshot){p.overshootStreak=(p.overshootStreak||0)+1;stats(p).overshoots++;g.notice=`${p.name} Overshot the GOAL!`;return;}
 p.overshootStreak=0;
 shift(p,amount);
 for(const follower of g.players.filter(x=>x.pig===p.id&&x.id!==p.id)){
  follower.pig=null;
  if(shift(follower,amount)){stats(follower).piggyBackDistance+=amount;stats(p).rideDistance+=amount;follower.overshootStreak=0;g.piggyEvent={name:follower.name,spaces:amount};if(follower.pos===g.secretSpace&&!g.secretUsed){g.secretUsed=true;g.secretRevealed=true;g.secretFinder=follower.id;g.extraRollPlayer=follower.id;g.notice='You Found the Secret Space! Roll Again';}}
 }
 if(winners.length){win(g,winners);return;}
 if(g.phase!=='winner'&&g.phase!=='tiebreak'&&!g.extraRollPlayer)afterMove(g,p);
}
function effectiveRoll(die,effect){return effect==='Double'?die*2:effect==='Add 2'?die+2:effect==='Add 3'?die+3:die;}
function eligibleDice(p){
 const dice=[1,2,3,4,5,6];
 if((p.overshootStreak||0)<3)return dice;
 const overshooting=dice.filter(n=>p.pos+effectiveRoll(n,p.effect)>50);
 // Keep the smallest overshooting face, excluding the other overshooting faces.
 // If only one face overshoots, the odds remain unchanged.
 return dice.filter(n=>!overshooting.includes(n)||n===overshooting[0]);
}
io.on('connection',s=>{
 s.on('clockSync',(clientSent,cb)=>{if(typeof cb==='function')cb({clientSent,serverTime:Date.now()})});
 s.on('create',(_,cb)=>{let c;do{c=code()}while(games.has(c));const token=uid(),g={code:c,hostToken:token,hostSid:s.id,players:[],questions:[],qi:0,phase:'lobby',phaseId:0,queue:[],active:null,deadline:null,unlock:null,roller:null,roll:null,notice:'',winner:null};games.set(c,g);s.data={code:c,hostToken:token,host:true};s.join(c);cb?.({code:c,token});emit(g)});
 s.on('hostJoin',({code,token},cb)=>{const g=games.get(String(code||'').toUpperCase());
 if(!g)return cb?.({error:'Lobby unavailable on this server. If Render restarted, configure a persistent DATA_DIR to restore games.',retryable:true});
 if(g.hostToken!==token)return cb?.({error:'Invalid host credentials',retryable:false});
 // Take over atomically: never invalidate the saved host token when an old tab reconnects.
 const prior=g.hostSid;g.hostSid=s.id;s.data={code:g.code,hostToken:token,host:true};s.join(g.code);
 cb?.({ok:true});emit(g);
 if(prior&&prior!==s.id){const old=io.sockets.sockets.get(prior);if(old){old.data={};old.leave(g.code);old.disconnect(true)}}
 });
 s.on('questionLogJoin',({code,token},cb)=>{const g=games.get(String(code||'').toUpperCase());if(!g||!token||g.hostToken!==token)return cb?.({error:'Host authorization failed'});s.join('log:'+g.code);cb?.({ok:true});s.emit('questionLogState',logView(g));});
 // Read-only companion connection for the host's separate answer monitor.
 // This does not take over hostSid and never joins the public game room.
 s.on('answerMonitorJoin',({code,token},cb)=>{
  const g=games.get(String(code||'').toUpperCase());
  if(!g||!token||g.hostToken!==token)return cb?.({error:'Host authorization failed'});
  s.data.answerMonitorCode=g.code;
  s.data.answerMonitorToken=token;
  s.join('answers:'+g.code);
  cb?.({ok:true});
  s.emit('answerMonitorState',answerMonitorView(g));
 });
 s.on('join',({code,name,color,shape,token},cb)=>{const g=games.get(String(code).toUpperCase());if(!g)return cb?.({error:'Lobby not found'});name=String(name||'').trim().slice(0,12);if(!name)return cb?.({error:'Enter a name'});let p=g.players.find(x=>x.name.toLowerCase()===name.toLowerCase());if(p){if(!token||p.token!==token)return cb?.({error:'Name in use; reconnect on the same device'});if(p.sid&&p.sid!==s.id){const old=io.sockets.sockets.get(p.sid);if(old)old.disconnect(true)}p.sid=s.id;}else{if(g.phase!=='lobby')return cb?.({error:'Game already started'});if(g.players.length>=10)return cb?.({error:'Lobby full'});if(!COLORS.includes(color)||g.players.some(x=>x.color===color))return cb?.({error:'Color unavailable'});if(!SHAPES.includes(shape))return cb?.({error:'Invalid shape'});p={id:uid(),token:uid(),sid:s.id,name,color,shape,pos:0,effect:null,hint:false,fifty:false,pig:null,locked:false,solo:false,head:false,overshootStreak:0,stats:freshStats()};g.players.push(p)}s.data={code:g.code,pid:p.id};s.join(g.code);cb?.({ok:true,token:p.token,id:p.id});emit(g);if(g.phase==='question'&&g.fifty?.pid===p.id)s.emit('privateFifty',{phaseId:g.phaseId,out:g.fifty.out})});
 s.on('remove',id=>{const g=auth(s);if(!g||g.phase!=='lobby')return;g.players=g.players.filter(p=>p.id!==id);emit(g)});
 s.on('upload',({data,name},cb)=>{const g=auth(s);if(!g)return cb?.({error:'Host only'});if(g.phase!=='lobby'&&g.phase!=='exhausted')return cb?.({error:'Questions can only be uploaded in the lobby or when exhausted'});try{if(typeof data!=='string'||data.length>6500000)throw Error('Invalid or oversized file (maximum 5 MB)');const wb=XLSX.read(data,{type:'base64'});if(!wb.SheetNames.length)throw Error('Workbook has no sheets');const rows=XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{header:1,defval:'',blankrows:true});const top=rows.findIndex(r=>r.some(v=>String(v??'').trim()));if(top<0)throw Error('Workbook is empty');const normalize=v=>String(v??'').trim().toLowerCase().replace(/[^a-z0-9]/g,'');const headers=rows[top].slice(0,5).map(normalize);const expected=[['id','questionid'],['question','questions'],['answer','answers'],['hint','hints'],['image','images']];const errors=[];for(let i=0;i<5;i++)if(!expected[i].includes(headers[i]))errors.push(`Column ${'ABCDE'[i]} header must be ${['ID','Question','Answer','Hint','Images'][i]} (found "${rows[top][i]??''}")`);
  // Optional columns after E are matched by their heading, in any order. An unrecognised column F is the creator's own (Show).
  const ws=wb.Sheets[wb.SheetNames[0]],first=XLSX.utils.decode_range(ws['!ref']).s,extras={reveal:-1,wrong:[],other:[]};rows[top].forEach((h,c)=>{if(c<5)return;const k=normalize(h);if(/^(reveal|answer|clear|second|unblurred)(image|picture)s?$/.test(k)||/^(image|picture)s?2$/.test(k))extras.reveal=c;else if(/^(wrong|incorrect|choice|option|distractor)(answer|choice|option)?s?([1-9]|[a-f])?$/.test(k))extras.wrong.push(c);else if(c>5)extras.other.push(c);});
  const linkAt=(i,c)=>String(ws[XLSX.utils.encode_cell({r:first.r+i,c:first.c+c})]?.l?.Target||'').trim()||String(rows[i][c]??'').trim();
  const checkUrl=(url,i,label)=>{if(!url)return;try{if(!['https:','http:'].includes(new URL(url).protocol))throw Error('protocol')}catch{errors.push(`Row ${first.r+i+1}: ${label} must contain a valid http:// or https:// image URL`)}};const qs=[],ids=new Set();for(let i=top+1;i<rows.length;i++){const row=rows[i];if(!row.some(v=>String(v??'').trim()))continue;const fields=row.slice(0,4).map(v=>String(v??'').trim());if(fields.slice(0,3).some(v=>!v))errors.push(`Row ${first.r+i+1}: ID, Question, and Answer are required`);if(fields[0]){if(ids.has(fields[0].toLowerCase()))errors.push(`Row ${first.r+i+1}: duplicate question ID "${fields[0]}"`);ids.add(fields[0].toLowerCase())}if(extras.other.some(c=>String(row[c]??'').trim())||row.slice(rows[top].length).some(v=>String(v??'').trim()))errors.push(`Row ${first.r+i+1}: unexpected data in an unrecognised column. After column F, use the headings Reveal Image, Wrong 1, Wrong 2, Wrong 3`);const image=linkAt(i,4),revealImage=extras.reveal>=0?linkAt(i,extras.reveal):'';checkUrl(image,i,'Images');checkUrl(revealImage,i,'Reveal Image');const wrong=extras.wrong.map(c=>String(row[c]??'').trim()).filter(Boolean).slice(0,5);qs.push({id:fields[0],question:fields[1],answer:fields[2],hint:fields[3],image:image||null,revealImage:revealImage||null,wrong})}if(!qs.length)errors.push('No questions found after header row');if(errors.length)return cb?.({error:errors.slice(0,30).join('\n')+(errors.length>30?`\n...and ${errors.length-30} more errors`:'' )});const key=setKey(name);if(!key)throw Error('A question set filename is required');g.questions=qs;g.setKey=key;g.setName=String(name);g.currentQuestion=null;g.qi=0;const remaining=unused(g).length;cb?.({ok:true,count:qs.length,remaining,used:qs.length-remaining,withChoices:qs.filter(q=>q.wrong.length).length,withReveal:qs.filter(q=>q.revealImage).length,setName:g.setName});emit(g)}catch(e){cb?.({error:e.message})}});
 s.on('start',()=>{const g=control(s);if(!g||g.phase!=='lobby'||!g.players.length||!g.questions.length)return;begin(g)});
 s.on('settings',patch=>{const g=control(s);if(!g||!patch||typeof patch!=='object')return;const c=cfg(g);
  if(typeof patch.music==='boolean')c.music=patch.music;
  if(ANSWER_SECS.includes(patch.answerSecs))c.answerSecs=patch.answerSecs;
  if(['open','choice'].includes(patch.mode)){const changed=patch.mode!==c.mode;c.mode=patch.mode;if(changed&&g.phase==='lobby')shuffleBoard(g);} // the board gains or loses its 50:50 spaces, so mid-game this applies to the next game
  if(['classic','random'].includes(patch.board)&&patch.board!==c.board){c.board=patch.board;if(g.phase==='lobby')shuffleBoard(g);} // mid-game: applies to the next game
  if(typeof patch.answerTimer==='boolean'&&patch.answerTimer!==c.answerTimer){c.answerTimer=patch.answerTimer;if(g.phase==='question'&&g.active)setActive(g,g.active);}
  emit(g)});
 s.on('shuffleBoard',()=>{const g=control(s);if(!g||g.phase!=='lobby'||cfg(g).board!=='random')return;shuffleBoard(g);emit(g)});
 s.on('next',()=>{const g=control(s);if(!g)return;if(g.phase==='moved'&&g.extraRollPlayer){g.roller=g.extraRollPlayer;g.extraRollPlayer=null;g.phase='roll';g.roll=null;g.notice='Secret Space bonus roll!';emit(g)}else if(g.phase==='ready'||g.phase==='reveal'&&!g.roller||g.phase==='moved'){question(g)}else if(g.phase==='reveal'&&g.roller){g.phase='roll';g.roll=null;emit(g)}else if(g.phase==='winner'){reset(g);shuffleBoard(g);begin(g)}});
 s.on('buzz',({phaseId})=>{const v=player(s);if(!v)return;const {g,p}=v;if(g.phase!=='question'||phaseId!==g.phaseId||p.buzzed||p.wrong)return;const solos=g.players.filter(x=>x.solo);if(solos.length&&!p.solo||p.locked)return;const unlock=p.solo?g.questionStart||g.unlock:g.unlock+(p.head?0:g.players.some(x=>x.head)?5000:0);if(Date.now()<unlock)return;p.buzzed=true;g.queue.push(p.id);g.queueTimes[p.id]=Date.now()-unlock;if(!g.active)setActive(g,p.id);emit(g)});
 s.on('judge',correct=>{const g=control(s);if(!g||g.phase!=='question'||!g.active)return;const p=g.players.find(x=>x.id===g.active);if(correct)markRight(g,p);else{markWrong(g,p);emit(g)}});
 // One pair of controls drives whichever clock is showing.
 s.on('timer',action=>{const g=control(s);if(!g||g.phase!=='question')return;const now=Date.now(),answering=g.active&&cfg(g).answerTimer;
  if(action==='start'){if(answering){if(!g.answerDeadline){g.answerDeadline=now+(g.answerLeft||cfg(g).answerSecs*1000);g.answerLeft=null;g.timeUp=false}}else if(!g.deadline){g.deadline=now+(g.questionLeft||QUESTION_MS);g.questionLeft=null}}
  if(action==='pause'){if(answering){if(g.answerDeadline){g.answerLeft=Math.max(1,g.answerDeadline-now);g.answerDeadline=null}}else pauseQuestionClock(g)}
  emit(g)});
 s.on('reveal',()=>{const g=control(s);if(!g||g.phase!=='question')return;g.roller=null;reveal(g)});
 s.on('hint',()=>{const v=player(s);if(!v)return;const {g,p}=v;if(g.phase!=='question'||g.active!==p.id||!p.hint)return;p.hint=false;const logResult=g.questionLog?.at(-1)?.results?.[p.id];if(logResult&&!logResult.powers.includes('Hint'))logResult.powers.push('Hint');stats(p).hints++;g.currentHintUsed=true;s.emit('privateHint',g.currentQuestion?.hint||'No hint provided');io.to(g.code).emit('hintUsedNotice',{id:g.phaseId+':'+p.id,name:p.name});emit(g)});
 s.on('fifty',()=>{const v=player(s);if(!v)return;const {g,p}=v;if(g.phase!=='question'||g.active!==p.id||!p.fifty||!canFifty(g))return;const wrong=mix(g.choices.map((c,i)=>c.ok?-1:i).filter(i=>i>=0));p.fifty=false;g.fifty={pid:p.id,out:wrong.slice(0,Math.min(2,wrong.length-1))};const logResult=g.questionLog?.at(-1)?.results?.[p.id];if(logResult)logResult.powers.push('50:50');stats(p).fifties++;s.emit('privateFifty',{phaseId:g.phaseId,out:g.fifty.out});io.to(g.code).emit('hintUsedNotice',{id:'fifty:'+g.phaseId+':'+p.id,name:p.name,what:'50:50'});emit(g)});
 s.on('roll',chosen=>{const v=player(s);if(!v)return;const {g,p}=v;if(g.phase!=='roll'||g.roller!==p.id)return;
 const allowed=eligibleDice(p);
 let die=allowed[Math.floor(Math.random()*allowed.length)];
 if(p.effect==='Choose'){if(!Number.isInteger(chosen)||chosen<1||chosen>6)return;die=chosen;}
 const effect=p.effect,amount=effectiveRoll(die,effect),overshot=p.pos+amount>50;
 if(effect==='Choose')stats(p).chosenMovement+=die;else if(effect==='Double'||effect==='Add 2'||effect==='Add 3')stats(p).extraMovement+=Math.max(0,amount-die);
 p.effect=null;
 g.roll={die,amount,effect,player:p.id,landed:overshot?null:p.pos+amount,overshot};
 g.phase='moved';g.roller=null;move(g,p,amount);g.roll.piggyEvent=g.piggyEvent;emit(g);
 });
 s.on('chooseTarget',id=>{const v=player(s);if(!v)return;const {g,p}=v;if(g.phase!=='choice'||g.chooser!==p.id||id===p.id)return;const target=g.players.find(x=>x.id===id);if(!target)return;g.selectedTarget=target.id;emit(g)});
 s.on('confirmPiggy',()=>{const v=player(s);if(!v)return;const {g,p}=v;if(g.phase!=='choice'||g.choiceType!=='Piggy Back'||g.chooser!==p.id||!g.selectedTarget)return;const target=g.players.find(x=>x.id===g.selectedTarget&&x.id!==p.id);if(!target)return;p.pig=target.id;stats(target).ridesGiven++;g.phase='moved';g.notice=`${p.name} is piggybacking on ${target.name}`;g.piggySelectionEvent={id:uid(),rider:p.id,carrier:target.id,riderName:p.name,carrierName:target.name};g.choiceType=null;g.chooser=null;g.selectedTarget=null;emit(g)});
 s.on('confirmSwap',()=>{const v=player(s);if(!v)return;const {g,p}=v;if(g.phase!=='choice'||g.choiceType!=='Swap'||g.chooser!==p.id||!g.selectedTarget)return;const target=g.players.find(x=>x.id===g.selectedTarget&&x.id!==p.id);if(!target)return;stats(p).swaps++;stats(target).swaps++;[p.pos,target.pos]=[target.pos,p.pos]; // Position only: never trigger landing effects on either token.
 g.swapEvent={id:uid(),a:p.id,b:target.id,fromA:target.pos,fromB:p.pos,toA:p.pos,toB:target.pos};g.phase='moved';g.notice=`${p.name} swapped spaces with ${target.name}`;g.roll=null;g.choiceType=null;g.chooser=null;g.selectedTarget=null;emit(g)});
 s.on('tieRoll',()=>{const v=player(s);if(!v)return;const {g,p}=v,t=g.tie;if(g.phase!=='tiebreak'||!t||!t.ids.includes(p.id)||t.rolls[p.id])return;t.rolls[p.id]=Math.floor(Math.random()*6)+1;if(t.ids.every(id=>t.rolls[id]))t.resolveAt=Date.now()+TIE_SHOW_MS;emit(g)});
 s.on('home',()=>{const g=control(s);if(!g)return;io.to([g.code,'answers:'+g.code,'log:'+g.code]).emit('home');games.delete(g.code);persistGames()});
 s.on('disconnect',()=>{const g=games.get(s.data.code);if(!g)return;if(g.hostSid===s.id)g.hostSid=null;for(const p of g.players)if(p.sid===s.id)p.sid=null;emit(g)});
});
setInterval(()=>{const now=Date.now();for(const g of games.values()){
 if(g.phase==='question'&&g.deadline&&now>=g.deadline){g.roller=null;reveal(g)}
 else if(g.phase==='question'&&g.answerDeadline&&now>=g.answerDeadline){
  // Show TIME'S UP and let the host make the call.
  g.answerDeadline=null;g.timeUp=true;emit(g)}
 else if(g.phase==='tiebreak'&&g.tie?.resolveAt&&now>=g.tie.resolveAt)settleTie(g);
}},150);server.listen(process.env.PORT||3000,()=>console.log('Quick Shot ready'));
