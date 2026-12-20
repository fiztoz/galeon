# Galeon MCP server

Galeon can act as a local [Model Context Protocol](https://modelcontextprotocol.io)
server, so an AI app such as Claude Desktop, Claude Code or Cursor can browse
and read files through the connections you already saved in Galeon.

- **Read-only.** The AI app can list connections and folders, find files by
  name, and read files. It cannot upload, rename, move or delete anything.
- **Your keys stay in Galeon.** The server loads secrets from the OS keychain
  itself. The AI app sees connection names, file listings and file contents,
  never an access key, password or key path.
- **Runs only when needed.** The AI app starts `galeon mcp` when it wants it
  and stops it when it is done. The Galeon window does not need to be open, and
  nothing keeps running in the background.

Anything the AI app reads through Galeon is sent to that app and its model
provider like any other file you give it. Add Galeon only to AI apps you would
trust with the files in your saved connections.

## Tools

| Tool | What it does |
|------|--------------|
| `list_connections` | The saved connections: id, name, protocol and where each points (bucket, host or URL). |
| `list_files` | The files and folders directly inside a folder (200 by default, up to 2,000). |
| `search_files` | Files and folders under a folder whose name contains some text or matches a glob such as `*.csv`. Stops after 10,000 entries and says so. |
| `read_file` | The start of a file (256 KB by default, up to 2 MB). Text comes back as text and PNG, JPEG, GIF and WebP files as images; other binary files are described, not returned. |

Paths work the way they do in Galeon: for S3, Azure, GCS and WebDAV a key
relative to the bucket root, with folders ending in `/`; for SFTP and FTP a
server path, empty for the login folder.

## Find the Galeon program

The AI app runs the Galeon program itself with the argument `mcp`:

| Platform | Program |
|----------|---------|
| macOS | `/Applications/Galeon.app/Contents/MacOS/galeon` (run `ls /Applications/Galeon.app/Contents/MacOS` to check the name) |
| Linux (`.deb`) | `/usr/bin/galeon` |
| Linux (AppImage) | the full path to the `.AppImage` file |
| Windows | `galeon.exe` in the folder Galeon was installed to (right-click the Start menu entry, then **Open file location**) |

To check it works, run the program with `mcp` in a terminal and paste this
line; Galeon should answer with one line of JSON. Press Ctrl+D to stop. (On
Windows, Galeon is a windowed program and shows nothing in a terminal; check it
from the AI app instead.)

```
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}
```

## Add it to an AI app

Replace the path with the one for your platform.

**Claude Desktop:** open Settings → Developer → Edit Config, add Galeon to
`claude_desktop_config.json`, then restart Claude Desktop:

```json
{
  "mcpServers": {
    "galeon": {
      "command": "/Applications/Galeon.app/Contents/MacOS/galeon",
      "args": ["mcp"]
    }
  }
}
```

**Claude Code:**

```sh
claude mcp add galeon -- /Applications/Galeon.app/Contents/MacOS/galeon mcp
```

**Cursor:** add the same `mcpServers` block as Claude Desktop to
`~/.cursor/mcp.json`, or to `.cursor/mcp.json` in a project.

Other MCP apps work the same way: a stdio server whose command is the Galeon
program and whose only argument is `mcp`.

## Notes

- **Saved credentials are needed.** A connection whose keys or password are
  not saved in Galeon cannot be opened from the AI app. Open it in Galeon, enter
  the secret and save the connection.
- **macOS keychain.** macOS may ask once whether Galeon may use its saved
  keychain items. Choose **Always Allow** so the AI app is not interrupted on
  every start. A new Galeon build can ask again.
- **SFTP host keys** are checked against `~/.ssh/known_hosts` as in the app, so
  connect once from Galeon first to trust a new server.
- **Another config folder.** The server reads the profiles in Galeon's config
  folder (`com.fizto.galeon` under your system's config directory). Set
  `GALEON_CONFIG_DIR` in the AI app's server config to point it elsewhere.
- Messages go to the AI app over stdin/stdout; errors are written to stderr,
  which the AI app shows in its MCP logs.
