globalThis.SteamProfilePreview = globalThis.SteamProfilePreview || {};

const SPP_TABS = [
  { key: "backgrounds", label: "Backgrounds" },
  { key: "avatars", label: "Avatars" },
  { key: "frames", label: "Frames" },
];
const SPP_RESET_LABELS = {
  backgrounds: "Reset background",
  avatars: "Reset avatar",
  frames: "Reset frame",
};
const SPP_BACKGROUND_SOURCES = [
  { key: "all", label: "All", source: "" },
  { key: "points", label: "Points Shop", source: "Points Shop" },
  { key: "market", label: "Market", source: "Community Market" },
];
const SPP_SUMMARY_TYPES = [
  { key: "backgrounds", label: "Background" },
  { key: "avatars", label: "Avatar" },
  { key: "frames", label: "Frame" },
];
const SPP_VIRTUAL_COLUMN_MIN_WIDTH = 180;
const SPP_VIRTUAL_DEFAULT_ROW_HEIGHT = 199;
const SPP_VIRTUAL_MIN_RENDER_ROWS = 8;
const SPP_VIRTUAL_OVERSCAN_ROWS = 4;
const SPP_BUCKET_INITIAL_CHUNK_SIZE = 600;
const SPP_BUCKET_CHUNK_SIZE = 5000;

let sppModal = null;
let sppCatalog = null;
let sppActiveTab = "backgrounds";
let sppBackgroundSource = "all";
let sppQuery = "";
let sppScrollFrame = 0;
const sppBuckets = new Map();
const sppVirtual = {
  rowHeight: SPP_VIRTUAL_DEFAULT_ROW_HEIGHT,
  start: 0,
  end: 0,
};
const sppSelected = {
  backgrounds: "",
  avatars: "",
  frames: "",
};
const sppSelectedItemsByType = {
  backgrounds: null,
  avatars: null,
  frames: null,
};

function sppEscapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sppImageUrl(item) {
  return item.thumbnailUrl || item.previewUrl || "";
}

function sppPriceHtml(item) {
  if (item.pointCost) {
    return `<span class="spp-card-price">${sppEscapeHtml(item.pointCost)} pts</span>`;
  }

  if (item.marketPrice) {
    return `<span class="spp-card-price">${sppEscapeHtml(item.marketPrice)}</span>`;
  }

  return `<span class="spp-card-price">-</span>`;
}

function sppPriceText(item) {
  if (item?.pointCost) {
    return `${item.pointCost} pts`;
  }

  return item?.marketPrice || "-";
}

function sppParsePointCost(value) {
  const points = Number.parseInt(String(value || "").replace(/[^\d]/g, ""), 10);
  return Number.isFinite(points) ? points : 0;
}

function sppParseMarketPrice(value) {
  const text = String(value || "").trim();
  if (!text) {
    return null;
  }

  const match = text.match(/^([^\d.,+-]*)([-+]?\d[\d\s.,]*)([^\d.,]*)$/);
  if (!match) {
    return null;
  }

  const [, prefix, rawAmount, suffix] = match;
  const compactAmount = rawAmount.replace(/\s/g, "");
  const lastComma = compactAmount.lastIndexOf(",");
  const lastDot = compactAmount.lastIndexOf(".");
  const decimalIndex = Math.max(lastComma, lastDot);
  let normalizedAmount = compactAmount.replace(/[,.]/g, "");

  if (decimalIndex >= 0) {
    const integerPart = compactAmount.slice(0, decimalIndex).replace(/[,.]/g, "");
    const decimalPart = compactAmount.slice(decimalIndex + 1).replace(/[,.]/g, "");
    normalizedAmount = `${integerPart}.${decimalPart}`;
  }

  const amount = Number.parseFloat(normalizedAmount);
  if (!Number.isFinite(amount)) {
    return null;
  }

  return {
    amount,
    prefix: prefix.trim(),
    suffix: suffix.trim(),
  };
}

function sppFormatMarketTotal(total) {
  const amount = total.amount.toFixed(2);
  if (total.prefix) {
    return `${total.prefix}${amount}`;
  }

  if (total.suffix) {
    return `${amount} ${total.suffix}`;
  }

  return amount;
}

function sppSelectedItems() {
  if (!sppCatalog?.counts) {
    return SPP_SUMMARY_TYPES.map((type) => ({ ...type, item: null }));
  }

  return SPP_SUMMARY_TYPES.map((type) => {
    return { ...type, item: sppSelectedItemsByType[type.key] };
  });
}

function sppSummaryItemHtml(selected) {
  if (!selected.item) {
    return `
      <div class="spp-summary-row is-empty">
        <span>${sppEscapeHtml(selected.label)}</span>
        <span>Not selected</span>
        <span>-</span>
      </div>
    `;
  }

  return `
    <div class="spp-summary-row">
      <span>${sppEscapeHtml(selected.label)}</span>
      <span>${sppEscapeHtml(selected.item.name)}</span>
      <span>${sppEscapeHtml(sppPriceText(selected.item))}</span>
    </div>
  `;
}

function sppSummaryTotalsHtml(selectedItems) {
  const selected = selectedItems.map((entry) => entry.item).filter(Boolean);
  const pointTotal = selected.reduce((total, item) => total + sppParsePointCost(item.pointCost), 0);
  const marketTotals = new Map();

  for (const item of selected) {
    const price = sppParseMarketPrice(item.marketPrice);
    if (!price) {
      continue;
    }

    const key = `${price.prefix}|${price.suffix}`;
    const current = marketTotals.get(key) || { ...price, amount: 0 };
    current.amount += price.amount;
    marketTotals.set(key, current);
  }

  const marketTotalText = Array.from(marketTotals.values())
    .map(sppFormatMarketTotal)
    .join(" + ");

  return `
    <div class="spp-summary-totals">
      <span>Total points: <strong>${sppEscapeHtml(pointTotal)}</strong></span>
      <span>Market total: <strong>${sppEscapeHtml(marketTotalText || "-")}</strong></span>
    </div>
  `;
}

function sppSummaryHtml() {
  const selectedItems = sppSelectedItems();

  return `
    <div class="spp-summary-title">Selected items</div>
    <div class="spp-summary-list">
      ${selectedItems.map(sppSummaryItemHtml).join("")}
    </div>
    ${sppSummaryTotalsHtml(selectedItems)}
  `;
}

function sppPreviewHtml(item) {
  const imageUrl = sppImageUrl(item);

  if (item.type === "frames") {
    return `
      <div class="spp-card-preview spp-card-preview-frame">
        <div class="spp-frame-sample">
          <div class="spp-avatar-placeholder">?</div>
          ${imageUrl ? `<img src="${sppEscapeHtml(imageUrl)}" alt="" loading="lazy">` : ""}
        </div>
      </div>
    `;
  }

  if (item.videoWebm || item.videoMp4) {
    return `
      <div class="spp-card-preview">
        <video autoplay muted loop playsinline poster="${sppEscapeHtml(item.previewUrl || imageUrl)}">
          ${item.videoWebm ? `<source src="${sppEscapeHtml(item.videoWebm)}" type="video/webm">` : ""}
          ${item.videoMp4 ? `<source src="${sppEscapeHtml(item.videoMp4)}" type="video/mp4">` : ""}
        </video>
      </div>
    `;
  }

  return `
    <div class="spp-card-preview">
      ${imageUrl ? `<img src="${sppEscapeHtml(imageUrl)}" alt="" loading="lazy">` : ""}
    </div>
  `;
}

function sppCardHtml(item) {
  const selected = sppSelected[item.type] === item.id;

  return `
    <button
      type="button"
      class="spp-card${selected ? " is-selected" : ""}"
      data-spp-item-id="${sppEscapeHtml(item.id)}"
    >
      ${sppPreviewHtml(item)}
      <span class="spp-card-body">
        <span class="spp-card-title">${sppEscapeHtml(item.name)}</span>
        <span class="spp-card-meta">
          <span>${sppEscapeHtml(item.source)}</span>
          ${sppPriceHtml(item)}
        </span>
      </span>
    </button>
  `;
}

function sppTabButtonHtml(tab) {
  const count = sppCatalog?.counts?.[tab.key];
  const label = typeof count === "number" ? `${tab.label} (${count})` : tab.label;
  const active = sppActiveTab === tab.key;

  return `
    <button
      type="button"
      class="spp-tab${active ? " is-active" : ""}"
      data-spp-tab="${sppEscapeHtml(tab.key)}"
      aria-selected="${String(active)}"
      role="tab"
    >${sppEscapeHtml(label)}</button>
  `;
}

function sppBackgroundSourceCount(source) {
  if (!source) {
    return sppCatalog?.backgroundSourceCounts?.all;
  }

  const filter = SPP_BACKGROUND_SOURCES.find((candidate) => candidate.source === source);
  return sppCatalog?.backgroundSourceCounts?.[filter?.key];
}

function sppBackgroundSourceButtonHtml(filter) {
  const count = sppCatalog ? sppBackgroundSourceCount(filter.source) : null;
  const label = typeof count === "number" ? `${filter.label} (${count})` : filter.label;
  const active = sppBackgroundSource === filter.key;

  return `
    <button
      type="button"
      class="spp-subtab${active ? " is-active" : ""}"
      data-spp-background-source="${sppEscapeHtml(filter.key)}"
      aria-selected="${String(active)}"
      role="tab"
    >${sppEscapeHtml(label)}</button>
  `;
}

function sppActiveSourceKey() {
  if (sppActiveTab !== "backgrounds") {
    return "all";
  }

  return sppBackgroundSource;
}

function sppActiveQuery() {
  return sppQuery.trim().toLowerCase();
}

function sppBucketKey() {
  return [sppActiveTab, sppActiveSourceKey()].join("|");
}

function sppBucketParams(key) {
  const [type, sourceKey] = key.split("|");
  return { type, sourceKey };
}

function sppActiveBucket() {
  return sppBuckets.get(sppBucketKey()) || null;
}

function sppActiveItems() {
  const bucket = sppActiveBucket();
  if (!bucket) {
    return [];
  }

  const query = sppActiveQuery();
  if (!query) {
    return bucket.items;
  }

  return bucket.items.filter((item) => item.searchText.includes(query));
}

function sppKnownTotal() {
  const bucket = sppActiveBucket();
  if (bucket) {
    return sppActiveQuery() ? sppActiveItems().length : bucket.total;
  }

  if (sppActiveTab === "backgrounds") {
    return sppCatalog?.backgroundSourceCounts?.[sppActiveSourceKey()] || 0;
  }

  return sppCatalog?.counts?.[sppActiveTab] || 0;
}

function sppGrid() {
  return sppModal?.querySelector("[data-spp-grid]");
}

function sppResetVirtualScroll() {
  sppVirtual.start = 0;
  sppVirtual.end = 0;

  const grid = sppGrid();
  if (grid) {
    grid.scrollTop = 0;
  }
}

function sppGridColumnCount(grid) {
  const style = window.getComputedStyle(grid);
  const tracks = style.gridTemplateColumns
    .split(" ")
    .filter((track) => track && track !== "none");

  if (tracks.length) {
    return tracks.length;
  }

  const columnGap = Number.parseFloat(style.columnGap) || 0;
  return Math.max(
    1,
    Math.floor((grid.clientWidth + columnGap) / (SPP_VIRTUAL_COLUMN_MIN_WIDTH + columnGap))
  );
}

function sppVirtualWindow(itemCount, grid) {
  const columns = sppGridColumnCount(grid);
  const rowHeight = sppVirtual.rowHeight || SPP_VIRTUAL_DEFAULT_ROW_HEIGHT;
  const viewportHeight = grid.clientHeight || rowHeight * SPP_VIRTUAL_MIN_RENDER_ROWS;
  const totalRows = Math.ceil(itemCount / columns);
  const firstVisibleRow = Math.max(0, Math.floor(grid.scrollTop / rowHeight));
  const visibleRows = Math.max(
    SPP_VIRTUAL_MIN_RENDER_ROWS,
    Math.ceil(viewportHeight / rowHeight)
  );
  const startRow = Math.max(0, firstVisibleRow - SPP_VIRTUAL_OVERSCAN_ROWS);
  const endRow = Math.min(totalRows, firstVisibleRow + visibleRows + SPP_VIRTUAL_OVERSCAN_ROWS);

  return {
    start: startRow * columns,
    end: Math.min(itemCount, endRow * columns),
    topHeight: startRow * rowHeight,
    bottomHeight: Math.max(0, (totalRows - endRow) * rowHeight),
  };
}

function sppVirtualSpacerHtml(position, height) {
  if (height <= 1) {
    return "";
  }

  return `<div class="spp-virtual-spacer" data-spp-virtual-spacer="${position}" style="height: ${Math.round(height)}px"></div>`;
}

function sppUpdateVirtualMetrics(grid) {
  const firstCard = grid.querySelector(".spp-card");
  if (!firstCard) {
    return;
  }

  const style = window.getComputedStyle(grid);
  const rowGap = Number.parseFloat(style.rowGap) || 0;
  const height = firstCard.getBoundingClientRect().height;

  if (height > 0) {
    sppVirtual.rowHeight = height + rowGap;
  }
}

function sppFindItemById(id) {
  return sppActiveBucket()?.items.find((item) => item?.id === id) || null;
}

function sppApplyItem(item) {
  let applied = false;

  if (item.type === "backgrounds") {
    applied = globalThis.SteamProfilePreview.applyBackground(item);
  } else if (item.type === "avatars") {
    applied = globalThis.SteamProfilePreview.applyAvatar(item);
  } else if (item.type === "frames") {
    applied = globalThis.SteamProfilePreview.applyFrame(item);
  }

  if (!applied) {
    sppSetStatus(`Could not apply ${item.name}.`);
    return;
  }

  sppSelected[item.type] = item.id;
  sppSelectedItemsByType[item.type] = item;
  sppRender();
}

function sppResetActiveTab() {
  let reset = false;

  if (sppActiveTab === "backgrounds") {
    reset = globalThis.SteamProfilePreview.resetBackground();
  } else if (sppActiveTab === "avatars") {
    reset = globalThis.SteamProfilePreview.resetAvatar();
  } else if (sppActiveTab === "frames") {
    reset = globalThis.SteamProfilePreview.resetFrame();
  }

  if (!reset) {
    sppSetStatus("Nothing to reset for this category.");
    return;
  }

  sppSelected[sppActiveTab] = "";
  sppSelectedItemsByType[sppActiveTab] = null;
  sppRender();
}

function sppSetStatus(text) {
  const status = sppModal?.querySelector("[data-spp-status]");
  if (status) {
    status.textContent = text;
  }
}

function sppRenderItems(items, range, loadingMore = false) {
  const grid = sppGrid();
  if (!grid) {
    return;
  }

  const visibleItems = items.slice(range.start, range.end);
  if (!visibleItems.length) {
    grid.innerHTML = `<div class="spp-empty">${loadingMore ? "Loading items..." : "No items found."}</div>`;
    return;
  }

  sppVirtual.start = range.start;
  sppVirtual.end = range.end;

  grid.innerHTML = [
    sppVirtualSpacerHtml("top", range.topHeight),
    visibleItems.map(sppCardHtml).join(""),
    sppVirtualSpacerHtml("bottom", range.bottomHeight),
  ].join("");
  sppUpdateVirtualMetrics(grid);
}

function sppEnsureBucket(key, total = 0) {
  const bucket = sppBuckets.get(key);
  if (bucket) {
    if (total > bucket.total) {
      bucket.total = total;
    }
    return bucket;
  }

  const created = {
    items: [],
    total,
    loading: false,
    scheduled: false,
    complete: false,
  };
  sppBuckets.set(key, created);
  return created;
}

function sppScheduleBucketLoad(key) {
  const bucket = sppBuckets.get(key);
  if (!bucket || bucket.loading || bucket.scheduled || bucket.complete) {
    return;
  }

  bucket.scheduled = true;
  const run = () => {
    bucket.scheduled = false;
    sppLoadBucketChunk(key, { background: true });
  };

  if (window.requestIdleCallback) {
    window.requestIdleCallback(run, { timeout: 500 });
    return;
  }

  window.setTimeout(run, 50);
}

async function sppLoadBucketChunk(key, options = {}) {
  const bucket = sppEnsureBucket(key);
  if (bucket.loading || bucket.complete) {
    return;
  }

  try {
    bucket.loading = true;
    const { type, sourceKey } = sppBucketParams(key);
    const offset = bucket.items.length;
    const limit = offset ? SPP_BUCKET_CHUNK_SIZE : SPP_BUCKET_INITIAL_CHUNK_SIZE;
    const page = await globalThis.SteamProfilePreview.getCatalogItems({
      type,
      sourceKey,
      offset,
      limit,
      ensure: false,
    });

    bucket.items.push(...page.items);
    bucket.total = page.total;
    bucket.complete = bucket.items.length >= page.total || page.items.length === 0;
  } catch (error) {
    if (!options.background || key === sppBucketKey()) {
      sppSetStatus(`Could not load items: ${error?.message || error}`);
    }
    return;
  } finally {
    bucket.loading = false;
  }

  if (key === sppBucketKey()) {
    sppRender();
  }

  if (!bucket.complete) {
    sppScheduleBucketLoad(key);
  }
}

function sppLoadActiveBucket(key) {
  const total = sppKnownTotal();
  const bucket = sppEnsureBucket(key, total);

  if (!bucket.items.length) {
    sppLoadBucketChunk(key);
    return;
  }

  if (!bucket.complete && !bucket.loading) {
    sppScheduleBucketLoad(key);
  }
}

function sppEnsureVisibleItemsLoaded(key, range) {
  const bucket = sppActiveBucket();
  if (!bucket || bucket.complete || bucket.loading) {
    return;
  }

  if (range.end >= bucket.items.length - SPP_BUCKET_CHUNK_SIZE / 2) {
    sppLoadBucketChunk(key, { background: true });
  }
}

function sppStatusForItems(items, range, bucket) {
  const query = sppActiveQuery();
  if (!items.length && bucket.loading) {
    return `Loading ${bucket.total} items...`;
  }

  if (query && !bucket.complete) {
    return `${items.length} matches in ${bucket.items.length}/${bucket.total} loaded items.`;
  }

  if (!bucket.complete) {
    return `${bucket.items.length}/${bucket.total} items loaded. Showing ${range.start + 1}-${range.end}.`;
  }

  if (items.length > range.end - range.start) {
    return `${items.length} items found. Showing ${range.start + 1}-${range.end}.`;
  }

  return `${items.length} items found.`;
}

function sppRender() {
  if (!sppModal) {
    return;
  }

  const tabs = sppModal.querySelector("[data-spp-tabs]");
  const grid = sppGrid();
  const search = sppModal.querySelector("[data-spp-search]");
  const reset = sppModal.querySelector("[data-spp-reset]");
  const backgroundSources = sppModal.querySelector("[data-spp-background-sources]");
  const summary = sppModal.querySelector("[data-spp-summary]");

  tabs.innerHTML = SPP_TABS.map(sppTabButtonHtml).join("");
  backgroundSources.innerHTML = SPP_BACKGROUND_SOURCES.map(sppBackgroundSourceButtonHtml).join("");
  backgroundSources.hidden = sppActiveTab !== "backgrounds";
  reset.textContent = SPP_RESET_LABELS[sppActiveTab];
  reset.disabled = !sppSelected[sppActiveTab];
  summary.innerHTML = sppSummaryHtml();

  if (!sppCatalog) {
    grid.innerHTML = "";
    search.disabled = true;
    sppSetStatus("Loading catalog...");
    return;
  }

  search.disabled = false;
  const key = sppBucketKey();
  const bucket = sppActiveBucket();

  if (!bucket) {
    grid.innerHTML = "";
    sppSetStatus(`Loading ${sppKnownTotal()} items...`);
    sppLoadActiveBucket(key);
    return;
  }

  const items = sppActiveItems();
  const range = sppVirtualWindow(items.length, grid);
  sppEnsureVisibleItemsLoaded(key, range);
  sppSetStatus(sppStatusForItems(items, range, bucket));
  sppRenderItems(items, range, bucket.loading && !bucket.items.length);
}

function sppCreateModal() {
  const modal = document.createElement("div");
  modal.className = "spp-modal";
  modal.hidden = true;
  modal.innerHTML = `
    <div class="spp-backdrop" data-spp-close></div>
    <section class="spp-dialog" role="dialog" aria-modal="true" aria-labelledby="spp-modal-title">
      <header class="spp-header">
        <div>
          <div class="spp-kicker">Steam Profile Preview</div>
          <h2 id="spp-modal-title">Customize Profile</h2>
        </div>
        <button type="button" class="spp-close" data-spp-close aria-label="Close">x</button>
      </header>
      <div class="spp-toolbar">
        <div class="spp-tab-stack">
          <div class="spp-tabs" data-spp-tabs role="tablist" aria-label="Catalog category"></div>
          <div class="spp-subtabs" data-spp-background-sources role="tablist" aria-label="Background source"></div>
        </div>
        <div class="spp-tools">
          <button type="button" class="spp-reset" data-spp-reset disabled>Reset background</button>
          <label class="spp-search">
            <span>Search</span>
            <input type="search" data-spp-search placeholder="Search catalog" autocomplete="off" disabled>
          </label>
        </div>
      </div>
      <div class="spp-summary" data-spp-summary></div>
      <div class="spp-status" data-spp-status>Loading catalog...</div>
      <div class="spp-grid" data-spp-grid></div>
    </section>
  `;

  modal.addEventListener("click", (event) => {
    const closeButton = event.target.closest("[data-spp-close]");
    if (closeButton) {
      sppCloseModal();
      return;
    }

    const tabButton = event.target.closest("[data-spp-tab]");
    if (tabButton) {
      sppActiveTab = tabButton.dataset.sppTab;
      sppQuery = "";
      sppResetVirtualScroll();
      modal.querySelector("[data-spp-search]").value = "";
      sppRender();
      return;
    }

    const backgroundSourceButton = event.target.closest("[data-spp-background-source]");
    if (backgroundSourceButton) {
      sppBackgroundSource = backgroundSourceButton.dataset.sppBackgroundSource;
      sppResetVirtualScroll();
      sppRender();
      return;
    }

    const itemButton = event.target.closest("[data-spp-item-id]");
    if (itemButton) {
      const item = sppFindItemById(itemButton.dataset.sppItemId);
      if (item) {
        sppApplyItem(item);
      }
      return;
    }
  });

  modal.querySelector("[data-spp-reset]").addEventListener("click", sppResetActiveTab);

  modal.querySelector("[data-spp-search]").addEventListener("input", (event) => {
    sppQuery = event.target.value;
    sppResetVirtualScroll();
    sppRender();
  });

  modal.querySelector("[data-spp-grid]").addEventListener("scroll", () => {
    if (sppScrollFrame || !sppCatalog) {
      return;
    }

    sppScrollFrame = window.requestAnimationFrame(() => {
      sppScrollFrame = 0;

      const grid = sppGrid();
      if (!grid) {
        return;
      }

      const items = sppActiveItems();
      const range = sppVirtualWindow(items.length, grid);
      if (range.start !== sppVirtual.start || range.end !== sppVirtual.end) {
        sppRender();
      }
    });
  });

  return modal;
}

function sppEnsureModal() {
  if (!sppModal) {
    sppModal = sppCreateModal();
    document.documentElement.append(sppModal);
  }

  return sppModal;
}

function sppOpenModal() {
  const modal = sppEnsureModal();
  modal.hidden = false;
  document.documentElement.classList.add("spp-modal-open");
  sppRender();
  modal.querySelector("[data-spp-search]")?.focus();
}

function sppCloseModal() {
  if (!sppModal) {
    return;
  }

  sppModal.hidden = true;
  document.documentElement.classList.remove("spp-modal-open");
}

function sppSetCatalog(catalog) {
  sppCatalog = catalog;
  sppResetVirtualScroll();
  sppRender();
}

function sppSetError(error) {
  sppEnsureModal();
  sppSetStatus(`Could not load catalog: ${error?.message || error}`);
}

document.addEventListener("steam-profile-preview:open", sppOpenModal);
document.addEventListener("steam-profile-preview:catalog-loaded", (event) => {
  sppSetCatalog(event.detail);
});
document.addEventListener("steam-profile-preview:catalog-error", (event) => {
  sppSetError(event.detail);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && sppModal && !sppModal.hidden) {
    sppCloseModal();
  }
});

globalThis.SteamProfilePreview.openModal = sppOpenModal;
globalThis.SteamProfilePreview.closeModal = sppCloseModal;
