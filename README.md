# 全家 Fami!ce 霜淇淋視覺化地圖（全台灣個人私用版）

專為個人日常與全台旅遊打造的 **零成本、免 API Key** 全家 Fami!ce 霜淇淋地圖。  
收錄**全台灣 22 縣市（含澎湖、金門、馬祖）**所有有販售 Fami!ce 的全家門市，所有名稱、地址、官方經緯度與販售類型皆由爬蟲直接向全家官網圖台系統抓取最新即時資料，搭配 Google Maps 經典街道圖磚與精準導航連結。

### 主要特色
- **全台灣一次收錄、開啟依然輕快**：預設畫面鎖定「高雄市」方便日常使用，頂部可隨時切換全台任一縣市與行政區。
- **跨全台一鍵 GPS 找冰**：就算臨時出門到台南、台中或台北，點右下角「**尋找我附近的冰**」就會直接跨全台找出你周圍 **5 公里內**（偏鄉自動補滿最近 15 家）的霜淇淋門市並平滑飛往你的位置。
- **精準 Google Maps 導航**：導航連結採用 `全家便利商店 + 店名 + 地址` 搜尋格式，精準指向目標門市不飄移。
- **本機／雲端皆可更新**：不想用 GitHub 也能在本機一行 `./update.sh` 完成更新；想省心免傳檔＋手機 GPS 100% 暢通，也可免費放上 GitHub Pages 享每週四自動更新。

---

## 一、資料夾結構說明

```text
familymart-icecream-map/
├── famicream_map_portable.html   # ⭐ 全台灣單一獨立攜帶版（直接傳到手機點開就能用！）
├── docs/
│   └── index.html                # ⭐ GitHub Pages 專用網頁（內容與攜帶版相同）
├── update.sh                     # ⚡ 本機「一鍵更新全台灣資料＋重新打包」腳本
├── crawler.py                    # 全家官方霜淇淋門市爬蟲（預設抓全台 22 縣市＋7 天冷卻保護）
├── build_single_html.py          # 將網頁與 JSON 合併成單一 HTML 的打包腳本
├── stores_taiwan.json            # 全台灣 22 縣市最新官方門市資料（2,272 家）
├── stores_kaohsiung.json         # 階段一驗證留存的高雄市單獨資料檔（210 家）
├── index.html / style.css / app.js  # 前端地圖原始碼（含完整繁體中文註解）
├── requirements.txt              # Python 套件清單（僅需 requests）
└── .github/workflows/
    └── update-map.yml            # ☁️ GitHub 每週四自動更新排程設定檔
```

---

## 二、快速開始：兩種使用與更新方式任你選

### 方式 A：純本機使用（完全不需要 GitHub）

1. 找到資料夾裡的 **`famicream_map_portable.html`**（含全台灣 2,272 家門市，僅約 1 MB，比一張手機照片還小）。
2. 用 LINE、AirDrop、雲端硬碟或傳輸線傳到手機，直接用瀏覽器點開即可使用。
3. **小提醒（手機本機檔案 GPS 限制）**：
   - iPhone Safari 與部分 Android Chrome 基於安全規定，會禁止「本機檔案」直接讀取 GPS。
   - 若點擊右下角「**尋找我附近的冰**」出現底部提示條，直接點提示條上的「**手動點地圖**」，點一下你目前大概的位置，同樣能跨全台標記並顯示附近門市與距離。
   - **如果想在手機上一鍵自動抓 GPS 定位，請看下方的「方式 B」！**

#### 本機如何一鍵更新全台灣資料？
全家官網於**每週三統一更新**門市服務項目。想更新時，在終端機（WSL Ubuntu）切到本專案資料夾執行：

```bash
# 一般更新（距離上次更新滿 7 天才會重抓官網，未滿 7 天自動省資源跳過）
./update.sh

# 不管幾天，立刻強制向全家官網重抓全台灣 22 縣市最新資料並重新打包（約 1.5 分鐘）
./update.sh --force
```

---

### 方式 B（最推薦）：免費放上 GitHub Pages，變手機 App ＋ 每週自動更新

完全免費、不用信用卡、不用買主機，一次解決兩件事：
1. 自動獲得 **`https://...` 安全網址** → 手機 iOS / Android **一鍵 GPS 定位 100% 暢通**！
2. **每週四早上 6:00（全家每週三更新後）自動更新全台灣資料** → 免開電腦、免傳檔到手機！

#### 零基礎 5 步驟跟著做（約 5 分鐘搞定）

**步驟 1：建立免費 GitHub 帳號與新專案（Repository）**
1. 到 [https://github.com](https://github.com) 註冊或登入免費帳號。
2. 點右上角 **`+`** → **`New repository`**。
3. `Repository name` 輸入：`familymart-icecream-map`。
4. 權限選擇 **`Public`**（免費版 GitHub Pages 需設為 Public）。
5. 直接拉到最下面點綠色按鈕 **`Create repository`**。

**步驟 2：把這整個專案上傳到 GitHub**
在終端機執行以下指令（把 `<你的GitHub帳號>` 換成你的帳號名）：
```bash
cd ~/familymart-icecream-map
git init -b main
git add .
git commit -m "init: FamilyMart Fami!ce all-Taiwan map"
git remote add origin https://github.com/<你的GitHub帳號>/familymart-icecream-map.git
git push -u origin main
```

**步驟 3：打開免費網站（GitHub Pages）**
1. 回到 GitHub 專案網頁，點上方選單 **`Settings`** → 左側點 **`Pages`**。
2. 在 `Build and deployment` → `Branch` 區塊：
   - 第一個下拉選單選 **`main`**
   - 第二個下拉選單選 **`/docs`**
   - 點旁邊的 **`Save`** 按鈕。
3. 等約 1 分鐘重新整理，上方就會出現你的專屬網址：  
   `https://<你的GitHub帳號>.github.io/familymart-icecream-map/`

**步驟 4：手機打開網址並「加入主畫面」**
- **iPhone（Safari）**：打開網址 → 點底部「分享」圖示 → 選「**加入主畫面**」。
- **Android（Chrome）**：打開網址 → 點右上角「三個點」→ 選「**加到主畫面**」。

**步驟 5：每週四自動更新 & 隨時手動更新**
- 專案已內建 `.github/workflows/update-map.yml`，上傳後**每週四早上 6:00** 自動抓全台最新資料並發布。
- 若想隨時手動立刻更新，只要進 GitHub 專案頁點 **`Actions`** → 左側 **`Weekly Update Fami!ce Ice Cream Map (All Taiwan)`** → 點右側 **`Run workflow`** 即可！

---

## 三、進階指令：只抓單一或指定幾個縣市

若未來只想另外打包某個縣市的小檔案，爬蟲同樣支援彈性參數：

```bash
# 只抓台南市
python3 crawler.py --city 台南市 --output stores_tainan.json --force
python3 build_single_html.py --data stores_tainan.json --output famicream_map_tainan.html

# 只抓南台灣三縣市
python3 crawler.py --cities 高雄市 台南市 屏東縣 --output stores_south.json --force
```
