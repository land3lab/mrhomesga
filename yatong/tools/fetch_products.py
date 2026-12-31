#!/usr/bin/env python3
"""야통이 제품·가격표 갱신 — hy 공식몰 프레딧(fredit.co.kr)에서 제품명·가격을 받아 products.json 을 만든다.

- 표준 라이브러리만 사용 (pip 설치 불필요). GitHub Actions(yatong-products.yml)가 주 1회 실행.
- 비공식(문서화되지 않은) 주소라 사이트 개편 시 실패할 수 있다. 실패하거나 결과가 비정상적으로
  적으면 기존 products.json 을 건드리지 않고 종료 코드 1로 끝난다 → 앱은 직전 가격표를 계속 쓴다.
- 요청은 순차·소량(분류당 1~3회)으로만 보낸다.
"""
import json
import re
import sys
import time
import urllib.request
from datetime import datetime, timezone, timedelta
from pathlib import Path

BASE = "https://m.fredit.co.kr/api"
OUT = Path(__file__).resolve().parent.parent / "products.json"
PAGE_SIZE = 50
MIN_ITEMS = 40  # 이보다 적게 받아지면 비정상으로 보고 덮어쓰지 않는다

# 가져올 분류: (상위 분류 이름, 하위 분류 이름 또는 None=상위 전체). 분류 ID는 수시로 바뀔 수 있어
# 매번 분류표를 새로 받아 "이름"으로 찾는다. 앞에 있을수록 우선(같은 제품이 여러 분류에 있으면 먼저 본 분류로 기록).
WANTED = [
    ("발효유 · 유제품", None),
    ("생수 · 주스 · 음료", "주스/과채음료"),
    ("생수 · 주스 · 음료", "두유/단백질음료"),
    ("커피 · 차", None),
    ("브랜드관", None),
]


def post(path, body):
    req = urllib.request.Request(
        BASE + path,
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "Mozilla/5.0 (compatible; product-list-refresh)",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as res:
        data = json.loads(res.read().decode("utf-8"))
    if str(data.get("resultCode")) != "0000":
        raise RuntimeError(f"{path}: resultCode={data.get('resultCode')}")
    return data


def norm(s):
    return re.sub(r"\s+", "", s or "")


def to_won(v):
    """'1600.00' / '      7,200' / None → 정수 원. 못 읽으면 0."""
    s = re.sub(r"[^\d.]", "", str(v or ""))
    try:
        return int(round(float(s))) if s else 0
    except ValueError:
        return 0


def main():
    tree = post("/main/categoryContentList", {"ctgId": None, "parntCtgId": None})["body"]
    by_id = {c["ctgId"]: c for c in tree}
    tops = {norm(c["ctgNm"]): c for c in tree if str(c.get("ctgDepth")) == "1"}

    targets = []  # (ctgId, 표시용 분류명)
    for top_name, sub_name in WANTED:
        top = tops.get(norm(top_name))
        if not top:
            print(f"[경고] 분류를 찾지 못함: {top_name}", file=sys.stderr)
            continue
        if sub_name is None:
            targets.append((top["ctgId"], top["ctgNm"].strip()))
            continue
        sub = next((c for c in tree if c.get("parntCtgId") == top["ctgId"] and norm(c["ctgNm"]) == norm(sub_name)), None)
        if sub:
            targets.append((sub["ctgId"], sub["ctgNm"].strip()))
        else:
            print(f"[경고] 분류를 찾지 못함: {top_name} > {sub_name}", file=sys.stderr)

    items = {}
    for ctg_id, label in targets:
        page = 1
        while True:
            time.sleep(0.6)
            data = post("/freditProduct/v01/products",
                        {"ctgId": ctg_id, "header": {"currentPage": page, "pageSize": PAGE_SIZE, "prdOrderGbn": "20"}})
            rows = data.get("body") or []
            for r in rows:
                pid = str(r.get("prdId") or "")
                name = (r.get("prdNm") or "").strip()
                price = to_won(r.get("slPc"))
                if not pid or not name or price <= 0 or pid in items:
                    continue
                leaf = by_id.get(r.get("ctgId") or "", {})
                cat = (leaf.get("ctgNm") or label).strip()
                items[pid] = {
                    "id": pid,
                    "name": name,
                    "price": price,
                    "cat": cat,
                }
            total = int((data.get("header") or {}).get("totalRecords") or 0)
            if not rows or page * PAGE_SIZE >= total or page >= 20:
                break
            page += 1
        print(f"{label}: 누적 {len(items)}개")

    if len(items) < MIN_ITEMS:
        print(f"[오류] 받아진 제품이 {len(items)}개뿐입니다 — 기존 가격표를 유지합니다.", file=sys.stderr)
        return 1

    out_items = sorted(items.values(), key=lambda x: (x["cat"], x["name"]))
    kst = timezone(timedelta(hours=9))
    new = {
        "updated": datetime.now(kst).strftime("%Y-%m-%d"),
        "source": "hy 공식몰 프레딧(fredit.co.kr) 판매가 — 현장 가격과 다를 수 있음",
        "items": out_items,
    }
    # 내용이 그대로면 파일(갱신일)도 그대로 둔다 → 불필요한 커밋 방지
    try:
        old = json.loads(OUT.read_text(encoding="utf-8"))
        if old.get("items") == out_items:
            print("변경 없음")
            return 0
    except (OSError, ValueError):
        pass
    OUT.write_text(json.dumps(new, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"저장: {OUT} ({len(out_items)}개)")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # 네트워크·형식 오류 — 기존 파일 유지
        print(f"[오류] {e}", file=sys.stderr)
        sys.exit(1)
