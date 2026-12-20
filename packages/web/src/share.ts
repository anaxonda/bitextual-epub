// "Send / Share…": a book handed to the phone's or computer's own share
// menu (Mail, the Kindle app, Files, a reader app), or, where the browser
// can't share files (Android Chrome refuses EPUBs, Firefox shares no
// files), downloaded, with a short how-to for Kindle, Kobo and other
// readers. Nothing goes through a server: the file goes from this page to
// the user's own apps.

export { initShare, type Prepared, sendHelp, shareFile, wireShare };

/** A file made to be shared. */
type Prepared = { blob: Blob; name: string; title: string };

/** Amazon's limit for a document sent by email. */
const EMAIL_LIMIT = 50 * 1024 * 1024;

const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;

let saveFile: (blob: Blob, name: string) => void = () => {};

/**
 * Shares the file, or downloads it and shows the how-to. "retry": the
 * browser wanted a fresh tap (making the file took too long after the
 * click), so the caller asks for one.
 */
async function shareFile(
	prepared: Prepared,
): Promise<"shared" | "cancelled" | "downloaded" | "retry"> {
	const file = new File([prepared.blob], prepared.name, {
		type: prepared.blob.type || "application/epub+zip",
	});
	const big = file.size > EMAIL_LIMIT;
	let canShare = false;
	try {
		canShare = navigator.canShare?.({ files: [file] }) === true;
	} catch {}
	if (canShare) {
		try {
			await navigator.share({ files: [file], title: prepared.title });
			if (big) {
				sendHelp({ big });
			}
			return "shared";
		} catch (error) {
			const name = (error as Error | undefined)?.name;
			if (name === "AbortError") {
				return "cancelled";
			}
			if (name === "NotAllowedError") {
				return "retry";
			}
			// anything else: download it instead
		}
	}
	saveFile(prepared.blob, prepared.name);
	sendHelp({ downloaded: prepared.name, big });
	return "downloaded";
}

/**
 * Makes `button` share what `make` prepares. A file prepared but refused
 * for want of a fresh tap is kept, and the button asks for that tap; it's
 * dropped once `key` (the format chosen) changes.
 */
function wireShare(
	button: HTMLButtonElement,
	key: () => string,
	make: () => Promise<Prepared | undefined>,
) {
	const label = button.textContent ?? "";
	let ready: { key: string; prepared: Prepared } | undefined;
	button.addEventListener("click", async () => {
		const wanted = key();
		let prepared = ready?.key === wanted ? ready.prepared : undefined;
		ready = undefined;
		button.textContent = label;
		if (!prepared) {
			button.disabled = true;
			button.textContent = "Preparing…";
			try {
				prepared = await make();
			} finally {
				button.disabled = false;
				button.textContent = label;
			}
		}
		if (!prepared) {
			return;
		}
		if ((await shareFile(prepared)) === "retry") {
			ready = { key: wanted, prepared };
			button.textContent = "Ready: tap to share";
		}
	});
}

/** The how-to: after a download, it says where the file went. */
function sendHelp(options: { downloaded?: string; big?: boolean } = {}) {
	const dialog = $<HTMLDialogElement>("send-help");
	$("send-downloaded").hidden = !options.downloaded;
	$("send-file").textContent = options.downloaded ?? "";
	$("send-big").hidden = !options.big;
	if (!dialog.open) {
		dialog.showModal();
	}
	dialog.scrollTop = 0;
}

function initShare(save: (blob: Blob, name: string) => void) {
	saveFile = save;
	const dialog = $<HTMLDialogElement>("send-help");
	// a tap on the dimmed page around it closes it
	dialog.addEventListener("click", (event) => {
		if (event.target === dialog) {
			const box = dialog.getBoundingClientRect();
			const { clientX: x, clientY: y } = event;
			if (x < box.left || x > box.right || y < box.top || y > box.bottom) {
				dialog.close();
			}
		}
	});
	for (const link of document.querySelectorAll<HTMLElement>(".send-how")) {
		link.addEventListener("click", () => sendHelp());
	}
}
