require("dotenv").config();
const fs = require("fs");
const path = require("path");
const express = require("express");
const cors = require("cors");
const jwt = require("jsonwebtoken");

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET;
const APP_PASSWORD = process.env.APP_PASSWORD;
const GROK_API_KEY = process.env.GROK_API_KEY || "";
const GROK_MODEL = process.env.GROK_MODEL || "grok-4";

if (!JWT_SECRET || JWT_SECRET === "change-this-to-a-long-random-string") {
  console.warn("WARNING: JWT_SECRET is missing or still the placeholder. Set a real one in .env before trusting logins.");
}
if (!APP_PASSWORD || APP_PASSWORD === "change-this-password") {
  console.warn("WARNING: APP_PASSWORD is missing or still the placeholder. Set a real one in .env.");
}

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

const app = express();
app.use(cors());
app.use(express.json({ limit: "2mb" }));

function sign() {
  return jwt.sign({ sub: "me" }, JWT_SECRET, { expiresIn: "30d" });
}
function requireAuth(req, res, next) {
  const h = req.headers.authorization || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Not logged in." });
  try {
    jwt.verify(token, JWT_SECRET);
    next();
  } catch (e) {
    return res.status(401).json({ error: "Your session expired. Log in again." });
  }
}

app.get("/api/health", (req, res) => {
  res.json({ ok: true, grokConfigured: !!GROK_API_KEY });
});

app.post("/api/login", (req, res) => {
  const { password } = req.body || {};
  if (!APP_PASSWORD) return res.status(500).json({ error: "The server has no APP_PASSWORD set yet — add one to .env and restart." });
  if (password !== APP_PASSWORD) return res.status(401).json({ error: "Wrong password." });
  res.json({ token: sign() });
});

// Proxies a chat (and optionally vision) request to Grok using the server's own key.
// The browser never sees GROK_API_KEY.
app.post("/api/grok", requireAuth, async (req, res) => {
  if (!GROK_API_KEY) return res.status(400).json({ error: "No Grok key set on the server yet. Add GROK_API_KEY to .env and restart to use AI features." });
  try {
    const { messages, max_tokens } = req.body || {};
    if (!Array.isArray(messages) || !messages.length) return res.status(400).json({ error: "No messages given." });
    const r = await fetch("https://api.x.ai/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: "Bearer " + GROK_API_KEY },
      body: JSON.stringify({ model: GROK_MODEL, messages, max_tokens: max_tokens || 700 }),
    });
    const text = await r.text();
    if (!r.ok) return res.status(502).json({ error: "Grok answered " + r.status + ": " + text.slice(0, 300) });
    const j = JSON.parse(text);
    const content = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    res.json({ content: content || "" });
  } catch (e) {
    res.status(500).json({ error: "Couldn't reach Grok: " + e.message });
  }
});

// --- Tasks (shared Kanban board) ------------------------------------------
app.get("/api/tasks", requireAuth, (req, res) => {
  res.json({ tasks });
});
app.post("/api/tasks", requireAuth, (req, res) => {
  const { title, kind } = req.body || {};
  if (!title || !title.trim()) return res.status(400).json({ error: "Task needs a title." });
  const task = {
    id: uid(),
    title: title.trim(),
    status: "todo",
    kind: kind === "request" ? "request" : "task",
    createdAt: Date.now(),
  };
  tasks.unshift(task);
  saveData("tasks", tasks);
  res.json({ task });
});
app.patch("/api/tasks/:id", requireAuth, (req, res) => {
  const t = tasks.find((x) => x.id === req.params.id);
  if (!t) return res.status(404).json({ error: "No such task." });
  const { status, title } = req.body || {};
  if (status && ["todo", "doing", "done"].includes(status)) t.status = status;
  if (typeof title === "string" && title.trim()) t.title = title.trim();
  saveData("tasks", tasks);
  res.json({ task: t });
});
app.delete("/api/tasks/:id", requireAuth, (req, res) => {
  tasks = tasks.filter((x) => x.id !== req.params.id);
  saveData("tasks", tasks);
  res.json({ ok: true });
});

// --- Polls (shared quick votes) --------------------------------------------
app.get("/api/polls", requireAuth, (req, res) => {
  res.json({ polls });
});
app.post("/api/polls", requireAuth, (req, res) => {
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
app.post("/api/polls/:id/vote", requireAuth, (req, res) => {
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
app.post("/api/polls/:id/close", requireAuth, (req, res) => {
  const poll = polls.find((p) => p.id === req.params.id);
  if (!poll) return res.status(404).json({ error: "No such poll." });
  poll.closed = true;
  saveData("polls", polls);
  res.json({ poll });
});
app.delete("/api/polls/:id", requireAuth, (req, res) => {
  polls = polls.filter((p) => p.id !== req.params.id);
  saveData("polls", polls);
  res.json({ ok: true });
});

// --- Checklists (shared reusable checklists, e.g. deployment checklist) ---
app.get("/api/checklists", requireAuth, (req, res) => {
  res.json({ checklists });
});
app.post("/api/checklists", requireAuth, (req, res) => {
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
app.post("/api/checklists/:id/items", requireAuth, (req, res) => {
  const c = checklists.find((x) => x.id === req.params.id);
  if (!c) return res.status(404).json({ error: "No such checklist." });
  const { text } = req.body || {};
  if (!text || !text.trim()) return res.status(400).json({ error: "Item needs text." });
  c.items.push({ id: uid(), text: text.trim(), done: false });
  saveData("checklists", checklists);
  res.json({ checklist: c });
});
app.patch("/api/checklists/:id/items/:itemId", requireAuth, (req, res) => {
  const c = checklists.find((x) => x.id === req.params.id);
  if (!c) return res.status(404).json({ error: "No such checklist." });
  const item = c.items.find((i) => i.id === req.params.itemId);
  if (!item) return res.status(404).json({ error: "No such item." });
  const { done } = req.body || {};
  if (typeof done === "boolean") item.done = done;
  saveData("checklists", checklists);
  res.json({ checklist: c });
});
app.delete("/api/checklists/:id", requireAuth, (req, res) => {
  checklists = checklists.filter((x) => x.id !== req.params.id);
  saveData("checklists", checklists);
  res.json({ ok: true });
});

app.use(express.static(path.join(__dirname, "public")));
app.get("*", (req, res) => {
  if (req.path.startsWith("/api/")) return res.status(404).json({ error: "No such endpoint." });
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`ChatVault server listening on http://localhost:${PORT}`);
  console.log(`Grok key configured: ${GROK_API_KEY ? "yes" : "no — AI features will say so in the app"}`);
});
