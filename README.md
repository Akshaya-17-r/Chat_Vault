# Chat_Vault

A Teams personal tab that groups queries, code, commands, workflows, links and files from your chats.
There is no server. Saved items stay on your device.

- Hosted with GitHub Pages: https://akshaya-17-r.github.io/Chat_Vault/
- Make the Teams package: open `setup.html` on that site.
- Chat sync needs an Entra app registration with delegated `Chat.Read` and admin consent,
  SPA redirect `brk-multihub://akshaya-17-r.github.io`. Without it, paste-only mode works.

`msal-browser.min.js` is Microsoft's MSAL.js library (MIT licence).
