# ChatVault — server edition

A fresh rebuild: one Node server (holds your Grok key and the app password in `.env`,
never in the browser) serving one polished app (login screen, sidebar with Overview /
Code & Syntax / Documents / Links / Secure Vault / Tasks / Polls / AI Assistant /
Settings). No Microsoft Graph, no Entra, no Teams-chat sync — those always needed your
IT team's consent, so this version doesn't include them at all.

Most saved items (code snippets, docs, links, vault entries) still live only in your
own browser (IndexedDB) — the AI calls go through the server. **Tasks and Polls are
different: they're shared.** Everyone who logs in with the same `APP_PASSWORD` sees the
same task board and the same polls, stored in small JSON files on the server
(`server/data/tasks.json`, `server/data/polls.json`). On Render's free tier this is
plain local disk, not a real database — fine for a small team board, but it can reset
if the service is redeployed or the plan is upgraded/moved. Ask if you ever want this
moved to a real database (still fully doable with just your own keys, no IT needed).

## Where to paste your keys — exactly

1. In this `server` folder: `cp .env.example .env`
2. Open `.env` and fill in:
   - `APP_PASSWORD` — make up any password. This is what unlocks the app (one person, one password — not a multi-user system).
   - `JWT_SECRET` — any long random string. Generate one with:
     `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
   - `GROK_API_KEY` — your key from https://console.x.ai. Leave blank and the app still
     works — Ask ChatVault / smart capture / file AI-summaries just turn themselves off.
3. **Never commit `.env`** — it's already in `.gitignore`.

## Run it locally

```
cd server
npm install
cp .env.example .env   # then edit it
npm start
```

Open `http://localhost:3000`, log in with your `APP_PASSWORD`.

## Deploy it for real (free, your own account, no IT involved)

1. Go to [render.com](https://render.com), sign in with your own GitHub.
2. **New** → **Web Service** → connect `Akshaya-17-r/Chat_Vault`.
3. Set **Root Directory**: `server` · **Build Command**: `npm install` · **Start Command**: `npm start`
4. Under **Environment**, add `APP_PASSWORD`, `JWT_SECRET`, `GROK_API_KEY` — same values as your `.env`, pasted into Render's dashboard instead of a file. This is the safe way to get secrets onto a server you don't control the disk of.
5. Deploy. You'll get a URL like `https://chatvault-xxxx.onrender.com` — that's the app.

Free Render web services sleep after 15 minutes idle and take a few seconds to wake on
the next request — normal, not a bug.

## Using it as a Teams personal tab

Point a Teams app manifest's `contentUrl` at your deployed URL (the root `setup.html` on
the old GitHub Pages site can still generate a manifest zip — just type your Render URL
instead of the Pages URL, and leave the two Entra ID fields blank since this version has
no chat-sync feature).

## What's deliberately not here

Multi-user accounts/roles, a Teams message extension, and background chat sync all need
IT-granted Microsoft Graph consent. Building fake versions of those would either not
work or quietly need something you said you don't want to ask for — so they're left out
rather than faked.
