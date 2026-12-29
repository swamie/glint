# Contributing to Glint

Bug reports, ideas, translations and code are welcome. For anything larger than a small fix, open an [issue](https://github.com/swamie/glint/issues) first, so that you don't do work that cannot be merged.

Please don't put log files, keys or other people's names into an issue. For a bug, the bug button in the app is the best way: it takes your name and the names of your files out of the log.

## Build and test

`cd src-tauri` and `cargo build --release` build Glint, and `tools/test-all.sh` runs the tests.
Everything else is in [docs/dev.md](docs/dev.md).

## Sending a change

1. Keep a pull request to one thing, and say what it changes for the player.
2. Add or change the test that covers it, and run the tests that touch it.
3. New texts in the app also go into the Korean and Greek files in `ui/lang/`. If you don't speak them, say so in the pull request. `node tools/i18n-check.js ui ko --check` finds missing ones.
4. After a change to `src-tauri/Cargo.lock` or `third-party/components.json`, run `node tools/third-party.js`.

## How it gets in

`main` gets one commit with each release of Glint, which holds the source of that release, and a small one when a plugin is released in between. The daily work happens in a copy that is not public. So a pull request is not merged with GitHub's button: the maintainer carries it over, and it comes back here with the next release.

## Sign-off

Every commit needs a line like this at its end:

```
Signed-off-by: Your Name <you@example.com>
```

`git commit -s` adds it. With it you confirm the [Developer Certificate of Origin 1.1](https://developercertificate.org): you wrote the change, or you have the right to send it under Glint's licence. The name and address stay public in your pull request. GitHub's noreply address is fine.

You keep the copyright to what you write. There is no contract to sign.

If an AI tool wrote a part of the change, say so in the pull request. You still sign off for all of it, so read it first.

## Licence of what you send

Glint is under the GNU General Public License, version 3 or later ([LICENSE](LICENSE), [NOTICE](NOTICE)). What you send is under the same licence, with the permission for Music Jam that NOTICE describes.

Code from somewhere else needs a licence that fits:

| Fits | Does not fit |
|---|---|
| MIT, BSD (2 and 3 clauses), ISC, Zlib, CC0, Apache-2.0, MPL-2.0, LGPL, GPL "version 2 or later", GPL version 3 | GPL "version 2 only", CC BY-NC, "free for personal use", code with no licence at all |

With code, fonts, pictures or sounds from elsewhere:

- keep the copyright and licence lines of the original;
- write at the top of the file where it comes from (project, file, version or commit), and that it was changed and when;
- add it to `third-party/components.json`, with the licence text in `third-party/texts`.

Code that you rewrote in another language while reading the original counts as taken from it.

OBS Studio's code is under "GPL version 2 or later", so it may be used in Glint. A file from OBS keeps its own header and stays under "version 2 or later". A few OBS files have other licences, so look at the top of the file. `shared/obs-d3d8-api/d3d8*.h` belongs to Microsoft and cannot be used. Don't use the OBS name or logo for a part of Glint.

No screenshots or recordings that show other players' names or chat.

## Plugins

[plugins/README.md](plugins/README.md) explains how plugins work and how to try one.

The plugins in this repository are part of Glint and under the same licence. A plugin of your own runs inside Glint's window and uses its functions, so give it a licence that fits the GNU General Public License, version 3: that licence itself, or for example MIT or Apache-2.0. Glint makes no exception for closed plugins, apart from its own Music Jam ([NOTICE](NOTICE)).
