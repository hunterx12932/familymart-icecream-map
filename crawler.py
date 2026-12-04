#!/usr/bin/env python3
"""
全家 Fami!ce 霜淇淋門市資料爬蟲 — 全台灣版 (crawler.py)

【運作原理】
1. 全家官網的霜淇淋查詢頁底層是呼叫第三方圖台 API（api.map.com.tw/net/familyShop.aspx），
   且該 API 會檢查 HTTP Referer，沒有帶官網來源網址會被擋下。
2. 官網資料庫中的 4 種霜淇淋標籤（ice / icecream / twoice / famiice）並非母子包含關係
   （例如部分雙口味店沒有 ice 標籤），因此本程式採「兩段式全量抓取 + 本機聯集篩選」：
   - 第一步：逐縣市查詢所有設有全家的行政區清單（ShowTownList）。
   - 第二步：逐區查詢該行政區的全部門市（ShopList, type=""），在本機端過濾出包含任一
     Fami!ce 標籤的門市，確保單口味、雙口味、特殊造型與一般販售店一家都不漏。
3. 支援「全台灣 22 縣市」（預設 `--city ALL`）或指定單一／多個縣市，並內建 7 天冷卻保護
   （配合全家官網每週三統一更新），節省爬蟲與網路資源。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import unicodedata
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import requests

# ==============================================================================
# 常數設定：全家官網來源、官方圖台 API 參數與全台灣 22 縣市清單
# ==============================================================================
SOURCE_URL = "https://www.family.com.tw/Marketing/storemap/inquiry_iceCream.aspx"
API_BASE_URL = "https://api.map.com.tw/net/familyShop.aspx"
# 此為全家官網 inquiry_iceCream.aspx 前端程式碼內公開的圖台查詢金鑰
API_KEY = "6F30E8BF706D653965BDE302661D1241F8BE9EBC"
DEFAULT_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

# 全台灣 22 縣市官方名稱（與全家官網 inquiry_iceCream.aspx 寫法完全一致，注意使用「台」字）
TAIWAN_CITIES = [
    "基隆市",
    "台北市",
    "新北市",
    "桃園市",
    "新竹市",
    "新竹縣",
    "苗栗縣",
    "台中市",
    "彰化縣",
    "南投縣",
    "雲林縣",
    "嘉義市",
    "嘉義縣",
    "台南市",
    "高雄市",
    "屏東縣",
    "宜蘭縣",
    "花蓮縣",
    "台東縣",
    "澎湖縣",
    "金門縣",
    "連江縣",
]

# 全家官網 inquiry_iceCream.aspx 定義的 4 種 Fami!ce 服務標籤（統一轉小寫比對）
# - ice      : Fami!ce(有販售店)
# - icecream : Fami!ce(單口味店)
# - twoice   : Fami!ce(雙口味店)
# - famiice  : Fami!ce(特殊造型店)
ICE_TAG_SET = {"ice", "icecream", "twoice", "famiice"}
ICE_TAG_ORDER = ["ice", "icecream", "twoice", "famiice"]
ICE_TYPE_LABELS = {
    "icecream": "單口味",
    "twoice": "雙口味",
    "famiice": "特殊造型",
}

# 統一使用台灣時間（UTC+8）記錄資料更新時間戳
TAIPEI_TZ = timezone(timedelta(hours=8))


# ==============================================================================
# HTTP 請求與 JSONP 解析工具
# ==============================================================================
def build_session() -> requests.Session:
    """建立含必要 Referer 與 User-Agent 的 HTTP Session（缺 Referer 會被官網擋下）。"""
    session = requests.Session()
    session.headers.update(
        {
            "User-Agent": DEFAULT_UA,
            "Referer": SOURCE_URL,
            "Accept": "*/*",
            "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
        }
    )
    return session


def parse_jsonp(text: str) -> Any:
    """
    解析 familyShop.aspx 回傳的 JSONP 內容。
    範例輸入：`showStoreList([{...}, {...}])` -> 抽出括號內的 JSON 陣列並解析。
    """
    stripped = text.strip()
    if not stripped:
        raise ValueError("API 回傳空白內容")
    # 若被反盜連或暫時阻擋，伺服器會回傳一段 HTML 錯誤頁而非 JSONP，這裡明確攔截避免寫入空資料
    if stripped.startswith("<!DOCTYPE") or stripped.startswith("<html"):
        raise ValueError("API 回傳 HTML 而非 JSONP（可能缺少 Referer 或遭暫時阻擋）")

    match = re.match(r"^[A-Za-z0-9_]*\((.*)\)\s*;?$", stripped, re.DOTALL)
    payload = match.group(1) if match else stripped
    return json.loads(payload)


def request_api(
    session: requests.Session,
    params: dict[str, str],
    max_retries: int = 3,
    timeout: float = 20.0,
) -> list[dict[str, Any]]:
    """帶指數退避重試機制的 API 請求封裝（網路偶發不穩時自動重試，等待 1.5s -> 3.0s）。"""
    full_params = {**params, "key": API_KEY}
    last_err: Exception | None = None

    for attempt in range(1, max_retries + 1):
        try:
            resp = session.get(API_BASE_URL, params=full_params, timeout=timeout)
            resp.raise_for_status()
            data = parse_jsonp(resp.text)
            if not isinstance(data, list):
                raise ValueError(f"預期回傳 list，實際收到 {type(data).__name__}")
            return data
        except Exception as exc:
            last_err = exc
            if attempt < max_retries:
                wait_sec = 1.5 * (2 ** (attempt - 1))
                print(
                    f"[重試 {attempt}/{max_retries - 1}] 請求失敗（{exc}），{wait_sec:.1f} 秒後重試...",
                    file=sys.stderr,
                )
                time.sleep(wait_sec)

    raise RuntimeError(f"API 請求連續失敗（params={params}）: {last_err}") from last_err


def fetch_town_list(session: requests.Session, city: str) -> list[str]:
    """取得指定縣市所有設有全家門市的行政區清單。"""
    rows = request_api(
        session,
        {
            "searchType": "ShowTownList",
            "type": "",
            "city": city,
            "fun": "storeTownList",
        },
    )
    towns: list[str] = []
    seen: set[str] = set()
    for row in rows:
        town = str(row.get("town", "")).strip()
        if town and town not in seen:
            seen.add(town)
            towns.append(town)
    return towns


def fetch_district_stores(
    session: requests.Session, city: str, area: str
) -> list[dict[str, Any]]:
    """取得指定縣市、行政區內的全部全家門市清單（不帶 type 條件以一次取全量）。"""
    return request_api(
        session,
        {
            "searchType": "ShopList",
            "type": "",
            "city": city,
            "area": area,
            "road": "",
            "fun": "showStoreList",
        },
    )


# ==============================================================================
# 官方門市資料清理與格式轉換
# ==============================================================================
def normalize_city_name(city: str) -> str:
    """容錯處理：若使用者輸入「臺南市／臺北市」，自動轉成全家官網使用的「台南市／台北市」。"""
    return city.strip().replace("臺", "台")


def normalize_address(addr: str) -> str:
    """
    將官網地址中的全形數字／英文字母（如「８８號」「１０６－１號」）轉為半形。
    用途：保留原始 addr 供畫面忠實顯示，另存正規化版本給 Google Maps 搜尋提高匹配率。
    """
    normalized_chars: list[str] = []
    for ch in addr:
        if "\uff10" <= ch <= "\uff19" or "\uff21" <= ch <= "\uff3a" or "\uff41" <= ch <= "\uff5a":
            normalized_chars.append(unicodedata.normalize("NFKC", ch))
        elif ch in {"－", "—", "﹣"}:
            normalized_chars.append("-")
        else:
            normalized_chars.append(ch)
    return re.sub(r"\s+", "", "".join(normalized_chars)).strip()


def extract_ice_tags(raw_store: dict[str, Any]) -> list[str]:
    """
    從官方 `all`（逗號分隔服務清單）與 `twoice` 欄位提取 Fami!ce 標籤。
    只要命中 4 種標籤任一項即視為有販售霜淇淋，確保不漏掉雙口味／特殊造型／一般販售店。
    """
    all_str = str(raw_store.get("all") or "")
    tokens = {tok.strip().lower() for tok in all_str.split(",") if tok.strip()}
    if str(raw_store.get("twoice") or "").strip().upper() == "Y":
        tokens.add("twoice")
    return [tag for tag in ICE_TAG_ORDER if tag in tokens]


def format_ice_type(ice_tags: list[str]) -> str:
    """將官方標籤轉為簡明中文類型文字（100% 依據官方欄位，絕不捏造）。"""
    detailed = [ICE_TYPE_LABELS[t] for t in ("icecream", "twoice", "famiice") if t in ice_tags]
    if detailed:
        return "、".join(detailed)
    if "ice" in ice_tags:
        return "有販售（官網未細分口味類型）"
    return "未提供"


def parse_float(value: Any) -> float | None:
    """安全轉換經緯度浮點數；官網缺失或為 0 時回傳 None。"""
    if value is None or value == "":
        return None
    try:
        num = float(value)
        return num if num != 0.0 else None
    except (TypeError, ValueError):
        return None


def parse_service_id(value: Any) -> str:
    """整理官方 5 碼服務編號（API 常以浮點數如 61226.0 回傳，轉回補零的 5 碼字串）。"""
    if value is None or value == "":
        return ""
    try:
        return str(int(float(value))).zfill(5)
    except (TypeError, ValueError):
        return str(value).strip()


def transform_store(
    raw: dict[str, Any], city: str, district: str, ice_tags: list[str]
) -> dict[str, Any]:
    """將全家 API 原始欄位對應整理為前端好讀取的乾淨 JSON 結構。"""
    raw_addr = str(raw.get("addr") or "").strip()
    tel = str(raw.get("TEL") or "").strip()
    pos_tel = str(raw.get("POSTel") or "").strip()
    if pos_tel and len(pos_tel) >= 7 and pos_tel != tel:
        phone = f"{pos_tel} / {tel}" if tel else pos_tel
    else:
        phone = tel

    return {
        "store_id": str(raw.get("pkey") or "").strip(),     # 6 碼店舖號
        "service_id": parse_service_id(raw.get("SERID")),   # 5 碼服務編號
        "name": str(raw.get("NAME") or "").strip(),         # 店名
        "city": city,                                       # 縣市
        "district": district,                               # 行政區
        "postal_code": str(raw.get("post") or "").strip(),  # 郵遞區號
        "road": str(raw.get("road") or "").strip(),         # 路名
        "address": raw_addr,                                # 官方原始地址
        "address_normalized": normalize_address(raw_addr),  # 半形正規化地址（供導航搜尋）
        "lat": parse_float(raw.get("py")),                  # 官方緯度（注意：API 的 py 是緯度）
        "lng": parse_float(raw.get("px")),                  # 官方經度（注意：API 的 px 是經度）
        "phone": phone,                                     # 電話
        "ice_cream_type": format_ice_type(ice_tags),        # 簡明中文類型
        "ice_cream_tags": ice_tags,                         # 命中的原始官方標籤陣列
    }


# ==============================================================================
# 冷卻保護（節省資源）與安全寫檔
# ==============================================================================
def should_skip_update(
    output_path: Path,
    target_cities: list[str],
    requested_areas: list[str] | None,
    scope: str,
    min_interval_days: float,
    force: bool,
) -> tuple[bool, str]:
    """
    檢查既有 JSON 是否仍在更新冷卻期內（預設 7 天）。
    條件：非強制模式 + 檔案存在 + 縣市與查詢範圍相同 + 距離上次更新未滿指定天數 -> 跳過抓取。
    """
    if force or min_interval_days <= 0 or not output_path.exists():
        return False, ""

    try:
        existing = json.loads(output_path.read_text(encoding="utf-8"))
    except Exception:
        return False, ""

    if existing.get("scope") != scope:
        return False, ""

    existing_cities = existing.get("cities") or (
        [existing["city"]] if existing.get("city") else []
    )
    if sorted(existing_cities) != sorted(target_cities):
        return False, ""

    if requested_areas is not None:
        existing_areas = existing.get("areas_queried") or []
        if sorted(existing_areas) != sorted(requested_areas):
            return False, ""

    updated_at_str = existing.get("updated_at")
    if not updated_at_str:
        return False, ""

    try:
        updated_at = datetime.fromisoformat(updated_at_str)
        if updated_at.tzinfo is None:
            updated_at = updated_at.replace(tzinfo=TAIPEI_TZ)
    except ValueError:
        return False, ""

    now = datetime.now(TAIPEI_TZ)
    elapsed = now - updated_at
    if elapsed < timedelta(days=min_interval_days):
        remaining = timedelta(days=min_interval_days) - elapsed
        hours_left = remaining.total_seconds() / 3600
        return (
            True,
            f"既有資料更新於 {updated_at_str}（未滿 {min_interval_days:g} 天，距下次自動更新約 {hours_left:.1f} 小時），"
            f"沿用現有資料 {output_path}。若要立即強制重抓請加 --force。",
        )
    return False, ""


def atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    """先寫入暫存檔再一次替換（atomic replace），避免寫入中斷時把原本好的 JSON 弄壞。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    tmp_path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    os.replace(tmp_path, path)


# ==============================================================================
# 主爬蟲流程（支援全台灣 22 縣市、多縣市或單一縣市指定行政區）
# ==============================================================================
def crawl_cities(
    cities: list[str],
    areas: list[str] | None = None,
    scope: str = "all_taiwan",
    delay: float = 0.15,
) -> dict[str, Any]:
    """抓取一個或多個縣市內所有有販售 Fami!ce 霜淇淋的門市。"""
    session = build_session()
    stores_by_id: dict[str, dict[str, Any]] = {}
    city_districts: dict[str, list[str]] = {}
    city_counts: dict[str, int] = {}
    district_counts: dict[str, int] = {}
    total_scanned = 0

    for c_idx, city in enumerate(cities, start=1):
        if areas and len(cities) == 1:
            target_areas = areas
        else:
            target_areas = fetch_town_list(session, city)
            if not target_areas:
                print(f"[警告] 查無「{city}」的行政區清單，略過。", file=sys.stderr)
                continue

        city_districts[city] = target_areas
        city_ice_total = 0
        city_scanned_total = 0

        for a_idx, area in enumerate(target_areas, start=1):
            raw_list = fetch_district_stores(session, city, area)
            city_scanned_total += len(raw_list)
            total_scanned += len(raw_list)
            area_ice_count = 0

            for raw in raw_list:
                ice_tags = extract_ice_tags(raw)
                if not ice_tags:
                    continue
                store = transform_store(raw, city, area, ice_tags)
                key = store["store_id"] or f"{store['name']}_{store['address']}"
                if key not in stores_by_id:
                    stores_by_id[key] = store
                    area_ice_count += 1
                    city_ice_total += 1

            if area_ice_count > 0:
                # 單一縣市時保留單純區名，多縣市時同時寫入「縣市/行政區」避免同名區衝突（如信義區、中正區）
                dist_key = area if len(cities) == 1 else f"{city}/{area}"
                district_counts[dist_key] = area_ice_count

            # 單縣市模式印出逐區進度；全台灣模式改以每縣市一行摘要，輸出更清爽
            if len(cities) == 1:
                print(
                    f"  [{a_idx:02d}/{len(target_areas):02d}] {area}：全部 {len(raw_list):2d} 家，"
                    f"有販售 Fami!ce 霜淇淋 {area_ice_count:2d} 家"
                )

            if delay > 0:
                time.sleep(delay)

        city_counts[city] = city_ice_total
        print(
            f"[{c_idx:02d}/{len(cities):02d}] {city}（{len(target_areas):2d} 區）："
            f"全部 {city_scanned_total:3d} 家，有販售 Fami!ce 霜淇淋 {city_ice_total:3d} 家",
            flush=True,
        )

    # 依縣市順序 -> 官網行政區順序 -> 店號排序，確保每次產出順序穩定
    city_order = {c: i for i, c in enumerate(cities)}
    district_order: dict[tuple[str, str], int] = {}
    for c, dists in city_districts.items():
        for i, d in enumerate(dists):
            district_order[(c, d)] = i

    sorted_stores = sorted(
        stores_by_id.values(),
        key=lambda s: (
            city_order.get(s["city"], 999),
            district_order.get((s["city"], s["district"]), 999),
            s["store_id"],
        ),
    )

    now_iso = datetime.now(TAIPEI_TZ).isoformat(timespec="seconds")
    title_city = "全台灣" if scope == "all_taiwan" else (cities[0] if len(cities) == 1 else "、".join(cities))

    payload: dict[str, Any] = {
        "source": SOURCE_URL,
        "api_endpoint": API_BASE_URL,
        "city": title_city,
        "scope": scope,
        "cities": cities,
        "city_districts": city_districts,
        "city_counts": city_counts,
        "updated_at": now_iso,
        "total_stores_scanned": total_scanned,
        "ice_cream_store_count": len(sorted_stores),
        "district_counts": district_counts,
        "stores": sorted_stores,
    }
    # 單縣市查詢時額外保留 areas_queried，向下相容舊格式
    if len(cities) == 1 and cities[0] in city_districts:
        payload["areas_queried"] = city_districts[cities[0]]
    return payload


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    """定義命令列參數：預設抓取全台灣 22 縣市，也支援指定單一或多個縣市。"""
    parser = argparse.ArgumentParser(
        description="抓取全家官方 Fami!ce 霜淇淋門市即時資料（支援全台灣 22 縣市或指定縣市）。"
    )
    parser.add_argument(
        "--city",
        default="ALL",
        help="目標縣市名稱；輸入 ALL 代表抓取全台灣 22 縣市（預設：ALL）。也可指定單一縣市如 高雄市、台南市。",
    )
    parser.add_argument(
        "--cities",
        nargs="+",
        default=None,
        help="選填：同時抓取多個指定縣市（以空白分隔，例如：--cities 高雄市 台南市 屏東縣）。",
    )
    parser.add_argument(
        "--areas",
        nargs="+",
        default=None,
        help="選填：搭配單一縣市使用，僅抓取指定行政區（例如：--city 高雄市 --areas 岡山區 楠梓區 橋頭區）。",
    )
    parser.add_argument(
        "--output",
        default="stores_taiwan.json",
        help="輸出 JSON 檔案路徑。預設：stores_taiwan.json",
    )
    parser.add_argument(
        "--min-interval-days",
        type=float,
        default=7.0,
        help="更新冷卻天數：若既有資料更新時間未滿此天數則跳過抓取，設為 0 關閉檢查。預設：7.0（配合官網每週三更新）",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="忽略更新冷卻天數，強制立即向官網重新抓取最新資料。",
    )
    parser.add_argument(
        "--delay",
        type=float,
        default=0.15,
        help="各行政區請求間隔秒數，友善對待官網並降低限流風險。預設：0.15",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    output_path = Path(args.output)

    # 解析目標縣市與查詢範圍
    if args.cities:
        target_cities = [normalize_city_name(c) for c in args.cities]
        scope = "multi_city"
    elif args.city.strip().upper() == "ALL":
        target_cities = list(TAIWAN_CITIES)
        scope = "all_taiwan"
    else:
        target_cities = [normalize_city_name(args.city)]
        scope = "custom_areas" if args.areas else "full_city"

    if args.areas and len(target_cities) > 1:
        print("錯誤：--areas 僅能搭配單一 --city 使用。", file=sys.stderr)
        return 2

    # 先檢查冷卻期；若距離上次抓取未滿 7 天且未加 --force，直接跳過以省資源
    skip, reason = should_skip_update(
        output_path=output_path,
        target_cities=target_cities,
        requested_areas=args.areas,
        scope=scope,
        min_interval_days=args.min_interval_days,
        force=args.force,
    )
    if skip:
        print(f"[跳過抓取] {reason}")
        return 0

    print(f"開始抓取「{ '全台灣 22 縣市' if scope == 'all_taiwan' else '、'.join(target_cities) }」全家 Fami!ce 門市...")
    payload = crawl_cities(
        cities=target_cities,
        areas=args.areas,
        scope=scope,
        delay=args.delay,
    )
    atomic_write_json(output_path, payload)

    print(
        f"\n完成！已將「{payload['city']}」共 {payload['ice_cream_store_count']} 家 "
        f"Fami!ce 霜淇淋門市寫入 {output_path}（總掃描 {payload['total_stores_scanned']} 家門市，"
        f"更新時間：{payload['updated_at']}）。"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
