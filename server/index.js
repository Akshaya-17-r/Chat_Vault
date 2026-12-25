require("dotenv").config();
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

app.use(express.static(path.join(__dirname, "public")));
app.get("*", (req, res) => {
  if (req.path.startsWith("/api/")) return res.status(404).json({ error: "No such endpoint." });
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`ChatVault server listening on http://localhost:${PORT}`);
  console.log(`Grok key configured: ${GROK_API_KEY ? "yes" : "no — AI features will say so in the app"}`);
});
