// 실행: node yatong/logic.test.cjs
const assert = require("node:assert/strict");
const YT = require("./logic.js");
const base = require("./products.json").items;

const cat = YT.effectiveCatalog(base, { over: {}, custom: [] });
const find = name => cat.find(p => p.name === name);

// ── 가격표 ──
assert.ok(cat.length >= 40, "제품 목록이 비정상적으로 적음");
assert.ok(cat.every(p => p.id && p.name && p.price > 0), "ID·이름·가격이 빠진 제품이 있음");
assert.equal(new Set(cat.map(p => p.id)).size, cat.length, "제품 ID 중복");
const will = find("헬리코박터 프로젝트 윌");
assert.ok(will, "윌이 목록에 없음");

// 내가 고친 가격·추가한 제품이 반영된다
const cat2 = YT.effectiveCatalog(base, { over: { [will.id]: 1500 }, custom: [{ id: "c1", name: "사은품 장바구니", price: 0 }] });
assert.equal(cat2.find(p => p.id === will.id).price, 1500);
assert.equal(cat2.find(p => p.id === will.id).edited, true);
assert.ok(cat2.find(p => p.id === "c1").custom);

// ── 제품 매칭 ──
assert.equal(YT.matchProduct(cat, { id: will.id }).name, "헬리코박터 프로젝트 윌");
assert.equal(YT.matchProduct(cat, { id: "없는ID", name: "헬리코박터 프로젝트 윌" }).id, will.id);
assert.equal(YT.matchProduct(cat, { name: "헬리코박터프로젝트윌" }).id, will.id); // 띄어쓰기 무시
// 줄여 말한 이름은 가장 기본인 낱개 제품으로 "추정"한다 (가격은 채우고 확인 표시)
const g = (name) => YT.resolveProduct(cat, { name });
assert.equal(g("윌").product.name, "헬리코박터 프로젝트 윌");
assert.equal(g("윌").guess, true);
assert.equal(g("헬리코박터 프로젝트 윌").guess, false);
assert.equal(YT.resolveProduct(cat, { id: will.id, sure: false }).guess, true, "AI가 추정이라고 하면 추정 표시");
assert.ok(g("쿠퍼스").product.name.startsWith("쿠퍼스"));
assert.ok(g("야쿠르트").product.name.includes("야쿠르트"));
assert.equal(YT.isBundle(g("야쿠르트").product.name), false, "박스라고 안 했으면 낱개");
assert.equal(YT.resolveProduct(cat, { spoken: "윌 두 개" }).product.id, will.id, "수량 표현이 붙어도 찾는다");
assert.ok(YT.candidates(cat, "윌").length >= 3, "'윌' 후보가 여러 개 나와야 고를 수 있다");
assert.equal(YT.candidates(cat, "윌")[0].id, will.id);
assert.equal(YT.resolveProduct(cat, { name: "완전히없는제품zz" }), null);
assert.equal(YT.matchProduct(cat, {}), null);

// ── 합계 ──
const order = { items: [{ name: "a", qty: 2, price: 1600 }, { name: "b", qty: "3", price: "2,700" }, { name: "c", qty: 0, price: 250 }] };
assert.equal(YT.orderTotal(order), 2 * 1600 + 3 * 2700 + 1 * 250); // 수량 0·빈칸은 1로 본다
assert.equal(YT.orderTotal({ items: [] }), 0);
assert.equal(YT.orderTotal({}), 0);
assert.equal(YT.won(11550), "11,550원");

// ── AI 응답 정리 ──
const ai = {
  isOrder: true, summary: "윌 2개 내일 배달", name: "김영희", phone: "01012345678",
  address: "행복아파트 101동 202호", entry: "문 앞", deliveryDate: "2027-01-01", deliveryTime: "오전",
  items: [
    { spoken: "윌 두 개", productId: will.id, productName: "헬리코박터 프로젝트 윌", qty: 2 },
    { spoken: "그 qqq", productId: "", productName: "qqq zzz", qty: 1 },
  ],
  pay: "외상", memo: "",
};
const n = YT.normalizeAiResult(ai, cat, { phone: "+82 10-1234-5678", contactName: "영희 고객님" });
assert.equal(n.isOrder, true);
assert.equal(n.phone, "010-1234-5678", "전화기 기록 번호와 AI 번호가 같으면 한 번만");
assert.equal(n.items[0].pid, will.id);
assert.equal(n.items[0].price, will.price, "가격은 목록 가격만 사용");
assert.equal(n.items[0].guess, false);
assert.equal(n.items[1].pid, "", "비슷한 제품이 전혀 없으면 미확정으로 남는다");
assert.equal(n.items[1].price, 0);
const n2 = YT.normalizeAiResult({ isOrder: true, items: [{ spoken: "쿠퍼스 하나", productId: "", productName: "쿠퍼스", qty: 1 }, { spoken: "야쿠르트 열 개", productId: "", productName: "야쿠르트", qty: 10 }] }, cat, null);
assert.ok(n2.items.every(it => it.pid && it.price > 0 && it.guess), "줄여 말한 품목도 가격이 채워지고 추정 표시가 붙는다");
assert.ok(YT.orderTotal(n2) > 0);
assert.equal(n.pay, "미정", "목록에 없는 결제방법은 미정");
assert.equal(n.date, "2027-01-01");
assert.equal(YT.orderTotal(n), 2 * will.price);

assert.equal(YT.normalizeAiResult({ isOrder: false, items: [] }, cat, null).isOrder, false);
assert.equal(YT.normalizeAiResult({ isOrder: true, items: [], deliveryDate: "다음주" }, cat, null).date, "");
assert.equal(YT.normalizeAiResult({ items: [] }, cat, { phone: "010-1111-2222", contactName: "박" }).name, "박");
assert.equal(YT.normalizeAiResult(null, cat, null).items.length, 0);

// ── 날짜 ──
assert.equal(YT.validDate("2026-02-30"), "");
assert.equal(YT.validDate("2026-12-31"), "2026-12-31");
assert.equal(YT.addDays("2026-12-31", 1), "2027-01-01");
assert.equal(YT.dateLabel("2027-01-01", "2026-12-31"), "1월 1일(금) · 내일");
assert.equal(YT.dateLabel("", "2026-12-31"), "배송일 미정");

// ── 전화번호 ──
assert.equal(YT.normPhone("01098765432"), "010-9876-5432");
assert.equal(YT.normPhone("02-123-4567"), "02-123-4567");
assert.equal(YT.normPhone("모름"), "모름");

// ── 배송일별 준비물 ──
const orders = [
  { date: "2027-01-01", status: "ok", items: [{ pid: "1", name: "윌", qty: 2, price: 1600 }] },
  { date: "2027-01-01", status: "new", items: [{ pid: "1", name: "윌", qty: 3, price: 1600 }, { pid: "2", name: "쿠퍼스", qty: 1, price: 2700 }] },
  { date: "2027-01-01", status: "cancel", items: [{ pid: "1", name: "윌", qty: 9, price: 1600 }] },
  { date: "2027-01-02", status: "ok", items: [{ pid: "2", name: "쿠퍼스", qty: 5, price: 2700 }] },
];
const s = YT.daySummary(orders, "2027-01-01");
assert.equal(s.count, 2);
assert.equal(s.total, 5 * 1600 + 2700);
assert.deepEqual(s.items.map(i => [i.name, i.qty]), [["윌", 5], ["쿠퍼스", 1]]);

// ── 내보내기 ──
const csv = YT.toCsv([{ name: 'a"b', items: [{ name: "윌", qty: 2, price: 1600 }], status: "ok" }]);
assert.ok(csv.startsWith("\ufeff"));
assert.ok(csv.includes('"a""b"'));
assert.ok(csv.includes('"3200"'));
assert.ok(YT.orderText({ name: "김", date: "2027-01-01", items: [{ name: "윌", qty: 2, price: 1600 }] }, "2026-12-31").includes("합계: 3,200원"));

// ── 프롬프트 ──
const prompt = YT.buildPrompt(cat, "2026-12-31");
assert.ok(prompt.includes("2026-12-31 (목요일)"));
assert.ok(prompt.includes(`${will.id} | 헬리코박터 프로젝트 윌 | ${will.price}원`));

console.log("logic.test: 모두 통과");
