globalThis.SteamProfilePreview = globalThis.SteamProfilePreview || {};

globalThis.SteamProfilePreview.DATA_SOURCES = [
  {
    type: "backgrounds",
    source: "Community Market",
    url: "https://dngrs-dev.github.io/steam-profile-preview/data/bg/market.json",
    key: "backgrounds",
  },
  {
    type: "backgrounds",
    source: "Points Shop",
    url: "https://dngrs-dev.github.io/steam-profile-preview/data/bg/points.json",
    key: "backgrounds",
  },
  {
    type: "avatars",
    source: "Points Shop",
    url: "https://dngrs-dev.github.io/steam-profile-preview/data/avatar/points.json",
    key: "avatars",
  },
  {
    type: "frames",
    source: "Points Shop",
    url: "https://dngrs-dev.github.io/steam-profile-preview/data/frames/points.json",
    key: "frames",
  },
  {
    type: "miniProfiles",
    source: "Points Shop",
    url: "https://dngrs-dev.github.io/steam-profile-preview/data/mini-profile/points.json",
    key: "mini_profile_backgrounds",
  },
];

globalThis.SteamProfilePreview.CATALOG_CACHE_KEY = "steamProfilePreviewCatalog";
globalThis.SteamProfilePreview.CATALOG_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
