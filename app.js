/**
 * 全家 Fami!ce 霜淇淋視覺化地圖主程式 — 全台灣版 (app.js)
 *
 * 【主要職責】
 * 1. 初始化 Leaflet 地圖並串接免 API Key 的 Google Maps 經典街道圖磚。
 * 2. 載入全台灣（或單一縣市）官方門市資料（優先讀單檔內嵌 window.FAMICREAM_DATA）。
 * 3. 提供「縣市 ＋ 行政區」雙層快速篩選（預設顯示高雄市，避免一次渲染 2,000+ 圖示造成手機卡頓）。
 * 4. 點擊右下角「尋找我附近的冰」時，跨全台灣即時搜尋距離 5 公里內（偏鄉自動補滿最近 15 家）的門市，
 *    並平滑移動（flyTo）至使用者位置繪製藍點與誤差光圈；無論臨時在台南、台中或台北皆即開即用。
 * 5. 若於手機本地 file:// 開啟遭瀏覽器擋下 GPS，透過底部非阻塞 Toast 提供「手動點地圖」備援定位模式。
 */
(function () {
  "use strict";

  // ============================================================================
  // 基礎設定常數
  // ============================================================================
  const DEFAULT_DATA_URL = "stores_taiwan.json";
  // Google Maps 經典街道圖磚（免申請 API Key、無浮水印、顯示熟悉地標與捷運站）
  const GOOGLE_TILE_URL = "https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}";
  // 資料載入前的預設地圖視角（高雄市中心）
  const DEFAULT_CENTER = [22.665, 120.305];
  const DEFAULT_ZOOM = 11;
  // 預設優先顯示的家鄉縣市（若資料集內包含此縣市）
  const PREFERRED_DEFAULT_CITY = "高雄市";
  // GPS 附近模式：優先顯示半徑 5 公里內門市；若偏鄉少於 15 家則自動補滿最近 15 家
  const NEARBY_MODE_VALUE = "__NEARBY__";
  const NEARBY_RADIUS_METERS = 5000;
  const NEARBY_MIN_STORES = 15;

  // 應用程式執行期狀態集中管理
  const state = {
    map: null,              // Leaflet 地圖實例
    markerLayer: null,      // 門市霜淇淋標記圖層
    userLayer: null,        // 使用者定位藍點與誤差光圈圖層
    dataset: null,          // 完整資料集（含全台灣縣市、更新時間與門市清單）
    stores: [],             // 全台灣所有霜淇淋門市陣列
    citiesOrder: [],        // 縣市顯示順序
    filteredStores: [],     // 目前地圖上正在顯示的門市陣列
    selectedCity: PREFERRED_DEFAULT_CITY,
    selectedDistrict: "ALL",
    selectedType: "ALL",    // 目前選中的霜淇淋類型篩選（ALL / single / double / special / general）
    userLocation: null,     // 使用者目前座標 { lat, lng, accuracy }
    manualPinMode: false,   // 是否處於「手動點擊地圖設位置」備援模式
    toastTimer: null,       // Toast 自動消失計時器
  };

  // 預先快取頁面 DOM 元件參考，避免重複查詢
  const els = {
    map: document.getElementById("map"),
    metaInfo: document.getElementById("metaInfo"),
    storeCountBadge: document.getElementById("storeCountBadge"),
    citySelect: document.getElementById("citySelect"),
    districtSelect: document.getElementById("districtSelect"),
    typeFilterRow: document.getElementById("typeFilterRow"),
    resetViewBtn: document.getElementById("resetViewBtn"),
    locateBtn: document.getElementById("locateBtn"),
    toastContainer: document.getElementById("toastContainer"),
    manualPinBanner: document.getElementById("manualPinBanner"),
    cancelManualPinBtn: document.getElementById("cancelManualPinBtn"),
  };

  // ============================================================================
  // 通用工具函式（XSS 跳脫、Google Maps 導航網址、兩點球面距離計算）
  // ============================================================================

  /** 將文字進行 HTML 實體跳脫，避免組合 Popup HTML 時發生異常標籤注入 */
  function escapeHtml(text) {
    return String(text == null ? "" : text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /**
   * 組合高精準度 Google Maps 搜尋導航連結。
   * 使用「全家便利商店 + 店名 + 半形正規化地址」進行搜尋，確保 100% 指向目標門市，
   * 避免單純傳入經緯度時漂移到隔壁店家。
   */
  function buildGoogleMapsNavUrl(store) {
    const addr = store.address_normalized || store.address || "";
    const query = `全家便利商店 ${store.name || ""} ${addr}`.trim();
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
  }

  /** 使用 Haversine 公式計算兩個經緯度座標之間的直線距離（單位：公尺） */
  function calcDistanceMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000; // 地球平均半徑（公尺）
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) *
        Math.cos(toRad(lat2)) *
        Math.sin(dLng / 2) *
        Math.sin(dLng / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  /** 將距離（公尺）格式化為易讀文字（未滿 1 公里顯示公尺，否則顯示公里） */
  function formatDistance(meters) {
    if (meters < 1000) {
      return `${Math.round(meters)} 公尺`;
    }
    return `${(meters / 1000).toFixed(2)} 公里`;
  }

  /** 從 ISO 時間字串（如 2026-12-02T22:52:00+08:00）擷取日期部分（YYYY-MM-DD） */
  function formatUpdatedDate(isoString) {
    if (!isoString) return "";
    return String(isoString).slice(0, 10);
  }

  // ============================================================================
  // 底部非阻塞 Toast 提示元件（取代瀏覽器原生 alert）
  // ============================================================================

  /**
   * 在畫面底部滑出 Toast 提示條。
   * @param {string} message 提示文字
   * @param {object} [options] 設定：{ type: 'info'|'success'|'error', duration, actionLabel, onAction }
   */
  function showToast(message, options) {
    const opts = options || {};
    const type = opts.type || "info";
    const duration = typeof opts.duration === "number" ? opts.duration : 4200;

    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }

    els.toastContainer.innerHTML = "";

    const toast = document.createElement("div");
    toast.className = `toast toast-${type}`;

    const textSpan = document.createElement("span");
    textSpan.textContent = message;
    toast.appendChild(textSpan);

    // 若有附帶操作鈕（例如 GPS 失敗時的「手動點地圖」），建立按鈕並綁定事件
    if (opts.actionLabel && typeof opts.onAction === "function") {
      const actionBtn = document.createElement("button");
      actionBtn.type = "button";
      actionBtn.className = "toast-action-btn";
      actionBtn.textContent = opts.actionLabel;
      actionBtn.addEventListener("click", () => {
        hideToast();
        opts.onAction();
      });
      toast.appendChild(actionBtn);
    }

    els.toastContainer.appendChild(toast);

    // 於下一個瀏覽器繪製幀加上 visible class，觸發滑入過場動畫
    requestAnimationFrame(() => {
      toast.classList.add("toast-visible");
    });

    if (duration > 0) {
      state.toastTimer = setTimeout(hideToast, duration);
    }
  }

  /** 滑出並移除目前顯示中的 Toast */
  function hideToast() {
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }
    const toast = els.toastContainer.querySelector(".toast");
    if (!toast) return;
    toast.classList.remove("toast-visible");
    setTimeout(() => {
      if (toast.parentNode) {
        toast.parentNode.removeChild(toast);
      }
    }, 240);
  }

  // ============================================================================
  // Leaflet 地圖初始化與自訂向量圖示（SVG）
  // ============================================================================

  function initMap() {
    state.map = L.map("map", {
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      zoomControl: true,
    });

    L.tileLayer(GOOGLE_TILE_URL, {
      maxZoom: 20,
      minZoom: 7,
      attribution: "圖資來源 &copy; Google Maps｜門市資料來源：全家便利商店官方",
    }).addTo(state.map);

    // 門市標記與使用者定位點分屬獨立圖層，切換縣市或行政區時不會清掉使用者的藍點
    state.markerLayer = L.layerGroup().addTo(state.map);
    state.userLayer = L.layerGroup().addTo(state.map);

    // 手動點地圖備援模式：點擊地圖任意處即可設為自己的位置
    state.map.on("click", (evt) => {
      if (!state.manualPinMode) return;
      setManualPinMode(false);
      applyUserLocation(evt.latlng.lat, evt.latlng.lng, 30, true);
    });
  }

  // 內嵌向量 SVG 圖示（依 4 種店型設計不同樣式，確保全平台顯示銳利一致）
  // 1. 單口味／一般販售：經典奶油霜淇淋甜筒
  const ICE_CONE_SINGLE_SVG =
    '<svg class="ice-marker-svg" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">' +
    '<path d="M12 2.5C10.5 4.2 9.4 5.5 9.4 7.1C9.4 7.3 9.4 7.5 9.5 7.7C8.2 8.1 7.3 9.2 7.3 10.5C7.3 10.7 7.3 10.9 7.4 11.1C6.6 11.5 6.1 12.3 6.1 13.2C6.1 14.4 7.1 15.3 8.3 15.3H15.7C16.9 15.3 17.9 14.4 17.9 13.2C17.9 12.3 17.4 11.5 16.6 11.1C16.7 10.9 16.7 10.7 16.7 10.5C16.7 9.2 15.8 8.1 14.5 7.7C14.6 7.5 14.6 7.3 14.6 7.1C14.6 5.5 13.5 4.2 12 2.5Z" fill="#FFFDF7"/>' +
    '<path d="M8.5 15.3L12 22L15.5 15.3H8.5Z" fill="#F6C16C"/>' +
    '<path d="M9.7 17.4H14.3M10.8 19.5H13.2" stroke="#D99432" stroke-width="1.1" stroke-linecap="round"/>' +
    "</svg>";

  // 2. 雙口味：左右雙色漸層霜淇淋甜筒
  const ICE_CONE_DOUBLE_SVG =
    '<svg class="ice-marker-svg" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">' +
    '<path d="M12 2.5C10.5 4.2 9.4 5.5 9.4 7.1C9.4 7.3 9.4 7.5 9.5 7.7C8.2 8.1 7.3 9.2 7.3 10.5C7.3 10.7 7.3 10.9 7.4 11.1C6.6 11.5 6.1 12.3 6.1 13.2C6.1 14.4 7.1 15.3 8.3 15.3H12V2.5Z" fill="#FFFDF7"/>' +
    '<path d="M12 2.5C13.5 4.2 14.6 5.5 14.6 7.1C14.6 7.3 14.6 7.5 14.5 7.7C15.8 8.1 16.7 9.2 16.7 10.5C16.7 10.7 16.7 10.9 16.6 11.1C17.4 11.5 17.9 12.3 17.9 13.2C17.9 14.4 16.9 15.3 15.7 15.3H12V2.5Z" fill="#FDE68A"/>' +
    '<path d="M8.5 15.3L12 22L15.5 15.3H8.5Z" fill="#F6C16C"/>' +
    '<path d="M9.7 17.4H14.3M10.8 19.5H13.2" stroke="#C2781A" stroke-width="1.1" stroke-linecap="round"/>' +
    "</svg>";

  // 3. 特殊造型：圓潤蒙布朗／波浪造型霜淇淋甜筒
  const ICE_CONE_SPECIAL_SVG =
    '<svg class="ice-marker-svg" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">' +
    '<circle cx="12" cy="7.2" r="3.4" fill="#FFFDF7"/>' +
    '<circle cx="9.2" cy="11.4" r="3.1" fill="#FDE68A"/>' +
    '<circle cx="14.8" cy="11.4" r="3.1" fill="#FBCFE8"/>' +
    '<rect x="7.5" y="13.2" width="9" height="2.2" rx="1.1" fill="#FFFDF7"/>' +
    '<path d="M8.5 15.3L12 22L15.5 15.3H8.5Z" fill="#F6C16C"/>' +
    '<path d="M9.7 17.4H14.3M10.8 19.5H13.2" stroke="#D99432" stroke-width="1.1" stroke-linecap="round"/>' +
    "</svg>";

  const PIN_MINI_SVG =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M12 21s-6-5.2-6-10a6 6 0 1 1 12 0c0 4.8-6 10-6 10z"></path>' +
    '<circle cx="12" cy="11" r="2.1" fill="currentColor" stroke="none"></circle>' +
    "</svg>";

  const CONE_MINI_SVG =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" xmlns="http://www.w3.org/2000/svg">' +
    '<path d="M12 2.8C10.7 4.3 9.7 5.6 9.7 7.1C8.3 7.6 7.4 8.8 7.4 10.3C6.7 10.8 6.3 11.6 6.3 12.5C6.3 13.8 7.3 14.7 8.5 14.7H15.5C16.7 14.7 17.7 13.8 17.7 12.5C17.7 11.6 17.3 10.8 16.6 10.3C16.6 8.8 15.7 7.6 14.3 7.1C14.3 5.6 13.3 4.3 12 2.8Z" fill="#00893D"/>' +
    '<path d="M8.7 14.7L12 21.5L15.3 14.7H8.7Z" fill="#E39D34"/>' +
    "</svg>";

  const NAV_MINI_SVG =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' +
    '<polygon points="3 11 22 2 13 21 11 13 3 11"></polygon>' +
    "</svg>";

  const TYPE_FILTER_LABELS = {
    ALL: "全部",
    single: "單口味",
    double: "雙口味",
    special: "特殊造型",
    general: "一般販售",
  };

  /** 取得門市的標準化官方標籤集合 */
  function getStoreTagSet(store) {
    const tags = Array.isArray(store.ice_cream_tags) ? store.ice_cream_tags : [];
    return new Set(tags.map((t) => String(t).toLowerCase()));
  }

  /**
   * 決定門市在地圖上的代表圖標類型（優先凸顯最稀有的特殊造型 -> 雙口味 -> 單口味 -> 一般販售）
   */
  function getStoreVisualType(store) {
    const tags = getStoreTagSet(store);
    if (tags.has("famiice")) return "special";
    if (tags.has("twoice")) return "double";
    if (tags.has("icecream")) return "single";
    return "general";
  }

  /**
   * 判斷門市是否符合使用者選中的霜淇淋類型篩選。
   * 注意：同時擁有「雙口味 + 特殊造型」的門市，在選「雙口味」或「特殊造型」時都會顯示。
   */
  function matchesTypeFilter(store, filterType) {
    if (!filterType || filterType === "ALL") return true;
    const tags = getStoreTagSet(store);
    if (filterType === "single") return tags.has("icecream");
    if (filterType === "double") return tags.has("twoice");
    if (filterType === "special") return tags.has("famiice");
    if (filterType === "general") {
      return !tags.has("icecream") && !tags.has("twoice") && !tags.has("famiice");
    }
    return true;
  }

  /** 預先快取 4 種霜淇淋類型的 Leaflet divIcon，大幅提升地圖渲染效能 */
  let cachedMarkerIcons = null;
  function getMarkerIconByType(visualType) {
    if (!cachedMarkerIcons) {
      const specs = {
        single: { svg: ICE_CONE_SINGLE_SVG, badge: "1" },
        double: { svg: ICE_CONE_DOUBLE_SVG, badge: "2" },
        special: { svg: ICE_CONE_SPECIAL_SVG, badge: "★" },
        general: { svg: ICE_CONE_SINGLE_SVG, badge: "" },
      };
      cachedMarkerIcons = {};
      Object.keys(specs).forEach((key) => {
        const spec = specs[key];
        const badgeHtml = spec.badge
          ? `<span class="ice-marker-badge">${spec.badge}</span>`
          : "";
        cachedMarkerIcons[key] = L.divIcon({
          className: "ice-marker-wrapper",
          html: `<div class="ice-marker type-${key}">${spec.svg}${badgeHtml}</div>`,
          iconSize: [34, 34],
          iconAnchor: [17, 34],
          popupAnchor: [0, -32],
        });
      });
    }
    return cachedMarkerIcons[visualType] || cachedMarkerIcons.general;
  }

  /** 建立使用者所在位置的藍色圓點圖示 */
  function createUserDotIcon() {
    return L.divIcon({
      className: "user-dot-wrapper",
      html: '<div class="user-dot"></div>',
      iconSize: [18, 18],
      iconAnchor: [9, 9],
    });
  }

  // ============================================================================
  // 門市 Popup 卡片繪製與「縣市＋行政區」雙層篩選
  // ============================================================================

  /** 動態產生門市資訊視窗 HTML（若使用者已定位，會即時算入距離） */
  function buildPopupHtml(store) {
    const navUrl = buildGoogleMapsNavUrl(store);
    const iceType =
      store.ice_cream_type && store.ice_cream_type !== "未提供"
        ? `<div class="popup-type-chip">${CONE_MINI_SVG}<span>${escapeHtml(store.ice_cream_type)}</span></div>`
        : "";

    let distanceHtml = "";
    if (state.userLocation && store.lat != null && store.lng != null) {
      const dist = calcDistanceMeters(
        state.userLocation.lat,
        state.userLocation.lng,
        store.lat,
        store.lng
      );
      distanceHtml = `<p class="popup-distance">距離你約 ${escapeHtml(formatDistance(dist))}</p>`;
    }

    const badgeText =
      state.selectedCity === NEARBY_MODE_VALUE && store.city
        ? `${store.city} ${store.district}`
        : store.district;

    return `
      <div class="store-popup">
        <div class="popup-header">
          <h2 class="popup-name">${escapeHtml(store.name)}</h2>
          <span class="popup-district">${escapeHtml(badgeText)}</span>
        </div>
        <p class="popup-row">
          <span class="popup-row-icon" aria-hidden="true">${PIN_MINI_SVG}</span>
          <span>${escapeHtml(store.address || "未提供地址")}</span>
        </p>
        ${iceType}
        ${distanceHtml}
        <a
          class="nav-btn"
          href="${escapeHtml(navUrl)}"
          target="_blank"
          rel="noopener noreferrer"
        >
          ${NAV_MINI_SVG}
          <span>Google Maps 導航</span>
        </a>
      </div>
    `;
  }

  /** 將指定門市清單依各店霜淇淋類型繪製專屬圖標；fitBounds 為 true 時自動縮放視角 */
  function renderMarkers(stores, fitBounds) {
    state.markerLayer.clearLayers();
    const validLatLngs = [];

    stores.forEach((store) => {
      if (store.lat == null || store.lng == null) return;
      const latlng = [store.lat, store.lng];
      validLatLngs.push(latlng);

      // 依門市類型套用對應配色與角標（綠 1 單口味、橘 2 雙口味、紫 ★ 特殊造型、藍 一般）
      const visualType = getStoreVisualType(store);
      const marker = L.marker(latlng, {
        icon: getMarkerIconByType(visualType),
        title: `${store.name}（${store.ice_cream_type || "霜淇淋"}）`,
        // 特殊造型與雙口味稍微提高層級，重疊時優先露出方便辨識
        zIndexOffset: visualType === "special" ? 200 : visualType === "double" ? 100 : 0,
      });

      // 傳入函式而非靜態字串，確保使用者事後定位完成再點門市時也能即時顯示距離
      marker.bindPopup(() => buildPopupHtml(store), {
        maxWidth: 290,
        closeButton: true,
      });

      marker.addTo(state.markerLayer);
    });

    els.storeCountBadge.textContent = `${stores.length} 家`;

    if (fitBounds && validLatLngs.length > 0) {
      const bounds = L.latLngBounds(validLatLngs);
      state.map.fitBounds(bounds, {
        paddingTopLeft: [24, 170],    // 避開頂部三列浮動控制列
        paddingBottomRight: [24, 80], // 避開右下定位鈕
        maxZoom: 15,
      });
    }
  }

  /** 建立縣市下拉選單（支援全台灣 22 縣市與動態「我的附近」選項） */
  function populateCitySelect(includeNearbyOption) {
    const select = els.citySelect;
    select.innerHTML = "";

    if (includeNearbyOption) {
      const nearbyOpt = document.createElement("option");
      nearbyOpt.value = NEARBY_MODE_VALUE;
      nearbyOpt.textContent = "我的附近門市";
      select.appendChild(nearbyOpt);
    }

    const counts = {};
    state.stores.forEach((s) => {
      const c = s.city || "未分類";
      counts[c] = (counts[c] || 0) + 1;
    });

    state.citiesOrder.forEach((city) => {
      if (!counts[city]) return;
      const opt = document.createElement("option");
      opt.value = city;
      opt.textContent = `${city}（${counts[city]}）`;
      select.appendChild(opt);
    });
  }

  /** 依據目前選中的縣市，更新行政區下拉選單 */
  function populateDistrictSelectForCity(city) {
    const select = els.districtSelect;
    select.innerHTML = "";

    if (city === NEARBY_MODE_VALUE) {
      const opt = document.createElement("option");
      opt.value = "ALL";
      opt.textContent = "周邊 5 公里內";
      select.appendChild(opt);
      select.disabled = true;
      return;
    }

    select.disabled = false;
    const cityStores = state.stores.filter((s) => s.city === city);

    const allOption = document.createElement("option");
    allOption.value = "ALL";
    allOption.textContent = `全區（${cityStores.length} 家）`;
    select.appendChild(allOption);

    const counts = {};
    cityStores.forEach((store) => {
      const d = store.district || "未分類";
      counts[d] = (counts[d] || 0) + 1;
    });

    // 優先沿用官網行政區排序（相容全台灣版 city_districts 與舊版 areas_queried）
    const officialOrder =
      (state.dataset &&
        state.dataset.city_districts &&
        state.dataset.city_districts[city]) ||
      (state.dataset && state.dataset.areas_queried) ||
      [];

    const orderedDistricts = officialOrder.filter((d) => counts[d] > 0);
    Object.keys(counts).forEach((d) => {
      if (!orderedDistricts.includes(d)) {
        orderedDistricts.push(d);
      }
    });

    orderedDistricts.forEach((district) => {
      const opt = document.createElement("option");
      opt.value = district;
      opt.textContent = `${district}（${counts[district]} 家）`;
      select.appendChild(opt);
    });
  }

  /** 依目前的「縣市／行政區／附近模式」加上「霜淇淋類型」套用綜合篩選並重繪地圖 */
  function refreshVisibleStores(fitBounds, notifyEmpty) {
    let baseStores = [];
    if (state.selectedCity === NEARBY_MODE_VALUE && state.userLocation) {
      baseStores = getNearbyStores(
        state.userLocation.lat,
        state.userLocation.lng
      ).stores;
    } else {
      const cityStores = state.stores.filter((s) => s.city === state.selectedCity);
      baseStores =
        state.selectedDistrict === "ALL"
          ? cityStores
          : cityStores.filter((s) => s.district === state.selectedDistrict);
    }

    state.filteredStores = baseStores.filter((s) =>
      matchesTypeFilter(s, state.selectedType)
    );
    renderMarkers(state.filteredStores, fitBounds);

    if (notifyEmpty && state.filteredStores.length === 0 && state.selectedType !== "ALL") {
      const label = TYPE_FILTER_LABELS[state.selectedType] || state.selectedType;
      showToast(`此範圍目前沒有「${label}」門市，可點「全部」查看其他霜淇淋店。`, {
        type: "info",
        duration: 4000,
      });
    }
  }

  /** 切換縣市並重設行政區為全區 */
  function applyCityFilter(city, fitBounds) {
    state.selectedCity = city;
    state.selectedDistrict = "ALL";
    els.citySelect.value = city;
    populateDistrictSelectForCity(city);
    refreshVisibleStores(fitBounds, false);
  }

  /** 套用目前縣市內的行政區篩選並重新繪製標記 */
  function applyDistrictFilter(district, fitBounds) {
    state.selectedDistrict = district;
    refreshVisibleStores(fitBounds, true);
  }

  /** 套用霜淇淋類型篩選並更新按鈕選中外觀 */
  function applyTypeFilter(filterType) {
    state.selectedType = filterType;
    if (els.typeFilterRow) {
      els.typeFilterRow.querySelectorAll(".type-pill").forEach((btn) => {
        const active = btn.dataset.type === filterType;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      });
    }
    // 切換類型時維持目前地圖視角不亂跳，直接篩選眼前看到的門市
    refreshVisibleStores(false, true);
  }

  // ============================================================================
  // 跨全台灣 GPS 定位、自動找附近門市與手動點地圖備援模式
  // ============================================================================

  /**
   * 跨全台灣計算所有門市與目標座標的距離，回傳附近門市清單與最近的一間門市。
   * 規則：優先取半徑 5 公里內所有門市；若偏鄉／離島 5 公里內不足 15 家，自動補滿最近的 15 家。
   */
  function getNearbyStores(lat, lng) {
    const scored = [];
    state.stores.forEach((store) => {
      if (store.lat == null || store.lng == null) return;
      scored.push({
        store,
        distance: calcDistanceMeters(lat, lng, store.lat, store.lng),
      });
    });

    scored.sort((a, b) => a.distance - b.distance);
    const withinRadius = scored.filter((item) => item.distance <= NEARBY_RADIUS_METERS);
    const chosen =
      withinRadius.length >= NEARBY_MIN_STORES
        ? withinRadius
        : scored.slice(0, NEARBY_MIN_STORES);

    return {
      stores: chosen.map((item) => item.store),
      nearest: scored.length > 0 ? scored[0] : null,
      withinRadiusCount: withinRadius.length,
    };
  }

  /** 在地圖上標出使用者藍點與誤差光圈，跨全台自動切換顯示附近門市並平滑飛往該處 */
  function applyUserLocation(lat, lng, accuracyMeters, isManual) {
    state.userLocation = { lat, lng, accuracy: accuracyMeters || 0 };
    state.userLayer.clearLayers();

    // 繪製 GPS 定位誤差範圍半透明藍色光圈（上限 1500 公尺避免覆蓋整張地圖）
    if (accuracyMeters && accuracyMeters > 0) {
      L.circle([lat, lng], {
        radius: Math.min(accuracyMeters, 1500),
        color: "#1a73e8",
        weight: 1.5,
        fillColor: "#1a73e8",
        fillOpacity: 0.14,
        interactive: false,
      }).addTo(state.userLayer);
    }

    // 繪製使用者中心藍點
    L.marker([lat, lng], {
      icon: createUserDotIcon(),
      zIndexOffset: 900,
      interactive: false,
    }).addTo(state.userLayer);

    // 跨全台灣自動切換為「我的附近門市」模式（同時保留使用者目前的口味類型篩選）
    const nearby = getNearbyStores(lat, lng);
    populateCitySelect(true);
    state.selectedCity = NEARBY_MODE_VALUE;
    state.selectedDistrict = "ALL";
    els.citySelect.value = NEARBY_MODE_VALUE;
    populateDistrictSelectForCity(NEARBY_MODE_VALUE);
    refreshVisibleStores(false, false);

    state.map.flyTo([lat, lng], 15, {
      animate: true,
      duration: 1.1,
    });

    const prefix = isManual ? "已標記你的位置！" : "定位成功！";
    if (nearby.nearest) {
      showToast(
        `${prefix}最近門市：${nearby.nearest.store.name}（約 ${formatDistance(nearby.nearest.distance)}）`,
        { type: "success", duration: 5000 }
      );
    } else {
      showToast(prefix, { type: "success", duration: 3500 });
    }
  }

  /** 切換「手動點地圖設位置」模式的開關與提示橫幅 */
  function setManualPinMode(active) {
    state.manualPinMode = active;
    els.manualPinBanner.hidden = !active;
    els.map.classList.toggle("manual-pin-mode", active);
  }

  /** 處理右下角「尋找我附近的冰」按鈕點擊事件 */
  function handleLocateClick() {
    setManualPinMode(false);

    if (!navigator.geolocation) {
      showToast("此瀏覽器不支援 GPS 定位，可改用手動點地圖標記位置。", {
        type: "error",
        duration: 6000,
        actionLabel: "手動點地圖",
        onAction: () => setManualPinMode(true),
      });
      return;
    }

    const isFileProtocol = window.location.protocol === "file:";

    els.locateBtn.classList.add("is-loading");
    showToast("正在取得你的 GPS 位置…", { type: "info", duration: 10000 });

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        els.locateBtn.classList.remove("is-loading");
        applyUserLocation(
          pos.coords.latitude,
          pos.coords.longitude,
          pos.coords.accuracy,
          false
        );
      },
      (err) => {
        els.locateBtn.classList.remove("is-loading");
        // 依 W3C Geolocation 標準錯誤碼（1=拒權, 2=無訊號, 3=逾時）顯示友善中文說明
        let reason = "無法取得定位，請稍後再試。";
        if (err && err.code === 1) {
          reason = isFileProtocol
            ? "手機瀏覽器因安全限制，不允許本機檔案直接啟用 GPS；可改用「手動點地圖」或透過 HTTPS 網址開啟。"
            : "定位權限未開啟，請允許瀏覽器存取位置，或改用手動點地圖。";
        } else if (err && err.code === 2) {
          reason = "目前無法偵測 GPS 訊號，請確認裝置定位已開啟。";
        } else if (err && err.code === 3) {
          reason = "定位逾時，請移動到收訊較佳處再試一次。";
        }

        showToast(reason, {
          type: "error",
          duration: 7000,
          actionLabel: "手動點地圖",
          onAction: () => setManualPinMode(true),
        });
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 60000,
      }
    );
  }

  // ============================================================================
  // 資料載入與程式啟動流程
  // ============================================================================

  /**
   * 讀取門市 JSON：
   * - 單檔攜帶版（famicream_map_portable.html / docs/index.html）：直接讀內嵌的 window.FAMICREAM_DATA
   * - 開發版（index.html 搭配本地伺服器）：透過 fetch 讀取同目錄的 stores_taiwan.json
   */
  async function loadDataset() {
    if (window.FAMICREAM_DATA && Array.isArray(window.FAMICREAM_DATA.stores)) {
      return window.FAMICREAM_DATA;
    }

    const resp = await fetch(DEFAULT_DATA_URL, { cache: "no-store" });
    if (!resp.ok) {
      throw new Error(`無法載入門市資料（HTTP ${resp.status}）`);
    }
    return resp.json();
  }

  /** 綁定介面按鈕與雙層下拉選單互動事件 */
  function bindEvents() {
    els.citySelect.addEventListener("change", (evt) => {
      applyCityFilter(evt.target.value, true);
    });

    els.districtSelect.addEventListener("change", (evt) => {
      applyDistrictFilter(evt.target.value, true);
    });

    // 綁定霜淇淋類型篩選按鈕列（事件委派）
    if (els.typeFilterRow) {
      els.typeFilterRow.addEventListener("click", (evt) => {
        const pill = evt.target.closest(".type-pill");
        if (!pill || !pill.dataset.type) return;
        applyTypeFilter(pill.dataset.type);
      });
    }

    els.resetViewBtn.addEventListener("click", () => {
      renderMarkers(state.filteredStores, true);
    });

    els.locateBtn.addEventListener("click", handleLocateClick);

    els.cancelManualPinBtn.addEventListener("click", () => {
      setManualPinMode(false);
    });
  }

  /** 應用程式主入口：初始化地圖 -> 綁定事件 -> 載入全台灣資料並顯示預設縣市 */
  async function bootstrap() {
    initMap();
    bindEvents();

    try {
      const dataset = await loadDataset();
      state.dataset = dataset;
      state.stores = Array.isArray(dataset.stores) ? dataset.stores : [];

      // 整理縣市順序（優先沿用資料集 cities 清單，補上任何未列出的縣市）
      const citiesFromMeta = Array.isArray(dataset.cities) ? dataset.cities : [];
      const seenCities = new Set();
      state.citiesOrder = [];
      citiesFromMeta.forEach((c) => {
        if (c && !seenCities.has(c)) {
          seenCities.add(c);
          state.citiesOrder.push(c);
        }
      });
      state.stores.forEach((s) => {
        if (s.city && !seenCities.has(s.city)) {
          seenCities.add(s.city);
          state.citiesOrder.push(s.city);
        }
      });

      const scopeLabel = dataset.city || "全台灣";
      const updatedDate = formatUpdatedDate(dataset.updated_at);
      els.metaInfo.textContent = updatedDate
        ? `${scopeLabel}共 ${state.stores.length} 家｜更新：${updatedDate}`
        : `${scopeLabel}共 ${state.stores.length} 家官方門市`;

      populateCitySelect(false);

      // 預設先顯示高雄市（若資料內不含高雄市則顯示第一個縣市），維持輕快載入
      const initialCity = state.citiesOrder.includes(PREFERRED_DEFAULT_CITY)
        ? PREFERRED_DEFAULT_CITY
        : state.citiesOrder[0];

      if (initialCity) {
        applyCityFilter(initialCity, true);
      }
    } catch (err) {
      console.error(err);
      els.metaInfo.textContent = "資料載入失敗";
      showToast(
        "無法讀取門市 JSON 資料。若直接本機開啟開發版，請改開單一攜帶版 famicream_map_portable.html。",
        { type: "error", duration: 8000 }
      );
    }
  }

  bootstrap();
})();
