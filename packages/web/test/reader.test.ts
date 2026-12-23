// The web reader opened on its own, from a file (as a downloaded .html is),
// in headless Chromium and Firefox: its Download menu makes every kind of
// EPUB on the page, offline, all chapters or some; highlights, notes and
// looked-up words are kept and listed; the toolbar hides while reading;
// tap to reveal remembers; ? lists the keys.

import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createTranslatedEpub } from "@bitextual/core/bilingual-epub.ts";
import { readBookForTranslation } from "@bitextual/core/book.ts";
import {
	describeEpub,
	inlineToFootnotes,
	upgradeReaderHtml,
} from "@bitextual/core/convert.ts";
import { createReaderHtml } from "@bitextual/core/reader.ts";
import { fixturePath } from "@bitextual/test/util.ts";
import JSZip from "jszip";
import {
	type Browser,
	type BrowserType,
	chromium,
	firefox,
	type Page,
} from "playwright-core";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const chrome = [
	// biome-ignore lint/complexity/useLiteralKeys: tsconfig requires bracket access for index signatures
	process.env["CHROME_PATH"],
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/usr/bin/google-chrome",
].find((path) => path && existsSync(path));
const firefoxPath = (() => {
	try {
		const path = firefox.executablePath();
		return existsSync(path) ? path : undefined;
	} catch {
		return undefined;
	}
})();

let dir = "";
let candide = "";
let bovary = "";
let plain = "";

before(async () => {
	dir = await mkdtemp(join(tmpdir(), "bt-reader-"));
	candide = join(dir, "candide.html");
	await writeFile(
		candide,
		upgradeReaderHtml(
			await readFile(join(root, "static/examples/candide.html"), "utf8"),
		),
	);
	const book = await readBookForTranslation(
		await readFile(fixturePath("bovary.french.epub")),
	);
	const epub = await createTranslatedEpub(
		book.bytes.slice(0),
		book.spine,
		book.units,
		book.units.map((_, i) => (i % 5 === 0 ? "" : `Translation ${i}.`)),
		"en",
		"footnotes",
	);
	bovary = join(dir, "bovary.html");
	await writeFile(bovary, await createReaderHtml(epub));
	plain = join(dir, "plain.html");
	await writeFile(
		plain,
		await createReaderHtml(await readFile(fixturePath("bovary.french.epub"))),
	);
});

after(async () => {
	if (dir) {
		await rm(dir, { recursive: true, force: true });
	}
});

async function opened(
	type: BrowserType,
	executablePath: string | undefined,
	run: (open: (file: string) => Promise<Page>) => Promise<void>,
) {
	const browser: Browser = await type.launch(
		executablePath ? { executablePath } : {},
	);
	const problems: string[] = [];
	try {
		const context = await browser.newContext({
			acceptDownloads: true,
			viewport: { width: 1100, height: 800 },
		});
		await run(async (file) => {
			const page = await context.newPage();
			page.on("pageerror", (error) => problems.push(error.message));
			await page.goto(pathToFileURL(file).href);
			await page.waitForSelector("#bt-dl-toggle");
			return page;
		});
		assert.deepEqual(problems, []);
	} finally {
		await browser.close();
	}
}

/** Silence as an MP3 of this many seconds: 64 kbit/s, 24 kHz, mono. */
function silentMp3(seconds: number): Buffer {
	const frames = Math.max(1, Math.round((seconds * 24_000) / 576));
	const out = Buffer.alloc(frames * 192);
	for (let i = 0; i < frames; i++) {
		out.set([0xff, 0xf3, 0x84, 0xc4], i * 192);
	}
	return out;
}

/** A device with a French and an English voice that only note what they're given. */
function fakeVoices() {
	type Utterance = {
		text: string;
		lang: string;
		onstart?: () => void;
		onend?: () => void;
	};
	const w = window as unknown as Record<string, unknown>;
	const said: { text: string; lang: string }[] = [];
	let now: Utterance | null = null;
	class Said {
		text: string;
		lang = "";
		constructor(text: string) {
			this.text = text;
		}
	}
	const voice = (lang: string) => ({
		name: `Test ${lang.slice(0, 2)}`,
		voiceURI: `Test ${lang.slice(0, 2)}`,
		lang,
		localService: true,
		default: lang === "en-US",
	});
	const synth = {
		get speaking() {
			return now != null;
		},
		pending: false,
		getVoices: () => [voice("fr-FR"), voice("en-US")],
		speak(u: Utterance) {
			now = u;
			said.push({ text: u.text, lang: u.lang });
			u.onstart?.();
		},
		cancel() {
			now = null;
		},
		addEventListener() {},
	};
	Object.defineProperty(window, "speechSynthesis", { value: synth });
	Object.defineProperty(window, "SpeechSynthesisUtterance", { value: Said });
	w["said"] = said;
	w["finish"] = () => {
		const u = now;
		now = null;
		u?.onend?.();
	};
}

async function download(page: Page, click: () => Promise<void>) {
	const [file] = await Promise.all([page.waitForEvent("download"), click()]);
	const path = await file.path();
	return {
		name: file.suggestedFilename(),
		bytes: new Uint8Array(await readFile(path)),
	};
}

async function units(epub: Uint8Array) {
	return (await readBookForTranslation(epub)).units;
}

for (const [name, type, path] of [
	["Chromium", chromium, chrome],
	["Firefox", firefox, firefoxPath],
] as const) {
	const skip = !path && `no ${name}`;

	test(`${name}: read aloud with the device's voices`, { skip }, async () => {
		await opened(type, path, async (open) => {
			const page = await open(candide);
			await page.addInitScript(fakeVoices);
			await page.reload();
			await page.waitForSelector("#bt-listen");
			const said = () =>
				page.evaluate(
					() =>
						(window as unknown as { said: { text: string; lang: string }[] })
							.said,
				);
			const finish = () =>
				page.evaluate(() =>
					(window as unknown as { finish: () => void }).finish(),
				);
			// far-off blocks take their height as they come near: twice, to land on it
			for (let i = 0; i < 3; i++) {
				await page.evaluate(() => {
					document.getElementById("p62")?.scrollIntoView();
					scrollBy(0, -70);
				});
				await page.waitForTimeout(250);
			}
			// the key: the toolbar with the button is hidden after scrolling down
			assert.equal(
				await page.getAttribute("#bt-listen", "aria-label"),
				"Read aloud",
			);
			await page.keyboard.press("l");
			let list = await said();
			assert.equal(list.length, 1);
			assert.equal(list[0]?.lang, "fr-FR");
			assert.match(list[0]?.text ?? "", /^Candide, plus ému encore/);
			await finish();
			list = await said();
			assert.match(list[1]?.text ?? "", /^Le fantôme le regarda/);
			// pause says nothing more; play says the sentence again
			await page.keyboard.press("l");
			await finish();
			assert.equal((await said()).length, 2);
			await page.keyboard.press("l");
			list = await said();
			assert.equal(list[2]?.text, list[1]?.text);
			// the translation, from the same paragraph, in its own language
			await page.click('[data-spk="set"]');
			await page.selectOption("[data-spk-read]", "both");
			for (let i = 0; i < 40 && (await said()).at(-1)?.lang !== "en-US"; i++) {
				await finish();
				await page.waitForTimeout(5);
			}
			assert.equal((await said()).at(-1)?.lang, "en-US");
			assert.deepEqual(
				await page.$$eval(".spk-voices select", (x) =>
					x.map((s) => (s as HTMLSelectElement).value),
				),
				["Test fr", "Test en"],
			);
			// in pages, the page follows the voice
			await page.selectOption("[data-spk-read]", "src");
			await page.keyboard.press("Escape");
			await page.evaluate(() => (document.activeElement as HTMLElement).blur());
			await page.keyboard.press("g");
			await page.waitForTimeout(300);
			const before = await page.textContent("#pgstat span");
			for (let i = 0; i < 60; i++) {
				await finish();
				await page.waitForTimeout(100);
				if ((await page.textContent("#pgstat span")) !== before) {
					break;
				}
			}
			assert.notEqual(await page.textContent("#pgstat span"), before);
			await page.click('[data-spk="close"]');
			assert.equal(await page.isVisible("#bt-player"), false);
		});
	});

	test(
		`${name}: a speech service reads a chapter and makes an audiobook`,
		{
			skip,
			timeout: 90_000,
		},
		async () => {
			await opened(type, path, async (open) => {
				const page = await open(candide);
				page.setDefaultTimeout(8000);
				const asked: { text: string; language: string; voice_id: string }[] =
					[];
				const cors = {
					"access-control-allow-origin": "*",
					"access-control-allow-headers": "*",
				};
				let refuse = 0;
				await page.route("https://api.x.ai/**", async (route) => {
					const request = route.request();
					if (request.method() === "OPTIONS") {
						await route.fulfill({ status: 204, headers: cors });
					} else if (request.url().endsWith("/tts/voices")) {
						await route.fulfill({
							headers: cors,
							json: { voices: [{ voice_id: "ara", name: "Ara" }] },
						});
					} else if (refuse-- > 0) {
						await route.fulfill({ status: 429, headers: cors, body: "{}" });
					} else {
						const body = request.postDataJSON();
						asked.push(body);
						await route.fulfill({
							headers: { ...cors, "content-type": "audio/mpeg" },
							body: silentMp3(body.text.length / 14),
						});
					}
				});
				// greyed out without a key, and says where to put one
				await page.click("#bt-dl-toggle");
				assert.equal(
					await page.getAttribute("[data-audiobook]", "aria-disabled"),
					"true",
				);
				await page.click("[data-audiobook]", { force: true });
				assert.match(
					(await page.textContent(".spk-msg")) ?? "",
					/need a speech key/,
				);
				await page.fill(".spk-key input", "test-key");
				await page.press(".spk-key input", "Tab");
				await page.waitForFunction(() =>
					/^This chapter: /.test(
						document.querySelector(".spk-est")?.textContent ?? "",
					),
				);
				assert.equal(asked.length, 0, "nothing is bought before play");
				await page.click('[data-spk="close"]');
				// a chapter: made as one sound, a busy service asked again
				await page.click("#toc-toggle");
				await page.click('#toc a[href="#c10"]');
				await page.waitForTimeout(600);
				await page.keyboard.press("l");
				await page.waitForFunction(() =>
					/^This chapter: about \$0\.\d\d \(/.test(
						document.querySelector(".spk-est")?.textContent ?? "",
					),
				);
				assert.equal(asked.length, 0);
				refuse = 1;
				await page.click('[data-spk="play"]');
				await page.waitForFunction(
					() =>
						document
							.querySelector('[data-spk="play"]')
							?.getAttribute("aria-label") === "Pause" &&
						(document.querySelector(".spk-msg") as HTMLElement).hidden,
					undefined,
					{ timeout: 20_000 },
				);
				assert.ok(asked.length > 1, JSON.stringify(asked));
				assert.ok(
					asked.every((a) => a.language === "fr" && a.text.length <= 1200),
				);
				assert.match(asked.map((a) => a.text).join(" "), /Candide, plus ému/);
				const paid = asked.length;
				await page.click('[data-spk="play"]');
				// heard again, or moved about in: not bought again
				await page.click('[data-spk="next"]');
				await page.click('[data-spk="play"]');
				await page.waitForTimeout(500);
				await page.click('[data-spk="play"]');
				assert.equal(asked.length, paid);
				await page.click('[data-spk="close"]');
				// the audiobook: that chapter and the next
				await page.click("#bt-dl-toggle");
				await page.click("[data-audiobook]");
				await page.click('#bt-audio [data-all="0"]');
				await page.click('#bt-audio li[data-n="9"]');
				await page.waitForFunction(() =>
					/^Already made/.test(
						document.querySelector("#bt-audio .total")?.textContent ?? "",
					),
				);
				await page.click('#bt-audio li[data-n="10"]');
				await page.waitForFunction(() =>
					/^Cost: .*the rest is already made/.test(
						document.querySelector("#bt-audio .total")?.textContent ?? "",
					),
				);
				const file = await download(page, () =>
					page.click("#bt-audio [data-go]"),
				);
				assert.match(file.name, /\.audiobook\.zip$/);
				const zip = await JSZip.loadAsync(file.bytes);
				const names = Object.keys(zip.files);
				assert.equal(names.length, 2);
				assert.match(names[0] ?? "", /^10 - CHAPITRE IV.*\.mp3$/);
				const mp3 = await zip.file(names[0] ?? "")?.async("uint8array");
				assert.equal(new TextDecoder().decode(mp3?.slice(0, 3)), "ID3");
				assert.ok((mp3?.length ?? 0) > 100_000);
				assert.equal(
					new Set(asked.map((a) => a.text)).size,
					asked.length,
					"no text is bought twice",
				);
			});
		},
	);

	test(
		`${name}: a reader on its own makes every EPUB itself`,
		{ skip, timeout: 300_000 },
		async () => {
			await opened(type, path, async (open) => {
				const page = await open(candide);
				const items = await page.$$eval("#bt-dl-menu button", (buttons) =>
					buttons.map((b) => b.textContent),
				);
				assert.deepEqual(items, [
					"EPUB, translations as popup notes",
					"EPUB, translation under each paragraph",
					"EPUB, original only",
					"EPUB, translation only",
					"PDF (print)",
					"Only some chapters…",
					"Audiobook (MP3)… Needs a speech key",
				]);
				const made: Record<string, Uint8Array> = {};
				for (const format of ["footnote", "inline", "plain", "translation"]) {
					await page.click("#bt-dl-toggle");
					const file = await download(page, () =>
						page.click(`#bt-dl-menu [data-format="${format}"]`),
					);
					assert.match(file.name, /^Candide-ou-loptimisme.*\.epub$/);
					made[format] = file.bytes;
				}
				const footnote = await describeEpub(made["footnote"] as Uint8Array);
				assert.equal(footnote.layout, "footnotes");
				assert.equal(footnote.sourceLang, "fr");
				assert.equal(footnote.author, "Voltaire");
				const inline = await describeEpub(made["inline"] as Uint8Array);
				assert.equal(inline.layout, "inline");
				const paired = await units(made["footnote"] as Uint8Array);
				assert.ok(paired.filter((u) => u.covered).length > 300);
				// inline and footnotes hold the same translations
				const back = await units(
					await inlineToFootnotes(made["inline"] as Uint8Array),
				);
				assert.equal(
					back.filter((u) => u.covered).length,
					paired.filter((u) => u.covered).length,
				);
				const original = await describeEpub(made["plain"] as Uint8Array);
				assert.equal(original.layout, undefined);
				assert.equal(
					(await units(made["plain"] as Uint8Array)).length,
					paired.length,
				);
				const translation = made["translation"] as Uint8Array;
				const alone = await describeEpub(translation);
				assert.equal(alone.layout, undefined);
				assert.match(alone.sourceLang, /^en/);
				assert.match(alone.title, /Candide.*\(English\)/);
				const zip = await JSZip.loadAsync(translation);
				let text = "";
				for (const name of Object.keys(zip.files).filter((n) =>
					/OEBPS\/c\d+\.xhtml$/.test(n),
				)) {
					text += (await zip.file(name)?.async("text")) ?? "";
				}
				assert.match(text, /lang="en"/);
				assert.match(text, /Westphalia/);
				assert.doesNotMatch(text, /Westphalie/);
				// pictures go in as files
				assert.ok(
					Object.keys(zip.files).some((n) => /OEBPS\/images\/i1\.png$/.test(n)),
				);

				// some chapters: ticked in a list, Shift-click for a range
				await page.click("#bt-dl-toggle");
				await page.click("#bt-dl-menu [data-chapters]");
				assert.ok(await page.isVisible("#bt-chap"));
				await page.click('#bt-chap button[data-all="0"]');
				await page.click('#bt-chap li[data-n="8"]');
				await page.click('#bt-chap li[data-n="10"]', { modifiers: ["Shift"] });
				assert.equal(
					await page.textContent("#bt-chap .dlg-note"),
					"3 of 37 chosen",
				);
				await page.selectOption("#bt-chap select", "inline");
				const some = await download(page, () =>
					page.click("#bt-chap [data-go]"),
				);
				assert.equal(await page.isVisible("#bt-chap"), false);
				const someZip = await JSZip.loadAsync(some.bytes);
				const nav =
					(await someZip.file("OEBPS/nav.xhtml")?.async("text")) ?? "";
				assert.equal((nav.match(/<li>/g) ?? []).length, 3);
				assert.match(nav, /CHAPITRE II Ce que devint Candide/);
				assert.equal((await describeEpub(some.bytes)).layout, "inline");

				// a book without translations: just "EPUB"
				const solo = await open(plain);
				assert.deepEqual(
					await solo.$$eval("#bt-dl-menu button", (buttons) =>
						buttons.map((b) => b.textContent),
					),
					[
						"EPUB",
						"PDF (print)",
						"Only some chapters…",
						"Audiobook (MP3)… Needs a speech key",
					],
				);
				await solo.click("#bt-dl-toggle");
				const plainFile = await download(solo, () =>
					solo.click('#bt-dl-menu [data-format="plain"]'),
				);
				assert.match(plainFile.name, /^Madame-Bovary\.epub$/);
				assert.ok((await units(plainFile.bytes)).length > 1000);
			});
		},
	);

	test(
		`${name}: highlights, notes and looked-up words are kept, listed and exported`,
		{ skip, timeout: 300_000 },
		async () => {
			await opened(type, path, async (open) => {
				const page = await open(bovary);
				// select the start of a paragraph: the popup offers Highlight and Note…
				await page.evaluate(() => {
					const src = document.querySelectorAll(".pair .src")[30] as Element;
					src.scrollIntoView({ block: "center" });
					const text = src.firstChild as Text;
					const range = document.createRange();
					range.setStart(text, 0);
					range.setEnd(text, 12);
					const selection = getSelection() as Selection;
					selection.removeAllRanges();
					selection.addRange(range);
				});
				await page.waitForSelector(".hlrow");
				await page.click('.hlrow [data-a="note"]');
				await page.fill(".hlrow textarea", "A note on this.");
				await page.click('.hlrow [data-a="save"]');
				assert.equal(await page.locator("mark.hl.has-note").count(), 1);
				const marked = (await page.textContent("mark.hl")) ?? "";
				assert.equal(marked.length, 12);
				// a word looked up, as the lookups tell the reader
				await page.evaluate(() => {
					const src = document.querySelectorAll(".pair .src")[40] as Element;
					(
						window as unknown as {
							bitextualReader: { saveWord(entry: unknown): void };
						}
					).bitextualReader.saveWord({
						word: "bonheur",
						lang: "fr",
						def: "noun: happiness",
						sentence: "Le bonheur est ici.",
						box: src,
					});
				});
				// still there after reopening
				await page.reload();
				await page.waitForSelector("mark.hl");
				assert.equal(await page.textContent("mark.hl"), marked);
				await page.keyboard.press("h");
				await page.waitForSelector("#bt-notes:not([hidden])");
				assert.match(
					(await page.textContent("#bt-notes .dlg-list")) ?? "",
					/A note on this\./,
				);
				const md = await download(page, () =>
					page.click('#bt-notes [data-x="md"]'),
				);
				const markdown = new TextDecoder().decode(md.bytes);
				assert.match(markdown, /^# Madame Bovary/);
				assert.ok(markdown.includes(`> ${marked.trim()}`));
				assert.match(markdown, /A note on this\./);
				await page.click('#bt-notes [data-tab="words"]');
				assert.match(
					(await page.textContent("#bt-notes .dlg-list")) ?? "",
					/bonheur.*noun: happiness/,
				);
				const words = await download(page, () =>
					page.click('#bt-notes [data-x="csv"]'),
				);
				const csv = new TextDecoder().decode(words.bytes);
				assert.match(csv, /^\ufeff?word,language,definition,translation/);
				assert.match(
					csv,
					/bonheur,fr,noun: happiness,,,Le bonheur est ici\.,Translation \d+\.,Madame Bovary/,
				);
				// a word deleted; jumping to a highlight closes the list
				await page.click("#bt-notes li[data-id] button");
				assert.equal(await page.locator("#bt-notes li[data-id]").count(), 0);
				await page.click('#bt-notes [data-tab="hl"]');
				await page.click("#bt-notes li[data-id] .it");
				assert.equal(await page.isVisible("#bt-notes"), false);
				// the highlight's note, changed and deleted from the text
				await page.click("mark.hl");
				await page.waitForSelector("#hlpop:not([hidden])");
				await page.click('#hlpop [data-a="del"]');
				assert.equal(await page.locator("mark.hl").count(), 0);
				await page.reload();
				await page.waitForSelector("#bt-dl-toggle");
				assert.equal(await page.locator("mark.hl").count(), 0);
			});
		},
	);

	test(
		`${name}: the toolbar hides while reading; reveal remembers; ? lists the keys`,
		{ skip, timeout: 300_000 },
		async () => {
			await opened(type, path, async (open) => {
				const page = await open(bovary);
				const off = () =>
					page.evaluate(() => document.body.classList.contains("bar-off"));
				assert.equal(await off(), false);
				await page.mouse.move(550, 400);
				await page.mouse.wheel(0, 2500);
				await page.waitForFunction(() =>
					document.body.classList.contains("bar-off"),
				);
				// the progress line stays
				await page.waitForFunction(
					() =>
						(document.querySelector("#progress div") as HTMLElement)
							.offsetWidth > 0,
				);
				assert.ok(await page.isVisible("#progress"));
				await page.mouse.wheel(0, -400);
				await page.waitForFunction(
					() => !document.body.classList.contains("bar-off"),
				);
				// a tap in the middle hides it, and brings it back
				await page.mouse.wheel(0, 1500);
				await page.waitForFunction(() =>
					document.body.classList.contains("bar-off"),
				);
				await page.mouse.click(550, 450);
				assert.equal(await off(), false);
				// the pointer at the top brings it back too
				await page.mouse.click(550, 450);
				assert.equal(await off(), true);
				await page.mouse.move(550, 2);
				assert.equal(await off(), false);
				// full screen where the browser allows it
				const canFullScreen = await page.evaluate(
					() => document.fullscreenEnabled,
				);
				assert.equal(
					await page.locator("#bt-fs").count(),
					canFullScreen ? 1 : 0,
				);

				// in pages, Menu brings it back whatever a tap on the text does
				await page.keyboard.press("g");
				await page.keyboard.press("d");
				await page.waitForFunction(() =>
					document.body.classList.contains("bar-off"),
				);
				assert.match(
					(await page.locator("#pgstat").textContent()) ?? "",
					/^Menu‹.*page \d+.*›$/,
				);
				await page.click("#pgstat [data-menu]");
				assert.equal(await off(), false);
				await page.click("#pgstat [data-menu]");
				assert.equal(await off(), true);
				await page.keyboard.press("d");
				await page.keyboard.press("g");
				await page.mouse.move(550, 400);
				await page.mouse.move(550, 2);
				await page.waitForFunction(
					() => !document.body.classList.contains("bar-off"),
				);

				// tap to reveal: the whole chapter, remembered
				await page.click("#view-btn");
				await page.click('.seg button[data-layout="reveal"]');
				await page.click('#viewset button[data-rv="1"]');
				const shown = await page.locator(".pair.shown").count();
				assert.ok(shown > 0);
				await page.reload();
				await page.waitForSelector("#bt-dl-toggle");
				assert.equal(await page.locator(".pair.shown").count(), shown);
				await page.click("#view-btn");
				await page.click('#viewset button[data-rv="0"]');
				assert.equal(await page.locator(".pair.shown").count(), 0);
				await page.keyboard.press("Escape");

				// three menus, one open at a time: how text looks, the view, the rest
				const menu = () =>
					page
						.locator(".bt-pop:not([hidden])")
						.evaluateAll((items) => items.map((item) => item.id).join());
				await page.click("#text-settings");
				assert.equal(await menu(), "textset");
				await page.click("#view-btn");
				assert.equal(await menu(), "viewset");
				await page.click('#viewset button[data-br="slash"]');
				assert.match(
					(await page.getAttribute("body", "class")) ?? "",
					/breaks-slash/,
				);
				await page.click('#viewset button[data-br="lines"]');
				await page.click("#more-btn");
				assert.equal(await menu(), "moreset");
				await page.click('#moreset [data-open="keys"]');
				assert.equal(await menu(), "");
				await page.waitForSelector("#bt-keys:not([hidden])");
				await page.keyboard.press("Escape");

				// the keys
				await page.keyboard.press("?");
				await page.waitForSelector("#bt-keys:not([hidden])");
				assert.match(
					(await page.textContent("#bt-keys")) ?? "",
					/Highlights and notes/,
				);
				await page.keyboard.press("Escape");
				assert.equal(await page.isVisible("#bt-keys"), false);
			});
		},
	);

	test(
		`${name}: a model is offered only once one is set up`,
		{ skip },
		async () => {
			await opened(type, path, async (open) => {
				const page = await open(candide);
				const select = async () => {
					await page.evaluate(() => {
						const source = [...document.querySelectorAll(".pair")]
							.find(
								(pair) =>
									(pair.querySelector(".src")?.textContent ?? "").length >
										200 && pair.querySelector(".tgt:not(.none)"),
							)
							?.querySelector(".src") as HTMLElement;
						source.scrollIntoView({ block: "center" });
						getSelection()?.removeAllRanges();
						const range = document.createRange();
						range.selectNodeContents(source);
						getSelection()?.addRange(range);
					});
					await page.waitForSelector("#lk .pub");
				};
				await select();
				assert.doesNotMatch(
					(await page.textContent("#lk")) ?? "",
					/model|Google/i,
				);
				assert.equal(await page.locator("#lk .ai").count(), 0);
				await page.evaluate(() => getSelection()?.removeAllRanges());
				await page.waitForSelector("#lk", { state: "detached" });

				const settings = () =>
					page.evaluate(() =>
						document.getElementById("lookup-settings")?.click(),
					);
				await settings();
				const shown = (id: string) => page.isVisible(id);
				assert.equal(await page.isDisabled("#lkctx"), true);
				assert.equal(await page.isDisabled("#lksel"), true);
				assert.equal(await page.isChecked("#lksel"), false);
				assert.equal(await shown("#lkneed"), true);
				assert.equal(await shown("#lkbase"), false);
				assert.equal(await shown("#lkkey"), true);

				// the cost is in its info note only
				const panel = page.locator("#lkset");
				assert.doesNotMatch(await panel.innerText(), /\$/);
				await panel.locator(".info").first().click();
				assert.match(
					await panel.innerText(),
					/\$0\.0001 a word.*GPT-6 Luna in December 2026/,
				);
				await panel.locator("h3").click();
				assert.doesNotMatch(await panel.innerText(), /\$/);

				// a local server: its address, no key; ready once its model is named
				await page.selectOption("#lkprov", "local");
				assert.equal(await shown("#lkbase"), true);
				assert.equal(await shown("#lkkey"), false);
				assert.equal(await shown("#lkrem"), false);
				assert.equal(await page.isDisabled("#lksel"), true);
				await page.fill("#lkmodel", "qwen3:8b");
				assert.equal(await page.isDisabled("#lksel"), false);
				await page.fill("#lkmodel", "");
				await page.selectOption("#lkprov", "openrouter");
				assert.equal(await shown("#lkbase"), false);

				// a key: both can be chosen, and the popup asks the model
				await page.route("https://openrouter.ai/**", (route) =>
					route.fulfill({
						status: 401,
						headers: { "access-control-allow-origin": "*" },
						body: "{}",
					}),
				);
				await page.fill("#lkkey", "not-a-real-key");
				await page.press("#lkkey", "Tab");
				assert.equal(await page.isDisabled("#lkctx"), false);
				assert.equal(await page.isChecked("#lksel"), true);
				assert.equal(await shown("#lkneed"), false);
				await settings();
				await select();
				assert.equal(await page.locator("#lk .ai").count(), 1);
			});
		},
	);

	test(
		`${name}: what's coloured and copied is one column, wherever the drag begins`,
		{ skip },
		async () => {
			await opened(type, path, async (open) => {
				const page = await open(candide);
				await page.setViewportSize({ width: 1500, height: 2000 });
				const id = await page.evaluate(() => {
					const pairs = [...document.querySelectorAll(".pair")];
					return pairs.find((pair) =>
						/Ce que devint Candide/.test(
							pair.querySelector(".src")?.textContent ?? "",
						),
					)?.id;
				});
				// what the browser would copy, and which boxes look selected
				const copied = () =>
					page.evaluate(() => {
						let text = "";
						const take = (e: ClipboardEvent) => {
							text = e.defaultPrevented
								? (e.clipboardData?.getData("text/plain") ?? "")
								: `(the browser's own) ${getSelection()}`;
						};
						document.addEventListener("copy", take);
						document.execCommand("copy");
						document.removeEventListener("copy", take);
						return text;
					});
				// a box as it looks: it changes when it's coloured as selected
				const picture = async (side: string) =>
					(
						await page.locator(`#${id} .${side}`).screenshot({
							animations: "disabled",
						})
					).toString("base64");
				for (const layout of ["side", "alt"]) {
					await page.click("#view-btn");
					await page.click(`#viewset button[data-layout="${layout}"]`);
					await page.keyboard.press("Escape");
					await page.waitForTimeout(600);
					// from inside the text, and from the margin beside it
					for (const side of ["src", "tgt"]) {
						for (const out of [0, 24]) {
							const where = `${layout}, ${side}, ${out}px outside`;
							await page.evaluate((id) => {
								getSelection()?.removeAllRanges();
								document.getElementById(id ?? "")?.scrollIntoView();
								scrollBy(0, -200);
							}, id);
							await page.mouse.move(5, 5);
							await page.waitForTimeout(400);
							const other = side === "src" ? "tgt" : "src";
							const before = [await picture(side), await picture(other)];
							const from = await page.locator(`#${id} .${side}`).boundingBox();
							const next = await page
								.locator(`#${id} ~ .pair .${side}:not(.none)`)
								.first()
								.boundingBox();
							assert.ok(from && next);
							const x =
								side === "src" || layout === "alt"
									? from.x + 2 - out
									: from.x + from.width - 2 + out;
							await page.mouse.move(x, from.y + 8);
							await page.mouse.down();
							await page.mouse.move(next.x + 60, next.y + 20, { steps: 6 });
							await page.mouse.move(next.x + 200, next.y + 50, { steps: 6 });
							// still dragging: no popup in the picture yet
							assert.notEqual(await picture(side), before[0], where);
							assert.equal(await picture(other), before[1], where);
							await page.mouse.up();
							const text = await copied();
							const [own, not] =
								side === "src"
									? [/Candide, chassé du paradis/, /terrestrial|BULGARIANS/i]
									: [/Candide, driven from/, /chassé|Bulgares/];
							assert.match(text, own, where);
							assert.doesNotMatch(text, not, where);
							assert.doesNotMatch(text, /browser's own/, where);
							if (side === "src") {
								assert.match(text, /Bulgares\.\s*\n\nCandide, chassé/, where);
							}
						}
					}
				}
				// the popup's buttons
				await page.waitForSelector('#lk [data-a="both"]');
				const button = async (which: string) => {
					await page.evaluate(() => {
						(window as { got?: string }).got = "";
						document.addEventListener("copy", (e) => {
							(window as { got?: string }).got =
								e.clipboardData?.getData("text/plain") ?? "";
						});
					});
					await page.click(`#lk [data-a="${which}"]`);
					return page.evaluate(() => (window as { got?: string }).got ?? "");
				};
				const one = await button("copy");
				assert.match(one, /driven from/);
				assert.doesNotMatch(one, /chassé/);
				const both = await button("both");
				assert.match(both, /driven from[\s\S]*\n\n[\s\S]*chassé/);

				// Select all still takes both languages, copied as the browser does
				await page.keyboard.press("Escape");
				await page.evaluate(() => getSelection()?.removeAllRanges());
				await page.keyboard.press("Control+a");
				const all = await copied();
				assert.match(all, /browser's own/);
				assert.match(all, /chassé du paradis/);
				assert.match(all, /driven from terrestrial/);
			});
		},
	);
	test(
		`${name}: Wiktionary's notes to its editors aren't shown as definitions`,
		{ skip },
		async () => {
			await opened(type, path, async (open) => {
				const page = await open(candide);
				const note =
					'<i about="#mwt486" typeof="mw:Transclusion">This term needs a translation to English. Please help out and <b>add a translation</b>, then remove the text <code><span>{</span><span>{</span><a rel="mw:WikiLink" href="/wiki/Template:rfdef#top" title="Template:rfdef">rfdef</a><span>}</span><span>}</span></code>.</i><link rel="mw:PageProp/Category" href="./Category:X">';
				const verify =
					'<span class="maintenance-line">(Can we <a href="/wiki/Wiktionary:Requests_for_verification">verify</a><sup>(+)</sup> this sense?)</span> ';
				await page.route("https://en.wiktionary.org/**", (route) =>
					route.fulfill({
						headers: { "access-control-allow-origin": "*" },
						json: {
							fr: [
								{
									partOfSpeech: "Adjective",
									definitions: [{ definition: `${verify}straightforward` }],
								},
								{
									partOfSpeech: "Noun",
									definitions: [{ definition: note }, { definition: "single" }],
								},
								{ partOfSpeech: "Verb", definitions: [{ definition: note }] },
							],
						},
					}),
				);
				await page.keyboard.press("d");
				await page.evaluate(() => {
					const box = [...document.querySelectorAll(".src")].find((x) =>
						/Il y avait en Vestphalie/.test(x.textContent ?? ""),
					);
					box?.scrollIntoView({ block: "center" });
				});
				await page.waitForTimeout(400);
				const at = await page.evaluate(() => {
					const walk = document.createTreeWalker(document.body, 4);
					for (let n = walk.nextNode(); n; n = walk.nextNode()) {
						const i = n.nodeValue?.search(/simple[,;]\sc/) ?? -1;
						if (i >= 0 && n.parentElement?.closest(".src")) {
							const range = document.createRange();
							range.setStart(n, i);
							range.setEnd(n, i + 6);
							const r = range.getBoundingClientRect();
							return [r.x + r.width / 2, r.y + r.height / 2];
						}
					}
					return [0, 0];
				});
				await page.mouse.move(at[0] ?? 0, (at[1] ?? 0) - 3);
				await page.mouse.move(at[0] ?? 0, at[1] ?? 0, { steps: 3 });
				await page.waitForSelector("#lk ol li");
				const shown = await page.locator("#lk").innerText();
				assert.match(shown, /straightforward/);
				assert.match(shown, /Noun\s+single/);
				assert.doesNotMatch(shown, /Verb|needs a|rfdef|Can we|\(\s*\)/);
			});
		},
	);
	test(
		`${name}: on a phone, the lookup popup closes and its settings all fit`,
		{ skip },
		async () => {
			await opened(type, path, async (open) => {
				const page = await open(candide);
				await page.setViewportSize({ width: 390, height: 560 });
				const asked: string[] = [];
				const cors = { "access-control-allow-origin": "*" };
				await page.route("https://en.wiktionary.org/**", (route) => {
					asked.push("en");
					return route.fulfill({
						headers: cors,
						json: {
							fr: [
								{
									partOfSpeech: "Noun",
									definitions: [{ definition: "an English gloss" }],
								},
							],
						},
					});
				});
				await page.route("https://fr.wiktionary.org/**", (route) => {
					asked.push("fr");
					return route.fulfill({
						headers: cors,
						json: {
							parse: {
								text: '<div class="mw-heading"><h2>Français</h2></div><h3>Nom commun</h3><ol><li>Une glose française. <ul><li>un exemple</li></ul></li></ol><h2>Occitan</h2><h3>Nom</h3><ol><li>autre langue</li></ol>',
							},
						},
					});
				});
				await page.route("https://translate.googleapis.com/**", (route) => {
					const to = new URL(route.request().url()).searchParams.get("tl");
					asked.push(`google ${to}`);
					return route.fulfill({
						headers: cors,
						json: [[["traduit"]], [["noun", ["un", "deux"]]]],
					});
				});
				// a finger's tap on the first long word in the middle of the screen
				const tap = (side: string, nth = 0) =>
					page.evaluate(
						({ side, nth }) => {
							const spots: { x: number; y: number; on: Element }[] = [];
							for (const box of document.querySelectorAll(side)) {
								const r = box.getBoundingClientRect();
								if (r.bottom < 80 || r.top > 500) continue;
								const walk = document.createTreeWalker(box, 4);
								for (let n = walk.nextNode(); n; n = walk.nextNode()) {
									for (const m of (n.nodeValue ?? "").matchAll(/\p{L}{5,}/gu)) {
										const range = document.createRange();
										range.setStart(n, m.index);
										range.setEnd(n, m.index + m[0].length);
										const q = range.getBoundingClientRect();
										if (q.top > 80 && q.bottom < 500 && q.height < 40) {
											spots.push({
												x: q.x + q.width / 2,
												y: q.y + q.height / 2,
												on: n.parentElement as Element,
											});
										}
									}
								}
							}
							const at = spots[nth];
							if (!at) throw new Error(`no word to tap in ${side}`);
							const init = {
								bubbles: true,
								cancelable: true,
								clientX: at.x,
								clientY: at.y,
							};
							const finger = { ...init, pointerType: "touch" };
							at.on.dispatchEvent(new PointerEvent("pointerdown", finger));
							at.on.dispatchEvent(new PointerEvent("pointerup", finger));
							at.on.dispatchEvent(new MouseEvent("mousemove", init));
							at.on.dispatchEvent(new MouseEvent("mousedown", init));
							at.on.dispatchEvent(new MouseEvent("click", init));
						},
						{ side, nth },
					);
				await page.evaluate(() => {
					const pair = [...document.querySelectorAll(".pair")].find(
						(p) =>
							(p.querySelector(".src")?.textContent ?? "").length > 300 &&
							p.querySelector(".tgt:not(.none)"),
					);
					pair?.scrollIntoView({ block: "start" });
					scrollBy(0, -100);
				});
				await page.keyboard.press("d");
				const popup = page.locator("#lk");

				await tap(".src");
				await page.waitForSelector("#lk ol li");
				assert.match(await popup.innerText(), /an English gloss/);
				// another word tapped: closed, and nothing opened in its place
				await tap(".src", 3);
				await page.waitForTimeout(700);
				assert.equal(await popup.count(), 0);
				await tap(".src", 3);
				await page.waitForSelector("#lk ol li");
				await page.click("#lk .lkx");
				assert.equal(await popup.count(), 0);

				// the settings: scrolled to their end inside the screen, the page still
				await page.evaluate(() =>
					document.getElementById("lookup-settings")?.click(),
				);
				const box = await page.locator("#lkset").boundingBox();
				assert.ok(box && box.y + box.height <= 560, JSON.stringify(box));
				const before = await page.evaluate(() => scrollY);
				await page.evaluate(() => {
					const panel = document.getElementById("lkset") as HTMLElement;
					panel.scrollTop = panel.scrollHeight;
				});
				const last = await page.locator("#lkclose").boundingBox();
				assert.ok(last && last.y + last.height <= 560, JSON.stringify(last));
				assert.equal(await page.evaluate(() => scrollY), before);

				// each language's words open what was chosen for it
				assert.deepEqual(
					await page.locator('#lkset [data-lang="fr"] option').allInnerTexts(),
					[
						"Definition in English",
						"Translation into English",
						"Definition in French",
					],
				);
				assert.deepEqual(
					await page.locator('#lkset [data-lang="en"] option').allInnerTexts(),
					["Definition in English", "Translation into French"],
				);
				await page.selectOption('#lkset [data-lang="fr"]', "own");
				await page.selectOption('#lkset [data-lang="en"]', "tr");
				await page.click("#lkset .lkx");
				assert.equal(await page.locator("#lkset").count(), 0);
				asked.length = 0;
				await tap(".src", 5);
				await page.waitForSelector("#lk ol li");
				const own = await popup.innerText();
				assert.match(own, /Nom commun\s+Une glose française\./);
				assert.doesNotMatch(own, /exemple|autre langue/);
				assert.deepEqual(asked, ["fr"]);
				// the others are a tap away
				await page.click('#lk .ways button:has-text("Translation into")');
				await page.waitForSelector("#lk .big");
				assert.match(await popup.innerText(), /traduit\s+noun\s+un, deux/);
				assert.deepEqual(asked, ["fr", "google en"]);
				await page.click("#lk .lkx");
				await page.evaluate(() => {
					const box = [...document.querySelectorAll(".tgt:not(.none)")].find(
						(x) => (x.textContent ?? "").length > 300,
					);
					box?.scrollIntoView({ block: "start" });
					scrollBy(0, -100);
				});
				await page.waitForTimeout(200);
				await tap(".tgt:not(.none)");
				await page.waitForSelector("#lk .big");
				assert.equal(asked.at(-1), "google fr");
			});
		},
	);

	test(
		`${name}: made for screen readers and read-aloud`,
		{ skip },
		async () => {
			await opened(type, path, async (open) => {
				const page = await open(candide);
				const seen = await page.evaluate(() => ({
					langs: [
						...new Set(
							[...document.querySelectorAll("main [lang]")].map((x) =>
								x.getAttribute("lang"),
							),
						),
					].sort(),
					headings: document.querySelectorAll(
						'main .pair.heading>.src[role="heading"][aria-level]',
					).length,
				}));
				assert.ok(seen.langs.every((x) => (x ?? "").length === 2));
				assert.ok(seen.langs.includes("en") && seen.langs.includes("fr"));
				assert.ok(seen.headings > 25, String(seen.headings));
				// a closed contents panel isn't read out; an open one is
				const contents = page.getByRole("navigation", { name: "Contents" });
				await page.waitForTimeout(300);
				assert.equal(await contents.count(), 0);
				await page.click("#toc-toggle");
				await contents.waitFor();
			});
		},
	);

	test(
		`${name}: reveal by the marker, with the translation where it was asked for`,
		{ skip },
		async () => {
			await opened(type, path, async (open) => {
				const page = await open(candide);
				await page.setViewportSize({ width: 1300, height: 900 });
				const choose = async (selector: string) => {
					await page.click("#view-btn");
					await page.click(`#viewset ${selector}`);
					await page.keyboard.press("Escape");
				};
				await choose('.seg button[data-layout="reveal"]');
				const id = await page.evaluate(() => {
					const pair = [...document.querySelectorAll(".pair")].find((p) =>
						/Il y avait en Vestphalie/.test(p.textContent ?? ""),
					);
					pair?.scrollIntoView({ block: "center" });
					return pair?.id;
				});
				await page.waitForTimeout(400);
				const pair = page.locator(`#${id}`);
				const marker = pair.locator(".rvm");
				const target = pair.locator(".tgt");
				const place = async () => {
					const a = await pair.locator(".src").boundingBox();
					const z = await target.boundingBox();
					return !a || !z
						? "none"
						: z.x > a.x + a.width - 1
							? "beside"
							: z.y >= a.y + a.height - 1
								? "below"
								: "over";
				};
				// auto, on a wide screen: beside, and the text stays where it was
				const at = await pair.locator(".src").boundingBox();
				assert.equal(await place(), "none");
				await marker.click();
				assert.equal(await place(), "beside");
				const now = await pair.locator(".src").boundingBox();
				assert.deepEqual([now?.x, now?.width], [at?.x, at?.width]);
				assert.equal(await marker.getAttribute("aria-expanded"), "true");
				await marker.click();
				assert.equal(await place(), "none");
				// anywhere in the paragraph does it too, but not while words open definitions
				await pair.locator(".src").click({ position: { x: 60, y: 12 } });
				assert.equal(await place(), "beside");
				await marker.click();
				await page.route("https://*.wiktionary.org/**", (route) =>
					route.fulfill({ status: 404, body: "" }),
				);
				await page.keyboard.press("d");
				await pair.locator(".src").click({ position: { x: 60, y: 12 } });
				assert.equal(await place(), "none");
				await marker.click();
				assert.equal(await place(), "beside");
				await marker.click();
				await page.keyboard.press("d");
				await page.mouse.move(2, 400);
				// below, by choice, and on a narrow screen
				await choose('button[data-rvat="below"]');
				await marker.click();
				assert.equal(await place(), "below");
				await choose('button[data-rvat="beside"]');
				assert.equal(await place(), "beside");
				await page.setViewportSize({ width: 390, height: 700 });
				await page.waitForTimeout(250);
				assert.equal(await place(), "below");
				await marker.click();
				// a popup: nothing moves; the marker, × or a tap away closes it
				await choose('button[data-rvat="popup"]');
				await marker.scrollIntoViewIfNeeded();
				const popup = page.locator("#fnpop.rvp");
				const height = await page.evaluate(
					() => document.documentElement.scrollHeight,
				);
				await marker.click();
				assert.match(await popup.innerText(), /In a castle of Westphalia/);
				assert.equal(await place(), "none");
				assert.equal(
					await page.evaluate(() => document.documentElement.scrollHeight),
					height,
				);
				await marker.click();
				assert.equal(await popup.count(), 0);
				await marker.click();
				await popup.locator(".lkx").click();
				assert.equal(await popup.count(), 0);
				// the marker only: the paragraph itself does nothing
				await choose('button[data-rvby="marker"]');
				await pair.locator(".src").click({ position: { x: 60, y: 12 } });
				assert.equal(await popup.count(), 0);
				// kept
				await page.reload();
				await page.waitForSelector("#bt-dl-toggle");
				assert.equal(await page.locator(".rvm").first().isVisible(), true);
				await page.click("#view-btn");
				assert.deepEqual(
					await page
						.locator("#viewset [data-rvat].on, #viewset [data-rvby].on")
						.allInnerTexts(),
					["↔\ufe0e only", "Popup"],
				);
				// it isn't part of the book's text
				assert.doesNotMatch(
					(await page.locator("main").textContent()) ?? "",
					/↔|Show translation/,
				);
			});
		},
	);

	test(`${name}: some chapters as a PDF`, { skip }, async () => {
		await opened(type, path, async (open) => {
			const page = await open(candide);
			await page.evaluate(() => {
				window.print = () => {
					document.title = `printed ${document.querySelectorAll(".chapter:not(.noprint)").length}`;
				};
			});
			await page.click("#bt-dl-toggle");
			await page.click("#bt-dl-menu [data-chapters]");
			await page.click('#bt-chap button[data-all="0"]');
			await page.click('#bt-chap li[data-n="8"]');
			await page.click('#bt-chap li[data-n="9"]');
			await page.selectOption("#bt-chap select", "pdf");
			await page.click("#bt-chap [data-go]");
			await page.waitForFunction(() => document.title === "printed 2");
			await page.evaluate(() => dispatchEvent(new Event("afterprint")));
			assert.equal(await page.locator(".noprint").count(), 0);
		});
	});

	test(
		`${name}: "Auto" follows the site the reader is shown on`,
		{ skip },
		async () => {
			await opened(type, path, async (open) => {
				const page = await open(candide);
				const theme = () =>
					page.evaluate(() =>
						document.documentElement.getAttribute("data-theme"),
					);
				assert.equal(await theme(), "auto");
				await page.evaluate(() => {
					document.documentElement.setAttribute("data-site-theme", "light");
				});
				await page.click("#text-settings");
				await page.click('#textset button[data-v="dark"]');
				assert.equal(await theme(), "dark", "the reader's own choice first");
				await page.click('#textset button[data-v="auto"]');
				assert.equal(await theme(), "light");
			});
		},
	);
	test(
		`${name}: a selection stays in its column, over several paragraphs`,
		{ skip },
		async () => {
			await opened(type, path, async (open) => {
				const page = await open(candide);
				await page.setViewportSize({ width: 1200, height: 900 });
				await page.click("#view-btn");
				await page.click('#viewset button[data-layout="side"]');
				await page.keyboard.press("Escape");
				// changing the layout keeps the reader's place for a moment
				await page.waitForTimeout(600);
				// a chapter's heading and the paragraph below it, both translated
				const ids = await page.evaluate(() => {
					const pairs = [...document.querySelectorAll(".pair")];
					const at = pairs.findIndex(
						(pair, i) =>
							/Ce que devint Candide/.test(
								pair.querySelector(".src")?.textContent ?? "",
							) && pairs[i + 1]?.querySelector(".tgt:not(.none)"),
					);
					return [pairs[at]?.id, pairs[at + 1]?.id];
				});
				const texts = (side: string) =>
					page.evaluate(
						([a, c, s]) =>
							[a, c].map((id) => {
								const box = document
									.querySelector(`#${id} .${s}`)
									?.cloneNode(true) as HTMLElement;
								for (const br of box.querySelectorAll("br")) {
									br.replaceWith(" ");
								}
								return (box.textContent ?? "").replace(/\s+/g, " ").trim();
							}),
						[ids[0], ids[1], side],
					);
				const src = await texts("src");
				const tgt = await texts("tgt");
				const drag = async (side: string) => {
					await page.evaluate((id) => {
						document
							.getElementById(id ?? "")
							?.scrollIntoView({ block: "start" });
						scrollBy(0, -150);
					}, ids[0]);
					await page.waitForTimeout(500);
					const from = await page.locator(`#${ids[0]} .${side}`).boundingBox();
					const to = await page.locator(`#${ids[1]} .${side}`).boundingBox();
					assert.ok(from && to);
					await page.mouse.move(from.x + 2, from.y + 6);
					await page.mouse.down();
					await page.mouse.move(to.x + 60, to.y + 30, { steps: 8 });
					await page.mouse.move(to.x + to.width - 40, to.y + 70, { steps: 8 });
					await page.mouse.up();
					await page.waitForSelector("#lk .pub .para");
					return page.evaluate(() => ({
						selected: String(getSelection()).replace(/\s+/g, " ").trim(),
						paragraphs: [...document.querySelectorAll("#lk .pub .para")].map(
							(p) => p.textContent,
						),
					}));
				};
				const inside = (got: string, own: string[], other: string[]) => {
					assert.ok(got.includes((own[1] ?? "").slice(0, 30)), got);
					assert.ok(!got.includes((other[0] ?? "").slice(0, 20)), got);
					assert.ok(!got.includes((other[1] ?? "").slice(0, 20)), got);
				};
				const left = await drag("src");
				inside(left.selected, src, tgt);
				assert.deepEqual(left.paragraphs, tgt);

				// a highlight in each paragraph, on that side only
				await page.click('#lk [data-a="hl"]');
				const marked = () =>
					page.evaluate(() => [
						...new Set(
							[...document.querySelectorAll("mark.hl")].map(
								(mark) =>
									`${mark.closest(".pair")?.id} ${mark.closest(".src") ? "src" : "tgt"}`,
							),
						),
					]);
				assert.deepEqual(await marked(), [`${ids[0]} src`, `${ids[1]} src`]);
				await page.reload();
				await page.waitForSelector("mark.hl");
				assert.deepEqual(await marked(), [`${ids[0]} src`, `${ids[1]} src`]);
				const right = await drag("tgt");
				inside(right.selected, tgt, src);
				assert.deepEqual(right.paragraphs, src);
			});
		},
	);
}
