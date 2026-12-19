import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fixturePath } from "@bitextual/test/util.ts";
import beautify from "js-beautify";
import JSZip from "jszip";
import { go } from "./main.ts";

test("main", { timeout: 30_000 }, async (t) => {
	await t.test("html", { timeout: 30_000 }, testMainHtml);
	await t.test("epub", { timeout: 30_000 }, testMainEpub);
	await t.test("sidecar", { timeout: 30_000 }, testMainSidecar);
});

async function testMainHtml() {
	const __filename = fileURLToPath(import.meta.url);
	const __dirname = dirname(__filename);
	const alignedPath = join(__dirname, "test", "bovary.aligned.cli.html");
	const expected = await readFile(alignedPath, "utf-8");

	const bovaryFrench = fixturePath("bovary.french.epub");
	const bovaryEnglish = fixturePath("bovary.english.epub");
	const result = await go(["--html", bovaryFrench, bovaryEnglish]);
	const resultText = new TextDecoder().decode(result);

	// beautification simplifies diff
	const resultBeautified = beautify.html(resultText);
	const expectedBeautified = beautify.html(expected);
	assert.strictEqual(resultBeautified, expectedBeautified);
}

async function testMainEpub() {
	const bovaryFrench = fixturePath("bovary.french.epub");
	const bovaryEnglish = fixturePath("bovary.english.epub");
	const result = await go(["--epub", bovaryFrench, bovaryEnglish]);
	const zip = await JSZip.loadAsync(result);

	const mimetype = await zip.file("mimetype")?.async("text");
	const contentOpf = await zip.file("OEBPS/content.opf")?.async("text");
	const navXhtml = await zip.file("OEBPS/nav.xhtml")?.async("text");
	const section1Xhtml = await zip.file("OEBPS/section-001.xhtml")?.async("text");
	const section2Xhtml = await zip.file("OEBPS/section-002.xhtml")?.async("text");

	assert.strictEqual(mimetype, "application/epub+zip");
	assert.match(contentOpf ?? "", /<dc:title>Madame Bovary<\/dc:title>/);
	assert.match(contentOpf ?? "", /<dc:language>fra<\/dc:language>/);
	assert.match(contentOpf ?? "", /<dc:language>eng<\/dc:language>/);
	assert.match(contentOpf ?? "", /section-001\.xhtml/);
	assert.match(contentOpf ?? "", /section-002\.xhtml/);
	assert.match(navXhtml ?? "", /epub:type="toc"/);
	assert.match(navXhtml ?? "", /section-001\.xhtml#/);
	assert.match(section1Xhtml ?? "", /epub:type="noteref"/);
	assert.match(section1Xhtml ?? "", /epub:type="footnote"/);
	assert.match(section1Xhtml ?? "", /THE PROJECT GUTENBERG EBOOK OF MADAME BOVARY/);
	assert.match(
		section1Xhtml ?? "",
		/<span lang="eng" xml:lang="eng">THE PROJECT GUTENBERG EBOOK OF MADAME BOVARY<\/span>/,
	);
	assert.match(section2Xhtml ?? "", /<section id="/);
}

async function testMainSidecar() {
	const bovaryFrench = fixturePath("bovary.french.epub");
	const bovaryEnglish = fixturePath("bovary.english.epub");
	const result = await go(["--sidecar", bovaryFrench, bovaryEnglish]);
	const sidecar = JSON.parse(new TextDecoder().decode(result));

	assert.strictEqual(sidecar.version, 1);
	assert.strictEqual(sidecar.title, "Madame Bovary");
	assert.strictEqual(sidecar.source_lang, "fra");
	assert.strictEqual(sidecar.target_lang, "eng");
	assert.ok(Array.isArray(sidecar.sections));
	assert.ok(sidecar.sections.length > 0);
	assert.ok(Array.isArray(sidecar.sections[0].paragraphs));
	assert.ok(sidecar.sections[0].paragraphs.length > 0);
	assert.equal(typeof sidecar.sections[0].paragraphs[0].source, "string");
	assert.equal(typeof sidecar.sections[0].paragraphs[0].target, "string");
}
