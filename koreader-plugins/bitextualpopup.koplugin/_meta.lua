local _ = require("gettext")

return {
    fullname = _("Bitextual popup"),
    description = _([[
Shows aligned translation context from a Bitextual sidecar file after dictionary lookup.

Place a JSON sidecar next to the book, using one of these names:
- book.bitextual.json
- book.bt.json

This prototype keeps KOReader's built-in dictionary lookup and opens a separate scrollable popup with the matched translation paragraph.]]),
}
