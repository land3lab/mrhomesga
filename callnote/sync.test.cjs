// 앱 화면과 백그라운드 자동정리 화면이 같은 저장소를 쓸 때 서로의 저장을 덮어쓰지 않는지 검증
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const html = fs.readFileSync(__dirname + "/index.html", "utf8");
const src = html.slice(html.indexOf("const LS_RECORDS ="), html.indexOf("/* ══════════════ 상담 카드 필드 정의"));

function makeStore() {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); } };
}
// 같은 저장소를 보는 독립된 화면(페이지) 하나를 만든다
function openScreen(store) {
  const ctx = vm.createContext({ localStorage: store });
  vm.runInContext(src + "\n;globalThis.api = { get records() { return records; }, set records(v) { records = v; }, settings, saveRecords, saveSettings, syncFromStorage };", ctx);
  return ctx.api;
}
const ids = s => s.records.map(r => r.id).sort().join(",");

{ // 1) 백그라운드가 만든 카드가, 예전 목록을 든 앱 화면의 저장으로 지워지지 않는다
  const store = makeStore();
  store.setItem("callnote_records", JSON.stringify([{ id: "a", fields: { name: "기존" } }]));
  const app = openScreen(store), bg = openScreen(store);
  bg.records.push({ id: "auto1", fields: { name: "자동정리" } }); bg.saveRecords(bg.records);
  app.records.push({ id: "m1", fields: { name: "직접저장" } }); app.saveRecords(app.records);
  assert.equal(ids(app), "a,auto1,m1");
  assert.equal(JSON.parse(store.getItem("callnote_records")).length, 3);
  // 2) 반대 방향: 오래 떠 있던 백그라운드가 앱 화면의 수정·삭제를 되돌리지 않는다
  app.records.find(r => r.id === "a").fields.name = "수정됨"; app.saveRecords(app.records);
  app.records = app.records.filter(r => r.id !== "m1"); app.saveRecords(app.records);
  bg.records.push({ id: "auto2", fields: {} }); bg.saveRecords(bg.records);
  assert.equal(ids(bg), "a,auto1,auto2");
  assert.equal(bg.records.find(r => r.id === "a").fields.name, "수정됨");
  // 3) 앱 화면이 동기화하면 새 카드가 보인다
  assert.equal(app.syncFromStorage(), true);
  assert.equal(ids(app), "a,auto1,auto2");
  assert.equal(app.syncFromStorage(), false);
}
{ // 4) 설정: 앱에서 자동변환·API 키를 바꿔도 백그라운드 저장이 되돌리지 않고, 백그라운드도 새 설정을 본다
  const store = makeStore();
  store.setItem("callnote_settings", JSON.stringify({ conversionMode: "select", apiKey: "" }));
  const app = openScreen(store), bg = openScreen(store);
  app.settings.conversionMode = "auto"; app.settings.apiKey = "K"; app.saveSettings(app.settings);
  bg.settings.workingModel = "gemini-flash-latest"; bg.saveSettings(bg.settings);
  const saved = JSON.parse(store.getItem("callnote_settings"));
  assert.deepEqual(saved, { conversionMode: "auto", apiKey: "K", workingModel: "gemini-flash-latest" });
  assert.equal(bg.settings.conversionMode, "auto");
  // 5) 항목 삭제도 전달된다
  bg.settings.lastConversionError = { at: 1 }; bg.saveSettings(bg.settings);
  app.syncFromStorage(); assert.ok(app.settings.lastConversionError);
  delete bg.settings.lastConversionError; bg.saveSettings(bg.settings);
  app.syncFromStorage(); assert.equal("lastConversionError" in app.settings, false);
}
console.log("sync tests passed");
