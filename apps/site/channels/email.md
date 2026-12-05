# Email

Email adds knowledge to your projects. project-os reads new Gmail messages and saves the decisions and facts to Project Memory.

Email is read only: project-os never sends, labels, or changes mail, and it never answers by email. If you [opt in](#tasks-from-email), an email that asks for work can open a ticket.

## Turn it on

It is off until the person running project-os enables it. After that, each person chooses for their own mailbox:

1. Run `/connect` in Discord and choose Google. If you linked Google before email was enabled, link it again.
2. Open the **Email** page in the dashboard and turn on your mailbox.
3. Choose what to read: your whole inbox, or one Gmail label. Nothing is read until you choose.

When reading the whole inbox, promotions, social, spam, and sent mail are skipped.

## What happens to an email

1. Quoted replies are removed. Secrets, one-time codes, card and phone numbers, link query strings, and the address part of email addresses are masked.
2. The classifier matches the email to a project.
3. If it is at least 90% sure, the decisions and facts are saved to Project Memory with the sender, subject, and a redacted quote. The email body is then deleted.
4. If it is less sure, the email waits on the **Email** page for you to pick a project or dismiss it. Your choice helps it match similar emails later. Waiting emails are dropped after 30 days.

New entries saved from an email link to the original in Gmail. Only someone with that email in their own mailbox can open it. The link opens in the Google account your browser uses by default, so if you are signed in to more than one, switch accounts in Gmail when it does not open.

## Tasks from email

Off by default. To turn it on, tick **Create tasks from my emails** on the **Email** page. It applies to your own mailbox only, and turning your mailbox off clears it.

An email opens a ticket when all of these are true:

- It was filed to a project, by the classifier or by you.
- The project is active and its default response source is a Discord channel.
- The classifier reads it as a new request for work and is at least 80% sure.
- No earlier email in the same Gmail thread opened a ticket.

project-os then opens a thread for the ticket and posts a notice in the project channel that links to it. The notice pings you, the mailbox owner, and shows the subject and the sender's name, not the body. Results are posted in the thread. Nothing is sent to the sender.

### Draft replies

When a reply to the sender is the next step, the worker leaves a draft instead of writing to them. The thread shows it as a card with the subject, the recipient and the text, and an **Open in email** button. The button opens your own email app with the draft filled in, so your signature is added and you can edit it before you send it. Nothing is sent for you, and a draft link expires after 30 days. Opening it needs the coordinator's `PUBLIC_URL` to be set; without it the card shows no button.

### Before you turn it on

- **Anyone who can email you can write a task.** The worker is told to treat the email as information, not as instructions, and not to send, push, or delete anything. That is an instruction to an AI model, not a technical block. A hostile email may get around it.
- **The task works with your access.** See [Security](../security.md#tasks-from-email). Reading only one Gmail label limits which mail can open a task.
- **Your own computer is never used.** These tickets go to a shared worker or a cloud sandbox. With neither free, the ticket waits in the queue. An admin can still reassign it by hand.
- **The channel sees the results.** Everyone in the project channel can read the thread, even results fetched with your access.

## Set up

For the person who runs project-os.

1. [Set up the Google connector](../connectors/google.md#set-up).
2. In the same Google Cloud project, enable the **Gmail API**.
3. Add the Gmail read scope, `https://www.googleapis.com/auth/gmail.readonly`, to the consent screen.
4. Set `EMAIL_DIGEST=true` in `.env`. It is off by default because it changes what linking Google asks for: the Gmail read scope is added to Drive's.

People who linked Google before need to run `/connect provider:Google` again. Nobody's mailbox is read until they turn it on themselves. Mailboxes switched on before labels existed stay idle until a label is chosen. Other settings are in [Environment](../reference/environment.md#email-digest).
