# dot-language-server [![CI](https://github.com/nikeee/dot-language-server/actions/workflows/CD.yaml/badge.svg)](https://github.com/nikeee/dot-language-server/actions/workflows/CD.yaml) ![Dependency Status](https://img.shields.io/librariesio/release/npm/dot-language-server) ![npm downloads](https://img.shields.io/npm/dm/dot-language-server)

A language Server for the DOT language/Graphviz.

## Prerequisites
- Node.js `>=22`
- `npm`

## Installation

```Shell
npm i -g dot-language-server
```

If you want to request or implement new features, head over to [dot-language-support](https://github.com/nikeee/dot-language-support).

## Features
#### Refactorings
![Refactorings Demo in Sublime Text](https://raw.githubusercontent.com/nikeee/dot-language-server/master/doc/refactoring.gif)

## Usage

### Vim

#### coc.nvim

```json
{
  "languageserver": {
    "dot": {
      "command": "dot-language-server",
      "args": ["--stdio"],
      "filetypes": ["dot"]
    }
	}
}
```

### vim-lsp

```vim
if executable('dot-language-server')
  augroup lsp
    autocmd!
    autocmd User lsp_setup call lsp#register_server({
          \ 'name': 'dot',
          \ 'cmd': {server_info->['dot-language-server', '--stdio']},
          \ 'whitelist': ['dot'],
          \ })
  augroup END
endif
```

### [Neovim](https://neovim.io)

```lua
vim.api.nvim_create_autocmd({ "BufEnter" }, {
  pattern = { "*.dot" },
  callback = function()
    vim.lsp.start({
      name = "dot",
      cmd = { "dot-language-server", "--stdio" }
    })
  end,
})
```

### Visual Studio Code

TODO: There's an Extension for that.

### Sublime Text

1.  Install [LSP support](https://github.com/tomv564/LSP) via `Install Package` -> [`LSP`](https://packagecontrol.io/packages/LSP)
2.  Go to `Preferences: LSP Settings`
3.  Add this to clients:

```JSON
{
	"clients": {
		"dot-language-server": {
			"command": ["dot-language-server", "--stdio"],
			"enabled": true,
			"languageId": "dot",
			"scopes": ["source.dot"],
			"syntaxes": ["Packages/Graphviz/DOT.sublime-syntax"]
		}
	}
}
```
**Note for Windows Users**: You have to append `.cmd` to the first entry in the `command` array (or, if possible, enable shell execution).

### Emacs
For Emacs users, you need to use `lsp-mode` which supports the DOT Language Server out of the box.

...and you're done!

## Render on save

The server can run a command (by default Graphviz' `dot`) every time a DOT file is saved, for example to keep an SVG next to it up to date. This is off by default. The default command needs [Graphviz](https://graphviz.org/download/) to be installed and on your `PATH`. Enable it in the `dotLanguageServer` settings section of your client:

```jsonc
{
	"dotLanguageServer": {
		"renderOnSave": {
			"enabled": true
		}
	}
}
```

This writes `graph.svg` next to `graph.dot`. Set `outputExtension` to a plain extension such as `"png"`, without the leading dot. The built-in `dot` command uses that value for its `-T` flag. Invalid extensions fall back to `svg`.

An optional `command` provides a custom argument list. It runs directly without a shell, so paths with spaces need no extra quoting. Set the render format in the command, for example `-Tpng:cairo`, and pair it with `outputExtension: "png"` to name the file correctly. The server expands two placeholders inside each argument.

| Placeholder | Value |
|---|---|
| `${inputFilePath}` | Absolute path of the saved file, e.g. `/home/me/graph.dot` |
| `${outputFilePath}` | The same path with the extension replaced by `outputExtension`, e.g. `/home/me/graph.svg` |

If the output path would match the input path, the server appends the extension. For example, `outputExtension: "dot"` gives `graph.dot.dot` for `graph.dot`.

If a render is still running when the file is saved again, it is cancelled. Errors (for example `dot` not being installed) are written to the language server's log.

In Neovim with [nvim-lspconfig](https://github.com/neovim/nvim-lspconfig):

```lua
vim.lsp.config("dotls", {
  settings = {
    dotLanguageServer = {
      renderOnSave = {
        enabled = true,
        outputExtension = "png",
        command = { "dot", "-Tpng", "-Gdpi=150", "-o", "${outputFilePath}", "${inputFilePath}" },
      },
    },
  },
})
vim.lsp.enable("dotls")
```

Or, without nvim-lspconfig, pass the same `settings` table to `vim.lsp.start()` from the [Neovim](#neovim) setup above.

**Security note**: `renderOnSave` is a normal setting, so it can come from anywhere your editor reads settings, including project files such as `.vscode/settings.json`, `.nvim.lua` or `.zed/settings.json`. A project that sets `enabled` and `command` there can make your editor run any program when you save a `.dot` file in it. The language server cannot tell where a setting came from. Protection against untrusted projects is up to your editor's workspace trust (for example VS Code's Restricted Mode or Neovim's `exrc` trust prompt). Do not let untrusted projects provide editor or language server settings.
