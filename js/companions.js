// Only the seven editorial keys below may select an asset. No article or user text is
// interpolated into the artwork, guide or preview. All dialogue is written locally.
import { topics, icon } from './edition.js';
import { $ } from './util.js';
import { editors, modes, modeKey as key, modeOf, topicOf, readPreference, setupMini } from './scenery.js';
export { modeOf, topicOf };

export const profiles = {
  markets: {
    ...editors['markets'], roman:'Rio', role:'財經分析師', miss:'這個字，先放回觀察名單。',
    line:'「先看這個轉折。那一天，市場原本以為會發生什麼事？」', mishap:'「盯著開盤價看了半天，才發現我開的是昨天的圖。」',
    bio:'在紐約開盤前泡好第一杯咖啡。理央的筆記總是分成兩欄，一邊是數字，一邊是市場原先的預期。',
    tip:'先分清楚，哪句是數據，哪句是預測？',
    question:'數字一多，要怎麼讀？',
    answer:'我會把數字旁的動詞一起圈起來。rose to 5% 表示終點是 5%，rose by 5% 則說明增幅。再回頭找比較的基準。'
  },
  'tech-stocks': {
    ...editors['tech-stocks'], roman:'Rin', role:'軟體工程師', miss:'啊，記憶體讀取失敗了。',
    line:'「等我把降噪打開。好了，現在只剩我們跟這段程式了。」', mishap:'「查了半小時的音效驅動程式。嗯，耳機沒電了。」',
    bio:'習慣戴上耳機，邊讀財報邊拆解技術。凜最喜歡在產品發表後回頭翻工程團隊的原始說明。',
    tip:'找出產品做得到什麼、還在計畫什麼。',
    question:'怎麼判斷技術進度？',
    answer:'我會先找時間和動詞。plans to launch 是計畫，has begun testing 是開始測試，is available 才表示已經能用了。'
  },
  taiwan: {
    ...editors['taiwan'], roman:'Haru', role:'國際記者', miss:'哎呀，這張失焦了。',
    line:'「先別動！剛好有一束光落在你翻開的那一頁。」', mishap:'「我拍到日出的那一秒了。至少，我以為我有按到快門。」',
    bio:'晴把相機和綠色筆記本放在同一個包裡。她每天最喜歡做的事，是比較各地記者為同一則新聞下的標題。',
    tip:'讀到引述時，留意是誰在說話。',
    question:'怎麼讀懂新聞裡的立場？',
    answer:'先把引述和報導分開。said 常用來轉述，warned 表示提醒風險，denied 表示否認。試著把動詞換成 said，看看少了什麼語氣。'
  },
  'ethics-psych-gender': {
    ...editors['ethics-psych-gender'], roman:'Koharu', role:'心理學研究生', miss:'咦……明明就在舌尖上。',
    line:'「先喝一口吧。那一段我也讀了兩遍，第二遍才有不同的想法。」', mishap:'「夾在書裡的那朵花……好像跟著上一本書還回去了。」',
    bio:'小春愛坐在能看到庭院的窗邊。她在書頁間夾著乾燥花，也習慣在結論旁寫下另一種可能的解釋。',
    tip:'看看作者把結論說得多肯定。',
    question:'研究結果可以推論到哪裡？',
    answer:'我會留意 may、suggest 和 be associated with。它們保留了不確定性。讀完一句，再問自己，這裡描述的是關聯，還是因果？'
  },
  music: {
    ...editors['music'], roman:'Shion', role:'合唱團員', miss:'啊，這一拍沒跟上。',
    line:'「和我一起吸氣。這一句的尾音，我們留到最後一拍再收。」', mishap:'「剛剛那個獨唱……其實是我早進了一拍。」',
    bio:'詩音會在合唱譜上標註每個母音的顏色。排練結束後，她常留在最後一排，讀同一場演出的不同樂評。',
    tip:'試著把句子的重音和停頓讀出來。',
    question:'怎麼讀樂評裡的形容詞？',
    answer:'我會先找形容詞修飾的是聲音、詮釋，還是作品。像 restrained 放在演奏上，有時是在稱讚節制，有時是在嫌表現太保守。讀讀下一句的轉折。'
  },
  film: {
    ...editors['film'], roman:'Anzu', role:'漫畫與動畫編輯', miss:'糟糕，這格的台詞忘了！',
    line:'「第三格的伏筆看到了嗎？嘿嘿，再翻回第一格看看！」', mishap:'「我剛畫完最後一格。然後才想起來，今天一次都沒按過儲存。」',
    bio:'杏的筆記本總是畫滿分鏡。她喜歡把一整段影評濃縮成三格漫畫，再讀一次，看看有沒有漏掉最精彩的轉折。',
    tip:'把這段文字想成三個連續的鏡頭。',
    question:'長句裡塞了好多角色，怎麼辦？',
    answer:'試著先找出「誰做了什麼」，再把插入的補充說明接回去。看到 it、they 或 this 時，想想鏡頭現在對著誰。'
  },
  'taiwan-opinion': {
    ...editors['taiwan-opinion'], roman:'Fumino', role:'評論編輯', miss:'這個字，容我再想想……',
    line:'「這個『當然』倒是很有意思。你覺得，誰會不同意呢？」', mishap:'「又一篇說要『長話短說』的社論。已經第三版了。」',
    bio:'文乃習慣坐在老街的窗邊，把報紙折到社論那一頁。她的鋼筆常停在一句話開頭的「然而」。',
    tip:'先找作者同意的部分，再讀轉折。',
    question:'如何抓到社論真正的主張？',
    answer:'找出 although、admittedly 或 however，分辨哪裡在讓步、哪裡開始主張。試著用一句話說出作者希望誰採取什麼行動。'
  }
};

export const poses = ['打招呼','專注','思考','開心','招牌動作','沮喪'];
export function reviewPose({queue,qi,hint,revealed}, greet, grade) {
  if (grade === 1) return 5;
  if (grade === 2) return 2;
  if (grade === 3) return 3;
  if (queue?.length && qi >= queue.length) return 3;
  if (hint >= 0) return 2;
  return greet && !qi && !revealed ? 0 : 1;
}

export function quizPortrait(topic, correct) {
  const person = profiles[topicOf(topic)];
  if (!person) return '';
  const pose = correct ? 3 : 5;
  return `<span class="quiz-face" data-issue-art="${topic}" role="img" aria-label="${person.name} · ${poses[pose]}">
    <span class="portrait" data-pose="${pose}" style="--strip:url('assets/editors/${topic}.webp')"></span></span>`;
}
// Reading view: {quiz, done, looking, result} where result is the last comprehension answer ('ok' or 'bad').
export function readingPose({quiz = false, done = false, looking = false, result = null} = {}) {
  if (quiz && done) return 3;
  if (quiz && result) return result === 'ok' ? 3 : 5;
  return looking ? 4 : quiz ? 2 : 1;
}

// Each topic has one panorama and a single transparent strip of six poses.
function artwork(topic, pose, show, interactive = false) {
  const scene = `<span aria-hidden="true" class="vista" style="--scene:url('assets/editors/${topic}-scene.webp')"></span>`;
  if (!show) return scene;
  const props = `class="editor" data-pose="${pose}" style="--strip:url('assets/editors/${topic}.webp')"`;
  const person = profiles[topic];
  if (!interactive) return scene + `<span ${props} role="img" aria-label="${person.name} · ${pose === 4 ? person.signature : poses[pose]}"></span>`;
  const action = interactive === 'full' ? `data-ask="${topic}" aria-label="問${person.name}"` :
    `data-action-pose="${pose}" aria-pressed="${pose === 4}" aria-label="${person.name}的招牌動作，${person.signature}"`;
  return scene + `<button type="button" ${props} ${action}></button>`;
}

export function setupCompanions() {
  const pref = $('#companion-mode'), studio = $('#editor-studio');
  // An older cached HTML file must not prevent a review or login.
  if (!pref || !studio) return { home(){}, reading(){}, preview(){}, react(){}, clear(){} };
  const mini = setupMini();
  // The clinic has feedback beside each answer. Avoid showing a second,
  // unrelated review expression above it on a narrow screen.
  const review = $('#review');
  if (review && 'IntersectionObserver' in window) {
    new IntersectionObserver(entries => {
      review.classList.toggle('in-view',entries.at(-1).isIntersecting);
    }).observe(review);
  }
  let mode = readPreference(), selected, frame, light, guide, conversation;
  const root = document.documentElement;
  let greetingDay, greeting;
  let reaction, timer;
  function clear() {
    clearTimeout(timer);
    reaction = null;
  }
  // A local grade is accepted before network sync. Repaints must neither
  // erase this reaction early nor start it again for a retried event.
  function react(grade, state) {
    clear();
    if (mode === 'off' || $('#v-today').hidden || document.body.classList.contains('focused')) return;
    reaction = {grade, day:state.today, qi:state.qi};
    timer = setTimeout(() => {
      clear();
      home(state.days[0]?.topic,state);
    }, 2000);
  }
  // Keep the welcome through background syncs, until a review or navigation.
  function welcome(state) {
    if (greetingDay !== state.today) {
      greetingDay = state.today;
      greeting = true;
      try {
        greeting = localStorage.getItem('vocab:greeted') !== greetingDay;
        if (greeting) localStorage.setItem('vocab:greeted',greetingDay);
      } catch {}
    }
    return greeting;
  }
  function setMode(value) {
    clear();
    pref.value = mode = modeOf(value);
    root.dataset.companion = mode;
    $('#companion-help').textContent = modes[mode];
    if (studio.open && guide && mode !== 'full') studio.close();
  }
  setMode(mode);
  pref.onchange = () => {
    setMode(pref.value);
    try { localStorage.setItem(key,mode); } catch {}
    refresh();
  };
  window.addEventListener('storage', e => {
    if (e.key === key || e.key === null) { setMode(readPreference()); refresh(); }
  });

  function paint(slot, topic, pose, text, result) {
    if (!slot) return;
    const wrap = slot.closest('.landscape, .byline');
    if (!topic) {
      mini(null);
      delete wrap.dataset.issueArt;
      slot.replaceChildren();
      delete slot.dataset.signature;
      if (wrap.classList.contains('byline')) wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    wrap.dataset.issueArt = topic;
    const person = profiles[topic], show = mode !== 'off';
    const signature = [topic,pose,mode,text,result].join('/');
    const message = mode === 'light' || mode === 'full';
    if (signature !== slot.dataset.signature) {
      slot.dataset.signature = signature;
      const title = `<span class="credit">${result || topics[topic]}<span>${person.name}</span></span>`;
      const action = mode === 'full' ? `<button class="ask" data-ask="${topic}">問${person.name} ${icon('next',15)}</button>` : '';
      slot.innerHTML = artwork(topic,pose,show,mode) + (show && !message ? title : '') +
        (message ? `<div class="guidance"><span>${mode==='light' ? `<b>${person.name}</b>` : ''}${text}</span>${action}</div>` : '');
    }
    const quiet = slot.id === 'reading-art' ? ['','專注閱讀','句意練習','練習完成','','再想想'] :
      [topics[topic],'單字複習','例句提示','複習完成'];
    mini(wrap,message ? text : result || quiet[pose] || person.signature);
  }
  function home(topic, state) {
    const slot = $('#today-art'), id = topicOf(topic);
    if ($('#v-today').hidden) { clear(); greeting = false; return; }
    root.dataset.edition = id || '';
    if (reaction && (!id || state.today !== reaction.day || state.qi !== reaction.qi ||
      state.hint >= 0 || state.revealed || document.body.classList.contains('focused'))) clear();
    const grade = reaction?.grade;
    const pose = reviewPose(state, id && mode !== 'off' && welcome(state),grade);
    if (pose !== 0) greeting = false;
    if (grade) {
      const result = ['','不記得','模糊','記得'][grade];
      const line = ['',profiles[id].miss,'差一點就想起來了。','想起來了！'][grade];
      paint(slot,id,pose,line,'上一張 · ' + result);
      return;
    }
    const line = ['先回想字義，再翻面。','試著自己造一句。','看看例句裡的前後文。','這輪完成了。來讀一篇短文吧！'][pose];
    paint(slot,id,pose,state.queue?.length ? line : '今天可以從短文開始。');
  }
  // view: {quiz, done, looking, result, correct, total}; see readingPose.
  function reading(topic, view = {}) {
    const id = topicOf(topic);
    if (!$('#v-reading').hidden) root.dataset.edition = id || '';
    const pose = readingPose(view);
    let text = profiles[id]?.tip, result;
    if (view.quiz && view.done) {
      result = `答對 ${view.correct} / ${view.total}`;
      text = view.correct === view.total ? '全部看懂了！再順著讀一遍全文。' : `完成了，答對 ${view.correct} 題。錯的那幾句，再回原文讀一次。`;
    } else if (view.quiz && view.result) {
      result = view.result === 'ok' ? '答對' : '答錯';
      text = view.result === 'ok' ? '對，就是這個意思。' : profiles[id]?.miss + '回原句再讀一次。';
    } else if (view.quiz) text = '點標記的字，讀完整句再選意思。';
    else if (view.looking) text = '把這個字放回原句讀一次。';
    paint($('#reading-art'),id,pose,text,result);
  }
  for (const view of [$('#v-today'),$('#v-reading')]) {
    view.addEventListener('click', e => {
      const button = e.target.closest('[data-action-pose]');
      if (!button) return;
      const isSignature = button.dataset.pose === '4';
      const base = button.dataset.actionPose;
      button.dataset.pose = isSignature ? (base === '4' ? '1' : base) : '4';
      button.setAttribute('aria-pressed', String(!isSignature));
    });
  }
  function refresh() {
    document.dispatchEvent(new Event('companionchange'));
  }

  // Preview is deliberately isolated from the learning day, selected issue and device theme.
  function preview(topic, ask = false) {
    selected = topicOf(topic) || 'music';
    frame = ask ? 4 : 0;
    light = root.dataset.theme;
    guide = ask;
    conversation = 0;
    drawStudio();
    studio.showModal();
    studio.scrollTop = 0;
  }

  function drawStudio() {
    const p = profiles[selected], keys = Object.keys(profiles);
    const previous = studio.querySelector(':focus')?.dataset.choose;
    const faq = [[p.question,p.answer],
      ['怎麼開始複習？','先看英文，想想中文意思，再翻面。想不起來時可看例句提示，這次最高就評為「模糊」。'],
      ['想試試句意練習','打開「閱讀」，選「句意」。點標記的字，讀完整句，再從三個中文說法裡選出意思。練習不會改變你的複習日期。'],
      ['只想安靜閱讀','選「純文字」可以暫時隱藏標記。設定裡的「安靜陪伴」會關掉對話，選「關閉」還能把我藏起來。']];
    $('#studio-title').textContent = guide ? `問${p.name}` : '七人編輯部';
    const toggle = $('.light-preview',studio);
    toggle.hidden = guide;
    toggle.setAttribute('aria-label',light==='dark' ? '預覽日間場景' : '預覽夜間場景');
    toggle.innerHTML = icon(light==='dark'?'sun':'moon');
    $('#studio-content').innerHTML = `
      <div class="folio" data-issue-art="${selected}" data-light="${light}">
        ${artwork(selected,frame,true)}
        <div class="bio-name"><small>${topics[selected]}<i> / </i><span>${p.place}</span></small>
          <strong>${p.name}</strong><i lang="en">${p.roman}</i><span>${p.role}</span></div>
      </div>
      ${guide ? `<div class="q-list">${faq.map(([label],i)=>`<button data-choose="q${i}" aria-pressed="${conversation===i}">${label}</button>`).join('')}</div>
        <div class="reply" role="status"><b>${p.name}</b>　${faq[conversation][1]}</div>` :
      `<div class="pose-list" role="group" aria-label="預覽動作">${poses.map((label,i)=>`<button data-choose="p${i}" aria-pressed="${frame===i}">${label}</button>`).join('')}</div>
       <p class="bio" role="status">${frame === 4 ? `<b>${p.signature}</b>　${p.line}` :
         frame === 5 ? `<b>${p.name}的小插曲</b>　${p.mishap}` : p.bio}</p>
       <div class="staff" role="group" aria-label="主題編輯">${keys.map(k =>
         `<button data-choose="${k}" aria-pressed="${selected===k}"><b>${profiles[k].name}</b>${topics[k]}</button>`).join('')}</div>`}`;
    if (previous) studio.querySelector(`[data-choose="${previous}"]`)?.focus({preventScroll:true});
  }
  studio.addEventListener('click', e => {
    const choice = e.target.closest('[data-choose]')?.dataset.choose;
    if (!choice) return;
    if (choice === 'light') light = light === 'dark' ? 'light' : 'dark';
    else if (topicOf(choice)) selected = choice;
    else if (choice.startsWith('q')) { conversation = +choice.slice(1); frame = [4,2,1,0][conversation]; }
    else frame = +choice.slice(1);
    drawStudio();
  });
  return {home,reading,preview,react,clear};
}
