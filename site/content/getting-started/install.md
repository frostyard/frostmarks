# Install frostmarks

frostmarks ships 2 commands: `frostmarksd`, the daemon that keeps the store and
serves the API on a Unix socket, and `marksctl`, the CLI with its `mcp`
command. Both are Go programs, and both need no service beside them.

frostmarks publishes each release as a `vX.Y.Z` tag, so `@latest` installs the
newest release.

## Requirements

- Go 1.27 or later, to install with `go install`.
- A Linux or another Unix host: the daemon serves a Unix socket.
- A writable state directory. `$XDG_STATE_HOME/frostmarks` (else
  `~/.local/state/frostmarks`) is the default.

## Installation

Install both commands from the module:

```sh
go install github.com/frostyard/frostmarks/cmd/frostmarksd@latest
go install github.com/frostyard/frostmarks/cmd/marksctl@latest
```

Go puts them in the directory that `go env GOBIN` names, or in
`$(go env GOPATH)/bin`. Keep that directory on `PATH`.

Start the daemon:

```sh
frostmarksd
```

It prints `frostmarksd: serving on <path>` to its standard error when it is
ready, and it serves `$XDG_RUNTIME_DIR/frostmarks.sock`. Run it in the
background, or under your service manager of choice. A host without
`XDG_RUNTIME_DIR` has no default socket, so its service passes `-socket`.

!!! note "Check the install"

    Run `marksctl list-folders`. It prints no line while the store holds no
    folder, which means that the daemon answers and the store is new.

### Pin a version

A release is a tag in the `vX.Y.Z` series of
[frostyard/frostmarks](https://github.com/frostyard/frostmarks/tags). Choose a
tag that exists there and name it to install the version that a script pins.
The commands below use `v0.2.1` only as an example: replace it with the tag you
want.

```sh
go install github.com/frostyard/frostmarks/cmd/frostmarksd@v0.2.1
go install github.com/frostyard/frostmarks/cmd/marksctl@v0.2.1
```

## Updates

To move to the newest release, install both commands again with `@latest`, then
restart `frostmarksd`:

```sh
go install github.com/frostyard/frostmarks/cmd/frostmarksd@latest
go install github.com/frostyard/frostmarks/cmd/marksctl@latest
```

The daemon and the CLI talk over the socket, so upgrade both together: a newer
`marksctl` may send a call that an older daemon does not know. The store's
schema moves forward with the daemon, and it does not move back.

A tagged release carries its notes on the
[releases page](https://github.com/frostyard/frostmarks/releases).

## Next

Continue with [Use marksctl](../guides/marksctl.md) to store the first
bookmark.
