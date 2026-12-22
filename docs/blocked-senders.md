# Blocked Senders

[Coywolf Pack documentation](README.md) · [Getting started](../README.md#getting-started)

Stops messages that specific people send with your EmDash Forms (`@emdash-cms/plugin-forms`) forms. Block one email address, or a whole domain. The sender still sees the form's confirmation, but the message isn't emailed to you and doesn't show in **Forms → Submissions**. A copy is kept for 30 days, so a wrong block can be undone.

It's for people who write their own message and pass the spam check. Bots are the job of the Forms plugin's own spam protection (Turnstile or the honeypot), which still runs first.

- **Block list**: enter an address (`sam@example.com`) or a domain (`example.com`), or paste one from an email.
- **Recent senders**: the last people who used a form, with **Block address** and **Block example.com** buttons.
- **Blocked messages**: the copies, newest first, with what matched and when each one is deleted. **Move to Submissions** puts a message with its form's submissions, as a new one. It sends no email. **Delete** deletes it now, with its files.

## What an entry covers

| Entry | Blocks | Doesn't block |
| --- | --- | --- |
| `example.com` | Every address at `example.com` and its subdomains (`mail.example.com`) | `notexample.com`, `example.com.au` |
| `sam@example.com` | That address, in any capitals, and its `+` variations (`sam+news@example.com`) | Everyone else at `example.com` |
| `sam+news@example.com` | Only that variation | `sam@example.com` |

Only the form's **Email** fields are checked. A form without one can't block anyone, and an address in a message's text doesn't count.

The biggest mail services (`gmail.com`, `outlook.com`, `icloud.com` and others) and common endings such as `co.uk` can't be blocked as a domain: that would block ordinary people. Block the full address instead. Services that many people in one country use (`mail.ru`, `qq.com` and others) have no one-click domain button, but you can type them. The Pack doesn't know every such service, so look at the domain before you block it. The list holds up to 1,000 entries.

## What happens to a blocked message

The Forms plugin handles the message as usual, up to where it saves it: the spam check, the required fields and the file checks all run, and their errors are the same for everyone. Then, for a blocked sender:

- the message is saved as a blocked copy instead of a submission, and the form's submission count doesn't change;
- nothing is sent: no notification, no digest entry, no autoresponder, no webhook;
- the sender sees the form's confirmation message, or goes to its redirect.

A blocked sender can still notice that a form's **autoresponder** doesn't arrive. An autoresponse isn't sent, because it would confirm to a spammer that the message got through.

Copies are deleted by a daily task 30 days after they were sent, or sooner when the form's own **retention** setting is shorter. Their private files go with them.

**When in doubt, a message is delivered.** If the block list can't be read, the message goes through as if nobody were blocked. A database error is in Workers Logs. The Blocked Senders page shows an alert while the list can't be read, also when the D1 binding has another name than the wrapper expects (see [Setup](#setup)).

## Feature switches

| Feature | Default | What it does |
| --- | --- | --- |
| `formBlocklist` | off | The block list applies to every form |

## Setup

1. Wrap the Forms plugin in `astro.config.mjs` with `privateFormUploads()`, if it isn't yet, and deploy. The same wrapper serves [Private Form Uploads](form-uploads.md), which can stay off:

   ```js
   import { coywolfPlugin, privateFormUploads } from "@coywolf/emdash";
   import { formsPlugin } from "@emdash-cms/plugin-forms";

   plugins: [
     coywolfPlugin({ /* … */ }),
     privateFormUploads(formsPlugin({ defaultSpamProtection: "turnstile" })),
   ]
   ```

   If the site's D1 binding isn't named `DB`, name it: `privateFormUploads(formsPlugin(), { database: "MY_DB" })`.
2. Turn on **Blocked Senders** on the **Features** page (**Coywolf Pack → Features** in the sidebar).
3. Add the people to block on its page (**Content Tools → Blocked Senders**).

## Your own code

A blocked message never reaches the Forms plugin's emails and webhooks. If the site's own code also acts on a form (middleware that watches the submit route and emails the sender, say), it has to ask for itself:

```ts
import { env } from "cloudflare:workers";
import { isSenderBlocked } from "@coywolf/emdash/blocked-senders";

if (!(await isSenderBlocked(env.DB, email))) await sendMyOwnEmail(email);
```

`isSenderBlocked(db, address)` is `false` when the feature is off or the list can't be read. It makes one small D1 query and doesn't cache, so a new entry applies at once. The module imports nothing from EmDash or Astro, so middleware can load it.

## Notes

- Blocking someone doesn't change the messages you already have. Delete those in **Forms → Submissions**.
- Messages sent through the Forms plugin only: comments and forms your theme handles itself aren't checked (see [Your own code](#your-own-code) for the latter).
- **Move to Submissions** doesn't run what the form does for a new message: no notification, autoresponder or webhook, and none of your own code.
- Turning the feature off delivers every message again. The list and the copies stay, and copies are still deleted on their dates.
- The list is in the Forms plugin's KV, and the copies are in its submissions under a form id no form has (`coywolf-blocked`). The Forms plugin finds submissions by form, so its lists, exports, counts and digests don't include them. Delete the copies on the Blocked Senders page before you remove Coywolf Pack from a site: without it nothing shows or deletes them.
- With [Private Form Uploads](form-uploads.md) on, files that came with a blocked message are on its page too, marked **Blocked sender**.
- The wrapper relies on the order the Forms plugin's submit handler works in (it saves the submission before it counts, emails or calls the webhook). `test/forms-contract.test.mjs` checks that against the real plugin in [CI](releasing.md#ci).
