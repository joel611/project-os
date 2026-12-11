---
"@project-os/auth": minor
---

People in `ADMIN_EMAILS` are admins from their first Google sign-in, so they no longer need promoting on the Members page. Anyone let in by `GOOGLE_ALLOWED_DOMAINS` still starts as a member. The role is set only when the user is created: someone who already signed in keeps their role, a demotion on the Members page sticks across sign-ins, and removing an email from `ADMIN_EMAILS` demotes no one.
