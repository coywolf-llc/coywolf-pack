// Run: node --test test/blocked-senders-admin.test.mjs
//
// The real Blocked Senders page (src/admin/blockedSenders.tsx, compiled by test/tsx-loader.mjs) in happy-dom,
// with a fake server: adding and removing entries, the Block buttons of recent senders, the copies (moved to
// Submissions, deleted after a question), and what the page says when the feature is off, can't read its list,
// or isn't set up.
import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";

import "./tsx-loader.mjs";

const API = "/_emdash/api/plugins/emdash-forms/coywolf-blocked-senders";

let window;
let h;
let act;
let createRoot;
let Toasty;
let BlockedSendersPage;
before(async () => {
	const { Window } = await import("happy-dom");
	window = new Window({ url: "https://example.com/_emdash/admin/plugins/coywolf-pack/blocked-senders" });
	for (const key of ["window", "document", "navigator", "HTMLElement", "Node", "Element", "MutationObserver", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle", "sessionStorage", "KeyboardEvent", "Event", "CustomEvent"]) {
		Object.defineProperty(globalThis, key, { value: key === "window" ? window : window[key], configurable: true, writable: true });
	}
	globalThis.IS_REACT_ACT_ENVIRONMENT = true;
	const React = await import("react");
	h = React.createElement;
	act = React.act;
	({ createRoot } = await import("react-dom/client"));
	({ Toasty } = await import("@cloudflare/kumo"));
	({ BlockedSendersPage } = await import("../src/admin/blockedSenders.tsx"));
});
after(async () => {
	await window?.happyDOM.close();
});

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

const rule = (value, type = "domain") => ({ value, type, addedAt: "2026-12-20T12:00:00.000Z" });
const sender = (extra = {}) => ({ address: "sam@spammy.example", domain: "spammy.example", messages: 3, lastAt: "2026-12-22T10:00:00.000Z", formName: "Contact", preview: "Sam · Grow your traffic", blockedBy: null, ...extra });
const copy = (extra = {}) => ({
	id: "S1",
	createdAt: "2026-12-22T10:00:00.000Z",
	expiresAt: "2027-01-21T10:00:00.000Z",
	address: "sam@spammy.example",
	rule: "spammy.example",
	formName: "Contact",
	formExists: true,
	fields: [{ label: "Message", value: "Grow your traffic <b>now</b>" }],
	files: ["offer.pdf"],
	...extra,
});

/** The routes the page calls, over one state; `state.fail[route]` answers that route with an error. */
function server(start = {}) {
	const state = { enabled: true, readable: true, rules: [], recent: [], copies: [], cursors: {}, fail: {}, status: 200, delayMs: 0, ...start };
	const calls = [];
	const routes = {
		status: () => ({ enabled: state.enabled, readable: state.readable, rules: state.rules, keepDays: 30 }),
		recent: () => ({ items: state.recent.map((s) => ({ ...s, blockedBy: state.rules.find((r) => r.value === s.address || r.value === s.domain)?.value ?? null })) }),
		"rules/add": ({ value }) => {
			state.rules = [rule(value, value.includes("@") ? "address" : "domain"), ...state.rules];
			return { added: value, rules: state.rules };
		},
		"rules/remove": ({ value }) => ({ rules: (state.rules = state.rules.filter((r) => r.value !== value)) }),
		"blocked/list": (_body, query) => state.cursors[query.get("cursor") ?? ""] ?? { items: state.copies, total: state.copies.length, cursor: null },
		"blocked/restore": () => ({ restored: true }),
		"blocked/delete": () => ({ deleted: true }),
	};
	globalThis.fetch = async (url, init = {}) => {
		const { pathname, searchParams } = new URL(String(url), "https://example.com");
		const route = pathname.slice(API.length + 1);
		const body = init.body ? JSON.parse(init.body) : undefined;
		calls.push({ route, method: init.method ?? "GET", body, cursor: searchParams.get("cursor") });
		const reply = (data, code = 200) => new Response(JSON.stringify(code === 200 ? { data } : { error: { message: data } }), { status: code, headers: { "Content-Type": "application/json" } });
		if (!pathname.startsWith(`${API}/`) || !routes[route] || state.status !== 200) return reply("not found", 404);
		if (state.fail[route]) return reply(state.fail[route], 400);
		if (state.delayMs) await new Promise((resolve) => setTimeout(resolve, state.delayMs));
		return reply(routes[route](body, searchParams));
	};
	return { state, calls, sent: (route) => calls.filter((c) => c.route === route) };
}

const settle = () =>
	act(async () => {
		for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
	});

/** Waits (at most 5 seconds) until what `read` returns passes `check`, then asserts it: the focus moves after React's commit. */
async function eventually(read, check, message) {
	const until = Date.now() + 5000;
	while (!check(read()) && Date.now() < until) await settle();
	assert.ok(check(read()), `${message}: ${read()}`);
}
const focused = () => window.document.activeElement.textContent;

async function render() {
	const main = window.document.createElement("main");
	window.document.body.appendChild(main);
	const root = createRoot(main);
	await act(async () => root.render(h(Toasty, null, h(BlockedSendersPage))));
	await settle();
	const name = (b) => b.getAttribute("aria-label") ?? b.textContent.trim();
	const button = (label) => [...window.document.querySelectorAll("button")].find((b) => name(b) === label);
	return {
		main,
		button,
		text: () => main.textContent,
		everywhere: () => window.document.body.textContent,
		async click(label) {
			const b = button(label);
			assert.ok(b, `no button ${label}: ${[...window.document.querySelectorAll("button")].map(name).join(" | ")}`);
			b.focus();
			await act(async () => b.click());
			await settle();
		},
		async type(value) {
			const input = main.querySelector("#cw-blocked-list input") ?? main.querySelector("input");
			await act(async () => {
				Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(input, value);
				input.dispatchEvent(new window.Event("input", { bubbles: true }));
			});
			return input;
		},
		async submit() {
			await act(async () => main.querySelector("form").requestSubmit());
			await settle();
		},
		async unmount() {
			await act(async () => root.unmount());
			main.remove();
		},
	};
}

test("type an entry and block it; unblock it again", async () => {
	const { state, sent } = server();
	const page = await render();
	try {
		assert.match(page.text(), /Nobody is blocked yet/);
		assert.equal(page.button("Block").disabled, true, "nothing typed yet");
		const input = await page.type("spammy.example");
		await page.submit();
		assert.deepEqual(sent("rules/add").map((c) => [c.method, c.body]), [["POST", { value: "spammy.example" }]]);
		assert.equal(input.value, "", "ready for the next one");
		assert.match(page.main.querySelector('[aria-label="Blocked addresses and domains"]').textContent, /spammy\.example Domain/);
		await page.click("Unblock spammy.example");
		assert.deepEqual(state.rules, []);
		assert.match(page.text(), /Nobody is blocked yet/);
	} finally {
		await page.unmount();
	}
});

test("an entry the server refuses stays in the field, with the reason next to it", async () => {
	server({ fail: { "rules/add": "Many people have an address at gmail.com, so the whole domain can't be blocked." } });
	const page = await render();
	try {
		const input = await page.type("gmail.com");
		await page.submit();
		assert.equal(input.value, "gmail.com");
		assert.match(page.text(), /Many people have an address at gmail\.com/);
		await page.type("someone@gmail.com");
		assert.doesNotMatch(page.text(), /Many people have an address/, "gone as soon as the entry changes");
	} finally {
		await page.unmount();
	}
});

test("recent senders: block the address, or everyone at the domain; a shared mail service has no domain button", async () => {
	const { sent } = server({ recent: [sender(), sender({ address: "reader@gmail.com", domain: null, messages: 1, preview: "Hello" })] });
	const page = await render();
	try {
		assert.match(page.text(), /sam@spammy\.example3 messages · Contact/);
		assert.match(page.text(), /reader@gmail\.com1 message · /);
		assert.ok(page.button("Block the address reader@gmail.com"));
		assert.equal(page.button("Block everyone at gmail.com"), undefined);
		await page.click("Block everyone at spammy.example");
		assert.deepEqual(sent("rules/add").map((c) => c.body), [{ value: "spammy.example" }]);
		assert.match(page.text(), /Blocked by spammy\.example/);
		assert.equal(page.button("Block the address sam@spammy.example"), undefined, "already covered");
		await eventually(focused, (text) => text === "Recent senders", "the button that had the focus is gone");
		await page.click("Block the address reader@gmail.com");
		assert.deepEqual(sent("rules/add").at(-1).body, { value: "reader@gmail.com" });
	} finally {
		await page.unmount();
	}
});

test("the focus goes to the heading however long the server takes, and stays on a button that is still there", async () => {
	for (const delayMs of [1, 3, 10, 30]) {
		server({ recent: [sender()], delayMs });
		const page = await render();
		try {
			await eventually(() => page.text(), (text) => /sam@spammy\.example/.test(text), "the senders load");
			await page.click("Block everyone at spammy.example");
			await eventually(focused, (text) => text === "Recent senders", `a reply after ${delayMs} ms`);
		} finally {
			await page.unmount();
		}
	}
	server({ recent: [sender()], fail: { "rules/add": "The list is full (1000). Remove one first." } });
	const page = await render();
	try {
		await page.click("Block everyone at spammy.example");
		await settle();
		assert.equal(window.document.activeElement, page.button("Block everyone at spammy.example"));
	} finally {
		await page.unmount();
	}
});

test("a Block button that fails says why, and nothing on the page changes", async () => {
	server({ recent: [sender()], fail: { "rules/add": "The list is full (1000). Remove one first." } });
	const page = await render();
	try {
		await page.click("Block everyone at spammy.example");
		assert.match(page.everywhere(), /The list is full \(1000\)/);
		assert.match(page.text(), /Nobody is blocked yet/);
		assert.equal(page.button("Block everyone at spammy.example").getAttribute("aria-disabled"), null, "can be tried again");
	} finally {
		await page.unmount();
	}
});

test("blocked messages: what was sent (as text), and moving one to Submissions", async () => {
	const { sent } = server({ rules: [rule("spammy.example")], copies: [copy(), copy({ id: "S2", address: "ana@spammy.example", formName: "Deleted form", formExists: false, files: [] })] });
	const page = await render();
	try {
		assert.match(page.text(), /Blocked messages \(2\)/);
		assert.match(page.text(), /kept for 30 days/);
		assert.match(page.text(), /blocked by spammy\.example/);
		assert.match(page.text(), /Grow your traffic <b>now<\/b>/, "markup is shown, never rendered");
		assert.match(page.text(), /offer\.pdf/);
		assert.equal(page.button("Move the message from ana@spammy.example to Submissions"), undefined, "its form is gone");
		await page.click("Move the message from sam@spammy.example to Submissions");
		assert.deepEqual(sent("blocked/restore").map((c) => c.body), [{ id: "S1" }]);
		assert.match(page.text(), /Blocked messages \(1\)/);
		assert.equal(page.button("Delete the message from sam@spammy.example"), undefined);
		assert.match(page.everywhere(), /spammy\.example is still blocked/);
		await eventually(focused, (text) => /^Blocked messages/.test(text) && text.length < 40, "the focus goes to the section's heading");
	} finally {
		await page.unmount();
	}
});

test("deleting a blocked message asks first", async () => {
	const { state, sent } = server({ rules: [rule("spammy.example")], copies: [copy()], fail: { "blocked/delete": "One of its files couldn't be deleted. Try again." } });
	const page = await render();
	try {
		await page.click("Delete the message from sam@spammy.example");
		assert.match(page.everywhere(), /Delete this message\?/);
		assert.equal(sent("blocked/delete").length, 0, "not before the answer");
		await page.click("Delete message");
		assert.match(page.everywhere(), /One of its files couldn't be deleted/);
		assert.match(page.text(), /Blocked messages \(1\)/, "still there");
		state.fail = {};
		await page.click("Delete message");
		assert.deepEqual(sent("blocked/delete").at(-1).body, { id: "S1" });
		assert.match(page.text(), /No blocked messages\./);
	} finally {
		await page.unmount();
	}
});

test("Show more adds the next page, without repeating a message", async () => {
	const { sent } = server({
		cursors: {
			"": { items: [copy()], total: 2, cursor: "next+page" },
			"next+page": { items: [copy(), copy({ id: "S2", address: "ana@spammy.example" })], total: 2, cursor: null },
		},
	});
	const page = await render();
	try {
		await page.click("Show more");
		assert.deepEqual(sent("blocked/list").map((c) => c.cursor), [null, "next+page"]);
		assert.equal(page.main.querySelectorAll('[aria-label="Blocked messages"] > li').length, 2);
		assert.equal(page.button("Show more"), undefined);
	} finally {
		await page.unmount();
	}
});

test("feature off: a banner that says messages are delivered, and the list can still be edited", async () => {
	server({ enabled: false, rules: [rule("spammy.example")] });
	const page = await render();
	try {
		assert.match(page.text(), /Blocked Senders is off/);
		assert.match(page.text(), /Every message is delivered/);
		assert.ok([...page.main.querySelectorAll("a")].some((a) => a.getAttribute("href")?.endsWith("/coywolf-pack/features")));
		assert.ok(page.button("Unblock spammy.example"));
	} finally {
		await page.unmount();
	}
});

test("a block list the Forms plugin can't read is an alert, not a quiet off", async () => {
	server({ enabled: false, readable: false });
	const page = await render();
	try {
		assert.match(page.main.querySelector('[role="alert"]').textContent, /Nobody is blocked right now/);
		assert.doesNotMatch(page.text(), /Blocked Senders is off/);
	} finally {
		await page.unmount();
	}
});

test("a list that doesn't load says so, and Refresh loads it", async () => {
	const { state } = server({ copies: [copy()], recent: [sender()], fail: { "blocked/list": "D1 is overloaded" } });
	const page = await render();
	try {
		assert.match(page.main.querySelector('[role="alert"]').textContent, /D1 is overloaded/);
		assert.match(page.text(), /Couldn't load this list\. Select Refresh/);
		assert.doesNotMatch(page.text(), /Loading/);
		state.fail = {};
		await page.click("Refresh");
		assert.equal(page.main.querySelector('[role="alert"]'), null);
		assert.match(page.text(), /Blocked messages \(1\)/);
	} finally {
		await page.unmount();
	}
});

test("the Forms plugin isn't wrapped: setup steps instead of an error", async () => {
	server({ status: 404 });
	const page = await render();
	try {
		assert.match(page.text(), /Set up Blocked Senders/);
		assert.match(page.text(), /privateFormUploads\(formsPlugin\(\)\)/);
		assert.equal(page.main.querySelector("form"), null);
		assert.equal(page.main.querySelector('[role="alert"]'), null);
	} finally {
		await page.unmount();
	}
});
