// Reading a book for machine translation: its paragraphs (the elements
// notes attach to), without Project Gutenberg's licence, and its chapters.
// Shared by the command line and the website.

import { type TranslationUnit, translationUnits } from "./bilingual-epub.ts";
import { bookChapters, type Chapter, epubTableOfContents } from "./chapters.ts";
import {
	type EpubSpineDocument,
	epubSpineDocuments,
	epubToText,
} from "./epub.ts";
import { toArrayBuffer } from "./pipeline.ts";
import { languageName } from "./reader.ts";

export { findGaps, gapIndexes, gutenbergBody, readBookForTranslation };
export type { Gaps };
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
	const [book, spine, toc] = await Promise.all([
		epubToText(bytes),
		epubSpineDocuments(bytes),
		epubTableOfContents(bytes),
	]);
	const units = gutenbergBody(translationUnits(spine));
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
	const start = units.findIndex((unit) =>
		/\*\*\*\s*START OF (THE|THIS) PROJECT GUTENBERG/i.test(unit.text),
	);
	const end = units.findIndex((unit) =>
		/\*\*\*\s*END OF (THE|THIS) PROJECT GUTENBERG/i.test(unit.text),
	);
	if (start < 0 && end < 0) {
		return units;
	}
	return units.slice(start + 1, end < 0 ? units.length : end);
}

/**
 * The paragraphs a bilingual book still lacks a translation for: all of
 * them, or only the book's own notes.
 */
function gapIndexes(
	units: Array<{ covered: boolean; footnote: boolean }>,
	which: "all" | "notes",
): Set<number> {
	const gaps = new Set<number>();
	units.forEach((unit, index) => {
		if (!unit.covered && (which === "all" || unit.footnote)) {
			gaps.add(index);
		}
	});
	return gaps;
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
	which: "all" | "notes",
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
