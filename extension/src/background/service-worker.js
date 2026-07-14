importScripts("../shared/constants.js", "../data/normalize.js");

const SPP_DB_NAME = "steam-profile-preview-catalog";
const SPP_DB_VERSION = 1;
const SPP_ITEMS_STORE = "items";
const SPP_META_STORE = "metadata";
const SPP_CATALOG_META_KEY = "catalog";
const SPP_WRITE_CHUNK_SIZE = 1000;

let sppCatalogRequest = null;
let sppPreloadRequest = null;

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

      if (!db.objectStoreNames.contains(SPP_ITEMS_STORE)) {
        const items = db.createObjectStore(SPP_ITEMS_STORE, { keyPath: "id" });
        items.createIndex("type", "type", { unique: false });
        items.createIndex("source", "source", { unique: false });
        items.createIndex("typeSource", ["type", "source"], { unique: false });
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

  const catalog = await sppGetCatalogFromDatabase(db);
  const loadedCount = catalog
    ? Object.values(catalog.items).reduce((total, list) => total + list.length, 0)
    : 0;

  if (!loadedCount) {
    throw new Error("Could not load any Steam Profile Preview catalog data.");
  }

  const metadata = {
    loadedAt: new Date().toISOString(),
    errors,
  };

  await sppSetMetadata(db, metadata);
  return {
    ...catalog,
    ...metadata,
  };
}

async function sppLoadCatalogFromIndexedDb(options = {}) {
  const db = await sppOpenDatabase();

  try {
    const metadata = await sppGetMetadata(db);
    const cached = await sppGetCatalogFromDatabase(db);

    if (cached && !options.force && sppCachedCatalogIsFresh(metadata)) {
      return {
        ...cached,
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

function sppStartCatalogRequest(options = {}) {
  if (!sppCatalogRequest || options.force) {
    sppCatalogRequest = sppLoadCatalogFromIndexedDb({ force: Boolean(options.force) })
      .finally(() => {
        sppCatalogRequest = null;
      });
  }

  return sppCatalogRequest;
}

function sppStartCatalogPreload(reason) {
  if (!sppPreloadRequest) {
    sppPreloadRequest = sppStartCatalogRequest()
      .then((catalog) => {
        console.info("Steam Profile Preview: catalog preloaded.", {
          reason,
          fromCache: catalog.fromCache,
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
