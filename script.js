const DATA_SOURCES = [
  {
    type: "backgrounds",
    source: "Community Market",
    url: "data/bg/market.json",
    key: "backgrounds",
  },
  {
    type: "backgrounds",
    source: "Points Shop",
    url: "data/bg/points.json",
    key: "backgrounds",
  },
  {
    type: "avatars",
    source: "Points Shop",
    url: "data/avatar/points.json",
    key: "avatars",
  },
  {
    type: "frames",
    source: "Points Shop",
    url: "data/frames/points.json",
    key: "frames",
  },
];

const TAB_LABELS = {
  backgrounds: "Backgrounds",
  avatars: "Avatars",
  frames: "Frames",
};

const RESET_LABELS = {
  backgrounds: "Reset background",
  avatars: "Reset avatar",
  frames: "Reset frame",
};

const BACKGROUND_SOURCES = {
  all: "All",
  points: "Points Shop",
  market: "Community Market",
};

const BACKGROUND_SOURCE_LABELS = {
  all: "All",
  points: "Points Shop",
  market: "Market",
};

const DEFAULT_AVATAR = "fef49e7fa7e1997310d705b2a6158ff8dc1cdfeb_full.jpg";
const COIN_IMAGE = "coin_single.png";
const VIRTUAL_COLUMN_MIN_WIDTH = 188;
const VIRTUAL_DEFAULT_ROW_HEIGHT = 177;
const VIRTUAL_OVERSCAN_ROWS = 4;
const VIRTUAL_MIN_RENDER_ROWS = 8;

const state = {
  activeTab: "backgrounds",
  backgroundSource: "points",
  query: "",
  loading: false,
  loaded: false,
  loadErrors: [],
  items: {
    backgrounds: [],
    avatars: [],
    frames: [],
  },
  selected: {
    backgrounds: "",
    avatars: "",
    frames: "",
  },
  virtual: {
    columns: 1,
    rowHeight: VIRTUAL_DEFAULT_ROW_HEIGHT,
    start: 0,
    end: 0,
  },
};

const elements = {
  openButton: document.querySelector("[data-open-customizer]"),
  modal: document.querySelector("[data-customizer-modal]"),
  closeButtons: document.querySelectorAll("[data-close-customizer]"),
  tabs: document.querySelectorAll("[data-customizer-tab]"),
  backgroundSourceTabs: document.querySelector("[data-background-source-tabs]"),
  backgroundSourceButtons: document.querySelectorAll("[data-background-source]"),
  resetButton: document.querySelector("[data-customizer-reset]"),
  search: document.querySelector("[data-customizer-search]"),
  status: document.querySelector("[data-customizer-status]"),
  receipt: document.querySelector("[data-customizer-receipt]"),
  grid: document.querySelector("[data-customizer-grid]"),
  profileBackground: document.querySelector("[data-preview-background]"),
  backgroundVideoLayer: document.querySelector("[data-preview-background-video]"),
  backgroundVideo: document.querySelector("[data-preview-background-video-player]"),
  avatar: document.querySelector("[data-preview-avatar]"),
  avatarFrame: document.querySelector("[data-preview-avatar-frame]"),
  avatarFrameHolder: document.querySelector("[data-preview-avatar-frame-holder]"),
  avatarFrameImage: document.querySelector("[data-preview-avatar-frame-image]"),
};

const defaults = {
  avatarSrc: elements.avatar.getAttribute("src") || DEFAULT_AVATAR,
  avatarSources: Array.from(elements.avatar.closest("picture")?.querySelectorAll("source") || []).map((source) => ({
    element: source,
    srcset: source.getAttribute("srcset") || "",
  })),
  background: {
    image: "",
    size: "",
    repeat: "",
    position: "",
  },
};

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function cssUrl(value) {
  return `url("${String(value).replace(/"/g, "%22")}")`;
}

async function fetchJson(source) {
  const response = await fetch(source.url, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`${source.url}: ${response.status}`);
  }
  return response.json();
}

function normalizeItem(rawItem, source) {
  const name =
    rawItem.title ||
    rawItem.name ||
    rawItem.market_hash_name ||
    rawItem.type ||
    "Untitled item";
  const previewUrl =
    rawItem.preview_url ||
    rawItem.image_large ||
    rawItem.thumbnail_url ||
    rawItem.thumnail_url ||
    "";
  const thumbnailUrl =
    rawItem.thumbnail_url ||
    rawItem.thumnail_url ||
    rawItem.image_small ||
    rawItem.preview_url ||
    "";
  const stableId = rawItem.id || rawItem.defid || rawItem.classid || `${source.url}-${name}`;

  return {
    id: `${source.type}:${source.source}:${stableId}`,
    type: source.type,
    source: source.source,
    name,
    previewUrl,
    thumbnailUrl,
    pointCost: rawItem.point_cost || "",
    marketPrice: rawItem.sale_price || rawItem.min_sell_price || "",
    animated: Boolean(rawItem.animated || rawItem.movie_webm || rawItem.movie_mp4),
    tiled: Boolean(rawItem.tiled),
    videoWebm: rawItem.movie_webm || rawItem.movie_webm_small || "",
    videoMp4: rawItem.movie_mp4 || rawItem.movie_mp4_small || "",
    searchText: [
      name,
      rawItem.description,
      rawItem.market_hash_name,
      rawItem.type,
      source.source,
      rawItem.point_cost,
      rawItem.sale_price,
      rawItem.min_sell_price,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase(),
  };
}

async function loadCatalog() {
  if (state.loaded || state.loading) {
    return;
  }

  state.loading = true;
  render();

  const results = await Promise.all(
    DATA_SOURCES.map(async (source) => {
      try {
        const data = await fetchJson(source);
        return { source, data };
      } catch (error) {
        return { source, error };
      }
    })
  );

  state.items = {
    backgrounds: [],
    avatars: [],
    frames: [],
  };
  state.loadErrors = [];

  for (const result of results) {
    if (result.error) {
      state.loadErrors.push(`${result.source.url}`);
      continue;
    }

    const rawItems = result.data?.[result.source.key];
    if (!Array.isArray(rawItems)) {
      state.loadErrors.push(`${result.source.url}`);
      continue;
    }

    state.items[result.source.type].push(
      ...rawItems.map((item) => normalizeItem(item, result.source))
    );
  }

  state.loaded = true;
  state.loading = false;
  render();
}

function openCustomizer() {
  elements.modal.classList.add("is-open");
  elements.modal.setAttribute("aria-hidden", "false");
  document.body.classList.add("customizer-open");
  elements.search.focus();
  loadCatalog();
}

function closeCustomizer() {
  elements.modal.classList.remove("is-open");
  elements.modal.setAttribute("aria-hidden", "true");
  document.body.classList.remove("customizer-open");
  elements.openButton.focus();
}

function resetVirtualScroll() {
  state.virtual.start = 0;
  state.virtual.end = 0;
  if (elements.grid) {
    elements.grid.scrollTop = 0;
  }
}

function setActiveTab(tab) {
  state.activeTab = tab;
  state.query = "";
  resetVirtualScroll();
  elements.search.value = "";
  elements.search.placeholder = `Search ${TAB_LABELS[tab].toLowerCase()}`;
  render();
}

function setBackgroundSource(source) {
  state.backgroundSource = source;
  state.query = "";
  resetVirtualScroll();
  elements.search.value = "";
  render();
}

function itemPriceHtml(item) {
  if (item.pointCost) {
    return `
      <span class="customizer-price">
        <img src="${COIN_IMAGE}" alt="">
        <span>${escapeHtml(item.pointCost)}</span>
      </span>
    `;
  }

  if (item.marketPrice) {
    return `<span class="customizer-price">${escapeHtml(item.marketPrice)}</span>`;
  }

  return `<span class="customizer-price">-</span>`;
}

function parsePointCost(item) {
  const value = String(item.pointCost || "").replace(/[^\d]/g, "");
  return value ? Number(value) : 0;
}

function marketPriceInfo(item) {
  if (!item.marketPrice) {
    return null;
  }

  const value = String(item.marketPrice).trim();
  const match = value.match(/^([^\d.,-]*)([\d.,]+)(.*)$/);
  if (!match) {
    return { raw: value, amount: Number.NaN, prefix: "", suffix: "" };
  }

  return {
    raw: value,
    amount: Number(match[2].replace(/,/g, "")),
    prefix: match[1] || "",
    suffix: match[3] || "",
  };
}

function receiptPriceHtml(item) {
  if (item.pointCost) {
    return `
      <span class="customizer-price">
        <img src="${COIN_IMAGE}" alt="">
        <span>${escapeHtml(item.pointCost)}</span>
      </span>
    `;
  }

  if (item.marketPrice) {
    return `<span class="customizer-price">${escapeHtml(item.marketPrice)}</span>`;
  }

  return `<span class="customizer-receipt-muted">-</span>`;
}

function selectedItems() {
  return Object.entries(state.selected)
    .map(([type, id]) => {
      if (!id) {
        return null;
      }

      const item = state.items[type].find((candidate) => candidate.id === id);
      return item ? { type, item } : null;
    })
    .filter(Boolean);
}

function previewHtml(item) {
  const imageUrl = item.thumbnailUrl || item.previewUrl;

  if (item.type === "backgrounds") {
    if (item.videoWebm || item.videoMp4) {
      return `
        <div class="customizer-item-preview customizer-item-preview--background">
          <video autoplay muted loop playsinline poster="${escapeHtml(item.previewUrl || imageUrl)}">
            ${item.videoWebm ? `<source src="${escapeHtml(item.videoWebm)}" type="video/webm">` : ""}
            ${item.videoMp4 ? `<source src="${escapeHtml(item.videoMp4)}" type="video/mp4">` : ""}
          </video>
        </div>
      `;
    }

    return `
      <div class="customizer-item-preview customizer-item-preview--background">
        ${imageUrl ? `<img src="${escapeHtml(imageUrl)}" alt="" loading="lazy">` : ""}
      </div>
    `;
  }

  if (item.type === "avatars") {
    return `
      <div class="customizer-item-preview customizer-item-preview--avatar">
        <div class="customizer-avatar-sample">
          <img src="${escapeHtml(imageUrl)}" alt="" loading="lazy">
        </div>
      </div>
    `;
  }

  return `
    <div class="customizer-item-preview customizer-item-preview--frame">
      <div class="customizer-frame-sample">
        <img class="customizer-avatar-base" src="${DEFAULT_AVATAR}" alt="">
        <img class="customizer-frame-overlay" src="${escapeHtml(imageUrl)}" alt="" loading="lazy">
      </div>
    </div>
  `;
}

function itemCardHtml(item) {
  const selectedClass = state.selected[item.type] === item.id ? " is-selected" : "";

  return `
    <button type="button" class="customizer-item${selectedClass}" data-customizer-item="${escapeHtml(item.id)}">
      ${previewHtml(item)}
      <div class="customizer-item-body">
        <div class="customizer-item-title">${escapeHtml(item.name)}</div>
        <div class="customizer-item-meta">
          <span class="customizer-item-source">${escapeHtml(item.source)}</span>
          ${itemPriceHtml(item)}
        </div>
      </div>
    </button>
  `;
}

function activeItems() {
  const query = state.query.trim().toLowerCase();
  let items = state.items[state.activeTab] || [];

  if (state.activeTab === "backgrounds" && state.backgroundSource !== "all") {
    const sourceName = BACKGROUND_SOURCES[state.backgroundSource];
    items = items.filter((item) => item.source === sourceName);
  }

  if (!query) {
    return items;
  }

  return items.filter((item) => item.searchText.includes(query));
}

function gridColumnCount() {
  const style = window.getComputedStyle(elements.grid);
  const tracks = style.gridTemplateColumns
    .split(" ")
    .filter((track) => track && track !== "none");

  if (tracks.length) {
    return tracks.length;
  }

  const columnGap = Number.parseFloat(style.columnGap) || 0;
  return Math.max(1, Math.floor((elements.grid.clientWidth + columnGap) / (VIRTUAL_COLUMN_MIN_WIDTH + columnGap)));
}

function updateVirtualMetrics() {
  state.virtual.columns = gridColumnCount();

  const firstCard = elements.grid.querySelector(".customizer-item");
  if (!firstCard) {
    return;
  }

  const style = window.getComputedStyle(elements.grid);
  const rowGap = Number.parseFloat(style.rowGap) || 0;
  const cardHeight = firstCard.getBoundingClientRect().height;

  if (cardHeight > 0) {
    state.virtual.rowHeight = cardHeight + rowGap;
  }
}

function virtualWindow(items) {
  const columns = gridColumnCount();
  const rowHeight = state.virtual.rowHeight || VIRTUAL_DEFAULT_ROW_HEIGHT;
  const viewportHeight = elements.grid.clientHeight || rowHeight * VIRTUAL_MIN_RENDER_ROWS;
  const totalRows = Math.ceil(items.length / columns);
  const firstVisibleRow = Math.max(0, Math.floor(elements.grid.scrollTop / rowHeight));
  const visibleRows = Math.max(VIRTUAL_MIN_RENDER_ROWS, Math.ceil(viewportHeight / rowHeight));
  const startRow = Math.max(0, firstVisibleRow - VIRTUAL_OVERSCAN_ROWS);
  const endRow = Math.min(totalRows, firstVisibleRow + visibleRows + VIRTUAL_OVERSCAN_ROWS);

  return {
    columns,
    start: startRow * columns,
    end: Math.min(items.length, endRow * columns),
    topHeight: startRow * rowHeight,
    bottomHeight: Math.max(0, (totalRows - endRow) * rowHeight),
  };
}

function virtualSpacerHtml(position, height) {
  if (height <= 1) {
    return "";
  }

  return `<div class="customizer-virtual-spacer" data-virtual-spacer="${position}" style="height: ${Math.round(height)}px"></div>`;
}

function renderTabs() {
  elements.tabs.forEach((tabButton) => {
    const tab = tabButton.dataset.customizerTab;
    const isActive = tab === state.activeTab;
    const count = state.items[tab]?.length || 0;

    tabButton.classList.toggle("is-active", isActive);
    tabButton.setAttribute("aria-selected", String(isActive));
    tabButton.textContent = state.loaded ? `${TAB_LABELS[tab]} (${count})` : TAB_LABELS[tab];
  });

  elements.resetButton.textContent = RESET_LABELS[state.activeTab];
  elements.resetButton.disabled = !state.selected[state.activeTab];

  elements.backgroundSourceTabs.hidden = state.activeTab !== "backgrounds";
  elements.backgroundSourceButtons.forEach((sourceButton) => {
    const source = sourceButton.dataset.backgroundSource;
    const isActive = source === state.backgroundSource;
    const sourceName = BACKGROUND_SOURCES[source];
    const count = source === "all"
      ? state.items.backgrounds.length
      : state.items.backgrounds.filter((item) => item.source === sourceName).length;

    sourceButton.classList.toggle("is-active", isActive);
    sourceButton.setAttribute("aria-selected", String(isActive));
    sourceButton.textContent = state.loaded
      ? `${BACKGROUND_SOURCE_LABELS[source]} (${count})`
      : BACKGROUND_SOURCE_LABELS[source];
  });
}

function renderStatus(items, range) {
  if (state.loading) {
    elements.status.textContent = "Loading items...";
    return;
  }

  if (!state.loaded) {
    elements.status.textContent = "";
    return;
  }

  if (state.loadErrors.length && !items.length) {
    elements.status.textContent = "Could not load local JSON data. Start this page through a local web server.";
    return;
  }

  const label = TAB_LABELS[state.activeTab].toLowerCase();
  const errorNote = state.loadErrors.length ? ` Some data files failed to load.` : "";
  const showingText = items.length > range.count
    ? ` Showing ${range.start + 1}-${range.end}.`
    : "";
  elements.status.textContent = `${items.length} ${label} found.${showingText}${errorNote}`;
}

function renderReceipt() {
  const selections = selectedItems();

  if (!selections.length) {
    elements.receipt.innerHTML = `
      <div class="customizer-receipt-empty">No items selected</div>
    `;
    return;
  }

  let pointTotal = 0;
  const marketTotals = new Map();

  const rows = selections.map(({ type, item }) => {
    pointTotal += parsePointCost(item);

    const marketInfo = marketPriceInfo(item);
    if (marketInfo && Number.isFinite(marketInfo.amount)) {
      const key = `${marketInfo.prefix}|${marketInfo.suffix}`;
      const existing = marketTotals.get(key) || { ...marketInfo, amount: 0 };
      existing.amount += marketInfo.amount;
      marketTotals.set(key, existing);
    }

    return `
      <div class="customizer-receipt-row">
        <span class="customizer-receipt-category">${escapeHtml(TAB_LABELS[type])}</span>
        <span class="customizer-receipt-name">${escapeHtml(item.name)}</span>
        <span class="customizer-receipt-price">${receiptPriceHtml(item)}</span>
      </div>
    `;
  });

  const marketTotalHtml = Array.from(marketTotals.values())
    .map((total) => `${escapeHtml(total.prefix)}${total.amount.toFixed(2)}${escapeHtml(total.suffix)}`)
    .join(" + ");

  const totals = [];
  if (pointTotal > 0) {
    totals.push(`
      <span class="customizer-price">
        <img src="${COIN_IMAGE}" alt="">
        <span>${pointTotal}</span>
      </span>
    `);
  }
  if (marketTotalHtml) {
    totals.push(`<span>${marketTotalHtml}</span>`);
  }

  elements.receipt.innerHTML = `
    <div class="customizer-receipt-title">Selected items</div>
    <div class="customizer-receipt-rows">
      ${rows.join("")}
    </div>
    <div class="customizer-receipt-total">
      <span>Total</span>
      <span>${totals.join(" + ") || "-"}</span>
    </div>
  `;
}

function render() {
  const items = activeItems();
  const range = virtualWindow(items);
  const visibleItems = items.slice(range.start, range.end);

  renderTabs();
  renderStatus(items, {
    start: range.start,
    end: range.end,
    count: visibleItems.length,
  });
  renderReceipt();

  if (state.loading) {
    elements.grid.innerHTML = "";
    return;
  }

  state.virtual.columns = range.columns;
  state.virtual.start = range.start;
  state.virtual.end = range.end;

  if (!items.length) {
    elements.grid.innerHTML = "";
    return;
  }

  elements.grid.innerHTML = [
    virtualSpacerHtml("top", range.topHeight),
    visibleItems.map(itemCardHtml).join(""),
    virtualSpacerHtml("bottom", range.bottomHeight),
  ].join("");
  updateVirtualMetrics();
}

function findItemById(id) {
  for (const items of Object.values(state.items)) {
    const found = items.find((item) => item.id === id);
    if (found) {
      return found;
    }
  }
  return null;
}

function applyBackground(item) {
  if (!item.previewUrl) {
    return;
  }

  elements.profileBackground.style.setProperty("--preview-profile-background", cssUrl(item.previewUrl));
  elements.profileBackground.style.setProperty(
    "--preview-profile-background-size",
    item.tiled ? "auto" : "max(1920px, 100%) auto"
  );
  elements.profileBackground.style.setProperty(
    "--preview-profile-background-repeat",
    item.tiled ? "repeat" : "no-repeat"
  );
  elements.profileBackground.style.setProperty("--preview-profile-background-position", "center top");

  if (item.videoWebm || item.videoMp4) {
    elements.backgroundVideo.innerHTML = "";
    elements.backgroundVideo.poster = item.previewUrl;

    if (item.videoWebm) {
      const source = document.createElement("source");
      source.src = item.videoWebm;
      source.type = "video/webm";
      elements.backgroundVideo.append(source);
    }

    if (item.videoMp4) {
      const source = document.createElement("source");
      source.src = item.videoMp4;
      source.type = "video/mp4";
      elements.backgroundVideo.append(source);
    }

    elements.backgroundVideoLayer.hidden = false;
    elements.backgroundVideo.load();
    elements.backgroundVideo.play().catch(() => {});
    return;
  }

  elements.backgroundVideo.pause();
  elements.backgroundVideo.removeAttribute("poster");
  elements.backgroundVideo.innerHTML = "";
  elements.backgroundVideoLayer.hidden = true;
}

function applyAvatar(item) {
  const avatarUrl = item.thumbnailUrl || item.previewUrl;
  const staticUrl = item.previewUrl || avatarUrl;

  if (!avatarUrl) {
    return;
  }

  const picture = elements.avatar.closest("picture");
  const sources = picture ? picture.querySelectorAll("source") : [];

  sources.forEach((source) => {
    source.srcset = source.media?.includes("prefers-reduced-motion") ? staticUrl : avatarUrl;
  });

  elements.avatar.src = avatarUrl;
}

function applyFrame(item) {
  const frameUrl = item.animated
    ? item.thumbnailUrl || item.previewUrl
    : item.previewUrl || item.thumbnailUrl;
  if (!frameUrl) {
    return;
  }
  elements.avatarFrame.classList.add("has-preview-avatar-frame");
  elements.avatarFrameHolder.hidden = false;
  elements.avatarFrameImage.src = frameUrl;
}

function resetBackground() {
  for (const [property, value] of Object.entries(defaults.background)) {
    const cssProperty = `--preview-profile-background-${property}`;
    if (property === "image") {
      elements.profileBackground.style.removeProperty("--preview-profile-background");
      continue;
    }

    if (value) {
      elements.profileBackground.style.setProperty(cssProperty, value);
    } else {
      elements.profileBackground.style.removeProperty(cssProperty);
    }
  }

  elements.backgroundVideo.pause();
  elements.backgroundVideo.removeAttribute("poster");
  elements.backgroundVideo.innerHTML = "";
  elements.backgroundVideoLayer.hidden = true;
}

function resetAvatar() {
  defaults.avatarSources.forEach(({ element, srcset }) => {
    element.setAttribute("srcset", srcset);
  });
  elements.avatar.src = defaults.avatarSrc;
}

function resetFrame() {
  elements.avatarFrameImage.removeAttribute("src");
  elements.avatarFrameHolder.hidden = true;
  elements.avatarFrame.classList.remove("has-preview-avatar-frame");
}

function resetActiveCategory() {
  state.selected[state.activeTab] = "";

  if (state.activeTab === "backgrounds") {
    resetBackground();
  } else if (state.activeTab === "avatars") {
    resetAvatar();
  } else if (state.activeTab === "frames") {
    resetFrame();
  }

  render();
}

function applyItem(item) {
  state.selected[item.type] = item.id;

  if (item.type === "backgrounds") {
    applyBackground(item);
  } else if (item.type === "avatars") {
    applyAvatar(item);
  } else if (item.type === "frames") {
    applyFrame(item);
  }

  render();
}

elements.openButton.addEventListener("click", openCustomizer);

elements.closeButtons.forEach((button) => {
  button.addEventListener("click", closeCustomizer);
});

elements.tabs.forEach((tabButton) => {
  tabButton.addEventListener("click", () => {
    setActiveTab(tabButton.dataset.customizerTab);
  });
});

elements.backgroundSourceButtons.forEach((sourceButton) => {
  sourceButton.addEventListener("click", () => {
    setBackgroundSource(sourceButton.dataset.backgroundSource);
  });
});

elements.search.addEventListener("input", (event) => {
  state.query = event.target.value;
  resetVirtualScroll();
  render();
});

elements.resetButton.addEventListener("click", resetActiveCategory);

let virtualScrollFrame = 0;

elements.grid.addEventListener("scroll", () => {
  if (virtualScrollFrame || state.loading) {
    return;
  }

  virtualScrollFrame = window.requestAnimationFrame(() => {
    virtualScrollFrame = 0;

    const items = activeItems();
    const range = virtualWindow(items);
    if (range.start !== state.virtual.start || range.end !== state.virtual.end) {
      render();
    }
  });
});

elements.grid.addEventListener("click", (event) => {
  const itemButton = event.target.closest("[data-customizer-item]");
  if (!itemButton) {
    return;
  }

  const item = findItemById(itemButton.dataset.customizerItem);
  if (item) {
    applyItem(item);
  }
});

elements.grid.addEventListener(
  "error",
  (event) => {
    const preview = event.target.closest(".customizer-item-preview");
    if (preview) {
      preview.classList.add("is-empty");
    }
  },
  true
);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && elements.modal.classList.contains("is-open")) {
    closeCustomizer();
  }
});
