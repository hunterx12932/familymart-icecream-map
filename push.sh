#!/usr/bin/env bash
# ==============================================================================
# 一鍵上傳到 GitHub 腳本 (push.sh)
#
# 功能：
#   1. 自動啟用 Git 密碼記憶功能（只需在第一次執行時輸入 Token，之後 90 天內免再輸入）。
#   2. 自動打包所有修改過的檔案並建立一筆紀錄（Commit）。
#   3. 先同步雲端每週四自動更新的資料（git pull --rebase），避免版本衝突。
#   4. 一鍵推送到 GitHub（git push），大約 3 秒完成！
#
# 用法：
#   ./push.sh                 # 使用預設紀錄訊息直接上傳
#   ./push.sh "調整按鈕顏色"   # 自訂這次修改的說明文字並上傳
# ==============================================================================

set -euo pipefail

# 切換到腳本所在的專案資料夾，確保從哪裡執行都不會出錯
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# 1. 確保已開啟「記住 Token 密碼」功能（若全域設定不可寫入則改寫入本專案設定）
if ! git config --global credential.helper store 2>/dev/null; then
  git config credential.helper store
fi

# 2. 準備這次上傳的說明文字（若有傳入參數就用參數，否則自動帶入日期時間）
COMMIT_MSG="${1:-update: $(date '+%Y-%m-%d %H:%M')}"

echo "=== [1/4] 檢查檔案變更 ==="
git add -A

if git diff --cached --quiet; then
  echo "目前沒有任何檔案修改，略過 Commit，直接檢查與 GitHub 同步狀態..."
else
  echo "=== [2/4] 記錄本次修改：$COMMIT_MSG ==="
  git commit -m "$COMMIT_MSG"
fi

echo "=== [3/4] 同步 GitHub 最新版本（避免與每週自動更新衝突）==="
git pull --rebase origin main

echo "=== [4/4] 正在上傳到 GitHub ==="
git push -u origin main

echo ""
echo "上傳成功！約 1 分鐘後你的網站就會更新成最新版本："
echo "  https://hunterx12932.github.io/familymart-icecream-map/"
