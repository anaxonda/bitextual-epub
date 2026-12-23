// The built website, driven in a headless Chromium: a published
// translation is aligned on the page and must match the command line's
// output exactly; a machine translation runs against a stand-in provider.

import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { dirname, extname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	alignBooks,
	bilingualEpubFromAlignment,
} from "@bitextual/core/pipeline.ts";
import { fixturePath } from "@bitextual/test/util.ts";
import JSZip from "jszip";
import { type Browser, chromium, type Page } from "playwright-core";

const dist = join(dirname(dirname(fileURLToPath(import.meta.url))), "dist");
const chrome = [
	process.env["CHROME_PATH"],
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/usr/bin/google-chrome",
].find((path) => path && existsSync(path));

let server: Server;
let base = "";
let browser: Browser;

before(async () => {
	if (!chrome) {
		return;
	}
	server = createServer(async (request, response) => {
		const path = new URL(request.url ?? "/", "http://x").pathname;
		try {
			const body = await readFile(
				join(dist, path === "/" ? "index.html" : path),
			);
			const types: Record<string, string> = {
				".html": "text/html",
				".js": "text/javascript",
				".css": "text/css",
				".wasm": "application/wasm",
				".png": "image/png",
				".svg": "image/svg+xml",
				".webmanifest": "application/manifest+json",
			};
			response.writeHead(200, {
				"Content-Type": types[extname(path || ".html")] ?? "text/html",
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

async function openPage(): Promise<{ page: Page; problems: string[] }> {
	const page = await browser.newPage();
	const problems: string[] = [];
	page.on("pageerror", (error) => problems.push(error.message));
	page.on("console", (message) => {
		if (/Content Security Policy|Refused to/.test(message.text())) {
			problems.push(message.text());
		}
	});
	await page.goto(base);
	return { page, problems };
}

async function notesOf(epub: Uint8Array | Buffer): Promise<string[]> {
	const zip = await JSZip.loadAsync(epub);
	const notes: string[] = [];
	for (const name of Object.keys(zip.files).sort()) {
		if (name.includes(".bitextual-notes.")) {
			const text = (await zip.file(name)?.async("string")) ?? "";
			notes.push(...(text.match(/<aside[\s\S]*?<\/aside>/g) ?? []));
		}
	}
	return notes;
}

test(
	"aligning on the page gives the command line's book",
	{ skip: !chrome && "no Chromium", timeout: 300_000 },
	async () => {
		const { page, problems } = await openPage();
		await page.setInputFiles("#original", fixturePath("bovary.french.epub"));
		await page.setInputFiles(
			"#translation",
			fixturePath("bovary.english.epub"),
		);
		await page.click("#make");
		await page.waitForSelector("#result-box:not([hidden])", {
			timeout: 240_000,
		});
		const [download] = await Promise.all([
			page.waitForEvent("download"),
			page.click("#download"),
		]);
		const fromPage = await readFile((await download.path()) as string);

		const books = await alignBooks(
			await readFile(fixturePath("bovary.french.epub")),
			await readFile(fixturePath("bovary.english.epub")),
			async (target, source) => {
				try {
					return await readFile(
						fileURLToPath(
							import.meta.resolve(
								`@bitextual/core/dictionaries/${target}-${source}.dic`,
							),
						),
					);
				} catch {
					return undefined;
				}
			},
		);
		const { epub: expected } = await bilingualEpubFromAlignment(
			books,
			"footnotes",
		);
		const [pageNotes, expectedNotes] = await Promise.all([
			notesOf(fromPage),
			notesOf(expected),
		]);
		assert.ok(expectedNotes.length > 2500);
		assert.deepEqual(pageNotes, expectedNotes);
		// and it is kept in My books
		assert.match((await page.textContent("#saved")) ?? "", /Saved to My books/);
		assert.equal((await page.$$("#lib-list .book")).length, 1);

		// the reader opens on the page under the site's security policy
		await page.click("#open-reader");
		const frame = await (
			await page.waitForSelector("#reader-frame")
		).contentFrame();
		await frame?.waitForSelector(".pair");
		assert.ok(((await frame?.$$(".pair")) ?? []).length > 2500);
		assert.deepEqual(problems, []);
	},
);

test(
	"machine translation of chosen chapters",
	{ skip: !chrome && "no Chromium", timeout: 300_000 },
	async () => {
		const { page, problems } = await openPage();
		let requests = 0;
		await page
			.context()
			.route("https://openrouter.ai/api/v1/chat/completions", async (route) => {
				requests += 1;
				const body = JSON.parse(route.request().postData() ?? "{}");
				const user = JSON.parse(body.messages.at(-1).content) as {
					items: Array<{ id: string }>;
				};
				const content = JSON.stringify({
					translations: user.items.map(({ id }) => ({ id, text: `EN ${id}` })),
					story_so_far: "",
					new_terms: [],
				});
				await route.fulfill({
					contentType: "application/json",
					headers: { "access-control-allow-origin": "*" },
					body: JSON.stringify({
						choices: [{ message: { content } }],
						usage: { cost: 0.001 },
					}),
				});
			});
		await page.click('#source-seg [data-value="machine"]');
		await page.setInputFiles("#original", fixturePath("bovary.french.epub"));
		await page.waitForSelector("#chapters li[data-number]", {
			timeout: 120_000,
		});
		await page.fill("#key", "sk-or-test");
		await page.press("#key", "Tab");
		// click 3, shift-click 6 (3–6), Ctrl-click 4 (off again)
		await page.click("#select-none");
		await page.click('#chapters li[data-number="3"]');
		await page.click('#chapters li[data-number="6"]', { modifiers: ["Shift"] });
		await page.click('#chapters li[data-number="4"]', {
			modifiers: ["Control"],
		});
		const chosen = await page.$$eval(
			'#chapters li[aria-checked="true"]',
			(items) => items.map((item) => Number(item.getAttribute("data-number"))),
		);
		assert.deepEqual(chosen, [3, 5, 6]);
		assert.match(
			(await page.textContent("#estimate")) ?? "",
			/^3 of \d+ chapters · \d+ paragraphs/,
		);

		// a trial translates the start of the chosen chapters, not of the book
		await page.click("#trial");
		await page.waitForSelector("#result-box:not([hidden])", {
			timeout: 240_000,
		});
		const trial = (await page.textContent("#summary")) ?? "";
		const trialCount = Number(trial.match(/(\d+) paragraphs? translated/)?.[1]);
		assert.ok(trialCount > 0 && trialCount <= 30, trial);

		await page.click("#make");
		await page.waitForSelector(
			"#result-box:not([hidden]), #error:not([hidden])",
			{ timeout: 240_000 },
		);
		assert.equal(
			await page.$eval("#error", (element) => (element as HTMLElement).hidden),
			true,
		);
		const [download] = await Promise.all([
			page.waitForEvent("download"),
			page.click("#download"),
		]);
		const notes = await notesOf(
			await readFile((await download.path()) as string),
		);
		assert.ok(notes.length > 20 && notes.length < 120, `${notes.length} notes`);
		assert.ok(
			notes.every((note) => /bitextual-machine-translation/.test(note)),
		);
		assert.ok(requests > 0);
		assert.deepEqual(problems, []);
	},
);

test(
	"a published translation with its gaps machine-translated",
	{ skip: !chrome && "no Chromium", timeout: 300_000 },
	async () => {
		const { page, problems } = await openPage();
		let requests = 0;
		await page
			.context()
			.route("https://openrouter.ai/api/v1/chat/completions", async (route) => {
				requests += 1;
				const body = JSON.parse(route.request().postData() ?? "{}");
				const user = JSON.parse(body.messages.at(-1).content) as {
					items: Array<{ id: string }>;
				};
				const content = JSON.stringify({
					translations: user.items.map(({ id }) => ({ id, text: `MT ${id}` })),
					story_so_far: "",
					new_terms: [],
				});
				await route.fulfill({
					contentType: "application/json",
					headers: { "access-control-allow-origin": "*" },
					body: JSON.stringify({
						choices: [{ message: { content } }],
						usage: { cost: 0.0004 },
					}),
				});
			});
		await page.setInputFiles("#original", fixturePath("bovary.french.epub"));
		await page.setInputFiles(
			"#translation",
			fixturePath("bovary.english.epub"),
		);
		assert.equal(await page.isHidden("#model-panel"), true);
		await page.check("#fill");
		// a ticked box the browser restores on reload shows the settings too
		await page.reload();
		await page.evaluate(() => {
			(document.getElementById("fill") as HTMLInputElement).checked = true;
			window.dispatchEvent(new PageTransitionEvent("pageshow"));
		});
		assert.equal(await page.isVisible("#model-panel"), true);
		await page.setInputFiles("#original", fixturePath("bovary.french.epub"));
		await page.setInputFiles(
			"#translation",
			fixturePath("bovary.english.epub"),
		);
		assert.equal(await page.isVisible("#model-panel"), true);
		assert.equal(await page.isHidden("#target-row"), true);
		// no key yet: nothing to make, and the page says why
		assert.equal(await page.isDisabled("#make"), true);
		assert.match(
			(await page.textContent("#needs")) ?? "",
			/uses a language model: connect OpenRouter or paste an API key/,
		);
		assert.equal(
			await page.$eval("#key-box", (box) => box.classList.contains("missing")),
			true,
		);
		await page.selectOption("#fill-which", "all");
		await page.fill("#key", "sk-or-test");
		await page.press("#key", "Tab");
		assert.equal(await page.isHidden("#needs"), true);
		await page.click("#make");
		await page.waitForSelector(
			"#result-box:not([hidden]), #error:not([hidden])",
			{ timeout: 240_000 },
		);
		assert.equal(
			await page.$eval("#error", (element) => (element as HTMLElement).hidden),
			true,
		);
		assert.match(
			(await page.textContent("#summary")) ?? "",
			/\d+ paragraphs? the translation lacked machine-translated/,
		);
		const [download] = await Promise.all([
			page.waitForEvent("download"),
			page.click("#download"),
		]);
		const notes = await notesOf(
			await readFile((await download.path()) as string),
		);
		const machine = notes.filter((note) =>
			/bitextual-machine-translation/.test(note),
		);
		assert.ok(requests > 0);
		assert.ok(machine.length > 0, "some notes machine-translated");
		assert.ok(notes.length - machine.length > 2500, "published notes kept");
		assert.deepEqual(problems, []);
	},
);

test(
	"My books: keeping, reading, converting, moving and offline",
	{ skip: !chrome && "no Chromium", timeout: 300_000 },
	async () => {
		const { createTranslatedEpub } = await import(
			"@bitextual/core/bilingual-epub.ts"
		);
		const { readBookForTranslation } = await import("@bitextual/core/book.ts");
		const { createReaderHtml } = await import("@bitextual/core/reader.ts");
		const book = await readBookForTranslation(
			await readFile(fixturePath("bovary.french.epub")),
		);
		const epub = await createTranslatedEpub(
			book.bytes.slice(0),
			book.spine,
			book.units,
			book.units.map((_, i) => (i % 2 ? `EN ${i}.` : "")),
			"en",
			"footnotes",
			{ machineTranslation: true },
		);
		// a web reader made by an older version: another script, fewer buttons
		const current = await createReaderHtml(epub);
		const old = current
			.slice(0, current.lastIndexOf("<script>"))
			.concat("<script>window.old=1</script></body></html>")
			.replace(
				/<button id="define".*?<\/button><button id="lookup-settings".*?<\/button>/u,
				"",
			)
			// older files had separate size and theme buttons
			.replace(
				/<button id="text-settings".*?<\/button>/u,
				'<button id="font-down">A−</button><button id="font-up">A+</button><button id="theme">◐</button>',
			)
			.replace(/<title>[^<]*<\/title>/u, "<title>Older reader</title>");

		const { page, problems } = await openPage();
		page.on("dialog", (dialog) => void dialog.accept());
		await page.setInputFiles("#lib-open", {
			name: "bovary.epub",
			mimeType: "application/epub+zip",
			buffer: Buffer.from(epub),
		});
		await page.waitForSelector("#lib-list .book");
		await page.reload();
		await page.waitForSelector("#lib-list .book");
		assert.match(
			(await page.textContent("#lib-list .book")) ?? "",
			/Bovary[\s\S]*French → English[\s\S]*machine translation/,
		);

		// read it, and the place is remembered
		await page.click("#lib-list .book button:has-text('Read')");
		const frame = page.frameLocator("#reader-frame");
		await frame.locator(".pair").first().waitFor();
		assert.ok((await frame.locator(".pair").count()) > 1000);
		// the reader's Download menu offers this book's formats and saves one
		await frame.locator("#bt-dl-toggle").click();
		assert.deepEqual(
			await frame
				.locator("#bt-dl-menu button")
				.evaluateAll((buttons) =>
					buttons.map((button) => button.getAttribute("data-format")),
				),
			// as its row in My books: the EPUB it came from is kept too
			[
				"footnote",
				"inline",
				"plain",
				"translation",
				"reader-html",
				"original",
				null,
				null, // Only some chapters…
			],
		);
		const [fromReader] = await Promise.all([
			page.waitForEvent("download"),
			frame.locator('#bt-dl-menu button[data-format="inline"]').click(),
		]);
		assert.match(fromReader.suggestedFilename(), /\.inline\.epub$/);
		// the translation alone, from the same menu
		await frame.locator("#bt-dl-toggle").click();
		const [translationOnly] = await Promise.all([
			page.waitForEvent("download"),
			frame.locator('#bt-dl-menu button[data-format="translation"]').click(),
		]);
		assert.match(translationOnly.suggestedFilename(), /\.translation\.epub$/);
		await frame
			.locator(".pair")
			.nth(1500)
			.evaluate((pair) => pair.scrollIntoView());
		await page.waitForTimeout(400);
		await page.click("#close-reader");
		await page.waitForFunction(() =>
			/\d+%/.test(
				document.querySelector("#lib-list .book-where")?.textContent ?? "",
			),
		);

		// download it inline
		await page.click("#lib-list .book button:has-text('Download')");
		await page.selectOption("#lib-list .book-download select", "inline");
		const [download] = await Promise.all([
			page.waitForEvent("download"),
			page.click("#lib-list .book-download button"),
		]);
		const inline = await JSZip.loadAsync(
			await readFile((await download.path()) as string),
		);
		let translations = 0;
		for (const name of Object.keys(inline.files)) {
			const text = (await inline.file(name)?.async("string")) ?? "";
			assert.ok(!text.includes("bitextual-note-ref"), name);
			translations += (text.match(/bitextual-inline-translation/g) ?? [])
				.length;
		}
		assert.ok(translations > 1000, `${translations} inline translations`);

		// an older reader file gets today's script and buttons
		await page.setInputFiles("#lib-open", {
			name: "older.html",
			mimeType: "text/html",
			buffer: Buffer.from(old),
		});
		await page.waitForFunction(
			() => document.querySelectorAll("#lib-list .book").length === 2,
		);
		await page.click(
			"#lib-list .book:has-text('Older reader') button:has-text('Read')",
		);
		await frame.locator("#define svg").waitFor();
		await frame.locator("#text-settings").waitFor();
		assert.equal(await frame.locator("#font-down, #theme").count(), 0);
		await page.click("#close-reader");

		// everything as one file, opened in another browser
		const [backup] = await Promise.all([
			page.waitForEvent("download"),
			page.click("#lib-export"),
		]);
		const other = await openPage();
		await other.page.setInputFiles(
			"#lib-open",
			(await backup.path()) as string,
		);
		await other.page.waitForFunction(
			() => document.querySelectorAll("#lib-list .book").length === 2,
		);
		await other.page.close();

		// offline, once visited
		await page.evaluate(() => navigator.serviceWorker.ready);
		await page.reload();
		await page.context().setOffline(true);
		await page.reload();
		await page.waitForSelector("#lib-list .book");
		await page.click(
			"#lib-list .book:has-text('Bovary') button:has-text('Read')",
		);
		await frame.locator(".pair").first().waitFor();
		await page.click("#close-reader");
		await page.context().setOffline(false);

		// turned off: nothing kept
		await page.click("#lib-keep");
		await page.waitForFunction(
			() => document.querySelectorAll("#lib-list .book").length === 0,
		);
		await page.reload();
		assert.equal((await page.$$("#lib-list .book")).length, 0);
		assert.equal(await page.isChecked("#lib-keep"), false);
		assert.deepEqual(problems, []);
	},
);

test(
	"the reader a page at a time",
	{ skip: !chrome && "no Chromium", timeout: 300_000 },
	async () => {
		const { createTranslatedEpub } = await import(
			"@bitextual/core/bilingual-epub.ts"
		);
		const { readBookForTranslation } = await import("@bitextual/core/book.ts");
		const { createReaderHtml } = await import("@bitextual/core/reader.ts");
		const book = await readBookForTranslation(
			await readFile(fixturePath("bovary.french.epub")),
		);
		const epub = await createTranslatedEpub(
			book.bytes.slice(0),
			book.spine,
			book.units,
			book.units.map((_, i) => `EN ${i}.`),
			"en",
			"footnotes",
			{ machineTranslation: true },
		);
		const html = await createReaderHtml(epub);
		const { page, problems } = await openPage();
		await page.setViewportSize({ width: 1280, height: 860 });
		await page.setInputFiles("#lib-open", {
			name: "paged.html",
			mimeType: "text/html",
			buffer: Buffer.from(html),
		});
		await page.waitForSelector("#lib-list .book");
		const read = () => page.click("#lib-list .book button:has-text('Read')");
		await read();
		const frame = page.frameLocator("#reader-frame");
		await frame.locator(".pair").first().waitFor();
		await frame.locator("main").click({ position: { x: 500, y: 300 } });
		const status = frame.locator("#pgstat span");
		const shown = () =>
			frame
				.locator(".pg")
				.evaluateAll((items) => items.map((item) => item.id).join(" "));

		// G turns pages on; the arrow keys turn them, across chapters
		await page.keyboard.press("g");
		await status.waitFor();
		const seen = new Set<string>();
		for (let i = 0; i < 12; i++) {
			await page.keyboard.press("ArrowRight");
			seen.add(`${await status.textContent()} ${await shown()}`);
		}
		assert.equal(seen.size, 12);
		assert.match((await status.textContent()) ?? "", / · page \d+/);
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("ArrowRight");
		const here = `${await status.textContent()} ${await shown()}`;
		assert.ok(seen.has(here));
		// only this page's paragraphs show, and they fit on it
		const fits = await frame.locator(".pgnow").evaluate((section) => {
			const bottom = section.getBoundingClientRect().bottom;
			return [...section.querySelectorAll(".pg:not(.pgbot)")].every(
				(item) => item.getBoundingClientRect().bottom <= bottom + 1,
			);
		});
		assert.ok(fits);
		assert.equal(
			await frame.locator("main").evaluate((main) => main.scrollWidth),
			await frame.locator("main").evaluate((main) => main.clientWidth),
		);

		// the place survives closing and reopening the book
		await page.click("#close-reader");
		await read();
		await status.waitFor();
		assert.equal(`${await status.textContent()} ${await shown()}`, here);

		// facing pages: originals on the left, their translations on the right
		await frame.locator("#view-btn").click();
		await frame.locator('.seg button[data-layout="facing"]').click();
		await page.keyboard.press("Escape");
		const spread = await frame.locator(".pg.pair").evaluateAll((pairs) =>
			pairs.map((pair) => {
				const [src, tgt] = [...pair.children].map((x) =>
					x.getBoundingClientRect(),
				);
				// a side already finished on the previous page is left out
				return {
					right: src?.width ? src.right : 0,
					left: tgt?.width ? tgt.left : 9999,
				};
			}),
		);
		assert.match(
			await frame
				.locator("body")
				.evaluate((b) => `${b.className} ${innerWidth}`),
			/layout-facing/,
		);
		assert.ok(spread.length > 0, JSON.stringify(spread));
		const gutter = Math.max(...spread.map((x) => x.right));
		assert.ok(
			spread.every((x) => x.left > gutter),
			JSON.stringify(spread),
		);
		await page.keyboard.press("ArrowRight");
		assert.ok((await frame.locator(".pg.pair").count()) > 0);

		// and back to scrolling, at the same paragraph
		const first = (await shown()).split(" ")[0] ?? "";
		await page.keyboard.press("g");
		await frame.locator("#pgstat").waitFor({ state: "hidden" });
		await page.waitForTimeout(500);
		const top = await frame.locator(`[id="${first}"]`).evaluate((el) => {
			const r = el.getBoundingClientRect();
			return r.top < innerHeight && r.bottom > 0;
		});
		assert.ok(top);
		assert.deepEqual(problems, []);
	},
);

/** The EPUB with an encryption.xml listing this algorithm for a page. */
async function withEncryption(
	epub: Buffer,
	algorithm: string,
): Promise<Buffer> {
	const zip = await JSZip.loadAsync(epub);
	const page = Object.keys(zip.files).find((name) => /\.x?html?$/.test(name));
	zip.file(
		"META-INF/encryption.xml",
		`<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="${algorithm}"/><enc:CipherData><enc:CipherReference URI="${page}"/></enc:CipherData></enc:EncryptedData></encryption>`,
	);
	return Buffer.from(await zip.generateAsync({ type: "uint8array" }));
}

/** The reading place saved for the one book in My books. */
function savedPlace(page: Page): Promise<string> {
	return page.evaluate(() => {
		const key = Object.keys(localStorage).find((k) => k.endsWith(":pos"));
		return key ? (localStorage.getItem(key) ?? "") : "";
	});
}

test(
	"any EPUB: read as it is, kept as uploaded, a translation added later",
	{ skip: !chrome && "no Chromium", timeout: 300_000 },
	async () => {
		const french = await readFile(fixturePath("bovary.french.epub"));
		const { page, problems } = await openPage();
		let googled = 0;
		await page
			.context()
			.route(/^https:\/\/translate\.googleapis\.com\//, (route) => {
				googled += 1;
				return route.fulfill({
					contentType: "application/json",
					headers: { "access-control-allow-origin": "*" },
					body: JSON.stringify([
						[["In English, from Google", "x", null, null]],
					]),
				});
			});

		// DRM-protected: refused, with a plain message
		await page.setInputFiles("#lib-open", {
			name: "locked.epub",
			mimeType: "application/epub+zip",
			buffer: await withEncryption(
				french,
				"http://www.w3.org/2001/04/xmlenc#aes128-cbc",
			),
		});
		await page.waitForFunction(() =>
			/DRM-protected and can't be opened/.test(
				document.getElementById("lib-message")?.textContent ?? "",
			),
		);
		assert.equal((await page.$$("#lib-list .book")).length, 0);

		// a plain EPUB opens into My books and reads at once
		await page.setInputFiles("#lib-open", fixturePath("bovary.french.epub"));
		await page.waitForSelector("#lib-list .book");
		assert.match(
			(await page.textContent("#lib-list .book")) ?? "",
			/Bovary[\s\S]*French · no translation/,
		);
		await page.click("#lib-list .book button:has-text('Read')");
		const frame = page.frameLocator("#reader-frame");
		await frame.locator(".pair").first().waitFor();
		assert.ok((await frame.locator(".pair").count()) > 1000);
		assert.equal(await frame.locator(".tgt:not(.none)").count(), 0);
		assert.equal(await frame.locator("html").getAttribute("data-plain"), "");
		await frame.locator("#view-btn").click();
		assert.ok(await frame.locator("#viewset").isVisible());
		assert.equal(
			await frame.locator('.seg[aria-label="Layout"]').isVisible(),
			false,
		);
		await frame.locator("#view-btn").click();

		// a selection, with no translation in the book and no model: Google's,
		// once asked for
		const id = await frame
			.locator(".pair")
			.evaluateAll(
				(pairs) =>
					pairs
						.slice(100)
						.find((pair) =>
							Array.from(pair.querySelector(".src")?.childNodes ?? []).some(
								(node) =>
									node.nodeType === 3 && (node.nodeValue ?? "").length > 30,
							),
						)?.id ?? "",
			);
		await frame.locator(`#${id} .src`).evaluate((source) => {
			const text = Array.from(source.childNodes).find(
				(node) => node.nodeType === 3 && (node.nodeValue ?? "").length > 30,
			) as Text;
			source.scrollIntoView({ block: "center" });
			const range = document.createRange();
			range.setStart(text, 0);
			range.setEnd(text, 25);
			getSelection()?.removeAllRanges();
			getSelection()?.addRange(range);
		});
		await frame.locator("#lk button:has-text('Translate with Google')").click();
		await frame.locator("#lk:has-text('In English, from Google')").waitFor();
		assert.equal(googled, 1);
		await frame
			.locator("main")
			.evaluate(() => getSelection()?.removeAllRanges());

		// read a while, so there is a place to keep
		await frame
			.locator(".pair")
			.nth(1500)
			.evaluate((pair) => pair.scrollIntoView());
		await page.waitForTimeout(800);
		const before = await savedPlace(page);
		assert.match(before, /^p\d+$/);
		const beforeText = (
			(await frame.locator(`#${before} .src`).textContent()) ?? ""
		)
			.replace(/\s+/g, " ")
			.trim()
			.slice(0, 40);
		await page.click("#close-reader");

		// the original, as uploaded
		const original = async () => {
			await page.click("#lib-list .book button:has-text('Download')");
			await page.selectOption("#lib-list .book-download select", "original");
			const [download] = await Promise.all([
				page.waitForEvent("download"),
				page.click("#lib-list .book-download button"),
			]);
			return readFile((await download.path()) as string);
		};
		assert.ok((await original()).equals(french));

		// add a translation: paired with the published one, in place
		await page.click("#lib-list .book button:has-text('Add translation')");
		await page.waitForSelector("#into:not([hidden])");
		assert.equal(await page.isHidden("#drop-original"), true);
		assert.match((await page.textContent("#make")) ?? "", /Save into/);
		await page.setInputFiles(
			"#translation",
			fixturePath("bovary.english.epub"),
		);
		await page.click("#make");
		await page.waitForSelector(
			"#result-box:not([hidden]), #error:not([hidden])",
			{ timeout: 240_000 },
		);
		assert.match((await page.textContent("#saved")) ?? "", /Saved into/);
		assert.equal(await page.isHidden("#into"), true);
		await page.waitForFunction(() =>
			/French → English/.test(
				document.querySelector("#lib-list .book")?.textContent ?? "",
			),
		);
		assert.equal((await page.$$("#lib-list .book")).length, 1);
		const remapped = await savedPlace(page);
		await page.click("#lib-list .book button:has-text('Read')");
		await frame.locator(".pair .tgt:not(.none)").first().waitFor();
		assert.ok((await frame.locator(".pair .tgt:not(.none)").count()) > 1000);
		// the place: the same paragraph, under its new id
		assert.notEqual(remapped, before);
		assert.ok(
			((await frame.locator(`#${remapped} .src`).textContent()) ?? "")
				.replace(/\s+/g, " ")
				.includes(beforeText),
			beforeText,
		);
		await page.click("#close-reader");
		// the original is still the file uploaded
		assert.ok((await original()).equals(french));

		// a book with a translation: machine translation fills its gaps
		let requests = 0;
		await page
			.context()
			.route("https://openrouter.ai/api/v1/chat/completions", async (route) => {
				requests += 1;
				const body = JSON.parse(route.request().postData() ?? "{}");
				const user = JSON.parse(body.messages.at(-1).content) as {
					items: Array<{ id: string }>;
				};
				await route.fulfill({
					contentType: "application/json",
					headers: { "access-control-allow-origin": "*" },
					body: JSON.stringify({
						choices: [
							{
								message: {
									content: JSON.stringify({
										translations: user.items.map(({ id }) => ({
											id,
											text: `MT ${id}`,
										})),
										story_so_far: "",
										new_terms: [],
									}),
								},
							},
						],
						usage: { cost: 0.0001 },
					}),
				});
			});
		await page.click("#lib-list .book button:has-text('Add translation')");
		await page.waitForSelector("#into:not([hidden])");
		await page.click('#source-seg [data-value="machine"]');
		assert.equal(await page.isVisible("#gaps-box"), true);
		assert.equal(await page.isHidden("#chapters-box"), true);
		await page.selectOption("#gaps-which", "all");
		await page.fill("#key", "sk-or-test");
		await page.press("#key", "Tab");
		await page.click("#make");
		await page.waitForSelector(
			"#result-box:not([hidden]), #error:not([hidden])",
			{ timeout: 240_000 },
		);
		assert.equal(await page.isHidden("#error"), true);
		assert.match((await page.textContent("#saved")) ?? "", /Saved into/);
		assert.match(
			(await page.textContent("#summary")) ?? "",
			/machine-translated/,
		);
		assert.ok(requests > 0);
		await page.waitForFunction(() =>
			/machine translation/.test(
				document.querySelector("#lib-list .book")?.textContent ?? "",
			),
		);
		assert.equal((await page.$$("#lib-list .book")).length, 1);
		assert.ok((await original()).equals(french));
		assert.deepEqual(problems, []);
	},
);

test(
	"with keeping books off: files are read, books made and downloaded",
	{ skip: !chrome && "no Chromium", timeout: 300_000 },
	async () => {
		const { page, problems } = await openPage();
		page.on("dialog", (dialog) => void dialog.accept());
		await page.click("#lib-keep");
		await page.waitForFunction(
			() => !(document.getElementById("lib-keep") as HTMLInputElement).checked,
		);
		// a plain EPUB opens straight in the reader
		await page.setInputFiles("#lib-open", fixturePath("bovary.french.epub"));
		const frame = page.frameLocator("#reader-frame");
		await frame.locator(".pair").first().waitFor();
		assert.equal((await page.$$("#lib-list .book")).length, 0);
		await page.click("#close-reader");

		await page.setInputFiles("#original", fixturePath("bovary.french.epub"));
		await page.setInputFiles(
			"#translation",
			fixturePath("bovary.english.epub"),
		);
		await page.click("#make");
		await page.waitForSelector("#result-box:not([hidden])", {
			timeout: 240_000,
		});
		assert.match((await page.textContent("#saved")) ?? "", /Not kept/);
		assert.equal((await page.$$("#lib-list .book")).length, 0);
		await page.selectOption("#result-format", "inline");
		const [download] = await Promise.all([
			page.waitForEvent("download"),
			page.click("#download"),
		]);
		assert.match(download.suggestedFilename(), /\.inline\.epub$/);
		const inline = await JSZip.loadAsync(
			await readFile((await download.path()) as string),
		);
		let translations = 0;
		for (const name of Object.keys(inline.files)) {
			const text = (await inline.file(name)?.async("string")) ?? "";
			translations += (text.match(/bitextual-inline-translation/g) ?? [])
				.length;
		}
		assert.ok(translations > 1000, `${translations} inline translations`);
		// sending, where the browser can't share files: downloaded, with the how-to
		await page.evaluate(() => {
			Object.defineProperty(navigator, "canShare", {
				value: () => false,
				configurable: true,
			});
		});
		await page.selectOption("#result-format", "footnotes");
		const [sent] = await Promise.all([
			page.waitForEvent("download"),
			page.click("#share"),
		]);
		assert.match(sent.suggestedFilename(), /\.epub$/);
		await page.waitForSelector("#send-help[open]");
		assert.equal(await page.isVisible("#send-downloaded"), true);
		assert.equal(
			await page.textContent("#send-file"),
			sent.suggestedFilename(),
		);
		await page.click("#send-help button:has-text('Done')");
		await page.waitForFunction(
			() => !(document.getElementById("send-help") as HTMLDialogElement).open,
		);
		await page.click("#open-reader");
		await frame.locator(".pair .tgt:not(.none)").first().waitFor();
		assert.deepEqual(problems, []);
	},
);

test(
	"Send / Share…: the system's share menu, or a download and the how-to",
	{ skip: !chrome && "no Chromium", timeout: 300_000 },
	async () => {
		const { createTranslatedEpub } = await import(
			"@bitextual/core/bilingual-epub.ts"
		);
		const { readBookForTranslation } = await import("@bitextual/core/book.ts");
		const book = await readBookForTranslation(
			await readFile(fixturePath("bovary.french.epub")),
		);
		const epub = await createTranslatedEpub(
			book.bytes.slice(0),
			book.spine,
			book.units,
			book.units.map((_, i) => (i % 2 ? `EN ${i}.` : "")),
			"en",
			"footnotes",
		);
		const { page, problems } = await openPage();
		// a browser that shares files: what it's handed is recorded
		await page.evaluate(() => {
			const shared: Array<{ title?: string; files: unknown[] }> = [];
			Object.assign(window, { shared });
			Object.defineProperty(navigator, "canShare", {
				value: (data: { files?: File[] }) => (data.files?.length ?? 0) > 0,
				configurable: true,
			});
			Object.defineProperty(navigator, "share", {
				value: async (data: { title?: string; files?: File[] }) => {
					shared.push({
						...(data.title ? { title: data.title } : {}),
						files: (data.files ?? []).map((file) => ({
							name: file.name,
							type: file.type,
							size: file.size,
							isFile: file instanceof File,
						})),
					});
				},
				configurable: true,
			});
		});
		await page.setInputFiles("#lib-open", {
			name: "bovary.epub",
			mimeType: "application/epub+zip",
			buffer: Buffer.from(epub),
		});
		await page.waitForSelector("#lib-list .book");
		await page.click("#lib-list .book button:has-text('Download / Send')");
		await page.click(
			"#lib-list .book-download button:has-text('Send / Share')",
		);
		await page.waitForFunction(
			() => (window as unknown as { shared: unknown[] }).shared.length === 1,
		);
		const [shared] = (await page.evaluate(
			() => (window as unknown as { shared: unknown[] }).shared,
		)) as Array<{
			title: string;
			files: Array<{
				name: string;
				type: string;
				size: number;
				isFile: boolean;
			}>;
		}>;
		assert.equal(shared?.files.length, 1);
		const file = shared?.files[0];
		assert.match(file?.name ?? "", /^Madame-Bovary.*\.epub$/);
		assert.equal(file?.type, "application/epub+zip");
		assert.equal(file?.isFile, true);
		assert.ok((file?.size ?? 0) > 100_000);
		assert.match(shared?.title ?? "", /Bovary/);
		assert.equal(await page.isVisible("#send-help"), false);

		// the inline EPUB, when chosen
		await page.selectOption("#lib-list .book-download select", "inline");
		await page.click(
			"#lib-list .book-download button:has-text('Send / Share')",
		);
		await page.waitForFunction(
			() => (window as unknown as { shared: unknown[] }).shared.length === 2,
		);
		assert.match(
			await page.evaluate(
				() =>
					(
						window as unknown as {
							shared: Array<{ files: Array<{ name: string }> }>;
						}
					).shared[1]?.files[0]?.name ?? "",
			),
			/\.inline\.epub$/,
		);

		// cancelled in the share menu: nothing more happens
		await page.evaluate(() => {
			Object.defineProperty(navigator, "share", {
				value: async () => {
					throw new DOMException("cancelled", "AbortError");
				},
				configurable: true,
			});
		});
		await page.click(
			"#lib-list .book-download button:has-text('Send / Share')",
		);
		await page.waitForFunction(() => {
			const button = document.querySelector<HTMLButtonElement>(
				"#lib-list .book-download button:last-child",
			);
			return (
				button && !button.disabled && button.textContent === "Send / Share…"
			);
		});
		await page.waitForTimeout(200);
		assert.equal(await page.isVisible("#send-help"), false);

		// a browser that can't share files: downloaded, and the how-to shown
		await page.evaluate(() => {
			Object.defineProperty(navigator, "canShare", {
				value: () => false,
				configurable: true,
			});
		});
		await page.selectOption("#lib-list .book-download select", "footnotes");
		const [download] = await Promise.all([
			page.waitForEvent("download"),
			page.click("#lib-list .book-download button:has-text('Send / Share')"),
		]);
		assert.match(download.suggestedFilename(), /\.epub$/);
		await page.waitForSelector("#send-help[open]");
		assert.match(
			(await page.textContent("#send-help")) ?? "",
			/@kindle\.com[\s\S]*Personal Document Settings[\s\S]*Nothing is uploaded/,
		);
		assert.equal(await page.isVisible("#send-big"), false);
		await page.keyboard.press("Escape");
		await page.waitForFunction(
			() => !(document.getElementById("send-help") as HTMLDialogElement).open,
		);
		assert.deepEqual(problems, []);
	},
);
