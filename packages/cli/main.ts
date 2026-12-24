import { mkdir, readFile } from "node:fs/promises";
import { request as httpsRequest } from "node:https";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
	type AlignmentConfig,
	type AlignmentReport,
	alignTextSectionsWithReport,
	mergeTargetChapterRangesForSource,
	splitSectionsAtChapterHeadings,
	withoutGutenbergLicense,
} from "@bitextual/core/align.ts";
import {
	type BilingualEpubMode,
	createTranslatedEpub,
	type ParagraphBreaks,
	repairSourceEpub,
} from "@bitextual/core/bilingual-epub.ts";
import {
	type BookForTranslation,
	findGaps,
	GAP_KINDS,
	type GapKind,
	readBookForTranslation,
} from "@bitextual/core/book.ts";
import {
	type Chapter,
	parseChapterSelection,
} from "@bitextual/core/chapters.ts";
import {
	epubSections,
	epubSpineDocuments,
	epubToText,
} from "@bitextual/core/epub.ts";
import {
	alignBooks,
	bilingualEpubFromAlignment,
} from "@bitextual/core/pipeline.ts";
import { createReaderHtml } from "@bitextual/core/reader.ts";
import { createAlignmentSidecar } from "@bitextual/core/sidecar.ts";
import {
	type BatchResult,
	createDeeplGlossary,
	createDeeplTranslator,
	createGoogleTranslator,
	createLlmTranslator,
	deeplTargetLanguage,
	deleteDeeplGlossary,
	estimateTranslation,
	languageCode,
	parseGlossary,
	type TranslationEstimate,
	type Translator,
	translatePassages,
} from "@bitextual/core/translate.ts";
import {
	cacheWriter,
	loadCache,
} from "@bitextual/core/translate-cache-node.ts";
import { franc } from "franc-min";
import pkg from "./package.json" with { type: "json" };

export { go, goTranslate };

async function main() {
	try {
		const out = await go(process.argv.slice(2));
		process.stdout.write(out);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}

const FILL_OPTIONS = [
	"paragraph-breaks",
	"fill-gaps",
	"provider",
	"model",
	"base-url",
	"env-file",
	"glossary",
	"cache",
];

async function go(
	allArgs: string[],
	translatorOverride?: Translator,
): Promise<Uint8Array> {
	if (allArgs[0] === "--translate") {
		return goTranslate(allArgs.slice(1));
	}
	const repair = !allArgs.includes("--no-repair");
	const keepUnmatched = allArgs.includes("--keep-unmatched");
	// --fill-gaps and the model's settings take a value each
	const fill: Record<string, string> = {};
	const args: string[] = [];
	for (let i = 0; i < allArgs.length; i++) {
		const arg = allArgs[i] as string;
		const name = arg.replace(/^--/, "");
		if (arg === "--no-repair" || arg === "--keep-unmatched") {
			continue;
		}
		if (arg.startsWith("--") && FILL_OPTIONS.includes(name)) {
			const value = allArgs[i + 1];
			if (value === undefined) {
				throw new Error(`${arg} needs a value`);
			}
			fill[name] = value;
			i++;
			continue;
		}
		args.push(arg);
	}
	if (args.length !== 3) {
		throw new Error(`Invalid number of arguments: ${args.length}`);
	}
	const breaks = fill["paragraph-breaks"] ?? "lines";
	if (breaks !== "lines" && breaks !== "slash" && breaks !== "none") {
		throw new Error(
			`--paragraph-breaks takes "lines", "slash" or "none", not ${breaks}`,
		);
	}
	const which = fill["fill-gaps"] as GapKind | undefined;
	if (which !== undefined && !GAP_KINDS.includes(which)) {
		throw new Error(
			`--fill-gaps takes "notes", "passages" or "all", not ${which}`,
		);
	}

	const [outFormat, sourcePath, targetPath] = args as [string, string, string];
	const withGaps = async (epub: Uint8Array, mode: BilingualEpubMode) =>
		which ? fillGaps(epub, mode, which, fill, translatorOverride) : epub;
	if (outFormat === "--html") {
		const epub = await withGaps(
			await goEpub(
				sourcePath,
				targetPath,
				"footnotes",
				repair,
				breaks,
				keepUnmatched,
			),
			"footnotes",
		);
		return new TextEncoder().encode(await createReaderHtml(epub));
	}
	if (outFormat === "--epub") {
		return withGaps(
			await goEpub(
				sourcePath,
				targetPath,
				"footnotes",
				repair,
				breaks,
				keepUnmatched,
			),
			"footnotes",
		);
	}
	if (outFormat === "--inline-epub") {
		return withGaps(
			await goEpub(
				sourcePath,
				targetPath,
				"inline",
				repair,
				breaks,
				keepUnmatched,
			),
			"inline",
		);
	}
	if (outFormat === "--repair-epub") {
		return goRepairEpub(sourcePath, targetPath);
	}
	if (outFormat === "--sidecar") {
		const sidecar = await goSidecar(sourcePath, targetPath);
		return new TextEncoder().encode(sidecar);
	}
	throw new Error(`Invalid output format: ${outFormat}`);
}

/**
 * Machine-translates what a bilingual book still lacks: the paragraphs the
 * published translation had nothing for, or only the book's own notes.
 * Those notes are marked as machine translation.
 */
async function fillGaps(
	epub: Uint8Array,
	mode: BilingualEpubMode,
	which: GapKind,
	settings: Record<string, string>,
	translatorOverride?: Translator,
): Promise<Uint8Array> {
	const { book, only, language, languageName } = await findGaps(epub, which);
	console.error(
		`filling ${only.size} paragraph${only.size === 1 ? "" : "s"} the published translation lacks, by machine translation`,
	);
	if (only.size === 0) {
		return epub;
	}
	const translations = await translateBook(
		book,
		{
			to: languageName,
			provider: settings["provider"] ?? "openrouter",
			model: settings["model"],
			"base-url": settings["base-url"],
			"env-file": settings["env-file"],
			glossary: settings["glossary"],
			cache: settings["cache"],
		},
		{ only },
		translatorOverride,
	);
	return createTranslatedEpub(
		book.bytes,
		book.spine,
		book.units,
		translations,
		language,
		mode,
		{ machineTranslation: true },
	);
}

async function goRepairEpub(sourcePath: string, targetPath: string) {
	const ctx = await alignmentContext(sourcePath, targetPath);
	const { alignedParagraphs, report } = await alignTextSectionsWithReport(
		ctx.sourceText.text,
		ctx.targetText.text,
		ctx.sourceSections,
		ctx.targetSections,
		ctx.alignConfig,
	);
	writeAlignmentReport(report);
	const repaired = await repairSourceEpub(
		ctx.sourceEpubBytes,
		alignedParagraphs,
		ctx.sourceSpineDocuments,
	);
	console.error(
		`bitextual chapter repair report:\n${JSON.stringify(
			{
				recovered_chapters: repaired.recovered.map((repair) => ({
					chapter: repair.chapter,
					path: repair.path,
					anchor_id: repair.anchorId,
					source_paragraph: repair.sourceParagraph,
					confidence: 1,
				})),
			},
			null,
			2,
		)}`,
	);
	return repaired.epub;
}

async function goEpub(
	sourcePath: string,
	targetPath: string,
	mode: BilingualEpubMode,
	repair: boolean,
	paragraphBreaks: ParagraphBreaks = "lines",
	keepUnmatched = false,
): Promise<Uint8Array> {
	const [source, target] = await Promise.all([
		readFile(sourcePath),
		readFile(targetPath),
	]);
	const books = await alignBooks(
		source,
		target,
		loadDictionaryFromDisk,
		new Map([["version", `${pkg.name}@${pkg.version}`]]),
	);
	if (!books.dictionaryFound) {
		console.error(
			`No dictionary found for ${books.sourceLang}-${books.targetLang}`,
		);
	}
	writeAlignmentReport(books.report);
	const { epub, repaired } = await bilingualEpubFromAlignment(books, mode, {
		repair,
		paragraphBreaks,
		keepUnmatched,
	});
	if (repaired.length > 0) {
		console.error(
			`restored ${repaired.length} chapter headings the original was missing, from the translation (--no-repair to keep the original's)`,
		);
	}
	return epub;
}

async function loadDictionaryFromDisk(
	targetLang: string,
	sourceLang: string,
): Promise<Uint8Array | undefined> {
	try {
		return await readFile(
			fileURLToPath(
				import.meta.resolve(
					`@bitextual/core/dictionaries/${targetLang}-${sourceLang}.dic`,
				),
			),
		);
	} catch {
		return undefined;
	}
}

async function goSidecar(sourcePath: string, targetPath: string) {
	const ctx = await alignmentContext(sourcePath, targetPath);
	const { alignedParagraphs, report } = await alignTextSectionsWithReport(
		ctx.sourceText.text,
		ctx.targetText.text,
		ctx.sourceSections,
		ctx.targetSections,
		ctx.alignConfig,
	);
	writeAlignmentReport(report);
	return createAlignmentSidecar(
		ctx.sourceText.title,
		ctx.alignConfig.sourceLang,
		ctx.alignConfig.targetLang,
		alignedParagraphs,
		ctx.sourceSections,
	);
}

async function alignmentContext(sourcePath: string, targetPath: string) {
	const [sourceEpub, targetEpub] = await Promise.all([
		readFile(sourcePath),
		readFile(targetPath),
	]);
	const sourceArr = Uint8Array.from(sourceEpub).buffer;
	const targetArr = Uint8Array.from(targetEpub).buffer;
	const [sourceText, targetText, sourceSections, targetSections] =
		await Promise.all([
			epubToText(sourceArr),
			epubToText(targetArr),
			epubSections(sourceArr),
			epubSections(targetArr),
		]);
	const sourceSpineDocuments = await epubSpineDocuments(sourceArr);

	const sourceLang = franc(sourceText.text);
	const targetLang = franc(targetText.text);

	const dictPath = fileURLToPath(
		import.meta.resolve(
			`@bitextual/core/dictionaries/${targetLang}-${sourceLang}.dic`,
		),
	);

	const hunalignDictData: Buffer = await (async () => {
		try {
			return await readFile(dictPath);
		} catch (_e) {
			console.error(`No dictionary found for ${sourceLang}-${targetLang}`);
			return Buffer.from([]);
		}
	})();

	const version = `${pkg.name}@${pkg.version}`;
	const meta = new Map([["version", version]]);

	const alignConfig: AlignmentConfig = {
		sourceLang,
		targetLang,
		hunalignDictData,
		meta,
	};
	const splitSourceSections = splitSectionsAtChapterHeadings(
		withoutGutenbergLicense(sourceSections),
	);
	const splitTargetSections = splitSectionsAtChapterHeadings(
		withoutGutenbergLicense(targetSections),
	);
	return {
		sourceEpubBytes: sourceArr,
		sourceText,
		targetText,
		sourceSections: splitSourceSections,
		targetSections: mergeTargetChapterRangesForSource(
			splitSourceSections,
			splitTargetSections,
		),
		sourceSpineDocuments,
		alignConfig,
	};
}

const TRANSLATE_HELP = `Usage: main.ts --translate BOOK.epub [options] > BOOK-translated.epub

Machine-translates a book that has no published translation, passage by
passage, into a footnote EPUB (or an inline one with --inline). Each note is
marked as machine translation.

Options:
  --to LANGUAGE        language to translate into (default: English)
  --provider NAME      openrouter (default), openai, compatible, deepl, or google
                       (Google Translate's free web service: no key or cost;
                       fine for articles and short books, rate-limited for long
                       ones, and gets no story context)
  --model MODEL        any model the provider offers; default openai/gpt-6-luna
                       (openrouter), gpt-6-luna (openai). For deepl, the model
                       type: quality_optimized or latency_optimized
  --from LANGUAGE      the book's language (detected if not given)
  --base-url URL       for "compatible": the server's /v1 URL, e.g. a local Ollama
  --env-file PATH      file with OPENROUTER_API_KEY=, OPENAI_API_KEY=, LLM_API_KEY=
                       or DEEPL_API_KEY= lines
  --glossary PATH      "source = target" lines the translation must follow
  --limit N            translate only the first N passages, to try a model or prompt
  --skip REGEX         leave out paragraphs matching this (e.g. licence text);
                       text outside any paragraph element is always left out
  --cache PATH         where finished batches are kept, so an interrupted run
                       resumes (default: ~/.cache/bitextual-epub/<book>.jsonl)
  --inline             write each translation after its passage instead of as a note
`;

async function goTranslate(
	args: string[],
	translatorOverride?: Translator,
): Promise<Uint8Array> {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			to: { type: "string", default: "English" },
			provider: { type: "string", default: "openrouter" },
			from: { type: "string" },
			model: { type: "string" },
			"base-url": { type: "string" },
			"env-file": { type: "string" },
			glossary: { type: "string" },
			limit: { type: "string" },
			skip: { type: "string" },
			cache: { type: "string" },
			inline: { type: "boolean", default: false },
			html: { type: "boolean", default: false },
			chapters: { type: "string" },
			"list-chapters": { type: "boolean", default: false },
			estimate: { type: "boolean", default: false },
			help: { type: "boolean", default: false },
		},
	});
	if (values.help || positionals.length !== 1) {
		throw new Error(TRANSLATE_HELP);
	}
	const bookPath = positionals[0] as string;
	const book = await readBookForTranslation(await readFile(bookPath));
	const { spine, units, chapters } = book;
	const bookBytes = book.bytes;
	const passages = units.map((unit) => unit.text);
	const chosen = values.chapters
		? parseChapterSelection(values.chapters, chapters.length)
		: undefined;
	const only = chosen
		? new Set(
				chosen.flatMap((number) => {
					const chapter = chapters[number - 1];
					return chapter
						? Array.from(
								{ length: chapter.end - chapter.start },
								(_, i) => chapter.start + i,
							)
						: [];
				}),
			)
		: undefined;
	if (values["list-chapters"] || values.estimate) {
		const prices = await modelPrices(values.provider, values.model);
		return new TextEncoder().encode(
			describeTranslation(chapters, passages, {
				...(only ? { only } : {}),
				batchBreaks: book.chapterStarts,
				...(prices ? { prices } : {}),
				listChapters: values["list-chapters"],
				...(chosen ? { chosen } : {}),
			}),
		);
	}
	const limit = values.limit === undefined ? undefined : Number(values.limit);
	if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) {
		throw new Error(
			`--limit must be a positive whole number, not ${values.limit}`,
		);
	}
	const translations = await translateBook(
		book,
		values,
		{
			...(only ? { only } : {}),
			...(limit === undefined ? {} : { limit }),
			...(values.skip ? { skip: new RegExp(values.skip, "iu") } : {}),
		},
		translatorOverride,
	);
	const epub = await createTranslatedEpub(
		bookBytes,
		spine,
		units,
		translations,
		languageCode(values.to),
		values.inline && !values.html ? "inline" : "footnotes",
		{ machineTranslation: true },
	);
	return values.html
		? new TextEncoder().encode(await createReaderHtml(epub))
		: epub;
}

type TranslateSettings = {
	to: string;
	provider: string;
	from?: string | undefined;
	model?: string | undefined;
	"base-url"?: string | undefined;
	"env-file"?: string | undefined;
	glossary?: string | undefined;
	cache?: string | undefined;
};

/**
 * Machine-translates the chosen paragraphs of a book (all of them by
 * default), with the cache and progress on stderr; one translation per
 * paragraph, empty for those not chosen.
 */
async function translateBook(
	book: BookForTranslation,
	values: TranslateSettings,
	choice: { only?: Set<number>; limit?: number; skip?: RegExp },
	translatorOverride?: Translator,
): Promise<string[]> {
	const units = book.units;
	const passages = units.map((unit) => unit.text);
	const glossary = values.glossary
		? parseGlossary(await readFile(values.glossary, "utf8"))
		: [];
	let billedCharacters = 0;
	let deeplGlossary: { apiKey: string; id: string } | undefined;
	let translator: Translator;
	if (translatorOverride) {
		translator = translatorOverride;
	} else if (values.provider === "deepl") {
		const env = await loadEnv(values["env-file"]);
		const apiKey = requireKey(env, "DEEPL_API_KEY", "DEEPL_AUTH_KEY");
		const targetLang = deeplTargetLanguage(values.to);
		const sourceLang = values.from
			? deeplTargetLanguage(values.from).split("-")[0]
			: deeplSourceLanguage(units.map((unit) => unit.text).join("\n"));
		if (glossary.length > 0) {
			if (!sourceLang) {
				throw new Error(
					"a DeepL glossary needs the book's language: give it with --from",
				);
			}
			deeplGlossary = {
				apiKey,
				id: await createDeeplGlossary(apiKey, sourceLang, targetLang, glossary),
			};
		}
		const deepl = createDeeplTranslator({
			apiKey,
			targetLang,
			...(sourceLang && deeplGlossary ? { sourceLang } : {}),
			...(deeplGlossary ? { glossaryId: deeplGlossary.id } : {}),
			...(values.model ? { modelType: values.model } : {}),
		});
		translator = async (request) => {
			const result: BatchResult = await deepl(request);
			billedCharacters += result.billedCharacters ?? 0;
			return result;
		};
	} else if (values.provider === "google") {
		translator = createGoogleTranslator({
			fetchImpl: nodeHttpsFetch,
			targetLang: values.to,
			...(values.from ? { sourceLang: values.from } : {}),
		});
	} else {
		translator = createLlmTranslator(await llmConfig(values));
	}
	const modelId = `${values.provider}:${values.model ?? ""}:${values["base-url"] ?? ""}`;
	const cachePath =
		values.cache ??
		join(
			homedir(),
			".cache",
			"bitextual-epub",
			`${sanitize(book.title || "book")}.${languageCode(values.to)}.jsonl`,
		);
	await mkdir(dirname(cachePath), { recursive: true });
	const cache = await loadCache(cachePath);
	const started = Date.now();
	const pairs = await translatePassages(passages, {
		...(choice.skip ? { skipPattern: choice.skip } : {}),
		...(choice.only ? { only: choice.only } : {}),
		batchBreaks: book.chapterStarts,
		onWarning: (message) => console.error(`warning: ${message}`),
		targetLanguage: values.to,
		translator,
		glossary,
		...(choice.limit === undefined ? {} : { limit: choice.limit }),
		cache,
		onResult: cacheWriter(cachePath),
		modelId,
		onProgress: (done, total, cost) => {
			const costText =
				cost > 0
					? `, $${cost.toFixed(4)}`
					: billedCharacters > 0
						? `, ${billedCharacters} characters billed`
						: "";
			console.error(
				`translated ${done}/${total} passages (${Math.round((Date.now() - started) / 1000)} s${costText})`,
			);
		},
	});
	if (deeplGlossary) {
		await deleteDeeplGlossary(deeplGlossary.apiKey, deeplGlossary.id);
	}
	return pairs.map(([, translation]) => translation[0] ?? "");
}

/** US dollars per token for an OpenRouter model, from its public price list. */
async function modelPrices(
	provider: string,
	model: string | undefined,
): Promise<{ input: number; output: number } | undefined> {
	if (provider !== "openrouter") {
		return undefined;
	}
	const id = model ?? "openai/gpt-6-luna";
	try {
		const response = await fetch("https://openrouter.ai/api/v1/models", {
			headers: { "User-Agent": "bitextual-epub" },
			signal: AbortSignal.timeout(20_000),
		});
		const data = (await response.json()) as {
			data: Array<{
				id: string;
				pricing: { prompt: string; completion: string };
			}>;
		};
		const entry = data.data.find((item) => item.id === id);
		return entry
			? {
					input: Number(entry.pricing.prompt),
					output: Number(entry.pricing.completion),
				}
			: undefined;
	} catch {
		return undefined;
	}
}

function describeTranslation(
	chapters: Chapter[],
	passages: string[],
	options: {
		only?: Set<number>;
		batchBreaks: Set<number>;
		prices?: { input: number; output: number };
		listChapters: boolean;
		chosen?: number[];
	},
): string {
	const money = (estimate: TranslationEstimate) =>
		estimate.cost == null
			? ""
			: estimate.cost < 0.001
				? ", under $0.001"
				: `, about $${estimate.cost.toFixed(estimate.cost < 0.1 ? 3 : 2)}`;
	const lines: string[] = [];
	if (options.listChapters) {
		for (const chapter of chapters) {
			const range = new Set(
				Array.from(
					{ length: chapter.end - chapter.start },
					(_, i) => chapter.start + i,
				),
			);
			const estimate = estimateTranslation(
				passages,
				{ only: range, batchBreaks: options.batchBreaks },
				options.prices,
			);
			const mark = options.chosen?.includes(chapter.number) ? "*" : " ";
			lines.push(
				`${mark}${String(chapter.number).padStart(3)}. ${chapter.title.slice(0, 60)} (${chapter.paragraphs} paragraph${chapter.paragraphs === 1 ? "" : "s"}${money(estimate)})`,
			);
		}
	}
	const total = estimateTranslation(
		passages,
		{
			...(options.only ? { only: options.only } : {}),
			batchBreaks: options.batchBreaks,
		},
		options.prices,
	);
	const minutes = Math.max(1, Math.round(total.seconds / 60));
	lines.push(
		`${options.chosen ? `Chapters ${options.chosen.join(",")}` : "Whole book"}: ${total.paragraphs} paragraphs, ${total.requests} requests, about ${minutes} min${money(total)}${options.prices ? "" : " (no price known for this model)"}`,
	);
	return `${lines.join("\n")}\n`;
}

async function llmConfig(values: {
	provider: string;
	model?: string | undefined;
	"base-url"?: string | undefined;
	"env-file"?: string | undefined;
}) {
	const env = await loadEnv(values["env-file"]);
	const provider = values.provider;
	if (provider === "openrouter") {
		return {
			url: "https://openrouter.ai/api/v1/chat/completions",
			apiKey: requireKey(env, "OPENROUTER_API_KEY"),
			model: values.model ?? "openai/gpt-6-luna",
			reportCost: true,
		};
	}
	if (provider === "openai") {
		return {
			url: "https://api.openai.com/v1/chat/completions",
			apiKey: requireKey(env, "OPENAI_API_KEY", "OPENAI_KEY"),
			model: values.model ?? "gpt-6-luna",
		};
	}
	if (provider === "compatible") {
		if (!values["base-url"] || !values.model) {
			throw new Error("--provider compatible needs --base-url and --model");
		}
		return {
			url: `${values["base-url"].replace(/\/$/, "")}/chat/completions`,
			// biome-ignore lint/complexity/useLiteralKeys: index signature access
			apiKey: env["LLM_API_KEY"] ?? "none",
			model: values.model,
		};
	}
	throw new Error(
		`unknown --provider ${provider}: use openrouter, openai, compatible, deepl or google`,
	);
}

async function loadEnv(envFile: string | undefined) {
	const env: Record<string, string | undefined> = { ...process.env };
	if (envFile) {
		for (const line of (await readFile(envFile, "utf8")).split("\n")) {
			const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
			if (match?.[1] && env[match[1]] === undefined) {
				env[match[1]] = match[2]?.replace(/^["']|["']$/g, "");
			}
		}
	}
	return env;
}

// The book's language as a DeepL source code, from franc's detection.
const FRANC_TO_DEEPL: Record<string, string> = {
	eng: "EN",
	fra: "FR",
	spa: "ES",
	deu: "DE",
	ita: "IT",
	por: "PT",
	nld: "NL",
	rus: "RU",
	pol: "PL",
	jpn: "JA",
	cmn: "ZH",
	kor: "KO",
	swe: "SV",
	dan: "DA",
	fin: "FI",
	ces: "CS",
	ell: "EL",
	tur: "TR",
	ukr: "UK",
	hun: "HU",
	ron: "RO",
	bul: "BG",
	slk: "SK",
	slv: "SL",
	lit: "LT",
	lav: "LV",
	est: "ET",
	ind: "ID",
	nob: "NB",
	arb: "AR",
};

function deeplSourceLanguage(text: string): string | undefined {
	return FRANC_TO_DEEPL[franc(text.slice(0, 20000))];
}

// Project Gutenberg books carry a licence before "*** START OF THE PROJECT
// GUTENBERG EBOOK …" and after "*** END OF …": not part of the book.
function requireKey(
	env: Record<string, string | undefined>,
	...names: string[]
) {
	for (const name of names) {
		if (env[name]) {
			return env[name] as string;
		}
	}
	throw new Error(
		`no API key: set ${names[0]} in the environment or in a file given with --env-file`,
	);
}

function sanitize(name: string): string {
	return name.replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 80);
}

function writeAlignmentReport(report: AlignmentReport): void {
	console.error(
		`bitextual alignment report:\n${JSON.stringify(report, null, 2)}`,
	);
}

const currentFile = fileURLToPath(import.meta.url);
const isDirectlyExecuted = currentFile === process.argv[1];
if (isDirectlyExecuted) {
	await main();
}

/**
 * A minimal fetch over node:https. Google's free translation endpoint answers
 * Node's built-in fetch with HTTP 429 (it seems to recognise the client), but
 * not plain node:https requests.
 */
function nodeHttpsFetch(
	input: string | URL | Request,
	init?: RequestInit,
): Promise<Response> {
	return new Promise((resolve, reject) => {
		const url = new URL(String(input));
		const body = typeof init?.body === "string" ? init.body : undefined;
		const headers: Record<string, string> = {
			"User-Agent": "Mozilla/5.0",
			...(init?.headers as Record<string, string> | undefined),
		};
		if (body !== undefined) {
			headers["Content-Length"] = String(Buffer.byteLength(body));
		}
		const req = httpsRequest(
			url,
			{ method: init?.method ?? "GET", headers, timeout: 60_000 },
			(res) => {
				const chunks: Buffer[] = [];
				res.on("data", (chunk: Buffer) => chunks.push(chunk));
				res.on("end", () => {
					resolve(
						new Response(Buffer.concat(chunks), {
							status: res.statusCode ?? 500,
						}),
					);
				});
				res.on("error", reject);
			},
		);
		req.on("timeout", () => req.destroy(new Error("request timed out")));
		req.on("error", reject);
		if (body !== undefined) {
			req.write(body);
		}
		req.end();
	});
}
