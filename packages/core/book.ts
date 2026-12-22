// Reading a book for machine translation: its paragraphs (the elements
// notes attach to), without Project Gutenberg's licence, and its chapters.
// Shared by the command line and the website.

import {
	type TranslationUnit,
	translationUnits,
	wrapLooseText,
} from "./bilingual-epub.ts";
import { bookChapters, type Chapter, epubTableOfContents } from "./chapters.ts";
import {
	type EpubSpineDocument,
	epubSpineDocuments,
	epubToText,
} from "./epub.ts";
import { toArrayBuffer } from "./pipeline.ts";
import { languageName } from "./reader.ts";

export {
	findGaps,
	GAP_KINDS,
	gapIndexes,
	gutenbergBody,
	gutenbergRange,
	readBookForTranslation,
};
export type { GapKind, Gaps };
export type { BookForTranslation };

type BookForTranslation = {
	title: string;
	bytes: ArrayBuffer;
	spine: EpubSpineDocument[];
	units: TranslationUnit[];
	chapters: Chapter[];
	/** Every chapter start, as batch breaks: cached batches then match whichever chapters are chosen. */
	chapterStarts: Set<number>;
};

async function readBookForTranslation(
	input: Uint8Array | ArrayBuffer,
): Promise<BookForTranslation> {
	const bytes = toArrayBuffer(input);
	const [book, documents, toc] = await Promise.all([
		epubToText(bytes),
		epubSpineDocuments(bytes),
		epubTableOfContents(bytes),
	]);
	const spine = wrapLooseText(documents);
	const units = gutenbergBody(translationUnits(spine)).filter(
		(unit) => !unit.skip,
	);
	const chapters = bookChapters(spine, units, toc);
	return {
		title: book.title,
		bytes,
		spine,
		units,
		chapters,
		chapterStarts: new Set(chapters.map((chapter) => chapter.start)),
	};
}

/** Drops Project Gutenberg's header and licence, keeping the book between its markers. */
function gutenbergBody<T extends { text: string }>(units: T[]): T[] {
	const [from, to] = gutenbergRange(units);
	return from === 0 && to === units.length ? units : units.slice(from, to);
}

/** Where gutenbergBody's units are in the list: [from, to). */
function gutenbergRange<T extends { text: string }>(
	units: T[],
): [number, number] {
	const start = units.findIndex((unit) =>
		/\*\*\*\s*START OF (THE|THIS) PROJECT GUTENBERG/i.test(unit.text),
	);
	const end = units.findIndex((unit) =>
		/\*\*\*\s*END OF (THE|THIS) PROJECT GUTENBERG/i.test(unit.text),
	);
	if (start < 0 && end < 0) {
		return [0, units.length];
	}
	return [start + 1, end < 0 ? units.length : end];
}

/**
 * The paragraphs a bilingual book still lacks a translation for: all of
 * them, or only the book's own notes.
 */
/**
 * What filling the gaps translates:
 * - notes: the book's own footnotes;
 * - passages: those, and passages the translation lacks (a preface, an
 *   afterword, a missing scene): paragraphs that read as prose, with the
 *   heading before them; not contents entries or title-page lines;
 * - all: everything left without a translation.
 */
type GapKind = "notes" | "passages" | "all";

const GAP_KINDS: GapKind[] = ["notes", "passages", "all"];

function gapIndexes(units: TranslationUnit[], which: GapKind): Set<number> {
	const gaps = new Set<number>();
	const missing = which === "passages" ? missingPassages(units) : new Set();
	units.forEach((unit, index) => {
		if (unit.covered) {
			return;
		}
		if (which === "all" || unit.footnote) {
			gaps.add(index);
		} else if (which === "passages" && missing.has(index) && isProse(unit)) {
			gaps.add(index);
			// its heading, and any headings just above it
			for (let i = index - 1; i >= 0; i--) {
				const before = units[i];
				if (!before?.heading || before.covered || before.contents) {
					break;
				}
				gaps.add(i);
			}
		}
	});
	return gaps;
}

/**
 * Paragraphs in a stretch the translation lacks: a run of at least three
 * untranslated paragraphs in a row, or a page where nothing is translated
 * (a preface, a dedication, a blurb). A lone untranslated paragraph between
 * translated ones is usually one the matcher merged into its neighbour's
 * translation; filling it would show it twice.
 */
function missingPassages(units: TranslationUnit[]): Set<number> {
	const body = (unit: TranslationUnit) => !unit.footnote;
	const translatedPages = new Set(
		units.filter((unit) => unit.covered).map((unit) => unit.documentIndex),
	);
	const missing = new Set<number>();
	let run: number[] = [];
	const close = () => {
		if (run.length >= 3) {
			for (const index of run) {
				missing.add(index);
			}
		}
		run = [];
	};
	units.forEach((unit, index) => {
		if (!body(unit)) {
			return;
		}
		if (!translatedPages.has(unit.documentIndex)) {
			missing.add(index);
		}
		if (unit.covered) {
			close();
		} else {
			run.push(index);
		}
	});
	close();
	return missing;
}

/** Reads as prose: eight words or more, ending like a sentence. */
function isProse(unit: TranslationUnit): boolean {
	if (unit.contents || unit.heading) {
		return false;
	}
	const text = unit.text.trim();
	const words = text.split(/\s+/).filter((word) => /\p{L}/u.test(word));
	return words.length >= 8 && /[.!?:;…»"”’)\]]$/u.test(text);
}

type Gaps = {
	book: BookForTranslation;
	/** The paragraphs to translate. */
	only: Set<number>;
	/** The notes' language code, for the new notes. */
	language: string;
	/** Its name, for the model. */
	languageName: string;
};

/**
 * What a bilingual book (footnote or inline) still lacks a translation
 * for, and the language its translations are in.
 */
async function findGaps(
	epub: Uint8Array | ArrayBuffer,
	which: GapKind,
): Promise<Gaps> {
	const book = await readBookForTranslation(epub);
	const language = notesLanguage(book.spine) ?? "en";
	return {
		book,
		only: gapIndexes(book.units, which),
		language,
		languageName: languageName(language),
	};
}

/** The language of the first translation in the book. */
function notesLanguage(spine: Array<{ html: string }>): string | undefined {
	for (const document of spine) {
		const at = document.html.search(
			/bitextual-(translation-note|inline-translation)/,
		);
		const lang =
			at < 0
				? undefined
				: document.html.slice(at, at + 400).match(/\slang="([^"]+)"/)?.[1];
		if (lang) {
			return lang;
		}
	}
	return undefined;
}
