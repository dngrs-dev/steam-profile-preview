(function () {
  const SPP = globalThis.SteamProfilePreview = globalThis.SteamProfilePreview || {};

  const RAW_DATA_SOURCES = [
    {
      type: "backgrounds",
      source: "Community Market",
      sourceKey: "market",
      url: "https://dngrs-dev.github.io/steam-profile-preview/data/bg/market.json",
      key: "backgrounds",
    },
    {
      type: "backgrounds",
      source: "Points Shop",
      sourceKey: "points",
      url: "https://dngrs-dev.github.io/steam-profile-preview/data/bg/points.json",
      key: "backgrounds",
    },
    {
      type: "avatars",
      source: "Points Shop",
      sourceKey: "points",
      url: "https://dngrs-dev.github.io/steam-profile-preview/data/avatar/points.json",
      key: "avatars",
    },
    {
      type: "frames",
      source: "Points Shop",
      sourceKey: "points",
      url: "https://dngrs-dev.github.io/steam-profile-preview/data/frames/points.json",
      key: "frames",
    },
    {
      type: "miniProfiles",
      source: "Points Shop",
      sourceKey: "points",
      url: "https://dngrs-dev.github.io/steam-profile-preview/data/mini-profile/points.json",
      key: "mini_profile_backgrounds",
    },
  ];

  const BACKGROUND_SOURCE_BY_KEY = {
    all: "",
    points: "Points Shop",
    market: "Community Market",
  };

  function emptyCatalogItems() {
    return {
      backgrounds: [],
      avatars: [],
      frames: [],
      miniProfiles: [],
    };
  }

  function normalizeItem(rawItem, source, sourceOrder, itemOrder) {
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
      sourceKey: source.sourceKey,
      sourceOrder,
      itemOrder,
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

  function rawItemsForSource(data, source) {
    const preferred = data?.[source.key];
    if (Array.isArray(preferred)) {
      return preferred;
    }

    const normalized = data?.data;
    if (Array.isArray(normalized)) {
      return normalized;
    }

    throw new Error(`Missing array "${source.key}".`);
  }

  async function fetchJson(source) {
    const response = await fetch(source.url, {
      cache: "no-store",
      credentials: "omit",
    });

    if (!response.ok) {
      throw new Error(`${source.url}: HTTP ${response.status}`);
    }

    return response.json();
  }

  function countsFromItems(items, errors, loadedAt, fromCache) {
    const backgroundPoints = items.backgrounds.filter((item) => item.source === "Points Shop").length;
    const backgroundMarket = items.backgrounds.filter((item) => item.source === "Community Market").length;

    return {
      counts: {
        backgrounds: items.backgrounds.length,
        avatars: items.avatars.length,
        frames: items.frames.length,
        miniProfiles: items.miniProfiles.length,
      },
      backgroundSourceCounts: {
        all: items.backgrounds.length,
        points: backgroundPoints,
        market: backgroundMarket,
      },
      errors,
      loadedAt,
      fromCache,
    };
  }

  function itemRange(items, params) {
    const type = params.type || "backgrounds";
    const sourceName = BACKGROUND_SOURCE_BY_KEY[params.sourceKey || "all"] || "";
    let list = items[type] || [];

    if (sourceName) {
      list = list.filter((item) => item.source === sourceName);
    }

    return list;
  }

  function createRawCatalogClient(options = {}) {
    const sources = options.sources || RAW_DATA_SOURCES;
    let catalog = null;
    let catalogRequest = null;

    async function loadCatalog(loadOptions = {}) {
      if (catalog && !loadOptions.force) {
        return {
          ...catalog,
          fromCache: true,
        };
      }

      if (!catalogRequest || loadOptions.force) {
        catalogRequest = Promise.all(
          sources.map(async (source, sourceOrder) => {
            try {
              const data = await fetchJson(source);
              const rawItems = rawItemsForSource(data, source);

              return {
                source,
                items: rawItems.map((item, itemOrder) => normalizeItem(item, source, sourceOrder, itemOrder)),
              };
            } catch (error) {
              return {
                source,
                error: {
                  url: source.url,
                  message: error.message || String(error),
                },
              };
            }
          })
        )
          .then((results) => {
            const items = emptyCatalogItems();
            const errors = [];

            for (const result of results) {
              if (result.error) {
                errors.push(result.error);
                continue;
              }

              items[result.source.type].push(...result.items);
            }

            const loadedAt = new Date().toISOString();
            const state = countsFromItems(items, errors, loadedAt, false);
            const loadedCount = Object.values(state.counts).reduce((total, count) => total + count, 0);

            if (!loadedCount) {
              throw new Error("Could not load any Steam Profile Preview catalog data.");
            }

            catalog = {
              items,
              ...state,
            };

            return catalog;
          })
          .finally(() => {
            catalogRequest = null;
          });
      }

      return catalogRequest;
    }

    async function loadCatalogState(loadOptions = {}) {
      const loaded = await loadCatalog(loadOptions);
      return countsFromItems(loaded.items, loaded.errors || [], loaded.loadedAt || "", Boolean(loaded.fromCache));
    }

    async function getCatalogItems(params = {}) {
      const loaded = await loadCatalog();
      const list = itemRange(loaded.items, params);
      const offset = Math.max(0, Number.parseInt(params.offset, 10) || 0);
      const parsedLimit = Number.parseInt(params.limit, 10);
      const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : list.length;

      return {
        items: list.slice(offset, offset + limit),
        total: list.length,
        offset,
        limit,
      };
    }

    async function getCatalogItem(id) {
      const loaded = await loadCatalog();
      for (const list of Object.values(loaded.items)) {
        const item = list.find((candidate) => candidate.id === id);
        if (item) {
          return item;
        }
      }

      return null;
    }

    return {
      loadCatalog,
      loadCatalogState,
      getCatalogItems,
      getCatalogItem,
    };
  }

  SPP.RAW_DATA_SOURCES = RAW_DATA_SOURCES;
  SPP.createRawCatalogClient = createRawCatalogClient;
})();
