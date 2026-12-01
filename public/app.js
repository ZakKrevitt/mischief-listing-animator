// The listing animator page. No framework: one listing at a time, chosen by ?l=<id>.

const $ = (sel, root = document) => root.querySelector(sel);
const params = new URLSearchParams(location.search);
const listingId = params.get("l");

let config = null;
let listing = null;
let pollTimer = null;
let priceSeq = 0;

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: opts.body ? { "Content-Type": "application/json" } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `The server answered ${res.status}.`);
  return data;
}

const money = (n) => `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}`;
const seconds = (ms) => (ms == null ? "" : `${Math.round(ms / 1000)} s`);
const media = (file, bust) => `/listings/${listing.id}/${file}${bust ? `?v=${bust}` : ""}`;
const settings = () => ({
  duration: Number(new FormData($("#panel")).get("duration")),
  resolution: String(new FormData($("#panel")).get("resolution")),
});

function show(id) {
  for (const el of ["#start", "#work", "#error"]) $(el).hidden = el !== id;
}

function fail(message) {
  $("#error-text").textContent = message;
  show("#error");
}

// ---------- Start: upload ----------

async function startPage() {
  show("#start");
  $("#listing-title").focus({ preventScroll: true });
  const { listings } = await api("/api/listings");
  if (listings.length) {
    $("#past").hidden = false;
    $("#past-list").replaceChildren(
      ...listings.map((l) => {
        const li = document.createElement("li");
        const a = document.createElement("a");
        a.href = `/?l=${encodeURIComponent(l.id)}`;
        const img = document.createElement("img");
        img.src = l.poster;
        img.alt = "";
        img.loading = "lazy";
        const text = document.createElement("span");
        const strong = document.createElement("strong");
        strong.textContent = l.name;
        const meta = document.createElement("span");
        meta.className = "meta";
        meta.textContent = ` ${l.photos} ${l.photos === 1 ? "photo" : "photos"}, ${l.clips} ${l.clips === 1 ? "clip" : "clips"}${l.running ? ", animating" : ""}`;
        text.append(strong, document.createElement("br"), meta);
        a.append(img, text);
        li.append(a);
        return li;
      }),
    );
  }
}

const input = $("#photos");
const drop = $("#drop");
function describeFiles() {
  const n = input.files.length;
  $("#drop-text").textContent = n ? `${n} ${n === 1 ? "photo" : "photos"} chosen. Choose again to replace them.` : `Choose up to ${config.maxPhotos} JPEG, PNG or WebP photos, or drop them here`;
  $("#create").textContent = n ? `Add ${n} ${n === 1 ? "photo" : "photos"}` : "Add photos";
}
input.addEventListener("change", describeFiles);
for (const type of ["dragenter", "dragover"]) drop.addEventListener(type, (e) => (e.preventDefault(), drop.classList.add("over")));
for (const type of ["dragleave", "drop"]) drop.addEventListener(type, () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  input.files = e.dataTransfer.files;
  describeFiles();
});

const readAsDataUrl = (file) =>
  new Promise((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(r.result);
    r.onerror = () => no(new Error(`Could not read ${file.name}.`));
    r.readAsDataURL(file);
  });

$("#upload").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("#upload-error");
  err.hidden = true;
  const files = [...input.files].filter((f) => /^image\/(jpeg|png|webp)$/.test(f.type));
  const problem =
    input.files.length === 0 ? "Choose at least one photo." :
    files.length < input.files.length ? "Some files are not JPEG, PNG or WebP photos. Choose only photos." :
    files.length > config.maxPhotos ? `At most ${config.maxPhotos} photos per listing. You chose ${files.length}.` : "";
  if (problem) {
    err.textContent = problem;
    err.hidden = false;
    return;
  }
  const button = $("#create");
  button.disabled = true;
  button.textContent = `Preparing ${files.length} ${files.length === 1 ? "photo" : "photos"}…`;
  try {
    const photos = await Promise.all(files.map(async (f) => ({ name: f.name, dataUrl: await readAsDataUrl(f) })));
    const created = await api("/api/listings", { method: "POST", body: { name: $("#listing-title").value, photos } });
    location.href = `/?l=${encodeURIComponent(created.id)}`;
  } catch (x) {
    err.textContent = x.message;
    err.hidden = false;
    button.disabled = false;
    describeFiles();
  }
});

// ---------- A listing ----------

function moveOptions(select, value) {
  select.replaceChildren(
    ...config.moves.map((m) => {
      const o = document.createElement("option");
      o.value = m.id;
      o.textContent = m.label;
      o.selected = m.id === value;
      return o;
    }),
  );
}

/** The crop window as fractions of the shown photo. Mirrors cropBox() in src/app/frame.ts. */
function cropRect(photo) {
  const target = 16 / 9;
  const f = photo.framing.mode === "crop" ? photo.framing : { x: 0.5, y: 0.5 };
  if (photo.width / photo.height > target) {
    const w = (photo.height * target) / photo.width;
    return { left: (1 - w) * f.x, top: 0, width: w, height: 1, axis: "x" };
  }
  const h = photo.width / target / photo.height;
  return { left: 0, top: (1 - h) * f.y, width: 1, height: h, axis: "y" };
}

function stale(photo) {
  if (!photo.clip) return false;
  return photo.clip.move !== photo.move || JSON.stringify(photo.clip.framing) !== JSON.stringify(photo.framing);
}

function buildRow(photo) {
  const row = $("#row-template").content.firstElementChild.cloneNode(true);
  row.dataset.pid = photo.id;
  const img = document.createElement("img");
  img.className = "photo";
  $(".photo-wrap", row).prepend(img);
  const frame = document.createElement("img");
  frame.className = "frame";
  $(".clip-wrap", row).prepend(frame);
  img.src = media(photo.original);
  img.alt = `Original photo: ${photo.name}`;
  img.width = photo.width;
  img.height = photo.height;
  $(".photo-name", row).textContent = `${photo.name}, ${photo.width} x ${photo.height}`;

  const group = `framing-${photo.id}`;
  for (const r of row.querySelectorAll('.segmented input[type="radio"]')) {
    r.name = group;
    r.addEventListener("change", () => {
      const p = current(photo.id);
      setFraming(p, r.value === "pad" ? { mode: "pad" } : { mode: "crop", x: 0.5, y: 0.5 });
    });
  }
  $(".segmented", row).setAttribute("aria-label", `Framing for ${photo.name}`);

  const select = $(".move", row);
  select.id = `move-${photo.id}`;
  $(".row-controls label.sr", row).htmlFor = select.id;
  moveOptions(select, photo.move);
  select.addEventListener("change", () => patch(photo.id, { move: select.value }));

  wireCrop(row, photo.id);
  return row;
}

function current(pid) {
  return listing.photos.find((p) => p.id === pid);
}

function wireCrop(row, pid) {
  const wrap = $(".photo-wrap", row);
  const box = $(".crop", row);
  let drag = null;

  box.addEventListener("pointerdown", (e) => {
    const p = current(pid);
    if (listing.running || p.framing.mode !== "crop") return;
    box.setPointerCapture(e.pointerId);
    drag = { startX: e.clientX, startY: e.clientY, from: { ...p.framing }, rect: wrap.getBoundingClientRect() };
  });
  box.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const p = current(pid);
    const r = cropRect(p);
    const span = r.axis === "x" ? drag.rect.width * (1 - r.width) : drag.rect.height * (1 - r.height);
    if (span <= 0) return;
    const delta = r.axis === "x" ? e.clientX - drag.startX : e.clientY - drag.startY;
    const v = Math.min(1, Math.max(0, drag.from[r.axis] + delta / span));
    p.framing = { ...p.framing, [r.axis]: Math.round(v * 1000) / 1000 };
    placeCrop(row, p);
  });
  const end = () => {
    if (!drag) return;
    drag = null;
    const p = current(pid);
    setFraming(p, p.framing);
  };
  box.addEventListener("pointerup", end);
  box.addEventListener("pointercancel", end);

  let keyTimer = null;
  box.addEventListener("keydown", (e) => {
    const p = current(pid);
    if (listing.running || p.framing.mode !== "crop") return;
    const r = cropRect(p);
    const keys = r.axis === "x" ? { ArrowLeft: -1, ArrowRight: 1 } : { ArrowUp: -1, ArrowDown: 1 };
    const homeEnd = { Home: 0, End: 1 };
    if (!(e.key in keys) && !(e.key in homeEnd)) return;
    e.preventDefault();
    const v = e.key in homeEnd ? homeEnd[e.key] : Math.min(1, Math.max(0, p.framing[r.axis] + keys[e.key] * (e.shiftKey ? 0.2 : 0.05)));
    p.framing = { ...p.framing, [r.axis]: Math.round(v * 1000) / 1000 };
    placeCrop(row, p);
    clearTimeout(keyTimer);
    keyTimer = setTimeout(() => setFraming(p, p.framing), 400);
  });
}

function placeCrop(row, photo) {
  const box = $(".crop", row);
  const r = cropRect(photo);
  Object.assign(box.style, { left: `${r.left * 100}%`, top: `${r.top * 100}%`, width: `${r.width * 100}%`, height: `${r.height * 100}%` });
  const v = photo.framing.mode === "crop" ? photo.framing[r.axis] : 0.5;
  box.setAttribute("aria-valuenow", String(Math.round(v * 100)));
  box.setAttribute("aria-orientation", r.axis === "x" ? "horizontal" : "vertical");
  box.setAttribute("aria-valuetext", r.axis === "x" ? `${Math.round(v * 100)}% from the left` : `${Math.round(v * 100)}% from the top`);
  const exact = Math.abs(photo.width / photo.height - 16 / 9) < 0.01;
  box.hidden = exact;
}

async function setFraming(photo, framing) {
  photo.framing = framing;
  await patch(photo.id, { framing });
}

async function patch(pid, change) {
  const row = document.querySelector(`.row[data-pid="${pid}"]`);
  const caption = $(".state", row);
  try {
    const updated = await api(`/api/listings/${listing.id}/photos/${pid}`, { method: "PATCH", body: change });
    Object.assign(current(pid), updated);
    current(pid).frameVersion = Date.now();
    renderRow(row, current(pid));
    refreshPrice();
  } catch (x) {
    caption.textContent = x.message;
    caption.classList.add("error");
  }
}

function renderRow(row, photo) {
  const wrap = $(".photo-wrap", row);
  wrap.classList.toggle("pad", photo.framing.mode === "pad");
  for (const r of row.querySelectorAll('.segmented input[type="radio"]')) {
    r.checked = r.value === photo.framing.mode;
    r.disabled = Boolean(listing.running);
  }
  const select = $(".move", row);
  if (select.value !== photo.move) select.value = photo.move;
  select.disabled = Boolean(listing.running);
  placeCrop(row, photo);

  const clipWrap = $(".clip-wrap", row);
  const frame = $(".frame", row);
  const video = $(".clip", row);
  const label = $(".label", row);
  const caption = $(".state", row);
  caption.classList.remove("error");

  const frameSrc = media(photo.frame, photo.frameVersion ?? listing.updatedAt);
  if (frame.dataset.src !== frameSrc) {
    frame.src = frameSrc;
    frame.dataset.src = frameSrc;
  }
  frame.alt = `The frame the clip starts on: ${photo.name}`;

  const hasClip = Boolean(photo.clip);
  if (hasClip) {
    const src = media(photo.clip.file);
    if (video.dataset.src !== src) {
      video.src = src;
      video.dataset.src = src;
      video.setAttribute("aria-label", `Clip for ${photo.name}`);
    }
  }
  video.hidden = !hasClip;
  frame.hidden = hasClip;
  label.hidden = !hasClip;
  clipWrap.classList.toggle("pending", photo.status === "queued" || photo.status === "generating");

  const moveLabel = (id) => config.moves.find((m) => m.id === id)?.label ?? id;
  const busy = { queued: "Waiting its turn.", generating: "Making the clip. This takes about a minute." }[photo.status];
  if (busy) caption.textContent = busy;
  else if (photo.status === "failed" || photo.status === "skipped") {
    caption.textContent = `${photo.status === "failed" ? "Failed" : "Not made"}: ${photo.error ?? "no reason given"}`;
    caption.classList.add("error");
  } else if (hasClip && stale(photo)) {
    caption.textContent = `This clip used an earlier framing or move. Animate to make a new one; the old one stays saved.`;
  } else if (hasClip) {
    const c = photo.clip;
    caption.textContent = `${moveLabel(c.move)}, ${c.duration} s at ${c.resolution}. ${c.costIsEstimate ? "About " : ""}${money(c.costUsd)}${c.wallTimeMs ? `, ${seconds(c.wallTimeMs)}` : ""}.`;
  } else {
    caption.textContent = "Not animated yet. The clip will start on this frame.";
  }
}

function renderListing() {
  $("#listing-name").textContent = listing.name;
  document.title = `${listing.name}: listing animator`;
  const rows = $("#rows");
  for (const photo of listing.photos) {
    let row = rows.querySelector(`.row[data-pid="${photo.id}"]`);
    if (!row) {
      row = buildRow(photo);
      rows.append(row);
    }
    renderRow(row, photo);
  }

  const running = Boolean(listing.running);
  $("#stop").hidden = !running;
  $("#move-all").disabled = running;
  $("#apply-all").disabled = running;
  for (const r of document.querySelectorAll('#panel input[type="radio"]')) r.disabled = running;

  const run = listing.lastRun;
  const status = $("#run-status");
  if (running) {
    const done = listing.photos.filter((p) => p.status === "done").length;
    status.textContent = `${done} of ${listing.photos.length} clips ready. You can leave this page; the run carries on.`;
  } else if (run?.totals) {
    const t = run.totals;
    const parts = [`Last run: ${t.done} made`, `${t.cached} reused`];
    if (t.failed) parts.push(`${t.failed} failed`);
    if (t.skipped) parts.push(`${t.skipped} not started`);
    status.textContent = `${parts.join(", ")}. Paid ${money(t.costUsd)} in ${seconds(t.wallTimeMs)}.${run.stopReason ? ` ${run.stopReason}` : ""}`;
  } else status.textContent = "";

  const anyClip = listing.photos.some((p) => p.clip);
  const exportBtn = $("#export");
  exportBtn.disabled = running || listing.rendering || !anyClip;
  if (!anyClip) $("#export-status").textContent = "Animate at least one photo first.";
  else if (!$("#export-status").dataset.busy) $("#export-status").textContent = listing.slideshow ? `Made from ${listing.slideshow.clips} clips, ${Math.round(listing.slideshow.seconds)} s.${listing.slideshow.left ? ` ${listing.slideshow.left} more did not fit in 30 s.` : ""}` : "Joins every clip into one video of up to 30 s, labelled AI camera motion.";
  if (listing.slideshow) {
    const src = media(listing.slideshow.file, listing.slideshow.createdAt);
    const v = $("#slideshow");
    if (v.dataset.src !== src) {
      v.src = src;
      v.dataset.src = src;
    }
    v.hidden = false;
    const a = $("#slideshow-link");
    a.href = src;
    a.download = `${listing.id}-slideshow.mp4`;
    a.hidden = false;
  }

  if (running) {
    $("#animate").disabled = true;
    $("#animate").textContent = "Animating…";
    $("#price").textContent = " ";
  }
}

async function refreshPrice() {
  if (listing.running) return;
  const seq = ++priceSeq;
  const button = $("#animate");
  const price = $("#price");
  try {
    const p = await api(`/api/listings/${listing.id}/price`, { method: "POST", body: settings() });
    if (seq !== priceSeq || listing.running) return;
    const { duration, resolution } = settings();
    if (p.toPay === 0) {
      price.textContent = `Every photo already has a ${duration} s ${resolution} clip for its framing and move.`;
      button.textContent = "All clips are made";
      button.disabled = true;
      return;
    }
    price.textContent = p.cached ? `${p.cached} of ${p.clips} already made; those are free.` : `${duration} s at ${resolution} each, tbc/mischief-1.`;
    button.textContent = `Animate ${p.toPay} ${p.toPay === 1 ? "photo" : "photos"}, about ${money(p.totalUsd)}`;
    button.disabled = !config.hasKey;
    if (!config.hasKey) price.textContent = "Add OPENROUTER_API_KEY to .env to animate.";
  } catch (x) {
    if (seq !== priceSeq) return;
    price.textContent = x.message;
    button.disabled = true;
  }
}

function poll() {
  clearTimeout(pollTimer);
  if (!listing.running) return;
  pollTimer = setTimeout(async () => {
    try {
      listing = await api(`/api/listings/${listing.id}`);
      renderListing();
      if (!listing.running) refreshPrice();
    } catch {}
    poll();
  }, 2000);
}

$("#panel").addEventListener("submit", async (e) => {
  e.preventDefault();
  const button = $("#animate");
  button.disabled = true;
  button.textContent = "Starting…";
  try {
    await api(`/api/listings/${listing.id}/animate`, { method: "POST", body: settings() });
    listing = await api(`/api/listings/${listing.id}`);
    renderListing();
    poll();
  } catch (x) {
    $("#run-status").textContent = x.message;
    refreshPrice();
  }
});

$("#stop").addEventListener("click", async () => {
  $("#stop").disabled = true;
  try {
    await api(`/api/listings/${listing.id}/stop`, { method: "POST", body: {} });
    $("#run-status").textContent = "Stopping. Clips already sent will finish and be saved.";
  } catch (x) {
    $("#run-status").textContent = x.message;
  } finally {
    $("#stop").disabled = false;
  }
});

$("#apply-all").addEventListener("click", async () => {
  const move = $("#move-all").value;
  for (const p of listing.photos) if (p.move !== move) await patch(p.id, { move });
});

for (const r of document.querySelectorAll('#panel input[type="radio"]')) r.addEventListener("change", refreshPrice);

$("#export").addEventListener("click", async () => {
  const status = $("#export-status");
  const button = $("#export");
  button.disabled = true;
  status.dataset.busy = "1";
  status.textContent = "Rendering with ffmpeg. This takes a few seconds per clip.";
  try {
    listing.slideshow = await api(`/api/listings/${listing.id}/slideshow`, { method: "POST", body: {} });
    delete status.dataset.busy;
    renderListing();
    status.textContent = `Saved ${listing.id}/slideshow.mp4: ${listing.slideshow.clips} clips, ${Math.round(listing.slideshow.seconds)} s.${listing.slideshow.left ? ` ${listing.slideshow.left} more did not fit in 30 s.` : ""}`;
  } catch (x) {
    delete status.dataset.busy;
    status.textContent = x.message;
    button.disabled = false;
  }
});

async function listingPage() {
  try {
    listing = await api(`/api/listings/${encodeURIComponent(listingId)}`);
  } catch (x) {
    return fail(x.message);
  }
  show("#work");
  moveOptions($("#move-all"), listing.photos[0]?.move);
  $("#keep-room").textContent = `Every prompt ends: "${config.keepTheRoom}." Check each clip for invented detail before it goes on a listing.`;
  const s = listing.settings;
  for (const r of document.querySelectorAll('#panel input[name="duration"]')) r.checked = Number(r.value) === s.duration;
  for (const r of document.querySelectorAll('#panel input[name="resolution"]')) r.checked = r.value === s.resolution;
  renderListing();
  refreshPrice();
  poll();
}

(async () => {
  try {
    config = await api("/api/config");
  } catch (x) {
    return fail(x.message);
  }
  $("#no-key").hidden = config.hasKey;
  describeFiles();
  if (listingId) listingPage();
  else startPage().catch((x) => fail(x.message));
})();
