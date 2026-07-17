(function () {
  const SPP = globalThis.SteamProfilePreview = globalThis.SteamProfilePreview || {};

  const TABS = [
    { key: "backgrounds", label: "Backgrounds" },
    { key: "avatars", label: "Avatars" },
    { key: "frames", label: "Frames" },
    { key: "miniProfiles", label: "Mini Profiles" },
  ];
  const RESET_LABELS = {
    backgrounds: "Reset background",
    avatars: "Reset avatar",
    frames: "Reset frame",
    miniProfiles: "Reset mini-profile",
  };
  const BACKGROUND_SOURCES = [
    { key: "all", label: "All", source: "" },
    { key: "points", label: "Points Shop", source: "Points Shop" },
    { key: "market", label: "Market", source: "Community Market" },
  ];
  const SUMMARY_TYPES = [
    { key: "backgrounds", label: "Background" },
    { key: "avatars", label: "Avatar" },
    { key: "frames", label: "Frame" },
    { key: "miniProfiles", label: "Mini Profile" },
  ];

  const VIRTUAL_COLUMN_MIN_WIDTH = 180;
  const VIRTUAL_DEFAULT_ROW_HEIGHT = 199;
  const VIRTUAL_MIN_RENDER_ROWS = 8;
  const VIRTUAL_OVERSCAN_ROWS = 4;
  const BUCKET_INITIAL_CHUNK_SIZE = 600;
  const BUCKET_CHUNK_SIZE = 5000;

  let modal = null;
  let catalog = null;
  let catalogError = null;
  let catalogRequest = null;
  let activeTab = "backgrounds";
  let backgroundSource = "points";
  let query = "";
  let scrollFrame = 0;

  const buckets = new Map();
  const virtualState = {
    rowHeight: VIRTUAL_DEFAULT_ROW_HEIGHT,
    start: 0,
    end: 0,
  };
  const selected = {
    backgrounds: "",
    avatars: "",
    frames: "",
    miniProfiles: "",
  };
  const selectedItemsByType = {
    backgrounds: null,
    avatars: null,
    frames: null,
    miniProfiles: null,
  };

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function imageUrl(item) {
    return item.thumbnailUrl || item.previewUrl || "";
  }

  function priceHtml(item) {
    if (item.pointCost) {
      return `<span class="spp-card-price">${escapeHtml(item.pointCost)} pts</span>`;
    }

    if (item.marketPrice) {
      return `<span class="spp-card-price">${escapeHtml(item.marketPrice)}</span>`;
    }

    return `<span class="spp-card-price">-</span>`;
  }

  function priceText(item) {
    if (item?.pointCost) {
      return `${item.pointCost} pts`;
    }

    return item?.marketPrice || "-";
  }

  function parsePointCost(value) {
    const points = Number.parseInt(String(value || "").replace(/[^\d]/g, ""), 10);
    return Number.isFinite(points) ? points : 0;
  }

  function parseMarketPrice(value) {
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

  function formatMarketTotal(total) {
    const amount = total.amount.toFixed(2);
    if (total.prefix) {
      return `${total.prefix}${amount}`;
    }

    if (total.suffix) {
      return `${amount} ${total.suffix}`;
    }

    return amount;
  }

  function selectedItems() {
    return SUMMARY_TYPES.map((type) => ({ ...type, item: selectedItemsByType[type.key] }));
  }

  function summaryItemHtml(entry) {
    if (!entry.item) {
      return `
        <div class="spp-summary-row is-empty">
          <span>${escapeHtml(entry.label)}</span>
          <span>Not selected</span>
          <span>-</span>
        </div>
      `;
    }

    return `
      <div class="spp-summary-row">
        <span>${escapeHtml(entry.label)}</span>
        <span>${escapeHtml(entry.item.name)}</span>
        <span>${escapeHtml(priceText(entry.item))}</span>
      </div>
    `;
  }

  function summaryTotalsHtml(entries) {
    const picked = entries.map((entry) => entry.item).filter(Boolean);
    const pointTotal = picked.reduce((total, item) => total + parsePointCost(item.pointCost), 0);
    const marketTotals = new Map();

    for (const item of picked) {
      const price = parseMarketPrice(item.marketPrice);
      if (!price) {
        continue;
      }

      const key = `${price.prefix}|${price.suffix}`;
      const current = marketTotals.get(key) || { ...price, amount: 0 };
      current.amount += price.amount;
      marketTotals.set(key, current);
    }

    const marketTotalText = Array.from(marketTotals.values())
      .map(formatMarketTotal)
      .join(" + ");

    return `
      <div class="spp-summary-totals">
        <span>Total points: <strong>${escapeHtml(pointTotal)}</strong></span>
        <span>Market total: <strong>${escapeHtml(marketTotalText || "-")}</strong></span>
      </div>
    `;
  }

  function summaryHtml() {
    const entries = selectedItems();

    return `
      <div class="spp-summary-title">Selected items</div>
      <div class="spp-summary-list">
        ${entries.map(summaryItemHtml).join("")}
      </div>
      ${summaryTotalsHtml(entries)}
    `;
  }

  function previewHtml(item) {
    const url = imageUrl(item);

    if (item.type === "frames") {
      return `
        <div class="spp-card-preview spp-card-preview-frame">
          <div class="spp-frame-sample">
            <div class="spp-avatar-placeholder">?</div>
            ${url ? `<img src="${escapeHtml(url)}" alt="" loading="lazy">` : ""}
          </div>
        </div>
      `;
    }

    if (item.videoWebm || item.videoMp4) {
      return `
        <div class="spp-card-preview">
          <video autoplay muted loop playsinline poster="${escapeHtml(item.previewUrl || url)}">
            ${item.videoWebm ? `<source src="${escapeHtml(item.videoWebm)}" type="video/webm">` : ""}
            ${item.videoMp4 ? `<source src="${escapeHtml(item.videoMp4)}" type="video/mp4">` : ""}
          </video>
        </div>
      `;
    }

    return `
      <div class="spp-card-preview">
        ${url ? `<img src="${escapeHtml(url)}" alt="" loading="lazy">` : ""}
      </div>
    `;
  }

  function cardHtml(item) {
    const isSelected = selected[item.type] === item.id;

    return `
      <button
        type="button"
        class="spp-card${isSelected ? " is-selected" : ""}"
        data-spp-item-id="${escapeHtml(item.id)}"
      >
        ${previewHtml(item)}
        <span class="spp-card-body">
          <span class="spp-card-title">${escapeHtml(item.name)}</span>
          <span class="spp-card-meta">
            <span>${escapeHtml(item.source)}</span>
            ${priceHtml(item)}
          </span>
        </span>
      </button>
    `;
  }

  function tabButtonHtml(tab) {
    const count = catalog?.counts?.[tab.key];
    const label = typeof count === "number" ? `${tab.label} (${count})` : tab.label;
    const isActive = activeTab === tab.key;

    return `
      <button
        type="button"
        class="spp-tab${isActive ? " is-active" : ""}"
        data-spp-tab="${escapeHtml(tab.key)}"
        aria-selected="${String(isActive)}"
        role="tab"
      >${escapeHtml(label)}</button>
    `;
  }

  function backgroundSourceCount(source) {
    if (!source) {
      return catalog?.backgroundSourceCounts?.all;
    }

    const filter = BACKGROUND_SOURCES.find((candidate) => candidate.source === source);
    return catalog?.backgroundSourceCounts?.[filter?.key];
  }

  function backgroundSourceButtonHtml(filter) {
    const count = catalog ? backgroundSourceCount(filter.source) : null;
    const label = typeof count === "number" ? `${filter.label} (${count})` : filter.label;
    const isActive = backgroundSource === filter.key;

    return `
      <button
        type="button"
        class="spp-subtab${isActive ? " is-active" : ""}"
        data-spp-background-source="${escapeHtml(filter.key)}"
        aria-selected="${String(isActive)}"
        role="tab"
      >${escapeHtml(label)}</button>
    `;
  }

  function activeSourceKey() {
    if (activeTab !== "backgrounds") {
      return "all";
    }

    return backgroundSource;
  }

  function activeQuery() {
    return query.trim().toLowerCase();
  }

  function bucketKey() {
    return [activeTab, activeSourceKey()].join("|");
  }

  function bucketParams(key) {
    const [type, sourceKey] = key.split("|");
    return { type, sourceKey };
  }

  function activeBucket() {
    return buckets.get(bucketKey()) || null;
  }

  function activeItems() {
    const bucket = activeBucket();
    if (!bucket) {
      return [];
    }

    const search = activeQuery();
    if (!search) {
      return bucket.items;
    }

    return bucket.items.filter((item) => item.searchText.includes(search));
  }

  function knownTotal() {
    const bucket = activeBucket();
    if (bucket) {
      return activeQuery() ? activeItems().length : bucket.total;
    }

    if (activeTab === "backgrounds") {
      return catalog?.backgroundSourceCounts?.[activeSourceKey()] || 0;
    }

    return catalog?.counts?.[activeTab] || 0;
  }

  function gridElement() {
    return modal?.querySelector("[data-spp-grid]");
  }

  function setStatus(text) {
    const status = modal?.querySelector("[data-spp-status]");
    if (status) {
      status.textContent = text;
    }
  }

  function resetVirtualScroll() {
    virtualState.start = 0;
    virtualState.end = 0;

    const grid = gridElement();
    if (grid) {
      grid.scrollTop = 0;
    }
  }

  function gridColumnCount(grid) {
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
      Math.floor((grid.clientWidth + columnGap) / (VIRTUAL_COLUMN_MIN_WIDTH + columnGap))
    );
  }

  function virtualWindow(itemCount, grid) {
    const columns = gridColumnCount(grid);
    const rowHeight = virtualState.rowHeight || VIRTUAL_DEFAULT_ROW_HEIGHT;
    const viewportHeight = grid.clientHeight || rowHeight * VIRTUAL_MIN_RENDER_ROWS;
    const totalRows = Math.ceil(itemCount / columns);
    const firstVisibleRow = Math.max(0, Math.floor(grid.scrollTop / rowHeight));
    const visibleRows = Math.max(VIRTUAL_MIN_RENDER_ROWS, Math.ceil(viewportHeight / rowHeight));
    const startRow = Math.max(0, firstVisibleRow - VIRTUAL_OVERSCAN_ROWS);
    const endRow = Math.min(totalRows, firstVisibleRow + visibleRows + VIRTUAL_OVERSCAN_ROWS);

    return {
      start: startRow * columns,
      end: Math.min(itemCount, endRow * columns),
      topHeight: startRow * rowHeight,
      bottomHeight: Math.max(0, (totalRows - endRow) * rowHeight),
    };
  }

  function virtualSpacerHtml(position, height) {
    if (height <= 1) {
      return "";
    }

    return `<div class="spp-virtual-spacer" data-spp-virtual-spacer="${position}" style="height: ${Math.round(height)}px"></div>`;
  }

  function updateVirtualMetrics(grid) {
    const firstCard = grid.querySelector(".spp-card");
    if (!firstCard) {
      return;
    }

    const style = window.getComputedStyle(grid);
    const rowGap = Number.parseFloat(style.rowGap) || 0;
    const height = firstCard.getBoundingClientRect().height;

    if (height > 0) {
      virtualState.rowHeight = height + rowGap;
    }
  }

  function ensureBucket(key, total = 0) {
    const bucket = buckets.get(key);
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
    buckets.set(key, created);
    return created;
  }

  function scheduleBucketLoad(key) {
    const bucket = buckets.get(key);
    if (!bucket || bucket.loading || bucket.scheduled || bucket.complete) {
      return;
    }

    bucket.scheduled = true;
    const run = () => {
      bucket.scheduled = false;
      loadBucketChunk(key, { background: true });
    };

    if (window.requestIdleCallback) {
      window.requestIdleCallback(run, { timeout: 500 });
      return;
    }

    window.setTimeout(run, 50);
  }

  async function loadBucketChunk(key, options = {}) {
    const bucket = ensureBucket(key);
    if (bucket.loading || bucket.complete) {
      return;
    }

    try {
      bucket.loading = true;
      const { type, sourceKey } = bucketParams(key);
      const offset = bucket.items.length;
      const limit = offset ? BUCKET_CHUNK_SIZE : BUCKET_INITIAL_CHUNK_SIZE;
      const page = await SPP.getCatalogItems({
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
      if (!options.background || key === bucketKey()) {
        setStatus(`Could not load items: ${error?.message || error}`);
      }
      return;
    } finally {
      bucket.loading = false;
    }

    if (key === bucketKey()) {
      render();
    }

    if (!bucket.complete) {
      scheduleBucketLoad(key);
    }
  }

  function loadActiveBucket(key) {
    const total = knownTotal();
    const bucket = ensureBucket(key, total);

    if (!bucket.items.length) {
      loadBucketChunk(key);
      return;
    }

    if (!bucket.complete && !bucket.loading) {
      scheduleBucketLoad(key);
    }
  }

  function ensureVisibleItemsLoaded(key, range) {
    const bucket = activeBucket();
    if (!bucket || bucket.complete || bucket.loading) {
      return;
    }

    if (range.end >= bucket.items.length - BUCKET_CHUNK_SIZE / 2) {
      loadBucketChunk(key, { background: true });
    }
  }

  function statusForItems(items, range, bucket) {
    const search = activeQuery();
    if (!items.length && bucket.loading) {
      return `Loading ${bucket.total || knownTotal()} items...`;
    }

    if (search && !bucket.complete) {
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

  function findItemById(id) {
    return activeBucket()?.items.find((item) => item?.id === id) || null;
  }

  function applyItem(item) {
    let applied = false;

    if (item.type === "backgrounds") {
      applied = SPP.applyBackground?.(item);
    } else if (item.type === "avatars") {
      applied = SPP.applyAvatar?.(item);
    } else if (item.type === "frames") {
      applied = SPP.applyFrame?.(item);
    } else if (item.type === "miniProfiles") {
      applied = SPP.applyMiniProfile ? SPP.applyMiniProfile(item) : true;
    }

    if (!applied) {
      setStatus(`Could not apply ${item.name}.`);
      return;
    }

    selected[item.type] = item.id;
    selectedItemsByType[item.type] = item;
    render();
  }

  function resetActiveTab() {
    let reset = false;

    if (activeTab === "backgrounds") {
      reset = SPP.resetBackground?.();
    } else if (activeTab === "avatars") {
      reset = SPP.resetAvatar?.();
    } else if (activeTab === "frames") {
      reset = SPP.resetFrame?.();
    } else if (activeTab === "miniProfiles") {
      reset = SPP.resetMiniProfile ? SPP.resetMiniProfile() : true;
    }

    if (!reset) {
      setStatus("Nothing to reset for this category.");
      return;
    }

    selected[activeTab] = "";
    selectedItemsByType[activeTab] = null;
    render();
  }

  function renderItems(items, range, loadingMore = false) {
    const grid = gridElement();
    if (!grid) {
      return;
    }

    const visibleItems = items.slice(range.start, range.end);
    if (!visibleItems.length) {
      grid.innerHTML = `<div class="spp-empty">${loadingMore ? "Loading items..." : "No items found."}</div>`;
      return;
    }

    virtualState.start = range.start;
    virtualState.end = range.end;

    grid.innerHTML = [
      virtualSpacerHtml("top", range.topHeight),
      visibleItems.map(cardHtml).join(""),
      virtualSpacerHtml("bottom", range.bottomHeight),
    ].join("");
    updateVirtualMetrics(grid);
  }

  function render() {
    if (!modal) {
      return;
    }

    const tabs = modal.querySelector("[data-spp-tabs]");
    const grid = gridElement();
    const search = modal.querySelector("[data-spp-search]");
    const reset = modal.querySelector("[data-spp-reset]");
    const backgroundSources = modal.querySelector("[data-spp-background-sources]");
    const summary = modal.querySelector("[data-spp-summary]");

    tabs.innerHTML = TABS.map(tabButtonHtml).join("");
    backgroundSources.innerHTML = BACKGROUND_SOURCES.map(backgroundSourceButtonHtml).join("");
    backgroundSources.hidden = activeTab !== "backgrounds";
    reset.textContent = RESET_LABELS[activeTab];
    reset.disabled = !selected[activeTab];
    summary.innerHTML = summaryHtml();

    if (catalogError) {
      grid.innerHTML = "";
      search.disabled = true;
      setStatus(`Could not load catalog: ${catalogError.message || catalogError}`);
      return;
    }

    if (!catalog) {
      grid.innerHTML = "";
      search.disabled = true;
      setStatus("Loading catalog...");
      return;
    }

    search.disabled = false;
    const key = bucketKey();
    const bucket = activeBucket();

    if (!bucket) {
      grid.innerHTML = "";
      setStatus(`Loading ${knownTotal()} items...`);
      loadActiveBucket(key);
      return;
    }

    const items = activeItems();
    const range = virtualWindow(items.length, grid);
    ensureVisibleItemsLoaded(key, range);
    setStatus(statusForItems(items, range, bucket));
    renderItems(items, range, bucket.loading && !bucket.items.length);
  }

  async function ensureCatalogState(options = {}) {
    if (catalog && !options.force) {
      return catalog;
    }

    if (!catalogRequest || options.force) {
      catalogError = null;
      catalogRequest = Promise.resolve()
        .then(() => {
          if (!SPP.loadCatalogState) {
            throw new Error("Catalog loader is unavailable.");
          }

          return SPP.loadCatalogState(options);
        })
        .then((state) => {
          catalog = state;
          return catalog;
        })
        .catch((error) => {
          catalogError = error;
          throw error;
        })
        .finally(() => {
          catalogRequest = null;
          render();
        });
    }

    render();
    return catalogRequest;
  }

  function createModal() {
    const element = document.createElement("div");
    element.className = "spp-modal";
    element.hidden = true;
    element.innerHTML = `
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

    element.addEventListener("click", (event) => {
      const closeButton = event.target.closest("[data-spp-close]");
      if (closeButton) {
        closeModal();
        return;
      }

      const tabButton = event.target.closest("[data-spp-tab]");
      if (tabButton) {
        activeTab = tabButton.dataset.sppTab;
        query = "";
        resetVirtualScroll();
        element.querySelector("[data-spp-search]").value = "";
        render();
        return;
      }

      const backgroundSourceButton = event.target.closest("[data-spp-background-source]");
      if (backgroundSourceButton) {
        backgroundSource = backgroundSourceButton.dataset.sppBackgroundSource;
        resetVirtualScroll();
        render();
        return;
      }

      const itemButton = event.target.closest("[data-spp-item-id]");
      if (itemButton) {
        const item = findItemById(itemButton.dataset.sppItemId);
        if (item) {
          applyItem(item);
        }
      }
    });

    element.querySelector("[data-spp-reset]").addEventListener("click", resetActiveTab);
    element.querySelector("[data-spp-search]").addEventListener("input", (event) => {
      query = event.target.value;
      resetVirtualScroll();
      render();
    });
    element.querySelector("[data-spp-grid]").addEventListener("scroll", () => {
      if (scrollFrame || !catalog) {
        return;
      }

      scrollFrame = window.requestAnimationFrame(() => {
        scrollFrame = 0;

        const grid = gridElement();
        if (!grid) {
          return;
        }

        const items = activeItems();
        const range = virtualWindow(items.length, grid);
        if (range.start !== virtualState.start || range.end !== virtualState.end) {
          render();
        }
      });
    });

    return element;
  }

  function ensureModal() {
    if (!modal) {
      modal = createModal();
      document.documentElement.append(modal);
    }

    return modal;
  }

  function openModal() {
    const element = ensureModal();
    element.hidden = false;
    document.documentElement.classList.add("spp-modal-open");
    render();
    ensureCatalogState().catch(() => {});
    element.querySelector("[data-spp-search]")?.focus();
  }

  function closeModal() {
    if (!modal) {
      return;
    }

    modal.hidden = true;
    document.documentElement.classList.remove("spp-modal-open");
  }

  function installCustomizerModal() {
    ensureModal();
    return {
      open: openModal,
      close: closeModal,
      refresh: () => ensureCatalogState({ force: true }),
    };
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && modal && !modal.hidden) {
      closeModal();
    }
  });

  SPP.installCustomizerModal = installCustomizerModal;
  SPP.openModal = openModal;
  SPP.closeModal = closeModal;
})();
