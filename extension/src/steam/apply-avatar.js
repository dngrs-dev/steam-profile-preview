globalThis.SteamProfilePreview = globalThis.SteamProfilePreview || {};

let sppOriginalAvatarState = null;

function sppHeaderAvatarInner() {
  return (
    document.querySelector(globalThis.SteamProfilePreview.SELECTORS.headerAvatarInner) ||
    document.querySelector(globalThis.SteamProfilePreview.SELECTORS.headerAvatar)
  );
}

function sppAvatarUrl(item) {
  return item?.thumbnailUrl || item?.previewUrl || "";
}

function sppStaticAvatarUrl(item) {
  return item?.previewUrl || item?.thumbnailUrl || "";
}

function sppCreateAvatarPicture(avatarUrl, staticUrl) {
  const fragment = document.createDocumentFragment();
  const reducedMotionSource = document.createElement("source");
  reducedMotionSource.media = "(prefers-reduced-motion: reduce)";
  reducedMotionSource.srcset = staticUrl;

  const image = document.createElement("img");
  image.srcset = avatarUrl;
  image.src = avatarUrl;
  image.alt = "";

  fragment.append(reducedMotionSource, image);
  return fragment;
}

function sppFindMainAvatarPicture(inner) {
  const pictures = Array.from(inner.querySelectorAll(":scope > picture"));
  if (pictures.length) {
    return pictures[0];
  }

  return null;
}

function sppEnsureMainAvatarPicture(inner) {
  const existingPicture = sppFindMainAvatarPicture(inner);
  if (existingPicture) {
    return existingPicture;
  }

  const frame = inner.querySelector(":scope > .profile_avatar_frame");
  const picture = document.createElement("picture");
  if (frame) {
    frame.after(picture);
  } else {
    inner.append(picture);
  }
  return picture;
}

function sppCaptureAvatarState(inner) {
  if (sppOriginalAvatarState) {
    return;
  }

  const picture = sppFindMainAvatarPicture(inner);
  sppOriginalAvatarState = {
    picture: picture?.cloneNode(true) || null,
    hadPicture: Boolean(picture),
  };
}

function sppApplyAvatar(item) {
  const inner = sppHeaderAvatarInner();
  const avatarUrl = sppAvatarUrl(item);
  if (!inner || !avatarUrl) {
    return false;
  }

  sppCaptureAvatarState(inner);
  const picture = sppEnsureMainAvatarPicture(inner);
  const staticUrl = sppStaticAvatarUrl(item);

  picture.replaceChildren(sppCreateAvatarPicture(avatarUrl, staticUrl));

  return true;
}

function sppResetAvatar() {
  const inner = sppHeaderAvatarInner();
  if (!inner || !sppOriginalAvatarState) {
    return false;
  }

  const picture = sppFindMainAvatarPicture(inner);
  if (picture) {
    picture.remove();
  }

  if (sppOriginalAvatarState.hadPicture && sppOriginalAvatarState.picture) {
    const frame = inner.querySelector(":scope > .profile_avatar_frame");
    if (frame) {
      frame.after(sppOriginalAvatarState.picture.cloneNode(true));
    } else {
      inner.append(sppOriginalAvatarState.picture.cloneNode(true));
    }
  }

  return true;
}

globalThis.SteamProfilePreview.applyAvatar = sppApplyAvatar;
globalThis.SteamProfilePreview.resetAvatar = sppResetAvatar;
