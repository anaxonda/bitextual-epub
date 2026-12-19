import type { AlignedParagraphPair } from "./align.ts";
import { partitionAlignedParagraphsBySections } from "./alignment-sections.ts";
import type { EpubSectionContent } from "./epub.ts";
import JSZip from "jszip";

export { createBilingualEpub };

type RenderableSection = {
	fileName: string;
	id: string;
	title: string;
	pairs: AlignedParagraphPair[];
};

async function createBilingualEpub(
	title: string,
	sourceLang: string,
	targetLang: string,
	alignedParagraphs: AlignedParagraphPair[],
	sourceSections: EpubSectionContent[],
	meta?: Map<string, string>,
): Promise<Uint8Array> {
	const zip = new JSZip();
	const safeTitle = title.trim().length > 0 ? title : "Bilingual Book";
	const identifier = `urn:bitextual:${slugify(safeTitle) || "book"}`;
	const renderableSections = buildRenderableSections(sourceSections, alignedParagraphs);

	zip.file("mimetype", "application/epub+zip", {
		compression: "STORE",
	});
	zip.file("META-INF/container.xml", containerXml());
	zip.file(
		"OEBPS/content.opf",
		contentOpf(
			safeTitle,
			sourceLang,
			targetLang,
			identifier,
			renderableSections,
			meta,
		),
	);
	zip.file("OEBPS/nav.xhtml", navXhtml(safeTitle, sourceLang, renderableSections));
	for (const section of renderableSections) {
		zip.file(
			`OEBPS/${section.fileName}`,
			sectionXhtml(safeTitle, sourceLang, targetLang, section),
		);
	}

	return zip.generateAsync({
		type: "uint8array",
		mimeType: "application/epub+zip",
		compression: "DEFLATE",
	});
}

function buildRenderableSections(
	sourceSections: EpubSectionContent[],
	alignedParagraphs: AlignedParagraphPair[],
): RenderableSection[] {
	return partitionAlignedParagraphsBySections(
		sourceSections,
		alignedParagraphs,
		() => undefined,
	).map((section) => ({
		fileName: section.fileName,
		id: section.id,
		title: section.title,
		pairs: section.pairs,
	}));
}

function containerXml(): string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;
}

function contentOpf(
	title: string,
	sourceLang: string,
	targetLang: string,
	identifier: string,
	sections: RenderableSection[],
	meta?: Map<string, string>,
): string {
	const metaXml =
		meta === undefined
			? ""
			: Array.from(meta.entries())
					.map(
						([key, value]) =>
							`    <meta property="bitextual:${xmlEscape(key)}">${xmlEscape(value)}</meta>`,
					)
					.join("\n");
	const metadataBlock = metaXml.length > 0 ? `\n${metaXml}` : "";
	const manifestItems = [
		'    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
		...sections.map(
			(section, index) =>
				`    <item id="section-${index + 1}" href="${section.fileName}" media-type="application/xhtml+xml"/>`,
		),
	].join("\n");
	const spineItems = sections
		.map((_, index) => `    <itemref idref="section-${index + 1}"/>`)
		.join("\n");

	return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${xmlEscape(sourceLang)}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">${xmlEscape(identifier)}</dc:identifier>
    <dc:title>${xmlEscape(title)}</dc:title>
    <dc:language>${xmlEscape(sourceLang)}</dc:language>
    <dc:language>${xmlEscape(targetLang)}</dc:language>
${metadataBlock}
  </metadata>
  <manifest>
${manifestItems}
  </manifest>
  <spine>
${spineItems}
  </spine>
</package>`;
}

function navXhtml(
	title: string,
	sourceLang: string,
	sections: RenderableSection[],
): string {
	const links = sections
		.map(
			(section) =>
				`        <li><a href="${section.fileName}#${section.id}">${xmlEscape(section.title)}</a></li>`,
		)
		.join("\n");

	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${xmlEscape(sourceLang)}" xml:lang="${xmlEscape(sourceLang)}">
  <head>
    <title>${xmlEscape(title)}</title>
  </head>
  <body>
    <nav epub:type="toc" id="toc">
      <h1>${xmlEscape(title)}</h1>
      <ol>
${links}
      </ol>
    </nav>
  </body>
</html>`;
}

function sectionXhtml(
	bookTitle: string,
	sourceLang: string,
	targetLang: string,
	section: RenderableSection,
): string {
	const renderedParagraphs: string[] = [];
	const renderedNotes: string[] = [];
	let noteIndex = 1;

	for (const [pairIndex, [sourceParas, targetParas]] of section.pairs.entries()) {
		const normalizedSourceParas = normalizeParagraphs(sourceParas);
		if (normalizedSourceParas.length === 0) {
			continue;
		}
		const normalizedTargetParas = normalizeParagraphs(targetParas);
		const translation = joinedParagraphs(normalizedTargetParas, targetLang);
		for (const [sourceIndex, sourcePara] of normalizedSourceParas.entries()) {
			const paragraphId = `p${noteIndex}`;
			const noteId = `note${noteIndex}`;
			renderedParagraphs.push(
				`      <p id="${paragraphId}" lang="${xmlEscape(sourceLang)}" xml:lang="${xmlEscape(sourceLang)}" data-bt-pair="${pairIndex + 1}" data-bt-source-index="${sourceIndex + 1}">${xmlEscape(sourcePara)} <a href="#${noteId}" id="${noteId}-ref" epub:type="noteref" role="doc-noteref" class="note-ref">↔</a></p>`,
			);
			renderedNotes.push(
				`      <aside id="${noteId}" epub:type="footnote" role="doc-footnote" class="translation-note" data-bt-section="${xmlEscape(section.id)}"><p lang="${xmlEscape(targetLang)}" xml:lang="${xmlEscape(targetLang)}">${translation}</p></aside>`,
			);
			noteIndex += 1;
		}
	}

	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${xmlEscape(sourceLang)}" xml:lang="${xmlEscape(sourceLang)}">
  <head>
    <title>${xmlEscape(section.title)}</title>
    <style>
      body { line-height: 1.45; }
      h1 { margin-bottom: 1.2em; }
      p { margin: 0 0 0.9em; }
      .note-ref { font-size: 0.8em; vertical-align: super; text-decoration: none; }
      .translation-note { margin-top: 1em; }
      .translation-note p { margin: 0 0 0.9em; }
    </style>
  </head>
  <body>
    <section id="${xmlEscape(section.id)}" epub:type="bodymatter chapter">
      <h1>${xmlEscape(section.title)}</h1>
${renderedParagraphs.join("\n")}
    </section>
    <section id="${xmlEscape(section.id)}-footnotes" epub:type="footnotes">
      <h2>${xmlEscape(bookTitle)} Translations</h2>
${renderedNotes.join("\n")}
    </section>
  </body>
</html>`;
}

function joinedParagraphs(paragraphs: string[], lang: string): string {
	if (paragraphs.length === 0) {
		return `<span lang="${xmlEscape(lang)}" xml:lang="${xmlEscape(lang)}">[no aligned translation]</span>`;
	}
	return paragraphs
		.map(
			(paragraph) =>
				`<span lang="${xmlEscape(lang)}" xml:lang="${xmlEscape(lang)}">${xmlEscape(paragraph)}</span>`,
		)
		.join(" / ");
}

function normalizeParagraphs(paragraphs: string[]): string[] {
	return paragraphs
		.filter((paragraph): paragraph is string => typeof paragraph === "string")
		.map((paragraph) => paragraph.trim())
		.filter((paragraph) => paragraph.length > 0);
}

function slugify(input: string): string {
	return input
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

function xmlEscape(input: string | undefined): string {
	return (input ?? "")
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&apos;");
}
