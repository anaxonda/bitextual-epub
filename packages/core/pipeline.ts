// The whole "original + published translation → bilingual book" pipeline,
// shared by the command line and the website. Only reading files differs:
// the caller passes a function that loads an alignment dictionary.

import { franc } from "franc-min";
import {
	type AlignedParagraphPair,
	type AlignmentConfig,
	type AlignmentReport,
	alignTextSectionsWithReport,
	mergeTargetChapterRangesForSource,
	splitSectionsAtChapterHeadings,
	type TranslationOnly,
	withoutGutenbergLicense,
} from "./align.ts";
import {
	type BilingualEpubMode,
	createBilingualEpub,
	type ParagraphBreaks,
	repairSourceEpub,
} from "./bilingual-epub.ts";
import {
	type EpubSpineDocument,
	epubSections,
	epubSpineDocuments,
	epubToText,
} from "./epub.ts";

export { alignBooks, bilingualEpubFromAlignment, toArrayBuffer };
export type { AlignedBooks, ChapterRepairSummary, DictionaryLoader };

/** Returns the `<target>-<source>.dic` contents, or undefined if there is none. */
type DictionaryLoader = (
	targetLang: string,
	sourceLang: string,
) => Promise<Uint8Array | undefined>;

type AlignedBooks = {
	title: string;
	sourceLang: string;
	targetLang: string;
	sourceBytes: ArrayBuffer;
	sourceSpine: EpubSpineDocument[];
	alignedParagraphs: AlignedParagraphPair[];
	/** Parts only the translation has (a foreword, a translator's note). */
	translationOnly: TranslationOnly[];
	report: AlignmentReport;
	dictionaryFound: boolean;
};

type ChapterRepairSummary = { chapter: string; path: string }[];

function toArrayBuffer(bytes: Uint8Array | ArrayBuffer): ArrayBuffer {
	if (bytes instanceof ArrayBuffer) {
		return bytes;
	}
	return bytes.buffer.slice(
		bytes.byteOffset,
		bytes.byteOffset + bytes.byteLength,
	) as ArrayBuffer;
}

async function alignBooks(
	sourceInput: Uint8Array | ArrayBuffer,
	targetInput: Uint8Array | ArrayBuffer,
	loadDictionary: DictionaryLoader,
	meta?: Map<string, string>,
): Promise<AlignedBooks> {
	const sourceBytes = toArrayBuffer(sourceInput);
	const targetBytes = toArrayBuffer(targetInput);
	const [sourceText, targetText, sourceSections, targetSections, sourceSpine] =
		await Promise.all([
			epubToText(sourceBytes),
			epubToText(targetBytes),
			epubSections(sourceBytes),
			epubSections(targetBytes),
			epubSpineDocuments(sourceBytes),
		]);
	const sourceLang = franc(sourceText.text.slice(0, 100_000));
	const targetLang = franc(targetText.text.slice(0, 100_000));
	const dictionary = await loadDictionary(targetLang, sourceLang);
	const alignConfig: AlignmentConfig = {
		sourceLang,
		targetLang,
		hunalignDictData: dictionary ?? new Uint8Array(),
		...(meta ? { meta } : {}),
	};
	const splitSource = splitSectionsAtChapterHeadings(
		withoutGutenbergLicense(sourceSections),
	);
	const splitTarget = splitSectionsAtChapterHeadings(
		withoutGutenbergLicense(targetSections),
	);
	const { alignedParagraphs, report, translationOnly } =
		await alignTextSectionsWithReport(
			sourceText.text,
			targetText.text,
			splitSource,
			mergeTargetChapterRangesForSource(splitSource, splitTarget),
			alignConfig,
		);
	return {
		title: sourceText.title,
		sourceLang,
		targetLang,
		sourceBytes,
		sourceSpine,
		alignedParagraphs,
		translationOnly,
		report,
		dictionaryFound: dictionary != null && dictionary.length > 0,
	};
}

/**
 * Writes the bilingual EPUB. With `repair` (the default), chapter headings
 * and navigation the original lacks but the translation has are restored
 * first, so the book gets a usable table of contents.
 */
async function bilingualEpubFromAlignment(
	books: AlignedBooks,
	mode: BilingualEpubMode,
	options: {
		repair?: boolean;
		paragraphBreaks?: ParagraphBreaks;
		/** Parts only the translation has become ✻ footnotes. */
		keepUnmatched?: boolean;
	} = {},
): Promise<{ epub: Uint8Array; repaired: ChapterRepairSummary }> {
	let sourceBytes = books.sourceBytes;
	let spine = books.sourceSpine;
	let repaired: ChapterRepairSummary = [];
	if (options.repair !== false) {
		const result = await repairSourceEpub(
			sourceBytes,
			books.alignedParagraphs,
			spine,
		);
		if (result.recovered.length > 0) {
			sourceBytes = toArrayBuffer(result.epub);
			spine = await epubSpineDocuments(sourceBytes);
			repaired = result.recovered.map((repair) => ({
				chapter: String(repair.chapter),
				path: repair.path,
			}));
		}
	}
	const epub = await createBilingualEpub(
		sourceBytes,
		books.title,
		books.targetLang,
		books.alignedParagraphs,
		spine,
		mode,
		{
			paragraphBreaks: options.paragraphBreaks ?? "lines",
			...(options.keepUnmatched
				? { translationOnly: books.translationOnly }
				: {}),
		},
	);
	return { epub, repaired };
}
