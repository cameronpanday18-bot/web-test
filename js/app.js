import { generateNotes, generateQuiz, generateFlashcards, friendlyError } from "./ai.js";
import { renderMarkdown, escapeHtml } from "./markdown.js";
import { initFlashcards, openCardEditor, renderFlashcards, addCards, deckFronts, showDeck } from "./flashcards.js";
import { readPdf, savePdfData, loadPdfData, deletePdfData, MAX_PDF_BYTES, MAX_PDF_PAGES } from "./pdf.js";

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const LS = { key: "sf.apiKey", model: "sf.model", library: "sf.library", draft: "sf.draft" };

// ---------- state ----------
let current = newSession();
let busy = false;
// PDFs attached on the input tab: { id, name, size, pages, words, text, data? }.
// `data` (the file as base64) lives in IndexedDB; everything else is saved
// with the draft and the library.
let attachments = [];

function newSession() {
  return { id: crypto.randomUUID(), created: Date.now(), title: "", focus: "", source: "", pdfs: [], notes: "", quiz: null, answers: {} };
}
const pdfMeta = (a) => ({ id: a.id, name: a.name, size: a.size, pages: a.pages, words: a.words, text: a.text });

// ---------- tabs ----------
function showView(name) {
  $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.view === name));
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${name}`));
  if (name === "library") renderLibrary();
  if (name === "flashcards") renderFlashcards();
  window.scrollTo({ top: 0 });
}
$$(".tab").forEach((t) => t.addEventListener("click", () => showView(t.dataset.view)));

// ---------- settings ----------
const dlg = $("#settingsDialog");
function openSettings() {
  $("#apiKey").value = localStorage.getItem(LS.key) || "";
  $("#model").value = localStorage.getItem(LS.model) || "claude-opus-5-5";
  dlg.showModal();
}
$("#settingsBtn").addEventListener("click", openSettings);
dlg.addEventListener("close", () => {
  if (dlg.returnValue !== "save") return;
  const key = $("#apiKey").value.trim();
  if (key) localStorage.setItem(LS.key, key); else localStorage.removeItem(LS.key);
  localStorage.setItem(LS.model, $("#model").value);
});
$("#forgetKeyBtn").addEventListener("click", () => {
  localStorage.removeItem(LS.key);
  $("#apiKey").value = "";
});

function credentials() {
  const apiKey = localStorage.getItem(LS.key);
  if (!apiKey) { openSettings(); return null; }
  return { apiKey, model: localStorage.getItem(LS.model) || "claude-opus-5-5" };
}

// ---------- input ----------
const sourceEl = $("#source");
const typedWords = () => (sourceEl.value.trim() ? sourceEl.value.trim().split(/\s+/).length : 0);
function updateCount() {
  const words = typedWords() + attachments.reduce((n, a) => n + a.words, 0);
  const pages = attachments.reduce((n, a) => n + a.pages, 0);
  $("#charCount").textContent = `${words.toLocaleString()} word${words === 1 ? "" : "s"}` +
    (pages ? ` · ${pages} PDF page${pages === 1 ? "" : "s"}` : "");
}
function saveDraft() {
  localStorage.setItem(LS.draft, JSON.stringify({
    title: $("#title").value, focus: $("#focus").value, source: sourceEl.value, pdfs: attachments.map(pdfMeta),
  }));
}
sourceEl.addEventListener("input", () => { updateCount(); saveDraft(); });
["#title", "#focus"].forEach((s) => $(s).addEventListener("input", saveDraft));

const fmtSize = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

function renderPdfList() {
  $("#pdfList").innerHTML = attachments.map((a) => {
    const scanned = a.pages && a.words / a.pages < 5;
    const meta = a.missing
      ? `<span class="pmeta warn">The file is no longer stored in this browser, so only its extracted text will be used. Upload it again to include diagrams.</span>`
      : `<span class="pmeta">${a.pages} page${a.pages === 1 ? "" : "s"} · ${fmtSize(a.size)} · ${
          scanned ? "little text found (scanned or image slides), Claude will read the pages as images"
                  : `${a.words.toLocaleString()} words, Claude also sees diagrams and images`}</span>`;
    return `<li class="pdf-item"><span class="icon" aria-hidden="true">📕</span>
      <div class="grow"><div class="pname">${escapeHtml(a.name)}</div>${meta}</div>
      <button type="button" class="secondary small" data-remove-pdf="${a.id}" aria-label="Remove ${escapeHtml(a.name)}">Remove</button></li>`;
  }).join("");
  $$("[data-remove-pdf]").forEach((b) => b.addEventListener("click", () => {
    attachments = attachments.filter((a) => a.id !== b.dataset.removePdf);
    if (!pdfInLibrary(b.dataset.removePdf)) deletePdfData(b.dataset.removePdf);
    renderPdfList();
    updateCount();
    saveDraft();
  }));
}

async function addFiles(files) {
  const status = $("#inputStatus");
  const problems = [];
  const texts = [];
  for (const file of files) {
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    if (!isPdf) {
      const t = await file.text();
      texts.push(files.length > 1 ? `--- ${file.name} ---\n${t}` : t);
      continue;
    }
    const used = attachments.reduce((n, a) => n + a.size, 0);
    if (used + file.size > MAX_PDF_BYTES) {
      problems.push(`${file.name} is too big: PDFs can add up to ${fmtSize(MAX_PDF_BYTES)} in total.`);
      continue;
    }
    try {
      setStatus(status, `Reading ${file.name}…`, "busy");
      const pdf = await readPdf(file, (n, total) => setStatus(status, `Reading ${file.name}: page ${n} of ${total}…`, "busy"));
      if (pdf.pages > MAX_PDF_PAGES) {
        problems.push(`${file.name} has ${pdf.pages} pages; the limit is ${MAX_PDF_PAGES}.`);
        continue;
      }
      await savePdfData(pdf.id, pdf.data);
      attachments.push(pdf);
    } catch (err) {
      console.error(err);
      problems.push(`Couldn't read ${file.name}. Is it a valid, unlocked PDF?`);
    }
  }
  if (texts.length) {
    const joined = texts.join("\n\n");
    sourceEl.value = sourceEl.value.trim() ? `${sourceEl.value}\n\n${joined}` : joined;
  }
  if (!$("#title").value && files[0]) $("#title").value = files[0].name.replace(/\.[^.]+$/, "");
  setStatus(status, problems.join(" "), problems.length ? "error" : "");
  renderPdfList();
  updateCount();
  saveDraft();
}

$("#fileInput").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  await addFiles(files);
});
sourceEl.addEventListener("dragover", (e) => { e.preventDefault(); sourceEl.classList.add("dragover"); });
sourceEl.addEventListener("dragleave", () => sourceEl.classList.remove("dragover"));
sourceEl.addEventListener("drop", (e) => {
  sourceEl.classList.remove("dragover");
  if (!e.dataTransfer?.files?.length) return; // plain dropped text: let the browser insert it
  e.preventDefault();
  addFiles([...e.dataTransfer.files]);
});

// The PDFs to send: the stored file where we still have it, else its text.
async function pdfsForRequest(list) {
  return Promise.all(list.map(async (a) => ({ name: a.name, text: a.text, data: a.data || (await loadPdfData(a.id)) })));
}

function setStatus(el, msg, kind = "") {
  el.textContent = msg;
  el.className = `status ${kind}`;
}

function readInput() {
  const source = sourceEl.value.trim();
  if (!attachments.length && typedWords() < 20) {
    setStatus($("#inputStatus"), "Paste some lecture notes or upload a PDF first.", "error");
    return null;
  }
  // Changed material starts a new study set; the same material keeps adding to the current one.
  const ids = attachments.map((a) => a.id).join();
  if (source !== current.source || ids !== (current.pdfs || []).map((p) => p.id).join()) current = newSession();
  current.source = source;
  current.pdfs = attachments.map(pdfMeta);
  current.title = $("#title").value.trim();
  current.focus = $("#focus").value.trim();
  return current;
}

function setBusy(on) {
  busy = on;
  ["#genNotesBtn", "#genQuizBtn", "#genCardsBtn", "#genBothBtn", "#newQuizBtn", "#moreCardsBtn"].forEach((s) => ($(s).disabled = on));
  if (!on) $("#newQuizBtn").disabled = !current.quiz;
}

// ---------- notes ----------
async function runNotes() {
  const creds = credentials();
  const session = creds && readInput();
  if (!session) return false;
  setBusy(true);
  showView("notes");
  const out = $("#notesOut");
  out.classList.remove("empty");
  out.innerHTML = "";
  setStatus($("#notesStatus"), "Writing your study notes…", "busy");
  setStatus($("#inputStatus"), "");
  enableNotesActions(false);
  let pending = null;
  try {
    const notes = await generateNotes({
      ...creds,
      source: session.source,
      pdfs: await pdfsForRequest(session.pdfs || []),
      focus: session.focus,
      detail: $("#detail").value,
      onText: (snapshot) => {
        pending = snapshot;
        requestAnimationFrame(() => {
          if (pending !== null) { out.innerHTML = renderMarkdown(pending); pending = null; }
        });
      },
    });
    pending = null;
    session.notes = notes;
    if (!session.title) session.title = notes.match(/^#\s+(.+)$/m)?.[1]?.trim() || "Untitled notes";
    $("#title").value = session.title;
    renderNotes();
    setStatus($("#notesStatus"), "");
    saveToLibrary();
    return true;
  } catch (err) {
    pending = null;
    setStatus($("#notesStatus"), friendlyError(err), "error");
    return false;
  } finally {
    setBusy(false);
  }
}

function renderNotes() {
  const out = $("#notesOut");
  $("#notesTitle").textContent = current.title || "Study notes";
  if (!current.notes) {
    out.classList.add("empty");
    out.innerHTML = '<p class="muted">No study notes yet. Paste your lecture notes on the first tab and click <b>Create study notes</b>.</p>';
    enableNotesActions(false);
    return;
  }
  out.classList.remove("empty");
  out.innerHTML = renderMarkdown(current.notes);
  enableNotesActions(true);
}

function enableNotesActions(on) {
  ["#copyNotesBtn", "#downloadNotesBtn", "#printNotesBtn"].forEach((s) => ($(s).disabled = !on));
}

$("#copyNotesBtn").addEventListener("click", async () => {
  await navigator.clipboard.writeText(current.notes);
  setStatus($("#notesStatus"), "Copied to clipboard.");
});
$("#downloadNotesBtn").addEventListener("click", () => {
  const blob = new Blob([current.notes], { type: "text/markdown" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${(current.title || "study-notes").replace(/[^\w\- ]+/g, "").trim() || "study-notes"}.md`;
  a.click();
  URL.revokeObjectURL(a.href);
});
$("#printNotesBtn").addEventListener("click", () => window.print());

// Turn a passage the student selects in their notes into the back of a card;
// they write the question on the front themselves.
let notesSelection = "";
document.addEventListener("selectionchange", () => {
  const sel = document.getSelection();
  const inNotes = sel && !sel.isCollapsed && $("#notesOut").contains(sel.anchorNode) && $("#notesOut").contains(sel.focusNode);
  notesSelection = inNotes ? sel.toString().trim() : "";
  $("#cardFromSelBtn").disabled = !notesSelection;
});
// Keep the selection when the button is pressed.
$("#cardFromSelBtn").addEventListener("mousedown", (e) => e.preventDefault());
$("#cardFromSelBtn").addEventListener("click", () => {
  if (notesSelection) openCardEditor({ back: notesSelection, deck: deckName() });
});

const deckName = () => current.title || $("#title").value.trim() || "General";

// ---------- quiz ----------
function quizOptions() {
  const types = $$(".qtype:checked").map((c) => c.value);
  return { numQuestions: Number($("#numQuestions").value), difficulty: $("#difficulty").value, types: types.length ? types : ["multiple_choice"] };
}

async function runQuiz({ fresh = false } = {}) {
  const creds = credentials();
  const session = creds && (fresh ? current : readInput());
  if (!session || !(session.source || session.pdfs?.length)) return false;
  const avoid = fresh && session.quiz ? session.quiz.questions.map((q) => q.question) : [];
  setBusy(true);
  showView("quiz");
  $("#quizOut").innerHTML = "";
  $("#submitQuizBtn").classList.add("hidden");
  $("#scoreBadge").classList.add("hidden");
  $("#retryQuizBtn").disabled = true;
  setStatus($("#quizStatus"), "Writing your quiz… this can take a minute.", "busy");
  setStatus($("#inputStatus"), "");
  try {
    const quiz = await generateQuiz({
      ...creds, source: session.source, pdfs: await pdfsForRequest(session.pdfs || []), focus: session.focus, avoid, ...quizOptions(),
    });
    session.quiz = quiz;
    session.answers = {};
    if (!session.title) session.title = quiz.title;
    $("#title").value = session.title;
    setStatus($("#quizStatus"), "");
    renderQuiz();
    saveToLibrary();
    return true;
  } catch (err) {
    setStatus($("#quizStatus"), friendlyError(err), "error");
    if (session.quiz) renderQuiz();
    return false;
  } finally {
    setBusy(false);
  }
}

const TYPE_LABEL = { multiple_choice: "Multiple choice", true_false: "True / false", short_answer: "Short answer" };

function renderQuiz() {
  const out = $("#quizOut");
  const quiz = current.quiz;
  $("#quizTitle").textContent = quiz ? quiz.title : "Quiz";
  if (!quiz) {
    out.innerHTML = '<p class="muted">No quiz yet. Paste your lecture notes on the first tab and click <b>Create quiz</b>.</p>';
    $("#submitQuizBtn").classList.add("hidden");
    $("#retryQuizBtn").disabled = true;
    $("#newQuizBtn").disabled = true;
    $("#scoreBadge").classList.add("hidden");
    return;
  }
  out.innerHTML = quiz.questions.map((q, i) => questionHtml(q, i)).join("");
  quiz.questions.forEach((q, i) => {
    const el = out.querySelector(`[data-q="${i}"]`);
    el.querySelector(".checkBtn").addEventListener("click", () => checkQuestion(i));
    el.querySelectorAll("input[type=radio]").forEach((r) =>
      r.addEventListener("change", () => { current.answers[i] = { ...(current.answers[i] || {}), choice: Number(r.value) }; })
    );
    const ta = el.querySelector("textarea");
    if (ta) ta.addEventListener("input", () => { current.answers[i] = { ...(current.answers[i] || {}), text: ta.value }; });
    const a = current.answers[i];
    if (a?.choice !== undefined) {
      const r = el.querySelector(`input[value="${a.choice}"]`);
      if (r) r.checked = true;
    }
    if (ta && a?.text) ta.value = a.text;
    if (a?.checked) showFeedback(i);
  });
  $("#submitQuizBtn").classList.remove("hidden");
  $("#retryQuizBtn").disabled = false;
  $("#newQuizBtn").disabled = busy;
  updateScore();
}

function questionHtml(q, i) {
  const meta = [TYPE_LABEL[q.type], q.difficulty, q.topic].filter(Boolean).map(escapeHtml).join(" · ");
  let body;
  if (q.type === "short_answer") {
    body = `<textarea placeholder="Write your answer…" aria-label="Your answer"></textarea>`;
  } else {
    body = q.options.map((opt, k) => `
      <label class="opt" data-opt="${k}">
        <input type="radio" name="q${i}" value="${k}" />
        <span>${escapeHtml(opt)}</span>
      </label>`).join("");
  }
  const btn = q.type === "short_answer" ? "Show answer" : "Check";
  return `
    <div class="question" data-q="${i}">
      <div class="qhead"><span class="qnum">${i + 1}.</span><p class="qtext">${escapeHtml(q.question)}</p></div>
      <div class="meta">${meta}</div>
      ${body}
      <div class="qactions"><button class="secondary small checkBtn">${btn}</button></div>
      <div class="feedbackSlot"></div>
    </div>`;
}

function checkQuestion(i) {
  const q = current.quiz.questions[i];
  const a = (current.answers[i] = current.answers[i] || {});
  if (q.type !== "short_answer" && a.choice === undefined) return;
  a.checked = true;
  if (q.type !== "short_answer") a.correct = a.choice === q.correct_index;
  showFeedback(i);
  updateScore();
  saveToLibrary();
}

function showFeedback(i) {
  const q = current.quiz.questions[i];
  const a = current.answers[i];
  const el = $(`#quizOut [data-q="${i}"]`);
  el.classList.add("locked");
  el.querySelectorAll("input[type=radio]").forEach((r) => (r.disabled = true));
  el.querySelector(".checkBtn").classList.add("hidden");

  let verdict = "";
  if (q.type === "short_answer") {
    const marked = a.correct === true ? '<span class="verdict good">✓ You marked this correct</span>'
      : a.correct === false ? '<span class="verdict bad">✗ You marked this incorrect</span>' : "";
    verdict = marked || "<b>Compare your answer with this one:</b>";
  } else {
    el.querySelectorAll(".opt").forEach((o) => {
      const k = Number(o.dataset.opt);
      if (k === q.correct_index) o.classList.add("correct");
      else if (k === a.choice) o.classList.add("wrong");
    });
    verdict = a.correct
      ? '<span class="verdict good">✓ Correct</span>'
      : `<span class="verdict bad">✗ Not quite.</span> The answer is <b>${escapeHtml(q.options[q.correct_index])}</b>.`;
  }

  const selfmark = q.type === "short_answer" && a.correct === undefined
    ? `<div class="selfmark"><button class="secondary small" data-mark="1">✓ I got it</button><button class="secondary small" data-mark="0">✗ I missed it</button></div>`
    : "";

  const slot = el.querySelector(".feedbackSlot");
  slot.innerHTML = `
    <div class="feedback">
      <div>${verdict}</div>
      ${q.type === "short_answer" ? `<p><b>Model answer:</b> ${escapeHtml(q.model_answer)}</p>` : ""}
      <p>${escapeHtml(q.explanation)}</p>
      ${q.source_quote ? `<div class="source">From your notes: “${escapeHtml(q.source_quote)}”</div>` : ""}
      ${selfmark}
      <div class="makecard"><button class="secondary small" data-makecard>＋ Flashcard</button></div>
    </div>`;
  slot.querySelector("[data-makecard]").addEventListener("click", () => {
    const answer = q.type === "short_answer" ? q.model_answer : q.options[q.correct_index];
    openCardEditor({ front: q.question, back: answer, deck: deckName() });
  });
  slot.querySelectorAll("[data-mark]").forEach((b) =>
    b.addEventListener("click", () => {
      a.correct = b.dataset.mark === "1";
      showFeedback(i);
      updateScore();
      saveToLibrary();
    })
  );
}

function updateScore() {
  const qs = current.quiz?.questions || [];
  const marked = qs.map((_, i) => current.answers[i]).filter((a) => a?.checked && a.correct !== undefined);
  const right = marked.filter((a) => a.correct).length;
  const badge = $("#scoreBadge");
  if (!marked.length) { badge.classList.add("hidden"); return; }
  badge.classList.remove("hidden");
  badge.textContent = `Score: ${right} / ${marked.length}${marked.length < qs.length ? ` (of ${qs.length})` : ""}`;
}

$("#submitQuizBtn").addEventListener("click", () => {
  current.quiz.questions.forEach((q, i) => {
    const a = current.answers[i];
    if (a?.checked) return;
    if (q.type === "short_answer" || a?.choice !== undefined) checkQuestion(i);
  });
  const unanswered = current.quiz.questions.filter((q, i) => !current.answers[i]?.checked).length;
  setStatus($("#quizStatus"), unanswered ? `${unanswered} question${unanswered > 1 ? "s" : ""} still unanswered.` : "");
});
$("#retryQuizBtn").addEventListener("click", () => {
  current.answers = {};
  setStatus($("#quizStatus"), "");
  renderQuiz();
  saveToLibrary();
});
$("#newQuizBtn").addEventListener("click", () => runQuiz({ fresh: true }));

// ---------- flashcards ----------
// The study set a deck was made from: the current one or one in the library.
function sessionForDeck(deck) {
  if (current.deck === deck && (current.source || current.pdfs?.length)) return current;
  return loadLibrary().find((e) => e.deck === deck && (e.source || e.pdfs?.length)) || null;
}

async function runCards({ deck: moreFor } = {}) {
  const creds = credentials();
  if (!creds) return false;
  let session;
  if (moreFor) {
    const found = sessionForDeck(moreFor);
    if (!found) return false;
    if (found !== current) openEntry(found.id, { stay: true });
    session = current;
  } else {
    session = readInput();
  }
  if (!session) return false;
  const deck = session.deck || deckName();
  setBusy(true);
  showView("flashcards");
  const status = $("#cardsStatus");
  setStatus(status, "Making flashcards from your notes… this can take a minute.", "busy");
  setStatus($("#inputStatus"), "");
  try {
    const cards = await generateFlashcards({
      ...creds,
      source: session.source,
      pdfs: await pdfsForRequest(session.pdfs || []),
      focus: session.focus,
      numCards: Number($("#numCards").value),
      avoid: deckFronts(deck).slice(-150),
    });
    const added = addCards(cards, deck);
    session.deck = deck;
    session.cards = (session.cards || 0) + added;
    if (!session.title) { session.title = deck; $("#title").value = deck; }
    saveToLibrary();
    showDeck(deck);
    setStatus(status, `Added ${added} flashcard${added === 1 ? "" : "s"} to “${deck}”. Click “Study due cards” to start.`);
    return true;
  } catch (err) {
    setStatus(status, friendlyError(err), "error");
    return false;
  } finally {
    setBusy(false);
    renderFlashcards();
  }
}

// ---------- generate buttons ----------
$("#genNotesBtn").addEventListener("click", () => !busy && runNotes());
$("#genQuizBtn").addEventListener("click", () => !busy && runQuiz());
$("#genCardsBtn").addEventListener("click", () => !busy && runCards());
$("#genBothBtn").addEventListener("click", async () => {
  if (busy) return;
  if ((await runNotes()) && (await runQuiz())) await runCards();
});

// ---------- library ----------
function pdfInLibrary(id) {
  return loadLibrary().some((e) => (e.pdfs || []).some((p) => p.id === id));
}
// Delete stored PDF files that nothing (library or input tab) uses any more.
function cleanupPdfs(ids) {
  for (const id of ids) {
    if (!pdfInLibrary(id) && !attachments.some((a) => a.id === id)) deletePdfData(id);
  }
}
function loadLibrary() {
  try { return JSON.parse(localStorage.getItem(LS.library)) || []; } catch { return []; }
}
function saveToLibrary() {
  const lib = loadLibrary().filter((e) => e.id !== current.id);
  lib.unshift({ ...current, updated: Date.now() });
  try {
    localStorage.setItem(LS.library, JSON.stringify(lib.slice(0, 50)));
  } catch {
    // Storage full: drop the oldest entries until it fits.
    for (let n = lib.length - 1; n > 0; n--) {
      try { localStorage.setItem(LS.library, JSON.stringify(lib.slice(0, n))); break; } catch { /* keep trimming */ }
    }
  }
}
function renderLibrary() {
  const lib = loadLibrary();
  const ul = $("#libraryList");
  if (!lib.length) { ul.innerHTML = '<li class="muted">Nothing saved yet.</li>'; return; }
  ul.innerHTML = lib.map((e) => {
    const parts = [e.notes ? "study notes" : "", e.quiz ? `${e.quiz.questions.length}-question quiz` : "",
      e.cards ? `${e.cards} flashcards` : ""].filter(Boolean).join(" + ") +
      ((e.pdfs || []).length ? ` · from ${e.pdfs.map((p) => p.name).join(", ")}` : "");
    return `<li>
      <div><div class="ltitle">${escapeHtml(e.title || "Untitled")}</div>
      <div class="lmeta">${escapeHtml(parts || "notes only")} · ${new Date(e.updated || e.created).toLocaleString()}</div></div>
      <div class="row gap">
        <button class="secondary small" data-open="${e.id}">Open</button>
        <button class="danger small" data-del="${e.id}">Delete</button>
      </div></li>`;
  }).join("");
  ul.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", () => openEntry(b.dataset.open)));
  ul.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => {
    const lib = loadLibrary();
    const gone = lib.find((e) => e.id === b.dataset.del);
    localStorage.setItem(LS.library, JSON.stringify(lib.filter((e) => e.id !== b.dataset.del)));
    cleanupPdfs((gone?.pdfs || []).map((p) => p.id));
    renderLibrary();
  }));
}
function openEntry(id, { stay = false } = {}) {
  const e = loadLibrary().find((x) => x.id === id);
  if (!e) return;
  current = { ...newSession(), ...e, answers: e.answers || {} };
  $("#title").value = current.title;
  $("#focus").value = current.focus || "";
  sourceEl.value = current.source;
  restoreAttachments(current.pdfs || []);
  saveDraft();
  renderNotes();
  renderQuiz();
  if (!stay) showView(current.notes ? "notes" : current.quiz ? "quiz" : "flashcards");
}
$("#clearLibraryBtn").addEventListener("click", () => {
  if (confirm("Delete everything in your library? This can't be undone.")) {
    const ids = loadLibrary().flatMap((e) => (e.pdfs || []).map((p) => p.id));
    localStorage.removeItem(LS.library);
    cleanupPdfs(ids);
    renderLibrary();
  }
});

// Put saved PDFs back on the input tab and flag any whose file is gone.
function restoreAttachments(list) {
  attachments = list.map((p) => ({ ...p }));
  renderPdfList();
  updateCount();
  attachments.forEach(async (a) => {
    if (await loadPdfData(a.id)) return;
    a.missing = true;
    renderPdfList();
  });
}

initFlashcards({
  defaultDeck: deckName,
  canMakeMore: (deck) => !!sessionForDeck(deck),
  onMakeMore: (deck) => !busy && runCards({ deck }),
});

// ---------- restore draft ----------
try {
  const d = JSON.parse(localStorage.getItem(LS.draft));
  if (d) {
    $("#title").value = d.title || "";
    $("#focus").value = d.focus || "";
    sourceEl.value = d.source || "";
    restoreAttachments(d.pdfs || []);
  }
} catch { /* ignore */ }
updateCount();
