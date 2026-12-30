# Import templates

A template tells Raf how to read the file of one shop or app: which column is the price, which is the stock, and which number belongs to the listing. **nadir**, for lists from Nadir Kitap, comes with Raf. You can add others.

## Using one

1. Tap the button with two arrows on the shelf, then **Import**.
2. Turn on **Special CSV** and type the template's code, such as `nadir`. If the code is empty, the file is imported as usual.
3. Choose the file. You see what is in it before anything changes.

## Adding one

Press **Import a template** under the code and choose a `.json` file, or a note (`.md`) with the JSON in a code block. Raf checks it and says what is wrong with it.

It is kept as a note in `Templates/Import` of that library, for example `Library/Templates/Import/myshop.md`. You can also write that note yourself, change it, or give it to someone else. A template with the code of one that comes with Raf is used instead of it. Templates belong to one library and aren't synced by LAN Link, so import them on each device that needs them.

A template is only a description. It can't run anything.

## What is in it

A small example, for a file with the columns `No;Ad;Yazar;Fiyat;Adet;Durum`:

```json
{
  "code": "myshop",
  "name": "My shop",
  "currency": "TRY",
  "columns": {
    "No": "listing",
    "Ad": "title",
    "Yazar": "creator",
    "Fiyat": "sellPrice",
    "Adet": "stock",
    "Durum": "keep:condition"
  }
}
```

The whole one for Nadir Kitap is [nadir.json](nadir.json).

| Part | Needed | What it does |
| --- | --- | --- |
| `code` | Yes | What you type to use it. Capitals don't matter. |
| `columns` | Yes | The name of each column in the file, and what it becomes. Columns that aren't here are left out. One of them has to become `title` or `code`. |
| `name` | No | What Raf calls it. |
| `currency` | No | Of all prices, such as `TRY`. If the inventory uses another one, Raf leaves the prices out and says so. |
| `people` | No | What stands between two authors, such as `" - "`. Commas and semicolons always work. |
| `types` | No | What the file calls each type, such as `"kitap": "book"`. Raf knows `book`, `comic`, `manga`, `movie`, `series`, `anime` and `music`. Without it, everything is a book unless the file's own word is clear. |

A type can also say more: `"dergi": { "kind": "book", "format": "Magazine", "lookUp": false }` gives a format, and doesn't look it up by name.

### What a column can become

**For shops:**

| Field | What it is |
| --- | --- |
| `listing` | The shop's own number for this listing. Each number gets a note of its own, even if two are the same book. Without it, the file is read like any other list: books are recognised by ISBN or title. |
| `sellPrice` | The price. It always follows the file. |
| `stock` | How many there are now. It always follows the file. |
| `available` | `No`, `false`, `0`, `Hayır` or `Yok` means that it is gone, whatever the stock says. |
| `unavailable` | The day it was gone. |
| `asOf` | The day of the list. What was sold in Raf that day or later isn't put back in stock. |
| `buyPrice`, `vat` | What it was bought for, and its VAT in percent. |

**About the thing itself:** `title`, `subtitle`, `originalTitle`, `creator`, `moreCreators`, `translators`, `cast`, `maker` (publisher, studio or label), `year`, `pages`, `minutes`, `format`, `discs`, `edition`, `code` (ISBN or barcode), `language`, `genres`, `type`, `description`, `cover` (a link to a picture), `url`.

**The rest:** `notes` goes under *Notes* in the note, and `added` is the date it was added. `keep:` and a name keeps a column as a property, such as `keep:condition`. Fields for reading, such as `status` and `rating`, work too, but an inventory doesn't show them.
