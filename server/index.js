require("dotenv").config();
const fs = require("fs");
const path = require("path");
const express = require("express");
const cors = require("cors");

const PORT = process.env.PORT || 3000;

// --- AI provider -------------------------------------------------------
// Groq (console.groq.com) is free — no credit card, generous rate limits on
// open models like Llama 3.3 — so it's the default/preferred provider here.
// If GROQ_API_KEY isn't set but the old GROK_API_KEY (xAI, paid) is, that
// still works as a fallback. Both speak the same OpenAI-style chat API.
const GROQ_API_KEY = process.env.GROQ_API_KEY || "";
const GROQ_MODEL = process.env.GROQ_MODEL || "llama-3.3-70b-versatile";
const GROK_API_KEY = process.env.GROK_API_KEY || "";
const GROK_MODEL = process.env.GROK_MODEL || "grok-4";
const AI_PROVIDER = GROQ_API_KEY ? "groq" : (GROK_API_KEY ? "xai" : "");
const AI_ENDPOINT = AI_PROVIDER === "groq"
  ? "https://api.groq.com/openai/v1/chat/completions"
  : "https://api.x.ai/v1/chat/completions";
const AI_KEY = AI_PROVIDER === "groq" ? GROQ_API_KEY : GROK_API_KEY;
const AI_MODEL = AI_PROVIDER === "groq" ? GROQ_MODEL : GROK_MODEL;
// No login/password anymore — the app opens straight in for anyone with the
// URL. That was an explicit choice (one shared password added friction with
// no real security benefit for a small-team tool). If you ever want it
// locked back down, the old JWT+APP_PASSWORD gate can be restored.

// --- Tiny shared JSON datastore (tasks + polls) ---------------------------
// Everyone who logs in with the same APP_PASSWORD shares this data, so a
// task board or poll made by one teammate is visible to everyone else.
// NOTE: on Render's free tier this file lives on local disk only — it can
// be reset if the service is redeployed. Fine for a small team board; if
// you need it to never reset, ask to move this to a real database later.
const DATA_DIR = path.join(__dirname, "data");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
function dataFile(name) {
  return path.join(DATA_DIR, name + ".json");
}
function loadData(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(dataFile(name), "utf8"));
  } catch (e) {
    return fallback;
  }
}
function saveData(name, value) {
  fs.writeFileSync(dataFile(name), JSON.stringify(value, null, 2));
}
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
let tasks = loadData("tasks", []);
let polls = loadData("polls", []);
let checklists = loadData("checklists", []);
let kudos = loadData("kudos", []);
let standups = loadData("standups", []);
let wiki = loadData("wiki", []);
let whiteboards = loadData("whiteboards", []);
let calendarNotes = loadData("calendar_notes", {}); // { "YYYY-MM-DD": [{id,text,createdAt}] }
let board = loadData("board", []);
let boardSeq = loadData("board_seq", { n: 0 });
function nextIssueKey() {
  boardSeq.n += 1;
  saveData("board_seq", boardSeq);
  return "CV-" + boardSeq.n;
}

const app = express();
app.use(cors());
app.use(express.json({ limit: "2mb" }));

app.get("/api/health", (req, res) => {
  res.json({ ok: true, grokConfigured: !!AI_KEY, aiProvider: AI_PROVIDER || null });
});

// Proxies a chat request to whichever AI provider is configured (Groq — free —
// preferred; xAI/Grok as a fallback if that's the only key set). The browser
// never sees the API key.
app.post("/api/grok", async (req, res) => {
  if (!AI_KEY) return res.status(400).json({ error: "No AI key set on the server yet. Add a free GROQ_API_KEY (console.groq.com) to .env and restart to use AI features." });
  try {
    const { messages, max_tokens } = req.body || {};
    if (!Array.isArray(messages) || !messages.length) return res.status(400).json({ error: "No messages given." });
    const r = await fetch(AI_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: "Bearer " + AI_KEY },
      body: JSON.stringify({ model: AI_MODEL, messages, max_tokens: max_tokens || 700 }),
    });
    const text = await r.text();
    if (!r.ok) return res.status(502).json({ error: (AI_PROVIDER === "groq" ? "Groq" : "Grok") + " answered " + r.status + ": " + text.slice(0, 300) });
    const j = JSON.parse(text);
    const content = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    res.json({ content: content || "" });
  } catch (e) {
    res.status(500).json({ error: "Couldn't reach the AI provider: " + e.message });
  }
});

// --- Tasks (shared Kanban board) ------------------------------------------
app.get("/api/tasks", (req, res) => {
  res.json({ tasks });
});
app.post("/api/tasks", (req, res) => {
  const { title, kind, dueDate } = req.body || {};
  if (!title || !title.trim()) return res.status(400).json({ error: "Task needs a title." });
  const task = {
    id: uid(),
    title: title.trim(),
    status: "todo",
    kind: kind === "request" ? "request" : "task",
    dueDate: typeof dueDate === "string" && dueDate ? dueDate : null,
    createdAt: Date.now(),
  };
  tasks.unshift(task);
  saveData("tasks", tasks);
  res.json({ task });
});
app.patch("/api/tasks/:id", (req, res) => {
  const t = tasks.find((x) => x.id === req.params.id);
  if (!t) return res.status(404).json({ error: "No such task." });
  const { status, title, dueDate } = req.body || {};
  if (status && ["todo", "doing", "done"].includes(status)) t.status = status;
  if (typeof title === "string" && title.trim()) t.title = title.trim();
  if (typeof dueDate === "string") t.dueDate = dueDate || null;
  saveData("tasks", tasks);
  res.json({ task: t });
});
app.delete("/api/tasks/:id", (req, res) => {
  tasks = tasks.filter((x) => x.id !== req.params.id);
  saveData("tasks", tasks);
  res.json({ ok: true });
});

// --- Polls (shared quick votes) --------------------------------------------
app.get("/api/polls", (req, res) => {
  res.json({ polls });
});
app.post("/api/polls", (req, res) => {
  const { question, options } = req.body || {};
  const opts = Array.isArray(options) ? options.map((o) => String(o).trim()).filter(Boolean) : [];
  if (!question || !question.trim() || opts.length < 2) {
    return res.status(400).json({ error: "A poll needs a question and at least 2 options." });
  }
  const poll = {
    id: uid(),
    question: question.trim(),
    options: opts.map((text) => ({ text, votes: 0 })),
    voterIds: [],
    closed: false,
    createdAt: Date.now(),
  };
  polls.unshift(poll);
  saveData("polls", polls);
  res.json({ poll });
});
app.post("/api/polls/:id/vote", (req, res) => {
  const poll = polls.find((p) => p.id === req.params.id);
  if (!poll) return res.status(404).json({ error: "No such poll." });
  if (poll.closed) return res.status(400).json({ error: "This poll is closed." });
  const { optionIndex, voterId } = req.body || {};
  const vid = voterId || req.ip || "anon";
  if (poll.voterIds.includes(vid)) return res.status(400).json({ error: "You've already voted on this poll." });
  if (!poll.options[optionIndex]) return res.status(400).json({ error: "No such option." });
  poll.options[optionIndex].votes += 1;
  poll.voterIds.push(vid);
  saveData("polls", polls);
  res.json({ poll });
});
app.post("/api/polls/:id/close", (req, res) => {
  const poll = polls.find((p) => p.id === req.params.id);
  if (!poll) return res.status(404).json({ error: "No such poll." });
  poll.closed = true;
  saveData("polls", polls);
  res.json({ poll });
});
app.delete("/api/polls/:id", (req, res) => {
  polls = polls.filter((p) => p.id !== req.params.id);
  saveData("polls", polls);
  res.json({ ok: true });
});

// --- Checklists (shared reusable checklists, e.g. deployment checklist) ---
app.get("/api/checklists", (req, res) => {
  res.json({ checklists });
});
app.post("/api/checklists", (req, res) => {
  const { title, items } = req.body || {};
  if (!title || !title.trim()) return res.status(400).json({ error: "Checklist needs a title." });
  const its = Array.isArray(items) ? items.map((t) => String(t).trim()).filter(Boolean) : [];
  const checklist = {
    id: uid(),
    title: title.trim(),
    items: its.map((text) => ({ id: uid(), text, done: false })),
    createdAt: Date.now(),
  };
  checklists.unshift(checklist);
  saveData("checklists", checklists);
  res.json({ checklist });
});
app.post("/api/checklists/:id/items", (req, res) => {
  const c = checklists.find((x) => x.id === req.params.id);
  if (!c) return res.status(404).json({ error: "No such checklist." });
  const { text } = req.body || {};
  if (!text || !text.trim()) return res.status(400).json({ error: "Item needs text." });
  c.items.push({ id: uid(), text: text.trim(), done: false });
  saveData("checklists", checklists);
  res.json({ checklist: c });
});
app.patch("/api/checklists/:id/items/:itemId", (req, res) => {
  const c = checklists.find((x) => x.id === req.params.id);
  if (!c) return res.status(404).json({ error: "No such checklist." });
  const item = c.items.find((i) => i.id === req.params.itemId);
  if (!item) return res.status(404).json({ error: "No such item." });
  const { done } = req.body || {};
  if (typeof done === "boolean") item.done = done;
  saveData("checklists", checklists);
  res.json({ checklist: c });
});
app.delete("/api/checklists/:id", (req, res) => {
  checklists = checklists.filter((x) => x.id !== req.params.id);
  saveData("checklists", checklists);
  res.json({ ok: true });
});

// --- Kudos (lightweight peer recognition, Karma-style) ---
app.get("/api/kudos", (req, res) => {
  res.json({ kudos });
});
app.post("/api/kudos", (req, res) => {
  const { to, from, message } = req.body || {};
  if (!to || !to.trim()) return res.status(400).json({ error: "Kudos needs a recipient." });
  const k = {
    id: uid(),
    to: to.trim(),
    from: (from || "").trim(),
    message: (message || "").trim(),
    createdAt: Date.now(),
  };
  kudos.push(k);
  saveData("kudos", kudos);
  res.json({ kudos: k });
});
app.delete("/api/kudos/:id", (req, res) => {
  kudos = kudos.filter((x) => x.id !== req.params.id);
  saveData("kudos", kudos);
  res.json({ ok: true });
});

// --- Standups (async daily check-ins, ScrumGenius-style) ---
app.get("/api/standups", (req, res) => {
  res.json({ standups });
});
app.post("/api/standups", (req, res) => {
  const { author, yesterday, today, blockers } = req.body || {};
  if (!author || !author.trim()) return res.status(400).json({ error: "Standup needs your name." });
  const s = {
    id: uid(),
    author: author.trim(),
    yesterday: (yesterday || "").trim(),
    today: (today || "").trim(),
    blockers: (blockers || "").trim(),
    createdAt: Date.now(),
  };
  standups.push(s);
  saveData("standups", standups);
  res.json({ standup: s });
});
app.delete("/api/standups/:id", (req, res) => {
  standups = standups.filter((x) => x.id !== req.params.id);
  saveData("standups", standups);
  res.json({ ok: true });
});

// --- Wiki (shared editable pages, Teams-Wiki-style) ---
app.get("/api/wiki", (req, res) => {
  res.json({ pages: wiki.map(({ content, ...rest }) => rest) });
});
app.get("/api/wiki/:id", (req, res) => {
  const p = wiki.find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: "No such page." });
  res.json(p);
});
app.post("/api/wiki", (req, res) => {
  const { title, content } = req.body || {};
  if (!title || !title.trim()) return res.status(400).json({ error: "Page needs a title." });
  const p = {
    id: uid(),
    title: title.trim(),
    content: content || "",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  wiki.unshift(p);
  saveData("wiki", wiki);
  res.json({ page: p });
});
app.patch("/api/wiki/:id", (req, res) => {
  const p = wiki.find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: "No such page." });
  const { title, content } = req.body || {};
  if (typeof title === "string" && title.trim()) p.title = title.trim();
  if (typeof content === "string") p.content = content;
  p.updatedAt = Date.now();
  saveData("wiki", wiki);
  res.json({ page: p });
});
app.delete("/api/wiki/:id", (req, res) => {
  wiki = wiki.filter((x) => x.id !== req.params.id);
  saveData("wiki", wiki);
  res.json({ ok: true });
});

// --- Whiteboards (freeform canvas — pen, shapes, sticky notes, text) ---
app.get("/api/whiteboards", (req, res) => {
  res.json({
    boards: whiteboards.map((b) => ({
      id: b.id,
      title: b.title,
      elementCount: (b.elements || []).length,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
    })),
  });
});
app.get("/api/whiteboards/:id", (req, res) => {
  const b = whiteboards.find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ error: "No such board." });
  res.json(b);
});
app.post("/api/whiteboards", (req, res) => {
  const { title, elements } = req.body || {};
  if (!title || !title.trim()) return res.status(400).json({ error: "Board needs a title." });
  const b = {
    id: uid(),
    title: title.trim(),
    elements: Array.isArray(elements)
      ? elements.map((n) => Object.assign({}, n, { id: n.id || uid() }))
      : [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  whiteboards.unshift(b);
  saveData("whiteboards", whiteboards);
  res.json({ board: b });
});
app.patch("/api/whiteboards/:id", (req, res) => {
  const b = whiteboards.find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ error: "No such board." });
  const { title, elements, paperStyle } = req.body || {};
  if (typeof title === "string" && title.trim()) b.title = title.trim();
  if (Array.isArray(elements)) b.elements = elements;
  if (typeof paperStyle === "string") b.paperStyle = paperStyle;
  b.updatedAt = Date.now();
  saveData("whiteboards", whiteboards);
  res.json({ board: b });
});
app.delete("/api/whiteboards/:id", (req, res) => {
  whiteboards = whiteboards.filter((x) => x.id !== req.params.id);
  saveData("whiteboards", whiteboards);
  res.json({ ok: true });
});

// --- Calendar (shared, per-day notes — no reminders) ------------------------
app.get("/api/calendar", (req, res) => {
  res.json({ notes: calendarNotes });
});
app.post("/api/calendar/:date", (req, res) => {
  const date = req.params.date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: "Date must be YYYY-MM-DD." });
  const text = (req.body && req.body.text || "").trim();
  if (!text) return res.status(400).json({ error: "Note text is required." });
  const note = { id: uid(), text, createdAt: new Date().toISOString() };
  if (!calendarNotes[date]) calendarNotes[date] = [];
  calendarNotes[date].push(note);
  saveData("calendar_notes", calendarNotes);
  res.json({ note });
});
app.patch("/api/calendar/:date/:id", (req, res) => {
  const { date, id } = req.params;
  const text = (req.body && req.body.text || "").trim();
  if (!text) return res.status(400).json({ error: "Note text is required." });
  const note = (calendarNotes[date] || []).find((n) => n.id === id);
  if (!note) return res.status(404).json({ error: "Note not found." });
  note.text = text;
  note.updatedAt = new Date().toISOString();
  saveData("calendar_notes", calendarNotes);
  res.json({ note });
});
app.delete("/api/calendar/:date/:id", (req, res) => {
  const { date, id } = req.params;
  if (calendarNotes[date]) {
    calendarNotes[date] = calendarNotes[date].filter((n) => n.id !== id);
    if (!calendarNotes[date].length) delete calendarNotes[date];
    saveData("calendar_notes", calendarNotes);
  }
  res.json({ ok: true });
});

// --- Board (shared Jira-style issue tracker) --------------------------------
const BOARD_TYPES = ["Task", "Bug", "Story"];
const BOARD_PRIORITIES = ["Low", "Medium", "High", "Urgent"];
const BOARD_STATUSES = ["backlog", "progress", "review", "done"];
app.get("/api/board", (req, res) => {
  res.json({ issues: board });
});
app.post("/api/board", (req, res) => {
  const { title, description, type, priority, assignee, dueDate } = req.body || {};
  if (!title || !title.trim()) return res.status(400).json({ error: "Issue needs a title." });
  const issue = {
    id: uid(),
    key: nextIssueKey(),
    title: title.trim(),
    description: (description || "").trim(),
    type: BOARD_TYPES.includes(type) ? type : "Task",
    priority: BOARD_PRIORITIES.includes(priority) ? priority : "Medium",
    assignee: (assignee || "").trim(),
    status: "backlog",
    dueDate: typeof dueDate === "string" && dueDate ? dueDate : null,
    comments: [],
    createdAt: Date.now(),
  };
  board.unshift(issue);
  saveData("board", board);
  res.json({ issue });
});
app.patch("/api/board/:id", (req, res) => {
  const it = board.find((x) => x.id === req.params.id);
  if (!it) return res.status(404).json({ error: "No such issue." });
  const { status, title, description, type, priority, assignee, dueDate } = req.body || {};
  if (BOARD_STATUSES.includes(status)) it.status = status;
  if (typeof title === "string" && title.trim()) it.title = title.trim();
  if (typeof description === "string") it.description = description.trim();
  if (BOARD_TYPES.includes(type)) it.type = type;
  if (BOARD_PRIORITIES.includes(priority)) it.priority = priority;
  if (typeof assignee === "string") it.assignee = assignee.trim();
  if (typeof dueDate === "string") it.dueDate = dueDate || null;
  saveData("board", board);
  res.json({ issue: it });
});
app.delete("/api/board/:id", (req, res) => {
  board = board.filter((x) => x.id !== req.params.id);
  saveData("board", board);
  res.json({ ok: true });
});
app.post("/api/board/:id/comments", (req, res) => {
  const it = board.find((x) => x.id === req.params.id);
  if (!it) return res.status(404).json({ error: "No such issue." });
  const { text, who } = req.body || {};
  if (!text || !text.trim()) return res.status(400).json({ error: "Comment needs some text." });
  if (!Array.isArray(it.comments)) it.comments = [];
  const comment = { id: uid(), text: text.trim(), who: (who || "").trim() || "Me", when: Date.now() };
  it.comments.push(comment);
  saveData("board", board);
  res.json({ issue: it });
});
app.delete("/api/board/:id/comments/:commentId", (req, res) => {
  const it = board.find((x) => x.id === req.params.id);
  if (!it) return res.status(404).json({ error: "No such issue." });
  it.comments = (it.comments || []).filter((c) => c.id !== req.params.commentId);
  saveData("board", board);
  res.json({ issue: it });
});

app.use(express.static(path.join(__dirname, "public")));
app.get("*", (req, res) => {
  if (req.path.startsWith("/api/")) return res.status(404).json({ error: "No such endpoint." });
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`ChatVault server listening on http://localhost:${PORT}`);
  console.log(`AI provider: ${AI_PROVIDER || "none configured — AI features will say so in the app"}`);
});
