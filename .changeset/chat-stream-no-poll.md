---
"@project-os/web": patch
---

The private chat page no longer refetches the chat every 3s next to its live stream. The stream now reopens when it drops, after a wait that doubles from 1s up to 30s, and its opening snapshot catches the page up. A stream that sends nothing for 10s counts as dropped, so a proxy that keeps a dead connection open no longer freezes the page. Queries no longer poll by default: each one that needs fresh data sets its own `refetchInterval`. The ticket page asks for file links again only when a new message brings files, instead of every 3s.
