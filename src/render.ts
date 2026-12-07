import { execFile } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export interface RenderOnSaveSettings {
	enabled: boolean;
	/** Extension of `${outputFilePath}`, without the leading dot. */
	outputExtension: string;
	/** argv array (no shell). Supports `${inputFilePath}` and `${outputFilePath}`. */
	command: string[];
}

const extensionPattern = /^[a-z0-9_-]+$/i;

/**
 * Turns whatever the client sent into valid settings. Invalid parts fall back to their defaults.
 */
export function normalizeRenderOnSaveSettings(raw: unknown): RenderOnSaveSettings {
	const r = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};

	const enabled = r.enabled === true;

	const outputExtension =
		typeof r.outputExtension === "string" && extensionPattern.test(r.outputExtension)
			? r.outputExtension
			: "svg";

	const command =
		Array.isArray(r.command) &&
		r.command.length > 0 &&
		r.command.every(a => typeof a === "string") &&
		r.command[0] !== ""
			? [...(r.command as string[])]
			: ["dot", `-T${outputExtension}`, "-o", "${outputFilePath}", "${inputFilePath}"];

	return { enabled, outputExtension, command };
}

/**
 * `a/b/graph.dot` -> `a/b/graph.svg`. Never returns the input path itself.
 */
function outputPathFor(inputFilePath: string, extension: string): string {
	const parsed = path.parse(inputFilePath);
	// Case-insensitive, as `Graph.DOT` and `Graph.dot` are the same file on macOS and Windows
	return parsed.ext.toLowerCase() === `.${extension.toLowerCase()}`
		? `${inputFilePath}.${extension}`
		: path.join(parsed.dir, `${parsed.name}.${extension}`);
}

/**
 * Replaces `${name}` in every argument (VS Code task style). Unknown placeholders are left as they are.
 */
function expandCommand(template: readonly string[], vars: Record<string, string>): string[] {
	return template.map(arg =>
		arg.replace(/\$\{([A-Za-z]+)\}/g, (match, name: string) =>
			Object.hasOwn(vars, name) ? vars[name] : match,
		),
	);
}

type RenderResult =
	/** Not enabled, or the document is not a file on disk */
	| { kind: "skipped" }
	| { kind: "rendered" }
	/** Aborted by a newer save of the same document */
	| { kind: "superseded" }
	| { kind: "failed"; input: string; message: string };

export function createRenderer({ timeoutMs = 30_000 }: { timeoutMs?: number } = {}) {
	/** In-flight renders, by document URI */
	const running = new Map<string, AbortController>();

	function renderOnSave(uri: string, settings: RenderOnSaveSettings): Promise<RenderResult> {
		if (!settings.enabled || !uri.startsWith("file:")) {
			return Promise.resolve({ kind: "skipped" });
		}

		running.get(uri)?.abort();

		const controller = new AbortController();
		running.set(uri, controller);
		let input = uri;

		// Never rejects: fileURLToPath (e.g. UNC URIs on POSIX) and execFile (e.g. NUL in an argument)
		// can throw, which would otherwise end up as an unhandled rejection in the server.
		return new Promise<RenderResult>(resolve => {
			const inputFilePath = fileURLToPath(uri);
			input = inputFilePath;
			const outputFilePath = outputPathFor(inputFilePath, settings.outputExtension);
			const [file, ...args] = expandCommand(settings.command, {
				inputFilePath,
				outputFilePath,
			});

			execFile(
				file,
				args,
				{
					cwd: path.dirname(inputFilePath),
					signal: controller.signal,
					timeout: timeoutMs,
					windowsHide: true,
				},
				(error, _stdout, stderr) => {
					if (running.get(uri) === controller) running.delete(uri);

					if (!error) return resolve({ kind: "rendered" });
					if (error.name === "AbortError") return resolve({ kind: "superseded" });

					const message =
						(error as NodeJS.ErrnoException).code === "ENOENT"
							? `command not found: ${file}`
							: error.killed
								? `command timed out after ${timeoutMs / 1000}s: ${file}`
								: (stderr.trim() || error.message).slice(0, 500);
					resolve({ kind: "failed", input, message });
				},
			);
		}).catch((error: unknown) => {
			if (running.get(uri) === controller) running.delete(uri);
			return {
				kind: "failed",
				input,
				message: error instanceof Error ? error.message : String(error),
			};
		});
	}

	return { renderOnSave };
}
