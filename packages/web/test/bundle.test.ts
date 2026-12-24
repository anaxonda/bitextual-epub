// The browser bundle (dist/lib/bitextual.js), loaded from a local server
// into a plain page and into a module Worker, in a headless Chromium: the
// same routine runs in both, through the public API only. Translation
// goes to a stand-in fetch; nothing leaves the machine.

import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { dirname, extname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { fixturePath } from "@bitextual/test/util.ts";
import JSZip from "jszip";
import { type Browser, chromium } from "playwright-core";
import type * as Bitextual from "../src/lib.ts";

const dist = join(dirname(dirname(fileURLToPath(import.meta.url))), "dist");
const chrome = [
	process.env["CHROME_PATH"],
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/usr/bin/google-chrome",
].find((path) => path && existsSync(path));

type Outcome = Awaited<ReturnType<typeof routine>>;

/**
 * Runs in the browser (its source is served as a module): every call of
 * the API, the books returned as base64 for checking here.
 */
async function routine(lib: typeof Bitextual) {
	const get = async (name: string) =>
		new Uint8Array(await (await fetch(`/fixtures/${name}`)).arrayBuffer());
	const base64 = (bytes: Uint8Array) => {
		let text = "";
		for (let i = 0; i < bytes.length; i += 0x8000) {
			text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
		}
		return btoa(text);
	};
	const code = async (run: () => Promise<unknown>) => {
		try {
			await run();
			return "none";
		} catch (error) {
			return `${(error as { code?: string }).code}: ${(error as Error).message}`;
		}
	};
	const french = await get("bovary.french.epub");
	const english = await get("bovary.english.epub");

	const description = await lib.describeEpub(french);

	const phases: string[] = [];
	let report: string[] = [];
	const paired = await lib.pair(french, english, {
		onProgress: (_done, _total, message) => phases.push(message),
		onReport: (lines) => {
			report = lines;
		},
	});
	const pairedDescription = await lib.describeEpub(paired);

	// a stand-in for OpenRouter: each paragraph "translated" as its id
	const requests: string[] = [];
	const stub: typeof fetch = async (input, init) => {
		requests.push(String(input));
		const asked = JSON.parse(String(init?.body)) as {
			messages: { content: string }[];
		};
		const items = (
			JSON.parse(asked.messages[1]?.content ?? "{}") as {
				items: { id: string; text: string }[];
			}
		).items;
		const content = JSON.stringify({
			translations: items.map((item) => ({
				id: item.id,
				text: `Stub translation ${item.id}.`,
			})),
			story_so_far: "",
			new_terms: [],
		});
		return new Response(
			JSON.stringify({
				choices: [{ message: { content } }],
				usage: { cost: 0.001 },
			}),
			{ headers: { "Content-Type": "application/json" } },
		);
	};
	let costs = 0;
	const translated = await lib.translate(french, {
		provider: "openrouter",
		key: "test-key",
		targetLanguage: "en",
		limit: 3,
		cache: false,
		fetch: stub,
		onProgress: (_done, _total, _message, dollars) => {
			costs = Math.max(costs, dollars ?? 0);
		},
	});
	const translatedDescription = await lib.describeEpub(translated);
	const estimate = await lib.estimate(french, {
		chapters: [1, 2],
		prices: { input: 1e-6, output: 2e-6 },
	});

	const inline = (await lib.convert(paired, { to: "inline" })) as Uint8Array;
	const plain = (await lib.convert(inline, { to: "plain" })) as Uint8Array;
	const reader = await lib.readerHtml(paired);
	const readerAgain = (await lib.convert(reader, {
		to: "reader-html",
	})) as string;

	const readerWithBack = await lib.readerHtml(paired, {
		bookId: 'a"b',
		back: true,
		download: true,
	});
	const formatsOf = (html: string) =>
		[
			...(
				html.match(/<div id="bt-dl-menu"[\s\S]*?<\/div>/)?.[0] ?? ""
			).matchAll(/<button role="menuitem" data-format="([^"]+)"/g),
		].map((found) => found[1]);
	const plainReaderSome = await lib.readerHtml(french, {
		download: { formats: ["footnote", "inline", "pdf"] },
	});

	const id = await lib.library.put({
		title: "Bovary (bundle test)",
		master: paired,
		original: french,
		meta: { from: "test" },
	});
	// where the reader would keep its place (on a page; a Worker has no localStorage)
	globalThis.localStorage?.setItem(
		`bt:lib:${id}:where`,
		JSON.stringify({ chapter: "Chapter 2", percent: 37 }),
	);
	const listed = (await lib.library.list()).find((book) => book.id === id);
	globalThis.localStorage?.removeItem(`bt:lib:${id}:where`);
	const coverSize = listed?.cover?.length ?? 0;
	if (listed?.cover) {
		listed.cover = listed.cover.slice(0, 22);
	}
	const got = await lib.library.get(id);
	const exported = await lib.library.exportAll();
	await lib.library.remove(id);
	const gone = (await lib.library.list()).some((book) => book.id === id);
	const imported = await lib.library.importAll(exported);
	const back = await lib.library.get(imported[0] ?? "");
	for (const each of imported) {
		await lib.library.remove(each);
	}
	const looseZip = await lib.library.exportAll([
		{
			id: "loose-1",
			title: "Loose Bovary",
			master: paired,
			original: french,
			meta: { kept: false },
		},
	]);
	const loose = await lib.library.importAll(looseZip, { store: false });
	const looseSaved = (await lib.library.list()).some(
		(book) => book.id === "loose-1" || book.title === "Loose Bovary",
	);

	// taking the book apart, some chapters, the reader made into EPUBs again
	const apart = await lib.takeApart(paired);
	const someChapters = (await lib.convert(paired, {
		to: "inline",
		chapters: [2, 3],
	})) as Uint8Array;
	const readerDescription = await lib.describeEpub(reader);
	const fromReader = (await lib.convert(reader, {
		to: "translation",
		chapters: [2, 3, 4],
	})) as Uint8Array;
	const fromReaderFootnote = (await lib.convert(reader, {
		to: "footnote",
	})) as Uint8Array;
	const words = [
		{
			word: "bonheur",
			lang: "fr",
			def: "noun: happiness",
			tr: "",
			ctx: "",
			sentence: "Le bonheur est ici.",
			pub: "Happiness is here.",
			book: "Bovary",
			chapter: "I",
			at: "p1",
			t: 0,
		},
	];
	const apkg = await lib.exportWords(words, { format: "apkg", deck: "Bovary" });
	const wordsCsv = await lib.exportWords(words, { format: "csv" });
	const highlightsMd = lib.exportHighlights(
		[
			{
				id: "a",
				at: "p1",
				side: "src",
				start: 0,
				end: 3,
				text: "Nous",
				note: "first word",
				chapter: "I",
				t: 0,
			},
		],
		{ format: "markdown", title: "Bovary" },
	);
	globalThis.localStorage?.setItem(
		"bt:lib:notes-test:words",
		JSON.stringify([{ ...words[0], k: "x" }]),
	);
	const notesRead = lib.readerNotes("notes-test");
	globalThis.localStorage?.removeItem("bt:lib:notes-test:words");

	const aborted = new AbortController();
	aborted.abort();
	return {
		apart: {
			original: (await lib.describeEpub(apart.original)).kind,
			translation: await lib.describeEpub(apart.translation),
		},
		someChapters: (await lib.describeEpub(someChapters)).chapters.length,
		readerChapters: readerDescription.chapters.length,
		readerTranslationLanguage: readerDescription.translationLanguage,
		fromReader: await lib.describeEpub(fromReader),
		fromReaderFootnote: (await lib.describeEpub(fromReaderFootnote)).kind,
		apkg: apkg.length,
		apkgZip: String.fromCharCode(apkg[0] ?? 0, apkg[1] ?? 0),
		wordsCsv,
		highlightsMd,
		notesRead: {
			onPage: typeof localStorage !== "undefined",
			words: notesRead.words.map((w) => w.word),
			highlights: notesRead.highlights.length,
		},
		version: lib.version,
		functions: lib.describe().functions.map((f) => f.name),
		description: {
			title: description.title,
			kind: description.kind,
			language: description.language,
			chapters: description.chapters.length,
			paragraphs: description.chapters.reduce((n, c) => n + c.paragraphs, 0),
		},
		phases,
		report,
		paired: base64(paired),
		pairedDescription,
		requests: requests.length,
		requestUrl: requests[0],
		costs,
		translated: base64(translated),
		translatedDescription,
		estimate,
		inlineKind: (await lib.describeEpub(inline)).kind,
		plainKind: (await lib.describeEpub(plain)).kind,
		readerKind: (await lib.describeEpub(reader)).kind,
		reader: {
			length: reader.length,
			pairs: (reader.match(/class="pair/g) ?? []).length,
			same: readerAgain === reader,
			withBack: {
				bookId: readerWithBack.match(/<html data-book-id="([^"]*)"/)?.[1],
				back: (
					readerWithBack.match(
						/<header class="bar"[^>]*>\s*<button id="bt-back"[^>]*>/,
					) ?? []
				).length,
				plainHasBack: reader.includes('id="bt-back"'),
				download: (
					readerWithBack.match(
						/<div id="bt-download"[^>]*>[\s\S]*?<\/div><\/div>\s*<\/header>/,
					) ?? []
				).length,
				formats: formatsOf(readerWithBack),
				plainHasDownload: /<div id="bt-download"/.test(reader),
				plainBookFormats: formatsOf(plainReaderSome),
			},
		},
		library: {
			listed,
			coverSize,
			onPage: typeof localStorage !== "undefined",
			loose: loose.map((book) => ({
				id: book.id,
				title: book.title,
				meta: book.meta,
				master: book.master.length === paired.length,
				original: book.original?.length === french.length,
			})),
			looseSaved,
			gotSize: got?.master.length,
			gotOriginal: got?.original?.length,
			matches: got?.master.length === paired.length,
			gone,
			imported: imported.length,
			back: back && {
				title: back.title,
				kind: back.kind,
				meta: back.meta,
				hasOriginal: back.hasOriginal,
			},
		},
		errors: {
			drm: await code(async () => lib.describeEpub(await get("locked.epub"))),
			cancelled: await code(() =>
				lib.pair(french, english, { signal: aborted.signal }),
			),
			key: await code(() =>
				lib.translate(french, {
					provider: "openrouter",
					targetLanguage: "English",
				}),
			),
			format: await code(() =>
				lib.describeEpub(new TextEncoder().encode("<p>not a book</p>")),
			),
		},
	};
}

let server: Server;
let base = "";
let browser: Browser;
let locked: Uint8Array;

before(async () => {
	if (!chrome) {
		return;
	}
	locked = await withEncryption(
		await readFile(fixturePath("bovary.french.epub")),
	);
	const routineModule = `export const run = ${routine.toString()};`;
	const pages: Record<string, [string, string]> = {
		"/page.html": [
			"text/html",
			'<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><title>bundle test</title>',
		],
		"/routine.js": ["text/javascript", routineModule],
		"/worker.js": [
			"text/javascript",
			`import * as lib from "/lib/bitextual.js";
import { run } from "/routine.js";
self.onmessage = async () => {
	try {
		self.postMessage({ ok: await run(lib) });
	} catch (error) {
		self.postMessage({ error: String(error && error.stack || error) });
	}
};`,
		],
	};
	server = createServer(async (request, response) => {
		const path = new URL(request.url ?? "/", "http://x").pathname;
		const own = pages[path];
		if (own) {
			response.writeHead(200, { "Content-Type": own[0] }).end(own[1]);
			return;
		}
		try {
			const body =
				path === "/fixtures/locked.epub"
					? locked
					: path.startsWith("/fixtures/")
						? await readFile(fixturePath(path.slice("/fixtures/".length)))
						: path.startsWith("/lib/")
							? await readFile(join(dist, path))
							: undefined;
			if (body == null) {
				throw new Error("not found");
			}
			const types: Record<string, string> = {
				".js": "text/javascript",
				".wasm": "application/wasm",
			};
			response.writeHead(200, {
				"Content-Type": types[extname(path)] ?? "application/octet-stream",
			});
			response.end(body);
		} catch {
			response.writeHead(404).end();
		}
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/`;
	browser = await chromium.launch({ executablePath: chrome });
});

after(async () => {
	await browser?.close();
	server?.close();
});

async function withEncryption(epub: Uint8Array): Promise<Uint8Array> {
	const zip = await JSZip.loadAsync(epub);
	const page = Object.keys(zip.files).find((name) => /\.x?html?$/.test(name));
	zip.file(
		"META-INF/encryption.xml",
		`<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/><enc:CipherData><enc:CipherReference URI="${page}"/></enc:CipherData></enc:EncryptedData></encryption>`,
	);
	return zip.generateAsync({ type: "uint8array" });
}

async function notes(base64: string): Promise<string[]> {
	const zip = await JSZip.loadAsync(Buffer.from(base64, "base64"));
	const found: string[] = [];
	for (const name of Object.keys(zip.files).sort()) {
		if (name.includes(".bitextual-notes.")) {
			const text = (await zip.file(name)?.async("string")) ?? "";
			found.push(...(text.match(/<aside[\s\S]*?<\/aside>/g) ?? []));
		}
	}
	return found;
}

async function check(outcome: Outcome): Promise<void> {
	assert.match(outcome.version, /^[0-9a-f]{40}$|^\d+\.\d+\.\d+$/);
	assert.deepEqual(outcome.functions, [
		"describeEpub",
		"pair",
		"translate",
		"estimate",
		"convert",
		"takeApart",
		"readerNotes",
		"exportWords",
		"exportHighlights",
		"readerHtml",
		"library",
	]);

	// taken apart: the original and the translation, each a book of its own
	assert.equal(outcome.apart.original, "plain");
	assert.equal(outcome.apart.translation.kind, "plain");
	assert.equal(outcome.apart.translation.language, "en");
	assert.ok(outcome.apart.translation.chapters.length > 10);
	assert.ok(outcome.someChapters >= 1 && outcome.someChapters <= 3);
	// a web reader: its sections are its chapters, and it makes EPUBs again
	assert.ok(outcome.readerChapters > 10);
	assert.equal(outcome.readerTranslationLanguage, "en");
	assert.equal(outcome.fromReader.kind, "plain");
	assert.equal(outcome.fromReader.language, "en");
	assert.ok(outcome.fromReader.chapters.length >= 1);
	assert.equal(outcome.fromReaderFootnote, "footnote");
	// looked-up words and highlights
	assert.equal(outcome.apkgZip, "PK");
	assert.ok(outcome.apkg > 500);
	assert.match(outcome.wordsCsv, /^\ufeffword,language,definition/);
	assert.match(outcome.wordsCsv, /bonheur,fr,noun: happiness/);
	assert.match(
		outcome.highlightsMd,
		/^# Bovary[\s\S]*## I\n\n> Nous\n\nfirst word\n/,
	);
	assert.deepEqual(outcome.notesRead, {
		onPage: outcome.notesRead.onPage,
		words: outcome.notesRead.onPage ? ["bonheur"] : [],
		highlights: 0,
	});
	assert.equal(outcome.description.kind, "plain");
	assert.equal(outcome.description.language, "fr");
	assert.match(outcome.description.title, /Bovary/);
	assert.ok(outcome.description.chapters > 10);
	assert.ok(outcome.description.paragraphs > 1000);

	assert.ok(outcome.phases.includes("Reading both books"));
	assert.match(outcome.report[0] ?? "", /passages matched with a translation/);
	const paired = await notes(outcome.paired);
	assert.ok(paired.length > 1000, `${paired.length} translations`);
	assert.equal(outcome.pairedDescription.kind, "footnote");
	assert.equal(outcome.pairedDescription.translationLanguage, "en");
	assert.equal(outcome.pairedDescription.machine, false);

	assert.equal(
		outcome.requestUrl,
		"https://openrouter.ai/api/v1/chat/completions",
	);
	assert.equal(outcome.requests, 1);
	assert.equal(outcome.costs, 0.001);
	const translated = await notes(outcome.translated);
	assert.equal(translated.length, 3);
	assert.ok(translated.every((note) => /Stub translation/.test(note)));
	assert.equal(outcome.translatedDescription.machine, true);
	assert.equal(outcome.translatedDescription.translationLanguage, "en");
	assert.ok(outcome.estimate.paragraphs > 0);
	assert.ok(outcome.estimate.minutes >= 1);
	assert.ok((outcome.estimate.dollars ?? 0) > 0);

	assert.equal(outcome.inlineKind, "inline");
	assert.equal(outcome.plainKind, "plain");
	assert.equal(outcome.readerKind, "reader-html");
	assert.ok(outcome.reader.pairs > 1000);
	assert.ok(outcome.reader.same);
	assert.equal(outcome.reader.withBack.bookId, "a&quot;b");
	assert.equal(outcome.reader.withBack.back, 1);
	assert.equal(outcome.reader.withBack.plainHasBack, false);
	assert.equal(outcome.reader.withBack.download, 1);
	assert.deepEqual(outcome.reader.withBack.formats, [
		"footnote",
		"inline",
		"plain",
		"translation",
		"pdf",
		"reader-html",
		"original",
	]);
	assert.equal(outcome.reader.withBack.plainHasDownload, false);
	// a book without translations: no "footnote", "inline" or "translation", only what was asked
	assert.deepEqual(outcome.reader.withBack.plainBookFormats, ["pdf"]);

	const { library } = outcome;
	assert.equal(library.listed?.kind, "footnote");
	assert.equal(library.listed?.hasOriginal, true);
	assert.deepEqual(library.listed?.meta, { from: "test" });
	assert.equal(library.listed?.cover, "data:image/jpeg;base64");
	assert.ok(
		library.coverSize > 1000 && library.coverSize <= 20_500,
		`cover: ${library.coverSize} characters`,
	);
	assert.deepEqual(
		library.listed?.position,
		library.onPage ? { chapter: "Chapter 2", percent: 37 } : undefined,
	);
	assert.deepEqual(library.loose, [
		{
			id: "loose-1",
			title: "Loose Bovary",
			meta: { kept: false },
			master: true,
			original: true,
		},
	]);
	assert.equal(library.looseSaved, false);
	assert.ok(library.matches);
	assert.ok((library.gotOriginal ?? 0) > 0);
	assert.equal(library.gone, false);
	assert.equal(library.imported, 1);
	assert.deepEqual(library.back, {
		title: "Bovary (bundle test)",
		kind: "footnote",
		meta: { from: "test" },
		hasOriginal: true,
	});

	assert.match(outcome.errors.drm, /^drm: This book is DRM-protected/);
	assert.match(outcome.errors.cancelled, /^cancelled: /);
	assert.match(outcome.errors.key, /^key: OpenRouter needs an API key/);
	assert.match(outcome.errors.format, /^format: /);
}

test(
	"the bundle on a page",
	{ skip: !chrome && "no Chromium", timeout: 600_000 },
	async () => {
		const page = await browser.newPage();
		const problems: string[] = [];
		page.on("pageerror", (error) => problems.push(error.message));
		// hunalign's progress lines stay out of the console
		page.on("console", (message) => {
			if (message.type() === "error") {
				problems.push(
					`${message.text()} ${message.location().url ?? ""}`.trim(),
				);
			}
		});
		await page.goto(`${base}page.html`);
		const outcome = (await page.evaluate(async () => {
			const lib = await import("/lib/bitextual.js" as string);
			const { run } = await import("/routine.js" as string);
			return run(lib);
		})) as Outcome;
		await check(outcome);
		assert.deepEqual(problems, []);
		await page.close();
	},
);

test(
	"the bundle in a module Worker",
	{ skip: !chrome && "no Chromium", timeout: 600_000 },
	async () => {
		const page = await browser.newPage();
		await page.goto(`${base}page.html`);
		const result = (await page.evaluate(
			() =>
				new Promise((resolve) => {
					const worker = new Worker("/worker.js", { type: "module" });
					worker.onmessage = (event) => resolve(event.data);
					worker.onerror = (event) => resolve({ error: event.message });
					worker.postMessage("go");
				}),
		)) as { ok?: Outcome; error?: string };
		assert.equal(result.error, undefined);
		await check(result.ok as Outcome);
		await page.close();
	},
);

/** The reader's inline scripts and styles, as CSP hash sources. */
function inlineHashes(html: string): { scripts: string[]; styles: string[] } {
	const hashes = (tag: string) => [
		...new Set(
			[
				...html.matchAll(
					new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "g"),
				),
			].map(
				([, body]) =>
					`'sha256-${createHash("sha256")
						.update(body ?? "", "utf8")
						.digest("base64")}'`,
			),
		),
	];
	return { scripts: hashes("script"), styles: hashes("style") };
}

test("readerCsp covers every inline script and style of the reader", async () => {
	const lib = (await import(
		join(dist, "lib/bitextual.js")
	)) as typeof Bitextual;
	const french = await readFile(fixturePath("bovary.french.epub"));
	assert.equal(lib.readerCsp.scripts.length, 1);
	assert.equal(lib.readerCsp.styles.length, 1);
	for (const reader of [
		await lib.readerHtml(french),
		await lib.readerHtml(french, { bookId: "x", back: true }),
		await lib.readerHtml(french, { back: true, download: true }),
		await lib.readerHtml(french, { download: { formats: ["pdf"] } }),
	]) {
		assert.deepEqual(inlineHashes(reader), lib.readerCsp);
		assert.doesNotMatch(reader, /\son[a-z]+="/);
	}
});

test(
	"the reader in a frame under a policy of readerCsp: back button, download menu and reading position",
	{ skip: !chrome && "no Chromium", timeout: 600_000 },
	async () => {
		const lib = (await import(
			join(dist, "lib/bitextual.js")
		)) as typeof Bitextual;
		const policy = [
			"default-src 'none'",
			`script-src 'self' 'wasm-unsafe-eval' ${lib.readerCsp.scripts.join(" ")}`,
			`style-src ${lib.readerCsp.styles.join(" ")}`,
			"img-src data: blob:",
			"connect-src 'self'",
			"frame-src blob:",
		].join("; ");
		const page = await browser.newPage();
		const problems: string[] = [];
		page.on("console", (message) => {
			if (/Refused|Content Security Policy/i.test(message.text())) {
				problems.push(
					`${message.text()} ${message.location().url ?? ""}`.trim(),
				);
			}
		});
		page.on("pageerror", (error) => problems.push(error.message));
		await page.route(`${base}csp.html`, (route) =>
			route.fulfill({
				contentType: "text/html",
				headers: { "Content-Security-Policy": policy },
				body: '<!doctype html><meta charset="utf-8"><title>csp</title><iframe id="f" width="900" height="700"></iframe>',
			}),
		);
		await page.goto(`${base}csp.html`);
		await page.evaluate(async () => {
			const lib = await import("/lib/bitextual.js" as string);
			const epub = new Uint8Array(
				await (await fetch("/fixtures/bovary.french.epub")).arrayBuffer(),
			);
			const html: string = await lib.readerHtml(epub, {
				bookId: "csp-test",
				back: true,
				download: true,
			});
			const frame = document.getElementById("f") as HTMLIFrameElement;
			const loaded = new Promise((resolve) => {
				frame.onload = resolve;
			});
			frame.src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
			await loaded;
			const seen = window as unknown as {
				closes: number;
				downloads: unknown[];
			};
			seen.closes = 0;
			seen.downloads = [];
			window.addEventListener("message", (event) => {
				if (event.data === "close") {
					seen.closes += 1;
				} else {
					seen.downloads.push(event.data);
				}
			});
		});
		const frame = page.frames().find((each) => each.url().startsWith("blob:"));
		assert.ok(frame);
		// the style applied: the toolbar is sticky; the script ran: the back button answers
		assert.equal(
			await frame.evaluate(
				() =>
					getComputedStyle(document.querySelector(".bar") as Element).position,
			),
			"sticky",
		);
		assert.equal(await frame.getAttribute("#bt-back", "aria-label"), "Back");
		await frame.click("#bt-back");
		await page.keyboard.press("Escape");
		await page.waitForFunction(
			() => (window as unknown as { closes: number }).closes > 0,
		);
		assert.equal(
			await page.evaluate(
				() => (window as unknown as { closes: number }).closes,
			),
			1,
		);
		// the download menu: closed, opens on its button, posts the chosen format
		assert.equal(await frame.isVisible("#bt-dl-menu"), false);
		await frame.click("#bt-dl-toggle");
		assert.equal(await frame.isVisible("#bt-dl-menu"), true);
		assert.equal(
			await frame.getAttribute("#bt-dl-toggle", "aria-expanded"),
			"true",
		);
		// a plain book: no "inline" or "plain"
		assert.deepEqual(
			await frame.$$eval("#bt-dl-menu button", (buttons) =>
				buttons.map((button) => button.textContent),
			),
			[
				"EPUB",
				"PDF",
				"Web page (.html)",
				"Original file",
				"Only some chapters…",
				"Audiobook (MP3)… Choose a voice first",
			],
		);
		await frame.click('#bt-dl-menu button[data-format="pdf"]');
		await page.waitForFunction(
			() =>
				(window as unknown as { downloads: unknown[] }).downloads.length > 0,
		);
		assert.deepEqual(
			await page.evaluate(
				() => (window as unknown as { downloads: unknown[] }).downloads,
			),
			[{ type: "download", format: "pdf", paragraphBreaks: "lines" }],
		);
		assert.equal(await frame.isVisible("#bt-dl-menu"), false);
		// reading on: the reader keeps its place under the id, and the library says where
		await frame.evaluate(() => {
			// halfway: a place near the start can round to 0%
			const chapters = document.querySelectorAll("section.chapter");
			chapters[Math.floor(chapters.length / 2)]?.scrollIntoView();
			window.dispatchEvent(new Event("scroll"));
		});
		// (a place kept on load is at the start: wait for the scrolled one;
		// waitForFunction doesn't wait for an async function's answer)
		const where = () =>
			page.evaluate(async () => {
				const lib = await import("/lib/bitextual.js" as string);
				return lib.readingPosition("csp-test");
			});
		let position = await where();
		for (let i = 0; i < 150 && !(position?.percent > 0); i++) {
			await page.waitForTimeout(200);
			position = await where();
		}
		assert.equal(typeof position?.percent, "number");
		assert.ok(position.percent > 0);
		assert.equal(typeof position.chapter, "string");
		assert.deepEqual(problems, []);
		await page.close();
	},
);
