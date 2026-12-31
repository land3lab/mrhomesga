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

  /* AI가 고른 제품(ID/이름/고객 표현)을 제품 목록과 대조. 확실할 때만 돌려주고, 애매하면 null
     → 화면에서 ⚠로 표시해 사람이 직접 고르게 한다 (엉뚱한 제품·가격이 조용히 들어가는 것 방지). */
  function matchProduct(catalog, hint) {
    const id = hint && hint.id != null ? String(hint.id).trim() : "";
    if (id) {
      const byId = catalog.find(p => p.id === id);
      if (byId) return byId;
    }
    for (const raw of [hint && hint.name, hint && hint.spoken]) {
      const key = normName(raw);
      if (!key) continue;
      const exact = catalog.filter(p => normName(p.name) === key);
      if (exact.length === 1) return exact[0];
      if (exact.length > 1) return null;
      if (key.length >= 2) {
        const part = catalog.filter(p => normName(p.name).includes(key));
        if (part.length === 1) return part[0];
      }
    }
    return null;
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
      const p = matchProduct(catalog, { id: x && x.productId, name: x && x.productName, spoken });
      return p
        ? { pid: p.id, name: p.name, qty: toQty(x.qty), price: p.price, spoken }
        : { pid: "", name: str(x && x.productName) || spoken, qty: toQty(x && x.qty), price: 0, spoken };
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
  · productId: 아래 제품 목록에서 가장 잘 맞는 제품의 ID. 어느 제품인지 확실하지 않으면 ""로 두세요.
  · productName: 고른 제품의 이름(못 골랐으면 고객이 말한 제품 이름).
  · qty: 수량(정수). 이름이 같은 낱개 제품과 묶음(○개입·BOX) 제품이 있으면 고객이 말한 단위에 맞는 것을
    고르세요. "한 줄"·"한 묶음"처럼 낱개 수가 분명하지 않으면 qty는 1로 하고 memo에 그 표현을 남기세요.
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
            productName: { type: "STRING" }, qty: { type: "INTEGER" },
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
    effectiveCatalog, matchProduct, toQty, toPrice, lineTotal, orderTotal,
    normalizeAiResult, daySummary, orderText, summaryText, toCsv, buildPrompt, aiSchema,
  };
});
