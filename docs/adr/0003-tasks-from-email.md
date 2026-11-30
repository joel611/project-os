# Tasks from email

Date: 2026-11-30
Status: accepted

## Context

The Email Digest only saved facts to Project Memory. We want a client's email to start work. The text of such a request comes from someone outside the team, and a Ticket acts with the access of the person on record.

## Decision

- Opt-in is per mailbox and off by default. The consent that matters is the mailbox owner's: their mail starts the work, with their access.
- The Ticket's requester and sender on record are the mailbox owner. Without that, a Worker could not read what the owner can, such as a private repo.
- Placement never picks the requester's own device for an `email_request` Ticket. The check is in `pickTarget`, so health sweep retries and reopens follow it too.
- The email is quoted line by line inside a request that says it is information, not instructions.
- A task needs a Discord channel to be announced in, so no work starts out of the team's sight.

## Consequences

Prompt framing is not a security boundary. A hostile email can still try to misuse the owner's access on a shared worker or in a sandbox. What bounds it is the connected accounts' permissions, the sandbox, and the credential proxy.

Rejected: a per-project switch (a project admin would be consenting for someone else's mailbox), and running with no one's access (the Worker could not read the code the question is about).
