import * as pdfjsLib from "./pdf.mjs";

const pdfUrl = "./AOS_Core_Rules_Age_Of_Sigmar_Rules.pdf";

// Tell PDF.js where the worker file is (must be served over http/https).
pdfjsLib.GlobalWorkerOptions.workerSrc = "./pdf.worker.mjs";

const viewer = document.getElementById("viewer");
const viewerInner = document.getElementById("viewerInner");
const pageSelect = document.getElementById("pageSelect");

const searchForm = document.getElementById("searchForm");
const searchInput = document.getElementById("searchInput");
const searchButton = document.getElementById("searchButton");
const searchPrevBtn = document.getElementById("searchPrev");
const searchNextBtn = document.getElementById("searchNext");
const searchStatus = document.getElementById("searchStatus");

const dpr = window.devicePixelRatio || 1;
const scale = 1.5; // rendering scale

let pdfDoc = null;
let pageCount = 0;

// Render state
const renderedPages = new Set();
const renderTasks = new Map(); // pageNum -> Promise<void>
const pages = new Map(); // pageNum -> { pageDiv, canvas, ctx }
let nextPageToRender = 1;
let renderInFlight = false;

// Scroll -> update page dropdown (lightweight; only for already-rendered pages)
let selectUpdateSuppressed = false;
let scrollRaf = 0;

// Search state (page numbers with matches)
const pageTextCache = new Map(); // pageNum -> lowercased text blob
let searchMatches = [];
let matchIndex = -1;

function setStatus(msg) {
  if (searchStatus) searchStatus.textContent = msg || "";
}

function createPageContainer(pageNum) {
  const pageDiv = document.createElement("div");
  pageDiv.className = "page";
  pageDiv.dataset.pageNumber = String(pageNum);

  const canvas = document.createElement("canvas");
  canvas.className = "pageCanvas";
  pageDiv.appendChild(canvas);

  viewerInner.insertBefore(pageDiv, document.getElementById("sentinel"));
  const ctx = canvas.getContext("2d", { alpha: false });
  pages.set(pageNum, { pageDiv, canvas, ctx });

  return pages.get(pageNum);
}

async function renderPage(pageNum) {
  if (!pdfDoc) throw new Error("PDF not loaded.");
  if (renderedPages.has(pageNum)) return;

  const existingTask = renderTasks.get(pageNum);
  if (existingTask) return existingTask;

  const existing = pages.get(pageNum) ?? createPageContainer(pageNum);
  const { canvas, ctx } = existing;
  if (!ctx) throw new Error(`Canvas 2D context not available for page ${pageNum}.`);

  const taskPromise = (async () => {
    // Compute viewport for this render (includes dpr).
    const page = await pdfDoc.getPage(pageNum);
    const viewport = page.getViewport({ scale: scale * dpr });

    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
    canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;

    // Render into the canvas.
    const renderTask = page.render({
      canvasContext: ctx,
      viewport,
    });
    await renderTask.promise;

    renderedPages.add(pageNum);
    updatePageSelectFromScroll(); // keep dropdown in sync
  })();

  renderTasks.set(pageNum, taskPromise);
  try {
    await taskPromise;
  } finally {
    renderTasks.delete(pageNum);
  }
}

async function renderUntil(pageNum) {
  if (!pdfDoc) return;
  while (nextPageToRender <= pageNum) {
    if (renderedPages.has(nextPageToRender)) {
      nextPageToRender++;
      continue;
    }
    await renderPage(nextPageToRender);
    nextPageToRender++;
  }
}

function scrollToPage(pageNum) {
  const el = pages.get(pageNum)?.pageDiv;
  if (!el) return;
  el.scrollIntoView({ behavior: "auto", block: "start" });
}

function updatePageSelectFromScroll() {
  if (!viewer) return;
  if (selectUpdateSuppressed) return;
  if (renderedPages.size === 0) return;

  const viewerTop = viewer.getBoundingClientRect().top;
  const thresholdY = viewerTop + 10;

  let current = null;
  for (const [pageNum, { pageDiv }] of pages.entries()) {
    if (renderedPages.has(pageNum)) {
      const rect = pageDiv.getBoundingClientRect();
      if (rect.top <= thresholdY && rect.bottom >= thresholdY) current = pageNum;
    }
  }

  if (current != null) {
    selectUpdateSuppressed = true;
    pageSelect.value = String(current);
    selectUpdateSuppressed = false;
  }
}

async function renderNextFromObserver() {
  if (!pdfDoc) return;
  if (renderInFlight) return;
  if (nextPageToRender > pageCount) return;
  renderInFlight = true;
  try {
    const toRender = nextPageToRender;
    await renderPage(toRender);
    nextPageToRender = toRender + 1;
  } finally {
    renderInFlight = false;
  }
}

async function extractPageTextLower(pageNum) {
  if (pageTextCache.has(pageNum)) return pageTextCache.get(pageNum);
  const page = await pdfDoc.getPage(pageNum);
  const textContent = await page.getTextContent();
  const textLower = textContent.items
    .map((item) => item.str)
    .join(" ")
    .toLowerCase();
  pageTextCache.set(pageNum, textLower);
  return textLower;
}

async function runSearch(query) {
  if (!pdfDoc) return;
  const q = query.trim().toLowerCase();
  if (!q) {
    searchMatches = [];
    matchIndex = -1;
    setStatus("");
    searchPrevBtn.disabled = true;
    searchNextBtn.disabled = true;
    return;
  }

  searchButton.disabled = true;
  searchPrevBtn.disabled = true;
  searchNextBtn.disabled = true;

  setStatus("Searching…");
  const matches = [];

  // Note: This is a simple page-level search (no highlighting yet).
  for (let i = 1; i <= pageCount; i++) {
    const textLower = await extractPageTextLower(i);
    if (textLower.includes(q)) matches.push(i);

    // Keep UI responsive for large PDFs.
    if (i % 10 === 0) {
      setStatus(`Searching… (page ${i}/${pageCount})`);
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  searchMatches = matches;
  matchIndex = matches.length ? 0 : -1;

  if (matches.length) {
    setStatus(`Found ${matches.length} matching page(s).`);
    searchPrevBtn.disabled = false;
    searchNextBtn.disabled = false;
    const first = matches[0];
    // Ensure it renders before jumping to it.
    await renderUntil(first);
    scrollToPage(first);
  } else {
    setStatus("No matches found.");
  }

  searchButton.disabled = false;
}

function goToMatch(direction) {
  if (!searchMatches.length) return;
  matchIndex = (matchIndex + direction + searchMatches.length) % searchMatches.length;
  const targetPage = searchMatches[matchIndex];
  // Fire and forget; rendering/jump is async.
  (async () => {
    setStatus(`Rendering match page ${targetPage}…`);
    await renderUntil(targetPage);
    scrollToPage(targetPage);
    setStatus(`Match ${matchIndex + 1}/${searchMatches.length} (page ${targetPage})`);
  })();
}

async function loadPdfAndInit() {
  setStatus("Loading PDF…");
  try {
    const loadingTask = pdfjsLib.getDocument(pdfUrl);
    pdfDoc = await loadingTask.promise;
    pageCount = pdfDoc.numPages;

    // Fill page picker.
    pageSelect.innerHTML = "";
    for (let i = 1; i <= pageCount; i++) {
      const opt = document.createElement("option");
      opt.value = String(i);
      opt.textContent = String(i);
      pageSelect.appendChild(opt);
    }
    pageSelect.value = "1";

    // Create sentinel (lazy-render trigger).
    const sentinel = document.createElement("div");
    sentinel.id = "sentinel";
    sentinel.style.height = "1px";
    viewerInner.appendChild(sentinel);

    // Lazy render: start with page 1 and then render more when sentinel appears.
    await renderPage(1);
    nextPageToRender = 2;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) renderNextFromObserver();
        }
      },
      { root: viewer, threshold: 0.1, rootMargin: "600px 0px" }
    );
    observer.observe(sentinel);

    setStatus("");
  } catch (err) {
    console.error(err);
    alert(`Failed to load PDF: ${err?.message || err}`);
    setStatus("");
  }
}

// Events
pageSelect.addEventListener("change", async () => {
  if (!pdfDoc) return;
  const target = parseInt(pageSelect.value, 10);
  if (!Number.isFinite(target)) return;
  setStatus(`Rendering page ${target}…`);
  await renderUntil(target);
  scrollToPage(target);
  setStatus("");
});

searchForm.addEventListener("submit", (e) => {
  e.preventDefault();
  runSearch(searchInput.value);
});

searchPrevBtn.addEventListener("click", () => goToMatch(-1));
searchNextBtn.addEventListener("click", () => goToMatch(1));

viewer.addEventListener("scroll", () => {
  cancelAnimationFrame(scrollRaf);
  scrollRaf = requestAnimationFrame(updatePageSelectFromScroll);
});

// Init
searchPrevBtn.disabled = true;
searchNextBtn.disabled = true;

loadPdfAndInit();