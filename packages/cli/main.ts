import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
	type AlignmentConfig,
	type AlignmentReport,
	alignTextSectionsWithReport,
	alignTexts,
	mergeTargetChapterRangesForSource,
	splitSectionsAtChapterHeadings,
} from "@bitextual/core/align.ts";
import {
	type BilingualEpubMode,
	createBilingualEpub,
	repairSourceEpub,
} from "@bitextual/core/bilingual-epub.ts";
import {
	epubSections,
	epubSpineDocuments,
	epubToText,
} from "@bitextual/core/epub.ts";
import { createAlignmentSidecar } from "@bitextual/core/sidecar.ts";
import { franc } from "franc-min";
import pkg from "./package.json" with { type: "json" };

export { go };

async function main() {
	const out = await go(process.argv.slice(2));
	process.stdout.write(out);
}

async function go(args: string[]): Promise<Uint8Array> {
	if (args.length !== 3) {
		throw new Error(`Invalid number of arguments: ${args.length}`);
	}

	const [outFormat, sourcePath, targetPath] = args as [string, string, string];
	if (outFormat === "--html") {
		const html = await goHtml(sourcePath, targetPath);
		return new TextEncoder().encode(html);
	}
	if (outFormat === "--epub") {
		return goEpub(sourcePath, targetPath, "footnotes");
	}
	if (outFormat === "--inline-epub") {
		return goEpub(sourcePath, targetPath, "inline");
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

async function goHtml(sourcePath: string, targetPath: string) {
	const ctx = await alignmentContext(sourcePath, targetPath);
	return alignTexts(
		ctx.sourceText.title,
		ctx.sourceText.text,
		ctx.targetText.text,
		ctx.alignConfig,
	);
}

async function goEpub(
	sourcePath: string,
	targetPath: string,
	mode: BilingualEpubMode,
) {
	const ctx = await alignmentContext(sourcePath, targetPath);
	const { alignedParagraphs, report } = await alignTextSectionsWithReport(
		ctx.sourceText.text,
		ctx.targetText.text,
		ctx.sourceSections,
		ctx.targetSections,
		ctx.alignConfig,
	);
	writeAlignmentReport(report);
	return createBilingualEpub(
		ctx.sourceEpubBytes,
		ctx.sourceText.title,
		ctx.alignConfig.targetLang,
		alignedParagraphs,
		ctx.sourceSpineDocuments,
		mode,
	);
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
	const splitSourceSections = splitSectionsAtChapterHeadings(sourceSections);
	const splitTargetSections = splitSectionsAtChapterHeadings(targetSections);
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
