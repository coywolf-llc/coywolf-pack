// Run: node --test test/dependabot.test.mjs
// Dependabot raises a peer range too when the same package is also a devDependency, and the
// peerDependencies (the ranges sites may install) change only by hand (docs/releasing.md).
// So every package in both lists must be on dependabot.yml's npm ignore list.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const config = readFileSync(new URL("../.github/dependabot.yml", import.meta.url), "utf8");

/** The npm update's ignored names, whole-package entries only (an entry with update-types still updates). */
function ignoredNames(yaml) {
	const npm = yaml.split(/\n\s*- package-ecosystem:/)[1] ?? "";
	const ignore = npm.split(/\n\s*ignore:\s*\n/)[1] ?? "";
	const block = ignore.split(/\n\s{4}[a-z-]+:/)[0];
	const names = [];
	for (const entry of block.split(/\n\s*- dependency-name:/).slice(1)) {
		const [first, ...rest] = entry.split("\n");
		if (rest.some((line) => /^\s*update-types:/.test(line))) continue;
		names.push(first.trim().replace(/^["']|["']$/g, ""));
	}
	return names;
}

function matches(pattern, name) {
	if (!pattern.endsWith("*")) return pattern === name;
	return name.startsWith(pattern.slice(0, -1));
}

test("the ignore list is read", () => {
	const names = ignoredNames(config);
	assert.ok(names.includes("emdash"));
	assert.ok(names.includes("@emdash-cms/*"));
	assert.ok(!names.includes("typescript"), "an update-types entry doesn't ignore the package");
});

test("Dependabot ignores every package that is both a peerDependency and a devDependency", () => {
	const names = ignoredNames(config);
	const both = Object.keys(pkg.peerDependencies ?? {}).filter((name) => pkg.devDependencies?.[name]);
	const missing = both.filter((name) => !names.some((pattern) => matches(pattern, name)));
	assert.deepEqual(missing, [], "add these to the npm ignore list in .github/dependabot.yml");
});
