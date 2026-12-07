import { createService, type SourceFile } from "dot-language-support";
import * as rpc from "vscode-jsonrpc";
import * as lsp from "vscode-languageserver";
import { TextDocumentSyncKind } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { createRenderer, normalizeRenderOnSaveSettings } from "./render.js";
import type { DotLanguageServerSettings, Settings } from "./types.js";

/** Turns whatever the client sent as `dotLanguageServer` section into valid settings. */
function normalizeSettings(raw: unknown): DotLanguageServerSettings {
	const r = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
	return {
		renderOnSave: normalizeRenderOnSaveSettings(r.renderOnSave),
	};
}

export function runServer(connection: lsp.Connection) {
	if (!connection) throw "connection is missing";

	const languageService = createService();

	// Create a simple text document manager.
	// The text document manager supports full document sync only
	const documents = new lsp.TextDocuments(TextDocument);
	const astOfFile = new Map<string, SourceFile>();

	// Make the documents listen for changes on the connection
	documents.listen(connection);

	// After the server has started the client sends an initialize request. The server receives
	// in the passed params the rootPath of the workspace plus the client capabilities.
	let hasConfigurationCapability = false;

	connection.onInitialize((params): lsp.InitializeResult => {
		hasConfigurationCapability = !!params.capabilities.workspace?.configuration;

		return {
			capabilities: {
				textDocumentSync: {
					openClose: true,
					change: TextDocumentSyncKind.Full,
					// We need didSave for render on save
					save: { includeText: false },
				},
				completionProvider: {
					triggerCharacters: ["="],
					resolveProvider: false, // TODO: Maybe support this
				},
				hoverProvider: true,
				referencesProvider: true,
				definitionProvider: true,
				declarationProvider: true,
				selectionRangeProvider: true,
				renameProvider: true,
				codeActionProvider: true,
				executeCommandProvider: {
					commands: languageService.getAvailableCommands(),
				},
				colorProvider: true,
				foldingRangeProvider: true,
				documentSymbolProvider: true,
				// documentFormattingProvider: true,
			},
		};
	});

	function rebuildAll() {
		for (const uri of astOfFile.keys()) updateAst(uri);
	}

	function updateAst(uri: string, doc?: TextDocument): SourceFile | undefined {
		const d = doc === undefined ? documents.get(uri) : doc;
		if (!d) {
			return undefined;
		}

		const ast = languageService.parseDocument(d);
		astOfFile.set(uri, ast);
		return ast;
	}

	function ensureAst(uri: string, doc?: TextDocument): SourceFile | undefined {
		let ast = astOfFile.get(uri);
		if (ast === undefined) ast = updateAst(uri, doc);
		return ast;
	}

	connection.onHover(req => {
		const uri = req.textDocument.uri;
		const doc = documents.get(uri);
		const ast = ensureAst(uri, doc);
		return doc && ast ? languageService.hover(doc, ast, req.position) : invalidRequest();
	});

	connection.onReferences(req => {
		const uri = req.textDocument.uri;
		const doc = documents.get(uri);
		const ast = ensureAst(uri, doc);
		return doc && ast
			? languageService.findReferences(doc, ast, req.position, req.context)
			: invalidRequest();
	});

	connection.onDefinition(req => {
		const uri = req.textDocument.uri;
		const doc = documents.get(uri);
		const ast = ensureAst(uri, doc);
		return doc && ast
			? languageService.findDefinition(doc, ast, req.position)
			: invalidRequest();
	});

	connection.onDeclaration(req => {
		const uri = req.textDocument.uri;
		const doc = documents.get(uri);
		const ast = ensureAst(uri, doc);
		return doc && ast
			? languageService.findDeclaration(doc, ast, req.position)
			: invalidRequest();
	});

	connection.onSelectionRanges(req => {
		const uri = req.textDocument.uri;
		const doc = documents.get(uri);
		const ast = ensureAst(uri, doc);
		return doc && ast
			? languageService.getSelectionRanges(doc, ast, req.positions)
			: invalidRequest();
	});

	connection.onFoldingRanges(req => {
		const uri = req.textDocument.uri;
		const doc = documents.get(uri);
		const ast = ensureAst(uri, doc);
		return doc && ast ? languageService.getFoldingRanges(doc, ast) : invalidRequest();
	});

	connection.onDocumentSymbol(req => {
		const uri = req.textDocument.uri;
		const doc = documents.get(uri);
		const ast = ensureAst(uri, doc);
		return doc && ast ? languageService.getDocumentSymbols(doc, ast) : invalidRequest();
	});

	connection.onDocumentColor(req => {
		const uri = req.textDocument.uri;
		const doc = documents.get(uri);
		const ast = ensureAst(uri, doc);
		return doc && ast
			? (languageService.getDocumentColors(doc, ast) ?? invalidRequest())
			: invalidRequest();
	});

	connection.onColorPresentation(req => {
		const uri = req.textDocument.uri;
		const doc = documents.get(uri);
		const ast = ensureAst(uri, doc);
		return doc && ast
			? (languageService.getColorRepresentations(doc, ast, req.color, req.range) ??
					invalidRequest())
			: invalidRequest();
	});

	/**
	 * Event that gathers possible code actions
	 */
	connection.onCodeAction(req => {
		const uri = req.textDocument.uri;
		const doc = documents.get(uri);
		const ast = ensureAst(uri, doc);
		if (doc && ast) {
			const r = languageService.getCodeActions(doc, ast, req.range, req.context);

			// Put the URI of the current document to the end
			// We need the uri to get the AST later
			if (r) {
				for (const command of r) {
					if (command.arguments) command.arguments.push(uri);
					else command.arguments = [uri];
				}
			}

			return r;
		}
		return invalidRequest();
	});

	/**
	 * Gets called when a code action is actually invoked.
	 */
	connection.onExecuteCommand(async req => {
		const args = req.arguments;
		if (!args || args.length < 1) {
			return;
		}

		// Remove the URI and retrieve AST
		const uri = args.pop();
		const doc = documents.get(uri);
		const ast = ensureAst(uri, doc);
		if (!doc || !ast) {
			return;
		}

		req.arguments = args.length === 0 ? undefined : args;
		const edit = languageService.executeCommand(doc, ast, req);

		if (edit) {
			await connection.workspace.applyEdit(edit);
		}
	});

	/**
	 * Invoked when user renames something.
	 * TODO: Symbol Provider, so we can only rename symbols?
	 */
	connection.onRenameRequest(req => {
		const uri = req.textDocument.uri;
		const doc = documents.get(uri);
		const ast = ensureAst(uri, doc);
		if (doc && ast) {
			const r = languageService.renameSymbol(doc, ast, req.position, req.newName);
			return r ? r : invalidRequest();
		}
		return invalidRequest();
	});

	/**
	 * Update the current AST and send diagnostics.
	 */
	documents.onDidChangeContent(change => {
		const doc = change.document;
		const ast = updateAst(doc.uri, doc);
		if (ast === undefined) throw "This cannot happen";
		return validateDocument(doc, ast);
	});

	// Settings pushed by clients that do not support workspace/configuration
	let pushedSettings = normalizeSettings(undefined);

	// The settings have changed. Is send on server activation as well.
	connection.onDidChangeConfiguration(async change => {
		const settings = change.settings as Partial<Settings> | null | undefined;
		pushedSettings = normalizeSettings(settings?.dotLanguageServer);

		rebuildAll();
		await validateAll();
	});

	async function validateAll() {
		for (const uri of astOfFile.keys()) {
			const doc = documents.get(uri);
			if (!doc) {
				continue;
			}

			const ast = ensureAst(uri, doc);
			if (ast) {
				await validateDocument(doc, ast);
			}
		}
	}
	async function validateDocument(doc: TextDocument, sf: SourceFile): Promise<void> {
		const diagnostics = languageService.validateDocument(doc, sf);
		await connection.sendDiagnostics({ uri: doc.uri, diagnostics });
	}

	connection.onDidChangeWatchedFiles(_change => {
		// Monitored files have change in VSCode
		connection.console.log("We received an file change event");
	});

	/**
	 * Invoked when the user types and the editor requests a list of items to display for completion.
	 */
	connection.onCompletion(req => {
		const uri = req.textDocument.uri;
		const doc = documents.get(uri);
		const ast = ensureAst(uri, doc);
		return doc && ast
			? (languageService.getCompletions(doc, ast, req.position) as any)
			: invalidRequest();
	});

	documents.onDidOpen(params => updateAst(params.document.uri, params.document));

	/** Settings for a document. Asks the client if it supports that, otherwise uses pushed settings. */
	async function getSettings(uri: string): Promise<DotLanguageServerSettings> {
		if (!hasConfigurationCapability) return pushedSettings;

		try {
			return normalizeSettings(
				await connection.workspace.getConfiguration({
					scopeUri: uri,
					section: "dotLanguageServer",
				}),
			);
		} catch (e) {
			connection.console.error(`Could not read settings: ${String(e)}`);
			return normalizeSettings(undefined);
		}
	}

	const renderer = createRenderer();

	documents.onDidSave(async e => {
		const uri = e.document.uri;
		const { renderOnSave } = await getSettings(uri);
		const result = await renderer.renderOnSave(uri, renderOnSave);

		if (result.kind === "failed") {
			connection.console.error(
				`Render on save failed for ${result.input}: ${result.message}`,
			);
		}
	});

	// Renders are not aborted on close or shutdown: editors often save and exit right away (`:wq`).
	// The command keeps running after the server exited, unless it writes to stdout/stderr after
	// that (e.g. a late Graphviz warning), which kills it with SIGPIPE.

	const invalidRequest = () =>
		new rpc.ResponseError<void>(rpc.ErrorCodes.InvalidRequest, "Invalid request");

	connection.listen();
}
