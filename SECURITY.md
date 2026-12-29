# Reporting a security problem

Please don't open a public issue for a security hole. Others could use it before it is fixed.

Report it privately on GitHub: open the [Security tab](https://github.com/swamie/glint/security) of this repository and choose [Report a vulnerability](https://github.com/swamie/glint/security/advisories/new). Only you and Glint's developer can read it. You need a GitHub account.

## What to write

- which version of Glint you use (Settings, or the first line of the log) and which Windows
- what somebody could do with it, and what they need for it: a file you open, a website, access to the PC, nothing at all
- the steps to see it happen, or a small example
- whether you told anyone else, and whether you want to be named

Leave out other people's data, keys and sign-in details. If you find any while testing, stop there and say so.

## What happens then

You get an answer within 7 days. When the problem is confirmed, it is fixed in a new release, which installed copies fetch by themselves unless that is turned off. After that it is described in public, with your name if you want that. Please keep it to yourself until then, or for 90 days if no fix comes.

There is no money for reports.

## What counts

- Glint and its installer, from the newest [release](https://github.com/swamie/glint/releases/latest) or the Microsoft Store. Older versions get no fixes of their own: the fix is the next version
- the official plugins in `plugins/`, and Music Jam, whose source is not published
- Glint's servers. Their code is in `server/`, except for Music Jam's part. Test on a server of your own, not on the real one
- the way Glint is built and released (`.github/`, `release.ps1`)

A plugin made by somebody else can do what any program on your PC can. That is how plugins work and not a hole in Glint. Please tell its author.

Problems in FFmpeg, Blur, WebView2 or Windows belong to their makers. Tell us too if Glint makes them worse or uses an old version.

## Checking a download

Each release lists the SHA-256 of its files, and [docs/dev.md](docs/dev.md#signing) says what is signed and how.
