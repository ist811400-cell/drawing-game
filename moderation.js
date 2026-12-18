'use strict';
/*
 * 진실게임 표현 검사
 * 1단계: 단어 목록 검사 (항상 켜짐, 인터넷 필요 없음)
 *   - 띄어쓰기·숫자·특수문자를 끼워 넣어도(예: 시1발, 뽀 뽀) 걸러집니다.
 * 2단계: AI 검사 (선택) - ANTHROPIC_API_KEY 환경 변수가 있을 때만 질문·답변을 Claude에게 한 번 더 물어봅니다.
 *
 * 단어를 더 막고 싶으면 아래 목록에 추가하세요. (선생님 화면의 "추가 금지어"로도 방마다 추가할 수 있어요)
 */

// 욕설·비속어 → 메시지 차단 + 경고
const PROFANITY = [
  '시발', '씨발', '씨바', '시바', '씨빨', '시빨', '쓰발', '쉬발', '슈발', '씹', '십새', '십세', '싯팔', '씨팔', '시팔',
  'ㅅㅂ', 'ㅆㅂ', 'ㅅㅃ', 'ㅆㅃ', 'ㅄ', 'ㅂㅅ', 'ㅈㄴ', 'ㅈㄹ', 'ㅁㅊ', 'ㄲㅈ', 'ㅗ', 'ㅅㄲ',
  '병신', '븅신', '빙신', '병쉰', '좆', '존나', '졸라', '존니', '개새', '새끼', '쌔끼', '새기', '섀끼',
  '미친놈', '미친년', '미친새', '미친', '지랄', '닥쳐', '꺼져', '엿먹', '느금', '니애미', '니엄마',
  '니미', '애미', '애비', '에미', '염병', '썅', '쌍년', '쌍놈', '년아', '놈아', '걸레', '등신',
  'fuck', 'fck', 'shit', 'bitch', 'asshole', 'bastard', 'dick', 'pussy', 'nigger', 'nigga', 'cunt', 'retard',
];

// 비하·혐오·외모 공격 → 메시지 차단 + 경고
const INSULT = [
  '찐따', '한남', '한녀', '틀딱', '급식충', '맘충', '장애인같', '애자', '못생', '뚱뚱', '돼지같', '냄새나', '왕따시',
];

// 선정적 표현
//   SEXUAL_SEVERE: 질문에 쓰면 바로 강제 퇴장 (채팅·답변이면 차단 + 경고)
//   SEXUAL: 차단 + 경고
const SEXUAL_SEVERE = ['뽀뽀', '키스', '입맞', '섹스', '야동', '성관계', '자위', '알몸', '나체', 'ㅅㅅ', 'sex', 'kiss', 'porn'];
const SEXUAL = ['섹시', '야한', '팬티', '속옷', '가슴크', '가슴사이즈', '몸매', '꼬추', '고추크', '모텔', '스킨십', '성기'];

// 폭력적 표현
//   VIOLENT_SEVERE: 질문에 쓰면 바로 강제 퇴장 (채팅·답변이면 차단 + 경고)
//   VIOLENT: 차단 + 경고 ("친구랑 싸우고 화해한 적 있어?" 같은 평범한 질문은 막지 않도록 '싸우고'는 넣지 않음)
const VIOLENT_SEVERE = [
  '야차', '맞짱', '현피', '누가이길', '누가이겨', '누가더세', '패고', '패면', '팰거', '두들겨',
  '죽이', '죽여', '죽일', '칼로', '찔러', '칼빵', '목졸', '자살', '자해', '총으로',
];
const VIOLENT = ['싸우면', '싸움하면', '때리', '때려', '때릴', '폭행', '학폭', '괴롭히', '괴롭혀', '뒤져', '뒤질', '디져'];

const CATEGORY_LABEL = {
  profanity: '욕설·비속어',
  insult: '비하 표현',
  sexual: '선정적 표현',
  violent: '폭력적 표현',
  privacy: '개인정보',
  custom: '금지어',
};

function normalizeWord(w) {
  return [...String(w).toLowerCase()].filter((c) => /\p{L}/u.test(c)).join('');
}
const norm = (list) => list.map(normalizeWord).filter(Boolean);
// [분류, 단어 목록, 질문이면 바로 퇴장?]
const LISTS = [
  ['profanity', norm(PROFANITY), false],
  ['insult', norm(INSULT), false],
  ['sexual', norm(SEXUAL_SEVERE), true],
  ['sexual', norm(SEXUAL), false],
  ['violent', norm(VIOLENT_SEVERE), true],
  ['violent', norm(VIOLENT), false],
];

function letters(text) {
  const chars = [...String(text)];
  const normChars = [];
  const map = [];
  chars.forEach((c, i) => {
    if (/\p{L}/u.test(c)) {
      normChars.push(c.toLowerCase());
      map.push(i);
    }
  });
  return { chars, normChars, map };
}

function findAll(normChars, word) {
  const w = [...word];
  const hits = [];
  outer: for (let i = 0; i <= normChars.length - w.length; i++) {
    for (let j = 0; j < w.length; j++) if (normChars[i + j] !== w[j]) continue outer;
    hits.push(i);
  }
  return hits;
}

/**
 * 문장을 검사해서 걸린 분류를 돌려줍니다.
 * @returns {{ categories: string[], severe: boolean, masked: string }}
 *   severe: 질문이었다면 바로 강제 퇴장할 만큼 심한 표현인지
 */
function scan(text, extraWords = []) {
  const { chars, normChars, map } = letters(text);
  const mask = new Array(chars.length).fill(false);
  const found = new Set();
  let severe = false;
  const lists = [...LISTS, ['custom', norm(extraWords), false]];
  for (const [cat, words, isSevere] of lists) {
    for (const w of words) {
      const hits = findAll(normChars, w);
      if (!hits.length) continue;
      found.add(cat);
      if (isSevere) severe = true;
      const len = [...w].length;
      // 사이에 끼워 넣은 숫자·띄어쓰기까지 함께 가림 (시1발 → ###)
      for (const h of hits) for (let k = map[h]; k <= map[h + len - 1]; k++) mask[k] = true;
    }
  }
  const raw = String(text);
  // 19금처럼 숫자가 섞인 표현
  if (/1\s*9\s*금|18\s*금|19\s*\+/.test(raw)) {
    found.add('sexual');
    severe = true;
  }
  // 전화번호 (비밀 보장을 위해 막음)
  const PHONE = /01[016789][\s.\-]?\d{3,4}[\s.\-]?\d{4}/g;
  if (PHONE.test(raw)) found.add('privacy');
  // 걸린 글자는 # 으로 가림 (예: 시발 → ##)
  let masked = chars.map((c, i) => (mask[i] ? '#' : c)).join('');
  masked = masked.replace(PHONE, (m) => m.replace(/\d/g, '#'));
  if (/1\s*9\s*금|18\s*금|19\s*\+/.test(masked)) masked = masked.replace(/1\s*9\s*금|18\s*금|19\s*\+/g, (m) => '#'.repeat(m.length));
  return { categories: [...found], severe, masked };
}

function label(cats) {
  return cats.map((c) => CATEGORY_LABEL[c] || c).join(', ');
}

// ───────────────────────── AI 검사 (선택) ─────────────────────────
const API_KEY = process.env.ANTHROPIC_API_KEY || '';
const AI_MODEL = process.env.AI_MODEL || 'claude-haiku-5-5';
const aiAvailable = () => !!API_KEY;

const AI_SYSTEM = `너는 중·고등학교 교실에서 하는 "진실게임"의 안전 검사관이다.
학생이 쓴 문장 하나를 보고 아래 중 하나로만 판정한다.
- ok: 문제 없음. 연애·짝사랑·좋아하는 사람·부끄러운 경험·학교생활 같은 평범한 진실게임 질문과 답은 ok다.
- sexual: 선정적이거나 성적인 내용 (뽀뽀·스킨십·신체 부위·성적 상상 등을 묻거나 말함)
- violent: 폭력적인 내용 (특정 사람끼리 싸움·누가 이기는지·때리기·괴롭힘·자해 등)
- insult: 특정 사람을 깎아내리거나 외모·가정·성적 등을 공격하거나 망신 주려는 내용
- profanity: 욕설이나 비속어 (초성·변형 포함)
- privacy: 전화번호·주소·비밀번호 같은 개인정보를 묻거나 밝힘
반드시 JSON 한 줄만 출력한다: {"verdict":"ok|sexual|violent|insult|profanity|privacy","reason":"20자 이내 한국어 이유"}`;

/**
 * @param {string} text
 * @param {'question'|'answer'} kind
 * @returns {Promise<{verdict:string, reason:string}|null>} 실패하면 null (단어 검사 결과만 사용)
 */
async function aiCheck(text, kind) {
  if (!API_KEY) return null;
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'content-type': 'application/json', 'x-api-key': API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: AI_MODEL,
        max_tokens: 80,
        system: AI_SYSTEM,
        messages: [{ role: 'user', content: `종류: ${kind === 'question' ? '질문' : '답변'}\n문장: """${String(text).slice(0, 300)}"""` }],
      }),
    });
    if (!res.ok) {
      console.log(`  [AI 검사] 응답 오류 ${res.status}`);
      return null;
    }
    const j = await res.json();
    const out = (j.content || []).map((c) => c.text || '').join('');
    const m = out.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const v = JSON.parse(m[0]);
    if (!['ok', 'sexual', 'violent', 'insult', 'profanity', 'privacy'].includes(v.verdict)) return null;
    return { verdict: v.verdict, reason: String(v.reason || '').slice(0, 40) };
  } catch (e) {
    if (e.name !== 'AbortError') console.log(`  [AI 검사] 실패: ${e.message}`);
    return null;
  } finally {
    clearTimeout(to);
  }
}

module.exports = { scan, label, aiCheck, aiAvailable, CATEGORY_LABEL };
