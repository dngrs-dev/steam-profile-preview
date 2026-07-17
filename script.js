(function () {
  const SPP = globalThis.SteamProfilePreview = globalThis.SteamProfilePreview || {};

  if (SPP.createRawCatalogClient) {
    Object.assign(SPP, SPP.createRawCatalogClient());
  }

  const DEFAULT_AVATAR = "assets/fef49e7fa7e1997310d705b2a6158ff8dc1cdfeb_full.jpg";

  const elements = {
    openButton: document.querySelector("[data-open-customizer]"),
    profileBackground: document.querySelector("[data-preview-background]"),
    backgroundVideoLayer: document.querySelector("[data-preview-background-video]"),
    backgroundVideo: document.querySelector("[data-preview-background-video-player]"),
    avatar: document.querySelector("[data-preview-avatar]"),
    avatarFrame: document.querySelector("[data-preview-avatar-frame]"),
    avatarFrameHolder: document.querySelector("[data-preview-avatar-frame-holder]"),
    avatarFrameImage: document.querySelector("[data-preview-avatar-frame-image]"),
  };

  const defaults = {
    avatarSrc: elements.avatar?.getAttribute("src") || DEFAULT_AVATAR,
    avatarSources: Array.from(elements.avatar?.closest("picture")?.querySelectorAll("source") || []).map((source) => ({
      element: source,
      srcset: source.getAttribute("srcset") || "",
    })),
  };

  function cssUrl(value) {
    return `url("${String(value).replace(/"/g, "%22")}")`;
  }

  function clearBackgroundVideo() {
    if (!elements.backgroundVideo || !elements.backgroundVideoLayer) {
      return;
    }

    elements.backgroundVideo.pause();
    elements.backgroundVideo.removeAttribute("poster");
    elements.backgroundVideo.replaceChildren();
    elements.backgroundVideoLayer.hidden = true;
  }

  function applyBackground(item) {
    if (!elements.profileBackground || !item?.previewUrl) {
      return false;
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

    if ((item.videoWebm || item.videoMp4) && elements.backgroundVideo && elements.backgroundVideoLayer) {
      elements.backgroundVideo.replaceChildren();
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
      return true;
    }

    clearBackgroundVideo();
    return true;
  }

  function resetBackground() {
    if (!elements.profileBackground) {
      return false;
    }

    elements.profileBackground.style.removeProperty("--preview-profile-background");
    elements.profileBackground.style.removeProperty("--preview-profile-background-size");
    elements.profileBackground.style.removeProperty("--preview-profile-background-repeat");
    elements.profileBackground.style.removeProperty("--preview-profile-background-position");
    clearBackgroundVideo();
    return true;
  }

  function applyAvatar(item) {
    const avatarUrl = item?.thumbnailUrl || item?.previewUrl || "";
    const staticUrl = item?.previewUrl || avatarUrl;

    if (!elements.avatar || !avatarUrl) {
      return false;
    }

    const picture = elements.avatar.closest("picture");
    const sources = picture ? picture.querySelectorAll("source") : [];

    sources.forEach((source) => {
      source.srcset = source.media?.includes("prefers-reduced-motion") ? staticUrl : avatarUrl;
    });

    elements.avatar.src = avatarUrl;
    return true;
  }

  function resetAvatar() {
    if (!elements.avatar) {
      return false;
    }

    defaults.avatarSources.forEach(({ element, srcset }) => {
      element.setAttribute("srcset", srcset);
    });
    elements.avatar.src = defaults.avatarSrc;
    return true;
  }

  function applyFrame(item) {
    const frameUrl = item?.animated
      ? item.thumbnailUrl || item.previewUrl
      : item?.previewUrl || item?.thumbnailUrl;

    if (!elements.avatarFrame || !elements.avatarFrameHolder || !elements.avatarFrameImage || !frameUrl) {
      return false;
    }

    elements.avatarFrame.classList.add("has-preview-avatar-frame");
    elements.avatarFrameHolder.hidden = false;
    elements.avatarFrameImage.src = frameUrl;
    return true;
  }

  function resetFrame() {
    if (!elements.avatarFrame || !elements.avatarFrameHolder || !elements.avatarFrameImage) {
      return false;
    }

    elements.avatarFrameImage.removeAttribute("src");
    elements.avatarFrameHolder.hidden = true;
    elements.avatarFrame.classList.remove("has-preview-avatar-frame");
    return true;
  }

  function applyMiniProfile() {
    return true;
  }

  function resetMiniProfile() {
    return true;
  }

  SPP.applyBackground = applyBackground;
  SPP.resetBackground = resetBackground;
  SPP.applyAvatar = applyAvatar;
  SPP.resetAvatar = resetAvatar;
  SPP.applyFrame = applyFrame;
  SPP.resetFrame = resetFrame;
  SPP.applyMiniProfile = applyMiniProfile;
  SPP.resetMiniProfile = resetMiniProfile;

  SPP.installCustomizerModal?.();

  elements.openButton?.addEventListener("click", () => {
    SPP.openModal?.();
  });
})();
