import type { RenderOnSaveSettings } from "./render.js";

// The settings interface describe the server relevant settings part
export interface Settings {
	dotLanguageServer: DotLanguageServerSettings;
}

/** The `dotLanguageServer` settings section, after validation. */
export interface DotLanguageServerSettings {
	renderOnSave: RenderOnSaveSettings;
}
