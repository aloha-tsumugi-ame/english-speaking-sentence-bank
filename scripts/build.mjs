#!/usr/bin/env node
// Builds English_Speaking_Sentence_Bank.html from data/sentence-bank.json
// (original sentences), data/expressions.json (target expressions) and
// data/exercises.json (generated application exercises, kept apart from the originals) and
// data/conversation-uses.json (expressions used in real conversations, found in Full Feedback).
//
//   node scripts/build.mjs                  validate, build, verify, report counts
//   node scripts/build.mjs --check          validate and compare only (no write)
//   node scripts/build.mjs --allow-changes  permit edits/removals of existing entries
//                                           (only when the user explicitly asks for it)

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_PATH = join(root, "data", "sentence-bank.json");
const EXPRESSIONS_PATH = join(root, "data", "expressions.json");
const EXERCISES_PATH = join(root, "data", "exercises.json");
const CONVERSATION_PATH = join(root, "data", "conversation-uses.json");
const TEMPLATE_PATH = join(root, "template", "sentence-bank.template.html");
const OUTPUT_PATH = join(root, "English_Speaking_Sentence_Bank.html");

const args = new Set(process.argv.slice(2));
const CHECK_ONLY = args.has("--check");
const ALLOW_CHANGES = args.has("--allow-changes");

const errors = [];
const warnings = [];
const fail = message => errors.push(message);

// ---------- load ----------
let bank;
try {
  bank = JSON.parse(readFileSync(DATA_PATH, "utf8"));
} catch (error) {
  console.error(`✗ ${relative(root, DATA_PATH)} を読み込めません: ${error.message}`);
  process.exit(1);
}
const template = readFileSync(TEMPLATE_PATH, "utf8");

// ---------- validate data ----------
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const JAPANESE_RE = /[぀-ヿ㐀-鿿ｦ-ﾟ]/;

if (!Array.isArray(bank)) fail("ルートは配列である必要があります");
else {
  let previousDate = "";
  bank.forEach((day, dayIndex) => {
    const where = `sessions[${dayIndex}]`;
    if (!day || typeof day !== "object") return fail(`${where}: オブジェクトではありません`);
    const extraKeys = Object.keys(day).filter(key => !["date", "topics"].includes(key));
    if (extraKeys.length) fail(`${where}: 不明なキー ${extraKeys.join(", ")}`);
    const { date, topics } = day;
    if (typeof date !== "string" || !DATE_RE.test(date) || Number.isNaN(Date.parse(date + "T00:00:00Z")) ||
        new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date) {
      fail(`${where}: 日付が不正です (${JSON.stringify(date)})`);
    } else {
      if (date === previousDate) fail(`${date}: 同じ日付のセッションが重複しています（既存の日付へ統合してください）`);
      else if (date < previousDate) fail(`${date}: 日付が昇順ではありません（${previousDate} の後にあります）`);
      previousDate = date;
    }
    if (!Array.isArray(topics) || topics.length === 0) return fail(`${date ?? where}: topics が空です`);

    const titles = new Set();
    topics.forEach((topic, topicIndex) => {
      const tWhere = `${date} / topic ${topicIndex + 1}`;
      if (!topic || typeof topic !== "object") return fail(`${tWhere}: オブジェクトではありません`);
      const extraTopicKeys = Object.keys(topic).filter(key => !["title", "sentences"].includes(key));
      if (extraTopicKeys.length) fail(`${tWhere}: 不明なキー ${extraTopicKeys.join(", ")}`);
      const { title, sentences } = topic;
      if (typeof title !== "string" || !title.trim()) fail(`${tWhere}: トピック名が空です`);
      else if (titles.has(title)) warnings.push(`${date}: 同名トピック「${title}」が複数あります`);
      titles.add(title);
      if (!Array.isArray(sentences) || sentences.length === 0) return fail(`${tWhere}: sentences が空です`);

      const texts = new Set();
      const numbers = new Set();
      sentences.forEach((entry, sentenceIndex) => {
        const sWhere = `${date} / ${title} / #${sentenceIndex + 1}`;
        if (!Array.isArray(entry) || (entry.length !== 2 && entry.length !== 3)) {
          return fail(`${sWhere}: [番号, "英文"] または [番号, "英文", "日本語訳"] の形式ではありません`);
        }
        const [number, text, translation] = entry;
        if (entry.length === 3) {
          if (typeof translation !== "string" || !translation.trim()) fail(`${sWhere}: 日本語訳が空です（訳がない場合は要素ごと省略してください）`);
          else if (translation !== translation.trim()) warnings.push(`${sWhere}: 日本語訳の前後に空白があります`);
        }
        if (!Number.isInteger(number) || number < 1) fail(`${sWhere}: 番号が不正です (${JSON.stringify(number)})`);
        else if (numbers.has(number)) fail(`${sWhere}: 番号 ${number} が同一トピック内で重複しています`);
        numbers.add(number);
        if (typeof text !== "string" || !text.trim()) return fail(`${sWhere}: 英文が空です`);
        if (text !== text.trim()) warnings.push(`${sWhere}: 前後に空白があります`);
        if (JAPANESE_RE.test(text)) fail(`${sWhere}: 日本語が含まれています（英文のみ登録できます）: ${text}`);
        if (texts.has(text)) fail(`${sWhere}: 同一日・同一トピック内で完全重複しています: ${text}`);
        texts.add(text);
      });
    });
  });
}

if (errors.length) {
  console.error("✗ data/sentence-bank.json の検証に失敗しました:");
  errors.forEach(message => console.error("  - " + message));
  process.exit(1);
}

// ---------- validate expressions & exercises ----------
// Sentence IDs are positional: `${date}-${topicIndex+1}-${sentenceIndex+1}` (same as the learning records).
const sentenceText = new Map();
bank.forEach(day => day.topics.forEach((topic, topicIndex) => topic.sentences.forEach(([, text], sentenceIndex) =>
  sentenceText.set(`${day.date}-${topicIndex + 1}-${sentenceIndex + 1}`, text))));
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const readOptionalJSON = (path, fallback) => {
  if (!existsSync(path)) return fallback;
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch (error) { console.error(`✗ ${relative(root, path)} を読み込めません: ${error.message}`); process.exit(1); }
};
const expressionData = readOptionalJSON(EXPRESSIONS_PATH, { expressions: {}, sentences: {} });
const exercises = readOptionalJSON(EXERCISES_PATH, []);
const conversationUses = readOptionalJSON(CONVERSATION_PATH, []);
const isText = value => typeof value === "string" && value.trim() === value && value.length > 0;

if (!expressionData || typeof expressionData !== "object" || Array.isArray(expressionData)) fail("expressions.json: ルートはオブジェクトである必要があります");
else {
  const extra = Object.keys(expressionData).filter(key => !["expressions", "sentences"].includes(key));
  if (extra.length) fail(`expressions.json: 不明なキー ${extra.join(", ")}`);
  const { expressions = {}, sentences = {} } = expressionData;
  for (const [id, exp] of Object.entries(expressions)) {
    if (!SLUG_RE.test(id)) fail(`expressions.json: 表現IDが不正です (${id})`);
    if (!exp || !isText(exp.expression) || !isText(exp.meaning)) fail(`expressions.json: ${id} の expression / meaning が空です`);
    else if (Object.keys(exp).some(key => !["expression", "meaning"].includes(key))) fail(`expressions.json: ${id} に不明なキーがあります`);
    else if (JAPANESE_RE.test(exp.expression)) fail(`expressions.json: ${id} の expression に日本語が含まれています`);
  }
  const used = new Set();
  for (const [sentenceId, links] of Object.entries(sentences)) {
    const text = sentenceText.get(sentenceId);
    if (text === undefined) { fail(`expressions.json: 存在しない英文IDです (${sentenceId})`); continue; }
    if (!Array.isArray(links) || !links.length) { fail(`expressions.json: ${sentenceId} の表現が空です`); continue; }
    const seen = new Set();
    for (const link of links) {
      if (!Array.isArray(link) || link.length !== 2) { fail(`expressions.json: ${sentenceId} は ["表現ID", "英文中の該当箇所"] の配列にしてください`); continue; }
      const [expressionId, span] = link;
      if (!expressions[expressionId]) fail(`expressions.json: ${sentenceId} が未定義の表現 ${expressionId} を参照しています`);
      if (seen.has(expressionId)) fail(`expressions.json: ${sentenceId} で表現 ${expressionId} が重複しています`);
      if (!isText(span) || !text.includes(span)) fail(`expressions.json: ${sentenceId} の該当箇所が英文に含まれていません: ${JSON.stringify(span)} / ${text}`);
      seen.add(expressionId);
      used.add(expressionId);
    }
  }
  const unused = Object.keys(expressions).filter(id => !used.has(id));
  if (unused.length) warnings.push(`expressions.json: どの英文にも使われていない表現が ${unused.length} 件あります: ${unused.slice(0, 5).join(", ")}${unused.length > 5 ? " ..." : ""}`);
}

if (!Array.isArray(exercises)) fail("exercises.json: ルートは配列である必要があります");
else {
  const ids = new Set();
  const EXERCISE_KEYS = ["id", "expressionId", "sourceSentenceId", "type", "genre", "prompt", "answer", "span", "createdBy", "createdAt"];
  exercises.forEach((exercise, index) => {
    const where = `exercises.json[${index}]`;
    if (!exercise || typeof exercise !== "object") return fail(`${where}: オブジェクトではありません`);
    const extra = Object.keys(exercise).filter(key => !EXERCISE_KEYS.includes(key));
    if (extra.length) fail(`${where}: 不明なキー ${extra.join(", ")}`);
    if (!isText(exercise.id) || ids.has(exercise.id)) fail(`${where}: id が空か重複しています`);
    ids.add(exercise.id);
    if (!expressionData.expressions?.[exercise.expressionId]) fail(`${where}: 未定義の表現 ${exercise.expressionId}`);
    if (exercise.sourceSentenceId !== undefined && !sentenceText.has(exercise.sourceSentenceId)) fail(`${where}: 存在しない元の英文 ${exercise.sourceSentenceId}`);
    if (!["translation", "situation"].includes(exercise.type)) fail(`${where}: type は translation か situation です`);
    if (!isText(exercise.prompt)) fail(`${where}: prompt が空です`);
    if (!isText(exercise.answer) || JAPANESE_RE.test(exercise.answer)) fail(`${where}: answer は英文のみです`);
    else if (!isText(exercise.span) || !exercise.answer.includes(exercise.span)) fail(`${where}: span が answer に含まれていません: ${JSON.stringify(exercise.span)}`);
    if (!["claude-code", "codex"].includes(exercise.createdBy)) fail(`${where}: createdBy は claude-code か codex です`);
    if (!DATE_RE.test(exercise.createdAt || "")) fail(`${where}: createdAt が不正です`);
  });
}

if (!Array.isArray(conversationUses)) fail("conversation-uses.json: ルートは配列である必要があります");
else {
  const seen = new Set();
  const USE_KEYS = ["date", "expressionId", "status", "quote", "note", "source"];
  conversationUses.forEach((use, index) => {
    const where = `conversation-uses.json[${index}]`;
    if (!use || typeof use !== "object") return fail(`${where}: オブジェクトではありません`);
    const extra = Object.keys(use).filter(key => !USE_KEYS.includes(key));
    if (extra.length) fail(`${where}: 不明なキー ${extra.join(", ")}`);
    if (!DATE_RE.test(use.date || "")) fail(`${where}: date が不正です`);
    if (!expressionData.expressions?.[use.expressionId]) fail(`${where}: 未定義の表現 ${use.expressionId}`);
    if (!["used", "attempted"].includes(use.status)) fail(`${where}: status は used か attempted です`);
    if (!isText(use.quote)) fail(`${where}: quote（実際の発言）が空です`);
    if (use.note !== undefined && !isText(use.note)) fail(`${where}: note が空です`);
    if (!isText(use.source) || !existsSync(join(root, use.source))) fail(`${where}: source のファイルがありません (${use.source})`);
    const key = `${use.date}|${use.expressionId}`;
    if (seen.has(key)) fail(`${where}: 同じ日付・表現の記録が重複しています`);
    seen.add(key);
  });
}

if (errors.length) {
  console.error("✗ 表現・応用問題データの検証に失敗しました:");
  errors.forEach(message => console.error("  - " + message));
  process.exit(1);
}

// ---------- helpers ----------
function extractBank(html) {
  const start = html.indexOf("const bank = ");
  const end = html.indexOf("\n  const state =", start);
  if (start < 0 || end < 0) throw new Error("bank データが見つかりません");
  const literal = html.slice(start + "const bank = ".length, end).trim().replace(/;$/, "");
  // JSON round-trip drops the vm realm's prototypes so deepEqual compares plain data.
  return JSON.parse(JSON.stringify(vm.runInNewContext(`(${literal})`)));
}

// expressionData / exerciseData / conversationData are embedded as one-line JSON literals.
function extractLine(html, name) {
  const marker = `const ${name} = `;
  const start = html.indexOf(marker);
  if (start < 0) throw new Error(`${name} が見つかりません`);
  const end = html.indexOf("\n", start);
  const literal = html.slice(start + marker.length, end).trim().replace(/;$/, "");
  return JSON.parse(JSON.stringify(vm.runInNewContext(`(${literal})`)));
}

function countsOf(data) {
  return {
    sessions: data.length,
    topics: data.reduce((sum, day) => sum + day.topics.length, 0),
    sentences: data.reduce((sum, day) => sum + day.topics.reduce((s, topic) => s + topic.sentences.length, 0), 0),
  };
}

// ---------- guard: existing entries must be preserved ----------
// Checked-state IDs in localStorage are `${date}-${topicIndex+1}-${sentenceIndex+1}`,
// so existing topics/sentences must keep their position within a date.
let before = null;
if (existsSync(OUTPUT_PATH)) {
  let previous;
  try {
    previous = extractBank(readFileSync(OUTPUT_PATH, "utf8"));
  } catch (error) {
    console.error(`✗ 既存HTMLからデータを読み取れません: ${error.message}`);
    process.exit(1);
  }
  before = countsOf(previous);
  const nextByDate = new Map(bank.map(day => [day.date, day]));
  const changes = [];
  for (const day of previous) {
    const next = nextByDate.get(day.date);
    if (!next) { changes.push(`${day.date}: セッションが消えています`); continue; }
    day.topics.forEach((topic, topicIndex) => {
      const nextTopic = next.topics[topicIndex];
      if (!nextTopic) return changes.push(`${day.date} / topic ${topicIndex + 1}「${topic.title}」が消えています`);
      if (nextTopic.title !== topic.title) changes.push(`${day.date} / topic ${topicIndex + 1}: 「${topic.title}」→「${nextTopic.title}」`);
      topic.sentences.forEach(([number, text, translation], sentenceIndex) => {
        const entry = nextTopic.sentences[sentenceIndex];
        if (!entry) return changes.push(`${day.date} / ${topic.title} / ${number}. が消えています: ${text}`);
        if (entry[0] !== number || entry[1] !== text) {
          changes.push(`${day.date} / ${topic.title} / ${number}. が変更されています:\n      旧: ${number}. ${text}\n      新: ${entry[0]}. ${entry[1]}`);
        }
        // A translation may be added to an entry that had none, but an existing one must not change.
        if (translation !== undefined && entry[2] !== translation) {
          changes.push(`${day.date} / ${topic.title} / ${number}. の日本語訳が変更されています:\n      旧: ${translation}\n      新: ${entry[2] ?? "（削除）"}`);
        }
      });
    });
  }
  if (changes.length && !ALLOW_CHANGES) {
    console.error("✗ 既存データの削除・変更・並び替えが検出されました（既存エントリは変更できません）:");
    changes.forEach(message => console.error("  - " + message));
    console.error("  新しいトピックは各日付の末尾、新しい英文は各トピックの末尾に追加してください。");
    console.error("  ユーザーが明示的に修正を依頼した場合のみ --allow-changes を付けて再実行してください。");
    process.exit(1);
  }
  if (changes.length) {
    warnings.push(`--allow-changes により既存データの変更 ${changes.length} 件を許可しました`);
    changes.forEach(message => warnings.push("  " + message));
  }
}

// ---------- render ----------
const after = countsOf(bank);
const latestDate = bank.at(-1).date;
const updatedLabel = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "long", timeZone: "UTC" })
  .format(new Date(latestDate + "T00:00:00Z"));

// Indent to match the surrounding <script> and escape sequences that could end the script block.
const dataLiteral = JSON.stringify(bank, null, 2)
  .replace(/</g, "\\u003c")
  .replace(/[\u2028\u2029]/g, char => "\\u" + char.charCodeAt(0).toString(16))
  .split("\n").join("\n  ");

const scriptSafe = value => value.replace(/</g, "\\u003c").replace(/[\u2028\u2029]/g, char => "\\u" + char.charCodeAt(0).toString(16));
const expressionLiteral = scriptSafe(JSON.stringify(expressionData));
const exerciseLiteral = scriptSafe(JSON.stringify(exercises));
const conversationLiteral = scriptSafe(JSON.stringify(conversationUses));

for (const placeholder of ["__SENTENCE_BANK_DATA__", "__UPDATED_LABEL__", "__EXPRESSION_DATA__", "__EXERCISE_DATA__", "__CONVERSATION_DATA__"]) {
  if (template.split(placeholder).length !== 2) {
    console.error(`✗ テンプレートにプレースホルダー ${placeholder} がちょうど1つ必要です`);
    process.exit(1);
  }
}
const html = template
  .replace("__SENTENCE_BANK_DATA__", () => dataLiteral)
  .replace("__UPDATED_LABEL__", () => updatedLabel)
  .replace("__EXPRESSION_DATA__", () => expressionLiteral)
  .replace("__EXERCISE_DATA__", () => exerciseLiteral)
  .replace("__CONVERSATION_DATA__", () => conversationLiteral);

// ---------- verify generated HTML ----------
const generated = extractBank(html);
assert.deepEqual(generated, bank, "生成HTMLのデータが JSON と一致しません");
const generatedCounts = countsOf(generated);
assert.deepEqual(generatedCounts, after, "生成HTMLの件数が JSON と一致しません");
assert.deepEqual(extractLine(html, "expressionData"), JSON.parse(JSON.stringify(expressionData)), "生成HTMLの表現データが expressions.json と一致しません");
assert.deepEqual(extractLine(html, "exerciseData"), JSON.parse(JSON.stringify(exercises)), "生成HTMLの応用問題が exercises.json と一致しません");
assert.deepEqual(extractLine(html, "conversationData"), JSON.parse(JSON.stringify(conversationUses)), "生成HTMLの会話での使用記録が conversation-uses.json と一致しません");
if (/__[A-Z_]+__/.test(html)) throw new Error("未置換のプレースホルダーが残っています");

const requiredFeatures = {
  "英文検索": 'id="search"',
  "日付絞り込み": 'id="filters"',
  "ランダム表示": 'id="randomBtn"',
  "印刷・PDF": "window.print()",
  "読み上げ": "SpeechSynthesisUtterance",
  "自然な英語音声の優先": "naturalEnglishVoice",
  "習得レベル表示": "data-level",
  "ダッシュボード": 'id="dashboard"',
  "瞬間英作文（Daily Review）": 'id="practiceBtn"',
  "4段階評価": 'data-grade',
  "ヒント": 'data-p="hint"',
  "別の表現で言えた": 'id="pAlt"',
  "復習間隔": "srsIntervals",
  "Lv.3 への昇格条件": "dayFirstAnswers",
  "当日の再学習（10分後）": "RELEARN_MS",
  "学習履歴の保存": "store.log.push",
  "旧記録のバックアップと移行": "V1_BACKUP_KEY",
  "英文の詳細": 'id="detail"',
  "会話で使えた": "data-used",
  "お気に入り": "data-fav",
  "苦手表現": "weakExpressions",
  "分析": 'id="analytics"',
  "ターゲット表現": "expressionData",
  "応用英作文": "exerciseData",
  "応用成功による Lv.4": "appSuccesses",
  "会話での使用の照合": "conversationData",
  "記録の書き出し・読み込み": 'id="exportBtn"',
  "LocalStorage保存": "localStorage.setItem",
  "絞り込み（レベル・お気に入りなど）": 'id="levelFilter"',
  "件数表示": 'id="stats"',
  "日本語訳の表示切替": 'id="showJa"',
  "英文を隠す（日本語訳だけ表示）": 'id="hideEn"',
  "学習カレンダー": 'id="calendar"',
  "連続記録": "streakInfo",
};
const missing = Object.entries(requiredFeatures).filter(([, marker]) => !html.includes(marker)).map(([name]) => name);
if (missing.length) {
  console.error(`✗ 生成HTMLに必要な機能が見つかりません: ${missing.join(", ")}`);
  process.exit(1);
}
if (/<(script|link)[^>]+(src|href)=["']https?:/i.test(html)) {
  console.error("✗ 生成HTMLが外部リソースを参照しています（自己完結型である必要があります）");
  process.exit(1);
}

// ---------- write & report ----------
if (!CHECK_ONLY) writeFileSync(OUTPUT_PATH, html);

const diff = (key) => {
  if (!before) return `${after[key]}`;
  const delta = after[key] - before[key];
  return `${before[key]} → ${after[key]} (${delta >= 0 ? "+" : ""}${delta})`;
};
warnings.forEach(message => console.warn("⚠ " + message));
console.log(CHECK_ONLY ? "✓ 検証OK（--check: HTMLは書き込んでいません）" : `✓ ${relative(root, OUTPUT_PATH)} を生成しました`);
console.log(`  セッション: ${diff("sessions")}`);
console.log(`  トピック:   ${diff("topics")}`);
console.log(`  英文:       ${diff("sentences")}`);
console.log(`  JSON と HTML の文数一致: ${generatedCounts.sentences} = ${after.sentences}`);
const taggedSentences = Object.keys(expressionData.sentences || {}).length;
console.log(`  ターゲット表現: ${Object.keys(expressionData.expressions || {}).length}種類（${taggedSentences}/${after.sentences}文に付与）`);
if (taggedSentences < after.sentences) console.log(`  ⚠ ターゲット表現が未登録の英文: ${after.sentences - taggedSentences}文`);
const exercisedExpressions = new Set(exercises.map(exercise => exercise.expressionId)).size;
console.log(`  応用問題: ${exercises.length}問（${exercisedExpressions}/${Object.keys(expressionData.expressions || {}).length}表現）`);
console.log(`  会話での使用記録: ${conversationUses.length}件（使えた ${conversationUses.filter(use => use.status === "used").length}件）`);
