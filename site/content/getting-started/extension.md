# Install the browser extension

The frostmarks extension puts a toolbar button in Firefox or Chromium: it saves
the tab you are reading with 1 click, a folder and **Save**, and it opens no
window. The extension is not in Mozilla's or Google's store, so you install it
from the files that your frostmarks package ships.

## Where the files are

The package puts the extension's 2 files under the web UI's directory, with a
manifest of them:

| File | What it is |
| --- | --- |
| `/usr/share/lodge/apps/marks/web/extension/frostmarks-firefox.xpi` | the signed Firefox add-on |
| `/usr/share/lodge/apps/marks/web/extension/frostmarks-chromium.zip` | the Chromium build, to unzip |
| `/usr/share/lodge/apps/marks/web/extension/files.json` | each file's name, size, SHA-256 and whether it is signed |

lodge serves them at `https://LODGE/app/marks/extension/`, so frostmarks' page
in lodge shows **Download for Firefox** and **Download for Chromium** when the
package ships them.

## When the files appear

The release's files appear only after Mozilla has signed the Firefox build.
Mozilla sometimes holds a new version for review, which can take a day or more,
so the files can appear some time after the release is tagged. Until then, the
release's package and lodge's download links are not there; nothing is
published unsigned.

## Firefox

1. Download `frostmarks-firefox.xpi`, or copy it from the directory above.
2. In Firefox, open `about:addons`, then the gear menu, then **Install Add-on
   From File…**, and choose the `.xpi`.
3. Approve the 2 data permissions it asks for: **browsing activity** and
   **website content**. The extension sends the tab's address and title to your
   lodge when you save, and to nothing else.

Firefox 140 or later is required. Mozilla signs the add-on, so Firefox installs
it, and it stays after a restart.

## Chromium

1. Download `frostmarks-chromium.zip`, or copy it from the directory above, and
   unzip it into a directory you keep, such as `~/frostmarks-extension`.
2. Open `chrome://extensions`, turn on **Developer mode**, press **Load
   unpacked**, and choose that directory.

Chromium loads it until you remove it, and asks the same data question.

## Connect it

Open the extension's options page, enter your lodge's address, such as
`lodge.example.com`, and press **Connect**. A sign-in window opens: approve it,
then approve the 2 frostmarks permissions on lodge's page. The options page
then says **Ready**.

Open a page and press the toolbar button: the popup shows the page's title and
address, a folder picker and **Save**.

## Next

[Save from your browser](../guides/save-from-browser.md) covers the bookmarklet.
