(function () {
  "use strict";

  const elements = {
    session: document.querySelector("#session-copy"),
    status: document.querySelector("#page-status"),
    refresh: document.querySelector("#refresh-button"),
    filter: document.querySelector("#status-filter"),
    list: document.querySelector("#submission-list"),
    panel: document.querySelector("#review-panel"),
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

  function setBusy(value) {
    busy = value;
    elements.refresh.disabled = value;
    elements.filter.disabled = value;
    elements.panel.querySelectorAll("button, textarea").forEach((control) => { control.disabled = value || control.dataset.unavailable === "true"; });
    elements.list.querySelectorAll("button").forEach((control) => { control.disabled = value; });
  }

  function date(value) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? "Date unavailable" : parsed.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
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
    elements.list.replaceChildren();
    if (!submissions.length) {
      elements.list.append(node("p", `No ${elements.filter.value} suggestions.`, "empty-state"));
      return;
    }
    for (const submission of submissions) {
      const button = node("button", undefined, "submission-card");
      button.type = "button";
      button.disabled = busy;
      button.setAttribute("aria-pressed", String(submission.id === selectedId));
      button.append(node("span", kinds[submission.kind] || "Suggestion", "kind-label"));
      button.append(node("strong", submission.current?.name || submission.changes?.name || "Playground suggestion"));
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
    const submission = submissions.find((item) => item.id === selectedId);
    const title = node("h2", submission ? (submission.current?.name || submission.changes?.name || kinds[submission.kind]) : "Choose a suggestion");
    title.id = "review-title";
    title.tabIndex = -1;
    elements.panel.replaceChildren(title);
    if (!submission) {
      elements.panel.append(node("p", "Choose a suggestion to compare it with the published profile.", "muted"));
      return;
    }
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
    const controls = node("div", undefined, "decision-controls");
    const labelNode = node("label", "Moderator note (optional)");
    const textarea = node("textarea");
    textarea.rows = 2;
    textarea.maxLength = 1000;
    textarea.placeholder = "Why this suggestion was approved or rejected";
    textarea.value = decisionDrafts.get(submission.id) || "";
    textarea.addEventListener("input", () => { decisionDrafts.set(submission.id, textarea.value); });
    labelNode.append(textarea);
    const buttons = node("div", undefined, "decision-buttons");
    const approve = node("button", submission.kind === "remove" ? "Approve removal" : "Approve and publish", "approve-button");
    const reject = node("button", "Reject suggestion", "reject-button");
    approve.type = reject.type = "button";
    approve.dataset.unavailable = String(stale);
    approve.disabled = stale || busy;
    reject.disabled = busy;
    const status = node("p", "", "decision-status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    for (const [button, action] of [[approve, "approve"], [reject, "reject"]]) {
      button.addEventListener("click", async () => {
        if (busy || button.disabled) return;
        setBusy(true);
        status.textContent = action === "approve" ? "Publishing the approved change…" : "Saving the decision…";
        try {
          await api(`/api/admin/submissions/${encodeURIComponent(submission.id)}/${action}`, { method: "POST", body: JSON.stringify({ note: textarea.value.trim() }) });
          decisionDrafts.delete(submission.id);
          const confirmation = action === "approve" ? "Suggestion approved. The published guide is updated." : "Suggestion rejected. The published guide is unchanged.";
          feedback(confirmation);
          submissions = submissions.filter((item) => item.id !== submission.id);
          selectedId = submissions[0]?.id || null;
          renderList();
          renderReview();
          try { await loadQueue(); } catch (_) { feedback(`${confirmation} The decision was saved, but the queue could not be refreshed. Use Refresh to load the latest suggestions.`, true); }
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
    }
    buttons.append(approve, reject);
    controls.append(labelNode, buttons, status);
    elements.panel.append(controls);
  }

  async function loadQueue() {
    const sequence = ++loadSequence;
    const result = await api(`/api/admin/submissions?status=${encodeURIComponent(elements.filter.value)}`);
    if (sequence !== loadSequence) return;
    if (!Array.isArray(result.submissions)) throw new Error("The server returned an invalid review queue. Please refresh and try again.");
    submissions = result.submissions;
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
      await loadQueue();
    } catch (error) {
      feedback(error.status === 401 || error.status === 403 ? "Moderator sign-in is required. Open this page on the configured public domain and sign in with your allowed email address. If sign-in is not offered, Cloudflare Access still needs to be configured." : error.message, true);
    } finally {
      setBusy(false);
    }
  }

  elements.refresh.addEventListener("click", refresh);
  elements.filter.addEventListener("change", () => { selectedId = null; refresh(); });
  refresh();
})();
