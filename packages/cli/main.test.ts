import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fixturePath } from "@bitextual/test/util.ts";
import beautify from "js-beautify";
import JSZip from "jszip";
import { go, goTranslate } from "./main.ts";

test("main", { timeout: 120_000 }, async (t) => {
	await t.test("html", { timeout: 60_000 }, testMainHtml);
	await t.test("epub", { timeout: 60_000 }, testMainEpub);
	await t.test("inline epub", { timeout: 30_000 }, testMainInlineEpub);
	await t.test("repair epub", { timeout: 30_000 }, testMainRepairEpub);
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

async function testMainRepairEpub() {
	const bovaryFrench = fixturePath("bovary.french.epub");
	const bovaryEnglish = fixturePath("bovary.english.epub");
	const result = await go(["--repair-epub", bovaryFrench, bovaryEnglish]);
	const zip = await JSZip.loadAsync(result);

	assert.strictEqual(
		await zip.file("mimetype")?.async("text"),
		"application/epub+zip",
	);
	assert.ok(zip.file("META-INF/container.xml"));
}

async function testMainEpub() {
	const bovaryFrench = fixturePath("bovary.french.epub");
	const bovaryEnglish = fixturePath("bovary.english.epub");
	const result = await go(["--epub", bovaryFrench, bovaryEnglish]);
	const zip = await JSZip.loadAsync(result);

	const mimetype = await zip.file("mimetype")?.async("text");
	const containerXml = await zip.file("META-INF/container.xml")?.async("text");
	const rootPath = containerXml?.match(/full-path="([^"]+)"/)?.[1];
	assert.ok(rootPath);
	const contentOpf = await zip.file(rootPath)?.async("text");
	const htmlPaths = Object.keys(zip.files).filter((path) =>
		/\.(xhtml|html)$/i.test(path),
	);
	const cssPaths = Object.keys(zip.files).filter((path) =>
		path.endsWith(".css"),
	);
	const imagePaths = Object.keys(zip.files).filter((path) =>
		/\.(png|jpg|jpeg|gif|svg)$/i.test(path),
	);
	const htmlContents = await Promise.all(
		htmlPaths.map(async (path) => ({
			path,
			text: await zip.file(path)?.async("text"),
		})),
	);
	const patchedHtml = htmlContents.find((file) =>
		(file.text ?? "").includes('epub:type="noteref"'),
	)?.text;
	const notesHtml = htmlContents.find((file) =>
		(file.text ?? "").includes('epub:type="footnote"'),
	)?.text;

	assert.strictEqual(mimetype, "application/epub+zip");
	assert.match(contentOpf ?? "", /<dc:title>Madame Bovary<\/dc:title>/);
	assert.match(contentOpf ?? "", /<dc:language>[^<]+<\/dc:language>/);
	assert.ok(cssPaths.length > 0);
	assert.ok(imagePaths.length > 0);
	assert.ok(patchedHtml);
	assert.ok(notesHtml);
	assert.match(patchedHtml ?? "", /epub:type="noteref"/);
	assert.doesNotMatch(patchedHtml ?? "", /epub:type="footnote"/);
	assert.match(notesHtml ?? "", /epub:type="footnote"/);
	assert.match(patchedHtml ?? "", /bitextual-note-ref/);
	assert.match(notesHtml ?? "", /bitextual-footnotes/);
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

async function testMainInlineEpub() {
	const bovaryFrench = fixturePath("bovary.french.epub");
	const bovaryEnglish = fixturePath("bovary.english.epub");
	const result = await go(["--inline-epub", bovaryFrench, bovaryEnglish]);
	const zip = await JSZip.loadAsync(result);

	const htmlPaths = Object.keys(zip.files).filter((path) =>
		/\.(xhtml|html)$/i.test(path),
	);
	const htmlContents = await Promise.all(
		htmlPaths.map(async (path) => ({
			path,
			text: await zip.file(path)?.async("text"),
		})),
	);
	const patchedHtml = htmlContents.find((file) =>
		(file.text ?? "").includes("bitextual-inline-translation"),
	)?.text;

	assert.ok(patchedHtml);
	assert.match(patchedHtml ?? "", /bitextual-inline-translation/);
	assert.match(patchedHtml ?? "", /bitextual-inline-content/);
	assert.match(patchedHtml ?? "", /font-size:\s*0\.9em/);
}

test("--translate writes machine-translated footnotes", async () => {
	const { mkdtemp } = await import("node:fs/promises");
	const { tmpdir } = await import("node:os");
	const cache = join(await mkdtemp(join(tmpdir(), "bt-")), "cache.jsonl");
	const epub = await goTranslate(
		[fixturePath("bovary.french.epub"), "--limit", "6", "--cache", cache],
		async (request) => ({
			translations: request.items.map(({ id }) => ({
				id,
				text: `Machine passage ${id}`,
			})),
			storySoFar: "",
			newTerms: [],
		}),
	);
	const zip = await JSZip.loadAsync(epub);
	const texts = await Promise.all(
		Object.values(zip.files)
			.filter((file) => file.name.endsWith("html"))
			.map((file) => file.async("text")),
	);
	const all = texts.join("\n");
	const notes = all.match(/bitextual-machine-translation/g) ?? [];
	assert.ok(notes.length > 0 && notes.length <= 6, `${notes.length} notes`);
	assert.match(all, /Machine passage \d+/);
	assert.match(all, /bitextual-note-ref/);
	// the cache now holds the finished batch
	assert.ok((await readFile(cache, "utf8")).includes("Machine passage"));
});
