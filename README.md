# Raf for Obsidian

Your books, comics, manga, movies, series, anime and music on a shelf. Scan a barcode, and Raf fills in the title, cover and details from Turkish and English sources. *Raf* is Turkish for *shelf*.

![The shelf](docs/shelf.png)

- **Barcode scanner** in Obsidian, for barcodes on a background of any colour. A switch ignores QR codes.
- **A shelf** with books, DVD, Blu-ray and 4K cases, CDs, vinyl and cassettes. Special editions and albums with several discs come in a bigger case.
- **Every item is a note**, made from a template that you can change. The shelf is a view for Obsidian's own Bases, so you can filter, sort and group it, or show it as a table.
- **Several libraries** that never mix, for example one for each person, or a wish list. The scanner has a drop-down to choose where a scan goes.
- **Search** what you have by title, name, ISBN, barcode, shelf or anything else you wrote, even with typing mistakes.
- **Duplicates** are always marked. Count several copies of the same thing if you want to.
- **Many sources at once.** You decide which one ranks higher.
- **Things without a barcode**, such as old books, or whole series: tick the volumes you have, and keep track of the episode, issue or chapter you are at.
- **Tags, price, date and a photo of the bill** for each copy.
- **Lending:** see who has your books, since when, and until when.
- **Sell things:** turn a library into an inventory with stock, prices and VAT, and take orders on every linked phone.
- **Your own files:** link an e-book, songs or a film, and read, listen or watch from its page.
- **Your own covers and details** for things that no source knows.
- **Import** from Goodreads, StoryGraph, Letterboxd, IMDb, Discogs, LibraryThing, spreadsheets, databases and other vaults.
- **Export** to Excel, SQLite, CSV, JSON and more, with only what you choose.
- **Sync and scan with other devices** over Wi-Fi, with [LAN Link](https://github.com/kl012007/obsidian-lan-link). No account or server.
- **English and Turkish.** Raf follows Obsidian's language, or the one you choose in its settings.

## Install

Needs Obsidian 1.11.4 or newer, with the core plugin **Bases** turned on.

**With BRAT (easiest, and works on iPhone):** install the BRAT community plugin, choose **Add beta plugin**, enter `kl012007/Obsidian-raf`, then turn on **Raf** under Settings → Community plugins.

**By hand:** download the files from the [latest release](https://github.com/kl012007/Obsidian-raf/releases/latest). Copy `main.js`, `manifest.json` and `styles.css` into `<your vault>/.obsidian/plugins/raf/`, restart Obsidian, then turn on **Raf** under Settings → Community plugins.

## Add something

Open the shelf with the icon on the left, or the command **Open library**. From there:

- **Scan** a barcode. Keep the scanner open to add several in a row.
- **Search** by name, ISBN or barcode. Choose first what it is: a book, comic, manga, movie, series, anime or album.
- **Add it yourself** if no source knows it. Choose a cover, take a photo of it, or paste an image link. The pencil on each note changes the details and cover later.

**On Android**, Obsidian isn't allowed to use the camera directly, so the scanner takes a photo of the barcode instead.

## Sources

| Source | For | Key |
| --- | --- | --- |
| D&R | Turkish books, music | No |
| Kitapyurdu | Turkish books | No |
| Google Books | Books | Free, recommended: without one it often refuses |
| Open Library, Inventaire | Books | No |
| Hardcover | Books | Free, needed |
| Apple | Books, music | No |
| MusicBrainz, Deezer | Music | No |
| AniList, Kitsu | Manga, anime | No |
| Grand Comics Database | Comics | No |
| Comic Vine | Comics, with covers | Free, needed |
| TVmaze | Series | No |
| TMDB | Movies, series | Free, needed |
| Wikidata and Wikipedia | Movies, series, comics | No |
| UPCitemdb | Names behind DVD and CD barcodes, 100 a day | No |

All sources that are turned on get asked. If several know the same thing, the higher one wins, and the others fill the gaps. Turkish stores go last for books that aren't Turkish, which you can turn off.

D&R and Kitapyurdu have no public API. Raf reads their websites, so they can stop working when those change. Raf only sends the code or name that you look up. Keys are kept in Obsidian's secret storage, not in your vault.

There is no good free source for movie barcodes. If a DVD isn't found, search for it by name and it keeps the barcode you scanned.

## Series, volumes and episodes

A manga, comic, series or anime that you search for by name is one note for the whole series. On its page:

- **+** goes to the next episode, volume, issue or chapter. The status changes when you start and when you reach the end.
- **On your shelf** shows which volumes, issues or seasons you have and how many are missing. Tap the numbers, or type `1-12, 15`.
- The command **Fill in this note's missing details** also gets the new number of episodes or volumes.

Scanning the ISBN of a single volume makes a note for that volume. If its source files it under comics or manga, it goes there. The pencil changes the type, and has fields for the series and the number in it. For several volumes of an old book, add it yourself and fill in **Volumes**.

## Copies: tags, price, date and bill

Tap **Add tags, price or bill** on an item's page. Each copy has its own tags that say what sets it apart, such as *Signed* or *Paperback*, and its own price, currency, date and photo of the bill, as *Copy 1*, *Copy 2* and so on. The photos are kept in the folder `Bills` of the library. In the notes these are the properties `price`, `currency`, `bought`, `bill` and `difference` (the tags), then `price 2` and so on, so you can use them in Bases. Export and import know them too.

A library can have its own currency, which new prices in it start with. Choose it when you make the library, or change it later.

## Lending

Press **Lend it** on an item's page, or right-click it on the shelf, and write down who borrows it and, if you like, when it should be back. Its cover then has the name on it, and turns up when you search for `lent:ayşe`. Once something is lent, the library also gets the table **Lent out**. When you get it back, press **It's back**.

In the notes these are the properties `lentTo`, `lentOn` and `dueBack`. One item can be lent to one person at a time, also if you have several copies.

## Pages and templates

Raf makes a `Library` folder with `Library.base`, your notes, covers and `Templates`. Change the templates, or add your own, for a review, a reading log or anything else. Settings has a default for each kind, and the command **Add a template to this note** extends a single note without losing what you wrote.

You can use placeholders such as `{{title}}`, `{{authors}}`, `{{description}}` and `{{tracks}}`. The settings list them all.

This block shows the cover, status and everything else about an item. Leave out what you don't want:

````markdown
```raf
show: cover, status, progress, rating, copies, lending, files
```
````

## Linked files

**Link an e-book**, **Link the film** or **Link the music** on an item's page connects it to your own files. You can also right-click it on the shelf. An item can have several files, such as every song of an album.

- **Books:** EPUB, PDF, MOBI, AZW3, FB2, DjVu, CBZ, CBR. They open in Obsidian if it, or another plugin, can show them, and otherwise in your reading app.
- **Music and audiobooks:** MP3, FLAC, M4A, M4B, OGG, Opus, WAV and more, played on the page, one song after the other.
- **Films:** MP4, MKV, WebM, MOV, AVI and more. Obsidian can't play every film. If it can't, a button opens it in your video player.

Anything longer than ten minutes goes on where you stopped, on that device.

On a computer the files stay where they are, and Raf keeps a link that only works on that computer. Turn on **Copy into the vault** to have them in `Library/Files`. On a phone they are always copied. Raf's own sync sends the links but not the files. Removing a link never deletes a file.

## Several libraries

Add one under **Libraries** in the settings, or with the command **New library**. Each library has its own folder, shelf, templates, search and duplicates. The same book can be in two libraries without being a duplicate.

- **Switch** with the name at the top of the shelf, or with the command **Open another library**.
- **Scan** into the one you want with the drop-down at the top of the scanner. When a phone scans for another device, the drop-down shows the libraries of that device. The hub has the same drop-down for every scanner.
- **Sync** works for each library by itself, between devices that have it. Raf tells you when another device has one that you don't, and you can add it in the settings. A library can also stay on one device: turn off **Sync with other devices**.

Commands, imports and exports use the library that you looked at last, and their windows let you change it. Removing a library in the settings never deletes its notes.

If you change a library's folder in the settings, everything in it moves along. If you rename the folder in Obsidian, Raf follows. Should a library ever look in the wrong folder, its shelf says where the notes are, and **Show them again** brings them back. The settings list such folders too.

## Selling: inventories and orders

![Stock, an order and the list of orders on a phone](docs/orders.png)

If you only want to run a store, [Store Inventory](https://github.com/kl012007/obsidian-store-inventory) was made from this part of Raf, and has more for it, such as low stock and VAT by category. Both can be used in the same vault.

Turn on **Inventory** when you make a library, or later with the pencil next to it in the settings. An inventory counts stock and takes orders. It has no reading status, progress or rating. You can turn it off again: nothing you noted is lost, it is only not shown.

Both are optional when you turn it on:

- **Currency** for all its prices.
- **VAT** in percent, either already in your prices or added to the total. An item can have its own rate.

**Stock.** Every scan of something counts one more. On an item's page you can change the stock, the sell price and, if you want to see your profit, the buy price.

**Old stock.** When the last one of something is sold, or a shop's list says it isn't available any more, its note moves to the folder `Old stock` and to the view with that name. Nothing is deleted. It moves back when there is stock again, for example after a cancelled order. This also happens to everything that is sold out already when you update to Raf 3.0.

**Orders.** Press **New order** on the shelf, then scan or search for what you sell. For each one you can change the quantity and the price it was sold for. Under **Paid with** are cash, card, bank transfer and other. To split a payment, type the first part, such as 200 in cash, and tap **Card** to put the rest there. If you type more cash than the total, Raf says how much to give back. An order can also stay unpaid, or partly paid, until later.

Selling takes the items out of stock. Change or cancel an order with the pencil on it. Cancelling puts everything back in stock.

**On linked devices.** Every device that has the library can take orders, also while it is away. They arrive as soon as it is connected, and the other devices say what was sold and where. **Take orders on other devices** opens the order window on them.

**All orders** are in the list behind **Orders**, for today, a week, a month or everything, with what was sold, how it was paid, VAT and profit. **Export** makes an Excel file of them. Each order is also a note in the folder `Orders`, and `Orders.base` shows them as a table.

Good to know:

- Each device needs Raf 2.0 or newer for orders. An older one doesn't get them.
- Update Raf to 3.0 on every device before you import a shop's list. An older one doesn't know listings and doesn't sync them.
- Buy prices and profit sync too, so everyone with the library can see them.
- If two devices that aren't connected both add stock to the same item, only one of the two changes stays. Sales are always all counted.
- This is a record for yourself. It isn't a cash register and doesn't make legal invoices.

## Search and duplicates

Tap the magnifier on the shelf, or use the command **Search your library**. It finds things while you type, by title, author, director, artist, ISBN, barcode, or anything in the note. Part of a number is enough, `simarik` finds *Şımarık*, and typing mistakes are forgiven.

You can also be exact: `author:kemal`, `year:1950-1970`, `rating:4+`, `status:reading`, `shelf:B`, `"of dune"` for words in a row, and `-children` to leave something out.

When you scan or add something that you have already, Raf says **Duplicate** and shows where it stands. Then you choose whether to open it or to count another copy. To count every scan by itself, change **When you scan something you have** in the settings. The number is shown on the cover and can be changed on the note's page. If the copies stand in different places, both are kept.

**Show duplicates**, or the *Duplicates* button in the search, lists everything with several copies, and also different notes about the same ISBN, barcode, or title and author.

## Import

Tap the button with two arrows on the shelf, or use the command **Import a list**. Then choose a file or paste a list of ISBNs, barcodes or titles.

- **Files:** Excel (`.xlsx`), CSV, SQLite, JSON, and zips with notes or covers. Everything that Raf exports can be imported again, except web pages and Markdown tables.
- **Other apps:** the files that Goodreads, StoryGraph, Letterboxd (the whole zip), IMDb, Discogs and LibraryThing let you download work as they are, with your ratings, dates and reviews.
- **Your own lists:** Raf recognises the names of columns in English and Turkish. You can change what each column becomes, or keep it as a property of its own.
- **Lists of shops:** turn on **Special CSV** and type the code of a template, such as `nadir` for Nadir Kitap. With no code, the file is imported as usual. [How templates work, and how to make or import others](docs/import-templates/README.md).

You see what is in the file before anything changes. Sources can add covers and missing details for everything with an ISBN or barcode. Turn on **Only use the file** to import without searching the web. For what you have already, choose between filling in what's missing, letting the file win, leaving it alone, and counting another copy. What you wrote in a note always stays. **Undo** moves everything that was added to the trash.

Old Excel files (`.xls`) have to be saved as `.xlsx` or `.csv` first.

### Nadir Kitap

Import the list into a library with **Inventory** turned on, with TRY as its currency.

- **Each listing is an item of its own.** Its number is kept as the property `listing`. Two listings of the same book stay apart, with their own price and stock, also when they have the same ISBN.
- **Price and stock always follow the file.** Import a newer list to update them. What was sold in Raf on the day of the list or later stays sold, and Raf shows you those, so that you can take them off the site.
- **What isn't available** goes to `Old stock`. Listings that aren't in the file at all are left alone.
- **Missing details are looked up by name**, as the file has no ISBN. Raf only takes a book with the same title and author. An ISBN and the number of pages are only used if the publisher and year are the same too. Turn on **Only use the file** to skip this and add just what the list says, which is also much faster.
- **Pictures are links** to the site. Turn on **Download the pictures** to save them in the vault. You can also do that later, by importing the same list again.

## Export

Tap the button with two arrows on the shelf, or use the command **Export the library**. The file goes to `Library/Exports`.

| Format | Good for |
| --- | --- |
| Excel (`.xlsx`) | Excel, Google Sheets, Numbers, LibreOffice. One sheet for each type. |
| CSV | Almost every other app. You choose commas, semicolons or tabs. |
| SQLite | A database with a table for each type, also with the covers inside. |
| JSON | Scripts and other apps. |
| Web page | Looking at, sharing or printing the list, with small covers if you like. |
| Markdown | Tables in a note. |
| Notes | A zip with the notes and covers, to unpack in another vault. |
| Goodreads, Letterboxd | Their import pages, with your ratings, dates and reviews. |

You choose what goes in: only books, only what you haven't read, only what stands in column 3, or anything else your notes say. You can also pick items one by one, choose which details to include and in which order, and add the covers. Save your choices to run the same export later with the command **Run a saved export**.

Covers that are only a link to the web are not in the file, so keep **Save covers in the vault** on.

## Other devices

Install [LAN Link](https://github.com/kl012007/obsidian-lan-link) 1.0.0 or newer on each device too. Then tap **Connect** under **Other devices** in the settings of Raf, show the code on one device and scan it on the other. Raf then keeps the libraries the same. Every device needs Raf 2.1 or newer for this.

- With LAN Link 1.1.0 or newer, a device that you connect from Raf is only for Raf, and other plugins can't use it. If you connect in LAN Link instead, turn on Raf there, on both devices.
- If both devices changed a note, the text of both is kept.
- Deletions are only followed if you turn that on. They go to the trash.
- Notes you move out of the library folder stay on the other device.
- If the connection drops, Raf goes on where it was once the devices are connected again.
- Prices and photos of bills are synced too. Leave a library on one device if others shouldn't see them.

### Scan hub

![The scan hub](docs/hub.png)

Use several phones as scanners for one library at the same time.
1. Connect each phone with **Connect a scanner** in the hub.
2. Open **Scan hub** there and choose **Open the scanners**.
3. Scan.

The hub shows what each scanner scanned last, and what went wrong. From there you can try again, search by name, or add it yourself.

**Labels**, such as shelf or column, are written on everything that is scanned. Set them for all scanners or for one, in the hub or on the phone. The + and − buttons go to the next or previous column. Scanning something you already have updates its labels, so that is also how to move things.

## Language

Raf speaks English and Turkish. **Language** at the top of its settings chooses one, or follows Obsidian. New templates and Bases tables are made in that language. Statuses such as `to read` stay English in the notes, so that devices in different languages understand each other, and are only shown in yours. Exports get headings in your language, and Raf imports both.

## Experimental: opening animation

![A book opening](docs/opening.png)

Turn it on under Settings → Raf → Experimental. Tapping something on the shelf then opens a small info window. Tap it again, and the book, case or record turns to you and opens before you go to its page.

## Tested so far

- Tested with up to three desktop Obsidian instances, some in mobile mode, on a simulated network. **Not yet tested on physical phones.**
- The sync of 2.1, which is part of LAN Link now, was tested between two Obsidian instances on one computer, with a LAN Link changed to accept that computer's address: a new book, changes to the same book on both, a deletion, turning the plugins off and on, and updating both from Raf 2.0. Lending, series and three devices were only tested automatically with it.
- Tested against the real services: D&R, Open Library, Inventaire, Apple, Deezer, MusicBrainz, AniList, Kitsu, TVmaze and Grand Comics Database.
- The import for Nadir Kitap was tested in Obsidian with a real list of 24 books, then with a changed one: new prices and stock, a book that was gone, a second listing of the same book, a sale, and a template from a file. Open Library was the only source that could name any of them there. **The site's pictures couldn't be reached from the test computer**, so links and downloads were only tested automatically. Syncing listings was too.
- Lending was only tested automatically, not in Obsidian itself.
- **Not tested against the real services yet:** Kitapyurdu, Google Books without a key, Wikidata and UPCitemdb refused the test server, and Hardcover, TMDB and Comic Vine need a key.

## Important Notice

Please keep in mind this is a personal endeavour filled with some clanker-slop however any issue reported is always welcome

## Release

Bump `version` in `manifest.json` (and add it to `versions.json`), then push to `main`. A workflow builds and publishes the release.

## Build

`npm install && npm run build`. Run the tests with `npm test`.

## Thanks

- [Kitap](https://github.com/m24ih/obsidian-kitap) (MIT) worked out how to read D&R and Kitapyurdu.
- [fflate](https://github.com/101arrowz/fflate) (MIT) packs and unpacks Excel files and zips.
- [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) (MIT) reads the barcodes.
- Movie data from [TMDB](https://www.themoviedb.org), if you add a key. This product uses the TMDB API but is not endorsed or certified by TMDB.

## License

[MIT](LICENSE)
