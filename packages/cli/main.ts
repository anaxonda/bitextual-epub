import { mkdir, readFile } from "node:fs/promises";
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
	repairSourceEpub,
} from "@bitextual/core/bilingual-epub.ts";
import { readBookForTranslation } from "@bitextual/core/book.ts";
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

async function go(allArgs: string[]): Promise<Uint8Array> {
	if (allArgs[0] === "--translate") {
		return goTranslate(allArgs.slice(1));
	}
	const repair = !allArgs.includes("--no-repair");
	const args = allArgs.filter((arg) => arg !== "--no-repair");
	if (args.length !== 3) {
		throw new Error(`Invalid number of arguments: ${args.length}`);
	}

	const [outFormat, sourcePath, targetPath] = args as [string, string, string];
	if (outFormat === "--html") {
		const epub = await goEpub(sourcePath, targetPath, "footnotes", repair);
		return new TextEncoder().encode(await createReaderHtml(epub));
	}
	if (outFormat === "--epub") {
		return goEpub(sourcePath, targetPath, "footnotes", repair);
	}
	if (outFormat === "--inline-epub") {
		return goEpub(sourcePath, targetPath, "inline", repair);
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
  --provider NAME      openrouter (default), openai, compatible, or deepl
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
	const limit = values.limit === undefined ? undefined : Number(values.limit);
	if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) {
		throw new Error(
			`--limit must be a positive whole number, not ${values.limit}`,
		);
	}
	const skipPattern = values.skip ? new RegExp(values.skip, "iu") : undefined;
	const started = Date.now();
	const pairs = await translatePassages(passages, {
		...(skipPattern ? { skipPattern } : {}),
		...(only ? { only } : {}),
		batchBreaks: book.chapterStarts,
		onWarning: (message) => console.error(`warning: ${message}`),
		targetLanguage: values.to,
		translator,
		glossary,
		...(limit === undefined ? {} : { limit }),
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
	const epub = await createTranslatedEpub(
		bookBytes,
		spine,
		units,
		pairs.map(([, translation]) => translation[0] ?? ""),
		languageCode(values.to),
		values.inline && !values.html ? "inline" : "footnotes",
		{ machineTranslation: true },
	);
	return values.html
		? new TextEncoder().encode(await createReaderHtml(epub))
		: epub;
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
		`unknown --provider ${provider}: use openrouter, openai, compatible or deepl`,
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
