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

test('job match lists evidence-backed and to-confirm requirements with three AI calls and no score', () => {
  const f = setup();
  const prompt = f.send('職缺對照');
  assert.match(prompt[0].text, /貼上職缺內容/); assert.equal(prompt[0].quickReply.items[0].action.data, 'job:cancel');
  assert(draft(f));
  const before = ai(f.state.calls).length, writes = f.state.documentWrites;
  const messages = f.send(posting);
  assert.equal(ai(f.state.calls).length - before, 3, 'extract + batch embedding + assessment');
  assert.match(messages[0].text, /1 項有履歷依據、3 項待確認/);
  assert.match(messages[0].text, /履歷沒寫到，不代表本人不具備/);
  const card = messages[1], raw = JSON.stringify(card);
  assert.equal(card.type, 'flex'); assert.equal(card.contents.type, 'carousel'); assert.equal(card.contents.contents.length, 4);
  assert.match(raw, /依據：工作經歷/);
  assert.match(raw, /已略過 2 項與職務無關的條件/, 'model-skipped plus program-filtered age requirement');
  assert(!raw.includes('25 歲'), 'age requirement is never compared');
  assert(!raw.includes('十萬人'), 'fabricated quote is not shown');
  assert(!/不具備 Java|分數|%|匹配度|相似度/.test(raw));
  assert.match(raw, /建議問：請分享與「英文溝通能力佳」相關的經驗或作品/);
  assert.match(raw, /建議問：是否有 Java 專案經驗/);
  const footer = card.contents.contents.at(-1).footer.contents.map(b => b.action.data);
  assert.deepEqual(footer, ['invite:start', 'job:start', 'nav:home']);
  assert.equal(draft(f), null, 'draft ends after a completed analysis');
  assert.equal(f.state.documentWrites, writes, 'job postings never enter the unanswered-question section');
  const stored = JSON.stringify([[...f.state.properties.entries()], [...f.state.files.values()].map(file => file.content), f.state.text]);
  assert(!stored.includes('青禾科技'), 'posting text is not persisted');
  assert(!JSON.stringify([...f.state.cache.keys()]).includes('hr-1'), 'cache keys never contain the raw userId');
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
  assert.equal(ai(f.state.calls).length, after); assert.equal(messages[1].type, 'flex');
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
  assert(home.contents.contents[2].footer.contents.some(b => b.action.data === 'job:start'));
  assert.match(f.gas.helpText_(), /職缺對照/); assert.match(f.gas.privacyText_(), /職缺對照/);
  assert.equal(f.gas.jobMatchIntent_('職缺對照'), true); assert.equal(f.gas.jobMatchIntent_('這份履歷符合產品經理職缺嗎？'), false);
  const bundled = createGas({ sourceMode: 'bundle' });
  assert.equal(typeof bundled.gas.handleJobMatch_, 'function'); assert.equal(bundled.gas.appVersion_(), '3.0.0');
});
