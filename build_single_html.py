#!/usr/bin/env python3
"""
單一攜帶版 HTML 打包腳本 (build_single_html.py)

【運作原理】
開發階段我們把前端拆成 index.html、style.css、app.js 與 stores_kaohsiung.json，方便閱讀與修改；
但直接用手機開本地 HTML（file://）時，瀏覽器會因 CORS 安全限制而無法 fetch 外部 JSON 檔。
因此本腳本會尋找 index.html 內的 3 組特殊註解標記：
  1. <!-- BUILD:CSS --> ... <!-- /BUILD:CSS -->  -> 替換成內嵌的 <style>...</style>
  2. <!-- BUILD:DATA -->                         -> 插入內嵌的 window.FAMICREAM_DATA = {...};
  3. <!-- BUILD:JS --> ... <!-- /BUILD:JS -->    -> 替換成內嵌的 <script>...</script>
最後輸出成「單一獨立的 HTML 檔案」，傳到手機直接點開就能離線讀取全部門市資料。
"""

from __future__ import annotations

import argparse
import json
import os
import re
from pathlib import Path


def replace_block(html: str, marker: str, replacement: str) -> str:
    """將成對的 <!-- BUILD:XXX --> ... <!-- /BUILD:XXX --> 區塊替換成內嵌內容。"""
    pattern = re.compile(
        rf"<!--\s*BUILD:{re.escape(marker)}\s*-->.*?<!--\s*/BUILD:{re.escape(marker)}\s*-->",
        re.DOTALL,
    )
    # 使用 lambda _: replacement 避免 replacement 內的反斜線（例如正則跳脫字元）被 re.subn 誤解析
    new_html, count = pattern.subn(lambda _: replacement, html, count=1)
    if count != 1:
        raise ValueError(f"在 index.html 中找不到成對的 <!-- BUILD:{marker} --> 標記")
    return new_html


def replace_placeholder(html: str, marker: str, replacement: str) -> str:
    """將單一佔位註解 <!-- BUILD:XXX --> 替換成指定內容。"""
    pattern = re.compile(rf"<!--\s*BUILD:{re.escape(marker)}\s*-->")
    new_html, count = pattern.subn(lambda _: replacement, html, count=1)
    if count != 1:
        raise ValueError(f"在 index.html 中找不到 <!-- BUILD:{marker} --> 標記")
    return new_html


def build_portable_html(
    html_path: Path,
    css_path: Path,
    js_path: Path,
    data_path: Path,
    output_path: Path,
) -> tuple[int, int]:
    """讀取模板、樣式、腳本與 JSON，合併輸出成單一攜帶版 HTML，回傳 (門市數, 檔案位元組數)。"""
    html = html_path.read_text(encoding="utf-8")
    css = css_path.read_text(encoding="utf-8")
    js = js_path.read_text(encoding="utf-8")
    dataset = json.loads(data_path.read_text(encoding="utf-8"))

    # 基本格式保護：避免誤打包到空檔或格式錯誤的 JSON
    if not isinstance(dataset, dict) or not isinstance(dataset.get("stores"), list):
        raise ValueError(f"資料檔格式異常，缺少 stores 清單：{data_path}")

    # 壓縮 JSON 減少檔案體積，並把 "</" 跳脫為 "<\/" 防止資料內含 "</script>" 造成 HTML 提早斷裂
    safe_json = json.dumps(dataset, ensure_ascii=False, separators=(",", ":")).replace(
        "</", "<\\/"
    )

    # 依序將 CSS、門市資料、JS 內嵌進單一 HTML
    bundled = replace_block(html, "CSS", f"<style>\n{css}\n  </style>")
    bundled = replace_placeholder(
        bundled,
        "DATA",
        f"<script>\nwindow.FAMICREAM_DATA = {safe_json};\n  </script>",
    )
    bundled = replace_block(bundled, "JS", f"<script>\n{js}\n  </script>")

    # 採原子替換寫入，確保寫檔失敗時不會破壞原本可用的輸出檔
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_suffix(output_path.suffix + ".tmp")
    tmp_path.write_text(bundled, encoding="utf-8")
    os.replace(tmp_path, output_path)

    return len(dataset["stores"]), output_path.stat().st_size


def parse_args() -> argparse.Namespace:
    """定義命令列參數，方便打包不同縣市的 JSON 或輸出到不同路徑（例如 docs/index.html）。"""
    parser = argparse.ArgumentParser(
        description="將前端網頁與門市 JSON 合併打包成單一攜帶版 HTML。"
    )
    parser.add_argument("--html", default="index.html", help="模板 HTML 路徑（預設：index.html）")
    parser.add_argument("--css", default="style.css", help="樣式檔路徑（預設：style.css）")
    parser.add_argument("--js", default="app.js", help="腳本檔路徑（預設：app.js）")
    parser.add_argument(
        "--data",
        default="stores_taiwan.json",
        help="門市 JSON 資料路徑（預設：stores_taiwan.json）",
    )
    parser.add_argument(
        "--output",
        default="famicream_map_portable.html",
        help="輸出的單一攜帶版 HTML 路徑（預設：famicream_map_portable.html）",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    store_count, file_size = build_portable_html(
        html_path=Path(args.html),
        css_path=Path(args.css),
        js_path=Path(args.js),
        data_path=Path(args.data),
        output_path=Path(args.output),
    )
    kb = file_size / 1024
    print(
        f"打包完成！已將 {store_count} 家門市資料與 CSS/JS 內嵌至 {args.output}（{kb:.1f} KB）。"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
