(function () {
  "use strict";

  const STORAGE_KEY = "davis-playground-guide:v1";
  const STORAGE_DB_NAME = "davis-playground-guide";
  const STORAGE_DB_VERSION = 1;
  const STORAGE_OBJECT_STORE = "app-state";
  const STORAGE_RECORD_KEY = "notebook";
  const DATA_VERSION = 1;
  const REMOVAL_REASONS = {
    closed: "No longer exists / permanently closed",
    duplicate: "Duplicate location",
    incorrect: "Incorrect location",
    other: "Other",
  };
  const ACCESSIBILITY_FILTER_LABELS = {
    stepFree: "Step-free route",
    accessibleSurface: "Accessible surfacing",
    rampedStructure: "Ramped structure",
    transferPlatform: "Transfer platform",
    adaptiveSwing: "Adaptive swing",
    groundLevelSensory: "Ground-level sensory play",
    accessibleSeating: "Accessible seating/table",
  };
  const DAVIS_CENTER = [38.5449, -121.7405];
  const OPENFREEMAP_STYLE = "https://tiles.openfreemap.org/styles/liberty";
  const MAP_LOAD_TIMEOUT_MS = 12_000;
  const MAX_PHOTOS = 12;
  const MAX_SOURCE_PHOTO_BYTES = 15 * 1024 * 1024;
  const TARGET_PHOTO_BYTES = 280 * 1024;
  const MAX_PHOTO_DATA_URL_CHARS = 430_000;
  const MAX_EDITOR_PHOTO_CHARS = MAX_PHOTOS * MAX_PHOTO_DATA_URL_CHARS;
  const MAX_LEGACY_STORED_DATA_CHARS = 4_200_000;
  const HEIC_CONVERTER_URL = "https://cdn.jsdelivr.net/npm/heic-to@1.5.2/dist/iife/heic-to.js";
  const HEIC_CONVERTER_INTEGRITY = "sha384-cVm8gaWQ5+URpoh6ACKXpm8TuyoHkfIDDBkxvDoUdIZ18w8nV5en0lVQvWMwO/6S";
  const DAVIS_BOUNDS = [
    [38.505, -121.805],
    [38.585, -121.675],
  ];

  const seedBundle = window.PLAYGROUND_DATA || { version: 1, source: {}, playgrounds: [] };
  const seedPlaygrounds = Array.isArray(seedBundle.playgrounds) ? seedBundle.playgrounds : [];
  const IS_PUBLIC = window.PLAYGROUND_CONFIG?.mode === "public";
  const PUBLIC_FIELDS = ["name", "parkName", "address", "coordinates", "summary", "cityUrl", "googleMapsUrl", "equipment", "site", "accessibility", "observedAt"];
  let publicPlaygrounds = [];
  let publicConfig = null;
  let publicCatalogReady = false;
  let editorPublicBaseline = null;
  let removalPublicBaseline = null;
  let turnstilePromise = null;
  const verification = {
    editor: { token: "", widgetId: null, generation: 0 },
    removal: { token: "", widgetId: null, generation: 0 },
    review: { token: "", widgetId: null, generation: 0 },
  };
  const publicReviewStates = new Map();

  const elements = {
    list: document.querySelector("#playground-list"),
    resultCount: document.querySelector("#result-count"),
    search: document.querySelector("#search-input"),
    ageFilter: document.querySelector("#age-filter"),
    featureFilter: document.querySelector("#feature-filter"),
    statusFilter: document.querySelector("#status-filter"),
    accessibilityFilter: document.querySelector("#accessibility-filter"),
    accessibilityCount: document.querySelector("#accessibility-filter-count"),
    accessibilityActive: document.querySelector("#accessibility-filter-active"),
    accessibilityPartial: document.querySelector("#accessibility-include-partial"),
    clearAccessibility: document.querySelector("#clear-accessibility-filters"),
    clearFilters: document.querySelector("#clear-filters-button"),
    fitMap: document.querySelector("#fit-map-button"),
    detailPanel: document.querySelector("#detail-panel"),
    detailContent: document.querySelector("#detail-content"),
    detailClose: document.querySelector("#detail-close-button"),
    addPlayground: document.querySelector("#add-playground-button"),
    manageAddPlayground: document.querySelector("#manage-add-playground-button"),
    removedLocationList: document.querySelector("#removed-location-list"),
    removedLocationCount: document.querySelector("#removed-location-count"),
    locationManagerStatus: document.querySelector("#location-manager-status"),
    removeLocationDialog: document.querySelector("#remove-location-dialog"),
    removeLocationForm: document.querySelector("#remove-location-form"),
    removeLocationTitle: document.querySelector("#remove-location-title"),
    removeLocationStatus: document.querySelector("#remove-location-status"),
    removeLocationSubmit: document.querySelector("#remove-location-submit"),
    editDialog: document.querySelector("#edit-dialog"),
    editTitle: document.querySelector("#edit-dialog-title"),
    editEyebrow: document.querySelector("#edit-dialog-eyebrow"),
    playgroundForm: document.querySelector("#playground-form"),
    photoInput: document.querySelector("#photo-upload-input"),
    photoManager: document.querySelector("#photo-manager"),
    photoStatus: document.querySelector("#photo-upload-status"),
    photoViewerDialog: document.querySelector("#photo-viewer-dialog"),
    photoViewerTitle: document.querySelector("#photo-viewer-title"),
    photoViewerCount: document.querySelector("#photo-viewer-count"),
    photoViewerImage: document.querySelector("#photo-viewer-image"),
    photoViewerError: document.querySelector("#photo-viewer-error"),
    photoViewerCaption: document.querySelector("#photo-viewer-caption"),
    photoViewerPrevious: document.querySelector("#photo-viewer-previous"),
    photoViewerNext: document.querySelector("#photo-viewer-next"),
    editStatus: document.querySelector("#edit-dialog-status"),
    savePlayground: document.querySelector("#save-playground-button"),
    reviewDialog: document.querySelector("#review-dialog"),
    reviewForm: document.querySelector("#review-form"),
    reviewPlaceName: document.querySelector("#review-place-name"),
    reviewStatus: document.querySelector("#review-dialog-status"),
    saveReview: document.querySelector("#save-review-button"),
    exportButton: document.querySelector("#export-button"),
    importButton: document.querySelector("#import-button"),
    importInput: document.querySelector("#import-file-input"),
    resetButton: document.querySelector("#reset-button"),
    dataStatus: document.querySelector("#data-status-copy"),
    mapUnavailable: document.querySelector("#map-unavailable"),
    statPlaygrounds: document.querySelector("#stat-playgrounds"),
    statProfiled: document.querySelector("#stat-profiled"),
    statVisits: document.querySelector("#stat-visits"),
  };

  let store = emptyStore();
  let selectedId = null;
  let filteredPlaygrounds = [];
  let map = null;
  let markerLayer = null;
  let editorPhotos = [];
  let activeDetailPhotoIndex = 0;
  let photoViewerPhotos = [];
  let photoViewerIndex = 0;
  let photoViewerOpener = null;
  let photoUploadsPending = false;
  let profileSavePending = false;
  let reviewSavePending = false;
  let locationSavePending = false;
  let editorSession = 0;
  let editorBaseline = null;
  let reviewBaseline = null;
  let lastSaveError = "";
  let storageBackend = "memory";
  let indexedDbReadFailed = false;
  let storageWriteQueue = Promise.resolve();
  let heicConverterPromise = null;
  const markers = new Map();

  function emptyStore() {
    return {
      version: DATA_VERSION,
      seedVersion: seedBundle.version || 1,
      overrides: {},
      added: [],
      reviews: [],
      favorites: [],
      updatedAt: null,
    };
  }

  function publicFields(playground) {
    return Object.fromEntries(PUBLIC_FIELDS.map((field) => [field, clone(playground[field])]));
  }

  function publicRecord(input) {
    const normalized = normalizePlayground(input);
    return normalizePlayground({
      ...publicFields(normalized),
      id: normalized.id,
      version: Number.isInteger(input.version) ? input.version : 1,
      photos: normalized.photos,
      playAreas: normalized.playAreas,
      source: normalized.source,
    });
  }

  function sparseChanges(before, after) {
    const result = {};
    Object.keys(after).forEach((key) => {
      const previous = before?.[key];
      const proposed = after[key];
      if (JSON.stringify(previous) === JSON.stringify(proposed)) return;
      if (Array.isArray(previous) && Array.isArray(proposed) && previous.length === proposed.length && proposed.every((value) => previous.includes(value))) return;
      if (isPlainObject(proposed) && isPlainObject(previous)) {
        const nested = sparseChanges(previous, proposed);
        if (Object.keys(nested).length) result[key] = nested;
      } else result[key] = proposed;
    });
    return result;
  }

  async function apiJson(url, options = {}) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await fetch(url, {
        credentials: "same-origin",
        cache: "no-store",
        ...options,
        signal: controller.signal,
        headers: { "Accept": "application/json", ...options.headers },
      });
      let value;
      try { value = await response.json(); } catch (_error) { value = {}; }
      if (!response.ok) throw new Error(typeof value.error === "string" ? value.error : "The server could not complete this request. Please try again.");
      return value;
    } catch (error) {
      if (error.name === "AbortError") throw new Error("The request timed out. Please try sending again.");
      throw error;
    } finally {
      window.clearTimeout(timer);
    }
  }

  function suggestionsAvailable() {
    return publicCatalogReady && publicConfig?.submissionsEnabled === true && Boolean(publicConfig.turnstileSiteKey);
  }

  async function loadPublicCatalog() {
    publicPlaygrounds = seedPlaygrounds.map(publicRecord);
    const [catalogResult, configResult] = await Promise.allSettled([
      apiJson("/api/catalog"), apiJson("/api/config"),
    ]);
    if (catalogResult.status === "fulfilled" && Array.isArray(catalogResult.value.playgrounds)) {
      publicPlaygrounds = catalogResult.value.playgrounds.map(publicRecord);
      publicCatalogReady = true;
    }
    if (configResult.status === "fulfilled" && configResult.value.mode === "public") publicConfig = configResult.value;
    const status = document.querySelector("#public-service-status");
    if (!suggestionsAvailable()) {
      status.textContent = publicCatalogReady
        ? "The guide is available, but suggestions are temporarily unavailable. Please try again later."
        : "Showing the launch catalog while the live guide is unavailable. Suggestions are disabled until it reconnects. Please refresh later.";
      status.hidden = false;
    }
    elements.addPlayground.disabled = !suggestionsAvailable();
  }

  function configurePublicUI() {
    document.body.classList.add("public-mode");
    document.querySelectorAll("[data-local-only]").forEach((node) => {
      node.hidden = true;
      node.querySelectorAll("input, textarea, select, button").forEach((control) => { control.disabled = true; });
    });
    document.querySelectorAll("[data-public-only]").forEach((node) => { node.hidden = false; });
    const manageButton = document.querySelector("[data-open-dialog='data-dialog']");
    const moderatorLink = document.createElement("a");
    moderatorLink.href = "/admin/";
    moderatorLink.className = "button button-secondary";
    moderatorLink.textContent = "Moderator";
    manageButton.replaceWith(moderatorLink);
    elements.addPlayground.lastChild.textContent = " Suggest a playground";
    elements.addPlayground.setAttribute("aria-label", "Suggest a playground");
    elements.statusFilter.querySelector("[value='favorites']")?.remove();
    elements.statVisits.nextElementSibling.textContent = "playground photos";
    document.querySelector(".intro-lede").textContent = "Explore equipment, shade, age fit, and accessibility observations across Davis. Help keep the guide current with a suggested update.";
    document.querySelector("#playground-form .dialog-footer > p").textContent = "Published only after moderator approval";
    document.querySelector("#playground-form fieldset:last-of-type").previousElementSibling.querySelector("legend").textContent = "05 Observations";
    document.querySelector("#remove-location-description").textContent = "Report a closed, duplicate, or incorrect location for moderator review. The published map stays unchanged until the report is approved.";
    document.querySelector("#review-dialog-title").textContent = "Add a playground review";
    document.querySelector("#review-dialog-eyebrow").textContent = "For moderator approval";
    document.querySelector("#review-visited-label").textContent = "Visited on (optional)";
    document.querySelector("#review-overall-label").textContent = "Overall rating (optional)";
    elements.reviewForm.elements.visitedAt.required = false;
    elements.reviewForm.elements.overall.required = false;
    elements.reviewForm.elements.publishConsent.required = true;
    elements.reviewForm.elements.comment.placeholder = "What should other families know about this playground?";
    elements.reviewForm.querySelector(".dialog-footer > p").textContent = "Public only after moderator approval";
    document.querySelector("#about-dialog .prose").innerHTML = `<p>A local field guide to playgrounds across Davis, California, with equipment counts, photos, shade, age fit, and accessibility observations.</p><h3>Help keep the guide current</h3><p>Suggest a playground, update a profile, or report a closed or incorrect location. Suggestions go to a moderator before publication. Visitor sign-in is not required, and photo uploads are currently limited to the guide’s owner.</p><h3>Ratings and reviews</h3><p>Share an overall rating, a comment, or both. Reviews and display names become public only after moderator approval. Rating averages use approved overall ratings; comment-only reviews do not affect the average. Your private notebook’s visit notes are never published automatically.</p><h3>What “not checked” means</h3><p>An empty count or “not checked” is different from zero: that feature has not yet been verified.</p><h3>Photos and map</h3><p>Photos were contributed by the guide’s owner. Google Maps links open separately. The basemap is displayed with OpenFreeMap using OpenStreetMap data.</p><h3>Personal information</h3><p>Suggestions and reviews are held privately for moderator review. Do not include personal information in your submission. Equipment and accessibility details are observations, not official safety or ADA assessments.</p>`;
  }

  function loadTurnstile() {
    if (window.turnstile) return Promise.resolve(window.turnstile);
    if (turnstilePromise) return turnstilePromise;
    turnstilePromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      const timer = window.setTimeout(() => reject(new Error("Verification did not load. Check your connection or browser blocker, then reopen the form.")), 15_000);
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.onload = () => {
        window.clearTimeout(timer);
        if (window.turnstile) resolve(window.turnstile);
        else reject(new Error("Verification is unavailable. Reopen the form to try again."));
      };
      script.onerror = () => {
        window.clearTimeout(timer);
        script.remove();
        reject(new Error("Verification could not load. Check your connection or browser blocker, then reopen the form."));
      };
      document.head.append(script);
    }).catch((error) => { turnstilePromise = null; throw error; });
    return turnstilePromise;
  }

  function verificationFeedback(kind, message, error = false) {
    if (kind === "editor") setEditorStatus(message, error);
    else if (kind === "review") setReviewStatus(message, error);
    else setLocationFeedback(elements.removeLocationStatus, message, error);
  }

  function updateVerificationControls(kind) {
    if (kind === "editor") updateEditorSaveButton();
    else if (kind === "review") updateReviewSaveButton();
    else {
      elements.removeLocationSubmit.disabled = locationSavePending || !suggestionsAvailable() || !verification.removal.token;
      elements.removeLocationSubmit.textContent = locationSavePending ? "Sending…" : "Send report";
    }
  }

  function clearVerification(kind) {
    const state = verification[kind];
    state.generation += 1;
    state.token = "";
    if (state.widgetId !== null && window.turnstile) window.turnstile.remove(state.widgetId);
    state.widgetId = null;
    updateVerificationControls(kind);
  }

  async function prepareVerification(kind) {
    clearVerification(kind);
    const state = verification[kind];
    const generation = state.generation;
    const retry = document.querySelector(`#${kind}-verification-retry`);
    retry.hidden = true;
    if (!suggestionsAvailable()) {
      verificationFeedback(kind, `${kind === "review" ? "Review submissions" : "Suggestions"} are temporarily unavailable. Your form will not be saved locally.`, true);
      return;
    }
    verificationFeedback(kind, `Your ${kind === "review" ? "review" : "suggestion"} will be reviewed before it appears in the guide.`);
    try {
      const turnstile = await loadTurnstile();
      if (generation !== state.generation) return;
      state.widgetId = turnstile.render(`#${kind}-turnstile`, {
        sitekey: publicConfig.turnstileSiteKey,
        action: kind === "review" ? "playground-review" : "playground-suggestion",
        "response-field": false,
        callback: (token) => {
          if (generation !== state.generation) return;
          state.token = token;
          retry.hidden = true;
          updateVerificationControls(kind);
        },
        "expired-callback": () => {
          if (generation !== state.generation) return;
          state.token = "";
          retry.hidden = false;
          updateVerificationControls(kind);
          verificationFeedback(kind, "Verification expired. Complete the check again before sending.", true);
        },
        "error-callback": () => {
          if (generation !== state.generation) return;
          state.token = "";
          retry.hidden = false;
          updateVerificationControls(kind);
          verificationFeedback(kind, "Verification failed to load. Check your connection or browser blocker, then choose Retry verification. Your edits are still here.", true);
        },
      });
    } catch (error) {
      if (generation === state.generation) {
        retry.hidden = false;
        verificationFeedback(kind, "Verification did not load. Check your connection or browser blocker, then choose Retry verification. Your edits are still here.", true);
      }
    }
  }

  async function sendSuggestion(kind, payload, endpoint = "/api/submissions") {
    const state = verification[kind];
    if (!suggestionsAvailable() || !state.token) throw new Error("Complete the verification check before sending.");
    try {
      return await apiJson(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, turnstileToken: state.token }),
      });
    } finally {
      state.token = "";
      if (state.widgetId !== null && window.turnstile) window.turnstile.reset(state.widgetId);
      updateVerificationControls(kind);
    }
  }

  async function submitEditorSuggestion(pg) {
    const baseline = editorPublicBaseline;
    const proposed = publicFields(pg);
    const changes = baseline ? sparseChanges(publicFields(baseline), proposed) : proposed;
    if (!Object.keys(changes).length) {
      setEditorStatus("Change at least one field before sending an update.", true, true);
      return;
    }
    const data = new FormData(elements.playgroundForm);
    const payload = {
      kind: baseline ? "edit" : "add", changes,
      notes: String(data.get("submissionNotes") || "").trim(),
      website: String(data.get("website") || ""),
      ...(baseline ? { targetId: baseline.id, baseVersion: baseline.version } : {}),
    };
    setProfileSaving(true);
    setEditorStatus("Sending for moderator review…");
    try {
      await sendSuggestion("editor", payload);
      editorBaseline = null;
      closeDialog(elements.editDialog);
      showToast("Suggestion received. It will appear after moderator approval.");
    } catch (error) {
      setEditorStatus(`${error.message} Your edits are still here.`, true, true);
    } finally {
      setProfileSaving(false);
    }
  }

  async function submitRemovalSuggestion(pg, data) {
    const baseline = removalPublicBaseline || pg;
    setLocationSaving(true);
    setLocationFeedback(elements.removeLocationStatus, "Sending for moderator review…");
    try {
      await sendSuggestion("removal", {
        kind: "remove", targetId: baseline.id, baseVersion: baseline.version,
        reason: String(data.get("removalReason") || ""),
        notes: String(data.get("removalNotes") || "").trim(),
        website: String(data.get("website") || ""),
      });
      closeDialog(elements.removeLocationDialog);
      showToast("Report received. The moderator will review it before changing the map.");
    } catch (error) {
      setLocationFeedback(elements.removeLocationStatus, `${error.message} Your report is still here.`, true);
    } finally {
      setLocationSaving(false);
    }
  }

  async function submitPublicReview() {
    const form = elements.reviewForm;
    if (reviewSavePending || !form.reportValidity()) return;
    const data = new FormData(form);
    const overall = nullableNumber(data.get("overall"));
    const comment = String(data.get("comment") || "").trim();
    if (overall === null && !comment) {
      setReviewStatus("Add an overall rating, a comment, or both before sending.", true, true);
      form.elements.comment.focus();
      return;
    }
    const playgroundId = String(data.get("playgroundId") || "");
    if (!currentPlayground(playgroundId)) {
      setReviewStatus("This playground is no longer available. Your review is still here.", true, true);
      return;
    }
    const payload = {
      playgroundId,
      displayName: String(data.get("displayName") || "").trim(),
      visitedAt: String(data.get("visitedAt") || ""),
      overall,
      fun: nullableNumber(data.get("fun")),
      condition: nullableNumber(data.get("condition")),
      shade: nullableNumber(data.get("shade")),
      crowding: String(data.get("crowding") || "unknown"),
      childAges: checkboxValues(data, "childAges"),
      comment,
      publishConsent: data.get("publishConsent") === "on",
      website: String(data.get("website") || ""),
    };
    setReviewSaving(true);
    setReviewStatus("Sending your review for moderator approval…");
    try {
      await sendSuggestion("review", payload, "/api/reviews");
      reviewBaseline = null;
      closeDialog(elements.reviewDialog);
      showToast("Review received. It will appear after moderator approval.");
    } catch (error) {
      setReviewStatus(`${error.message} Your review is still here.`, true, true);
    } finally {
      setReviewSaving(false);
    }
  }

  function readLegacyStore() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return normalizeStore(parsed);
    } catch (error) {
      console.warn("Could not read saved playground data.", error);
      return null;
    }
  }

  function openStorageDatabase() {
    return new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) {
        reject(new Error("IndexedDB is unavailable."));
        return;
      }

      let request;
      try {
        request = window.indexedDB.open(STORAGE_DB_NAME, STORAGE_DB_VERSION);
      } catch (error) {
        reject(error);
        return;
      }

      let settled = false;
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORAGE_OBJECT_STORE)) {
          database.createObjectStore(STORAGE_OBJECT_STORE);
        }
      };
      request.onsuccess = () => {
        if (settled) {
          request.result.close();
          return;
        }
        settled = true;
        resolve(request.result);
      };
      request.onerror = () => {
        if (settled) return;
        settled = true;
        reject(request.error || new Error("Browser storage could not be opened."));
      };
      request.onblocked = () => {
        if (settled) return;
        settled = true;
        reject(new Error("Browser storage is open in another tab and could not be upgraded."));
      };
    });
  }

  async function runStorageTransaction(mode, operation) {
    const database = await openStorageDatabase();
    try {
      return await new Promise((resolve, reject) => {
        let request;
        let result;
        let transaction;
        try {
          transaction = database.transaction(STORAGE_OBJECT_STORE, mode);
          request = operation(transaction.objectStore(STORAGE_OBJECT_STORE));
        } catch (error) {
          reject(error);
          return;
        }
        if (request) {
          request.onsuccess = () => {
            result = request.result;
          };
          request.onerror = () => reject(request.error || new Error("The browser storage request failed."));
        }
        transaction.oncomplete = () => resolve(result);
        transaction.onerror = () => reject(transaction.error || new Error("The browser storage transaction failed."));
        transaction.onabort = () => reject(transaction.error || new Error("The browser storage transaction was cancelled."));
      });
    } finally {
      database.close();
    }
  }

  function readIndexedStore() {
    return runStorageTransaction("readonly", (objectStore) => objectStore.get(STORAGE_RECORD_KEY));
  }

  function writeIndexedStore(value) {
    return runStorageTransaction("readwrite", (objectStore) => objectStore.put(value, STORAGE_RECORD_KEY));
  }

  function queueStorageOperation(operation) {
    const pending = storageWriteQueue.then(operation);
    storageWriteQueue = pending.catch(() => {});
    return pending;
  }

  async function loadStore() {
    const legacyStore = readLegacyStore();
    if (!("indexedDB" in window)) {
      storageBackend = "localstorage";
      return legacyStore || emptyStore();
    }

    let indexedStore;
    try {
      indexedStore = await readIndexedStore();
    } catch (error) {
      console.warn("IndexedDB could not be read; saving is disabled for this session to protect existing data.", error);
      indexedDbReadFailed = true;
      storageBackend = "localstorage";
      return legacyStore || emptyStore();
    }

    storageBackend = "indexeddb";
    if (indexedStore) {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch (error) {
        console.warn("Could not remove the legacy local-storage copy.", error);
      }
      return normalizeStore(indexedStore);
    }
    if (legacyStore) {
      try {
        await writeIndexedStore(legacyStore);
      } catch (error) {
        console.warn("Could not migrate the legacy notebook; continuing with limited local storage.", error);
        storageBackend = "localstorage";
        return legacyStore;
      }
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch (error) {
        console.warn("Could not remove the migrated local-storage copy.", error);
      }
      return legacyStore;
    }
    return emptyStore();
  }

  function normalizeStore(value) {
    const fresh = emptyStore();
    if (!value || typeof value !== "object") return fresh;
    const overrides = isPlainObject(value.overrides) ? { ...value.overrides } : {};
    const combinedWalnut = overrides["walnut-park-playgrounds"];
    if (isPlainObject(combinedWalnut)) {
      // Keep the old ID so existing photos, visit notes, favorites, and links stay with North.
      const wasCombined = Array.isArray(combinedWalnut.playAreas) && combinedWalnut.playAreas.length > 0;
      const north = { ...combinedWalnut, playAreas: [] };
      if (wasCombined || north.name === "Walnut Park Playgrounds") north.name = "Walnut Park North Playground";
      if (north.summary === "The City maps separate north and south play areas at Walnut Park.") {
        north.summary = "The northern playground at Walnut Park, with its own profile for equipment, photos, and visit notes.";
      }
      if (north.address === "2700 Lillard Dr, Davis, CA") north.address = "2700 Lillard Dr, Davis, CA 95618";
      if (isPlainObject(north.source) && north.source.label === "City facility directory, repair tracker + GIS park centroid") {
        north.source = { ...north.source, label: "City facility directory, repair tracker + owner-verified pin" };
      }
      overrides["walnut-park-playgrounds"] = north;
    }
    return {
      ...fresh,
      overrides,
      added: Array.isArray(value.added) ? value.added : [],
      reviews: Array.isArray(value.reviews) ? value.reviews : [],
      favorites: Array.isArray(value.favorites) ? value.favorites.filter((id) => typeof id === "string") : [],
      updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : null,
    };
  }

  async function writeStoredStore(value) {
    if (indexedDbReadFailed) {
      const error = new Error("Existing browser data could not be read safely.");
      error.name = "StorageReadError";
      throw error;
    }
    if ("indexedDB" in window && !indexedDbReadFailed) {
      try {
        await writeIndexedStore(value);
        storageBackend = "indexeddb";
        try {
          localStorage.removeItem(STORAGE_KEY);
        } catch (error) {
          console.warn("Could not remove the legacy local-storage copy.", error);
        }
        return;
      } catch (error) {
        if (storageBackend === "indexeddb") throw error;
        console.warn("Could not use IndexedDB; trying limited local storage.", error);
      }
    }

    const serialized = JSON.stringify(value);
    if (serialized.length > MAX_LEGACY_STORED_DATA_CHARS) {
      const error = new Error("The fallback local notebook has reached its photo storage limit.");
      error.name = "QuotaExceededError";
      throw error;
    }
    localStorage.setItem(STORAGE_KEY, serialized);
    storageBackend = "localstorage";
  }

  function storageFailureMessage(error) {
    if (error && error.name === "StorageReadError") {
      return "Saved browser data couldn't be opened safely, so saving is paused. Keep this editor open and reload the site in another tab before trying again.";
    }
    const quotaFailure = error && (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED");
    if (quotaFailure) {
      return "This browser's private storage is full. Export a backup, then remove an older photo and try again.";
    }
    return "This browser couldn't save your changes. Export a backup before closing, then check that private browser storage is allowed.";
  }

  async function saveStore() {
    if (IS_PUBLIC) return false;
    const previousUpdatedAt = store.updatedAt;
    store.updatedAt = new Date().toISOString();
    lastSaveError = "";
    const snapshot = clone(store);
    try {
      await queueStorageOperation(() => writeStoredStore(snapshot));
      updateDataStatus();
      return true;
    } catch (error) {
      store.updatedAt = previousUpdatedAt;
      lastSaveError = storageFailureMessage(error);
      console.error("Could not save playground data.", error);
      showToast(lastSaveError);
      return false;
    }
  }

  function isPlainObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function deepMerge(base, override) {
    if (!isPlainObject(base) || !isPlainObject(override)) return clone(override);
    const output = clone(base);
    Object.keys(override).forEach((key) => {
      if (isPlainObject(override[key]) && isPlainObject(output[key])) {
        output[key] = deepMerge(output[key], override[key]);
      } else {
        output[key] = clone(override[key]);
      }
    });
    return output;
  }

  function defaultPlayground() {
    return {
      id: "",
      name: "",
      parkName: "",
      address: "",
      coordinates: { lat: DAVIS_CENTER[0], lng: DAVIS_CENTER[1] },
      summary: "",
      cityUrl: "",
      googleMapsUrl: "",
      photos: [],
      playAreas: [],
      source: { label: "Owner-added", url: "" },
      equipment: {
        structures: null,
        slides: null,
        climbers: null,
        height: "unknown",
        platforms: "unknown",
        swings: { flat: null, bucket: null, adaptive: null },
        features: [],
      },
      site: {
        ageBands: [],
        challenge: "unknown",
        surfaces: [],
        fencing: "unknown",
        gate: null,
        shadeEquipment: "unknown",
        shadeSeating: "unknown",
        restroom: "unknown",
        drinkingFountain: null,
        benches: null,
        picnicTables: null,
        parking: "unknown",
        bikeRack: null,
      },
      accessibility: {
        stepFree: "unknown",
        accessibleSurface: "unknown",
        rampedStructure: "unknown",
        transferPlatform: "unknown",
        adaptiveSwing: "unknown",
        groundLevelSensory: "unknown",
        accessibleSeating: "unknown",
      },
      privateNotes: "",
      observedAt: "",
      catalogStatus: "active",
      removalReason: "",
      removalNotes: "",
      removedAt: "",
      isCustom: false,
    };
  }

  function normalizePlayground(input) {
    const pg = deepMerge(defaultPlayground(), input || {});
    pg.id = String(pg.id || "");
    pg.name = String(pg.name || "Unnamed playground");
    pg.parkName = String(pg.parkName || "");
    pg.address = String(pg.address || "");
    pg.summary = String(pg.summary || "");
    pg.cityUrl = safeUrl(pg.cityUrl);
    pg.googleMapsUrl = safeUrl(pg.googleMapsUrl);
    pg.coordinates.lat = finiteNumber(pg.coordinates && pg.coordinates.lat, DAVIS_CENTER[0]);
    pg.coordinates.lng = finiteNumber(pg.coordinates && pg.coordinates.lng, DAVIS_CENTER[1]);
    pg.photos = Array.isArray(pg.photos)
      ? pg.photos
          .map((photo) => (typeof photo === "string" ? { url: photo } : photo))
          .filter((photo) => photo && safeImageUrl(photo.url))
          .map((photo, index) => ({
            id: String(photo.id || `${pg.id || "playground"}-photo-${index + 1}`),
            url: safeImageUrl(photo.url),
            alt: String(photo.alt || `Photo of ${pg.name}`),
            attribution: String(photo.attribution || ""),
          }))
      : [];
    pg.playAreas = Array.isArray(pg.playAreas)
      ? pg.playAreas
          .filter((area) => area && area.coordinates)
          .map((area, index) => ({
            id: String(area.id || `${pg.id}-area-${index + 1}`),
            label: String(area.label || `Play area ${index + 1}`),
            coordinates: {
              lat: finiteNumber(area.coordinates.lat, pg.coordinates.lat),
              lng: finiteNumber(area.coordinates.lng, pg.coordinates.lng),
            },
          }))
      : [];
    pg.equipment.features = stringArray(pg.equipment.features);
    pg.site.ageBands = stringArray(pg.site.ageBands);
    pg.site.surfaces = stringArray(pg.site.surfaces);
    pg.catalogStatus = pg.catalogStatus === "hidden" ? "hidden" : "active";
    pg.removalReason = Object.hasOwn(REMOVAL_REASONS, pg.removalReason) ? pg.removalReason : "";
    pg.removalNotes = String(pg.removalNotes || "").slice(0, 500);
    pg.removedAt = String(pg.removedAt || "");
    return pg;
  }

  function getAllPlaygrounds() {
    if (IS_PUBLIC) return publicPlaygrounds.map(normalizePlayground);
    const starter = seedPlaygrounds.map((pg) => {
      const base = normalizePlayground(pg);
      const override = store.overrides[base.id];
      return normalizePlayground(override ? deepMerge(base, override) : base);
    });
    const starterIds = new Set(starter.map((pg) => pg.id));
    const custom = store.added
      .map(normalizePlayground)
      .filter((pg) => pg.id && !starterIds.has(pg.id));
    return [...starter, ...custom];
  }

  function getPlaygrounds() {
    return getAllPlaygrounds().filter((pg) => pg.catalogStatus !== "hidden");
  }

  function stringArray(value) {
    return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
  }

  function finiteNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function nullableNumber(value) {
    if (value === "" || value === null || typeof value === "undefined") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function safeUrl(value) {
    if (!value || typeof value !== "string") return "";
    try {
      const url = new URL(value, window.location.href);
      return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
    } catch (_error) {
      return "";
    }
  }

  function safeImageUrl(value) {
    if (!value || typeof value !== "string") return "";
    if (/^data:image\/(?:jpeg|png|webp);base64,/i.test(value)) {
      return value.length <= MAX_PHOTO_DATA_URL_CHARS ? value : "";
    }
    return safeUrl(value);
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function titleCase(value) {
    return String(value || "")
      .replaceAll("_", " ")
      .replace(/\b\w/g, (letter) => letter.toUpperCase());
  }

  function pluralize(count, singular, plural = `${singular}s`) {
    return `${count} ${count === 1 ? singular : plural}`;
  }

  function isKnown(value) {
    return value !== null && value !== "" && value !== "unknown" && typeof value !== "undefined";
  }

  function profileFields(pg) {
    return [
      pg.equipment.structures,
      pg.equipment.slides,
      pg.equipment.climbers,
      pg.equipment.height,
      pg.equipment.platforms,
      pg.equipment.swings.flat,
      pg.equipment.swings.bucket,
      pg.equipment.swings.adaptive,
      pg.site.challenge,
      pg.site.fencing,
      pg.site.shadeEquipment,
      pg.site.shadeSeating,
      pg.site.restroom,
      pg.site.parking,
      pg.accessibility.stepFree,
      pg.accessibility.accessibleSurface,
      pg.accessibility.rampedStructure,
      pg.accessibility.adaptiveSwing,
    ];
  }

  function completionScore(pg) {
    const fields = profileFields(pg);
    const known = fields.filter(isKnown).length;
    return Math.round((known / fields.length) * 100);
  }

  function profileStarted(pg) {
    return completionScore(pg) > 0 || Boolean(pg.observedAt || pg.privateNotes || pg.photos.length);
  }

  function reviewsFor(playgroundId) {
    return store.reviews
      .filter((review) => review && review.playgroundId === playgroundId)
      .sort((a, b) => String(b.visitedAt || b.createdAt).localeCompare(String(a.visitedAt || a.createdAt)));
  }

  function averageRating(playgroundId) {
    const ratings = reviewsFor(playgroundId)
      .map((review) => Number(review.overall))
      .filter((rating) => rating >= 1 && rating <= 5);
    if (!ratings.length) return null;
    return ratings.reduce((sum, value) => sum + value, 0) / ratings.length;
  }

  function hasSwings(pg) {
    return [pg.equipment.swings.flat, pg.equipment.swings.bucket, pg.equipment.swings.adaptive].some(
      (value) => Number(value) > 0,
    );
  }

  function hasAccessFeature(pg) {
    return Object.values(pg.accessibility).some((value) => value === "yes" || value === "partial");
  }

  function selectedAccessibilityFeatures() {
    return Array.from(elements.accessibilityFilter.querySelectorAll("input[name='accessibilityFeature']:checked"))
      .map((input) => input.value)
      .filter((key) => Object.hasOwn(ACCESSIBILITY_FILTER_LABELS, key));
  }

  function renderAccessibilityFilterSummary() {
    const selected = selectedAccessibilityFeatures();
    const includePartial = elements.accessibilityPartial.checked;
    elements.accessibilityCount.textContent = selected.length ? `${selected.length} selected` : "Any";
    elements.accessibilityActive.textContent = [
      ...selected.map((key) => ACCESSIBILITY_FILTER_LABELS[key]),
      ...(includePartial ? ["Partial observations included"] : []),
    ].join(" · ");
    elements.accessibilityActive.hidden = !selected.length && !includePartial;
    elements.accessibilityActive.title = elements.accessibilityActive.textContent;
    elements.accessibilityFilter.classList.toggle("has-active-filters", selected.length > 0 || includePartial);
    elements.clearAccessibility.disabled = !selected.length && !includePartial;
  }

  function resetAccessibilityFilters() {
    elements.accessibilityFilter.querySelectorAll("input[name='accessibilityFeature']").forEach((input) => { input.checked = false; });
    elements.accessibilityPartial.checked = false;
  }

  function applyFilters(playgrounds) {
    const query = normalizeSearch(elements.search.value);
    const age = elements.ageFilter.value;
    const feature = elements.featureFilter.value;
    const status = elements.statusFilter.value;
    const accessibility = selectedAccessibilityFeatures();
    const includePartial = elements.accessibilityPartial.checked;

    return playgrounds
      .filter((pg) => {
        if (query) {
          const haystack = normalizeSearch([pg.name, pg.parkName, pg.address, pg.summary].join(" "));
          if (!haystack.includes(query)) return false;
        }
        if (age !== "all" && !pg.site.ageBands.includes(age)) return false;
        if (feature !== "all" && !matchesFeature(pg, feature)) return false;
        if (!accessibility.every((key) => pg.accessibility[key] === "yes" || (includePartial && pg.accessibility[key] === "partial"))) return false;
        if (status === "started" && !profileStarted(pg)) return false;
        if (status === "needs-visit" && profileStarted(pg)) return false;
        if (status === "favorites" && !store.favorites.includes(pg.id)) return false;
        return true;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  function normalizeSearch(value) {
    return String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLocaleLowerCase()
      .trim();
  }

  function matchesFeature(pg, feature) {
    if (feature === "swings") return hasSwings(pg);
    if (feature === "shade") return ["some", "mostly", "full"].includes(pg.site.shadeEquipment);
    if (feature === "fenced") return pg.site.fencing === "full";
    if (feature === "restroom") return ["on_site", "nearby"].includes(pg.site.restroom);
    return true;
  }

  function cardTags(pg) {
    const tags = [];
    if (!profileStarted(pg)) return [{ label: "Needs a visit", className: "needs-visit" }];
    if (pg.site.ageBands.length) tags.push({ label: pg.site.ageBands.filter((age) => age !== "not_posted").join(" + ") });
    if (hasSwings(pg)) tags.push({ label: "Swings" });
    if (["some", "mostly", "full"].includes(pg.site.shadeEquipment)) tags.push({ label: `${titleCase(pg.site.shadeEquipment)} shade` });
    if (pg.site.fencing === "full") tags.push({ label: "Fenced" });
    if (hasAccessFeature(pg)) tags.push({ label: "Access features" });
    if (!tags.length) tags.push({ label: `${completionScore(pg)}% profiled` });
    return tags.slice(0, 3);
  }

  function placeholderSvg() {
    return `<svg aria-hidden="true" viewBox="0 0 48 48"><path d="M8 37c6-1 9-6 10-13l2-12h8l2 12c1 7 4 12 10 13M14 19h20M16 29h16"/><circle cx="24" cy="8" r="4"/></svg>`;
  }

  function starSvg() {
    return `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m12 2.8 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9L6.4 20l1.1-6.2L3 9.4l6.2-.9L12 2.8Z"/></svg>`;
  }

  function renderCards(playgrounds) {
    elements.resultCount.textContent = String(playgrounds.length);
    if (!playgrounds.length) {
      elements.list.innerHTML = `
        <div class="empty-results">
          <strong>No playgrounds match</strong>
          <p>Try clearing a filter or searching for a different name.</p>
        </div>`;
      return;
    }

    elements.list.innerHTML = playgrounds
      .map((pg) => {
        const photo = pg.photos[0];
        const rating = averageRating(pg.id);
        const tags = cardTags(pg);
        return `
          <button class="playground-card ${selectedId === pg.id ? "is-selected" : ""}" type="button" data-playground-id="${escapeHtml(pg.id)}" aria-label="View ${escapeHtml(pg.name)}">
            <span class="card-thumb">
              ${
                photo
                  ? `<img src="${escapeHtml(photo.url)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
                  : `<span class="card-thumb-placeholder">${placeholderSvg()}</span>`
              }
            </span>
            <span class="card-copy">
              <span class="card-title-row">
                <h3>${escapeHtml(pg.name)}</h3>
                ${rating ? `<span class="card-rating">${starSvg()} ${rating.toFixed(1)}</span>` : ""}
              </span>
              <span class="card-address">${escapeHtml(pg.address || pg.parkName || "Davis, California")}</span>
              <span class="card-tags">
                ${tags.map((tag) => `<span class="mini-tag ${tag.className || ""}">${escapeHtml(tag.label)}</span>`).join("")}
              </span>
            </span>
          </button>`;
      })
      .join("");

    elements.list.querySelectorAll("img").forEach((image) => {
      image.addEventListener("error", () => {
        const wrapper = image.parentElement;
        image.remove();
        wrapper.insertAdjacentHTML("beforeend", `<span class="card-thumb-placeholder">${placeholderSvg()}</span>`);
      });
    });
  }

  function initMap() {
    if (!window.L || !document.querySelector("#map")) {
      elements.mapUnavailable.hidden = false;
      return;
    }

    map = L.map("map", {
      center: DAVIS_CENTER,
      zoom: 13,
      zoomControl: false,
      minZoom: 11,
      maxZoom: 19,
      maxBoundsViscosity: 0.75,
    });

    L.control.zoom({ position: "topright" }).addTo(map);
    markerLayer = L.layerGroup().addTo(map);

    if (!window.maplibregl || typeof L.maplibreGL !== "function") {
      elements.mapUnavailable.hidden = false;
      return;
    }

    if (typeof window.maplibregl.supported === "function" && !window.maplibregl.supported()) {
      elements.mapUnavailable.hidden = false;
      return;
    }

    try {
      const baseLayer = L.maplibreGL({
        style: OPENFREEMAP_STYLE,
        attributionControl: {
          customAttribution:
            '<a href="https://openfreemap.org/">OpenFreeMap</a> &middot; &copy; <a href="https://openmaptiles.org/">OpenMapTiles</a> &middot; Data from <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
        },
      }).addTo(map);
      const vectorMap = baseLayer.getMaplibreMap();
      const loadTimeout = window.setTimeout(() => {
        elements.mapUnavailable.hidden = false;
      }, MAP_LOAD_TIMEOUT_MS);

      vectorMap.once("load", () => {
        window.clearTimeout(loadTimeout);
        elements.mapUnavailable.hidden = true;
      });
      vectorMap.on("error", (event) => {
        console.warn("The OpenFreeMap basemap reported an error.", event && event.error ? event.error : event);
      });
    } catch (error) {
      elements.mapUnavailable.hidden = false;
      console.warn("Could not initialize the OpenFreeMap basemap.", error);
    }
  }

  function renderMarkers(playgrounds) {
    if (!map || !markerLayer) return;
    markerLayer.clearLayers();
    markers.clear();

    playgrounds.forEach((pg) => {
      const started = profileStarted(pg);
      const selected = selectedId === pg.id;
      mapPoints(pg).forEach((point) => {
        const marker = L.marker([point.coordinates.lat, point.coordinates.lng], {
          icon: L.divIcon({
            className: "playground-pin-wrapper",
            html: `<span class="playground-pin ${started ? "is-profiled" : "is-unprofiled"} ${selected ? "is-selected" : ""}"><span class="sr-only">${escapeHtml(pg.name)}</span></span>`,
            iconSize: selected ? [26, 26] : [20, 20],
            iconAnchor: selected ? [13, 13] : [10, 10],
          }),
          keyboard: true,
          title: point.label ? `${pg.name} — ${point.label}` : pg.name,
          riseOnHover: true,
        });
        marker.bindTooltip(escapeHtml(point.label ? `${pg.name} · ${point.label}` : pg.name), {
          direction: "top",
          offset: [0, -7],
          className: "playground-tooltip",
        });
        marker.on("click", () => selectPlayground(pg.id, { fly: false }));
        marker.addTo(markerLayer);
        markers.set(`${pg.id}:${point.id}`, marker);
      });
    });
  }

  function mapPoints(pg) {
    if (Array.isArray(pg.playAreas) && pg.playAreas.length) return pg.playAreas;
    return [{ id: "primary", label: "", coordinates: pg.coordinates }];
  }

  function pointCoordinates(playgrounds) {
    return playgrounds.flatMap((pg) => mapPoints(pg).map((point) => [point.coordinates.lat, point.coordinates.lng]));
  }

  function fitVisibleMarkers() {
    if (!map || !filteredPlaygrounds.length) return;
    if (filteredPlaygrounds.length === 1) {
      const pg = filteredPlaygrounds[0];
      map.flyTo([pg.coordinates.lat, pg.coordinates.lng], 15, { duration: 0.55 });
      return;
    }
    const bounds = L.latLngBounds(pointCoordinates(filteredPlaygrounds));
    map.fitBounds(bounds, { padding: [34, 34], maxZoom: 15, animate: true });
  }

  function currentPlayground(id) {
    return getPlaygrounds().find((pg) => pg.id === id) || null;
  }

  function selectPlayground(id, options = {}) {
    const pg = currentPlayground(id);
    if (!pg) return;
    selectedId = id;
    renderDirectoryAndMap();
    renderDetail(pg);
    elements.detailPanel.classList.add("is-open");
    elements.detailPanel.setAttribute("aria-hidden", "false");
    if (options.fly !== false && map) {
      const xOffset = window.innerWidth > 760 ? -130 : 0;
      const targetPoint = map.project([pg.coordinates.lat, pg.coordinates.lng], Math.max(map.getZoom(), 14));
      const target = map.unproject(targetPoint.subtract([xOffset, 0]), Math.max(map.getZoom(), 14));
      map.flyTo(target, Math.max(map.getZoom(), 14), { duration: 0.55 });
    }
    if (options.updateHash !== false) {
      history.replaceState(null, "", `${window.location.pathname}${window.location.search}#playground=${encodeURIComponent(id)}`);
    }
    const selectedCard = elements.list.querySelector(`[data-playground-id="${cssEscape(id)}"]`);
    if (selectedCard) {
      const listRect = elements.list.getBoundingClientRect();
      const cardRect = selectedCard.getBoundingClientRect();
      if (cardRect.top < listRect.top || cardRect.bottom > listRect.bottom) {
        elements.list.scrollTo({
          top: elements.list.scrollTop + cardRect.top - listRect.top - 12,
          behavior: "smooth",
        });
      }
    }
  }

  function closeDetail(options = {}) {
    selectedId = null;
    elements.detailPanel.classList.remove("is-open");
    elements.detailPanel.setAttribute("aria-hidden", "true");
    renderDirectoryAndMap();
    if (options.updateHash !== false && window.location.hash.startsWith("#playground=")) {
      history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    }
  }

  function cssEscape(value) {
    return window.CSS && CSS.escape ? CSS.escape(value) : String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  }

  function generatedMapsUrl(pg) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${pg.coordinates.lat},${pg.coordinates.lng}`)}`;
  }

  function displayFact(value, label, word = false) {
    const shown = isKnown(value) ? titleCase(value) : "—";
    return `<div class="fact-card"><strong class="${word ? "word-value" : ""}">${escapeHtml(shown)}</strong><span>${escapeHtml(label)}</span></div>`;
  }

  function swingTotal(pg) {
    const counts = [pg.equipment.swings.flat, pg.equipment.swings.bucket, pg.equipment.swings.adaptive].filter((v) => v !== null);
    return counts.length ? counts.reduce((sum, value) => sum + Number(value || 0), 0) : null;
  }

  function equipmentMarkup(pg) {
    if (!profileStarted(pg)) {
      return `<div class="unknown-message">No field inventory yet. Add one after your first visit.</div>`;
    }
    const facts = [
      displayFact(pg.equipment.structures, "Structures"),
      displayFact(pg.equipment.slides, "Slides"),
      displayFact(pg.equipment.climbers, "Climbers"),
      displayFact(swingTotal(pg), "Swings"),
      displayFact(pg.equipment.height, "Height", true),
      displayFact(pg.equipment.platforms, "Platforms", true),
    ].join("");

    const swingTags = [];
    if (pg.equipment.swings.flat !== null) swingTags.push(`${pg.equipment.swings.flat} flat swing${pg.equipment.swings.flat === 1 ? "" : "s"}`);
    if (pg.equipment.swings.bucket !== null) swingTags.push(`${pg.equipment.swings.bucket} bucket swing${pg.equipment.swings.bucket === 1 ? "" : "s"}`);
    if (pg.equipment.swings.adaptive !== null) swingTags.push(`${pg.equipment.swings.adaptive} adaptive swing${pg.equipment.swings.adaptive === 1 ? "" : "s"}`);
    const tags = [...swingTags, ...pg.equipment.features];
    return `
      <div class="fact-grid">${facts}</div>
      ${tags.length ? `<div class="feature-tags">${tags.map((tag) => `<span class="feature-tag">${escapeHtml(tag)}</span>`).join("")}</div>` : ""}`;
  }

  function amenityMarkup(pg) {
    const items = [];
    const add = (condition, label) => {
      if (condition) items.push(label);
    };
    add(pg.site.ageBands.length > 0, `Ages ${pg.site.ageBands.filter((age) => age !== "not_posted").join(" + ") || "not posted"}`);
    add(isKnown(pg.site.challenge), `${titleCase(pg.site.challenge)} challenge`);
    add(pg.site.surfaces.length > 0, pg.site.surfaces.map(titleCase).join(" + "));
    add(isKnown(pg.site.fencing), pg.site.fencing === "none" ? "No fencing" : `${titleCase(pg.site.fencing)} fencing`);
    add(pg.site.gate === true, "Gate present");
    add(isKnown(pg.site.shadeEquipment), `${titleCase(pg.site.shadeEquipment)} equipment shade`);
    add(isKnown(pg.site.shadeSeating), `${titleCase(pg.site.shadeSeating)} seating shade`);
    add(isKnown(pg.site.restroom), `Restroom: ${titleCase(pg.site.restroom)}`);
    add(pg.site.drinkingFountain === true, "Drinking fountain");
    add(pg.site.benches !== null, pluralize(Number(pg.site.benches), "bench", "benches"));
    add(pg.site.picnicTables !== null, pluralize(Number(pg.site.picnicTables), "picnic table"));
    add(isKnown(pg.site.parking), `Parking: ${titleCase(pg.site.parking)}`);
    add(pg.site.bikeRack === true, "Bike rack");
    if (!items.length) return `<div class="unknown-message">Comfort and amenity details haven’t been checked yet.</div>`;
    return `<ul class="amenity-list">${items.map((item) => `<li><i>✓</i>${escapeHtml(item)}</li>`).join("")}</ul>`;
  }

  function accessMarkup(pg) {
    const labels = {
      stepFree: "Step-free route",
      accessibleSurface: "Accessible surfacing",
      rampedStructure: "Ramped structure",
      transferPlatform: "Transfer platform",
      adaptiveSwing: "Adaptive swing",
      groundLevelSensory: "Ground-level sensory play",
      accessibleSeating: "Accessible seating/table",
    };
    const items = Object.entries(labels)
      .filter(([key]) => ["yes", "partial"].includes(pg.accessibility[key]))
      .map(([key, label]) => ({ label, value: pg.accessibility[key] }));
    if (!items.length) {
      return `<div class="unknown-message">No positive accessibility observations are recorded yet. This does not mean features are absent.</div>`;
    }
    return `<ul class="access-list">${items
      .map((item) => `<li class="${item.value === "partial" ? "is-partial" : ""}"><i>${item.value === "partial" ? "~" : "✓"}</i>${escapeHtml(item.label)}</li>`)
      .join("")}</ul>`;
  }

  function starRow(rating) {
    const rounded = Math.round(rating);
    return `<span class="stars" aria-label="${rating.toFixed(1)} out of 5 stars">${Array.from({ length: 5 }, (_item, index) => `<svg aria-hidden="true" viewBox="0 0 24 24" style="opacity:${index < rounded ? 1 : 0.22}"><path d="m12 2.8 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9L6.4 20l1.1-6.2L3 9.4l6.2-.9L12 2.8Z"/></svg>`).join("")}</span>`;
  }

  function reviewMarkup(pg) {
    const reviews = reviewsFor(pg.id);
    if (!reviews.length) {
      return `<div class="unknown-message">No visit notes yet. Your first impression can be the start of this profile.</div>`;
    }
    const average = averageRating(pg.id);
    return `
      <div class="rating-summary">
        <strong class="rating-number">${average.toFixed(1)}</strong>
        <div>${starRow(average)}<div class="rating-meta">${pluralize(reviews.length, "private visit note")}</div></div>
      </div>
      <div class="review-list">
        ${reviews
          .map((review) => {
            const tags = [
              review.crowding && review.crowding !== "unknown" ? titleCase(review.crowding) : "",
              ...(Array.isArray(review.childAges) ? review.childAges.map((age) => `Ages ${age}`) : []),
            ].filter(Boolean);
            return `<article class="review-card">
              <div class="review-card-header">
                <strong>${starRow(Number(review.overall))}</strong>
                <time datetime="${escapeHtml(review.visitedAt || "")}">${escapeHtml(formatDate(review.visitedAt))}</time>
              </div>
              ${review.comment ? `<p>${escapeHtml(review.comment)}</p>` : ""}
              ${tags.length ? `<div class="review-tags">${tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}</div>` : ""}
            </article>`;
          })
          .join("")}
      </div>`;
  }

  function publicReviewState(playgroundId) {
    if (!publicReviewStates.has(playgroundId)) {
      publicReviewStates.set(playgroundId, {
        reviews: [], summary: null, page: 0, hasMore: false,
        loaded: false, loading: false, error: "", failedPage: null, pendingPage: null,
      });
    }
    return publicReviewStates.get(playgroundId);
  }

  function publicReviewSectionMarkup(pg) {
    return `<section class="detail-section public-reviews-section" id="public-reviews-section" data-review-playground="${escapeHtml(pg.id)}" aria-labelledby="public-reviews-title">
      <div class="section-heading"><h3 id="public-reviews-title">Playground ratings &amp; reviews</h3></div>
      <p class="field-help">Reviews are public after moderator approval.</p>
      <div id="public-review-summary"></div>
      <div class="review-list" id="public-review-list"></div>
      <p class="public-review-status" id="public-review-status" role="status" aria-live="polite"></p>
      <div class="public-review-controls">
        <button class="button button-secondary" type="button" data-detail-action="review" ${suggestionsAvailable() ? "" : "disabled"}>Add a review</button>
        <button class="button button-secondary" type="button" data-review-action="more" hidden>Show more reviews</button>
        <button class="button button-secondary" type="button" data-review-action="retry" hidden>Retry loading reviews</button>
      </div>
    </section>`;
  }

  function validReviewRating(value) {
    return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 5;
  }

  function publicReviewMarkup(review) {
    const tags = [
      ["fun", "Fun"], ["condition", "Condition"], ["shade", "Shade"],
    ].filter(([key]) => validReviewRating(review[key]))
      .map(([key, label]) => `${label}: ${review[key]}/5`);
    if (["quiet", "comfortable", "busy", "packed"].includes(review.crowding)) tags.push(titleCase(review.crowding));
    if (Array.isArray(review.childAges)) {
      review.childAges.filter((age) => ["0–2", "2–5", "5–8", "9–12"].includes(age)).forEach((age) => tags.push(`Ages ${age}`));
    }
    const date = review.visitedAt || review.publishedAt || review.createdAt || "";
    return `<article class="review-card" data-public-review-id="${escapeHtml(review.id)}">
      <div class="public-review-author"><strong>${escapeHtml(review.displayName || "Anonymous visitor")}</strong>${date ? `<time datetime="${escapeHtml(date)}">${review.visitedAt ? "Visited" : "Published"} ${escapeHtml(formatDate(date))}</time>` : ""}</div>
      ${validReviewRating(review.overall) ? starRow(review.overall) : '<span class="rating-meta">Comment only</span>'}
      ${review.comment ? `<p class="public-review-comment">${escapeHtml(review.comment)}</p>` : ""}
      ${tags.length ? `<div class="review-tags">${tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}</div>` : ""}
    </article>`;
  }

  function renderPublicReviews(playgroundId) {
    const section = document.querySelector("#public-reviews-section");
    if (!section || selectedId !== playgroundId || section.dataset.reviewPlayground !== playgroundId) return;
    const state = publicReviewState(playgroundId);
    const summary = section.querySelector("#public-review-summary");
    const list = section.querySelector("#public-review-list");
    const status = section.querySelector("#public-review-status");
    const more = section.querySelector("[data-review-action='more']");
    const retry = section.querySelector("[data-review-action='retry']");
    section.setAttribute("aria-busy", String(state.loading));
    if (state.loaded && state.summary) {
      const reviewCount = Math.max(0, Number(state.summary.reviewCount) || 0);
      const ratingCount = Math.max(0, Number(state.summary.ratingCount) || 0);
      const average = state.summary.averageRating;
      const rated = ratingCount > 0 && typeof average === "number" && Number.isFinite(average) && average >= 1 && average <= 5;
      summary.innerHTML = `<div class="rating-summary">
        <strong class="rating-number">${rated ? average.toFixed(1) : "—"}</strong>
        <div>${rated ? starRow(average) : '<span class="rating-meta">No overall ratings yet</span>'}<div class="rating-meta">${pluralize(reviewCount, "approved review")} · ${pluralize(ratingCount, "overall rating")}</div></div>
      </div>`;
    } else summary.replaceChildren();
    if (list.renderedReviews !== state.reviews) {
      const scroll = elements.detailPanel.scrollTop;
      const appending = state.page > 1 && list.children.length > 0;
      list.innerHTML = state.reviews.map(publicReviewMarkup).join("");
      list.renderedReviews = state.reviews;
      if (appending) elements.detailPanel.scrollTop = scroll;
    }
    status.classList.toggle("is-error", Boolean(state.error));
    status.textContent = state.error
      ? `${state.loaded ? "More reviews" : "Reviews"} could not be loaded. ${state.error}`
      : state.loading
        ? (state.loaded ? "Loading more approved reviews…" : "Loading approved reviews…")
        : state.loaded && !state.reviews.length ? "No approved reviews yet. You can be the first to share a visit." : "";
    status.hidden = !status.textContent;
    more.hidden = !state.loaded || !state.hasMore;
    more.disabled = state.loading;
    more.textContent = state.loading && state.pendingPage > 1 ? "Loading more…" : "Show more reviews";
    retry.hidden = !state.error;
    retry.disabled = state.loading;
  }

  async function loadPublicReviews(playgroundId, requestedPage = null) {
    if (!IS_PUBLIC) return;
    const state = publicReviewState(playgroundId);
    if (state.loading || (requestedPage === null && state.loaded)) {
      renderPublicReviews(playgroundId);
      return;
    }
    const page = requestedPage || 1;
    state.loading = true;
    state.pendingPage = page;
    state.error = "";
    renderPublicReviews(playgroundId);
    try {
      const result = await apiJson(`/api/reviews?playgroundId=${encodeURIComponent(playgroundId)}&page=${page}`);
      if (!Array.isArray(result.reviews) || !isPlainObject(result.summary) || Number(result.page) !== page) {
        throw new Error("The server returned an incomplete response. Please retry.");
      }
      const incoming = result.reviews.filter((review) => review && typeof review.id === "string" && review.playgroundId === playgroundId);
      if (page === 1) state.reviews = incoming;
      else {
        const ids = new Set(state.reviews.map((review) => review.id));
        state.reviews = [...state.reviews, ...incoming.filter((review) => !ids.has(review.id))];
      }
      state.summary = result.summary;
      state.page = page;
      state.hasMore = result.hasMore === true;
      state.loaded = true;
      state.failedPage = null;
    } catch (error) {
      state.error = error.message || "Please retry.";
      state.failedPage = page;
    } finally {
      state.loading = false;
      state.pendingPage = null;
      renderPublicReviews(playgroundId);
    }
  }

  function renderDetail(pg) {
    activeDetailPhotoIndex = 0;
    const photo = pg.photos[0];
    const mapsUrl = pg.googleMapsUrl || generatedMapsUrl(pg);
    const score = completionScore(pg);
    const started = profileStarted(pg);
    const favorite = store.favorites.includes(pg.id);
    const sourceLabel = pg.source && pg.source.label ? pg.source.label : seedBundle.source.name || "Starter catalog";
    const sourceUrl = safeUrl((pg.source && pg.source.url) || seedBundle.source.url || "");
    const observedCopy = pg.observedAt ? `Observed ${formatDate(pg.observedAt)}` : "Not field-verified yet";

    elements.detailContent.innerHTML = `
      <div class="detail-hero">
        ${
          photo
            ? `<img src="${escapeHtml(photo.url)}" alt="${escapeHtml(photo.alt)}" referrerpolicy="no-referrer" />`
            : `<div class="detail-hero-placeholder">${placeholderSvg()}</div>`
        }
        ${photo ? `<button class="detail-photo-expand" type="button" data-open-detail-photo aria-label="View photo 1 of ${pg.photos.length} larger"><span>View larger</span></button>` : ""}
        ${pg.photos.length ? `<span class="photo-count">${pluralize(pg.photos.length, "photo")}</span>` : ""}
      </div>
      ${
        pg.photos.length > 1
          ? `<div class="detail-photo-strip" role="group" aria-label="Playground photos">
              ${pg.photos
                .map(
                  (item, index) => `
                    <button class="detail-photo-thumbnail ${index === 0 ? "is-active" : ""}" type="button" data-detail-photo="${index}" aria-label="Show photo ${index + 1}" aria-pressed="${index === 0 ? "true" : "false"}">
                      <img src="${escapeHtml(item.url)}" alt="" loading="lazy" referrerpolicy="no-referrer" />
                    </button>`,
                )
                .join("")}
            </div>`
          : ""
      }
      <div class="detail-body">
        <p class="detail-kicker">${escapeHtml(pg.parkName || "Davis playground")}</p>
        <div class="detail-title-row">
          <h2>${escapeHtml(pg.name)}</h2>
          ${IS_PUBLIC ? "" : `<button class="favorite-button ${favorite ? "is-favorite" : ""}" type="button" data-detail-action="favorite" aria-label="${favorite ? "Remove from" : "Add to"} favorites">
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.7-7.5 1.1-1.1a5.5 5.5 0 0 0 0-7.8Z" /></svg>
          </button>`}
        </div>
        <p class="detail-address">
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/></svg>
          ${escapeHtml(pg.address || "Davis, California")}
        </p>
        <p class="detail-summary">${escapeHtml(pg.summary || "A City of Davis play area ready for a field profile.")}</p>
        <div class="detail-actions">
          <a class="button button-secondary" href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer">
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/></svg>
            Maps & photos
          </a>
          <button class="button button-secondary" type="button" data-detail-action="edit" ${IS_PUBLIC && !suggestionsAvailable() ? "disabled" : ""}>
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m14 4 6 6L8 22H2v-6L14 4Zm-9 11 6 6M13 5l6 6"/></svg>
            ${IS_PUBLIC ? "Suggest an update" : "Edit profile"}
          </button>
        </div>
        <div class="detail-location-tools">
          <button class="text-button danger-text" type="button" data-detail-action="remove" ${IS_PUBLIC && !suggestionsAvailable() ? "disabled" : ""}>${IS_PUBLIC ? "Report closure / location issue" : "Remove location"}</button>
        </div>
        <div class="profile-banner ${started ? "is-started" : ""}">
          <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v6l4 2"/></svg>
          <span><strong>${started ? `${score}% profile complete` : "This place needs a field visit"}</strong><br />${pg.playAreas.length > 1 ? `${pg.playAreas.length} play areas mapped · ` : ""}${escapeHtml(observedCopy)}</span>
        </div>

        <section class="detail-section">
          <div class="section-heading"><h3>Play equipment</h3><small>Observed counts</small></div>
          ${equipmentMarkup(pg)}
        </section>

        <section class="detail-section">
          <div class="section-heading"><h3>Comfort & amenities</h3></div>
          ${amenityMarkup(pg)}
        </section>

        <section class="detail-section">
          <div class="section-heading"><h3>Accessibility features observed</h3></div>
          ${accessMarkup(pg)}
        </section>

        ${
          !IS_PUBLIC && pg.privateNotes
            ? `<section class="detail-section"><div class="section-heading"><h3>Private field notes</h3></div><div class="private-notes">${escapeHtml(pg.privateNotes)}</div></section>`
            : ""
        }

        ${IS_PUBLIC ? publicReviewSectionMarkup(pg) : `<section class="detail-section">
          <div class="section-heading"><h3>Visit journal</h3><small>Private on this device</small></div>
          ${reviewMarkup(pg)}
          <button class="button button-secondary add-review-button" type="button" data-detail-action="review">
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>
            Add a visit note
          </button>
        </section>`}

        <p class="detail-source">Catalog source: ${
          sourceUrl ? `<a href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(sourceLabel)}</a>` : escapeHtml(sourceLabel)
        }. Equipment and access details are personal observations, not official safety or ADA assessments.</p>
      </div>`;

    const heroImage = elements.detailContent.querySelector(".detail-hero img");
    if (heroImage) {
      heroImage.addEventListener("load", () => {
        heroImage.hidden = false;
        heroImage.parentElement.querySelector(".detail-hero-placeholder")?.remove();
        const expandButton = elements.detailContent.querySelector("[data-open-detail-photo]");
        if (expandButton) expandButton.disabled = false;
      });
      heroImage.addEventListener("error", () => {
        heroImage.hidden = true;
        const expandButton = elements.detailContent.querySelector("[data-open-detail-photo]");
        if (expandButton) expandButton.disabled = true;
        if (!heroImage.parentElement.querySelector(".detail-hero-placeholder")) {
          heroImage.parentElement.insertAdjacentHTML("afterbegin", `<div class="detail-hero-placeholder">${placeholderSvg()}</div>`);
        }
      });
    }
    elements.detailContent.querySelectorAll(".detail-photo-thumbnail img").forEach((thumbnail) => {
      thumbnail.addEventListener("error", () => {
        const button = thumbnail.closest(".detail-photo-thumbnail");
        button.classList.add("has-image-error");
        button.setAttribute("aria-label", `${button.getAttribute("aria-label")} (image unavailable)`);
        thumbnail.remove();
      });
    });
    if (IS_PUBLIC) {
      renderPublicReviews(pg.id);
      loadPublicReviews(pg.id);
    }
  }

  function showDetailPhoto(pg, index) {
    const photo = pg.photos[index];
    const heroImage = elements.detailContent.querySelector(".detail-hero img");
    if (!photo || !heroImage) return;
    activeDetailPhotoIndex = index;
    heroImage.parentElement.querySelector(".detail-hero-placeholder")?.remove();
    heroImage.hidden = false;
    const expandButton = elements.detailContent.querySelector("[data-open-detail-photo]");
    if (expandButton) {
      expandButton.disabled = false;
      expandButton.setAttribute("aria-label", `View photo ${index + 1} of ${pg.photos.length} larger`);
    }
    heroImage.alt = photo.alt;
    heroImage.removeAttribute("src");
    heroImage.src = photo.url;
    elements.detailContent.querySelectorAll("[data-detail-photo]").forEach((button, buttonIndex) => {
      const active = buttonIndex === index;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }

  function renderDirectoryAndMap() {
    renderAccessibilityFilterSummary();
    filteredPlaygrounds = applyFilters(getPlaygrounds());
    renderCards(filteredPlaygrounds);
    renderMarkers(filteredPlaygrounds);
  }

  function renderStats() {
    const playgrounds = getPlaygrounds();
    elements.statPlaygrounds.textContent = String(playgrounds.length);
    elements.statProfiled.textContent = String(playgrounds.filter(profileStarted).length);
    elements.statVisits.textContent = String(IS_PUBLIC ? playgrounds.reduce((total, pg) => total + pg.photos.length, 0) : store.reviews.length);
  }

  function renderAll() {
    renderStats();
    renderDirectoryAndMap();
    renderRemovedLocations();
    if (selectedId) {
      const pg = currentPlayground(selectedId);
      if (pg) renderDetail(pg);
      else closeDetail();
    }
  }

  function setValue(form, name, value) {
    const field = form.elements.namedItem(name);
    if (field) field.value = value === null || typeof value === "undefined" ? "" : String(value);
  }

  function setChecks(form, name, values) {
    const allowed = new Set(values || []);
    form.querySelectorAll(`input[name="${name}"]`).forEach((input) => {
      input.checked = allowed.has(input.value);
    });
  }

  function createPhotoId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") return `photo-${window.crypto.randomUUID()}`;
    return `photo-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  }

  function setPhotoStatus(message, isError = false) {
    if (!elements.photoStatus) return;
    elements.photoStatus.textContent = message;
    elements.photoStatus.classList.toggle("is-error", isError);
  }

  function setEditorStatus(message, isError = false, shouldFocus = false) {
    if (!elements.editStatus) return;
    elements.editStatus.textContent = message;
    elements.editStatus.hidden = !message;
    elements.editStatus.classList.toggle("is-error", Boolean(message) && isError);
    if (message && shouldFocus) {
      window.requestAnimationFrame(() => elements.editStatus.focus({ preventScroll: true }));
    }
  }

  function updateEditorSaveButton() {
    if (!elements.savePlayground) return;
    elements.savePlayground.disabled = photoUploadsPending || profileSavePending || (IS_PUBLIC && (!suggestionsAvailable() || !verification.editor.token));
    if (photoUploadsPending) elements.savePlayground.textContent = "Preparing photos…";
    else if (profileSavePending) elements.savePlayground.textContent = "Saving…";
    else elements.savePlayground.textContent = IS_PUBLIC ? "Send suggestion" : "Save profile";
  }

  function setPhotoProcessing(isPending) {
    photoUploadsPending = isPending;
    if (elements.photoInput) elements.photoInput.disabled = isPending;
    updateEditorSaveButton();
  }

  function setProfileSaving(isPending) {
    profileSavePending = isPending;
    elements.playgroundForm.querySelectorAll("input, select, textarea, button").forEach((control) => {
      if (isPending) {
        if (!control.hasAttribute("data-save-was-disabled")) {
          control.dataset.saveWasDisabled = control.disabled ? "true" : "false";
        }
        control.disabled = true;
      } else if (control.hasAttribute("data-save-was-disabled")) {
        control.disabled = control.dataset.saveWasDisabled === "true";
        delete control.dataset.saveWasDisabled;
      }
    });
    if (isPending) elements.playgroundForm.setAttribute("aria-busy", "true");
    else elements.playgroundForm.removeAttribute("aria-busy");
    updateEditorSaveButton();
  }

  function setReviewSaving(isPending) {
    reviewSavePending = isPending;
    elements.reviewForm.querySelectorAll("input, select, textarea, button").forEach((control) => {
      if (isPending) {
        if (!control.hasAttribute("data-review-was-disabled")) {
          control.dataset.reviewWasDisabled = control.disabled ? "true" : "false";
        }
        control.disabled = true;
      } else if (control.hasAttribute("data-review-was-disabled")) {
        control.disabled = control.dataset.reviewWasDisabled === "true";
        delete control.dataset.reviewWasDisabled;
      }
    });
    updateReviewSaveButton();
    if (isPending) elements.reviewForm.setAttribute("aria-busy", "true");
    else elements.reviewForm.removeAttribute("aria-busy");
  }

  function updateReviewSaveButton() {
    elements.saveReview.disabled = reviewSavePending || (IS_PUBLIC && (!suggestionsAvailable() || !verification.review.token || !elements.reviewForm.elements.publishConsent.checked));
    elements.saveReview.textContent = reviewSavePending ? (IS_PUBLIC ? "Sending…" : "Saving…") : (IS_PUBLIC ? "Send review" : "Save visit");
  }

  function setReviewStatus(message, isError = false, shouldFocus = false) {
    elements.reviewStatus.textContent = message;
    elements.reviewStatus.hidden = !message;
    elements.reviewStatus.classList.toggle("is-error", Boolean(message) && isError);
    if (message && shouldFocus) window.requestAnimationFrame(() => elements.reviewStatus.focus({ preventScroll: true }));
  }

  function reviewSnapshot() {
    return JSON.stringify(Array.from(new FormData(elements.reviewForm)).filter(([_name, value]) => typeof value === "string"));
  }

  function reviewIsDirty() {
    return IS_PUBLIC && elements.reviewDialog.open && reviewBaseline !== null && (reviewSavePending || reviewSnapshot() !== reviewBaseline);
  }

  function editorSnapshot() {
    const fields = [];
    new FormData(elements.playgroundForm).forEach((value, name) => {
      if (name !== "editorCoverPhoto" && typeof value === "string") fields.push([name, value]);
    });
    const photos = editorPhotos.map((photo) => ({
      id: String(photo.id || ""),
      urlLength: String(photo.url || "").length,
      urlTail: String(photo.url || "").slice(-32),
      alt: String(photo.alt || ""),
      attribution: String(photo.attribution || ""),
      autoAlt: Boolean(photo.autoAlt),
    }));
    return JSON.stringify({ fields, photos });
  }

  function editorIsDirty() {
    if (!elements.editDialog || !elements.editDialog.open || editorBaseline === null) return false;
    return photoUploadsPending || editorSnapshot() !== editorBaseline;
  }

  function fieldLabel(field) {
    const label = field.closest("label");
    if (label) {
      const text = Array.from(label.childNodes)
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent.trim())
        .filter(Boolean)
        .join(" ");
      if (text) return text;
    }
    return String(field.name || "this field")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/^./, (character) => character.toUpperCase());
  }

  function validateEditor() {
    const form = elements.playgroundForm;
    form.classList.add("was-validated");
    form.querySelectorAll("[aria-invalid='true']").forEach((field) => field.removeAttribute("aria-invalid"));
    const invalidField = form.querySelector("input:invalid, select:invalid, textarea:invalid");
    if (!invalidField) return true;

    invalidField.setAttribute("aria-invalid", "true");
    let guidance = invalidField.validationMessage || "Correct this field before saving.";
    if (invalidField.validity && invalidField.validity.typeMismatch && invalidField.type === "url") {
      guidance = "Enter a complete web address beginning with https://, or leave this field blank.";
    }
    setEditorStatus(`Check ${fieldLabel(invalidField)}. ${guidance}`, true);
    invalidField.scrollIntoView({ block: "center", behavior: "smooth" });
    window.requestAnimationFrame(() => {
      invalidField.focus({ preventScroll: true });
    });
    return false;
  }

  function photoSizeLabel(photo) {
    if (!photo.url.startsWith("data:")) return "Linked image";
    const encoded = photo.url.slice(photo.url.indexOf(",") + 1).length;
    return `${Math.max(1, Math.round((encoded * 0.75) / 1024))} KB stored`;
  }

  function renderPhotoManager() {
    if (!elements.photoManager) return;
    if (IS_PUBLIC) {
      elements.photoManager.replaceChildren();
      return;
    }
    if (!editorPhotos.length) {
      elements.photoManager.innerHTML = `
        <div class="photo-manager-empty">
          <strong>No photos yet</strong>
          <span>Uploaded photos will appear here so you can choose a cover.</span>
        </div>`;
      return;
    }

    elements.photoManager.innerHTML = editorPhotos
      .map(
        (photo, index) => `
          <article class="photo-editor-card">
            <button class="photo-editor-preview" type="button" data-view-editor-photo="${escapeHtml(photo.id)}" aria-label="View photo ${index + 1} larger">
              <img src="${escapeHtml(photo.url)}" alt="" loading="lazy" referrerpolicy="no-referrer" />
              <span>View larger</span>
            </button>
            <div class="photo-editor-copy">
              <div class="photo-editor-heading">
                <strong>${index === 0 ? "Cover photo" : `Photo ${index + 1}`}</strong>
                <span>${escapeHtml(photoSizeLabel(photo))}</span>
              </div>
              <label class="photo-alt-control">
                <span>Image description</span>
                <input type="text" maxlength="180" value="${escapeHtml(photo.alt)}" data-photo-alt="${escapeHtml(photo.id)}" />
              </label>
              <div class="photo-editor-actions">
                <label class="cover-photo-control">
                  <input type="radio" name="editorCoverPhoto" value="${escapeHtml(photo.id)}" data-cover-photo="${escapeHtml(photo.id)}" ${index === 0 ? "checked" : ""} />
                  Use as cover
                </label>
                <button type="button" data-remove-photo="${escapeHtml(photo.id)}" aria-label="Remove photo ${index + 1}">Remove</button>
              </div>
            </div>
          </article>`,
      )
      .join("");
  }

  function loadImageElement(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      const timeoutId = window.setTimeout(() => {
        image.src = "";
        reject(new Error("The image took too long to prepare. Try a smaller JPEG, PNG, or WebP file."));
      }, 15_000);
      image.onload = () => {
        window.clearTimeout(timeoutId);
        resolve(image);
      };
      image.onerror = () => {
        window.clearTimeout(timeoutId);
        reject(new Error("This browser could not read the image."));
      };
      image.src = url;
    });
  }

  function isHeicFile(file) {
    const mime = String(file.type || "").toLowerCase();
    return /\.hei[cf]$/i.test(String(file.name || "")) || /^image\/(?:x-)?hei[cf](?:-sequence)?$/.test(mime);
  }

  function loadHeicConverter() {
    if (typeof window.HeicTo === "function") return Promise.resolve(window.HeicTo);
    if (!heicConverterPromise) {
      heicConverterPromise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        let settled = false;
        const finish = (error) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeoutId);
          if (error) {
            script.remove();
            reject(error);
          } else {
            resolve(window.HeicTo);
          }
        };
        const timeoutId = window.setTimeout(
          () => finish(new Error("The HEIC converter took too long to load. Check your internet connection and try again.")),
          30_000,
        );
        script.src = HEIC_CONVERTER_URL;
        script.integrity = HEIC_CONVERTER_INTEGRITY;
        script.crossOrigin = "anonymous";
        script.referrerPolicy = "no-referrer";
        script.async = true;
        script.onload = () => {
          if (typeof window.HeicTo !== "function") {
            finish(new Error("The HEIC converter did not initialize. Try refreshing the page."));
            return;
          }
          finish();
        };
        script.onerror = () => finish(new Error("The HEIC converter could not load. Check your internet connection and try again."));
        document.head.appendChild(script);
      }).catch((error) => {
        heicConverterPromise = null;
        throw error;
      });
    }
    return heicConverterPromise;
  }

  function withHeicConversionTimeout(promise) {
    let timeoutId;
    const timeout = new Promise((_, reject) => {
      timeoutId = window.setTimeout(() => {
        const error = new Error("HEIC conversion took too long. Try exporting a JPEG from your phone.");
        error.name = "HeicConversionTimeoutError";
        reject(error);
      }, 90_000);
    });
    return Promise.race([promise, timeout]).finally(() => window.clearTimeout(timeoutId));
  }

  async function loadPhotoImage(file) {
    let objectUrl = URL.createObjectURL(file);
    try {
      try {
        const image = await loadImageElement(objectUrl);
        return { image, objectUrl };
      } catch (error) {
        if (!isHeicFile(file)) throw error;
      }

      const converter = await loadHeicConverter();
      let converted;
      try {
        converted = await withHeicConversionTimeout((async () => {
          if (!(await converter.isHeic(file))) {
            throw new Error("This file is not a readable HEIC or HEIF photo.");
          }
          return converter({ blob: file, type: "image/jpeg", quality: 0.9 });
        })());
      } catch (error) {
        if (error.message === "This file is not a readable HEIC or HEIF photo." || error.name === "HeicConversionTimeoutError") {
          throw error;
        }
        console.warn("The HEIC converter could not decode this photo.", error);
        throw new Error("This HEIC/HEIF photo could not be converted. Try exporting it as JPEG from your phone.");
      }

      const jpeg = Array.isArray(converted) ? converted[0] : converted;
      if (!(jpeg instanceof Blob) || !jpeg.size) {
        throw new Error("This HEIC/HEIF photo did not produce a readable JPEG.");
      }
      URL.revokeObjectURL(objectUrl);
      objectUrl = URL.createObjectURL(jpeg);
      try {
        const image = await loadImageElement(objectUrl);
        return { image, objectUrl };
      } catch (error) {
        throw new Error("The converted HEIC/HEIF photo could not be read. Try exporting it as JPEG from your phone.");
      }
    } catch (error) {
      URL.revokeObjectURL(objectUrl);
      throw error;
    }
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The image could not be prepared."))), type, quality);
    });
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("The prepared image could not be saved."));
      reader.readAsDataURL(blob);
    });
  }

  async function photoFromFile(file) {
    if (!file || (file.type && !file.type.startsWith("image/") && !isHeicFile(file)) || file.type === "image/svg+xml") {
      throw new Error("Choose a JPEG, PNG, WebP, HEIC, HEIF, or another browser-supported photo format.");
    }
    if (file.size > MAX_SOURCE_PHOTO_BYTES) {
      throw new Error("The original file is over 15 MB.");
    }

    const { image, objectUrl } = await loadPhotoImage(file);
    try {
      if (!image.naturalWidth || !image.naturalHeight) throw new Error("The image has no readable dimensions.");

      const sourceMax = Math.max(image.naturalWidth, image.naturalHeight);
      let maxDimension = Math.min(1600, sourceMax);
      let compressedBlob = null;

      for (let attempt = 0; attempt < 6; attempt += 1) {
        const scale = Math.min(1, maxDimension / sourceMax);
        const width = Math.max(1, Math.round(image.naturalWidth * scale));
        const height = Math.max(1, Math.round(image.naturalHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Image processing is unavailable in this browser.");
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, width, height);
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = "high";
        context.drawImage(image, 0, 0, width, height);

        for (const quality of [0.82, 0.72, 0.62]) {
          compressedBlob = await canvasToBlob(canvas, "image/jpeg", quality);
          if (compressedBlob.size <= TARGET_PHOTO_BYTES) break;
        }
        if (compressedBlob && compressedBlob.size <= TARGET_PHOTO_BYTES) break;
        if (maxDimension <= 720) break;
        maxDimension = Math.max(720, Math.floor(maxDimension * 0.78));
      }

      if (!compressedBlob) throw new Error("The image could not be compressed.");
      const url = await blobToDataUrl(compressedBlob);
      if (!safeImageUrl(url)) throw new Error("The prepared image is still too large for browser storage.");
      const playgroundName = String(elements.playgroundForm.elements.namedItem("name")?.value || "this playground").trim();
      return {
        id: createPhotoId(),
        url,
        alt: `Photo of ${playgroundName || "this playground"}`,
        attribution: "Uploaded by catalog owner",
        autoAlt: true,
      };
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  async function handlePhotoSelection() {
    if (IS_PUBLIC) return;
    const files = Array.from(elements.photoInput?.files || []);
    if (elements.photoInput) elements.photoInput.value = "";
    if (!files.length) return;

    const available = Math.max(0, MAX_PHOTOS - editorPhotos.length);
    if (!available) {
      setPhotoStatus(`A playground can have up to ${MAX_PHOTOS} photos.`, true);
      return;
    }

    const session = editorSession;
    const selectedFiles = files.slice(0, available);
    const skippedForCount = Math.max(0, files.length - selectedFiles.length);
    const failures = [];
    let uploaded = 0;
    setPhotoProcessing(true);

    try {
      for (let index = 0; index < selectedFiles.length; index += 1) {
        if (session !== editorSession) return;
        const file = selectedFiles[index];
        const typeLabel = isHeicFile(file) ? "HEIC/HEIF photo" : "photo";
        setPhotoStatus(`Preparing ${typeLabel} ${index + 1} of ${selectedFiles.length}…`);
        try {
          const photo = await photoFromFile(file);
          if (session !== editorSession) return;
          const storedCharacters = editorPhotos.reduce(
            (total, item) => total + (item.url.startsWith("data:") ? item.url.length : 0),
            photo.url.length,
          );
          if (storedCharacters > MAX_EDITOR_PHOTO_CHARS) {
            throw new Error("These photos exceed this profile’s browser-storage allowance.");
          }
          editorPhotos.push(photo);
          uploaded += 1;
          renderPhotoManager();
        } catch (error) {
          console.warn(`Could not add ${file.name}.`, error);
          failures.push({ name: file.name || `photo ${index + 1}`, message: error.message });
        }
      }

      if (session !== editorSession) return;
      if (skippedForCount) failures.push({ name: `${skippedForCount} extra photo${skippedForCount === 1 ? "" : "s"}`, message: `The limit is ${MAX_PHOTOS} photos.` });
      if (failures.length) {
        const addedCopy = uploaded ? `${uploaded} ${uploaded === 1 ? "photo" : "photos"} added. ` : "";
        setPhotoStatus(`${addedCopy}Couldn’t add ${failures.map((item) => item.name).join(", ")}. ${failures[0].message}`, true);
      } else {
        setPhotoStatus(`${uploaded} ${uploaded === 1 ? "photo" : "photos"} ready to save.`);
      }
    } finally {
      if (session === editorSession) setPhotoProcessing(false);
    }
  }

  function openEditor(pg = null) {
    const form = elements.playgroundForm;
    form.reset();
    form.classList.remove("was-validated");
    form.querySelectorAll("[aria-invalid='true']").forEach((field) => field.removeAttribute("aria-invalid"));
    editorSession += 1;
    const data = pg ? normalizePlayground(pg) : defaultPlayground();
    editorPhotos = clone(data.photos);
    setPhotoProcessing(false);
    setProfileSaving(false);
    setPhotoStatus("");
    setEditorStatus("");
    if (elements.photoInput) elements.photoInput.value = "";
    renderPhotoManager();
    elements.editTitle.textContent = IS_PUBLIC ? (pg ? `Suggest updates to ${data.name}` : "Suggest a playground") : (pg ? `Edit ${data.name}` : "Add a playground");
    elements.editEyebrow.textContent = IS_PUBLIC ? "Moderator review" : (pg ? "Field notes" : "New place");
    editorPublicBaseline = IS_PUBLIC && pg ? clone(data) : null;

    setValue(form, "id", data.id);
    setValue(form, "name", data.name);
    setValue(form, "parkName", data.parkName);
    setValue(form, "address", data.address);
    setValue(form, "lat", pg ? data.coordinates.lat : "");
    setValue(form, "lng", pg ? data.coordinates.lng : "");
    setValue(form, "summary", data.summary);
    setValue(form, "cityUrl", data.cityUrl);
    setValue(form, "googleMapsUrl", data.googleMapsUrl);
    setValue(form, "structures", data.equipment.structures);
    setValue(form, "slides", data.equipment.slides);
    setValue(form, "climbers", data.equipment.climbers);
    setValue(form, "swingsFlat", data.equipment.swings.flat);
    setValue(form, "swingsBucket", data.equipment.swings.bucket);
    setValue(form, "swingsAdaptive", data.equipment.swings.adaptive);
    setValue(form, "height", data.equipment.height);
    setValue(form, "platforms", data.equipment.platforms);
    setValue(form, "challenge", data.site.challenge);
    setChecks(form, "ageBands", data.site.ageBands);
    setChecks(form, "features", data.equipment.features);
    setValue(form, "shadeEquipment", data.site.shadeEquipment);
    setValue(form, "shadeSeating", data.site.shadeSeating);
    setValue(form, "fencing", data.site.fencing);
    setValue(form, "restroom", data.site.restroom);
    setValue(form, "parking", data.site.parking);
    setValue(form, "benches", data.site.benches);
    setValue(form, "picnicTables", data.site.picnicTables);
    setChecks(form, "surfaces", data.site.surfaces);
    setValue(form, "drinkingFountain", triStateLabel(data.site.drinkingFountain));
    setValue(form, "bikeRack", triStateLabel(data.site.bikeRack));
    setValue(form, "gate", triStateLabel(data.site.gate));
    setValue(form, "stepFree", data.accessibility.stepFree);
    setValue(form, "accessibleSurface", data.accessibility.accessibleSurface);
    setValue(form, "rampedStructure", data.accessibility.rampedStructure);
    setValue(form, "transferPlatform", data.accessibility.transferPlatform);
    setValue(form, "adaptiveSwing", data.accessibility.adaptiveSwing);
    setValue(form, "groundLevelSensory", data.accessibility.groundLevelSensory);
    setValue(form, "accessibleSeating", data.accessibility.accessibleSeating);
    setValue(form, "privateNotes", data.privateNotes);
    setValue(form, "observedAt", data.observedAt);

    editorBaseline = editorSnapshot();
    openDialog(elements.editDialog);
    if (IS_PUBLIC) prepareVerification("editor");
    const dialogBody = elements.editDialog.querySelector(".dialog-body");
    if (dialogBody) dialogBody.scrollTop = 0;
  }

  function checkboxValues(formData, name) {
    return formData
      .getAll(name)
      .map(String)
      .filter(Boolean);
  }

  function triStateLabel(value) {
    if (value === true) return "yes";
    if (value === false) return "no";
    return "unknown";
  }

  function triStateValue(value) {
    if (value === "yes") return true;
    if (value === "no") return false;
    return null;
  }

  function playgroundFromForm(form) {
    const formData = new FormData(form);
    const existingId = String(formData.get("id") || "");
    const existing = existingId ? currentPlayground(existingId) : null;
    const name = String(formData.get("name") || "").trim();
    const id = existingId || uniqueCustomId(name);

    return normalizePlayground({
      ...(existing || {}),
      id,
      name,
      parkName: String(formData.get("parkName") || "").trim(),
      address: String(formData.get("address") || "").trim(),
      coordinates: {
        lat: Number(formData.get("lat")),
        lng: Number(formData.get("lng")),
      },
      summary: String(formData.get("summary") || "").trim(),
      cityUrl: safeUrl(String(formData.get("cityUrl") || "")),
      googleMapsUrl: safeUrl(String(formData.get("googleMapsUrl") || "")),
      photos: editorPhotos.map((photo) => ({
        ...photo,
        alt: photo.autoAlt || !photo.alt ? `Photo of ${name}` : String(photo.alt),
      })),
      equipment: {
        structures: nullableNumber(formData.get("structures")),
        slides: nullableNumber(formData.get("slides")),
        climbers: nullableNumber(formData.get("climbers")),
        height: String(formData.get("height") || "unknown"),
        platforms: String(formData.get("platforms") || "unknown"),
        swings: {
          flat: nullableNumber(formData.get("swingsFlat")),
          bucket: nullableNumber(formData.get("swingsBucket")),
          adaptive: nullableNumber(formData.get("swingsAdaptive")),
        },
        features: checkboxValues(formData, "features"),
      },
      site: {
        ageBands: checkboxValues(formData, "ageBands"),
        challenge: String(formData.get("challenge") || "unknown"),
        surfaces: checkboxValues(formData, "surfaces"),
        fencing: String(formData.get("fencing") || "unknown"),
        gate: triStateValue(formData.get("gate")),
        shadeEquipment: String(formData.get("shadeEquipment") || "unknown"),
        shadeSeating: String(formData.get("shadeSeating") || "unknown"),
        restroom: String(formData.get("restroom") || "unknown"),
        drinkingFountain: triStateValue(formData.get("drinkingFountain")),
        benches: nullableNumber(formData.get("benches")),
        picnicTables: nullableNumber(formData.get("picnicTables")),
        parking: String(formData.get("parking") || "unknown"),
        bikeRack: triStateValue(formData.get("bikeRack")),
      },
      accessibility: {
        stepFree: String(formData.get("stepFree") || "unknown"),
        accessibleSurface: String(formData.get("accessibleSurface") || "unknown"),
        rampedStructure: String(formData.get("rampedStructure") || "unknown"),
        transferPlatform: String(formData.get("transferPlatform") || "unknown"),
        adaptiveSwing: String(formData.get("adaptiveSwing") || "unknown"),
        groundLevelSensory: String(formData.get("groundLevelSensory") || "unknown"),
        accessibleSeating: String(formData.get("accessibleSeating") || "unknown"),
      },
      privateNotes: String(formData.get("privateNotes") || "").trim(),
      observedAt: String(formData.get("observedAt") || ""),
      source: existing ? existing.source : { label: "Owner-added", url: "" },
      isCustom: existing ? existing.isCustom : true,
    });
  }

  function uniqueCustomId(name) {
    const slug = String(name || "playground")
      .toLocaleLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 50);
    const existing = new Set(getAllPlaygrounds().map((pg) => pg.id));
    let candidate = `custom-${slug || "playground"}`;
    let counter = 2;
    while (existing.has(candidate)) {
      candidate = `custom-${slug || "playground"}-${counter}`;
      counter += 1;
    }
    return candidate;
  }

  async function persistPlayground(pg) {
    if (IS_PUBLIC) return false;
    const previousStore = clone(store);
    const customIndex = store.added.findIndex((item) => item && item.id === pg.id);
    if (pg.isCustom || customIndex >= 0) {
      pg.isCustom = true;
      if (customIndex >= 0) store.added[customIndex] = pg;
      else store.added.push(pg);
    } else {
      store.overrides[pg.id] = pg;
    }
    if (!(await saveStore())) {
      store = previousStore;
      return false;
    }
    return true;
  }

  function setLocationFeedback(element, message, isError = false) {
    element.textContent = message;
    element.hidden = !message;
    element.classList.toggle("is-error", isError);
  }

  function setLocationSaving(pending) {
    locationSavePending = pending;
    elements.removeLocationSubmit.disabled = pending || (IS_PUBLIC && (!suggestionsAvailable() || !verification.removal.token));
    elements.removeLocationSubmit.textContent = pending ? (IS_PUBLIC ? "Sending…" : "Saving…") : (IS_PUBLIC ? "Send report" : "Remove from map");
    elements.manageAddPlayground.disabled = pending;
    [elements.importButton, elements.importInput, elements.resetButton, elements.exportButton].forEach((control) => {
      control.disabled = pending;
    });
    elements.removedLocationList.querySelectorAll("button").forEach((button) => {
      button.disabled = pending;
    });
  }

  function renderRemovedLocations() {
    const removed = getAllPlaygrounds()
      .filter((pg) => pg.catalogStatus === "hidden")
      .sort((a, b) => a.name.localeCompare(b.name));
    elements.removedLocationCount.textContent = String(removed.length);
    elements.removedLocationList.innerHTML = removed.length
      ? removed.map((pg) => `
          <article class="removed-location">
            <div>
              <strong>${escapeHtml(pg.name)}</strong>
              <small>${escapeHtml(REMOVAL_REASONS[pg.removalReason] || "Removed from catalog")}${pg.removedAt ? ` · ${escapeHtml(formatDate(pg.removedAt))}` : ""}</small>
              ${pg.removalNotes ? `<p>${escapeHtml(pg.removalNotes)}</p>` : ""}
            </div>
            <button class="button button-secondary" type="button" data-restore-location="${escapeHtml(pg.id)}" aria-label="Restore ${escapeHtml(pg.name)}" ${locationSavePending ? "disabled" : ""}>Restore</button>
          </article>`).join("")
      : '<p class="removed-location-empty">No removed locations.</p>';
  }

  function openLocationRemoval(pg) {
    if (locationSavePending) return;
    elements.removeLocationForm.reset();
    setValue(elements.removeLocationForm, "playgroundId", pg.id);
    elements.removeLocationTitle.textContent = IS_PUBLIC ? `Report an issue: ${pg.name}` : `Remove ${pg.name}?`;
    removalPublicBaseline = IS_PUBLIC ? clone(pg) : null;
    setLocationFeedback(elements.removeLocationStatus, "");
    openDialog(elements.removeLocationDialog);
    if (IS_PUBLIC) prepareVerification("removal");
  }

  async function restoreLocation(id) {
    if (locationSavePending) return;
    const pg = getAllPlaygrounds().find((item) => item.id === id && item.catalogStatus === "hidden");
    if (!pg) return;
    setLocationSaving(true);
    setLocationFeedback(elements.locationManagerStatus, `Restoring ${pg.name}…`);
    try {
      const restored = { ...pg, catalogStatus: "active", removalReason: "", removalNotes: "", removedAt: "" };
      if (!(await persistPlayground(restored))) {
        setLocationFeedback(elements.locationManagerStatus, lastSaveError || "The location couldn't be restored. Try again.", true);
        return;
      }
      renderAll();
      setLocationFeedback(elements.locationManagerStatus, `${pg.name} restored to the map and directory.`);
      document.querySelector("#location-manager-title").focus({ preventScroll: true });
    } catch (error) {
      console.error("Could not restore the location.", error);
      setLocationFeedback(elements.locationManagerStatus, "The location couldn't be restored. Try again.", true);
    } finally {
      setLocationSaving(false);
    }
  }

  function openReview(pg) {
    const form = elements.reviewForm;
    form.reset();
    setReviewSaving(false);
    setValue(form, "playgroundId", pg.id);
    setValue(form, "visitedAt", IS_PUBLIC ? "" : localDateValue());
    elements.reviewPlaceName.textContent = pg.name;
    setReviewStatus("");
    reviewBaseline = IS_PUBLIC ? reviewSnapshot() : null;
    openDialog(elements.reviewDialog);
    elements.reviewDialog.querySelector(".dialog-body").scrollTop = 0;
    if (IS_PUBLIC) prepareVerification("review");
  }

  function localDateValue() {
    const now = new Date();
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
    return local.toISOString().slice(0, 10);
  }

  function formatDate(value) {
    if (!value) return "Date not noted";
    const date = new Date(`${String(value).slice(0, 10)}T12:00:00`);
    if (Number.isNaN(date.getTime())) return String(value);
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(date);
  }

  function openDialog(dialog) {
    if (!dialog) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    document.body.classList.add("dialog-open");
  }

  function closeDialog(dialog) {
    if (!dialog) return;
    if (typeof dialog.close === "function" && dialog.open) dialog.close();
    else dialog.removeAttribute("open");
    if (!document.querySelector("dialog[open]")) document.body.classList.remove("dialog-open");
  }

  function renderPhotoViewer() {
    const photo = photoViewerPhotos[photoViewerIndex];
    if (!photo) return;
    elements.photoViewerCount.textContent = `Photo ${photoViewerIndex + 1} of ${photoViewerPhotos.length}`;
    elements.photoViewerCaption.textContent = photo.alt || "No image description added.";
    elements.photoViewerImage.alt = photo.alt || `Playground photo ${photoViewerIndex + 1}`;
    elements.photoViewerImage.hidden = false;
    elements.photoViewerError.hidden = true;
    elements.photoViewerImage.src = photo.url;
    const hasMultiple = photoViewerPhotos.length > 1;
    elements.photoViewerPrevious.hidden = !hasMultiple;
    elements.photoViewerNext.hidden = !hasMultiple;
  }

  function openPhotoViewer(photos, index, title, opener) {
    if (!photos[index] || !elements.photoViewerDialog) return;
    photoViewerPhotos = photos;
    photoViewerIndex = index;
    photoViewerOpener = opener;
    elements.photoViewerTitle.textContent = title;
    renderPhotoViewer();
    openDialog(elements.photoViewerDialog);
    elements.photoViewerDialog.querySelector("[data-close-dialog]").focus();
  }

  function changePhotoViewer(direction) {
    if (photoViewerPhotos.length < 2) return;
    photoViewerIndex = (photoViewerIndex + direction + photoViewerPhotos.length) % photoViewerPhotos.length;
    renderPhotoViewer();
  }

  function requestDialogClose(dialog) {
    if (!dialog) return false;
    if (dialog === elements.editDialog) {
      if (profileSavePending) {
        setEditorStatus("The profile is still saving. Please wait a moment.");
        return false;
      }
      if (editorIsDirty() && !window.confirm("Discard unsaved changes to this playground profile?")) {
        setEditorStatus(IS_PUBLIC ? "Your changes are still here. Choose Send suggestion when you're ready." : "Your changes are still here. Choose Save profile when you're ready.");
        return false;
      }
    }
    if (dialog === elements.reviewDialog) {
      if (reviewSavePending) return false;
      if (reviewIsDirty() && !window.confirm("Discard your unsent playground review?")) {
        setReviewStatus("Your review is still here. Choose Send review when you’re ready.");
        return false;
      }
    }
    if (locationSavePending && (dialog === elements.removeLocationDialog || dialog.id === "data-dialog")) return false;
    closeDialog(dialog);
    return true;
  }

  function showToast(message) {
    let toast = document.querySelector("#toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "toast";
      toast.className = "toast";
      toast.setAttribute("role", "status");
      document.body.appendChild(toast);
    }
    const openDialog = document.querySelector("dialog[open]");
    const toastContainer = openDialog || document.body;
    if (toast.parentElement !== toastContainer) toastContainer.appendChild(toast);
    toast.textContent = message;
    toast.classList.add("is-visible");
    window.clearTimeout(showToast.timeoutId);
    showToast.timeoutId = window.setTimeout(() => toast.classList.remove("is-visible"), 2600);
  }

  function updateDataStatus() {
    if (IS_PUBLIC) return;
    const changeCount = Object.keys(store.overrides).length + store.added.length + store.reviews.length;
    if (!changeCount) {
      elements.dataStatus.textContent = "Your changes stay in this browser.";
      return;
    }
    const time = store.updatedAt
      ? new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(
          new Date(store.updatedAt),
        )
      : "recently";
    elements.dataStatus.textContent = `${pluralize(changeCount, "saved item")} · Updated ${time}`;
  }

  function exportBackup() {
    if (IS_PUBLIC) return;
    if (locationSavePending) return;
    const snapshot = {
      app: "Davis Playground Guide",
      version: DATA_VERSION,
      exportedAt: new Date().toISOString(),
      seedVersion: seedBundle.version || 1,
      data: store,
    };
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" });
    const downloadUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = downloadUrl;
    anchor.download = `davis-playgrounds-backup-${localDateValue()}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
    showToast("Backup downloaded.");
  }

  async function importBackup(file) {
    if (IS_PUBLIC) return;
    if (locationSavePending) return;
    setLocationSaving(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const imported = parsed && parsed.data ? parsed.data : parsed;
      if (!imported || typeof imported !== "object") throw new Error("The file does not contain playground data.");
      const normalized = normalizeStore(imported);
      const itemCount = Object.keys(normalized.overrides).length + normalized.added.length + normalized.reviews.length;
      if (!window.confirm(`Replace the local notebook with ${pluralize(itemCount, "saved item")} from this backup?`)) return;
      const previousStore = store;
      store = normalized;
      if (!(await saveStore())) {
        store = previousStore;
        return;
      }
      closeDetail();
      renderAll();
      closeDialog(document.querySelector("#data-dialog"));
      showToast("Backup restored.");
    } catch (error) {
      console.error("Could not import backup.", error);
      showToast("That file is not a valid playground backup.");
    } finally {
      setLocationSaving(false);
      elements.importInput.value = "";
    }
  }

  async function clearStoredStore() {
    if (IS_PUBLIC) return;
    const blankStore = emptyStore();
    await queueStorageOperation(async () => {
      if ("indexedDB" in window) {
        try {
          await writeIndexedStore(blankStore);
          storageBackend = "indexeddb";
          indexedDbReadFailed = false;
          try {
            localStorage.removeItem(STORAGE_KEY);
          } catch (error) {
            console.warn("Could not remove the old local-storage copy after reset.", error);
          }
          return;
        } catch (error) {
          if (storageBackend === "indexeddb" || indexedDbReadFailed) throw error;
          console.warn("Could not reset IndexedDB; clearing fallback local storage.", error);
        }
      }
      localStorage.removeItem(STORAGE_KEY);
      storageBackend = "localstorage";
    });
  }

  async function resetData() {
    if (IS_PUBLIC) return;
    if (locationSavePending) return;
    const hasChanges = Object.keys(store.overrides).length || store.added.length || store.reviews.length || store.favorites.length;
    if (!hasChanges) {
      showToast("There are no local changes to reset.");
      return;
    }
    if (!window.confirm("Remove all local profiles, favorites, and visit notes? Export a backup first if you may want them later.")) return;
    setLocationSaving(true);
    try {
      await clearStoredStore();
    } catch (error) {
      console.error("Could not reset saved playground data.", error);
      showToast("This browser couldn't clear its saved data. Try again after closing other tabs with this site open.");
      return;
    } finally {
      setLocationSaving(false);
    }
    store = emptyStore();
    closeDetail();
    renderAll();
    updateDataStatus();
    closeDialog(document.querySelector("#data-dialog"));
    showToast("Local changes reset.");
  }

  function clearFilters() {
    elements.search.value = "";
    elements.ageFilter.value = "all";
    elements.featureFilter.value = "all";
    elements.statusFilter.value = "all";
    resetAccessibilityFilters();
    renderDirectoryAndMap();
    fitVisibleMarkers();
  }

  function bindEvents() {
    ["editor", "removal", "review"].forEach((kind) => {
      document.querySelector(`#${kind}-verification-retry`).addEventListener("click", () => prepareVerification(kind));
    });
    [elements.search, elements.ageFilter, elements.featureFilter, elements.statusFilter].forEach((control) => {
      control.addEventListener(control === elements.search ? "input" : "change", renderDirectoryAndMap);
    });
    elements.accessibilityFilter.addEventListener("change", renderDirectoryAndMap);
    elements.accessibilityFilter.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && elements.accessibilityFilter.open) {
        event.preventDefault();
        elements.accessibilityFilter.open = false;
        elements.accessibilityFilter.querySelector("summary").focus();
      }
    });
    elements.clearAccessibility.addEventListener("click", () => {
      resetAccessibilityFilters();
      renderDirectoryAndMap();
    });

    elements.clearFilters.addEventListener("click", clearFilters);
    elements.fitMap.addEventListener("click", fitVisibleMarkers);
    elements.detailClose.addEventListener("click", () => closeDetail());
    elements.addPlayground.addEventListener("click", () => openEditor());
    elements.manageAddPlayground.addEventListener("click", () => {
      if (locationSavePending) return;
      closeDialog(document.querySelector("#data-dialog"));
      openEditor();
    });
    elements.removedLocationList.addEventListener("click", (event) => {
      const button = event.target.closest("[data-restore-location]");
      if (button) restoreLocation(button.dataset.restoreLocation);
    });
    elements.removeLocationForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (locationSavePending || !elements.removeLocationForm.reportValidity()) return;
      const data = new FormData(elements.removeLocationForm);
      const pg = currentPlayground(String(data.get("playgroundId") || ""));
      const reason = String(data.get("removalReason") || "");
      if (!pg || !Object.hasOwn(REMOVAL_REASONS, reason)) return;
      if (IS_PUBLIC) {
        await submitRemovalSuggestion(pg, data);
        return;
      }
      setLocationSaving(true);
      setLocationFeedback(elements.removeLocationStatus, "Saving removal…");
      try {
        const removed = {
          ...pg,
          catalogStatus: "hidden",
          removalReason: reason,
          removalNotes: String(data.get("removalNotes") || "").trim().slice(0, 500),
          removedAt: new Date().toISOString(),
        };
        if (!(await persistPlayground(removed))) {
          setLocationFeedback(elements.removeLocationStatus, lastSaveError || "The location couldn't be removed. Try again.", true);
          return;
        }
        closeDialog(elements.removeLocationDialog);
        renderAll();
        elements.search.focus({ preventScroll: true });
        showToast(`${pg.name} removed. Restore it in Manage data.`);
      } catch (error) {
        console.error("Could not remove the location.", error);
        setLocationFeedback(elements.removeLocationStatus, "The location couldn't be removed. Try again.", true);
      } finally {
        setLocationSaving(false);
      }
    });

    elements.list.addEventListener("click", (event) => {
      const card = event.target.closest("[data-playground-id]");
      if (card) selectPlayground(card.dataset.playgroundId);
    });

    elements.detailContent.addEventListener("click", async (event) => {
      if (!selectedId) return;
      const pg = currentPlayground(selectedId);
      if (!pg) return;
      const expandButton = event.target.closest("[data-open-detail-photo]");
      if (expandButton) {
        openPhotoViewer(pg.photos, activeDetailPhotoIndex, pg.name, expandButton);
        return;
      }
      const photoButton = event.target.closest("[data-detail-photo]");
      if (photoButton) {
        showDetailPhoto(pg, Number(photoButton.dataset.detailPhoto));
        return;
      }
      const reviewAction = event.target.closest("[data-review-action]");
      if (IS_PUBLIC && reviewAction) {
        const state = publicReviewState(pg.id);
        const page = reviewAction.dataset.reviewAction === "retry" ? (state.failedPage || 1) : state.page + 1;
        loadPublicReviews(pg.id, page);
        return;
      }
      const action = event.target.closest("[data-detail-action]");
      if (!action) return;
      if (action.dataset.detailAction === "favorite") {
        if (IS_PUBLIC) return;
        const previousFavorites = [...store.favorites];
        const index = store.favorites.indexOf(pg.id);
        if (index >= 0) store.favorites.splice(index, 1);
        else store.favorites.push(pg.id);
        if (!(await saveStore())) {
          store.favorites = previousFavorites;
          return;
        }
        renderAll();
        showToast(index >= 0 ? "Removed from favorites." : "Added to favorites.");
      }
      if (action.dataset.detailAction === "edit") openEditor(pg);
      if (action.dataset.detailAction === "remove") openLocationRemoval(pg);
      if (action.dataset.detailAction === "review") openReview(pg);
    });

    if (elements.photoInput) {
      elements.photoInput.addEventListener("change", () => {
        handlePhotoSelection();
      });
    }

    if (elements.photoManager) {
      elements.photoManager.addEventListener("input", (event) => {
        const input = event.target.closest("[data-photo-alt]");
        if (!input) return;
        const photo = editorPhotos.find((item) => item.id === input.dataset.photoAlt);
        if (photo) {
          photo.alt = input.value.slice(0, 180);
          photo.autoAlt = false;
        }
      });

      elements.photoManager.addEventListener("change", (event) => {
        const input = event.target.closest("[data-cover-photo]");
        if (!input) return;
        const index = editorPhotos.findIndex((item) => item.id === input.dataset.coverPhoto);
        if (index <= 0) return;
        const [cover] = editorPhotos.splice(index, 1);
        editorPhotos.unshift(cover);
        renderPhotoManager();
        setPhotoStatus("Cover photo updated. Save the profile to keep this choice.");
      });

      elements.photoManager.addEventListener("click", (event) => {
        const previewButton = event.target.closest("[data-view-editor-photo]");
        if (previewButton) {
          const index = editorPhotos.findIndex((item) => item.id === previewButton.dataset.viewEditorPhoto);
          openPhotoViewer(editorPhotos, index, elements.editTitle.textContent, previewButton);
          return;
        }
        const button = event.target.closest("[data-remove-photo]");
        if (!button) return;
        const index = editorPhotos.findIndex((item) => item.id === button.dataset.removePhoto);
        if (index < 0) return;
        editorPhotos.splice(index, 1);
        renderPhotoManager();
        setPhotoStatus(editorPhotos.length ? "Photo removed. The first photo is the cover." : "Photo removed.");
      });
    }

    const clearEditorFeedback = (event) => {
      const field = event.target.closest("input, select, textarea");
      if (field) field.removeAttribute("aria-invalid");
      if (!profileSavePending) setEditorStatus("");
    };
    elements.playgroundForm.addEventListener("input", clearEditorFeedback);
    elements.playgroundForm.addEventListener("change", clearEditorFeedback);

    elements.playgroundForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (photoUploadsPending) {
        setEditorStatus("Wait for the photos to finish preparing before saving.", true, true);
        return;
      }
      if (profileSavePending || !validateEditor()) return;
      const pg = playgroundFromForm(elements.playgroundForm);
      if (!pg.name || !Number.isFinite(pg.coordinates.lat) || !Number.isFinite(pg.coordinates.lng)) {
        setEditorStatus("Add a name and valid map coordinates before saving.", true, true);
        return;
      }
      if (IS_PUBLIC) {
        await submitEditorSuggestion(pg);
        return;
      }
      setProfileSaving(true);
      setEditorStatus("Saving profile…");
      try {
        if (!(await persistPlayground(pg))) {
          setEditorStatus(lastSaveError || "The profile couldn't be saved. Your edits are still here.", true, true);
          return;
        }
        closeDialog(elements.editDialog);
        renderAll();
        selectPlayground(pg.id, { fly: false });
        showToast("Playground profile saved.");
      } catch (error) {
        console.error("Could not save the playground profile.", error);
        setEditorStatus("The profile couldn't be saved. Your edits are still here; export a backup before closing.", true, true);
      } finally {
        setProfileSaving(false);
      }
    });

    elements.reviewForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (IS_PUBLIC) {
        await submitPublicReview();
        return;
      }
      if (reviewSavePending || !elements.reviewForm.reportValidity()) return;
      const formData = new FormData(elements.reviewForm);
      const playgroundId = String(formData.get("playgroundId") || "");
      if (!currentPlayground(playgroundId)) return;
      const review = {
        id: `visit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        playgroundId,
        visitedAt: String(formData.get("visitedAt") || ""),
        overall: nullableNumber(formData.get("overall")),
        fun: nullableNumber(formData.get("fun")),
        condition: nullableNumber(formData.get("condition")),
        shade: nullableNumber(formData.get("shade")),
        crowding: String(formData.get("crowding") || "unknown"),
        childAges: checkboxValues(formData, "childAges"),
        comment: String(formData.get("comment") || "").trim(),
        visibility: "private",
        createdAt: new Date().toISOString(),
      };
      store.reviews.push(review);
      setReviewSaving(true);
      try {
        if (!(await saveStore())) {
          const reviewIndex = store.reviews.findIndex((item) => item && item.id === review.id);
          if (reviewIndex >= 0) store.reviews.splice(reviewIndex, 1);
          return;
        }
        closeDialog(elements.reviewDialog);
        renderAll();
        showToast("Visit note saved.");
      } finally {
        setReviewSaving(false);
      }
    });
    elements.reviewForm.addEventListener("change", updateReviewSaveButton);

    document.querySelectorAll("[data-open-dialog]").forEach((button) => {
      button.addEventListener("click", () => {
        if (IS_PUBLIC && ["data-dialog", "review-dialog"].includes(button.dataset.openDialog)) return;
        openDialog(document.querySelector(`#${button.dataset.openDialog}`));
      });
    });

    document.querySelectorAll("[data-close-dialog]").forEach((button) => {
      button.addEventListener("click", () => requestDialogClose(button.closest("dialog")));
    });

    elements.photoViewerImage.addEventListener("load", () => {
      elements.photoViewerImage.hidden = false;
      elements.photoViewerError.hidden = true;
    });
    elements.photoViewerImage.addEventListener("error", () => {
      elements.photoViewerImage.hidden = true;
      elements.photoViewerError.hidden = false;
    });
    elements.photoViewerPrevious.addEventListener("click", () => changePhotoViewer(-1));
    elements.photoViewerNext.addEventListener("click", () => changePhotoViewer(1));
    elements.photoViewerDialog.addEventListener("keydown", (event) => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        changePhotoViewer(event.key === "ArrowLeft" ? -1 : 1);
      }
    });

    document.querySelectorAll("dialog").forEach((dialog) => {
      dialog.addEventListener("cancel", (event) => {
        if (dialog === elements.editDialog && (profileSavePending || editorIsDirty())) {
          event.preventDefault();
          requestDialogClose(dialog);
        }
        if (dialog === elements.reviewDialog && (reviewSavePending || reviewIsDirty())) {
          event.preventDefault();
          requestDialogClose(dialog);
        }
        if (locationSavePending && (dialog === elements.removeLocationDialog || dialog.id === "data-dialog")) event.preventDefault();
      });
      dialog.addEventListener("close", () => {
        if (dialog.open) return;
        if (dialog === elements.photoViewerDialog) {
          if (photoViewerOpener?.isConnected) photoViewerOpener.focus({ preventScroll: true });
          photoViewerOpener = null;
          photoViewerPhotos = [];
        }
        if (dialog === elements.editDialog) {
          editorSession += 1;
          setPhotoProcessing(false);
          setProfileSaving(false);
          editorBaseline = null;
          if (IS_PUBLIC) clearVerification("editor");
        }
        if (dialog === elements.removeLocationDialog && IS_PUBLIC) clearVerification("removal");
        if (dialog === elements.reviewDialog && IS_PUBLIC) {
          clearVerification("review");
          reviewBaseline = null;
        }
        if (!document.querySelector("dialog[open]")) document.body.classList.remove("dialog-open");
      });
      dialog.addEventListener("click", (event) => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        const outside = event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
        if (outside) requestDialogClose(dialog);
      });
    });

    elements.exportButton.addEventListener("click", exportBackup);
    elements.importButton.addEventListener("click", () => elements.importInput.click());
    elements.importInput.addEventListener("change", () => {
      const [file] = elements.importInput.files;
      if (file) importBackup(file);
    });
    elements.resetButton.addEventListener("click", () => resetData());

    document.addEventListener("keydown", (event) => {
      const target = event.target;
      const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
      if (event.key === "/" && !typing && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        elements.search.focus();
      }
    });

    window.addEventListener("hashchange", selectFromHash);
    window.addEventListener("beforeunload", (event) => {
      if (!editorIsDirty() && !reviewIsDirty()) return;
      event.preventDefault();
      event.returnValue = "";
    });
  }

  function selectFromHash() {
    const match = window.location.hash.match(/^#playground=(.+)$/);
    if (!match) return;
    try {
      const id = decodeURIComponent(match[1]);
      if (currentPlayground(id)) selectPlayground(id, { fly: false, updateHash: false });
    } catch (_error) {
      // Ignore malformed hashes.
    }
  }

  async function initialize() {
    if (IS_PUBLIC) {
      configurePublicUI();
      await loadPublicCatalog();
    } else store = await loadStore();
    initMap();
    bindEvents();
    renderAll();
    updateDataStatus();
    if (map) {
      const all = getPlaygrounds();
      if (all.length) {
        const bounds = L.latLngBounds(pointCoordinates(all));
        map.fitBounds(bounds, { padding: [28, 28], maxZoom: 13, animate: false });
      } else {
        map.fitBounds(DAVIS_BOUNDS, { animate: false });
      }
    }
    selectFromHash();
  }

  initialize().catch((error) => {
    console.error("Could not initialize the playground guide.", error);
    showToast("The guide couldn't open its saved data. Refresh the page to try again.");
  });
})();
