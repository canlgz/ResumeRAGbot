import test from 'node:test';
import assert from 'node:assert/strict';
import { createGas, event, unitVector } from './harness.mjs';

const resume = '[[PUBLIC]]\n## 個人介紹\n姓名：陳測試，AI 自動化工程師。\n## 工作經歷\n使用 Python 撰寫資料清理與報表自動化腳本，將每週報表時間縮短 60%。\n## 專案作品\n以 Google Apps Script 串接 LINE Messaging API 建立履歷問答機器人。\n[[/PUBLIC]]';
const posting = '青禾科技誠徵 AI 自動化工程師。工作內容：維護內部報表自動化流程。必要條件：熟悉 Python 自動化、具 LINE Bot 開發經驗、熟悉 Java；年齡 25 歲以下。加分條件：英文溝通能力佳。';
const candidate = value => ({ body: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(value) }] } }] } });
const isExtract = call => Boolean(call.body?.generationConfig?.responseSchema?.properties?.requirements);
const isAssess = call => Boolean(call.body?.generationConfig?.responseSchema?.properties?.results);
const ai = calls => calls.filter(c => c.url.includes('generativelanguage'));

function setup(overrides = {}) {
  const f = createGas({ text: resume });
  f.state.response = call => {
    if (call.url.endsWith(':batchEmbedContents')) return { body: { embeddings: call.body.requests.map(() => ({ values: unitVector() })) } };
    if (call.url.endsWith(':embedContent')) return { body: { embedding: { values: unitVector() } } };
    if (isExtract(call)) return overrides.extract ? overrides.extract(call) : candidate({ title: 'AI 自動化工程師', skippedUnrelated: 1, requirements: [
      { text: '熟悉 Python 自動化', kind: 'must' }, { text: '具 LINE Bot 開發經驗', kind: 'must' },
      { text: '熟悉 Java', kind: 'must' }, { text: '年齡 25 歲以下', kind: 'must' }, { text: '英文溝通能力佳', kind: 'plus' }] });
    if (isAssess(call)) {
      const payload = JSON.parse(call.body.contents[0].parts[0].text);
      const python = payload.evidence.find(e => e.text.includes('Python'));
      const id = text => payload.requirements.find(r => r.text.includes(text)).id;
      return overrides.assess ? overrides.assess(call, payload) : candidate({ results: [
        { requirementId: id('Python'), status: 'supported', explanation: '曾用 Python 自動化每週報表。', interviewQuestion: '自動化腳本如何維護？',
          evidence: [{ id: python.id, quote: '使用 Python 撰寫資料清理與報表自動化腳本' }] },
        // 引用不存在於履歷：程式必須降級為待確認。
        { requirementId: id('LINE'), status: 'supported', explanation: '曾開發大型 LINE 客服系統。', interviewQuestion: '',
          evidence: [{ id: python.id, quote: '開發大型 LINE 客服系統並服務十萬人' }] },
        // 否定判斷不得呈現給人資。
        { requirementId: id('Java'), status: 'to_confirm', explanation: '求職者不具備 Java 能力。', interviewQuestion: '是否有 Java 專案經驗？', evidence: [] }
        // 英文項目刻意缺漏：程式補上待確認與預設問題。
      ] });
    }
    if (call.url.endsWith(':generateContent')) return candidate({ grounded: false, answer: '目前公開履歷未提供這項資訊', evidence: [], dialogueIntent: 'neutral' });
    return { body: {} };
  };
  f.gas.syncKnowledgeBase();
  let n = 0;
  const send = (text, { post = false, id, user = 'hr-1' } = {}) => {
    const e = event(text, id || 'job-' + (++n)); e.source.userId = user;
    if (post) { e.type = 'postback'; e.postback = { data: text }; }
    f.gas.handleEvent_(e, f.gas.config_());
    return f.state.calls.filter(c => c.url.endsWith('/message/reply')).at(-1).body.messages;
  };
  return { ...f, send };
}
const draft = (f, user = 'hr-1') => f.gas.jobMatchDraft_(f.gas.jobMatchKey_(user));

test('job match shows a checklist, unmentioned items with questions, verified quotes, and no score', () => {
  const f = setup();
  const prompt = f.send('職缺對照');
  assert.match(prompt[0].text, /^📋 把職缺貼給我吧！/); assert(Array.from(prompt[0].text).length < 120, 'short prompt for HR'); assert.equal(prompt[0].quickReply.items[0].action.data, 'job:cancel');
  assert(draft(f));
  const before = ai(f.state.calls).length;
  const messages = f.send(posting);
  assert.equal(ai(f.state.calls).length - before, 3, 'extract + batch embedding + assessment');
  assert.equal(messages.length, 1, 'one carousel, no duplicated summary text');
  assert(!messages.some(m => m.type === 'sticker'), 'posting words such as interview never add a contact sticker');
  const card = messages[0], raw = JSON.stringify(card), [overview, pending, written] = card.contents.contents;
  assert.equal(card.type, 'flex'); assert.equal(card.contents.contents.length, 3);
  assert.match(JSON.stringify(overview), /職缺對照・1 \/ 3/);
  assert.match(JSON.stringify(overview), /我的履歷寫過 1 項，另外 3 項想當面跟你聊/);
  assert.match(JSON.stringify(overview), /寫過 1.*想當面聊 3/);
  for (const item of ['熟悉 Python 自動化', '具 LINE Bot 開發經驗', '熟悉 Java', '英文溝通能力佳（加分）']) assert(JSON.stringify(overview).includes(item), item);
  assert.match(JSON.stringify(overview), /以上是我自己履歷寫的內容，不是第三方驗證/);
  assert.match(JSON.stringify(overview), /有 2 項與職務無關的條件/, 'model-skipped plus program-filtered age requirement');
  assert.match(JSON.stringify(overview), /沒寫到的 3 項我已經記下來/);
  const buttons = JSON.stringify(overview.footer);
  for (const data of ['invite:start', 'job:start']) assert(buttons.includes(data), data);
  const copy = JSON.stringify(overview.footer).match(/"type":"clipboard","label":"📋 複製摘要","clipboardText":"([^"]+)"/);
  assert(copy, 'copy-summary clipboard button');
  const summary = JSON.parse('"' + copy[1] + '"');
  assert.match(summary, /^【職缺對照】AI 自動化工程師\n履歷寫過（1）：熟悉 Python 自動化\n想當面補充（3）：具 LINE Bot 開發經驗、熟悉 Java、英文溝通能力佳\n建議面談問題：\n• /);
  assert.match(summary, /非第三方驗證）$/); assert(summary.length <= 1000);
  for (const b of card.contents.contents) assert(JSON.stringify(b.body).split('"type":"separator"').length - 1 <= 4, 'at most 3 items per card');
  assert.match(JSON.stringify(pending), /這些我想當面補充・2 \/ 3/);
  assert.match(JSON.stringify(pending), /你可以問我：.*請分享與「英文溝通能力佳」相關的經驗或作品/);
  assert.match(JSON.stringify(pending), /是否有 Java 專案經驗/);
  assert.match(JSON.stringify(written), /我履歷寫過的・3 \/ 3/);
  assert.match(JSON.stringify(written), /「使用 Python 撰寫資料清理與報表自動化腳本」/, 'verified resume quote, not an AI paraphrase');
  assert.match(JSON.stringify(written), /出處：工作經歷/);
  assert(!raw.includes('25 歲'), 'age requirement is never compared');
  assert(!raw.includes('十萬人'), 'fabricated quote is not shown');
  assert(!/不具備 Java|分數|%|匹配度|相似度|契合/.test(raw));
  assert.equal(draft(f), null, 'draft ends after a completed analysis');
  assert(!JSON.stringify([...f.state.cache.keys()]).includes('hr-1'), 'cache keys never contain the raw userId');
});

test('only unmentioned requirement names go to the owner feedback table, counted across postings', () => {
  const f = setup(); f.send('職缺對照'); f.send(posting);
  assert.match(f.state.text, /職缺條件：熟悉 Java/); assert.match(f.state.text, /職缺條件：具 LINE Bot 開發經驗/);
  assert(!f.state.text.includes('職缺條件：熟悉 Python'), 'requirements the resume mentions are not recorded');
  for (const secret of ['青禾科技', '年齡', '你可以問我', '是否有 Java 專案經驗']) assert(!f.state.text.includes(secret), secret);
  const stored = JSON.stringify([[...f.state.properties.entries()], [...f.state.files.values()].map(file => file.content)]);
  assert(!stored.includes('青禾科技'), 'posting text is not persisted anywhere else');
  assert.equal(f.gas.readPublicSource_(f.gas.config_()).chunks.some(c => c.text.includes('職缺條件')), false, 'feedback never becomes RAG evidence');
  f.send('職缺對照'); f.send(posting);
  assert.match(f.state.text, /職缺條件：熟悉 Java[\s\S]*?次數：2/);
});

test('a feedback write failure never blocks the job match result', () => {
  const f = setup(); f.state.documentWriteError = true; f.send('職缺對照');
  const raw = JSON.stringify(f.send(posting));
  assert.match(raw, /想當面聊 3/); assert(!raw.includes('我已經記下來'));
});

test('ask-this buttons show the question and are answered by v2 Q&A', () => {
  const f = setup(); f.send('職缺對照'); const card = f.send(posting)[0], written = card.contents.contents[2];
  const action = JSON.stringify(written).match(/"action":\{"type":"postback","label":"💬 問我這項","data":"(ask:[^"]+)","displayText":"([^"]+)"\}/);
  assert(action, 'ask postback'); assert.equal(action[1], 'ask:熟悉 Python 自動化');
  assert.equal(action[2], '請介紹你在「熟悉 Python 自動化」方面的經驗。', 'the chat still shows what was asked');
  const before = f.state.calls.filter(c => c.url.endsWith(':generateContent')).length;
  const reply = f.send(action[1], { post: true });
  const after = f.state.calls.filter(c => c.url.endsWith(':generateContent'));
  assert.equal(after.length - before, 1, 'one normal RAG answer, not a new job match');
  assert(!after.slice(before).some(c => isExtract(c) || isAssess(c)));
  assert.equal(JSON.parse(after.at(-1).body.contents[0].parts[0].text).question, '請介紹你在「熟悉 Python 自動化」方面的經驗。');
  assert(!reply.some(m => /手上有職缺嗎/.test(m.text || '')), 'no job-match hint on ask-this answers');
  assert(!f.state.text.includes('ask:'), 'feedback never records the raw postback data');
});

test('evidence from portfolio images attaches the v2 work card; job match results never add a sticker', () => {
  const f = setup({ assess: (call, payload) => candidate({ results: payload.requirements.map(r => ({ requirementId: r.id, status: 'supported',
    explanation: '履歷有寫。', interviewQuestion: '', evidence: [{ id: payload.evidence[0].id, quote: payload.evidence[0].text.slice(0, 20) }] })) }) });
  const rank = f.gas.rankChunks_, seen = [];
  f.gas.rankChunks_ = (...args) => rank(...args).map(hit => ({ ...hit, imageKey: 'k'.repeat(64) }));
  f.gas.portfolioEntries_ = (index, source, cfg, keys) => { seen.push(keys); return [{ imageKey: keys[0] }]; };
  f.gas.portfolioMessage_ = entries => entries.length ? { type: 'flex', altText: '作品卡測試', contents: {} } : null;
  f.send('職缺對照'); const messages = f.send(posting);
  assert.equal(messages[1].altText, '作品卡測試'); assert.equal(JSON.stringify(seen[0]), JSON.stringify(['k'.repeat(64)]));
  assert.equal(messages.filter(m => m.type === 'sticker').length, 0);
  assert.match(JSON.stringify(messages[0]), /我的履歷都有寫到/);
});

test('cancel, home and invitation exit job mode without AI calls; next text is a normal question', () => {
  for (const exit of ['取消', 'job:cancel', '首頁', '留下邀約']) {
    const f = setup(); f.send('職缺對照'); const before = ai(f.state.calls).length;
    f.send(exit, { post: exit === 'job:cancel' });
    assert.equal(draft(f), null, exit);
    assert.equal(ai(f.state.calls).length, before, exit);
  }
  const f = setup(); f.send('職缺對照'); f.send('取消'); f.send(posting);
  assert(!f.state.calls.some(isExtract), 'after cancel, text is not treated as a job posting');
});

test('too short or too long postings are rejected locally and keep the draft', () => {
  const f = setup(); f.send('職缺對照'); const before = ai(f.state.calls).length;
  assert.match(f.send('徵工程師')[0].text, /內容有點短/);
  assert.match(f.send('條'.repeat(3001))[0].text, /超過 3000 字/);
  assert.equal(ai(f.state.calls).length, before); assert(draft(f));
});

test('an evicted draft never sends the posting to AI or the unanswered-question section', () => {
  const f = setup(); f.send('職缺對照'); f.state.cache.clear();
  const before = ai(f.state.calls).length, writes = f.state.documentWrites;
  assert.match(f.send(posting)[0].text, /已逾時/);
  assert.equal(ai(f.state.calls).length, before); assert.equal(f.state.documentWrites, writes);
});

test('starting job match ends an unfinished invitation draft, and the result can start a new invitation', () => {
  const f = setup(); f.send('invite:start', { post: true });
  assert(f.gas.invitationDraft_(f.gas.invitationKey_('hr-1', f.gas.config_())));
  f.send('職缺對照');
  assert.equal(f.gas.invitationDraft_(f.gas.invitationKey_('hr-1', f.gas.config_())), null);
  f.send(posting); assert.match(f.send('invite:start', { post: true })[0].text, /留下邀約 1 \/ 4/);
});

test('visitors are isolated: another user posting text is not treated as a job posting', () => {
  const f = setup(); f.send('職缺對照');
  f.send(posting, { user: 'hr-2' });
  assert(!f.state.calls.some(isExtract)); assert(draft(f), 'first visitor draft untouched');
});

test('a LINE reply failure replays the finished result without repeating AI calls', () => {
  const f = setup(); f.send('職缺對照');
  const original = f.state.response; let fail = true;
  f.state.response = call => call.url.endsWith('/message/reply') && fail ? { status: 500, body: {} } : original(call);
  assert.throws(() => f.send(posting, { id: 'retry-job' }), /LINE_HTTP_500/);
  const after = ai(f.state.calls).length; fail = false;
  const messages = f.send(posting, { id: 'retry-job' });
  assert.equal(ai(f.state.calls).length, after); assert.equal(messages[0].type, 'flex');
});

test('Gemini errors keep the draft so the visitor can retry; no requirements gives a clear message', () => {
  const f = setup({ extract: () => ({ status: 429, body: {} }) }); f.send('職缺對照');
  assert.match(f.send(posting)[0].text, /HTTP 429[\s\S]*仍在進行中/); assert(draft(f));
  const g = setup({ extract: () => candidate({ title: '', skippedUnrelated: 0, requirements: [{ text: '限女性', kind: 'must' }] }) });
  g.send('職缺對照'); assert.match(g.send(posting)[0].text, /沒有整理出可對照的工作條件（已略過 1 項/);
  assert(!g.state.calls.some(isAssess));
});

test('homepage and help expose the entry; bundled single file contains the feature', () => {
  const f = setup(); const home = f.send('首頁')[0];
  assert(home.contents.contents[0].footer.contents.some(b => b.action.data === 'job:start'), 'entry on the first home card');
  assert.match(f.gas.helpText_(), /職缺對照/); assert.match(f.gas.privacyText_(), /職缺對照/);
  assert.equal(f.gas.jobMatchIntent_('職缺對照'), true); assert.equal(f.gas.jobMatchIntent_('這份履歷符合產品經理職缺嗎？'), false);
  const bundled = createGas({ sourceMode: 'bundle' });
  assert.equal(typeof bundled.gas.handleJobMatch_, 'function'); assert.equal(bundled.gas.appVersion_(), '3.0.0');
});

const watchAssess = (call, payload) => {
  const keys = { Python: 'Python', LINE: 'LINE Bot', Java: 'Java', 英文: '英文' };
  return candidate({ results: payload.requirements.map(r => {
    const key = Object.entries(keys).find(([k]) => r.text.includes(k))?.[1];
    const hit = key && payload.evidence.find(e => e.text.includes(key));
    return hit ? { requirementId: r.id, status: 'supported', explanation: '履歷有寫。', interviewQuestion: '',
      evidence: [{ id: hit.id, quote: hit.text.slice(hit.text.indexOf(key), hit.text.indexOf(key) + 12) }] }
      : { requirementId: r.id, status: 'to_confirm', explanation: '履歷裡沒有寫到這項。', interviewQuestion: '有相關經驗嗎？', evidence: [] };
  }) });
};
const pushes = f => f.state.calls.filter(c => c.url.endsWith('/message/push'));
const watches = f => f.gas.loadPortfolioStore_(f.gas.config_()).jobWatches || {};
const watchButton = card => JSON.stringify(card.contents.contents[1]).match(/job:watch:([a-f0-9]{16})/)?.[0];

test('HR opts in to follow-ups; after the owner adds a skill and syncs, one combined push arrives and only open items remain', () => {
  const f = setup({ assess: watchAssess }); f.send('職缺對照');
  const card = f.send(posting)[0], data = watchButton(card);
  assert(data, 'pending card offers 補充後通知我');
  assert.match(JSON.stringify(card.contents.contents[1]), /按下才會保存你的 LINE 識別碼，補充後通知你，通知完成或 30 天後刪除/);
  assert.equal(Object.keys(watches(f)).length, 0, 'nothing stored before the HR presses the button');
  const reply = f.send(data, { post: true })[0].text;
  assert.match(reply, /^好的！等我把這 3 項補進履歷，就會在這裡通知你 🔔\n• 具 LINE Bot 開發經驗\n• 熟悉 Java\n• 英文溝通能力佳\n\n（30 天內有效/); assert.match(reply, /輸入「取消通知」可隨時取消）$/);
  const [stored] = Object.values(watches(f));
  assert.equal(stored.userId, 'hr-1'); assert.deepEqual([...stored.requirements], ['具 LINE Bot 開發經驗', '熟悉 Java', '英文溝通能力佳']);
  assert(!JSON.stringify(watches(f)).includes('青禾科技'), 'posting text is never stored');
  assert.equal(f.send(data, { post: true })[0].text, reply, 'pressing again is idempotent');
  assert.equal(Object.keys(watches(f)).length, 1);
  f.state.text = f.state.text.replace('[[/PUBLIC]]', '## 後端開發\n熟悉 Java Spring Boot 後端開發與單元測試。\n[[/PUBLIC]]');
  const result = f.gas.syncKnowledgeBase();
  assert.equal(result.jobFollowups.notified, 1);
  const [push] = pushes(f);
  assert.equal(push.body.to, 'hr-1'); assert.match(push.headers['X-Line-Retry-Key'], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(push.body.messages.length, 1); assert.equal(push.body.messages[0].type, 'flex', 'one card counts as one push');
  const text = JSON.stringify(push.body.messages[0]);
  assert.match(text, /你之前用職缺對照問過「AI 自動化工程師」/); assert.match(text, /✓ 熟悉 Java/); assert.match(text, /「Java Spring」/); assert.match(text, /出處：後端開發/);
  assert.match(text, /還在整理中：具 LINE Bot 開發經驗、英文溝通能力佳/); assert.match(text, /歡迎面談時直接確認/);
  assert.match(text, /"data":"ask:熟悉 Java"/); assert.match(text, /nav:contact/);
  assert.deepEqual([...Object.values(watches(f))[0].requirements], ['具 LINE Bot 開發經驗', '英文溝通能力佳']);
  f.gas.syncKnowledgeBase(); assert.equal(pushes(f).length, 1, 'nothing new, no extra push');
});

test('a failed push keeps the watch for the next sync; fully answered watches delete the stored LINE id', () => {
  const f = setup({ assess: watchAssess }); f.send('職缺對照'); f.send(f.send(posting) && watchButton(f.state.calls.filter(c => c.url.endsWith('/message/reply')).at(-1).body.messages[0]), { post: true });
  const original = f.state.response;
  f.state.response = call => call.url.endsWith('/message/push') ? { status: 500, body: {} } : original(call);
  f.state.text = f.state.text.replace('[[/PUBLIC]]', '## 補充\n具 LINE Bot 開發經驗；熟悉 Java 後端；英文溝通能力佳，可撰寫技術文件。\n[[/PUBLIC]]');
  assert.equal(f.gas.syncKnowledgeBase().jobFollowups.notified, 0);
  assert.equal(Object.values(watches(f))[0].requirements.length, 3);
  f.state.response = original;
  assert.equal(f.gas.notifyJobMatchFollowups().notified, 1);
  assert.equal(Object.keys(watches(f)).length, 0, 'all answered: record and LINE id removed');
});

test('cancel removes stored ids; stale or foreign offers are rejected; expired watches are pruned', () => {
  const f = setup({ assess: watchAssess }); f.send('職缺對照'); const data = watchButton(f.send(posting)[0]);
  assert.match(f.send(data, { post: true, user: 'hr-2' })[0].text, /已過期/, 'another visitor cannot use this offer');
  assert.match(f.send('job:watch:' + '0'.repeat(16), { post: true })[0].text, /已過期/);
  f.send(data, { post: true }); assert.equal(Object.keys(watches(f)).length, 1);
  assert.match(f.send('取消通知')[0].text, /已取消 1 份/); assert.equal(Object.keys(watches(f)).length, 0);
  f.send('職缺對照'); f.send(watchButton(f.send(posting)[0]), { post: true });
  f.gas.updatePortfolioStore_(f.gas.config_(), s => { Object.values(s.jobWatches).forEach(w => { w.expiresAt = Date.now() - 1; }); });
  assert.equal(f.gas.notifyJobMatchFollowups().waiting, 0); assert.equal(Object.keys(watches(f)).length, 0); assert.equal(pushes(f).length, 0);
});

test('job-fit questions in normal Q&A get a hint about job match; ask-this questions do not', () => {
  const f = setup();
  const hinted = f.send('這份履歷有哪些符合產品經理職缺的條件？');
  assert.match(hinted.at(-1).text, /手上有職缺嗎？輸入「職缺對照」/);
  assert(!f.send('關於「熟悉 Java」，可以具體說說你做過什麼、成果如何嗎？').some(m => /手上有職缺嗎/.test(m.text || '')));
  assert(!f.send('你會 Python 嗎？').some(m => /手上有職缺嗎/.test(m.text || '')));
});

test('temporary Gemini 503s are retried automatically; persistent failures still keep the draft', () => {
  let failures = 2;
  const f = setup({ extract: call => failures-- > 0 ? { status: 503, body: {} } : candidate({ title: 'AI 自動化工程師', skippedUnrelated: 0,
    requirements: [{ text: '熟悉 Python 自動化', kind: 'must' }] }), assess: watchAssess });
  f.send('職缺對照');
  const messages = f.send(posting);
  assert.equal(messages[0].type, 'flex', 'two 503s then success: result delivered without asking the visitor to repaste');
  assert.equal(f.state.calls.filter(isExtract).length, 3);
  const g = setup({ extract: () => ({ status: 503, body: {} }) }); g.send('職缺對照');
  assert.match(g.send(posting)[0].text, /HTTP 503[\s\S]*仍在進行中/); assert.equal(g.state.calls.filter(isExtract).length, 3); assert(draft(g));
});
