#!/usr/bin/env bash
# 一鍵更新全台灣 22 縣市 Fami!ce 霜淇淋門市資料，並重新產生手機攜帶版與 GitHub Pages 網頁
# 用法：
#   ./update.sh                 # 預設：7 天內更新過會自動跳過爬蟲，並重新打包最新 HTML
#   ./update.sh --force         # 強制立即向全家官網抓取全台灣最新資料並重新打包
#   ./update.sh --city 高雄市    # 若只要抓單一縣市也可指定 --city

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

DATA_FILE="stores_taiwan.json"

echo "=== [1/3] 檢查並更新全台灣全家官方 Fami!ce 門市資料 ==="
python3 crawler.py --output "$DATA_FILE" "$@"

echo ""
echo "=== [2/3] 重新打包手機單一攜帶版網頁 ==="
python3 build_single_html.py --data "$DATA_FILE" --output famicream_map_portable.html

echo ""
echo "=== [3/3] 同步產生 GitHub Pages 發布檔 (docs/index.html) ==="
python3 build_single_html.py --data "$DATA_FILE" --output docs/index.html

echo ""
echo "全部完成！"
echo "  - 手機單檔攜帶版：$SCRIPT_DIR/famicream_map_portable.html"
echo "  - GitHub Pages 檔：$SCRIPT_DIR/docs/index.html"
