-- One-time backfill of sentence comprehension items (R43) for the lessons published up to
-- 2026-12-18. Run after migration 20261218082317_comprehension_quiz.sql. Each item names the marked
-- form of its word; the sentence is copied from passage_en, so the lesson text is never rewritten.
-- save_comprehension validates every lesson and refuses one that already has items.
create or replace function pg_temp.sentence_of(passage text, form text) returns text language sql immutable as $$
  select s from regexp_split_to_table(passage, '(?<=[.!?]|[.!?]")\s+(?=[A-Z*"])') with ordinality t(s, n)
  where strpos(s, '**' || form || '**') > 0 order by n limit 1 $$;
create or replace function pg_temp.backfill(p_date date, items jsonb) returns jsonb language sql as $$
  select private.save_comprehension(p_date, (
    select jsonb_agg(jsonb_build_object('slug', x ->> 'slug', 'sentence', pg_temp.sentence_of(d.passage_en, x ->> 'form'),
             'stem', x ->> 'stem', 'answer', x ->> 'answer', 'distractors', x -> 'distractors', 'why', x ->> 'why') order by i)
    from public.days d, jsonb_array_elements(items) with ordinality t(x, i) where d.date = p_date)) $$;

select pg_temp.backfill('2026-11-28', $j$[
  {"slug": "price-in", "form": "priced in", "stem": "市場已經把 12 月升息一碼＿＿。", "answer": "完全反映在價格裡", "distractors": ["強烈要求聯準會執行", "當成最壞情境來避險"], "why": "price in 指把預期中的事件先反映在價格上；99.2% 的機率顯示市場早已預期升息。"},
  {"slug": "entrenched", "form": "entrenched", "stem": "這顯示物價壓力可能正變得＿＿，而不是逐漸消退。", "answer": "根深蒂固", "distractors": ["忽高忽低", "難以預測"], "why": "entrenched 指已經穩固、難以撼動，和 fading（消退）相對。"},
  {"slug": "stoke", "form": "stoke", "stem": "新提出的關稅可能進一步＿＿商品價格。", "answer": "推高", "distractors": ["拉低", "凍結"], "why": "stoke 原指添柴加火，這裡指助長、推升物價。"},
  {"slug": "reprieve", "form": "reprieve", "stem": "川普表示願意給外交更多時間後，油市本週得到短暫的＿＿。", "answer": "喘息", "distractors": ["衝擊", "反彈"], "why": "reprieve 是暫時的緩解；油價因外交轉機而回落，只是跌幅受限。"},
  {"slug": "circumvent", "form": "circumventing", "stem": "華府收緊規定，防止中國企業透過海外資料中心＿＿出口管制。", "answer": "規避", "distractors": ["遊說放寬", "申請豁免"], "why": "circumvent 指繞過限制，不是透過正式管道改變它。"}
]$j$::jsonb);
select pg_temp.backfill('2026-11-29', $j$[
  {"slug": "concede", "form": "conceded", "stem": "民進黨的沈伯洋在投票結束不到四小時就＿＿。", "answer": "承認落敗", "distractors": ["宣布勝選", "要求重新計票"], "why": "concede 在選舉語境中指承認輸了；前文說國民黨守住台北。"},
  {"slug": "bellwether", "form": "bellwether", "stem": "台中會不會成為 2028 總統大選的＿＿，仍是未知數。", "answer": "風向球", "distractors": ["主戰場", "鐵票倉"], "why": "bellwether 是能預示整體走向的指標，不是兵家必爭或穩拿的地方。"},
  {"slug": "rudderless", "form": "rudderless", "stem": "焦點轉向下一場全國選戰時，國民黨必須避免顯得＿＿。", "answer": "群龍無首", "distractors": ["自滿大意", "過於保守"], "why": "rudderless 字面是沒有舵，比喻沒有方向、沒人掌舵。"},
  {"slug": "lackluster", "form": "lackluster", "stem": "選民的參與度一點也不＿＿：台北初步投票率 68.85%，高於 2022 年。", "answer": "冷淡", "distractors": ["理性", "分裂"], "why": "lackluster 指平淡、缺乏活力；投票率上升說明參與熱烈。"},
  {"slug": "upend", "form": "upend", "stem": "這個結果可能＿＿民進黨能源政策的一大基石。", "answer": "徹底推翻", "distractors": ["延後推動", "重新包裝"], "why": "upend 是把東西翻倒，指徹底打亂既有制度或計畫。"}
]$j$::jsonb);
select pg_temp.backfill('2026-11-30', $j$[
  {"slug": "reprieve", "form": "reprieve", "stem": "感恩節沒有給迪士尼帶來任何＿＿。", "answer": "喘息機會", "distractors": ["意外驚喜", "新的對手"], "why": "reprieve 是壞情況中的暫時緩解；原創動畫開出低票房，困境沒有緩和。"},
  {"slug": "malaise", "form": "malaise", "stem": "這個結果加深了迪士尼原創電影的＿＿，即使續集表現亮眼。", "answer": "低迷氣氛", "distractors": ["創作爭議", "預算壓力"], "why": "malaise 指產業或社會萎靡不振的狀態。"},
  {"slug": "stoke", "form": "stoke", "stem": "這也會＿＿外界對家庭觀眾是否還願意看全新故事的疑慮。", "answer": "加深", "distractors": ["證實", "轉移"], "why": "stoke 是助長、加劇，不等於證實。"},
  {"slug": "eclipse", "form": "eclipsed", "stem": "它已經＿＿前一部前傳在北美的總票房。", "answer": "超越", "distractors": ["追平", "逼近"], "why": "eclipse 原指遮蔽光芒，引申為超過、使相形失色。"},
  {"slug": "circumvent", "form": "circumvent", "stem": "續集讓片廠得以＿＿行銷中最難的部分：向觀眾解釋一個新世界。", "answer": "繞過", "distractors": ["專心處理", "外包出去"], "why": "續集觀眾已熟悉世界觀，片廠可以直接略過這一步。"},
  {"slug": "beleaguered", "form": "beleaguered", "stem": "對一個＿＿的動畫部門來說，這讓退回安全路線變得很誘人。", "answer": "四面楚歌", "distractors": ["人手充足", "剛成立"], "why": "beleaguered 原指被圍困，指處境艱難、壓力四面而來。"},
  {"slug": "candor", "form": "candor", "stem": "不過這裡需要一點＿＿：若要讓原創電影重新成為支柱，就得接受有些會失敗。", "answer": "坦白直言", "distractors": ["耐心等待", "樂觀心態"], "why": "candor 是坦率；後半句正是一句不中聽的實話。"},
  {"slug": "reinstate", "form": "reinstated", "stem": "如果要讓原創電影＿＿迪士尼片單的支柱……", "answer": "重新成為", "distractors": ["正式退出", "暫時充當"], "why": "reinstate 指恢復原有的地位或制度。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-01', $j$[
  {"slug": "unscathed", "form": "unscathed", "stem": "這週將考驗他能否＿＿地走出這場醜聞。", "answer": "毫髮無傷", "distractors": ["體面", "迅速"], "why": "unscathed 指沒有受到損害；問的是醜聞會不會留下傷害。"},
  {"slug": "reprieve", "form": "reprieve", "stem": "他在 11 月 23 日復職，讓股價獲得＿＿，上週大漲近兩成。", "answer": "喘息", "distractors": ["長期支撐", "重新定價"], "why": "reprieve 是暫時的緩解；後文提到整月仍大跌，所以只是短暫喘息。"},
  {"slug": "lackluster", "form": "lackluster", "stem": "在＿＿的 11 月裡，股價仍跌了超過 26%。", "answer": "表現疲弱", "distractors": ["波動劇烈", "消息不斷"], "why": "lackluster 指平淡乏力、沒有亮點。"},
  {"slug": "allay", "form": "allay", "stem": "董事會試圖＿＿外界的疑慮，讓獨立調查持續進行。", "answer": "平息", "distractors": ["正視", "迴避"], "why": "allay 是減輕、平息擔憂。"},
  {"slug": "misgiving", "form": "misgivings", "stem": "議員們的＿＿更深。", "answer": "疑慮", "distractors": ["敵意", "調查"], "why": "misgivings 是心中的懷疑與不安。"},
  {"slug": "shut-out", "form": "shuts out", "stem": "閉門約談這種形式＿＿。", "answer": "將大眾拒於門外", "distractors": ["能保護大眾", "會誤導大眾"], "why": "shut out 指把人關在門外、不讓參與。"},
  {"slug": "conspicuous", "form": "conspicuous", "stem": "禁售晶片如何流入中國，仍是公開紀錄中＿＿的缺口。", "answer": "明顯", "distractors": ["細微", "刻意留下"], "why": "conspicuous 指顯眼、引人注意；這裡說缺口大到無法忽視。"},
  {"slug": "stoke", "form": "stoke", "stem": "任何新揭露的消息都可能＿＿另一波拋售。", "answer": "引發", "distractors": ["抵銷", "延後"], "why": "stoke 是助長、點燃，這裡指觸發新一輪賣壓。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-02', $j$[
  {"slug": "lackluster", "form": "lackluster", "stem": "沈伯洋的選戰絕不是＿＿的努力。", "answer": "有氣無力", "distractors": ["孤注一擲", "精心算計"], "why": "lackluster 指平淡乏力；後文說他從落後 28 個百分點一路追趕。"},
  {"slug": "groundswell", "form": "groundswell", "stem": "……並累積了一股＿＿的支持，招募市民擔任「公民競選主委」。", "answer": "由下而上高漲", "distractors": ["來自黨中央", "曇花一現"], "why": "groundswell 是由基層湧起、迅速擴大的聲勢。"},
  {"slug": "stoke", "form": "stoke", "stem": "他避免可能＿＿對立的恐懼式攻擊。", "answer": "激化", "distractors": ["掩蓋", "轉移"], "why": "stoke 是助長、加劇。"},
  {"slug": "magnanimous", "form": "magnanimous", "stem": "在一場＿＿的敗選發言中，他向蔣萬安道賀，並要支持者別怪選民。", "answer": "有風度", "distractors": ["情緒激動", "簡短低調"], "why": "magnanimous 指寬宏大量，尤其是對對手有氣度。"},
  {"slug": "stand-in-for", "form": "stand in for", "stem": "對許多選民來說，數十年對國民黨的忠誠＿＿對候選人的重新評估。", "answer": "取代了", "distractors": ["促成了", "延後了"], "why": "stand in for 是代替；選民以黨性代替重新評估候選人。"},
  {"slug": "coveted", "form": "coveted", "stem": "政黨認同是一種＿＿的資產，任何選戰都無法在六個月內建立。", "answer": "人人想要", "distractors": ["容易流失", "被高估"], "why": "coveted 指令人渴望得到的。"},
  {"slug": "buoy", "form": "buoy", "stem": "沈伯洋縮小差距，可能讓支持者＿＿。", "answer": "士氣大振", "distractors": ["更加分裂", "更加謹慎"], "why": "buoy 是浮標，動詞指撐起、提振信心。"},
  {"slug": "reprieve", "form": "reprieve", "stem": "但這無法讓民進黨＿＿一個結構性事實：1994 年後沒有民進黨候選人贏過台北。", "answer": "暫時擺脫", "distractors": ["徹底看清", "公開承認"], "why": "no reprieve from 指無法從困境中得到喘息。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-03', $j$[
  {"slug": "lackluster", "form": "lackluster", "stem": "杜達美在紐約愛樂的首場訂閱音樂會絕不＿＿。", "answer": "平淡乏味", "distractors": ["保守安全", "冗長拖沓"], "why": "anything but lackluster 是「一點也不平淡」。"},
  {"slug": "rumination", "form": "rumination", "stem": "演出沒有陷入陰鬱的＿＿，而是讓錄音與兩組合唱細膩地展開。", "answer": "反覆沉思", "distractors": ["混亂失序", "炫技表演"], "why": "rumination 指反覆、沉溺地思索。"},
  {"slug": "upend", "form": "upended", "stem": "迪卡斯翠的世界首演作品接著＿＿了氣氛。", "answer": "徹底翻轉", "distractors": ["延續", "緩和"], "why": "upend 是翻倒，指徹底改變原本的氣氛。"},
  {"slug": "indomitable", "form": "indomitable", "stem": "它似乎傳達了作曲家烏克蘭祖先＿＿的精神。", "answer": "不屈不撓", "distractors": ["與世無爭", "漂泊流浪"], "why": "indomitable 指壓不垮、無法征服。"},
  {"slug": "stoke", "form": "stoked", "stem": "它的銅管與打擊樂＿＿了真正的興奮感。", "answer": "點燃", "distractors": ["壓過", "打斷"], "why": "stoke 是添柴加火，這裡指激起情緒。"},
  {"slug": "tack-on", "form": "tacked on", "stem": "第一樂章與終樂章的宏大結尾聽起來像是＿＿的。", "answer": "硬接上去", "distractors": ["倉促收尾", "刻意壓抑"], "why": "tacked on 指事後附加、接得不自然。"},
  {"slug": "evasive", "form": "evasive", "stem": "萊特對自己的評價一點也不＿＿。", "answer": "含糊其辭", "distractors": ["過度嚴苛", "人云亦云"], "why": "evasive 指閃躲、不正面回答；他的評價很直接。"},
  {"slug": "reciprocate", "form": "reciprocate", "stem": "紐約觀眾似乎準備以長久的忠誠＿＿。", "answer": "回報他", "distractors": ["考驗他", "要求他"], "why": "reciprocate 指以對等的方式回應對方的付出。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-04', $j$[
  {"slug": "stoke", "form": "stoked", "stem": "心理學「再現危機」首次＿＿外界對這個領域的懷疑，至今已十年。", "answer": "引發", "distractors": ["平息", "掩蓋"], "why": "stoke 是助長、點燃疑慮。"},
  {"slug": "sobering", "form": "sobering", "stem": "新的結論出爐了，而且＿＿。", "answer": "令人警醒", "distractors": ["令人振奮", "眾說紛紜"], "why": "sobering 是讓人清醒、收起樂觀；只有 49% 能再現。"},
  {"slug": "lackluster", "form": "lackluster", "stem": "這份成績是＿＿，而不是災難性的。", "answer": "差強人意", "distractors": ["亮眼出色", "難以判讀"], "why": "lackluster 指平淡、不夠好，但還沒到災難。"},
  {"slug": "credence", "form": "credence", "stem": "但它讓「發表誘因獎勵吸睛結果」這個長期擔憂更加＿＿。", "answer": "可信", "distractors": ["迫切", "過時"], "why": "lend credence to 是增加可信度。"},
  {"slug": "concede", "form": "concede", "stem": "參與的研究者＿＿還有很大的改進空間。", "answer": "承認", "distractors": ["否認", "強調"], "why": "concede 是（不情願地）承認。"},
  {"slug": "conflate", "form": "conflate", "stem": "把再現失敗和造假＿＿是錯的。", "answer": "混為一談", "distractors": ["區分開來", "一起調查"], "why": "conflate 是把不同的東西混在一起。"},
  {"slug": "willful", "form": "willful", "stem": "這個領域承受不起的是＿＿視而不見。", "answer": "刻意", "distractors": ["一時", "集體"], "why": "willful 指故意的、蓄意的。"},
  {"slug": "embroil", "form": "embroiled", "stem": "不把這些數字當回事的期刊，可能在未來十年又＿＿同樣的公信力之爭。", "answer": "深陷", "distractors": ["主導", "見證"], "why": "be embroiled in 指捲入、深陷紛爭。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-05', $j$[
  {"slug": "conundrum", "form": "conundrum", "stem": "這給聯準會丟了一個熟悉的＿＿。", "answer": "兩難", "distractors": ["藉口", "警訊"], "why": "conundrum 是難解的困境；就業轉弱但失業率下降，方向矛盾。"},
  {"slug": "undeterred", "form": "undeterred", "stem": "但擔心通膨的決策者似乎＿＿。", "answer": "不為所動", "distractors": ["開始動搖", "措手不及"], "why": "undeterred 指不因阻礙而退縮；期貨仍預期升息。"},
  {"slug": "thwart", "form": "thwart", "stem": "很少分析師認為一份疲弱的報告就能＿＿這個計畫。", "answer": "阻止", "distractors": ["加速", "證實"], "why": "thwart 是使計畫落空。"},
  {"slug": "concede", "form": "concede", "stem": "不過連鷹派都可能＿＿這些數字讓聯準會的任務更複雜。", "answer": "承認", "distractors": ["否認", "擔心"], "why": "concede 是承認對自己立場不利的事實。"},
  {"slug": "stoke", "form": "stoke", "stem": "進一步緊縮可能＿＿更廣泛的招聘問題。", "answer": "加劇", "distractors": ["掩蓋", "終結"], "why": "stoke 是助長、使更嚴重。"},
  {"slug": "malaise", "form": "malaise", "stem": "進一步緊縮可能讓招聘市場的＿＿擴大。", "answer": "低迷", "distractors": ["競爭", "混亂"], "why": "malaise 指萎靡不振，不是失序。"},
  {"slug": "preponderance", "form": "preponderance", "stem": "目前＿＿評論認為聯準會把通膨視為更大的威脅。", "answer": "大多數", "distractors": ["少數", "最新的"], "why": "preponderance 指在數量或分量上占優勢。"},
  {"slug": "juggernaut", "form": "juggernaut", "stem": "它的緊縮行動看起來不像謹慎的試驗，更像一股＿＿。", "answer": "勢不可擋的巨輪", "distractors": ["孤注一擲的豪賭", "照表操課的例行公事"], "why": "juggernaut 是勢不可擋的龐大力量。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-06', $j$[
  {"slug": "candor", "form": "candor", "stem": "賴清德總統週六以少見的＿＿發言。", "answer": "坦率", "distractors": ["強硬", "謹慎"], "why": "candor 是坦白直言。"},
  {"slug": "stoke", "form": "stoke", "stem": "……而不是要＿＿與北京的緊張關係。", "answer": "升高", "distractors": ["緩和", "測試"], "why": "stoke tensions 是加劇緊張。"},
  {"slug": "rock-the-boat", "form": "rock the boat", "stem": "他指出，有人說提高軍費會＿＿。", "answer": "興風作浪", "distractors": ["排擠社福", "拖垮財政"], "why": "rock the boat 是搖晃船身，比喻打破平穩、惹出麻煩。"},
  {"slug": "breach", "form": "breach", "stem": "增加自我防衛支出本身並不會＿＿兩岸現狀。", "answer": "破壞", "distractors": ["鞏固", "反映"], "why": "breach 是突破、違反既有界線。"},
  {"slug": "scrutiny", "form": "scrutiny", "stem": "在野黨主導的立法院正對 2027 年國防預算進行嚴格＿＿。", "answer": "審查", "distractors": ["刪減", "抵制"], "why": "scrutiny 是仔細檢視；刪減是審查之後可能的結果。"},
  {"slug": "noncommittal", "form": "noncommittal", "stem": "川普對一筆待決的 140 億美元軍售給了＿＿的回答。", "answer": "不表態", "distractors": ["樂觀", "強硬"], "why": "noncommittal 指不做明確承諾。"},
  {"slug": "insatiable", "form": "insatiable", "stem": "全球對 AI 硬體看似＿＿的需求", "answer": "永不滿足", "distractors": ["曇花一現", "被高估"], "why": "insatiable 指胃口填不滿。"},
  {"slug": "concede", "form": "concede", "stem": "政府可能得＿＿部分刪減，才能讓其餘預算過關。", "answer": "讓步接受", "distractors": ["公開反對", "提前執行"], "why": "concede 也有讓出、讓步的意思。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-07', $j$[
  {"slug": "juggernaut", "form": "juggernaut", "stem": "漫威的下一部＿＿還沒撕票就開始破紀錄。", "answer": "超級巨作", "distractors": ["冒險之作", "小成本作品"], "why": "juggernaut 指勢不可擋的龐然大物，用在電影上是超級大片。"},
  {"slug": "existential", "form": "existential", "stem": "讓三個宇宙的英雄對抗＿＿的威脅。", "answer": "攸關存亡", "distractors": ["來自內部", "神秘未知"], "why": "existential threat 是威脅到存續本身的危機。"},
  {"slug": "on-a-collision-course", "form": "on a collision course", "stem": "但它將與維勒納夫的《沙丘：第三部》＿＿，兩片同在 12 月 18 日上映。", "answer": "正面對撞", "distractors": ["互相拉抬", "錯開檔期"], "why": "on a collision course 指勢必相撞。"},
  {"slug": "dub", "form": "dubbed", "stem": "這場對決被影迷＿＿「Dunesday」。", "answer": "稱為", "distractors": ["預測為", "嘲笑為"], "why": "dub 是給予名稱或綽號。"},
  {"slug": "conundrum", "form": "conundrum", "stem": "對戲院業者來說，在兩部大片之間分配高級影廳是個甜蜜的＿＿。", "answer": "難題", "distractors": ["商機", "慣例"], "why": "conundrum 是兩難；pleasant 表示是幸福的煩惱。"},
  {"slug": "evasive", "form": "evasive", "stem": "被問到誰會勝出時，片廠高層往往給出＿＿的回答。", "answer": "閃爍其詞", "distractors": ["信心滿滿", "彼此矛盾"], "why": "evasive 指迴避、不正面回答。"},
  {"slug": "tentative", "form": "tentative", "stem": "追蹤數字本質上是＿＿的。", "answer": "暫定", "distractors": ["保守", "誇大"], "why": "tentative 指初步、還可能變動。"},
  {"slug": "pare", "form": "pare", "stem": "迫使分析師＿＿他們過高的預測。", "answer": "下修", "distractors": ["公開辯護", "重新包裝"], "why": "pare 是削減。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-08', $j$[
  {"slug": "embroil", "form": "embroiled", "stem": "已經＿＿黃仁勳私人關係醜聞的輝達……", "answer": "深陷", "distractors": ["撇清", "揭發"], "why": "be embroiled in 是捲入紛爭。"},
  {"slug": "factor-into", "form": "factored into", "stem": "並表示黃仁勳到國會作證也是＿＿這次延誤的原因。", "answer": "造成", "distractors": ["解釋", "掩飾"], "why": "factor into 指成為影響結果的因素之一。"},
  {"slug": "combative", "form": "combative", "stem": "在一場＿＿的參議院聽證會後一天", "answer": "火藥味十足", "distractors": ["草草結束", "冷清"], "why": "combative 指好鬥、針鋒相對。"},
  {"slug": "divert", "form": "diverted", "stem": "議員正在調查 AI 晶片是否被＿＿中國。", "answer": "轉運到", "distractors": ["仿製於", "賤賣給"], "why": "divert 是使貨物改道流向他處。"},
  {"slug": "beholden", "form": "beholden", "stem": "董事會必須證明自己並非＿＿正在調查的創辦人。", "answer": "受制於", "distractors": ["敵視", "包庇"], "why": "beholden to 指因受恩惠而聽命於人。"},
  {"slug": "vindication", "form": "vindication", "stem": "如果公司如期交出完整報告，支持者將宣稱＿＿。", "answer": "得到平反", "distractors": ["遭到打壓", "時機已到"], "why": "vindication 是受質疑後被證明是對的。"},
  {"slug": "evasive", "form": "evasive", "stem": "如果揭露內容看起來＿＿，……", "answer": "閃躲迴避", "distractors": ["過於冗長", "過於技術性"], "why": "evasive 指閃躲、不正面交代。"},
  {"slug": "candor", "form": "candor", "stem": "想要＿＿的投資人會自己下結論。", "answer": "坦白", "distractors": ["高報酬", "快速回應"], "why": "candor 是坦率；投資人要的是直接交代。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-09', $j$[
  {"slug": "embroil", "form": "embroiled", "stem": "一筆約 140 億美元的對台軍售已＿＿華府與北京的峰會外交。", "answer": "被捲入", "distractors": ["被排除在", "被寫進"], "why": "be embroiled in 指被拖進紛爭或複雜局面。"},
  {"slug": "hollow", "form": "hollow", "stem": "美國支持台灣民主的聲明聽起來會很＿＿。", "answer": "空洞", "distractors": ["刺耳", "遙遠"], "why": "ring hollow 指聽來空洞、不可信。"},
  {"slug": "pretext", "form": "pretext", "stem": "北京堅稱絕不讓民主成為分裂國家的＿＿。", "answer": "藉口", "distractors": ["代價", "途徑"], "why": "pretext 是掩飾真正動機的理由。"},
  {"slug": "compel", "form": "compel", "stem": "依《武器出口管制法》，國會議員無法＿＿一筆軍售。", "answer": "強制推動", "distractors": ["事後撤銷", "公開審查"], "why": "compel 是強迫、強制。"},
  {"slug": "fret", "form": "fret", "stem": "與其為自己沒有的權力＿＿，國會應該善用手上的權力。", "answer": "發愁", "distractors": ["爭吵", "爭取"], "why": "fret over 是為某事煩惱。"},
  {"slug": "evasive", "form": "evasive", "stem": "讓關於無限期「審查」的＿＿回答要付出代價。", "answer": "迴避問題", "distractors": ["前後矛盾", "過度樂觀"], "why": "evasive 指閃躲、不正面回答。"},
  {"slug": "candor", "form": "candor", "stem": "他也同樣＿＿地補充，台北加快預算審議才能讓自己更有說服力。", "answer": "直言不諱", "distractors": ["語帶保留", "輕描淡寫"], "why": "with equal candor 指同樣坦率地，這次是對台灣說重話。"},
  {"slug": "behind-the-curve", "form": "behind the curve", "stem": "否則國會在一項自己參與制定的政策上，仍會＿＿。", "answer": "落後於形勢", "distractors": ["握有主導權", "立場分歧"], "why": "behind the curve 指反應太慢、跟不上局勢。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-10', $j$[
  {"slug": "heavy-handed", "form": "heavy-handed", "stem": "劉曉禹的第一樂章彈得＿＿。", "answer": "粗重不細膩", "distractors": ["過於拘謹", "速度太快"], "why": "heavy-handed 指手法粗重；後文用 stomping and choppy 形容。"},
  {"slug": "thwart", "form": "thwarted", "stem": "抒情的流動被「重踏又斷續」的彈法＿＿。", "answer": "阻斷", "distractors": ["襯托", "延長"], "why": "thwart 是阻撓、使無法順利進行。"},
  {"slug": "saving-grace", "form": "saving grace", "stem": "由小提琴與大提琴獨奏撐起的終樂章，成了＿＿。", "answer": "挽回局面的亮點", "distractors": ["下半場的伏筆", "全曲的轉捩點"], "why": "saving grace 是整體不佳之中唯一可取之處。"},
  {"slug": "exodus", "form": "exodus", "stem": "接著出現了一波＿＿，許多劉曉禹的粉絲在中場休息時離開。", "answer": "離場潮", "distractors": ["喧嘩", "排隊人潮"], "why": "exodus 是大批人離開。"},
  {"slug": "dub", "form": "dubbed", "stem": "尼爾森的第四號交響曲，作曲家把它＿＿「不滅」。", "answer": "命名為", "distractors": ["改編為", "獻給"], "why": "dub 是稱為、取名為。"},
  {"slug": "conspicuous", "form": "conspicuous", "stem": "弦樂開頭的力度不足＿＿。", "answer": "很明顯", "distractors": ["情有可原", "轉瞬即逝"], "why": "conspicuous 指顯眼、一聽就注意到。"},
  {"slug": "relent", "form": "relent", "stem": "但班克羅夫特並沒有＿＿。", "answer": "鬆懈退讓", "distractors": ["急躁求快", "責怪樂團"], "why": "relent 指態度軟化、放鬆力道；他持續推進直到銅管與定音鼓。"},
  {"slug": "rebuke", "form": "rebuke", "stem": "格雷拉沒有因上半場不穩而＿＿這位新人，反而肯定他對交響曲的掌握。", "answer": "嚴厲批評", "distractors": ["輕易放過", "過度吹捧"], "why": "rebuke 是嚴厲斥責。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-11', $j$[
  {"slug": "fret", "form": "fret", "stem": "大學行政人員常為學生滿意度＿＿。", "answer": "憂心", "distractors": ["自豪", "爭論"], "why": "fret about 是為某事煩惱。"},
  {"slug": "obscure", "form": "obscure", "stem": "單一的調查分數可能＿＿社交經驗上的重要差異。", "answer": "掩蓋", "distractors": ["放大", "解釋"], "why": "obscure 當動詞是使模糊、遮掩。"},
  {"slug": "aggregate", "form": "aggregate", "stem": "研究的＿＿結果顯示，社交經驗不如預期。", "answer": "整體彙總", "distractors": ["初步", "意外"], "why": "aggregate 指把個別資料加總後的整體結果。"},
  {"slug": "attrition", "form": "attrition", "stem": "然而，受試者大量＿＿，詮釋這些變化時需要謹慎。", "answer": "流失", "distractors": ["重複", "抱怨"], "why": "attrition 在研究中指樣本逐漸流失。"},
  {"slug": "lackluster", "form": "lackluster", "stem": "＿＿的新生訓練可能加劇孤立感。", "answer": "乏善可陳", "distractors": ["強制參加", "過於緊湊"], "why": "lackluster 指平淡、缺乏吸引力。"},
  {"slug": "determinant", "form": "determinant", "stem": "但它的品質只是歸屬感的可能＿＿之一。", "answer": "決定因素", "distractors": ["衡量指標", "副作用"], "why": "determinant 是決定結果的因素。"},
  {"slug": "elucidate", "form": "elucidate", "stem": "研究者需要先＿＿制度安排與個人處境如何交互作用。", "answer": "釐清", "distractors": ["改變", "預測"], "why": "elucidate 是闡明、說清楚。"},
  {"slug": "pare", "form": "pare", "stem": "預算吃緊的大學可能想＿＿社交活動計畫。", "answer": "縮減", "distractors": ["外包", "合併"], "why": "pare 是削減。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-12', $j$[
  {"slug": "rout", "form": "rout", "stem": "美股週五部分回升，此前曾出現一場由科技股帶頭的劇烈＿＿。", "answer": "崩跌", "distractors": ["輪動", "爭議"], "why": "rout 原指潰敗，用在市場是大幅下跌。"},
  {"slug": "rekindle", "form": "rekindled", "stem": "聯準會官員＿＿了對通膨與進一步升息的擔憂。", "answer": "再度引發", "distractors": ["淡化", "首次提出"], "why": "rekindle 是重新點燃，所以不是第一次。"},
  {"slug": "relent", "form": "relent", "stem": "如果物價壓力不＿＿，昂貴的融資可能持續削弱獲利。", "answer": "減弱", "distractors": ["擴散", "被察覺"], "why": "relent 指壓力或強度減弱。"},
  {"slug": "erode", "form": "erode", "stem": "昂貴的融資可能持續＿＿資本密集型計畫的獲利能力。", "answer": "侵蝕", "distractors": ["掩蓋", "重估"], "why": "erode 是逐步侵蝕、削弱。"},
  {"slug": "dearth", "form": "dearth", "stem": "負擔得起的資金＿＿，可能迫使部分企業延後擴張。", "answer": "匱乏", "distractors": ["流向不明", "條件嚴苛"], "why": "a dearth of 是缺乏。"},
  {"slug": "exodus", "form": "exodus", "stem": "不過投資人大舉＿＿這個產業並非必然。", "answer": "撤離", "distractors": ["湧入", "遊說"], "why": "exodus 是大批離開。"},
  {"slug": "rebuke", "form": "rebuke", "stem": "也不該把單日下跌解讀為對整個 AI 產業的決定性＿＿。", "answer": "否定", "distractors": ["考驗", "轉折"], "why": "rebuke 是斥責，這裡指市場用下跌表達否定。"},
  {"slug": "meticulous", "form": "meticulous", "stem": "＿＿的評估會區分現金流穩定的公司和依賴外部融資的公司。", "answer": "一絲不苟", "distractors": ["保守", "即時"], "why": "meticulous 指極為仔細。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-13', $j$[
  {"slug": "pledge", "form": "pledge", "stem": "說明為何外交上的＿＿不應與已完成的投資混為一談。", "answer": "承諾", "distractors": ["讓步", "談判"], "why": "pledge 是正式承諾。"},
  {"slug": "expedite", "form": "expedite", "stem": "外交部呼籲努力＿＿租稅協定談判。", "answer": "加快", "distractors": ["暫停", "公開"], "why": "expedite 是加速辦理。"},
  {"slug": "retaliation", "form": "retaliation", "stem": "中國先前的＿＿是政治背景中重要的一環。", "answer": "報復", "distractors": ["拉攏", "投資"], "why": "retaliation 是報復、反制。"},
  {"slug": "unflinching", "form": "unflinching", "stem": "＿＿的評估會檢視最初的承諾、融資附帶條件與各計畫的商業可行性。", "answer": "直面問題", "distractors": ["樂觀其成", "官方背書"], "why": "unflinching 指不退縮、不迴避難堪之處。"},
  {"slug": "eclectic", "form": "eclectic", "stem": "＿＿的潛在投資項目或許帶來機會，但光靠多樣不能保證成功。", "answer": "五花八門", "distractors": ["規模龐大", "政府主導"], "why": "eclectic 指多元混雜、兼收並蓄。"},
  {"slug": "elucidate", "form": "elucidate", "stem": "為了＿＿任何落差的成因，分析者需要區分可用信貸與實際支出。", "answer": "釐清", "distractors": ["掩飾", "彌補"], "why": "elucidate 是闡明。"},
  {"slug": "preponderance", "form": "preponderance", "stem": "即使＿＿證據顯示部分計畫成功……", "answer": "多數", "distractors": ["零星", "官方"], "why": "preponderance of evidence 是占優勢的證據。"},
  {"slug": "vindication", "form": "vindication", "stem": "也不必然等於每一項先前承諾都＿＿。", "answer": "得到證實", "distractors": ["遭到撤回", "被人遺忘"], "why": "vindication 是受質疑後被證明是對的。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-14', $j$[
  {"slug": "ingenuity", "form": "ingenuity", "stem": "一部動畫電影可以展現非凡的＿＿，卻沒有塑造出同樣有說服力的角色。", "answer": "巧思", "distractors": ["野心", "預算"], "why": "ingenuity 是巧妙的創意與解決問題的能力。"},
  {"slug": "purport", "form": "purports", "stem": "在《ChaO》中，一樁婚姻＿＿要拉近兩個族群，但人類主角也有職業上的盤算。", "answer": "號稱", "distractors": ["注定", "終於"], "why": "purport 是聲稱、表面上宣稱，後文暗示另有動機。"},
  {"slug": "dearth", "form": "dearth", "stem": "影評同時指出公主的角色刻畫＿＿深度。", "answer": "缺乏", "distractors": ["過度追求", "刻意隱藏"], "why": "a dearth of 是缺乏。"},
  {"slug": "delve", "form": "delve", "stem": "雖然最後一幕試圖＿＿她的動機，影評仍不買單。", "answer": "深入探究", "distractors": ["一筆帶過", "重新改寫"], "why": "delve into 是深入探究。"},
  {"slug": "meticulous", "form": "meticulous", "stem": "＿＿的視覺設計能彌補參差不齊的情感敘事嗎？", "answer": "精雕細琢", "distractors": ["華麗炫目", "大膽前衛"], "why": "meticulous 指極為細緻，不是指華麗。"},
  {"slug": "forthright", "form": "forthright", "stem": "＿＿的評價不必全盤否定整部電影。", "answer": "直率坦白", "distractors": ["嚴苛挑剔", "專業權威"], "why": "forthright 是坦白直接，不等於嚴苛。"},
  {"slug": "intermittent", "form": "intermittent", "stem": "同樣地，＿＿的有效笑點或許能維持觀眾的注意力。", "answer": "時有時無", "distractors": ["精心設計", "老套重複"], "why": "intermittent 指斷斷續續。"},
  {"slug": "rout", "form": "rout", "stem": "負評也不必然代表商業上的＿＿。", "answer": "慘敗", "distractors": ["轉機", "爭議"], "why": "rout 是潰敗。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-15', $j$[
  {"slug": "juggernaut", "form": "juggernaut", "stem": "這說明一股科技＿＿如何與相當大的財務不確定性並存。", "answer": "勢不可擋的浪潮", "distractors": ["曇花一現的熱潮", "各說各話的爭論"], "why": "juggernaut 是勢不可擋的龐大力量。"},
  {"slug": "retrenchment", "form": "retrenchment", "stem": "外界擔心輝達＿＿……", "answer": "緊縮支出", "distractors": ["人事動盪", "產能過剩"], "why": "retrenchment 是縮減支出或業務。"},
  {"slug": "shroud", "form": "shroud", "stem": "……讓小型基礎設施業者的前景＿＿。", "answer": "蒙上陰影", "distractors": ["一片看好", "更受矚目"], "why": "shroud 是裹屍布，動詞指籠罩、遮蔽。"},
  {"slug": "beholden", "form": "beholden", "stem": "高度＿＿單一供應商或投資人的公司……", "answer": "受制於", "distractors": ["領先", "排斥"], "why": "beholden to 指因受恩惠或資助而受人牽制。"},
  {"slug": "perilous", "form": "perilous", "stem": "在融資變貴時，這些公司可能陷入特別＿＿的處境。", "answer": "危險", "distractors": ["尷尬", "孤立"], "why": "perilous 是充滿風險、危險的。"},
  {"slug": "rumination", "form": "rumination", "stem": "然而，對市場波動長時間的＿＿，不能取代檢視契約承諾、借貸成本與實際需求。", "answer": "反覆思量", "distractors": ["公開爭論", "技術分析"], "why": "rumination 是反覆糾結地思索。"},
  {"slug": "anodyne", "form": "anodyne", "stem": "管理層一份＿＿的聲明或許能安撫人心，卻沒說明計畫資金從哪來。", "answer": "四平八穩", "distractors": ["措辭強硬", "數據密集"], "why": "anodyne 指平淡、刻意不得罪人。"},
  {"slug": "lucid", "form": "lucid", "stem": "相對地，對公司義務與可用資源＿＿的說明……", "answer": "清楚易懂", "distractors": ["簡短扼要", "樂觀正面"], "why": "lucid 指清晰明白。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-16', $j$[
  {"slug": "purport", "form": "purports", "stem": "一份＿＿釐清個人立場的聲明……", "answer": "聲稱要", "distractors": ["被迫", "拒絕"], "why": "purport 是聲稱、表面上要做某事。"},
  {"slug": "absolve", "form": "absolve", "stem": "……不必然能＿＿機構應盡的職責。", "answer": "免除", "distractors": ["強化", "釐清"], "why": "absolve A of B 是免除 A 的 B（責任）。"},
  {"slug": "delve", "form": "delve", "stem": "公民在追究責任前，可能需要＿＿決策背後的程序。", "answer": "深入了解", "distractors": ["迴避", "簡化"], "why": "delve into 是深入探究。"},
  {"slug": "loophole", "form": "loophole", "stem": "行政上的＿＿可以解釋問題如何發生，卻不能為依規定所做的每個行為辯護。", "answer": "漏洞", "distractors": ["慣例", "延誤"], "why": "loophole 是規則裡可鑽的空子。"},
  {"slug": "prudently", "form": "prudently", "stem": "因此官員應該＿＿行事，尤其在職權界定不清時。", "answer": "審慎", "distractors": ["果斷", "低調"], "why": "prudently 指謹慎而有遠見地。"},
  {"slug": "intermittent", "form": "Intermittent", "stem": "＿＿的公眾關注，可能讓制度改革難以持續。", "answer": "時有時無", "distractors": ["過度強烈", "分化對立"], "why": "intermittent 指斷斷續續。"},
  {"slug": "poignant", "form": "poignant", "stem": "一則＿＿的受害者故事能引起對議題的關注，但仍需證據才能確立責任。", "answer": "令人動容", "distractors": ["誇大不實", "片面偏頗"], "why": "poignant 指深刻感人、令人心酸。"},
  {"slug": "guise", "form": "guise", "stem": "＿＿改革＿＿推出的措施，仍應就其本身的優劣檢視。", "answer": "打著…的名義", "distractors": ["趕在…之前", "配合…的時程"], "why": "under the guise of 指以某名義作掩飾。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-17', $j$[
  {"slug": "foremost", "form": "foremost", "stem": "巴赫學院合唱團是古樂演奏領域＿＿的團體之一。", "answer": "最頂尖", "distractors": ["最早成立", "最具爭議"], "why": "foremost 指最傑出、居於首位。"},
  {"slug": "revere", "form": "revere", "stem": "團員們＿＿前幾個世紀的傳統，但尊重傳統不必排斥新的藝術選擇。", "answer": "崇敬", "distractors": ["研究", "改編"], "why": "revere 是深切敬重。"},
  {"slug": "eclectic", "form": "eclectic", "stem": "一個＿＿的音樂節，可以讓古樂詮釋與現代編曲並存。", "answer": "兼容並蓄", "distractors": ["歷史悠久", "規模盛大"], "why": "eclectic 指融合多種風格。"},
  {"slug": "ramification", "form": "ramifications", "stem": "其中的實際選擇也有超出音樂風格的＿＿。", "answer": "連帶影響", "distractors": ["歷史淵源", "反對聲浪"], "why": "ramifications 是衍生的後果。"},
  {"slug": "retrenchment", "form": "retrenchment", "stem": "在財務＿＿的時期……", "answer": "緊縮", "distractors": ["擴張", "改革"], "why": "retrenchment 是縮減開支。"},
  {"slug": "forgo", "form": "forgo", "stem": "機構可能＿＿昂貴的製作，同時維持小型音樂會的品質。", "answer": "放棄", "distractors": ["延後", "外包"], "why": "forgo 是捨棄、不做。"},
  {"slug": "lenient", "form": "lenient", "stem": "樂評不必因為演出使用古樂器就特別＿＿。", "answer": "寬容", "distractors": ["嚴格", "好奇"], "why": "lenient 指寬鬆、手下留情。"},
  {"slug": "anodyne", "form": "anodyne", "stem": "……也不該認為熟悉的曲目就會讓詮釋變得＿＿。", "answer": "平淡無奇", "distractors": ["難以理解", "過於大膽"], "why": "anodyne 指平淡、不刺激。"}
]$j$::jsonb);
select pg_temp.backfill('2026-12-18', $j$[
  {"slug": "pejorative", "form": "pejorative", "stem": "人們常用＿＿的說法談論獨處，彷彿安靜的週末就是社交失敗的證據。", "answer": "帶有貶義", "distractors": ["帶有同情", "帶有戒心"], "why": "pejorative 指貶低的、帶貶義的。"},
  {"slug": "trepidation", "form": "trepidation", "stem": "即將退休的人，對失去熟悉的生活規律可能感到＿＿。", "answer": "忐忑", "distractors": ["不捨", "茫然"], "why": "trepidation 是對即將發生之事的憂懼。"},
  {"slug": "euphoria", "form": "euphoria", "stem": "重獲自由帶來的＿＿……", "answer": "狂喜", "distractors": ["不安", "新鮮感"], "why": "euphoria 是強烈的愉悅。"},
  {"slug": "ennui", "form": "ennui", "stem": "……空蕩午後帶來的＿＿，都無法說明長期的幸福感。", "answer": "倦怠無聊", "distractors": ["孤單", "寧靜"], "why": "ennui 是缺乏刺激的百無聊賴，不是孤單。"},
  {"slug": "perilous", "form": "perilous", "stem": "替所有人規定同一個理想社交量是＿＿的。", "answer": "危險", "distractors": ["不切實際", "多餘"], "why": "perilous 是危險的；作者擔心的是可能造成傷害。"},
  {"slug": "guise", "form": "guise", "stem": "＿＿讚揚獨立＿＿而忽視真實的痛苦，可能讓人得不到支持。", "answer": "假借…之名", "distractors": ["出於…的善意", "順著…的風氣"], "why": "under the guise of 是以某名義作掩飾。"},
  {"slug": "deleterious", "form": "deleterious", "stem": "研究顯示，獨處本質上並不＿＿。", "answer": "有害", "distractors": ["可取", "反常"], "why": "deleterious 是有害的。"},
  {"slug": "poignant", "form": "poignant", "stem": "一部＿＿、關於孤立的電影，或許能照亮某個人的經驗。", "answer": "觸動人心", "distractors": ["冷靜寫實", "備受爭議"], "why": "poignant 指深刻動人、令人心酸。"}
]$j$::jsonb);
