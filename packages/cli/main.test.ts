import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { Translator } from "@bitextual/core/translate.ts";
import { fixturePath } from "@bitextual/test/util.ts";
import JSZip from "jszip";
import { go, goTranslate } from "./main.ts";

test("main", { timeout: 240_000 }, async (t) => {
	await t.test("html", { timeout: 60_000 }, testMainHtml);
	await t.test("epub", { timeout: 60_000 }, testMainEpub);
	await t.test("inline epub", { timeout: 60_000 }, testMainInlineEpub);
	await t.test("repair epub", { timeout: 30_000 }, testMainRepairEpub);
	await t.test("sidecar", { timeout: 30_000 }, testMainSidecar);
});

async function testMainHtml() {
	const bovaryFrench = fixturePath("bovary.french.epub");
	const bovaryEnglish = fixturePath("bovary.english.epub");
	const html = new TextDecoder().decode(
		await go(["--html", bovaryFrench, bovaryEnglish]),
	);
	// one self-contained page: no external scripts, styles or images
	assert.doesNotMatch(
		html,
		/<script[^>]+src=|<link[^>]+stylesheet|src="https?:/,
	);
	const pairs = html.match(/class="pair[ "]/g) ?? [];
	assert.ok(pairs.length > 2500, `${pairs.length} paragraph pairs`);
	assert.match(html, /<nav id="toc"/);
	assert.match(html, /<h1>Madame Bovary<\/h1>/);
	// the first chapter's opening, with its translation beside it
	assert.match(
		html,
		/Nous étions à l'Étude[\s\S]{0,800}class="tgt"[^>]*>We were in class/,
	);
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

test("--translate --chapters translates only those chapters", async () => {
	const { mkdtemp } = await import("node:fs/promises");
	const { tmpdir } = await import("node:os");
	const cache = join(await mkdtemp(join(tmpdir(), "bt-")), "cache.jsonl");
	const listing = new TextDecoder().decode(
		await goTranslate([fixturePath("bovary.french.epub"), "--list-chapters"]),
	);
	assert.match(listing, /^\s+1\. .+\(\d+ paragraphs?/m);
	assert.match(listing, /Whole book: \d+ paragraphs/);
	const seen: string[] = [];
	const epub = await goTranslate(
		[fixturePath("bovary.french.epub"), "--chapters", "3", "--cache", cache],
		async (request) => {
			seen.push(...request.items.map((item) => item.text));
			return {
				translations: request.items.map(({ id }) => ({ id, text: `MT ${id}` })),
				storySoFar: "",
				newTerms: [],
			};
		},
	);
	const chapterThree = listing.match(/^\s+3\. .+\((\d+) paragraphs?/m);
	assert.ok(chapterThree);
	assert.ok(seen.length > 0 && seen.length <= Number(chapterThree[1]));
	const zip = await JSZip.loadAsync(epub);
	const notes = (
		await Promise.all(
			Object.values(zip.files)
				.filter((file) => file.name.includes("bitextual-notes"))
				.map((file) => file.async("text")),
		)
	).join("");
	// a long paragraph is sent in pieces, so there can be fewer notes than pieces
	const noteCount = (notes.match(/<aside/g) ?? []).length;
	assert.ok(noteCount > 0 && noteCount <= seen.length, `${noteCount} notes`);
});

test("--translate --html writes the reader", async () => {
	const html = new TextDecoder().decode(
		await goTranslate(
			[
				fixturePath("bovary.french.epub"),
				"--limit",
				"12",
				"--html",
				"--cache",
				join(
					await (await import("node:fs/promises")).mkdtemp(
						join((await import("node:os")).tmpdir(), "bt-"),
					),
					"c.jsonl",
				),
			],
			async (request) => ({
				translations: request.items.map(({ id }) => ({ id, text: `MT ${id}` })),
				storySoFar: "",
				newTerms: [],
			}),
		),
	);
	assert.match(html, /class="mt-note"/);
	assert.match(html, /class="tgt"[^>]*>MT \d+/);
});

test(
	"--fill-gaps machine-translates what the published translation lacks",
	{ timeout: 120_000 },
	async () => {
		const { mkdtemp } = await import("node:fs/promises");
		const { tmpdir } = await import("node:os");
		const dir = await mkdtemp(join(tmpdir(), "bitextual-fill-"));
		const sent: string[] = [];
		const translator: Translator = async (request) => {
			sent.push(...request.items.map((item) => item.text));
			return {
				translations: request.items.map((item) => ({
					id: item.id,
					text: `MT ${item.id}`,
				})),
				storySoFar: "",
				newTerms: [],
			};
		};
		const args = [
			"--epub",
			fixturePath("bovary.french.epub"),
			fixturePath("bovary.english.epub"),
		];
		const notesOf = async (epub: Uint8Array) => {
			const zip = await JSZip.loadAsync(epub);
			const asides: string[] = [];
			let links = 0;
			const ids = new Set<string>();
			for (const name of Object.keys(zip.files)) {
				const text = (await zip.file(name)?.async("string")) ?? "";
				if (name.includes(".bitextual-notes.")) {
					asides.push(...(text.match(/<aside [^>]*>/g) ?? []));
					for (const id of text.matchAll(/<aside id="([^"]+)"/g)) {
						ids.add(id[1] as string);
					}
				} else if (name.endsWith("html")) {
					links += (text.match(/class="bitextual-note-ref"/g) ?? []).length;
				}
			}
			return { asides, links, ids };
		};
		const plain = await notesOf(await go(args));
		const filled = await notesOf(
			await go(
				[...args, "--fill-gaps", "all", "--cache", join(dir, "c.jsonl")],
				translator,
			),
		);
		const machine = filled.asides.filter((a) => a.includes("machine")).length;
		// (a short translation is asked for again, so some are sent twice)
		assert.ok(
			machine > 0 && machine <= sent.length,
			`${machine} of ${sent.length}`,
		);
		assert.equal(filled.asides.length, plain.asides.length + machine);
		assert.equal(filled.ids.size, filled.asides.length, "every note id unique");
		assert.equal(filled.links, filled.asides.length);
		await assert.rejects(
			go([...args, "--fill-gaps", "some"]),
			/"notes", "passages" or "all"/,
		);
	},
);
