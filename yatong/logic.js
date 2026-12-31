/* 야통이 — 화면과 무관한 계산·정리 로직 (브라우저: window.YT, 테스트: require)
   가격·합계·제품 매칭처럼 틀리면 돈이 틀어지는 부분을 한곳에 모아 logic.test.cjs 로 검증한다. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.YT = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const PAY_OPTIONS = ["미정", "현금", "계좌이체", "카드"];
  const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

  function won(n) {
    const v = Math.round(Number(n) || 0);
    return v.toLocaleString("ko-KR") + "원";
  }

  function pad2(n) { return String(n).padStart(2, "0"); }
  function dateStr(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
  function addDays(ymd, n) {
    const [y, m, d] = ymd.split("-").map(Number);
    return dateStr(new Date(y, m - 1, d + n));
  }
  // "2026-03-09" → 실제로 존재하는 날짜일 때만 그대로, 아니면 ""
  function validDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "").trim());
    if (!m) return "";
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? m[0] : "";
  }
  function dateLabel(ymd, today) {
    if (!validDate(ymd)) return "배송일 미정";
    const [y, m, d] = ymd.split("-").map(Number);
    const wd = WEEKDAYS[new Date(y, m - 1, d).getDay()];
    let tag = "";
    if (today) {
      if (ymd === today) tag = " · 오늘";
      else if (ymd === addDays(today, 1)) tag = " · 내일";
      else if (ymd === addDays(today, -1)) tag = " · 어제";
    }
    return `${m}월 ${d}일(${wd})${tag}`;
  }

  // 01012345678 / +82 10-1234-5678 → 010-1234-5678. 번호가 아니면 원문 유지.
  function normPhone(s) {
    let d = String(s || "").replace(/[^\d+]/g, "");
    if (d.startsWith("+82")) d = "0" + d.slice(3);
    d = d.replace(/\D/g, "");
    if (/^01\d{8,9}$/.test(d)) return d.replace(/^(\d{3})(\d{3,4})(\d{4})$/, "$1-$2-$3");
    if (/^02\d{7,8}$/.test(d)) return d.replace(/^(02)(\d{3,4})(\d{4})$/, "$1-$2-$3");
    if (/^0\d{9,10}$/.test(d)) return d.replace(/^(\d{3})(\d{3,4})(\d{4})$/, "$1-$2-$3");
    return String(s || "").trim();
  }
  function phoneKey(s) { return String(s || "").split(",")[0].replace(/\D/g, ""); }

  function normName(s) {
    return String(s || "").toLowerCase().replace(/[\s·.,/()[\]\-_+*]/g, "");
  }

  /* 기본 가격표(products.json) + 내가 고친 가격·추가한 제품 → 실제로 쓰는 제품 목록 */
  function effectiveCatalog(baseItems, prices) {
    const over = (prices && prices.over) || {};
    const custom = (prices && prices.custom) || [];
    const out = (baseItems || []).map(p => {
      const o = over[p.id];
      const has = o != null && isFinite(o) && Number(o) >= 0;
      return { id: String(p.id), name: p.name, cat: p.cat || "", price: has ? Number(o) : Number(p.price) || 0,
               basePrice: Number(p.price) || 0, edited: has && Number(o) !== Number(p.price) };
    });
    custom.forEach(c => {
      if (c && c.id && c.name) out.push({ id: String(c.id), name: c.name, cat: "내가 추가", price: Number(c.price) || 0, custom: true });
    });
    return out;
  }

  // 묶음·택배 상품(○개입, BOX, 세트 등) — 낱개 주문이 기본이라 추정할 때는 뒤로 미룬다
  function isBundle(name) {
    return /\d+\s*(개입|입|병|팩|봉|포|박스|box)|box|박스|세트|\[택배/i.test(String(name || ""));
  }
  const QTY_WORDS = /(한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|스무|\d+)\s*(개|병|줄|팩|통|봉|박스|묶음|세트|box)?\s*(씩|만|요|이요)?$/;

  // 줄여 부르는 이름 → 보통 뜻하는 기본 제품. 목록에 그 제품이 있을 때만 쓰인다 (없으면 일반 점수로).
  const BASIC = {
    "윌": "헬리코박터 프로젝트 윌",
    "야쿠르트": "야쿠르트 라이트", "요구르트": "야쿠르트 라이트", "요쿠르트": "야쿠르트 라이트", "야구르트": "야쿠르트 라이트",
    "하루야채": "하루야채 오리지널",
  };
  const SYNONYM = { "요구르트": "야쿠르트", "요쿠르트": "야쿠르트", "야구르트": "야쿠르트" };

  /* 고객 표현·제품 이름과 비슷한 제품을 점수순으로. "윌" → 윌, 윌 저지방, 윌 당밸런스 …
     가장 기본이 되는 낱개 제품(이름이 짧고 묶음이 아닌 것)이 앞에 온다. */
  function candidates(catalog, text) {
    const raw = String(text || "").trim();
    if (!raw) return [];
    const wantsBundle = /박스|box|세트|묶음|개입/i.test(raw);
    const keys = [];
    const push = k => { k = normName(k); if (k.length >= 1 && !keys.includes(k)) keys.push(k); };
    push(raw);
    push(raw.replace(QTY_WORDS, ""));
    raw.split(/\s+/).forEach(t => { if (normName(t).length >= 2 && !QTY_WORDS.test(t)) push(t); });
    keys.slice().forEach(k => { if (SYNONYM[k]) push(SYNONYM[k]); });
    const basicName = keys.map(k => BASIC[k]).find(Boolean);
    const scored = [];
    catalog.forEach(p => {
      if (basicName && p.name === basicName && !wantsBundle) { scored.push({ p, score: 200 }); return; }
      const n = normName(p.name);
      const toks = String(p.name).split(/\s+/).map(normName).filter(Boolean);
      let best = 0;
      keys.forEach((k, idx) => {
        const w = idx < 2 ? 1 : 0.5; // 전체 표현이 낱말 하나보다 더 믿을 만하다
        let sc = 0;
        if (n === k) sc = 100;
        else if (toks.includes(k)) sc = toks[toks.length - 1] === k ? 80 : toks[0] === k ? 72 : 60; // 낱말 단위 일치 ("윌", "쉼")
        else if (k.length >= 2 && n.endsWith(k)) sc = 70;   // "윌" → "헬리코박터 프로젝트 윌"
        else if (k.length >= 2 && n.startsWith(k)) sc = 65; // "쿠퍼스" → "쿠퍼스 피로케어"
        else if (k.length >= 2 && n.includes(k)) sc = 50;
        else if (n.length >= 2 && k.includes(n)) sc = 45;
        best = Math.max(best, sc * w);
      });
      if (!best) return;
      if (isBundle(p.name) !== wantsBundle) best -= 20;
      scored.push({ p, score: best });
    });
    return scored.sort((a, b) => b.score - a.score || a.p.price - b.p.price).map(x => x.p);
  }

  /* AI가 고른 제품(ID/이름/고객 표현)을 제품 목록과 대조한다.
     - 확실: AI가 준 ID가 목록에 있거나 이름이 정확히 하나와 일치
     - 추정: 비슷한 제품 중 가장 기본인 것을 고르고 guess 표시 → 가격은 채우되 사람이 확인
     - 없음: 비슷한 제품이 아예 없을 때만 null (단가 0원, 직접 입력) */
  function resolveProduct(catalog, hint) {
    const h = hint || {};
    const id = h.id != null ? String(h.id).trim() : "";
    if (id) {
      const byId = catalog.find(p => p.id === id);
      if (byId) return { product: byId, guess: h.sure === false };
    }
    for (const raw of [h.name, h.spoken]) {
      const key = normName(raw);
      if (!key) continue;
      const exact = catalog.filter(p => normName(p.name) === key);
      if (exact.length === 1) return { product: exact[0], guess: false };
    }
    for (const raw of [h.name, h.spoken]) {
      const c = candidates(catalog, raw);
      if (c.length) return { product: c[0], guess: true };
    }
    return null;
  }
  function matchProduct(catalog, hint) {
    const r = resolveProduct(catalog, hint);
    return r ? r.product : null;
  }

  function toQty(v) {
    const n = Math.round(Number(v));
    return isFinite(n) && n > 0 ? Math.min(n, 9999) : 1;
  }
  function toPrice(v) {
    const n = Math.round(Number(String(v == null ? "" : v).replace(/[^\d.]/g, "")));
    return isFinite(n) && n > 0 ? n : 0;
  }

  function lineTotal(it) { return toQty(it.qty) * toPrice(it.price); }
  function orderTotal(order) { return (order.items || []).reduce((s, it) => s + lineTotal(it), 0); }

  /* AI 응답(JSON) → 주문 카드 필드. 제품은 반드시 목록과 다시 대조하고 가격은 목록 가격만 쓴다
     (AI가 말한 가격은 믿지 않는다). */
  function normalizeAiResult(result, catalog, caller) {
    const r = result || {};
    const str = v => (v == null ? "" : String(v)).trim();
    const items = (Array.isArray(r.items) ? r.items : []).map(x => {
      const spoken = str(x && x.spoken);
      const r = resolveProduct(catalog, { id: x && x.productId, name: x && x.productName, spoken, sure: x && x.sure });
      return r
        ? { pid: r.product.id, name: r.product.name, qty: toQty(x.qty), price: r.product.price, spoken, guess: r.guess }
        : { pid: "", name: str(x && x.productName) || spoken, qty: toQty(x && x.qty), price: 0, spoken, guess: false };
    }).filter(it => it.name);
    const callerPhone = normPhone(caller && caller.phone);
    const aiPhone = str(r.phone).split(",").map(normPhone).filter(Boolean);
    const phones = [];
    [callerPhone].concat(aiPhone).forEach(p => { if (p && !phones.some(q => phoneKey(q) === phoneKey(p))) phones.push(p); });
    const pay = PAY_OPTIONS.includes(str(r.pay)) ? str(r.pay) : "미정";
    return {
      isOrder: r.isOrder !== false && (items.length > 0 || r.isOrder === true),
      name: str(r.name) || str(caller && caller.contactName),
      phone: phones.join(", "),
      address: str(r.address),
      entry: str(r.entry),
      date: validDate(r.deliveryDate),
      time: str(r.deliveryTime),
      items,
      pay,
      memo: str(r.memo),
      summary: str(r.summary),
      transcript: str(r.transcript),
    };
  }

  /* 특정 배송일의 준비물: 품목별 수량 합계 + 금액 (취소 건 제외) */
  function daySummary(orders, ymd) {
    const list = orders.filter(o => o.date === ymd && o.status !== "cancel");
    const map = new Map();
    let total = 0;
    list.forEach(o => (o.items || []).forEach(it => {
      const key = it.pid || "name:" + normName(it.name);
      const cur = map.get(key) || { name: it.name, qty: 0, amount: 0 };
      cur.qty += toQty(it.qty);
      cur.amount += lineTotal(it);
      map.set(key, cur);
      total += lineTotal(it);
    }));
    const items = Array.from(map.values()).sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, "ko"));
    return { count: list.length, total, items };
  }

  function orderText(o, today) {
    const lines = [];
    lines.push(`[주문] ${o.name || "이름 미상"}${o.phone ? " " + o.phone : ""}`);
    lines.push(`배송: ${dateLabel(o.date, today)}${o.time ? " " + o.time : ""}`);
    if (o.address) lines.push(`주소: ${o.address}`);
    if (o.entry) lines.push(`전달: ${o.entry}`);
    (o.items || []).forEach(it => lines.push(`- ${it.name} ×${toQty(it.qty)}  ${won(lineTotal(it))}`));
    lines.push(`합계: ${won(orderTotal(o))}${o.pay && o.pay !== "미정" ? " (" + o.pay + ")" : ""}`);
    if (o.memo) lines.push(`메모: ${o.memo}`);
    return lines.join("\n");
  }

  function summaryText(orders, ymd, today) {
    const s = daySummary(orders, ymd);
    const lines = [`[${dateLabel(ymd, today)} 배송 준비] ${s.count}건 · ${won(s.total)}`];
    s.items.forEach(it => lines.push(`- ${it.name} ×${it.qty}`));
    return lines.join("\n");
  }

  const STATUS_LABEL = { new: "확인 필요", ok: "접수", done: "배송완료", cancel: "취소" };

  function toCsv(orders) {
    const q = v => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
    const head = ["접수일시", "상태", "고객명", "연락처", "배송지", "전달방법", "배송일", "배송시간", "품목", "합계", "결제", "메모"];
    const rows = orders.map(o => [
      o.createdAt ? new Date(o.createdAt).toLocaleString("ko-KR") : "",
      STATUS_LABEL[o.status] || o.status || "",
      o.name, o.phone, o.address, o.entry, o.date, o.time,
      (o.items || []).map(it => `${it.name} ×${toQty(it.qty)}`).join(" / "),
      orderTotal(o), o.pay, o.memo,
    ].map(q).join(","));
    return "\ufeff" + [head.map(q).join(",")].concat(rows).join("\r\n");
  }

  function buildPrompt(catalog, today) {
    const [y, m, d] = today.split("-").map(Number);
    const wd = WEEKDAYS[new Date(y, m - 1, d).getDay()];
    const list = catalog.map(p => `${p.id} | ${p.name} | ${p.price}원`).join("\n");
    return `당신은 발효유·음료를 배달하는 방문판매 매니저의 전화 주문 접수 비서입니다.
아래 통화 내용을 분석해서 주문 내용을 JSON으로 정리하세요.

오늘은 ${today} (${wd}요일) 입니다.

규칙:
- isOrder: 제품을 주문하거나 배달을 요청하는 내용이 실제로 있으면 true.
  단순 문의·안부·부재중·자동응답·무음처럼 주문이 없는 통화는 false.
- 통화에서 언급되지 않은 항목은 빈 문자열("") 또는 빈 배열로 두세요. 절대 추측해서 채우지 마세요.
- name: 고객 이름 또는 호칭(예: "김영희", "3동 어르신").
- phone: "통화 상대방 전화번호"가 참고정보로 주어지면 그 번호를 먼저 적으세요. 통화 중 다른 번호가
  언급되면 쉼표로 구분해 함께 적으세요. 숫자와 하이픈만.
- address: 배송지를 말한 그대로(아파트 이름, 동·호수 포함).
- entry: 공동현관 비밀번호, 문 앞·경비실·우유 주머니 등 전달 방법.
- deliveryDate: 반드시 "YYYY-MM-DD" 형식. "내일", "모레", "이번 주 금요일", "다음 주 월요일"은
  오늘 날짜를 기준으로 계산하세요. 날짜가 분명하지 않으면 비워 두고 memo에 말한 표현을 적으세요.
- deliveryTime: "오전", "오후 3시쯤", "출근 전"처럼 말한 그대로.
- items: 주문한 품목마다 하나씩.
  · spoken: 고객이 말한 표현 그대로(예: "윌 두 개", "야쿠르트 한 줄").
  · productId: 아래 제품 목록에서 가장 잘 맞는 제품의 ID. 고객은 보통 줄여서 말하므로("윌", "야쿠르트",
    "쿠퍼스") 반드시 하나를 고르세요. 맛·종류를 말하지 않았으면 그 이름의 가장 기본 제품(낱개)을 고르고,
    "박스"·"세트"·"○개입"이라고 말했을 때만 묶음 제품을 고르세요. 목록에 비슷한 제품이 전혀 없을 때만 "".
  · sure: 고객이 말한 제품이 고른 제품과 분명히 같으면 true. 여러 종류 중에 추정해서 골랐으면 false.
  · productName: 고른 제품의 이름(못 골랐으면 고객이 말한 제품 이름).
  · qty: 낱개 수량(정수). "한 줄"·"한 묶음"처럼 낱개 수가 분명하지 않으면 1로 하고 memo에 그 표현을 남기세요.
- pay: "현금", "계좌이체", "카드" 중 언급된 것. 없으면 "미정".
- memo: 위 항목에 들어가지 않는 요청·특이사항.
- summary: 주문 내용을 한 문장으로.

제품 목록 (ID | 제품명 | 가격):
${list}`;
  }

  const PROMPT_AUDIO_EXTRA = `

- transcript: 첨부된 통화 녹음 전체를 한국어로 받아쓰기하세요. 화자가 구분되면 줄마다 "매니저:" / "고객:"을 붙이세요.`;

  function aiSchema(withTranscript) {
    const p = {
      isOrder: { type: "BOOLEAN" },
      summary: { type: "STRING" },
      name: { type: "STRING" }, phone: { type: "STRING" },
      address: { type: "STRING" }, entry: { type: "STRING" },
      deliveryDate: { type: "STRING" }, deliveryTime: { type: "STRING" },
      items: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: {
            spoken: { type: "STRING" }, productId: { type: "STRING" },
            productName: { type: "STRING" }, qty: { type: "INTEGER" }, sure: { type: "BOOLEAN" },
          },
          required: ["productName", "qty"],
        },
      },
      pay: { type: "STRING", enum: PAY_OPTIONS },
      memo: { type: "STRING" },
    };
    if (withTranscript) p.transcript = { type: "STRING" };
    return { type: "OBJECT", properties: p, required: ["isOrder", "summary", "items"] };
  }

  return {
    PAY_OPTIONS, STATUS_LABEL, PROMPT_AUDIO_EXTRA,
    won, dateStr, addDays, validDate, dateLabel, normPhone, phoneKey, normName,
    effectiveCatalog, isBundle, candidates, resolveProduct, matchProduct, toQty, toPrice, lineTotal, orderTotal,
    normalizeAiResult, daySummary, orderText, summaryText, toCsv, buildPrompt, aiSchema,
  };
});
