// Visuals only. Never pass report text, account or query data to the artwork.
import { cacheVisibleScene, followScene, modeKey, readPreference, setScene, setupMini } from '../js/scenery.js';
import { node } from './render.js';

const guides = {
  markets: ['這次的提升，跟誰比較？','先找基準模型，再對照兩邊的資料量、運算預算和測試條件。分數提高時，也留意推論成本變了多少。'],
  'tech-stocks': ['哪些結果可以自己重跑？','沿著來源找程式碼、模型權重和評測腳本。即使公開了模型，也要看能不能重現文中那一組設定。'],
  taiwan: ['這個結論最早出自哪裡？','從報導點回論文、技術報告或原始公告。看看作者如何描述限制，再對照新聞標題，兩者的語氣一樣嗎？'],
  'ethics-psych-gender': ['研究結果可以推論到哪裡？','先看受試者或測試資料來自哪裡。把情境換成你的語言、工作和使用習慣，原來的結論還有哪些條件要確認？'],
  music: ['幾個實驗的結果一致嗎？','把各個任務的分數分開讀。平均分數上升時，有沒有哪一項反而退步？那一項對你的工作重要嗎？'],
  film: ['示範裡少了哪個鏡頭？','從輸入一路追到輸出，看看有沒有人工挑選、剪輯或重試。成功案例很直觀，失敗案例更能看出適用範圍。'],
  'taiwan-opinion': ['作者的判斷依據是什麼？','把實驗觀察和作者的解釋分開。試著提出另一個能解釋結果的原因，再看文章做了哪些對照來排除它。']
};

export function setupCover(request) {
  const banner = document.getElementById('research-cover');
  if (!banner) return () => {}; // A cached page may predate the artwork.
  const history = document.body.dataset.page === 'history';
  const mini = setupMini();
  const dialog = document.getElementById('guide');
  const layer = node('div', null, 'research-art');
  const vista = node('span', null, 'vista');
  vista.setAttribute('aria-hidden','true');
  banner.append(vista,layer);
  let topic, reading = false, last;
  function draw() {
    if (!topic) return;
    const mode = reading ? readPreference() : 'off';
    if (last === topic + '/' + mode) return;
    last = topic + '/' + mode;
    if (dialog.open) dialog.close();
    document.documentElement.dataset.edition = topic;
    const person = setScene(banner,topic);
    layer.replaceChildren();
    if (mode === 'off') { mini(null); return; }
    const base = history ? '2' : '1';
    const actor = node('button', null, 'editor');
    actor.type = 'button';
    actor.dataset.pose = base;
    actor.style.setProperty('--strip',`url('assets/editors/${topic}.webp')`);
    layer.append(actor);
    const [question, answer] = guides[topic];
    if (mode === 'quiet') {
      const label = node('span',person.place,'credit');
      label.append(node('span',person.name));
      layer.append(label);
    } else {
      const line = node('div',null,'guidance');
      const prompt = node('span',question);
      if (mode === 'light') prompt.prepend(node('b',person.name));
      line.append(prompt);
      layer.append(line);
      if (mode === 'full') {
        const ask = node('button','問' + person.name,'ask');
        const open = () => {
          actor.dataset.pose = '4';
          dialog.querySelector('h2').textContent = question;
          dialog.querySelector('p').textContent = person.name + '　' + answer;
          dialog.showModal();
        };
        dialog.onclose = () => { actor.dataset.pose = base; };
        actor.setAttribute('aria-label',ask.textContent);
        actor.setAttribute('aria-haspopup','dialog');
        ask.setAttribute('aria-haspopup','dialog');
        actor.onclick = ask.onclick = open;
        line.append(ask);
        mini(banner,question);
        return;
      }
    }
    actor.setAttribute('aria-label',person.name + '的招牌動作，' + person.signature);
    actor.setAttribute('aria-pressed','false');
    actor.onclick = () => {
      actor.dataset.pose = actor.dataset.pose === base ? '4' : base;
      actor.setAttribute('aria-pressed', String(actor.dataset.pose === '4'));
    };
    mini(banner,mode === 'quiet' ? (history ? '研究歷史' : 'AI 研究摘要') : question);
  }

  cacheVisibleScene();
  window.addEventListener('storage', e => {
    if (e.key === modeKey || e.key === null) draw();
  });
  const refresh = followScene(request, value => { topic = value; draw(); });
  refresh();
  return visible => { reading = visible; draw(); };
}
