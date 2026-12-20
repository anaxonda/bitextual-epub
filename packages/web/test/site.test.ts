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

		await page.click('#output-seg [data-value="footnotes"]');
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
