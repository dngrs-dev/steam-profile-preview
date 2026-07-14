importScripts("../shared/constants.js", "../data/normalize.js");

const SPP_DB_NAME = "steam-profile-preview-catalog";
const SPP_DB_VERSION = 3;
const SPP_ITEMS_STORE = "items";
const SPP_META_STORE = "metadata";
const SPP_CATALOG_META_KEY = "catalog";
const SPP_WRITE_CHUNK_SIZE = 1000;

let sppCatalogRequest = null;
let sppPreloadRequest = null;
let sppStateRequest = null;

function sppRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function sppTransactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}

function sppOpenDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(SPP_DB_NAME, SPP_DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;

      let items = null;
      if (!db.objectStoreNames.contains(SPP_ITEMS_STORE)) {
        items = db.createObjectStore(SPP_ITEMS_STORE, { keyPath: "id" });
      } else {
        items = request.transaction.objectStore(SPP_ITEMS_STORE);
      }

      if (!items.indexNames.contains("type")) {
        items.createIndex("type", "type", { unique: false });
      }

      if (!items.indexNames.contains("source")) {
        items.createIndex("source", "source", { unique: false });
      }

      if (!items.indexNames.contains("typeSource")) {
        items.createIndex("typeSource", ["type", "source"], { unique: false });
      }

      if (!items.indexNames.contains("typeOrder")) {
        items.createIndex("typeOrder", ["type", "sourceOrder", "itemOrder"], { unique: false });
      }

      if (!items.indexNames.contains("typeSourceOrder")) {
        items.createIndex(
          "typeSourceOrder",
          ["type", "source", "sourceOrder", "itemOrder"],
          { unique: false }
        );
      }

      if (request.oldVersion < 3 && items.indexNames.contains("type")) {
        const cursorRequest = items.index("type").openCursor(IDBKeyRange.only("miniProfiles"));
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) {
            return;
          }

          cursor.delete();
          cursor.continue();
        };
      }

      if (!db.objectStoreNames.contains(SPP_META_STORE)) {
        db.createObjectStore(SPP_META_STORE, { keyPath: "key" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function sppGetMetadata(db) {
  const transaction = db.transaction(SPP_META_STORE, "readonly");
  return sppRequest(transaction.objectStore(SPP_META_STORE).get(SPP_CATALOG_META_KEY));
}

async function sppSetMetadata(db, metadata) {
  const transaction = db.transaction(SPP_META_STORE, "readwrite");
  transaction.objectStore(SPP_META_STORE).put({
    ...metadata,
    key: SPP_CATALOG_META_KEY,
  });
  await sppTransactionDone(transaction);
}

async function sppGetAllItems(db) {
  const transaction = db.transaction(SPP_ITEMS_STORE, "readonly");
  return sppRequest(transaction.objectStore(SPP_ITEMS_STORE).getAll());
}

async function sppCountIndex(db, indexName, query) {
  const transaction = db.transaction(SPP_ITEMS_STORE, "readonly");
  const index = transaction.objectStore(SPP_ITEMS_STORE).index(indexName);
  return sppRequest(index.count(query));
}

function sppGetIndexItems(index, range, offset, limit) {
  if (!Number.isFinite(limit)) {
    return sppRequest(index.getAll(range));
  }

  return new Promise((resolve, reject) => {
    const request = index.openCursor(range);
    const items = [];
    let advanced = offset <= 0;

    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor || items.length >= limit) {
        resolve(items);
        return;
      }

      if (!advanced) {
        advanced = true;
        cursor.advance(offset);
        return;
      }

      items.push(cursor.value);
      cursor.continue();
    };
  });
}

function sppSourceByKey(sourceKey) {
  if (sourceKey === "points") {
    return "Points Shop";
  }

  if (sourceKey === "market") {
    return "Community Market";
  }

  return "";
}

function sppItemRange(type, source) {
  const max = Number.MAX_SAFE_INTEGER;
  if (source) {
    return {
      indexName: "typeSourceOrder",
      range: IDBKeyRange.bound([type, source, 0, 0], [type, source, max, max]),
    };
  }

  return {
    indexName: "typeOrder",
    range: IDBKeyRange.bound([type, 0, 0], [type, max, max]),
  };
}

async function sppCatalogCounts(db) {
  const [backgrounds, avatars, frames, backgroundPoints, backgroundMarket] =
    await Promise.all([
      sppCountIndex(db, "type", "backgrounds"),
      sppCountIndex(db, "type", "avatars"),
      sppCountIndex(db, "type", "frames"),
      sppCountIndex(db, "typeSource", ["backgrounds", "Points Shop"]),
      sppCountIndex(db, "typeSource", ["backgrounds", "Community Market"]),
    ]);

  return {
    counts: {
      backgrounds,
      avatars,
      frames,
    },
    backgroundSourceCounts: {
      all: backgrounds,
      points: backgroundPoints,
      market: backgroundMarket,
    },
  };
}

async function sppGetSourceItemKeys(db, source) {
  const transaction = db.transaction(SPP_ITEMS_STORE, "readonly");
  const store = transaction.objectStore(SPP_ITEMS_STORE);
  const index = store.index("typeSource");
  return sppRequest(index.getAllKeys(IDBKeyRange.only([source.type, source.source])));
}

async function sppDeleteSourceItems(db, source) {
  const keys = await sppGetSourceItemKeys(db, source);
  if (!keys.length) {
    return;
  }

  const transaction = db.transaction(SPP_ITEMS_STORE, "readwrite");
  const store = transaction.objectStore(SPP_ITEMS_STORE);
  keys.forEach((key) => {
    store.delete(key);
  });

  await sppTransactionDone(transaction);
}

async function sppPutItemsChunk(db, items) {
  const transaction = db.transaction(SPP_ITEMS_STORE, "readwrite");
  const store = transaction.objectStore(SPP_ITEMS_STORE);

  items.forEach((item) => {
    store.put(item);
  });

  await sppTransactionDone(transaction);
}

async function sppPutItems(db, items) {
  for (let start = 0; start < items.length; start += SPP_WRITE_CHUNK_SIZE) {
    await sppPutItemsChunk(db, items.slice(start, start + SPP_WRITE_CHUNK_SIZE));
  }
}

function sppEmptyCatalog() {
  return globalThis.SteamProfilePreview.emptyCatalog();
}

function sppCatalogFromItems(items, metadata = {}) {
  const catalogItems = sppEmptyCatalog();

  items
    .slice()
    .sort((left, right) => {
      const sourceDiff = (left.sourceOrder || 0) - (right.sourceOrder || 0);
      if (sourceDiff) {
        return sourceDiff;
      }

      const itemDiff = (left.itemOrder || 0) - (right.itemOrder || 0);
      if (itemDiff) {
        return itemDiff;
      }

      return left.name.localeCompare(right.name);
    })
    .forEach((item) => {
      if (catalogItems[item.type]) {
        catalogItems[item.type].push(item);
      }
    });

  return {
    items: catalogItems,
    errors: metadata.errors || [],
    loadedAt: metadata.loadedAt || "",
  };
}

function sppCachedCatalogIsFresh(metadata) {
  if (!metadata?.loadedAt) {
    return false;
  }

  return Date.now() - Date.parse(metadata.loadedAt) <= globalThis.SteamProfilePreview.CATALOG_CACHE_TTL_MS;
}

async function sppGetCatalogFromDatabase(db) {
  const [metadata, items] = await Promise.all([
    sppGetMetadata(db),
    sppGetAllItems(db),
  ]);

  if (!items.length) {
    return null;
  }

  return sppCatalogFromItems(items, metadata || {});
}

async function sppGetCatalogStateFromDatabase(db, extra = {}) {
  const metadata = extra.metadata || await sppGetMetadata(db);
  const countData = await sppCatalogCounts(db);

  return {
    ...countData,
    errors: extra.errors || metadata?.errors || [],
    loadedAt: extra.loadedAt || metadata?.loadedAt || "",
  };
}

async function sppFetchJson(source) {
  const response = await fetch(source.url, {
    cache: "no-store",
    credentials: "omit",
  });

  if (!response.ok) {
    throw new Error(`${source.url}: HTTP ${response.status}`);
  }

  return response.json();
}

function sppNormalizeSourceItems(source, data, sourceOrder) {
  const rawItems = data?.[source.key];

  if (!Array.isArray(rawItems)) {
    throw new Error(`Missing array "${source.key}".`);
  }

  return rawItems.map((item, itemOrder) => ({
    ...globalThis.SteamProfilePreview.normalizeItem(item, source),
    sourceOrder,
    itemOrder,
    sourceUrl: source.url,
  }));
}

async function sppFetchAndUpdateCatalog(db) {
  const errors = [];
  const results = await Promise.all(
    globalThis.SteamProfilePreview.DATA_SOURCES.map(async (source, sourceOrder) => {
      try {
        const data = await sppFetchJson(source);
        const items = sppNormalizeSourceItems(source, data, sourceOrder);
        return { source, items };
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
  );

  for (const result of results) {
    if (result.error) {
      errors.push(result.error);
      continue;
    }

    await sppDeleteSourceItems(db, result.source);
    await sppPutItems(db, result.items);
  }

  const countData = await sppCatalogCounts(db);
  const loadedCount = Object.values(countData.counts).reduce((total, count) => total + count, 0);

  if (!loadedCount) {
    throw new Error("Could not load any Steam Profile Preview catalog data.");
  }

  const metadata = {
    loadedAt: new Date().toISOString(),
    errors,
  };

  await sppSetMetadata(db, metadata);
  return {
    ...countData,
    ...metadata,
  };
}

async function sppEnsureCatalogState(options = {}) {
  const db = await sppOpenDatabase();

  try {
    const metadata = await sppGetMetadata(db);
    if (!options.force && sppCachedCatalogIsFresh(metadata)) {
      const state = await sppGetCatalogStateFromDatabase(db, { metadata });
      const loadedCount = Object.values(state.counts).reduce((total, count) => total + count, 0);

      if (loadedCount) {
        return {
          ...state,
          fromCache: true,
        };
      }
    }

    const refreshed = await sppFetchAndUpdateCatalog(db);
    return {
      ...refreshed,
      fromCache: false,
    };
  } finally {
    db.close();
  }
}

async function sppPreloadCatalogState(options = {}) {
  const db = await sppOpenDatabase();

  try {
    const metadata = await sppGetMetadata(db);

    if (!options.force && sppCachedCatalogIsFresh(metadata)) {
      return {
        errors: metadata.errors || [],
        loadedAt: metadata.loadedAt,
        fromCache: true,
      };
    }

    const refreshed = await sppFetchAndUpdateCatalog(db);
    return {
      ...refreshed,
      fromCache: false,
    };
  } finally {
    db.close();
  }
}

async function sppLoadCatalogFromIndexedDb(options = {}) {
  const db = await sppOpenDatabase();

  try {
    const state = await sppEnsureCatalogState(options);
    const catalog = await sppGetCatalogFromDatabase(db);
    if (!catalog) {
      throw new Error("Could not read Steam Profile Preview catalog from IndexedDB.");
    }

    return {
      ...catalog,
      errors: state.errors,
      loadedAt: state.loadedAt,
      fromCache: state.fromCache,
    };
  } finally {
    db.close();
  }
}

function sppStartCatalogRequest(options = {}) {
  if (!sppCatalogRequest || options.force) {
    sppCatalogRequest = sppLoadCatalogFromIndexedDb({ force: Boolean(options.force) })
      .finally(() => {
        sppCatalogRequest = null;
      });
  }

  return sppCatalogRequest;
}

function sppStartStateRequest(options = {}) {
  if (!sppStateRequest || options.force) {
    sppStateRequest = sppEnsureCatalogState({ force: Boolean(options.force) })
      .finally(() => {
        sppStateRequest = null;
      });
  }

  return sppStateRequest;
}

function sppStartCatalogPreload(reason) {
  if (!sppPreloadRequest) {
    sppPreloadRequest = sppPreloadCatalogState()
      .then((state) => {
        console.info("Steam Profile Preview: catalog preloaded.", {
          reason,
          fromCache: state.fromCache,
        });
      })
      .catch((error) => {
        console.warn("Steam Profile Preview: catalog preload failed.", {
          reason,
          message: error.message || String(error),
        });
      })
      .finally(() => {
        sppPreloadRequest = null;
      });
  }

  return sppPreloadRequest;
}

async function sppGetItemsFromDatabase(params = {}) {
  const db = await sppOpenDatabase();

  try {
    if (params.ensure !== false) {
      await sppEnsureCatalogState();
    }

    const type = params.type || "backgrounds";
    const source = sppSourceByKey(params.sourceKey);
    const offset = Math.max(0, Number.parseInt(params.offset, 10) || 0);
    const parsedLimit = Number.parseInt(params.limit, 10);
    const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : Infinity;
    const { indexName, range } = sppItemRange(type, source);
    const transaction = db.transaction(SPP_ITEMS_STORE, "readonly");
    const index = transaction.objectStore(SPP_ITEMS_STORE).index(indexName);
    const [total, items] = await Promise.all([
      sppRequest(index.count(range)),
      sppGetIndexItems(index, range, offset, limit),
    ]);

    return {
      items,
      total,
      offset,
      limit,
    };
  } finally {
    db.close();
  }
}

async function sppGetItemFromDatabase(id) {
  const db = await sppOpenDatabase();

  try {
    await sppEnsureCatalogState();
    const transaction = db.transaction(SPP_ITEMS_STORE, "readonly");
    const item = await sppRequest(transaction.objectStore(SPP_ITEMS_STORE).get(id));
    return item || null;
  } finally {
    db.close();
  }
}

chrome.runtime.onInstalled.addListener(() => {
  sppStartCatalogPreload("install");
});

chrome.runtime.onStartup.addListener(() => {
  sppStartCatalogPreload("startup");
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "SPP_PRELOAD_CATALOG") {
    sppStartCatalogPreload("profile-page")
      .then(() => {
        sendResponse({ ok: true });
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          error: {
            message: error.message || String(error),
          },
        });
      });
    return true;
  }

  if (message?.type === "SPP_GET_CATALOG_STATE") {
    sppStartStateRequest({ force: Boolean(message.force) })
      .then((state) => {
        sendResponse({ ok: true, state });
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          error: {
            message: error.message || String(error),
          },
        });
      });
    return true;
  }

  if (message?.type === "SPP_GET_ITEMS") {
    sppGetItemsFromDatabase(message.params)
      .then((page) => {
        sendResponse({ ok: true, page });
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          error: {
            message: error.message || String(error),
          },
        });
      });
    return true;
  }

  if (message?.type === "SPP_GET_ITEM") {
    sppGetItemFromDatabase(message.id)
      .then((item) => {
        sendResponse({ ok: true, item });
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          error: {
            message: error.message || String(error),
          },
        });
      });
    return true;
  }

  if (message?.type !== "SPP_LOAD_CATALOG") {
    return false;
  }

  sppStartCatalogRequest({ force: Boolean(message.force) })
    .then((catalog) => {
      sendResponse({ ok: true, catalog });
    })
    .catch((error) => {
      sendResponse({
        ok: false,
        error: {
          message: error.message || String(error),
        },
      });
    });

  return true;
});
