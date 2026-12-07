import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { after, describe, test } from "node:test";
import { pathToFileURL } from "node:url";

import { createRenderer, normalizeRenderOnSaveSettings } from "./render.ts";

void test("normalizes render settings", () => {
	const defaults = {
		enabled: false,
		outputExtension: "svg",
		command: ["dot", "-Tsvg", "-o", "${outputFilePath}", "${inputFilePath}"],
	};
	const custom = {
		enabled: true,
		outputExtension: "png",
		command: ["dot", "-Tpng:cairo", "-Gdpi=150", "${inputFilePath}"],
	};
	const cases = [
		{ raw: undefined, expected: defaults },
		{ raw: null, expected: defaults },
		{
			raw: { enabled: "true", outputExtension: "../png", command: "dot -Tpng" },
			expected: defaults,
		},
		{ raw: { command: [] }, expected: defaults },
		{ raw: { command: [""] }, expected: defaults },
		{ raw: { command: ["dot", 1] }, expected: defaults },
		{ raw: { outputExtension: ".png" }, expected: defaults },
		{ raw: { outputExtension: "png:cairo" }, expected: defaults },
		{ raw: { enabled: true }, expected: { ...defaults, enabled: true } },
		{
			raw: { enabled: true, outputExtension: "png" },
			expected: {
				...custom,
				command: ["dot", "-Tpng", "-o", "${outputFilePath}", "${inputFilePath}"],
			},
		},
		{ raw: custom, expected: custom },
	];
	for (const { raw, expected } of cases) {
		assert.deepEqual(normalizeRenderOnSaveSettings(raw), expected);
	}
});

void describe("createRenderer", () => {
	const dir = mkdtempSync(path.join(tmpdir(), "dot-ls-render-"));
	after(() => rmSync(dir, { recursive: true, force: true }));

	const inputFilePath = path.join(dir, "my graph.DOT");
	const text = "digraph { a -> b }";
	writeFileSync(inputFilePath, text);
	const uri = pathToFileURL(inputFilePath).href;

	/** Runs a node script instead of dot, so Graphviz is not needed */
	const nodeScript = (script: string) => ({
		enabled: true,
		outputExtension: "txt",
		command: [process.execPath, "-e", script, "${inputFilePath}", "${outputFilePath}"],
	});
	const copy = nodeScript("require('fs').copyFileSync(process.argv[1], process.argv[2])");
	const sleep = nodeScript("setTimeout(() => {}, 10000)");

	void test("renders next to the input and expands argv without splitting paths with spaces", async () => {
		const writeArgs = nodeScript(
			"require('node:fs').writeFileSync(process.argv[2], JSON.stringify(process.argv.slice(1)))",
		);
		const result = await createRenderer().renderOnSave(uri, {
			...writeArgs,
			outputExtension: "png",
			command: [
				...writeArgs.command,
				"--input=${inputFilePath}",
				"-Tpng:cairo",
				"${toString}",
			],
		});
		const outputFilePath = path.join(dir, "my graph.png");
		assert.equal(result.kind, "rendered");
		assert.equal(
			readFileSync(outputFilePath, "utf8"),
			JSON.stringify([
				inputFilePath,
				outputFilePath,
				`--input=${inputFilePath}`,
				"-Tpng:cairo",
				"${toString}",
			]),
		);
	});

	void test("appends the extension when changing it could overwrite the source", async () => {
		const result = await createRenderer().renderOnSave(uri, {
			...copy,
			outputExtension: "dot",
		});
		assert.equal(result.kind, "rendered");
		assert.equal(readFileSync(`${inputFilePath}.dot`, "utf8"), text);
	});

	void test("requires explicit opt-in and a file URI", async () => {
		const renderer = createRenderer();
		const settings = normalizeRenderOnSaveSettings({ command: copy.command });
		assert.deepEqual(await renderer.renderOnSave(uri, settings), {
			kind: "skipped",
		});
		assert.deepEqual(await renderer.renderOnSave("untitled:Untitled-1", copy), {
			kind: "skipped",
		});
	});

	void test("reports a missing command", async () => {
		const result = await createRenderer().renderOnSave(uri, {
			...copy,
			command: ["dot-language-server-no-such-command", "${inputFilePath}"],
		});
		assert.deepEqual(result, {
			kind: "failed",
			input: inputFilePath,
			message: "command not found: dot-language-server-no-such-command",
		});
	});

	void test("reports instead of throwing for an invalid file URI or argument", async () => {
		const renderer = createRenderer();
		const invalidUri = "file:///bad%2Fpath.dot";
		const invalidArgument = { ...copy, command: [process.execPath, "a\0b"] };
		const cases = [
			{ documentUri: invalidUri, input: invalidUri },
			{ documentUri: uri, input: inputFilePath },
		];
		for (const { documentUri, input } of cases) {
			const result = await renderer.renderOnSave(documentUri, invalidArgument);
			assert.equal(result.kind, "failed");
			assert.equal(result.input, input);
		}
	});

	void test("reports stderr of a failing command", async () => {
		const result = await createRenderer().renderOnSave(
			uri,
			nodeScript("process.stderr.write('syntax error in line 1'); process.exit(1)"),
		);
		assert.deepEqual(result, {
			kind: "failed",
			input: inputFilePath,
			message: "syntax error in line 1",
		});
	});

	void test("reports a timeout", async () => {
		const result = await createRenderer({ timeoutMs: 200 }).renderOnSave(uri, sleep);
		assert.equal(result.kind, "failed");
		assert.match(result.message, /timed out/);
	});

	void test("a newer save supersedes a running render", async () => {
		const renderer = createRenderer();
		const first = renderer.renderOnSave(uri, sleep);
		const second = renderer.renderOnSave(uri, copy);
		assert.deepEqual(await first, { kind: "superseded" });
		assert.equal((await second).kind, "rendered");
	});
});
