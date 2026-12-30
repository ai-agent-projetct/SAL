# Portlane

ERP for event logistics: quotes, shipments, service jobs, carrier bookings, invoicing, bills and accounting reports.
React front end, Node and Express back end, MongoDB database.

## Run it

```
npm install
npm run build
npm start
```

Open http://localhost:4200. The first start loads demo data, which takes about 20 seconds.

The demo password is `DEMO_PASSWORD` in `.env` (created on first start). Users:

| Email | Role |
|---|---|
| admin@portlane.example.com | Administrator |
| sales@portlane.example.com, sales2@portlane.example.com | Sales |
| ops@portlane.example.com | Operations |
| finance@portlane.example.com | Finance |
| customer@portlane.example.com | Customer portal |
| vendor@portlane.example.com | Vendor portal |

## Commands

- `npm run dev`: start with live reload of the front end
- `npm test`: back-end checks on a temporary database
- `npm run seed`: **deletes all data** and loads the demo data again. Stop the app first.

## Database

With no settings, the app runs its own MongoDB and keeps the data in `data/`.
To use your own MongoDB or Atlas, set `MONGO_URL` in `.env`. See `.env.example` for all settings.

## Where things are

- `shared/schema.js`: every section, field, list, button and menu. Change a screen here.
- `server/actions.js`: what each button does
- `server/features.js`: status rules, credit, payments, tax rules, warehouse, trips, e-documents
- `server/extras.js`: assets, cheques, transfers, refunds, shared charges
- `server/more.js`: import undo, Word reports, price lists, variants, card reservations, reversing entries, languages
- `shared/xlsx.js`: writes Excel files; `shared/container.js`: container number check; `server/reset.js`: forgotten passwords
- `server/docx.js`: reads and writes Word files; `server/access.js`: what groups allow
- `shared/lang.js`: the built-in Arabic and German texts
- `server/topup.js`: adds the lists and examples of newer versions to an existing database, once
- `server/portal.js`: customer and vendor portal
- `server/jobs.js`: report schedules and webhooks
- `server/links.js`: connections to outside systems; `server/pay.js`: online payment; `server/ocr.js`: scans
- `server/reports.js`: reports
- `server/dash.js`: the four dashboards and their saved searches; `client/src/board.jsx` shows them
- `client/src/`: the interface
- `docs/SPEC.md`: the functional specification

## Settings that change the rules

Accounting, Settings lists all 24, grouped by area, each with what it does. Examples: `creditCheck`, `quoteMinMargin`, `bookingNeedsQuote`, `billNeedsFile`, `defaultDueDays`, `portalPay`, `sessionDays`, `dateFormat`. The program refuses values it cannot use.

## Connections

Administration, Connections. Each record is one outside system. Test it with Test Connection, then switch it to Active.
Keys are never typed into Portlane. Put them in `.env` with the short code of the record, for example `LINK_NIC_SECRET`, and restart. The record shows which key names it needs and whether they are set.

| Connects to | What you need first | Keys in `.env` |
| --- | --- | --- |
| E-invoice India (NIC) | API access and public key from the e-invoice portal | `SECRET`, `PASSWORD` |
| E-invoice Malaysia (MyInvois) | ERP registration in the MyInvois portal | `SECRET` |
| E-invoice provider (Saudi Arabia, Philippines, Mexico, Brazil) | A contract with an accredited provider that accepts the layout in `docs/SPEC.md` | `SECRET` |
| Carrier tracking (DCSA) | API access from each carrier | `SECRET` |
| Air waybill (ONE Record) | Access to the airline's or community's ONE Record server | `SECRET` |
| FIATA eBL | FIATA membership and software provider ID | `SECRET`, `PASSWORD` |
| Online payment (Stripe) | A Stripe account; webhook address `https://your-address/api/stripe/CODE` | `SECRET`, `WEBHOOK` |
| SFTP | Host key of the server and a private key file without a passphrase | `KEYFILE` (path of the file) |

These were checked against stand-in servers, not against the real services. Use the Test environment of each service before Live.
Set `PUBLIC_URL` to the address customers use, so the payment page sends them back correctly.

## Simulated or left out

- Customers can pay an invoice with a dummy payment when `.env` has `DUMMY_PAYMENT=1`. No money moves, but the invoice is closed and the ledger is posted, with a reference that starts with `DUMMY-`. Remove the line before real use. An active Stripe connection switches it off.
- A forgotten password is not reset by email. The request goes to the administrators, who create a one-time link and pass it on.
- Cancelling an e-invoice is recorded only. Cancel a registered invoice at the tax authority, then confirm it here.
- Lists are exported as CSV and reports as Excel. Imports read both; old .xls files must be saved as .xlsx first.
- Emails, invitations and scheduled report mails are recorded, but nothing is sent. Scheduled reports are saved under ETL, Download Report.
- Everything under "Connections" is simulated, and labelled so, until you add a connection with your own keys.
- FHL and FWB texts are stored with each message; what is transmitted is the IATA ONE Record version.
- Saudi Arabia, the Philippines, Mexico and Brazil need signed documents, so they go through one accredited provider, not directly to the authority.
- Tax rules cover the common cases. Have an accountant check them before real use.
- Scans and photos are read on this computer, in English and other Latin letters, up to 5 pages. Compare every number with the original.
- No native mobile app. The audit log and password rules are not an ISO or GDPR certification.
- Word reports are saved as .docx. Use Word to turn one into a PDF. The built-in prints can be saved as PDF in the browser.
- Arabic and German cover the menus, the main buttons, common fields and statuses. Other texts stay English until you translate them on the language record. Messages from the server, printed documents and the portal are in English.
- Capture and void work with the dummy card only. With Stripe, a payment is always taken at once.
- Python code in taxes and import templates is left out on purpose: code typed into a form would run on the server.
- The serial number page shows a preview, but record numbers follow the fixed formats in `shared/schema.js`.
- Bank matching is a mark on the payment. Bank statements are not imported.
