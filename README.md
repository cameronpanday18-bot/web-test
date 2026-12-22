# StudyForge

Paste your university lecture notes, or upload the lecture slides as a PDF, and get back:

- **Study notes**: well-structured notes on the topic, with an overview, key concepts, a key-terms table, worked examples, common mistakes, a summary and exam-style questions. Choose concise, comprehensive or exhaustive. You can copy them, download them as Markdown or print them to PDF.
- **Quizzes**: multiple choice, true/false and short-answer questions with instant marking, explanations and a quote from your notes for each answer. Retry a quiz, or ask for new questions you haven't seen.
- **Flashcards**: Claude makes a deck of flashcards from your own notes and PDFs, each with the passage it came from. Study them with spaced repetition: cards you know come back less often, and cards you miss come back sooner. You can make more cards from the same notes, edit any card into your own words, write your own, turn a quiz question or a passage of your study notes into a card, and export a deck as CSV for Anki or Quizlet.
- **PDF upload**: upload slides or handouts (up to 20 MB and 500 pages in total). Claude reads the PDF itself, so it sees diagrams, equations and scanned pages as well as the text. Uploaded files stay in your browser (IndexedDB) until you remove them.
- **A library**: everything you make is saved in your browser, so you can come back to it.

The site is plain HTML, CSS and JavaScript, with no build step, so it runs on GitHub Pages as it is.

## How it uses AI

Notes and quizzes are written by Claude through the Anthropic API, called straight from your browser with **your own API key**. Enter the key under **⚙ Settings**. It is stored only in your browser's localStorage and is sent only to `api.anthropic.com`. Get a key at <https://console.anthropic.com/settings/keys>. You pay Anthropic directly for what you use. Notes on one lecture typically cost a few cents.

You can pick the model in Settings: Claude Opus 5.5 (default, best quality), Sonnet 5.5 or Haiku 5.5 (cheaper and faster).

## Publish on GitHub Pages

1. In the repository, open **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to *Deploy from a branch*, pick the `main` branch and the `/ (root)` folder, then **Save**.
3. After a minute the site is live at `https://<your-username>.github.io/<repo-name>/`.

## Run it locally

Any static file server works, for example:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>. (Opening `index.html` directly from disk won't work, because browsers block JavaScript modules on `file://` pages.)

## Files

| File | What it does |
|---|---|
| `index.html` | Page layout: input, study notes, quiz, library, settings |
| `styles.css` | Styling, with light/dark mode and print styles |
| `js/app.js` | The interface: tabs, generating, quiz marking, library |
| `js/ai.js` | The prompts and Claude API calls |
| `js/flashcards.js` | Flashcard decks: studying, spaced repetition, editing, CSV export |
| `js/pdf.js` | Reads PDFs (text extraction with pdf.js) and stores them in the browser |
| `js/markdown.js` | A small Markdown renderer that escapes all HTML |
