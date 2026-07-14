const CUSTOMIZE_BUTTON_ID = "steam-profile-preview-customize";

let catalogLoadPromise = null;

globalThis.SteamProfilePreview.preloadCatalog?.();

function profileActionsContainer() {
  return document.querySelector(".profile_header_actions");
}

function createCustomizeButton() {
  const button = document.createElement("a");
  button.id = CUSTOMIZE_BUTTON_ID;
  button.href = "#";
  button.role = "button";
  button.className = "btn_profile_action btn_medium steam-profile-preview-action";
  button.innerHTML = "<span>Customize Profile</span>";
  button.addEventListener("click", async (event) => {
    event.preventDefault();
    document.dispatchEvent(new CustomEvent("steam-profile-preview:open"));

    button.classList.add("is-loading");
    button.setAttribute("aria-busy", "true");

    try {
      if (!catalogLoadPromise) {
        catalogLoadPromise = globalThis.SteamProfilePreview.loadCatalog();
      }

      const catalog = await catalogLoadPromise;
      const counts = {
        backgrounds: catalog.items.backgrounds.length,
        avatars: catalog.items.avatars.length,
        frames: catalog.items.frames.length,
        miniProfiles: catalog.items.miniProfiles.length,
        fromCache: catalog.fromCache,
        errors: catalog.errors.length,
      };

      console.info("Steam Profile Preview: catalog loaded.", counts);
      if (catalog.errors.length) {
        console.warn("Steam Profile Preview: some catalog files failed to load.", catalog.errors);
      }

      document.dispatchEvent(
        new CustomEvent("steam-profile-preview:catalog-loaded", {
          detail: catalog,
        })
      );
    } catch (error) {
      catalogLoadPromise = null;
      console.error("Steam Profile Preview: catalog load failed.", error);
      document.dispatchEvent(
        new CustomEvent("steam-profile-preview:catalog-error", {
          detail: error,
        })
      );
    } finally {
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
    }
  });
  return button;
}

function injectCustomizeButton() {
  if (document.getElementById(CUSTOMIZE_BUTTON_ID)) {
    return true;
  }

  const actions = profileActionsContainer();
  if (!actions) {
    return false;
  }

  actions.append(createCustomizeButton());
  return true;
}

if (!injectCustomizeButton()) {
  const observer = new MutationObserver(() => {
    if (injectCustomizeButton()) {
      observer.disconnect();
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
}
