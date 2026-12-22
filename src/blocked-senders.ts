/**
 * `@coywolf/emdash/blocked-senders`: Blocked Senders for a site's own code, such as middleware that emails
 * people who used a form. Imports nothing from EmDash or Astro, so it's safe to load from middleware
 * (docs/blocked-senders.md, "Your own code").
 */
export { isSenderBlocked } from "./formBlocklist/lib.js";
