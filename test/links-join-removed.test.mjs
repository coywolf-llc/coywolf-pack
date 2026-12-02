// Run: node --import ./test/ts-resolve.mjs --test test/links-join-removed.test.mjs
// Join split links (`links.join`, 0.47.0 to 0.54.x) was removed in 0.55.0: EmDash 1.7.0 joins split links itself
// (emdash-cms/emdash#5059, #5060). Sites keep the stored `links.join` value in their switches; the pack must ignore
// it: no error, no switch on the Features page, no effect on the other switches or on what a save stores.
import assert from "node:assert/strict";
import { test } from "node:test";

import "./ts-resolve.mjs";

const { DEFAULTS_RECORDED, featureCatalog, featureChoices, resolveFeatures, withRecordedDefaults } = await import("../src/core/features.ts");
const { featuresRoutes } = await import("../src/core/features-module.ts");
const { linksPack } = await import("../src/links/pack.ts");

const LEFTOVER = "links.join";

test("Link Manager no longer has the part or its content:beforeSave hook", () => {
	const pack = linksPack();
	assert.deepEqual(pack.features.map((f) => f.id).sort(), ["links", "links.check", "links.inbound"]);
	assert.equal(pack.hooks["content:beforeSave"], undefined);
	assert.equal(pack.hookFeature?.["content:beforeSave"], undefined);
	for (const name of ["content:afterSave", "content:afterRestore", "content:afterDelete"]) assert.equal(typeof pack.hooks[name], "function", name);
	assert.ok(!featureCatalog().some((f) => f.id === LEFTOVER), "not in the catalog");
});

test("a stored links.join value is ignored by the switches and the recorded defaults", () => {
	for (const value of [true, false]) {
		const stored = { [DEFAULTS_RECORDED]: true, links: true, "links.check": true, [LEFTOVER]: value };
		const without = { [DEFAULTS_RECORDED]: true, links: true, "links.check": true };
		assert.equal(LEFTOVER in resolveFeatures(stored), false);
		assert.equal(LEFTOVER in featureChoices(stored), false);
		assert.deepEqual(resolveFeatures(stored), resolveFeatures(without), "other switches as without it");
		assert.deepEqual(featureChoices(stored), featureChoices(without));
		// An unrecorded map that holds only the leftover gets the same defaults as an empty one.
		const unrecorded = withRecordedDefaults({ [LEFTOVER]: value }, true);
		const { [LEFTOVER]: kept, ...rest } = unrecorded;
		assert.equal(kept, value, "the stored value is left as it was");
		assert.deepEqual(rest, withRecordedDefaults({}, true));
	}
});

function ctxWith(stored) {
	const writes = [];
	let current = stored;
	return {
		writes,
		ctx: (input) => ({
			input,
			log: { info() {}, warn() {}, error() {}, debug() {} },
			settings: {
				get: async () => current,
				getVersioned: async () => ({ value: current, revision: "1" }),
				compareAndSet: async () => ({ applied: false }),
				set: async (key, value) => {
					writes.push({ key, value });
					current = value;
				},
			},
			kv: { list: async () => [], get: async () => null, set: async () => {}, delete: async () => false },
			cron: { schedule: async () => {}, cancel: async () => {} },
		}),
	};
}

test("features/list shows no Join split links switch; features/save ignores links.join and keeps the stored value", async () => {
	const pack = linksPack();
	const routes = featuresRoutes([pack], []);
	const site = ctxWith({ [DEFAULTS_RECORDED]: true, links: true, [LEFTOVER]: true });
	const list = await routes["features/list"].handler(site.ctx({}));
	const links = list.modules.find((m) => m.id === "links");
	assert.deepEqual(links.features.map((f) => f.id).sort(), ["links", "links.check", "links.inbound"]);

	const save = await routes["features/save"].handler(site.ctx({ features: { "links.check": true, [LEFTOVER]: false } }));
	assert.equal(LEFTOVER in save.features, false);
	assert.equal(LEFTOVER in save.choices, false);
	assert.equal(save.features["links.check"], true);
	const written = site.writes.at(-1).value;
	assert.equal(written[LEFTOVER], true, "the request's links.join isn't stored; the old value stays as it was");
	assert.equal(written["links.check"], true);
});
