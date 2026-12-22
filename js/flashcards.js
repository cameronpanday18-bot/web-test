// Flashcards made by Claude from the student's own notes (or written and
// edited by the student), stored in this browser and studied with simple
// spaced repetition.
import { escapeHtml } from "./markdown.js";

const $ = (sel) => document.querySelector(sel);
const KEY = "sf.cards";
const DAY = 24 * 60 * 60 * 1000;
// Leitner boxes: a card you know moves up a box and waits longer.
// Box 0 (new or forgotten, once relearned) waits a day.
const INTERVAL_DAYS = [1, 2, 4, 8, 16, 32];
const ALL = "__all__";

let getDefaultDeck = () => "General";
let session = null; // { queue: [cardId], done: 0, known: 0, total: 0, flipped: false }

// ---------- storage ----------
export function loadCards() {
  try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; }
}
function saveCards(cards) {
  localStorage.setItem(KEY, JSON.stringify(cards));
}
const decksOf = (cards) => [...new Set(cards.map((c) => c.deck))].sort((a, b) => a.localeCompare(b));
const isDue = (c, now = Date.now()) => (c.due || 0) <= now;

function selectedDeck() {
  return $("#deckFilter").value || ALL;
}
function cardsInDeck(cards = loadCards()) {
  const d = selectedDeck();
  return d === ALL ? cards : cards.filter((c) => c.deck === d);
}

// Add Claude-made cards to a deck. Returns how many were added.
export function addCards(newCards, deck) {
  const cards = loadCards();
  const seen = new Set(cards.filter((c) => c.deck === deck).map((c) => c.front.trim().toLowerCase()));
  let added = 0;
  for (const c of newCards) {
    const key = c.front.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cards.push({ id: crypto.randomUUID(), front: c.front.trim(), back: c.back.trim(), source: c.source_quote || "", deck, box: 0, due: 0, created: Date.now() });
    added++;
  }
  saveCards(cards);
  return added;
}

export function deckFronts(deck) {
  return loadCards().filter((c) => c.deck === deck).map((c) => c.front);
}

export function showDeck(deck) {
  session = null;
  renderFlashcards();
  const filter = $("#deckFilter");
  if ([...filter.options].some((o) => o.value === deck)) filter.value = deck;
  renderFlashcards();
}

// ---------- editor ----------
const editor = () => $("#cardDialog");

export function openCardEditor({ front = "", back = "", deck, id } = {}) {
  const dlg = editor();
  const cards = loadCards();
  const existing = id ? cards.find((c) => c.id === id) : null;
  $("#cardDialogTitle").textContent = existing ? "Edit flashcard" : "New flashcard";
  $("#cardId").value = existing?.id || "";
  $("#cardFront").value = existing?.front ?? front;
  $("#cardBack").value = existing?.back ?? back;
  const sel = selectedDeck();
  $("#cardDeck").value = existing?.deck ?? deck ?? (sel !== ALL ? sel : getDefaultDeck());
  $("#deckOptions").innerHTML = decksOf(cards).map((d) => `<option value="${escapeHtml(d)}"></option>`).join("");
  $("#saveAnotherBtn").classList.toggle("hidden", !!existing);
  $("#cardError").textContent = "";
  dlg.showModal();
  // Put the cursor where the student still has to write.
  ($("#cardFront").value ? $("#cardBack") : $("#cardFront")).focus();
}

function saveFromEditor() {
  const front = $("#cardFront").value.trim();
  const back = $("#cardBack").value.trim();
  const deck = $("#cardDeck").value.trim() || "General";
  if (!front || !back) {
    $("#cardError").textContent = "Write something on both sides of the card.";
    return false;
  }
  const cards = loadCards();
  const id = $("#cardId").value;
  const existing = id && cards.find((c) => c.id === id);
  if (existing) Object.assign(existing, { front, back, deck, updated: Date.now() });
  else cards.push({ id: crypto.randomUUID(), front, back, deck, box: 0, due: 0, created: Date.now() });
  saveCards(cards);
  renderFlashcards();
  return true;
}

// ---------- study ----------
function startStudy(onlyDue) {
  const now = Date.now();
  const pool = cardsInDeck().filter((c) => !onlyDue || isDue(c, now));
  if (!pool.length) return;
  const queue = pool.map((c) => c.id);
  for (let i = queue.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [queue[i], queue[j]] = [queue[j], queue[i]];
  }
  session = { queue, done: 0, known: 0, total: queue.length, flipped: false, seen: new Set() };
  renderStudy();
}

function renderStudy() {
  const box = $("#studyArea");
  $("#studyStart").classList.toggle("hidden", !!session);
  box.classList.toggle("hidden", !session);
  if (!session) return;
  if (!session.queue.length) {
    box.innerHTML = `
      <div class="study-done">
        <h2>Session done 🎉</h2>
        <p>You knew <b>${session.known}</b> of <b>${session.total}</b> card${session.total === 1 ? "" : "s"} first time.</p>
        <button class="primary" id="studyCloseBtn">Back to my cards</button>
      </div>`;
    $("#studyCloseBtn").addEventListener("click", () => { session = null; renderFlashcards(); });
    return;
  }
  const card = loadCards().find((c) => c.id === session.queue[0]);
  if (!card) { session.queue.shift(); renderStudy(); return; }
  box.innerHTML = `
    <div class="row between small muted">
      <span>${escapeHtml(card.deck)}</span>
      <span>Card ${Math.min(session.done + 1, session.total)} of ${session.total}${session.seen.has(card.id) ? " · again" : ""}</span>
    </div>
    <button class="flashcard ${session.flipped ? "flipped" : ""}" id="flipCard" aria-live="polite">
      <span class="side-label">${session.flipped ? "Answer" : "Question"}</span>
      <span class="card-text">${escapeHtml(session.flipped ? card.back : card.front)}</span>
      ${session.flipped
        ? (card.source ? `<span class="hint">From your notes: “${escapeHtml(card.source)}”</span>` : "")
        : '<span class="hint">Click or press space to flip</span>'}
    </button>
    <div class="row gap study-actions">
      ${session.flipped
        ? `<button class="danger" id="againBtn">✗ Didn't know <kbd>1</kbd></button>
           <button class="primary alt" id="knewBtn">✓ Knew it <kbd>2</kbd></button>`
        : `<button class="secondary" id="showBtn">Show answer</button>`}
      <button class="ghost small" id="endStudyBtn">End session</button>
    </div>`;
  $("#flipCard").addEventListener("click", flip);
  $("#showBtn")?.addEventListener("click", flip);
  $("#againBtn")?.addEventListener("click", () => grade(false));
  $("#knewBtn")?.addEventListener("click", () => grade(true));
  $("#endStudyBtn").addEventListener("click", () => { session = null; renderFlashcards(); });
}

function flip() {
  session.flipped = !session.flipped;
  renderStudy();
  $("#flipCard")?.focus();
}

function grade(knew) {
  const id = session.queue.shift();
  const cards = loadCards();
  const card = cards.find((c) => c.id === id);
  const firstTime = !session.seen.has(id);
  session.seen.add(id);
  if (card) {
    card.reviewed = Date.now();
    if (knew) {
      if (firstTime) card.box = Math.min((card.box || 0) + 1, INTERVAL_DAYS.length - 1);
      card.due = Date.now() + INTERVAL_DAYS[card.box] * DAY;
    } else {
      card.box = 0;
      card.due = 0;
    }
    saveCards(cards);
  }
  if (knew) {
    session.done++;
    if (firstTime) session.known++;
  } else {
    // See it again later in this session.
    session.queue.splice(Math.min(3, session.queue.length), 0, id);
  }
  session.flipped = false;
  renderStudy();
  renderList();
}

document.addEventListener("keydown", (e) => {
  if (!session || !session.queue.length || editor().open) return;
  if (!$("#view-flashcards").classList.contains("active")) return;
  if (e.target.matches("input, textarea, select")) return;
  if (e.key === " " || e.key === "Enter") { e.preventDefault(); flip(); }
  else if (session.flipped && e.key === "1") grade(false);
  else if (session.flipped && e.key === "2") grade(true);
});

// ---------- list ----------
function dueLabel(c) {
  if (!c.reviewed) return "new";
  if (isDue(c)) return "due now";
  const days = Math.ceil((c.due - Date.now()) / DAY);
  return `due in ${days} day${days === 1 ? "" : "s"}`;
}

function renderList() {
  const q = $("#cardSearch").value.trim().toLowerCase();
  const cards = cardsInDeck().filter((c) => !q || `${c.front} ${c.back}`.toLowerCase().includes(q));
  const ul = $("#cardList");
  if (!loadCards().length) {
    ul.innerHTML = `<li class="muted empty-cards">No flashcards yet. Add your notes or PDFs on the first tab and click
      <b>Create flashcards</b>, and Claude will make a deck from them. You can also write your own with <b>＋ New card</b>.</li>`;
    return;
  }
  if (!cards.length) { ul.innerHTML = '<li class="muted">No cards match.</li>'; return; }
  ul.innerHTML = cards.map((c) => `
    <li class="card-row">
      <div class="card-sides">
        <div class="cfront">${escapeHtml(c.front)}</div>
        <div class="cback">${escapeHtml(c.back)}</div>
        <div class="cmeta">${escapeHtml(c.deck)} · ${dueLabel(c)}</div>
      </div>
      <div class="row gap">
        <button class="secondary small" data-edit-card="${c.id}">Edit</button>
        <button class="danger small" data-del-card="${c.id}">Delete</button>
      </div>
    </li>`).join("");
  ul.querySelectorAll("[data-edit-card]").forEach((b) => b.addEventListener("click", () => openCardEditor({ id: b.dataset.editCard })));
  ul.querySelectorAll("[data-del-card]").forEach((b) => b.addEventListener("click", () => {
    if (!confirm("Delete this flashcard?")) return;
    saveCards(loadCards().filter((c) => c.id !== b.dataset.delCard));
    renderFlashcards();
  }));
}

export function renderFlashcards() {
  const all = loadCards();
  const filter = $("#deckFilter");
  const prev = filter.value || ALL;
  const decks = decksOf(all);
  filter.innerHTML = `<option value="${ALL}">All decks</option>` +
    decks.map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join("");
  filter.value = decks.includes(prev) ? prev : ALL;

  const cards = cardsInDeck(all);
  const due = cards.filter((c) => isDue(c)).length;
  $("#cardStats").textContent = cards.length
    ? `${cards.length} card${cards.length === 1 ? "" : "s"} · ${due} to study now`
    : "";
  $("#studyDueBtn").textContent = `Study due cards (${due})`;
  $("#studyDueBtn").disabled = !due;
  $("#studyAllBtn").disabled = !cards.length;
  $("#exportCardsBtn").disabled = !cards.length;
  $("#moreCardsBtn").classList.toggle("hidden", !canMore(selectedDeck()));
  renderStudy();
  renderList();
}

// ---------- export ----------
function exportCsv() {
  const cell = (s) => `"${String(s).replace(/"/g, '""')}"`;
  const rows = cardsInDeck().map((c) => [c.front, c.back, c.deck].map(cell).join(","));
  const blob = new Blob([["Front,Back,Deck", ...rows].join("\n")], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  const d = selectedDeck();
  a.download = `${d === ALL ? "flashcards" : d.replace(/[^\w\- ]+/g, "").trim() || "flashcards"}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------- setup ----------
let canMore = () => false;
export function initFlashcards({ defaultDeck, canMakeMore, onMakeMore }) {
  getDefaultDeck = defaultDeck;
  canMore = canMakeMore;
  $("#moreCardsBtn").addEventListener("click", () => onMakeMore(selectedDeck()));
  $("#newCardBtn").addEventListener("click", () => openCardEditor());
  $("#studyDueBtn").addEventListener("click", () => startStudy(true));
  $("#studyAllBtn").addEventListener("click", () => startStudy(false));
  $("#exportCardsBtn").addEventListener("click", exportCsv);
  $("#deckFilter").addEventListener("change", () => { session = null; renderFlashcards(); });
  $("#cardSearch").addEventListener("input", renderList);
  $("#saveCardBtn").addEventListener("click", (e) => {
    e.preventDefault();
    if (saveFromEditor()) editor().close();
  });
  $("#saveAnotherBtn").addEventListener("click", (e) => {
    e.preventDefault();
    if (!saveFromEditor()) return;
    $("#cardFront").value = "";
    $("#cardBack").value = "";
    $("#cardError").textContent = "Saved. Write the next one.";
    $("#cardFront").focus();
  });
  renderFlashcards();
}
