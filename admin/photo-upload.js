(function () {
  "use strict";

  const MAX_SOURCE_BYTES = 15 * 1024 * 1024;
  const TARGET_BYTES = 280 * 1024;
  const MAX_BYTES = 350 * 1024;
  const CONVERTER_URL = "https://cdn.jsdelivr.net/npm/heic-to@1.5.2/dist/csp/heic-to.js";
  const CONVERTER_INTEGRITY = "sha384-1a3zcxcf+YeJXpW2iFC/gO1DyJO7ZveuW5UTE3o0Z8rgnukCcjqmKbNI51k8loB0";
  let converterPromise;

  function heic(file) {
    return /\.hei[cf]$/i.test(file.name || "") || /^image\/(?:x-)?hei[cf](?:-sequence)?$/i.test(file.type || "");
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      const timer = setTimeout(() => { image.src = ""; reject(new Error("The photo took too long to read. Try a smaller image.")); }, 15000);
      image.onload = () => { clearTimeout(timer); resolve(image); };
      image.onerror = () => { clearTimeout(timer); reject(new Error("This browser could not read the photo.")); };
      image.src = url;
    });
  }

  function converter() {
    if (typeof window.HeicTo === "function") return Promise.resolve(window.HeicTo);
    if (!converterPromise) {
      converterPromise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        let settled = false;
        const finish = (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (error) { script.remove(); reject(error); } else resolve(window.HeicTo);
        };
        const timer = setTimeout(() => finish(new Error("The HEIC converter took too long to load. Check your connection and retry.")), 30000);
        script.src = CONVERTER_URL;
        script.type = "module";
        script.integrity = CONVERTER_INTEGRITY;
        script.crossOrigin = "anonymous";
        script.referrerPolicy = "no-referrer";
        script.async = true;
        script.onload = async () => {
          try {
            // The module script must pass SRI before onload. Importing its same
            // URL then reads that verified module from the browser's module map.
            // The publisher's CSP build avoids JavaScript unsafe-eval in workers.
            const module = await import(CONVERTER_URL);
            if (typeof module.heicTo !== "function" || typeof module.isHeic !== "function") throw new Error("The HEIC converter did not initialize.");
            window.HeicTo = Object.assign(module.heicTo, { isHeic: module.isHeic });
            finish();
          } catch (_) { finish(new Error("The HEIC converter did not initialize. Check your connection and retry.")); }
        };
        script.onerror = () => finish(new Error("The HEIC converter could not load. Check your connection and retry."));
        document.head.append(script);
      }).catch((error) => { converterPromise = null; throw error; });
    }
    return converterPromise;
  }

  async function decode(file) {
    let url = URL.createObjectURL(file);
    try {
      try { return { image: await loadImage(url), url }; } catch (error) { if (!heic(file)) throw error; }
      const convert = await converter();
      let timer;
      const result = await Promise.race([
        (async () => {
          if (!(await convert.isHeic(file))) throw new Error("This file is not a readable HEIC or HEIF photo.");
          return convert({ blob: file, type: "image/jpeg", quality: 0.9 });
        })(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("HEIC conversion took too long. Try exporting a JPEG from your phone.")), 90000); }),
      ]).finally(() => clearTimeout(timer));
      const blob = Array.isArray(result) ? result[0] : result;
      if (!(blob instanceof Blob) || !blob.size) throw new Error("The HEIC/HEIF photo could not be converted. Try exporting a JPEG from your phone.");
      URL.revokeObjectURL(url);
      url = URL.createObjectURL(blob);
      return { image: await loadImage(url), url };
    } catch (error) { URL.revokeObjectURL(url); throw error; }
  }

  async function prepare(file) {
    if (!file || !file.size) throw new Error("Choose a nonempty photo.");
    if (file.size > MAX_SOURCE_BYTES) throw new Error("The original photo is over 15 MiB. Choose a smaller file.");
    if (!heic(file) && !/^image\/(jpeg|png|webp)$/i.test(file.type || "")
      && !(!file.type && /\.(jpe?g|png|webp)$/i.test(file.name || ""))) {
      throw new Error("Choose JPEG, PNG, WebP, HEIC, or HEIF photos (not SVG or animated files).");
    }
    const { image, url } = await decode(file);
    try {
      const longest = Math.max(image.naturalWidth, image.naturalHeight);
      if (!longest || !image.naturalWidth || !image.naturalHeight) throw new Error("This photo has no readable dimensions.");
      let maxDimension = Math.min(1600, longest);
      let blob, width, height;
      for (let attempt = 0; attempt < 7; attempt++) {
        const scale = Math.min(1, maxDimension / longest);
        width = Math.max(1, Math.round(image.naturalWidth * scale));
        height = Math.max(1, Math.round(image.naturalHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Image processing is unavailable in this browser.");
        context.fillStyle = "#fff";
        context.fillRect(0, 0, width, height);
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = "high";
        context.drawImage(image, 0, 0, width, height);
        for (const quality of [0.82, 0.72, 0.62]) {
          blob = await new Promise((resolve, reject) => canvas.toBlob((result) => result ? resolve(result) : reject(new Error("The photo could not be prepared.")), "image/jpeg", quality));
          if (blob.size <= TARGET_BYTES) break;
        }
        if (blob.size <= TARGET_BYTES) break;
        maxDimension = Math.max(320, Math.floor(maxDimension * 0.78));
      }
      if (!blob || blob.type !== "image/jpeg" || blob.size > MAX_BYTES || width > 2048 || height > 2048) {
        throw new Error("This photo could not be reduced below 350 KiB. Try a smaller image.");
      }
      // Canvas creates a new JPEG without the source EXIF/location metadata.
      return { blob, width, height };
    } finally { URL.revokeObjectURL(url); }
  }

  function create({ api, node, onStateChange }) {
    const states = new Map();
    let view;
    let decisionBusy = false;
    function stateFor(submission) {
      if (!states.has(submission.id)) states.set(submission.id, {
        id: submission.id, photos: [], files: [], coverId: "", loaded: false, loading: false, running: false,
        error: "", loadError: "", message: "", maxPhotos: 12, existing: [], unavailable: false,
      });
      const state = states.get(submission.id);
      state.name = submission.changes?.name || submission.current?.name || "this playground";
      state.existing = Array.isArray(submission.current?.photos) ? submission.current.photos : [];
      state.unavailable = submission.kind !== "add" && (!submission.current || submission.current.catalogStatus !== "active" || submission.current.version !== submission.baseVersion);
      return state;
    }
    function notify(state) {
      if (view?.state === state) paint();
      onStateChange();
    }
    function allPhotos(state) { return [...state.existing, ...state.photos]; }
    function ensureCover(state) {
      if (!allPhotos(state).some((photo) => photo.id === state.coverId)) state.coverId = allPhotos(state)[0]?.id || "";
    }
    function count(state) { return allPhotos(state).length + state.files.length; }
    function safeUrl(value) {
      try { const url = new URL(value, location.href); return url.origin === location.origin && /^(https?:)$/.test(url.protocol) ? url.href : ""; } catch { return ""; }
    }
    async function load(state) {
      if (state.loading || state.running) return;
      state.loading = true;
      state.loadError = "";
      notify(state);
      try {
        const result = await api(`/api/admin/submissions/${encodeURIComponent(state.id)}/photos`);
        if (!Array.isArray(result.photos) || result.maxPhotos !== 12) throw new Error("The server returned an invalid photo draft list.");
        state.photos = result.photos;
        state.maxPhotos = result.maxPhotos;
        state.loaded = true;
        ensureCover(state);
      } catch (error) { state.loaded = false; state.loadError = error.message; }
      finally { state.loading = false; notify(state); }
    }
    async function drain(state) {
      if (state.running) return;
      state.running = true;
      notify(state);
      try {
        for (const entry of state.files.filter((item) => item.status === "queued")) {
          entry.status = "processing";
          entry.error = "";
          state.message = `Preparing ${entry.file.name}…`;
          notify(state);
          try {
            if (!entry.prepared) entry.prepared = await prepare(entry.file);
            if (!entry.preview) entry.preview = URL.createObjectURL(entry.prepared.blob);
            entry.status = "uploading";
            state.message = `Uploading ${entry.file.name}…`;
            notify(state);
            const alt = `Photo of ${state.name}`.slice(0, 240);
            const result = await api(`/api/admin/submissions/${encodeURIComponent(state.id)}/photos?alt=${encodeURIComponent(alt)}`, {
              method: "POST", headers: { "Content-Type": "image/jpeg" }, body: entry.prepared.blob, signal: AbortSignal.timeout(45000),
            });
            if (!result.photo?.id || !result.photo?.url) throw new Error("The server did not confirm the photo upload. Refresh photo drafts before retrying.");
            state.photos.push(result.photo);
            state.files = state.files.filter((item) => item !== entry);
            if (entry.preview) URL.revokeObjectURL(entry.preview);
            ensureCover(state);
          } catch (error) {
            entry.status = "failed";
            entry.error = error?.name === "TimeoutError" ? "Upload timed out. Refresh photo drafts before retrying to check whether it was saved." : error?.message || "This photo could not be prepared or uploaded. Try exporting it as JPEG from your phone, or retry the saved file.";
          }
          notify(state);
        }
        state.message = state.files.some((entry) => entry.status === "failed") ? "Some photos need attention. Retry or remove failed files before approval." : "Photo drafts are saved privately. Approve the suggestion to publish them.";
      } finally { state.running = false; notify(state); }
    }
    async function remove(state, photo) {
      if (state.running || state.loading || decisionBusy) return;
      state.running = true;
      notify(state);
      try {
        await api(`/api/admin/submissions/${encodeURIComponent(state.id)}/photos/${encodeURIComponent(photo.id)}`, { method: "DELETE" });
        state.photos = state.photos.filter((item) => item.id !== photo.id);
        ensureCover(state);
        state.error = "";
        state.message = "Unpublished photo draft removed.";
      } catch (error) { state.error = error.message; }
      finally { state.running = false; notify(state); }
    }
    function paint() {
      if (!view) return;
      const { state, section } = view;
      section.dataset.submissionId = state.id;
      section.dataset.loading = String(state.loading);
      section.dataset.uploading = String(state.running);
      section.dataset.ready = String(state.loaded);
      section.replaceChildren();
      section.append(node("h3", "Moderator photos (optional)"), node("p", "Upload only photos you own or have permission to publish. Photos stay private until approval. JPEG, PNG, WebP, HEIC/HEIF; 15 MiB per original, 12 photos total. GPS/EXIF metadata is removed and photos are resized before upload.", "muted"));
      section.append(node("p", `${count(state)} of ${state.maxPhotos} photo slots · ${state.existing.length} already published`, "photo-count"));
      const status = node("p", state.loadError || state.error || (state.loading ? "Loading saved photo drafts…" : state.message), "photo-status");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      if (state.loadError || state.error) status.classList.add("is-error");
      section.append(status);
      const controls = node("div", undefined, "photo-controls");
      const label = node("label", "Choose moderator photos");
      const input = node("input");
      input.type = "file";
      input.multiple = true;
      input.accept = ".jpg,.jpeg,.png,.webp,.heic,.heif,image/jpeg,image/png,image/webp,image/heic,image/heif";
      input.className = "photo-file-input";
      input.disabled = decisionBusy || state.loading || state.running || !state.loaded || state.unavailable || count(state) >= state.maxPhotos;
      input.addEventListener("change", () => {
        const files = Array.from(input.files || []);
        if (!files.length || input.disabled) return;
        if (files.length > state.maxPhotos - count(state)) { state.error = `Only ${Math.max(0, state.maxPhotos - count(state))} photo slots remain. Choose fewer files.`; notify(state); return; }
        state.error = "";
        for (const file of files) state.files.push({ file, id: crypto.randomUUID(), status: "queued", error: "" });
        drain(state);
      });
      label.append(input);
      const refresh = node("button", "Refresh photo drafts", "photo-refresh");
      refresh.type = "button";
      refresh.disabled = decisionBusy || state.loading || state.running;
      refresh.addEventListener("click", () => load(state));
      controls.append(label, refresh);
      section.append(controls);
      if (state.unavailable) section.append(node("p", "Uploads are disabled because this suggestion is based on an older or inactive playground profile.", "muted"));
      if (allPhotos(state).length) section.append(node("p", "Choose one cover photo. Existing photos are read-only; only unpublished drafts can be removed here.", "muted"));
      const gallery = node("div", undefined, "moderator-photo-grid");
      for (const photo of allPhotos(state)) {
        const card = node("div", undefined, "moderator-photo-card");
        const url = safeUrl(photo.url);
        if (url) { const image = node("img"); image.src = url; image.alt = photo.alt || "Playground photo"; image.loading = "lazy"; card.append(image); }
        const cover = node("label", undefined, "photo-cover-label");
        const radio = node("input");
        radio.type = "radio";
        radio.name = `photo-cover-${state.id}`;
        radio.value = photo.id;
        radio.checked = state.coverId === photo.id;
        radio.disabled = decisionBusy || state.loading || state.running;
        radio.addEventListener("change", () => { state.coverId = photo.id; onStateChange(); });
        cover.append(radio, document.createTextNode("Use as cover"));
        card.append(cover, node("p", photo.alt || "Playground photo", "photo-caption"));
        const draft = state.photos.some((item) => item.id === photo.id);
        card.append(node("small", draft ? "Private draft" : "Already published"));
        if (draft) {
          const removeButton = node("button", "Remove draft", "photo-remove");
          removeButton.type = "button";
          removeButton.disabled = decisionBusy || state.loading || state.running;
          removeButton.addEventListener("click", () => remove(state, photo));
          card.append(removeButton);
        }
        gallery.append(card);
      }
      for (const entry of state.files) {
        const card = node("div", undefined, "moderator-photo-card local-photo-card");
        if (entry.preview) { const image = node("img"); image.src = entry.preview; image.alt = "Prepared photo awaiting upload"; card.append(image); }
        card.append(node("p", entry.file.name, "photo-caption"), node("p", entry.error || (entry.status === "processing" ? "Preparing JPEG…" : entry.status === "uploading" ? "Uploading…" : "Waiting…"), "photo-file-status"));
        if (entry.status === "failed") {
          const retry = node("button", "Retry upload", "photo-retry");
          retry.type = "button";
          retry.disabled = decisionBusy || state.running || state.loading || !state.loaded || state.unavailable;
          retry.addEventListener("click", () => { entry.status = "queued"; drain(state); });
          const discard = node("button", "Remove failed file", "photo-discard");
          discard.type = "button";
          discard.disabled = decisionBusy || state.running || state.loading;
          discard.addEventListener("click", () => {
            if (entry.preview) URL.revokeObjectURL(entry.preview);
            state.files = state.files.filter((item) => item !== entry);
            state.message = "Failed file removed. Other saved photo drafts are unchanged.";
            notify(state);
          });
          card.append(retry, discard);
        }
        gallery.append(card);
      }
      section.append(gallery);
    }
    return {
      mount(submission) {
        const state = stateFor(submission);
        ensureCover(state);
        const section = node("section", undefined, "moderator-photos");
        view = { state, section };
        paint();
        load(state);
        return section;
      },
      unmount() { view = null; },
      setBusy(value) { decisionBusy = value; paint(); },
      blocked(id, action) {
        const state = states.get(id);
        if (!state) return false;
        return state.loading || state.running || (action === "approve" && (!state.loaded || state.files.length > 0));
      },
      hasDrafts(id) { const state = states.get(id); return state && (!state.loaded || state.photos.length > 0 || state.files.length > 0); },
      payload(id) {
        const state = states.get(id);
        return state ? { photoIds: state.photos.map((photo) => photo.id), ...(state.coverId ? { coverPhotoId: state.coverId } : {}) } : {};
      },
      discard(id) {
        const state = states.get(id);
        for (const entry of state?.files || []) if (entry.preview) URL.revokeObjectURL(entry.preview);
        states.delete(id);
        if (view?.state === state) view = null;
      },
    };
  }

  window.ModeratorPhotos = Object.freeze({ create, prepare });
})();
