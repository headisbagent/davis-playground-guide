(function () {
  "use strict";

  const elements = {
    session: document.querySelector("#session-copy"),
    status: document.querySelector("#page-status"),
    refresh: document.querySelector("#refresh-button"),
    queue: document.querySelector("#queue-kind"),
    queueTitle: document.querySelector("#queue-title"),
    filter: document.querySelector("#status-filter"),
    list: document.querySelector("#submission-list"),
    panel: document.querySelector("#review-panel"),
    notificationStatus: document.querySelector("#notification-status"),
    notificationDetail: document.querySelector("#notification-detail"),
    notificationTest: document.querySelector("#notification-test"),
  };
  const labels = {
    name: "Name", parkName: "Park", address: "Address", summary: "Summary", cityUrl: "Source page",
    googleMapsUrl: "Google Maps", observedAt: "Observed on", "coordinates.lat": "Latitude", "coordinates.lng": "Longitude",
    "equipment.structures": "Structures", "equipment.slides": "Slides", "equipment.climbers": "Climbers",
    "equipment.height": "Height", "equipment.platforms": "Platforms", "equipment.features": "Play features",
    "equipment.swings.flat": "Flat swings", "equipment.swings.bucket": "Bucket swings", "equipment.swings.adaptive": "Adaptive swings",
  };
  const kinds = { add: "New playground", edit: "Profile correction", remove: "Removal request" };
  let submissions = [];
  let selectedId = null;
  let busy = false;
  let loadSequence = 0;
  const decisionDrafts = new Map();
  const photoEditor = window.ModeratorPhotos.create({ api, node, onStateChange: updateDecisionAvailability });
  let photoSubmissionId = null;
  const initialLink = new URLSearchParams(window.location.search);
  if (["submissions", "reviews"].includes(initialLink.get("queue"))) elements.queue.value = initialLink.get("queue");
  let initialItemId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(initialLink.get("item") || "") ? initialLink.get("item") : null;
  let notificationConfig = null;
  let notificationLoading = false;
  let notificationTesting = false;
  let notificationSequence = 0;

  function updateDecisionAvailability() {
    elements.panel.querySelectorAll("[data-action]").forEach((control) => {
      control.disabled = busy || control.dataset.unavailable === "true" || Boolean(photoSubmissionId && photoEditor.blocked(photoSubmissionId, control.dataset.action));
    });
  }

  function isReviews() { return elements.queue.value === "reviews"; }
  function draftKey(id) { return `${elements.queue.value}:${id}`; }
  function rating(value) { return Number.isInteger(value) && value >= 1 && value <= 5 ? `${value}/5` : "Not recorded"; }
  function itemTitle(item) {
    return isReviews() ? item.playgroundName || "Playground review" : item.current?.name || item.changes?.name || "Playground suggestion";
  }

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function feedback(message, error = false) {
    elements.status.textContent = message;
    elements.status.hidden = !message;
    elements.status.classList.toggle("is-error", error);
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: "same-origin", cache: "no-store", ...options,
      headers: { Accept: "application/json", ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers },
    });
    if (response.redirected || !/^application\/json\b/i.test(response.headers.get("Content-Type") || "")) {
      const error = new Error("Moderator sign-in has expired. Reload this page to sign in again.");
      error.status = 401;
      throw error;
    }
    let body;
    try { body = await response.json(); } catch (_) { throw new Error("The server returned an invalid response. Please refresh and try again."); }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("The server returned an invalid response. Please refresh and try again.");
    if (!response.ok) {
      const error = new Error(body.error?.message || body.message || (typeof body.error === "string" ? body.error : "The request could not be completed."));
      error.status = response.status;
      throw error;
    }
    return body;
  }

  function notificationButton() {
    elements.notificationTest.disabled = notificationLoading || notificationTesting || !notificationConfig?.enabled || !notificationConfig?.configured;
  }

  async function loadNotifications() {
    const sequence = ++notificationSequence;
    notificationLoading = true;
    notificationButton();
    try {
      const result = await api("/api/admin/notifications", { signal: AbortSignal.timeout(15000) });
      if (sequence !== notificationSequence) return;
      notificationConfig = result;
      if (!result.enabled) {
        elements.notificationStatus.textContent = "Email alerts are not enabled yet.";
        elements.notificationDetail.textContent = "The review queues continue to work. Email setup can be completed separately.";
      } else if (!result.configured) {
        elements.notificationStatus.textContent = "Email alerts need one setup step.";
        elements.notificationDetail.textContent = "Complete the verified-recipient and delivery configuration in Cloudflare. Moderation still works normally.";
      } else {
        elements.notificationStatus.textContent = "Email alerts are enabled.";
        const pending = Number.isSafeInteger(result.pendingCount) && result.pendingCount >= 0 ? result.pendingCount : 0;
        const failed = Number.isSafeInteger(result.failedCount) && result.failedCount >= 0 ? result.failedCount : 0;
        elements.notificationDetail.textContent = [
          typeof result.recipient === "string" && result.recipient ? `Recipient: ${result.recipient}.` : "",
          `${pending} queued; ${failed} delivery issues.`, result.lastSentAt ? `Last sent: ${date(result.lastSentAt)}.` : "No alerts sent yet.",
          result.lastErrorCode ? `Last delivery status: ${String(result.lastErrorCode)}.` : "",
        ].filter(Boolean).join(" ");
      }
    } catch (error) {
      if (sequence !== notificationSequence) return;
      notificationConfig = null;
      elements.notificationStatus.textContent = error.status === 404 ? "Email alerts are not enabled yet." : error.status === 401 || error.status === 403 ? "Sign in again to check email alerts." : "Email alert status is temporarily unavailable.";
      elements.notificationDetail.textContent = "The review queues work independently of email alerts.";
    } finally {
      if (sequence === notificationSequence) { notificationLoading = false; notificationButton(); }
    }
  }

  async function testNotification() {
    if (elements.notificationTest.disabled) return;
    notificationTesting = true;
    notificationButton();
    elements.notificationStatus.textContent = "Sending your requested test email…";
    try {
      const result = await api("/api/admin/notifications/test", { method: "POST", body: "{}", signal: AbortSignal.timeout(15000) });
      if (result.sent !== true) throw new Error("The server did not confirm the test email. Check delivery settings and try again.");
      elements.notificationStatus.textContent = "Test email sent. Check your inbox and spam folder.";
    } catch (error) { elements.notificationStatus.textContent = error.message; }
    finally { notificationTesting = false; notificationButton(); }
  }

  function setBusy(value) {
    busy = value;
    elements.refresh.disabled = value;
    elements.queue.disabled = value;
    elements.filter.disabled = value;
    elements.panel.querySelectorAll("button, textarea").forEach((control) => { control.disabled = value || control.dataset.unavailable === "true"; });
    elements.list.querySelectorAll("button").forEach((control) => { control.disabled = value; });
    photoEditor.setBusy(value);
    updateDecisionAvailability();
  }

  function date(value) {
    const parsed = new Date(value);
    return !value || Number.isNaN(parsed.getTime()) ? "Date unavailable" : parsed.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  }

  function visitDate(value) {
    // A visit is a calendar date, not a UTC instant; avoid shifting it to the previous local day.
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value || "") ? new Date(`${value}T12:00:00`) : null;
    return parsed && !Number.isNaN(parsed.getTime()) ? parsed.toLocaleDateString(undefined, { dateStyle: "medium" }) : "Not provided";
  }

  function get(object, path) {
    return path.split(".").reduce((value, key) => value?.[key], object);
  }

  function flatten(object, prefix = "") {
    return Object.entries(object || {}).flatMap(([key, value]) => {
      const path = prefix ? `${prefix}.${key}` : key;
      return value !== null && typeof value === "object" && !Array.isArray(value) ? flatten(value, path) : [[path, value]];
    });
  }

  function label(path) {
    return labels[path] || path.replaceAll(".", " / ").replace(/([a-z])([A-Z])/g, "$1 $2");
  }

  function value(value) {
    if (value === null || value === undefined || value === "" || value === "unknown") return "Not recorded";
    if (typeof value === "boolean") return value ? "Yes" : "No";
    if (Array.isArray(value)) return value.length ? value.join(", ").replaceAll("_", " ") : "None selected";
    return String(value).replaceAll("_", " ");
  }

  function renderList() {
    elements.queueTitle.textContent = isReviews() ? "Ratings & reviews" : "Playground changes";
    elements.list.replaceChildren();
    if (!submissions.length) {
      elements.list.append(node("p", `No ${elements.filter.value} ${isReviews() ? "reviews" : "suggestions"}.`, "empty-state"));
      return;
    }
    for (const submission of submissions) {
      const button = node("button", undefined, "submission-card");
      button.type = "button";
      button.disabled = busy;
      button.setAttribute("aria-pressed", String(submission.id === selectedId));
      button.append(node("span", isReviews() ? "Rating & review" : kinds[submission.kind] || "Suggestion", "kind-label"));
      button.append(node("strong", itemTitle(submission)));
      if (isReviews()) button.append(node("small", `${submission.displayName || "Anonymous visitor"} · ${rating(submission.overall)} overall`));
      button.append(node("small", date(submission.createdAt)));
      button.addEventListener("click", () => {
        if (busy) return;
        selectedId = submission.id;
        renderList();
        renderReview();
        document.querySelector("#review-title").focus({ preventScroll: true });
      });
      elements.list.append(button);
    }
  }

  function note(title, body) {
    const section = node("div", undefined, "review-note");
    section.append(node("h3", title), node("p", body));
    return section;
  }

  function renderReview() {
    photoEditor.unmount();
    photoSubmissionId = null;
    const submission = submissions.find((item) => item.id === selectedId);
    const title = node("h2", submission ? itemTitle(submission) : isReviews() ? "Choose a review" : "Choose a suggestion");
    title.id = "review-title";
    title.tabIndex = -1;
    elements.panel.replaceChildren(title);
    if (!submission) {
      elements.panel.append(node("p", isReviews() ? "Read a visitor's rating and comment, then approve it for publication or reject it. Reviews do not change playground profiles." : "Choose a suggestion to compare it with the published profile.", "muted"));
      return;
    }
    if (isReviews()) return renderVisitorReview(submission);
    elements.panel.append(node("p", `${kinds[submission.kind] || "Suggestion"} · ${submission.status} · ${date(submission.createdAt)}`, "review-meta"));
    if (submission.targetId) {
      const link = node("a", "Open playground in the guide");
      link.href = `/#playground=${encodeURIComponent(submission.targetId)}`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      elements.panel.append(link);
    }
    if (submission.reason) elements.panel.append(note("Reason", submission.reason.replaceAll("_", " ")));
    if (submission.notes) elements.panel.append(note("Additional details", submission.notes));
    if (submission.kind === "remove") {
      elements.panel.append(note("What approval does", "Removes this playground from the public map and directory. Its saved profile and photos are retained in the catalog history."));
    } else {
      const wrapper = node("div", undefined, "table-wrap");
      const table = node("table");
      const head = node("thead");
      const heading = node("tr");
      const approved = submission.status === "approved";
      for (const text of ["Field", approved ? "Before approval" : "Currently published", approved ? "Approved value" : "Suggested value"]) {
        const cell = node("th", text);
        cell.scope = "col";
        heading.append(cell);
      }
      head.append(heading);
      const body = node("tbody");
      for (const [path, proposed] of flatten(submission.changes)) {
        const row = node("tr");
        row.append(node("td", label(path)), node("td", value(get(approved ? submission.before : submission.current, path))), node("td", value(approved ? get(submission.after, path) : proposed)));
        body.append(row);
      }
      table.append(head, body);
      wrapper.append(table);
      elements.panel.append(wrapper);
    }
    if (submission.status !== "pending") {
      elements.panel.append(node("p", `Decision recorded${submission.decidedAt ? ` on ${date(submission.decidedAt)}` : ""}${submission.decidedBy ? ` by ${submission.decidedBy}` : ""}.`, "review-meta"));
      if (submission.decisionNote) elements.panel.append(note("Moderator note", submission.decisionNote));
      return;
    }
    const stale = submission.kind !== "add" && (!submission.current || submission.current.catalogStatus !== "active" || submission.current.version !== submission.baseVersion);
    if (stale) {
      const warning = note("This suggestion needs a fresh profile", "The published location changed after this suggestion was submitted, or it is no longer active. Approval is disabled to protect newer information. You can reject this suggestion and submit a fresh correction from the guide.");
      warning.classList.add("is-warning");
      elements.panel.append(warning);
    }
    if (submission.kind === "add" || submission.kind === "edit") {
      photoSubmissionId = submission.id;
      elements.panel.append(photoEditor.mount(submission));
    }
    decisionControls(submission, {
      placeholder: "Why this suggestion was approved or rejected",
      actions: [
        { action: "approve", label: submission.kind === "remove" ? "Approve removal" : "Approve and publish", unavailable: stale, className: "approve-button", confirmation: "Suggestion approved. The published guide is updated." },
        { action: "reject", label: "Reject suggestion", className: "reject-button", confirmation: "Suggestion rejected. The published guide is unchanged." },
      ],
    });
  }

  function reviewHistory(review) {
    if (Array.isArray(review.decisions) && review.decisions.length) {
      const section = node("section", undefined, "decision-history");
      section.append(node("h3", "Moderation history (private)"));
      for (const decision of review.decisions) {
        section.append(note(`${decision.action === "hide" ? "Hidden" : decision.action === "approve" ? "Approved" : "Rejected"} · ${date(decision.decidedAt)}`,
          [decision.decidedBy, decision.note].filter(Boolean).join("\n")));
      }
      elements.panel.append(section);
      return;
    }
    elements.panel.append(node("p", `Decision recorded${review.decidedAt ? ` on ${date(review.decidedAt)}` : ""}${review.decidedBy ? ` by ${review.decidedBy}` : ""}.`, "review-meta"));
    if (review.decisionNote) elements.panel.append(note("Moderator note", review.decisionNote));
  }

  function renderVisitorReview(review) {
    elements.panel.append(node("p", `Visitor review · ${review.status} · submitted ${date(review.createdAt)}`, "review-meta"));
    if (review.playgroundId) {
      const link = node("a", "Open playground in the guide");
      link.href = `/#playground=${encodeURIComponent(review.playgroundId)}`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      elements.panel.append(link);
    }
    const facts = node("dl", undefined, "review-facts");
    const fields = [
      ["Display name", review.displayName || "Anonymous visitor"], ["Visited on", visitDate(review.visitedAt)],
      ["Overall rating", rating(review.overall)], ["Fun", rating(review.fun)],
      ["Condition", rating(review.condition)], ["Shade", rating(review.shade)],
      ["Crowding", value(review.crowding)], ["Children's ages", value(review.childAges)],
    ];
    for (const [title, text] of fields) {
      const pair = node("div");
      pair.append(node("dt", title), node("dd", text));
      facts.append(pair);
    }
    elements.panel.append(facts, note("Visitor comment", review.comment || "No comment provided."));
    if (review.status !== "pending") {
      reviewHistory(review);
      if (review.publishedAt) elements.panel.append(node("p", `Published on ${date(review.publishedAt)}.`, "review-meta"));
    }
    if (review.status === "rejected") return;
    if (review.status === "approved") {
      elements.panel.append(note("Published review", "This review is visible in the guide and contributes to its rating averages. Hiding it removes it from public view and the averages; its moderation record is retained."));
      decisionControls(review, {
        placeholder: "Why this published review is being hidden",
        actions: [{ action: "hide", label: "Hide published review", className: "reject-button hide-button", confirm: "Hide this published review? It will be removed from the public guide and rating averages. Its moderation record will be retained.", confirmation: "Review hidden. It no longer appears publicly or contributes to rating averages." }],
      });
      return;
    }
    const inactive = review.playgroundStatus !== "active";
    if (inactive) {
      const warning = note("Playground no longer active", "This playground has been removed from the public guide. Approval is disabled, but you can still reject this review.");
      warning.classList.add("is-warning");
      elements.panel.append(warning);
    }
    elements.panel.append(node("p", "Approval publishes this visitor's display name, rating, optional visit details, and comment. It does not change the playground's equipment or profile.", "muted"));
    decisionControls(review, {
      placeholder: "Why this visitor review was approved or rejected",
      actions: [
        { action: "approve", label: "Approve and publish review", unavailable: inactive, className: "approve-button", confirmation: "Review approved. The comment and rating are now public." },
        { action: "reject", label: "Reject review", className: "reject-button", confirmation: "Review rejected. It has not been published." },
      ],
    });
  }

  function decisionControls(submission, settings) {
    const queue = elements.queue.value;
    const key = draftKey(submission.id);
    const controls = node("div", undefined, "decision-controls");
    const labelNode = node("label", "Moderator note (optional; private)");
    const textarea = node("textarea");
    textarea.rows = 2;
    textarea.maxLength = 1000;
    textarea.placeholder = settings.placeholder;
    textarea.value = decisionDrafts.get(key) || "";
    textarea.addEventListener("input", () => { decisionDrafts.set(key, textarea.value); });
    labelNode.append(textarea);
    const buttons = node("div", undefined, "decision-buttons");
    const status = node("p", "", "decision-status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    for (const action of settings.actions) {
      const button = node("button", action.label, action.className);
      button.type = "button";
      button.dataset.action = action.action;
      button.dataset.unavailable = String(Boolean(action.unavailable));
      button.disabled = Boolean(action.unavailable) || busy;
      button.addEventListener("click", async () => {
        if (busy || button.disabled || (action.confirm && !window.confirm(action.confirm))) return;
        if (action.action === "reject" && queue === "submissions" && photoEditor.hasDrafts(submission.id)
          && !window.confirm("Reject this suggestion? Its unpublished photo drafts will be discarded. Published playground photos will not be changed.")) return;
        setBusy(true);
        status.textContent = action.action === "approve" ? "Publishing the approved contribution…" : "Saving the decision…";
        try {
          const photos = action.action === "approve" && queue === "submissions" ? photoEditor.payload(submission.id) : {};
          await api(`/api/admin/${queue}/${encodeURIComponent(submission.id)}/${action.action}`, { method: "POST", body: JSON.stringify({ note: textarea.value.trim(), ...photos }) });
          decisionDrafts.delete(key);
          if (queue === "submissions") photoEditor.discard(submission.id);
          feedback(action.confirmation);
          submissions = submissions.filter((item) => item.id !== submission.id);
          selectedId = submissions[0]?.id || null;
          renderList();
          renderReview();
          try { await loadQueue(); } catch (_) { feedback(`${action.confirmation} The decision was saved, but the queue could not be refreshed. Use Refresh to load the latest queue.`, true); }
        } catch (error) {
          status.textContent = error.message;
          if (error.status === 409) {
            feedback(error.message, true);
            try { await loadQueue(); } catch (_) { /* Keep the original conflict message and moderator note. */ }
          }
        } finally {
          setBusy(false);
        }
      });
      buttons.append(button);
    }
    controls.append(labelNode, buttons, status);
    elements.panel.append(controls);
    updateDecisionAvailability();
  }

  async function loadQueue() {
    const sequence = ++loadSequence;
    const queue = elements.queue.value;
    const status = elements.filter.value;
    const result = await api(`/api/admin/${queue}?status=${encodeURIComponent(status)}`);
    if (sequence !== loadSequence || queue !== elements.queue.value || status !== elements.filter.value) return;
    if (!Array.isArray(result[queue])) throw new Error("The server returned an invalid moderation queue. Please refresh and try again.");
    submissions = result[queue];
    if (initialItemId) {
      selectedId = submissions.find((item) => item.id.toLowerCase() === initialItemId.toLowerCase())?.id || null;
      if (!selectedId) feedback("The linked item is not in the pending queue. Check Approved or Rejected history if it has already been reviewed.");
      initialItemId = null;
    }
    if (!submissions.some((item) => item.id === selectedId)) selectedId = submissions[0]?.id || null;
    renderList();
    renderReview();
  }

  async function refresh() {
    if (busy) return;
    setBusy(true);
    feedback("");
    try {
      const session = await api("/api/admin/session");
      if (typeof session.email !== "string" || !session.email) throw new Error("Moderator sign-in could not be confirmed. Reload this page and sign in again.");
      elements.session.textContent = `Signed in as ${session.email}`;
      if (!notificationTesting) loadNotifications();
      await loadQueue();
    } catch (error) {
      feedback(error.status === 401 || error.status === 403 ? "Moderator sign-in is required. Open this page on the configured public domain and sign in with your allowed email address. If sign-in is not offered, Cloudflare Access still needs to be configured." : error.message, true);
    } finally {
      setBusy(false);
    }
  }

  function changeQueue() {
    if (busy) return;
    // Clear the old queue immediately, including when the new queue request fails.
    ++loadSequence;
    initialItemId = null;
    submissions = [];
    selectedId = null;
    renderList();
    renderReview();
    refresh();
  }

  elements.refresh.addEventListener("click", refresh);
  elements.notificationTest.addEventListener("click", testNotification);
  elements.queue.addEventListener("change", changeQueue);
  elements.filter.addEventListener("change", changeQueue);
  refresh();
})();
