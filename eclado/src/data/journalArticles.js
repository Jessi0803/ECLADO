import { journalProducts, SKINCARE_GUIDE_ARTICLES } from './skincareGuideArticles.js';

export const JOURNAL_DISCLAIMER = '本文為一般保養知識分享，實際使用方式請依個人膚況及產品說明調整；如有持續性皮膚不適，建議尋求專業醫療評估。';

export const JOURNAL_ARTICLES = [
  {
    slug:'double-cleansing-guide',
    category:'清潔筆記',
    title:'卸妝後還要洗臉嗎？3 種情境判斷要不要二次清潔',
    excerpt:'卸妝後有殘留，可以再用溫和潔面產品。若已沖洗乾淨、肌膚也舒服，可依卸妝產品說明和當天的上妝情況決定。',
    seoDescription:'用了卸妝油或卸妝膏，還要用洗面乳嗎？用淡妝、防水彩妝、洗後乾澀 3 種情境判斷，並掌握卸妝後的乳化與沖洗。',
    img:'/assets/images/journal-04.png',
    sections:[
      { heading:'3 種情境快速判斷', paragraphs:[
        '先按照卸妝品的說明完成卸妝和沖洗，再看有沒有彩妝殘留，以及洗後的膚感。',
      ], table:{
        kind:'guide',
        caption:'卸妝後是否需要再洗臉',
        columns:['卸妝情境','下一步怎麼做'],
        rows:[
          ['淡妝、沖洗後無殘留','若卸妝品可完整沖洗，洗後肌膚也舒服，可省略第二次清潔。'],
          ['防水彩妝、卸妝後仍有殘留','完成卸妝品指示的乳化和沖洗後，若仍有殘留，可搭配溫和潔面產品。'],
          ['洗後容易乾澀或緊繃','先減少搓揉與重複清洗，再依實際殘留情況調整。'],
        ],
      }},
      { heading:'什麼情況比較適合二次清潔？', paragraphs:[
        '如果當天使用較完整的底妝、防水型彩妝或防曬，第一步卸妝後仍有明顯油膜感、彩妝殘留感，或本身皮脂分泌較旺盛，可以視情況再使用溫和潔面產品。',
        '第二次清潔不需要再用大量產品或長時間搓揉，重點是把第一步沒有完全帶走的殘留與多餘油脂處理乾淨。',
      ]},
      { heading:'什麼情況可以避免過度清潔？', paragraphs:[
        '對乾燥、敏弱或洗臉後很容易緊繃的人，如果使用的卸妝產品本身設計為可完整沖洗，而且當天只有淡妝或一般防曬，就不一定需要為了「一定要洗兩次」而增加清潔強度。',
        '是否需要第二步，可以觀察沖洗後是否仍有明顯殘留，以及後續肌膚是否容易緊繃，而不是只依照固定規則。',
      ]},
      { heading:'卸妝油、卸妝膏的重點在乳化與沖洗', paragraphs:[
        '油類或膏狀卸妝產品常被誤以為一定需要強力洗面乳才能洗乾淨。實際上，正確使用方式與充分乳化、沖洗同樣重要。',
        '如果產品需要乳化，應依產品說明操作；沖洗完成後再判斷膚感。若仍覺得有不舒服的厚重殘留，再搭配溫和潔面即可。',
      ]},
      { heading:'洗得太乾淨，也可能是問題', paragraphs:[
        '洗完臉後立刻感到明顯乾澀、緊繃，甚至每天都想趕快厚敷保養品，不一定代表肌膚缺更多保養，有時也值得重新檢查清潔程序是否太強。',
        '卸妝與洗臉都只是完整保養的一部分。找到「能把髒污帶走，但洗後仍然舒適」的程度，比堅持一定單洗或一定雙重清潔更實際。',
      ]},
      { heading:'依清潔步驟選商品', paragraphs:[
        '依當天的彩妝和沖洗後的膚感，選擇需要的清潔步驟。',
      ], recommendations:{
        products:[
          { slug:'perfect-cleansing-smoothie-balm', label:'完美潔面卸妝膏', note:'用於卸妝步驟。乳化沖洗後，依膚感決定是否再潔面。' },
          { slug:'enhancer-mild-cleanser', label:'溫和增效潔面乳', note:'適合日常潔面，也可在卸妝後有殘留時接續使用。' },
        ],
        category:{ href:'/shop/category/cleansing', label:'看全部清潔卸妝商品' },
      }},
    ],
  },
  {
    slug:'ampoule-mask-routine',
    category:'安瓶應用',
    title:'安瓶怎麼用？安瓶、精華與面膜的保養順序',
    excerpt:'清潔與調理後，可以先選安瓶或精華，再用乳霜完成保濕。想加面膜時，先看產品說明和當天膚況。',
    seoDescription:'安瓶在清潔與調理後、乳霜前使用。了解安瓶與精華能否一起擦、面膜放在哪一步，以及膚況不穩時如何簡化流程。',
    img:'/assets/images/journal-05.png',
    sections:[
      { heading:'安瓶在保養的哪一步？', paragraphs:[
        '日常順序可以從「清潔 → 調理 → 安瓶或精華 → 乳霜」開始。安瓶與精華的使用步驟常相近，依當天需求先選一款，並按照產品標示的用量與頻率使用。',
        '若同一天想用面膜，先看面膜是否需要沖洗、是否有指定的前後步驟。膚況不穩時，可從保濕或舒緩選一個需求，方便觀察使用後的感受。',
      ]},
      { heading:'01｜先確認今天是否真的需要兩種都用', paragraphs:[
        '如果只是輕微缺水，一瓶保濕安瓶加乳霜可能已經足夠；如果希望利用面膜增加短時間的保濕與包覆感，也可以只使用面膜，再完成後續鎖水。',
        '安瓶加面膜並不是必須綁在一起的固定組合。尤其膚況不穩時，程序越簡單，越容易觀察使用後的反應。',
      ]},
      { heading:'02｜要一起使用，功能盡量不要太複雜', paragraphs:[
        '若安瓶與面膜都要使用，可以優先選擇訴求相近、配方相對單純的保濕或舒緩方向，而不是同一天同時安排去角質、高機能精華、面膜與多種活性產品。',
        '例如保濕型安瓶搭配保濕面膜，通常比一次混合多種不同機能更容易建立清楚的護理目的。',
      ]},
      { heading:'03｜順序依產品設計，不要只記一套公式', paragraphs:[
        '常見程序會是清潔與調理後，先使用質地較清爽的安瓶，再依面膜類型進行敷膜，最後以乳霜完成保濕。但有些面膜本身有特定使用方式，因此仍應優先遵循品牌產品說明。',
        '真正值得記住的是「清爽在前、包覆在後」與「依產品設計使用」，而不是所有面膜都硬套同一個步驟。',
      ]},
      { heading:'04｜頻率比單次用量更容易被忽略', paragraphs:[
        '即使單次使用沒有不適，如果每天輪流使用不同安瓶、天天敷面膜，又同時加入酸類或其他機能保養，累積下來仍可能讓程序過於複雜。',
        '可以替集中護理安排固定頻率，其餘時間維持基礎保濕。讓肌膚有規律的日常節奏，也讓自己更容易知道哪些產品真正適合。',
      ]},
      { heading:'膚況不穩時的簡化版本', paragraphs:[
        '可以從「溫和清潔 → 保濕／舒緩安瓶或面膜擇一 → 乳霜」開始。使用後若膚況穩定，再視需求逐步加入其他產品。',
        '如果肌膚持續有明顯刺痛、紅腫、搔癢或脫屑，應暫停自行增加機能型保養，並依實際狀況尋求專業醫療評估。',
      ]},
      { heading:'ECLADO 專業保養觀點', callout:true, paragraphs:[
        '院線集中護理的重點不是單看產品數量，而是每個步驟都有目的。居家使用安瓶與面膜時，也可以延續相同思路：先評估今天的膚況，再決定是否需要集中護理，最後用適合的保濕產品完成程序。',
      ]},
      { heading:'依需求挑選安瓶與精華', paragraphs:[
        '想簡化保養時，可以先依當天的膚感選一款。',
      ], recommendations:{
        products:[
          { slug:'azulene-cure-solution-ampoule', label:'洋甘菊舒緩安瓶', note:'想做舒緩保養時，可依產品說明加入日常流程。' },
          { slug:'cell-phyto-anti-wrinkle-serum', label:'記憶多肽精華', note:'清爽的日常保濕精華，可放在調理後、乳霜前。' },
        ],
        category:{ href:'/shop/category/ampoule-serum', label:'看全部安瓶精華商品' },
      }},
    ],
    relatedProducts: journalProducts([
      ['respiration-ampoule', '含益生菌發酵濾液，可作為舒緩保養的安瓶選擇。'],
      ['alphabiome-brightening-mask', '保濕型片狀面膜，可依膚況安排使用。'],
      ['moisture-supplement-cream', '清爽的凝膠質地，可作為保養流程的保濕收尾。'],
    ]),
  },
  ...SKINCARE_GUIDE_ARTICLES,
];

export function getJournalArticle(slug) {
  return JOURNAL_ARTICLES.find(article => article.slug === String(slug || '').toLowerCase()) || null;
}

const journalShareImageDetails = { width: 1200, height: 630, type: 'image/jpeg' };

export function journalShareImage(article) {
  return {
    image: `/assets/images/journal/share/${article.slug}.jpg`,
    imageDetails: journalShareImageDetails,
  };
}
