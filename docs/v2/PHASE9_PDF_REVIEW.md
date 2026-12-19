# Independent PDF visual review

Current synthetic previews were generated through the authorized CMS endpoint
on 2026-12-11, then opened with macOS PDFKit and rasterized at 1.5× page scale.
Every page was inspected in contact sheets, with detail inspection of table
headers and page endings. No issued business document was edited.

Artifacts are outside Git at `~/ESDMS-review/T-09-phase9.UyeS880B/`.
Each `<type>-preview.pdf` has page PNGs and extracted text. Current contact
sheets are `phase9-current-pdf-review-1.png` and `-2.png`. The renderer and
QR check are private harnesses in `~/.esdms-pg/phase9.jipMOr5e/`.

| Type | Pages | Observed |
|---|---:|---|
| Gate Pass | 2 | Logo/issuer, additional and canonical titles, required metadata, repeated material header, requester/approver and dates, readable footer |
| Gate Pass Completion | 3 | Completed state, issue/driver/approval, repeated items, movement dates, separate outbound/inbound evidence sections, footer |
| IPO | 2 | References, currency/budget, quantities/prices, total, formal approval, mandatory signature roles plus additive labels, controlled footer |
| Delivery Challan | 2 | References, unpriced quantities, repeated table header, receipt confirmation, mandatory receiving roles plus additive labels, footer |
| Material Demand List | 2 | Revision/status/author, requested quantities, repeated header, operational disclaimer and custom footer kept with final material row |

All pages used A4 dimensions 595.28×841.89 points. The long 18-item fixture
forced page breaks. The earlier header collision and footer-only demand page
were corrected before this review. The current output shows no observed text
clipping, broken logos or signature collision. Continued pages use repeated
table headers. Completion evidence has its existing separate page layout.

macOS Vision decoded the preview Gate Pass QR and matched the expected synthetic
non-operational verification URL. The real issuing path still creates the
fragment-based verification URL from its stored job data. A decoded preview
is not evidence of an actual gate scan or physical-device verification.

`cms-branding.test.js`, `gate-pass-pdf.test.js`,
`gate-pass-completion-pdf.test.js` and `report-center.test.js` passed 32 tests
in the review checkpoint. Existing issuance immutability tests and the expanded
recovery checksum downloads cover stored bytes. Final complete backend regression passed 1,044/1,044 after subsequent
security/dependency changes. Physical printer quality and all
possible company text/logo combinations have not been visually inspected.
